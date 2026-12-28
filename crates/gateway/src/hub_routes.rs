use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use plobi_mcp::{McpServerConfig, McpTransport};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
struct CatalogInstallPayload {
    name: String,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct EnvProbePayload {
    key: String,
    #[serde(default)]
    value: String,
    #[serde(default)]
    api_key: String,
}

fn is_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.starts_with('.')
}

fn builtin_mcp_catalog() -> Vec<Value> {
    vec![
        json!({
            "name": "filesystem",
            "title": "Filesystem",
            "description": "Local filesystem read/write access via stdio MCP.",
            "transport": "stdio",
            "command": "npx",
            "args": ["-y", "@modelcontextprotocol/server-filesystem"],
            "env_keys": [],
        }),
        json!({
            "name": "fetch",
            "title": "Web Fetch",
            "description": "HTTP page fetching and markdown conversion.",
            "transport": "stdio",
            "command": "uvx",
            "args": ["mcp-server-fetch"],
            "env_keys": [],
        }),
        json!({
            "name": "github",
            "title": "GitHub",
            "description": "Repositories, issues, and pull requests.",
            "transport": "stdio",
            "command": "npx",
            "args": ["-y", "@modelcontextprotocol/server-github"],
            "env_keys": ["GITHUB_PERSONAL_ACCESS_TOKEN"],
        }),
    ]
}

fn scan_local_skills(state: &GatewayState, query: &str) -> Vec<Value> {
    let q = query.trim().to_lowercase();
    let dir = plobi_home_for_state(state).join("skills");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() || !p.join("SKILL.md").is_file() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !q.is_empty() && !name.to_lowercase().contains(&q) {
            continue;
        }
        out.push(json!({
            "name": name,
            "source": "local",
            "installed": true,
            "description": "",
        }));
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    out
}

