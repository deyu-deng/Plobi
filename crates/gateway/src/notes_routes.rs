//! Generic Markdown vault routes for the self-contained `note` plugin.
//!
//! Stores plain Markdown files under `<PLOBI_HOME>/data/note/notes/` (the
//! same directory declared in `plugins/note/plugin.json` and used by
//! `plugins/note` via `plobi mcp note`). Has zero coupling to any legacy brain or
//! `MIND_ROOT` service.

use crate::http_util::extract_single_segment;
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const NOTES_PREFIX: &str = "Notes/";

fn ok_env(data: Value) -> (StatusCode, Value) {
    (StatusCode::OK, json!({ "ok": true, "data": data }))
}

fn err_env(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Value) {
    (status, json!({ "ok": false, "error": msg.into() }))
}

fn notes_root(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("data")
        .join("note")
        .join("notes")
}

fn ensure_notes_root(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("failed to create notes root: {e}"))
}

/// Normalizes a logical note path like `Notes/foo/bar.md` or `foo/bar.md` into
/// a safe relative path under the notes root (rejecting traversal / absolute).
fn normalize_rel_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed
        .strip_prefix(NOTES_PREFIX)
        .or_else(|| trimmed.strip_prefix("notes/"))
        .unwrap_or(&trimmed)
        .trim_start_matches('/');
    if stripped.is_empty() {
        return Err("note path must not be empty".to_string());
    }
    let with_ext = if stripped.to_ascii_lowercase().ends_with(".md") {
        stripped.to_string()
    } else {
        format!("{stripped}.md")
    };
    let p = Path::new(&with_ext);
    let mut parts = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(s) => {
                let seg = s.to_string_lossy();
                if seg.starts_with('.') {
                    return Err("hidden path segments are not allowed".to_string());
                }
                parts.push(seg.into_owned());
            }
            Component::CurDir => {}
            _ => return Err("invalid note path segment".to_string()),
        }
    }
    if parts.is_empty() {
        return Err("note path must not be empty".to_string());
    }
    Ok(parts.join("/"))
}

fn logical_path(rel: &str) -> String {
    format!("{NOTES_PREFIX}{rel}")
}

fn resolve_note_fs_path(root: &Path, raw: &str) -> Result<(String, PathBuf), String> {
    let rel = normalize_rel_path(raw)?;
    Ok((rel.clone(), root.join(&rel)))
}

#[derive(Debug, Default)]
struct Frontmatter {
    title: Option<String>,
    topic: Option<String>,
    tags: Vec<String>,
    belongs: Vec<String>,
    updated: Option<String>,
    body_start: usize,
}

fn parse_inline_list(val: &str) -> Vec<String> {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    inner
        .split(',')
        .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn parse_frontmatter(text: &str) -> Frontmatter {
    let mut fm = Frontmatter::default();
    let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return fm;
    };
    let header_offset = text.len() - rest.len();
    let mut pos = 0usize;
    let mut end_byte = None;
    let mut active_list_key: Option<&str> = None;

    for line in rest.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        if stripped == "---" {
            end_byte = Some(header_offset + pos + line.len());
            break;
        }
        if let Some(item) = stripped.trim_start().strip_prefix("- ") {
            let val = item.trim().trim_matches('"').trim_matches('\'');
            if !val.is_empty() {
                match active_list_key {
                    Some("tags") => fm.tags.push(val.to_string()),
                    Some("belongs") => fm.belongs.push(val.to_string()),
                    _ => {}
                }
            }
            pos += line.len();
            continue;
        }
        active_list_key = None;
        if let Some((k, v)) = stripped.split_once(':') {
            let key = k.trim();
            let val = v.trim().trim_matches('"').trim_matches('\'');
            match key {
                "title" if !val.is_empty() => fm.title = Some(val.to_string()),
                "topic" if !val.is_empty() => fm.topic = Some(val.to_string()),
                "updated" if !val.is_empty() => fm.updated = Some(val.to_string()),
                "tags" => {
                    if val.is_empty() {
                        active_list_key = Some("tags");
                    } else {
                        fm.tags.extend(parse_inline_list(val));
                    }
                }
                "belongs" => {
                    if val.is_empty() {
                        active_list_key = Some("belongs");
                    } else {
                        fm.belongs.extend(parse_inline_list(val));
                    }
                }
                _ => {}
            }
        }
        pos += line.len();
    }
    if let Some(end) = end_byte {
        fm.body_start = end;
    } else {
        fm = Frontmatter::default();
    }
    fm
}

