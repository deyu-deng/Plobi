use crate::http_util::{
    bad_request, extract_single_segment, internal_error, not_found, parse_json,
};
use crate::routes::GatewayState;
use crate::settings_routes::{
    load_structured_config, plobi_home_for_state, save_structured_config,
};
use hyper::{Method, StatusCode};
use plobi_acp::AcpAgentEntry;
use plobi_mcp::{McpServerConfig, McpTransport};
use plobi_plugin::{
    build_plugin_env, discover_plugins, is_safe_plugin_name, load_manifest, plugin_roots,
    resolve_command_path, resolve_plugin_args, DiscoveredPlugin, PluginMcpBackend,
    MANIFEST_FILENAMES, PLUGIN_BACKEND_PREFIX,
};
use plobi_runtime::{
    load_custom_virtuosos, CallVirtuosoTool, DelegateTaskTool, DelegationLimits, VirtuosoRoleConfig,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Deserialize)]
struct CapabilityGrantPayload {
    plugin: String,
    capability: String,
    #[serde(default = "default_true")]
    granted: bool,
}

fn default_true() -> bool {
    true
}

pub(crate) fn disabled_plugins_from_config(cfg: &Value) -> BTreeSet<String> {
    cfg.get("plugins")
        .and_then(|p| p.get("disabled"))
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn discover_for_state(state: &GatewayState) -> Vec<DiscoveredPlugin> {
    let home = plobi_home_for_state(state);
    let roots = plugin_roots(false, None, Some(&home), state.repo_plugins_dir.as_deref());
    discover_plugins(&roots)
}

/// Derives the desktop "connect an account" catalog from plugin manifests.
///
/// Only `model-provider` plugins that declare a `provider` block and belong to the
/// `provider-accounts` collection surface here: API-key providers stay in `/api/env`
/// and Magpie-managed software adapters (`provider-subscriptions`) are surfaced as
/// their own third pillar under Settings → Providers.
pub(crate) fn providers_oauth_json(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    let env_entries = crate::env_routes::env_entries_for_state(state);
    let env_source_label = plobi_home_for_state(state)
        .join(".env")
        .display()
        .to_string();
    let mut rows: Vec<(i32, String, Value)> = Vec::new();

    for entry in discover_for_state(state) {
        if entry.manifest.kind != "model-provider" {
            continue;
        }
        let Some(auth) = entry.manifest.provider.as_ref() else {
            continue;
        };
        let collection = entry.manifest.collection.as_ref();
        let group = collection.map(|c| c.id.as_str()).unwrap_or("");
        if group != "provider-accounts" {
            continue;
        }
        if disabled.contains(&entry.manifest.name) || disabled.contains(&entry.dir_name) {
            continue;
        }

        let slug = auth.resolved_slug(&entry.dir_name);
        let label = if auth.label.trim().is_empty() {
            entry.manifest.display_name.clone()
        } else {
            auth.label.clone()
        };
        // The Rust engine has no host-side token store yet, so a provider counts as
        // connected once one of its declared credentials is already configured.
        let logged_in = entry
            .manifest
            .env_vars
            .iter()
            .any(|spec| env_entries.contains_key(&spec.key));
        let flow = auth.resolved_flow();
        let order = collection.map(|c| c.order).unwrap_or(i32::MAX);

        rows.push((
            order,
            entry.dir_name.clone(),
            json!({
                "id": slug,
                "name": label,
                "flow": flow,
                "cli_command": auth.cli_command,
                "disconnect_command": auth.disconnect_command,
                "disconnect_hint": Value::Null,
                "disconnectable": auth.disconnect_command.is_some() || flow != "external",
                "docs_url": auth.docs_url,
                "status": {
                    "logged_in": logged_in,
                    "source": if logged_in { json!(group) } else { Value::Null },
                    "source_label": if logged_in { json!(env_source_label.as_str()) } else { Value::Null },
                    "token_preview": Value::Null,
                    "expires_at": Value::Null,
                    "has_refresh_token": false,
                },
            }),
        ));
    }

    rows.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    rows.into_iter().map(|(_, _, value)| value).collect()
}

pub(crate) fn is_plugin_enabled(state: &GatewayState, plugin_name: &str) -> bool {
    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    discover_for_state(state).into_iter().any(|entry| {
        entry.manifest.matches_id(&entry.dir_name, plugin_name)
            && !disabled.contains(&entry.manifest.name)
            && !disabled.contains(&entry.dir_name)
            && !entry.manifest.aliases.iter().any(|a| disabled.contains(a))
    })
}

fn is_bundled_plugin_path(state: &GatewayState, plugin_dir: &Path) -> bool {
    let Some(ref repo_root) = state.repo_plugins_dir else {
        return false;
    };
    let canon_repo = std::fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.clone());
    let canon_dir = std::fs::canonicalize(plugin_dir).unwrap_or_else(|_| plugin_dir.to_path_buf());
    canon_dir.starts_with(&canon_repo)
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in msg.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

/// Computes a deterministic SHA-256 content fingerprint over a plugin's
/// top-level files and `ui/` entry bundle so the desktop grant gate can bind
/// user approvals to the exact plugin bytes on disk.
fn compute_plugin_fingerprint(plugin_dir: &Path, ui_entry: &str) -> String {
    const MAX_HASHED_FILE_BYTES: usize = 1024 * 1024;
    let mut files: std::collections::BTreeMap<String, PathBuf> = std::collections::BTreeMap::new();

    if let Ok(entries) = std::fs::read_dir(plugin_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with('.')
                || matches!(name_str.as_ref(), "__pycache__" | "node_modules")
            {
                continue;
            }
            let path = entry.path();
            if path.is_file() {
                files.insert(name_str.into_owned(), path);
            }
        }
    }

    let ui_dir = plugin_dir.join("ui");
    if ui_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&ui_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with('.') {
                    continue;
                }
                let path = entry.path();
                if path.is_file() {
                    files.insert(format!("ui/{name_str}"), path);
                }
            }
        }
    }

    let trimmed_entry = ui_entry.trim().trim_start_matches("./");
    if !trimmed_entry.is_empty() && !trimmed_entry.contains("..") {
        let entry_path = ui_dir.join(trimmed_entry);
        if entry_path.is_file() {
            files
                .entry(format!("ui/{trimmed_entry}"))
                .or_insert(entry_path);
        }
    }

    let mut payload = Vec::new();
    for (rel, path) in files {
        payload.extend_from_slice(rel.as_bytes());
        payload.push(0);
        if let Ok(bytes) = std::fs::read(&path) {
            payload.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
            payload.push(0);
            if bytes.len() <= MAX_HASHED_FILE_BYTES {
                payload.extend_from_slice(&bytes);
            } else {
                payload.extend_from_slice(&bytes[..65_536]);
                payload.extend_from_slice(&bytes[bytes.len() - 65_536..]);
            }
        }
        payload.push(0);
    }

    sha256_hex(&payload)
}

fn normalize_slot_contribution(slot: &Value, plugin_name: &str) -> Option<Value> {
    let mut obj = slot.as_object()?.clone();
    let slot_id = obj
        .get("slotId")
        .or_else(|| obj.get("slot"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let pos = obj.get("position").and_then(Value::as_str)?.trim();
            let reg = obj.get("region").and_then(Value::as_str)?.trim();
            let id = obj.get("id").and_then(Value::as_str)?.trim();
            if pos.is_empty() || reg.is_empty() || id.is_empty() {
                None
            } else {
                Some(format!("{pos}/{reg}/{id}"))
            }
        })?;
    obj.insert("slotId".to_string(), Value::String(slot_id));
    if !obj.contains_key("providedBy") {
        obj.insert(
            "providedBy".to_string(),
            Value::String(plugin_name.to_string()),
        );
    }
    Some(Value::Object(obj))
}

pub(crate) fn scan_plugins(
    state: &GatewayState,
    disabled: &BTreeSet<String>,
) -> (Vec<Value>, Vec<Value>) {
    let mut plugins = Vec::new();
    let mut slots = Vec::new();
    for entry in discover_for_state(state) {
        let enabled =
            !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        let bundled = is_bundled_plugin_path(state, &entry.dir_path);
        let fingerprint = compute_plugin_fingerprint(&entry.dir_path, &entry.manifest.ui_entry);
        let mut workspace_tabs = Vec::new();
        for raw_slot in &entry.manifest.slots {
            if let Some(normalized) = normalize_slot_contribution(raw_slot, &entry.manifest.name) {
                let is_workspace_tab = normalized.get("position").and_then(Value::as_str)
                    == Some("workspace")
                    && normalized.get("region").and_then(Value::as_str) == Some("tabs");
                if is_workspace_tab {
                    let tab_view = normalized.get("view").and_then(Value::as_str).unwrap_or("");
                    if !tab_view.trim().is_empty() {
                        workspace_tabs.push(json!({
                            "id": normalized.get("id").cloned().unwrap_or(Value::Null),
                            "slot_id": normalized.get("slotId").cloned().unwrap_or(Value::Null),
                            "label": normalized.get("label").or_else(|| normalized.get("labelKey")).cloned().unwrap_or(Value::Null),
                            "icon": normalized.get("icon").cloned().unwrap_or(Value::Null),
                            "view": tab_view,
                            "order": normalized.get("order").cloned().unwrap_or(Value::Null),
                        }));
                    }
                }
                if enabled {
                    slots.push(normalized);
                }
            }
        }
        let mut plugin_json = json!({
            "key": entry.manifest.name,
            "name": entry.manifest.name,
            "display_name": entry.manifest.display_name,
            "origin": entry.manifest.resolved_origin(bundled).as_str(),
            "replaceable": entry.manifest.resolved_origin(bundled).is_replaceable(),
            "category": entry.manifest.category,
            "runtime": entry.manifest.resolved_runtime().as_str(),
            "manifest_warnings": entry.manifest.validate(),
            "kind": entry.manifest.kind,
            "collection": entry.manifest.collection,
            "extensions": entry.manifest.extensions,
            "toolsets": entry.manifest.toolsets,
            "skills": entry.manifest.skills,
            "context": entry.manifest.context,
            "data_dirs": entry.manifest.data_dirs,
            "settings_schema": entry.manifest.settings_schema,
            "virtuosos": entry.manifest.virtuosos,
            "workspace_tabs": workspace_tabs,
            "dir": entry.dir_name,
            "path": entry.dir_path.display().to_string(),
            "version": entry.manifest.version,
            "developer": entry.manifest.developer,
            "description": entry.manifest.description,
            "ui_entry": entry.manifest.ui_entry,
            "capabilities": entry.manifest.capabilities,
            "permissions": entry.manifest.permissions,
            "optional_permissions": entry.manifest.optional_permissions,
            "experimental": entry.manifest.experimental,
            "fingerprint": fingerprint,
            "has_backend": entry.manifest.has_backend(),
            "has_catalog": entry.manifest.catalog.is_some(),
            "mcp": entry.manifest.mcp,
            "acp": entry.manifest.acp,
            "upstream": entry.manifest.upstream,
            "updatable": entry.manifest.upstream.as_ref().is_some_and(|u| u.has_repo() || u.release_api.as_deref().is_some_and(|s| !s.trim().is_empty())),
            "source": if bundled { "bundled" } else { "user" },
            "official": bundled,
            "enabled": enabled,
            "runtime_status": if enabled { "enabled" } else { "disabled" },
            "has_manifest": entry.has_manifest,
        });
        if let Some(map) = plugin_json.as_object_mut() {
            map.insert("slots".to_string(), json!(entry.manifest.slots));
            map.insert("host_tools".to_string(), json!(entry.manifest.host_tools));
            map.insert("env_vars".to_string(), json!(entry.manifest.env_vars));
            map.insert("provider".to_string(), json!(entry.manifest.provider));
            map.insert("projection".to_string(), json!(entry.manifest.projection));
            map.insert("catalog".to_string(), json!(entry.manifest.catalog));
            map.insert("aliases".to_string(), json!(entry.manifest.aliases));
            map.insert("i18n".to_string(), json!(entry.manifest.i18n));
        }
        plugins.push(plugin_json);
    }
    (plugins, slots)
}

