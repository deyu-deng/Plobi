use crate::routes::{
    parse_bool_query, percent_decode_segment, state_error_to_http, GatewayState,
};
use crate::session_routes::{handle_compact, handle_restore, handle_rewind};
use hyper::{Method, StatusCode};
use plobi_state::{ListSessionsQuery, SessionDb};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const RESERVED_AGENT_NAMES: &[&str] = &["roster", "sessions"];

fn extract_agent_id_only(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/agents/")?.trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') || RESERVED_AGENT_NAMES.contains(&rest) {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn extract_agent_subpath(path: &str, suffix: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/agents/")?;
    let id_raw = rest.strip_suffix(suffix)?.trim_end_matches('/');
    if id_raw.is_empty() || id_raw.contains('/') || RESERVED_AGENT_NAMES.contains(&id_raw) {
        return None;
    }
    Some(percent_decode_segment(id_raw))
}

fn resolve_agent_thread_id(
    state: &GatewayState,
    agent_id: &str,
) -> Result<String, (StatusCode, Value)> {
    state
        .db
        .ensure_agent_thread(agent_id, "desktop", None, None)
        .map(|t| t.id)
        .map_err(state_error_to_http)
}

/// Handles canonical `/api/agents/*` and `/api/profiles` routes under the
/// one-Agent-one-continuous-conversation model.
pub fn dispatch_agent_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/agents/roster") | (&Method::GET, "/api/profiles") => {
            let mut seen = BTreeSet::new();
            seen.insert("default".to_string());
            if let Ok(rows) = state.db.list_sessions(&ListSessionsQuery {
                include_archived: true,
                limit: 500,
                ..Default::default()
            }) {
                for s in rows {
                    let id = s.agent_id.trim();
                    if !id.is_empty() {
                        seen.insert(id.to_string());
                    }
                }
            }
            let agents: Vec<Value> = seen
                .into_iter()
                .map(|id| {
                    json!({
                        "id": id,
                        "name": id,
                        "thread_id": SessionDb::canonical_agent_thread_id(&id),
                    })
                })
                .collect();
            Some((
                StatusCode::OK,
                json!({ "agents": agents, "profiles": agents }),
            ))
        }
        (&Method::GET, "/api/agents/sessions") => {
            let agent_filter = query_map
                .get("agent")
                .or_else(|| query_map.get("agent_id"))
                .cloned();
            let query = ListSessionsQuery {
                source: query_map.get("source").cloned(),
                agent_id: agent_filter,
                archived_only: parse_bool_query(query_map, "archived_only"),
                include_archived: parse_bool_query(query_map, "include_archived"),
                limit: query_map
                    .get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(100),
                offset: query_map
                    .get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0),
                ..Default::default()
            };
            Some(match state.db.list_sessions(&query) {
                Ok(sessions) => {
                    let mut agent_totals: BTreeMap<String, usize> = BTreeMap::new();
                    for s in &sessions {
                        let key = if s.agent_id.trim().is_empty() {
                            "default".to_string()
                        } else {
                            s.agent_id.clone()
                        };
                        *agent_totals.entry(key).or_insert(0) += 1;
                    }
                    (
                        StatusCode::OK,
                        json!({
                            "sessions": sessions,
                            "agent_totals": agent_totals,
                        }),
                    )
                }
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::GET, p) => {
            if let Some(agent_id) = extract_agent_subpath(p, "/thread") {
                return Some(
                    match state.db.ensure_agent_thread(&agent_id, "desktop", None, None) {
                        Ok(thread) => (StatusCode::OK, json!({ "thread": thread })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/messages") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                let include_inactive = parse_bool_query(query_map, "include_inactive");
                let from_end = parse_bool_query(query_map, "from_end");
                let limit = query_map.get("limit").and_then(|v| v.parse::<usize>().ok());
                return Some(
                    match state
                        .db
                        .get_messages(&thread_id, include_inactive, limit, from_end)
                    {
                        Ok(messages) => (
                            StatusCode::OK,
                            json!({
                                "agent_id": agent_id,
                                "thread_id": thread_id,
                                "messages": messages,
                            }),
                        ),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(agent_id) = extract_agent_id_only(p) {
                let thread = match state.db.ensure_agent_thread(&agent_id, "desktop", None, None) {
                    Ok(t) => t,
                    Err(err) => return Some(state_error_to_http(err)),
                };
                let msg_count = state
                    .db
                    .get_messages(&thread.id, false, None, false)
                    .map(|m| m.len())
                    .unwrap_or(0);
                return Some((
                    StatusCode::OK,
                    json!({
                        "agent": {
                            "id": agent_id,
                            "name": agent_id,
                            "thread_id": thread.id,
                            "model": thread.model,
                            "cwd": thread.cwd,
                            "message_count": msg_count,
                        },
                        "thread": thread,
                    }),
                ));
            }
            None
        }
        (&Method::POST, p) => {
            if let Some(agent_id) = extract_agent_subpath(p, "/compact") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_compact(state, &thread_id, body, true));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/rewind") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_rewind(state, &thread_id, body));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/restore") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_restore(state, &thread_id, body));
            }
            None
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
    fn agent_detail_and_reserved_paths_behave_cleanly() {
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        );
        let empty = BTreeMap::new();

        assert!(extract_agent_id_only("/api/agents/roster").is_none());
        assert!(extract_agent_id_only("/api/agents/sessions").is_none());
        assert_eq!(extract_agent_id_only("/api/agents/nova").as_deref(), Some("nova"));

        let (st, detail) =
            dispatch_agent_route(&Method::GET, "/api/agents/nova", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail["agent"]["id"], "nova");
        assert_eq!(detail["agent"]["thread_id"], "agent:nova");
        assert_eq!(detail["agent"]["message_count"], 0);

        let (st, roster) =
            dispatch_agent_route(&Method::GET, "/api/agents/roster", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let ids: Vec<&str> = roster["agents"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["id"].as_str())
            .collect();
        assert!(ids.contains(&"default"));
        assert!(ids.contains(&"nova"));
    }
}
