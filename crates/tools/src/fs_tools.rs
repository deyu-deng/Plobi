use crate::sandbox::resolve_workspace_path;
use crate::types::{SyncTool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};

pub struct ReadFileTool;

impl SyncTool for ReadFileTool {
    fn name(&self) -> &str {
        "read_file"
    }

    fn toolset(&self) -> &str {
        "filesystem"
    }

    fn description(&self) -> &str {
        "Reads a UTF-8 text file inside the active workspace."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Relative or absolute path within workspace" },
                "start_line": { "type": "integer", "minimum": 1 },
                "end_line": { "type": "integer", "minimum": 1 }
            },
            "required": ["path"]
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let path_str = args
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'path'".into()))?;
        let path = resolve_workspace_path(&ctx.workspace_root, path_str)?;
        let content = std::fs::read_to_string(&path)?;

        let start = args
            .get("start_line")
            .and_then(Value::as_u64)
            .map(|n| n.max(1) as usize);
        let end = args
            .get("end_line")
            .and_then(Value::as_u64)
            .map(|n| n.max(1) as usize);

        if start.is_none() && end.is_none() {
            return Ok(ToolOutput::ok(content));
        }
        let lines: Vec<&str> = content.lines().collect();
        let s = start.unwrap_or(1).saturating_sub(1).min(lines.len());
        let e = end.unwrap_or(lines.len()).min(lines.len());
        let sliced = if s < e {
            lines[s..e].join("\n")
        } else {
            String::new()
        };
        Ok(ToolOutput::ok(sliced))
    }
}

pub struct WriteFileTool;

impl SyncTool for WriteFileTool {
    fn name(&self) -> &str {
        "write_file"
    }

    fn toolset(&self) -> &str {
        "filesystem"
    }

    fn description(&self) -> &str {
        "Atomically writes UTF-8 text content to a file inside the active workspace."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "content": { "type": "string" }
            },
            "required": ["path", "content"]
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let path_str = args
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'path'".into()))?;
        let content = args
            .get("content")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'content'".into()))?;
        let path = resolve_workspace_path(&ctx.workspace_root, path_str)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), content.as_bytes())
            .map_err(ToolError::Execution)?;
        Ok(ToolOutput::ok(format!("wrote {} bytes", content.len())))
    }
}

pub struct EditFileTool;

impl SyncTool for EditFileTool {
    fn name(&self) -> &str {
        "edit_file"
    }

    fn toolset(&self) -> &str {
        "filesystem"
    }

    fn description(&self) -> &str {
        "Replaces an exact target string inside a workspace file atomically."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "path": { "type": "string" },
                "target": { "type": "string" },
                "replacement": { "type": "string" },
                "replace_all": { "type": "boolean", "default": false }
            },
            "required": ["path", "target", "replacement"]
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let path_str = args
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'path'".into()))?;
        let target = args
            .get("target")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'target'".into()))?;
        let replacement = args
            .get("replacement")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ToolError::InvalidArguments("missing string field 'replacement'".into())
            })?;
        let replace_all = args
            .get("replace_all")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        if target.is_empty() {
            return Err(ToolError::InvalidArguments(
                "target must not be empty".into(),
            ));
        }

        let path = resolve_workspace_path(&ctx.workspace_root, path_str)?;
        let original = std::fs::read_to_string(&path)?;
        let count = original.matches(target).count();
        if count == 0 {
            return Err(ToolError::Execution("target text not found in file".into()));
        }
        if count > 1 && !replace_all {
            return Err(ToolError::Execution(format!(
                "target matched {count} times; pass replace_all=true or provide more context"
            )));
        }

        let updated = if replace_all {
            original.replace(target, replacement)
        } else {
            original.replacen(target, replacement, 1)
        };
        plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), updated.as_bytes())
            .map_err(ToolError::Execution)?;
        Ok(ToolOutput::ok(format!(
            "replaced {} occurrence(s)",
            if replace_all { count } else { 1 }
        )))
    }
}

pub struct ListDirTool;

impl SyncTool for ListDirTool {
    fn name(&self) -> &str {
        "list_dir"
    }

    fn toolset(&self) -> &str {
        "filesystem"
    }

    fn description(&self) -> &str {
        "Lists entries in a directory inside the active workspace."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "default": "." }
            }
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let path_str = args.get("path").and_then(Value::as_str).unwrap_or(".");
        let path = resolve_workspace_path(&ctx.workspace_root, path_str)?;
        let mut names = Vec::new();
        for entry in std::fs::read_dir(&path)? {
            let entry = entry?;
            let mut label = entry.file_name().to_string_lossy().to_string();
            if entry.file_type()?.is_dir() {
                label.push('/');
            }
            names.push(label);
        }
        names.sort();
        Ok(ToolOutput::ok(names.join("\n")))
    }
}
