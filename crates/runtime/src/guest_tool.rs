use plobi_acp::AcpRegistry;
use plobi_tools::{Tool, ToolContext, ToolError, ToolFuture, ToolOrigin, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

/// Plugin-gated tool allowing the orchestrator to invoke enabled external ACP guest CLIs
/// alongside Virtuosos.
pub struct CallGuestTool {
    registry: Arc<Mutex<AcpRegistry>>,
}

impl CallGuestTool {
    pub fn new(registry: Arc<Mutex<AcpRegistry>>) -> Self {
        Self { registry }
    }
}

impl Tool for CallGuestTool {
    fn name(&self) -> &str {
        "call_guest"
    }

    fn toolset(&self) -> &str {
        "guests"
    }

    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Plugin
    }

    fn source_id(&self) -> &str {
        "acp"
    }

    fn description(&self) -> &str {
        "Delegate a task to an enabled external ACP guest agent (CLI/subprocess). GUI-only desktop guests require cua-driver and cannot be invoked via call_guest."
    }

    fn parameters_schema(&self) -> Value {
        let enabled_ids: Vec<Value> = self
            .registry
            .lock()
            .map(|r| {
                r.list()
                    .into_iter()
                    .filter(|e| e.enabled)
                    .map(|e| Value::String(e.id.clone()))
                    .collect()
            })
            .unwrap_or_default();
        let guest_schema = if enabled_ids.is_empty() {
            json!({ "type": "string", "description": "Enabled ACP guest ID." })
        } else {
            json!({ "type": "string", "enum": enabled_ids, "description": "Enabled ACP guest ID." })
        };
        json!({
            "type": "object",
            "properties": {
                "guest": guest_schema,
                "prompt": { "type": "string", "description": "Task prompt to send to the guest agent." },
                "cwd": { "type": "string", "description": "Optional working directory (defaults to workspace_root)." },
                "timeout_secs": { "type": "integer", "description": "Timeout in seconds (5-600, default 120)." }
            },
            "required": ["guest", "prompt"]
        })
    }

    fn subagent_allowed(&self) -> bool {
        true
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let guest_id = args
            .get("guest")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(ToString::to_string);
        let prompt = args
            .get("prompt")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let cwd = args
            .get("cwd")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| ctx.workspace_root.to_string_lossy().to_string());
        let timeout_secs = args
            .get("timeout_secs")
            .and_then(Value::as_u64)
            .unwrap_or(120);
        let registry = self.registry.clone();

        Box::pin(async move {
            let guest_id = guest_id.filter(|s| !s.is_empty()).ok_or_else(|| {
                ToolError::InvalidArguments("missing string field 'guest'".into())
            })?;
            let prompt = prompt.filter(|s| !s.trim().is_empty()).ok_or_else(|| {
                ToolError::InvalidArguments("missing non-empty string field 'prompt'".into())
            })?;

            let entry = {
                let guard = registry
                    .lock()
                    .map_err(|_| ToolError::Execution("ACP registry lock poisoned".into()))?;
                guard
                    .get(&guest_id)
                    .map_err(|e| ToolError::NotFound(e.to_string()))?
                    .clone()
            };
            if !entry.enabled {
                return Err(ToolError::Execution(format!(
                    "ACP guest '{guest_id}' is disabled"
                )));
            }

            let out = plobi_acp::run_acp_prompt(&entry, &cwd, &prompt, timeout_secs)
                .await
                .map_err(|e| ToolError::Execution(format!("ACP call failed: {e}")))?;
            Ok(ToolOutput::ok(
                serde_json::to_string_pretty(&out).unwrap_or_else(|_| out.to_string()),
            ))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_guest_is_allowed_for_authorized_subagents() {
        let tool = CallGuestTool::new(Arc::new(Mutex::new(AcpRegistry::new())));
        assert!(tool.subagent_allowed());
        assert_eq!(tool.toolset(), "guests");
    }
}
