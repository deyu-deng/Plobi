use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct SetEnvPayload {
    key: String,
    value: String,
}

#[derive(Deserialize)]
struct KeyPayload {
    key: String,
}

fn env_file_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join(".env")
}

fn mask_secret(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= 4 {
        return "****".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("****{tail}")
}

fn is_valid_env_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && !key.as_bytes()[0].is_ascii_digit()
}

fn read_env_lines(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .map(|s| s.lines().map(ToString::to_string).collect())
        .unwrap_or_default()
}

fn parse_env_entries(lines: &[String]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let stripped = trimmed.strip_prefix("export ").unwrap_or(trimmed);
        let Some((k, v)) = stripped.split_once('=') else {
            continue;
        };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let val = v.trim().trim_matches('"').trim_matches('\'');
        map.insert(key.to_string(), val.to_string());
    }
    map
}

fn write_env_lines(path: &Path, lines: &[String]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut content = lines.join("\n");
    if !content.is_empty() {
        content.push('\n');
    }
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), content.as_bytes())
        .map(|_| ())
}

fn format_env_value(value: &str) -> String {
    if value.contains(' ') || value.contains('#') || value.contains('"') {
        format!("\"{}\"", value.replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

fn read_tail_logs(state: &GatewayState, limit: usize) -> Value {
    let logs_dir = plobi_home_for_state(state).join("logs");
    let Ok(entries) = std::fs::read_dir(&logs_dir) else {
        return json!({ "lines": [], "file": Value::Null });
    };
    let mut log_files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("log"))
        .collect();
    log_files.sort();
    let Some(latest) = log_files.last() else {
        return json!({ "lines": [], "file": Value::Null });
    };
    let raw = std::fs::read_to_string(latest).unwrap_or_default();
    let all: Vec<&str> = raw.lines().collect();
    let start = all.len().saturating_sub(limit);
    let tail: Vec<&str> = all[start..].to_vec();
    json!({
        "file": latest.display().to_string(),
        "lines": tail,
    })
}

/// Handles `/api/env`, `/api/env/reveal`, and `/api/logs`.
pub fn dispatch_env_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/env") => {
            let path = env_file_path(state);
            let entries = parse_env_entries(&read_env_lines(&path));
            let vars: Vec<Value> = entries
                .into_iter()
                .map(|(k, v)| {
                    json!({
                        "key": k,
                        "masked": mask_secret(&v),
                        "set": !v.is_empty(),
                    })
                })
                .collect();
            Some((
                StatusCode::OK,
                json!({ "path": path.display().to_string(), "vars": vars }),
            ))
        }
        (&Method::PUT, "/api/env") | (&Method::POST, "/api/env") => {
            let Ok(payload) = serde_json::from_slice::<SetEnvPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid env payload json" }),
                ));
            };
            let key = payload.key.trim();
            if !is_valid_env_key(key) {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid environment variable name" }),
                ));
            }
            let path = env_file_path(state);
            let mut lines = read_env_lines(&path);
            let new_line = format!("{key}={}", format_env_value(&payload.value));
            let mut replaced = false;
            for line in &mut lines {
                let trimmed = line.trim();
                let stripped = trimmed.strip_prefix("export ").unwrap_or(trimmed);
                if let Some((k, _)) = stripped.split_once('=') {
                    if k.trim() == key {
                        *line = new_line.clone();
                        replaced = true;
                        break;
                    }
                }
            }
            if !replaced {
                lines.push(new_line);
            }
            match write_env_lines(&path, &lines) {
                Ok(()) => {
                    let providers = state.reload_providers();
                    Some((
                        StatusCode::OK,
                        json!({ "ok": true, "key": key, "providers": providers }),
                    ))
                }
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::DELETE, "/api/env") => {
            let key = if let Some(k) = query_map.get("key") {
                k.trim().to_string()
            } else if let Ok(p) = serde_json::from_slice::<KeyPayload>(body) {
                p.key.trim().to_string()
            } else {
                String::new()
            };
            if !is_valid_env_key(&key) {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid environment variable name" }),
                ));
            }
            let path = env_file_path(state);
            let lines = read_env_lines(&path);
            let filtered: Vec<String> = lines
                .into_iter()
                .filter(|line| {
                    let trimmed = line.trim();
                    let stripped = trimmed.strip_prefix("export ").unwrap_or(trimmed);
                    stripped
                        .split_once('=')
                        .map(|(k, _)| k.trim() != key)
                        .unwrap_or(true)
                })
                .collect();
            match write_env_lines(&path, &filtered) {
                Ok(()) => {
                    let providers = state.reload_providers();
                    Some((
                        StatusCode::OK,
                        json!({ "ok": true, "deleted": key, "providers": providers }),
                    ))
                }
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::POST, "/api/env/reveal") => {
            let Ok(payload) = serde_json::from_slice::<KeyPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid env reveal json" }),
                ));
            };
            let key = payload.key.trim();
            let path = env_file_path(state);
            let entries = parse_env_entries(&read_env_lines(&path));
            match entries.get(key) {
                Some(val) => Some((StatusCode::OK, json!({ "key": key, "value": val }))),
                None => Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("env var '{key}' not found") }),
                )),
            }
        }
        (&Method::GET, "/api/logs") => {
            let limit = query_map
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(200)
                .clamp(1, 2000);
            Some((StatusCode::OK, read_tail_logs(state, limit)))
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
    fn env_crud_mask_reveal_and_logs_tail_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-env-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("logs")).unwrap();
        std::fs::write(tmp.join("logs").join("plobi.log"), "l1\nl2\nl3\nl4\n").unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        let empty = BTreeMap::new();

        // Set secret
        let set_body =
            serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY", "value": "sk-test-123456" }))
                .unwrap();
        let (st, _) =
            dispatch_env_route(&Method::PUT, "/api/env", &empty, &set_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);

        // GET masks secret
        let (st, got) = dispatch_env_route(&Method::GET, "/api/env", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(got["vars"][0]["key"], "OPENAI_API_KEY");
        assert_eq!(got["vars"][0]["masked"], "****3456");

        // Reveal returns raw secret
        let rev_body = serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY" })).unwrap();
        let (st, rev) =
            dispatch_env_route(&Method::POST, "/api/env/reveal", &empty, &rev_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rev["value"], "sk-test-123456");

        // Delete removes secret
        let mut del_q = BTreeMap::new();
        del_q.insert("key".into(), "OPENAI_API_KEY".into());
        let (st, _) =
            dispatch_env_route(&Method::DELETE, "/api/env", &del_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, after) =
            dispatch_env_route(&Method::GET, "/api/env", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(after["vars"].as_array().unwrap().is_empty());

        // Tail logs
        let mut log_q = BTreeMap::new();
        log_q.insert("limit".into(), "2".into());
        let (st, logs) =
            dispatch_env_route(&Method::GET, "/api/logs", &log_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(logs["lines"], json!(["l3", "l4"]));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
