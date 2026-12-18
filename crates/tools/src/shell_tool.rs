use crate::types::{SyncTool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_OUTPUT_CHARS: usize = 32_000;
const DEFAULT_TIMEOUT_SECS: u64 = 60;
const MAX_TIMEOUT_SECS: u64 = 600;

pub struct RunCommandTool;

fn spawn_pipe_reader<R: Read + Send + 'static>(pipe: Option<R>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut reader) = pipe {
            let _ = reader.read_to_end(&mut buf);
        }
        buf
    })
}

fn format_combined_output(stdout_bytes: &[u8], stderr_bytes: &[u8]) -> String {
    let stdout = String::from_utf8_lossy(stdout_bytes);
    let stderr = String::from_utf8_lossy(stderr_bytes);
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
    combined
}

fn kill_process_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill").args(["-KILL", &pgid]).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl SyncTool for RunCommandTool {
    fn name(&self) -> &str {
        "run_command"
    }

    fn toolset(&self) -> &str {
        "terminal"
    }

    fn description(&self) -> &str {
        "Executes a shell command inside the active workspace directory with timeout protection."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "command": { "type": "string" },
                "timeout_secs": {
                    "type": "integer",
                    "description": "Optional timeout in seconds (1-600, default 60)."
                }
            },
            "required": ["command"]
        })
    }

    fn requires_approval(&self) -> bool {
        true
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let command = args
            .get("command")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'command'".into()))?;
        if command.trim().is_empty() {
            return Err(ToolError::InvalidArguments(
                "command must not be empty".into(),
            ));
        }

        let timeout_secs = args
            .get("timeout_secs")
            .and_then(Value::as_u64)
            .map(|v| v.clamp(1, MAX_TIMEOUT_SECS))
            .unwrap_or(DEFAULT_TIMEOUT_SECS);

        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", command]);
            c
        } else {
            let mut c = Command::new("sh");
            c.args(["-c", command]);
            c
        };

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }

        let mut child = cmd
            .current_dir(&ctx.workspace_root)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| ToolError::Execution(format!("failed to execute command: {e}")))?;

        let stdout_handle = spawn_pipe_reader(child.stdout.take());
        let stderr_handle = spawn_pipe_reader(child.stderr.take());

        let deadline = Instant::now() + Duration::from_secs(timeout_secs);
        let mut timed_out = false;
        let status = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Some(st),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        timed_out = true;
                        kill_process_tree(&mut child);
                        break None;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(err) => {
                    kill_process_tree(&mut child);
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(ToolError::Execution(format!(
                        "failed while waiting for command: {err}"
                    )));
                }
            }
        };

        let stdout_bytes = stdout_handle.join().unwrap_or_default();
        let stderr_bytes = stderr_handle.join().unwrap_or_default();
        let combined = format_combined_output(&stdout_bytes, &stderr_bytes);

        if timed_out {
            return Ok(ToolOutput::err(format!(
                "command timed out after {timeout_secs}s\n{combined}"
            )));
        }

        let status = status.expect("non-timeout exit must carry status");
        let code = status.code().unwrap_or(-1);
        if status.success() {
            Ok(ToolOutput::ok(combined))
        } else {
            Ok(ToolOutput::err(format!("exit code {code}\n{combined}")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_ctx(root: &std::path::Path) -> ToolContext {
        ToolContext {
            workspace_root: root.to_path_buf(),
            session_id: "s-shell".into(),
            ..Default::default()
        }
    }

    #[test]
    fn executes_command_and_reports_exit_codes() {
        let tmp = std::env::temp_dir().join(format!("plobi-shell-ok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let tool = RunCommandTool;
        let ok_out = tool
            .execute_sync(&test_ctx(&tmp), &json!({ "command": "echo hello-shell" }))
            .unwrap();
        assert!(!ok_out.is_error);
        assert!(ok_out.content.contains("hello-shell"));

        let err_out = tool
            .execute_sync(&test_ctx(&tmp), &json!({ "command": "exit 7" }))
            .unwrap();
        assert!(err_out.is_error);
        assert!(err_out.content.contains("exit code 7"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn enforces_timeout_and_terminates_process_group() {
        let tmp = std::env::temp_dir().join(format!("plobi-shell-to-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let tool = RunCommandTool;
        let started = Instant::now();
        let out = tool
            .execute_sync(
                &test_ctx(&tmp),
                &json!({ "command": "sleep 5", "timeout_secs": 1 }),
            )
            .unwrap();
        assert!(out.is_error);
        assert!(out.content.contains("timed out after 1s"));
        assert!(started.elapsed() < Duration::from_secs(3));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
