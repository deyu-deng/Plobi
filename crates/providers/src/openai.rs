use crate::http::{drive_sse_stream, extract_api_error};
use crate::types::{
    BoxFuture, ChatRequest, ChatResponse, FinishReason, LlmProvider, ProviderConfig, ProviderError,
    ProviderKind, ProviderResult, StreamEvent, StreamEventSink, TokenUsage, ToolCall,
};
use serde_json::{json, Value};

/// OpenAI Chat Completions compatible provider (OpenAI, OpenRouter, DeepSeek, Ollama, vLLM, etc.).
pub struct OpenAiCompatibleProvider {
    config: ProviderConfig,
    client: reqwest::Client,
}

impl OpenAiCompatibleProvider {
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

        let messages: Vec<Value> = req
            .messages
            .iter()
            .map(|m| {
                let mut obj = serde_json::Map::new();
                obj.insert("role".into(), json!(m.role));
                if let Some(ref c) = m.content {
                    obj.insert("content".into(), json!(c));
                }
                if let Some(ref id) = m.tool_call_id {
                    obj.insert("tool_call_id".into(), json!(id));
                }
                if !m.tool_calls.is_empty() {
                    let calls: Vec<Value> = m
                        .tool_calls
                        .iter()
                        .map(|tc| {
                            json!({
                                "id": tc.id,
                                "type": "function",
                                "function": {
                                    "name": tc.name,
                                    "arguments": serde_json::to_string(&tc.arguments)
                                        .unwrap_or_else(|_| "{}".to_string()),
                                }
                            })
                        })
                        .collect();
                    obj.insert("tool_calls".into(), Value::Array(calls));
                }
                Value::Object(obj)
            })
            .collect();

        let mut body = json!({
            "model": model,
            "messages": messages,
        });

        if stream {
            body["stream"] = json!(true);
            body["stream_options"] = json!({ "include_usage": true });
        }
        if !req.tools.is_empty() {
            let tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters,
                        }
                    })
                })
                .collect();
            body["tools"] = Value::Array(tools);
        }
        if let Some(max) = req.max_tokens {
            body["max_tokens"] = json!(max);
        }
        if let Some(temp) = req.temperature {
            body["temperature"] = json!(temp);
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

        let choice = body
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| ProviderError::ApiError {
                status: 502,
                message: "missing choices[0] in completion response".to_string(),
            })?;

        let msg = choice.get("message").unwrap_or(&Value::Null);
        let content = msg
            .get("content")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        let mut tool_calls = Vec::new();
        if let Some(arr) = msg.get("tool_calls").and_then(Value::as_array) {
            for item in arr {
                let id = item
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let func = item.get("function").unwrap_or(&Value::Null);
                let name = func
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let args_val = match func.get("arguments") {
                    Some(Value::String(s)) => {
                        serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
                    }
                    Some(other) => other.clone(),
                    None => json!({}),
                };
                if !name.is_empty() {
                    tool_calls.push(ToolCall {
                        id,
                        name,
                        arguments: args_val,
                    });
                }
            }
        }

        let finish_reason = parse_finish_reason(
            choice.get("finish_reason").and_then(Value::as_str),
            !tool_calls.is_empty(),
        );
        let usage = parse_usage(body.get("usage"));

        Ok(ChatResponse {
            model,
            content,
            tool_calls,
            finish_reason,
            usage,
        })
    }

    /// Parses a single OpenAI SSE `data:` payload into normalized `StreamEvent`s.
    pub fn parse_sse_data(data: &str) -> ProviderResult<Vec<StreamEvent>> {
        let trimmed = data.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        if trimmed == "[DONE]" {
            return Ok(vec![StreamEvent::Done {
                finish_reason: FinishReason::Stop,
            }]);
        }

        let val: Value = serde_json::from_str(trimmed)?;
        let mut events = Vec::new();

        if let Some(choice) = val
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            if let Some(delta) = choice.get("delta") {
                if let Some(text) = delta.get("content").and_then(Value::as_str) {
                    if !text.is_empty() {
                        events.push(StreamEvent::TextDelta {
                            text: text.to_string(),
                        });
                    }
                }
                if let Some(reasoning) = delta.get("reasoning_content").and_then(Value::as_str) {
                    if !reasoning.is_empty() {
                        events.push(StreamEvent::ReasoningDelta {
                            text: reasoning.to_string(),
                        });
                    }
                }
                if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
                    for tc in tcs {
                        let index = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let id = tc.get("id").and_then(Value::as_str).map(ToString::to_string);
                        let name = tc
                            .pointer("/function/name")
                            .and_then(Value::as_str)
                            .map(ToString::to_string);
                        let arguments_delta = tc
                            .pointer("/function/arguments")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string();
                        events.push(StreamEvent::ToolCallDelta {
                            index,
                            id,
                            name,
                            arguments_delta,
                        });
                    }
                }
            }
            if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                events.push(StreamEvent::Done {
                    finish_reason: parse_finish_reason(Some(reason), false),
                });
            }
        }

        if let Some(usage_obj) = val.get("usage").filter(|v| v.is_object()) {
            events.push(StreamEvent::Usage {
                usage: parse_usage(Some(usage_obj)),
            });
        }

        Ok(events)
    }

    fn build_http_request(&self, endpoint: &str, body: &Value) -> reqwest::RequestBuilder {
        let mut builder = self.client.post(endpoint).json(body);
        if let Some(ref key) = self.config.api_key {
            if !key.trim().is_empty() {
                builder = builder.bearer_auth(key);
            }
        }
        for (k, v) in &self.config.extra_headers {
            builder = builder.header(k, v);
        }
        builder
    }
}

fn parse_finish_reason(raw: Option<&str>, has_tool_calls: bool) -> FinishReason {
    match raw {
        Some("stop") => FinishReason::Stop,
        Some("tool_calls") | Some("function_call") => FinishReason::ToolCalls,
        Some("length") => FinishReason::Length,
        Some("content_filter") => FinishReason::ContentFilter,
        _ if has_tool_calls => FinishReason::ToolCalls,
        _ => FinishReason::Unknown,
    }
}

fn parse_usage(raw: Option<&Value>) -> TokenUsage {
    let usage_obj = raw.unwrap_or(&Value::Null);
    TokenUsage {
        input_tokens: usage_obj
            .get("prompt_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        output_tokens: usage_obj
            .get("completion_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        cache_read_tokens: usage_obj
            .pointer("/prompt_tokens_details/cached_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        cache_write_tokens: 0,
        reasoning_tokens: usage_obj
            .pointer("/completion_tokens_details/reasoning_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0),
    }
}

impl LlmProvider for OpenAiCompatibleProvider {
    fn id(&self) -> &str {
        &self.config.id
    }

    fn kind(&self) -> ProviderKind {
        self.config.kind
    }

    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
    ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
        Box::pin(async move {
            let endpoint = format!(
                "{}/chat/completions",
                self.config.base_url.trim_end_matches('/')
            );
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
            let endpoint = format!(
                "{}/chat/completions",
                self.config.base_url.trim_end_matches('/')
            );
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
            drive_sse_stream(resp, fallback_model, on_event, |_ev, data| {
                Self::parse_sse_data(data)
            })
            .await
        })
    }
}

#[cfg(test)]
#[path = "openai_tests.rs"]
mod tests;
