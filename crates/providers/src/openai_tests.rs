use super::*;
use crate::types::{ChatMessage, ToolDefinition};
use std::collections::BTreeMap;

#[test]
fn openai_request_response_and_sse_roundtrip() {
    let cfg = ProviderConfig {
        id: "openai".into(),
        kind: ProviderKind::OpenAiCompatible,
        base_url: "https://example.invalid/v1".into(),
        api_key: Some("sk-test".into()),
        default_model: "gpt-4o".into(),
        extra_headers: BTreeMap::new(),
    };
    let provider = OpenAiCompatibleProvider::new(cfg).unwrap();
    let req = ChatRequest {
        model: String::new(),
        messages: vec![ChatMessage::user("hi")],
        tools: vec![ToolDefinition {
            name: "read_file".into(),
            description: "Read a file".into(),
            parameters: json!({"type": "object"}),
        }],
        max_tokens: Some(1024),
        temperature: Some(0.2),
    };
    let body = provider.build_request_body(&req, true);
    assert_eq!(body["model"], "gpt-4o");
    assert_eq!(body["stream"], true);
    assert_eq!(body["stream_options"]["include_usage"], true);

    let delta_events = OpenAiCompatibleProvider::parse_sse_data(
        r#"{"choices":[{"delta":{"content":"hello","tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\"path\":"}}]}}]}"#,
    )
    .unwrap();
    assert_eq!(delta_events.len(), 2);
    assert_eq!(
        delta_events[0],
        StreamEvent::TextDelta {
            text: "hello".into()
        }
    );

    let done = OpenAiCompatibleProvider::parse_sse_data("[DONE]").unwrap();
    assert_eq!(
        done,
        vec![StreamEvent::Done {
            finish_reason: FinishReason::Stop
        }]
    );
}