fn derive_title(rel: &str, fm: &Frontmatter, body: &str) -> String {
    if let Some(t) = &fm.title {
        if !t.trim().is_empty() {
            return t.trim().to_string();
        }
    }
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(h) = trimmed.strip_prefix("# ") {
            let heading = h.trim();
            if !heading.is_empty() {
                return heading.to_string();
            }
        }
    }
    Path::new(rel)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.to_string())
}

fn derive_topic(rel: &str, fm: &Frontmatter) -> String {
    if let Some(t) = &fm.topic {
        if !t.trim().is_empty() {
            return t.trim().to_string();
        }
    }
    rel.split_once('/')
        .map(|(dir, _)| dir.to_string())
        .unwrap_or_default()
}

fn derive_excerpt(body: &str) -> String {
    let mut out = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(trimmed);
        if out.chars().count() >= 140 {
            break;
        }
    }
    if out.chars().count() > 140 {
        let s: String = out.chars().take(140).collect();
        format!("{s}…")
    } else {
        out
    }
}

fn format_modified(path: &Path) -> String {
    let secs = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if secs == 0 {
        return String::new();
    }
    // Howard Hinnant's civil_from_days (zero external dependencies)
    let z = (secs / 86_400) as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[derive(Debug, Clone, Serialize)]
struct NoteMeta {
    path: String,
    #[serde(rename = "fsPath")]
    fs_path: String,
    title: String,
    topic: String,
    tags: Vec<String>,
    belongs: Vec<String>,
    updated: String,
    chars: usize,
    excerpt: String,
}

fn scan_markdown_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            scan_markdown_files(root, &path, out);
        } else if ft.is_file() && name.to_ascii_lowercase().ends_with(".md") {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                out.push((rel_str, path));
            }
        }
    }
}

fn load_note_meta(rel: &str, fs_path: &Path) -> Option<(NoteMeta, String, bool)> {
    let text = fs::read_to_string(fs_path).ok()?;
    let fm = parse_frontmatter(&text);
    let has_fm = fm.body_start > 0;
    let body = &text[fm.body_start..];
    let title = derive_title(rel, &fm, body);
    let topic = derive_topic(rel, &fm);
    let updated = fm
        .updated
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format_modified(fs_path));
    let meta = NoteMeta {
        path: logical_path(rel),
        fs_path: fs_path.to_string_lossy().into_owned(),
        title,
        topic,
        tags: fm.tags,
        belongs: fm.belongs,
        updated,
        chars: text.chars().count(),
        excerpt: derive_excerpt(body),
    };
    Some((meta, text, has_fm))
}

fn extract_wikilinks(text: &str) -> Vec<String> {
    let mut links = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 3 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            if let Some(rel_end) = text[i + 2..].find("]]") {
                let raw = text[i + 2..i + 2 + rel_end].trim();
                let target = raw
                    .split('|')
                    .next()
                    .unwrap_or("")
                    .split('#')
                    .next()
                    .unwrap_or("")
                    .trim();
                if !target.is_empty() {
                    links.push(target.to_string());
                }
                i = i + 2 + rel_end + 2;
                continue;
            }
        }
        i += 1;
    }
    links
}

fn resolve_wikilink_target(
    target: &str,
    by_logical: &BTreeMap<String, String>,
    by_stem: &BTreeMap<String, String>,
    by_title: &BTreeMap<String, String>,
) -> Option<String> {
    let t = target.trim();
    if let Some(found) = by_logical.get(&t.to_ascii_lowercase()) {
        return Some(found.clone());
    }
    if let Ok(norm) = normalize_rel_path(t) {
        let lp = logical_path(&norm).to_ascii_lowercase();
        if let Some(found) = by_logical.get(&lp) {
            return Some(found.clone());
        }
    }
    if let Some(found) = by_stem.get(&t.to_ascii_lowercase()) {
        return Some(found.clone());
    }
    by_title.get(&t.to_ascii_lowercase()).cloned()
}

#[derive(Deserialize)]
struct SaveNotePayload {
    text: String,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    create: bool,
}

