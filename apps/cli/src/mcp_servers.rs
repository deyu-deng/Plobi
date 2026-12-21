use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const PROTOCOL_VERSION: &str = "2024-11-05";

const VALID_AGENDA_STATUSES: &[&str] = &[
    "pending",
    "confirmed",
    "in_progress",
    "done",
    "dismissed",
    "cancelled",
];

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn format_utc_iso(time: SystemTime) -> String {
    let secs = time
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil_from_days algorithm (UTC Gregorian date).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}+00:00")
}

fn home_dir() -> PathBuf {
    dirs::home_dir()
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn text_result(payload: &Value, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": payload.to_string() }],
        "isError": is_error,
    })
}

fn run_stdio_loop(
    server_name: &str,
    server_version: &str,
    tools: &Value,
    mut handle_call: impl FnMut(&str, &Value) -> Value,
) -> i32 {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => {
                let resp = json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": "Parse error" }
                });
                let _ = writeln!(out, "{resp}");
                let _ = out.flush();
                continue;
            }
        };

        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let req_id = req.get("id").cloned();
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        let resp = match method {
            "notifications/initialized" => None,
            "initialize" => Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": server_name,
                        "version": server_version,
                    }
                }
            })),
            "tools/list" => Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": { "tools": tools }
            })),
            "tools/call" => {
                let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let args = params
                    .get("arguments")
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let result = handle_call(name, &args);
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": result,
                }))
            }
            "ping" => Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {}
            })),
            _ if req_id.is_none() || req_id.as_ref().is_some_and(|v| v.is_null()) => None,
            _ => Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            })),
        };

        if let Some(msg) = resp {
            if writeln!(out, "{msg}").is_err() || out.flush().is_err() {
                break;
            }
        }
    }
    0
}

// ---------------------------------------------------------------------------
// Agenda MCP server (`plobi mcp agenda`)
// ---------------------------------------------------------------------------

fn agenda_items_path() -> PathBuf {
    if let Ok(home) = std::env::var("PLOBI_HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("agenda").join("items.json");
        }
    }
    if let Ok(data_dir) = std::env::var("PLOBI_PLUGIN_DATA_DIR") {
        let trimmed = data_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("items.json");
        }
    }
    home_dir().join(".plobi").join("agenda").join("items.json")
}

fn agenda_load_items(path: &Path) -> Vec<Value> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<Value>>(&raw).unwrap_or_default()
}

fn agenda_save_items(path: &Path, items: &[Value]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp");
    let content = format!(
        "{}\n",
        serde_json::to_string_pretty(items).unwrap_or_else(|_| "[]".to_string())
    );
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)
}

fn agenda_tools() -> Value {
    json!([
        {
            "name": "agenda_read",
            "description": "List or search agenda items (optionally filtered by status or keyword).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "description": "Optional filter: pending, confirmed, in_progress, done, dismissed, cancelled."
                    },
                    "query": {
                        "type": "string",
                        "description": "Optional case-insensitive keyword matched against title and notes."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum number of items to return (default 50)."
                    }
                }
            }
        },
        {
            "name": "agenda_write",
            "description": "Create, update, confirm, complete, dismiss, or delete an agenda item.",
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["create", "update", "confirm", "complete", "dismiss", "delete"]
                    },
                    "id": { "type": "string", "description": "Agenda item id (required except for create)." },
                    "title": { "type": "string" },
                    "notes": { "type": "string" },
                    "due_at": { "type": "string" },
                    "status": { "type": "string" }
                }
            }
        }
    ])
}

