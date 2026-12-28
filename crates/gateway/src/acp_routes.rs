use crate::http_util::{
    bad_request, extract_single_segment, internal_error, not_found, parse_json,
};
use crate::plugin_routes::{
    disabled_plugins_from_config, discover_for_state, set_plugin_enabled, sync_plugin_backends,
};
use crate::routes::GatewayState;
use crate::settings_routes::load_structured_config;
use hyper::{Method, StatusCode};
use plobi_acp::{AcpAgentEntry, AcpRegistry};
use plobi_plugin::{PluginRuntime, PLUGIN_BACKEND_PREFIX};
use plobi_runtime::CallGuestTool;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;

pub(crate) fn persist_acp(registry: &AcpRegistry, state: &GatewayState) {
    if let Some(ref path) = state.acp_path {
        let _ = registry.save_excluding_prefix(path, PLUGIN_BACKEND_PREFIX);
    }
}

/// Registers `call_guest` in `state.tools` when >=1 enabled ACP guest exists,
/// and unregisters it cleanly when zero enabled ACP guests remain.
pub fn sync_guest_tool(state: &GatewayState) -> usize {
    let enabled_count = state
        .acp
        .lock()
        .map(|reg| reg.list().into_iter().filter(|e| e.enabled).count())
        .unwrap_or(0);
    if enabled_count > 0 {
        state
            .tools
            .register(Arc::new(CallGuestTool::new(state.acp.clone())));
    } else {
        state.tools.unregister("call_guest");
    }
    enabled_count
}

/// Extracts `<id>` from `POST /api/acp/agents/<id>/test`.
pub fn extract_acp_test_id(path: &str) -> Option<String> {
    extract_single_segment(path, "/api/acp/agents/", "/test")
}

fn extra_cli_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs.push(PathBuf::from("/usr/local/bin"));
    if let Some(home) = std::env::var_os("HOME") {
        let h = PathBuf::from(home);
        dirs.push(h.join(".local/bin"));
        dirs.push(h.join(".npm-global/bin"));
        dirs.push(h.join(".cargo/bin"));
        dirs.push(h.join(".volta/bin"));
        dirs.push(h.join(".bun/bin"));
    }
    dirs
}

fn find_binary_on_path(binary_name: &str) -> Option<PathBuf> {
    find_binary_on_path_with_extras(binary_name, &[])
}

pub(crate) fn resolve_guest_binary(
    binary_name: &str,
    plugin_cli_dirs: &[String],
) -> Option<PathBuf> {
    find_binary_on_path_with_extras(binary_name, plugin_cli_dirs)
}

