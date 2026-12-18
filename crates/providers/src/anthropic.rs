use crate::http::{drive_sse_stream, extract_api_error};
use crate::types::{
    BoxFuture, ChatRequest, ChatResponse, FinishReason, LlmProvider, ProviderConfig, ProviderError,
    ProviderKind, ProviderResult, StreamEvent, StreamEventSink, TokenUsage, ToolCall,
};
use serde_json::{json, Value};

pub const ANTHROPIC_API_VERSION: &str = "2023-06-01";
const DEFAULT_MAX_TOKENS: u32 = 4096;

/// Native Anthropic Messages API (`/v1/messages`) provider.
pub struct AnthropicProvider {
    config: ProviderConfig,
    client: reqwest::Client,
}

impl AnthropicProvider {
    pub fn new(config: ProviderConfig) -> ProviderResult<Self> {
        Self::with_client(config, reqwest::Client::new())
    }

    pub fn with_client(config: ProviderConfig, client: reqwest::Client) -> ProviderResult<Self> {
        if config.base_url.trim().is_empty() {
            return Err(ProviderError::InvalidConfig(
                "base_url must not be empty".to_string(),
            ));
        }
        Ok(Self { config, client })
    }

    pub fn build_request_body(&self, req: &ChatRequest, stream: bool) -> Value {
        let model = if req.model.trim().is_empty() {
            self.config.default_model.clone()
        } else {
            req.model.clone()
        };

        let mut system_parts: Vec<String> = Vec::new();
        let mut messages: Vec<Value> = Vec::new();

        for msg in &req.messages {
            match msg.role.as_str() {
                "system" => {
                    if let Some(ref c) = msg.content {
                        if !c.trim().is_empty() {
                            system_parts.push(c.clone());
                        }
                    }
                }
                "tool" => {
                    let block = json!({
                        "type": "tool_result",
                        "tool_use_id": msg.tool_call_id.clone().unwrap_or_default(),
                        "content": msg.content.clone().unwrap_or_default(),
                    });
                    // Anthropic requires consecutive tool_result blocks to share a single `user` turn.
                    if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("user") {
                            if let Some(arr) = last.get_mut("content").and_then(Value::as_array_mut)
                            {
                                arr.push(block);
                                continue;
                            }
                        }
                    }
                    messages.push(json!({
                        "role": "user",
                        "content": [block],
                    }));
                }
                role => {
                    let mut blocks: Vec<Value> = Vec::new();
                    if let Some(ref c) = msg.content {
                        if !c.is_empty() {
                            blocks.push(json!({ "type": "text", "text": c }));
                        }
                    }
                    for tc in &msg.tool_calls {
                        blocks.push(json!({
                            "type": "tool_use",
                            "id": tc.id,
                            "name": tc.name,
                            "input": tc.arguments,
                        }));
                    }
                    // Anthropic Messages API rejects turns with an empty `content` array (HTTP 400).
                    if blocks.is_empty() {
                        continue;
                    }
                    let target_role = if role == "assistant" {
                        "assistant"
                    } else {
                        "user"
                    };
                    messages.push(json!({
                        "role": target_role,
                        "content": blocks,
                    }));
                }
            }
        }

        let mut body = json!({
            "model": model,
            "max_tokens": req.max_tokens.unwrap_or(DEFAULT_MAX_TOKENS),
            "messages": messages,
        });

