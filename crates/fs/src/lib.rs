pub mod watcher;
pub mod workspace;

use plobi_core::HostResult;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryItem {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadDirResult {
    pub path: String,
    pub entries: Vec<DirEntryItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatFileResult {
    pub mtime_ms: f64,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTextResult {
    pub path: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathResult {
    pub path: String,
}

pub fn read_dir(dir_path: String) -> ReadDirResult {
    let target = Path::new(&dir_path);
    let read_dir = match fs::read_dir(target) {
        Ok(rd) => rd,
        Err(err) => {
            return ReadDirResult {
                path: dir_path,
                entries: Vec::new(),
                error: Some(err.to_string()),
            }
        }
    };

    let mut entries = Vec::new();
    for entry in read_dir.flatten() {
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        entries.push(DirEntryItem {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry.path().to_string_lossy().to_string(),
            is_directory: meta.is_dir(),
            size: if meta.is_file() { meta.len() } else { 0 },
        });
    }

    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    ReadDirResult {
        path: dir_path,
        entries,
        error: None,
    }
}

pub fn stat_file(file_path: String) -> StatFileResult {
    match fs::metadata(&file_path) {
        Ok(meta) => {
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            StatFileResult {
                mtime_ms,
                size: meta.len(),
                error: None,
            }
        }
        Err(err) => StatFileResult {
            mtime_ms: 0.0,
            size: 0,
            error: Some(err.to_string()),
        },
    }
}

pub fn read_text(file_path: String) -> ReadTextResult {
    match fs::read_to_string(&file_path) {
        Ok(content) => ReadTextResult {
            path: file_path,
            content,
            error: None,
        },
        Err(err) => ReadTextResult {
            path: file_path,
            content: String::new(),
            error: Some(err.to_string()),
        },
    }
}

pub fn write_text(file_path: String, content: String) -> HostResult<PathResult> {
    let target = Path::new(&file_path);
    if !target.parent().map(|p| p.exists()).unwrap_or(false) {
        return Err("Parent directory does not exist".into());
    }
    fs::write(target, content).map_err(|e| e.to_string())?;
    Ok(PathResult { path: file_path })
}

pub fn write_buffer(file_path: String, data: &[u8]) -> HostResult<PathResult> {
    let target = Path::new(&file_path);
    if !target.parent().map(|p| p.exists()).unwrap_or(false) {
        return Err("Parent directory does not exist".into());
    }
    fs::write(target, data).map_err(|e| e.to_string())?;
    Ok(PathResult { path: file_path })
}

/// Writes bytes to a sibling temp file, fsyncs it, and atomically renames over target.
pub fn write_buffer_atomic(file_path: String, data: &[u8]) -> HostResult<PathResult> {
    let target = Path::new(&file_path);
    let parent = target.parent().ok_or("Target has no parent directory")?;
    if !parent.exists() {
        return Err("Parent directory does not exist".into());
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".{}.tmp-{}-{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("plobi"),
        std::process::id(),
        stamp
    );
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(data)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    Ok(PathResult { path: file_path })
}

/// Moves a file or directory to the OS trash (recoverable).
pub fn trash_path(target_path: String) -> HostResult<()> {
    trash::delete(&target_path).map_err(|e| e.to_string())
}

pub fn rename_path(target_path: String, new_name: String) -> HostResult<PathResult> {
    if new_name.trim().is_empty()
        || new_name.contains('/')
        || new_name.contains('\\')
        || new_name == "."
        || new_name == ".."
    {
        return Err("Invalid target name".into());
    }
    let src = PathBuf::from(&target_path);
    let parent = src.parent().ok_or("Target has no parent directory")?;
    let dst = parent.join(&new_name);
    fs::rename(&src, &dst).map_err(|e| e.to_string())?;
    Ok(PathResult {
        path: dst.to_string_lossy().to_string(),
    })
}

pub fn reveal_path(target_path: String) -> HostResult<()> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &target_path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .args(["/select,", &target_path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let parent = Path::new(&target_path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or(target_path);
        open::that(parent).map_err(|e| e.to_string())
    }
}

pub fn git_root(start_path: String) -> Option<String> {
    let mut current = PathBuf::from(start_path);
    if current.is_file() {
        current = current.parent()?.to_path_buf();
    }
    loop {
        if current.join(".git").exists() {
            return Some(current.to_string_lossy().to_string());
        }
        if !current.pop() {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_target_cleanly() {
        let dir = std::env::temp_dir().join(format!("plobi-fs-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("sample.bin");
        let path_str = target.to_string_lossy().to_string();

        write_buffer_atomic(path_str.clone(), b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");

        write_buffer_atomic(path_str, b"second-version").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second-version");

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
