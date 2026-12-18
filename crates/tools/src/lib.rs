pub mod fs_tools;
pub mod memory_tool;
pub mod registry;
pub mod sandbox;
pub mod search_tools;
pub mod shell_tool;
pub mod types;

pub use fs_tools::{EditFileTool, ListDirTool, ReadFileTool, WriteFileTool};
pub use memory_tool::MemoryUpdateTool;
pub use registry::ToolRegistry;
pub use sandbox::resolve_workspace_path;
pub use search_tools::GrepSearchTool;
pub use shell_tool::RunCommandTool;
pub use types::*;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn builtin_tools_fs_edit_search_and_sandbox() {
        let tmp = std::env::temp_dir().join(format!("plobi-tools-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let reg = ToolRegistry::with_builtins();
        assert!(reg.get("read_file").is_some());
        assert!(reg.get("write_file").is_some());
        assert!(reg.get("edit_file").is_some());
        assert!(reg.get("list_dir").is_some());
        assert!(reg.get("grep_search").is_some());
        assert!(reg.get("run_command").is_some());
        assert!(reg.get("memory_update").is_some());

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: None,
            session_id: "s1".into(),
            agent_id: "default".into(),
        };

        reg.dispatch(
            &ctx,
            "write_file",
            &json!({"path": "a/b/c/deep.txt", "content": "line1\nhello plobi\nline3"}),
        )
        .unwrap();

        // Exact edit_file replacement + ambiguity protection
        let edited = reg
            .dispatch(
                &ctx,
                "edit_file",
                &json!({"path": "a/b/c/deep.txt", "target": "hello plobi", "replacement": "hello rust"}),
            )
            .unwrap();
        assert!(edited.content.contains("1 occurrence"));

        let read = reg
            .dispatch(
                &ctx,
                "read_file",
                &json!({"path": "a/b/c/deep.txt", "start_line": 2, "end_line": 2}),
            )
            .unwrap();
        assert_eq!(read.content, "hello rust");

        let grep = reg
            .dispatch(&ctx, "grep_search", &json!({"query": "RUST"}))
            .unwrap();
        assert!(grep.content.contains("a/b/c/deep.txt:2"));

        // Block absolute and relative escapes
        assert!(reg.dispatch(&ctx, "read_file", &json!({"path": "/etc/hosts"})).is_err());
        assert!(reg
            .dispatch(
                &ctx,
                "write_file",
                &json!({"path": "newdir/../../outside.txt", "content": "nope"}),
            )
            .is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
