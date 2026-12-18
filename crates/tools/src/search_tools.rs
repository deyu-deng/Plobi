use crate::sandbox::resolve_workspace_path;
use crate::types::{SyncTool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::path::Path;

const IGNORED_DIRS: &[&str] = &[".git", "node_modules", "target", ".venv", "__pycache__", "dist"];
const MAX_MATCHES: usize = 50;
const MAX_FILE_BYTES: u64 = 1_048_576;

pub struct GrepSearchTool;

impl SyncTool for GrepSearchTool {
    fn name(&self) -> &str {
        "grep_search"
    }

    fn toolset(&self) -> &str {
        "search"
    }

    fn description(&self) -> &str {
        "Searches UTF-8 files in the workspace for a literal substring (case-insensitive by default)."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "query": { "type": "string" },
                "path": { "type": "string", "default": "." },
                "case_sensitive": { "type": "boolean", "default": false }
            },
            "required": ["query"]
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'query'".into()))?;
        if query.is_empty() {
            return Err(ToolError::InvalidArguments(
                "query must not be empty".into(),
            ));
        }
        let path_str = args.get("path").and_then(Value::as_str).unwrap_or(".");
        let case_sensitive = args
            .get("case_sensitive")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let root = resolve_workspace_path(&ctx.workspace_root, path_str)?;
        let canon_ws = ctx
            .workspace_root
            .canonicalize()
            .unwrap_or_else(|_| ctx.workspace_root.clone());
        let needle = if case_sensitive {
            query.to_string()
        } else {
            query.to_lowercase()
        };

        let mut hits = Vec::new();
        walk_and_match(&root, &canon_ws, &needle, case_sensitive, &mut hits);
        if hits.is_empty() {
            Ok(ToolOutput::ok("No matches found."))
        } else {
            Ok(ToolOutput::ok(hits.join("\n")))
        }
    }
}

fn walk_and_match(
    dir: &Path,
    ws_root: &Path,
    needle: &str,
    case_sensitive: bool,
    hits: &mut Vec<String>,
) {
    if hits.len() >= MAX_MATCHES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if hits.len() >= MAX_MATCHES {
            return;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            if IGNORED_DIRS.contains(&name_str.as_ref()) {
                continue;
            }
            walk_and_match(&path, ws_root, needle, case_sensitive, hits);
        } else if meta.is_file() && meta.len() <= MAX_FILE_BYTES {
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let rel = path
                .strip_prefix(ws_root)
                .unwrap_or(&path)
                .to_string_lossy();
            for (idx, line) in text.lines().enumerate() {
                let matched = if case_sensitive {
                    line.contains(needle)
                } else {
                    line.to_lowercase().contains(needle)
                };
                if matched {
                    let snippet: String = line.trim().chars().take(160).collect();
                    hits.push(format!("{rel}:{}: {snippet}", idx + 1));
                    if hits.len() >= MAX_MATCHES {
                        return;
                    }
                }
            }
        }
    }
}
