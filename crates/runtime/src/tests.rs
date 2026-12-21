use super::*;
use plobi_providers::{
    BoxFuture, ChatResponse, FinishReason, LlmProvider, ProviderKind, ProviderResult, ToolCall,
};
use plobi_state::CreateSessionParams;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

struct MockProvider {
    calls: AtomicUsize,
}

impl LlmProvider for MockProvider {
    fn id(&self) -> &str {
        "mock"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            let n = self.calls.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                Ok(ChatResponse {
                    model: "mock-1".into(),
                    content: None,
                    tool_calls: vec![ToolCall {
                        id: "tc_1".into(),
                        name: "read_file".into(),
                        arguments: json!({"path": "note.txt"}),
                    }],
                    // Intentionally return Stop with tool_calls to verify bug fix.
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage {
                        input_tokens: 50,
                        output_tokens: 20,
                        ..Default::default()
                    },
                })
            } else {
                let tool_reply = request
                    .messages
                    .last()
                    .and_then(|m| m.content.as_deref())
                    .unwrap_or("");
                Ok(ChatResponse {
                    model: "mock-1".into(),
                    content: Some(format!("File says: {tool_reply}")),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage {
                        input_tokens: 80,
                        output_tokens: 15,
                        ..Default::default()
                    },
                })
            }
        })
    }
}

#[tokio::test]
async fn runtime_executes_tool_loop_streams_events_and_persists_to_sqlite() {
    let tmp = std::env::temp_dir().join(format!("plobi-rt-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(tmp.join("note.txt"), "hello from rust runtime").unwrap();

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-rt".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let mut providers = ProviderRegistry::new();
    providers.register(Arc::new(MockProvider {
        calls: AtomicUsize::new(0),
    }));

    let tools = Arc::new(ToolRegistry::with_builtins());
    let rt = AgentRuntime::new(db.clone(), Arc::new(providers), tools);
    let captured: Mutex<Vec<RuntimeEvent>> = Mutex::new(Vec::new());

    let outcome = rt
        .run_turn_stream(
            &TurnConfig {
                session_id: "sess-rt".into(),
                workspace_root: tmp.clone(),
                model: "mock-1".into(),
                ..Default::default()
            },
            "Read note.txt",
            &|ev| captured.lock().unwrap().push(ev),
        )
        .await
        .unwrap();

    assert_eq!(outcome.iterations, 2);
    assert_eq!(outcome.tool_calls_executed, 1);
    assert_eq!(outcome.final_text, "File says: hello from rust runtime");
    assert_eq!(outcome.total_usage.input_tokens, 130);

    let events = captured.into_inner().unwrap();
    assert!(events.iter().any(|e| matches!(e, RuntimeEvent::ToolStart { .. })));
    assert!(events.iter().any(|e| matches!(e, RuntimeEvent::ToolResult { ok: true, .. })));
    assert!(events.iter().any(|e| matches!(e, RuntimeEvent::TextDelta { .. })));
    assert!(events.iter().any(|e| matches!(e, RuntimeEvent::TurnDone { .. })));

    let msgs = db.get_messages("sess-rt", false, None, false).unwrap();
    assert_eq!(msgs.len(), 4);

    let _ = std::fs::remove_dir_all(&tmp);
}

struct McpCheckProvider {
    calls: AtomicUsize,
    saw_mcp_tool: Mutex<bool>,
}

impl LlmProvider for McpCheckProvider {
    fn id(&self) -> &str {
        "mcp-mock"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            if request.tools.iter().any(|t| t.name == "mcp__demo__echo") {
                *self.saw_mcp_tool.lock().unwrap() = true;
            }
            let n = self.calls.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                Ok(ChatResponse {
                    model: "mcp-mock".into(),
                    content: None,
                    tool_calls: vec![ToolCall {
                        id: "tc_mcp".into(),
                        name: "mcp__ghost__ping".into(),
                        arguments: json!({}),
                    }],
                    finish_reason: FinishReason::ToolCalls,
                    usage: TokenUsage::default(),
                })
            } else {
                let tool_reply = request
                    .messages
                    .last()
                    .and_then(|m| m.content.as_deref())
                    .unwrap_or("");
                Ok(ChatResponse {
                    model: "mcp-mock".into(),
                    content: Some(format!("Observed: {tool_reply}")),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                })
            }
        })
    }
}

