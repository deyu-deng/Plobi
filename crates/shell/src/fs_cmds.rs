use plobi_core::HostResult;
use plobi_fs::{PathResult, ReadDirResult, ReadTextResult, StatFileResult};
use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FilePath};
use tokio::sync::oneshot;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectPathsFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectPathsOptions {
    pub title: Option<String>,
    pub default_path: Option<String>,
    pub directories: Option<bool>,
    pub multiple: Option<bool>,
    pub filters: Option<Vec<SelectPathsFilter>>,
}

fn file_path_to_string(fp: FilePath) -> String {
    match fp {
        FilePath::Path(p) => p.to_string_lossy().to_string(),
        FilePath::Url(u) => u.to_string(),
    }
}

#[tauri::command]
pub fn plobi_fs_read_dir(dir_path: String) -> ReadDirResult {
    plobi_fs::read_dir(dir_path)
}

#[tauri::command]
pub fn plobi_fs_stat(file_path: String) -> StatFileResult {
    plobi_fs::stat_file(file_path)
}

#[tauri::command]
pub fn plobi_fs_read_text(file_path: String) -> ReadTextResult {
    plobi_fs::read_text(file_path)
}

#[tauri::command]
pub fn plobi_fs_write_text(file_path: String, content: String) -> HostResult<PathResult> {
    plobi_fs::write_text(file_path, content)
}

#[tauri::command]
pub fn plobi_fs_write_buffer(file_path: String, data: Vec<u8>) -> HostResult<PathResult> {
    plobi_fs::write_buffer(file_path, &data)
}

#[tauri::command]
pub fn plobi_fs_write_buffer_atomic(file_path: String, data: Vec<u8>) -> HostResult<PathResult> {
    plobi_fs::write_buffer_atomic(file_path, &data)
}

#[tauri::command]
pub fn plobi_fs_trash(target_path: String) -> HostResult<bool> {
    plobi_fs::trash_path(target_path).map(|()| true)
}

#[tauri::command]
pub fn plobi_fs_rename(target_path: String, new_name: String) -> HostResult<PathResult> {
    plobi_fs::rename_path(target_path, new_name)
}

#[tauri::command]
pub fn plobi_fs_reveal(target_path: String) -> HostResult<()> {
    plobi_fs::reveal_path(target_path)
}

#[tauri::command]
pub fn plobi_fs_git_root(start_path: String) -> Option<String> {
    plobi_fs::git_root(start_path)
}

#[tauri::command]
pub async fn plobi_select_paths(
    app: AppHandle,
    options: Option<SelectPathsOptions>,
) -> HostResult<Vec<String>> {
    let opts = options.unwrap_or_default();
    let pick_dirs = opts.directories.unwrap_or(false);
    let multiple = opts.multiple.unwrap_or(false);

    let mut builder = app.dialog().file();
    if let Some(title) = opts.title.filter(|s| !s.trim().is_empty()) {
        builder = builder.set_title(title);
    }
    if let Some(default_path) = opts.default_path.filter(|s| !s.trim().is_empty()) {
        builder = builder.set_directory(default_path);
    }
    if !pick_dirs {
        if let Some(filters) = opts.filters {
            for filter in filters {
                let exts: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
                if !exts.is_empty() {
                    builder = builder.add_filter(filter.name, &exts);
                }
            }
        }
    }

    let (tx, rx) = oneshot::channel::<Vec<String>>();
    match (pick_dirs, multiple) {
        (true, true) => builder.pick_folders(move |paths| {
            let out = paths
                .unwrap_or_default()
                .into_iter()
                .map(file_path_to_string)
                .collect();
            let _ = tx.send(out);
        }),
        (true, false) => builder.pick_folder(move |path| {
            let out = path.into_iter().map(file_path_to_string).collect();
            let _ = tx.send(out);
        }),
        (false, true) => builder.pick_files(move |paths| {
            let out = paths
                .unwrap_or_default()
                .into_iter()
                .map(file_path_to_string)
                .collect();
            let _ = tx.send(out);
        }),
        (false, false) => builder.pick_file(move |path| {
            let out = path.into_iter().map(file_path_to_string).collect();
            let _ = tx.send(out);
        }),
    }

    rx.await.map_err(|_| "Dialog callback dropped".to_string())
}

#[tauri::command]
pub fn plobi_secret_get(account: String) -> HostResult<Option<String>> {
    plobi_core::secret_get(&account)
}

#[tauri::command]
pub fn plobi_secret_set(account: String, value: String) -> HostResult<()> {
    plobi_core::secret_set(&account, &value)
}

#[tauri::command]
pub fn plobi_secret_delete(account: String) -> HostResult<()> {
    plobi_core::secret_delete(&account)
}

#[tauri::command]
pub fn plobi_preview_watch(
    app: AppHandle,
    state: tauri::State<'_, crate::ShellState>,
    url: String,
) -> HostResult<plobi_fs::watcher::PreviewWatchInfo> {
    use tauri::Emitter;
    state.watcher.watch(url, move |payload| {
        let _ = app.emit("plobi:preview-file-changed", payload);
    })
}

#[tauri::command]
pub fn plobi_preview_stop_watch(state: tauri::State<'_, crate::ShellState>, id: String) -> bool {
    state.watcher.stop(&id)
}
