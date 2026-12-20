use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::plugin_routes::{disabled_plugins_from_config, discover_for_state};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_plugin::{PluginRuntime, PLUGIN_BACKEND_PREFIX};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

const LEDGER_FILE: &str = "offload_threads.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OffloadThreadBinding {
    pub thread_id: String,
    pub agent_id: String,
    pub vendor: String,
    pub native_session_id: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub context_summary: String,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default = "default_resume_mode")]
    pub mode: String,
    #[serde(default)]
    pub updated_at: String,
}

fn default_resume_mode() -> String {
    "resume".to_string()
}

#[derive(Deserialize)]
struct ResumePayload {
    #[serde(default)]
    agent: String,
    #[serde(default, alias = "agentId")]
    agent_id: String,
    #[serde(default)]
    vendor: String,
    #[serde(default, alias = "sessionId")]
    session_id: String,
    #[serde(default)]
    cwd: String,
    #[serde(default)]
    title: String,
    #[serde(default, alias = "contextSummary")]
    context_summary: String,
    #[serde(default = "default_resume_mode")]
    mode: String,
}

#[derive(Deserialize)]
struct PatchExternalPayload {
    title: Option<String>,
    archived: Option<bool>,
    pinned: Option<bool>,
}

fn ledger_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join(LEDGER_FILE)
}

fn load_bindings(state: &GatewayState) -> Vec<OffloadThreadBinding> {
    let path = ledger_path(state);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<OffloadThreadBinding>>(&raw).unwrap_or_default()
}

fn save_bindings(state: &GatewayState, bindings: &[OffloadThreadBinding]) -> Result<(), String> {
    let path = ledger_path(state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_string_pretty(bindings).map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| e.to_string())
}

fn system_time_to_utc_iso(time: std::time::SystemTime) -> String {
    let secs = time
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3600;
    let minute = (sod % 3600) / 60;
    let second = sod % 60;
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
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn now_utc_iso() -> String {
    system_time_to_utc_iso(std::time::SystemTime::now())
}

#[derive(Debug, Clone)]
struct DiscoveredGuestSession {
    vendor: String,
    native_session_id: String,
    cwd: String,
    title: String,
    updated_at: String,
}

fn normalize_dir_for_match(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() && trimmed.starts_with('/') {
        "/".to_string()
    } else {
        stripped.to_string()
    }
}

fn path_matches_project(cwd: &str, project_paths: &[String]) -> bool {
    if project_paths.is_empty() {
        return true;
    }
    let norm_cwd = normalize_dir_for_match(cwd);
    if norm_cwd.is_empty() {
        return false;
    }
    project_paths.iter().any(|p| {
        let norm_p = normalize_dir_for_match(p);
        if norm_p.is_empty() {
            return false;
        }
        norm_cwd == norm_p
            || norm_cwd.starts_with(&format!("{norm_p}/"))
            || norm_p.starts_with(&format!("{norm_cwd}/"))
    })
}

fn truncate_title(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let head: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{head}…")
    }
}

#[derive(Debug, Clone)]
struct GuestSessionSpec {
    vendor: String,
    shape: String,
    root_candidates: Vec<String>,
    accept_types: Vec<String>,
    ts_field: String,
}