#[tokio::test]
async fn runtime_advertises_mcp_tools_and_reports_missing_server_cleanly() {
    use plobi_mcp::{McpServerConfig, McpToolSpec, McpTransport};
    use std::collections::BTreeMap;

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-mcp".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let mcp = Arc::new(McpManager::new());
    mcp.upsert_server(McpServerConfig {
        name: "demo".into(),
        transport: McpTransport::Stdio {
            command: "echo".into(),
            args: vec![],
            env: BTreeMap::new(),
        },
        enabled: true,
    });
    mcp.set_cached_tools(
        "demo",
        vec![McpToolSpec {
            server: "demo".into(),
            name: "echo".into(),
            description: "Echo input".into(),
            input_schema: json!({"type": "object"}),
        }],
    );

    let provider = Arc::new(McpCheckProvider {
        calls: AtomicUsize::new(0),
        saw_mcp_tool: Mutex::new(false),
    });
    let mut providers = ProviderRegistry::new();
    providers.register(provider.clone());

    let rt = AgentRuntime::new(
        db,
        Arc::new(providers),
        Arc::new(ToolRegistry::with_builtins()),
    )
    .with_mcp(mcp);

    let outcome = rt
        .run_turn(
            &TurnConfig {
                session_id: "sess-mcp".into(),
                model: "mcp-mock".into(),
                ..Default::default()
            },
            "Call ghost ping",
        )
        .await
        .unwrap();

    assert!(*provider.saw_mcp_tool.lock().unwrap());
    assert_eq!(outcome.tool_calls_executed, 1);
    assert!(outcome.final_text.contains("MCP tool error:"));
    assert!(outcome.final_text.contains("ghost"));
}

struct SlowProvider;

impl LlmProvider for SlowProvider {
    fn id(&self) -> &str {
        "slow"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        _request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            Ok(ChatResponse {
                model: "slow".into(),
                content: Some("too late".into()),
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
                usage: TokenUsage::default(),
            })
        })
    }
}

#[tokio::test]
async fn cancellable_turn_aborts_inflight_provider_promptly() {
    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-cancel".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let mut providers = ProviderRegistry::new();
    providers.register(Arc::new(SlowProvider));

    let rt = AgentRuntime::new(
        db,
        Arc::new(providers),
        Arc::new(ToolRegistry::with_builtins()),
    );
    let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);
    let events: Mutex<Vec<RuntimeEvent>> = Mutex::new(Vec::new());

    let canceller = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        let _ = cancel_tx.send(true);
    });

    let started = std::time::Instant::now();
    let res = rt
        .run_turn_stream_cancellable(
            &TurnConfig {
                session_id: "sess-cancel".into(),
                model: "slow".into(),
                ..Default::default()
            },
            "hello",
            cancel_rx,
            &|ev| events.lock().unwrap().push(ev),
        )
        .await;
    let _ = canceller.await;

    assert!(matches!(res, Err(RuntimeError::Cancelled)));
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    assert!(events
        .into_inner()
        .unwrap()
        .iter()
        .any(|e| matches!(e, RuntimeEvent::TurnStart { session_id } if session_id == "sess-cancel")));
}

struct ScriptedProvider {
    id: &'static str,
    calls: AtomicUsize,
    responses: Vec<ChatResponse>,
}

impl LlmProvider for ScriptedProvider {
    fn id(&self) -> &str {
        self.id
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        let idx = self.calls.fetch_add(1, Ordering::SeqCst);
        let resp = self
            .responses
            .get(idx)
            .cloned()
            .unwrap_or_else(|| {
                let last_tool = request
                    .messages
                    .last()
                    .and_then(|m| m.content.as_deref())
                    .unwrap_or("")
                    .to_string();
                ChatResponse {
                    model: "scripted".into(),
                    content: Some(last_tool),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                }
            });
        Box::pin(async move { Ok(resp) })
    }
}

