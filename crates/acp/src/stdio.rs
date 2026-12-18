use crate::types::{AcpError, AcpJsonRpcRequest, AcpJsonRpcResponse, AcpResult};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// Minimal newline-delimited JSON-RPC 2.0 client over an ACP agent subprocess stdio.
pub struct AcpStdioClient {
    agent_id: String,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
}

impl AcpStdioClient {
    pub fn spawn(
        agent_id: impl Into<String>,
        command: &str,
        args: &[String],
        env: &BTreeMap<String, String>,
    ) -> AcpResult<Self> {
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
            .ok_or_else(|| AcpError::Protocol("child stdin unavailable".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AcpError::Protocol("child stdout unavailable".into()))?;

        Ok(Self {
            agent_id: agent_id.into(),
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: AtomicU64::new(1),
        })
    }

    pub async fn request(&mut self, method: &str, params: Option<Value>) -> AcpResult<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = AcpJsonRpcRequest::new(id, method, params);
        let mut line = serde_json::to_string(&req)?;
        line.push('\n');

        self.stdin.write_all(line.as_bytes()).await?;
        self.stdin.flush().await?;

        let mut buf = String::new();
        loop {
            buf.clear();
            let n = self.stdout.read_line(&mut buf).await?;
            if n == 0 {
                return Err(AcpError::Protocol(format!(
                    "ACP agent '{}' closed stdout before responding to '{method}'",
                    self.agent_id
                )));
            }
            let trimmed = buf.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(resp) = serde_json::from_str::<AcpJsonRpcResponse>(trimmed) else {
                // Skip non-JSON diagnostic noise emitted on stdout.
                continue;
            };
            if resp.id != json!(id) {
                continue;
            }
            if let Some(err) = resp.error {
                return Err(AcpError::Rpc {
                    code: err.code,
                    message: err.message,
                });
            }
            return Ok(resp.result.unwrap_or(Value::Null));
        }
    }

    pub async fn initialize(&mut self, client_name: &str, client_version: &str) -> AcpResult<Value> {
        self.request(
            "initialize",
            Some(json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": client_name,
                    "version": client_version
                }
            })),
        )
        .await
    }

    pub async fn session_new(&mut self, cwd: &str) -> AcpResult<Value> {
        self.request(
            "session/new",
            Some(json!({
                "cwd": cwd,
                "mcpServers": []
            })),
        )
        .await
    }

    pub async fn session_prompt(&mut self, session_id: &str, prompt: &str) -> AcpResult<Value> {
        self.request(
            "session/prompt",
            Some(json!({
                "sessionId": session_id,
                "prompt": [{
                    "type": "text",
                    "text": prompt
                }]
            })),
        )
        .await
    }

    pub async fn session_cancel(&mut self, session_id: &str) -> AcpResult<Value> {
        self.request(
            "session/cancel",
            Some(json!({ "sessionId": session_id })),
        )
        .await
    }

    pub async fn shutdown(&mut self) {
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}
