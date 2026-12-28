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
    let (st, _) = dispatch_route(&Method::GET, "/api/sessions/missing", &empty, &[], &state);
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
    let tool_names: Vec<&str> = tools_resp["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(tool_names.contains(&"read_file"));
    assert!(tool_names.contains(&"run_command"));
    assert!(tool_names.contains(&"memory_update"));

    // Cron create computes next_run_at and persists to disk
    let cron_body = serde_json::to_vec(&json!({
        "id": "daily-check",
        "name": "Daily Check",
        "schedule": "every 1h",
        "prompt": "check"
    }))
    .unwrap();
    let (st, created_cron) = dispatch_route(&Method::POST, "/api/cron", &empty, &cron_body, &state);
    assert_eq!(st, StatusCode::CREATED);
    assert!(created_cron["next_run_at"].as_f64().is_some());
    assert!(tmp_cron.is_file());

    let (st, _) = dispatch_route(
        &Method::DELETE,
        "/api/cron/daily-check",
        &empty,
        &[],
        &state,
    );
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

use plobi_providers::{
    BoxFuture, ChatRequest, ChatResponse, FinishReason, LlmProvider, ProviderKind,
    ProviderRegistry, ProviderResult, TokenUsage,
};
use plobi_runtime::AgentRuntime;
use std::sync::RwLock;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

struct EchoMockProvider {
    delay_ms: u64,
}

impl LlmProvider for EchoMockProvider {
    fn id(&self) -> &str {
        "echo-mock"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        let delay = self.delay_ms;
        Box::pin(async move {
            if delay > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            }
            let prompt = request
                .messages
                .last()
                .and_then(|m| m.content.as_deref())
                .unwrap_or("");
            Ok(ChatResponse {
                model: "echo-1".into(),
                content: Some(format!("echo: {prompt}")),
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
                usage: TokenUsage {
                    input_tokens: 12,
                    output_tokens: 4,
                    ..Default::default()
                },
            })
        })
    }
}

async fn http_request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
) -> (u16, Value) {
    let stream = TcpStream::connect(addr).await.unwrap();
    let io = hyper_util::rt::TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io).await.unwrap();
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let payload = Bytes::copy_from_slice(body.unwrap_or(&[]));
    let req = hyper::Request::builder()
        .method(method)
        .uri(path)
        .header("host", addr.to_string())
        .header("content-type", "application/json")
        .body(http_body_util::Full::new(payload))
        .unwrap();

    let resp = sender.send_request(req).await.unwrap();
    let status = resp.status().as_u16();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json_body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json_body)
}

