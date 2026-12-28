use crate::http_util::{
    bad_request, extract_single_segment, internal_error, not_found, parse_json,
};
use crate::routes::GatewayState;
use hyper::{Method, StatusCode};
use plobi_core::config_path_for_home;
use plobi_mcp::{McpManager, McpServerConfig, McpTransport};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct RawConfigPayload {
    content: String,
}

#[derive(Deserialize)]
struct StructuredConfigPayload {
    config: Value,
}

#[derive(Deserialize)]
struct EnabledPayload {
    enabled: bool,
}

#[derive(Deserialize)]
struct MemoryResetPayload {
    target: String,
}

#[derive(Deserialize, serde::Serialize, Clone, Debug, PartialEq, Eq)]
struct CustomProviderEntry {
    #[serde(default)]
    id: String,
    name: String,
    base_url: String,
    #[serde(default)]
    api_key: String,
    #[serde(default = "default_custom_protocol")]
    protocol: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    models: Vec<String>,
}

fn default_custom_protocol() -> String {
    "openai".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct CustomProvidersPayload {
    providers: Vec<CustomProviderEntry>,
}

fn slugify_custom_id(name: &str, index: usize) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        format!("custom-{}", index + 1)
    } else {
        slug
    }
}

fn normalize_custom_providers(
    entries: Vec<CustomProviderEntry>,
) -> Result<Vec<CustomProviderEntry>, String> {
    let mut used = std::collections::BTreeSet::new();
    let mut out = Vec::with_capacity(entries.len());
    for (idx, entry) in entries.into_iter().enumerate() {
        let name = entry.name.trim().to_string();
        if name.is_empty() {
            return Err("custom provider name must not be empty".to_string());
        }
        let base_url = entry.base_url.trim().to_string();
        if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
            return Err(format!(
                "custom provider '{name}' base_url must start with http:// or https://"
            ));
        }
        let protocol = entry.protocol.trim().to_ascii_lowercase();
        let protocol = match protocol.as_str() {
            "" | "openai" => "openai".to_string(),
            "anthropic" => "anthropic".to_string(),
            other => {
                return Err(format!(
                    "custom provider '{name}' protocol must be 'openai' or 'anthropic' (got '{other}')"
                ));
            }
        };
        let raw_id = if entry.id.trim().is_empty() {
            slugify_custom_id(&name, idx)
        } else {
            slugify_custom_id(entry.id.trim(), idx)
        };
        let mut id = raw_id.clone();
        let mut suffix = 2usize;
        while used.contains(&id) {
            id = format!("{raw_id}-{suffix}");
            suffix += 1;
        }
        used.insert(id.clone());
        let mut seen_models = std::collections::BTreeSet::new();
        let models: Vec<String> = entry
            .models
            .into_iter()
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty() && seen_models.insert(m.clone()))
            .collect();
        out.push(CustomProviderEntry {
            id,
            name,
            base_url,
            api_key: entry.api_key.trim().to_string(),
            protocol,
            enabled: entry.enabled,
            models,
        });
    }
    Ok(out)
}

fn file_size_or_zero(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

pub(crate) fn plobi_home_for_state(state: &GatewayState) -> PathBuf {
    state
        .plobi_home
        .clone()
        .unwrap_or_else(plobi_core::get_plobi_home)
}

/// Config 的唯一真源是 `<plobi_home>/config.yaml`（profile 下回落共享根）。
/// 旧 Python 网关写的就是 YAML，Rust 侧一度误指向 `config.json`，
/// 导致 `/api/config` 恒返回 `{}`、provider/toolset 全空。
pub(crate) fn structured_config_path(state: &GatewayState) -> PathBuf {
    plobi_core::config_path_for_home(&plobi_home_for_state(state))
}

/// Loads structured config from `config.yaml`, returning `{}` if absent or invalid.
pub(crate) fn load_structured_config(state: &GatewayState) -> Value {
    let path = structured_config_path(state);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return json!({});
    };
    match serde_yaml::from_str::<Value>(&text) {
        Ok(val) if val.is_object() => val,
        _ => json!({}),
    }
}

