use plobi_core::{get_plobi_home, HostResult};
use plobi_fs::workspace::{
    read_default_project_dir, read_file_bytes, read_file_data_url, read_file_range,
    resolve_logs_target_with_log_dir, save_composer_image, search_workspace_files,
    write_default_project_dir, write_open_files_snapshot, WorkspaceSearchResult,
    BYTES_READ_MAX_BYTES, DATA_URL_READ_MAX_BYTES,
};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultProjectDirState {
    pub dir: Option<String>,
    pub default_label: String,
    pub resolved_cwd: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickProjectDirResult {
    pub canceled: bool,
    pub dir: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealLogsResult {
    pub ok: bool,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectDirResult {
    pub dir: Option<String>,
}

fn project_dir_config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| get_plobi_home())
        .join("project-dir.json")
}

#[tauri::command]
pub fn plobi_fs_read_bytes(file_path: String) -> Result<tauri::ipc::Response, String> {
    read_file_bytes(&file_path, BYTES_READ_MAX_BYTES).map(tauri::ipc::Response::new)
}

#[tauri::command]
pub fn plobi_fs_read_range(
    file_path: String,
    offset: u64,
    length: usize,
) -> Result<tauri::ipc::Response, String> {
    read_file_range(&file_path, offset, length).map(tauri::ipc::Response::new)
}

#[tauri::command]
pub fn plobi_fs_read_data_url(file_path: String) -> HostResult<String> {
    read_file_data_url(&file_path, DATA_URL_READ_MAX_BYTES)
}

#[tauri::command]
pub fn plobi_composer_save_image(
    app: AppHandle,
    bytes: Vec<u8>,
    ext: Option<String>,
) -> HostResult<String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| get_plobi_home());
    save_composer_image(&cache_dir, &bytes, ext.as_deref())
}

#[tauri::command]
pub fn plobi_workspace_search(
    root: String,
    query: String,
    limit: Option<usize>,
) -> WorkspaceSearchResult {
    search_workspace_files(&root, &query, limit.unwrap_or(40))
}

#[tauri::command]
pub fn plobi_settings_get_default_project_dir(app: AppHandle) -> DefaultProjectDirState {
    let cfg = project_dir_config_path(&app);
    let dir = read_default_project_dir(&cfg);
    let home = app
        .path()
        .home_dir()
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let resolved_cwd = dir.clone().unwrap_or_else(|| home.clone());
    DefaultProjectDirState {
        dir,
        default_label: home,
        resolved_cwd,
    }
}

#[tauri::command]
pub fn plobi_settings_set_default_project_dir(
    app: AppHandle,
    dir: Option<String>,
) -> HostResult<SetProjectDirResult> {
    let cfg = project_dir_config_path(&app);
    let saved = write_default_project_dir(&cfg, dir.as_deref())?;
    Ok(SetProjectDirResult { dir: saved })
}

#[tauri::command]
pub async fn plobi_settings_pick_default_project_dir(
    app: AppHandle,
) -> HostResult<PickProjectDirResult> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    match rx.await.map_err(|e| e.to_string())? {
        Some(fp) => {
            let dir = fp.into_path().map_err(|e| e.to_string())?;
            Ok(PickProjectDirResult {
                canceled: false,
                dir: Some(dir.to_string_lossy().to_string()),
            })
        }
        None => Ok(PickProjectDirResult {
            canceled: true,
            dir: None,
        }),
    }
}

#[tauri::command]
pub fn plobi_reveal_logs(app: AppHandle) -> RevealLogsResult {
    let log_dir = app.path().app_log_dir().ok();
    let target = resolve_logs_target_with_log_dir(log_dir.as_deref(), &get_plobi_home());
    let path_str = target.to_string_lossy().to_string();
    match plobi_fs::reveal_path(path_str.clone()) {
        Ok(()) => RevealLogsResult {
            ok: true,
            path: path_str,
            error: None,
        },
        Err(err) => RevealLogsResult {
            ok: false,
            path: path_str,
            error: Some(err),
        },
    }
}

#[tauri::command]
pub fn plobi_set_open_files_snapshot(snapshot: Value) -> bool {
    write_open_files_snapshot(&get_plobi_home(), &snapshot).is_ok()
}