fn find_binary_on_path_with_extras(
    binary_name: &str,
    plugin_cli_dirs: &[String],
) -> Option<PathBuf> {
    let clean = binary_name.trim();
    if clean.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(clean);
    if candidate.is_absolute() && candidate.is_file() {
        return Some(candidate);
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let full = dir.join(clean);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    for dir in plugin_cli_dirs {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let full = PathBuf::from(trimmed).join(clean);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    for dir in extra_cli_dirs() {
        let full = dir.join(clean);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn find_macos_app_bundle(candidates: &[String]) -> Option<PathBuf> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = candidates;
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        for name in candidates {
            let trimmed = name.trim().trim_end_matches(".app");
            if trimmed.is_empty() {
                continue;
            }
            for root in &roots {
                let bundle = root.join(format!("{trimmed}.app"));
                if bundle.is_dir() {
                    return Some(bundle);
                }
            }
        }
        None
    }
}

#[derive(Default)]
struct GuestPluginMeta {
    binaries: Vec<String>,
    cli_dirs: Vec<String>,
    gui_apps: Vec<String>,
    gui_only: bool,
}

fn parse_yaml_scalar_value(line: &str) -> Option<String> {
    let (_, raw) = line.split_once(':')?;
    let val = raw.trim().trim_matches('\'').trim_matches('"').trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn read_guest_plugin_meta(plugin_dir: &std::path::Path, slug: &str) -> GuestPluginMeta {
    let mut meta = GuestPluginMeta::default();
    let mut prefers_gui = false;
    let mut has_acp_or_cli_leg = false;

    if let Ok(raw) = std::fs::read_to_string(plugin_dir.join("plugin.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(guest) = val.get("guest").and_then(Value::as_object) {
                for key in ["binary_name", "binary"] {
                    if let Some(b) = guest
                        .get(key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if !meta.binaries.iter().any(|x| x.eq_ignore_ascii_case(b)) {
                            meta.binaries.push(b.to_string());
                        }
                    }
                }
                if let Some(arr) = guest.get("cli_dirs").and_then(Value::as_array) {
                    for d in arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if !meta.cli_dirs.iter().any(|x| x == d) {
                            meta.cli_dirs.push(d.to_string());
                        }
                    }
                }
                if let Some(app) = guest
                    .get("gui_app")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !meta.gui_apps.iter().any(|x| x.eq_ignore_ascii_case(app)) {
                        meta.gui_apps.push(app.to_string());
                    }
                }
                if let Some(arr) = guest.get("gui_apps").and_then(Value::as_array) {
                    for a in arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if !meta.gui_apps.iter().any(|x| x.eq_ignore_ascii_case(a)) {
                            meta.gui_apps.push(a.to_string());
                        }
                    }
                }
                if let Some(pl) = guest.get("prefer_leg").and_then(Value::as_str) {
                    match pl.trim() {
                        "gui" => prefers_gui = true,
                        "acp" | "cli" => has_acp_or_cli_leg = true,
                        _ => {}
                    }
                }
                if let Some(legs) = guest.get("legs").and_then(Value::as_array) {
                    for leg in legs.iter().filter_map(Value::as_str) {
                        if leg == "acp" || leg == "cli" {
                            has_acp_or_cli_leg = true;
                        }
                    }
                }
                if !slug.trim().is_empty()
                    && !meta.binaries.iter().any(|b| b.eq_ignore_ascii_case(slug))
                {
                    meta.binaries.push(slug.trim().to_string());
                }
                meta.gui_only = prefers_gui && !has_acp_or_cli_leg;
                return meta;
            }
        }
    }

    let yaml_path = plugin_dir.join("plugin.yaml");
    let text = std::fs::read_to_string(&yaml_path).unwrap_or_default();
    let mut in_cli_dirs = false;
    let mut in_gui_apps = false;

    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if in_cli_dirs {
            if let Some(item) = t.strip_prefix("- ") {
                let val = item.trim().trim_matches('\'').trim_matches('"').trim();
                if !val.is_empty() && !meta.cli_dirs.iter().any(|d| d == val) {
                    meta.cli_dirs.push(val.to_string());
                }
                continue;
            } else {
                in_cli_dirs = false;
            }
        }
        if in_gui_apps {
            if let Some(item) = t.strip_prefix("- ") {
                let val = item.trim().trim_matches('\'').trim_matches('"').trim();
                if !val.is_empty() && !meta.gui_apps.iter().any(|a| a.eq_ignore_ascii_case(val)) {
                    meta.gui_apps.push(val.to_string());
                }
                continue;
            } else {
                in_gui_apps = false;
            }
        }

        if t == "cli_dirs:" {
            in_cli_dirs = true;
        } else if t == "gui_apps:" {
            in_gui_apps = true;
        } else if t.starts_with("binary_name:") || t.starts_with("binary:") {
            if let Some(val) = parse_yaml_scalar_value(t) {
                if !meta.binaries.iter().any(|b| b.eq_ignore_ascii_case(&val)) {
                    meta.binaries.push(val);
                }
            }
        } else if t.starts_with("gui_app:") {
            if let Some(val) = parse_yaml_scalar_value(t) {
                if !meta.gui_apps.iter().any(|a| a.eq_ignore_ascii_case(&val)) {
                    meta.gui_apps.push(val);
                }
            }
        } else if t == "prefer_leg: gui" || t == "prefer_leg: 'gui'" || t == "prefer_leg: \"gui\"" {
            prefers_gui = true;
        } else if t == "- acp" || t == "- cli" || t == "prefer_leg: acp" || t == "prefer_leg: cli" {
            has_acp_or_cli_leg = true;
        }
    }

    if !slug.trim().is_empty() && !meta.binaries.iter().any(|b| b.eq_ignore_ascii_case(slug)) {
        meta.binaries.push(slug.trim().to_string());
    }
    meta.gui_only = prefers_gui && !has_acp_or_cli_leg;
    meta
}

fn now_utc_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Civil date conversion (Howard Hinnant algorithm) — zero external deps.
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3600;
    let minute = (sod % 3600) / 60;
    let second = sod % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Builds an `OffloadAgent` JSON view from a registered `AcpAgentEntry`.
