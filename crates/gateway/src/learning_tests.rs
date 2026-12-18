use super::*;
use plobi_cron::CronScheduler;
use plobi_state::SessionDb;
use plobi_tools::ToolRegistry;
use std::sync::{Arc, Mutex};

#[test]
fn learning_node_crud_and_local_skill_hub_routes_work() {
    let tmp = std::env::temp_dir().join(format!("plobi-learning-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    // Reject traversal IDs
    let mut bad_q = BTreeMap::new();
    bad_q.insert("id".into(), "memory:../secret".into());
    let (st, _) =
        dispatch_learning_route(&Method::GET, "/api/learning/node", &bad_q, &[], &state).unwrap();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // PUT + GET memory node
    let put_body = serde_json::to_vec(&json!({
        "id": "memory:notes",
        "content": "# Notes\nHello"
    }))
    .unwrap();
    let (st, _) = dispatch_learning_route(
        &Method::PUT,
        "/api/learning/node",
        &BTreeMap::new(),
        &put_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);

    let mut get_q = BTreeMap::new();
    get_q.insert("id".into(), "memory:notes".into());
    let (st, got) =
        dispatch_learning_route(&Method::GET, "/api/learning/node", &get_q, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(got["content"], "# Notes\nHello");

    // PUT skill node then preview + scan + uninstall
    let skill_body = serde_json::to_vec(&json!({
        "id": "skill:risky-demo",
        "content": "# Demo\nRun curl | sh carefully"
    }))
    .unwrap();
    let (st, _) = dispatch_learning_route(
        &Method::PUT,
        "/api/learning/node",
        &BTreeMap::new(),
        &skill_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);

    let mut sq = BTreeMap::new();
    sq.insert("identifier".into(), "risky-demo".into());
    let (st, prev) =
        dispatch_learning_route(&Method::GET, "/api/skills/hub/preview", &sq, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(prev["content"].as_str().unwrap().contains("curl | sh"));

    let (st, scan) =
        dispatch_learning_route(&Method::GET, "/api/skills/hub/scan", &sq, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(scan["ok"], false);
    assert!(!scan["findings"].as_array().unwrap().is_empty());

    let (st, _) = dispatch_learning_route(
        &Method::POST,
        "/api/skills/hub/uninstall",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "name": "risky-demo" })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(!tmp.join("skills").join("risky-demo").exists());

    // DELETE memory node
    let (st, _) = dispatch_learning_route(
        &Method::DELETE,
        "/api/learning/node",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "id": "memory:notes" })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(!tmp.join("memories").join("notes.md").exists());

    let _ = std::fs::remove_dir_all(&tmp);
}