/// Derives an ephemeral `AcpAgentEntry` from a `guest-surface` plugin manifest when
/// it declares an `"acp"` leg (or `prefer_leg: "acp"`) and its CLI binary is installed.
/// Keeps vendor-specific names out of the host while making installed ACP-capable guests
/// immediately callable via `call_guest`.
fn derive_acp_from_guest_manifest(
    entry: &DiscoveredPlugin,
    backend_id: &str,
) -> Option<AcpAgentEntry> {
    let guest = entry.manifest.guest.as_ref()?.as_object()?;
    let prefer_acp = guest
        .get("prefer_leg")
        .and_then(Value::as_str)
        .is_some_and(|s| s.eq_ignore_ascii_case("acp"));
    let has_acp_leg = guest
        .get("legs")
        .and_then(Value::as_array)
        .is_some_and(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .any(|leg| leg.eq_ignore_ascii_case("acp"))
        });
    if !prefer_acp && !has_acp_leg {
        return None;
    }

    let mut binaries: Vec<String> = Vec::new();
    for key in ["binary_name", "binary"] {
        if let Some(b) = guest
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !binaries.iter().any(|x| x.eq_ignore_ascii_case(b)) {
                binaries.push(b.to_string());
            }
        }
    }
    let cli_dirs: Vec<String> = guest
        .get("cli_dirs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    let resolved_bin = binaries
        .iter()
        .find_map(|name| crate::acp_routes::resolve_guest_binary(name, &cli_dirs))?;
    let args: Vec<String> = guest
        .get("acp_args")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let capabilities: Vec<String> = guest
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    Some(AcpAgentEntry {
        id: backend_id.to_string(),
        display_name: entry.manifest.name.clone(),
        command: resolved_bin.to_string_lossy().to_string(),
        args,
        capabilities,
        enabled: true,
    })
}

/// Synchronizes enabled language-agnostic plugins' MCP/ACP backends, Virtuoso specialist roles,
/// delegation limits, and plugin-gated orchestration tools (`delegate_task`, `call_virtuoso`)
/// into `GatewayState` without mutating user MCP/ACP files.
pub fn sync_plugin_backends(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    let discovered = discover_for_state(state);

    let mut desired_mcp = BTreeSet::new();
    let mut desired_acp = BTreeSet::new();
    let mut collected_roles: Vec<VirtuosoRoleConfig> = Vec::new();
    let mut seen_roles = BTreeSet::new();
    let mut enabled_host_tools = BTreeSet::new();

    for entry in &discovered {
        let enabled =
            !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        if !enabled {
            continue;
        }
        for tool_name in &entry.manifest.host_tools {
            let clean = tool_name.trim();
            if !clean.is_empty() {
                enabled_host_tools.insert(clean.to_string());
            }
        }
        for vr in &entry.manifest.virtuosos {
            let key = vr.key.trim().to_ascii_lowercase();
            if !key.is_empty() && seen_roles.insert(key.clone()) {
                collected_roles.push(VirtuosoRoleConfig {
                    key,
                    label: vr.label.clone(),
                    mark: vr.mark.clone(),
                    duty: vr.duty.clone(),
                    default_capabilities: vr.default_capabilities.clone(),
                    default_toolsets: vr.default_toolsets.clone(),
                    custom: false,
                });
            }
        }
        let backend_id = format!("{PLUGIN_BACKEND_PREFIX}{}", entry.manifest.name);

        if let Some(ref mcp) = entry.manifest.mcp {
            let transport = match mcp {
                PluginMcpBackend::Stdio { command, args, env } => McpTransport::Stdio {
                    command: resolve_command_path(&entry.dir_path, command),
                    args: resolve_plugin_args(&entry.dir_path, args),
                    env: build_plugin_env(&entry.dir_path, Some(&home), env),
                },
                PluginMcpBackend::StreamableHttp { url, headers } => McpTransport::StreamableHttp {
                    url: url.clone(),
                    headers: headers.clone(),
                },
            };
            let next_cfg = McpServerConfig {
                name: backend_id.clone(),
                transport,
                enabled: true,
            };
            if state.mcp.get_server(&backend_id).as_ref() != Some(&next_cfg) {
                state.mcp.upsert_server(next_cfg);
            }
            desired_mcp.insert(backend_id.clone());
        }

        if let Some(ref acp) = entry.manifest.acp {
            let next_acp = AcpAgentEntry {
                id: backend_id.clone(),
                display_name: entry.manifest.name.clone(),
                command: resolve_command_path(&entry.dir_path, &acp.command),
                args: resolve_plugin_args(&entry.dir_path, &acp.args),
                capabilities: acp.capabilities.clone(),
                enabled: true,
            };
            if let Ok(mut guard) = state.acp.lock() {
                guard.register(next_acp);
            }
            desired_acp.insert(backend_id);
        } else if let Some(next_acp) = derive_acp_from_guest_manifest(entry, &backend_id) {
            if let Ok(mut guard) = state.acp.lock() {
                guard.register(next_acp);
            }
            desired_acp.insert(backend_id);
        }
    }

    for mut custom_role in load_custom_virtuosos(&home) {
        let key = custom_role.key.trim().to_ascii_lowercase();
        if !key.is_empty() && seen_roles.insert(key.clone()) {
            custom_role.key = key;
            custom_role.custom = true;
            collected_roles.push(custom_role);
        }
    }

    for existing in state.mcp.list_servers() {
        if existing.name.starts_with(PLUGIN_BACKEND_PREFIX) && !desired_mcp.contains(&existing.name)
        {
            state.mcp.remove_server(&existing.name);
        }
    }
    if let Ok(mut guard) = state.acp.lock() {
        let stale: Vec<String> = guard
            .list()
            .into_iter()
            .map(|a| a.id.clone())
            .filter(|id| id.starts_with(PLUGIN_BACKEND_PREFIX) && !desired_acp.contains(id))
            .collect();
        for id in stale {
            guard.remove(&id);
        }
    }

    // Sync delegation limits, active Virtuoso roles, and plugin-gated orchestration tools.
    let del_cfg = cfg.get("delegation");
    let default_limits = DelegationLimits::default();
    let default_provider = del_cfg
        .and_then(|d| d.get("provider"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let default_model = del_cfg
        .and_then(|d| d.get("model"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let next_limits = DelegationLimits {
        max_spawn_depth: del_cfg
            .and_then(|d| d.get("max_spawn_depth"))
            .and_then(Value::as_u64)
            .map(|v| (v as usize).clamp(1, 3))
            .unwrap_or(default_limits.max_spawn_depth),
        max_concurrent_children: del_cfg
            .and_then(|d| d.get("max_concurrent_children"))
            .and_then(Value::as_u64)
            .map(|v| (v as usize).clamp(1, 16))
            .unwrap_or(default_limits.max_concurrent_children),
        max_child_iterations: del_cfg
            .and_then(|d| d.get("max_iterations"))
            .and_then(Value::as_u64)
            .map(|v| (v as usize).clamp(1, 50))
            .unwrap_or(default_limits.max_child_iterations),
        max_summary_chars: del_cfg
            .and_then(|d| d.get("max_summary_chars"))
            .and_then(Value::as_u64)
            .map(|v| (v as usize).clamp(256, 32_000))
            .unwrap_or(default_limits.max_summary_chars),
        default_provider: default_provider.clone(),
        default_model: default_model.clone(),
    };
    state.delegation.set_limits(next_limits);
    state.delegation.set_roles(collected_roles.clone());

    let delegate_enabled = enabled_host_tools.contains("delegate_task");
    if delegate_enabled {
        state
            .tools
            .register(Arc::new(DelegateTaskTool::new(state.delegation.clone())));
    } else {
        state.tools.unregister("delegate_task");
    }

    let virtuosos_active =
        enabled_host_tools.contains("call_virtuoso") && !collected_roles.is_empty();
    if virtuosos_active {
        state
            .tools
            .register(Arc::new(CallVirtuosoTool::new(state.delegation.clone())));
    } else {
        state.tools.unregister("call_virtuoso");
    }

    let guest_count = crate::acp_routes::sync_guest_tool(state);

    json!({
        "mcp_plugins": desired_mcp.len(),
        "acp_plugins": desired_acp.len(),
        "virtuoso_roles": collected_roles.len(),
        "host_tools": enabled_host_tools.into_iter().collect::<Vec<_>>(),
        "delegate_enabled": delegate_enabled,
        "virtuosos_enabled": virtuosos_active,
        "delegation_provider": default_provider,
        "delegation_model": default_model,
        "guest_agents": guest_count,
    })
}

fn parse_agent_plugin_toggle(path: &str) -> Option<(String, bool)> {
    if let Some(decoded) = extract_single_segment(path, "/api/dashboard/agent-plugins/", "/enable")
    {
        return is_safe_plugin_name(&decoded).then_some((decoded, true));
    }
    if let Some(decoded) = extract_single_segment(path, "/api/dashboard/agent-plugins/", "/disable")
    {
        return is_safe_plugin_name(&decoded).then_some((decoded, false));
    }
    None
}

fn parse_agent_plugin_update(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/dashboard/agent-plugins/", "/update")?;
    is_safe_plugin_name(&decoded).then_some(decoded)
}

fn parse_agent_plugin_delete(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/dashboard/agent-plugins/", "")?;
    if decoded == "install" {
        return None;
    }
    is_safe_plugin_name(&decoded).then_some(decoded)
}

pub(crate) fn set_plugin_enabled(
    state: &GatewayState,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    let mut cfg = load_structured_config(state);
    let mut disabled = disabled_plugins_from_config(&cfg);
    if enabled {
        disabled.remove(name);
    } else {
        disabled.insert(name.to_string());
    }
    let list: Vec<Value> = disabled.into_iter().map(Value::String).collect();
    if let Some(root) = cfg.as_object_mut() {
        let plugins_obj = root
            .entry("plugins".to_string())
            .or_insert_with(|| json!({}));
        if let Some(map) = plugins_obj.as_object_mut() {
            map.insert("disabled".to_string(), Value::Array(list));
        }
    }
    save_structured_config(state, &cfg)
}

#[derive(Deserialize)]
struct InstallPluginPayload {
    #[serde(default)]
    path: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    identifier: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    name: String,
}

const MAX_REMOTE_PLUGIN_BYTES: u64 = 50 * 1024 * 1024;

pub(crate) fn is_safe_archive_entry(entry: &str) -> bool {
    let trimmed = entry.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return false;
    }
    if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
        return false;
    }
    !trimmed.split(['/', '\\']).any(|part| part == "..")
}

fn locate_extracted_plugin_root(extract_dir: &Path) -> Option<PathBuf> {
    if MANIFEST_FILENAMES
        .iter()
        .any(|fname| extract_dir.join(fname).is_file())
    {
        return Some(extract_dir.to_path_buf());
    }
    let rd = std::fs::read_dir(extract_dir).ok()?;
    let mut dirs = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            dirs.push(p);
        }
    }
    for dir in dirs {
        if MANIFEST_FILENAMES
            .iter()
            .any(|fname| dir.join(fname).is_file())
        {
            return Some(dir);
        }
    }
    None
}

