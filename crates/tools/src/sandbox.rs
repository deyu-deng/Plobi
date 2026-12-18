use crate::types::{ToolError, ToolResult};
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

/// Resolves `rel_or_abs` inside `root` while blocking symlink escapes and `..` traversal,
/// including when intermediate parent directories do not exist yet.
pub fn resolve_workspace_path(root: &Path, rel_or_abs: &str) -> ToolResult<PathBuf> {
    let raw = Path::new(rel_or_abs);
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        root.join(raw)
    };
    let canon_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());

    if candidate.exists() {
        let resolved = candidate.canonicalize()?;
        if !resolved.starts_with(&canon_root) {
            return Err(ToolError::Execution(format!(
                "path '{rel_or_abs}' escapes workspace root"
            )));
        }
        return Ok(resolved);
    }

    let mut ancestor = candidate.as_path();
    let mut tail: Vec<OsString> = Vec::new();
    while !ancestor.exists() {
        let Some(name) = ancestor.file_name() else {
            return Err(ToolError::InvalidArguments(format!(
                "invalid path '{rel_or_abs}'"
            )));
        };
        tail.push(name.to_os_string());
        ancestor = ancestor
            .parent()
            .ok_or_else(|| ToolError::InvalidArguments(format!("invalid path '{rel_or_abs}'")))?;
    }

    let mut resolved = ancestor.canonicalize()?;
    for seg in tail.into_iter().rev() {
        let seg_path = Path::new(&seg);
        if seg_path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
            || seg == ".."
        {
            return Err(ToolError::Execution(format!(
                "path '{rel_or_abs}' escapes workspace root"
            )));
        }
        resolved.push(seg);
    }

    if !resolved.starts_with(&canon_root) {
        return Err(ToolError::Execution(format!(
            "path '{rel_or_abs}' escapes workspace root"
        )));
    }
    Ok(resolved)
}
