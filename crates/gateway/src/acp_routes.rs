use crate::http_util::{bad_request, extract_single_segment, internal_error, not_found, parse_json};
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

fn find_binary_on_path(binary_name: &str) -> Option<PathBuf> {
    let clean = binary_name.trim();
    if clean.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(clean);
    if candidate.is_absolute() && candidate.is_file() {
        return Some(candidate);
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(clean);
        if full.is_file() {
            return Some(full);
        }
    }
    None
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
        "resume_supported": false,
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
    if let Some(rest) = dir_name.strip_prefix("guest-") {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    manifest_name
        .strip_suffix("-guest")
        .unwrap_or(manifest_name)
        .trim()
        .to_string()
}

fn is_gui_only_guest_dir(plugin_dir: &std::path::Path) -> bool {
    let yaml_path = plugin_dir.join("plugin.yaml");
    let Ok(text) = std::fs::read_to_string(&yaml_path) else {
        return false;
    };
    let prefers_gui = text.lines().any(|line| {
        let t = line.trim();
        t == "prefer_leg: gui" || t == "prefer_leg: 'gui'" || t == "prefer_leg: \"gui\""
    });
    let has_acp_leg = text.lines().any(|line| {
        let t = line.trim();
        t == "- acp" || t == "- cli" || t == "prefer_leg: acp" || t == "prefer_leg: cli"
    });
    prefers_gui && !has_acp_leg
}

fn guest_plugin_to_offload_agent(
    slug: &str,
    description: &str,
    enabled: bool,
    has_acp_backend: bool,
    gui_only: bool,
) -> Value {
    let binary_path = find_binary_on_path(slug);
    let installed = binary_path.is_some();
    let ready = if gui_only && !has_acp_backend {
        false
    } else {
        installed || has_acp_backend
    };
    let detail = if gui_only && !has_acp_backend {
        "纯 GUI 客席：待 cua-driver 就绪（暂不支持 ACP 直连）"
    } else {
        description
    };
    let why_not = if gui_only && !has_acp_backend {
        "gui_only_pending_cua_driver"
    } else if !installed && !has_acp_backend {
        "not_installed"
    } else if !enabled {
        "disabled"
    } else {
        ""
    };
    json!({
        "name": slug,
        "installed": installed,
        "binary": binary_path.map(|p| p.display().to_string()).unwrap_or_default(),
        "version": "",
        "logged_in": {
            "value": if gui_only && !has_acp_backend { Value::Null } else if installed { json!(true) } else { Value::Null },
            "source": if gui_only && !has_acp_backend { "gui" } else if installed { "local" } else { "unknown" },
            "detail": detail
        },
        "login_hint": installed && !(gui_only && !has_acp_backend),
        "permission_flag": "",
        "permission_modes": [],
        "capabilities": {},
        "can_use": enabled && ready,
        "why_not": why_not,
        "enabled": enabled,
        "resume_supported": false,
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
/// `/api/offload/agents/{name}/enabled`, and `/api/external-sessions/sources`.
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

            if let Ok(reg) = state.acp.lock() {
                for entry in reg.list() {
                    seen.insert(entry.id.to_ascii_lowercase());
                    agents.push(acp_entry_to_offload_agent(entry));
                }
            }

            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            for entry in discover_for_state(state) {
                let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
                    || entry.manifest.kind == "guest-surface";
                if !is_guest {
                    continue;
                }
                let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
                if slug.is_empty()
                    || seen.contains(&slug.to_ascii_lowercase())
                    || seen.contains(&format!("{PLUGIN_BACKEND_PREFIX}{}", entry.manifest.name).to_ascii_lowercase())
                {
                    continue;
                }
                seen.insert(slug.to_ascii_lowercase());
                let enabled =
                    !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
                let gui_only = is_gui_only_guest_dir(&entry.dir_path);
                agents.push(guest_plugin_to_offload_agent(
                    &slug,
                    &entry.manifest.description,
                    enabled,
                    entry.manifest.acp.is_some(),
                    gui_only,
                ));
            }

            agents.sort_by(|a, b| {
                let a_inst = a.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let b_inst = b.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let a_en = a.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let b_en = b.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let a_name = a.get("name").and_then(Value::as_str).unwrap_or("");
                let b_name = b.get("name").and_then(Value::as_str).unwrap_or("");
                b_inst
                    .cmp(&a_inst)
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
        (&Method::GET, "/api/external-sessions/sources") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "data": {
                    "sources": []
                }
            }),
        )),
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
        let tmp_acp = std::env::temp_dir().join(format!(
            "plobi-gw-acp-{}.json",
            std::process::id()
        ));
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
        let (st, _) = dispatch_acp_route(&Method::POST, "/api/acp/agents", &empty, &bad, &state)
            .unwrap();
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
        let (st, _) = dispatch_acp_route(&Method::POST, "/api/acp/agents", &empty, &body, &state)
            .unwrap();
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

        let (st, sources) = dispatch_acp_route(
            &Method::GET,
            "/api/external-sessions/sources",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sources["ok"], true);
        assert!(sources["data"]["sources"].is_array());

        let (st, del) =
            dispatch_acp_route(&Method::DELETE, "/api/acp/agents/codex", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "codex");
        assert!(state.tools.get("call_guest").is_none());

        let _ = std::fs::remove_file(&tmp_acp);
    }
}
