pub mod registry;
pub mod stdio;
pub mod types;

pub use registry::AcpRegistry;
pub use stdio::AcpStdioClient;
pub use types::*;

use std::collections::BTreeMap;

/// Spawns an ACP agent briefly, performs the `initialize` handshake, and shuts it down.
pub async fn probe_acp_agent(entry: &AcpAgentEntry) -> AcpResult<serde_json::Value> {
    let empty_env = BTreeMap::new();
    let mut client = AcpStdioClient::spawn(&entry.id, &entry.command, &entry.args, &empty_env)?;
    let res = client
        .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
        .await;
    client.shutdown().await;
    res
}

fn extract_acp_text(result: &serde_json::Value) -> String {
    if let Some(s) = result.get("text").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(s) = result.get("output").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(s) = result.get("content").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(arr) = result.get("content").and_then(|v| v.as_array()) {
        let parts: Vec<String> = arr
            .iter()
            .filter_map(|item| item.get("text").and_then(|t| t.as_str()).map(ToString::to_string))
            .collect();
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
}

/// Runs a full single-turn ACP session (`initialize` -> `session/new` -> `session/prompt`)
/// with a strict timeout and unconditional child process shutdown.
pub async fn run_acp_prompt(
    entry: &AcpAgentEntry,
    cwd: &str,
    prompt: &str,
    timeout_secs: u64,
) -> AcpResult<serde_json::Value> {
    let empty_env = BTreeMap::new();
    let mut client = AcpStdioClient::spawn(&entry.id, &entry.command, &entry.args, &empty_env)?;
    let dur = std::time::Duration::from_secs(timeout_secs.clamp(5, 600));

    let res = tokio::time::timeout(dur, async {
        client
            .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
            .await?;
        let sess = client.session_new(cwd).await?;
        let session_id = sess
            .get("sessionId")
            .or_else(|| sess.get("session_id"))
            .and_then(|v| v.as_str())
            .unwrap_or("acp-session-1")
            .to_string();
        let prompt_res = client.session_prompt(&session_id, prompt).await?;
        let text = extract_acp_text(&prompt_res);
        Ok::<_, AcpError>(serde_json::json!({
            "agent_id": entry.id,
            "session_id": session_id,
            "text": text,
            "raw": prompt_res,
        }))
    })
    .await;

    client.shutdown().await;
    match res {
        Ok(inner) => inner,
        Err(_) => Err(AcpError::Protocol(format!(
            "ACP guest '{}' timed out after {}s",
            entry.id,
            dur.as_secs()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_filters_enabled_by_capability_and_removes() {
        let mut reg = AcpRegistry::new();
        reg.register(AcpAgentEntry {
            id: "codex".into(),
            display_name: "Codex CLI".into(),
            command: "codex".into(),
            args: vec!["--acp".into()],
            capabilities: vec!["code_edit".into(), "terminal".into()],
            enabled: true,
        });
        assert_eq!(reg.find_by_capability("code_edit").len(), 1);
        assert!(reg.find_by_capability("vision").is_empty());
        assert!(reg.remove("codex").is_some());
        assert!(reg.get("codex").is_err());
    }

    #[test]
    fn acp_jsonrpc_request_roundtrip() {
        let req = AcpJsonRpcRequest::new(7, "session/new", None);
        let raw = serde_json::to_string(&req).unwrap();
        let back: AcpJsonRpcRequest = serde_json::from_str(&raw).unwrap();
        assert_eq!(req, back);
    }

    #[test]
    fn registry_persists_and_reloads() {
        let path = std::env::temp_dir().join(format!(
            "plobi-acp-persist-{}.json",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);

        let mut reg = AcpRegistry::new();
        reg.register(AcpAgentEntry {
            id: "gemini".into(),
            display_name: "Gemini CLI".into(),
            command: "gemini".into(),
            args: vec!["--acp".into()],
            capabilities: vec!["code_edit".into()],
            enabled: true,
        });
        reg.save(&path).unwrap();

        let reloaded = AcpRegistry::load(&path).unwrap();
        assert_eq!(reloaded.list().len(), 1);
        assert_eq!(reloaded.get("gemini").unwrap().display_name, "Gemini CLI");

        let _ = std::fs::remove_file(&path);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_acp_prompt_executes_initialize_session_new_and_prompt() {
        let script = r#"while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    *'"method":"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"acp-s-1"}}\n' "$id"
      ;;
    *'"method":"session/prompt"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"text":"guest reply ok"}}\n' "$id"
      ;;
  esac
done"#;
        let entry = AcpAgentEntry {
            id: "mock-guest".into(),
            display_name: "Mock Guest".into(),
            command: "sh".into(),
            args: vec!["-c".into(), script.into()],
            capabilities: vec!["code_edit".into()],
            enabled: true,
        };
        let out = run_acp_prompt(&entry, ".", "hello guest", 15)
            .await
            .unwrap();
        assert_eq!(out["agent_id"], "mock-guest");
        assert_eq!(out["session_id"], "acp-s-1");
        assert_eq!(out["text"], "guest reply ok");
    }
}