fn acp_entry_to_offload_agent(entry: &AcpAgentEntry) -> Value {
    let caps: serde_json::Map<String, Value> = entry
        .capabilities
        .iter()
        .map(|c| (c.clone(), json!(true)))
        .collect();
    let bin_found = find_binary_on_path(&entry.command);
    let installed = bin_found.is_some() || !entry.command.trim().is_empty();
    json!({
        "name": entry.id,
        "description": "",
        "installed": installed,
        "binary": bin_found.map(|p| p.display().to_string()).unwrap_or_else(|| entry.command.clone()),
        "version": "",
        "logged_in": {
            "value": true,
            "source": "acp",
            "detail": ""
        },
        "login_hint": false,
        "permission_flag": "",
        "permission_modes": [],
        "capabilities": caps,
        "can_use": entry.enabled,
        "why_not": if entry.enabled { "" } else { "disabled" },
        "enabled": entry.enabled,
        "resume_supported": crate::offload_resume::acp_supports_resume(&entry.capabilities),
        "dispatch_ready": true,
        "install": Value::Null,
        "accounts": [],
        "selected_account": "",
        "today": {
            "rounds": 0,
            "total_usd": Value::Null,
            "cost_status": "unknown",
            "last_ts": ""
        },
        "last_round": Value::Null
    })
}

