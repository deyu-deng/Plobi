use plobi_core::get_plobi_home;
use plobi_fs::workspace::save_composer_image;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

use crate::ShellState;

const LINK_TITLE_MAX_BYTES: usize = 256 * 1024;
const LINK_TITLE_TIMEOUT_SECS: u64 = 5;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWithResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceApplication {
    pub group: &'static str,
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileApplication {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub id: String,
    pub is_default: bool,
    pub name: String,
    pub path: String,
}

// --- Pure-Rust lossless PNG encoder (stored DEFLATE, zero extra crates) ---

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65_521;
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(payload);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "clipboard image dimensions overflow".to_string())?;
    if rgba.len() < expected {
        return Err("clipboard image buffer shorter than expected".to_string());
    }

    let row_bytes = (width as usize) * 4;
    let mut raw = Vec::with_capacity((row_bytes + 1) * (height as usize));
    for y in 0..(height as usize) {
        raw.push(0); // filter type 0 (None)
        let start = y * row_bytes;
        raw.extend_from_slice(&rgba[start..start + row_bytes]);
    }

    let mut zlib = Vec::with_capacity(raw.len() + 64);
    zlib.push(0x78); // CMF: deflate, 32K window
    zlib.push(0x01); // FLG: no preset dict, fastest
    let max_block = 65_535usize;
    let mut offset = 0usize;
    while offset < raw.len() {
        let end = (offset + max_block).min(raw.len());
        let is_last = end == raw.len();
        let len = (end - offset) as u16;
        zlib.push(if is_last { 0x01 } else { 0x00 });
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw[offset..end]);
        offset = end;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut out = Vec::with_capacity(zlib.len() + 64);
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]); // PNG signature
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace
    png_chunk(&mut out, b"IHDR", &ihdr);
    png_chunk(&mut out, b"IDAT", &zlib);
    png_chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

#[tauri::command]
pub fn plobi_save_clipboard_image(app: AppHandle) -> String {
    let mut clipboard = match arboard::Clipboard::new() {
        Ok(cb) => cb,
        Err(_) => return String::new(),
    };
    let image = match clipboard.get_image() {
        Ok(img) => img,
        Err(_) => return String::new(),
    };
    let png = match encode_rgba_png(image.width as u32, image.height as u32, &image.bytes) {
        Ok(bytes) => bytes,
        Err(_) => return String::new(),
    };
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| get_plobi_home());
    save_composer_image(&data_dir, &png, Some("png")).unwrap_or_default()
}

// --- Link title fetch ---

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch == '&' {
            if let Some(rel_end) = input[i + 1..].find(';') {
                if rel_end <= 12 {
                    let entity = &input[i + 1..i + 1 + rel_end];
                    let decoded = match entity {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" | "#39" => Some('\''),
                        "nbsp" => Some(' '),
                        s if s.starts_with("#x") || s.starts_with("#X") => {
                            u32::from_str_radix(&s[2..], 16)
                                .ok()
                                .and_then(char::from_u32)
                        }
                        s if s.starts_with('#') => {
                            s[1..].parse::<u32>().ok().and_then(char::from_u32)
                        }
                        _ => None,
                    };
                    if let Some(c) = decoded {
                        out.push(c);
                        while let Some(&(idx, _)) = chars.peek() {
                            if idx <= i + 1 + rel_end {
                                chars.next();
                            } else {
                                break;
                            }
                        }
                        continue;
                    }
                }
            }
        }
        out.push(ch);
    }
    out
}

fn extract_html_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start_tag) = lower.find("<title") else {
        return String::new();
    };
    let Some(open_end_rel) = lower[start_tag..].find('>') else {
        return String::new();
    };
    let content_start = start_tag + open_end_rel + 1;
    let Some(close_rel) = lower[content_start..].find("</title") else {
        return String::new();
    };
    let raw = &html[content_start..content_start + close_rel];
    let decoded = decode_html_entities(raw);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[tauri::command]
