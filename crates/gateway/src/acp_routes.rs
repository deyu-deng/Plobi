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

/// Builds an `OffloadAgent` JSON view from a registered `AcpAgentEntry`.
fn acp_entry_to_offload_agent(entry: &AcpAgentEntry) -> Value {
    let caps: serde_json::Map<String, Value> = entry
        .capabilities
        .iter()
        .map(|c| (c.clone(), json!(true)))
        .collect();
    json!({
        "name": entry.id,
        "installed": true,
        "binary": entry.command,
        "version": "",
        "logged_in": {
            "value": Value::Null,
            "source": "unknown",
            "detail": ""
        },
        "login_hint": false,
        "permission_flag": "",
        "permission_modes": [],
        "capabilities": caps,
        "can_use": entry.enabled,
        "why_not": if entry.enabled { "" } else { "disabled" },
        "enabled": entry.enabled,
        "resume_supported": false,
        "dispatch_ready": true,
        "install": Value::Null,
        "accounts": [],
        "selected_account": "",
        "today": {
            "rounds": 0,
            "total_usd": Value::Null,
            "cost_status": "unknown",
            "last_ts": ""
        },
        "last_round": Value::Null
    })
}

/// Handles `/api/acp/agents`, `/api/acp/agents/{id}`, `/api/offload/agents`,
/// `/api/offload/agents/{name}/enabled`, and `/api/external-sessions/sources`.
pub fn dispatch_acp_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/offload/agents") => {
            let agents: Vec<Value> = state
                .acp
                .lock()
                .map(|reg| {
                    reg.list()
                        .into_iter()
                        .map(acp_entry_to_offload_agent)
                        .collect()
                })
                .unwrap_or_default();
            let probed_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs().to_string())
                .unwrap_or_default();
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "agents": agents,
                        "probed_at": probed_at,
                        "probe_ttl_seconds": 60,
                        "acp_probe_pending": 0,
                        "note": ""
                    }
                }),
            ))
        }
        (&Method::PUT, p) if p.starts_with("/api/offload/agents/") && p.ends_with("/enabled") => {
            let name = extract_single_segment(p, "/api/offload/agents/", "/enabled")?;
            let payload: Value = match parse_json(body, "offload agent enabled") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some(enabled) = payload.get("enabled").and_then(Value::as_bool) else {
                return Some(bad_request("missing boolean field 'enabled'"));
            };
            let updated = {
                let Ok(mut guard) = state.acp.lock() else {
                    return Some(internal_error("acp lock poisoned"));
                };
                let Ok(existing) = guard.get(&name).cloned() else {
                    return Some(not_found(format!("offload agent '{name}' not found")));
                };
                let mut next = existing;
                next.enabled = enabled;
                guard.register(next);
                persist_acp(&guard, state);
                true
            };
            if updated {
                let _ = sync_guest_tool(state);
            }
            Some((
                StatusCode::OK,
                json!({ "ok": true, "name": name, "enabled": enabled }),
            ))
        }
        (&Method::GET, "/api/external-sessions/sources") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "data": {
                    "sources": []
                }
            }),
        )),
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

        // Offload guest surface routes backed by state.acp
        let (st, offload) =
            dispatch_acp_route(&Method::GET, "/api/offload/agents", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(offload["ok"], true);
        assert_eq!(offload["data"]["agents"].as_array().unwrap().len(), 1);
        assert_eq!(offload["data"]["agents"][0]["name"], "codex");
        assert_eq!(offload["data"]["agents"][0]["enabled"], true);

        let toggle_body = serde_json::to_vec(&json!({ "enabled": false })).unwrap();
        let (st, toggled) = dispatch_acp_route(
            &Method::PUT,
            "/api/offload/agents/codex/enabled",
            &empty,
            &toggle_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled["enabled"], false);
        assert!(state.tools.get("call_guest").is_none());

        let (st, sources) = dispatch_acp_route(
            &Method::GET,
            "/api/external-sessions/sources",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sources["ok"], true);
        assert!(sources["data"]["sources"].is_array());

        let (st, del) =
            dispatch_acp_route(&Method::DELETE, "/api/acp/agents/codex", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "codex");
        assert!(state.tools.get("call_guest").is_none());

        let _ = std::fs::remove_file(&tmp_acp);
    }
}
