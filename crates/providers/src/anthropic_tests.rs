use super::*;
use crate::types::{ChatMessage, ToolDefinition};
use std::collections::BTreeMap;

#[test]
fn anthropic_request_response_and_sse_roundtrip() {
    let cfg = ProviderConfig {
        id: "anthropic".into(),
        kind: ProviderKind::Anthropic,
        base_url: "https://example.invalid/v1".into(),
        api_key: Some("sk-ant-test".into()),
        default_model: "claude-sonnet-4".into(),
        extra_headers: BTreeMap::new(),
    };
    let p = AnthropicProvider::new(cfg).unwrap();
    let req = ChatRequest {
        model: String::new(),
        messages: vec![
            ChatMessage::system("Be concise."),
            ChatMessage::user("Read two files"),
            ChatMessage {
                role: "user".into(),
                content: Some(String::new()),
                tool_calls: Vec::new(),
                tool_call_id: None,
                tool_name: None,
            },
            ChatMessage {
                role: "assistant".into(),
                content: None,
                tool_calls: vec![
                    ToolCall {
                        id: "tu_1".into(),
                        name: "read_file".into(),
                        arguments: json!({"path": "a.md"}),
                    },
                    ToolCall {
                        id: "tu_2".into(),
                        name: "read_file".into(),
                        arguments: json!({"path": "b.md"}),
                    },
                ],
                tool_call_id: None,
                tool_name: None,
            },
            ChatMessage::tool_result("tu_1", "read_file", "alpha"),
            ChatMessage::tool_result("tu_2", "read_file", "beta"),
        ],
        tools: vec![ToolDefinition {
            name: "read_file".into(),
            description: "Read file".into(),
            parameters: json!({"type": "object"}),
        }],
        max_tokens: Some(512),
        temperature: None,
    };
    let body = p.build_request_body(&req, true);
    assert_eq!(body["system"], "Be concise.");
    assert_eq!(body["tools"][0]["input_schema"]["type"], "object");
    assert_eq!(body["stream"], true);
    // Empty user message skipped; consecutive tool results merged into a single `user` turn.
    let msgs = body["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 3);
    assert_eq!(msgs[2]["role"], "user");
    assert_eq!(msgs[2]["content"].as_array().unwrap().len(), 2);

    let raw = json!({
        "model": "claude-sonnet-4",
        "stop_reason": "tool_use",
        "content": [
            {"type": "text", "text": "Checking..."},
            {"type": "tool_use", "id": "tu_1", "name": "read_file", "input": {"path": "README.md"}}
        ],
        "usage": {"input_tokens": 100, "output_tokens": 25, "cache_read_input_tokens": 50}
    });
    let parsed = p.parse_response_body(&raw, "claude-sonnet-4").unwrap();
    assert_eq!(parsed.finish_reason, FinishReason::ToolCalls);
    assert_eq!(parsed.content.as_deref(), Some("Checking..."));
    assert_eq!(parsed.tool_calls[0].id, "tu_1");
    assert_eq!(parsed.usage.cache_read_tokens, 50);

    let ev = AnthropicProvider::parse_sse_frame(
        Some("content_block_delta"),
        r#"{"index":0,"delta":{"type":"text_delta","text":"hi"}}"#,
    )
    .unwrap();
    assert_eq!(ev, vec![StreamEvent::TextDelta { text: "hi".into() }]);

    // message_start reports input_tokens and cache metrics during streaming.
    let start_ev = AnthropicProvider::parse_sse_frame(
        Some("message_start"),
        r#"{"type":"message_start","message":{"usage":{"input_tokens":210,"output_tokens":0,"cache_read_input_tokens":80,"cache_creation_input_tokens":12}}}"#,
    )
    .unwrap();
    assert_eq!(
        start_ev,
        vec![StreamEvent::Usage {
            usage: TokenUsage {
                input_tokens: 210,
                output_tokens: 0,
                cache_read_tokens: 80,
                cache_write_tokens: 12,
                reasoning_tokens: 0,
            }
        }]
    );
}
