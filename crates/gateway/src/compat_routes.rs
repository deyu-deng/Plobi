use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::routes::GatewayState;
use crate::settings_routes::{
    deep_merge_json, load_structured_config, plobi_home_for_state, save_structured_config,
};
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct MemoryProviderConfigPayload {
    values: Value,
}

#[derive(Deserialize)]
struct MemoryForgetPayload {
    scope: String,
    index: usize,
}

#[derive(Deserialize)]
struct DiarySavePayload {
    text: String,
}

#[derive(Deserialize)]
struct DiaryCapturePayload {
    line: String,
}

#[derive(Deserialize)]
struct FsWriteTextPayload {
    path: String,
    content: String,
}

fn is_safe_provider_name(raw: &str) -> bool {
    !raw.is_empty() && !raw.contains("..") && raw.len() <= 64
}

fn is_valid_diary_date(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
}

fn diary_root(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("diary")
}

fn diary_file_path(state: &GatewayState, date: &str) -> PathBuf {
    diary_root(state).join(format!("{date}.md"))
}

fn file_mtime_iso(path: &Path) -> String {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default()
}

fn today_date_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

fn memory_scope_path(state: &GatewayState, scope: &str) -> Option<(PathBuf, &'static str, usize)> {
    let home = plobi_home_for_state(state);
    let mem_dir = home.join("memories");
    match scope {
        "global" => Some((mem_dir.join("GLOBAL.md"), "全局记忆", 4000)),
        "user" => Some((mem_dir.join("USER.md"), "用户画像", 4000)),
        "memory" => Some((mem_dir.join("MEMORY.md"), "记忆", 8000)),
        "status" => Some((mem_dir.join("STATUS.md"), "各首席近况摘要", 4000)),
        _ => None,
    }
}

fn split_memory_entries(content: &str) -> Vec<String> {
    content
        .split("\n---\n")
        .flat_map(|block| {
            let trimmed = block.trim();
            if trimmed.is_empty() {
                Vec::new()
            } else {
                vec![trimmed.to_string()]
            }
        })
        .collect()
}

fn build_memory_ledgers_payload(state: &GatewayState) -> Value {
    let mut scopes = Vec::new();
    for (key, label, limit) in [
        ("global", "全局记忆", 4000usize),
        ("user", "用户画像", 4000usize),
        ("memory", "记忆", 8000usize),
        ("status", "各首席近况摘要", 4000usize),
    ] {
        let Some((path, _, _)) = memory_scope_path(state, key) else {
            continue;
        };
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let present = path.is_file();
        let entries: Vec<Value> = split_memory_entries(&content)
            .into_iter()
            .enumerate()
            .map(|(idx, text)| json!({ "index": idx, "text": text }))
            .collect();
        let mut obj = json!({
            "key": key,
            "label": label,
            "present": present,
            "chars": content.chars().count(),
            "limit": limit,
            "entries": entries,
        });
        if key == "global" || key == "memory" {
            obj["streak"] = json!(0);
            obj["threshold"] = json!(8);
        }
        scopes.push(obj);
    }
    json!({
        "agent": "l1",
        "scopes": scopes,
    })
}

fn extract_memory_provider_segment(path: &str, suffix: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/memory/providers/", suffix)?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_action_status_name(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/actions/", "/status")?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_oauth_session_id(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/providers/oauth/sessions/", "")?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn find_egress_driver_binary(state: &GatewayState) -> Option<PathBuf> {
    if !crate::plugin_routes::is_plugin_enabled(state, "egress-driver") {
        return None;
    }
    for entry in crate::plugin_routes::discover_for_state(state) {
        if entry.manifest.name == "egress-driver" || entry.dir_name == "egress-driver" {
            let bundled = entry.dir_path.join("bin").join("egress-driver");
            if bundled.is_file() {
                return Some(bundled);
            }
        }
    }
    None
}

