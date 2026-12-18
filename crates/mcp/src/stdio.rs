use crate::types::{
    initialize_params, parse_tools_list_result, JsonRpcRequest, JsonRpcResponse, McpError,
    McpResult, McpToolSpec,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// Minimal newline-delimited JSON-RPC 2.0 client over child process stdio.
pub struct McpStdioClient {
    server_name: String,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
}

impl McpStdioClient {
    pub fn spawn(
        server_name: impl Into<String>,
        command: &str,
        args: &[String],
        env: &BTreeMap<String, String>,
    ) -> McpResult<Self> {
        let mut cmd = Command::new(command);
        cmd.args(args)
            .envs(env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);

        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| McpError::Protocol("child stdin unavailable".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| McpError::Protocol("child stdout unavailable".into()))?;

        Ok(Self {
            server_name: server_name.into(),
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: AtomicU64::new(1),
        })
    }

    pub async fn request(&mut self, method: &str, params: Option<Value>) -> McpResult<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = JsonRpcRequest::new(id, method, params);
        let mut line = serde_json::to_string(&req)?;
        line.push('\n');

        self.stdin.write_all(line.as_bytes()).await?;
        self.stdin.flush().await?;

        let mut buf = String::new();
        loop {
            buf.clear();
            let n = self.stdout.read_line(&mut buf).await?;
            if n == 0 {
                return Err(McpError::Protocol(format!(
                    "MCP server '{}' closed stdout before responding to '{method}'",
                    self.server_name
                )));
            }
            let trimmed = buf.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(resp) = serde_json::from_str::<JsonRpcResponse>(trimmed) else {
                // Skip non-JSON diagnostic noise emitted on stdout.
                continue;
            };
            if resp.id != json!(id) {
                continue;
            }
            if let Some(err) = resp.error {
                return Err(McpError::Rpc {
                    code: err.code,
                    message: err.message,
                });
            }
            return Ok(resp.result.unwrap_or(Value::Null));
        }
    }

    pub async fn initialize(&mut self, client_name: &str, client_version: &str) -> McpResult<Value> {
        self.request(
            "initialize",
            Some(initialize_params(client_name, client_version)),
        )
        .await
    }

    pub async fn list_tools(&mut self) -> McpResult<Vec<McpToolSpec>> {
        let result = self.request("tools/list", None).await?;
        Ok(parse_tools_list_result(&self.server_name, &result))
    }

    pub async fn call_tool(&mut self, tool_name: &str, arguments: Value) -> McpResult<Value> {
        self.request(
            "tools/call",
            Some(json!({
                "name": tool_name,
                "arguments": arguments
            })),
        )
        .await
    }

    pub async fn shutdown(&mut self) {
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}