fn guest_plugin_slug(dir_name: &str, manifest_name: &str) -> String {
    let dl = dir_name.to_ascii_lowercase();
    if let Some(rest) = dl.strip_prefix("guest-") {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    let ml = manifest_name.to_ascii_lowercase();
    if let Some(rest) = ml
        .strip_prefix("guest-")
        .or_else(|| ml.strip_suffix("-guest"))
    {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    ml.trim().to_string()
}

fn guest_plugin_to_offload_agent(
    slug: &str,
    description: &str,
    enabled: bool,
    has_acp_backend: bool,
    cua_driver_enabled: bool,
    cua_driver_bin: bool,
    meta: &GuestPluginMeta,
) -> Value {
    let binary_path = meta
        .binaries
        .iter()
        .find_map(|name| find_binary_on_path_with_extras(name, &meta.cli_dirs));
    let gui_bundle = find_macos_app_bundle(&meta.gui_apps);
    let installed = binary_path.is_some();
    let gui_installed = gui_bundle.is_some();
    let gui_driver_ready = cua_driver_enabled && cua_driver_bin;
    let ready = if meta.gui_only && !has_acp_backend {
        gui_installed && gui_driver_ready
    } else {
        installed || has_acp_backend
    };
    let detail = if meta.gui_only && !has_acp_backend {
        if gui_installed && gui_driver_ready {
            "已检测到桌面应用与 cua-driver 驱动，可经后台桌面通道协作"
        } else if gui_installed && cua_driver_enabled {
            "已检测到桌面应用；cua-driver 插件已开启，但本机未找到 cua-driver 可执行文件"
        } else if gui_installed {
            "已检测到桌面应用；纯 GUI 客席需先在插件页开启 cua-driver"
        } else if cua_driver_enabled {
            "纯 GUI 客席：未检测到桌面应用"
        } else {
            "纯 GUI 客席：需先在插件页开启 cua-driver"
        }
    } else if !installed && gui_installed {
        "已检测到桌面应用，但未找到 CLI 入口"
    } else {
        description
    };
    let why_not = if meta.gui_only && !has_acp_backend {
        if !gui_installed {
            "not_installed"
        } else if !cua_driver_enabled {
            "gui_only_pending_cua_driver"
        } else if !cua_driver_bin {
            "cua_driver_binary_missing"
        } else if !enabled {
            "disabled"
        } else {
            ""
        }
    } else if !installed && !has_acp_backend {
        if gui_installed {
            "gui_only_no_cli"
        } else {
            "not_installed"
        }
    } else if !enabled {
        "disabled"
    } else {
        ""
    };
    json!({
        "name": slug,
        "description": description,
        "installed": installed,
        "binary": binary_path.map(|p| p.display().to_string()).unwrap_or_default(),
        "gui_installed": gui_installed,
        "gui_bundle": gui_bundle.map(|p| p.display().to_string()).unwrap_or_default(),
        "version": "",
        "logged_in": {
            "value": if meta.gui_only && !has_acp_backend {
                if gui_installed && gui_driver_ready { json!(true) } else { Value::Null }
            } else if installed {
                json!(true)
            } else {
                Value::Null
            },
            "source": if meta.gui_only && !has_acp_backend { "gui" } else if installed { "local" } else { "unknown" },
            "detail": detail
        },
        "login_hint": installed && !(meta.gui_only && !has_acp_backend),
        "permission_flag": "",
        "permission_modes": [],
        "capabilities": {},
        "can_use": enabled && ready,
        "why_not": why_not,
        "enabled": enabled,
        "resume_supported": has_acp_backend,
        "dispatch_ready": ready,
        "install": Value::Null,
        "accounts": [],
        "selected_account": "",
        "today": {
            "rounds": 0,
            "total_usd": Value::Null,
            "cost_status": "unknown",
            "last_ts": ""
        },
        "last_round": Value::Null
    })
}

/// Handles `/api/acp/agents`, `/api/acp/agents/{id}`, `/api/offload/agents`,
/// and `/api/offload/agents/{name}/enabled`.
pub fn dispatch_acp_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/offload/agents") => {
            let mut agents: Vec<Value> = Vec::new();
            let mut seen = BTreeSet::new();

            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);

            if let Ok(reg) = state.acp.lock() {
                for entry in reg.list() {
                    if let Some(plugin_name) = entry.id.strip_prefix(PLUGIN_BACKEND_PREFIX) {
                        if disabled.contains(plugin_name) {
                            continue;
                        }
                    }
                    seen.insert(entry.id.to_ascii_lowercase());
                    agents.push(acp_entry_to_offload_agent(entry));
                }
            }

            for entry in discover_for_state(state) {
                let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
                    || entry.manifest.kind == "guest-surface";
                if !is_guest {
                    continue;
                }
                let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
                if slug.is_empty()
                    || seen.contains(&slug.to_ascii_lowercase())
                    || seen.contains(
                        &format!("{PLUGIN_BACKEND_PREFIX}{}", entry.manifest.name)
                            .to_ascii_lowercase(),
                    )
                {
                    continue;
                }
                let plugin_disabled =
                    disabled.contains(&entry.manifest.name) || disabled.contains(&entry.dir_name);
                if plugin_disabled {
                    continue;
                }
                seen.insert(slug.to_ascii_lowercase());
                let cua_driver_enabled =
                    crate::plugin_routes::is_plugin_enabled(state, "Cua-Macos")
                        || crate::plugin_routes::is_plugin_enabled(state, "Cua-Windows")
                        || crate::plugin_routes::is_plugin_enabled(state, "Cua-Linux");
                let cua_driver_bin = crate::offload_resume::find_cua_driver_binary(state).is_some();
                let meta = read_guest_plugin_meta(&entry.dir_path, &slug);
                agents.push(guest_plugin_to_offload_agent(
                    &slug,
                    &entry.manifest.description,
                    true,
                    entry.manifest.acp.is_some(),
                    cua_driver_enabled,
                    cua_driver_bin,
                    &meta,
                ));
            }

            agents.sort_by(|a, b| {
                let a_inst = a.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let b_inst = b.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let a_gui = a
                    .get("gui_installed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let b_gui = b
                    .get("gui_installed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let a_en = a.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let b_en = b.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let a_name = a.get("name").and_then(Value::as_str).unwrap_or("");
                let b_name = b.get("name").and_then(Value::as_str).unwrap_or("");
                b_inst
                    .cmp(&a_inst)
                    .then_with(|| b_gui.cmp(&a_gui))
                    .then_with(|| b_en.cmp(&a_en))
                    .then_with(|| a_name.cmp(b_name))
            });

            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "agents": agents,
                        "probed_at": now_utc_iso(),
                        "probe_ttl_seconds": 60,
                        "acp_probe_pending": 0,
                        "note": ""
                    }
                }),
            ))
        }
        (&Method::PUT, p) if p.starts_with("/api/offload/agents/") && p.ends_with("/enabled") => {
            let name = extract_single_segment(p, "/api/offload/agents/", "/enabled")?;
            let payload: Value = match parse_json(body, "offload agent enabled") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some(enabled) = payload.get("enabled").and_then(Value::as_bool) else {
                return Some(bad_request("missing boolean field 'enabled'"));
            };
            let updated_acp = {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                if let Ok(existing) = guard.get(&name).cloned() {
                    let mut next = existing;
                    next.enabled = enabled;
                    guard.register(next);
                    persist_acp(&guard, state);
                    true
                } else {
                    false
                }
            };
            if updated_acp {
                let _ = sync_guest_tool(state);
                return Some((
                    StatusCode::OK,
                    json!({ "ok": true, "name": name, "enabled": enabled }),
                ));
            }
            if let Some(plugin) = discover_for_state(state).into_iter().find(|entry| {
                let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
                    || entry.manifest.kind == "guest-surface";
                is_guest
                    && (guest_plugin_slug(&entry.dir_name, &entry.manifest.name) == name
                        || entry.manifest.name == name
                        || entry.dir_name == name)
            }) {
                if let Err(err) = set_plugin_enabled(state, &plugin.manifest.name, enabled) {
                    return Some(internal_error(err));
                }
                let _ = sync_plugin_backends(state);
                return Some((
                    StatusCode::OK,
                    json!({ "ok": true, "name": name, "enabled": enabled }),
                ));
            }
            Some(not_found(format!("offload agent '{name}' not found")))
        }
        (&Method::GET, "/api/acp/agents") => {
            let cap = query_map.get("capability").map(String::as_str);
            let agents = state
                .acp
                .lock()
                .map(|reg| match cap {
                    Some(c) if !c.trim().is_empty() => reg
                        .find_by_capability(c)
                        .into_iter()
                        .cloned()
                        .collect::<Vec<_>>(),
                    _ => reg.list().into_iter().cloned().collect::<Vec<_>>(),
                })
                .unwrap_or_default();
            Some((StatusCode::OK, json!({ "agents": agents })))
        }
        (&Method::POST, "/api/acp/agents") => {
            let entry: AcpAgentEntry = match parse_json(body, "acp agent") {
                Ok(e) => e,
                Err(resp) => return Some(resp),
            };
            if entry.id.trim().is_empty() || entry.command.trim().is_empty() {
                return Some(bad_request("acp agent id and command must not be empty"));
            }
            let saved = entry.clone();
            {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                guard.register(entry);
                persist_acp(&guard, state);
            }
            let _ = sync_guest_tool(state);
            Some((StatusCode::CREATED, json!({ "agent": saved })))
        }
        (&Method::DELETE, p) if p.starts_with("/api/acp/agents/") => {
            let id = extract_single_segment(p, "/api/acp/agents/", "")?;
            let removed = {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                let rem = guard.remove(&id);
                if rem.is_some() {
                    persist_acp(&guard, state);
                }
                rem
            };
            match removed {
                Some(_) => {
                    let _ = sync_guest_tool(state);
                    Some((StatusCode::OK, json!({ "deleted": id })))
                }
                None => Some(not_found(format!("acp agent '{id}' not found"))),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn acp_routes_crud_filter_and_persist() {
        let tmp_acp =
            std::env::temp_dir().join(format!("plobi-gw-acp-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&tmp_acp);

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_acp_path(tmp_acp.clone());
        let empty = BTreeMap::new();

        // Rejects empty command
        let bad = serde_json::to_vec(&json!({
            "id": "bad",
            "display_name": "Bad",
            "command": "   "
        }))
        .unwrap();
        let (st, _) =
            dispatch_acp_route(&Method::POST, "/api/acp/agents", &empty, &bad, &state).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let body = serde_json::to_vec(&json!({
            "id": "codex",
            "display_name": "Codex CLI",
            "command": "codex",
            "args": ["--acp"],
            "capabilities": ["code_edit", "terminal"],
            "enabled": true
        }))
        .unwrap();
        let (st, _) =
            dispatch_acp_route(&Method::POST, "/api/acp/agents", &empty, &body, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert!(tmp_acp.is_file());
        assert!(state.tools.get("call_guest").is_some());
        assert_eq!(
            extract_acp_test_id("/api/acp/agents/codex%2Dcli/test").as_deref(),
            Some("codex-cli")
        );

        let mut cap_q = BTreeMap::new();
        cap_q.insert("capability".into(), "code_edit".into());
        let (st, filtered) =
            dispatch_acp_route(&Method::GET, "/api/acp/agents", &cap_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(filtered["agents"].as_array().unwrap().len(), 1);

        // Offload guest surface routes backed by state.acp
        let (st, offload) =
            dispatch_acp_route(&Method::GET, "/api/offload/agents", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(offload["ok"], true);
        assert_eq!(offload["data"]["agents"].as_array().unwrap().len(), 1);
        assert_eq!(offload["data"]["agents"][0]["name"], "codex");
        assert_eq!(offload["data"]["agents"][0]["enabled"], true);

        let toggle_body = serde_json::to_vec(&json!({ "enabled": false })).unwrap();
        let (st, toggled) = dispatch_acp_route(
            &Method::PUT,
            "/api/offload/agents/codex/enabled",
            &empty,
            &toggle_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled["enabled"], false);
        assert!(state.tools.get("call_guest").is_none());

        let (st, del) = dispatch_acp_route(
            &Method::DELETE,
            "/api/acp/agents/codex",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "codex");
        assert!(state.tools.get("call_guest").is_none());

        let _ = std::fs::remove_file(&tmp_acp);
    }
}