fn run_egress_driver_json(bin: &Path, args: &[&str]) -> Result<Value, String> {
    let out = std::process::Command::new(bin)
        .args(args)
        .output()
        .map_err(|e| format!("无法启动 egress-driver：{e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if let Ok(val) = serde_json::from_str::<Value>(stdout.trim()) {
        return Ok(val);
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if !stderr.is_empty() {
        stderr
    } else {
        stdout.trim().to_string()
    })
}

fn sys_platform_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

fn probe_computer_use_status(state: &GatewayState) -> Value {
    let platform = sys_platform_name();
    let platform_supported = matches!(platform, "darwin" | "win32" | "linux");
    let plugin_name = crate::offload_resume::active_cua_plugin_name();
    let plugin_enabled = crate::offload_resume::is_cua_plugin_enabled(state);
    let bin = crate::offload_resume::find_cua_driver_binary(state);
    let can_grant = platform == "darwin";

    let Some(driver_path) = bin else {
        return json!({
            "platform": platform,
            "platform_supported": platform_supported,
            "plugin": plugin_name,
            "plugin_enabled": plugin_enabled,
            "installed": false,
            "available": false,
            "granted": false,
            "version": Value::Null,
            "ready": Value::Null,
            "can_grant": can_grant,
            "checks": [],
            "accessibility": Value::Null,
            "screen_recording": Value::Null,
            "screen_recording_capturable": Value::Null,
            "source": Value::Null,
            "error": format!("未找到可执行驱动 {plugin_name}"),
        });
    };

    match std::process::Command::new(&driver_path).arg("doctor").output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let parsed = serde_json::from_str::<Value>(stdout.trim()).ok();
            let version = parsed
                .as_ref()
                .and_then(|v| v.get("driver"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let ax_ok = parsed
                .as_ref()
                .and_then(|v| v.get("accessibility_ok"))
                .and_then(Value::as_bool);
            let ax_err = parsed
                .as_ref()
                .and_then(|v| v.get("accessibility_error"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let native_supported = parsed
                .as_ref()
                .and_then(|v| v.get("native_supported"))
                .and_then(Value::as_bool);
            let cdp_supported = parsed
                .as_ref()
                .and_then(|v| v.get("cdp_supported"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let backends = parsed
                .as_ref()
                .and_then(|v| v.get("available_backends"))
                .cloned()
                .unwrap_or_else(|| json!([]));

            let ready = if platform == "darwin" {
                ax_ok
            } else {
                Some(native_supported.unwrap_or(false) || cdp_supported)
            };
            let mut checks: Vec<Value> = vec![json!({
                "label": "driver",
                "status": if out.status.success() { "ok" } else { "error" },
                "message": driver_path.to_string_lossy(),
            })];
            if let Some(ok) = ax_ok {
                checks.push(json!({
                    "label": "accessibility",
                    "status": if ok { "ok" } else { "warn" },
                    "message": if ok { "已授予辅助功能权限" } else { ax_err },
                }));
            }
            if cdp_supported {
                checks.push(json!({
                    "label": "cdp",
                    "status": "ok",
                    "message": "CDP localhost WebSocket 可用",
                }));
            }
            let err_val = if out.status.success() {
                Value::Null
            } else {
                json!(String::from_utf8_lossy(&out.stderr).trim().to_string())
            };

            json!({
                "platform": platform,
                "platform_supported": platform_supported,
                "plugin": plugin_name,
                "plugin_enabled": plugin_enabled,
                "installed": true,
                "available": plugin_enabled && ready.unwrap_or(false),
                "granted": ax_ok.unwrap_or(false),
                "version": version,
                "ready": ready,
                "can_grant": can_grant,
                "available_backends": backends,
                "checks": checks,
                "accessibility": ax_ok,
                "screen_recording": Value::Null,
                "screen_recording_capturable": Value::Null,
                "source": { "executable": driver_path.to_string_lossy() },
                "error": err_val,
            })
        }
        Err(err) => json!({
            "platform": platform,
            "platform_supported": platform_supported,
            "plugin": plugin_name,
            "plugin_enabled": plugin_enabled,
            "installed": true,
            "available": false,
            "granted": false,
            "version": Value::Null,
            "ready": false,
            "can_grant": can_grant,
            "checks": [],
            "accessibility": Value::Null,
            "screen_recording": Value::Null,
            "screen_recording_capturable": Value::Null,
            "source": { "executable": driver_path.to_string_lossy() },
            "error": format!("执行 doctor 失败：{err}"),
        }),
    }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 0x3f) as usize] as char } else { '=' });
    }
    out
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let raw = match input.find(',') {
        Some(idx) if input[..idx].contains("base64") => &input[idx + 1..],
        _ => input,
    };
    let filtered: Vec<u8> = raw.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if filtered.is_empty() {
        return Err("base64 audio data is empty".to_string());
    }
    let val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("invalid base64 character: {b}")),
        }
    };
    let mut out = Vec::with_capacity(filtered.len() / 4 * 3);
    for chunk in filtered.chunks(4) {
        if chunk.len() < 2 {
            return Err("truncated base64 input".to_string());
        }
        let b0 = val(chunk[0])?;
        let b1 = val(chunk[1])?;
        out.push((b0 << 2) | (b1 >> 4));
        if chunk.len() > 2 && chunk[2] != b'=' {
            let b2 = val(chunk[2])?;
            out.push((b1 << 4) | (b2 >> 2));
            if chunk.len() > 3 && chunk[3] != b'=' {
                let b3 = val(chunk[3])?;
                out.push((b2 << 6) | b3);
            }
        }
    }
    Ok(out)
}

fn find_executable_on_path(candidates: &[&'static str]) -> Option<(PathBuf, &'static str)> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for &name in candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some((candidate, name));
            }
            #[cfg(windows)]
            {
                let exe = dir.join(format!("{name}.exe"));
                if exe.is_file() {
                    return Some((exe, name));
                }
            }
        }
    }
    None
}

