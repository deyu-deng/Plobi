use std::path::{Path, PathBuf};

use plobi_core::HostResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_notification::NotificationExt;

const PET_OVERLAY_LABEL: &str = "pet-overlay";
const NEW_SESSION_LABEL: &str = "new-session";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowActionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetOverlayBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetOverlayOpenRequest {
    pub bounds: Option<PetOverlayBounds>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetOverlayOpenResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<PetOverlayBounds>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSessionOptions {
    pub watch: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPayload {
    pub title: Option<String>,
    pub body: Option<String>,
}

fn sanitize_label_fragment(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

fn focus_window(app: &AppHandle, label: &str) -> bool {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return true;
    }
    false
}

/// Configures the system tray icon, menu (Show, New Session, Quit), and left-click reveal.
pub fn setup_system_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Plobi", true, None::<&str>)?;
    let new_item = MenuItem::with_id(app, "new_session", "New Session", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Plobi", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &new_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Plobi")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                focus_window(app, "main");
            }
            "new_session" => {
                let _ = open_new_session_window(app);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_window(tray.app_handle(), "main");
            }
        });

    #[cfg(target_os = "macos")]
    {
        if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!(
            "../../../apps/desktop/assets/trayTemplate@2x.png"
        )) {
            builder = builder.icon_templated(icon);
        } else if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
    }

    builder.build(app)?;
    Ok(())
}

