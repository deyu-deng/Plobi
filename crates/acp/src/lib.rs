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
}