fn handle_agenda_call(path: &Path, name: &str, args: &Value) -> Value {
    if name == "agenda_read" {
        let status_filter = args
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let query = args
            .get("query")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let limit = args
            .get("limit")
            .and_then(|v| v.as_i64())
            .unwrap_or(50)
            .clamp(1, 200) as usize;

        let mut items = agenda_load_items(path);
        if !status_filter.is_empty() {
            items.retain(|it| it.get("status").and_then(|s| s.as_str()) == Some(status_filter));
        }
        if !query.is_empty() {
            items.retain(|it| {
                let title = it
                    .get("title")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let notes = it
                    .get("notes")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                title.contains(&query) || notes.contains(&query)
            });
        }
        items.truncate(limit);
        return text_result(&json!({ "count": items.len(), "items": items }), false);
    }

    if name == "agenda_write" {
        let action = args
            .get("action")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let now = now_epoch_secs();
        let mut items = agenda_load_items(path);

        if action == "create" {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if title.is_empty() {
                return text_result(&json!({ "error": "title is required for create" }), true);
            }
            let explicit_id = args
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let item_id = if explicit_id.is_empty() {
                format!("ag-{now}-{}", items.len() + 1)
            } else {
                explicit_id.to_string()
            };
            let notes = args
                .get("notes")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let due_at = args.get("due_at").cloned().unwrap_or(Value::Null);
            let item = json!({
                "id": item_id,
                "title": title,
                "notes": notes,
                "status": "pending",
                "due_at": due_at,
                "created_at": now,
                "updated_at": now,
            });
            items.retain(|it| it.get("id").and_then(|s| s.as_str()) != Some(&item_id));
            items.push(item.clone());
            if let Err(err) = agenda_save_items(path, &items) {
                return text_result(&json!({ "error": format!("failed to save: {err}") }), true);
            }
            return text_result(&json!({ "ok": true, "item": item }), false);
        }

        let item_id = args
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if item_id.is_empty() {
            return text_result(
                &json!({ "error": format!("id is required for action '{action}'") }),
                true,
            );
        }

        if action == "delete" {
            let before = items.len();
            items.retain(|it| it.get("id").and_then(|s| s.as_str()) != Some(item_id));
            if items.len() == before {
                return text_result(
                    &json!({ "error": format!("agenda item '{item_id}' not found") }),
                    true,
                );
            }
            if let Err(err) = agenda_save_items(path, &items) {
                return text_result(&json!({ "error": format!("failed to save: {err}") }), true);
            }
            return text_result(&json!({ "ok": true, "deleted": item_id }), false);
        }

        let Some(target) = items
            .iter_mut()
            .find(|it| it.get("id").and_then(|s| s.as_str()) == Some(item_id))
        else {
            return text_result(
                &json!({ "error": format!("agenda item '{item_id}' not found") }),
                true,
            );
        };

        let Some(obj) = target.as_object_mut() else {
            return text_result(&json!({ "error": "corrupted agenda item" }), true);
        };

        match action {
            "confirm" => {
                obj.insert("status".into(), json!("confirmed"));
            }
            "complete" => {
                obj.insert("status".into(), json!("done"));
            }
            "dismiss" => {
                obj.insert("status".into(), json!("dismissed"));
            }
            "update" => {
                if let Some(title) = args.get("title").and_then(|v| v.as_str()) {
                    let t = title.trim();
                    if !t.is_empty() {
                        obj.insert("title".into(), json!(t));
                    }
                }
                if let Some(notes) = args.get("notes") {
                    let n = notes.as_str().unwrap_or("").to_string();
                    obj.insert("notes".into(), json!(n));
                }
                if let Some(due_at) = args.get("due_at") {
                    obj.insert("due_at".into(), due_at.clone());
                }
                if let Some(status) = args.get("status").and_then(|v| v.as_str()) {
                    let st = status.trim();
                    if !VALID_AGENDA_STATUSES.contains(&st) {
                        return text_result(
                            &json!({ "error": format!("invalid status '{st}'") }),
                            true,
                        );
                    }
                    obj.insert("status".into(), json!(st));
                }
            }
            _ => {
                return text_result(
                    &json!({ "error": format!("unsupported action '{action}'") }),
                    true,
                );
            }
        }
        obj.insert("updated_at".into(), json!(now));
        let updated = target.clone();
        if let Err(err) = agenda_save_items(path, &items) {
            return text_result(&json!({ "error": format!("failed to save: {err}") }), true);
        }
        return text_result(&json!({ "ok": true, "item": updated }), false);
    }

    text_result(&json!({ "error": format!("unknown tool '{name}'") }), true)
}

pub fn run_agenda() -> i32 {
    let path = agenda_items_path();
    let tools = agenda_tools();
    run_stdio_loop("plobi-agenda", "0.2.0", &tools, |name, args| {
        handle_agenda_call(&path, name, args)
    })
}