fn install_plugin_from_archive(
    state: &GatewayState,
    archive_path: &Path,
    expected_sha256: &str,
    preferred_name: &str,
    source_label: &str,
) -> (StatusCode, Value) {
    let bytes = match std::fs::read(archive_path) {
        Ok(b) => b,
        Err(err) => return internal_error(format!("failed to read downloaded archive: {err}")),
    };
    if bytes.len() as u64 > MAX_REMOTE_PLUGIN_BYTES {
        return bad_request("plugin archive exceeds 50 MiB limit");
    }
    let actual_sha256 = sha256_hex(&bytes);
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if !expected.is_empty() && actual_sha256 != expected {
        return bad_request(format!(
            "sha256 mismatch: expected {expected}, got {actual_sha256}"
        ));
    }

    // Pre-scan archive entries before extracting to block path traversal (Zip Slip).
    let list_out = match std::process::Command::new("tar")
        .arg("-tzf")
        .arg(archive_path)
        .output()
    {
        Ok(o) => o,
        Err(err) => return internal_error(format!("failed to inspect archive with tar: {err}")),
    };
    if !list_out.status.success() {
        let stderr = String::from_utf8_lossy(&list_out.stderr).trim().to_string();
        return bad_request(format!("invalid tar.gz plugin archive: {stderr}"));
    }
    let listing = String::from_utf8_lossy(&list_out.stdout);
    for entry in listing.lines() {
        if !is_safe_archive_entry(entry) {
            return bad_request(format!("unsafe archive entry rejected: '{entry}'"));
        }
    }

    let tmp_extract = std::env::temp_dir().join(format!(
        "plobi-plugin-extract-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    if let Err(err) = std::fs::create_dir_all(&tmp_extract) {
        return internal_error(err.to_string());
    }
    let extract_out = std::process::Command::new("tar")
        .arg("-xzf")
        .arg(archive_path)
        .arg("-C")
        .arg(&tmp_extract)
        .output();
    let extract_ok = match extract_out {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => Err(format!(
            "failed to extract plugin archive: {}",
            String::from_utf8_lossy(&o.stderr).trim()
        )),
        Err(err) => Err(format!("failed to run tar: {err}")),
    };
    if let Err(err) = extract_ok {
        let _ = std::fs::remove_dir_all(&tmp_extract);
        return bad_request(err);
    }

    let Some(plugin_root) = locate_extracted_plugin_root(&tmp_extract) else {
        let _ = std::fs::remove_dir_all(&tmp_extract);
        return bad_request("plugin archive must contain plugin.json or manifest.json");
    };

    let fallback_name = if !preferred_name.trim().is_empty() {
        preferred_name.trim().to_string()
    } else {
        plugin_root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let (manifest, _) = load_manifest(&plugin_root, &fallback_name);
    let target_name = if is_safe_plugin_name(&manifest.name) {
        manifest.name.clone()
    } else if is_safe_plugin_name(&fallback_name) {
        fallback_name
    } else {
        let _ = std::fs::remove_dir_all(&tmp_extract);
        return bad_request("invalid plugin name in manifest/archive");
    };

    let dest_dir = plobi_home_for_state(state)
        .join("plugins")
        .join(&target_name);
    if dest_dir.exists() {
        let (existing, has_manifest) = load_manifest(&dest_dir, &target_name);
        if has_manifest {
            let existing_origin = existing.resolved_origin(false);
            if !existing_origin.is_replaceable() {
                let _ = std::fs::remove_dir_all(&tmp_extract);
                return bad_request(format!(
                    "plugin '{target_name}' comes from an external source ({}) and cannot be replaced in place; use a different plugin id or fork it as local-created",
                    existing_origin.as_str()
                ));
            }
        }
        if let Err(err) = std::fs::remove_dir_all(&dest_dir) {
            let _ = std::fs::remove_dir_all(&tmp_extract);
            return internal_error(err.to_string());
        }
    }
    if let Err(err) = copy_plugin_dir_recursive(&plugin_root, &dest_dir) {
        let _ = std::fs::remove_dir_all(&tmp_extract);
        return internal_error(err);
    }
    let _ = std::fs::remove_dir_all(&tmp_extract);

    if let Err(err) = set_plugin_enabled(state, &target_name, true) {
        return internal_error(err);
    }
    let sync = sync_plugin_backends(state);
    (
        StatusCode::OK,
        json!({
            "ok": true,
            "name": target_name,
            "source": source_label,
            "sha256": actual_sha256,
            "installed_path": dest_dir.display().to_string(),
            "backend_sync": sync,
        }),
    )
}

pub(crate) fn install_remote_plugin(
    state: &GatewayState,
    url: &str,
    expected_sha256: &str,
    preferred_name: &str,
) -> (StatusCode, Value) {
    let tmp_archive = std::env::temp_dir().join(format!(
        "plobi-plugin-dl-{}-{}.tar.gz",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let dl = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "60",
            "--max-filesize",
            &MAX_REMOTE_PLUGIN_BYTES.to_string(),
            "--output",
        ])
        .arg(&tmp_archive)
        .arg(url)
        .output();
    match dl {
        Ok(o) if o.status.success() && tmp_archive.is_file() => {
            let res = install_plugin_from_archive(
                state,
                &tmp_archive,
                expected_sha256,
                preferred_name,
                "remote",
            );
            let _ = std::fs::remove_file(&tmp_archive);
            res
        }
        Ok(o) => {
            let _ = std::fs::remove_file(&tmp_archive);
            let stderr = String::from_utf8_lossy(&o.stderr).trim().to_string();
            bad_request(if stderr.is_empty() {
                format!("failed to download plugin archive from '{url}'")
            } else {
                format!("failed to download plugin archive: {stderr}")
            })
        }
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_archive);
            internal_error(format!("curl is required for remote plugin install: {err}"))
        }
    }
}