fn transcribe_audio_local(
    audio_path: &Path,
    language: Option<&str>,
    model: Option<&str>,
) -> Result<(String, &'static str), String> {
    let bin = std::env::var("WHISPER_CLI")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .map(|p| (p, "whisper-cli"))
        .or_else(|| find_executable_on_path(&["whisper-cli", "whisper", "whisper.cpp"]));

    let Some((exe, provider)) = bin else {
        return Err(
            "No local speech-to-text engine found (install whisper-cli or configure a speech plugin)."
                .to_string(),
        );
    };

    let mut cmd = std::process::Command::new(&exe);
    if provider == "whisper" {
        let out_dir = std::env::temp_dir().join(format!(
            "plobi-stt-out-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::create_dir_all(&out_dir);
        cmd.arg(audio_path)
            .args(["--output_format", "txt", "--output_dir"])
            .arg(&out_dir);
        if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
            cmd.args(["--language", lang]);
        }
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            cmd.args(["--model", m]);
        }
        let out = cmd
            .output()
            .map_err(|e| format!("failed to run {provider}: {e}"))?;
        let stem = audio_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("audio");
        let txt_path = out_dir.join(format!("{stem}.txt"));
        let text = std::fs::read_to_string(&txt_path)
            .unwrap_or_else(|_| String::from_utf8_lossy(&out.stdout).to_string())
            .trim()
            .to_string();
        let _ = std::fs::remove_dir_all(&out_dir);
        if !out.status.success() && text.is_empty() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                format!("{provider} exited with status {}", out.status)
            } else {
                stderr
            });
        }
        return Ok((text, provider));
    }

    // whisper.cpp / whisper-cli interface
    if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.args(["-m", m]);
    }
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.args(["-l", lang]);
    }
    cmd.arg("-nt").arg("-f").arg(audio_path);
    let out = cmd
        .output()
        .map_err(|e| format!("failed to run {provider}: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("{provider} exited with status {}", out.status)
        } else {
            stderr
        });
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok((text, provider))
}

fn synthesize_speech_local(text: &str) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("text must not be empty".to_string());
    }
    let tmp_wav = std::env::temp_dir().join(format!(
        "plobi-tts-{}-{}.wav",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/say")
            .args([
                "-o",
                &tmp_wav.to_string_lossy(),
                "--data-format=LEI16@16000",
                trimmed,
            ])
            .status()
            .map_err(|e| format!("failed to run /usr/bin/say: {e}"))?;
        if !status.success() {
            let _ = std::fs::remove_file(&tmp_wav);
            return Err("macOS say command failed".to_string());
        }
        let bytes = std::fs::read(&tmp_wav).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp_wav);
        return Ok((bytes, "audio/wav", "macos-say"));
    }

    #[cfg(target_os = "linux")]
    {
        for bin in ["espeak-ng", "espeak"] {
            if let Ok(status) = std::process::Command::new(bin)
                .args(["-w", &tmp_wav.to_string_lossy(), trimmed])
                .status()
            {
                if status.success() && tmp_wav.is_file() {
                    let bytes = std::fs::read(&tmp_wav).map_err(|e| e.to_string())?;
                    let _ = std::fs::remove_file(&tmp_wav);
                    return Ok((bytes, "audio/wav", bin));
                }
            }
        }
        let _ = std::fs::remove_file(&tmp_wav);
        return Err("No local TTS engine found (install espeak-ng or espeak).".to_string());
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = tmp_wav;
        Err("Local speech synthesis is not yet enabled on this platform.".to_string())
    }
}