        if stream {
            body["stream"] = json!(true);
        }
        if !system_parts.is_empty() {
            body["system"] = json!(system_parts.join("\n\n"));
        }
        if let Some(temp) = req.temperature {
            body["temperature"] = json!(temp);
        }
        if !req.tools.is_empty() {
            let tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.parameters,
                    })
                })
                .collect();
            body["tools"] = Value::Array(tools);
        }
        body
    }

    pub fn parse_response_body(
        &self,
        body: &Value,
        fallback_model: &str,
    ) -> ProviderResult<ChatResponse> {
        let model = body
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(fallback_model)
            .to_string();

        let mut text_parts = Vec::new();
        let mut tool_calls = Vec::new();

        if let Some(blocks) = body.get("content").and_then(Value::as_array) {
            for block in blocks {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(t) = block.get("text").and_then(Value::as_str) {
                            text_parts.push(t.to_string());
                        }
                    }
                    Some("tool_use") => {
                        let id = block
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string();
                        let name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string();
                        let input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                        if !name.is_empty() {
                            tool_calls.push(ToolCall {
                                id,
                                name,
                                arguments: input,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }

        let finish_reason = parse_stop_reason(
            body.get("stop_reason").and_then(Value::as_str),
            !tool_calls.is_empty(),
        );
        let usage = parse_anthropic_usage(body.get("usage"));

        Ok(ChatResponse {
            model,
            content: if text_parts.is_empty() {
                None
            } else {
                Some(text_parts.join(""))
            },
            tool_calls,
            finish_reason,
            usage,
        })
    }

    /// Parses an Anthropic SSE `(event, data)` frame into normalized `StreamEvent`s.
    pub fn parse_sse_frame(event: Option<&str>, data: &str) -> ProviderResult<Vec<StreamEvent>> {
        let trimmed = data.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let val: Value = serde_json::from_str(trimmed)?;
        let kind = event.or_else(|| val.get("type").and_then(Value::as_str));

        match kind {
            Some("message_start") => Ok(val
                .pointer("/message/usage")
                .map(|usage_obj| {
                    vec![StreamEvent::Usage {
                        usage: parse_anthropic_usage(Some(usage_obj)),
                    }]
                })
                .unwrap_or_default()),
            Some("content_block_start") => {
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                let block = val.get("content_block").unwrap_or(&Value::Null);
                if block.get("type").and_then(Value::as_str) == Some("tool_use") {
                    Ok(vec![StreamEvent::ToolCallDelta {
                        index: idx,
                        id: block.get("id").and_then(Value::as_str).map(ToString::to_string),
                        name: block.get("name").and_then(Value::as_str).map(ToString::to_string),
                        arguments_delta: String::new(),
                    }])
                } else {
                    Ok(Vec::new())
                }
            }
            Some("content_block_delta") => {
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                let delta = val.get("delta").unwrap_or(&Value::Null);
                match delta.get("type").and_then(Value::as_str) {
                    Some("text_delta") => Ok(delta
                        .get("text")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|t| vec![StreamEvent::TextDelta { text: t.to_string() }])
                        .unwrap_or_default()),
                    Some("thinking_delta") => Ok(delta
                        .get("thinking")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|t| {
                            vec![StreamEvent::ReasoningDelta {
                                text: t.to_string(),
                            }]
                        })
                        .unwrap_or_default()),
                    Some("input_json_delta") => Ok(vec![StreamEvent::ToolCallDelta {
                        index: idx,
                        id: None,
                        name: None,
                        arguments_delta: delta
                            .get("partial_json")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                    }]),
                    _ => Ok(Vec::new()),
                }
            }
            Some("message_delta") => {
                let mut events = Vec::new();
                if let Some(usage_obj) = val.get("usage") {
                    events.push(StreamEvent::Usage {
                        usage: parse_anthropic_usage(Some(usage_obj)),
                    });
                }
                if let Some(reason) = val.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    events.push(StreamEvent::Done {
                        finish_reason: parse_stop_reason(Some(reason), false),
                    });
                }
                Ok(events)
            }
            Some("message_stop") => Ok(vec![StreamEvent::Done {
                finish_reason: FinishReason::Stop,
            }]),
            _ => Ok(Vec::new()),
        }
    }

    fn build_http_request(&self, endpoint: &str, body: &Value) -> reqwest::RequestBuilder {
        let mut builder = self
            .client
            .post(endpoint)
            .header("anthropic-version", ANTHROPIC_API_VERSION)
            .json(body);

        if let Some(ref key) = self.config.api_key {
            if !key.trim().is_empty() {
                builder = builder.header("x-api-key", key);
            }
        }
        for (k, v) in &self.config.extra_headers {
            builder = builder.header(k, v);
        }
        builder
    }
}

fn parse_stop_reason(raw: Option<&str>, has_tool_calls: bool) -> FinishReason {
    match raw {
        Some("end_turn") | Some("stop_sequence") => FinishReason::Stop,
        Some("tool_use") => FinishReason::ToolCalls,
        Some("max_tokens") => FinishReason::Length,
        _ if has_tool_calls => FinishReason::ToolCalls,
        _ => FinishReason::Unknown,
    }
}

fn parse_anthropic_usage(raw: Option<&Value>) -> TokenUsage {
    let u = raw.unwrap_or(&Value::Null);
    TokenUsage {
        input_tokens: u.get("input_tokens").and_then(Value::as_i64).unwrap_or(0),
        output_tokens: u.get("output_tokens").and_then(Value::as_i64).unwrap_or(0),
        cache_read_tokens: u
            .get("cache_read_input_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        cache_write_tokens: u
            .get("cache_creation_input_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        reasoning_tokens: 0,
    }
}

impl LlmProvider for AnthropicProvider {
    fn id(&self) -> &str {
        &self.config.id
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::Anthropic
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            let endpoint = format!("{}/messages", self.config.base_url.trim_end_matches('/'));
            let body = self.build_request_body(request, false);
            let resp = self.build_http_request(&endpoint, &body).send().await?;
            let status = resp.status();
            let text = resp.text().await?;
            if !status.is_success() {
                return Err(extract_api_error(status, &text));
            }
            let payload: Value = serde_json::from_str(&text)?;
            let fallback_model = if request.model.is_empty() {
                &self.config.default_model
            } else {
                &request.model
            };
            self.parse_response_body(&payload, fallback_model)
        })
    }

    fn complete_stream<'a>(
        &'a self,
        request: &'a ChatRequest,
        on_event: StreamEventSink<'a>,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            let endpoint = format!("{}/messages", self.config.base_url.trim_end_matches('/'));
            let body = self.build_request_body(request, true);
            let resp = self.build_http_request(&endpoint, &body).send().await?;
            let status = resp.status();
            if !status.is_success() {
                let text = resp.text().await?;
                return Err(extract_api_error(status, &text));
            }

            let fallback_model = if request.model.is_empty() {
                self.config.default_model.clone()
            } else {
                request.model.clone()
            };
            drive_sse_stream(resp, fallback_model, on_event, Self::parse_sse_frame).await
        })
    }
}

#[cfg(test)]
#[path = "anthropic_tests.rs"]
mod tests;
