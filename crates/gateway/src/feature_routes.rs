use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::{
    deep_merge_json, load_structured_config, plobi_home_for_state, save_structured_config,
};
use hyper::{Method, StatusCode};
use plobi_tools::ToolOrigin;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
struct PausedPayload {
    paused: bool,
}

#[derive(Deserialize)]
struct ToolsetTogglePayload {
    enabled: bool,
}

pub(crate) fn read_disabled_toolsets(cfg: &Value) -> BTreeSet<String> {
    cfg.get("toolsets")
        .and_then(|t| t.get("disabled"))
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn build_toolsets_list(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = read_disabled_toolsets(&cfg);
    let mut builtin_tools: Vec<Value> = Vec::new();
    let mut grouped: BTreeMap<String, (String, bool, Vec<Value>)> = BTreeMap::new();

    // Seed configured MCP servers so servers with 0 cached tools still show up cleanly.
    for server in state.mcp.list_servers() {
        let key = format!("mcp:{}", server.name);
        grouped.insert(
            key.clone(),
            (
                "mcp".to_string(),
                server.enabled && !disabled.contains(&key),
                Vec::new(),
            ),
        );
    }

    // Populate all active tools from the single unified `ToolRegistry`.
    for desc in state.tools.list_descriptors(None) {
        match desc.origin {
            ToolOrigin::Builtin => builtin_tools.push(json!(desc.name)),
            ToolOrigin::Runtime | ToolOrigin::Plugin => {
                let key = desc.toolset.clone();
                let entry = grouped.entry(key.clone()).or_insert_with(|| {
                    (
                        match desc.origin {
                            ToolOrigin::Plugin => "plugin".to_string(),
                            _ => "runtime".to_string(),
                        },
                        !disabled.contains(&key),
                        Vec::new(),
                    )
                });
                entry.2.push(json!(desc.name));
            }
            ToolOrigin::Mcp => {
                let key = desc.source_id.clone();
                let entry = grouped.entry(key.clone()).or_insert_with(|| {
                    ("mcp".to_string(), !disabled.contains(&key), Vec::new())
                });
                entry.2.push(json!(desc.name));
            }
        }
    }

    let mut toolsets = vec![json!({
        "name": "builtin",
        "enabled": !disabled.contains("builtin"),
        "source": "builtin",
        "tools": builtin_tools,
    })];
    for (name, (source, enabled, tools)) in grouped {
        toolsets.push(json!({
            "name": name,
            "enabled": enabled,
            "source": source,
            "tools": tools,
        }));
    }
    toolsets
}

fn extract_toolset_name(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/tools/toolsets/")?.trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn scan_learning_graph(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let mut nodes = Vec::new();
    let mut edges = Vec::new();

    let mem_dir = home.join("memories");
    if let Ok(entries) = std::fs::read_dir(&mem_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("md") {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    let bytes = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    nodes.push(json!({
                        "id": format!("memory:{stem}"),
                        "label": stem,
                        "kind": "memory",
                        "size": bytes,
                    }));
                }
            }
        }
    }

    let skills_dir = home.join("skills");
    if let Ok(entries) = std::fs::read_dir(&skills_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && p.join("SKILL.md").is_file() {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    nodes.push(json!({
                        "id": format!("skill:{name}"),
                        "label": name,
                        "kind": "skill",
                    }));
                    if nodes.iter().any(|n| n["id"] == "memory:MEMORY") {
                        edges.push(json!({
                            "source": "memory:MEMORY",
                            "target": format!("skill:{name}"),
                            "kind": "references",
                        }));
                    }
                }
            }
        }
    }

    json!({ "nodes": nodes, "edges": edges })
}

fn redact_proxy(raw: &str) -> String {
    let trimmed = raw.trim();
    if let (Some(scheme_end), Some(at_pos)) = (trimmed.find("://"), trimmed.rfind('@')) {
        let host_start = scheme_end + 3;
        if at_pos > host_start {
            return format!("{}***@{}", &trimmed[..host_start], &trimmed[at_pos + 1..]);
        }
    }
    trimmed.to_string()
}

pub(crate) fn set_toolset_enabled(
    state: &GatewayState,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    let mut cfg = load_structured_config(state);
    let mut disabled = read_disabled_toolsets(&cfg);
    if enabled {
        disabled.remove(name);
    } else {
        disabled.insert(name.to_string());
    }
    let list: Vec<Value> = disabled.into_iter().map(Value::String).collect();
    deep_merge_json(&mut cfg, &json!({ "toolsets": { "disabled": list } }));
    save_structured_config(state, &cfg)
}

