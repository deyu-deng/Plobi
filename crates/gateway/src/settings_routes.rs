use crate::http_util::{bad_request, extract_single_segment, internal_error, not_found, parse_json};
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
            let servers = state
                .mcp
                .list_servers()
                .into_iter()
                .map(|cfg| summarize_mcp_server(&cfg, &state.mcp))
                .collect::<Vec<_>>();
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
            match save_structured_config(state, &merged) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true }))),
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
                Ok(_) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "path": cfg_path.display().to_string(),
                        "bytes": payload.content.len(),
                    }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
