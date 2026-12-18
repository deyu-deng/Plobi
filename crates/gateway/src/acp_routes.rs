use crate::http_util::{bad_request, extract_single_segment, internal_error, not_found, parse_json};
use crate::routes::GatewayState;
use hyper::{Method, StatusCode};
use plobi_acp::{AcpAgentEntry, AcpRegistry};
use plobi_plugin::PLUGIN_BACKEND_PREFIX;
use plobi_runtime::CallGuestTool;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

pub(crate) fn persist_acp(registry: &AcpRegistry, state: &GatewayState) {
    if let Some(ref path) = state.acp_path {
        let _ = registry.save_excluding_prefix(path, PLUGIN_BACKEND_PREFIX);
    }
}

/// Registers `call_guest` in `state.tools` when >=1 enabled ACP guest exists,
/// and unregisters it cleanly when zero enabled ACP guests remain.
pub fn sync_guest_tool(state: &GatewayState) -> usize {
    let enabled_count = state
        .acp
        .lock()
        .map(|reg| reg.list().into_iter().filter(|e| e.enabled).count())
        .unwrap_or(0);
    if enabled_count > 0 {
        state
            .tools
            .register(Arc::new(CallGuestTool::new(state.acp.clone())));
    } else {
        state.tools.unregister("call_guest");
    }
    enabled_count
}

/// Extracts `<id>` from `POST /api/acp/agents/<id>/test`.
pub fn extract_acp_test_id(path: &str) -> Option<String> {
    extract_single_segment(path, "/api/acp/agents/", "/test")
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
            let entry: AcpAgentEntry = match parse_json(body, "acp agent") {
                Ok(e) => e,
                Err(resp) => return Some(resp),
            };
            if entry.id.trim().is_empty() || entry.command.trim().is_empty() {
                return Some(bad_request("acp agent id and command must not be empty"));
            }
            let saved = entry.clone();
            {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                guard.register(entry);
                persist_acp(&guard, state);
            }
            let _ = sync_guest_tool(state);
            Some((StatusCode::CREATED, json!({ "agent": saved })))
        }
        (&Method::DELETE, p) if p.starts_with("/api/acp/agents/") => {
            let id = extract_single_segment(p, "/api/acp/agents/", "")?;
            let removed = {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                let rem = guard.remove(&id);
                if rem.is_some() {
                    persist_acp(&guard, state);
                }
                rem
            };
            match removed {
                Some(_) => {
                    let _ = sync_guest_tool(state);
                    Some((StatusCode::OK, json!({ "deleted": id })))
                }
                None => Some(not_found(format!("acp agent '{id}' not found"))),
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
        assert!(state.tools.get("call_guest").is_some());
        assert_eq!(
            extract_acp_test_id("/api/acp/agents/codex%2Dcli/test").as_deref(),
            Some("codex-cli")
        );

        let mut cap_q = BTreeMap::new();
        cap_q.insert("capability".into(), "code_edit".into());
        let (st, filtered) =
            dispatch_acp_route(&Method::GET, "/api/acp/agents", &cap_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(filtered["agents"].as_array().unwrap().len(), 1);

        let (st, del) =
            dispatch_acp_route(&Method::DELETE, "/api/acp/agents/codex", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "codex");
        assert!(state.tools.get("call_guest").is_none());

        let _ = std::fs::remove_file(&tmp_acp);
    }
}
