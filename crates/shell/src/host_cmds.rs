//! Native Tauri commands for desktop config persistence, active profile,
//! preview target normalization, git backend update status, and boot progress.

pub use crate::host_types::{
    ActiveProfileDto, BootProgressDto, BranchNameDto, DesktopConnectionConfigDto,
    DesktopConnectionConfigInputDto, DesktopConnectionTestResultDto, PreviewTargetDto,
    UpdateStatusDto,
};
use crate::host_types::{DesktopConfigFile, StoredConnection};
use crate::preview_cmds::normalize_preview_target;
use crate::ShellState;
use plobi_core::HostResult;
use plobi_sidecar::resolve_default_repo_root;
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const CONFIG_FILE_NAME: &str = "desktop-config.json";
const TEST_TIMEOUT: Duration = Duration::from_secs(6);

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn emit_boot_progress(
    app: &AppHandle,
    phase: &str,
    message: &str,
    progress: u8,
    running: bool,
    error: Option<String>,
) {
    let dto = BootProgressDto {
        error,
        fake_mode: false,
        message: message.to_string(),
        phase: phase.to_string(),
        progress,
        running,
        sidecars: Vec::new(),
        timestamp: now_ms(),
    };
    let _ = app.emit("plobi:boot-progress", &dto);
}

fn config_path(app: &AppHandle) -> HostResult<PathBuf> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // WP-DATA-ISOLATION: debug 构建写独立子目录，避免与安装版共用 desktop-config.json。
    let dir = if cfg!(debug_assertions) {
        base.join("dev")
    } else {
        base
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(CONFIG_FILE_NAME))
}

fn load_config(app: &AppHandle) -> DesktopConfigFile {
    let Ok(path) = config_path(app) else {
        return DesktopConfigFile::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DesktopConfigFile>(&s).ok())
        .unwrap_or_default()
}

fn save_config(app: &AppHandle, cfg: &DesktopConfigFile) -> HostResult<()> {
    let path = config_path(app)?;
    let data = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), data.as_bytes()).map(|_| ())
}

fn mask_token(token: &str) -> Option<String> {
    let t = token.trim();
    if t.is_empty() {
        return None;
    }
    let chars: Vec<char> = t.chars().collect();
    if chars.len() <= 6 {
        return Some("••••".to_string());
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("••••{tail}"))
}

fn normalize_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "remote" | "cloud" => "remote".to_string(),
        _ => "local".to_string(),
    }
}