/// Handles hub/catalog and diagnostic routes:
/// `/api/mcp/catalog`, `/api/mcp/catalog/install`, `/api/skills/hub/{sources,search}`,
/// `/api/cron/scripts`, `/api/env/probe`, `/api/ops/debug-share`, and `/api/audio/elevenlabs/voices`.
pub fn dispatch_hub_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/mcp/catalog") => {
            let installed: std::collections::BTreeSet<String> = state
                .mcp
                .list_servers()
                .into_iter()
                .map(|s| s.name)
                .collect();
            let entries: Vec<Value> = builtin_mcp_catalog()
                .into_iter()
                .map(|mut item| {
                    let is_inst = item["name"]
                        .as_str()
                        .map(|n| installed.contains(n))
                        .unwrap_or(false);
                    item["installed"] = json!(is_inst);
                    item
                })
                .collect();
            Some((StatusCode::OK, json!({ "entries": entries })))
        }
        (&Method::POST, "/api/mcp/catalog/install") => {
            let Ok(payload) = serde_json::from_slice::<CatalogInstallPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid mcp catalog install json" }),
                ));
            };
            let target = builtin_mcp_catalog()
                .into_iter()
                .find(|item| item["name"].as_str() == Some(payload.name.trim()));
            let Some(entry) = target else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("catalog entry '{}' not found", payload.name) }),
                ));
            };
            let name = entry["name"].as_str().unwrap_or("").to_string();
            let command = entry["command"].as_str().unwrap_or("").to_string();
            let args: Vec<String> = entry["args"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(ToString::to_string))
                        .collect()
                })
                .unwrap_or_default();
            state.mcp.upsert_server(McpServerConfig {
                name: name.clone(),
                transport: McpTransport::Stdio {
                    command,
                    args,
                    env: payload.env.into_iter().collect(),
                },
                enabled: true,
            });
            if let Some(ref mcp_path) = state.mcp_path {
                let _ = state.mcp.save_to(mcp_path);
            }
            Some((
                StatusCode::OK,
                json!({ "ok": true, "name": name, "action": "installed" }),
            ))
        }
        (&Method::GET, "/api/skills/hub/sources") => {
            let mut sources = vec![
                json!({
                    "id": "local",
                    "name": "Local Skills",
                    "label": "本地技能",
                    "available": true,
                    "rate_limited": false,
                    "enabled": true,
                }),
                json!({
                    "id": "official",
                    "name": "Official Skills",
                    "label": "官方与插件技能",
                    "available": true,
                    "rate_limited": false,
                    "enabled": true,
                }),
            ];
            for src in crate::learning_routes::AUTHORITATIVE_SKILL_SOURCES {
                sources.push(json!({
                    "id": src.id,
                    "name": src.name,
                    "label": src.label,
                    "repo": src.repo,
                    "available": true,
                    "rate_limited": false,
                    "enabled": true,
                }));
            }
            Some((StatusCode::OK, json!({ "sources": sources })))
        }
        (&Method::GET, "/api/skills/hub/search") => {
            let q = query_map.get("q").map(String::as_str).unwrap_or("");
            let q_low = q.trim().to_lowercase();
            let source_filter = query_map
                .get("source")
                .map(|s| s.trim().to_lowercase())
                .unwrap_or_default();
            let limit = query_map
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(20)
                .clamp(1, 100);

            let mut results: Vec<Value> = Vec::new();
            let mut installed_names = std::collections::HashSet::new();

            let local = scan_local_skills(state, q);
            for item in &local {
                if let Some(n) = item.get("name").and_then(Value::as_str) {
                    installed_names.insert(n.to_string());
                }
            }
            if source_filter.is_empty() || source_filter == "all" || source_filter == "local" {
                results.extend(local);
            }

            if source_filter.is_empty()
                || source_filter == "all"
                || source_filter == "official"
                || source_filter == "remote"
            {
                let cfg = crate::settings_routes::load_structured_config(state);
                let (remote_skills, _) =
                    crate::learning_routes::fetch_and_cache_skill_registry(state, &cfg);
                for item in remote_skills {
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if name.is_empty() {
                        continue;
                    }
                    let desc = item
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let ident = item
                        .get("identifier")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| format!("official:{name}"));
                    if !q_low.is_empty()
                        && !name.to_lowercase().contains(&q_low)
                        && !desc.to_lowercase().contains(&q_low)
                        && !ident.to_lowercase().contains(&q_low)
                    {
                        continue;
                    }
                    if results
                        .iter()
                        .any(|r| r.get("name").and_then(Value::as_str) == Some(name))
                    {
                        continue;
                    }
                    results.push(json!({
                        "name": name,
                        "identifier": ident,
                        "source": item.get("source").and_then(Value::as_str).unwrap_or("official"),
                        "installed": installed_names.contains(name),
                        "description": desc,
                        "download_url": item.get("download_url").or_else(|| item.get("url")).cloned().unwrap_or(Value::Null),
                    }));
                }
            }

            for src in crate::learning_routes::AUTHORITATIVE_SKILL_SOURCES {
                if !source_filter.is_empty()
                    && source_filter != "all"
                    && source_filter != "remote"
                    && source_filter != src.id
                {
                    continue;
                }
                let (gh_skills, _) =
                    crate::learning_routes::fetch_authoritative_github_skills(state, src, false);
                for item in gh_skills {
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if name.is_empty() {
                        continue;
                    }
                    let desc = item
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let ident = item
                        .get("identifier")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| format!("github:{}/{name}", src.repo));
                    if !q_low.is_empty()
                        && !name.to_lowercase().contains(&q_low)
                        && !desc.to_lowercase().contains(&q_low)
                        && !ident.to_lowercase().contains(&q_low)
                    {
                        continue;
                    }
                    if results.iter().any(|r| {
                        r.get("identifier").and_then(Value::as_str) == Some(ident.as_str())
                    }) {
                        continue;
                    }
                    results.push(json!({
                        "name": name,
                        "identifier": ident,
                        "source": src.id,
                        "repo": src.repo,
                        "installed": installed_names.contains(name),
                        "description": desc,
                        "download_url": item.get("download_url").cloned().unwrap_or(Value::Null),
                    }));
                }
            }

            results.truncate(limit);
            Some((StatusCode::OK, json!({ "results": results })))
        }
        (&Method::GET, "/api/cron/scripts") => {
            let scripts_dir = plobi_home_for_state(state).join("cron").join("scripts");
            let mut scripts = Vec::new();
            if let Ok(entries) = std::fs::read_dir(&scripts_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file() {
                        if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                            scripts.push(n.to_string());
                        }
                    }
                }
            }
            scripts.sort();
            if let Some(requested) = query_map
                .get("name")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !is_safe_filename(requested) {
                    return Some((
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "invalid script name" }),
                    ));
                }
                let target = scripts_dir.join(requested);
                match std::fs::read_to_string(&target) {
                    Ok(content) => Some((
                        StatusCode::OK,
                        json!({ "scripts": scripts, "name": requested, "content": content }),
                    )),
                    Err(_) => Some((
                        StatusCode::NOT_FOUND,
                        json!({ "error": "script not found" }),
                    )),
                }
            } else {
                Some((StatusCode::OK, json!({ "scripts": scripts })))
            }
        }
        (&Method::POST, "/api/env/probe") => {
            let Ok(payload) = serde_json::from_slice::<EnvProbePayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid env probe json" }),
                ));
            };
            let key = payload.key.trim();
            if key.is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "key must not be empty" }),
                ));
            }
            Some(offline_env_probe(
                key,
                payload.value.trim(),
                payload.api_key.trim(),
            ))
        }
        (&Method::POST, "/api/ops/debug-share") => {
            let home = plobi_home_for_state(state);
            let debug_dir = home.join("debug");
            if let Err(err) = std::fs::create_dir_all(&debug_dir) {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                ));
            }
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let report_path = debug_dir.join(format!("report-{ts}.json"));
            let report = json!({
                "engine": "rust",
                "version": env!("CARGO_PKG_VERSION"),
                "schema_version": state.db.schema_version(),
                "fts_enabled": state.db.fts_enabled(),
                "providers_count": state.list_provider_ids().len(),
                "mcp_servers_count": state.mcp.list_servers().len(),
                "generated_at": ts,
            });
            let serialized = serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".into());
            match std::fs::write(&report_path, serialized) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "local_path": report_path.display().to_string(),
                        "uploaded": false,
                    }),
                )),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                )),
            }
        }
        (&Method::GET, "/api/audio/elevenlabs/voices") => {
            Some((StatusCode::OK, json!({ "voices": [] })))
        }
        _ => None,
    }
}

