pub mod fs_tools;
pub mod memory_tool;
pub mod registry;
pub mod sandbox;
pub mod search_tools;
pub mod shell_tool;
pub mod skill_tool;
pub mod types;

pub use fs_tools::{EditFileTool, ListDirTool, ReadFileTool, WriteFileTool};
pub use memory_tool::MemoryUpdateTool;
pub use registry::ToolRegistry;
pub use sandbox::resolve_workspace_path;
pub use search_tools::GrepSearchTool;
pub use shell_tool::RunCommandTool;
pub use skill_tool::ReadSkillTool;
pub use types::*;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::Arc;

    struct DummyExternalSource;

    impl ToolSource for DummyExternalSource {
        fn source_id(&self) -> &str {
            "ext:demo"
        }

        fn list_descriptors(&self) -> Vec<ToolDescriptor> {
            vec![ToolDescriptor {
                name: "ext_ping".into(),
                toolset: "ext:demo".into(),
                origin: ToolOrigin::Plugin,
                source_id: "ext:demo".into(),
                description: "External ping tool".into(),
                parameters: json!({ "type": "object" }),
                requires_approval: false,
                subagent_allowed: true,
            }]
        }

        fn execute<'a>(
            &'a self,
            _ctx: &'a ToolContext,
            name: &'a str,
            _args: &'a Value,
        ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
            Box::pin(async move { Ok(ToolOutput::ok(format!("pong:{name}"))) })
        }
    }

    #[tokio::test]
    async fn builtin_tools_and_external_sources_dispatch_uniformly() {
        let tmp = std::env::temp_dir().join(format!("plobi-tools-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let reg = ToolRegistry::with_builtins();
        reg.register_source(Arc::new(DummyExternalSource));

        assert!(reg.get("read_file").is_some());
        assert!(reg.get("write_file").is_some());
        assert!(reg.get("edit_file").is_some());
        assert!(reg.get("list_dir").is_some());
        assert!(reg.get("grep_search").is_some());
        assert!(reg.get("run_command").is_some());
        assert!(reg.get("memory_update").is_some());
        assert!(reg.get("read_skill").is_some());
        assert!(reg.descriptor_for("ext_ping").is_some());

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            session_id: "s1".into(),
            ..Default::default()
        };

        reg.dispatch(
            &ctx,
            "write_file",
            &json!({"path": "a/b/c/deep.txt", "content": "line1\nhello plobi\nline3"}),
        )
        .await
        .unwrap();

        let edited = reg
            .dispatch(
                &ctx,
                "edit_file",
                &json!({"path": "a/b/c/deep.txt", "target": "hello plobi", "replacement": "hello rust"}),
            )
            .await
            .unwrap();
        assert!(edited.content.contains("1 occurrence"));

        let read = reg
            .dispatch(
                &ctx,
                "read_file",
                &json!({"path": "a/b/c/deep.txt", "start_line": 2, "end_line": 2}),
            )
            .await
            .unwrap();
        assert_eq!(read.content, "hello rust");

        let grep = reg
            .dispatch(&ctx, "grep_search", &json!({"query": "RUST"}))
            .await
            .unwrap();
        assert!(grep.content.contains("a/b/c/deep.txt:2"));

        let ext = reg.dispatch(&ctx, "ext_ping", &json!({})).await.unwrap();
        assert_eq!(ext.content, "pong:ext_ping");

        // Block absolute and relative escapes
        assert!(reg
            .dispatch(&ctx, "read_file", &json!({"path": "/etc/hosts"}))
            .await
            .is_err());
        assert!(reg
            .dispatch(
                &ctx,
                "write_file",
                &json!({"path": "newdir/../../outside.txt", "content": "nope"}),
            )
            .await
            .is_err());

        // Leaf filter strips memory_update and supports allowed_toolsets alias ("file" -> "filesystem")
        let leaf_filter = ToolFilter {
            subagent_leaf_only: true,
            allowed_toolsets: Some(["file".to_string()].into_iter().collect()),
            ..Default::default()
        };
        let leaf_names: Vec<String> = reg
            .list_descriptors(Some(&leaf_filter))
            .into_iter()
            .map(|d| d.name)
            .collect();
        assert!(leaf_names.contains(&"read_file".to_string()));
        assert!(!leaf_names.contains(&"memory_update".to_string()));
        assert!(!leaf_names.contains(&"run_command".to_string()));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