fn resolve_test_bearer_token(
    cfg: &DesktopConfigFile,
    payload: &DesktopConnectionConfigInputDto,
    local_token: Option<&str>,
) -> Option<String> {
    if normalize_mode(&payload.mode) != "remote" {
        return local_token
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
    }
    if let Some(explicit) = payload
        .remote_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    let profile_key = payload
        .profile
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let stored = match profile_key {
        Some(p) => cfg.per_profile.get(p),
        None => Some(&cfg.connection),
    };
    stored
        .map(|c| c.remote_token.trim())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn to_dto(cfg: &DesktopConfigFile, profile: Option<String>) -> DesktopConnectionConfigDto {
    let norm_profile = profile.filter(|s| !s.trim().is_empty());
    let conn = match norm_profile.as_deref() {
        Some(p) => cfg.per_profile.get(p).cloned().unwrap_or_default(),
        None => cfg.connection.clone(),
    };
    let env_override = std::env::var("PLOBI_BACKEND_URL")
        .ok()
        .is_some_and(|v| !v.trim().is_empty());
    let token_set = !conn.remote_token.trim().is_empty();
    DesktopConnectionConfigDto {
        env_override,
        mode: normalize_mode(&conn.mode),
        profile: norm_profile,
        remote_auth_mode: if conn.remote_auth_mode == "oauth" {
            "oauth".to_string()
        } else {
            "token".to_string()
        },
        remote_oauth_connected: false,
        remote_token_preview: mask_token(&conn.remote_token),
        remote_token_set: token_set,
        remote_url: conn.remote_url,
        cloud_org: String::new(),
    }
}

fn apply_input_to_cfg(
    cfg: &mut DesktopConfigFile,
    payload: &DesktopConnectionConfigInputDto,
) -> StoredConnection {
    let profile_key = payload
        .profile
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let existing = match profile_key.as_deref() {
        Some(p) => cfg.per_profile.get(p).cloned().unwrap_or_default(),
        None => cfg.connection.clone(),
    };
    let next = StoredConnection {
        mode: normalize_mode(&payload.mode),
        remote_url: payload
            .remote_url
            .as_deref()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .unwrap_or(existing.remote_url),
        remote_auth_mode: payload
            .remote_auth_mode
            .as_deref()
            .map(|s| {
                if s == "oauth" {
                    "oauth".to_string()
                } else {
                    "token".to_string()
                }
            })
            .unwrap_or(existing.remote_auth_mode),
        remote_token: payload
            .remote_token
            .as_deref()
            .map(|s| s.trim().to_string())
            .unwrap_or(existing.remote_token),
        cloud_org: String::new(),
    };
    match profile_key {
        Some(p) => {
            cfg.per_profile.insert(p, next.clone());
        }
        None => {
            cfg.connection = next.clone();
        }
    }
    next
}

#[tauri::command]
pub fn plobi_get_connection_config(
    app: AppHandle,
    profile: Option<String>,
) -> DesktopConnectionConfigDto {
    let cfg = load_config(&app);
    to_dto(&cfg, profile)
}

#[tauri::command]
pub fn plobi_save_connection_config(
    app: AppHandle,
    payload: DesktopConnectionConfigInputDto,
) -> HostResult<DesktopConnectionConfigDto> {
    let mut cfg = load_config(&app);
    let _ = apply_input_to_cfg(&mut cfg, &payload);
    save_config(&app, &cfg)?;
    let dto = to_dto(&cfg, payload.profile);
    let _ = app.emit("plobi:connection-applied", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn plobi_apply_connection_config(
    app: AppHandle,
    state: State<'_, ShellState>,
    payload: DesktopConnectionConfigInputDto,
) -> HostResult<DesktopConnectionConfigDto> {
    let mut cfg = load_config(&app);
    let next = apply_input_to_cfg(&mut cfg, &payload);
    save_config(&app, &cfg)?;
    if payload
        .profile
        .as_deref()
        .is_none_or(|p| p.trim().is_empty())
    {
        let mut guard = state.connection.write().await;
        guard.mode = next.mode.clone();
        if next.mode == "remote" && !next.remote_url.is_empty() {
            guard.base_url = Some(next.remote_url);
            guard.token = (!next.remote_token.is_empty()).then_some(next.remote_token);
            guard.auth_mode = Some(next.remote_auth_mode);
            guard.ready = false;
        } else if next.mode == "local" {
            // Clear stale remote credentials so they cannot leak onto a local sidecar.
            guard.token = None;
            guard.auth_mode = None;
        }
    }
    let dto = to_dto(&cfg, payload.profile);
    let _ = app.emit("plobi:connection-applied", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn plobi_test_connection_config(
    app: AppHandle,
    state: State<'_, ShellState>,
    payload: DesktopConnectionConfigInputDto,
) -> HostResult<DesktopConnectionTestResultDto> {
    let is_remote = normalize_mode(&payload.mode) == "remote";
    let (base_url, local_token) = if is_remote {
        (
            payload
                .remote_url
                .clone()
                .unwrap_or_default()
                .trim()
                .trim_end_matches('/')
                .to_string(),
            None,
        )
    } else {
        let guard = state.connection.read().await;
        (
            guard.base_url.clone().unwrap_or_default(),
            guard.token.clone(),
        )
    };
    let lower = base_url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Ok(DesktopConnectionTestResultDto {
            base_url,
            ok: false,
            version: None,
        });
    }
    let cfg = load_config(&app);
    let mut req = state
        .http
        .get(format!("{base_url}/api/status"))
        .timeout(TEST_TIMEOUT);
    if let Some(tok) = resolve_test_bearer_token(&cfg, &payload, local_token.as_deref()) {
        req = req.bearer_auth(tok);
    }
    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let version = resp.json::<Value>().await.ok().and_then(|v| {
                v.get("version")
                    .or_else(|| v.get("plobi_version"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
            });
            Ok(DesktopConnectionTestResultDto {
                base_url,
                ok: true,
                version,
            })
        }
        _ => Ok(DesktopConnectionTestResultDto {
            base_url,
            ok: false,
            version: None,
        }),
    }
}

#[tauri::command]
pub fn plobi_profile_get(app: AppHandle) -> ActiveProfileDto {
    let cfg = load_config(&app);
    ActiveProfileDto {
        profile: cfg.profile.filter(|s| !s.trim().is_empty()),
    }
}

#[tauri::command]
pub fn plobi_profile_set(app: AppHandle, name: Option<String>) -> HostResult<ActiveProfileDto> {
    let mut cfg = load_config(&app);
    let cleaned = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    cfg.profile = cleaned.clone();
    save_config(&app, &cfg)?;
    Ok(ActiveProfileDto { profile: cleaned })
}

#[tauri::command]
pub fn plobi_normalize_preview_target(
    target: String,
    base_dir: Option<String>,
) -> Option<PreviewTargetDto> {
    normalize_preview_target(target, base_dir)
}

#[tauri::command]
pub fn plobi_invalidate_workspace_index(_root: Option<String>) -> bool {
    true
}

#[tauri::command]
pub fn plobi_updates_get_branch(app: AppHandle) -> BranchNameDto {
    let cfg = load_config(&app);
    BranchNameDto {
        branch: cfg
            .update_branch
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "main".to_string()),
    }
}

#[tauri::command]
pub fn plobi_updates_set_branch(app: AppHandle, name: String) -> HostResult<BranchNameDto> {
    let cleaned = plobi_git::sanitize_branch(&name);
    if cleaned.is_empty() {
        return Err("Branch name is required".into());
    }
    let mut cfg = load_config(&app);
    cfg.update_branch = Some(cleaned.clone());
    save_config(&app, &cfg)?;
    Ok(BranchNameDto { branch: cleaned })
}

#[tauri::command]
pub fn plobi_updates_check(app: AppHandle) -> UpdateStatusDto {
    let cfg = load_config(&app);
    let target_branch = cfg
        .update_branch
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "main".to_string());
    let Some(root) = resolve_default_repo_root() else {
        return UpdateStatusDto {
            supported: false,
            update_available: None,
            channel: "release".to_string(),
            branch: Some(target_branch),
            current_branch: None,
            reason: Some("no-git-checkout".to_string()),
            behind: None,
            current_sha: None,
            target_sha: None,
            dirty: None,
            fetched_at: now_ms(),
        };
    };
    let git_out = |args: &[&str]| -> Option<String> {
        Command::new("git")
            .args(args)
            .current_dir(&root)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    };
    let current_branch = git_out(&["branch", "--show-current"]);
    let current_sha = git_out(&["rev-parse", "HEAD"]);
    let remote_ref = format!("origin/{target_branch}");
    let target_sha = git_out(&["rev-parse", &remote_ref]);
    let behind = git_out(&["rev-list", "--count", &format!("HEAD..{remote_ref}")])
        .and_then(|s| s.parse::<u64>().ok());
    let dirty = git_out(&["status", "--porcelain"]).map(|s| !s.is_empty());
    UpdateStatusDto {
        supported: true,
        update_available: behind.map(|n| n > 0),
        channel: "git".to_string(),
        branch: Some(target_branch),
        current_branch,
        reason: None,
        behind,
        current_sha,
        target_sha,
        dirty,
        fetched_at: now_ms(),
    }
}

#[tauri::command]
pub async fn plobi_get_boot_progress(state: State<'_, ShellState>) -> HostResult<BootProgressDto> {
    let conn = state.connection.read().await;
    let ready = conn.ready;
    Ok(BootProgressDto {
        error: conn.error.clone(),
        fake_mode: false,
        message: if ready {
            "Backend ready".to_string()
        } else if conn.error.is_some() {
            "Backend error".to_string()
        } else {
            "Waiting for backend".to_string()
        },
        phase: if ready { "ready" } else { "booting" }.to_string(),
        progress: if ready { 100 } else { 50 },
        running: !ready && conn.error.is_none(),
        sidecars: Vec::new(),
        timestamp: now_ms(),
    })
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