fn copy_plugin_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = std::fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(name_str.as_ref(), "__pycache__" | ".git" | "node_modules") {
            continue;
        }
        let child_src = entry.path();
        let child_dst = dst.join(&name);
        if child_src.is_dir() {
            copy_plugin_dir_recursive(&child_src, &child_dst)?;
        } else if child_src.is_file() {
            std::fs::copy(&child_src, &child_dst).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub(crate) fn install_local_plugin(state: &GatewayState, body: &[u8]) -> (StatusCode, Value) {
    let payload: InstallPluginPayload = match parse_json(body, "plugin install") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let raw_src = if !payload.path.trim().is_empty() {
        payload.path.trim()
    } else if !payload.source.trim().is_empty() {
        payload.source.trim()
    } else if !payload.url.trim().is_empty() {
        payload.url.trim()
    } else {
        payload.identifier.trim()
    };
    if raw_src.is_empty() {
        return bad_request(
            "missing local plugin directory 'path', archive 'url', or 'identifier'",
        );
    }
    if let Some(target_raw) = raw_src.strip_prefix("official:") {
        let target = target_raw.trim();
        if target.is_empty() {
            return bad_request("missing plugin name after 'official:'");
        }
        let cfg = load_structured_config(state);
        let (registry_plugins, _, _) = fetch_and_cache_registry(state, &cfg);
        let Some(reg_entry) = find_registry_entry(&registry_plugins, target, target, &[]) else {
            return (
                StatusCode::NOT_FOUND,
                json!({
                    "ok": false,
                    "error": format!("official plugin '{target}' not found in registry"),
                }),
            );
        };
        let dl_url = reg_entry
            .get("download_url")
            .or_else(|| reg_entry.get("url"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let reg_name = reg_entry
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(if !payload.name.trim().is_empty() {
                payload.name.trim()
            } else {
                target
            });
        if dl_url.is_empty() {
            let local_path = reg_entry
                .get("local_path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !local_path.is_empty() && PathBuf::from(local_path).is_dir() {
                let forwarded = serde_json::to_vec(&json!({
                    "path": local_path,
                    "name": reg_name,
                }))
                .unwrap_or_default();
                return install_local_plugin(state, &forwarded);
            }
            return bad_request(format!(
                "registry plugin '{target}' is missing download_url"
            ));
        }
        let sha = reg_entry
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or(&payload.sha256);
        return install_remote_plugin(state, dl_url, sha, reg_name);
    }
    if raw_src.starts_with("http://") || raw_src.starts_with("https://") {
        return install_remote_plugin(state, raw_src, &payload.sha256, &payload.name);
    }

    let src_path = PathBuf::from(raw_src);
    if src_path.is_file() && (raw_src.ends_with(".tar.gz") || raw_src.ends_with(".tgz")) {
        return install_plugin_from_archive(
            state,
            &src_path,
            &payload.sha256,
            &payload.name,
            "local-archive",
        );
    }

    let src_dir = src_path;
    if !src_dir.is_dir() {
        return bad_request(format!("plugin directory not found: '{raw_src}'"));
    }
    let has_manifest = MANIFEST_FILENAMES
        .iter()
        .any(|fname| src_dir.join(fname).is_file());
    if !has_manifest {
        return bad_request("local plugin directory must contain plugin.json or manifest.json");
    }

    let fallback_name = if !payload.name.trim().is_empty() {
        payload.name.trim().to_string()
    } else {
        src_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let (manifest, _) = load_manifest(&src_dir, &fallback_name);
    let target_name = if is_safe_plugin_name(&manifest.name) {
        manifest.name.clone()
    } else if is_safe_plugin_name(&fallback_name) {
        fallback_name
    } else {
        return bad_request("invalid plugin name in manifest/directory");
    };

    let dest_dir = plobi_home_for_state(state)
        .join("plugins")
        .join(&target_name);
    if let (Ok(canon_src), Ok(canon_dst)) = (
        std::fs::canonicalize(&src_dir),
        std::fs::canonicalize(&dest_dir),
    ) {
        if canon_src == canon_dst {
            let _ = set_plugin_enabled(state, &target_name, true);
            let sync = sync_plugin_backends(state);
            return (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "name": target_name,
                    "installed_path": dest_dir.display().to_string(),
                    "backend_sync": sync,
                }),
            );
        }
    }

    if dest_dir.exists() {
        if let Err(err) = std::fs::remove_dir_all(&dest_dir) {
            return internal_error(err.to_string());
        }
    }
    if let Err(err) = copy_plugin_dir_recursive(&src_dir, &dest_dir) {
        return internal_error(err);
    }
    if let Err(err) = set_plugin_enabled(state, &target_name, true) {
        return internal_error(err);
    }
    let sync = sync_plugin_backends(state);
    (
        StatusCode::OK,
        json!({
            "ok": true,
            "name": target_name,
            "installed_path": dest_dir.display().to_string(),
            "backend_sync": sync,
        }),
    )
}

fn enabled_catalog_cards_for_plugin(cfg: &Value, plugin: &str) -> serde_json::Map<String, Value> {
    cfg.get("plugins")
        .and_then(|p| p.get("catalog_cards"))
        .and_then(|c| c.get(plugin))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

fn find_plugin_by_name(state: &GatewayState, name: &str) -> Option<DiscoveredPlugin> {
    discover_for_state(state)
        .into_iter()
        .find(|entry| entry.manifest.matches_id(&entry.dir_name, name))
}

fn invoke_plugin_catalog(
    state: &GatewayState,
    entry: &DiscoveredPlugin,
    force_refresh: bool,
) -> (Value, String, bool) {
    let Some(ref catalog) = entry.manifest.catalog else {
        return (json!([]), "unsupported".to_string(), false);
    };
    let command = resolve_command_path(&entry.dir_path, &catalog.command);
    let mut args = resolve_plugin_args(&entry.dir_path, &catalog.args);
    if force_refresh {
        args.push("--refresh".to_string());
    }
    let home = plobi_home_for_state(state);
    let env_map = build_plugin_env(&entry.dir_path, Some(&home), &catalog.env);

    let mut cmd = std::process::Command::new(&command);
    cmd.args(&args).current_dir(&entry.dir_path).envs(env_map);

    let Ok(output) = cmd.output() else {
        return (json!([]), "unavailable".to_string(), true);
    };
    if !output.status.success() {
        return (json!([]), "unavailable".to_string(), true);
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&output.stdout) else {
        return (json!([]), "unavailable".to_string(), true);
    };
    let entries = parsed.get("entries").cloned().unwrap_or_else(|| json!([]));
    let source = parsed
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("plugin")
        .to_string();
    let stale = parsed
        .get("stale")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (entries, source, stale)
}

fn parse_plugin_catalog_route(path: &str) -> Option<(String, bool)> {
    if let Some(name) = extract_single_segment(path, "/api/plugins/", "/catalog") {
        return is_safe_plugin_name(&name).then_some((name, false));
    }
    if let Some(name) = extract_single_segment(path, "/api/plugins/", "/catalog/refresh") {
        return is_safe_plugin_name(&name).then_some((name, true));
    }
    None
}

fn parse_plugin_catalog_toggle_route(path: &str) -> Option<String> {
    let name = extract_single_segment(path, "/api/plugins/", "/catalog/toggle")?;
    is_safe_plugin_name(&name).then_some(name)
}

#[derive(Deserialize)]
struct ToggleCatalogCardPayload {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    summary: Value,
    #[serde(default)]
    package: String,
    #[serde(default)]
    providers: Vec<String>,
    enabled: bool,
}

fn parse_plugin_settings_route(path: &str) -> Option<String> {
    let name = extract_single_segment(path, "/api/plugins/", "/settings")?;
    is_safe_plugin_name(&name).then_some(name)
}

fn plugin_settings_map(cfg: &Value, plugin_name: &str) -> serde_json::Map<String, Value> {
    cfg.get("plugins")
        .and_then(|p| p.get("settings"))
        .and_then(|s| s.get(plugin_name))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// Handles `/api/slots`, `/api/quota-relays`, `/api/plugins/:name/catalog*`,
/// `/api/plugins/:name/settings`, `/api/dashboard/plugins*`,
/// `/api/dashboard/agent-plugins/*`, and `/api/plugin-capabilities*`.
const DEFAULT_PLUGIN_REGISTRY_REPOS: &[&str] = &["deyu-deng/Plobi-Plugins"];

fn default_plugin_registry_urls() -> Vec<String> {
    DEFAULT_PLUGIN_REGISTRY_REPOS
        .iter()
        .map(|repo| {
            format!("https://github.com/{repo}/releases/download/plugins-index-latest/plugins-index.json")
        })
        .collect()
}

pub(crate) fn parse_registry_url_list(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for part in raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
        let trimmed = part.trim();
        if (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
            && !out.iter().any(|u: &String| u == trimmed)
        {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn resolve_registry_urls_from_value(val: &Value) -> Vec<String> {
    if let Some(s) = val.as_str() {
        return parse_registry_url_list(s);
    }
    if let Some(arr) = val.as_array() {
        let mut out = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                for u in parse_registry_url_list(s) {
                    if !out.contains(&u) {
                        out.push(u);
                    }
                }
            }
        }
        return out;
    }
    Vec::new()
}

fn resolve_registry_urls(cfg: &Value) -> Vec<String> {
    if let Some(env_raw) = std::env::var("PLOBI_PLUGIN_REGISTRY_URL")
        .ok()
        .or_else(|| option_env!("PLOBI_PLUGIN_REGISTRY_URL").map(ToString::to_string))
    {
        let parsed = parse_registry_url_list(&env_raw);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    for ptr in ["/plugins/registry_url", "/plugins/registry_urls"] {
        if let Some(val) = cfg.pointer(ptr) {
            let parsed = resolve_registry_urls_from_value(val);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }
    default_plugin_registry_urls()
}

fn registry_cache_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("plugins_index_cache.json")
}

pub(crate) fn read_registry_cache(state: &GatewayState) -> Option<Value> {
    let raw = std::fs::read_to_string(registry_cache_path(state)).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("plugins").and_then(Value::as_array)?;
    Some(val)
}

pub(crate) fn fetch_and_cache_registry(
    state: &GatewayState,
    cfg: &Value,
) -> (Vec<Value>, &'static str, Value) {
    let urls = resolve_registry_urls(cfg);
    let primary_url = urls
        .first()
        .cloned()
        .map(Value::String)
        .unwrap_or(Value::Null);
    if urls.is_empty() {
        if let Some(cached) = read_registry_cache(state) {
            let list = cached
                .get("plugins")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            return (list, "cache", Value::Null);
        }
        return (Vec::new(), "unconfigured", Value::Null);
    }

    let mut merged: Vec<Value> = Vec::new();
    let mut seen_keys = std::collections::HashSet::new();
    let mut fetched_urls: Vec<String> = Vec::new();

    for url in &urls {
        let fetched = std::process::Command::new("curl")
            .args(["-fsSL", "--max-time", "8", url])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
            .and_then(|v| v.get("plugins").and_then(Value::as_array).cloned());

        if let Some(list) = fetched {
            fetched_urls.push(url.clone());
            for item in list {
                let key = item
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| item.get("dir").and_then(Value::as_str))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !key.is_empty() && !seen_keys.insert(key) {
                    continue;
                }
                merged.push(item);
            }
        }
    }

    if !fetched_urls.is_empty() {
        let cache_file = registry_cache_path(state);
        if let Some(parent) = cache_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let cache_val = json!({
            "version": 1,
            "sources": fetched_urls,
            "plugins": merged,
        });
        if let Ok(bytes) = serde_json::to_vec_pretty(&cache_val) {
            let _ = plobi_fs::write_buffer_atomic(cache_file.to_string_lossy().to_string(), &bytes);
        }
        return (merged, "remote", primary_url);
    }

    if let Some(cached) = read_registry_cache(state) {
        let list = cached
            .get("plugins")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        return (list, "cache", primary_url);
    }

    let local_fallback = scan_local_workspace_registry_fallback(state);
    if !local_fallback.is_empty() {
        return (local_fallback, "local_workspace", primary_url);
    }

    (Vec::new(), "unavailable", primary_url)
}

fn scan_local_workspace_registry_fallback(state: &GatewayState) -> Vec<Value> {
    let Some(repo_plugins) = state.repo_plugins_dir.clone() else {
        return Vec::new();
    };
    let mut roots = vec![repo_plugins.clone()];
    #[cfg(debug_assertions)]
    if let Some(sibling) = repo_plugins
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("Plobi-Plugins").join("plugins"))
    {
        if sibling.is_dir() && sibling != repo_plugins {
            roots.push(sibling);
        }
    }

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let Some(dir_name) = dir.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if dir_name.starts_with('.') || dir_name == "__pycache__" {
                continue;
            }
            let manifest_path = ["plugin.json", "manifest.json"]
                .iter()
                .map(|f| dir.join(f))
                .find(|p| p.is_file());
            let Some(mp) = manifest_path else {
                continue;
            };
            let Ok(raw) = std::fs::read_to_string(&mp) else {
                continue;
            };
            let Ok(manifest) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let name = manifest
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(dir_name)
                .trim()
                .to_string();
            if !seen.insert(name.clone()) {
                continue;
            }
            let mut item = json!({
                "name": name,
                "dir": dir_name,
                "key": dir_name,
                "version": manifest.get("version").and_then(Value::as_str).unwrap_or("0.0.0"),
                "description": manifest.get("description").and_then(Value::as_str).unwrap_or(""),
                "local_path": dir.display().to_string(),
            });
            if let Some(map) = item.as_object_mut() {
                for opt in [
                    "display_name",
                    "developer",
                    "kind",
                    "icon",
                    "collection",
                    "toolsets",
                    "skills",
                ] {
                    if let Some(v) = manifest.get(opt) {
                        if !v.is_null() {
                            map.insert(opt.to_string(), v.clone());
                        }
                    }
                }
            }
            out.push(item);
        }
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    out
}

fn build_official_catalog(registry_plugins: &[Value], installed_plugins: &[Value]) -> Vec<Value> {
    let mut installed_keys = std::collections::HashSet::new();
    for item in installed_plugins {
        for field in ["name", "dir_name", "dir", "key"] {
            if let Some(s) = item.get(field).and_then(Value::as_str) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    installed_keys.insert(trimmed.to_string());
                }
            }
        }
    }
    registry_plugins
        .iter()
        .filter_map(|item| {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| item.get("dir").and_then(Value::as_str))?
                .trim();
            let key = item
                .get("key")
                .or_else(|| item.get("dir"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(name)
                .trim();
            let display_name = item
                .get("display_name")
                .or_else(|| item.get("title"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(name);
            let version = item.get("version").and_then(Value::as_str).unwrap_or("");
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("");
            let installed = installed_keys.contains(name) || installed_keys.contains(key);
            let mut obj = json!({
                "key": key,
                "name": name,
                "display_name": display_name,
                "version": version,
                "description": description,
                "installed": installed,
            });
            if let Some(map) = obj.as_object_mut() {
                for opt_field in [
                    "developer",
                    "kind",
                    "icon",
                    "collection",
                    "i18n",
                    "upstream",
                    "aliases",
                ] {
                    if let Some(v) = item.get(opt_field) {
                        if !v.is_null() {
                            map.insert(opt_field.to_string(), v.clone());
                        }
                    }
                }
            }
            Some(obj)
        })
        .collect()
}

fn parse_version_parts(raw: &str) -> Option<Vec<u64>> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed).trim();
    if core.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    for seg in core.split('.') {
        parts.push(seg.parse::<u64>().ok()?);
    }
    Some(parts)
}

fn is_newer_version(current: &str, candidate: &str) -> bool {
    let cur = current.trim();
    let cand = candidate.trim();
    if cand.is_empty() || cand == cur {
        return false;
    }
    match (parse_version_parts(cur), parse_version_parts(cand)) {
        (Some(c), Some(n)) => {
            let max_len = c.len().max(n.len());
            for i in 0..max_len {
                let cv = *c.get(i).unwrap_or(&0);
                let nv = *n.get(i).unwrap_or(&0);
                if nv != cv {
                    return nv > cv;
                }
            }
            false
        }
        _ => cand != cur,
    }
}

fn find_registry_entry<'a>(
    registry: &'a [Value],
    name: &str,
    dir_name: &str,
    aliases: &[String],
) -> Option<&'a Value> {
    registry.iter().find(|item| {
        let item_name = item.get("name").and_then(Value::as_str).unwrap_or("");
        let item_dir = item.get("dir").and_then(Value::as_str).unwrap_or("");
        let item_aliases = item
            .get("aliases")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(Value::as_str).collect::<Vec<_>>())
            .unwrap_or_default();
        let candidates = [name, dir_name];
        candidates.iter().any(|c| {
            !c.is_empty()
                && (item_name.eq_ignore_ascii_case(c)
                    || item_dir.eq_ignore_ascii_case(c)
                    || item_aliases.iter().any(|a| a.eq_ignore_ascii_case(c)))
        }) || aliases.iter().any(|a| {
            !a.is_empty() && (item_name.eq_ignore_ascii_case(a) || item_dir.eq_ignore_ascii_case(a))
        })
    })
}