#[derive(Deserialize)]
struct RenameNotePayload {
    path: String,
    name: String,
}

#[derive(Deserialize)]
struct DeleteNotePayload {
    path: String,
}

fn now_stamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn excerpt_around(text: &str, needle_lower: &str) -> String {
    let lower = text.to_lowercase();
    let Some(byte_pos) = lower.find(needle_lower) else {
        return derive_excerpt(text);
    };
    let chars: Vec<char> = text.chars().collect();
    let char_pos = text[..byte_pos].chars().count();
    let start = char_pos.saturating_sub(40);
    let end = (char_pos + needle_lower.chars().count() + 80).min(chars.len());
    let slice: String = chars[start..end].iter().collect();
    let clean = slice.replace('\n', " ").trim().to_string();
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < chars.len() { "…" } else { "" };
    format!("{prefix}{clean}{suffix}")
}

fn handle_list_notes(
    query: &BTreeMap<String, String>,
    state: &GatewayState,
) -> (StatusCode, Value) {
    let root = notes_root(state);
    if let Err(err) = ensure_notes_root(&root) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    let q_lower = query
        .get("q")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());

    let mut files = Vec::new();
    scan_markdown_files(&root, &root, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let scanned = files.len();
    let mut notes = Vec::new();
    let mut topic_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut tag_set: BTreeSet<String> = BTreeSet::new();

    for (rel, fs_path) in &files {
        if let Some((mut meta, text, _)) = load_note_meta(rel, fs_path) {
            if let Some(ref ql) = q_lower {
                let tag_hit = meta.tags.iter().any(|t| t.to_lowercase().contains(ql));
                let title_hit = meta.title.to_lowercase().contains(ql);
                let path_hit = meta.path.to_lowercase().contains(ql);
                let body_hit = text.to_lowercase().contains(ql);
                if !tag_hit && !title_hit && !path_hit && !body_hit {
                    continue;
                }
                if !title_hit && !path_hit && body_hit {
                    meta.excerpt = excerpt_around(&text, ql);
                }
            }
            if !meta.topic.is_empty() {
                *topic_counts.entry(meta.topic.clone()).or_insert(0) += 1;
            }
            for tag in &meta.tags {
                tag_set.insert(tag.clone());
            }
            notes.push(meta);
        }
    }
    notes.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.path.cmp(&b.path)));
    let listed = notes.len();
    let topics: Vec<Value> = topic_counts
        .into_iter()
        .map(|(name, count)| json!({ "name": name, "count": count }))
        .collect();
    let tags: Vec<String> = tag_set.into_iter().collect();

    ok_env(json!({
        "root": root.to_string_lossy(),
        "notes": notes,
        "topics": topics,
        "tags": tags,
        "totals": {
            "scanned": scanned,
            "listed": listed,
            "skipped": scanned.saturating_sub(listed),
        }
    }))
}

fn handle_get_note(query: &BTreeMap<String, String>, state: &GatewayState) -> (StatusCode, Value) {
    let Some(raw) = query.get("path") else {
        return err_env(StatusCode::BAD_REQUEST, "missing query parameter 'path'");
    };
    let root = notes_root(state);
    let (rel, fs_path) = match resolve_note_fs_path(&root, raw) {
        Ok(pair) => pair,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    let Ok(text) = fs::read_to_string(&fs_path) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("note not found: {}", logical_path(&rel)),
        );
    };
    ok_env(json!({
        "path": logical_path(&rel),
        "fsPath": fs_path.to_string_lossy(),
        "text": text,
        "chars": text.chars().count(),
    }))
}

