use crate::types::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::process::{Command, Stdio};

const MAX_OUTPUT_CHARS: usize = 32_000;

pub struct RunCommandTool;

impl Tool for RunCommandTool {
    fn name(&self) -> &str {
        "run_command"
    }

    fn toolset(&self) -> &str {
        "terminal"
    }

    fn description(&self) -> &str {
        "Executes a shell command inside the active workspace directory."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "command": { "type": "string" }
            },
            "required": ["command"]
        })
    }

    fn execute(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let command = args
            .get("command")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'command'".into()))?;
        if command.trim().is_empty() {
            return Err(ToolError::InvalidArguments(
                "command must not be empty".into(),
            ));
        }

        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", command]);
            c
        } else {
            let mut c = Command::new("sh");
            c.args(["-c", command]);
            c
        };

        let output = cmd
            .current_dir(&ctx.workspace_root)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| ToolError::Execution(format!("failed to execute command: {e}")))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let mut combined = String::new();
        if !stdout.is_empty() {
            combined.push_str(&stdout);
        }
        if !stderr.is_empty() {
            if !combined.is_empty() {
                combined.push('\n');
            }
            combined.push_str("[stderr]\n");
            combined.push_str(&stderr);
        }
        if combined.chars().count() > MAX_OUTPUT_CHARS {
            let truncated: String = combined.chars().take(MAX_OUTPUT_CHARS).collect();
            combined = format!("{truncated}\n...[truncated]");
        }

        let code = output.status.code().unwrap_or(-1);
        if output.status.success() {
            Ok(ToolOutput::ok(combined))
        } else {
            Ok(ToolOutput::err(format!("exit code {code}\n{combined}")))
        }
    }
}