#[tokio::test]
async fn e2e_tcp_http_sse_chat_interrupt_reload_and_interactions() {
    let tmp = std::env::temp_dir().join(format!("plobi-gw-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    let tools = Arc::new(ToolRegistry::with_builtins());
    let cron = Arc::new(Mutex::new(CronScheduler::new()));
    let providers = Arc::new(RwLock::new(ProviderRegistry::new()));
    let runtime = Arc::new(AgentRuntime::with_shared_providers(
        db.clone(),
        providers.clone(),
        tools.clone(),
    ));

    let state = Arc::new(
        GatewayState::new(db.clone(), tools, cron)
            .with_plobi_home(tmp.clone())
            .with_shared_providers(providers.clone())
            .with_runtime(runtime),
    );
    let (addr, server_handle) = spawn_gateway("127.0.0.1:0".parse().unwrap(), state.clone())
        .await
        .unwrap();

    // 1. Setup status starts unconfigured; PUT /api/env hot-reloads providers immediately.
    let (st, setup0) = http_request(addr, "GET", "/api/setup/status", None).await;
    assert_eq!(st, 200);
    assert_eq!(setup0["provider_configured"], false);

    let env_key_body = serde_json::to_vec(&json!({
        "key": "OPENAI_API_KEY",
        "value": "sk-e2e-test-1234"
    }))
    .unwrap();
    let (st, _) = http_request(addr, "PUT", "/api/env", Some(&env_key_body)).await;
    assert_eq!(st, 200);
    let env_url_body = serde_json::to_vec(&json!({
        "key": "OPENAI_BASE_URL",
        "value": "https://example.invalid/v1"
    }))
    .unwrap();
    let (st, reload_resp) = http_request(addr, "PUT", "/api/env", Some(&env_url_body)).await;
    assert_eq!(st, 200);
    assert!(reload_resp["providers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p == "openai"));

    let (st, setup1) = http_request(addr, "GET", "/api/setup/status", None).await;
    assert_eq!(st, 200);
    assert_eq!(setup1["provider_configured"], true);
    let (st, rt_chk) = http_request(addr, "GET", "/api/setup/runtime-check", None).await;
    assert_eq!(st, 200);
    assert_eq!(rt_chk["ok"], true);

    // 2. Replace provider with fast mock, subscribe to GET /api/events SSE, submit turn, assert events + DB persistence.
    {
        let mut reg = ProviderRegistry::new();
        reg.register(Arc::new(EchoMockProvider { delay_ms: 0 }));
        providers.write().unwrap().replace_from(reg);
    }

    let (st, _) = http_request(
        addr,
        "POST",
        "/api/sessions",
        Some(br#"{"id":"sess-e2e","source":"desktop"}"#),
    )
    .await;
    assert_eq!(st, 201);

    let mut sse_stream = TcpStream::connect(addr).await.unwrap();
    sse_stream
        .write_all(
            format!("GET /api/events?session_id=sess-e2e HTTP/1.1\r\nHost: {addr}\r\nAccept: text/event-stream\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
    let mut sse_reader = BufReader::new(sse_stream);
    let mut line = String::new();
    // Drain HTTP status + headers + initial `: connected` frame
    loop {
        line.clear();
        let n = sse_reader.read_line(&mut line).await.unwrap();
        assert!(n > 0);
        if line.starts_with(": connected") {
            break;
        }
    }

    let submit_body = serde_json::to_vec(&json!({
        "session_id": "sess-e2e",
        "message": "ping rust",
        "model": "echo-1"
    }))
    .unwrap();
    let (st, ack) = http_request(addr, "POST", "/api/chat/submit", Some(&submit_body)).await;
    assert_eq!(st, 202);
    assert_eq!(ack["status"], "accepted");

    let mut collected = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline && !collected.contains("\"turn_done\"") {
        line.clear();
        if let Ok(Ok(n)) = tokio::time::timeout(
            std::time::Duration::from_millis(500),
            sse_reader.read_line(&mut line),
        )
        .await
        {
            if n == 0 {
                break;
            }
            collected.push_str(&line);
        }
    }
    assert!(collected.contains("\"turn_start\""));
    assert!(collected.contains("\"text_delta\""));
    assert!(collected.contains("echo: ping rust"));
    assert!(collected.contains("\"turn_done\""));

    let (st, msgs) = http_request(addr, "GET", "/api/sessions/sess-e2e/messages", None).await;
    assert_eq!(st, 200);
    let list = msgs["messages"].as_array().unwrap();
    assert!(list.len() >= 2);
    assert_eq!(list.last().unwrap()["content"], "echo: ping rust");

    // 3. Interrupt an in-flight slow turn cleanly.
    {
        let mut reg = ProviderRegistry::new();
        reg.register(Arc::new(EchoMockProvider { delay_ms: 4000 }));
        providers.write().unwrap().replace_from(reg);
    }
    let slow_body = serde_json::to_vec(&json!({
        "session_id": "sess-e2e",
        "message": "slow turn",
        "model": "echo-1"
    }))
    .unwrap();
    let (st, _) = http_request(addr, "POST", "/api/chat/submit", Some(&slow_body)).await;
    assert_eq!(st, 202);
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;

    let (st, int_resp) = http_request(
        addr,
        "POST",
        "/api/chat/interrupt",
        Some(br#"{"session_id":"sess-e2e"}"#),
    )
    .await;
    assert_eq!(st, 200);
    assert_eq!(int_resp["interrupted"], true);

    // 4. Interaction broker & session cwd route
    let (req_id, rx_approval) =
        state
            .interactions
            .register("sess-e2e", "approval", json!({ "tool": "terminal" }));
    let (st, resp) = http_request(
        addr,
        "POST",
        "/api/approval/respond",
        Some(
            serde_json::to_vec(&json!({
                "session_id": "sess-e2e",
                "request_id": req_id,
                "choice": "once"
            }))
            .unwrap()
            .as_slice(),
        ),
    )
    .await;
    assert_eq!(st, 200);
    assert_eq!(resp["resolved"], true);
    assert_eq!(rx_approval.await.unwrap()["choice"], "once");

    let (st, cwd_resp) = http_request(
        addr,
        "POST",
        "/api/sessions/sess-e2e/cwd",
        Some(br#"{"cwd":"/tmp/plobi-ws"}"#),
    )
    .await;
    assert_eq!(st, 200);
    assert_eq!(cwd_resp["cwd"], "/tmp/plobi-ws");
    assert_eq!(
        db.get_session("sess-e2e").unwrap().unwrap().cwd.as_deref(),
        Some("/tmp/plobi-ws")
    );

    server_handle.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}
