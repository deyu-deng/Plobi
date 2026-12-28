mod cdp_cmds;
mod compat_cmds;
mod connection_cmds;
mod fs_cmds;
mod git_cmds;
mod host_cmds;
mod host_types;
mod lifecycle_cmds;
mod media_protocol;
mod plugin_cmds;
mod preview_cmds;
mod themes_cmds;
mod window_cmds;
mod workspace_cmds;

use plobi_core::{ConnectionInfo, HostResult, ZoomInfo};
use plobi_fs::watcher::FileWatcherManager;
use plobi_proxy::{build_gateway_ws_url, build_shared_client, proxy_api_request, ApiProxyRequest};
use plobi_pty::{PtyManager, TerminalResize, TerminalStartOptions};
use plobi_sidecar::{
    probe_backend_ready, resolve_default_repo_root, serve_backend_spec, spawn_backend_auto,
    BackendProcess, ServeSpec,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tokio::sync::{Mutex, RwLock};

/// Shared shell state holding one HTTP client, active connection, sidecar process, PTY pool, and file watchers.
pub struct ShellState {
    pub http: reqwest::Client,
    pub connection: Arc<RwLock<ConnectionInfo>>,
    pub backend: Arc<Mutex<Option<BackendProcess>>>,
    pub backend_stopping: Arc<AtomicBool>,
    pub zoom_percent: Arc<AtomicU32>,
    pub pty: Arc<PtyManager>,
    pub watcher: Arc<FileWatcherManager>,
}

impl ShellState {
    pub fn new() -> HostResult<Self> {
        let http = build_shared_client()?;
        let env_url = std::env::var("PLOBI_BACKEND_URL")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let token = std::env::var("PLOBI_SESSION_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let info = ConnectionInfo {
            mode: "local".to_string(),
            base_url: env_url,
            token,
            profile: None,
            auth_mode: Some("token".to_string()),
            ready: false,
            error: None,
        };
        Ok(Self {
            http,
            connection: Arc::new(RwLock::new(info)),
            backend: Arc::new(Mutex::new(None)),
            backend_stopping: Arc::new(AtomicBool::new(false)),
            zoom_percent: Arc::new(AtomicU32::new(100)),
            pty: Arc::new(PtyManager::new()),
            watcher: Arc::new(FileWatcherManager::new()),
        })
    }
}

fn zoom_info_from_percent(percent: u32) -> ZoomInfo {
    let clamped = percent.clamp(50, 200);
    let level = ((clamped as f64) / 100.0).log(1.2);
    ZoomInfo {
        level,
        percent: clamped,
    }
}

// --- App & shell commands ---

#[tauri::command]
fn plobi_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn plobi_zoom_get(state: State<'_, ShellState>) -> ZoomInfo {
    zoom_info_from_percent(state.zoom_percent.load(Ordering::Relaxed))
}

#[tauri::command]
fn plobi_zoom_set_percent(
    app: AppHandle,
    state: State<'_, ShellState>,
    percent: u32,
) -> HostResult<ZoomInfo> {
    let info = zoom_info_from_percent(percent);
    state.zoom_percent.store(info.percent, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("main") {
        win.set_zoom((info.percent as f64) / 100.0)
            .map_err(|e| e.to_string())?;
    }
    let _ = app.emit("plobi:zoom-changed", &info);
    Ok(info)
}

#[tauri::command]
fn plobi_write_clipboard(text: String) -> HostResult<()> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn plobi_open_external(url: String) -> HostResult<()> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err("Unsupported URL scheme".into());
    }
    open::that(&url).map_err(|e| e.to_string())
}

#[tauri::command]
fn plobi_workspace_sanitize(cwd: Option<String>) -> Option<String> {
    let raw = cwd?.trim().to_string();
    let path = Path::new(&raw);
    (!raw.is_empty() && path.exists() && path.is_dir()).then_some(raw)
}

