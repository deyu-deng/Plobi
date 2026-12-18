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

struct ProviderEnvTemplate {
    key: &'static str,
    provider: &'static str,
    provider_label: &'static str,
    description: &'static str,
    url: &'static str,
    advanced: bool,
}

const BUILTIN_PROVIDER_ENV_VARS: &[ProviderEnvTemplate] = &[
    ProviderEnvTemplate {
        key: "OPENAI_API_KEY",
        provider: "openai",
        provider_label: "OpenAI",
        description: "API key for OpenAI GPT and o-series models",
        url: "https://platform.openai.com/api-keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "ANTHROPIC_API_KEY",
        provider: "anthropic",
        provider_label: "Anthropic",
        description: "API key for Anthropic Claude models",
        url: "https://console.anthropic.com/settings/keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "GEMINI_API_KEY",
        provider: "google",
        provider_label: "Google Gemini",
        description: "API key for Google Gemini models",
        url: "https://aistudio.google.com/apikey",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "DEEPSEEK_API_KEY",
        provider: "deepseek",
        provider_label: "DeepSeek",
        description: "API key for DeepSeek models",
        url: "https://platform.deepseek.com/api_keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "OPENROUTER_API_KEY",
        provider: "openrouter",
        provider_label: "OpenRouter",
        description: "Unified API key for OpenRouter multi-model routing",
        url: "https://openrouter.ai/keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "XAI_API_KEY",
        provider: "xai",
        provider_label: "xAI",
        description: "API key for xAI Grok models",
        url: "https://console.x.ai/",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "MISTRAL_API_KEY",
        provider: "mistral",
        provider_label: "Mistral",
        description: "API key for Mistral models",
        url: "https://console.mistral.ai/api-keys/",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "GROQ_API_KEY",
        provider: "groq",
        provider_label: "Groq",
        description: "API key for Groq fast inference",
        url: "https://console.groq.com/keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "MOONSHOT_API_KEY",
        provider: "moonshot",
        provider_label: "Moonshot (Kimi)",
        description: "API key for Moonshot / Kimi models",
        url: "https://platform.moonshot.cn/console/api-keys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "ZHIPUAI_API_KEY",
        provider: "zhipu",
        provider_label: "Zhipu GLM",
        description: "API key for Zhipu AI GLM models",
        url: "https://open.bigmodel.cn/usercenter/apikeys",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "MINIMAX_API_KEY",
        provider: "minimax",
        provider_label: "MiniMax",
        description: "API key for MiniMax models",
        url: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "DASHSCOPE_API_KEY",
        provider: "dashscope",
        provider_label: "Qwen (DashScope)",
        description: "API key for Alibaba DashScope / Qwen models",
        url: "https://dashscope.console.aliyun.com/apiKey",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "SILICONFLOW_API_KEY",
        provider: "siliconflow",
        provider_label: "SiliconFlow",
        description: "API key for SiliconFlow hosted models",
        url: "https://cloud.siliconflow.cn/account/ak",
        advanced: false,
    },
    ProviderEnvTemplate {
        key: "ARK_API_KEY",
        provider: "volcengine",
        provider_label: "Volcano Ark",
        description: "API key for ByteDance Volcano Engine Ark models",
        url: "https://console.volcengine.com/ark",
        advanced: false,
    },
];

fn env_var_info_json(
    value: Option<&str>,
    category: &str,
    provider: &str,
    provider_label: &str,
    description: &str,
    url: Option<&str>,
    advanced: bool,
) -> Value {
    let raw = value.unwrap_or("");
    let is_set = !raw.is_empty();
    json!({
        "advanced": advanced,
        "category": category,
        "description": description,
        "is_password": true,
        "is_set": is_set,
        "provider": provider,
        "provider_label": provider_label,
        "redacted_value": if is_set { json!(mask_secret(raw)) } else { Value::Null },
        "tools": [],
        "url": url,
    })
}

fn build_env_catalog_response(entries: &BTreeMap<String, String>) -> Value {
    let mut map = serde_json::Map::new();
    for tpl in BUILTIN_PROVIDER_ENV_VARS {
        let val = entries.get(tpl.key).map(String::as_str);
        map.insert(
            tpl.key.to_string(),
            env_var_info_json(
                val,
                "provider",
                tpl.provider,
                tpl.provider_label,
                tpl.description,
                Some(tpl.url),
                tpl.advanced,
            ),
        );
    }
    for (k, v) in entries {
        if map.contains_key(k) {
            continue;
        }
        map.insert(
            k.clone(),
            env_var_info_json(Some(v.as_str()), "other", "", "", "", None, false),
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
            Some((StatusCode::OK, build_env_catalog_response(&entries)))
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

        // GET returns flat EnvVarInfo map including builtin provider templates + masked secret
        let (st, got) = dispatch_env_route(&Method::GET, "/api/env", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(got["OPENAI_API_KEY"]["category"], "provider");
        assert_eq!(got["OPENAI_API_KEY"]["provider_label"], "OpenAI");
        assert_eq!(got["OPENAI_API_KEY"]["is_set"], true);
        assert_eq!(got["OPENAI_API_KEY"]["redacted_value"], "****3456");
        assert_eq!(got["ANTHROPIC_API_KEY"]["category"], "provider");
        assert_eq!(got["ANTHROPIC_API_KEY"]["is_set"], false);

        // Reveal returns raw secret
        let rev_body = serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY" })).unwrap();
        let (st, rev) =
            dispatch_env_route(&Method::POST, "/api/env/reveal", &empty, &rev_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rev["value"], "sk-test-123456");

        // Delete removes secret and resets template to unset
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