fn resolve_root_candidate(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('\'').trim_matches('"');
    if let Some(rest) = trimmed.strip_prefix("env:") {
        let (var, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let base = std::env::var_os(var.trim())?;
        let mut p = PathBuf::from(base);
        if !sub.trim().is_empty() {
            p = p.join(sub.trim());
        }
        return p.is_dir().then_some(p);
    }
    if let Some(rest) = trimmed.strip_prefix("home:") {
        let (rel, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        let mut p = PathBuf::from(home).join(rel.trim());
        if !sub.trim().is_empty() {
            p = p.join(sub.trim());
        }
        return p.is_dir().then_some(p);
    }
    if let Some(rest) = trimmed.strip_prefix("literal:") {
        let (abs, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let mut p = PathBuf::from(abs.trim());
        if !sub.trim().is_empty() {
            p = p.join(sub.trim());
        }
        return p.is_dir().then_some(p);
    }
    let p = PathBuf::from(trimmed);
    p.is_dir().then_some(p)
}

fn resolve_root_from_candidates(candidates: &[String]) -> Option<PathBuf> {
    candidates.iter().find_map(|c| resolve_root_candidate(c))
}

/// Parses the declarative `guest.session` contract owned by each guest plugin's `plugin.yaml`.
/// The host never hardcodes vendor directories, filenames, or message types.
fn parse_guest_session_spec(plugin_dir: &Path, fallback_vendor: &str) -> Option<GuestSessionSpec> {
    let text = std::fs::read_to_string(plugin_dir.join("plugin.yaml")).ok()?;
    let mut in_session = false;
    let mut session_indent = 0usize;
    let mut in_root_rule = false;
    let mut in_candidates = false;
    let mut in_accept_types = false;

    let mut vendor = fallback_vendor.trim().to_string();
    let mut shape = String::new();
    let mut root_candidates = Vec::new();
    let mut accept_types = Vec::new();
    let mut ts_field = "timestamp".to_string();

    for raw_line in text.lines() {
        let t = raw_line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start().len();
        if !in_session {
            if t == "session:" {
                in_session = true;
                session_indent = indent;
            }
            continue;
        }
        if indent <= session_indent {
            break;
        }
        if in_candidates {
            if let Some(item) = t.strip_prefix("- ") {
                root_candidates.push(item.trim().trim_matches('\'').trim_matches('"').to_string());
                continue;
            }
            in_candidates = false;
        }
        if in_accept_types {
            if let Some(item) = t.strip_prefix("- ") {
                accept_types.push(item.trim().trim_matches('\'').trim_matches('"').to_string());
                continue;
            }
            in_accept_types = false;
        }
        if t == "root_rule:" {
            in_root_rule = true;
            continue;
        }
        if in_root_rule && t == "candidates:" {
            in_candidates = true;
            continue;
        }
        if t == "accept_types:" {
            in_accept_types = true;
            continue;
        }
        if let Some((k, v)) = t.split_once(':') {
            let val = v.trim().trim_matches('\'').trim_matches('"').trim();
            match k.trim() {
                "vendor" if !val.is_empty() => vendor = val.to_string(),
                "shape" => shape = val.to_string(),
                "ts_field" if !val.is_empty() => ts_field = val.to_string(),
                _ => {}
            }
        }
    }

    if shape.is_empty() || root_candidates.is_empty() {
        return None;
    }
    if accept_types.is_empty() {
        accept_types = vec!["user".to_string(), "assistant".to_string()];
    }
    Some(GuestSessionSpec {
        vendor,
        shape,
        root_candidates,
        accept_types,
        ts_field,
    })
}

fn is_vendor_disabled_in_set(vendor: &str, disabled: &BTreeSet<String>) -> bool {
    let lower = vendor.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    disabled.iter().any(|entry| {
        let e = entry.trim().to_ascii_lowercase();
        e == lower || e == format!("{lower}-guest") || e == format!("guest-{lower}")
    })
}

fn enabled_guest_session_specs(
    state: &GatewayState,
    disabled_plugins: &BTreeSet<String>,
) -> Vec<GuestSessionSpec> {
    let mut specs = Vec::new();
    for entry in discover_for_state(state) {
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest {
            continue;
        }
        if disabled_plugins.contains(&entry.manifest.name)
            || disabled_plugins.contains(&entry.dir_name)
        {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if is_vendor_disabled_in_set(&slug, disabled_plugins) {
            continue;
        }
        if let Some(spec) = parse_guest_session_spec(&entry.dir_path, &slug) {
            specs.push(spec);
        }
    }
    specs
}

fn extract_message_text_from_value(val: &Value) -> String {
    if let Some(text) = val.pointer("/humanInput/text").and_then(Value::as_str) {
        let t = text.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    for pointer in ["/message/content", "/content"] {
        if let Some(field) = val.pointer(pointer) {
            if let Some(s) = field.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
            if let Some(arr) = field.as_array() {
                let mut parts = Vec::new();
                for item in arr {
                    if let Some(s) = item.as_str() {
                        let t = s.trim();
                        if !t.is_empty() {
                            parts.push(t.to_string());
                        }
                    } else if item.get("type").and_then(Value::as_str) == Some("text") {
                        if let Some(s) = item.get("text").and_then(Value::as_str) {
                            let t = s.trim();
                            if !t.is_empty() {
                                parts.push(t.to_string());
                            }
                        }
                    }
                }
                if !parts.is_empty() {
                    return parts.join("\n\n");
                }
            }
        }
    }
    String::new()
}

fn parse_jsonl_session_header(path: &Path, vendor: &str) -> Option<DiscoveredGuestSession> {
    let file = std::fs::File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session_id = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut first_ts = String::new();

    for line in reader.lines().take(64).flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        match val.get("type").and_then(Value::as_str) {
            Some("workspace-directories") => {
                if let Some(sid) = val.get("sessionId").and_then(Value::as_str) {
                    if !sid.trim().is_empty() {
                        session_id = sid.trim().to_string();
                    }
                }
                if cwd.is_empty() {
                    if let Some(first_dir) = val
                        .get("directories")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(Value::as_str)
                    {
                        cwd = first_dir.trim().to_string();
                    }
                }
            }
            Some("user") if title.is_empty() => {
                let origin_kind = val
                    .pointer("/origin/kind")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if origin_kind.eq_ignore_ascii_case("system") {
                    continue;
                }
                let text = extract_message_text_from_value(&val);
                if !text.is_empty() {
                    title = truncate_title(&text, 60);
                }
                if first_ts.is_empty() {
                    if let Some(ts) = val.get("timestamp").and_then(Value::as_str) {
                        first_ts = ts.trim().to_string();
                    }
                }
            }
            _ => {}
        }
        if !cwd.is_empty() && !title.is_empty() {
            break;
        }
    }

    if session_id.is_empty() {
        return None;
    }
    let updated_at = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(system_time_to_utc_iso)
        .unwrap_or_else(|_| first_ts.clone());
    Some(DiscoveredGuestSession {
        vendor: vendor.to_string(),
        native_session_id: session_id,
        cwd,
        title,
        updated_at,
    })
}

fn discover_jsonl_dir_sessions(
    vendor: &str,
    projects_root: &Path,
    project_paths: &[String],
) -> Vec<DiscoveredGuestSession> {
    let Ok(project_dirs) = std::fs::read_dir(projects_root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in project_dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            if file_path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(sess) = parse_jsonl_session_header(&file_path, vendor) {
                if path_matches_project(&sess.cwd, project_paths) {
                    out.push(sess);
                }
            }
        }
    }
    out
}

fn discover_sessions_from_specs(
    specs: &[GuestSessionSpec],
    project_paths: &[String],
) -> (Vec<DiscoveredGuestSession>, BTreeMap<String, String>) {
    let mut sessions = Vec::new();
    let mut roots = BTreeMap::new();
    for spec in specs {
        if spec.shape != "jsonl-dir" {
            continue;
        }
        if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
            roots.insert(
                spec.vendor.to_ascii_lowercase(),
                root.to_string_lossy().to_string(),
            );
            sessions.extend(discover_jsonl_dir_sessions(&spec.vendor, &root, project_paths));
        }
    }
    (sessions, roots)
}

fn find_jsonl_transcript_file(projects_root: &Path, session_id: &str) -> Option<PathBuf> {
    let target_name = format!("{session_id}.jsonl");
    let project_dirs = std::fs::read_dir(projects_root).ok()?;
    for entry in project_dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let candidate = dir_path.join(&target_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

const MAX_TRANSCRIPT_MESSAGES: usize = 200;

fn parse_jsonl_transcript_file(path: &Path, spec: &GuestSessionSpec) -> (String, Vec<Value>) {
    let Ok(file) = std::fs::File::open(path) else {
        return (String::new(), Vec::new());
    };
    let reader = BufReader::new(file);
    let mut project = String::new();
    let mut messages: Vec<Value> = Vec::new();

    for line in reader.lines().flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "workspace-directories" && project.is_empty() {
            if let Some(first_dir) = val
                .get("directories")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
            {
                project = first_dir.trim().to_string();
            }
            continue;
        }
        if !spec.accept_types.iter().any(|t| t == kind) {
            continue;
        }
        if kind == "user" {
            let origin_kind = val
                .pointer("/origin/kind")
                .and_then(Value::as_str)
                .unwrap_or("");
            if origin_kind.eq_ignore_ascii_case("system") {
                continue;
            }
        }
        let text = extract_message_text_from_value(&val);
        if text.is_empty() {
            continue;
        }
        let ts = val
            .get(&spec.ts_field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        messages.push(json!({
            "role": kind,
            "text": text,
            "ts": ts,
        }));
        if messages.len() > MAX_TRANSCRIPT_MESSAGES {
            let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
            messages.drain(0..drop_count);
        }
    }

    (project, messages)
}

fn agent_project_paths(state: &GatewayState, agent_id: &str) -> Vec<String> {
    let home = plobi_home_for_state(state);
    plobi_runtime::find_roster_agent(&home, agent_id)
        .map(|a| a.project_paths)
        .unwrap_or_default()
}

fn guest_plugin_slug(dir_name: &str, manifest_name: &str) -> String {
    if let Some(rest) = dir_name.strip_prefix("guest-") {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    manifest_name
        .strip_suffix("-guest")
        .unwrap_or(manifest_name)
        .trim()
        .to_string()
}

/// Checks whether a capability list declares session continuation support.
pub fn acp_supports_resume(capabilities: &[String]) -> bool {
    capabilities.iter().any(|c| {
        let lower = c.trim().to_ascii_lowercase();
        lower == "resume" || lower == "session_resume" || lower == "promptless_continuation"
    })
}

/// Dynamically derives external session sources from registered ACP guests and
/// discovered guest plugin manifests — zero hardcoded vendor branches in host.
pub fn external_sources_for_state(state: &GatewayState) -> Vec<Value> {
    let bindings = load_bindings(state);
    let mut sources: Vec<Value> = Vec::new();
    let mut seen = BTreeSet::new();

    if let Ok(reg) = state.acp.lock() {
        for entry in reg.list() {
            let vendor = entry.id.trim().to_string();
            if vendor.is_empty() || !seen.insert(vendor.to_ascii_lowercase()) {
                continue;
            }
            let sendable = entry.enabled && acp_supports_resume(&entry.capabilities);
            let count = bindings
                .iter()
                .filter(|b| b.vendor.eq_ignore_ascii_case(&vendor) && !b.archived)
                .count();
            sources.push(json!({
                "vendor": vendor,
                "readable": entry.enabled,
                "sendable": sendable,
                "sessions": count,
                "root": "",
                "reason": if entry.enabled { "" } else { "disabled" }
            }));
        }
    }

    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    for entry in discover_for_state(state) {
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if slug.is_empty()
            || seen.contains(&slug.to_ascii_lowercase())
            || seen.contains(
                &format!("{PLUGIN_BACKEND_PREFIX}{}", entry.manifest.name).to_ascii_lowercase(),
            )
        {
            continue;
        }
        let enabled = !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        if !enabled {
            continue;
        }
        seen.insert(slug.to_ascii_lowercase());
        let sendable = entry.manifest.acp.is_some();
        let count = bindings
            .iter()
            .filter(|b| b.vendor.eq_ignore_ascii_case(&slug) && !b.archived)
            .count();
        sources.push(json!({
            "vendor": slug,
            "readable": true,
            "sendable": sendable,
            "sessions": count,
            "root": entry.dir_path.to_string_lossy(),
            "reason": if entry.manifest.acp.is_none() {
                "该客席插件未声明 ACP 续聊通道"
            } else {
                ""
            }
        }));
    }

    sources
}

fn find_resume_strategy(state: &GatewayState, vendor: &str) -> (&'static str, bool) {
    if let Ok(reg) = state.acp.lock() {
        if let Ok(entry) = reg.get(vendor) {
            if entry.enabled && acp_supports_resume(&entry.capabilities) {
                return ("acp_native_resume", true);
            }
            if entry.enabled {
                return ("host_thread_handoff", false);
            }
        }
    }
    for entry in discover_for_state(state) {
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if slug.eq_ignore_ascii_case(vendor) && entry.manifest.acp.is_some() {
            return ("plugin_acp_resume", true);
        }
    }
    ("host_thread_handoff", false)
}

fn extract_external_patch_parts(path: &str) -> Option<(String, String, String)> {
    let rest = path.strip_prefix("/api/agents/")?;
    let (agent_raw, tail) = rest.split_once("/external-sessions/")?;
    let (vendor_raw, session_raw) = tail.split_once('/')?;
    if agent_raw.is_empty() || vendor_raw.is_empty() || session_raw.is_empty() || session_raw.contains('/') {
        return None;
    }
    Some((
        crate::routes::percent_decode_segment(agent_raw),
        crate::routes::percent_decode_segment(vendor_raw),
        crate::routes::percent_decode_segment(session_raw),
    ))
}

/// Host-owned, plugin-decoupled guest session continuation & editing routes:
/// - `POST /api/offload/resume`
/// - `GET /api/external-sessions/sources`
/// - `GET /api/agents/:id/external-sessions`
/// - `PATCH /api/agents/:id/external-sessions/:vendor/:session_id`
pub fn dispatch_offload_resume_route(
    method: &Method,
    path: &str,
    _query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/external-sessions/sources") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "data": {
                    "sources": external_sources_for_state(state)
                }
            }),
        )),
        (&Method::POST, "/api/offload/resume") => {
            let payload: ResumePayload = match parse_json(body, "offload resume") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let agent_id = if !payload.agent.trim().is_empty() {
                payload.agent.trim().to_string()
            } else {
                payload.agent_id.trim().to_string()
            };
            let session_id = payload.session_id.trim().to_string();
            if session_id.is_empty() {
                return Some(bad_request("missing session_id"));
            }
            let mode = if payload.mode.trim().eq_ignore_ascii_case("fork") {
                "fork".to_string()
            } else {
                "resume".to_string()
            };
            let vendor = if payload.vendor.trim().is_empty() {
                "external".to_string()
            } else {
                payload.vendor.trim().to_string()
            };
            let (strategy, native_resume) = find_resume_strategy(state, &vendor);
            let now = now_utc_iso();
            let mut bindings = load_bindings(state);

            let binding = if mode == "fork" {
                let source_binding = bindings.iter().find(|b| {
                    b.vendor.eq_ignore_ascii_case(&vendor)
                        && b.native_session_id == session_id
                        && b.mode != "fork"
                });
                let inherited_summary = if !payload.context_summary.trim().is_empty() {
                    payload.context_summary.trim().to_string()
                } else if let Some(src) = source_binding {
                    if !src.context_summary.trim().is_empty() {
                        src.context_summary.clone()
                    } else {
                        let label = if src.title.trim().is_empty() {
                            src.native_session_id.as_str()
                        } else {
                            src.title.trim()
                        };
                        if src.cwd.trim().is_empty() {
                            format!("分叉自 {} 会话「{}」（{}）", src.vendor, label, src.native_session_id)
                        } else {
                            format!(
                                "分叉自 {} 会话「{}」（{}，目录：{}）",
                                src.vendor,
                                label,
                                src.native_session_id,
                                src.cwd.trim()
                            )
                        }
                    }
                } else {
                    let label = if payload.title.trim().is_empty() {
                        session_id.as_str()
                    } else {
                        payload.title.trim()
                    };
                    format!("分叉自 {} 会话「{}」（{}）", vendor, label, session_id)
                };
                let fork_id = format!("thr_fork_{}", now.replace(['-', ':', 'T', 'Z'], ""));
                let created = OffloadThreadBinding {
                    thread_id: fork_id,
                    agent_id,
                    vendor: vendor.clone(),
                    native_session_id: session_id.clone(),
                    cwd: payload.cwd.trim().to_string(),
                    title: payload.title.trim().to_string(),
                    context_summary: inherited_summary,
                    archived: false,
                    pinned: false,
                    mode: mode.clone(),
                    updated_at: now,
                };
                bindings.push(created.clone());
                created
            } else if let Some(existing) = bindings
                .iter_mut()
                .find(|b| b.vendor.eq_ignore_ascii_case(&vendor) && b.native_session_id == session_id && b.mode != "fork")
            {
                existing.archived = false;
                existing.updated_at = now;
                if !payload.cwd.trim().is_empty() {
                    existing.cwd = payload.cwd.trim().to_string();
                }
                if !payload.title.trim().is_empty() {
                    existing.title = payload.title.trim().to_string();
                }
                if !payload.context_summary.trim().is_empty() {
                    existing.context_summary = payload.context_summary.trim().to_string();
                }
                existing.clone()
            } else {
                let thread_id = format!("thr_{}_{}", vendor.to_ascii_lowercase(), session_id);
                let created = OffloadThreadBinding {
                    thread_id,
                    agent_id,
                    vendor: vendor.clone(),
                    native_session_id: session_id.clone(),
                    cwd: payload.cwd.trim().to_string(),
                    title: payload.title.trim().to_string(),
                    context_summary: payload.context_summary.trim().to_string(),
                    archived: false,
                    pinned: false,
                    mode: mode.clone(),
                    updated_at: now,
                };
                bindings.push(created.clone());
                created
            };

            if let Err(err) = save_bindings(state, &bindings) {
                return Some(internal_error(err));
            }

            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "thread_id": binding.thread_id,
                    "vendor": binding.vendor,
                    "native_session_id": binding.native_session_id,
                    "mode": binding.mode,
                    "context_summary": binding.context_summary,
                    "resume_strategy": strategy,
                    "native_resume_supported": native_resume,
                    "updated_at": binding.updated_at,
                }),
            ))
        }
        (&Method::GET, p) if p.starts_with("/api/agents/") && p.ends_with("/external-sessions") => {
            let agent_id = extract_single_segment(p, "/api/agents/", "/external-sessions")?;
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let project_paths = agent_project_paths(state, &agent_id);
            let mut sources = external_sources_for_state(state);
            let bindings = load_bindings(state);
            let specs = enabled_guest_session_specs(state, &disabled);
            let (discovered, discovered_roots) = discover_sessions_from_specs(&specs, &project_paths);

            // Track bindings already emitted so discovered sessions merge host overrides cleanly.
            let mut sessions_with_sort: Vec<(bool, String, Value)> = Vec::new();
            let mut seen_vendor_session: BTreeSet<(String, String)> = BTreeSet::new();

            for b in bindings
                .iter()
                .filter(|b| b.agent_id.is_empty() || b.agent_id == agent_id)
                .filter(|b| !is_vendor_disabled_in_set(&b.vendor, &disabled))
            {
                let key = (b.vendor.to_ascii_lowercase(), b.native_session_id.clone());
                if b.mode != "fork" {
                    seen_vendor_session.insert(key);
                }
                let (_, native_ok) = find_resume_strategy(state, &b.vendor);
                sessions_with_sort.push((
                    b.pinned,
                    b.updated_at.clone(),
                    json!({
                        "id": b.native_session_id,
                        "thread_id": b.thread_id,
                        "vendor": b.vendor,
                        "project": b.cwd,
                        "title": if b.title.is_empty() { b.native_session_id.clone() } else { b.title.clone() },
                        "context_summary": b.context_summary,
                        "title_writable": true,
                        "archived": b.archived,
                        "pinned": b.pinned,
                        "related": true,
                        "related_source": "host_binding",
                        "sendable": native_ok,
                        "mode": b.mode,
                        "updated_at": b.updated_at,
                    }),
                ));
            }

            let mut discovered_counts: BTreeMap<String, usize> = BTreeMap::new();
            for d in discovered {
                let vendor_key = d.vendor.to_ascii_lowercase();
                *discovered_counts.entry(vendor_key.clone()).or_insert(0) += 1;
                if seen_vendor_session.contains(&(vendor_key, d.native_session_id.clone())) {
                    continue;
                }
                let (_, native_ok) = find_resume_strategy(state, &d.vendor);
                sessions_with_sort.push((
                    false,
                    d.updated_at.clone(),
                    json!({
                        "id": d.native_session_id,
                        "thread_id": "",
                        "vendor": d.vendor,
                        "project": d.cwd,
                        "title": if d.title.is_empty() { d.native_session_id.clone() } else { d.title },
                        "context_summary": "",
                        "title_writable": true,
                        "archived": false,
                        "pinned": false,
                        "related": true,
                        "related_source": "local_discovery",
                        "sendable": native_ok,
                        "mode": "resume",
                        "updated_at": d.updated_at,
                    }),
                ));
            }

            for (vendor_key, count) in discovered_counts {
                if let Some(existing) = sources.iter_mut().find(|s| {
                    s.get("vendor")
                        .and_then(Value::as_str)
                        .is_some_and(|v| v.eq_ignore_ascii_case(&vendor_key))
                }) {
                    let prev = existing
                        .get("sessions")
                        .and_then(Value::as_u64)
                        .unwrap_or(0) as usize;
                    existing["sessions"] = json!(prev + count);
                    existing["readable"] = json!(true);
                } else {
                    sources.push(json!({
                        "vendor": vendor_key,
                        "readable": true,
                        "sendable": false,
                        "sessions": count,
                        "root": discovered_roots.get(&vendor_key).cloned().unwrap_or_default(),
                        "reason": ""
                    }));
                }
            }

            sessions_with_sort.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
            let sessions: Vec<Value> = sessions_with_sort.into_iter().map(|(_, _, v)| v).collect();

            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "projects": project_paths,
                        "reason": "",
                        "sessions": sessions,
                        "sources": sources,
                    }
                }),
            ))
        }
        (&Method::GET, p) if p.starts_with("/api/agents/") && p.contains("/external-sessions/") => {
            let (agent_id, vendor, session_id) = extract_external_patch_parts(p)?;
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            if is_vendor_disabled_in_set(&vendor, &disabled) {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "ok": false, "error": format!("客席插件 {vendor} 已停用") }),
                ));
            }
            let specs = enabled_guest_session_specs(state, &disabled);
            if let Some(spec) = specs
                .iter()
                .find(|s| s.vendor.eq_ignore_ascii_case(&vendor) && s.shape == "jsonl-dir")
            {
                if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
                    if let Some(file_path) = find_jsonl_transcript_file(&root, &session_id) {
                        let (project, messages) = parse_jsonl_transcript_file(&file_path, spec);
                        return Some((
                            StatusCode::OK,
                            json!({
                                "ok": true,
                                "data": {
                                    "id": session_id,
                                    "vendor": vendor,
                                    "project": project,
                                    "messages": messages,
                                }
                            }),
                        ));
                    }
                }
            }
            let bindings = load_bindings(state);
            if let Some(b) = bindings.iter().find(|b| {
                (b.agent_id.is_empty() || b.agent_id == agent_id)
                    && b.vendor.eq_ignore_ascii_case(&vendor)
                    && b.native_session_id == session_id
            }) {
                let messages = if b.context_summary.trim().is_empty() {
                    Vec::new()
                } else {
                    vec![json!({
                        "role": "assistant",
                        "text": b.context_summary,
                        "ts": b.updated_at,
                    })]
                };
                return Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "id": b.native_session_id,
                            "vendor": b.vendor,
                            "project": b.cwd,
                            "messages": messages,
                        }
                    }),
                ));
            }
            Some((
                StatusCode::NOT_FOUND,
                json!({ "ok": false, "error": "not_found" }),
            ))
        }
        (&Method::PATCH, p) if p.starts_with("/api/agents/") && p.contains("/external-sessions/") => {
            let (agent_id, vendor, session_id) = extract_external_patch_parts(p)?;
            let payload: PatchExternalPayload = match parse_json(body, "patch external session") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let mut bindings = load_bindings(state);
            let now = now_utc_iso();
            let entry = if let Some(existing) = bindings.iter_mut().find(|b| {
                (b.agent_id.is_empty() || b.agent_id == agent_id)
                    && b.vendor.eq_ignore_ascii_case(&vendor)
                    && b.native_session_id == session_id
            }) {
                existing
            } else {
                bindings.push(OffloadThreadBinding {
                    thread_id: format!("thr_{}_{}", vendor.to_ascii_lowercase(), session_id),
                    agent_id,
                    vendor,
                    native_session_id: session_id,
                    cwd: String::new(),
                    title: String::new(),
                    context_summary: String::new(),
                    archived: false,
                    pinned: false,
                    mode: "resume".to_string(),
                    updated_at: now.clone(),
                });
                bindings.last_mut().unwrap()
            };

            let mut title_changed = false;
            if let Some(title) = payload.title {
                entry.title = title.trim().to_string();
                title_changed = true;
            }
            if let Some(archived) = payload.archived {
                entry.archived = archived;
            }
            if let Some(pinned) = payload.pinned {
                entry.pinned = pinned;
            }
            entry.updated_at = now;
            let snapshot = entry.clone();

            if let Err(err) = save_bindings(state, &bindings) {
                return Some(internal_error(err));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "entry": snapshot,
                        "written_back": title_changed,
                        "title_note": if title_changed { "已更新 Plobi 侧线程标题" } else { "" }
                    }
                }),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_acp::AcpAgentEntry;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn resume_fork_patch_and_dynamic_sources_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-offload-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        state.acp.lock().unwrap().register(AcpAgentEntry {
            id: "codex".into(),
            display_name: "Codex".into(),
            command: "codex".into(),
            args: vec!["--acp".into()],
            capabilities: vec!["resume".into()],
            enabled: true,
        });

        let empty = BTreeMap::new();
        let (st, src) = dispatch_offload_resume_route(
            &Method::GET,
            "/api/external-sessions/sources",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let codex_src = src["data"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["vendor"] == "codex")
            .unwrap();
        assert_eq!(codex_src["sendable"], true);

        let resume_body = serde_json::to_vec(&json!({
            "agent": "plobi-agent",
            "vendor": "codex",
            "session_id": "sess-1",
            "cwd": "/tmp/repo",
            "mode": "resume"
        }))
        .unwrap();
        let (st, resumed) = dispatch_offload_resume_route(
            &Method::POST,
            "/api/offload/resume",
            &empty,
            &resume_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(resumed["resume_strategy"], "acp_native_resume");
        assert_eq!(resumed["native_resume_supported"], true);

        let fork_body = serde_json::to_vec(&json!({
            "agent": "plobi-agent",
            "vendor": "codex",
            "session_id": "sess-1",
            "mode": "fork"
        }))
        .unwrap();
        let (st, forked) = dispatch_offload_resume_route(
            &Method::POST,
            "/api/offload/resume",
            &empty,
            &fork_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(forked["mode"], "fork");
        assert_ne!(forked["thread_id"], resumed["thread_id"]);
        assert!(
            forked["context_summary"]
                .as_str()
                .unwrap_or("")
                .contains("sess-1"),
            "fork should inherit context_summary"
        );

        let patch_body = serde_json::to_vec(&json!({
            "title": "重构网关路由",
            "pinned": true
        }))
        .unwrap();
        let (st, patched) = dispatch_offload_resume_route(
            &Method::PATCH,
            "/api/agents/plobi-agent/external-sessions/codex/sess-1",
            &empty,
            &patch_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(patched["data"]["entry"]["title"], "重构网关路由");
        assert_eq!(patched["data"]["entry"]["pinned"], true);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_qoder_jsonl_sessions_matching_project_hierarchy() {
        let tmp = std::env::temp_dir().join(format!("plobi-qoder-disc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plobi_dir = tmp.join("-Users-ciel-Projects-Plobi");
        let other_dir = tmp.join("-Users-ciel-Projects-Other");
        std::fs::create_dir_all(&plobi_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();

        let plobi_jsonl = [
            r#"{"type":"workspace-directories","sessionId":"qoder-s1","directories":["/Users/ciel/Projects/Plobi"]}"#,
            r#"{"type":"user","timestamp":"2026-09-30T02:28:14.639Z","origin":{"kind":"human"},"humanInput":{"text":"我们这个项目的完整需求文档你能全部列出来吗？"}}"#,
        ]
        .join("\n");
        std::fs::write(plobi_dir.join("qoder-s1.jsonl"), plobi_jsonl).unwrap();

        let other_jsonl = [
            r#"{"type":"workspace-directories","sessionId":"qoder-s2","directories":["/Users/ciel/Projects/Other"]}"#,
            r#"{"type":"user","timestamp":"2026-09-30T02:28:14.639Z","origin":{"kind":"human"},"humanInput":{"text":"unrelated task"}}"#,
        ]
        .join("\n");
        std::fs::write(other_dir.join("qoder-s2.jsonl"), other_jsonl).unwrap();

        // Child path (/Users/ciel/Projects/Plobi/Plobi-Agent) should match parent workspace.
        let found = discover_jsonl_dir_sessions(
            "sample-guest",
            &tmp,
            &["/Users/ciel/Projects/Plobi/Plobi-Agent".to_string()],
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].vendor, "sample-guest");
        assert_eq!(found[0].native_session_id, "qoder-s1");
        assert_eq!(found[0].title, "我们这个项目的完整需求文档你能全部列出来吗？");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