pub async fn plobi_fetch_link_title(
    state: State<'_, ShellState>,
    url: String,
) -> Result<String, ()> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Ok(String::new());
    }
    let mut resp = match state
        .http
        .get(trimmed)
        .timeout(Duration::from_secs(LINK_TITLE_TIMEOUT_SECS))
        .header("User-Agent", "PlobiDesktop/0.4")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Ok(String::new()),
    };
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.is_empty()
        && !content_type.contains("text/html")
        && !content_type.contains("application/xhtml")
    {
        return Ok(String::new());
    }
    let mut buf: Vec<u8> = Vec::new();
    // Stream the body and stop at the cap; buffering the whole response first would
    // let a huge or hostile page exhaust desktop memory before truncation.
    while buf.len() < LINK_TITLE_MAX_BYTES {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = LINK_TITLE_MAX_BYTES - buf.len();
                buf.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    let html = String::from_utf8_lossy(&buf);
    Ok(extract_html_title(&html))
}

// --- External applications (macOS-first, safe cross-platform fallback) ---

fn app_bundle_exists(path: &str) -> bool {
    Path::new(path).exists()
}

fn known_apps() -> Vec<(&'static str, &'static str, &'static str, &'static str)> {
    #[cfg(target_os = "macos")]
    {
        vec![
            (
                "editor",
                "vscode",
                "Visual Studio Code",
                "/Applications/Visual Studio Code.app",
            ),
            ("editor", "cursor", "Cursor", "/Applications/Cursor.app"),
            ("editor", "zed", "Zed", "/Applications/Zed.app"),
            (
                "editor",
                "windsurf",
                "Windsurf",
                "/Applications/Windsurf.app",
            ),
            (
                "terminal",
                "terminal",
                "Terminal",
                "/System/Applications/Utilities/Terminal.app",
            ),
            ("terminal", "iterm", "iTerm", "/Applications/iTerm.app"),
            (
                "terminal",
                "ghostty",
                "Ghostty",
                "/Applications/Ghostty.app",
            ),
            ("terminal", "warp", "Warp", "/Applications/Warp.app"),
            (
                "location",
                "finder",
                "Finder",
                "/System/Library/CoreServices/Finder.app",
            ),
        ]
    }
    #[cfg(target_os = "windows")]
    {
        vec![
            ("editor", "vscode", "Visual Studio Code", "code"),
            ("editor", "cursor", "Cursor", "cursor"),
            ("terminal", "terminal", "Windows Terminal", "wt"),
            ("terminal", "powershell", "PowerShell", "powershell"),
            ("location", "explorer", "Explorer", "explorer"),
        ]
    }
    #[cfg(target_os = "linux")]
    {
        vec![
            ("editor", "vscode", "Visual Studio Code", "code"),
            ("editor", "cursor", "Cursor", "cursor"),
            ("editor", "zed", "Zed", "zed"),
            ("terminal", "terminal", "Terminal", "x-terminal-emulator"),
            ("location", "files", "Files", "xdg-open"),
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Vec::new()
    }
}

fn app_available(app_path: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        app_bundle_exists(app_path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        if Path::new(app_path).is_absolute() {
            return app_bundle_exists(app_path);
        }
        std::env::var_os("PATH").is_some_and(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                dir.join(app_path).is_file()
                    || (cfg!(target_os = "windows")
                        && dir.join(format!("{app_path}.exe")).is_file())
                    || (cfg!(target_os = "windows")
                        && dir.join(format!("{app_path}.cmd")).is_file())
            })
        })
    }
}

#[tauri::command]
pub fn plobi_list_workspace_applications() -> Vec<WorkspaceApplication> {
    known_apps()
        .into_iter()
        .filter(|(_, _, _, path)| app_available(path))
        .map(|(group, id, name, _)| WorkspaceApplication {
            group,
            id: id.to_string(),
            name: name.to_string(),
        })
        .collect()
}