fn handle_save_note(
    query: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> (StatusCode, Value) {
    let Some(raw) = query.get("path") else {
        return err_env(StatusCode::BAD_REQUEST, "missing query parameter 'path'");
    };
    let Ok(payload) = serde_json::from_slice::<SaveNotePayload>(body) else {
        return err_env(StatusCode::BAD_REQUEST, "invalid note save json");
    };
    let root = notes_root(state);
    if let Err(err) = ensure_notes_root(&root) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    let (rel, fs_path) = match resolve_note_fs_path(&root, raw) {
        Ok(pair) => pair,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    let exists = fs_path.exists();
    if !payload.create && !exists {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("note not found: {}", logical_path(&rel)),
        );
    }
    if !payload.create && exists {
        if let Some(base) = payload.base.as_deref() {
            if !base.is_empty() {
                if let Ok(current) = fs::read_to_string(&fs_path) {
                    if current != base {
                        return err_env(
                            StatusCode::CONFLICT,
                            "note was modified externally; reload before saving",
                        );
                    }
                }
            }
        }
    }
    if let Some(parent) = fs_path.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
        }
    }
    let bytes = payload.text.as_bytes();
    if let Err(err) = plobi_fs::write_buffer_atomic(fs_path.to_string_lossy().to_string(), bytes) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    ok_env(json!({
        "path": logical_path(&rel),
        "fsPath": fs_path.to_string_lossy(),
        "bytes": bytes.len(),
        "created": !exists,
        "committed": false,
        "commit": "",
        "detail": "",
    }))
}

fn handle_note_links(state: &GatewayState) -> (StatusCode, Value) {
    let root = notes_root(state);
    let _ = ensure_notes_root(&root);
    let mut files = Vec::new();
    scan_markdown_files(&root, &root, &mut files);

    let mut metas = Vec::new();
    let mut by_logical: BTreeMap<String, String> = BTreeMap::new();
    let mut by_stem: BTreeMap<String, String> = BTreeMap::new();
    let mut by_title: BTreeMap<String, String> = BTreeMap::new();
    let mut titles: BTreeMap<String, String> = BTreeMap::new();

    for (rel, fs_path) in &files {
        if let Some((meta, text, _)) = load_note_meta(rel, fs_path) {
            by_logical.insert(meta.path.to_ascii_lowercase(), meta.path.clone());
            if let Some(stem) = Path::new(rel).file_stem() {
                by_stem.insert(
                    stem.to_string_lossy().to_ascii_lowercase(),
                    meta.path.clone(),
                );
            }
            by_title.insert(meta.title.to_ascii_lowercase(), meta.path.clone());
            titles.insert(meta.path.clone(), meta.title.clone());
            metas.push((meta, text));
        }
    }

    let mut links_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut backlinks_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut total_links = 0usize;

    for (meta, text) in &metas {
        let mut out_targets = Vec::new();
        let mut seen = BTreeSet::new();
        for raw_target in extract_wikilinks(text) {
            let resolved = resolve_wikilink_target(&raw_target, &by_logical, &by_stem, &by_title);
            let display = resolved.clone().unwrap_or(raw_target);
            if seen.insert(display.clone()) {
                total_links += 1;
                out_targets.push(display);
                if let Some(ref target_logical) = resolved {
                    if target_logical != &meta.path {
                        backlinks_map
                            .entry(target_logical.clone())
                            .or_default()
                            .push(meta.path.clone());
                    }
                }
            }
        }
        if !out_targets.is_empty() {
            links_map.insert(meta.path.clone(), out_targets);
        }
    }

    ok_env(json!({
        "backlinks": backlinks_map,
        "links": links_map,
        "titles": titles,
        "totals": {
            "links": total_links,
            "notes": metas.len(),
        }
    }))
}