/// Handles peripheral dashboard routes: `/api/tools/toolsets/{name}`, `/api/curator*`,
/// `/api/learning*`, `/api/network/{system-proxy,egress}`, `/api/messaging/platforms`,
/// and `/api/plobi/update/check`.
pub fn dispatch_feature_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, p) if p.starts_with("/api/tools/toolsets/") => {
            let name = extract_toolset_name(p)?;
            let found = build_toolsets_list(state)
                .into_iter()
                .find(|ts| ts["name"].as_str() == Some(name.as_str()));
            Some(match found {
                Some(ts) => (StatusCode::OK, json!({ "toolset": ts })),
                None => (
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("toolset '{name}' not found") }),
                ),
            })
        }
        (&Method::POST, p) if p.starts_with("/api/tools/toolsets/") => {
            let name = extract_toolset_name(p)?;
            let Ok(payload) = serde_json::from_slice::<ToolsetTogglePayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid toolset toggle json" }),
                ));
            };
            Some(match set_toolset_enabled(state, &name, payload.enabled) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "name": name, "enabled": payload.enabled }),
                ),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                ),
            })
        }
        (&Method::GET, "/api/curator") => {
            let cfg = load_structured_config(state);
            let paused = cfg
                .get("curator")
                .and_then(|c| c.get("paused"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            Some((
                StatusCode::OK,
                json!({
                    "paused": paused,
                    "pending_count": 0,
                    "last_run_at": Value::Null,
                }),
            ))
        }
        (&Method::POST, "/api/curator/paused") => {
            let Ok(payload) = serde_json::from_slice::<PausedPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid curator paused json" }),
                ));
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &json!({ "curator": { "paused": payload.paused } }));
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (StatusCode::OK, json!({ "ok": true, "paused": payload.paused })),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                ),
            })
        }
        (&Method::GET, "/api/learning") => {
            let graph = scan_learning_graph(state);
            let node_count = graph["nodes"].as_array().map(|a| a.len()).unwrap_or(0);
            Some((
                StatusCode::OK,
                json!({
                    "enabled": true,
                    "node_count": node_count,
                    "recent": [],
                }),
            ))
        }
        (&Method::GET, "/api/learning/graph") => Some((StatusCode::OK, scan_learning_graph(state))),
        (&Method::GET, "/api/network/system-proxy") => {
            let proxy_env = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]
                .into_iter()
                .find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()))
                .map(|raw| redact_proxy(&raw));
            Some((
                StatusCode::OK,
                json!({
                    "enabled": proxy_env.is_some(),
                    "proxy_url": proxy_env,
                }),
            ))
        }
        (&Method::GET, "/api/network/egress") => {
            let cfg = load_structured_config(state);
            let egress = cfg
                .get("network")
                .and_then(|n| n.get("egress"))
                .cloned()
                .unwrap_or_else(|| json!({ "mode": "direct", "nodes": [] }));
            Some((StatusCode::OK, egress))
        }
        (&Method::GET, "/api/messaging/platforms") => {
            Some((StatusCode::OK, json!({ "platforms": [] })))
        }
        (&Method::GET, "/api/plobi/update/check") => Some((
            StatusCode::OK,
            json!({
                "current_version": env!("CARGO_PKG_VERSION"),
                "latest_version": env!("CARGO_PKG_VERSION"),
                "update_available": false,
            }),
        )),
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
    fn toolset_toggle_curator_learning_and_update_routes_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-feat-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("memories")).unwrap();
        std::fs::create_dir_all(tmp.join("skills").join("demo-skill")).unwrap();
        std::fs::write(tmp.join("memories").join("MEMORY.md"), "hello").unwrap();
        std::fs::write(tmp.join("skills").join("demo-skill").join("SKILL.md"), "# demo").unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Toggle builtin toolset off & verify detail reflects it
        let off = serde_json::to_vec(&json!({ "enabled": false })).unwrap();
        let (st, toggled) =
            dispatch_feature_route(&Method::POST, "/api/tools/toolsets/builtin", &off, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled["enabled"], false);

        let (st, detail) =
            dispatch_feature_route(&Method::GET, "/api/tools/toolsets/builtin", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail["toolset"]["enabled"], false);

        // Curator pause round-trip
        let (st, _) = dispatch_feature_route(
            &Method::POST,
            "/api/curator/paused",
            &serde_json::to_vec(&json!({ "paused": true })).unwrap(),
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, cur) =
            dispatch_feature_route(&Method::GET, "/api/curator", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cur["paused"], true);

        // Learning graph scans memories + skills
        let (st, graph) =
            dispatch_feature_route(&Method::GET, "/api/learning/graph", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(graph["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(graph["edges"].as_array().unwrap().len(), 1);

        // Update check & messaging platforms
        let (st, upd) =
            dispatch_feature_route(&Method::GET, "/api/plobi/update/check", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(upd["update_available"], false);

        let (st, msg) =
            dispatch_feature_route(&Method::GET, "/api/messaging/platforms", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(msg["platforms"], json!([]));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