// ---------------------------------------------------------------------------
// Note MCP server (`plobi mcp note`)
// ---------------------------------------------------------------------------

fn notes_root() -> PathBuf {
    let base = if let Ok(data_dir) = std::env::var("PLOBI_PLUGIN_DATA_DIR") {
        let trimmed = data_dir.trim();
        if !trimmed.is_empty() {
            PathBuf::from(trimmed)
        } else {
            default_note_base()
        }
    } else {
        default_note_base()
    };
    let notes = base.join("notes");
    let _ = fs::create_dir_all(&notes);
    notes
}

fn default_note_base() -> PathBuf {
    let home = std::env::var("PLOBI_HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".plobi"));
    home.join("data").join("note")
}

fn safe_note_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let mut cleaned = rel.trim().trim_start_matches('/').to_string();
    if let Some(rest) = cleaned.strip_prefix("Notes/") {
        cleaned = rest.to_string();
    }
    if cleaned.is_empty() {
        return Err("Note path is required".to_string());
    }
    if !cleaned.ends_with(".md") {
        cleaned.push_str(".md");
    }

    let p = Path::new(&cleaned);
    if p.is_absolute()
        || p.components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return Err("Note path escapes data directory".to_string());
    }

    let target = root.join(p);
    if let (Ok(real_root), Ok(real_target)) = (fs::canonicalize(root), fs::canonicalize(&target)) {
        if !real_target.starts_with(&real_root) {
            return Err("Note path escapes data directory".to_string());
        }
    }
    Ok(target)
}

#[derive(Default)]
struct Frontmatter {
    strings: BTreeMap<String, String>,
    lists: BTreeMap<String, Vec<String>>,
}

fn parse_frontmatter(text: &str) -> (Frontmatter, String) {
    let mut fm = Frontmatter::default();
    if !text.starts_with("---") {
        return (fm, text.to_string());
    }
    let lines: Vec<&str> = text.lines().collect();
    let Some(end_idx) = lines.iter().enumerate().skip(1).find_map(|(i, l)| {
        if l.trim() == "---" {
            Some(i)
        } else {
            None
        }
    }) else {
        return (fm, text.to_string());
    };

    for line in &lines[1..end_idx] {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_lowercase();
        let val = v.trim();
        if val.starts_with('[') && val.ends_with(']') {
            let items: Vec<String> = val[1..val.len() - 1]
                .split(',')
                .map(|x| x.trim().trim_matches(|c| c == '"' || c == '\'').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            fm.lists.insert(key, items);
        } else {
            fm.strings.insert(
                key,
                val.trim_matches(|c| c == '"' || c == '\'').to_string(),
            );
        }
    }
    let body = lines[end_idx + 1..].join("\n");
    (fm, body)
}

fn note_meta(root: &Path, file_path: &Path) -> Value {
    let rel = file_path
        .strip_prefix(root)
        .unwrap_or(file_path)
        .to_string_lossy()
        .replace('\\', "/");
    let logical_path = format!("Notes/{rel}");
    let raw = fs::read_to_string(file_path).unwrap_or_default();
    let (fm, body) = parse_frontmatter(&raw);
    let stem = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let title = fm
        .strings
        .get("title")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or(stem);
    let topic = fm
        .strings
        .get("topic")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            rel.split_once('/')
                .map(|(dir, _)| dir.to_string())
                .unwrap_or_default()
        });
    let tags = fm.lists.get("tags").cloned().unwrap_or_default();
    let belongs = if let Some(list) = fm.lists.get("belongs") {
        list.clone()
    } else if let Some(s) = fm.strings.get("belongs").filter(|s| !s.is_empty()) {
        vec![s.clone()]
    } else {
        Vec::new()
    };
    let updated = fs::metadata(file_path)
        .and_then(|m| m.modified())
        .map(format_utc_iso)
        .unwrap_or_else(|_| format_utc_iso(UNIX_EPOCH));
    let excerpt: String = body
        .trim()
        .lines()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(180)
        .collect();

    json!({
        "path": logical_path,
        "fsPath": file_path.to_string_lossy(),
        "title": title,
        "topic": topic,
        "tags": tags,
        "belongs": belongs,
        "updated": updated,
        "chars": raw.chars().count(),
        "excerpt": excerpt,
    })
}