fn offline_env_probe(key: &str, value: &str, api_key: &str) -> (StatusCode, Value) {
    let candidate = if !api_key.is_empty() { api_key } else { value };
    let configured = !candidate.is_empty()
        || std::env::var(key)
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false);
    (
        StatusCode::OK,
        json!({
            "ok": configured,
            "reachable": configured,
            "supported": false,
            "key": key,
            "message": if configured { "configured (offline probe)" } else { "missing value" },
            "detail": if configured { "configured (offline probe)" } else { "missing value" },
        }),
    )
}

/// Async unified handler for `POST /api/env/probe`.
/// Live-probes `<base_url>/models` via `plobi-proxy` for `custom:<id>` endpoints
/// or any `http(s)://` base URL value; falls back to offline presence check otherwise.
pub async fn handle_env_probe(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let Ok(payload) = serde_json::from_slice::<EnvProbePayload>(body) else {
        return (
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid env probe json" }),
        );
    };
    let key = payload.key.trim();
    if key.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            json!({ "error": "key must not be empty" }),
        );
    }

    let mut target_url: Option<String> = None;
    let mut target_api_key: Option<String> = None;
    let mut target_protocol: Option<String> = None;

    if let Some(custom_id) = key.strip_prefix("custom:") {
        let cfg = crate::settings_routes::load_structured_config(state);
        if let Some(list) = cfg.get("custom_providers").and_then(Value::as_array) {
            if let Some(entry) = list
                .iter()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(custom_id))
            {
                target_url = entry
                    .get("base_url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                target_api_key = entry
                    .get("api_key")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                target_protocol = entry
                    .get("protocol")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
        }
    }

    if target_url.is_none() {
        let val = payload.value.trim();
        let env_val = if val.is_empty() && key.ends_with("_BASE_URL") {
            std::env::var(key).ok().unwrap_or_default()
        } else {
            val.to_string()
        };
        let trimmed = env_val.trim();
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            target_url = Some(trimmed.to_string());
        }
    }

    if target_api_key.is_none() {
        let ak = payload.api_key.trim();
        if !ak.is_empty() {
            target_api_key = Some(ak.to_string());
        }
    }

    let Some(base_url) = target_url else {
        return offline_env_probe(key, payload.value.trim(), payload.api_key.trim());
    };

    let client = match plobi_proxy::build_shared_client() {
        Ok(c) => c,
        Err(err) => {
            return (
                StatusCode::OK,
                json!({
                    "ok": false,
                    "reachable": false,
                    "supported": true,
                    "key": key,
                    "message": format!("client error: {err}"),
                    "models": Value::Null,
                }),
            )
        }
    };

    match plobi_proxy::probe_models_endpoint(
        &client,
        &base_url,
        target_api_key.as_deref(),
        target_protocol.as_deref(),
        8_000,
    )
    .await
    {
        Ok(models) => {
            let count = models.len();
            (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "reachable": true,
                    "supported": true,
                    "key": key,
                    "message": format!("connected ({count} models)"),
                    "sample": models.first().cloned().unwrap_or_default(),
                    "models": models,
                }),
            )
        }
        Err(err) => (
            StatusCode::OK,
            json!({
                "ok": false,
                "reachable": false,
                "supported": true,
                "key": key,
                "message": err,
                "models": Value::Null,
            }),
        ),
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
    fn mcp_catalog_skills_hub_cron_scripts_env_probe_and_debug_share_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-hub-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("skills").join("rust-audit")).unwrap();
        std::fs::write(
            tmp.join("skills").join("rust-audit").join("SKILL.md"),
            "# audit",
        )
        .unwrap();
        std::fs::create_dir_all(tmp.join("cron").join("scripts")).unwrap();
        std::fs::write(
            tmp.join("cron").join("scripts").join("daily.sh"),
            "echo ok\n",
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone())
        .with_mcp_path(tmp.join("mcp").join("servers.json"));
        let empty = BTreeMap::new();

        // Catalog list & install
        let (st, cat) =
            dispatch_hub_route(&Method::GET, "/api/mcp/catalog", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(cat["entries"].as_array().unwrap().len() >= 3);

        let inst_body = serde_json::to_vec(&json!({ "name": "fetch" })).unwrap();
        let (st, inst) = dispatch_hub_route(
            &Method::POST,
            "/api/mcp/catalog/install",
            &empty,
            &inst_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inst["ok"], true);
        assert!(state.mcp.get_server("fetch").is_some());

        // Skills hub search
        let mut q = BTreeMap::new();
        q.insert("q".into(), "rust".into());
        let (st, hub) =
            dispatch_hub_route(&Method::GET, "/api/skills/hub/search", &q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(hub["results"][0]["name"], "rust-audit");

        // Cron scripts list, read, and traversal block
        let (st, list) =
            dispatch_hub_route(&Method::GET, "/api/cron/scripts", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list["scripts"], json!(["daily.sh"]));

        let mut sq = BTreeMap::new();
        sq.insert("name".into(), "daily.sh".into());
        let (st, read) =
            dispatch_hub_route(&Method::GET, "/api/cron/scripts", &sq, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(read["content"], "echo ok\n");

        let mut bad_sq = BTreeMap::new();
        bad_sq.insert("name".into(), "../config.json".into());
        let (st, _) =
            dispatch_hub_route(&Method::GET, "/api/cron/scripts", &bad_sq, &[], &state).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Env probe & local debug-share
        let (st, probe) = dispatch_hub_route(
            &Method::POST,
            "/api/env/probe",
            &empty,
            &serde_json::to_vec(&json!({ "key": "OPENAI_API_KEY", "api_key": "sk-test" })).unwrap(),
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(probe["ok"], true);

        let (st, dbg) =
            dispatch_hub_route(&Method::POST, "/api/ops/debug-share", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(dbg["uploaded"], false);
        assert!(std::path::Path::new(dbg["local_path"].as_str().unwrap()).is_file());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
