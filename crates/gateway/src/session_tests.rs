use super::*;
use crate::routes::dispatch_route;
use plobi_cron::CronScheduler;
use plobi_state::SessionDb;
use plobi_tools::ToolRegistry;
use std::sync::{Arc, Mutex};

#[test]
fn agent_continuous_thread_and_session_patch_routes_work() {
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    );
    let empty = BTreeMap::new();

    // Calling /thread twice always resolves to the same continuous thread
    let (st, first) = Some(dispatch_route(
        &Method::GET,
        "/api/agents/atlas/thread",
        &empty,
        &[],
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    let tid = first["thread"]["id"].as_str().unwrap().to_string();
    let (st, second) = Some(dispatch_route(
        &Method::GET,
        "/api/agents/atlas/thread",
        &empty,
        &[],
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(second["thread"]["id"], tid);

    let msg = serde_json::to_vec(&json!({ "role": "user", "content": "hi atlas" })).unwrap();
    let (st, created) = dispatch_session_route(
        &Method::POST,
        &format!("/api/sessions/{tid}/messages"),
        &empty,
        &msg,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::CREATED);
    let msg_id = created["id"].as_i64().unwrap();

    let (st, listed) = Some(dispatch_route(
        &Method::GET,
        "/api/agents/atlas/messages",
        &empty,
        &[],
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(listed["messages"].as_array().unwrap().len(), 1);

    // PATCH missing session returns 404
    let (st, _) = dispatch_session_route(
        &Method::PATCH,
        "/api/sessions/does-not-exist",
        &empty,
        &serde_json::to_vec(&json!({ "archived": true })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::NOT_FOUND);

    // PATCH title + archive
    let patch = serde_json::to_vec(&json!({ "title": "Atlas Main", "archived": false })).unwrap();
    let (st, patched) = dispatch_session_route(
        &Method::PATCH,
        &format!("/api/sessions/{tid}"),
        &empty,
        &patch,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(patched["ok"], true);
    assert_eq!(patched["title"], "Atlas Main");

    // PATCH archived only preserves existing title in response
    let (st, patched_arch) = dispatch_session_route(
        &Method::PATCH,
        &format!("/api/sessions/{tid}"),
        &empty,
        &serde_json::to_vec(&json!({ "archived": true })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(patched_arch["title"], "Atlas Main");

    // Rewind & restore via canonical /api/agents/{id}/* endpoints
    let (st, rewound) = Some(dispatch_route(
        &Method::POST,
        "/api/agents/atlas/rewind",
        &empty,
        &serde_json::to_vec(&json!({ "target_message_id": msg_id })).unwrap(),
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rewound["rewound_count"], 1);

    let (st, restored) = Some(dispatch_route(
        &Method::POST,
        "/api/agents/atlas/restore",
        &empty,
        &serde_json::to_vec(&json!({ "from_message_id": msg_id })).unwrap(),
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(restored["restored_count"], 1);
}

#[test]
fn delete_bulk_delete_and_agent_sessions_alias_work() {
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    );
    let empty = BTreeMap::new();

    for (id, agent) in [
        ("s-del-1", "coder"),
        ("s-del-2", "coder"),
        ("s-del-3", "writer"),
    ] {
        let body = serde_json::to_vec(&json!({
            "id": id,
            "source": "desktop",
            "agent_id": agent
        }))
        .unwrap();
        let (st, _) =
            dispatch_session_route(&Method::POST, "/api/sessions", &empty, &body, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
    }

    // /api/agents/sessions returns agent_totals
    let (st, summary) = Some(dispatch_route(
        &Method::GET,
        "/api/agents/sessions",
        &empty,
        &[],
        &state,
    ))
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(summary["agent_totals"]["coder"], 2);
    assert_eq!(summary["agent_totals"]["writer"], 1);

    // Single delete -> 200, second delete -> 404
    let (st, del) = dispatch_session_route(
        &Method::DELETE,
        "/api/sessions/s-del-3",
        &empty,
        &[],
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(del["ok"], true);
    let (st, _) = dispatch_session_route(
        &Method::DELETE,
        "/api/sessions/s-del-3",
        &empty,
        &[],
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::NOT_FOUND);

    // bulk-delete is NOT misparsed as a session id
    assert!(extract_session_id_only("/api/sessions/bulk-delete").is_none());

    let bulk_body =
        serde_json::to_vec(&json!({ "ids": ["s-del-1", "s-del-2", "missing"] })).unwrap();
    let (st, bulk) = dispatch_session_route(
        &Method::POST,
        "/api/sessions/bulk-delete",
        &empty,
        &bulk_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(bulk["ok"], true);
    assert_eq!(bulk["deleted"], 2);
}