fn collect_markdown_files(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            continue;
        }
        if path.is_dir() {
            collect_markdown_files(root, &path, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
        {
            out.push(path);
        }
    }
}

fn scan_notes(root: &Path) -> Vec<Value> {
    let mut files = Vec::new();
    collect_markdown_files(root, root, &mut files);
    files.sort();
    let mut items: Vec<Value> = files.iter().map(|p| note_meta(root, p)).collect();
    items.sort_by(|a, b| {
        let ua = a.get("updated").and_then(|v| v.as_str()).unwrap_or("");
        let ub = b.get("updated").and_then(|v| v.as_str()).unwrap_or("");
        ub.cmp(ua)
    });
    items
}

fn note_tools() -> Value {
    json!([
        {
            "name": "note_list",
            "description": "List Markdown notes stored in the plugin's self-contained data directory.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agent": { "type": "string", "description": "Optional agent ID filter" }
                }
            }
        },
        {
            "name": "note_read",
            "description": "Read a note by logical path (e.g. 'Notes/example.md' or 'example.md').",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": { "path": { "type": "string" } }
            }
        },
        {
            "name": "note_write",
            "description": "Create or update a Markdown note.",
            "inputSchema": {
                "type": "object",
                "required": ["path", "text"],
                "properties": {
                    "path": { "type": "string" },
                    "text": { "type": "string" }
                }
            }
        },
        {
            "name": "note_search",
            "description": "Search notes by keyword across title, tags, path, and content.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": { "query": { "type": "string" } }
            }
        },
        {
            "name": "note_delete",
            "description": "Move a note into the .trash/ folder inside the notes directory.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": { "path": { "type": "string" } }
            }
        }
    ])
}

fn handle_note_call(root: &Path, name: &str, args: &Value) -> Value {
    match name {
        "note_list" => {
            let agent = args
                .get("agent")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let mut notes = scan_notes(root);
            if !agent.is_empty() {
                notes.retain(|n| {
                    n.get("belongs")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter().any(|b| {
                                b.as_str().map(|s| s.to_lowercase()) == Some(agent.clone())
                            })
                        })
                        .unwrap_or(false)
                });
            }
            let count = notes.len();
            text_result(
                &json!({ "root": root.to_string_lossy(), "notes": notes, "count": count }),
                false,
            )
        }
        "note_read" => {
            let raw_path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let target = match safe_note_path(root, raw_path) {
                Ok(p) => p,
                Err(msg) => return text_result(&Value::String(msg), true),
            };
            if !target.exists() {
                return text_result(&Value::String(format!("Note not found: {raw_path}")), true);
            }
            let text = fs::read_to_string(&target).unwrap_or_default();
            let rel = target
                .strip_prefix(root)
                .unwrap_or(&target)
                .to_string_lossy()
                .replace('\\', "/");
            text_result(
                &json!({
                    "path": format!("Notes/{rel}"),
                    "fsPath": target.to_string_lossy(),
                    "chars": text.chars().count(),
                    "text": text,
                }),
                false,
            )
        }
        "note_write" => {
            let raw_path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let target = match safe_note_path(root, raw_path) {
                Ok(p) => p,
                Err(msg) => return text_result(&Value::String(msg), true),
            };
            let text = args.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let created = !target.exists();
            if let Some(parent) = target.parent() {
                if let Err(err) = fs::create_dir_all(parent) {
                    return text_result(&Value::String(err.to_string()), true);
                }
            }
            if let Err(err) = fs::write(&target, text) {
                return text_result(&Value::String(err.to_string()), true);
            }
            let rel = target
                .strip_prefix(root)
                .unwrap_or(&target)
                .to_string_lossy()
                .replace('\\', "/");
            text_result(
                &json!({
                    "path": format!("Notes/{rel}"),
                    "fsPath": target.to_string_lossy(),
                    "bytes": text.len(),
                    "created": created,
                }),
                false,
            )
        }
        "note_search" => {
            let q = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let mut hits = Vec::new();
            for meta in scan_notes(root) {
                let fs_path = meta
                    .get("fsPath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let content = fs::read_to_string(fs_path).unwrap_or_default().to_lowercase();
                let title = meta
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let logical = meta
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let tags_match = meta
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .any(|t| t.as_str().unwrap_or("").to_lowercase().contains(&q))
                    })
                    .unwrap_or(false);
                if q.is_empty()
                    || title.contains(&q)
                    || logical.contains(&q)
                    || tags_match
                    || content.contains(&q)
                {
                    hits.push(meta);
                }
            }
            let count = hits.len();
            text_result(&json!({ "query": q, "notes": hits, "count": count }), false)
        }
        "note_delete" => {
            let raw_path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let target = match safe_note_path(root, raw_path) {
                Ok(p) => p,
                Err(msg) => return text_result(&Value::String(msg), true),
            };
            if !target.exists() {
                return text_result(&Value::String(format!("Note not found: {raw_path}")), true);
            }
            let trash_dir = root.join(".trash");
            if let Err(err) = fs::create_dir_all(&trash_dir) {
                return text_result(&Value::String(err.to_string()), true);
            }
            let fname = target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("note.md");
            let dest = trash_dir.join(format!("{}-{fname}", now_epoch_secs()));
            if let Err(err) = fs::rename(&target, &dest) {
                return text_result(&Value::String(err.to_string()), true);
            }
            let rel = target
                .strip_prefix(root)
                .unwrap_or(&target)
                .to_string_lossy()
                .replace('\\', "/");
            text_result(
                &json!({ "path": format!("Notes/{rel}"), "trash": dest.to_string_lossy() }),
                false,
            )
        }
        _ => text_result(&Value::String(format!("Unknown tool: {name}")), true),
    }
}