/// Atomically writes structured config back to `config.yaml`.
pub(crate) fn save_structured_config(state: &GatewayState, cfg: &Value) -> Result<(), String> {
    let path = structured_config_path(state);
    let text = serde_yaml::to_string(cfg).map_err(|err| err.to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let tmp = path.with_file_name("config.yaml.tmp");
    std::fs::write(&tmp, text).map_err(|err| err.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|err| err.to_string())?;
    Ok(())
}

/// Recursively merges `patch` JSON object keys into `base`, preserving untouched sibling keys.
pub(crate) fn deep_merge_json(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(base_map), Value::Object(patch_map)) => {
            for (k, v) in patch_map {
                match base_map.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => {
                        deep_merge_json(existing, v);
                    }
                    _ => {
                        base_map.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (base_slot, new_val) => {
            *base_slot = new_val.clone();
        }
    }
}

fn summarize_mcp_server(cfg: &McpServerConfig, mcp: &McpManager) -> Value {
    let tools = mcp
        .cached_tools_for(&cfg.name)
        .map(|specs| specs.into_iter().map(|s| s.name).collect::<Vec<_>>());
    let plugin_name = cfg
        .name
        .strip_prefix(plobi_plugin::PLUGIN_BACKEND_PREFIX)
        .map(ToString::to_string);
    let source = if plugin_name.is_some() {
        "plugin"
    } else {
        "user"
    };
    match &cfg.transport {
        McpTransport::Stdio { command, args, .. } => json!({
            "name": cfg.name,
            "source": source,
            "plugin": plugin_name,
            "transport": "stdio",
            "command": command,
            "args": args,
            "url": Value::Null,
            "enabled": cfg.enabled,
            "tools": tools,
        }),
        McpTransport::StreamableHttp { url, .. } => json!({
            "name": cfg.name,
            "source": source,
            "plugin": plugin_name,
            "transport": "streamable_http",
            "command": Value::Null,
            "args": [],
            "url": url,
            "enabled": cfg.enabled,
            "tools": tools,
        }),
    }
}

fn collect_missing_plugin_mcp_servers(
    state: &GatewayState,
    existing_names: &std::collections::BTreeSet<String>,
) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = crate::plugin_routes::disabled_plugins_from_config(&cfg);
    let mut out = Vec::new();
    for entry in crate::plugin_routes::discover_for_state(state) {
        if disabled.contains(&entry.manifest.name) || disabled.contains(&entry.dir_name) {
            continue;
        }
        let Some(ref mcp) = entry.manifest.mcp else {
            continue;
        };
        let backend_id = format!(
            "{}{}",
            plobi_plugin::PLUGIN_BACKEND_PREFIX,
            entry.manifest.name
        );
        if existing_names.contains(&backend_id) {
            continue;
        }
        let tools = state
            .mcp
            .cached_tools_for(&backend_id)
            .map(|specs| specs.into_iter().map(|s| s.name).collect::<Vec<_>>());
        let row = match mcp {
            plobi_plugin::PluginMcpBackend::Stdio { command, args, .. } => json!({
                "name": backend_id,
                "source": "plugin",
                "plugin": entry.manifest.name,
                "transport": "stdio",
                "command": plobi_plugin::resolve_command_path(&entry.dir_path, command),
                "args": plobi_plugin::resolve_plugin_args(&entry.dir_path, args),
                "url": Value::Null,
                "enabled": true,
                "tools": tools,
            }),
            plobi_plugin::PluginMcpBackend::StreamableHttp { url, .. } => json!({
                "name": backend_id,
                "source": "plugin",
                "plugin": entry.manifest.name,
                "transport": "streamable_http",
                "command": Value::Null,
                "args": [],
                "url": url,
                "enabled": true,
                "tools": tools,
            }),
        };
        out.push(row);
    }
    out
}

/// Extracts `<name>` from `POST /api/mcp/servers/<name>/test`.
pub fn extract_mcp_test_server(path: &str) -> Option<String> {
    extract_single_segment(path, "/api/mcp/servers/", "/test")
}

/// Handles `/api/memory*`, `/api/mcp/servers*`, `/api/config`, `/api/config/defaults`,
/// and `/api/config/raw` routes. Returns `Some((status, json))` when matched, `None` to fall through.
pub fn dispatch_settings_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/memory") => {
            let home = plobi_home_for_state(state);
            let mem_bytes = |fname: &str| {
                let p = home.join("memories").join(fname);
                if p.is_file() {
                    file_size_or_zero(&p)
                } else {
                    file_size_or_zero(&home.join("memory").join(fname))
                }
            };
            let memory_bytes = mem_bytes("MEMORY.md");
            let user_bytes = mem_bytes("USER.md");
            Some((
                StatusCode::OK,
                json!({
                    "active": "builtin",
                    "providers": [{
                        "name": "builtin",
                        "description": "Built-in MEMORY.md and USER.md ledger",
                        "configured": true
                    }],
                    "builtin_files": {
                        "memory": memory_bytes,
                        "user": user_bytes
                    }
                }),
            ))
        }
        (&Method::POST, "/api/memory/reset") => {
            let payload: MemoryResetPayload = match parse_json(body, "memory reset") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let targets: &[&str] = match payload.target.as_str() {
                "memory" => &["MEMORY.md"],
                "user" => &["USER.md"],
                "all" => &["MEMORY.md", "USER.md"],
                _ => return Some(bad_request("target must be 'all', 'memory', or 'user'")),
            };
            let home = plobi_home_for_state(state);
            let mem_dir = home.join("memories");
            let mut deleted = Vec::new();
            for fname in targets {
                let p = mem_dir.join(fname);
                if p.exists() && std::fs::remove_file(&p).is_ok() {
                    deleted.push((*fname).to_string());
                }
            }
            Some((StatusCode::OK, json!({ "ok": true, "deleted": deleted })))
        }
        (&Method::GET, "/api/mcp/servers") => {
            let mut existing_names = std::collections::BTreeSet::new();
            let mut servers = state
                .mcp
                .list_servers()
                .into_iter()
                .map(|cfg| {
                    existing_names.insert(cfg.name.clone());
                    summarize_mcp_server(&cfg, &state.mcp)
                })
                .collect::<Vec<_>>();
            servers.extend(collect_missing_plugin_mcp_servers(state, &existing_names));
            Some((StatusCode::OK, json!({ "servers": servers })))
        }
        (&Method::POST, "/api/mcp/servers") => {
            let cfg: McpServerConfig = match parse_json(body, "mcp server config") {
                Ok(c) => c,
                Err(resp) => return Some(resp),
            };
            if cfg.name.trim().is_empty() {
                return Some(bad_request("mcp server name must not be empty"));
            }
            let summary = summarize_mcp_server(&cfg, &state.mcp);
            state.mcp.upsert_server(cfg);
            if let Some(ref path) = state.mcp_path {
                let _ = state.mcp.save_user_servers_to(path);
            }
            Some((StatusCode::CREATED, json!({ "server": summary })))
        }
        (&Method::PUT, p) if p.starts_with("/api/mcp/servers/") => {
            let name = extract_single_segment(p, "/api/mcp/servers/", "/enabled")?;
            let payload: EnabledPayload = match parse_json(body, "enabled payload") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            if !state.mcp.set_server_enabled(&name, payload.enabled) {
                return Some(not_found(format!("mcp server '{name}' not found")));
            }
            if let Some(ref path) = state.mcp_path {
                let _ = state.mcp.save_user_servers_to(path);
            }
            Some((StatusCode::OK, json!({ "ok": true })))
        }
        (&Method::DELETE, p) if p.starts_with("/api/mcp/servers/") => {
            let name = extract_single_segment(p, "/api/mcp/servers/", "")?;
            match state.mcp.remove_server(&name) {
                Some(_) => {
                    if let Some(ref path) = state.mcp_path {
                        let _ = state.mcp.save_user_servers_to(path);
                    }
                    Some((StatusCode::OK, json!({ "deleted": name })))
                }
                None => Some(not_found(format!("mcp server '{name}' not found"))),
            }
        }
        (&Method::GET, "/api/providers/custom") => {
            let cfg = load_structured_config(state);
            let providers = cfg
                .get("custom_providers")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            Some((StatusCode::OK, json!({ "providers": providers })))
        }
        (&Method::PUT, "/api/providers/custom") => {
            let payload: CustomProvidersPayload = match parse_json(body, "custom providers payload")
            {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let normalized = match normalize_custom_providers(payload.providers) {
                Ok(list) => list,
                Err(msg) => return Some(bad_request(msg)),
            };
            let value = serde_json::to_value(&normalized).unwrap_or_else(|_| json!([]));
            let mut cfg = load_structured_config(state);
            if let Some(obj) = cfg.as_object_mut() {
                obj.insert("custom_providers".to_string(), value.clone());
            } else {
                cfg = json!({ "custom_providers": value });
            }
            match save_structured_config(state, &cfg) {
                Ok(()) => {
                    let _ = state.reload_providers();
                    Some((StatusCode::OK, json!({ "ok": true, "providers": value })))
                }
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/config") => Some((StatusCode::OK, load_structured_config(state))),
        (&Method::GET, "/api/config/defaults") => Some((StatusCode::OK, json!({}))),
        (&Method::PUT, "/api/config") => {
            let payload: StructuredConfigPayload = match parse_json(body, "config payload") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            if !payload.config.is_object() {
                return Some(bad_request("config must be a JSON object"));
            }
            let mut merged = load_structured_config(state);
            deep_merge_json(&mut merged, &payload.config);
            let providers_touched = payload.config.get("network").is_some()
                || payload.config.get("custom_providers").is_some()
                || payload.config.get("providers").is_some();
            match save_structured_config(state, &merged) {
                Ok(()) => {
                    let _ = crate::plugin_routes::sync_plugin_backends(state);
                    if providers_touched {
                        let _ = state.reload_providers();
                    }
                    Some((StatusCode::OK, json!({ "ok": true })))
                }
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/config/raw") => {
            let home = plobi_home_for_state(state);
            let cfg_path = config_path_for_home(&home);
            let content = if cfg_path.exists() {
                match std::fs::read_to_string(&cfg_path) {
                    Ok(s) => s,
                    Err(err) => return Some(internal_error(err.to_string())),
                }
            } else {
                String::new()
            };
            Some((
                StatusCode::OK,
                json!({
                    "path": cfg_path.display().to_string(),
                    "exists": cfg_path.exists(),
                    "content": content,
                }),
            ))
        }
        (&Method::PUT, "/api/config/raw") => {
            let payload: RawConfigPayload = match parse_json(body, "config payload") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let home = plobi_home_for_state(state);
            let cfg_path = config_path_for_home(&home);
            if let Some(parent) = cfg_path.parent() {
                if let Err(err) = std::fs::create_dir_all(parent) {
                    return Some(internal_error(err.to_string()));
                }
            }
            match plobi_fs::write_buffer_atomic(
                cfg_path.to_string_lossy().to_string(),
                payload.content.as_bytes(),
            ) {
                Ok(_) => {
                    let _ = crate::plugin_routes::sync_plugin_backends(state);
                    let _ = state.reload_providers();
                    Some((
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "path": cfg_path.display().to_string(),
                            "bytes": payload.content.len(),
                        }),
                    ))
                }
                Err(err) => Some(internal_error(err)),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
