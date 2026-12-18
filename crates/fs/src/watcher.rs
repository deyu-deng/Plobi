use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use plobi_core::HostResult;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const PREVIEW_WATCH_DEBOUNCE_MS: u64 = 120;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewWatchInfo {
    pub id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFileChangedPayload {
    pub id: String,
    pub path: String,
    pub url: String,
}

/// Manages debounced preview file watchers (120ms, matching Electron's behavior).
pub struct FileWatcherManager {
    next_id: AtomicU64,
    watchers: Mutex<HashMap<String, Debouncer<RecommendedWatcher>>>,
}

impl Default for FileWatcherManager {
    fn default() -> Self {
        Self::new()
    }
}

impl FileWatcherManager {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            watchers: Mutex::new(HashMap::new()),
        }
    }

    pub fn watch<F>(&self, raw_target: String, on_change: F) -> HostResult<PreviewWatchInfo>
    where
        F: Fn(PreviewFileChangedPayload) + Send + 'static,
    {
        let file_path = normalize_watch_path(&raw_target)?;
        if !file_path.exists() {
            return Err(format!("Preview file does not exist: {}", file_path.display()));
        }
        let watch_dir = file_path
            .parent()
            .ok_or_else(|| "Preview file has no parent directory".to_string())?
            .to_path_buf();
        let target_name = file_path
            .file_name()
            .map(|n| n.to_os_string())
            .ok_or_else(|| "Preview file has no file name".to_string())?;

        let id = format!("watch-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let callback_id = id.clone();
        let callback_path = file_path.clone();

        let mut debouncer = new_debouncer(
            Duration::from_millis(PREVIEW_WATCH_DEBOUNCE_MS),
            move |res: DebounceEventResult| {
                let Ok(events) = res else {
                    return;
                };
                let matched = events.iter().any(|ev| {
                    ev.path
                        .file_name()
                        .map(|n| n == target_name)
                        .unwrap_or(false)
                });
                if matched && callback_path.exists() {
                    let path_str = callback_path.to_string_lossy().to_string();
                    let url = format!("file://{path_str}");
                    on_change(PreviewFileChangedPayload {
                        id: callback_id.clone(),
                        path: path_str,
                        url,
                    });
                }
            },
        )
        .map_err(|e| e.to_string())?;

        debouncer
            .watcher()
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .map_err(|e| e.to_string())?;

        self.watchers
            .lock()
            .map_err(|_| "Watcher lock poisoned".to_string())?
            .insert(id.clone(), debouncer);

        Ok(PreviewWatchInfo {
            id,
            path: file_path.to_string_lossy().to_string(),
        })
    }

    pub fn stop(&self, id: &str) -> bool {
        self.watchers
            .lock()
            .map(|mut map| map.remove(id).is_some())
            .unwrap_or(false)
    }

    pub fn stop_all(&self) {
        if let Ok(mut map) = self.watchers.lock() {
            map.clear();
        }
    }
}

fn normalize_watch_path(raw: &str) -> HostResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty preview path".into());
    }
    if let Some(stripped) = trimmed.strip_prefix("file://") {
        let decoded = percent_decode(stripped);
        return Ok(PathBuf::from(decoded));
    }
    let path = Path::new(trimmed);
    Ok(path.to_path_buf())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_file_urls() {
        let path = normalize_watch_path("file:///tmp/my%20file.md").unwrap();
        assert_eq!(path, PathBuf::from("/tmp/my file.md"));
    }
}
