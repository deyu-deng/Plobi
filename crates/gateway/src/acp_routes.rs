use crate::routes::{percent_decode_segment, GatewayState};
use hyper::{Method, StatusCode};
use plobi_acp::{AcpAgentEntry, AcpRegistry};
use plobi_plugin::PLUGIN_BACKEND_PREFIX;
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn persist_acp(registry: &AcpRegistry, state: &GatewayState) {
    if let Some(ref path) = state.acp_path {
        let _ = registry.save_excluding_prefix(path, PLUGIN_BACKEND_PREFIX);
    }
}

/// Extracts `<id>` from `POST /api/acp/agents/<id>/test`.
pub fn extract_acp_test_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/acp/agents/")?;
    let id_raw = rest.strip_suffix("/test")?.trim_end_matches('/');
    if id_raw.is_empty() || id_raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(id_raw))
}

/// Handles `/api/acp/agents` and `/api/acp/agents/{id}` routes.
pub fn dispatch_acp_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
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
            let Ok(entry) = serde_json::from_slice::<AcpAgentEntry>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid acp agent json" }),
                ));
            };
            if entry.id.trim().is_empty() || entry.command.trim().is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "acp agent id and command must not be empty" }),
                ));
            }
            let Ok(mut guard) = state.acp.lock() else {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "acp lock poisoned" }),
                ));
            };
            let saved = entry.clone();
            guard.register(entry);
            persist_acp(&guard, state);
            Some((StatusCode::CREATED, json!({ "agent": saved })))
        }
        (&Method::DELETE, p) if p.starts_with("/api/acp/agents/") => {
            let id = percent_decode_segment(
                p.strip_prefix("/api/acp/agents/")
                    .unwrap_or("")
                    .trim_end_matches('/'),
            );
            if id.is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "acp agent id must not be empty" }),
                ));
            }
            let Ok(mut guard) = state.acp.lock() else {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "acp lock poisoned" }),
                ));
            };
            match guard.remove(&id) {
                Some(_) => {
                    persist_acp(&guard, state);
                    Some((StatusCode::OK, json!({ "deleted": id })))
                }
                None => Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("acp agent '{id}' not found") }),
                )),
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
        assert_eq!(
            extract_acp_test_id("/api/acp/agents/codex%2Dcli/test").as_deref(),
            Some("codex-cli")
        );

        let mut cap_q = BTreeMap::new();
        cap_q.insert("capability".into(), "code_edit".into());
        let (st, found) =
            dispatch_acp_route(&Method::GET, "/api/acp/agents", &cap_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(found["agents"].as_array().unwrap().len(), 1);

        let (st, _) =
            dispatch_acp_route(&Method::DELETE, "/api/acp/agents/codex", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);

        let _ = std::fs::remove_file(&tmp_acp);
    }
}
