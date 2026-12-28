//! Native Tauri commands for release update checks and safe uninstall summary.

use crate::ShellState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

const RELEASE_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub ok: bool,
    pub current: String,
    pub latest: Option<String>,
    pub tag: Option<String>,
    pub html_url: Option<String>,
    pub newer: bool,
    pub can_update: bool,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    pub reason: Option<String>,
    pub status: u16,
    pub checked_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInstallResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateApplyResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UninstallSummary {
    pub plobi_home: String,
    pub agent_installed: bool,
    pub gui_installed: bool,
    pub source_built_artifacts: Vec<String>,
    pub packaged_app_paths: Vec<String>,
    pub userdata_dir: String,
    pub userdata_exists: bool,
    pub platform: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_version_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches('v').split('-').next()?;
    let mut parts = cleaned.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_version_tuple(current), parse_version_tuple(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

fn is_allowed_http_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

fn resolve_plobi_home() -> PathBuf {
    // 统一走 core 的判定链（含 dev/安装版隔离），避免 shell 侧自成一套。
    plobi_core::get_plobi_home()
}

fn resolve_release_api_url() -> Option<String> {
    std::env::var("PLOBI_RELEASE_API_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| is_allowed_http_url(s))
        .or_else(|| {
            option_env!("PLOBI_RELEASE_API_URL")
                .map(|s| s.trim().to_string())
                .filter(|s| is_allowed_http_url(s))
        })
}

fn pick_platform_asset(body: &Value) -> (Option<String>, Option<String>, u64) {
    let Some(assets) = body.get("assets").and_then(Value::as_array) else {
        return (None, None, 0);
    };
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;

    let mut fallback: Option<(String, String, u64)> = None;
    for asset in assets {
        let Some(name) = asset.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(url) = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .filter(|u| is_allowed_http_url(u))
        else {
            continue;
        };
        let size = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
        let lower = name.to_ascii_lowercase();

        let matches_os = match os {
            "macos" => {
                lower.ends_with(".dmg") || lower.contains("darwin") || lower.contains("macos")
            }
            "windows" => lower.ends_with(".exe") || lower.ends_with(".msi"),
            "linux" => lower.ends_with(".appimage") || lower.ends_with(".deb"),
            _ => false,
        };
        if !matches_os {
            continue;
        }
        let matches_arch = match arch {
            "aarch64" => lower.contains("aarch64") || lower.contains("arm64"),
            "x86_64" => {
                lower.contains("x64") || lower.contains("x86_64") || lower.contains("amd64")
            }
            _ => true,
        };
        if matches_arch {
            return (Some(name.to_string()), Some(url.to_string()), size);
        }
        if fallback.is_none() {
            fallback = Some((name.to_string(), url.to_string(), size));
        }
    }
    match fallback {
        Some((n, u, s)) => (Some(n), Some(u), s),
        None => (None, None, 0),
    }
}

#[tauri::command]
pub async fn plobi_updates_check_release(
    app: AppHandle,
    state: State<'_, ShellState>,
) -> Result<ReleaseInfo, String> {
    let current = app.package_info().version.to_string();
    let checked_at = now_ms();
    let Some(api_url) = resolve_release_api_url() else {
        return Ok(ReleaseInfo {
            ok: false,
            current,
            latest: None,
            tag: None,
            html_url: None,
            newer: false,
            can_update: false,
            asset_name: None,
            asset_url: None,
            asset_size: 0,
            reason: Some("release-url-not-configured".to_string()),
            status: 0,
            checked_at,
        });
    };

    let resp = state
        .http
        .get(&api_url)
        .header(
            reqwest::header::USER_AGENT,
            format!("Plobi-Shell/{current}"),
        )
        .timeout(RELEASE_TIMEOUT)
        .send()
        .await;

    let Ok(response) = resp else {
        return Ok(ReleaseInfo {
            ok: false,
            current,
            latest: None,
            tag: None,
            html_url: None,
            newer: false,
            can_update: false,
            asset_name: None,
            asset_url: None,
            asset_size: 0,
            reason: Some("network-unavailable".to_string()),
            status: 0,
            checked_at,
        });
    };

    let status = response.status().as_u16();
    if !response.status().is_success() {
        return Ok(ReleaseInfo {
            ok: false,
            current,
            latest: None,
            tag: None,
            html_url: None,
            newer: false,
            can_update: false,
            asset_name: None,
            asset_url: None,
            asset_size: 0,
            reason: Some(format!("http-{status}")),
            status,
            checked_at,
        });
    }

    let body = response.json::<Value>().await.unwrap_or(Value::Null);
    let tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let latest = tag
        .as_deref()
        .map(|t| t.trim_start_matches('v').to_string());
    let html_url = body
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let newer = latest
        .as_deref()
        .map(|l| is_newer_version(&current, l))
        .unwrap_or(false);
    let (asset_name, asset_url, asset_size) = pick_platform_asset(&body);
    let can_update = newer && asset_url.is_some();

    Ok(ReleaseInfo {
        ok: true,
        current,
        latest,
        tag,
        html_url,
        newer,
        can_update,
        asset_name,
        asset_url,
        asset_size,
        reason: None,
        status,
        checked_at,
    })
}

#[tauri::command]
pub fn plobi_updates_apply() -> UpdateApplyResult {
    UpdateApplyResult {
        ok: false,
        manual: Some(true),
        command: Some("plobi update".to_string()),
        message: Some(
            "Run `plobi update` in your terminal to update the backend checkout.".to_string(),
        ),
    }
}

#[tauri::command]
pub fn plobi_updates_release_install(url: Option<String>) -> ReleaseInstallResult {
    let Some(target) = url.filter(|s| !s.trim().is_empty()) else {
        return ReleaseInstallResult {
            ok: false,
            reason: Some("release-url-not-configured".to_string()),
            message: Some("No release download URL is configured.".to_string()),
        };
    };
    if !is_allowed_http_url(&target) {
        return ReleaseInstallResult {
            ok: false,
            reason: Some("invalid-url".to_string()),
            message: Some("Release URL must start with http:// or https://".to_string()),
        };
    }
    match open::that(&target) {
        Ok(()) => ReleaseInstallResult {
            ok: true,
            reason: Some("opened-release-page".to_string()),
            message: Some("Opened the release download page in your browser.".to_string()),
        },
        Err(err) => ReleaseInstallResult {
            ok: false,
            reason: Some("open-failed".to_string()),
            message: Some(err.to_string()),
        },
    }
}

#[tauri::command]
pub fn plobi_uninstall_summary() -> UninstallSummary {
    let plobi_home = resolve_plobi_home();
    let userdata_exists = plobi_home.exists();
    let agent_installed = plobi_home.join("config.yaml").exists();
    let mut packaged_app_paths = Vec::new();
    #[cfg(target_os = "macos")]
    {
        let app_bundle = PathBuf::from("/Applications/Plobi.app");
        if app_bundle.exists() {
            packaged_app_paths.push(app_bundle.display().to_string());
        }
    }
    UninstallSummary {
        plobi_home: plobi_home.display().to_string(),
        agent_installed,
        gui_installed: true,
        source_built_artifacts: Vec::new(),
        packaged_app_paths,
        userdata_dir: plobi_home.display().to_string(),
        userdata_exists,
        platform: std::env::consts::OS.to_string(),
    }
}

#[tauri::command]
pub fn plobi_uninstall_run() -> UninstallResult {
    let data_dir = resolve_plobi_home().display().to_string();
    UninstallResult {
        ok: false,
        error: Some("manual-uninstall-required".to_string()),
        message: Some(format!(
            "Quit Plobi first, then remove the app bundle (and optionally {data_dir})."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_strings() {
        assert!(is_newer_version("0.3.9", "v0.4.0"));
        assert!(is_newer_version("0.4.0-beta.1", "0.4.1"));
        assert!(!is_newer_version("0.4.0", "0.4.0"));
        assert!(!is_newer_version("0.5.0", "0.4.9"));
    }

    #[test]
    fn validates_release_url_scheme() {
        assert!(is_allowed_http_url("https://example.com/releases"));
        assert!(!is_allowed_http_url("file:///etc/passwd"));
        assert!(!is_allowed_http_url("javascript:alert(1)"));
    }
}
