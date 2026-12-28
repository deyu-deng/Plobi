use plobi_core::{get_plobi_home, HostResult};
use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

const DEFAULT_CDP_PORT: u16 = 9222;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTarget {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(rename = "type")]
    pub target_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpStatus {
    pub connected: bool,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ws_url: Option<String>,
    pub profile_dir: String,
    pub targets: Vec<CdpTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawCdpVersion {
    #[serde(rename = "Browser")]
    browser: Option<String>,
    #[serde(rename = "webSocketDebuggerUrl")]
    ws_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawCdpTarget {
    id: Option<String>,
    title: Option<String>,
    url: Option<String>,
    #[serde(rename = "type")]
    target_type: Option<String>,
}

fn cdp_origin(port: u16) -> String {
    format!("http://{}:{port}", Ipv4Addr::LOCALHOST)
}

fn profile_dir_path() -> PathBuf {
    get_plobi_home().join("browser-profile")
}

fn find_browser_binary() -> Option<String> {
    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &[
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];
    #[cfg(target_os = "windows")]
    let candidates: &[&str] = &[
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[&str] = &[
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/microsoft-edge",
    ];

    candidates
        .iter()
        .find(|p| std::path::Path::new(p).exists())
        .map(|s| (*s).to_string())
}

async fn probe_cdp(client: &reqwest::Client, port: u16) -> CdpStatus {
    let origin = cdp_origin(port);
    let profile_dir = profile_dir_path().to_string_lossy().to_string();

    let ver_res = client
        .get(format!("{origin}/json/version"))
        .timeout(Duration::from_millis(1200))
        .send()
        .await;

    let (browser, ws_url) = match ver_res {
        Ok(resp) if resp.status().is_success() => match resp.json::<RawCdpVersion>().await {
            Ok(raw) => (raw.browser, raw.ws_url),
            Err(err) => {
                return CdpStatus {
                    connected: false,
                    port,
                    browser: None,
                    ws_url: None,
                    profile_dir,
                    targets: Vec::new(),
                    error: Some(format!("Failed to parse CDP version: {err}")),
                };
            }
        },
        _ => {
            return CdpStatus {
                connected: false,
                port,
                browser: None,
                ws_url: None,
                profile_dir,
                targets: Vec::new(),
                error: None,
            };
        }
    };

    let targets = match client
        .get(format!("{origin}/json/list"))
        .timeout(Duration::from_millis(1200))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp
            .json::<Vec<RawCdpTarget>>()
            .await
            .unwrap_or_default()
            .into_iter()
            .filter_map(|t| {
                let target_type = t.target_type.unwrap_or_default();
                if target_type != "page" {
                    return None;
                }
                Some(CdpTarget {
                    id: t.id?,
                    title: t.title.unwrap_or_default(),
                    url: t.url.unwrap_or_default(),
                    target_type,
                })
            })
            .collect(),
        _ => Vec::new(),
    };

    CdpStatus {
        connected: true,
        port,
        browser,
        ws_url,
        profile_dir,
        targets,
        error: None,
    }
}

#[tauri::command]
pub async fn plobi_browser_cdp_status(port: Option<u16>) -> CdpStatus {
    let client = reqwest::Client::new();
    probe_cdp(&client, port.unwrap_or(DEFAULT_CDP_PORT)).await
}

#[tauri::command]
pub async fn plobi_browser_cdp_launch(port: Option<u16>) -> HostResult<CdpStatus> {
    let port = port.unwrap_or(DEFAULT_CDP_PORT);
    let client = reqwest::Client::new();
    let existing = probe_cdp(&client, port).await;
    if existing.connected {
        return Ok(existing);
    }

    let binary = find_browser_binary()
        .ok_or("No Chromium-based browser found (Chrome / Chromium / Edge / Brave)")?;
    let profile_dir = profile_dir_path();
    std::fs::create_dir_all(&profile_dir)
        .map_err(|e| format!("Failed to create browser profile dir: {e}"))?;

    Command::new(&binary)
        .arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", profile_dir.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .spawn()
        .map_err(|e| format!("Failed to launch browser '{binary}': {e}"))?;

    // Poll briefly until CDP HTTP endpoint accepts connections.
    for _ in 0..16 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let status = probe_cdp(&client, port).await;
        if status.connected {
            return Ok(status);
        }
    }

    Ok(probe_cdp(&client, port).await)
}

#[tauri::command]
pub async fn plobi_browser_cdp_open_tab(port: Option<u16>, url: String) -> HostResult<CdpTarget> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("Only http/https URLs are supported".into());
    }
    let port = port.unwrap_or(DEFAULT_CDP_PORT);
    let client = reqwest::Client::new();
    let endpoint = format!("{}/json/new?{}", cdp_origin(port), trimmed);
    let resp = client
        .put(endpoint)
        .timeout(Duration::from_millis(2500))
        .send()
        .await
        .map_err(|e| format!("CDP request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("CDP returned status {}", resp.status()));
    }
    let raw = resp
        .json::<RawCdpTarget>()
        .await
        .map_err(|e| format!("Failed to parse CDP target: {e}"))?;
    Ok(CdpTarget {
        id: raw.id.unwrap_or_default(),
        title: raw.title.unwrap_or_default(),
        url: raw.url.unwrap_or_else(|| trimmed.to_string()),
        target_type: raw.target_type.unwrap_or_else(|| "page".into()),
    })
}

#[tauri::command]
pub async fn plobi_browser_cdp_activate_tab(
    port: Option<u16>,
    target_id: String,
) -> HostResult<bool> {
    let port = port.unwrap_or(DEFAULT_CDP_PORT);
    let client = reqwest::Client::new();
    let endpoint = format!("{}/json/activate/{target_id}", cdp_origin(port));
    let resp = client
        .get(endpoint)
        .timeout(Duration::from_millis(1500))
        .send()
        .await
        .map_err(|e| format!("CDP activate failed: {e}"))?;
    Ok(resp.status().is_success())
}

#[tauri::command]
pub async fn plobi_browser_cdp_close_tab(port: Option<u16>, target_id: String) -> HostResult<bool> {
    let port = port.unwrap_or(DEFAULT_CDP_PORT);
    let client = reqwest::Client::new();
    let endpoint = format!("{}/json/close/{target_id}", cdp_origin(port));
    let resp = client
        .get(endpoint)
        .timeout(Duration::from_millis(1500))
        .send()
        .await
        .map_err(|e| format!("CDP close failed: {e}"))?;
    Ok(resp.status().is_success())
}