#[tauri::command]
pub fn plobi_open_workspace_with_application(root: String, app_id: String) -> OpenWithResult {
    let target = PathBuf::from(root.trim());
    if !target.exists() {
        return OpenWithResult {
            ok: false,
            error: Some("workspace path does not exist".to_string()),
        };
    }
    let Some((_, _, _, app_path)) = known_apps().into_iter().find(|(_, id, _, _)| *id == app_id)
    else {
        return OpenWithResult {
            ok: false,
            error: Some(format!("unknown application id: {app_id}")),
        };
    };
    if !app_available(app_path) {
        return OpenWithResult {
            ok: false,
            error: Some("application not installed".to_string()),
        };
    }
    #[cfg(target_os = "macos")]
    let status = if app_id == "finder" {
        Command::new("open").arg(&target).status()
    } else {
        Command::new("open")
            .arg("-a")
            .arg(app_path)
            .arg(&target)
            .status()
    };
    #[cfg(not(target_os = "macos"))]
    let status = if app_id == "explorer" || app_id == "files" {
        return match open::that(&target) {
            Ok(()) => OpenWithResult {
                ok: true,
                error: None,
            },
            Err(err) => OpenWithResult {
                ok: false,
                error: Some(err.to_string()),
            },
        };
    } else {
        Command::new(app_path).arg(&target).status()
    };
    match status {
        Ok(s) if s.success() => OpenWithResult {
            ok: true,
            error: None,
        },
        Ok(s) => OpenWithResult {
            ok: false,
            error: Some(format!("open exited with {s}")),
        },
        Err(err) => OpenWithResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

#[cfg(target_os = "macos")]
fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(target_os = "macos")]
fn extract_macos_app_icon_data_url(app_path: &str) -> Option<String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(app_path) {
            return hit.clone();
        }
    }

    let plist_path = Path::new(app_path).join("Contents/Info.plist");
    let output = Command::new("/usr/bin/defaults")
        .arg("read")
        .arg(&plist_path)
        .arg("CFBundleIconFile")
        .output()
        .ok();
    let icon_file = output
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let resources = Path::new(app_path).join("Contents/Resources");
    let mut icns_path: Option<PathBuf> = None;
    if let Some(name) = icon_file {
        let candidate = if name.ends_with(".icns") {
            resources.join(&name)
        } else {
            resources.join(format!("{name}.icns"))
        };
        if candidate.is_file() {
            icns_path = Some(candidate);
        }
    }
    if icns_path.is_none() {
        if let Ok(entries) = std::fs::read_dir(&resources) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("icns"))
                {
                    icns_path = Some(path);
                    break;
                }
            }
        }
    }

    let result = icns_path.and_then(|icns| {
        let tmp_name = format!(
            "plobi_app_icon_{}_{}.png",
            std::process::id(),
            crc32(app_path.as_bytes())
        );
        let tmp_path = std::env::temp_dir().join(tmp_name);
        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-z", "32", "32"])
            .arg(&icns)
            .arg("--out")
            .arg(&tmp_path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .ok()?;
        if !status.success() {
            let _ = std::fs::remove_file(&tmp_path);
            return None;
        }
        let bytes = std::fs::read(&tmp_path).ok()?;
        let _ = std::fs::remove_file(&tmp_path);
        let encoded = encode_base64(&bytes);
        Some(format!("data:image/png;base64,{encoded}"))
    });

    if let Ok(mut guard) = cache.lock() {
        guard.insert(app_path.to_string(), result.clone());
    }
    result
}

