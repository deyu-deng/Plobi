pub mod http;
pub mod manager;
pub mod registry;
pub mod stdio;
pub mod types;

pub use http::McpHttpClient;
pub use manager::{extract_tool_output_text, McpManager};
pub use registry::McpRegistry;
pub use stdio::McpStdioClient;
pub use types::*;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn namespacing_and_jsonrpc_roundtrip() {
        let spec = McpToolSpec {
            server: "linear".into(),
            name: "list_issues".into(),
            description: "List Linear issues".into(),
            input_schema: json!({"type": "object"}),
        };
        let full = spec.namespaced_name();
        assert_eq!(full, "mcp__linear__list_issues");
        assert_eq!(
            parse_namespaced_tool(&full).unwrap(),
            ("linear".to_string(), "list_issues".to_string())
        );

        let req = JsonRpcRequest::new(1, "tools/list", None);
        let text = serde_json::to_string(&req).unwrap();
        let back: JsonRpcRequest = serde_json::from_str(&text).unwrap();
        assert_eq!(req, back);
    }

    #[test]
    fn manager_caches_filters_enabled_and_extracts_output() {
        let mgr = McpManager::new();
        mgr.upsert_server(McpServerConfig {
            name: "alpha".into(),
            transport: McpTransport::Stdio {
                command: "echo".into(),
                args: vec![],
                env: BTreeMap::new(),
            },
            enabled: true,
        });
        mgr.upsert_server(McpServerConfig {
            name: "beta".into(),
            transport: McpTransport::Stdio {
                command: "echo".into(),
                args: vec![],
                env: BTreeMap::new(),
            },
            enabled: false,
        });
        mgr.set_cached_tools(
            "alpha",
            vec![McpToolSpec {
                server: "alpha".into(),
                name: "ping".into(),
                description: "Ping".into(),
                input_schema: json!({"type": "object"}),
            }],
        );
        mgr.set_cached_tools(
            "beta",
            vec![McpToolSpec {
                server: "beta".into(),
                name: "hidden".into(),
                description: "Hidden".into(),
                input_schema: json!({"type": "object"}),
            }],
        );

        let specs = mgr.list_tool_specs();
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].namespaced_name(), "mcp__alpha__ping");

        mgr.remove_server("alpha");
        assert!(mgr.cached_tools_for("alpha").is_none());
        assert!(mgr.list_tool_specs().is_empty());

        let (ok, text) = extract_tool_output_text(&json!({
            "isError": false,
            "content": [{ "type": "text", "text": "hello" }, { "type": "text", "text": "world" }]
        }));
        assert!(ok);
        assert_eq!(text, "hello\nworld");

        let (ok_err, err_text) = extract_tool_output_text(&json!({
            "isError": true,
            "content": [{ "type": "text", "text": "boom" }]
        }));
        assert!(!ok_err);
        assert_eq!(err_text, "boom");
    }

    #[tokio::test]
    async fn manager_rejects_missing_or_disabled_servers() {
        let mgr = McpManager::new();
        let err = mgr
            .call_namespaced_tool("mcp__missing__tool", json!({}))
            .await
            .unwrap_err();
        assert!(matches!(err, McpError::ServerNotFound(name) if name == "missing"));

        mgr.upsert_server(McpServerConfig {
            name: "off".into(),
            transport: McpTransport::Stdio {
                command: "echo".into(),
                args: vec![],
                env: BTreeMap::new(),
            },
            enabled: false,
        });
        let err = mgr
            .call_namespaced_tool("mcp__off__tool", json!({}))
            .await
            .unwrap_err();
        assert!(matches!(err, McpError::Protocol(_)));
    }

    #[test]
    fn manager_persists_and_reloads_registry() {
        let path = std::env::temp_dir().join(format!(
            "plobi-mcp-persist-{}.json",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);

        let mgr = McpManager::new();
        mgr.upsert_server(McpServerConfig {
            name: "linear".into(),
            transport: McpTransport::Stdio {
                command: "npx".into(),
                args: vec!["-y".into(), "linear-mcp".into()],
                env: BTreeMap::new(),
            },
            enabled: true,
        });
        mgr.save_to(&path).unwrap();

        let reloaded = McpManager::load_from(&path).unwrap();
        assert_eq!(reloaded.list_servers().len(), 1);
        assert_eq!(reloaded.get_server("linear").unwrap().name, "linear");

        let _ = std::fs::remove_file(&path);
    }
}