#[tokio::test]
async fn runtime_smart_approval_auxiliary_and_interaction_handler_work() {
    let tmp = std::env::temp_dir().join(format!("plobi-rt-smart-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-smart".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let primary = Arc::new(ScriptedProvider {
        id: "primary",
        calls: AtomicUsize::new(0),
        responses: vec![
            ChatResponse {
                model: "m".into(),
                content: None,
                tool_calls: vec![
                    ToolCall {
                        id: "tc_safe".into(),
                        name: "run_command".into(),
                        arguments: json!({ "command": "touch ok.txt" }),
                    },
                    ToolCall {
                        id: "tc_risky".into(),
                        name: "run_command".into(),
                        arguments: json!({ "command": "touch blocked.txt" }),
                    },
                ],
                finish_reason: FinishReason::ToolCalls,
                usage: TokenUsage::default(),
            },
        ],
    });
    let aux = Arc::new(ScriptedProvider {
        id: "aux",
        calls: AtomicUsize::new(0),
        responses: vec![
            ChatResponse {
                model: "aux-m".into(),
                content: Some("SAFE".into()),
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
                usage: TokenUsage::default(),
            },
            ChatResponse {
                model: "aux-m".into(),
                content: Some("APPROVE: modifies files".into()),
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
                usage: TokenUsage::default(),
            },
        ],
    });

    let mut providers = ProviderRegistry::new();
    providers.register(primary);
    providers.register(aux);

    let prompted: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let prompted_clone = prompted.clone();
    let handler: InteractionHandler = Arc::new(move |_sid, kind, payload| {
        let log = prompted_clone.clone();
        Box::pin(async move {
            log.lock().unwrap().push((kind, payload));
            Some(json!({ "choice": "deny" }))
        })
    });

    let rt = AgentRuntime::new(db, Arc::new(providers), Arc::new(ToolRegistry::with_builtins()))
        .with_interaction_handler(handler);

    let outcome = rt
        .run_turn(
            &TurnConfig {
                session_id: "sess-smart".into(),
                workspace_root: tmp.clone(),
                provider_id: Some("primary".into()),
                model: "m".into(),
                approval_mode: ApprovalMode::Smart,
                auxiliary_provider_id: Some("aux".into()),
                auxiliary_model: Some("aux-m".into()),
                ..Default::default()
            },
            "run both",
        )
        .await
        .unwrap();

    assert_eq!(outcome.tool_calls_executed, 2);
    assert!(tmp.join("ok.txt").is_file());
    assert!(!tmp.join("blocked.txt").is_file());
    assert!(outcome.final_text.contains("Command denied by user: modifies files"));
    assert_eq!(prompted.lock().unwrap().len(), 1);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn runtime_manual_approval_honors_allow_session_and_clarify_returns_answer() {
    let tmp = std::env::temp_dir().join(format!("plobi-rt-man-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-man".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let primary = Arc::new(ScriptedProvider {
        id: "primary",
        calls: AtomicUsize::new(0),
        responses: vec![ChatResponse {
            model: "m".into(),
            content: None,
            tool_calls: vec![
                ToolCall {
                    id: "tc_clarify".into(),
                    name: "clarify".into(),
                    arguments: json!({ "question": "Color?", "choices": ["red", "blue"] }),
                },
                ToolCall {
                    id: "tc_cmd1".into(),
                    name: "run_command".into(),
                    arguments: json!({ "command": "echo first" }),
                },
                ToolCall {
                    id: "tc_cmd2".into(),
                    name: "run_command".into(),
                    arguments: json!({ "command": "echo second" }),
                },
            ],
            finish_reason: FinishReason::ToolCalls,
            usage: TokenUsage::default(),
        }],
    });
    let mut providers = ProviderRegistry::new();
    providers.register(primary);

    let approval_prompts = Arc::new(AtomicUsize::new(0));
    let clarify_prompts = Arc::new(AtomicUsize::new(0));
    let ap_clone = approval_prompts.clone();
    let cl_clone = clarify_prompts.clone();

    let handler: InteractionHandler = Arc::new(move |_sid, kind, _payload| {
        let ap = ap_clone.clone();
        let cl = cl_clone.clone();
        Box::pin(async move {
            if kind == "clarify" {
                cl.fetch_add(1, Ordering::SeqCst);
                Some(json!({ "answer": "blue" }))
            } else {
                ap.fetch_add(1, Ordering::SeqCst);
                Some(json!({ "decision": "allow_session" }))
            }
        })
    });

    let rt = AgentRuntime::new(db, Arc::new(providers), Arc::new(ToolRegistry::with_builtins()))
        .with_interaction_handler(handler);

    let outcome = rt
        .run_turn(
            &TurnConfig {
                session_id: "sess-man".into(),
                workspace_root: tmp.clone(),
                model: "m".into(),
                approval_mode: ApprovalMode::Manual,
                ..Default::default()
            },
            "ask and run",
        )
        .await
        .unwrap();

    assert_eq!(outcome.tool_calls_executed, 3);
    assert_eq!(clarify_prompts.load(Ordering::SeqCst), 1);
    // Second command reuses session approval without prompting again
    assert_eq!(approval_prompts.load(Ordering::SeqCst), 1);
    assert!(outcome.final_text.contains("second"));

    let _ = std::fs::remove_dir_all(&tmp);
}

struct SteerBoundaryProvider {
    calls: AtomicUsize,
    steer_queue: SteerQueue,
}

impl LlmProvider for SteerBoundaryProvider {
    fn id(&self) -> &str {
        "steer-mock"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            let n = self.calls.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                // Simulate user sending a steering message while the tool batch is pending.
                self.steer_queue
                    .lock()
                    .unwrap()
                    .push_back("also check footer".into());
                Ok(ChatResponse {
                    model: "steer-mock".into(),
                    content: None,
                    tool_calls: vec![ToolCall {
                        id: "tc_1".into(),
                        name: "read_file".into(),
                        arguments: json!({"path": "header.txt"}),
                    }],
                    finish_reason: FinishReason::ToolCalls,
                    usage: TokenUsage::default(),
                })
            } else if n == 1 {
                // Verify the tool result came BEFORE the injected user steer message.
                let roles: Vec<&str> = request.messages.iter().map(|m| m.role.as_str()).collect();
                assert_eq!(roles, vec!["user", "assistant", "tool", "user"]);
                assert_eq!(
                    request.messages.last().and_then(|m| m.content.as_deref()),
                    Some("also check footer")
                );
                // Enqueue another steer before TurnDone to ensure the turn continues cleanly.
                self.steer_queue
                    .lock()
                    .unwrap()
                    .push_back("one last note".into());
                Ok(ChatResponse {
                    model: "steer-mock".into(),
                    content: Some("checked header and footer".into()),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                })
            } else {
                let last_user = request
                    .messages
                    .last()
                    .and_then(|m| m.content.as_deref())
                    .unwrap_or("");
                assert_eq!(last_user, "one last note");
                Ok(ChatResponse {
                    model: "steer-mock".into(),
                    content: Some("all done with note".into()),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                })
            }
        })
    }
}

#[tokio::test]
async fn steerable_turn_injects_at_smallest_safe_boundaries_without_interrupting() {
    let tmp = std::env::temp_dir().join(format!("plobi-rt-steer-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(tmp.join("header.txt"), "top banner").unwrap();

    let db = Arc::new(SessionDb::open_in_memory().unwrap());
    db.create_session(&CreateSessionParams {
        id: "sess-steer".into(),
        source: "desktop".into(),
        agent_id: "default".into(),
        ..Default::default()
    })
    .unwrap();

    let steer_queue = new_steer_queue();
    let mut providers = ProviderRegistry::new();
    providers.register(Arc::new(SteerBoundaryProvider {
        calls: AtomicUsize::new(0),
        steer_queue: steer_queue.clone(),
    }));

    let rt = AgentRuntime::new(
        db.clone(),
        Arc::new(providers),
        Arc::new(ToolRegistry::with_builtins()),
    );
    let (_cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);
    let events: Mutex<Vec<RuntimeEvent>> = Mutex::new(Vec::new());

    let outcome = rt
        .run_turn_stream_steerable(
            &TurnConfig {
                session_id: "sess-steer".into(),
                workspace_root: tmp.clone(),
                model: "steer-mock".into(),
                ..Default::default()
            },
            "check header",
            cancel_rx,
            steer_queue,
            &|ev| events.lock().unwrap().push(ev),
        )
        .await
        .unwrap();

    assert_eq!(outcome.iterations, 3);
    assert_eq!(outcome.tool_calls_executed, 1);
    assert_eq!(outcome.final_text, "all done with note");

    let evs = events.into_inner().unwrap();
    let boundaries: Vec<String> = evs
        .iter()
        .filter_map(|e| match e {
            RuntimeEvent::SessionInfo { payload }
                if payload.get("event").and_then(Value::as_str) == Some("steer_injected") =>
            {
                payload
                    .get("boundary")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            }
            _ => None,
        })
        .collect();
    assert_eq!(boundaries, vec!["before_llm_call", "before_turn_done"]);

    let _ = std::fs::remove_dir_all(&tmp);
}
