use crate::routes::{percent_decode_segment, GatewayState};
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

fn file_size_or_zero(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

pub(crate) fn plobi_home_for_state(state: &GatewayState) -> PathBuf {
    state
        .plobi_home
        .clone()
        .unwrap_or_else(plobi_core::get_plobi_home)
}

pub(crate) fn structured_config_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("config.json")
}

/// Loads structured JSON config from `<plobi_home>/config.json`, returning `{}` if absent or invalid.
pub(crate) fn load_structured_config(state: &GatewayState) -> Value {
    let path = structured_config_path(state);
    match std::fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str::<Value>(&raw)
            .ok()
            .filter(|v| v.is_object())
            .unwrap_or_else(|| json!({})),
        Err(_) => json!({}),
    }
}

/// Atomically writes structured JSON config to `<plobi_home>/config.json`.
pub(crate) fn save_structured_config(state: &GatewayState, cfg: &Value) -> Result<(), String> {
    let cfg_path = structured_config_path(state);
    if let Some(parent) = cfg_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let serialized = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(cfg_path.to_string_lossy().to_string(), serialized.as_bytes())
        .map(|_| ())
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
    match &cfg.transport {
        McpTransport::Stdio { command, args, .. } => json!({
            "name": cfg.name,
            "transport": "stdio",
            "command": command,
            "args": args,
            "url": Value::Null,
            "enabled": cfg.enabled,
            "tools": tools,
        }),
        McpTransport::StreamableHttp { url, .. } => json!({
            "name": cfg.name,
            "transport": "streamable_http",
            "command": Value::Null,
            "args": [],
            "url": url,
            "enabled": cfg.enabled,
            "tools": tools,
        }),
    }
}

/// Extracts `<name>` from `POST /api/mcp/servers/<name>/test`.
pub fn extract_mcp_test_server(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/mcp/servers/")?;
    let name_raw = rest.strip_suffix("/test")?.trim_end_matches('/');
    if name_raw.is_empty() || name_raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(name_raw))
}

fn extract_mcp_enabled_server(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/mcp/servers/")?;
    let name_raw = rest.strip_suffix("/enabled")?.trim_end_matches('/');
    if name_raw.is_empty() || name_raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(name_raw))
}

fn extract_mcp_server_name_only(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/mcp/servers/")?.trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(percent_decode_segment(rest))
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
            let mem_dir = home.join("memories");
            let memory_bytes = file_size_or_zero(&mem_dir.join("MEMORY.md"));
            let user_bytes = file_size_or_zero(&mem_dir.join("USER.md"));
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
            let Ok(payload) = serde_json::from_slice::<MemoryResetPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid memory reset json" }),
                ));
            };
            let targets: &[&str] = match payload.target.as_str() {
                "memory" => &["MEMORY.md"],
                "user" => &["USER.md"],
                "all" => &["MEMORY.md", "USER.md"],
                _ => {
                    return Some((
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "target must be 'all', 'memory', or 'user'" }),
                    ))
                }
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
            let servers = state
                .mcp
                .list_servers()
                .into_iter()
                .map(|cfg| summarize_mcp_server(&cfg, &state.mcp))
                .collect::<Vec<_>>();
            Some((StatusCode::OK, json!({ "servers": servers })))
        }
        (&Method::POST, "/api/mcp/servers") => {
            let Ok(cfg) = serde_json::from_slice::<McpServerConfig>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid mcp server config json" }),
                ));
            };
            if cfg.name.trim().is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "mcp server name must not be empty" }),
                ));
            }
            let summary = summarize_mcp_server(&cfg, &state.mcp);
            state.mcp.upsert_server(cfg);
            if let Some(ref path) = state.mcp_path {
                let _ = state.mcp.save_user_servers_to(path);
            }
            Some((StatusCode::CREATED, json!({ "server": summary })))
        }
        (&Method::PUT, p) if p.starts_with("/api/mcp/servers/") => {
            let name = extract_mcp_enabled_server(p)?;
            let Ok(payload) = serde_json::from_slice::<EnabledPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid enabled payload json" }),
                ));
            };
            if !state.mcp.set_server_enabled(&name, payload.enabled) {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("mcp server '{name}' not found") }),
                ));
            }
            if let Some(ref path) = state.mcp_path {
                let _ = state.mcp.save_user_servers_to(path);
            }
            Some((StatusCode::OK, json!({ "ok": true })))
        }
        (&Method::DELETE, p) if p.starts_with("/api/mcp/servers/") => {
            let name = extract_mcp_server_name_only(p)?;
            match state.mcp.remove_server(&name) {
                Some(_) => {
                    if let Some(ref path) = state.mcp_path {
                        let _ = state.mcp.save_user_servers_to(path);
                    }
                    Some((StatusCode::OK, json!({ "deleted": name })))
                }
                None => Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("mcp server '{name}' not found") }),
                )),
            }
        }
        (&Method::GET, "/api/config") => Some((StatusCode::OK, load_structured_config(state))),
        (&Method::GET, "/api/config/defaults") => Some((StatusCode::OK, json!({}))),
        (&Method::PUT, "/api/config") => {
            let Ok(payload) = serde_json::from_slice::<StructuredConfigPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid config payload json" }),
                ));
            };
            if !payload.config.is_object() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "config must be a JSON object" }),
                ));
            }
            let mut merged = load_structured_config(state);
            deep_merge_json(&mut merged, &payload.config);
            match save_structured_config(state, &merged) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true }))),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::GET, "/api/config/raw") => {
            let home = plobi_home_for_state(state);
            let cfg_path = config_path_for_home(&home);
            let content = if cfg_path.exists() {
                match std::fs::read_to_string(&cfg_path) {
                    Ok(s) => s,
                    Err(err) => {
                        return Some((
                            StatusCode::INTERNAL_SERVER_ERROR,
                            json!({ "error": err.to_string() }),
                        ))
                    }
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
            let Ok(payload) = serde_json::from_slice::<RawConfigPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid config payload json" }),
                ));
            };
            let home = plobi_home_for_state(state);
            let cfg_path = config_path_for_home(&home);
            if let Some(parent) = cfg_path.parent() {
                if let Err(err) = std::fs::create_dir_all(parent) {
                    return Some((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({ "error": err.to_string() }),
                    ));
                }
            }
            match plobi_fs::write_buffer_atomic(
                cfg_path.to_string_lossy().to_string(),
                payload.content.as_bytes(),
            ) {
                Ok(_) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "path": cfg_path.display().to_string(),
                        "bytes": payload.content.len(),
                    }),
                )),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