#[tauri::command]
pub fn plobi_list_file_applications(file_path: String) -> Vec<FileApplication> {
    if file_path.trim().is_empty() {
        return Vec::new();
    }
    let ext = Path::new(file_path.trim())
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    #[cfg(target_os = "macos")]
    let raw_candidates: Vec<(&str, &str, String)> = {
        let home = std::env::var("HOME").unwrap_or_default();
        let mut list: Vec<(&str, &str, String)> = Vec::new();
        let push = |out: &mut Vec<(&str, &str, String)>,
                    id: &'static str,
                    name: &'static str,
                    p: String| {
            out.push((id, name, p));
        };
        let is_office_doc = matches!(ext.as_str(), "doc" | "docx" | "rtf");
        let is_office_sheet = matches!(ext.as_str(), "xls" | "xlsx" | "csv");
        let is_office_slide = matches!(ext.as_str(), "ppt" | "pptx");
        let is_pdf = ext == "pdf";

        if is_office_slide {
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/wpsoffice.app".to_string(),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/WPS Office.app".to_string(),
            );
            push(
                &mut list,
                "powerpoint",
                "Microsoft PowerPoint",
                "/Applications/Microsoft PowerPoint.app".to_string(),
            );
            push(
                &mut list,
                "keynote",
                "Keynote",
                "/Applications/Keynote.app".to_string(),
            );
            push(
                &mut list,
                "libreoffice",
                "LibreOffice",
                "/Applications/LibreOffice.app".to_string(),
            );
        } else if is_office_doc {
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/wpsoffice.app".to_string(),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/WPS Office.app".to_string(),
            );
            push(
                &mut list,
                "word",
                "Microsoft Word",
                "/Applications/Microsoft Word.app".to_string(),
            );
            push(
                &mut list,
                "pages",
                "Pages",
                "/Applications/Pages.app".to_string(),
            );
            push(
                &mut list,
                "libreoffice",
                "LibreOffice",
                "/Applications/LibreOffice.app".to_string(),
            );
        } else if is_office_sheet {
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/wpsoffice.app".to_string(),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/WPS Office.app".to_string(),
            );
            push(
                &mut list,
                "excel",
                "Microsoft Excel",
                "/Applications/Microsoft Excel.app".to_string(),
            );
            push(
                &mut list,
                "numbers",
                "Numbers",
                "/Applications/Numbers.app".to_string(),
            );
            push(
                &mut list,
                "libreoffice",
                "LibreOffice",
                "/Applications/LibreOffice.app".to_string(),
            );
        } else if is_pdf {
            push(
                &mut list,
                "preview",
                "Preview",
                "/System/Applications/Preview.app".to_string(),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/wpsoffice.app".to_string(),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                "/Applications/WPS Office.app".to_string(),
            );
            push(
                &mut list,
                "acrobat",
                "Adobe Acrobat",
                "/Applications/Adobe Acrobat DC/Adobe Acrobat.app".to_string(),
            );
            push(
                &mut list,
                "acrobat-reader",
                "Adobe Acrobat Reader",
                "/Applications/Adobe Acrobat Reader.app".to_string(),
            );
        }

        // General candidates appended so every installed app is reachable without duplicates.
        push(
            &mut list,
            "wps",
            "WPS Office",
            "/Applications/wpsoffice.app".to_string(),
        );
        push(
            &mut list,
            "wps",
            "WPS Office",
            "/Applications/WPS Office.app".to_string(),
        );
        if !home.is_empty() {
            push(
                &mut list,
                "wps",
                "WPS Office",
                format!("{home}/Applications/wpsoffice.app"),
            );
            push(
                &mut list,
                "wps",
                "WPS Office",
                format!("{home}/Applications/WPS Office.app"),
            );
        }
        push(
            &mut list,
            "word",
            "Microsoft Word",
            "/Applications/Microsoft Word.app".to_string(),
        );
        push(
            &mut list,
            "excel",
            "Microsoft Excel",
            "/Applications/Microsoft Excel.app".to_string(),
        );
        push(
            &mut list,
            "powerpoint",
            "Microsoft PowerPoint",
            "/Applications/Microsoft PowerPoint.app".to_string(),
        );
        push(
            &mut list,
            "libreoffice",
            "LibreOffice",
            "/Applications/LibreOffice.app".to_string(),
        );
        push(
            &mut list,
            "keynote",
            "Keynote",
            "/Applications/Keynote.app".to_string(),
        );
        push(
            &mut list,
            "pages",
            "Pages",
            "/Applications/Pages.app".to_string(),
        );
        push(
            &mut list,
            "numbers",
            "Numbers",
            "/Applications/Numbers.app".to_string(),
        );
        push(
            &mut list,
            "preview",
            "Preview",
            "/System/Applications/Preview.app".to_string(),
        );
        push(
            &mut list,
            "textedit",
            "TextEdit",
            "/System/Applications/TextEdit.app".to_string(),
        );
        push(
            &mut list,
            "vscode",
            "Visual Studio Code",
            "/Applications/Visual Studio Code.app".to_string(),
        );
        push(
            &mut list,
            "cursor",
            "Cursor",
            "/Applications/Cursor.app".to_string(),
        );
        push(&mut list, "zed", "Zed", "/Applications/Zed.app".to_string());
        list
    };
    #[cfg(not(target_os = "macos"))]
    let raw_candidates: Vec<(&str, &str, String)> = {
        let _ = ext;
        vec![
            ("vscode", "Visual Studio Code", "code".to_string()),
            ("cursor", "Cursor", "cursor".to_string()),
            ("zed", "Zed", "zed".to_string()),
        ]
    };

    let mut seen = std::collections::HashSet::new();
    let mut apps = Vec::new();
    for (id, name, path) in raw_candidates {
        if !app_available(&path) || !seen.insert(id) {
            continue;
        }
        #[cfg(target_os = "macos")]
        let icon = extract_macos_app_icon_data_url(&path);
        #[cfg(not(target_os = "macos"))]
        let icon = None;
        apps.push(FileApplication {
            icon,
            id: id.to_string(),
            is_default: apps.is_empty(),
            name: name.to_string(),
            path,
        });
    }
    apps
}

