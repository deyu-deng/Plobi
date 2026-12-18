use super::*;
use plobi_cron::CronScheduler;
use plobi_state::SessionDb;
use plobi_tools::ToolRegistry;
use std::sync::Mutex;

#[test]
fn formats_runtime_events_as_valid_sse_frames() {
    let frame = format_sse_event(&RuntimeEvent::TextDelta {
        text: "你好".into(),
    });
    let text = std::str::from_utf8(&frame).unwrap();
    assert!(text.starts_with("event: text_delta\ndata: "));
    assert!(text.ends_with("\n\n"));
    assert!(text.contains("\"text\":\"你好\""));
}

#[test]
fn gateway_routes_status_sessions_cron_and_lifecycle() {
    let tmp_cron = std::env::temp_dir().join(format!("plobi-gw-cron-{}.json", std::process::id()));
    let _ = std::fs::remove_file(&tmp_cron);

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    let tools = Arc::new(ToolRegistry::with_builtins());
    let cron = Arc::new(Mutex::new(CronScheduler::new()));
    let state = GatewayState::new(db, tools, cron).with_cron_path(tmp_cron.clone());

    let empty = BTreeMap::new();
    let (st, status) = dispatch_route(&Method::GET, "/api/status", &empty, &[], &state);
    assert_eq!(st, StatusCode::OK);
    assert_eq!(status["ok"], true);
    assert_eq!(status["engine"], "rust");

    // Missing session returns 404
    let (st, _) =
        dispatch_route(&Method::GET, "/api/sessions/missing", &empty, &[], &state);
    assert_eq!(st, StatusCode::NOT_FOUND);

    let create_body = serde_json::to_vec(&json!({
        "id": "desktop:main",
        "source": "desktop"
    }))
    .unwrap();
    let (st, _) = dispatch_route(&Method::POST, "/api/sessions", &empty, &create_body, &state);
    assert_eq!(st, StatusCode::CREATED);

    // Single session lookup
    let (st, got) = dispatch_route(
        &Method::GET,
        "/api/sessions/desktop%3Amain",
        &empty,
        &[],
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(got["session"]["id"], "desktop:main");

    let msg_body = serde_json::to_vec(&json!({
        "role": "user",
        "content": "hello encoded"
    }))
    .unwrap();
    let (st, msg_created) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/messages",
        &empty,
        &msg_body,
        &state,
    );
    assert_eq!(st, StatusCode::CREATED);
    let msg_id = msg_created["id"].as_i64().unwrap();

    let (st, tools_resp) = dispatch_route(&Method::GET, "/api/tools", &empty, &[], &state);
    assert_eq!(st, StatusCode::OK);
    assert_eq!(tools_resp["tools"].as_array().unwrap().len(), 6);

    // Cron create computes next_run_at and persists to disk
    let cron_body = serde_json::to_vec(&json!({
        "id": "daily-check",
        "name": "Daily Check",
        "schedule": "every 1h",
        "prompt": "check"
    }))
    .unwrap();
    let (st, created_cron) =
        dispatch_route(&Method::POST, "/api/cron", &empty, &cron_body, &state);
    assert_eq!(st, StatusCode::CREATED);
    assert!(created_cron["next_run_at"].as_f64().is_some());
    assert!(tmp_cron.is_file());

    let (st, _) =
        dispatch_route(&Method::DELETE, "/api/cron/daily-check", &empty, &[], &state);
    assert_eq!(st, StatusCode::OK);

    // Rewind, restore, end, reopen & archive
    let (st, rewound) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/rewind",
        &empty,
        &serde_json::to_vec(&json!({ "target_message_id": msg_id })).unwrap(),
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rewound["rewound_count"], 1);

    let (st, restored) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/restore",
        &empty,
        &serde_json::to_vec(&json!({ "from_message_id": msg_id })).unwrap(),
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(restored["restored_count"], 1);

    // Lease acquire / conflict / release
    let (st, _) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/lease",
        &empty,
        &serde_json::to_vec(&json!({ "device_id": "mac-a", "ttl_s": 60.0 })).unwrap(),
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    let (st, _) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/lease",
        &empty,
        &serde_json::to_vec(&json!({ "device_id": "mac-b", "ttl_s": 60.0 })).unwrap(),
        &state,
    );
    assert_eq!(st, StatusCode::CONFLICT);
    let mut del_q = BTreeMap::new();
    del_q.insert("device_id".into(), "mac-a".into());
    let (st, rel) = dispatch_route(
        &Method::DELETE,
        "/api/sessions/desktop%3Amain/lease",
        &del_q,
        &[],
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rel["released"], true);

    let (st, _) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/end",
        &empty,
        &[],
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    let (st, _) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/reopen",
        &empty,
        &[],
        &state,
    );
    assert_eq!(st, StatusCode::OK);

    let (st, archived) = dispatch_route(
        &Method::POST,
        "/api/sessions/desktop%3Amain/archive",
        &empty,
        &serde_json::to_vec(&json!({ "archived": true })).unwrap(),
        &state,
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(archived["updated"], 1);

    let _ = std::fs::remove_file(&tmp_cron);
}