fn handle_rename_note(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let Ok(payload) = serde_json::from_slice::<RenameNotePayload>(body) else {
        return err_env(StatusCode::BAD_REQUEST, "invalid rename note json");
    };
    let root = notes_root(state);
    let (old_rel, old_fs) = match resolve_note_fs_path(&root, &payload.path) {
        Ok(pair) => pair,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    if !old_fs.exists() {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("note not found: {}", logical_path(&old_rel)),
        );
    }
    let clean_name = payload.name.trim().trim_end_matches(".md").trim();
    if clean_name.is_empty() || clean_name.contains('/') || clean_name.contains('\\') {
        return err_env(StatusCode::BAD_REQUEST, "invalid new note name");
    }
    let new_rel = match Path::new(&old_rel).parent() {
        Some(parent) if !parent.as_os_str().is_empty() => {
            format!(
                "{}/{clean_name}.md",
                parent.to_string_lossy().replace('\\', "/")
            )
        }
        _ => format!("{clean_name}.md"),
    };
    let new_fs = root.join(&new_rel);
    if new_fs.exists() && new_fs != old_fs {
        return err_env(
            StatusCode::CONFLICT,
            format!("note already exists: {}", logical_path(&new_rel)),
        );
    }
    if let Err(err) = fs::rename(&old_fs, &new_fs) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }

    let old_logical = logical_path(&old_rel);
    let new_logical = logical_path(&new_rel);
    let old_stem = Path::new(&old_rel)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut changed = vec![new_logical.clone()];

    if !old_stem.is_empty() && old_stem != clean_name {
        let mut files = Vec::new();
        scan_markdown_files(&root, &root, &mut files);
        let needle_plain = format!("[[{old_stem}]]");
        let needle_pipe = format!("[[{old_stem}|");
        for (rel, fs_path) in files {
            if fs_path == new_fs {
                continue;
            }
            if let Ok(content) = fs::read_to_string(&fs_path) {
                if content.contains(&needle_plain) || content.contains(&needle_pipe) {
                    let updated = content
                        .replace(&needle_plain, &format!("[[{clean_name}]]"))
                        .replace(&needle_pipe, &format!("[[{clean_name}|"));
                    if plobi_fs::write_buffer_atomic(
                        fs_path.to_string_lossy().to_string(),
                        updated.as_bytes(),
                    )
                    .is_ok()
                    {
                        changed.push(logical_path(&rel));
                    }
                }
            }
        }
    }

    ok_env(json!({
        "path": old_logical,
        "new_path": new_logical,
        "changed": changed,
    }))
}

fn handle_delete_note(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let Ok(payload) = serde_json::from_slice::<DeleteNotePayload>(body) else {
        return err_env(StatusCode::BAD_REQUEST, "invalid delete note json");
    };
    let root = notes_root(state);
    let (rel, fs_path) = match resolve_note_fs_path(&root, &payload.path) {
        Ok(pair) => pair,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    if !fs_path.exists() {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("note not found: {}", logical_path(&rel)),
        );
    }
    let trash_dir = root.join(".trash");
    if let Err(err) = fs::create_dir_all(&trash_dir) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }
    let file_name = fs_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "note.md".to_string());
    let dest = trash_dir.join(format!("{}-{file_name}", now_stamp()));
    if let Err(err) = fs::rename(&fs_path, &dest) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }
    ok_env(json!({
        "path": logical_path(&rel),
        "trash": dest.to_string_lossy(),
    }))
}

fn handle_agent_notes(agent_id: &str, state: &GatewayState) -> (StatusCode, Value) {
    let root = notes_root(state);
    let _ = ensure_notes_root(&root);
    let mut files = Vec::new();
    scan_markdown_files(&root, &root, &mut files);

    let known_agents: BTreeSet<String> = plobi_runtime::load_roster(&plobi_home_for_state(state))
        .into_iter()
        .map(|a| a.id.to_ascii_lowercase())
        .collect();

    let target_agent = agent_id.trim().to_ascii_lowercase();
    let mut notes = Vec::new();
    let mut with_frontmatter = 0usize;
    let mut unknown_belongs: BTreeSet<String> = BTreeSet::new();

    for (rel, fs_path) in &files {
        if let Some((meta, _, has_fm)) = load_note_meta(rel, fs_path) {
            if has_fm {
                with_frontmatter += 1;
            }
            let mut matched = false;
            for b in &meta.belongs {
                let bl = b.trim().to_ascii_lowercase();
                if bl == target_agent {
                    matched = true;
                } else if !known_agents.is_empty() && !known_agents.contains(&bl) {
                    unknown_belongs.insert(b.clone());
                }
            }
            if matched {
                notes.push(meta);
            }
        }
    }
    notes.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.path.cmp(&b.path)));
    let max_notes = 200usize;
    let truncated = notes.len() > max_notes;
    if truncated {
        notes.truncate(max_notes);
    }

    ok_env(json!({
        "agent": agent_id,
        "notes": notes,
        "totals": {
            "scanned": files.len(),
            "with_frontmatter": with_frontmatter,
        },
        "note_roots": [root.to_string_lossy()],
        "unknown_belongs": unknown_belongs.into_iter().collect::<Vec<_>>(),
        "budget": {
            "truncated": truncated,
        }
    }))
}

#[derive(Deserialize)]
struct TrashIdPayload {
    id: String,
}

