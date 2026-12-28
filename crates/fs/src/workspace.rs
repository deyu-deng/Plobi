use crate::write_buffer_atomic;
use plobi_core::HostResult;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const BYTES_READ_MAX_BYTES: usize = 256 * 1024 * 1024;
pub const RANGE_READ_MAX_BYTES: usize = 8 * 1024 * 1024;
pub const DATA_URL_READ_MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_SEARCH_SCANNED_FILES: usize = 15_000;
const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "dist",
    "__pycache__",
    ".next",
    ".turbo",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub name: String,
    pub path: String,
    pub relative_dir: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchResult {
    pub indexed_files: usize,
    pub results: Vec<WorkspaceSearchHit>,
    pub truncated: bool,
}

pub fn infer_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("pdf") => "application/pdf",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("m4a") => "audio/mp4",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("json") => "application/json",
        Some("html") | Some("htm") => "text/html",
        Some("txt") | Some("md") => "text/plain",
        _ => "application/octet-stream",
    }
}

/// Standard RFC 4648 base64 encoder (no external crate required).
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn read_file_bytes(file_path: &str, max_bytes: usize) -> HostResult<Vec<u8>> {
    let target = Path::new(file_path);
    let meta = fs::metadata(target).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Target path is not a file".into());
    }
    let cap = if max_bytes == 0 { BYTES_READ_MAX_BYTES } else { max_bytes };
    if meta.len() as usize > cap {
        return Err(format!("File exceeds maximum readable size ({cap} bytes)"));
    }
    fs::read(target).map_err(|e| e.to_string())
}

pub fn read_file_range(file_path: &str, offset: u64, length: usize) -> HostResult<Vec<u8>> {
    let target = Path::new(file_path);
    let mut file = fs::File::open(target).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Target path is not a file".into());
    }
    let total = meta.len();
    if offset >= total || length == 0 {
        return Ok(Vec::new());
    }
    let to_read = length
        .min(RANGE_READ_MAX_BYTES)
        .min((total - offset) as usize);
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; to_read];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

pub fn read_file_data_url(file_path: &str, max_bytes: usize) -> HostResult<String> {
    let cap = if max_bytes == 0 { DATA_URL_READ_MAX_BYTES } else { max_bytes };
    let bytes = read_file_bytes(file_path, cap)?;
    let mime = infer_mime_type(Path::new(file_path));
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

pub fn save_composer_image(app_data_dir: &Path, data: &[u8], ext: Option<&str>) -> HostResult<String> {
    let raw_ext = ext.unwrap_or(".png").trim().to_ascii_lowercase();
    let normalized = if raw_ext.starts_with('.') { raw_ext } else { format!(".{raw_ext}") };
    let safe_ext = if normalized.len() >= 2
        && normalized.len() <= 6
        && normalized[1..].chars().all(|c| c.is_ascii_alphanumeric())
    {
        normalized
    } else {
        ".png".to_string()
    };
    let dir = app_data_dir.join("composer-images");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file_path = dir.join(format!("composer_{stamp}_{}{safe_ext}", std::process::id()));
    let path_str = file_path.to_string_lossy().to_string();
    write_buffer_atomic(path_str.clone(), data)?;
    Ok(path_str)
}

pub fn search_workspace_files(root: &str, query: &str, limit: usize) -> WorkspaceSearchResult {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return WorkspaceSearchResult {
            indexed_files: 0,
            results: Vec::new(),
            truncated: false,
        };
    }

    let needle = query.trim().to_ascii_lowercase();
    let max_results = if limit == 0 { 40 } else { limit.min(200) };
    let mut stack = vec![root_path.to_path_buf()];
    let mut indexed_files = 0usize;
    let mut truncated = false;
    let mut scored: Vec<(u8, String, WorkspaceSearchHit)> = Vec::new();

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(meta) = entry.metadata() else { continue };

            if meta.is_dir() {
                if !IGNORED_DIRS.contains(&name.as_str()) {
                    stack.push(path);
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }

            indexed_files += 1;
            if indexed_files > MAX_SEARCH_SCANNED_FILES {
                truncated = true;
                stack.clear();
                break;
            }

            let rel = path
                .strip_prefix(root_path)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| name.clone());
            let rel_dir = path
                .parent()
                .and_then(|parent| parent.strip_prefix(root_path).ok())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            let name_lower = name.to_ascii_lowercase();
            let rel_lower = rel.to_ascii_lowercase();

            let rank = if needle.is_empty() {
                2
            } else if name_lower.starts_with(&needle) {
                0
            } else if name_lower.contains(&needle) {
                1
            } else if rel_lower.contains(&needle) {
                2
            } else {
                continue;
            };

            scored.push((
                rank,
                rel_lower,
                WorkspaceSearchHit {
                    name,
                    path: path.to_string_lossy().to_string(),
                    relative_dir: rel_dir,
                },
            ));
        }
    }

    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let results = scored.into_iter().take(max_results).map(|(_, _, hit)| hit).collect();
    WorkspaceSearchResult {
        indexed_files,
        results,
        truncated,
    }
}

