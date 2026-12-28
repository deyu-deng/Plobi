use crate::http_util::{bad_request, internal_error, parse_json};
use crate::plugin_routes::sha256_hex;
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const MAX_DIFF_LINES: usize = 120;
const MAX_HISTORY_KEEP: usize = 50;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CoEditSnapshot {
    id: String,
    snapshot_id: String,
    timestamp: String,
    created_at: String,
    message: String,
    summary: String,
    hash: String,
    size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CoEditMeta {
    path: String,
    last_file_hash: String,
    last_snapshot_id: String,
    last_diff: String,
    history: Vec<CoEditSnapshot>,
}

#[derive(Deserialize)]
struct CoEditPathPayload {
    path: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    content: Option<String>,
}

#[derive(Deserialize)]
struct CoEditRollbackPayload {
    path: String,
    snapshot_id: String,
}

fn is_safe_snapshot_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn now_unix_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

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
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

fn canonical_path_string(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_string()
}

fn coedit_dir_for(state: &GatewayState, file_path: &Path) -> PathBuf {
    let key = sha256_hex(canonical_path_string(file_path).as_bytes());
    plobi_home_for_state(state).join("coedit").join(&key[..24])
}

fn meta_path_for(dir: &Path) -> PathBuf {
    dir.join("meta.json")
}

fn snapshot_file_for(dir: &Path, snapshot_id: &str) -> PathBuf {
    dir.join("snapshots").join(format!("{snapshot_id}.bin"))
}

fn load_meta(dir: &Path) -> Option<CoEditMeta> {
    let raw = std::fs::read_to_string(meta_path_for(dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_meta(dir: &Path, meta: &CoEditMeta) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(meta).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(meta_path_for(dir).to_string_lossy().to_string(), &json)
        .map(|_| ())
}

fn write_snapshot(dir: &Path, snapshot_id: &str, bytes: &[u8]) -> Result<(), String> {
    let snap_dir = dir.join("snapshots");
    std::fs::create_dir_all(&snap_dir).map_err(|e| e.to_string())?;
    let path = snapshot_file_for(dir, snapshot_id);
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), bytes).map(|_| ())
}

fn next_snapshot_id(history: &[CoEditSnapshot]) -> String {
    let max_num = history
        .iter()
        .filter_map(|s| s.id.strip_prefix("snap-"))
        .filter_map(|n| n.parse::<usize>().ok())
        .max()
        .unwrap_or(0);
    format!("snap-{:04}", max_num + 1)
}

fn compute_simple_diff(old_bytes: &[u8], new_bytes: &[u8]) -> String {
    if old_bytes == new_bytes {
        return String::new();
    }
    let (Ok(old_text), Ok(new_text)) = (
        std::str::from_utf8(old_bytes),
        std::str::from_utf8(new_bytes),
    ) else {
        return format!(
            "[binary change: {} bytes -> {} bytes]",
            old_bytes.len(),
            new_bytes.len()
        );
    };
    let old_lines: Vec<&str> = old_text.lines().collect();
    let new_lines: Vec<&str> = new_text.lines().collect();

    let mut prefix = 0;
    while prefix < old_lines.len()
        && prefix < new_lines.len()
        && old_lines[prefix] == new_lines[prefix]
    {
        prefix += 1;
    }
    let mut old_end = old_lines.len();
    let mut new_end = new_lines.len();
    while old_end > prefix && new_end > prefix && old_lines[old_end - 1] == new_lines[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    let mut out = Vec::new();
    out.push(format!("@@ line {} @@", prefix + 1));
    for line in &old_lines[prefix..old_end] {
        out.push(format!("- {line}"));
        if out.len() >= MAX_DIFF_LINES {
            out.push("... (truncated)".to_string());
            return out.join("\n");
        }
    }
    for line in &new_lines[prefix..new_end] {
        out.push(format!("+ {line}"));
        if out.len() >= MAX_DIFF_LINES {
            out.push("... (truncated)".to_string());
            return out.join("\n");
        }
    }
    out.join("\n")
}

fn build_status_value(state: &GatewayState, raw_path: &str) -> Value {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return json!({
            "available": false,
            "supported": true,
            "initialized": false,
            "provider": Value::Null,
            "path": trimmed,
            "spec_path": Value::Null,
            "pending_human_edits": false,
            "last_diff": "",
            "history": [],
        });
    }
    let file_path = Path::new(trimmed);
    if !file_path.is_file() {
        return json!({
            "available": false,
            "supported": true,
            "initialized": false,
            "provider": Value::Null,
            "path": trimmed,
            "spec_path": Value::Null,
            "pending_human_edits": false,
            "last_diff": "",
            "history": [],
        });
    }

    let dir = coedit_dir_for(state, file_path);
    let provider = json!({ "name": "local-snapshot", "label": "本地快照" });
    let Some(meta) = load_meta(&dir) else {
        return json!({
            "available": true,
            "supported": true,
            "initialized": false,
            "provider": provider,
            "path": trimmed,
            "spec_path": Value::Null,
            "pending_human_edits": false,
            "last_diff": "",
            "history": [],
        });
    };

    let current_bytes = std::fs::read(file_path).unwrap_or_default();
    let current_hash = sha256_hex(&current_bytes);
    let pending = current_hash != meta.last_file_hash;
    let last_diff = if pending {
        let prev_bytes =
            std::fs::read(snapshot_file_for(&dir, &meta.last_snapshot_id)).unwrap_or_default();
        compute_simple_diff(&prev_bytes, &current_bytes)
    } else {
        meta.last_diff.clone()
    };

    let mut history = meta.history.clone();
    history.reverse();

    json!({
        "available": true,
        "supported": true,
        "initialized": true,
        "provider": provider,
        "path": trimmed,
        "spec_path": meta_path_for(&dir).to_string_lossy(),
        "pending_human_edits": pending,
        "last_diff": last_diff,
        "history": history,
    })
}

fn push_snapshot(
    meta: &mut CoEditMeta,
    dir: &Path,
    bytes: &[u8],
    message: &str,
    diff: String,
) -> Result<String, String> {
    let snap_id = next_snapshot_id(&meta.history);
    let hash = sha256_hex(bytes);
    write_snapshot(dir, &snap_id, bytes)?;
    let ts = now_unix_iso();
    let msg = if message.trim().is_empty() {
        "快照".to_string()
    } else {
        message.trim().to_string()
    };
    meta.history.push(CoEditSnapshot {
        id: snap_id.clone(),
        snapshot_id: snap_id.clone(),
        timestamp: ts.clone(),
        created_at: ts,
        message: msg.clone(),
        summary: msg,
        hash: hash.clone(),
        size: bytes.len(),
    });
    if meta.history.len() > MAX_HISTORY_KEEP {
        let remove_count = meta.history.len() - MAX_HISTORY_KEEP;
        for old in meta.history.drain(0..remove_count) {
            let _ = std::fs::remove_file(snapshot_file_for(dir, &old.id));
        }
    }
    meta.last_file_hash = hash;
    meta.last_snapshot_id = snap_id.clone();
    meta.last_diff = diff;
    save_meta(dir, meta)?;
    Ok(snap_id)
}

/// Handles `/api/files/coedit/{status,init,extract,compile,rollback}` with local snapshot tracking.
pub fn dispatch_coedit_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/files/coedit/status") => {
            let file_path = query_map.get("path").map(|s| s.as_str()).unwrap_or("");
            Some((StatusCode::OK, build_status_value(state, file_path)))
        }
        (&Method::POST, "/api/files/coedit/init") => {
            let payload: CoEditPathPayload = match parse_json(body, "coedit init") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let raw_path = payload.path.trim();
            let file_path = Path::new(raw_path);
            if raw_path.is_empty() || !file_path.is_file() {
                return Some(bad_request("file not found for coedit init"));
            }
            let dir = coedit_dir_for(state, file_path);
            if load_meta(&dir).is_some() {
                let mut status = build_status_value(state, raw_path);
                status["ok"] = json!(true);
                return Some((StatusCode::OK, status));
            }
            let bytes = match std::fs::read(file_path) {
                Ok(b) => b,
                Err(err) => return Some(internal_error(err.to_string())),
            };
            let mut meta = CoEditMeta {
                path: canonical_path_string(file_path),
                last_file_hash: String::new(),
                last_snapshot_id: String::new(),
                last_diff: String::new(),
                history: Vec::new(),
            };
            let msg = if payload.message.trim().is_empty() {
                "初始快照"
            } else {
                payload.message.trim()
            };
            if let Err(err) = push_snapshot(&mut meta, &dir, &bytes, msg, String::new()) {
                return Some(internal_error(err));
            }
            let mut status = build_status_value(state, raw_path);
            status["ok"] = json!(true);
            Some((StatusCode::OK, status))
        }
        (&Method::POST, "/api/files/coedit/extract") => {
            let payload: CoEditPathPayload = match parse_json(body, "coedit extract") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let raw_path = payload.path.trim();
            let file_path = Path::new(raw_path);
            if raw_path.is_empty() || !file_path.is_file() {
                return Some(bad_request("file not found for coedit extract"));
            }
            let dir = coedit_dir_for(state, file_path);
            let Some(mut meta) = load_meta(&dir) else {
                return Some(bad_request(
                    "coedit tracking is not initialized for this file",
                ));
            };
            let prev_bytes =
                std::fs::read(snapshot_file_for(&dir, &meta.last_snapshot_id)).unwrap_or_default();
            let curr_bytes = match std::fs::read(file_path) {
                Ok(b) => b,
                Err(err) => return Some(internal_error(err.to_string())),
            };
            let diff = compute_simple_diff(&prev_bytes, &curr_bytes);
            let msg = if payload.message.trim().is_empty() {
                "提取人工修改"
            } else {
                payload.message.trim()
            };
            let snap_id = match push_snapshot(&mut meta, &dir, &curr_bytes, msg, diff.clone()) {
                Ok(id) => id,
                Err(err) => return Some(internal_error(err)),
            };
            let mut status = build_status_value(state, raw_path);
            status["ok"] = json!(true);
            status["snapshot_id"] = json!(snap_id);
            status["diff"] = json!(diff);
            Some((StatusCode::OK, status))
        }
        (&Method::POST, "/api/files/coedit/compile") => {
            let payload: CoEditPathPayload = match parse_json(body, "coedit compile") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let raw_path = payload.path.trim();
            let file_path = Path::new(raw_path);
            if raw_path.is_empty() || !file_path.is_file() {
                return Some(bad_request("file not found for coedit compile"));
            }
            let dir = coedit_dir_for(state, file_path);
            let Some(mut meta) = load_meta(&dir) else {
                return Some(bad_request(
                    "coedit tracking is not initialized for this file",
                ));
            };
            let prev_bytes =
                std::fs::read(snapshot_file_for(&dir, &meta.last_snapshot_id)).unwrap_or_default();
            let next_bytes = if let Some(content) = payload.content {
                let bytes = content.into_bytes();
                if let Err(err) =
                    plobi_fs::write_buffer_atomic(file_path.to_string_lossy().to_string(), &bytes)
                {
                    return Some(internal_error(err));
                }
                bytes
            } else {
                match std::fs::read(file_path) {
                    Ok(b) => b,
                    Err(err) => return Some(internal_error(err.to_string())),
                }
            };
            let diff = compute_simple_diff(&prev_bytes, &next_bytes);
            let msg = if payload.message.trim().is_empty() {
                "编译回写"
            } else {
                payload.message.trim()
            };
            let snap_id = match push_snapshot(&mut meta, &dir, &next_bytes, msg, diff.clone()) {
                Ok(id) => id,
                Err(err) => return Some(internal_error(err)),
            };
            let mut status = build_status_value(state, raw_path);
            status["ok"] = json!(true);
            status["snapshot_id"] = json!(snap_id);
            status["diff"] = json!(diff);
            Some((StatusCode::OK, status))
        }
        (&Method::POST, "/api/files/coedit/rollback") => {
            let payload: CoEditRollbackPayload = match parse_json(body, "coedit rollback") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let raw_path = payload.path.trim();
            let snap_id = payload.snapshot_id.trim();
            if raw_path.is_empty() || !is_safe_snapshot_id(snap_id) {
                return Some(bad_request("valid path and snapshot_id are required"));
            }
            let file_path = Path::new(raw_path);
            let dir = coedit_dir_for(state, file_path);
            let Some(mut meta) = load_meta(&dir) else {
                return Some(bad_request(
                    "coedit tracking is not initialized for this file",
                ));
            };
            let snap_path = snapshot_file_for(&dir, snap_id);
            if !snap_path.is_file() {
                return Some(bad_request(format!("snapshot '{snap_id}' not found")));
            }
            let curr_bytes = std::fs::read(file_path).unwrap_or_default();
            let target_bytes = match std::fs::read(&snap_path) {
                Ok(b) => b,
                Err(err) => return Some(internal_error(err.to_string())),
            };
            if let Err(err) = plobi_fs::write_buffer_atomic(
                file_path.to_string_lossy().to_string(),
                &target_bytes,
            ) {
                return Some(internal_error(err));
            }
            let diff = compute_simple_diff(&curr_bytes, &target_bytes);
            meta.last_file_hash = sha256_hex(&target_bytes);
            meta.last_snapshot_id = snap_id.to_string();
            meta.last_diff = diff;
            if let Err(err) = save_meta(&dir, &meta) {
                return Some(internal_error(err));
            }
            let mut status = build_status_value(state, raw_path);
            status["ok"] = json!(true);
            status["snapshot_id"] = json!(snap_id);
            Some((StatusCode::OK, status))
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
    fn coedit_local_snapshot_lifecycle_works() {
        let tmp = std::env::temp_dir().join(format!("plobi-coedit-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let target = tmp.join("doc.md");
        std::fs::write(&target, "line 1\nline 2\n").unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.join("home"));

        let mut q = BTreeMap::new();
        q.insert("path".into(), target.to_string_lossy().to_string());

        // Before init: available=true, initialized=false
        let (st, s0) =
            dispatch_coedit_route(&Method::GET, "/api/files/coedit/status", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(s0["available"], true);
        assert_eq!(s0["supported"], true);
        assert_eq!(s0["initialized"], false);

        // Init
        let init_body = serde_json::to_vec(&json!({ "path": target.to_string_lossy() })).unwrap();
        let (st, s1) = dispatch_coedit_route(
            &Method::POST,
            "/api/files/coedit/init",
            &BTreeMap::new(),
            &init_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(s1["ok"], true);
        assert_eq!(s1["initialized"], true);
        assert_eq!(s1["pending_human_edits"], false);
        assert_eq!(s1["history"].as_array().unwrap().len(), 1);
        let snap1 = s1["history"][0]["snapshot_id"]
            .as_str()
            .unwrap()
            .to_string();

        // Human edits file externally -> pending_human_edits becomes true with diff
        std::fs::write(&target, "line 1\nline 2 edited\n").unwrap();
        let (st, s2) =
            dispatch_coedit_route(&Method::GET, "/api/files/coedit/status", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(s2["pending_human_edits"], true);
        assert!(s2["last_diff"].as_str().unwrap().contains("line 2 edited"));

        // Extract clears pending flag and records snap-0002
        let (st, s3) = dispatch_coedit_route(
            &Method::POST,
            "/api/files/coedit/extract",
            &BTreeMap::new(),
            &init_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(s3["pending_human_edits"], false);
        assert_eq!(s3["history"].as_array().unwrap().len(), 2);

        // Compile with explicit content writes back to disk and snapshots
        let compile_body = serde_json::to_vec(&json!({
            "path": target.to_string_lossy(),
            "content": "line 1\nline 2 compiled\n",
        }))
        .unwrap();
        let (st, s4) = dispatch_coedit_route(
            &Method::POST,
            "/api/files/coedit/compile",
            &BTreeMap::new(),
            &compile_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "line 1\nline 2 compiled\n"
        );
        assert_eq!(s4["history"].as_array().unwrap().len(), 3);

        // Rollback to snap-0001 restores original content
        let rb_body = serde_json::to_vec(&json!({
            "path": target.to_string_lossy(),
            "snapshot_id": snap1,
        }))
        .unwrap();
        let (st, s5) = dispatch_coedit_route(
            &Method::POST,
            "/api/files/coedit/rollback",
            &BTreeMap::new(),
            &rb_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(s5["pending_human_edits"], false);
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "line 1\nline 2\n"
        );

        // Reject unsafe snapshot_id
        let bad_rb = serde_json::to_vec(&json!({
            "path": target.to_string_lossy(),
            "snapshot_id": "../evil",
        }))
        .unwrap();
        let (st, _) = dispatch_coedit_route(
            &Method::POST,
            "/api/files/coedit/rollback",
            &BTreeMap::new(),
            &bad_rb,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
