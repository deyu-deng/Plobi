use crate::routes::{
    parse_bool_query, percent_decode_segment, state_error_to_http, GatewayState,
};
use hyper::{Method, StatusCode};
use plobi_runtime::{compact_if_needed, RuntimeEvent};
use plobi_state::{AppendMessageParams, CreateSessionParams, ListSessionsQuery};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct TitlePayload {
    title: Option<String>,
}

#[derive(Deserialize)]
struct ArchivePayload {
    archived: bool,
}

#[derive(Deserialize)]
struct PatchSessionPayload {
    archived: Option<bool>,
    title: Option<String>,
}

#[derive(Deserialize)]
struct BulkDeletePayload {
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct EndSessionPayload {
    #[serde(default = "default_end_reason")]
    reason: String,
}

fn default_end_reason() -> String {
    "completed".to_string()
}

#[derive(Deserialize)]
struct RewindPayload {
    target_message_id: i64,
}

#[derive(Deserialize)]
struct RestorePayload {
    from_message_id: i64,
}

#[derive(Deserialize)]
struct CwdPayload {
    cwd: String,
}

#[derive(Deserialize)]
struct LeaseAcquirePayload {
    device_id: String,
    ttl_s: Option<f64>,
    grace_s: Option<f64>,
    #[serde(default)]
    force: bool,
}

#[derive(Deserialize)]
struct CompactPayload {
    #[serde(default = "default_compact_budget")]
    max_tokens: usize,
    #[serde(default = "default_keep_recent")]
    keep_recent: usize,
}

fn default_compact_budget() -> usize {
    12_000
}

fn default_keep_recent() -> usize {
    12
}

fn extract_session_id_only(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/sessions/")?.trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') || rest == "search" || rest == "bulk-delete" {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn extract_session_subpath(path: &str, suffix: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/sessions/")?;
    let id_raw = rest.strip_suffix(suffix)?.trim_end_matches('/');
    if id_raw.is_empty() || id_raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(id_raw))
}

fn parse_json_body<T: DeserializeOwned>(body: &[u8], label: &str) -> Result<T, (StatusCode, Value)> {
    serde_json::from_slice::<T>(body).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": format!("invalid {label} json") }),
        )
    })
}

fn parse_compact_payload(body: &[u8]) -> Result<CompactPayload, (StatusCode, Value)> {
    if body.is_empty() {
        return Ok(CompactPayload {
            max_tokens: default_compact_budget(),
            keep_recent: default_keep_recent(),
        });
    }
    parse_json_body(body, "compact")
}

pub(crate) fn handle_rewind(
    state: &GatewayState,
    session_id: &str,
    body: &[u8],
) -> (StatusCode, Value) {
    let payload: RewindPayload = match parse_json_body(body, "rewind") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match state
        .db
        .rewind_to_message(session_id, payload.target_message_id)
    {
        Ok(result) => (StatusCode::OK, json!(result)),
        Err(err) => state_error_to_http(err),
    }
}

pub(crate) fn handle_restore(
    state: &GatewayState,
    session_id: &str,
    body: &[u8],
) -> (StatusCode, Value) {
    let payload: RestorePayload = match parse_json_body(body, "restore") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match state
        .db
        .restore_rewound(session_id, payload.from_message_id)
    {
        Ok(restored) => (StatusCode::OK, json!({ "restored_count": restored })),
        Err(err) => state_error_to_http(err),
    }
}

pub(crate) fn handle_compact(
    state: &GatewayState,
    session_id: &str,
    body: &[u8],
    include_thread_id: bool,
) -> (StatusCode, Value) {
    let payload = match parse_compact_payload(body) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match compact_if_needed(&state.db, session_id, payload.max_tokens, payload.keep_recent) {
        Ok(compacted) if include_thread_id => (
            StatusCode::OK,
            json!({ "thread_id": session_id, "compacted": compacted }),
        ),
        Ok(compacted) => (StatusCode::OK, json!({ "compacted": compacted })),
        Err(err) => state_error_to_http(err),
    }
}