fn validate_trash_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty()
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.starts_with('.')
    {
        return Err("invalid trash item id".to_string());
    }
    Ok(id.to_string())
}

fn strip_trash_prefix(id: &str) -> String {
    if let Some((prefix, rest)) = id.split_once('-') {
        if !rest.is_empty() && prefix.chars().all(|c| c.is_ascii_digit()) {
            return rest.to_string();
        }
    }
    id.to_string()
}

fn handle_list_trash(state: &GatewayState) -> (StatusCode, Value) {
    let trash_dir = notes_root(state).join(".trash");
    let Ok(entries) = fs::read_dir(&trash_dir) else {
        return ok_env(json!({ "items": [] }));
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        if !id.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        let path = entry.path();
        let name = strip_trash_prefix(&id);
        let chars = fs::read_to_string(&path)
            .map(|t| t.chars().count())
            .unwrap_or(0);
        let deleted_at = format_modified(&path);
        items.push(json!({
            "id": id,
            "name": name,
            "path": logical_path(&name),
            "deletedAt": deleted_at,
            "chars": chars,
        }));
    }
    items.sort_by(|a, b| {
        b["id"]
            .as_str()
            .unwrap_or("")
            .cmp(a["id"].as_str().unwrap_or(""))
    });
    ok_env(json!({ "items": items }))
}

fn handle_restore_trash(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let Ok(payload) = serde_json::from_slice::<TrashIdPayload>(body) else {
        return err_env(StatusCode::BAD_REQUEST, "invalid restore trash json");
    };
    let id = match validate_trash_id(&payload.id) {
        Ok(v) => v,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    let root = notes_root(state);
    let src = root.join(".trash").join(&id);
    if !src.exists() {
        return err_env(StatusCode::NOT_FOUND, format!("trash item not found: {id}"));
    }
    let original_name = strip_trash_prefix(&id);
    let mut dest_rel = original_name.clone();
    let mut dest = root.join(&dest_rel);
    if dest.exists() {
        let stem = Path::new(&original_name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "note".to_string());
        dest_rel = format!("{stem}-restored-{}.md", now_stamp());
        dest = root.join(&dest_rel);
    }
    if let Err(err) = fs::rename(&src, &dest) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }
    ok_env(json!({
        "id": id,
        "path": logical_path(&dest_rel),
        "fsPath": dest.to_string_lossy(),
    }))
}

