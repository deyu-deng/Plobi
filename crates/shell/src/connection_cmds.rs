//! Native Tauri commands for remote connection probing and image download.

use crate::ShellState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024; // 25 MiB cap

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthProviderInfo {
    pub name: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports_password: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProbeResult {
    pub base_url: String,
    pub reachable: bool,
    pub auth_mode: String, // "oauth" | "token" | "unknown"
    pub providers: Vec<AuthProviderInfo>,
    pub version: Option<String>,
    pub error: Option<String>,
}

fn normalize_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Remote URL is empty".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("Remote URL must start with http:// or https://".to_string());
    }
    Ok(trimmed.to_string())
}

fn parse_auth_providers(val: &Value) -> Vec<AuthProviderInfo> {
    let list = val
        .get("providers")
        .and_then(|v| v.as_array())
        .or_else(|| val.as_array());
    let Some(items) = list else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let name = item
                .get("name")
                .and_then(|v| v.as_str())?
                .trim()
                .to_string();
            if name.is_empty() {
                return None;
            }
            let display_name = item
                .get("displayName")
                .or_else(|| item.get("display_name"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| name.clone());
            let supports_password = item
                .get("supportsPassword")
                .or_else(|| item.get("supports_password"))
                .and_then(|v| v.as_bool());
            Some(AuthProviderInfo {
                name,
                display_name,
                supports_password,
            })
        })
        .collect()
}

fn extract_version(val: &Value) -> Option<String> {
    val.get("version")
        .or_else(|| val.get("plobi_version"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[tauri::command]
pub async fn plobi_probe_connection_config(
    state: State<'_, ShellState>,
    remote_url: String,
) -> Result<ConnectionProbeResult, String> {
    let base_url = match normalize_base_url(&remote_url) {
        Ok(u) => u,
        Err(err) => {
            return Ok(ConnectionProbeResult {
                base_url: remote_url.trim().to_string(),
                reachable: false,
                auth_mode: "unknown".to_string(),
                providers: Vec::new(),
                version: None,
                error: Some(err),
            });
        }
    };

    let status_url = format!("{base_url}/api/status");
    let status_resp = state
        .http
        .get(&status_url)
        .timeout(PROBE_TIMEOUT)
        .send()
        .await;

    let (reachable, version, status_code, status_error) = match status_resp {
        Ok(resp) => {
            let code = resp.status();
            let body_json = resp.json::<Value>().await.ok();
            let ver = body_json.as_ref().and_then(extract_version);
            let ok = code.is_success() || code.as_u16() == 401 || code.as_u16() == 403;
            (ok, ver, Some(code.as_u16()), None)
        }
        Err(err) => (false, None, None, Some(err.to_string())),
    };

    if !reachable {
        return Ok(ConnectionProbeResult {
            base_url,
            reachable: false,
            auth_mode: "unknown".to_string(),
            providers: Vec::new(),
            version,
            error: status_error.or_else(|| status_code.map(|c| format!("HTTP {c}"))),
        });
    }

    let providers_url = format!("{base_url}/api/auth/providers");
    let providers = match state
        .http
        .get(&providers_url)
        .timeout(PROBE_TIMEOUT)
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp
            .json::<Value>()
            .await
            .map(|v| parse_auth_providers(&v))
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let auth_mode = if !providers.is_empty() {
        "oauth".to_string()
    } else {
        "token".to_string()
    };

    Ok(ConnectionProbeResult {
        base_url,
        reachable: true,
        auth_mode,
        providers,
        version,
        error: None,
    })
}

fn extension_from_content_type(ct: &str) -> &'static str {
    let lower = ct.to_ascii_lowercase();
    if lower.contains("jpeg") || lower.contains("jpg") {
        "jpg"
    } else if lower.contains("webp") {
        "webp"
    } else if lower.contains("gif") {
        "gif"
    } else if lower.contains("svg") {
        "svg"
    } else {
        "png"
    }
}

#[tauri::command]
pub async fn plobi_save_image_from_url(
    app: AppHandle,
    state: State<'_, ShellState>,
    url: String,
) -> Result<bool, String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Ok(false);
    }

    let resp = state
        .http
        .get(trimmed)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Ok(false);
    }

    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/png")
        .to_string();
    let ext = extension_from_content_type(&ct);
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Ok(false);
    }

    let app_cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    plobi_fs::workspace::save_composer_image(&app_cache_dir, &bytes, Some(ext))?;
    Ok(true)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OauthLoginResult {
    pub ok: bool,
    pub base_url: String,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OauthLogoutResult {
    pub ok: bool,
    pub connected: bool,
}

#[tauri::command]
pub async fn plobi_oauth_login_connection_config(
    app: AppHandle,
    remote_url: String,
) -> Result<OauthLoginResult, String> {
    let base_url = normalize_base_url(&remote_url)?;
    let login_url = format!("{base_url}/login");
    let parsed: tauri::Url = login_url
        .parse()
        .map_err(|e| format!("Invalid login URL: {e}"))?;

    if let Some(existing) = app.get_webview_window("remote-oauth") {
        let _ = existing.navigate(parsed);
        let _ = existing.set_focus();
    } else {
        tauri::WebviewWindowBuilder::new(&app, "remote-oauth", tauri::WebviewUrl::External(parsed))
            .title("Sign in to Remote Gateway")
            .inner_size(520.0, 680.0)
            .center()
            .build()
            .map_err(|e| format!("Failed to open OAuth window: {e}"))?;
    }

    Ok(OauthLoginResult {
        ok: true,
        base_url,
        connected: false,
    })
}

#[tauri::command]
pub async fn plobi_oauth_logout_connection_config(
    app: AppHandle,
    state: State<'_, ShellState>,
) -> Result<OauthLogoutResult, String> {
    if let Some(win) = app.get_webview_window("remote-oauth") {
        let _ = win.close();
    }
    let mut guard = state.connection.write().await;
    guard.token = None;
    guard.ready = false;
    Ok(OauthLogoutResult {
        ok: true,
        connected: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_valid_urls_and_rejects_invalid_schemes() {
        assert_eq!(
            normalize_base_url("  https://example.com/// ").unwrap(),
            "https://example.com"
        );
        assert!(normalize_base_url("ftp://example.com").is_err());
        assert!(normalize_base_url("").is_err());
    }

    #[test]
    fn parses_auth_providers_camel_and_snake_case() {
        let payload = json!({
            "providers": [
                { "name": "oidc", "displayName": "Corp SSO", "supportsPassword": false },
                { "name": "local", "display_name": "Password", "supports_password": true }
            ]
        });
        let parsed = parse_auth_providers(&payload);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].display_name, "Corp SSO");
        assert_eq!(parsed[0].supports_password, Some(false));
        assert_eq!(parsed[1].display_name, "Password");
        assert_eq!(parsed[1].supports_password, Some(true));
    }

    #[test]
    fn detects_image_extension_from_content_type() {
        assert_eq!(
            extension_from_content_type("image/jpeg; charset=utf-8"),
            "jpg"
        );
        assert_eq!(extension_from_content_type("image/webp"), "webp");
        assert_eq!(extension_from_content_type("image/png"), "png");
    }
}