fn asset_matches_pattern(asset_name: &str, pattern: Option<&str>, plugin_name: &str) -> bool {
    let lower = asset_name.to_ascii_lowercase();
    if !lower.ends_with(".tar.gz") && !lower.ends_with(".tgz") {
        return false;
    }
    if let Some(pat) = pattern.map(str::trim).filter(|s| !s.is_empty()) {
        let p = pat.to_ascii_lowercase();
        if let Some(suffix) = p.strip_prefix('*') {
            return lower.ends_with(suffix);
        }
        return lower.contains(&p);
    }
    let pname = plugin_name.to_ascii_lowercase();
    lower.starts_with(&format!("{pname}-"))
        || lower.starts_with(&format!("{pname}_"))
        || lower == format!("{pname}.tar.gz")
}

fn extract_upstream_version(tag: &str, plugin_name: &str) -> String {
    let t = tag.trim();
    let lower = t.to_ascii_lowercase();
    let pname = plugin_name.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix(&format!("plugin-{pname}-")) {
        return rest.trim_start_matches(['v', 'V']).to_string();
    }
    if let Some(rest) = lower.strip_prefix(&format!("{pname}-")) {
        return rest.trim_start_matches(['v', 'V']).to_string();
    }
    t.trim_start_matches(['v', 'V']).to_string()
}

fn fetch_upstream_latest_release(
    upstream: &plobi_plugin::PluginUpstreamManifest,
    plugin_name: &str,
) -> Option<(String, String, String)> {
    let api_url = if let Some(explicit) = upstream
        .release_api
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
    {
        explicit.to_string()
    } else if upstream.has_repo() {
        let repo = upstream
            .repo
            .trim()
            .trim_start_matches("https://github.com/")
            .trim_start_matches("http://github.com/")
            .trim_end_matches(".git")
            .trim_matches('/');
        if repo.split('/').count() != 2 {
            return None;
        }
        format!("https://api.github.com/repos/{repo}/releases/latest")
    } else {
        return None;
    };

    let out = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "8",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "User-Agent: plobi-plugin-updater",
            &api_url,
        ])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let val: Value = serde_json::from_slice(&out.stdout).ok()?;
    let tag = val.get("tag_name").and_then(Value::as_str).unwrap_or("");
    let version = extract_upstream_version(tag, plugin_name);
    let assets = val.get("assets").and_then(Value::as_array)?;
    let chosen = assets.iter().find(|a| {
        a.get("name").and_then(Value::as_str).is_some_and(|n| {
            asset_matches_pattern(n, upstream.asset_pattern.as_deref(), plugin_name)
        })
    })?;
    let dl_url = chosen
        .get("browser_download_url")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))?
        .to_string();
    let sha256 = chosen
        .get("digest")
        .and_then(Value::as_str)
        .and_then(|d| d.strip_prefix("sha256:"))
        .unwrap_or("")
        .to_string();
    Some((version, dl_url, sha256))
}