fn open_new_session_window(app: &AppHandle) -> WindowActionResult {
    if focus_window(app, NEW_SESSION_LABEL) {
        return WindowActionResult {
            ok: true,
            error: None,
        };
    }
    let res = WebviewWindowBuilder::new(
        app,
        NEW_SESSION_LABEL,
        WebviewUrl::App("index.html?newSession=1".into()),
    )
    .title("New Session - Plobi")
    .inner_size(760.0, 620.0)
    .min_inner_size(520.0, 420.0)
    .build();

    match res {
        Ok(_) => WindowActionResult {
            ok: true,
            error: None,
        },
        Err(err) => WindowActionResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

// --- Notifications ---

#[tauri::command]
pub fn plobi_notify(app: AppHandle, payload: NotificationPayload) -> HostResult<bool> {
    let title = payload
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Plobi".into());
    let mut builder = app.notification().builder().title(title);
    if let Some(body) = payload.body.filter(|s| !s.trim().is_empty()) {
        builder = builder.body(body);
    }
    builder.show().map(|()| true).map_err(|e| e.to_string())
}

// --- Multi-window commands ---

#[tauri::command]
pub fn plobi_window_open_session(
    app: AppHandle,
    session_id: String,
    opts: Option<OpenSessionOptions>,
) -> WindowActionResult {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return WindowActionResult {
            ok: false,
            error: Some("Invalid sessionId".into()),
        };
    }
    let label = format!("session-{}", sanitize_label_fragment(trimmed));
    if focus_window(&app, &label) {
        return WindowActionResult {
            ok: true,
            error: None,
        };
    }
    let watch = opts.and_then(|o| o.watch).unwrap_or(false);
    let url = if watch {
        format!("index.html?sessionWindow={trimmed}&watch=1")
    } else {
        format!("index.html?sessionWindow={trimmed}")
    };
    let res = WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title("Plobi Session")
        .inner_size(960.0, 720.0)
        .min_inner_size(640.0, 480.0)
        .build();

    match res {
        Ok(_) => WindowActionResult {
            ok: true,
            error: None,
        },
        Err(err) => WindowActionResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

#[tauri::command]
pub fn plobi_window_open_new_session(app: AppHandle) -> WindowActionResult {
    open_new_session_window(&app)
}

// --- Pet overlay commands ---

#[tauri::command]
pub fn plobi_pet_overlay_open(
    app: AppHandle,
    request: Option<PetOverlayOpenRequest>,
) -> PetOverlayOpenResult {
    let bounds = request.and_then(|r| r.bounds).unwrap_or(PetOverlayBounds {
        x: 80.0,
        y: 80.0,
        width: 240.0,
        height: 240.0,
    });

    if let Some(win) = app.get_webview_window(PET_OVERLAY_LABEL) {
        let _ = win.set_position(Position::Logical(LogicalPosition::new(bounds.x, bounds.y)));
        let _ = win.set_size(Size::Logical(LogicalSize::new(bounds.width, bounds.height)));
        let _ = win.show();
        return PetOverlayOpenResult {
            ok: true,
            bounds: Some(bounds),
        };
    }

    let res = WebviewWindowBuilder::new(
        &app,
        PET_OVERLAY_LABEL,
        WebviewUrl::App("index.html?petOverlay=1".into()),
    )
    .title("Plobi Pet")
    .inner_size(bounds.width.max(64.0), bounds.height.max(64.0))
    .position(bounds.x, bounds.y)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .build();

    match res {
        Ok(_) => PetOverlayOpenResult {
            ok: true,
            bounds: Some(bounds),
        },
        Err(_) => PetOverlayOpenResult {
            ok: false,
            bounds: None,
        },
    }
}

#[tauri::command]
pub fn plobi_pet_overlay_close(app: AppHandle) -> WindowActionResult {
    if let Some(win) = app.get_webview_window(PET_OVERLAY_LABEL) {
        let _ = win.close();
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[tauri::command]
pub fn plobi_pet_overlay_set_bounds(app: AppHandle, bounds: PetOverlayBounds) {
    if let Some(win) = app.get_webview_window(PET_OVERLAY_LABEL) {
        let _ = win.set_position(Position::Logical(LogicalPosition::new(bounds.x, bounds.y)));
        let _ = win.set_size(Size::Logical(LogicalSize::new(bounds.width, bounds.height)));
    }
}

#[tauri::command]
pub fn plobi_pet_overlay_set_ignore_mouse(app: AppHandle, ignore: bool) {
    if let Some(win) = app.get_webview_window(PET_OVERLAY_LABEL) {
        let _ = win.set_ignore_cursor_events(ignore);
    }
}

#[tauri::command]
pub fn plobi_pet_overlay_set_focusable(app: AppHandle, focusable: bool) {
    if let Some(win) = app.get_webview_window(PET_OVERLAY_LABEL) {
        let _ = win.set_focusable(focusable);
        if focusable {
            let _ = win.set_focus();
        }
    }
}

#[tauri::command]
pub fn plobi_pet_overlay_push_state(app: AppHandle, payload: Value) {
    let _ = app.emit_to(PET_OVERLAY_LABEL, "plobi:pet-overlay:state", payload);
}

#[tauri::command]
pub fn plobi_pet_overlay_control(app: AppHandle, payload: Value) {
    let _ = app.emit_to("main", "plobi:pet-overlay:control", payload);
}

// --- Native browser window (WKWebView / WebView2 with real OS cookies & Keychain autofill) ---

fn is_http_url(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn unique_download_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }

    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");
    let ext = path.extension().and_then(|e| e.to_str());

    for index in 1..=10_000 {
        let next_name = match ext {
            Some(ext) if !ext.is_empty() => format!("{stem} ({index}).{ext}"),
            _ => format!("{stem} ({index})"),
        };
        let next = dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }

    candidate
}

fn resolve_download_destination(app: &AppHandle, suggested: &Path) -> PathBuf {
    let file_name = suggested
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("download");

    let base_dir = suggested
        .is_absolute()
        .then(|| suggested.parent())
        .flatten()
        .filter(|dir| dir.is_dir())
        .map(Path::to_path_buf)
        .or_else(|| app.path().download_dir().ok())
        .unwrap_or_else(std::env::temp_dir);

    unique_download_path(&base_dir, file_name)
}

#[tauri::command]
pub fn plobi_browser_open_window(
    app: AppHandle,
    url: String,
    title: Option<String>,
) -> WindowActionResult {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return WindowActionResult {
            ok: false,
            error: Some("Only http/https URLs are supported".into()),
        };
    }
    let Ok(parsed) = trimmed.parse::<tauri::Url>() else {
        return WindowActionResult {
            ok: false,
            error: Some("Invalid URL".into()),
        };
    };
    let host_fragment = parsed
        .host_str()
        .map(sanitize_label_fragment)
        .unwrap_or_else(|| "page".into());
    // Hash the full URL so multiple pages on the same domain can open separate native windows
    // while re-opening the exact same URL focuses the existing window.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in parsed.as_str().as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    let label = format!("browser-{host_fragment}-{hash:016x}");
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.navigate(parsed);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return WindowActionResult {
            ok: true,
            error: None,
        };
    }
    let window_title = title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| parsed.host_str().unwrap_or("Plobi Browser").to_string());
    let app_dl = app.clone();
    let res = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(parsed))
        .title(window_title)
        .inner_size(1160.0, 780.0)
        .min_inner_size(520.0, 400.0)
        .on_new_window(|target_url, _features| {
            if is_http_url(&target_url) {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        })
        .on_download(move |_wv, event| {
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    *destination = resolve_download_destination(&app_dl, destination);
                }
                DownloadEvent::Finished { .. } => {}
                _ => {}
            }
            true
        })
        .build();

    match res {
        Ok(_) => WindowActionResult {
            ok: true,
            error: None,
        },
        Err(err) => WindowActionResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

// --- Embedded child WebView for seamless in-panel browser tabs ---

const BROWSER_CHILD_LABEL_PREFIX: &str = "browser-tab-";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserChildBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn child_webview_label(tab_id: &str) -> String {
    format!(
        "{BROWSER_CHILD_LABEL_PREFIX}{}",
        sanitize_label_fragment(tab_id)
    )
}

#[tauri::command]
pub fn plobi_browser_child_sync(
    app: AppHandle,
    tab_id: String,
    url: String,
    bounds: BrowserChildBounds,
    navigate: Option<bool>,
) -> WindowActionResult {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return WindowActionResult {
            ok: false,
            error: Some("Only http/https URLs are supported".into()),
        };
    }
    let Ok(parsed) = trimmed.parse::<tauri::Url>() else {
        return WindowActionResult {
            ok: false,
            error: Some("Invalid URL".into()),
        };
    };
    let Some(main_win) = app.get_window("main") else {
        return WindowActionResult {
            ok: false,
            error: Some("Main window not found".into()),
        };
    };
    let label = child_webview_label(&tab_id);
    let width = bounds.width.max(1.0);
    let height = bounds.height.max(1.0);
    let pos = LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0));
    let size = LogicalSize::new(width, height);

    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.set_position(Position::Logical(pos));
        let _ = wv.set_size(Size::Logical(size));
        if navigate.unwrap_or(false) {
            let _ = wv.navigate(parsed);
        }
        let _ = wv.show();
        return WindowActionResult {
            ok: true,
            error: None,
        };
    }

    let app_new_win = app.clone();
    let tab_id_new_win = tab_id.clone();
    let app_load = app.clone();
    let tab_id_load = tab_id.clone();
    let app_title = app.clone();
    let tab_id_title = tab_id.clone();
    let app_dl = app.clone();
    let tab_id_dl = tab_id;

    let builder = tauri::webview::WebviewBuilder::new(label, WebviewUrl::External(parsed))
        .accept_first_mouse(true)
        .on_new_window(move |target_url, _features| {
            if is_http_url(&target_url) {
                let _ = app_new_win.emit_to(
                    "main",
                    "plobi:browser-child:new-window",
                    json!({
                        "tabId": tab_id_new_win,
                        "url": target_url.as_str(),
                    }),
                );
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_wv, payload| {
            let stage = match payload.event() {
                PageLoadEvent::Started => "started",
                PageLoadEvent::Finished => "finished",
            };
            let _ = app_load.emit_to(
                "main",
                "plobi:browser-child:page-load",
                json!({
                    "tabId": tab_id_load,
                    "url": payload.url().as_str(),
                    "event": stage,
                }),
            );
        })
        .on_document_title_changed(move |_wv, title| {
            let _ = app_title.emit_to(
                "main",
                "plobi:browser-child:title",
                json!({
                    "tabId": tab_id_title,
                    "title": title,
                }),
            );
        })
        .on_download(move |_wv, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    *destination = resolve_download_destination(&app_dl, destination);
                    let _ = app_dl.emit_to(
                        "main",
                        "plobi:browser-child:download",
                        json!({
                            "tabId": tab_id_dl,
                            "url": url.as_str(),
                            "stage": "started",
                            "path": destination.to_string_lossy(),
                        }),
                    );
                }
                DownloadEvent::Finished { url, path, success } => {
                    let _ = app_dl.emit_to(
                        "main",
                        "plobi:browser-child:download",
                        json!({
                            "tabId": tab_id_dl,
                            "url": url.as_str(),
                            "stage": "finished",
                            "path": path.as_ref().map(|p| p.to_string_lossy().to_string()),
                            "success": success,
                        }),
                    );
                }
                _ => {}
            }
            true
        })
        .on_navigation(|target_url| match target_url.scheme() {
            "http" | "https" | "about" | "blob" | "data" => true,
            "mailto" | "tel" => {
                let _ = open::that_detached(target_url.as_str());
                false
            }
            _ => false,
        });

    match main_win.add_child(builder, pos, size) {
        Ok(_) => WindowActionResult {
            ok: true,
            error: None,
        },
        Err(err) => WindowActionResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

#[tauri::command]
pub fn plobi_browser_child_reload(app: AppHandle, tab_id: String) -> WindowActionResult {
    let label = child_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        if let Err(err) = wv.reload() {
            return WindowActionResult {
                ok: false,
                error: Some(err.to_string()),
            };
        }
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[tauri::command]
pub fn plobi_browser_child_eval_nav(
    app: AppHandle,
    tab_id: String,
    action: String,
) -> WindowActionResult {
    let script = match action.as_str() {
        "back" => "window.history.back()",
        "forward" => "window.history.forward()",
        _ => {
            return WindowActionResult {
                ok: false,
                error: Some(format!("Unsupported navigation action: {action}")),
            };
        }
    };
    let label = child_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        if let Err(err) = wv.eval(script) {
            return WindowActionResult {
                ok: false,
                error: Some(err.to_string()),
            };
        }
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[tauri::command]
pub fn plobi_browser_child_hide_all(app: AppHandle) -> WindowActionResult {
    for (label, wv) in app.webviews() {
        if label.starts_with(BROWSER_CHILD_LABEL_PREFIX) {
            let _ = wv.hide();
        }
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[tauri::command]
pub fn plobi_browser_child_hide(app: AppHandle, tab_id: String) -> WindowActionResult {
    let label = child_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.hide();
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[tauri::command]
pub fn plobi_browser_child_close(app: AppHandle, tab_id: String) -> WindowActionResult {
    let label = child_webview_label(&tab_id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.close();
    }
    WindowActionResult {
        ok: true,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("plobi-shell-window-cmds-{name}-{nonce}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn child_webview_label_sanitizes_tab_id() {
        assert_eq!(child_webview_label("btab-1"), "browser-tab-btab-1");
        assert!(child_webview_label("a/b c").starts_with(BROWSER_CHILD_LABEL_PREFIX));
    }

    #[test]
    fn is_http_url_only_allows_http_and_https() {
        assert!(is_http_url(&"https://mubu.com/apps".parse().unwrap()));
        assert!(is_http_url(&"http://localhost:5173".parse().unwrap()));
        assert!(!is_http_url(&"javascript:alert(1)".parse().unwrap()));
        assert!(!is_http_url(&"file:///etc/passwd".parse().unwrap()));
        assert!(!is_http_url(&"mailto:a@b.com".parse().unwrap()));
    }

    #[test]
    fn unique_download_path_deduplicates_with_and_without_extension() {
        let dir = make_temp_dir("download");
        let first = unique_download_path(&dir, "mubu.dmg");
        assert_eq!(first, dir.join("mubu.dmg"));
        fs::write(&first, b"a").unwrap();

        let second = unique_download_path(&dir, "mubu.dmg");
        assert_eq!(second, dir.join("mubu (1).dmg"));
        fs::write(&second, b"b").unwrap();

        let third = unique_download_path(&dir, "mubu.dmg");
        assert_eq!(third, dir.join("mubu (2).dmg"));

        let no_ext_first = unique_download_path(&dir, "README");
        assert_eq!(no_ext_first, dir.join("README"));
        fs::write(&no_ext_first, b"c").unwrap();
        let no_ext_second = unique_download_path(&dir, "README");
        assert_eq!(no_ext_second, dir.join("README (1)"));

        let _ = fs::remove_dir_all(&dir);
    }
}