pub fn run_note() -> i32 {
    let root = notes_root();
    let tools = note_tools();
    run_stdio_loop("plobi-note", "0.4.0", &tools, |name, args| {
        handle_note_call(&root, name, args)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agenda_crud_roundtrip() {
        let dir = std::env::temp_dir().join(format!("plobi-agenda-mcp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("items.json");

        let created = handle_agenda_call(
            &path,
            "agenda_write",
            &json!({ "action": "create", "title": "Review PR", "notes": "CI gates" }),
        );
        assert_eq!(created["isError"], false);
        let payload: Value =
            serde_json::from_str(created["content"][0]["text"].as_str().unwrap()).unwrap();
        let id = payload["item"]["id"].as_str().unwrap().to_string();

        let listed = handle_agenda_call(&path, "agenda_read", &json!({ "query": "ci" }));
        let list_payload: Value =
            serde_json::from_str(listed["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(list_payload["count"], 1);

        let completed = handle_agenda_call(
            &path,
            "agenda_write",
            &json!({ "action": "complete", "id": id }),
        );
        let comp_payload: Value =
            serde_json::from_str(completed["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(comp_payload["item"]["status"], "done");

        let deleted = handle_agenda_call(
            &path,
            "agenda_write",
            &json!({ "action": "delete", "id": id }),
        );
        assert_eq!(deleted["isError"], false);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn note_crud_and_traversal_guard() {
        let root = std::env::temp_dir().join(format!("plobi-note-mcp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        let bad = handle_note_call(&root, "note_read", &json!({ "path": "../secret.md" }));
        assert_eq!(bad["isError"], true);

        let written = handle_note_call(
            &root,
            "note_write",
            &json!({
                "path": "Notes/demo",
                "text": "---\ntitle: Demo Note\ntags: [rust, mcp]\n---\nHello world\n"
            }),
        );
        assert_eq!(written["isError"], false);

        let found = handle_note_call(&root, "note_search", &json!({ "query": "rust" }));
        let found_payload: Value =
            serde_json::from_str(found["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(found_payload["count"], 1);
        assert_eq!(found_payload["notes"][0]["title"], "Demo Note");

        let deleted = handle_note_call(&root, "note_delete", &json!({ "path": "demo.md" }));
        assert_eq!(deleted["isError"], false);
        assert!(root.join(".trash").is_dir());

        let _ = fs::remove_dir_all(&root);
    }
}
