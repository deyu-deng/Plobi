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
