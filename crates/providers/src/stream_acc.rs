use crate::types::{ChatResponse, FinishReason, StreamEvent, TokenUsage, ToolCall};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Default)]
struct PendingToolCall {
    id: String,
    name: String,
    arguments_raw: String,
}

/// Folds incremental `StreamEvent` deltas into a complete `ChatResponse`.
#[derive(Debug, Default)]
pub struct StreamAccumulator {
    model: String,
    text: String,
    reasoning: String,
    tool_calls: BTreeMap<usize, PendingToolCall>,
    usage: TokenUsage,
    finish_reason: FinishReason,
}

impl StreamAccumulator {
    pub fn new(model: impl Into<String>) -> Self {
        Self {
            model: model.into(),
            ..Default::default()
        }
    }

    pub fn set_model(&mut self, model: impl Into<String>) {
        let m = model.into();
        if !m.is_empty() {
            self.model = m;
        }
    }

    pub fn apply(&mut self, event: &StreamEvent) {
        match event {
            StreamEvent::TextDelta { text } => self.text.push_str(text),
            StreamEvent::ReasoningDelta { text } => self.reasoning.push_str(text),
            StreamEvent::ToolCallDelta {
                index,
                id,
                name,
                arguments_delta,
            } => {
                let entry = self.tool_calls.entry(*index).or_default();
                if let Some(ref call_id) = id {
                    if !call_id.is_empty() {
                        entry.id = call_id.clone();
                    }
                }
                if let Some(ref call_name) = name {
                    if !call_name.is_empty() {
                        entry.name = call_name.clone();
                    }
                }
                entry.arguments_raw.push_str(arguments_delta);
            }
            StreamEvent::Usage { usage } => {
                // Providers may send partial cumulative usage frames; prefer non-zero updates.
                if usage.input_tokens > 0 {
                    self.usage.input_tokens = usage.input_tokens;
                }
                if usage.output_tokens > 0 {
                    self.usage.output_tokens = usage.output_tokens;
                }
                if usage.cache_read_tokens > 0 {
                    self.usage.cache_read_tokens = usage.cache_read_tokens;
                }
                if usage.cache_write_tokens > 0 {
                    self.usage.cache_write_tokens = usage.cache_write_tokens;
                }
                if usage.reasoning_tokens > 0 {
                    self.usage.reasoning_tokens = usage.reasoning_tokens;
                }
            }
            StreamEvent::Done { finish_reason } => {
                if *finish_reason != FinishReason::Unknown {
                    self.finish_reason = *finish_reason;
                }
            }
        }
    }

    pub fn finish(self) -> ChatResponse {
        let mut tool_calls = Vec::with_capacity(self.tool_calls.len());
        for (_, tc) in self.tool_calls {
            if tc.name.is_empty() {
                continue;
            }
            let arguments = if tc.arguments_raw.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str::<Value>(&tc.arguments_raw).unwrap_or_else(|_| json!({}))
            };
            tool_calls.push(ToolCall {
                id: tc.id,
                name: tc.name,
                arguments,
            });
        }

        let finish_reason = if !tool_calls.is_empty() && self.finish_reason == FinishReason::Unknown {
            FinishReason::ToolCalls
        } else if self.finish_reason == FinishReason::Unknown {
            FinishReason::Stop
        } else {
            self.finish_reason
        };

        ChatResponse {
            model: self.model,
            content: (!self.text.is_empty()).then_some(self.text),
            tool_calls,
            finish_reason,
            usage: self.usage,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_text_fragmented_tool_calls_and_usage() {
        let mut acc = StreamAccumulator::new("gpt-4o");
        acc.apply(&StreamEvent::TextDelta {
            text: "Hel".into(),
        });
        acc.apply(&StreamEvent::TextDelta { text: "lo".into() });
        acc.apply(&StreamEvent::ToolCallDelta {
            index: 0,
            id: Some("call_1".into()),
            name: Some("read_file".into()),
            arguments_delta: "{\"path\":".into(),
        });
        acc.apply(&StreamEvent::ToolCallDelta {
            index: 0,
            id: None,
            name: None,
            arguments_delta: "\"a.txt\"}".into(),
        });
        acc.apply(&StreamEvent::Usage {
            usage: TokenUsage {
                input_tokens: 42,
                output_tokens: 18,
                ..Default::default()
            },
        });
        acc.apply(&StreamEvent::Done {
            finish_reason: FinishReason::ToolCalls,
        });

        let resp = acc.finish();
        assert_eq!(resp.content.as_deref(), Some("Hello"));
        assert_eq!(resp.finish_reason, FinishReason::ToolCalls);
        assert_eq!(resp.tool_calls.len(), 1);
        assert_eq!(resp.tool_calls[0].id, "call_1");
        assert_eq!(resp.tool_calls[0].arguments["path"], "a.txt");
        assert_eq!(resp.usage.input_tokens, 42);
        assert_eq!(resp.usage.output_tokens, 18);
    }
}