/// Handles remaining compatibility, diary, memory ledger, remote fs/git, and probe routes.
pub fn dispatch_compat_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        // --- Surface Diary (real local Markdown storage) ---
        (&Method::GET, "/api/surface/diary") => {
            let root = diary_root(state);
            let mut entries = Vec::new();
            if let Ok(rd) = std::fs::read_dir(&root) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("md") {
                        continue;
                    }
                    let stem = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_string();
                    if !is_valid_diary_date(&stem) {
                        continue;
                    }
                    let chars = std::fs::read_to_string(&p)
                        .map(|s| s.chars().count())
                        .unwrap_or(0);
                    entries.push(json!({
                        "date": stem,
                        "weekday": "",
                        "filename": format!("{stem}.md"),
                        "chars": chars,
                        "updated": file_mtime_iso(&p),
                    }));
                }
            }
            entries.sort_by(|a, b| {
                b["date"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(a["date"].as_str().unwrap_or(""))
            });
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "root": root.to_string_lossy(),
                        "entries": entries,
                        "today": today_date_iso(),
                    }
                }),
            ))
        }
        (&Method::GET, p) if p.starts_with("/api/surface/diary/") => {
            let date = extract_single_segment(p, "/api/surface/diary/", "")?;
            if !is_valid_diary_date(&date) {
                return Some(bad_request("invalid diary date"));
            }
            let fp = diary_file_path(state, &date);
            let exists = fp.is_file();
            let text = if exists {
                std::fs::read_to_string(&fp).unwrap_or_default()
            } else {
                String::new()
            };
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "date": date,
                        "weekday": "",
                        "filename": format!("{date}.md"),
                        "exists": exists,
                        "text": text,
                        "updated": if exists { file_mtime_iso(&fp) } else { String::new() },
                    }
                }),
            ))
        }
        (&Method::PUT, p) if p.starts_with("/api/surface/diary/") => {
            let date = extract_single_segment(p, "/api/surface/diary/", "")?;
            if !is_valid_diary_date(&date) {
                return Some(bad_request("invalid diary date"));
            }
            let payload: DiarySavePayload = match parse_json(body, "diary save") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let fp = diary_file_path(state, &date);
            if let Some(parent) = fp.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(err) = std::fs::write(&fp, &payload.text) {
                return Some(internal_error(err.to_string()));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "date": date,
                        "weekday": "",
                        "filename": format!("{date}.md"),
                        "fsPath": fp.to_string_lossy(),
                        "bytes": payload.text.len(),
                        "merged": 0,
                        "committed": false,
                        "commit": "",
                        "detail": "saved",
                    }
                }),
            ))
        }
        (&Method::POST, p) if p.starts_with("/api/surface/diary/") && p.ends_with("/capture") => {
            let date = extract_single_segment(p, "/api/surface/diary/", "/capture")?;
            if !is_valid_diary_date(&date) {
                return Some(bad_request("invalid diary date"));
            }
            let payload: DiaryCapturePayload = match parse_json(body, "diary capture") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let line = payload.line.trim();
            if line.is_empty() {
                return Some(bad_request("capture line must not be empty"));
            }
            let fp = diary_file_path(state, &date);
            if let Some(parent) = fp.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let mut content = std::fs::read_to_string(&fp).unwrap_or_default();
            if !content.is_empty() && !content.ends_with('\n') {
                content.push('\n');
            }
            content.push_str("- ");
            content.push_str(line);
            content.push('\n');
            if let Err(err) = std::fs::write(&fp, &content) {
                return Some(internal_error(err.to_string()));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "date": date,
                        "weekday": "",
                        "filename": format!("{date}.md"),
                        "fsPath": fp.to_string_lossy(),
                        "bytes": content.len(),
                        "merged": 1,
                        "committed": false,
                        "commit": "",
                        "detail": "captured",
                        "line": line,
                    }
                }),
            ))
        }

        // --- Memory Ledgers / Forget / Boundary ---
        (&Method::GET, "/api/memory/ledgers") => {
            Some((StatusCode::OK, build_memory_ledgers_payload(state)))
        }
        (&Method::POST, "/api/memory/forget") => {
            let payload: MemoryForgetPayload = match parse_json(body, "memory forget") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some((path, _, _)) = memory_scope_path(state, payload.scope.trim()) else {
                let mut resp = build_memory_ledgers_payload(state);
                resp["ok"] = json!(false);
                return Some((StatusCode::BAD_REQUEST, resp));
            };
            let raw = std::fs::read_to_string(&path).unwrap_or_default();
            let mut entries = split_memory_entries(&raw);
            if payload.index >= entries.len() {
                let mut resp = build_memory_ledgers_payload(state);
                resp["ok"] = json!(false);
                return Some((StatusCode::BAD_REQUEST, resp));
            }
            let removed = entries.remove(payload.index);
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let next_content = if entries.is_empty() {
                String::new()
            } else {
                format!("{}\n", entries.join("\n---\n"))
            };
            if let Err(err) = std::fs::write(&path, &next_content) {
                return Some(internal_error(err.to_string()));
            }
            let receipt_path = plobi_home_for_state(state)
                .join("memories")
                .join("forget_receipts.jsonl");
            let receipt = json!({
                "scope": payload.scope,
                "index": payload.index,
                "removed": removed,
                "at": today_date_iso(),
            });
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&receipt_path)
            {
                use std::io::Write;
                let _ = writeln!(f, "{}", receipt);
            }
            let mut resp = build_memory_ledgers_payload(state);
            resp["ok"] = json!(true);
            Some((StatusCode::OK, resp))
        }
        (&Method::GET, "/api/memory/boundary") => {
            let mem_dir = plobi_home_for_state(state).join("memories");
            Some((
                StatusCode::OK,
                json!({
                    "categories": {},
                    "breaker": { "tripped": false, "count": 0, "threshold": 3, "window_days": 7 },
                    "policies": [],
                    "traces": [],
                    "thresholds": { "n_adopt": 5, "k_reject": 3, "window_days": 7 },
                    "canon": mem_dir.join("MEMORY.md").to_string_lossy(),
                    "db": mem_dir.join("consent.db").to_string_lossy(),
                }),
            ))
        }

        // --- Remote FS & Git Diff helpers ---
        (&Method::GET, "/api/fs/default-cwd") => {
            let cwd = std::env::current_dir()
                .unwrap_or_else(|_| plobi_home_for_state(state))
                .to_string_lossy()
                .to_string();
            let branch = std::process::Command::new("git")
                .args(["rev-parse", "--abbrev-ref", "HEAD"])
                .current_dir(&cwd)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            Some((StatusCode::OK, json!({ "branch": branch, "cwd": cwd })))
        }
        (&Method::POST, "/api/fs/write-text") => {
            let payload: FsWriteTextPayload = match parse_json(body, "fs write-text") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let target = PathBuf::from(payload.path.trim());
            if target.as_os_str().is_empty() || !target.is_absolute() {
                return Some(bad_request("path must be absolute"));
            }
            if let Some(parent) = target.parent() {
                if let Err(err) = std::fs::create_dir_all(parent) {
                    return Some(internal_error(err.to_string()));
                }
            }
            Some(match std::fs::write(&target, &payload.content) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "path": target.to_string_lossy() }),
                ),
                Err(err) => internal_error(err.to_string()),
            })
        }
        (&Method::GET, "/api/git/file-diff") => {
            let repo = query_map.get("path").map(|s| s.trim()).unwrap_or("");
            let file = query_map.get("file").map(|s| s.trim()).unwrap_or("");
            if repo.is_empty() || file.is_empty() || file.contains("..") {
                return Some(bad_request("path and file are required"));
            }
            let diff = std::process::Command::new("git")
                .args(["diff", "--", file])
                .current_dir(repo)
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_default();
            Some((StatusCode::OK, json!({ "ok": true, "diff": diff })))
        }
        // --- Co-edit status/actions (honest unsupported response to avoid 404 noise) ---
        (&Method::GET, "/api/files/coedit/status") => {
            let file_path = query_map.get("path").map(|s| s.trim()).unwrap_or("");
            Some((
                StatusCode::OK,
                json!({
                    "available": false,
                    "supported": false,
                    "initialized": false,
                    "provider": Value::Null,
                    "path": file_path,
                    "spec_path": Value::Null,
                    "pending_human_edits": false,
                    "last_diff": "",
                    "history": [],
                }),
            ))
        }
        (&Method::POST, "/api/files/coedit/init")
        | (&Method::POST, "/api/files/coedit/extract")
        | (&Method::POST, "/api/files/coedit/compile")
        | (&Method::POST, "/api/files/coedit/rollback") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Co-edit tracking is not yet enabled in Rust engine.",
            }),
        )),

        // --- Existing compat routes ---
        (&Method::GET, p) if p.starts_with("/api/memory/providers/") => {
            if let Some(provider) = extract_memory_provider_segment(p, "/config") {
                let cfg = load_structured_config(state);
                let values = cfg
                    .get("memory_providers")
                    .and_then(|m| m.get(&provider))
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                return Some((
                    StatusCode::OK,
                    json!({
                        "provider": provider,
                        "label": provider,
                        "fields": [],
                        "values": values
                    }),
                ));
            }
            if let Some(provider) = extract_memory_provider_segment(p, "/oauth/status") {
                return Some((
                    StatusCode::OK,
                    json!({
                        "provider": provider,
                        "connected": false,
                        "supported": false,
                        "message": "OAuth not yet configured in Rust engine.",
                    }),
                ));
            }
            None
        }
        (&Method::PUT, p) if p.starts_with("/api/memory/providers/") => {
            let provider = extract_memory_provider_segment(p, "/config")?;
            let payload: MemoryProviderConfigPayload =
                match parse_json(body, "memory provider config") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
            if !payload.values.is_object() {
                return Some(bad_request("values must be a JSON object"));
            }
            let mut cfg = load_structured_config(state);
            deep_merge_json(
                &mut cfg,
                &json!({ "memory_providers": { provider: payload.values } }),
            );
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (StatusCode::OK, json!({ "ok": true })),
                Err(err) => internal_error(err),
            })
        }
        (&Method::POST, p) if p.starts_with("/api/memory/providers/") => {
            let provider = extract_memory_provider_segment(p, "/oauth/start")?;
            Some((
                StatusCode::OK,
                json!({
                    "provider": provider,
                    "connected": false,
                    "supported": false,
                    "message": "OAuth flow is not yet configured in Rust engine.",
                }),
            ))
        }
        (&Method::GET, "/api/providers/oauth") => Some((
            StatusCode::OK,
            json!({ "providers": crate::plugin_routes::providers_oauth_json(state) }),
        )),
        (&Method::DELETE, p) if p.starts_with("/api/providers/oauth/sessions/") => {
            let session_id = extract_oauth_session_id(p)?;
            Some((
                StatusCode::OK,
                json!({ "ok": true, "session_id": session_id }),
            ))
        }
        (&Method::POST, "/api/audio/transcribe") => {
            if body.is_empty() {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Audio transcription requires a JSON body with 'audio_base64', 'data_url', or 'path'.",
                    }),
                ));
            }
            let parsed_body: Value = match parse_json(body, "audio transcribe") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let language = parsed_body.get("language").and_then(Value::as_str);
            let model = parsed_body.get("model").and_then(Value::as_str);

            let (audio_path, cleanup_path) = if let Some(raw_path) = parsed_body
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let p = PathBuf::from(raw_path);
                if !p.is_file() {
                    return Some(bad_request(format!("audio file not found: '{raw_path}'")));
                }
                (p, None)
            } else if let Some(b64) = parsed_body
                .get("audio_base64")
                .or_else(|| parsed_body.get("data_url"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let bytes = match decode_base64(b64) {
                    Ok(b) => b,
                    Err(err) => return Some(bad_request(err)),
                };
                let tmp_audio = std::env::temp_dir().join(format!(
                    "plobi-stt-{}-{}.wav",
                    std::process::id(),
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0)
                ));
                if let Err(err) = std::fs::write(&tmp_audio, &bytes) {
                    return Some(internal_error(err.to_string()));
                }
                (tmp_audio.clone(), Some(tmp_audio))
            } else {
                return Some(bad_request(
                    "audio transcribe requires 'path', 'audio_base64', or 'data_url'",
                ));
            };

            let result = transcribe_audio_local(&audio_path, language, model);
            if let Some(tmp) = cleanup_path {
                let _ = std::fs::remove_file(tmp);
            }
            match result {
                Ok((text, provider)) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "supported": true,
                        "text": text,
                        "provider": provider,
                    }),
                )),
                Err(err) => Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": err,
                    }),
                )),
            }
        }
        (&Method::POST, "/api/audio/speak") => {
            if body.is_empty() {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Speech synthesis requires a JSON body with 'text'.",
                    }),
                ));
            }
            let parsed_body: Value = match parse_json(body, "audio speak") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let text_val = parsed_body
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if text_val.is_empty() {
                return Some(bad_request("text must not be empty"));
            }
            match synthesize_speech_local(text_val) {
                Ok((bytes, mime, provider)) => {
                    let b64 = encode_base64(&bytes);
                    Some((
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "supported": true,
                            "data_url": format!("data:{mime};base64,{b64}"),
                            "mime_type": mime,
                            "provider": provider,
                        }),
                    ))
                }
                Err(err) => Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": err,
                    }),
                )),
            }
        }
        (&Method::GET, "/api/network/egress/status") => {
            let Some(bin) = find_egress_driver_binary(state) else {
                return Some((
                    StatusCode::OK,
                    json!({
                        "plugin": "egress-driver",
                        "plugin_enabled": crate::plugin_routes::is_plugin_enabled(state, "egress-driver"),
                        "installed": false,
                        "ready": false,
                        "pac_supported": false,
                        "available_kernels": [],
                    }),
                ));
            };
            match run_egress_driver_json(&bin, &["doctor"]) {
                Ok(mut val) => {
                    val["plugin"] = json!("egress-driver");
                    val["plugin_enabled"] = json!(true);
                    val["installed"] = json!(true);
                    Some((StatusCode::OK, val))
                }
                Err(err) => Some((
                    StatusCode::OK,
                    json!({
                        "plugin": "egress-driver",
                        "plugin_enabled": true,
                        "installed": true,
                        "ready": false,
                        "error": err,
                    }),
                )),
            }
        }
        (&Method::POST, "/api/network/egress/import-pool") => {
            if body.is_empty() {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Egress pool import requires payload content.",
                    }),
                ));
            }
            let Some(bin) = find_egress_driver_binary(state) else {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Egress pool import requires the egress-driver plugin.",
                    }),
                ));
            };
            let parsed_body: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
            let raw_input = parsed_body
                .get("content")
                .or_else(|| parsed_body.get("input"))
                .or_else(|| parsed_body.get("pool"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .unwrap_or_else(|| String::from_utf8_lossy(body).to_string());
            match run_egress_driver_json(&bin, &["import-pool", "--input", &raw_input]) {
                Ok(val) => {
                    let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                    Some((
                        if ok { StatusCode::OK } else { StatusCode::BAD_REQUEST },
                        val,
                    ))
                }
                Err(err) => Some(bad_request(err)),
            }
        }
        (&Method::POST, "/api/network/egress/import-subscription") => {
            if body.is_empty() {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Egress subscription import requires payload content.",
                    }),
                ));
            }
            let Some(bin) = find_egress_driver_binary(state) else {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "Egress subscription import requires the egress-driver plugin.",
                    }),
                ));
            };
            let parsed_body: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
            let raw_input = parsed_body
                .get("content")
                .or_else(|| parsed_body.get("input"))
                .or_else(|| parsed_body.get("subscription"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .unwrap_or_else(|| String::from_utf8_lossy(body).to_string());
            match run_egress_driver_json(&bin, &["import-subscription", "--input", &raw_input]) {
                Ok(val) => {
                    let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                    if ok {
                        let mut cfg = load_structured_config(state);
                        deep_merge_json(
                            &mut cfg,
                            &json!({
                                "network": {
                                    "egress": {
                                        "subscription_saved": true,
                                        "nodes": val.get("nodes").cloned().unwrap_or_else(|| json!({})),
                                        "groups": val.get("groups").cloned().unwrap_or_else(|| json!({})),
                                    }
                                }
                            }),
                        );
                        let _ = save_structured_config(state, &cfg);
                    }
                    Some((
                        if ok { StatusCode::OK } else { StatusCode::BAD_REQUEST },
                        val,
                    ))
                }
                Err(err) => Some(bad_request(err)),
            }
        }
        (&Method::POST, "/api/network/egress/pac") => {
            let Some(bin) = find_egress_driver_binary(state) else {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "error": "PAC generation requires the egress-driver plugin.",
                    }),
                ));
            };
            let parsed_body: Value = if body.is_empty() {
                json!({})
            } else {
                match parse_json(body, "egress pac") {
                    Ok(v) => v,
                    Err(resp) => return Some(resp),
                }
            };
            let cfg = load_structured_config(state);
            let proxy_owned = parsed_body
                .get("proxy")
                .or_else(|| parsed_body.get("proxyUrl"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| {
                    cfg.pointer("/network/proxy/url")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                })
                .or_else(|| {
                    cfg.pointer("/network/egress/proxies")
                        .and_then(Value::as_object)
                        .and_then(|map| {
                            map.values()
                                .filter_map(|v| v.get("url").and_then(Value::as_str))
                                .map(str::trim)
                                .find(|s| !s.is_empty())
                                .map(ToString::to_string)
                        })
                })
                .or_else(|| {
                    ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]
                        .iter()
                        .find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()))
                })
                .unwrap_or_default();
            if proxy_owned.is_empty() {
                return Some(bad_request("proxy URL is required"));
            }

            let mut direct_list: Vec<String> = Vec::new();
            for key in ["direct", "campusDomains"] {
                if let Some(arr) = parsed_body.get(key).and_then(Value::as_array) {
                    for item in arr.iter().filter_map(Value::as_str) {
                        let d = item.trim();
                        if !d.is_empty() && !direct_list.contains(&d.to_string()) {
                            direct_list.push(d.to_string());
                        }
                    }
                } else if let Some(s) = parsed_body.get(key).and_then(Value::as_str) {
                    for item in s.split(',') {
                        let d = item.trim();
                        if !d.is_empty() && !direct_list.contains(&d.to_string()) {
                            direct_list.push(d.to_string());
                        }
                    }
                }
            }
            if let Some(rules) = parsed_body.get("rules").and_then(Value::as_array) {
                for rule in rules {
                    if rule.get("via").and_then(Value::as_str) == Some("direct") {
                        if let Some(m) = rule.get("match").and_then(Value::as_str) {
                            let d = m.trim();
                            if !d.is_empty() && !direct_list.contains(&d.to_string()) {
                                direct_list.push(d.to_string());
                            }
                        }
                    }
                }
            }
            let direct = direct_list.join(",");

            let pac_path = parsed_body
                .get("outputPath")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| plobi_home_for_state(state).join("network").join("proxy.pac"));
            let pac_str = pac_path.to_string_lossy().to_string();
            match run_egress_driver_json(
                &bin,
                &["generate-pac", "--proxy", &proxy_owned, "--direct", &direct, "--output", &pac_str],
            ) {
                Ok(mut val) => {
                    if val.get("path").is_none() {
                        if let Some(pp) = val.get("pac_path").cloned() {
                            val["path"] = pp;
                        }
                    }
                    Some((StatusCode::OK, val))
                }
                Err(err) => Some(bad_request(err)),
            }
        }
        (&Method::POST, "/api/curator/run") => Some((
            StatusCode::OK,
            json!({
                "ok": false,
                "message": "Curator background runner is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::GET, "/api/tools/computer-use/status") => {
            Some((StatusCode::OK, probe_computer_use_status(state)))
        }
        (&Method::POST, "/api/tools/computer-use/permissions/grant") => Some((
            StatusCode::OK,
            json!({
                "ok": false,
                "platform": sys_platform_name(),
                "can_grant": sys_platform_name() == "darwin",
                "message": if sys_platform_name() == "darwin" {
                    "请在「系统设置 → 隐私与安全性 → 辅助功能」中授予 Plobi / Terminal 权限。"
                } else {
                    "当前平台无需 macOS TCC 授权，请运行对应平台的 CUA 驱动 doctor 检查依赖。"
                },
            }),
        )),
        (&Method::GET, "/api/network/egress/subscription") => {
            let cfg = load_structured_config(state);
            let saved = cfg
                .pointer("/network/egress/subscription_saved")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some((StatusCode::OK, json!({ "saved": saved })))
        }
        (&Method::GET, p) if p.starts_with("/api/actions/") => {
            let name = extract_action_status_name(p)?;
            Some((
                StatusCode::OK,
                json!({
                    "name": name,
                    "running": false,
                    "status": "idle",
                    "lines": [],
                }),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn memory_provider_config_and_honest_compat_routes_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-compat-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        let empty = BTreeMap::new();

        let put_body = serde_json::to_vec(&json!({ "values": { "endpoint": "https://mem.local" } }))
            .unwrap();
        let (st, _) = dispatch_compat_route(
            &Method::PUT,
            "/api/memory/providers/mem0/config",
            &empty,
            &put_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, cfg) = dispatch_compat_route(
            &Method::GET,
            "/api/memory/providers/mem0/config",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cfg["values"]["endpoint"], "https://mem.local");

        let (st, oauth) =
            dispatch_compat_route(&Method::GET, "/api/providers/oauth", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(oauth["providers"].is_array());

        let (st, oauth_del) = dispatch_compat_route(
            &Method::DELETE,
            "/api/providers/oauth/sessions/sess-1",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(oauth_del["ok"], true);
        assert_eq!(oauth_del["session_id"], "sess-1");

        for not_impl_path in [
            "/api/audio/transcribe",
            "/api/audio/speak",
            "/api/network/egress/import-pool",
            "/api/network/egress/import-subscription",
        ] {
            let (st, body) =
                dispatch_compat_route(&Method::POST, not_impl_path, &empty, &[], &state).unwrap();
            assert_eq!(st, StatusCode::NOT_IMPLEMENTED, "{not_impl_path}");
            assert_eq!(body["supported"], false, "{not_impl_path}");
        }

        let (st, cu) = dispatch_compat_route(
            &Method::GET,
            "/api/tools/computer-use/status",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cu["platform_supported"], true);
        assert!(cu["plugin"].is_string());
        assert!(cu["checks"].is_array());
        assert!(cu["installed"].is_boolean());

        let (st, action) = dispatch_compat_route(
            &Method::GET,
            "/api/actions/update-check/status",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(action["status"], "idle");

        let (st, cur) =
            dispatch_compat_route(&Method::POST, "/api/curator/run", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cur["ok"], false);

        // Diary CRUD + capture
        let save_body = serde_json::to_vec(&json!({ "text": "# Day 1\nStarted closeout." })).unwrap();
        let (st, saved) = dispatch_compat_route(
            &Method::PUT,
            "/api/surface/diary/2026-12-20",
            &empty,
            &save_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(saved["data"]["date"], "2026-12-20");

        let cap_body = serde_json::to_vec(&json!({ "line": "Finished routes." })).unwrap();
        let (st, capped) = dispatch_compat_route(
            &Method::POST,
            "/api/surface/diary/2026-12-20/capture",
            &empty,
            &cap_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(capped["data"]["line"], "Finished routes.");

        let (st, idx) =
            dispatch_compat_route(&Method::GET, "/api/surface/diary", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(idx["data"]["entries"].as_array().unwrap().len(), 1);

        // Memory ledgers + forget + boundary
        let mem_dir = tmp.join("memories");
        std::fs::create_dir_all(&mem_dir).unwrap();
        std::fs::write(mem_dir.join("MEMORY.md"), "first\n---\nsecond\n").unwrap();
        let (st, ledgers) =
            dispatch_compat_route(&Method::GET, "/api/memory/ledgers", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        let mem_scope = ledgers["scopes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == "memory")
            .unwrap();
        assert_eq!(mem_scope["entries"].as_array().unwrap().len(), 2);

        let forget_body = serde_json::to_vec(&json!({ "scope": "memory", "index": 0 })).unwrap();
        let (st, after_forget) = dispatch_compat_route(
            &Method::POST,
            "/api/memory/forget",
            &empty,
            &forget_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(after_forget["ok"], true);
        let mem_after = after_forget["scopes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["key"] == "memory")
            .unwrap();
        assert_eq!(mem_after["entries"].as_array().unwrap().len(), 1);

        let (st, boundary) =
            dispatch_compat_route(&Method::GET, "/api/memory/boundary", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(boundary["breaker"]["tripped"], false);

        // Remote FS default-cwd + write-text
        let (st, cwd_res) =
            dispatch_compat_route(&Method::GET, "/api/fs/default-cwd", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(cwd_res["cwd"].as_str().is_some_and(|s| !s.is_empty()));

        let write_target = tmp.join("note.txt");
        let write_body =
            serde_json::to_vec(&json!({ "path": write_target.to_string_lossy(), "content": "hi" }))
                .unwrap();
        let (st, written) = dispatch_compat_route(
            &Method::POST,
            "/api/fs/write-text",
            &empty,
            &write_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(written["ok"], true);
        assert_eq!(std::fs::read_to_string(&write_target).unwrap(), "hi");

        // Local TTS synthesis on macOS/Linux (falls back to honest 501 if no CLI available)
        let speak_body = serde_json::to_vec(&json!({ "text": "hello" })).unwrap();
        let (st, speak_res) = dispatch_compat_route(
            &Method::POST,
            "/api/audio/speak",
            &empty,
            &speak_body,
            &state,
        )
        .unwrap();
        if cfg!(target_os = "macos") {
            assert_eq!(st, StatusCode::OK);
            assert_eq!(speak_res["ok"], true);
            assert_eq!(speak_res["supported"], true);
            assert!(speak_res["data_url"]
                .as_str()
                .is_some_and(|s| s.starts_with("data:audio/wav;base64,")));
        } else {
            assert!(st == StatusCode::OK || st == StatusCode::NOT_IMPLEMENTED);
        }

        // Egress driver routes with repo plugins dir wired (pac frontend payload shape + subscription import)
        let repo_plugins = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("plugins");
        if repo_plugins.join("egress-driver/bin/egress-driver").is_file() {
            let egress_state = GatewayState::new(
                Arc::new(SessionDb::open_in_memory().unwrap()),
                Arc::new(ToolRegistry::with_builtins()),
                Arc::new(Mutex::new(CronScheduler::new())),
            )
            .with_plobi_home(tmp.clone())
            .with_repo_plugins_dir(repo_plugins);
            let pac_body = serde_json::to_vec(&json!({
                "proxyUrl": "http://127.0.0.1:7890",
                "campusDomains": ["*.zju.edu.cn"],
                "rules": [{ "match": "*.edu.cn", "via": "direct" }],
            }))
            .unwrap();
            let (st, pac_res) = dispatch_compat_route(
                &Method::POST,
                "/api/network/egress/pac",
                &empty,
                &pac_body,
                &egress_state,
            )
            .unwrap();
            assert_eq!(st, StatusCode::OK, "pac_res={pac_res}");
            assert_eq!(pac_res["ok"], true);
            let pac_path = pac_res["path"].as_str().unwrap();
            assert!(std::path::Path::new(pac_path).is_file());
            let pac_text = std::fs::read_to_string(pac_path).unwrap();
            assert!(pac_text.contains("zju.edu.cn"));
            assert!(pac_text.contains("127.0.0.1:7890"));
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
