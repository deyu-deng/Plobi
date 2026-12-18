use plobi_tools::{Tool, ToolContext, ToolFuture, ToolOrigin, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

pub type InteractionFuture = Pin<Box<dyn Future<Output = Option<Value>> + Send>>;
pub type InteractionHandler = Arc<dyn Fn(String, String, Value) -> InteractionFuture + Send + Sync>;

/// Built-in runtime interaction tool registered uniformly into `ToolRegistry`.
pub struct ClarifyTool {
    handler: InteractionHandler,
}

impl ClarifyTool {
    pub fn new(handler: InteractionHandler) -> Self {
        Self { handler }
    }
}

fn extract_clarify_output(resp: Option<Value>) -> ToolOutput {
    let Some(val) = resp else {
        return ToolOutput::err("User did not respond to clarification");
    };
    if let Some(s) = val.as_str() {
        return ToolOutput::ok(s.to_string());
    }
    for key in ["answer", "choice", "answers"] {
        if let Some(v) = val.get(key) {
            if let Some(s) = v.as_str() {
                return ToolOutput::ok(s.to_string());
            }
            return ToolOutput::ok(v.to_string());
        }
    }
    ToolOutput::ok(val.to_string())
}

impl Tool for ClarifyTool {
    fn name(&self) -> &str {
        "clarify"
    }

    fn toolset(&self) -> &str {
        "interaction"
    }

    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Runtime
    }

    fn source_id(&self) -> &str {
        "runtime"
    }

    fn description(&self) -> &str {
        "Ask the user a concise clarifying question (with optional multiple-choice options) when requirements are ambiguous."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The question to display to the user."
                },
                "choices": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional list of suggested choices."
                }
            },
            "required": ["question"]
        })
    }

    fn subagent_allowed(&self) -> bool {
        false
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let session_id = ctx.session_id.clone();
        let payload = json!({
            "question": args.get("question").cloned().unwrap_or(Value::Null),
            "choices": args.get("choices").cloned().unwrap_or_else(|| json!([])),
        });
        Box::pin(async move {
            let reply = (self.handler)(session_id, "clarify".to_string(), payload).await;
            Ok(extract_clarify_output(reply))
        })
    }
}