#[tauri::command]
fn plobi_logs_recent() -> Vec<String> {
    let logs_dir = plobi_core::get_plobi_home().join("logs");
    let Ok(entries) = std::fs::read_dir(&logs_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("log"))
        .collect();
    files.sort();
    let Some(latest) = files.last() else {
        return Vec::new();
    };
    let raw = std::fs::read_to_string(latest).unwrap_or_default();
    let all: Vec<&str> = raw.lines().collect();
    let start = all.len().saturating_sub(200);
    all[start..].iter().map(|s| (*s).to_string()).collect()
}

// --- Sidecar & connection / proxy commands ---

#[tauri::command]
fn plobi_backend_serve_args() -> ServeSpec {
    serve_backend_spec()
}

fn spawn_backend_exit_monitor(app: AppHandle, state: &ShellState) {
    let backend = Arc::clone(&state.backend);
    let connection = Arc::clone(&state.connection);
    let stopping = Arc::clone(&state.backend_stopping);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let exited_code = {
                let mut guard = backend.lock().await;
                let Some(proc_handle) = guard.as_mut() else {
                    break;
                };
                match proc_handle.child.try_wait() {
                    Ok(Some(status)) => {
                        *guard = None;
                        Some(status.code())
                    }
                    Ok(None) => None,
                    Err(_) => {
                        *guard = None;
                        Some(None)
                    }
                }
            };
            if let Some(code) = exited_code {
                connection.write().await.ready = false;
                let expected = stopping.load(Ordering::Relaxed);
                if expected {
                    plobi_core::logging::info(&format!("backend stopped (code={code:?})"));
                } else {
                    // An unexpected exit is the single most common field report
                    // ("the window goes blank"); make sure it is on disk.
                    plobi_core::logging::error(&format!(
                        "backend exited unexpectedly (code={code:?})"
                    ));
                }
                if !expected {
                    let _ = app.emit("plobi:backend-exit", json!({ "code": code }));
                }
                break;
            }
        }
    });
}

async fn ensure_backend(
    app: &AppHandle,
    state: &ShellState,
    repo_root: Option<PathBuf>,
) -> HostResult<ConnectionInfo> {
    let mut slot = state.backend.lock().await;
    if let Some(ref proc_handle) = *slot {
        let mut conn = state.connection.write().await;
        conn.base_url = Some(proc_handle.base_url.clone());
        conn.token = Some(proc_handle.token.clone());
        conn.ready = probe_backend_ready(&state.http, &proc_handle.base_url).await;
        conn.error = None;
        return Ok(conn.clone());
    }
    state.backend_stopping.store(false, Ordering::Relaxed);
    host_cmds::emit_boot_progress(
        app,
        "backend.starting",
        "Starting Plobi backend",
        35,
        true,
        None,
    );
    let root = repo_root.or_else(resolve_default_repo_root);
    plobi_core::logging::info(&format!(
        "backend starting: repo_root={}",
        root.as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "<auto>".to_string())
    ));
    let spawned = match spawn_backend_auto(root).await {
        Ok(s) => s,
        Err(err) => {
            plobi_core::logging::error(&format!("backend spawn failed: {err}"));
            state.connection.write().await.error = Some(err.clone());
            host_cmds::emit_boot_progress(
                app,
                "backend.error",
                "Failed to start Plobi backend",
                0,
                false,
                Some(err.clone()),
            );
            return Err(err);
        }
    };
    let base_url = spawned.base_url.clone();
    let token = spawned.token.clone();
    let pid = spawned.child.id();
    *slot = Some(spawned);
    drop(slot);
    plobi_core::logging::info(&format!("backend up: pid={pid:?} base_url={base_url}"));
    spawn_backend_exit_monitor(app.clone(), state);

    let ready = probe_backend_ready(&state.http, &base_url).await;
    let mut conn = state.connection.write().await;
    conn.base_url = Some(base_url);
    conn.token = Some(token);
    conn.ready = ready;
    conn.error = None;
    host_cmds::emit_boot_progress(app, "backend.ready", "Backend ready", 90, true, None);
    Ok(conn.clone())
}

