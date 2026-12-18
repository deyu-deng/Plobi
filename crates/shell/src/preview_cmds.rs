use crate::host_types::PreviewTargetDto;
use std::path::Path;

pub(crate) fn classify_extension(ext: &str) -> (&'static str, &'static str, &'static str, bool) {
    match ext {
        "png" => ("image/png", "image", "image", true),
        "jpg" | "jpeg" => ("image/jpeg", "image", "image", true),
        "gif" => ("image/gif", "image", "image", true),
        "webp" => ("image/webp", "image", "image", true),
        "svg" => ("image/svg+xml", "image", "xml", false),
        "html" | "htm" => ("text/html", "html", "html", false),
        "md" | "markdown" => ("text/markdown", "text", "markdown", false),
        "ts" | "tsx" => ("text/typescript", "text", "typescript", false),
        "js" | "jsx" | "mjs" | "cjs" => ("text/javascript", "text", "javascript", false),
        "json" => ("application/json", "text", "json", false),
        "py" => ("text/x-python", "text", "python", false),
        "rs" => ("text/x-rust", "text", "rust", false),
        "css" => ("text/css", "text", "css", false),
        "yaml" | "yml" => ("text/yaml", "text", "yaml", false),
        "toml" => ("text/toml", "text", "toml", false),
        "pdf" => ("application/pdf", "binary", "binary", true),
        _ => ("text/plain", "text", "plaintext", false),
    }
}

pub(crate) fn normalize_preview_target(
    target: String,
    base_dir: Option<String>,
) -> Option<PreviewTargetDto> {
    let raw = target.trim();
    if raw.is_empty() {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let label = raw.split('/').nth(2).unwrap_or(raw).to_string();
        return Some(PreviewTargetDto {
            binary: false,
            byte_size: None,
            kind: "url".to_string(),
            label,
            large: false,
            language: None,
            mime_type: None,
            path: None,
            preview_kind: "html".to_string(),
            render_mode: "preview".to_string(),
            source: raw.to_string(),
            url: raw.to_string(),
        });
    }
    let stripped = raw.strip_prefix("file://").unwrap_or(raw);
    let candidate = Path::new(stripped);
    let resolved = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else if let Some(base) = base_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        Path::new(base).join(candidate)
    } else {
        candidate.to_path_buf()
    };
    let meta = std::fs::metadata(&resolved).ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.len();
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let (mime, preview_kind, lang, binary) = classify_extension(&ext);
    let label = resolved
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| raw.to_string());
    let path_str = resolved.to_string_lossy().to_string();
    Some(PreviewTargetDto {
        binary,
        byte_size: Some(size),
        kind: "file".to_string(),
        label,
        large: size > 2 * 1024 * 1024,
        language: (!binary).then(|| lang.to_string()),
        mime_type: Some(mime.to_string()),
        path: Some(path_str.clone()),
        preview_kind: preview_kind.to_string(),
        render_mode: if preview_kind == "text" {
            "source"
        } else {
            "preview"
        }
        .to_string(),
        source: raw.to_string(),
        url: format!("file://{path_str}"),
    })
}
