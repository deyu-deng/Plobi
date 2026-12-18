use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

pub const JSON_CONTENT_PREFIX: &str = "\x00json:";
pub const MAX_SESSION_TITLE_LEN: usize = 100;

pub fn now_unix_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Encodes message content matching `plobi_state.py`:
/// - `None` / `Value::Null` -> `None`
/// - `Value::String(s)` -> `Some(s)`
/// - Any structured JSON (Array / Object / Number / Bool) -> `Some("\x00json:" + json)`
pub fn encode_content(content: Option<&Value>) -> Option<String> {
    match content {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => serde_json::to_string(other)
            .ok()
            .map(|json| format!("{JSON_CONTENT_PREFIX}{json}")),
    }
}

/// Decodes message content matching `plobi_state.py`.
pub fn decode_content(raw: Option<String>) -> Option<Value> {
    let text = raw?;
    if let Some(rest) = text.strip_prefix(JSON_CONTENT_PREFIX) {
        if let Ok(parsed) = serde_json::from_str::<Value>(rest) {
            return Some(parsed);
        }
    }
    Some(Value::String(text))
}

/// Sanitizes a session title: collapses ASCII/Unicode whitespace, strips control chars,
/// trims, and enforces `MAX_SESSION_TITLE_LEN` (100 chars).
pub fn sanitize_session_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || c.is_whitespace() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_SESSION_TITLE_LEN {
        collapsed
    } else {
        collapsed.chars().take(MAX_SESSION_TITLE_LEN).collect()
    }
}

/// Returns true if the character is in CJK / Hangul / Hiragana / Katakana Unicode blocks.
pub fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3040..=0x309F // Hiragana
            | 0x30A0..=0x30FF // Katakana
            | 0x3400..=0x4DBF // CJK Unified Ideographs Extension A
            | 0x4E00..=0x9FFF // CJK Unified Ideographs
            | 0xAC00..=0xD7AF // Hangul Syllables
            | 0xF900..=0xFAFF // CJK Compatibility Ideographs
            | 0x20000..=0x2A6DF // CJK Extension B
    )
}

pub fn has_cjk(query: &str) -> bool {
    query.chars().any(is_cjk_char)
}

/// Returns the longest contiguous CJK character run length in `query`.
pub fn max_cjk_run_len(query: &str) -> usize {
    let mut best = 0usize;
    let mut cur = 0usize;
    for ch in query.chars() {
        if is_cjk_char(ch) {
            cur += 1;
            best = best.max(cur);
        } else {
            cur = 0;
        }
    }
    best
}

/// Sanitizes a user search string into a safe FTS5 MATCH expression by quoting tokens
/// (preserving explicit `OR` operators between tokens).
pub fn sanitize_fts5_query(query: &str) -> String {
    let tokens: Vec<&str> = query.split_whitespace().collect();
    if tokens.is_empty() {
        return String::new();
    }
    let mut parts = Vec::with_capacity(tokens.len());
    for (idx, tok) in tokens.iter().enumerate() {
        if *tok == "OR" && idx > 0 && idx + 1 < tokens.len() {
            parts.push("OR".to_string());
            continue;
        }
        let escaped = tok.replace('"', "\"\"");
        parts.push(format!("\"{escaped}\""));
    }
    parts.join(" ")
}

/// Escapes `%`, `_`, and `\` for SQLite `LIKE ... ESCAPE '\'`.
pub fn escape_like_pattern(query: &str) -> String {
    let mut out = String::with_capacity(query.len() + 2);
    out.push('%');
    for ch in query.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out.push('%');
    out
}