#[tauri::command]
async fn plobi_backend_start(
    app: AppHandle,
    state: State<'_, ShellState>,
    repo_root: Option<String>,
) -> HostResult<ConnectionInfo> {
    let root = repo_root
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    ensure_backend(&app, &state, root).await
}

#[tauri::command]
async fn plobi_backend_stop(state: State<'_, ShellState>) -> HostResult<()> {
    state.backend_stopping.store(true, Ordering::Relaxed);
    if let Some(mut proc_handle) = state.backend.lock().await.take() {
        proc_handle.stop().await;
    }
    state.connection.write().await.ready = false;
    Ok(())
}

#[tauri::command]
async fn plobi_connection(
    app: AppHandle,
    state: State<'_, ShellState>,
    profile: Option<String>,
) -> HostResult<ConnectionInfo> {
    let existing = state.connection.read().await.clone();
    let mut conn = if existing.base_url.is_none() {
        ensure_backend(&app, &state, None).await?
    } else {
        let mut c = existing;
        if let Some(ref url) = c.base_url {
            c.ready = probe_backend_ready(&state.http, url).await;
        }
        c
    };
    conn.profile = profile.filter(|s| !s.trim().is_empty());
    Ok(conn)
}

#[tauri::command]
async fn plobi_connection_revalidate(
    app: AppHandle,
    state: State<'_, ShellState>,
) -> HostResult<ConnectionInfo> {
    let existing = state.connection.read().await.clone();
    if existing.base_url.is_none() {
        return ensure_backend(&app, &state, None).await;
    }
    let mut guard = state.connection.write().await;
    if let Some(ref url) = guard.base_url {
        guard.ready = probe_backend_ready(&state.http, url).await;
    }
    Ok(guard.clone())
}

#[tauri::command]
async fn plobi_gateway_ws_url(
    state: State<'_, ShellState>,
    _profile: Option<String>,
) -> HostResult<String> {
    let conn = state.connection.read().await;
    let base = conn
        .base_url
        .as_deref()
        .ok_or("No active backend URL configured")?;
    build_gateway_ws_url(base, conn.token.as_deref())
}

#[tauri::command]
async fn plobi_api(state: State<'_, ShellState>, request: ApiProxyRequest) -> HostResult<Value> {
    let conn = state.connection.read().await;
    let base = conn
        .base_url
        .as_deref()
        .ok_or("No active backend URL configured")?;
    proxy_api_request(&state.http, base, conn.token.as_deref(), request).await
}

// --- PTY terminal commands ---

#[tauri::command]
fn plobi_terminal_start(
    app: AppHandle,
    state: State<'_, ShellState>,
    options: Option<TerminalStartOptions>,
) -> HostResult<String> {
    let data_app = app.clone();
    let exit_app = app;
    state.pty.start(
        options.unwrap_or_default(),
        move |id, data| {
            let _ = data_app.emit(&format!("plobi:terminal:{id}:data"), data);
        },
        move |id, code| {
            let _ = exit_app.emit(&format!("plobi:terminal:{id}:exit"), code);
        },
    )
}

#[tauri::command]
fn plobi_terminal_write(state: State<'_, ShellState>, id: String, data: String) -> HostResult<()> {
    state.pty.write(&id, &data)
}

#[tauri::command]
fn plobi_terminal_resize(
    state: State<'_, ShellState>,
    id: String,
    size: TerminalResize,
) -> HostResult<()> {
    state.pty.resize(&id, size)
}