/// Handles ledger `/api/sessions/*` routes (canonical `/api/agents/*` lives in `agent_routes`).
pub fn dispatch_session_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/sessions") => {
            let query = ListSessionsQuery {
                source: query_map.get("source").cloned(),
                agent_id: query_map
                    .get("agent_id")
                    .or_else(|| query_map.get("agent"))
                    .cloned(),
                archived_only: parse_bool_query(query_map, "archived_only"),
                include_archived: parse_bool_query(query_map, "include_archived"),
                limit: query_map
                    .get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(50),
                offset: query_map
                    .get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0),
                ..Default::default()
            };
            Some(match state.db.list_sessions(&query) {
                Ok(sessions) => (StatusCode::OK, json!({ "sessions": sessions })),
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::POST, "/api/sessions") => {
            let params: CreateSessionParams = match parse_json_body(body, "session") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            Some(match state.db.create_session(&params) {
                Ok(id) => (StatusCode::CREATED, json!({ "id": id })),
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::POST, "/api/sessions/bulk-delete") => {
            let payload: BulkDeletePayload = match parse_json_body(body, "bulk delete") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            Some(match state.db.bulk_delete_sessions(&payload.ids) {
                Ok(deleted) => (StatusCode::OK, json!({ "ok": true, "deleted": deleted })),
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::PATCH, p) => {
            let session_id = extract_session_id_only(p)?;
            let payload: PatchSessionPayload = match parse_json_body(body, "session patch") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let existing = match state.db.get_session(&session_id) {
                Ok(Some(rec)) => rec,
                Ok(None) => {
                    return Some((
                        StatusCode::NOT_FOUND,
                        json!({ "error": "session not found" }),
                    ))
                }
                Err(err) => return Some(state_error_to_http(err)),
            };
            let mut result_title = existing.title;
            if let Some(archived) = payload.archived {
                if let Err(err) = state.db.set_session_archived(&session_id, archived) {
                    return Some(state_error_to_http(err));
                }
            }
            if let Some(ref title) = payload.title {
                match state.db.set_session_title(&session_id, Some(title.as_str())) {
                    Ok(saved) => result_title = saved,
                    Err(err) => return Some(state_error_to_http(err)),
                }
            }
            Some((
                StatusCode::OK,
                json!({ "ok": true, "title": result_title }),
            ))
        }
        (&Method::DELETE, p) => {
            if let Some(session_id) = extract_session_subpath(p, "/lease") {
                let Some(device_id) = query_map.get("device_id").filter(|s| !s.is_empty()) else {
                    return Some((
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "missing device_id query parameter" }),
                    ));
                };
                return Some(
                    match state
                        .db
                        .release_session_lease(&session_id, device_id, None)
                    {
                        Ok(released) => (StatusCode::OK, json!({ "released": released })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            let session_id = extract_session_id_only(p)?;
            Some(match state.db.delete_session(&session_id) {
                Ok(true) => (StatusCode::OK, json!({ "ok": true })),
                Ok(false) => (StatusCode::NOT_FOUND, json!({ "error": "session not found" })),
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::GET, p) => {
            if let Some(session_id) = extract_session_subpath(p, "/messages") {
                let include_inactive = parse_bool_query(query_map, "include_inactive");
                let from_end = parse_bool_query(query_map, "from_end");
                let limit = query_map.get("limit").and_then(|v| v.parse::<usize>().ok());
                return Some(
                    match state
                        .db
                        .get_messages(&session_id, include_inactive, limit, from_end)
                    {
                        Ok(messages) => (StatusCode::OK, json!({ "messages": messages })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(session_id) = extract_session_subpath(p, "/lease") {
                return Some(match state.db.read_session_lease(&session_id, None, None) {
                    Ok(lease) => (StatusCode::OK, json!({ "lease": lease })),
                    Err(err) => state_error_to_http(err),
                });
            }
            if let Some(session_id) = extract_session_id_only(p) {
                return Some(match state.db.get_session(&session_id) {
                    Ok(Some(session)) => (StatusCode::OK, json!({ "session": session })),
                    Ok(None) => (StatusCode::NOT_FOUND, json!({ "error": "session not found" })),
                    Err(err) => state_error_to_http(err),
                });
            }
            None
        }
        (&Method::POST, p) => {
            if let Some(session_id) = extract_session_subpath(p, "/messages") {
                let mut params: AppendMessageParams = match parse_json_body(body, "message") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                params.session_id = session_id;
                return Some(match state.db.append_message(&params) {
                    Ok(id) => (StatusCode::CREATED, json!({ "id": id })),
                    Err(err) => state_error_to_http(err),
                });
            }
            if let Some(session_id) = extract_session_subpath(p, "/title") {
                let payload: TitlePayload = match parse_json_body(body, "title") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                return Some(
                    match state
                        .db
                        .set_session_title(&session_id, payload.title.as_deref())
                    {
                        Ok(title) => (StatusCode::OK, json!({ "title": title })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(session_id) = extract_session_subpath(p, "/archive") {
                let payload: ArchivePayload = match parse_json_body(body, "archive") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                return Some(
                    match state.db.set_session_archived(&session_id, payload.archived) {
                        Ok(updated) => (StatusCode::OK, json!({ "updated": updated })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(session_id) = extract_session_subpath(p, "/end") {
                let reason = if body.is_empty() {
                    default_end_reason()
                } else {
                    match parse_json_body::<EndSessionPayload>(body, "end") {
                        Ok(p) => p.reason,
                        Err(resp) => return Some(resp),
                    }
                };
                return Some(match state.db.end_session(&session_id, &reason) {
                    Ok(()) => (StatusCode::OK, json!({ "ok": true, "reason": reason })),
                    Err(err) => state_error_to_http(err),
                });
            }
            if let Some(session_id) = extract_session_subpath(p, "/reopen") {
                return Some(match state.db.reopen_session(&session_id) {
                    Ok(()) => (StatusCode::OK, json!({ "ok": true })),
                    Err(err) => state_error_to_http(err),
                });
            }
            if let Some(session_id) = extract_session_subpath(p, "/rewind") {
                return Some(handle_rewind(state, &session_id, body));
            }
            if let Some(session_id) = extract_session_subpath(p, "/restore") {
                return Some(handle_restore(state, &session_id, body));
            }
            if let Some(session_id) = extract_session_subpath(p, "/cwd") {
                let payload: CwdPayload = match parse_json_body(body, "cwd") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                let cwd = payload.cwd.trim();
                if cwd.is_empty() {
                    return Some((
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "cwd must not be empty" }),
                    ));
                }
                match state.db.get_session(&session_id) {
                    Ok(Some(_)) => {}
                    Ok(None) => {
                        return Some((
                            StatusCode::NOT_FOUND,
                            json!({ "error": "session not found" }),
                        ))
                    }
                    Err(err) => return Some(state_error_to_http(err)),
                }
                return Some(match state.db.update_session_cwd(&session_id, cwd) {
                    Ok(()) => {
                        state.hub.publish(
                            session_id.clone(),
                            RuntimeEvent::SessionInfo {
                                payload: json!({ "cwd": cwd }),
                            },
                        );
                        (
                            StatusCode::OK,
                            json!({ "ok": true, "session_id": session_id, "cwd": cwd }),
                        )
                    }
                    Err(err) => state_error_to_http(err),
                });
            }
            if let Some(session_id) = extract_session_subpath(p, "/lease") {
                let payload: LeaseAcquirePayload = match parse_json_body(body, "lease") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                return Some(
                    match state.db.try_acquire_session_lease(
                        &session_id,
                        &payload.device_id,
                        payload.ttl_s,
                        payload.grace_s,
                        payload.force,
                        None,
                    ) {
                        Ok(res) => {
                            let code = if res.acquired {
                                StatusCode::OK
                            } else {
                                StatusCode::CONFLICT
                            };
                            (code, json!(res))
                        }
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(session_id) = extract_session_subpath(p, "/compact") {
                return Some(handle_compact(state, &session_id, body, false));
            }
            None
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