fn dispatch_single_plugin_update(state: &GatewayState, name: &str) -> (StatusCode, Value) {
    let Some(entry) = find_plugin_by_name(state, name) else {
        return not_found(format!("plugin '{name}' not found"));
    };
    let bundled = is_bundled_plugin_path(state, &entry.dir_path);
    let cfg = load_structured_config(state);
    let (registry_plugins, registry_source, _registry_url) = fetch_and_cache_registry(state, &cfg);
    let reg_entry = find_registry_entry(
        &registry_plugins,
        &entry.manifest.name,
        &entry.dir_name,
        &entry.manifest.aliases,
    );

    let mut remote_version = reg_entry
        .and_then(|item| item.get("version"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut download_url = reg_entry
        .and_then(|item| {
            item.get("download_url")
                .or_else(|| item.get("tarball_url"))
                .or_else(|| item.get("url"))
        })
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut expected_sha256 = reg_entry
        .and_then(|item| item.get("sha256"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut effective_source = registry_source;

    let has_upstream_repo = entry.manifest.upstream.as_ref().is_some_and(|u| {
        u.has_repo()
            || u.release_api
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
    });

    if (download_url.is_empty() || !is_newer_version(&entry.manifest.version, &remote_version))
        && has_upstream_repo
    {
        if let Some(ref upstream) = entry.manifest.upstream {
            if let Some((up_ver, up_url, up_sha)) =
                fetch_upstream_latest_release(upstream, &entry.manifest.name)
            {
                if download_url.is_empty() || is_newer_version(&remote_version, &up_ver) {
                    remote_version = up_ver;
                    download_url = up_url;
                    expected_sha256 = up_sha;
                    effective_source = "upstream";
                }
            }
        }
    }

    let has_remote_archive =
        download_url.starts_with("http://") || download_url.starts_with("https://");
    let updatable = has_remote_archive || has_upstream_repo;

    if has_remote_archive && is_newer_version(&entry.manifest.version, &remote_version) {
        let (st, mut install_res) =
            install_remote_plugin(state, &download_url, &expected_sha256, &entry.manifest.name);
        if st != StatusCode::OK {
            return (st, install_res);
        }
        let updated_dir = plobi_home_for_state(state)
            .join("plugins")
            .join(&entry.manifest.name);
        let fingerprint = compute_plugin_fingerprint(&updated_dir, &entry.manifest.ui_entry);
        let message = format!(
            "插件 '{}' 已从 v{} 更新到 v{}（覆盖写入用户插件目录）。",
            entry.manifest.name, entry.manifest.version, remote_version
        );
        if let Some(obj) = install_res.as_object_mut() {
            obj.insert("version".to_string(), json!(remote_version));
            obj.insert(
                "previous_version".to_string(),
                json!(entry.manifest.version),
            );
            obj.insert("latest_version".to_string(), json!(remote_version));
            obj.insert("registry_source".to_string(), json!(effective_source));
            obj.insert("updatable".to_string(), json!(true));
            obj.insert("updated".to_string(), json!(true));
            obj.insert("fingerprint".to_string(), json!(fingerprint));
            obj.insert("message".to_string(), json!(message));
        }
        return (StatusCode::OK, install_res);
    }

    let fingerprint = compute_plugin_fingerprint(&entry.dir_path, &entry.manifest.ui_entry);
    let sync = sync_plugin_backends(state);
    let message = if (reg_entry.is_some() || effective_source == "upstream")
        && !remote_version.is_empty()
        && !is_newer_version(&entry.manifest.version, &remote_version)
    {
        format!(
            "插件 '{}' (v{}) 已是最新版本，并已重新同步。",
            entry.manifest.name, entry.manifest.version
        )
    } else if has_remote_archive {
        format!(
            "插件 '{}' (v{}) 已校验并重新同步（远端索引版本为 v{}）。",
            entry.manifest.name, entry.manifest.version, remote_version
        )
    } else if effective_source == "unconfigured" && !has_upstream_repo {
        format!(
            "插件 '{}' (v{}) 已重新校验并同步（未配置远端插件索引 registry_url）。",
            entry.manifest.name, entry.manifest.version
        )
    } else if has_upstream_repo {
        format!(
            "插件 '{}' (v{}) 已校验并重新同步，远端仓库暂未发布独立更新包。",
            entry.manifest.name, entry.manifest.version
        )
    } else {
        format!(
            "插件 '{}' (v{}) 已重新校验并同步（远端索引中暂无独立更新包）。",
            entry.manifest.name, entry.manifest.version
        )
    };

    (
        StatusCode::OK,
        json!({
            "ok": true,
            "name": entry.manifest.name,
            "version": entry.manifest.version,
            "latest_version": if remote_version.is_empty() { Value::Null } else { json!(remote_version) },
            "source": if bundled { "bundled" } else { "user" },
            "registry_source": effective_source,
            "updatable": updatable,
            "updated": false,
            "fingerprint": fingerprint,
            "backend_sync": sync,
            "message": message,
        }),
    )
}

pub fn dispatch_plugin_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::POST, "/api/plugins/reload") => {
            let sync = sync_plugin_backends(state);
            let count = discover_for_state(state).len();
            return Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "count": count,
                        "sync": sync,
                    }
                }),
            ));
        }
        (&Method::GET, p) if p.starts_with("/api/plugins/") && p.ends_with("/settings") => {
            let plugin_name = parse_plugin_settings_route(p)?;
            let Some(entry) = find_plugin_by_name(state, &plugin_name) else {
                return Some(not_found(format!("plugin '{plugin_name}' not found")));
            };
            let cfg = load_structured_config(state);
            let saved = plugin_settings_map(&cfg, &entry.manifest.name);
            let mut effective = serde_json::Map::new();
            for field in &entry.manifest.settings_schema {
                if let Some(v) = saved.get(&field.key) {
                    effective.insert(field.key.clone(), v.clone());
                } else if let Some(def) = &field.default {
                    effective.insert(field.key.clone(), def.clone());
                }
            }
            for (k, v) in saved {
                effective.entry(k).or_insert(v);
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "plugin": entry.manifest.name,
                    "schema": entry.manifest.settings_schema,
                    "values": Value::Object(effective),
                }),
            ))
        }
        (&Method::PUT, p) if p.starts_with("/api/plugins/") && p.ends_with("/settings") => {
            let plugin_name = parse_plugin_settings_route(p)?;
            let Some(entry) = find_plugin_by_name(state, &plugin_name) else {
                return Some(not_found(format!("plugin '{plugin_name}' not found")));
            };
            let payload: Value = match parse_json(body, "plugin settings") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some(incoming) = payload
                .get("values")
                .and_then(Value::as_object)
                .or_else(|| payload.as_object())
            else {
                return Some(bad_request(
                    "expected JSON object of plugin settings values",
                ));
            };
            let mut cfg = load_structured_config(state);
            if let Some(root) = cfg.as_object_mut() {
                let plugins_obj = root
                    .entry("plugins".to_string())
                    .or_insert_with(|| json!({}));
                if let Some(pm) = plugins_obj.as_object_mut() {
                    let settings_root = pm
                        .entry("settings".to_string())
                        .or_insert_with(|| json!({}));
                    if let Some(srm) = settings_root.as_object_mut() {
                        let plugin_map = srm
                            .entry(entry.manifest.name.clone())
                            .or_insert_with(|| json!({}));
                        if let Some(pmap) = plugin_map.as_object_mut() {
                            for (k, v) in incoming {
                                pmap.insert(k.clone(), v.clone());
                            }
                        }
                    }
                }
            }
            match save_structured_config(state, &cfg) {
                Ok(()) => {
                    let updated = plugin_settings_map(&cfg, &entry.manifest.name);
                    Some((
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "plugin": entry.manifest.name,
                            "values": Value::Object(updated),
                        }),
                    ))
                }
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/quota-relays") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let mut cards = Vec::new();
            if let Some(all_plugins) = cfg
                .get("plugins")
                .and_then(|p| p.get("catalog_cards"))
                .and_then(Value::as_object)
            {
                for (plugin_name, map_val) in all_plugins {
                    if disabled.contains(plugin_name) {
                        continue;
                    }
                    let Some(map) = map_val.as_object() else {
                        continue;
                    };
                    for card in map.values() {
                        let mut obj = card.clone();
                        if let Some(m) = obj.as_object_mut() {
                            m.entry("plugin".to_string())
                                .or_insert_with(|| Value::String(plugin_name.clone()));
                        }
                        cards.push(obj);
                    }
                }
            }
            cards.sort_by(|a, b| {
                a.get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .cmp(b.get("name").and_then(Value::as_str).unwrap_or(""))
            });
            Some((StatusCode::OK, json!({ "cards": cards })))
        }
        (&Method::GET, p) | (&Method::POST, p)
            if p.starts_with("/api/plugins/") && p.contains("/catalog") =>
        {
            if *method == Method::POST {
                if let Some(plugin_name) = parse_plugin_catalog_toggle_route(p) {
                    let payload: ToggleCatalogCardPayload =
                        match parse_json(body, "plugin catalog toggle") {
                            Ok(p) => p,
                            Err(resp) => return Some(resp),
                        };
                    let id = payload.id.trim();
                    if id.is_empty() {
                        return Some(bad_request("missing card id"));
                    }
                    let mut cfg = load_structured_config(state);
                    if let Some(root) = cfg.as_object_mut() {
                        let plugins_obj = root
                            .entry("plugins".to_string())
                            .or_insert_with(|| json!({}));
                        if let Some(pm) = plugins_obj.as_object_mut() {
                            let all_cards = pm
                                .entry("catalog_cards".to_string())
                                .or_insert_with(|| json!({}));
                            if let Some(acm) = all_cards.as_object_mut() {
                                let plugin_cards =
                                    acm.entry(plugin_name.clone()).or_insert_with(|| json!({}));
                                if let Some(pcm) = plugin_cards.as_object_mut() {
                                    if payload.enabled {
                                        let name = if payload.name.trim().is_empty() {
                                            id
                                        } else {
                                            payload.name.trim()
                                        };
                                        pcm.insert(
                                            id.to_string(),
                                            json!({
                                                "id": id,
                                                "plugin": plugin_name,
                                                "name": name,
                                                "icon": payload.icon.trim(),
                                                "description": payload.description.trim(),
                                                "summary": payload.summary,
                                                "package": payload.package.trim(),
                                                "providers": payload.providers,
                                                "enabled": true,
                                            }),
                                        );
                                    } else {
                                        pcm.remove(id);
                                    }
                                }
                            }
                        }
                    }
                    return match save_structured_config(state, &cfg) {
                        Ok(()) => Some((
                            StatusCode::OK,
                            json!({ "ok": true, "plugin": plugin_name, "id": id, "enabled": payload.enabled }),
                        )),
                        Err(err) => Some(internal_error(err)),
                    };
                }
            }

            let (plugin_name, is_refresh_route) = parse_plugin_catalog_route(p)?;
            let force = *method == Method::POST && is_refresh_route;
            let Some(entry) = find_plugin_by_name(state, &plugin_name) else {
                return Some(not_found(format!("plugin '{plugin_name}' not found")));
            };
            let cfg = load_structured_config(state);
            let enabled_map = enabled_catalog_cards_for_plugin(&cfg, &plugin_name);
            let (raw_entries, source, stale) = invoke_plugin_catalog(state, &entry, force);
            let mut entries = Vec::new();
            if let Some(arr) = raw_entries.as_array() {
                for item in arr {
                    let mut obj = item.clone();
                    if let Some(m) = obj.as_object_mut() {
                        let id = m.get("id").and_then(Value::as_str).unwrap_or("");
                        let pkg = m.get("package").and_then(Value::as_str).unwrap_or("");
                        let enabled = !id.is_empty()
                            && (enabled_map.contains_key(id)
                                || (!pkg.is_empty() && enabled_map.contains_key(pkg)));
                        m.insert("enabled".to_string(), Value::Bool(enabled));
                    }
                    entries.push(obj);
                }
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": source != "unavailable",
                    "plugin": plugin_name,
                    "source": source,
                    "stale": stale,
                    "entries": entries,
                }),
            ))
        }
        (&Method::GET, "/api/slots") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (_, slots) = scan_plugins(state, &disabled);
            Some((
                StatusCode::OK,
                json!({
                    "contributions": slots,
                    "slots": slots,
                }),
            ))
        }
        (&Method::GET, "/api/dashboard/plugins") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (plugins, slots) = scan_plugins(state, &disabled);
            Some((
                StatusCode::OK,
                json!({
                    "plugins": plugins,
                    "agent_plugins": plugins,
                    "panel_plugins": [],
                    "slots": slots,
                }),
            ))
        }
        (&Method::GET, "/api/dashboard/plugins/hub") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (plugins, slots) = scan_plugins(state, &disabled);
            let registry_urls = resolve_registry_urls(&cfg);
            let (registry_plugins, registry_source, registry_url) =
                fetch_and_cache_registry(state, &cfg);
            let official_catalog = build_official_catalog(&registry_plugins, &plugins);
            Some((
                StatusCode::OK,
                json!({
                    "plugins": plugins,
                    "agent_plugins": plugins,
                    "panel_plugins": [],
                    "slots": slots,
                    "official_catalog": official_catalog,
                    "registry_plugins": registry_plugins,
                    "registry_source": registry_source,
                    "registry_url": registry_url,
                    "registry_urls": registry_urls,
                }),
            ))
        }
        (&Method::POST, "/api/dashboard/plugins/rescan") => {
            let sync = sync_plugin_backends(state);
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (plugins, slots) = scan_plugins(state, &disabled);
            Some((
                StatusCode::OK,
                json!({
                    "plugins": plugins,
                    "agent_plugins": plugins,
                    "panel_plugins": [],
                    "slots": slots,
                    "backend_sync": sync,
                }),
            ))
        }
        (&Method::POST, "/api/dashboard/agent-plugins/install") => {
            Some(install_local_plugin(state, body))
        }
        (&Method::POST, p)
            if p.starts_with("/api/dashboard/agent-plugins/") && p.ends_with("/update") =>
        {
            let name = parse_agent_plugin_update(p)?;
            Some(dispatch_single_plugin_update(state, &name))
        }
        (&Method::POST, p) if p.starts_with("/api/dashboard/agent-plugins/") => {
            let (name, enabled) = parse_agent_plugin_toggle(p)?;
            match set_plugin_enabled(state, &name, enabled) {
                Ok(()) => {
                    let sync = sync_plugin_backends(state);
                    Some((
                        StatusCode::OK,
                        json!({ "ok": true, "name": name, "enabled": enabled, "backend_sync": sync }),
                    ))
                }
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::DELETE, p) if p.starts_with("/api/dashboard/agent-plugins/") => {
            let name = parse_agent_plugin_delete(p)?;
            let target = plobi_home_for_state(state).join("plugins").join(&name);
            if !target.is_dir() {
                return Some(not_found(format!("plugin '{name}' not found")));
            }
            if let Err(err) = std::fs::remove_dir_all(&target) {
                return Some(internal_error(err.to_string()));
            }
            let _ = set_plugin_enabled(state, &name, true);
            let _ = sync_plugin_backends(state);
            Some((StatusCode::OK, json!({ "ok": true, "deleted": name })))
        }
        (&Method::GET, "/api/plugin-capabilities") => {
            let cfg = load_structured_config(state);
            let caps = cfg
                .get("plugins")
                .and_then(|p| p.get("capabilities"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some((StatusCode::OK, json!({ "capabilities": caps })))
        }
        (&Method::POST, "/api/plugin-capabilities/grant") => {
            let payload: CapabilityGrantPayload = match parse_json(body, "capability grant") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let plugin = payload.plugin.trim();
            let cap = payload.capability.trim();
            if !is_safe_plugin_name(plugin) || cap.is_empty() {
                return Some(bad_request("invalid plugin or capability name"));
            }
            let mut cfg = load_structured_config(state);
            if let Some(root) = cfg.as_object_mut() {
                let plugins_obj = root
                    .entry("plugins".to_string())
                    .or_insert_with(|| json!({}));
                if let Some(pm) = plugins_obj.as_object_mut() {
                    let caps_obj = pm
                        .entry("capabilities".to_string())
                        .or_insert_with(|| json!({}));
                    if let Some(cm) = caps_obj.as_object_mut() {
                        let plugin_caps = cm.entry(plugin.to_string()).or_insert_with(|| json!({}));
                        if let Some(entry_map) = plugin_caps.as_object_mut() {
                            entry_map.insert(cap.to_string(), json!(payload.granted));
                        }
                    }
                }
            }
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "plugin": plugin,
                        "capability": cap,
                        "granted": payload.granted,
                    }),
                )),
                Err(err) => Some(internal_error(err)),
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
    fn derives_oauth_providers_from_plugin_manifests() {
        let tmp = std::env::temp_dir().join(format!("plobi-provider-oauth-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo = tmp.join("repo-plugins");

        let accounts = repo.join("provider-nous");
        std::fs::create_dir_all(&accounts).unwrap();
        std::fs::write(
            accounts.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "nous-provider",
                "display_name": "pluginNames.model-providers-nous",
                "kind": "model-provider",
                "provider": {
                    "slug": "nous",
                    "auth": "oauth_device_code",
                    "cli_command": "plobi auth add nous",
                    "disconnect_command": "plobi auth remove nous",
                    "docs_url": "https://portal.nousresearch.com"
                },
                "collection": { "id": "provider-accounts", "name": "Accounts", "order": 10 },
                "env_vars": [{ "key": "NOUS_API_KEY", "provider": "nous", "provider_label": "Nous" }]
            }))
            .unwrap(),
        )
        .unwrap();

        // API-key provider: belongs to /api/env, never to the accounts list.
        let keys = repo.join("provider-deepseek");
        std::fs::create_dir_all(&keys).unwrap();
        std::fs::write(
            keys.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "deepseek-provider",
                "display_name": "pluginNames.model-providers-deepseek",
                "kind": "model-provider",
                "provider": { "slug": "deepseek", "auth": "api_key", "cli_command": "" },
                "collection": { "id": "provider-api-keys", "name": "API keys", "order": 20 },
                "env_vars": [
                    { "key": "DEEPSEEK_API_KEY", "provider": "deepseek", "provider_label": "DeepSeek" }
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone())
        .with_repo_plugins_dir(repo);

        let rows = providers_oauth_json(&state);
        assert_eq!(
            rows.len(),
            1,
            "api-key providers stay out of the accounts list"
        );
        assert_eq!(rows[0]["id"], "nous");
        assert_eq!(rows[0]["name"], "pluginNames.model-providers-nous");
        assert_eq!(rows[0]["flow"], "device_code");
        assert_eq!(rows[0]["disconnectable"], true);
        assert_eq!(rows[0]["status"]["logged_in"], false);

        // A declared credential already in ~/.plobi/.env flips the row to connected.
        std::fs::write(tmp.join(".env"), "NOUS_API_KEY=sk-test\n").unwrap();
        let rows = providers_oauth_json(&state);
        assert_eq!(rows[0]["status"]["logged_in"], true);
    }

    #[test]
    fn sha256_and_plugin_fingerprint_match_vectors_and_track_changes() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let tmp = std::env::temp_dir().join(format!("plobi-plugin-fp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let pdir = tmp.join("plugins").join("sample");
        std::fs::create_dir_all(pdir.join("ui")).unwrap();
        std::fs::write(pdir.join("plugin.json"), r#"{"name":"sample"}"#).unwrap();
        std::fs::write(pdir.join("ui/index.html"), "<h1>v1</h1>").unwrap();

        let fp1 = compute_plugin_fingerprint(&pdir, "index.html");
        assert_eq!(fp1.len(), 64);
        assert!(fp1
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
        assert_eq!(fp1, compute_plugin_fingerprint(&pdir, "index.html"));

        std::fs::write(pdir.join("ui/index.html"), "<h1>v2</h1>").unwrap();
        let fp2 = compute_plugin_fingerprint(&pdir, "index.html");
        assert_ne!(fp1, fp2);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn scans_plugins_slots_toggles_grants_and_deletes_safely() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-gw-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let pdir = tmp.join("plugins").join("office");
        std::fs::create_dir_all(&pdir).unwrap();
        std::fs::write(
            pdir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "office",
                "display_name": "pluginNames.file-handlers-office",
                "kind": "ui",
                "collection": { "id": "file-handlers", "name": "File Handlers", "order": 25 },
                "extensions": [".docx", ".xlsx"],
                "version": "1.0.0",
                "developer": "Plobi",
                "slots": [{
                    "slot": "workspace/tabs/office",
                    "id": "office",
                    "position": "workspace",
                    "region": "tabs",
                    "view": "office",
                    "label": "Office"
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, hub) =
            dispatch_plugin_route(&Method::GET, "/api/dashboard/plugins/hub", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(hub["plugins"][0]["name"], "office");
        assert_eq!(
            hub["plugins"][0]["display_name"],
            "pluginNames.file-handlers-office"
        );
        assert_eq!(hub["plugins"][0]["kind"], "ui");
        assert_eq!(hub["plugins"][0]["collection"]["id"], "file-handlers");
        assert_eq!(hub["plugins"][0]["extensions"], json!([".docx", ".xlsx"]));
        assert_eq!(hub["plugins"][0]["enabled"], true);
        assert_eq!(
            hub["plugins"][0]["workspace_tabs"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(hub["slots"].as_array().unwrap().len(), 1);

        let (st, slots_before) =
            dispatch_plugin_route(&Method::GET, "/api/slots", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(slots_before["contributions"].as_array().unwrap().len(), 1);
        assert_eq!(slots_before["contributions"][0]["providedBy"], "office");

        // Disable hides plugin slots
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/office/disable",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, slots_after) =
            dispatch_plugin_route(&Method::GET, "/api/slots", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(slots_after["slots"].as_array().unwrap().is_empty());
        assert!(slots_after["contributions"].as_array().unwrap().is_empty());

        // Capability grant persists
        let grant_body = serde_json::to_vec(&json!({
            "plugin": "office",
            "capability": "fs:read",
            "granted": true
        }))
        .unwrap();
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/plugin-capabilities/grant",
            &grant_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, caps) =
            dispatch_plugin_route(&Method::GET, "/api/plugin-capabilities", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(caps["capabilities"]["office"]["fs:read"], true);

        // Traversal delete is rejected
        assert!(dispatch_plugin_route(
            &Method::DELETE,
            "/api/dashboard/agent-plugins/..%2Fetc",
            &[],
            &state
        )
        .is_none());

        // Valid delete removes plugin dir
        let (st, del) = dispatch_plugin_route(
            &Method::DELETE,
            "/api/dashboard/agent-plugins/office",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "office");
        assert!(!pdir.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sync_plugin_backends_registers_mcp_and_acp_without_polluting_user_files() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plugin_dir = tmp.join("plugins").join("polyglot");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(plugin_dir.join("server.mjs"), "// node mcp server").unwrap();
        std::fs::write(
            plugin_dir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "polyglot",
                "version": "1.0.0",
                "mcp": {
                    "transport": "stdio",
                    "command": "node",
                    "args": ["server.mjs"]
                },
                "acp": {
                    "command": "python3",
                    "args": ["-m", "agent"],
                    "capabilities": ["docs"]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let mcp_path = tmp.join("mcp").join("servers.json");
        let acp_path = tmp.join("acp").join("agents.json");

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone())
        .with_mcp_path(mcp_path.clone())
        .with_acp_path(acp_path.clone());

        // User adds their own MCP server
        let user_mcp = serde_json::to_vec(&json!({
            "name": "user-tool",
            "transport": "stdio",
            "command": "echo"
        }))
        .unwrap();
        let _ = crate::settings_routes::dispatch_settings_route(
            &Method::POST,
            "/api/mcp/servers",
            &user_mcp,
            &state,
        );

        let sync = sync_plugin_backends(&state);
        assert_eq!(sync["mcp_plugins"], 1);
        assert_eq!(sync["acp_plugins"], 1);

        let plugin_mcp = state.mcp.get_server("plugin:polyglot").unwrap();
        assert!(matches!(plugin_mcp.transport, McpTransport::Stdio { .. }));
        assert!(state.acp.lock().unwrap().get("plugin:polyglot").is_ok());

        // Persisting user MCP must omit ephemeral `plugin:*` entries
        state.mcp.save_user_servers_to(&mcp_path).unwrap();
        let saved_raw = std::fs::read_to_string(&mcp_path).unwrap();
        assert!(saved_raw.contains("user-tool"));
        assert!(!saved_raw.contains("plugin:polyglot"));

        // Disabling plugin unregisters `plugin:*` backends while keeping `user-tool`
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/polyglot/disable",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(state.mcp.get_server("plugin:polyglot").is_none());
        assert!(state.acp.lock().unwrap().get("plugin:polyglot").is_err());
        assert!(state.mcp.get_server("user-tool").is_some());

        // Local plugin directory install copies manifest + syncs backends
        let src_dir = tmp.join("external_src").join("local-echo");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::write(src_dir.join("echo.py"), "# local echo").unwrap();
        std::fs::write(
            src_dir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "local-echo",
                "version": "0.1.0",
                "mcp": { "transport": "stdio", "command": "python3", "args": ["echo.py"] }
            }))
            .unwrap(),
        )
        .unwrap();
        let install_body =
            serde_json::to_vec(&json!({ "path": src_dir.display().to_string() })).unwrap();
        let (st, inst) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/install",
            &install_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inst["ok"], true);
        assert_eq!(inst["name"], "local-echo");
        assert!(state.mcp.get_server("plugin:local-echo").is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn plugin_catalog_and_quota_relays_are_host_agnostic() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-cat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let pdir = tmp.join("plugins").join("custom-relay");
        std::fs::create_dir_all(&pdir).unwrap();
        std::fs::write(
            pdir.join("catalog.py"),
            r#"import json, sys
refresh = "--refresh" in sys.argv
print(json.dumps({
    "ok": True,
    "source": "refreshed" if refresh else "cache",
    "stale": False,
    "entries": [
        {
            "id": "demo-app",
            "name": "Demo App",
            "icon": "https://example.com/icon.png",
            "description": "Demo quota relay",
            "summary": {"zh": "示例额度聚合", "en": "Demo quota relay"},
            "package": "@demo/plugin-app",
            "providers": ["demo-app"],
            "version": "1.0.0"
        }
    ]
}))
"#,
        )
        .unwrap();
        std::fs::write(
            pdir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "custom-relay",
                "display_name": "Custom Relay",
                "kind": "model-provider",
                "catalog": { "command": "python3", "args": ["catalog.py"] }
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, hub) =
            dispatch_plugin_route(&Method::GET, "/api/dashboard/plugins/hub", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(hub["plugins"][0]["has_catalog"], true);

        let (st, cat) = dispatch_plugin_route(
            &Method::GET,
            "/api/plugins/custom-relay/catalog",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cat["ok"], true);
        assert_eq!(cat["source"], "cache");
        let entries = cat["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["id"], "demo-app");
        assert_eq!(entries[0]["enabled"], false);

        let toggle_on = serde_json::to_vec(&json!({
            "id": "demo-app",
            "name": "Demo App",
            "icon": "https://example.com/icon.png",
            "description": "Demo quota relay",
            "summary": { "zh": "示例额度聚合", "en": "Demo quota relay" },
            "package": "@demo/plugin-app",
            "providers": ["demo-app"],
            "enabled": true
        }))
        .unwrap();
        let (st, resp) = dispatch_plugin_route(
            &Method::POST,
            "/api/plugins/custom-relay/catalog/toggle",
            &toggle_on,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(resp["enabled"], true);

        let (st, relays) =
            dispatch_plugin_route(&Method::GET, "/api/quota-relays", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let cards = relays["cards"].as_array().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["id"], "demo-app");
        assert_eq!(cards[0]["plugin"], "custom-relay");

        let (st, refreshed) = dispatch_plugin_route(
            &Method::POST,
            "/api/plugins/custom-relay/catalog/refresh",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(refreshed["source"], "refreshed");
        assert_eq!(refreshed["entries"][0]["enabled"], true);

        let toggle_off =
            serde_json::to_vec(&json!({ "id": "demo-app", "enabled": false })).unwrap();
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/plugins/custom-relay/catalog/toggle",
            &toggle_off,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (_, relays_after) =
            dispatch_plugin_route(&Method::GET, "/api/quota-relays", &[], &state).unwrap();
        assert!(relays_after["cards"].as_array().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn installs_plugin_tar_gz_with_sha256_and_blocks_zip_slip() {
        assert!(is_safe_archive_entry("demo/plugin.json"));
        assert!(!is_safe_archive_entry("../escape.txt"));
        assert!(!is_safe_archive_entry("demo/../../escape.txt"));
        assert!(!is_safe_archive_entry("/etc/passwd"));
        assert!(!is_safe_archive_entry("C:\\Windows\\system32"));

        let tmp = std::env::temp_dir().join(format!("plobi-plugin-arc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let src_dir = tmp.join("pkg").join("arc-demo");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::write(
            src_dir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "arc-demo",
                "version": "1.2.3",
                "description": "Archive install test"
            }))
            .unwrap(),
        )
        .unwrap();

        let archive = tmp.join("arc-demo-1.2.3.tar.gz");
        let tar_status = std::process::Command::new("tar")
            .args(["-czf"])
            .arg(&archive)
            .args(["-C"])
            .arg(tmp.join("pkg"))
            .arg("arc-demo")
            .status()
            .unwrap();
        assert!(tar_status.success());

        let good_sha = sha256_hex(&std::fs::read(&archive).unwrap());
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.join("home"));

        // Mismatched sha256 must fail with 400
        let bad_body = serde_json::to_vec(&json!({
            "path": archive.display().to_string(),
            "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
        }))
        .unwrap();
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/install",
            &bad_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Matching sha256 installs cleanly
        let ok_body = serde_json::to_vec(&json!({
            "path": archive.display().to_string(),
            "sha256": good_sha
        }))
        .unwrap();
        let (st, res) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/install",
            &ok_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK, "res={res}");
        assert_eq!(res["ok"], true);
        assert_eq!(res["name"], "arc-demo");
        assert_eq!(res["sha256"], good_sha);
        assert!(tmp
            .join("home")
            .join("plugins")
            .join("arc-demo")
            .join("plugin.json")
            .is_file());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn updates_single_plugin_and_reports_honest_upstream_status() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-upd-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let office_dir = tmp.join("plugins").join("office");
        std::fs::create_dir_all(&office_dir).unwrap();
        std::fs::write(
            tmp.join("config.yaml"),
            format!(
                "plugins:\n  registry_url: {}\n",
                ["https", "://", "registry.invalid", "/plugins-index.json"].concat()
            ),
        )
        .unwrap();
        std::fs::write(
            office_dir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "office",
                "version": "0.4.0",
                "description": "Office handler"
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, res) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/office/update",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res["ok"], true);
        assert_eq!(res["name"], "office");
        assert_eq!(res["version"], "0.4.0");
        assert_eq!(res["updatable"], false);
        assert_eq!(res["updated"], false);
        assert_eq!(res["fingerprint"].as_str().unwrap().len(), 64);

        let (st_missing, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/missing/update",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st_missing, StatusCode::NOT_FOUND);

        assert!(dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/..%2Fetc/update",
            &[],
            &state,
        )
        .is_none());

        // Semver comparison helpers
        assert!(is_newer_version("0.4.0", "0.4.1"));
        assert!(is_newer_version("0.4.0", "v1.0.0"));
        assert!(!is_newer_version("0.4.1", "0.4.0"));
        assert!(!is_newer_version("0.4.0", "0.4.0"));

        // Cached registry reporting up-to-date status with download_url
        let dl_url = ["https", "://", "example.invalid", "/office-0.4.0.tar.gz"].concat();
        std::fs::write(
            tmp.join("plugins_index_cache.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "plugins": [{
                    "name": "office",
                    "dir": "office",
                    "version": "0.4.0",
                    "download_url": dl_url,
                    "sha256": "abc"
                }]
            }))
            .unwrap(),
        )
        .unwrap();
        let (st_cached, res_cached) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/office/update",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st_cached, StatusCode::OK);
        assert_eq!(res_cached["registry_source"], "cache");
        assert_eq!(res_cached["latest_version"], "0.4.0");
        assert_eq!(res_cached["updatable"], true);
        assert_eq!(res_cached["updated"], false);

        // official_catalog shape and installed flag
        let (st_hub, hub) =
            dispatch_plugin_route(&Method::GET, "/api/dashboard/plugins/hub", &[], &state).unwrap();
        assert_eq!(st_hub, StatusCode::OK);
        let catalog = hub["official_catalog"].as_array().unwrap();
        assert_eq!(catalog.len(), 1);
        assert_eq!(catalog[0]["name"], "office");
        assert_eq!(catalog[0]["key"], "office");
        assert_eq!(catalog[0]["installed"], true);
        assert!(!hub["registry_urls"].as_array().unwrap().is_empty());

        // official:<missing> install resolution returns 404
        let missing_body =
            serde_json::to_vec(&json!({ "identifier": "official:nonexistent" })).unwrap();
        let (st_off, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/install",
            &missing_body,
            &state,
        )
        .unwrap();
        assert_eq!(st_off, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_default_and_multi_registry_urls() {
        let defaults = resolve_registry_urls(&json!({}));
        assert_eq!(defaults.len(), 1);
        assert!(defaults[0].contains("/Plobi-Plugins/"));

        let u1 = ["https", "://", "a.invalid", "/i.json"].concat();
        let u2 = ["https", "://", "b.invalid", "/i.json"].concat();
        let from_str = resolve_registry_urls(&json!({
            "plugins": {
                "registry_url": format!("{u1}, {u2}")
            }
        }));
        assert_eq!(from_str, vec![u1.clone(), u2.clone()]);

        let from_arr = resolve_registry_urls(&json!({
            "plugins": {
                "registry_urls": [u1, u2]
            }
        }));
        assert_eq!(from_arr, vec![u1, u2]);

        let catalog = build_official_catalog(
            &[
                json!({ "name": "alpha", "dir": "alpha", "version": "1.0.0", "description": "A" }),
                json!({ "name": "beta", "dir": "beta", "version": "2.0.0", "description": "B" }),
            ],
            &[json!({ "name": "alpha", "dir_name": "alpha" })],
        );
        assert_eq!(catalog.len(), 2);
        assert_eq!(catalog[0]["installed"], true);
        assert_eq!(catalog[1]["installed"], false);
    }

    #[test]
    fn matches_plugin_aliases_and_upstream_release_assets() {
        let mut manifest = plobi_plugin::PluginManifest::parse_json(
            r#"{
                "name": "Office",
                "display_name": "办公",
                "version": "0.1.0",
                "origin": "official",
                "category": "workspace",
                "runtime": "mcp-stdio",
                "aliases": ["office", "file-handler-office"],
                "upstream": {
                    "repo": "deyu-deng/Plobi-Plugins",
                    "branch": "main",
                    "manifest_path": "plugins/Office/plugin.json"
                },
                "i18n": {
                    "zh": { "display_name": "办公", "description": "办公文档" },
                    "en": { "display_name": "Office", "description": "Office docs" }
                }
            }"#,
            "Office",
        )
        .unwrap();

        assert!(manifest.matches_id("Office", "Office"));
        assert!(manifest.matches_id("Office", "office"));
        assert!(manifest.matches_id("Office", "file-handler-office"));
        assert!(!manifest.matches_id("Office", "Agenda"));
        assert_eq!(manifest.i18n["en"].display_name, "Office");

        manifest.name = "Agenda".to_string();
        assert_eq!(extract_upstream_version("v0.2.0", "Agenda"), "0.2.0");
        assert_eq!(
            extract_upstream_version("plugin-Agenda-v0.3.1", "Agenda"),
            "0.3.1"
        );
        assert_eq!(extract_upstream_version("Agenda-0.4.0", "Agenda"), "0.4.0");
        assert!(asset_matches_pattern("Agenda-0.2.0.tar.gz", None, "Agenda"));
        assert!(!asset_matches_pattern(
            "Office-0.2.0.tar.gz",
            None,
            "Agenda"
        ));
        assert!(asset_matches_pattern(
            "custom-bundle.tar.gz",
            Some("*.tar.gz"),
            "Agenda"
        ));
    }

    #[test]
    fn sync_plugin_backends_derives_acp_for_installed_guest_and_skips_gui_only() {
        let tmp = std::env::temp_dir().join(format!("plobi-guest-acp-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plugins = tmp.join("plugins");
        let acp_guest = plugins.join("Guest-Demo-Acp");
        let gui_guest = plugins.join("Guest-Demo-Gui");
        std::fs::create_dir_all(&acp_guest).unwrap();
        std::fs::create_dir_all(&gui_guest).unwrap();

        std::fs::write(
            acp_guest.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "Guest-Demo-Acp",
                "runtime": "acp-guest",
                "kind": "guest-surface",
                "guest": {
                    "binary_name": "sh",
                    "legs": ["acp", "cli", "gui"],
                    "prefer_leg": "acp",
                    "acp_args": ["-c"]
                }
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            gui_guest.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "Guest-Demo-Gui",
                "runtime": "acp-guest",
                "kind": "guest-surface",
                "guest": {
                    "binary_name": "sh",
                    "legs": ["cdp", "gui"],
                    "prefer_leg": "gui"
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let sync = sync_plugin_backends(&state);
        assert_eq!(sync["acp_plugins"], 1);
        assert_eq!(sync["guest_agents"], 1);
        let entry = state
            .acp
            .lock()
            .unwrap()
            .get("plugin:Guest-Demo-Acp")
            .unwrap()
            .clone();
        assert_eq!(entry.args, vec!["-c"]);
        assert!(state
            .acp
            .lock()
            .unwrap()
            .get("plugin:Guest-Demo-Gui")
            .is_err());
        assert!(state.tools.get("call_guest").is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
