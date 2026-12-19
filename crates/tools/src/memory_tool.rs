use crate::types::{SyncTool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::path::PathBuf;

pub struct MemoryUpdateTool;

fn resolve_memory_path(ctx: &ToolContext, target: &str) -> ToolResult<PathBuf> {
    let filename = match target {
        "memory" => "MEMORY.md",
        "user" => "USER.md",
        other => {
            return Err(ToolError::InvalidArguments(format!(
                "invalid target '{other}': expected 'memory' or 'user'"
            )))
        }
    };
    let dir = match ctx.plobi_home {
        Some(ref home) => {
            let plural = home.join("memories");
            let singular = home.join("memory");
            if !plural.join(filename).is_file() && singular.join(filename).is_file() {
                singular
            } else {
                plural
            }
        }
        None => ctx.workspace_root.join(".plobi").join("memories"),
    };
    Ok(dir.join(filename))
}

impl SyncTool for MemoryUpdateTool {
    fn name(&self) -> &str {
        "memory_update"
    }

    fn toolset(&self) -> &str {
        "memory"
    }

    fn description(&self) -> &str {
        "Reads, appends to, or replaces persistent MEMORY.md or USER.md notes under PLOBI_HOME."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "target": {
                    "type": "string",
                    "enum": ["memory", "user"],
                    "description": "Which memory file to access."
                },
                "action": {
                    "type": "string",
                    "enum": ["read", "append", "replace"],
                    "description": "Operation to perform."
                },
                "content": {
                    "type": "string",
                    "description": "Markdown text for 'append' or 'replace'."
                }
            },
            "required": ["target", "action"]
        })
    }

    fn subagent_allowed(&self) -> bool {
        false
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let target = args
            .get("target")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'target'".into()))?;
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'action'".into()))?;

        let path = resolve_memory_path(ctx, target)?;

        match action {
            "read" => {
                if !path.is_file() {
                    return Ok(ToolOutput::ok("(empty)"));
                }
                let raw = std::fs::read_to_string(&path)?;
                if raw.trim().is_empty() {
                    Ok(ToolOutput::ok("(empty)"))
                } else {
                    Ok(ToolOutput::ok(raw))
                }
            }
            "append" => {
                let addition = args
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ToolError::InvalidArguments(
                            "non-empty string field 'content' is required for 'append'".into(),
                        )
                    })?;

                let existing = std::fs::read_to_string(&path).unwrap_or_default();
                let next = if existing.trim().is_empty() {
                    format!("{addition}\n")
                } else if existing.ends_with('\n') {
                    format!("{existing}{addition}\n")
                } else {
                    format!("{existing}\n{addition}\n")
                };
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), next.as_bytes())
                    .map_err(ToolError::Execution)?;
                Ok(ToolOutput::ok(format!("appended to {}", path.display())))
            }
            "replace" => {
                let replacement = args
                    .get("content")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ToolError::InvalidArguments(
                            "string field 'content' is required for 'replace'".into(),
                        )
                    })?;
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                plobi_fs::write_buffer_atomic(
                    path.to_string_lossy().to_string(),
                    replacement.as_bytes(),
                )
                .map_err(ToolError::Execution)?;
                Ok(ToolOutput::ok(format!("replaced {}", path.display())))
            }
            other => Err(ToolError::InvalidArguments(format!(
                "invalid action '{other}': expected 'read', 'append', or 'replace'"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_update_supports_append_read_and_replace() {
        let tmp = std::env::temp_dir().join(format!("plobi-mem-tool-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.join("home")),
            session_id: "s-mem".into(),
            ..Default::default()
        };
        let tool = MemoryUpdateTool;

        let empty = tool
            .execute_sync(&ctx, &json!({ "target": "memory", "action": "read" }))
            .unwrap();
        assert_eq!(empty.content, "(empty)");

        tool.execute_sync(
            &ctx,
            &json!({ "target": "memory", "action": "append", "content": "- likes rust" }),
        )
        .unwrap();
        tool.execute_sync(
            &ctx,
            &json!({ "target": "memory", "action": "append", "content": "- prefers concise ui" }),
        )
        .unwrap();

        let read_back = tool
            .execute_sync(&ctx, &json!({ "target": "memory", "action": "read" }))
            .unwrap();
        assert!(read_back.content.contains("- likes rust"));
        assert!(read_back.content.contains("- prefers concise ui"));

        tool.execute_sync(
            &ctx,
            &json!({ "target": "user", "action": "replace", "content": "# User\nCiel\n" }),
        )
        .unwrap();
        let user_read = tool
            .execute_sync(&ctx, &json!({ "target": "user", "action": "read" }))
            .unwrap();
        assert_eq!(user_read.content, "# User\nCiel\n");

        assert!(tool
            .execute_sync(&ctx, &json!({ "target": "other", "action": "read" }))
            .is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