pub fn read_default_project_dir(config_path: &Path) -> Option<String> {
    let raw = fs::read_to_string(config_path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let dir = parsed.get("dir")?.as_str()?.trim();
    if dir.is_empty() {
        return None;
    }
    let path = Path::new(dir);
    path.is_dir().then(|| dir.to_string())
}

pub fn write_default_project_dir(config_path: &Path, dir: Option<&str>) -> HostResult<Option<String>> {
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let cleaned = dir.map(str::trim).filter(|s| !s.is_empty());
    let payload = match cleaned {
        Some(value) => json!({ "dir": value }),
        None => json!({}),
    };
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
    write_buffer_atomic(config_path.to_string_lossy().to_string(), &bytes)?;
    Ok(cleaned.map(ToOwned::to_owned))
}

pub fn write_open_files_snapshot(plobi_home: &Path, snapshot: &Value) -> HostResult<()> {
    let dir = plobi_home.join("runtime");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join("open-files.json");
    let bytes = serde_json::to_vec_pretty(snapshot).map_err(|e| e.to_string())?;
    write_buffer_atomic(target.to_string_lossy().to_string(), &bytes)?;
    Ok(())
}

pub fn resolve_logs_target(plobi_home: &Path) -> PathBuf {
    resolve_logs_target_with_log_dir(None, plobi_home)
}

pub fn resolve_logs_target_with_log_dir(log_dir: Option<&Path>, plobi_home: &Path) -> PathBuf {
    if let Some(dir) = log_dir {
        let log_file = dir.join("desktop.log");
        if log_file.is_file() {
            return log_file;
        }
        if dir.is_dir() {
            return dir.to_path_buf();
        }
    }
    let log_file = plobi_home.join("logs").join("desktop.log");
    if log_file.is_file() {
        return log_file;
    }
    let logs_dir = plobi_home.join("logs");
    if logs_dir.is_dir() {
        return logs_dir;
    }
    plobi_home.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_and_data_url_work() {
        assert_eq!(encode_base64(b"plobi"), "cGxvYmk=");
        let dir = std::env::temp_dir().join(format!("plobi-ws-b64-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("note.txt");
        fs::write(&file, b"hello").unwrap();
        let url = read_file_data_url(&file.to_string_lossy(), 1024).unwrap();
        assert_eq!(url, "data:text/plain;base64,aGVsbG8=");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_workspace_skips_ignored_dirs_and_ranks_hits() {
        let dir = std::env::temp_dir().join(format!("plobi-ws-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        fs::write(dir.join("src/helper_main.rs"), "").unwrap();
        fs::write(dir.join("node_modules/pkg/main.js"), "").unwrap();

        let res = search_workspace_files(&dir.to_string_lossy(), "main", 10);
        assert_eq!(res.indexed_files, 2);
        assert_eq!(res.results.len(), 2);
        assert_eq!(res.results[0].name, "main.rs");
        assert_eq!(res.results[0].relative_dir, "src");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn default_project_dir_roundtrip() {
        let dir = std::env::temp_dir().join(format!("plobi-ws-cfg-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let cfg = dir.join("project-dir.json");
        let saved = write_default_project_dir(&cfg, Some(&dir.to_string_lossy())).unwrap();
        assert_eq!(saved.as_deref(), Some(dir.to_string_lossy().as_ref()));
        assert_eq!(read_default_project_dir(&cfg).as_deref(), Some(dir.to_string_lossy().as_ref()));
        write_default_project_dir(&cfg, None).unwrap();
        assert_eq!(read_default_project_dir(&cfg), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_file_range_slices_and_clamps() {
        let dir = std::env::temp_dir().join(format!("plobi-ws-range-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sample.bin");
        fs::write(&file, b"0123456789abcdef").unwrap();
        let path = file.to_string_lossy();

        assert_eq!(read_file_range(&path, 4, 5).unwrap(), b"45678");
        assert_eq!(read_file_range(&path, 12, 100).unwrap(), b"cdef");
        assert_eq!(read_file_range(&path, 16, 10).unwrap(), b"");
        assert_eq!(read_file_range(&path, 99, 10).unwrap(), b"");
        assert_eq!(read_file_range(&path, 0, 0).unwrap(), b"");

        let _ = fs::remove_dir_all(&dir);
    }
}