#[tauri::command]
fn plobi_terminal_dispose(state: State<'_, ShellState>, id: String) {
    state.pty.dispose(&id);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Logging must come up before anything else: `ShellState::new` can fail and
    // an installed bundle has stderr on /dev/null, so without this a boot
    // failure would be completely silent.
    let home = plobi_core::get_plobi_home();
    let log_path = plobi_core::logging::init_with_panic_hook(&home, "desktop");
    plobi_core::logging::info(&format!(
        "shell boot: version={} pid={} home={} log={}",
        env!("CARGO_PKG_VERSION"),
        std::process::id(),
        home.display(),
        log_path.display()
    ));

    let state = ShellState::new().expect("failed to initialize Plobi shell state");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .register_uri_scheme_protocol(plobi_plugin::PLUGIN_PROTOCOL, |ctx, request| {
            let uri = request.uri().to_string();
            plugin_cmds::handle_plugin_protocol(ctx.app_handle(), &uri)
        })
        .register_uri_scheme_protocol("plobi-media", |_ctx, request| {
            media_protocol::handle_media_protocol(&request)
        })
        .setup(|app| {
            window_cmds::setup_system_tray(app.handle())?;
            // Boot the native gateway eagerly so the desktop never depends on
            // the renderer issuing `plobi_connection` first (a hidden, occluded
            // or throttled webview would otherwise leave the app backend-less).
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<ShellState>();
                if let Err(err) = ensure_backend(&handle, state.inner(), None).await {
                    plobi_core::logging::error(&format!("eager backend start failed: {err}"));
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => {
                        let is_fullscreen = window.is_fullscreen().unwrap_or(false);
                        let _ = window.emit(
                            "plobi:window-state",
                            json!({ "isFullscreen": is_fullscreen }),
                        );
                    }
                    _ => {}
                }
            }
        })
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            plobi_version,
            plobi_zoom_get,
            plobi_zoom_set_percent,
            plobi_write_clipboard,
            plobi_open_external,
            plobi_workspace_sanitize,
            plobi_logs_recent,
            plobi_backend_serve_args,
            plobi_backend_start,
            plobi_backend_stop,
            plobi_connection,
            plobi_connection_revalidate,
            plobi_gateway_ws_url,
            plobi_api,
            fs_cmds::plobi_fs_read_dir,
            fs_cmds::plobi_fs_stat,
            fs_cmds::plobi_fs_read_text,
            fs_cmds::plobi_fs_write_text,
            fs_cmds::plobi_fs_write_buffer,
            fs_cmds::plobi_fs_write_buffer_atomic,
            fs_cmds::plobi_fs_trash,
            fs_cmds::plobi_fs_rename,
            fs_cmds::plobi_fs_reveal,
            fs_cmds::plobi_fs_git_root,
            fs_cmds::plobi_select_paths,
            fs_cmds::plobi_secret_get,
            fs_cmds::plobi_secret_set,
            fs_cmds::plobi_secret_delete,
            fs_cmds::plobi_preview_watch,
            fs_cmds::plobi_preview_stop_watch,
            workspace_cmds::plobi_fs_read_bytes,
            workspace_cmds::plobi_fs_read_range,
            workspace_cmds::plobi_fs_read_data_url,
            workspace_cmds::plobi_composer_save_image,
            workspace_cmds::plobi_workspace_search,
            workspace_cmds::plobi_settings_get_default_project_dir,
            workspace_cmds::plobi_settings_set_default_project_dir,
            workspace_cmds::plobi_settings_pick_default_project_dir,
            workspace_cmds::plobi_reveal_logs,
            workspace_cmds::plobi_set_open_files_snapshot,
            window_cmds::plobi_notify,
            window_cmds::plobi_window_open_session,
            window_cmds::plobi_window_open_new_session,
            window_cmds::plobi_pet_overlay_open,
            window_cmds::plobi_pet_overlay_close,
            window_cmds::plobi_pet_overlay_set_bounds,
            window_cmds::plobi_pet_overlay_set_ignore_mouse,
            window_cmds::plobi_pet_overlay_set_focusable,
            window_cmds::plobi_pet_overlay_push_state,
            window_cmds::plobi_pet_overlay_control,
            window_cmds::plobi_browser_open_window,
            window_cmds::plobi_browser_child_sync,
            window_cmds::plobi_browser_child_hide,
            window_cmds::plobi_browser_child_hide_all,
            window_cmds::plobi_browser_child_close,
            window_cmds::plobi_browser_child_reload,
            window_cmds::plobi_browser_child_eval_nav,
            cdp_cmds::plobi_browser_cdp_status,
            cdp_cmds::plobi_browser_cdp_launch,
            cdp_cmds::plobi_browser_cdp_open_tab,
            cdp_cmds::plobi_browser_cdp_activate_tab,
            cdp_cmds::plobi_browser_cdp_close_tab,
            plobi_terminal_start,
            plobi_terminal_write,
            plobi_terminal_resize,
            plobi_terminal_dispose,
            git_cmds::plobi_git_worktree_list,
            git_cmds::plobi_git_worktree_add,
            git_cmds::plobi_git_worktree_remove,
            git_cmds::plobi_git_branch_list,
            git_cmds::plobi_git_branch_switch,
            git_cmds::plobi_git_repo_status,
            git_cmds::plobi_git_scan_repos,
            git_cmds::plobi_git_file_diff,
            git_cmds::plobi_git_review_list,
            git_cmds::plobi_git_review_diff,
            git_cmds::plobi_git_review_stage,
            git_cmds::plobi_git_review_unstage,
            git_cmds::plobi_git_review_revert,
            git_cmds::plobi_git_review_rev_parse,
            git_cmds::plobi_git_review_commit,
            git_cmds::plobi_git_review_commit_context,
            git_cmds::plobi_git_review_push,
            git_cmds::plobi_git_review_ship_info,
            git_cmds::plobi_git_review_create_pr,
            plugin_cmds::plobi_plugin_roots,
            plugin_cmds::plobi_plugin_reload,
            compat_cmds::plobi_save_clipboard_image,
            compat_cmds::plobi_fetch_link_title,
            compat_cmds::plobi_list_workspace_applications,
            compat_cmds::plobi_open_workspace_with_application,
            compat_cmds::plobi_list_file_applications,
            compat_cmds::plobi_open_file_with_application,
            connection_cmds::plobi_probe_connection_config,
            connection_cmds::plobi_save_image_from_url,
            lifecycle_cmds::plobi_updates_check_release,
            lifecycle_cmds::plobi_updates_apply,
            lifecycle_cmds::plobi_updates_release_install,
            lifecycle_cmds::plobi_uninstall_summary,
            lifecycle_cmds::plobi_uninstall_run,
            host_cmds::plobi_get_connection_config,
            host_cmds::plobi_save_connection_config,
            host_cmds::plobi_apply_connection_config,
            host_cmds::plobi_test_connection_config,
            host_cmds::plobi_profile_get,
            host_cmds::plobi_profile_set,
            host_cmds::plobi_normalize_preview_target,
            host_cmds::plobi_invalidate_workspace_index,
            host_cmds::plobi_updates_get_branch,
            host_cmds::plobi_updates_set_branch,
            host_cmds::plobi_updates_check,
            host_cmds::plobi_get_boot_progress,
            connection_cmds::plobi_oauth_login_connection_config,
            connection_cmds::plobi_oauth_logout_connection_config,
            themes_cmds::plobi_themes_search_marketplace,
            themes_cmds::plobi_themes_fetch_marketplace,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Plobi Tauri shell");

    app.run(|handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = handle.try_state::<ShellState>() {
                state.backend_stopping.store(true, Ordering::Relaxed);
                state.watcher.stop_all();
                state.pty.dispose_all();
                let backend = Arc::clone(&state.backend);
                tauri::async_runtime::block_on(async move {
                    if let Some(mut proc_handle) = backend.lock().await.take() {
                        proc_handle.stop().await;
                    }
                });
            }
        }
    });
}