#[tauri::command]
pub fn plobi_open_file_with_application(
    file_path: String,
    app_path: Option<String>,
) -> OpenWithResult {
    let target = PathBuf::from(file_path.trim());
    if !target.exists() {
        return OpenWithResult {
            ok: false,
            error: Some("file path does not exist".to_string()),
        };
    }
    let status = match app_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(app) if app_available(app) => {
            #[cfg(target_os = "macos")]
            {
                Command::new("open")
                    .arg("-a")
                    .arg(app)
                    .arg(&target)
                    .status()
            }
            #[cfg(not(target_os = "macos"))]
            {
                Command::new(app).arg(&target).status()
            }
        }
        Some(_) => {
            return OpenWithResult {
                ok: false,
                error: Some("application not found".to_string()),
            };
        }
        None => {
            return match open::that(&target) {
                Ok(()) => OpenWithResult {
                    ok: true,
                    error: None,
                },
                Err(err) => OpenWithResult {
                    ok: false,
                    error: Some(err.to_string()),
                },
            };
        }
    };
    match status {
        Ok(s) if s.success() => OpenWithResult {
            ok: true,
            error: None,
        },
        Ok(s) => OpenWithResult {
            ok: false,
            error: Some(format!("open exited with {s}")),
        },
        Err(err) => OpenWithResult {
            ok: false,
            error: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_decodes_html_title() {
        let html = "<!doctype html><html><head><TITLE>Hello &amp; World &#8212; Plobi</title></head></html>";
        assert_eq!(extract_html_title(html), "Hello & World — Plobi");
    }

    #[test]
    fn encodes_valid_png_signature_and_chunks() {
        let rgba = [255u8, 0, 0, 255, 0, 255, 0, 255];
        let png = encode_rgba_png(2, 1, &rgba).expect("png encode");
        assert_eq!(&png[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
    }
}
