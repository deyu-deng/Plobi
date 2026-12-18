use crate::routes::percent_decode_segment;
use hyper::StatusCode;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn bad_request(msg: impl Into<String>) -> (StatusCode, Value) {
    (StatusCode::BAD_REQUEST, json!({ "error": msg.into() }))
}

pub(crate) fn not_found(msg: impl Into<String>) -> (StatusCode, Value) {
    (StatusCode::NOT_FOUND, json!({ "error": msg.into() }))
}

pub(crate) fn internal_error(msg: impl Into<String>) -> (StatusCode, Value) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        json!({ "error": msg.into() }),
    )
}

pub(crate) fn parse_json<T: DeserializeOwned>(
    body: &[u8],
    label: &str,
) -> Result<T, (StatusCode, Value)> {
    serde_json::from_slice::<T>(body)
        .map_err(|_| bad_request(format!("invalid {label} json")))
}

pub(crate) fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<T>(&raw).ok())
        .unwrap_or_default()
}

pub(crate) fn save_json_atomic<T: Serialize + ?Sized>(
    path: &Path,
    value: &T,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), text.as_bytes()).map(|_| ())
}

/// Extracts and percent-decodes a single non-empty path segment between `prefix` and `suffix`.
pub(crate) fn extract_single_segment(path: &str, prefix: &str, suffix: &str) -> Option<String> {
    let rest = path.strip_prefix(prefix)?;
    let mid = if suffix.is_empty() {
        rest.trim_end_matches('/')
    } else {
        rest.strip_suffix(suffix)?.trim_end_matches('/')
    };
    if mid.is_empty() || mid.contains('/') {
        return None;
    }
    Some(percent_decode_segment(mid))
}
