use crate::http_util::{bad_request, internal_error, not_found, parse_json};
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

/// Current `~/.plobi/.env` contents as `key -> value` (empty when the file is absent).
///
/// Shared with the provider routes so account rows can report which declared
/// credentials are already present without re-implementing the parser.
pub(crate) fn env_entries_for_state(state: &GatewayState) -> BTreeMap<String, String> {
    parse_env_entries(&read_env_lines(&env_file_path(state)))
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

fn env_var_info_json(
    value: Option<&str>,
    category: &str,
    provider: &str,
    provider_label: &str,
    description: &str,
    url: Option<&str>,
    advanced: bool,
    is_password: bool,
) -> Value {
    let raw = value.unwrap_or("");
    let is_set = !raw.is_empty();
    let redacted = if is_set {
        if is_password {
            json!(mask_secret(raw))
        } else {
            json!(raw)
        }
    } else {
        Value::Null
    };
    json!({
        "advanced": advanced,
        "category": category,
        "description": description,
        "is_password": is_password,
        "is_set": is_set,
        "provider": provider,
        "provider_label": provider_label,
        "redacted_value": redacted,
        "tools": [],
        "url": url,
    })
}

/// Discovers `env_vars` declared by enabled flat plugins in `plugin_roots`
/// (`$PLOBI_HOME/plugins` shadows bundled repository `plugins/`).
fn collect_plugin_env_vars(state: &GatewayState) -> Vec<plobi_plugin::ProviderEnvVarManifest> {
    let cfg = crate::settings_routes::load_structured_config(state);
    let disabled = crate::plugin_routes::disabled_plugins_from_config(&cfg);
    let home = plobi_home_for_state(state);
    let roots = plobi_plugin::plugin_roots(
        false,
        None,
        Some(&home),
        state.repo_plugins_dir.as_deref(),
    );

    let mut declared = Vec::new();
    let mut seen_keys = std::collections::BTreeSet::new();
    for plugin in plobi_plugin::discover_plugins(&roots) {
        if disabled.contains(&plugin.manifest.name) || disabled.contains(&plugin.dir_name) {
            continue;
        }
        for spec in plugin.manifest.env_vars {
            let key = spec.key.trim().to_string();
            if !is_valid_env_key(&key) || !seen_keys.insert(key.clone()) {
                continue;
            }
            let mut normalized = spec;
            normalized.key = key;
            declared.push(normalized);
        }
    }
    declared
}

fn build_env_catalog_response(
    entries: &BTreeMap<String, String>,
    declared: &[plobi_plugin::ProviderEnvVarManifest],
) -> Value {
    let mut map = serde_json::Map::new();
    for spec in declared {
        let val = entries.get(&spec.key).map(String::as_str);
        map.insert(
            spec.key.clone(),
            env_var_info_json(
                val,
                &spec.category,
                &spec.provider,
                &spec.provider_label,
                &spec.description,
                spec.url.as_deref(),
                spec.advanced,
                spec.is_password,
            ),
        );
    }
    for (k, v) in entries {
        if map.contains_key(k) {
            continue;
        }
        map.insert(
            k.clone(),
            env_var_info_json(Some(v.as_str()), "other", "", "", "", None, false, true),
        );
    }
    Value::Object(map)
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
            let declared = collect_plugin_env_vars(state);
            Some((StatusCode::OK, build_env_catalog_response(&entries, &declared)))
        }
        (&Method::PUT, "/api/env") | (&Method::POST, "/api/env") => {
            let payload: SetEnvPayload = match parse_json(body, "env payload") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let key = payload.key.trim();
            if !is_valid_env_key(key) {
                return Some(bad_request("invalid environment variable name"));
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
                Err(err) => Some(internal_error(err)),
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
                return Some(bad_request("invalid environment variable name"));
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
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, "/api/env/reveal") => {
            let payload: KeyPayload = match parse_json(body, "env reveal") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let key = payload.key.trim();
            let path = env_file_path(state);
            let entries = parse_env_entries(&read_env_lines(&path));
            match entries.get(key) {
                Some(val) => Some((StatusCode::OK, json!({ "key": key, "value": val }))),
                None => Some(not_found(format!("env var '{key}' not found"))),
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

        let plugin_dir = tmp.join("plugins").join("provider-openai");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(
            plugin_dir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "openai-provider",
                "kind": "model-provider",
                "env_vars": [
                    {
                        "key": "OPENAI_API_KEY",
                        "provider": "openai",
                        "provider_label": "OpenAI",
                        "category": "provider",
                        "description": "API key for OpenAI",
                        "url": "https://platform.openai.com/api-keys",
                        "advanced": false,
                        "is_password": true
                    }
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
        .with_plobi_home(tmp.clone());
        let empty = BTreeMap::new();

        // Set secret + unrelated custom env var
        let set_body =
            serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY", "value": "sk-test-123456" }))
                .unwrap();
        let (st, _) =
            dispatch_env_route(&Method::PUT, "/api/env", &empty, &set_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);

        let custom_body =
            serde_json::to_vec(&json!({ "key": "CUSTOM_TOKEN", "value": "tok-9999" })).unwrap();
        let (st, _) =
            dispatch_env_route(&Method::PUT, "/api/env", &empty, &custom_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);

        // GET returns plugin-declared provider env vars + .env entries, with no hardcoded providers
        let (st, got) = dispatch_env_route(&Method::GET, "/api/env", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(got["OPENAI_API_KEY"]["category"], "provider");
        assert_eq!(got["OPENAI_API_KEY"]["provider_label"], "OpenAI");
        assert_eq!(got["OPENAI_API_KEY"]["is_set"], true);
        assert_eq!(got["OPENAI_API_KEY"]["redacted_value"], "****3456");
        assert_eq!(got["CUSTOM_TOKEN"]["category"], "other");
        assert!(got.get("ANTHROPIC_API_KEY").is_none());

        // Reveal returns raw secret
        let rev_body = serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY" })).unwrap();
        let (st, rev) =
            dispatch_env_route(&Method::POST, "/api/env/reveal", &empty, &rev_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rev["value"], "sk-test-123456");

        // Delete removes secret and resets plugin-declared key to unset
        let mut del_q = BTreeMap::new();
        del_q.insert("key".into(), "OPENAI_API_KEY".into());
        let (st, _) =
            dispatch_env_route(&Method::DELETE, "/api/env", &del_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, after) =
            dispatch_env_route(&Method::GET, "/api/env", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(after["OPENAI_API_KEY"]["is_set"], false);
        assert!(after["OPENAI_API_KEY"]["redacted_value"].is_null());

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