fn handle_purge_trash(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let Ok(payload) = serde_json::from_slice::<TrashIdPayload>(body) else {
        return err_env(StatusCode::BAD_REQUEST, "invalid purge trash json");
    };
    let id = match validate_trash_id(&payload.id) {
        Ok(v) => v,
        Err(err) => return err_env(StatusCode::BAD_REQUEST, err),
    };
    let src = notes_root(state).join(".trash").join(&id);
    if !src.exists() {
        return err_env(StatusCode::NOT_FOUND, format!("trash item not found: {id}"));
    }
    if let Err(err) = fs::remove_file(&src) {
        return err_env(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }
    ok_env(json!({
        "id": id,
        "deleted": true,
    }))
}

pub fn dispatch_notes_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    if method == Method::GET && path == "/api/surface/notes" {
        return Some(handle_list_notes(query_map, state));
    }
    if method == Method::GET && path == "/api/surface/notes/content" {
        return Some(handle_get_note(query_map, state));
    }
    if method == Method::PUT && path == "/api/surface/notes/content" {
        return Some(handle_save_note(query_map, body, state));
    }
    if method == Method::GET && path == "/api/surface/notes/links" {
        return Some(handle_note_links(state));
    }
    if method == Method::GET && path == "/api/surface/notes/trash" {
        return Some(handle_list_trash(state));
    }
    if method == Method::POST && path == "/api/surface/notes/trash/restore" {
        return Some(handle_restore_trash(body, state));
    }
    if method == Method::POST && path == "/api/surface/notes/trash/purge" {
        return Some(handle_purge_trash(body, state));
    }
    if method == Method::POST && path == "/api/surface/notes/rename" {
        return Some(handle_rename_note(body, state));
    }
    if method == Method::POST && path == "/api/surface/notes/delete" {
        return Some(handle_delete_note(body, state));
    }
    if method == Method::GET {
        if let Some(agent_id) = extract_single_segment(path, "/api/agents/", "/notes") {
            return Some(handle_agent_notes(&agent_id, state));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    fn test_state(name: &str) -> (GatewayState, PathBuf) {
        let tmp =
            std::env::temp_dir().join(format!("plobi-notes-gw-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        (state, tmp)
    }

    #[test]
    fn notes_crud_links_agent_filter_and_trash_delete() {
        let (state, tmp) = test_state("crud");
        let empty_q = BTreeMap::new();

        // Empty agent notes returns 200 (never 404).
        let (st, resp) = dispatch_notes_route(
            &Method::GET,
            "/api/agents/plobi-agent/notes",
            &empty_q,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(resp["ok"], true);
        assert_eq!(resp["data"]["notes"].as_array().unwrap().len(), 0);

        // Create two notes.
        let mut q1 = BTreeMap::new();
        q1.insert("path".to_string(), "Notes/alpha.md".to_string());
        let b1 = serde_json::to_vec(&json!({
            "create": true,
            "text": "---\ntitle: Alpha\ntags: [arch, notes]\nbelongs: [plobi-agent]\n---\n\nSee [[beta]].\n"
        }))
        .unwrap();
        let (st, saved1) =
            dispatch_notes_route(&Method::PUT, "/api/surface/notes/content", &q1, &b1, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(saved1["data"]["created"], true);

        let mut q2 = BTreeMap::new();
        q2.insert("path".to_string(), "Notes/beta.md".to_string());
        let b2 = serde_json::to_vec(&json!({
            "create": true,
            "text": "# Beta\n\nSecond note.\n"
        }))
        .unwrap();
        let (st, _) =
            dispatch_notes_route(&Method::PUT, "/api/surface/notes/content", &q2, &b2, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);

        // List returns both notes.
        let (st, list) =
            dispatch_notes_route(&Method::GET, "/api/surface/notes", &empty_q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list["data"]["totals"]["listed"], 2);

        // Conflict detection when base mismatches disk.
        let conflict = serde_json::to_vec(&json!({
            "create": false,
            "base": "stale text",
            "text": "new text"
        }))
        .unwrap();
        let (st, _) = dispatch_notes_route(
            &Method::PUT,
            "/api/surface/notes/content",
            &q1,
            &conflict,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::CONFLICT);

        // Agent filter returns only alpha.
        let (st, agent_notes) = dispatch_notes_route(
            &Method::GET,
            "/api/agents/plobi-agent/notes",
            &empty_q,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let arr = agent_notes["data"]["notes"].as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["title"], "Alpha");

        // Wikilink graph resolves alpha -> beta backlink.
        let (st, graph) = dispatch_notes_route(
            &Method::GET,
            "/api/surface/notes/links",
            &empty_q,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            graph["data"]["backlinks"]["Notes/beta.md"][0],
            "Notes/alpha.md"
        );

        // Rename beta -> gamma rewrites link inside alpha.
        let ren = serde_json::to_vec(&json!({ "path": "Notes/beta.md", "name": "gamma" })).unwrap();
        let (st, ren_resp) = dispatch_notes_route(
            &Method::POST,
            "/api/surface/notes/rename",
            &empty_q,
            &ren,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ren_resp["data"]["new_path"], "Notes/gamma.md");
        assert_eq!(ren_resp["data"]["changed"].as_array().unwrap().len(), 2);

        let (st, alpha_after) =
            dispatch_notes_route(&Method::GET, "/api/surface/notes/content", &q1, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(alpha_after["data"]["text"]
            .as_str()
            .unwrap()
            .contains("[[gamma]]"));

        // Delete moves note to .trash/.
        let del = serde_json::to_vec(&json!({ "path": "Notes/gamma.md" })).unwrap();
        let (st, del_resp) = dispatch_notes_route(
            &Method::POST,
            "/api/surface/notes/delete",
            &empty_q,
            &del,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(Path::new(del_resp["data"]["trash"].as_str().unwrap()).exists());

        // Reject traversal paths.
        let mut q_bad = BTreeMap::new();
        q_bad.insert("path".to_string(), "../secret.md".to_string());
        let (st, _) = dispatch_notes_route(
            &Method::GET,
            "/api/surface/notes/content",
            &q_bad,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let _ = fs::remove_dir_all(&tmp);
    }
}
