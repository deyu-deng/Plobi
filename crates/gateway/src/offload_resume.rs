use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::plugin_routes::{disabled_plugins_from_config, discover_for_state};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_acp::AcpAgentEntry;
use plobi_plugin::{PluginRuntime, PLUGIN_BACKEND_PREFIX};
use plobi_tools::{
    ToolContext, ToolDescriptor, ToolError, ToolFuture, ToolOrigin, ToolOutput, ToolResult,
    ToolSource,
};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

const LEDGER_FILE: &str = "offload_threads.json";
const MARKS_FILE: &str = "offload_marks.json";
const MAX_TRANSCRIPT_MESSAGES: usize = 200;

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

#[derive(Deserialize)]
struct SendExternalPayload {
    #[serde(default)]
    text: String,
}

#[derive(Deserialize)]
struct MarkItemPayload {
    id: String,
    vendor: String,
    related: bool,
}

#[derive(Deserialize)]
struct MarkBatchPayload {
    #[serde(default)]
    items: Vec<MarkItemPayload>,
}

fn ledger_path_for_home(home: &Path) -> PathBuf {
    home.join(LEDGER_FILE)
}

fn marks_path_for_home(home: &Path) -> PathBuf {
    home.join(MARKS_FILE)
}

fn mark_key(agent_id: &str, vendor: &str, session_id: &str) -> String {
    format!(
        "{}::{}::{}",
        agent_id.trim(),
        vendor.trim().to_ascii_lowercase(),
        session_id.trim()
    )
}

fn load_marks_for_home(home: &Path) -> BTreeMap<String, bool> {
    let Ok(raw) = std::fs::read_to_string(marks_path_for_home(home)) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, bool>>(&raw).unwrap_or_default()
}

fn save_marks_for_home(home: &Path, marks: &BTreeMap<String, bool>) -> Result<(), String> {
    let path = marks_path_for_home(home);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_string_pretty(marks).map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| e.to_string())
}

fn load_bindings_for_home(home: &Path) -> Vec<OffloadThreadBinding> {
    let Ok(raw) = std::fs::read_to_string(ledger_path_for_home(home)) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<OffloadThreadBinding>>(&raw).unwrap_or_default()
}

fn save_bindings_for_home(home: &Path, bindings: &[OffloadThreadBinding]) -> Result<(), String> {
    let path = ledger_path_for_home(home);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_string_pretty(bindings).map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| e.to_string())
}

fn load_bindings(state: &GatewayState) -> Vec<OffloadThreadBinding> {
    load_bindings_for_home(&plobi_home_for_state(state))
}

fn save_bindings(state: &GatewayState, bindings: &[OffloadThreadBinding]) -> Result<(), String> {
    save_bindings_for_home(&plobi_home_for_state(state), bindings)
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
    matched_auto: bool,
}

fn is_safe_sql_ident(name: &str) -> bool {
    let t = name.trim();
    !t.is_empty() && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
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

fn decode_file_uri_to_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_scheme = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    crate::routes::percent_decode_segment(without_scheme)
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

fn project_keywords_for_agent(agent_id: &str, project_paths: &[String]) -> Vec<String> {
    let mut keys: BTreeSet<String> = BTreeSet::new();
    let aid = agent_id.trim().to_ascii_lowercase();
    if aid.len() >= 3 && aid != "default" {
        keys.insert(aid);
    }
    for p in project_paths {
        let norm = normalize_dir_for_match(p);
        if let Some(base) = Path::new(&norm).file_name().and_then(|s| s.to_str()) {
            let lower = base.trim().to_ascii_lowercase();
            if lower.len() >= 3 {
                keys.insert(lower);
            }
        }
    }
    keys.into_iter().collect()
}

fn text_matches_keywords(text: &str, keywords: &[String]) -> bool {
    if keywords.is_empty() || text.trim().is_empty() {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    keywords.iter().any(|k| lower.contains(k.as_str()))
}

fn truncate_title(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let head: String = collapsed
            .chars()
            .take(max_chars.saturating_sub(1))
            .collect();
        format!("{head}…")
    }
}

fn is_synthetic_system_prompt(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("[SYSTEM NOTIFICATION - NOT USER INPUT]")
        || trimmed.starts_with("<system-reminder>")
}

fn strip_wrapper_tag(text: &str, tag: &str) -> String {
    let trimmed = text.trim();
    if tag.is_empty() {
        return trimmed.to_string();
    }
    if tag.starts_with('<') && tag.ends_with('>') {
        let close = format!("</{}", &tag[1..]);
        if let Some(start) = trimmed.find(tag) {
            let after = &trimmed[start + tag.len()..];
            if let Some(end) = after.find(&close) {
                return after[..end].trim().to_string();
            }
            return after.trim().to_string();
        }
        return trimmed.to_string();
    }
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    if let (Some(s), Some(e)) = (trimmed.find(&open), trimmed.find(&close)) {
        if e > s + open.len() {
            return trimmed[s + open.len()..e].trim().to_string();
        }
    }
    trimmed.to_string()
}

#[derive(Debug, Clone, Default)]
struct FirstUserSpec {
    table: String,
    id_column: String,
    role_column: String,
    role_value: String,
    order_column: String,
    content_column: String,
}

#[derive(Debug, Clone, Default)]
struct GuestSessionSpec {
    vendor: String,
    shape: String,
    transcript_shape: String,
    root_candidates: Vec<String>,
    db_candidates: Vec<String>,
    transcript_root_candidates: Vec<String>,
    jsonl_subdir: String,
    project_file: String,
    transcript_glob: String,
    accept_types: Vec<String>,
    ts_field: String,
    header_id_field: String,
    header_updated_field: String,
    table: String,
    id_column: String,
    title_column: String,
    title_fallback_column: String,
    project_column: String,
    project_mode: String,
    updated_column: String,
    order_by: String,
    first_user: Option<FirstUserSpec>,
    transcript_table: String,
    transcript_id_column: String,
    transcript_role_column: String,
    transcript_content_column: String,
    transcript_order_column: String,
    transcript_ts_column: String,
    kind_roles: Vec<(String, String)>,
    strip_wrapper: String,
    skip_contents: Vec<String>,
    // json-session-dir / json-messages fields
    meta_id_field: String,
    meta_title_field: String,
    meta_project_field: String,
    meta_updated_field: String,
    meta_updated_fallback_field: String,
    messages_field: String,
    message_role_field: String,
    message_content_field: String,
    message_ts_field: String,
    // sqlite-kv-json fields
    kv_table: String,
    kv_key_prefix: String,
    kv_order_key: String,
    kv_map_key: String,
    kv_role_types: Vec<(String, String)>,
    kv_text_keys: Vec<String>,
    // sqlite-turn-pairs fields
    turn_user_column: String,
    turn_assistant_column: String,
    // sqlite-parts fields
    transcript_part_table: String,
    transcript_part_message_column: String,
    transcript_part_content_column: String,
    transcript_part_order_column: String,
    transcript_message_id_column: String,
    transcript_data_column: String,
    transcript_role_field: String,
    user_text_field: String,
}

#[derive(Debug, Clone, Default)]
struct GuestLaunchSpec {
    binary_name: String,
    cli_dirs: Vec<String>,
    acp_command: Vec<String>,
    acp_args: Vec<String>,
    resume_argv: Vec<String>,
    argv_template: Vec<String>,
    skip_flag: Vec<String>,
    legs: Vec<String>,
    prefer_leg: String,
    cdp_port: Option<u16>,
    gui_app: String,
    gui_apps: Vec<String>,
}

impl GuestLaunchSpec {
    fn has_leg(&self, name: &str) -> bool {
        self.legs.iter().any(|l| l.eq_ignore_ascii_case(name))
    }

    fn has_cdp_leg(&self) -> bool {
        self.has_leg("cdp") || self.cdp_port.is_some()
    }

    fn resolved_gui_apps(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        if !self.gui_app.trim().is_empty() {
            out.push(self.gui_app.trim().to_string());
        }
        for app in &self.gui_apps {
            let trimmed = app.trim();
            if !trimmed.is_empty()
                && !out
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(trimmed))
            {
                out.push(trimmed.to_string());
            }
        }
        out
    }

    fn has_gui_apps(&self) -> bool {
        !self.resolved_gui_apps().is_empty()
    }

    fn can_send_via_cua(&self, cua_ready: bool) -> bool {
        cua_ready && (self.has_cdp_leg() || self.has_gui_apps())
    }

    fn is_gui_only(&self) -> bool {
        let has_non_gui = self.has_leg("cli")
            || self.has_leg("acp")
            || self.has_cdp_leg()
            || !self.acp_command.is_empty()
            || !self.acp_args.is_empty()
            || !self.resume_argv.is_empty();
        self.prefer_leg.eq_ignore_ascii_case("gui") && !has_non_gui
    }

    fn has_send_channel(&self) -> bool {
        !self.is_gui_only()
            && (!self.resume_argv.is_empty()
                || !self.acp_command.is_empty()
                || !self.acp_args.is_empty())
    }
}

fn yaml_u16(val: &serde_yaml::Value, key: &str) -> Option<u16> {
    val.get(key)
        .and_then(serde_yaml::Value::as_u64)
        .and_then(|v| u16::try_from(v).ok())
}

fn yaml_str(val: &serde_yaml::Value, key: &str) -> String {
    val.get(key)
        .and_then(serde_yaml::Value::as_str)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn yaml_str_list(val: &serde_yaml::Value, key: &str) -> Vec<String> {
    val.get(key)
        .and_then(serde_yaml::Value::as_sequence)
        .map(|seq| {
            seq.iter()
                .filter_map(serde_yaml::Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn yaml_candidates(val: &serde_yaml::Value, rule_key: &str) -> Vec<String> {
    val.get(rule_key)
        .map(|rule| yaml_str_list(rule, "candidates"))
        .unwrap_or_default()
}

fn load_guest_yaml_value(plugin_dir: &Path) -> Option<serde_yaml::Value> {
    if let Ok(raw) = std::fs::read_to_string(plugin_dir.join("plugin.json")) {
        if let Ok(json_val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(guest) = json_val.get("guest") {
                if let Ok(yaml_val) = serde_yaml::to_value(guest) {
                    return Some(yaml_val);
                }
            }
        }
    }
    let text = std::fs::read_to_string(plugin_dir.join("plugin.yaml")).ok()?;
    let root: serde_yaml::Value = serde_yaml::from_str(&text).ok()?;
    root.get("guest").cloned()
}

fn parse_guest_launch_spec(plugin_dir: &Path) -> Option<GuestLaunchSpec> {
    let guest = load_guest_yaml_value(plugin_dir)?;
    Some(GuestLaunchSpec {
        binary_name: yaml_str(&guest, "binary_name"),
        cli_dirs: yaml_str_list(&guest, "cli_dirs"),
        acp_command: yaml_str_list(&guest, "acp_command"),
        acp_args: yaml_str_list(&guest, "acp_args"),
        resume_argv: yaml_str_list(&guest, "resume_argv"),
        argv_template: yaml_str_list(&guest, "argv_template"),
        skip_flag: yaml_str_list(&guest, "skip_flag"),
        legs: yaml_str_list(&guest, "legs"),
        prefer_leg: yaml_str(&guest, "prefer_leg"),
        cdp_port: yaml_u16(&guest, "cdp_port"),
        gui_app: yaml_str(&guest, "gui_app"),
        gui_apps: yaml_str_list(&guest, "gui_apps"),
    })
}

/// Parses the declarative `guest.session` contract owned by each guest plugin's `plugin.json` (fallback `plugin.yaml`).
/// The host never hardcodes vendor directories, filenames, SQL tables, or message types.
fn parse_guest_session_spec(plugin_dir: &Path, fallback_vendor: &str) -> Option<GuestSessionSpec> {
    let guest = load_guest_yaml_value(plugin_dir)?;
    let session = guest.get("session")?;

    let shape = yaml_str(session, "shape");
    let root_candidates = yaml_candidates(session, "root_rule");
    let db_candidates = yaml_candidates(session, "db_rule");
    if shape.is_empty() || (root_candidates.is_empty() && db_candidates.is_empty()) {
        return None;
    }

    let vendor = {
        let v = yaml_str(session, "vendor");
        if v.is_empty() {
            fallback_vendor.trim().to_string()
        } else {
            v
        }
    };
    let accept_types = {
        let list = yaml_str_list(session, "accept_types");
        if list.is_empty() {
            vec!["user".to_string(), "assistant".to_string()]
        } else {
            list
        }
    };
    let ts_field = {
        let v = yaml_str(session, "ts_field");
        if v.is_empty() {
            "timestamp".to_string()
        } else {
            v
        }
    };
    let first_user = session.get("first_user").map(|fu| FirstUserSpec {
        table: yaml_str(fu, "table"),
        id_column: yaml_str(fu, "id_column"),
        role_column: yaml_str(fu, "role_column"),
        role_value: yaml_str(fu, "role_value"),
        order_column: yaml_str(fu, "order_column"),
        content_column: yaml_str(fu, "content_column"),
    });
    let kind_roles = session
        .get("kind_roles")
        .and_then(serde_yaml::Value::as_sequence)
        .map(|seq| {
            seq.iter()
                .filter_map(|item| {
                    let pair = item.as_sequence()?;
                    let k = pair.first()?.as_str()?.trim().to_string();
                    let r = pair.get(1)?.as_str()?.trim().to_string();
                    if k.is_empty() || r.is_empty() {
                        None
                    } else {
                        Some((k, r))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let kv_role_types = session
        .get("kv_role_types")
        .and_then(serde_yaml::Value::as_sequence)
        .map(|seq| {
            seq.iter()
                .filter_map(|item| {
                    let pair = item.as_sequence()?;
                    let k = match pair.first()? {
                        serde_yaml::Value::String(s) => s.trim().to_string(),
                        serde_yaml::Value::Number(n) => n.to_string(),
                        _ => return None,
                    };
                    let r = pair.get(1)?.as_str()?.trim().to_string();
                    if k.is_empty() || r.is_empty() {
                        None
                    } else {
                        Some((k, r))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    Some(GuestSessionSpec {
        vendor,
        shape,
        transcript_shape: yaml_str(session, "transcript_shape"),
        root_candidates,
        db_candidates,
        transcript_root_candidates: yaml_candidates(session, "transcript_root_rule"),
        jsonl_subdir: yaml_str(session, "jsonl_subdir"),
        project_file: yaml_str(session, "project_file"),
        transcript_glob: yaml_str(session, "transcript_glob"),
        accept_types,
        ts_field,
        header_id_field: yaml_str(session, "header_id_field"),
        header_updated_field: yaml_str(session, "header_updated_field"),
        table: yaml_str(session, "table"),
        id_column: yaml_str(session, "id_column"),
        title_column: yaml_str(session, "title_column"),
        title_fallback_column: yaml_str(session, "title_fallback_column"),
        project_column: yaml_str(session, "project_column"),
        project_mode: yaml_str(session, "project_mode"),
        updated_column: yaml_str(session, "updated_column"),
        order_by: yaml_str(session, "order_by"),
        first_user,
        transcript_table: yaml_str(session, "transcript_table"),
        transcript_id_column: yaml_str(session, "transcript_id_column"),
        transcript_role_column: yaml_str(session, "transcript_role_column"),
        transcript_content_column: yaml_str(session, "transcript_content_column"),
        transcript_order_column: yaml_str(session, "transcript_order_column"),
        transcript_ts_column: yaml_str(session, "transcript_ts_column"),
        kind_roles,
        strip_wrapper: yaml_str(session, "strip_wrapper"),
        skip_contents: yaml_str_list(session, "skip_contents"),
        meta_id_field: yaml_str(session, "meta_id_field"),
        meta_title_field: yaml_str(session, "meta_title_field"),
        meta_project_field: yaml_str(session, "meta_project_field"),
        meta_updated_field: yaml_str(session, "meta_updated_field"),
        meta_updated_fallback_field: yaml_str(session, "meta_updated_fallback_field"),
        messages_field: yaml_str(session, "messages_field"),
        message_role_field: yaml_str(session, "message_role_field"),
        message_content_field: yaml_str(session, "message_content_field"),
        message_ts_field: yaml_str(session, "message_ts_field"),
        kv_table: yaml_str(session, "kv_table"),
        kv_key_prefix: yaml_str(session, "kv_key_prefix"),
        kv_order_key: yaml_str(session, "kv_order_key"),
        kv_map_key: yaml_str(session, "kv_map_key"),
        kv_role_types,
        kv_text_keys: yaml_str_list(session, "kv_text_keys"),
        turn_user_column: yaml_str(session, "turn_user_column"),
        turn_assistant_column: yaml_str(session, "turn_assistant_column"),
        transcript_part_table: yaml_str(session, "transcript_part_table"),
        transcript_part_message_column: yaml_str(session, "transcript_part_message_column"),
        transcript_part_content_column: yaml_str(session, "transcript_part_content_column"),
        transcript_part_order_column: yaml_str(session, "transcript_part_order_column"),
        transcript_message_id_column: yaml_str(session, "transcript_message_id_column"),
        transcript_data_column: yaml_str(session, "transcript_data_column"),
        transcript_role_field: yaml_str(session, "transcript_role_field"),
        user_text_field: yaml_str(session, "user_text_field"),
    })
}

fn resolve_path_candidate(raw: &str, expect_file: bool) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('\'').trim_matches('"');
    let p = if let Some(rest) = trimmed.strip_prefix("env:") {
        let (var, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let base = std::env::var_os(var.trim())?;
        let mut path = PathBuf::from(base);
        if !sub.trim().is_empty() {
            path = path.join(sub.trim());
        }
        path
    } else if let Some(rest) = trimmed.strip_prefix("home:") {
        let (rel, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        let mut path = PathBuf::from(home).join(rel.trim());
        if !sub.trim().is_empty() {
            path = path.join(sub.trim());
        }
        path
    } else if let Some(rest) = trimmed.strip_prefix("literal:") {
        let (abs, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let mut path = PathBuf::from(abs.trim());
        if !sub.trim().is_empty() {
            path = path.join(sub.trim());
        }
        path
    } else if let Some(rest) = trimmed.strip_prefix("localappdata:") {
        let (var, sub) = rest.split_once('|').unwrap_or((rest, ""));
        let base = std::env::var_os(var.trim())?;
        let mut path = PathBuf::from(base);
        if !sub.trim().is_empty() {
            path = path.join(sub.trim());
        }
        path
    } else {
        PathBuf::from(trimmed)
    };
    if expect_file {
        p.is_file().then_some(p)
    } else {
        p.is_dir().then_some(p)
    }
}

fn resolve_root_from_candidates(candidates: &[String]) -> Option<PathBuf> {
    candidates
        .iter()
        .find_map(|c| resolve_path_candidate(c, false))
}

fn resolve_db_from_candidates(candidates: &[String]) -> Option<PathBuf> {
    candidates
        .iter()
        .find_map(|c| resolve_path_candidate(c, true))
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

fn find_guest_launch_spec(state: &GatewayState, vendor: &str) -> Option<GuestLaunchSpec> {
    for entry in discover_for_state(state) {
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if slug.eq_ignore_ascii_case(vendor) {
            return parse_guest_launch_spec(&entry.dir_path);
        }
    }
    None
}

fn find_binary_for_guest(binary_name: &str, cli_dirs: &[String]) -> Option<PathBuf> {
    let clean = binary_name.trim();
    if clean.is_empty() {
        return None;
    }
    let direct = PathBuf::from(clean);
    if direct.is_absolute() && direct.is_file() {
        return Some(direct);
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let full = dir.join(clean);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    for dir in cli_dirs {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let full = PathBuf::from(trimmed).join(clean);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let full = PathBuf::from(extra).join(clean);
        if full.is_file() {
            return Some(full);
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        let h = PathBuf::from(home);
        for rel in [
            ".local/bin",
            ".npm-global/bin",
            ".cargo/bin",
            ".volta/bin",
            ".bun/bin",
        ] {
            let full = h.join(rel).join(clean);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

/// Returns the platform-native Computer-Use driver plugin name for `os`.
pub(crate) fn cua_plugin_name_for_os(os: &str) -> &'static str {
    match os {
        "windows" => "Cua-Windows",
        "linux" => "Cua-Linux",
        _ => "Cua-Macos",
    }
}

/// Returns the active OS Computer-Use driver plugin name.
pub(crate) fn active_cua_plugin_name() -> &'static str {
    cua_plugin_name_for_os(std::env::consts::OS)
}

/// Returns whether the platform CUA driver plugin (or fallback `Cua-Macos`) is enabled.
pub(crate) fn is_cua_plugin_enabled(state: &GatewayState) -> bool {
    let primary = active_cua_plugin_name();
    crate::plugin_routes::is_plugin_enabled(state, primary)
        || (primary != "Cua-Macos" && crate::plugin_routes::is_plugin_enabled(state, "Cua-Macos"))
}

/// Resolves the active platform's `cua-driver` executable: prefers `PATH` / standard CLI dirs,
/// then falls back to the bundled executable inside the discovered platform plugin.
pub(crate) fn find_cua_driver_binary(state: &GatewayState) -> Option<PathBuf> {
    let primary = active_cua_plugin_name();
    let plugin_candidates: &[&str] = if primary == "Cua-Macos" {
        &["Cua-Macos"]
    } else {
        &[primary, "Cua-Macos"]
    };
    let bin_candidates = ["cua-driver", "cua-driver-windows", "cua-driver-linux"];
    for bin_name in bin_candidates {
        if let Some(found) = find_binary_for_guest(bin_name, &[]) {
            return Some(found);
        }
    }
    let discovered = discover_for_state(state);
    for plugin_id in plugin_candidates {
        for entry in &discovered {
            if entry.manifest.matches_id(&entry.dir_name, plugin_id) {
                for bin_name in bin_candidates {
                    let bundled = entry.dir_path.join("bin").join(bin_name);
                    if bundled.is_file() {
                        return Some(bundled);
                    }
                }
            }
        }
    }
    None
}

fn extract_message_text_from_value(val: &Value) -> String {
    if let Some(text) = val.pointer("/humanInput/text").and_then(Value::as_str) {
        let t = text.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    for pointer in ["/message/content", "/content", "/text"] {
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

fn parse_jsonl_session_header(
    path: &Path,
    vendor: &str,
    default_cwd: &str,
    spec: Option<&GuestSessionSpec>,
) -> Option<DiscoveredGuestSession> {
    let file = std::fs::File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session_id = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut cwd = default_cwd.trim().to_string();
    let mut title = String::new();
    let mut first_ts = String::new();
    let id_field = spec
        .map(|s| s.header_id_field.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("sessionId");
    let updated_field = spec
        .map(|s| s.header_updated_field.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("lastUpdated");
    let mut header_updated = String::new();

    for line in reader.lines().take(64).flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(sid) = val.get(id_field).and_then(Value::as_str) {
            if !sid.trim().is_empty() {
                session_id = sid.trim().to_string();
            }
        }
        if header_updated.is_empty() {
            if let Some(up) = val.get(updated_field).and_then(Value::as_str) {
                if !up.trim().is_empty() {
                    header_updated = up.trim().to_string();
                }
            }
        }
        match val.get("type").and_then(Value::as_str) {
            Some("workspace-directories") => {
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
                let text = if let Some(sp) = spec {
                    strip_wrapper_tag(&text, &sp.strip_wrapper)
                } else {
                    text
                };
                if !text.is_empty() && !is_synthetic_system_prompt(&text) {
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
    let updated_at = if !header_updated.is_empty() {
        header_updated
    } else {
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(system_time_to_utc_iso)
            .unwrap_or_else(|_| first_ts.clone())
    };
    Some(DiscoveredGuestSession {
        vendor: vendor.to_string(),
        native_session_id: session_id,
        cwd,
        title,
        updated_at,
        matched_auto: false,
    })
}

#[cfg(test)]
fn discover_jsonl_dir_sessions(
    vendor: &str,
    projects_root: &Path,
    project_paths: &[String],
) -> Vec<DiscoveredGuestSession> {
    discover_jsonl_dir_sessions_with_spec(vendor, projects_root, project_paths, None)
}

#[cfg(test)]
fn discover_jsonl_dir_sessions_with_spec(
    vendor: &str,
    projects_root: &Path,
    project_paths: &[String],
    spec: Option<&GuestSessionSpec>,
) -> Vec<DiscoveredGuestSession> {
    discover_jsonl_dir_sessions_mode(vendor, projects_root, project_paths, spec, false)
}

fn discover_jsonl_dir_sessions_mode(
    vendor: &str,
    projects_root: &Path,
    project_paths: &[String],
    spec: Option<&GuestSessionSpec>,
    include_unmatched: bool,
) -> Vec<DiscoveredGuestSession> {
    let Ok(project_dirs) = std::fs::read_dir(projects_root) else {
        return Vec::new();
    };
    let subdir = spec
        .map(|s| s.jsonl_subdir.trim())
        .filter(|s| !s.is_empty());
    let project_file = spec
        .map(|s| s.project_file.trim())
        .filter(|s| !s.is_empty());

    let mut out = Vec::new();
    for entry in project_dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let default_cwd = project_file
            .and_then(|pf| std::fs::read_to_string(dir_path.join(pf)).ok())
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let scan_dir = match subdir {
            Some(sub) => dir_path.join(sub),
            None => dir_path.clone(),
        };
        let Ok(files) = std::fs::read_dir(&scan_dir) else {
            continue;
        };
        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            if file_path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(mut sess) =
                parse_jsonl_session_header(&file_path, vendor, &default_cwd, spec)
            {
                let matched = path_matches_project(&sess.cwd, project_paths);
                sess.matched_auto = matched;
                if matched || include_unmatched {
                    out.push(sess);
                }
            }
        }
    }
    out
}

fn open_sqlite_readonly(db_path: &Path) -> Option<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    Connection::open_with_flags(db_path, flags).ok()
}

fn extract_sqlite_project_cwd(raw: &str, project_mode: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if project_mode == "json-uri-list" {
        if let Ok(arr) = serde_json::from_str::<Vec<String>>(trimmed) {
            if let Some(first) = arr.first() {
                return decode_file_uri_to_path(first);
            }
        }
        return String::new();
    }
    trimmed.to_string()
}

fn project_uri_list_matches(raw: &str, project_paths: &[String]) -> bool {
    if project_paths.is_empty() {
        return true;
    }
    if let Ok(arr) = serde_json::from_str::<Vec<String>>(raw) {
        return arr
            .iter()
            .map(|u| decode_file_uri_to_path(u))
            .any(|p| path_matches_project(&p, project_paths));
    }
    false
}

#[cfg(test)]
fn discover_sqlite_rows_sessions(
    spec: &GuestSessionSpec,
    db_path: &Path,
    agent_id: &str,
    project_paths: &[String],
) -> Vec<DiscoveredGuestSession> {
    discover_sqlite_rows_sessions_mode(spec, db_path, agent_id, project_paths, false)
}

fn discover_sqlite_rows_sessions_mode(
    spec: &GuestSessionSpec,
    db_path: &Path,
    agent_id: &str,
    project_paths: &[String],
    include_unmatched: bool,
) -> Vec<DiscoveredGuestSession> {
    if !is_safe_sql_ident(&spec.table) || !is_safe_sql_ident(&spec.id_column) {
        return Vec::new();
    }
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return Vec::new();
    };
    let title_expr = if is_safe_sql_ident(&spec.title_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.title_column)
    } else {
        "''".to_string()
    };
    let fallback_expr = if is_safe_sql_ident(&spec.title_fallback_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.title_fallback_column)
    } else {
        "''".to_string()
    };
    let project_expr = if is_safe_sql_ident(&spec.project_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.project_column)
    } else {
        "''".to_string()
    };
    let updated_expr = if is_safe_sql_ident(&spec.updated_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.updated_column)
    } else {
        "''".to_string()
    };
    let order_clause = if !spec.order_by.trim().is_empty() {
        let mut tokens = spec.order_by.split_whitespace();
        match (tokens.next(), tokens.next()) {
            (Some(col), Some(dir))
                if is_safe_sql_ident(col)
                    && (dir.eq_ignore_ascii_case("asc") || dir.eq_ignore_ascii_case("desc")) =>
            {
                format!(" ORDER BY {col} {}", dir.to_ascii_uppercase())
            }
            (Some(col), None) if is_safe_sql_ident(col) => format!(" ORDER BY {col}"),
            _ => String::new(),
        }
    } else {
        String::new()
    };

    let sql = format!(
        "SELECT CAST({id} AS TEXT), {title_expr}, {fallback_expr}, {project_expr}, {updated_expr} FROM {table}{order_clause} LIMIT 200",
        id = spec.id_column,
        table = spec.table,
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let keywords = project_keywords_for_agent(agent_id, project_paths);
    let has_project_col = is_safe_sql_ident(&spec.project_column);

    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0).unwrap_or_default(),
            row.get::<_, String>(1).unwrap_or_default(),
            row.get::<_, String>(2).unwrap_or_default(),
            row.get::<_, String>(3).unwrap_or_default(),
            row.get::<_, String>(4).unwrap_or_default(),
        ))
    });
    let Ok(iter) = rows else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in iter.flatten() {
        let (sid, raw_title, raw_fallback, raw_project, updated_at) = item;
        if sid.trim().is_empty() {
            continue;
        }
        let mut title = if !raw_title.trim().is_empty() {
            raw_title.trim().to_string()
        } else {
            raw_fallback.trim().to_string()
        };
        let mut first_user_text = String::new();
        if let Some(ref fu) = spec.first_user {
            if is_safe_sql_ident(&fu.table)
                && is_safe_sql_ident(&fu.id_column)
                && is_safe_sql_ident(&fu.role_column)
                && is_safe_sql_ident(&fu.content_column)
                && is_safe_sql_ident(&fu.order_column)
            {
                let fu_sql = format!(
                    "SELECT COALESCE(CAST({content} AS TEXT), '') FROM {table} WHERE CAST({id} AS TEXT) = ?1 AND {role} = ?2 ORDER BY {order} ASC LIMIT 1",
                    content = fu.content_column,
                    table = fu.table,
                    id = fu.id_column,
                    role = fu.role_column,
                    order = fu.order_column,
                );
                if let Ok(found) =
                    conn.query_row(&fu_sql, rusqlite::params![sid, fu.role_value], |r| {
                        r.get::<_, String>(0)
                    })
                {
                    first_user_text = found.trim().to_string();
                    if title.is_empty() && !first_user_text.is_empty() {
                        title = first_user_text.clone();
                    }
                }
            }
        }

        let matched = if has_project_col && !raw_project.trim().is_empty() {
            if spec.project_mode == "json-uri-list" {
                project_uri_list_matches(&raw_project, project_paths)
                    || text_matches_keywords(&title, &keywords)
            } else {
                path_matches_project(&raw_project, project_paths)
                    || text_matches_keywords(&title, &keywords)
            }
        } else if !project_paths.is_empty() {
            text_matches_keywords(&title, &keywords)
                || text_matches_keywords(&first_user_text, &keywords)
        } else {
            true
        };

        if !matched && !include_unmatched {
            continue;
        }
        let cwd = extract_sqlite_project_cwd(&raw_project, &spec.project_mode);
        out.push(DiscoveredGuestSession {
            vendor: spec.vendor.clone(),
            native_session_id: sid.trim().to_string(),
            cwd,
            title: truncate_title(&title, 60),
            updated_at: updated_at.trim().to_string(),
            matched_auto: matched,
        });
    }
    out
}

fn epoch_ms_or_str_to_iso(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        let t = s.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if let Some(ms) = val.as_i64().or_else(|| val.as_u64().map(|v| v as i64)) {
        if ms > 0 {
            let secs = if ms > 10_000_000_000 { ms / 1000 } else { ms };
            return system_time_to_utc_iso(
                std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs.max(0) as u64),
            );
        }
    }
    String::new()
}

fn discover_json_session_dir_mode(
    spec: &GuestSessionSpec,
    root: &Path,
    agent_id: &str,
    project_paths: &[String],
    include_unmatched: bool,
) -> Vec<DiscoveredGuestSession> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let id_field = if spec.meta_id_field.is_empty() {
        "session_id"
    } else {
        spec.meta_id_field.as_str()
    };
    let title_field = if spec.meta_title_field.is_empty() {
        "prompt"
    } else {
        spec.meta_title_field.as_str()
    };
    let project_field = if spec.meta_project_field.is_empty() {
        "cwd"
    } else {
        spec.meta_project_field.as_str()
    };
    let updated_field = if spec.meta_updated_field.is_empty() {
        "ended_at"
    } else {
        spec.meta_updated_field.as_str()
    };
    let fallback_field = if spec.meta_updated_fallback_field.is_empty() {
        "started_at"
    } else {
        spec.meta_updated_fallback_field.as_str()
    };
    let keywords = project_keywords_for_agent(agent_id, project_paths);

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if fname.ends_with(".messages.json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let sid = val
            .get(id_field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                path.file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            });
        if sid.is_empty() {
            continue;
        }
        let cwd = val
            .get(project_field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let raw_title = val.get(title_field).and_then(Value::as_str).unwrap_or("");
        let title = truncate_title(&strip_wrapper_tag(raw_title, &spec.strip_wrapper), 60);
        let updated_at = val
            .get(updated_field)
            .map(epoch_ms_or_str_to_iso)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                val.get(fallback_field)
                    .map(epoch_ms_or_str_to_iso)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| {
                std::fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .map(system_time_to_utc_iso)
                    .unwrap_or_default()
            });
        let matched = if !cwd.is_empty() {
            path_matches_project(&cwd, project_paths) || text_matches_keywords(&title, &keywords)
        } else if !project_paths.is_empty() {
            text_matches_keywords(&title, &keywords)
        } else {
            true
        };
        if !matched && !include_unmatched {
            continue;
        }
        out.push(DiscoveredGuestSession {
            vendor: spec.vendor.clone(),
            native_session_id: sid,
            cwd,
            title,
            updated_at,
            matched_auto: matched,
        });
    }
    out
}

fn read_json_messages_transcript(
    root: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    let candidate = root.join(format!("{session_id}.messages.json"));
    let path = if candidate.is_file() {
        candidate
    } else {
        let entries = std::fs::read_dir(root).ok()?;
        entries.flatten().map(|e| e.path()).find(|p| {
            let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            fname.ends_with(".messages.json") && fname.contains(session_id)
        })?
    };
    let raw = std::fs::read_to_string(&path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let msg_field = if spec.messages_field.is_empty() {
        "messages"
    } else {
        spec.messages_field.as_str()
    };
    let role_field = if spec.message_role_field.is_empty() {
        "role"
    } else {
        spec.message_role_field.as_str()
    };
    let content_field = if spec.message_content_field.is_empty() {
        "content"
    } else {
        spec.message_content_field.as_str()
    };
    let ts_field = if spec.message_ts_field.is_empty() {
        "ts"
    } else {
        spec.message_ts_field.as_str()
    };
    let arr = val
        .get(msg_field)
        .and_then(Value::as_array)
        .or_else(|| val.as_array())?;
    let mut messages = Vec::new();
    for item in arr {
        let raw_role = item
            .get(role_field)
            .and_then(Value::as_str)
            .unwrap_or("assistant");
        let role =
            if raw_role.eq_ignore_ascii_case("user") || raw_role.eq_ignore_ascii_case("human") {
                "user"
            } else {
                "assistant"
            };
        let raw_text = item
            .get(content_field)
            .map(|c| {
                if let Some(s) = c.as_str() {
                    s.trim().to_string()
                } else if let Some(blocks) = c.as_array() {
                    blocks
                        .iter()
                        .filter_map(|b| {
                            if let Some(s) = b.as_str() {
                                Some(s.trim().to_string())
                            } else if b.get("type").and_then(Value::as_str) == Some("text") {
                                b.get("text")
                                    .and_then(Value::as_str)
                                    .map(|s| s.trim().to_string())
                            } else {
                                None
                            }
                        })
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(
                            "

",
                        )
                } else {
                    String::new()
                }
            })
            .unwrap_or_default();
        let text = strip_wrapper_tag(&raw_text, &spec.strip_wrapper);
        if text.is_empty() || is_synthetic_system_prompt(&text) {
            continue;
        }
        let ts = item
            .get(ts_field)
            .map(epoch_ms_or_str_to_iso)
            .unwrap_or_default();
        messages.push(json!({
            "role": role,
            "text": text,
            "ts": ts,
        }));
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn discover_sqlite_kv_json_mode(
    spec: &GuestSessionSpec,
    db_path: &Path,
    agent_id: &str,
    project_paths: &[String],
    include_unmatched: bool,
) -> Vec<DiscoveredGuestSession> {
    if !is_safe_sql_ident(&spec.kv_table) || spec.kv_key_prefix.trim().is_empty() {
        return Vec::new();
    }
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return Vec::new();
    };
    let like_pattern = format!("{}%", spec.kv_key_prefix);
    let sql = format!(
        "SELECT key, CAST(value AS TEXT) FROM {table} WHERE key LIKE ?1 LIMIT 200",
        table = spec.kv_table,
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let rows = stmt.query_map(rusqlite::params![like_pattern], |r| {
        Ok((
            r.get::<_, String>(0).unwrap_or_default(),
            r.get::<_, String>(1).unwrap_or_default(),
        ))
    });
    let Ok(iter) = rows else {
        return Vec::new();
    };
    let keywords = project_keywords_for_agent(agent_id, project_paths);
    let mut out = Vec::new();
    for item in iter.flatten() {
        let (key, raw_json) = item;
        let sid = key
            .strip_prefix(&spec.kv_key_prefix)
            .unwrap_or(&key)
            .trim()
            .to_string();
        if sid.is_empty() || sid.starts_with("draft-") || sid == "empty-state-draft" {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(&raw_json) else {
            continue;
        };
        let title = val
            .get("name")
            .or_else(|| val.get("title"))
            .and_then(Value::as_str)
            .map(|s| truncate_title(s, 60))
            .unwrap_or_else(|| sid.chars().take(8).collect());
        let updated_at = val
            .get("lastUpdatedAt")
            .or_else(|| val.get("createdAt"))
            .map(epoch_ms_or_str_to_iso)
            .unwrap_or_default();
        let matched = if project_paths.is_empty() {
            true
        } else {
            text_matches_keywords(&title, &keywords)
        };
        if !matched && !include_unmatched {
            continue;
        }
        out.push(DiscoveredGuestSession {
            vendor: spec.vendor.clone(),
            native_session_id: sid,
            cwd: String::new(),
            title,
            updated_at,
            matched_auto: matched,
        });
    }
    out
}

fn read_sqlite_kv_json_transcript(
    db_path: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    if !is_safe_sql_ident(&spec.kv_table) || spec.kv_key_prefix.trim().is_empty() {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let full_key = format!("{}{}", spec.kv_key_prefix, session_id);
    let sql = format!(
        "SELECT CAST(value AS TEXT) FROM {table} WHERE key = ?1 LIMIT 1",
        table = spec.kv_table,
    );
    let raw_json: String = conn
        .query_row(&sql, rusqlite::params![full_key], |r| r.get(0))
        .ok()?;
    let val: Value = serde_json::from_str(&raw_json).ok()?;
    let map_key = if spec.kv_map_key.is_empty() {
        "conversationMap"
    } else {
        spec.kv_map_key.as_str()
    };
    let order_key = if spec.kv_order_key.is_empty() {
        "fullConversationHeadersOnly"
    } else {
        spec.kv_order_key.as_str()
    };
    let text_keys: Vec<&str> = if spec.kv_text_keys.is_empty() {
        vec!["text", "richText"]
    } else {
        spec.kv_text_keys.iter().map(String::as_str).collect()
    };

    let map = val.get(map_key).and_then(Value::as_object);
    let headers = val.get(order_key).and_then(Value::as_array);
    let mut messages = Vec::new();
    let resolve_role = |item: &Value| -> &'static str {
        let raw_t = item
            .get("type")
            .or_else(|| item.get("role"))
            .map(|v| match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        if let Some((_, mapped)) = spec
            .kv_role_types
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(&raw_t))
        {
            if mapped.eq_ignore_ascii_case("user") {
                "user"
            } else {
                "assistant"
            }
        } else if raw_t == "1" || raw_t.eq_ignore_ascii_case("user") {
            "user"
        } else {
            "assistant"
        }
    };
    let resolve_text = |item: &Value| -> String {
        for k in &text_keys {
            if let Some(s) = item.get(*k).and_then(Value::as_str) {
                let t = s.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
        }
        String::new()
    };

    if let (Some(hdrs), Some(m)) = (headers, map) {
        for h in hdrs {
            let bid = h.get("bubbleId").and_then(Value::as_str).unwrap_or("");
            if let Some(item) = m.get(bid) {
                let text = resolve_text(item);
                if text.is_empty() {
                    continue;
                }
                messages.push(json!({ "role": resolve_role(item), "text": text, "ts": "" }));
            }
        }
    } else if let Some(arr) = val.get("conversation").and_then(Value::as_array) {
        for item in arr {
            let text = resolve_text(item);
            if text.is_empty() {
                continue;
            }
            messages.push(json!({ "role": resolve_role(item), "text": text, "ts": "" }));
        }
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn discover_sessions_from_specs_mode(
    specs: &[GuestSessionSpec],
    agent_id: &str,
    project_paths: &[String],
    include_unmatched: bool,
) -> (Vec<DiscoveredGuestSession>, BTreeMap<String, String>) {
    let mut sessions = Vec::new();
    let mut roots = BTreeMap::new();
    for spec in specs {
        let vendor_key = spec.vendor.to_ascii_lowercase();
        match spec.shape.as_str() {
            "jsonl-dir" => {
                if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
                    roots.insert(vendor_key, root.to_string_lossy().to_string());
                    sessions.extend(discover_jsonl_dir_sessions_mode(
                        &spec.vendor,
                        &root,
                        project_paths,
                        Some(spec),
                        include_unmatched,
                    ));
                }
            }
            "sqlite-rows" => {
                if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                    roots.insert(vendor_key, db_path.to_string_lossy().to_string());
                    sessions.extend(discover_sqlite_rows_sessions_mode(
                        spec,
                        &db_path,
                        agent_id,
                        project_paths,
                        include_unmatched,
                    ));
                }
            }
            "json-session-dir" => {
                if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
                    roots.insert(vendor_key, root.to_string_lossy().to_string());
                    sessions.extend(discover_json_session_dir_mode(
                        spec,
                        &root,
                        agent_id,
                        project_paths,
                        include_unmatched,
                    ));
                }
            }
            "sqlite-kv-json" => {
                if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                    roots.insert(vendor_key, db_path.to_string_lossy().to_string());
                    sessions.extend(discover_sqlite_kv_json_mode(
                        spec,
                        &db_path,
                        agent_id,
                        project_paths,
                        include_unmatched,
                    ));
                }
            }
            _ => {}
        }
    }
    (sessions, roots)
}

fn read_sqlite_summary_fallback(
    db_path: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    if !is_safe_sql_ident(&spec.table) || !is_safe_sql_ident(&spec.id_column) {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let title_expr = if is_safe_sql_ident(&spec.title_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.title_column)
    } else {
        "''".to_string()
    };
    let fallback_expr = if is_safe_sql_ident(&spec.title_fallback_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.title_fallback_column)
    } else {
        "''".to_string()
    };
    let project_expr = if is_safe_sql_ident(&spec.project_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.project_column)
    } else {
        "''".to_string()
    };
    let updated_expr = if is_safe_sql_ident(&spec.updated_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.updated_column)
    } else {
        "''".to_string()
    };
    let sql = format!(
        "SELECT {title_expr}, {fallback_expr}, {project_expr}, {updated_expr} FROM {table} WHERE CAST({id} AS TEXT) = ?1 LIMIT 1",
        table = spec.table,
        id = spec.id_column,
    );
    let (title, preview, raw_project, updated_at): (String, String, String, String) = conn
        .query_row(&sql, rusqlite::params![session_id], |r| {
            Ok((
                r.get::<_, String>(0).unwrap_or_default(),
                r.get::<_, String>(1).unwrap_or_default(),
                r.get::<_, String>(2).unwrap_or_default(),
                r.get::<_, String>(3).unwrap_or_default(),
            ))
        })
        .ok()?;
    let project = extract_sqlite_project_cwd(&raw_project, &spec.project_mode);
    let summary_text = if !preview.trim().is_empty() {
        format!(
            "（未找到本机完整对话文件，以下为索引摘要）

{}",
            preview.trim()
        )
    } else if !title.trim().is_empty() {
        format!("（未找到本机完整对话文件，索引标题：{}）", title.trim())
    } else {
        "（未找到本机完整对话文件）".to_string()
    };
    Some((
        project,
        vec![json!({
            "role": "assistant",
            "text": summary_text,
            "ts": updated_at.trim(),
        })],
    ))
}

fn find_jsonl_transcript_file(
    projects_root: &Path,
    session_id: &str,
    jsonl_subdir: &str,
) -> Option<PathBuf> {
    let target_name = format!("{session_id}.jsonl");
    let project_dirs = std::fs::read_dir(projects_root).ok()?;
    for entry in project_dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let scan_dir = if jsonl_subdir.trim().is_empty() {
            dir_path
        } else {
            dir_path.join(jsonl_subdir.trim())
        };
        let candidate = scan_dir.join(&target_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        // Fallback: prefix/suffix match for timestamped session filenames
        if let Ok(files) = std::fs::read_dir(&scan_dir) {
            let short_id: String = session_id.chars().take(8).collect();
            for fe in files.flatten() {
                let fp = fe.path();
                if fp.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                    let fname = fp.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if fname.contains(session_id)
                        || (short_id.len() >= 8 && fname.contains(&short_id))
                    {
                        return Some(fp);
                    }
                }
            }
        }
    }
    None
}

fn parse_jsonl_transcript_file(path: &Path, spec: &GuestSessionSpec) -> (String, Vec<Value>) {
    let Ok(file) = std::fs::File::open(path) else {
        return (String::new(), Vec::new());
    };
    let reader = BufReader::new(file);
    let mut project = String::new();
    if !spec.project_file.trim().is_empty() {
        if let Some(proj_dir) = path.parent().and_then(|p| {
            if spec.jsonl_subdir.trim().is_empty() {
                Some(p)
            } else {
                p.parent()
            }
        }) {
            if let Ok(raw) = std::fs::read_to_string(proj_dir.join(spec.project_file.trim())) {
                project = raw.trim().to_string();
            }
        }
    }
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
        let text = strip_wrapper_tag(&extract_message_text_from_value(&val), &spec.strip_wrapper);
        if text.is_empty() || is_synthetic_system_prompt(&text) {
            continue;
        }
        let ts = val
            .get(&spec.ts_field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let role = if kind.eq_ignore_ascii_case("user") {
            "user"
        } else {
            "assistant"
        };
        messages.push(json!({
            "role": role,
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

fn read_sqlite_dialogue_transcript(
    db_path: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    if !is_safe_sql_ident(&spec.transcript_table)
        || !is_safe_sql_ident(&spec.transcript_id_column)
        || !is_safe_sql_ident(&spec.transcript_role_column)
        || !is_safe_sql_ident(&spec.transcript_content_column)
        || !is_safe_sql_ident(&spec.transcript_order_column)
    {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let ts_expr = if is_safe_sql_ident(&spec.transcript_ts_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.transcript_ts_column)
    } else {
        "''".to_string()
    };
    let sql = format!(
        "SELECT COALESCE(CAST({role} AS TEXT), ''), COALESCE(CAST({content} AS TEXT), ''), {ts_expr} FROM {table} WHERE CAST({id} AS TEXT) = ?1 ORDER BY {order} ASC",
        role = spec.transcript_role_column,
        content = spec.transcript_content_column,
        table = spec.transcript_table,
        id = spec.transcript_id_column,
        order = spec.transcript_order_column,
    );
    let mut stmt = conn.prepare(&sql).ok()?;
    let rows = stmt
        .query_map(rusqlite::params![session_id], |row| {
            Ok((
                row.get::<_, String>(0).unwrap_or_default(),
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
            ))
        })
        .ok()?;

    let mut messages = Vec::new();
    for item in rows.flatten() {
        let (raw_role, raw_text, ts) = item;
        let text = raw_text.trim().to_string();
        if text.is_empty() || is_synthetic_system_prompt(&text) {
            continue;
        }
        let role = if raw_role.eq_ignore_ascii_case("user") {
            "user"
        } else {
            "assistant"
        };
        messages.push(json!({
            "role": role,
            "text": text,
            "ts": ts.trim(),
        }));
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn read_sqlite_turn_pairs_transcript(
    db_path: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    if !is_safe_sql_ident(&spec.transcript_table)
        || !is_safe_sql_ident(&spec.transcript_id_column)
        || !is_safe_sql_ident(&spec.transcript_order_column)
        || !is_safe_sql_ident(&spec.turn_user_column)
        || !is_safe_sql_ident(&spec.turn_assistant_column)
    {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let ts_expr = if is_safe_sql_ident(&spec.transcript_ts_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.transcript_ts_column)
    } else {
        "''".to_string()
    };
    let sql = format!(
        "SELECT COALESCE(CAST({user_col} AS TEXT), ''), COALESCE(CAST({asst_col} AS TEXT), ''), {ts_expr} FROM {table} WHERE CAST({id} AS TEXT) = ?1 ORDER BY {order} ASC",
        user_col = spec.turn_user_column,
        asst_col = spec.turn_assistant_column,
        table = spec.transcript_table,
        id = spec.transcript_id_column,
        order = spec.transcript_order_column,
    );
    let mut stmt = conn.prepare(&sql).ok()?;
    let rows = stmt
        .query_map(rusqlite::params![session_id], |row| {
            Ok((
                row.get::<_, String>(0).unwrap_or_default(),
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
            ))
        })
        .ok()?;

    let mut messages = Vec::new();
    for item in rows.flatten() {
        let (user_raw, asst_raw, ts_raw) = item;
        let ts = ts_raw.trim().to_string();
        let user_text = user_raw.trim().to_string();
        if !user_text.is_empty() && !is_synthetic_system_prompt(&user_text) {
            messages.push(json!({ "role": "user", "text": user_text, "ts": ts }));
        }
        let asst_text = asst_raw.trim().to_string();
        if !asst_text.is_empty() {
            messages.push(json!({ "role": "assistant", "text": asst_text, "ts": ts }));
        }
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn read_sqlite_parts_transcript(
    db_path: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    if !is_safe_sql_ident(&spec.transcript_table)
        || !is_safe_sql_ident(&spec.transcript_id_column)
        || !is_safe_sql_ident(&spec.transcript_order_column)
        || !is_safe_sql_ident(&spec.transcript_part_table)
        || !is_safe_sql_ident(&spec.transcript_part_message_column)
        || !is_safe_sql_ident(&spec.transcript_part_content_column)
        || !is_safe_sql_ident(&spec.transcript_part_order_column)
        || !is_safe_sql_ident(&spec.transcript_message_id_column)
        || !is_safe_sql_ident(&spec.transcript_data_column)
    {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let ts_expr = if is_safe_sql_ident(&spec.transcript_ts_column) {
        format!("COALESCE(CAST({} AS TEXT), '')", spec.transcript_ts_column)
    } else {
        "''".to_string()
    };
    let msg_sql = format!(
        "SELECT CAST({mid} AS TEXT), COALESCE(CAST({data} AS TEXT), ''), {ts_expr} FROM {table} WHERE CAST({sid} AS TEXT) = ?1 ORDER BY {order} ASC",
        mid = spec.transcript_message_id_column,
        data = spec.transcript_data_column,
        table = spec.transcript_table,
        sid = spec.transcript_id_column,
        order = spec.transcript_order_column,
    );
    let mut msg_stmt = conn.prepare(&msg_sql).ok()?;
    let msg_rows = msg_stmt
        .query_map(rusqlite::params![session_id], |row| {
            Ok((
                row.get::<_, String>(0).unwrap_or_default(),
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
            ))
        })
        .ok()?;

    let part_sql = format!(
        "SELECT COALESCE(CAST({content} AS TEXT), '') FROM {ptable} WHERE CAST({pmid} AS TEXT) = ?1 ORDER BY {porder} ASC",
        content = spec.transcript_part_content_column,
        ptable = spec.transcript_part_table,
        pmid = spec.transcript_part_message_column,
        porder = spec.transcript_part_order_column,
    );
    let mut part_stmt = conn.prepare(&part_sql).ok()?;
    let role_field = if spec.transcript_role_field.is_empty() {
        "role"
    } else {
        spec.transcript_role_field.as_str()
    };
    let text_field = if spec.user_text_field.is_empty() {
        "text"
    } else {
        spec.user_text_field.as_str()
    };

    let mut messages = Vec::new();
    for item in msg_rows.flatten() {
        let (mid, data_raw, ts_raw) = item;
        if mid.trim().is_empty() {
            continue;
        }
        let meta = serde_json::from_str::<Value>(&data_raw).ok();
        let raw_role = meta
            .as_ref()
            .and_then(|v| v.get(role_field))
            .and_then(Value::as_str)
            .unwrap_or("assistant");
        let role =
            if raw_role.eq_ignore_ascii_case("user") || raw_role.eq_ignore_ascii_case("human") {
                "user"
            } else {
                "assistant"
            };
        let ts = if let Ok(n) = ts_raw.trim().parse::<i64>() {
            epoch_ms_or_str_to_iso(&json!(n))
        } else {
            ts_raw.trim().to_string()
        };

        let mut text_parts: Vec<String> = Vec::new();
        if let Ok(parts) = part_stmt.query_map(rusqlite::params![mid], |r| r.get::<_, String>(0)) {
            for p_raw in parts.flatten() {
                if let Ok(pv) = serde_json::from_str::<Value>(&p_raw) {
                    let p_type = pv.get("type").and_then(Value::as_str).unwrap_or("text");
                    if p_type == "text" || pv.get(text_field).is_some() {
                        if let Some(t) = pv.get(text_field).and_then(Value::as_str) {
                            let clean = t.trim();
                            if !clean.is_empty() {
                                text_parts.push(clean.to_string());
                            }
                        }
                    }
                } else {
                    let clean = p_raw.trim();
                    if !clean.is_empty() {
                        text_parts.push(clean.to_string());
                    }
                }
            }
        }
        let text = text_parts.join(
            "

",
        );
        if text.is_empty() || is_synthetic_system_prompt(&text) {
            continue;
        }
        messages.push(json!({ "role": role, "text": text, "ts": ts }));
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn read_jsonl_steps_transcript(
    root: &Path,
    spec: &GuestSessionSpec,
    session_id: &str,
) -> Option<(String, Vec<Value>)> {
    let rel = spec.transcript_glob.replace("{session_id}", session_id);
    let file_path = root.join(rel);
    let file = std::fs::File::open(&file_path).ok()?;
    let reader = BufReader::new(file);
    let mut messages = Vec::new();

    for line in reader.lines().flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let step_kind = val
            .get("kind")
            .or_else(|| val.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let Some((_, mapped_role)) = spec
            .kind_roles
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(step_kind))
        else {
            continue;
        };
        let raw_text = extract_message_text_from_value(&val);
        let text = strip_wrapper_tag(&raw_text, &spec.strip_wrapper);
        if text.is_empty()
            || is_synthetic_system_prompt(&text)
            || spec.skip_contents.iter().any(|skip| skip == &text)
        {
            continue;
        }
        let ts = val
            .get(&spec.ts_field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        messages.push(json!({
            "role": mapped_role,
            "text": text,
            "ts": ts,
        }));
    }
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        let drop_count = messages.len() - MAX_TRANSCRIPT_MESSAGES;
        messages.drain(0..drop_count);
    }
    Some((String::new(), messages))
}

fn agent_project_paths(state: &GatewayState, agent_id: &str) -> Vec<String> {
    let home = plobi_home_for_state(state);
    plobi_runtime::find_roster_agent(&home, agent_id)
        .map(|a| a.project_paths)
        .unwrap_or_default()
}

fn guest_plugin_slug(dir_name: &str, manifest_name: &str) -> String {
    let dl = dir_name.to_ascii_lowercase();
    if let Some(rest) = dl.strip_prefix("guest-") {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    let ml = manifest_name.to_ascii_lowercase();
    if let Some(rest) = ml
        .strip_prefix("guest-")
        .or_else(|| ml.strip_suffix("-guest"))
    {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    ml.trim().to_string()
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
    let cua_ready = is_cua_plugin_enabled(state) && find_cua_driver_binary(state).is_some();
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
        let enabled =
            !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        if !enabled {
            continue;
        }
        seen.insert(slug.to_ascii_lowercase());
        let launch = parse_guest_launch_spec(&entry.dir_path);
        let sendable = entry.manifest.acp.is_some()
            || launch
                .as_ref()
                .is_some_and(|l| l.has_send_channel() || l.can_send_via_cua(cua_ready));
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
            "reason": if sendable {
                ""
            } else {
                "该客席插件未声明 ACP 或 CLI 续聊通道"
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
    let cua_ready = is_cua_plugin_enabled(state) && find_cua_driver_binary(state).is_some();
    for entry in discover_for_state(state) {
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if slug.eq_ignore_ascii_case(vendor) {
            if entry.manifest.acp.is_some() {
                return ("plugin_acp_resume", true);
            }
            if let Some(launch) = parse_guest_launch_spec(&entry.dir_path) {
                if !launch.resume_argv.is_empty() && !launch.is_gui_only() {
                    return ("plugin_cli_resume", true);
                }
                if (!launch.acp_command.is_empty() || !launch.acp_args.is_empty())
                    && !launch.is_gui_only()
                {
                    return ("plugin_acp_resume", true);
                }
                if cua_ready && launch.has_cdp_leg() {
                    return ("plugin_cdp_resume", true);
                }
                if cua_ready && launch.has_gui_apps() {
                    return ("plugin_gui_resume", true);
                }
            }
        }
    }
    ("host_thread_handoff", false)
}

fn extract_external_patch_parts(path: &str) -> Option<(String, String, String)> {
    let rest = path.strip_prefix("/api/agents/")?;
    let (agent_raw, tail) = rest.split_once("/external-sessions/")?;
    let (vendor_raw, session_raw) = tail.split_once('/')?;
    if agent_raw.is_empty()
        || vendor_raw.is_empty()
        || session_raw.is_empty()
        || session_raw.contains('/')
    {
        return None;
    }
    Some((
        crate::routes::percent_decode_segment(agent_raw),
        crate::routes::percent_decode_segment(vendor_raw),
        crate::routes::percent_decode_segment(session_raw),
    ))
}

/// Extracts `(agent_id, vendor, session_id)` from
/// `POST /api/agents/:id/external-sessions/:vendor/:session_id/send`.
pub fn extract_external_send_parts(path: &str) -> Option<(String, String, String)> {
    let stripped = path.strip_suffix("/send")?;
    extract_external_patch_parts(stripped)
}

fn parse_cli_reply(stdout: &str) -> String {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        for ptr in [
            "/result",
            "/response",
            "/text",
            "/message/content",
            "/content",
            "/output",
        ] {
            if let Some(s) = val.pointer(ptr).and_then(Value::as_str) {
                if !s.trim().is_empty() {
                    return s.trim().to_string();
                }
            }
        }
    }
    trimmed.to_string()
}

fn build_cli_resume_args(launch: &GuestLaunchSpec, session_id: &str, text: &str) -> Vec<String> {
    let mut args = Vec::new();
    for item in &launch.resume_argv {
        args.push(item.replace("{session_id}", session_id));
    }
    if !launch.argv_template.is_empty() {
        for item in &launch.argv_template {
            if item == "{flags}" {
                args.extend(launch.skip_flag.iter().cloned());
            } else if item == "{extra}" {
                continue;
            } else if item == "{task}" {
                args.push(text.to_string());
            } else {
                args.push(item.replace("{session_id}", session_id));
            }
        }
    } else {
        args.extend(launch.skip_flag.iter().cloned());
        args.push("-p".to_string());
        args.push(text.to_string());
    }
    args
}

async fn send_via_cua_driver(
    cua_bin: &Path,
    launch: &GuestLaunchSpec,
    session_id: &str,
    text: &str,
    started: std::time::Instant,
) -> (StatusCode, Value) {
    let mut cmd = tokio::process::Command::new(cua_bin);
    cmd.arg("send")
        .arg("--text")
        .arg(text)
        .arg("--session-id")
        .arg(session_id)
        .arg("--timeout")
        .arg("15");
    if let Some(port) = launch.cdp_port {
        cmd.arg("--cdp-port").arg(port.to_string());
    }
    for app in launch.resolved_gui_apps() {
        cmd.arg("--app").arg(app);
    }
    let output = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.output()).await;
    match output {
        Ok(Ok(out)) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let parsed = serde_json::from_str::<Value>(stdout.trim()).ok();
            if out.status.success()
                && parsed
                    .as_ref()
                    .and_then(|v| v.get("ok"))
                    .and_then(Value::as_bool)
                    .unwrap_or(true)
            {
                let reply = parsed
                    .as_ref()
                    .and_then(|v| v.get("reply"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| "已通过桌面通道发送消息".to_string());
                let leg = parsed
                    .as_ref()
                    .and_then(|v| v.get("leg"))
                    .and_then(Value::as_str)
                    .unwrap_or("gui");
                (
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "reply": reply,
                            "leg": leg,
                            "cost_status": "unknown",
                            "duration_seconds": started.elapsed().as_secs_f64(),
                        }
                    }),
                )
            } else {
                let err_msg = parsed
                    .as_ref()
                    .and_then(|v| v.get("error"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        if !stderr.is_empty() {
                            stderr
                        } else {
                            stdout.trim().to_string()
                        }
                    });
                (
                    StatusCode::BAD_REQUEST,
                    json!({ "ok": false, "error": err_msg }),
                )
            }
        }
        Ok(Err(err)) => (
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": format!("无法启动 cua-driver：{err}") }),
        ),
        Err(_) => (
            StatusCode::GATEWAY_TIMEOUT,
            json!({ "ok": false, "error": "桌面通道发送超时（30s）" }),
        ),
    }
}

/// Async handler for `POST /api/agents/:id/external-sessions/:vendor/:session_id/send`.
/// Continues the native guest session via ACP or plugin-declared CLI `resume_argv`.
pub async fn handle_external_session_send(
    agent_id: &str,
    vendor: &str,
    session_id: &str,
    body: &[u8],
    state: &GatewayState,
) -> (StatusCode, Value) {
    let payload: SendExternalPayload = match parse_json(body, "send external session") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let text = payload.text.trim();
    if text.is_empty() {
        return bad_request("消息内容不能为空");
    }

    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    if is_vendor_disabled_in_set(vendor, &disabled) {
        return (
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": format!("客席插件 {vendor} 已停用") }),
        );
    }

    let bindings = load_bindings(state);
    let project_paths = agent_project_paths(state, agent_id);
    let cwd = bindings
        .iter()
        .find(|b| b.vendor.eq_ignore_ascii_case(vendor) && b.native_session_id == session_id)
        .map(|b| b.cwd.clone())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| project_paths.first().cloned())
        .unwrap_or_else(|| ".".to_string());

    let started = std::time::Instant::now();

    // 1. Registered ACP guest
    let acp_entry = state
        .acp
        .lock()
        .ok()
        .and_then(|reg| reg.get(vendor).ok().cloned())
        .filter(|e| e.enabled);
    if let Some(entry) = acp_entry {
        match plobi_acp::run_acp_prompt(&entry, &cwd, text, 180).await {
            Ok(out) => {
                let reply = out
                    .get("text")
                    .or_else(|| out.get("reply"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| out.to_string());
                return (
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "reply": reply,
                            "cost_status": "unknown",
                            "duration_seconds": started.elapsed().as_secs_f64(),
                        }
                    }),
                );
            }
            Err(err) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    json!({ "ok": false, "error": format!("ACP 续聊失败：{err}") }),
                );
            }
        }
    }

    // 2. Plugin-declared CLI resume channel
    let Some(launch) = find_guest_launch_spec(state, vendor) else {
        return (
            StatusCode::NOT_FOUND,
            json!({ "ok": false, "error": format!("未找到客席插件 {vendor}") }),
        );
    };
    let cua_name = active_cua_plugin_name();
    let cua_enabled = is_cua_plugin_enabled(state);
    let cua_bin = if cua_enabled {
        find_cua_driver_binary(state)
    } else {
        None
    };

    if launch.has_cdp_leg()
        && launch.resume_argv.is_empty()
        && launch.acp_command.is_empty()
        && launch.acp_args.is_empty()
    {
        if let Some(ref bin) = cua_bin {
            return send_via_cua_driver(bin, &launch, session_id, text, started).await;
        }
        let msg = if cua_enabled {
            format!("{cua_name} 插件已开启，但未找到可用的 {cua_name} 可执行文件")
        } else {
            format!("桌面 CDP/GUI 发送需要启用 {cua_name} 插件后才能从 Plobi 内发消息")
        };
        return (
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": msg }),
        );
    }
    if launch.is_gui_only() {
        if let Some(ref bin) = cua_bin {
            return send_via_cua_driver(bin, &launch, session_id, text, started).await;
        }
        let msg = if cua_enabled {
            format!("{cua_name} 插件已开启，但未找到可用的 {cua_name} 可执行文件")
        } else {
            format!("纯 GUI 客席需要启用 {cua_name} 插件后才能从 Plobi 内发消息")
        };
        return (
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": msg }),
        );
    }

    if !launch.resume_argv.is_empty() && !launch.binary_name.is_empty() {
        if let Some(bin_path) = find_binary_for_guest(&launch.binary_name, &launch.cli_dirs) {
            let args = build_cli_resume_args(&launch, session_id, text);
            let output = tokio::time::timeout(
                std::time::Duration::from_secs(180),
                tokio::process::Command::new(&bin_path)
                    .args(&args)
                    .current_dir(&cwd)
                    .output(),
            )
            .await;
            match output {
                Ok(Ok(out)) if out.status.success() => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let reply = parse_cli_reply(&stdout);
                    return (
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "data": {
                                "reply": if reply.is_empty() { "（已发送，无文本回执）".to_string() } else { reply },
                                "cost_status": "unknown",
                                "duration_seconds": started.elapsed().as_secs_f64(),
                            }
                        }),
                    );
                }
                Ok(Ok(out)) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let detail = if !stderr.is_empty() { stderr } else { stdout };
                    return (
                        StatusCode::BAD_GATEWAY,
                        json!({
                            "ok": false,
                            "error": format!("CLI 续聊失败（退出码 {}）：{}", out.status, detail)
                        }),
                    );
                }
                Ok(Err(err)) => {
                    return (
                        StatusCode::BAD_GATEWAY,
                        json!({ "ok": false, "error": format!("无法启动客席 CLI：{err}") }),
                    );
                }
                Err(_) => {
                    return (
                        StatusCode::GATEWAY_TIMEOUT,
                        json!({ "ok": false, "error": "客席续聊超时（180s）" }),
                    );
                }
            }
        }
    }

    // 3. Plugin-declared ACP command fallback
    let acp_cmd = launch
        .acp_command
        .first()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(launch.binary_name.as_str());
    if (!launch.acp_command.is_empty() || !launch.acp_args.is_empty()) && !acp_cmd.is_empty() {
        if let Some(bin_path) = find_binary_for_guest(acp_cmd, &launch.cli_dirs) {
            let entry = AcpAgentEntry {
                id: vendor.to_string(),
                display_name: vendor.to_string(),
                command: bin_path.to_string_lossy().to_string(),
                args: launch.acp_args.clone(),
                capabilities: vec!["resume".to_string()],
                enabled: true,
            };
            match plobi_acp::run_acp_prompt(&entry, &cwd, text, 180).await {
                Ok(out) => {
                    let reply = out
                        .get("text")
                        .or_else(|| out.get("reply"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| out.to_string());
                    return (
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "data": {
                                "reply": reply,
                                "cost_status": "unknown",
                                "duration_seconds": started.elapsed().as_secs_f64(),
                            }
                        }),
                    );
                }
                Err(err) => {
                    return (
                        StatusCode::BAD_GATEWAY,
                        json!({ "ok": false, "error": format!("ACP 续聊失败：{err}") }),
                    );
                }
            }
        }
    }

    if let Some(ref bin) = cua_bin {
        if launch.has_cdp_leg() || launch.has_gui_apps() {
            return send_via_cua_driver(bin, &launch, session_id, text, started).await;
        }
    }

    (
        StatusCode::BAD_REQUEST,
        json!({
            "ok": false,
            "error": format!("本机未找到客席 {vendor} 的 CLI/ACP 入口（{}）", launch.binary_name)
        }),
    )
}

/// Host-owned, plugin-decoupled guest session continuation & editing routes:
/// - `POST /api/offload/resume`
/// - `GET /api/external-sessions/sources`
/// - `GET /api/agents/:id/external-sessions`
/// - `GET /api/agents/:id/external-sessions/:vendor/:session_id`
/// - `PATCH /api/agents/:id/external-sessions/:vendor/:session_id`
pub fn dispatch_offload_resume_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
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
                            format!(
                                "分叉自 {} 会话「{}」（{}）",
                                src.vendor, label, src.native_session_id
                            )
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
            } else if let Some(existing) = bindings.iter_mut().find(|b| {
                b.vendor.eq_ignore_ascii_case(&vendor)
                    && b.native_session_id == session_id
                    && b.mode != "fork"
            }) {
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
        (&Method::POST, p)
            if p.starts_with("/api/agents/") && p.ends_with("/external-sessions/mark") =>
        {
            let agent_id = extract_single_segment(p, "/api/agents/", "/external-sessions/mark")?;
            let payload: MarkBatchPayload = match parse_json(body, "mark external sessions") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let home = plobi_home_for_state(state);
            let mut marks = load_marks_for_home(&home);
            let mut written = 0usize;
            for item in payload.items {
                if item.id.trim().is_empty() || item.vendor.trim().is_empty() {
                    continue;
                }
                let k = mark_key(&agent_id, &item.vendor, &item.id);
                marks.insert(k, item.related);
                written += 1;
            }
            if let Err(err) = save_marks_for_home(&home, &marks) {
                return Some(internal_error(err));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": { "written": written }
                }),
            ))
        }
        (&Method::GET, p) if p.starts_with("/api/agents/") && p.ends_with("/external-sessions") => {
            let agent_id = extract_single_segment(p, "/api/agents/", "/external-sessions")?;
            let show_all = crate::routes::parse_bool_query(query_map, "show_all")
                || crate::routes::parse_bool_query(query_map, "include_unjudged");
            let home = plobi_home_for_state(state);
            let marks = load_marks_for_home(&home);
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let project_paths = agent_project_paths(state, &agent_id);
            let mut sources = external_sources_for_state(state);
            let bindings = load_bindings(state);
            let specs = enabled_guest_session_specs(state, &disabled);
            let (discovered, discovered_roots) =
                discover_sessions_from_specs_mode(&specs, &agent_id, &project_paths, show_all);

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
                let manual = marks
                    .get(&mark_key(&agent_id, &b.vendor, &b.native_session_id))
                    .copied();
                let (related_val, related_source) = match manual {
                    Some(true) => (json!(true), "manual"),
                    Some(false) => {
                        if !show_all {
                            continue;
                        }
                        (json!(false), "manual")
                    }
                    None => (json!(true), "host_binding"),
                };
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
                        "related": related_val,
                        "related_source": related_source,
                        "sendable": native_ok,
                        "mode": b.mode,
                        "updated_at": b.updated_at,
                    }),
                ));
            }

            let mut discovered_counts: BTreeMap<String, usize> = BTreeMap::new();
            for d in discovered {
                let vendor_key = d.vendor.to_ascii_lowercase();
                if seen_vendor_session.contains(&(vendor_key.clone(), d.native_session_id.clone()))
                {
                    continue;
                }
                let manual = marks
                    .get(&mark_key(&agent_id, &d.vendor, &d.native_session_id))
                    .copied();
                let (related_val, related_source) = match manual {
                    Some(true) => (json!(true), "manual"),
                    Some(false) => {
                        if !show_all {
                            continue;
                        }
                        (json!(false), "manual")
                    }
                    None if d.matched_auto => (json!(true), "local_discovery"),
                    None => {
                        if !show_all {
                            continue;
                        }
                        (Value::Null, "unknown")
                    }
                };
                *discovered_counts.entry(vendor_key.clone()).or_insert(0) += 1;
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
                        "related": related_val,
                        "related_source": related_source,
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
                .find(|s| s.vendor.eq_ignore_ascii_case(&vendor))
            {
                if spec.transcript_shape == "sqlite-turn-pairs" {
                    if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                        if let Some((project, messages)) =
                            read_sqlite_turn_pairs_transcript(&db_path, spec, &session_id)
                        {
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
                if spec.transcript_shape == "sqlite-parts" {
                    if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                        if let Some((project, messages)) =
                            read_sqlite_parts_transcript(&db_path, spec, &session_id)
                        {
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
                if spec.transcript_shape == "sqlite-dialogue"
                    || (spec.shape == "sqlite-rows" && !spec.transcript_table.is_empty())
                {
                    if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                        if let Some((project, messages)) =
                            read_sqlite_dialogue_transcript(&db_path, spec, &session_id)
                        {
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
                if spec.transcript_shape == "jsonl-steps"
                    && !spec.transcript_root_candidates.is_empty()
                {
                    if let Some(troot) =
                        resolve_root_from_candidates(&spec.transcript_root_candidates)
                    {
                        if let Some((project, messages)) =
                            read_jsonl_steps_transcript(&troot, spec, &session_id)
                        {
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
                if spec.transcript_shape == "json-messages" || spec.shape == "json-session-dir" {
                    if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
                        if let Some((project, messages)) =
                            read_json_messages_transcript(&root, spec, &session_id)
                        {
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
                if spec.transcript_shape == "sqlite-kv-json" || spec.shape == "sqlite-kv-json" {
                    if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                        if let Some((project, messages)) =
                            read_sqlite_kv_json_transcript(&db_path, spec, &session_id)
                        {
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
                if spec.shape == "jsonl-dir" {
                    if let Some(root) = resolve_root_from_candidates(&spec.root_candidates) {
                        if let Some(file_path) =
                            find_jsonl_transcript_file(&root, &session_id, &spec.jsonl_subdir)
                        {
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
                if spec.shape == "sqlite-rows" {
                    if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                        if let Some((project, messages)) =
                            read_sqlite_summary_fallback(&db_path, spec, &session_id)
                        {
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
        (&Method::PATCH, p)
            if p.starts_with("/api/agents/") && p.contains("/external-sessions/") =>
        {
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

/// Agent-facing tools for reading, listing, attributing, and organizing external guest sessions
/// with parity to the user UI. Registered uniformly under toolset `external_sessions`.
pub struct ExternalSessionsToolSource {
    plobi_home: PathBuf,
    repo_plugins_dir: std::sync::Arc<std::sync::RwLock<Option<PathBuf>>>,
}

impl ExternalSessionsToolSource {
    pub fn new(
        plobi_home: PathBuf,
        repo_plugins_dir: std::sync::Arc<std::sync::RwLock<Option<PathBuf>>>,
    ) -> Self {
        Self {
            plobi_home,
            repo_plugins_dir,
        }
    }

    fn enabled_specs(&self) -> Vec<GuestSessionSpec> {
        let cfg_path = plobi_core::config_path_for_home(&self.plobi_home);
        let cfg: Value = std::fs::read_to_string(&cfg_path)
            .ok()
            .and_then(|s| serde_yaml::from_str(&s).ok())
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        let disabled = disabled_plugins_from_config(&cfg);
        let dynamic_repo = self.repo_plugins_dir.read().ok().and_then(|g| g.clone());
        let default_repo = plobi_plugin::resolve_dev_plugins_dir(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
        );
        let repo_ref = dynamic_repo.as_deref().or(default_repo.as_deref());
        let roots = plobi_plugin::plugin_roots(false, None, Some(&self.plobi_home), repo_ref);
        let mut specs = Vec::new();
        for entry in plobi_plugin::discover_plugins(&roots) {
            let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
                || entry.manifest.kind == "guest-surface";
            if !is_guest {
                continue;
            }
            if disabled.contains(&entry.manifest.name) || disabled.contains(&entry.dir_name) {
                continue;
            }
            let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
            if is_vendor_disabled_in_set(&slug, &disabled) {
                continue;
            }
            if let Some(spec) = parse_guest_session_spec(&entry.dir_path, &slug) {
                specs.push(spec);
            }
        }
        specs
    }
}

impl ToolSource for ExternalSessionsToolSource {
    fn source_id(&self) -> &str {
        "external_sessions"
    }

    fn list_descriptors(&self) -> Vec<ToolDescriptor> {
        vec![
            ToolDescriptor {
                name: "external_sessions_list".to_string(),
                toolset: "external_sessions".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "external_sessions".to_string(),
                description: "List external guest software sessions for an agent/project. Set `show_all: true` to inspect all discovered unjudged sessions across enabled guest plugins.".to_string(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "agent_id": { "type": "string", "description": "Agent/project ID (defaults to 'default')." },
                        "show_all": { "type": "boolean", "description": "When true, include sessions not yet attributed to this project." },
                        "vendor": { "type": "string", "description": "Optional guest vendor slug filter." }
                    }
                }),
                requires_approval: false,
                subagent_allowed: true,
            },
            ToolDescriptor {
                name: "external_sessions_read".to_string(),
                toolset: "external_sessions".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "external_sessions".to_string(),
                description: "Read transcript messages (or index summary fallback) of an external guest session so the agent can judge project relevance or continue work.".to_string(),
                parameters: json!({
                    "type": "object",
                    "required": ["vendor", "session_id"],
                    "properties": {
                        "agent_id": { "type": "string" },
                        "vendor": { "type": "string" },
                        "session_id": { "type": "string" }
                    }
                }),
                requires_approval: false,
                subagent_allowed: true,
            },
            ToolDescriptor {
                name: "external_sessions_mark".to_string(),
                toolset: "external_sessions".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "external_sessions".to_string(),
                description: "Mark an external guest session as related (`true`) or unrelated (`false`) to a specific agent/project. One session can be attributed to multiple projects independently.".to_string(),
                parameters: json!({
                    "type": "object",
                    "required": ["agent_id", "vendor", "session_id", "related"],
                    "properties": {
                        "agent_id": { "type": "string" },
                        "vendor": { "type": "string" },
                        "session_id": { "type": "string" },
                        "related": { "type": "boolean" }
                    }
                }),
                requires_approval: false,
                subagent_allowed: false,
            },
            ToolDescriptor {
                name: "external_sessions_patch".to_string(),
                toolset: "external_sessions".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "external_sessions".to_string(),
                description: "Update title, pinned, or archived status for an external guest session binding in Plobi.".to_string(),
                parameters: json!({
                    "type": "object",
                    "required": ["agent_id", "vendor", "session_id"],
                    "properties": {
                        "agent_id": { "type": "string" },
                        "vendor": { "type": "string" },
                        "session_id": { "type": "string" },
                        "title": { "type": "string" },
                        "pinned": { "type": "boolean" },
                        "archived": { "type": "boolean" }
                    }
                }),
                requires_approval: false,
                subagent_allowed: false,
            },
        ]
    }

    fn execute<'a>(
        &'a self,
        _ctx: &'a ToolContext,
        name: &'a str,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let home = self.plobi_home.clone();
        let specs = self.enabled_specs();
        Box::pin(async move {
            let agent_id = args
                .get("agent_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("default")
                .to_string();
            match name {
                "external_sessions_list" => {
                    let show_all = args
                        .get("show_all")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let vendor_filter = args
                        .get("vendor")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| !s.is_empty());
                    let project_paths = plobi_runtime::find_roster_agent(&home, &agent_id)
                        .map(|a| a.project_paths)
                        .unwrap_or_default();
                    let marks = load_marks_for_home(&home);
                    let bindings = load_bindings_for_home(&home);
                    let (discovered, _) = discover_sessions_from_specs_mode(
                        &specs,
                        &agent_id,
                        &project_paths,
                        show_all,
                    );
                    let mut items = Vec::new();
                    let mut seen_vendor_session: BTreeSet<(String, String)> = BTreeSet::new();
                    for b in bindings
                        .iter()
                        .filter(|b| b.agent_id.is_empty() || b.agent_id == agent_id)
                    {
                        if let Some(ref vf) = vendor_filter {
                            if !b.vendor.eq_ignore_ascii_case(vf) {
                                continue;
                            }
                        }
                        let key = (b.vendor.to_ascii_lowercase(), b.native_session_id.clone());
                        if b.mode != "fork" {
                            seen_vendor_session.insert(key);
                        }
                        let manual = marks
                            .get(&mark_key(&agent_id, &b.vendor, &b.native_session_id))
                            .copied();
                        let related = match manual {
                            Some(v) => Some(v),
                            None => Some(true),
                        };
                        if !show_all && related != Some(true) {
                            continue;
                        }
                        items.push(json!({
                            "id": b.native_session_id,
                            "vendor": b.vendor,
                            "project": b.cwd,
                            "title": if b.title.is_empty() { b.native_session_id.clone() } else { b.title.clone() },
                            "updated_at": b.updated_at,
                            "related": related,
                        }));
                    }
                    for d in discovered {
                        if let Some(ref vf) = vendor_filter {
                            if !d.vendor.eq_ignore_ascii_case(vf) {
                                continue;
                            }
                        }
                        if seen_vendor_session
                            .contains(&(d.vendor.to_ascii_lowercase(), d.native_session_id.clone()))
                        {
                            continue;
                        }
                        let manual = marks
                            .get(&mark_key(&agent_id, &d.vendor, &d.native_session_id))
                            .copied();
                        let related = match manual {
                            Some(v) => Some(v),
                            None if d.matched_auto => Some(true),
                            None => None,
                        };
                        if !show_all && related != Some(true) {
                            continue;
                        }
                        items.push(json!({
                            "id": d.native_session_id,
                            "vendor": d.vendor,
                            "project": d.cwd,
                            "title": d.title,
                            "updated_at": d.updated_at,
                            "related": related,
                        }));
                    }
                    Ok(ToolOutput::ok(
                        json!({ "agent_id": agent_id, "count": items.len(), "sessions": items })
                            .to_string(),
                    ))
                }
                "external_sessions_read" => {
                    let vendor = args
                        .get("vendor")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let session_id = args
                        .get("session_id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if vendor.is_empty() || session_id.is_empty() {
                        return Err(ToolError::InvalidArguments(
                            "vendor and session_id are required".into(),
                        ));
                    }
                    if let Some(spec) = specs.iter().find(|s| s.vendor.eq_ignore_ascii_case(vendor))
                    {
                        if spec.transcript_shape == "sqlite-turn-pairs" {
                            if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                                if let Some((project, messages)) =
                                    read_sqlite_turn_pairs_transcript(&db_path, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.transcript_shape == "sqlite-parts" {
                            if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                                if let Some((project, messages)) =
                                    read_sqlite_parts_transcript(&db_path, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.transcript_shape == "sqlite-dialogue"
                            || (spec.shape == "sqlite-rows" && !spec.transcript_table.is_empty())
                        {
                            if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                                if let Some((project, messages)) =
                                    read_sqlite_dialogue_transcript(&db_path, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.transcript_shape == "jsonl-steps"
                            && !spec.transcript_root_candidates.is_empty()
                        {
                            if let Some(troot) =
                                resolve_root_from_candidates(&spec.transcript_root_candidates)
                            {
                                if let Some((project, messages)) =
                                    read_jsonl_steps_transcript(&troot, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.transcript_shape == "json-messages"
                            || spec.shape == "json-session-dir"
                        {
                            if let Some(root) = resolve_root_from_candidates(&spec.root_candidates)
                            {
                                if let Some((project, messages)) =
                                    read_json_messages_transcript(&root, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.transcript_shape == "sqlite-kv-json"
                            || spec.shape == "sqlite-kv-json"
                        {
                            if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                                if let Some((project, messages)) =
                                    read_sqlite_kv_json_transcript(&db_path, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.shape == "jsonl-dir" {
                            if let Some(root) = resolve_root_from_candidates(&spec.root_candidates)
                            {
                                if let Some(fp) = find_jsonl_transcript_file(
                                    &root,
                                    session_id,
                                    &spec.jsonl_subdir,
                                ) {
                                    let (project, messages) =
                                        parse_jsonl_transcript_file(&fp, spec);
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                        if spec.shape == "sqlite-rows" {
                            if let Some(db_path) = resolve_db_from_candidates(&spec.db_candidates) {
                                if let Some((project, messages)) =
                                    read_sqlite_summary_fallback(&db_path, spec, session_id)
                                {
                                    return Ok(ToolOutput::ok(json!({ "id": session_id, "vendor": vendor, "project": project, "messages": messages }).to_string()));
                                }
                            }
                        }
                    }
                    Err(ToolError::NotFound(format!(
                        "external session {vendor}/{session_id}"
                    )))
                }
                "external_sessions_mark" => {
                    let vendor = args
                        .get("vendor")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let session_id = args
                        .get("session_id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let related = args.get("related").and_then(Value::as_bool).unwrap_or(true);
                    if vendor.is_empty() || session_id.is_empty() {
                        return Err(ToolError::InvalidArguments(
                            "vendor and session_id are required".into(),
                        ));
                    }
                    let mut marks = load_marks_for_home(&home);
                    marks.insert(mark_key(&agent_id, vendor, session_id), related);
                    save_marks_for_home(&home, &marks).map_err(ToolError::Execution)?;
                    Ok(ToolOutput::ok(json!({ "ok": true, "agent_id": agent_id, "vendor": vendor, "session_id": session_id, "related": related }).to_string()))
                }
                "external_sessions_patch" => {
                    let vendor = args
                        .get("vendor")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let session_id = args
                        .get("session_id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if vendor.is_empty() || session_id.is_empty() {
                        return Err(ToolError::InvalidArguments(
                            "vendor and session_id are required".into(),
                        ));
                    }
                    let mut bindings = load_bindings_for_home(&home);
                    let now = now_utc_iso();
                    let entry = if let Some(existing) = bindings.iter_mut().find(|b| {
                        (b.agent_id.is_empty() || b.agent_id == agent_id)
                            && b.vendor.eq_ignore_ascii_case(vendor)
                            && b.native_session_id == session_id
                    }) {
                        existing
                    } else {
                        bindings.push(OffloadThreadBinding {
                            thread_id: format!(
                                "thr_{}_{}",
                                vendor.to_ascii_lowercase(),
                                session_id
                            ),
                            agent_id: agent_id.clone(),
                            vendor: vendor.to_string(),
                            native_session_id: session_id.to_string(),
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
                    if let Some(title) = args.get("title").and_then(Value::as_str) {
                        entry.title = title.trim().to_string();
                    }
                    if let Some(pinned) = args.get("pinned").and_then(Value::as_bool) {
                        entry.pinned = pinned;
                    }
                    if let Some(archived) = args.get("archived").and_then(Value::as_bool) {
                        entry.archived = archived;
                    }
                    entry.updated_at = now;
                    let snapshot = entry.clone();
                    save_bindings_for_home(&home, &bindings).map_err(ToolError::Execution)?;
                    Ok(ToolOutput::ok(
                        json!({ "ok": true, "entry": snapshot }).to_string(),
                    ))
                }
                _ => Err(ToolError::NotFound(name.to_string())),
            }
        })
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

        assert_eq!(
            extract_external_send_parts(
                "/api/agents/Plobi-Agent/external-sessions/sample/s-1/send"
            ),
            Some(("Plobi-Agent".into(), "sample".into(), "s-1".into()))
        );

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
            r#"{"type":"user","timestamp":"2026-09-30T02:28:14.639Z","origin":{"kind":"human"},"humanInput":{"text":"[SYSTEM NOTIFICATION - NOT USER INPUT]\nignore me"}}"#,
            r#"{"type":"user","timestamp":"2026-09-30T02:28:15.000Z","origin":{"kind":"human"},"humanInput":{"text":"我们这个项目的完整需求文档你能全部列出来吗？"}}"#,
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
        assert_eq!(
            found[0].title,
            "我们这个项目的完整需求文档你能全部列出来吗？"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_sqlite_rows_and_reads_dialogue_transcript() {
        let tmp = std::env::temp_dir().join(format!("plobi-sqlite-guest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db_path = tmp.join("data.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY, title TEXT, updated_at TEXT);
             CREATE TABLE messages (conversation_id TEXT, role TEXT, content TEXT, message_seq INTEGER, created_at TEXT);
             INSERT INTO conversations VALUES ('c-match', '帮我检查 Plobi-Agent 插件', '2026-12-20T01:00:00Z');
             INSERT INTO conversations VALUES ('c-other', '今天吃什么', '2026-12-20T02:00:00Z');
             INSERT INTO messages VALUES ('c-match', 'user', '帮我检查 Plobi-Agent 插件', 1, '2026-12-20T01:00:00Z');
             INSERT INTO messages VALUES ('c-match', 'assistant', '没问题，我来看看。', 2, '2026-12-20T01:00:05Z');",
        )
        .unwrap();
        drop(conn);

        let spec = GuestSessionSpec {
            vendor: "sample-gui".into(),
            shape: "sqlite-rows".into(),
            transcript_shape: "sqlite-dialogue".into(),
            table: "conversations".into(),
            id_column: "conversation_id".into(),
            title_column: "title".into(),
            updated_column: "updated_at".into(),
            order_by: "updated_at desc".into(),
            transcript_table: "messages".into(),
            transcript_id_column: "conversation_id".into(),
            transcript_role_column: "role".into(),
            transcript_content_column: "content".into(),
            transcript_order_column: "message_seq".into(),
            transcript_ts_column: "created_at".into(),
            ..Default::default()
        };

        let found = discover_sqlite_rows_sessions(
            &spec,
            &db_path,
            "Plobi-Agent",
            &["/Users/ciel/Projects/Plobi/Plobi-Agent".to_string()],
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].native_session_id, "c-match");

        let (_, msgs) = read_sqlite_dialogue_transcript(&db_path, &spec, "c-match").unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[1]["text"], "没问题，我来看看。");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_sqlite_uri_project_and_reads_jsonl_steps() {
        let tmp = std::env::temp_dir().join(format!("plobi-uri-guest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let brain = tmp.join("brain");
        let log_dir = brain.join("s-uri").join(".system_generated").join("logs");
        std::fs::create_dir_all(&log_dir).unwrap();
        let db_path = tmp.join("summaries.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT);
             INSERT INTO conversation_summaries VALUES ('s-uri', '架构重构', '', '[\"file:///Users/ciel/Projects/Plobi/Plobi-Agent\"]', '2026-12-20T01:30:00Z');
             INSERT INTO conversation_summaries VALUES ('s-other', '无关任务', '', '[\"file:///Users/ciel/Other\"]', '2026-12-20T01:31:00Z');",
        )
        .unwrap();
        drop(conn);

        std::fs::write(
            log_dir.join("transcript.jsonl"),
            [
                r#"{"kind":"USER_INPUT","content":"<USER_REQUEST>帮我拆解模块</USER_REQUEST>","timestamp":"2026-12-20T01:30:00Z"}"#,
                r#"{"kind":"PLANNER_RESPONSE","content":"好的，先看入口。","timestamp":"2026-12-20T01:30:05Z"}"#,
            ]
            .join("\n"),
        )
        .unwrap();

        let spec = GuestSessionSpec {
            vendor: "sample-uri".into(),
            shape: "sqlite-rows".into(),
            transcript_shape: "jsonl-steps".into(),
            table: "conversation_summaries".into(),
            id_column: "conversation_id".into(),
            title_column: "title".into(),
            title_fallback_column: "preview".into(),
            project_column: "workspace_uris".into(),
            project_mode: "json-uri-list".into(),
            updated_column: "last_modified_time".into(),
            order_by: "last_modified_time desc".into(),
            transcript_glob: "{session_id}/.system_generated/logs/transcript.jsonl".into(),
            kind_roles: vec![
                ("USER_INPUT".into(), "user".into()),
                ("PLANNER_RESPONSE".into(), "assistant".into()),
            ],
            strip_wrapper: "<USER_REQUEST>".into(),
            ts_field: "timestamp".into(),
            ..Default::default()
        };

        let found = discover_sqlite_rows_sessions(
            &spec,
            &db_path,
            "Plobi-Agent",
            &["/Users/ciel/Projects/Plobi/Plobi-Agent".to_string()],
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].native_session_id, "s-uri");
        assert_eq!(found[0].cwd, "/Users/ciel/Projects/Plobi/Plobi-Agent");

        let (_, msgs) = read_jsonl_steps_transcript(&brain, &spec, "s-uri").unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["text"], "帮我拆解模块");
        assert_eq!(msgs[1]["role"], "assistant");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_jsonl_subdir_with_project_file() {
        let tmp = std::env::temp_dir().join(format!("plobi-subdir-guest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let chats = tmp.join("proj-hash").join("chats");
        std::fs::create_dir_all(&chats).unwrap();
        std::fs::write(
            tmp.join("proj-hash").join(".project_root"),
            "/Users/ciel/Projects/Plobi",
        )
        .unwrap();
        std::fs::write(
            chats.join("session-2026-abcd1234.jsonl"),
            [
                r#"{"sessionId":"abcd1234-5678","lastUpdated":"2026-12-20T02:00:00Z"}"#,
                r#"{"type":"user","content":"列出当前任务","timestamp":"2026-12-20T02:00:01Z"}"#,
            ]
            .join("\n"),
        )
        .unwrap();

        let spec = GuestSessionSpec {
            vendor: "sample-sub".into(),
            shape: "jsonl-dir".into(),
            jsonl_subdir: "chats".into(),
            project_file: ".project_root".into(),
            header_id_field: "sessionId".into(),
            header_updated_field: "lastUpdated".into(),
            ..Default::default()
        };

        let found = discover_jsonl_dir_sessions_with_spec(
            "sample-sub",
            &tmp,
            &["/Users/ciel/Projects/Plobi/Plobi-Agent".to_string()],
            Some(&spec),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].native_session_id, "abcd1234-5678");
        assert_eq!(found[0].cwd, "/Users/ciel/Projects/Plobi");
        assert_eq!(found[0].title, "列出当前任务");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn multi_project_marks_and_toolset_registration_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-marks-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Toolset descriptors must be registered on GatewayState::with_plobi_home
        let desc_names: Vec<String> = state
            .tools
            .list_descriptors(None)
            .into_iter()
            .map(|d| d.name)
            .collect();
        assert!(desc_names.contains(&"external_sessions_list".to_string()));
        assert!(desc_names.contains(&"external_sessions_read".to_string()));
        assert!(desc_names.contains(&"external_sessions_mark".to_string()));
        assert!(desc_names.contains(&"external_sessions_patch".to_string()));

        // Same external session attributed to two different projects independently
        let empty = BTreeMap::new();
        let mark_a = serde_json::to_vec(&json!({
            "items": [{ "id": "shared-1", "vendor": "sample-v", "related": true }]
        }))
        .unwrap();
        let (st, res_a) = dispatch_offload_resume_route(
            &Method::POST,
            "/api/agents/proj-a/external-sessions/mark",
            &empty,
            &mark_a,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res_a["data"]["written"], 1);

        let mark_b = serde_json::to_vec(&json!({
            "items": [{ "id": "shared-1", "vendor": "sample-v", "related": true }]
        }))
        .unwrap();
        let (st, res_b) = dispatch_offload_resume_route(
            &Method::POST,
            "/api/agents/proj-b/external-sessions/mark",
            &empty,
            &mark_b,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res_b["data"]["written"], 1);

        let marks = load_marks_for_home(&tmp);
        assert_eq!(
            marks.get(&mark_key("proj-a", "sample-v", "shared-1")),
            Some(&true)
        );
        assert_eq!(
            marks.get(&mark_key("proj-b", "sample-v", "shared-1")),
            Some(&true)
        );

        // Flipping proj-a to false must not affect proj-b
        let unmark_a = serde_json::to_vec(&json!({
            "items": [{ "id": "shared-1", "vendor": "sample-v", "related": false }]
        }))
        .unwrap();
        dispatch_offload_resume_route(
            &Method::POST,
            "/api/agents/proj-a/external-sessions/mark",
            &empty,
            &unmark_a,
            &state,
        )
        .unwrap();
        let marks = load_marks_for_home(&tmp);
        assert_eq!(
            marks.get(&mark_key("proj-a", "sample-v", "shared-1")),
            Some(&false)
        );
        assert_eq!(
            marks.get(&mark_key("proj-b", "sample-v", "shared-1")),
            Some(&true)
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sqlite_summary_fallback_avoids_not_found() {
        let tmp = std::env::temp_dir().join(format!("plobi-summary-fb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db_path = tmp.join("summaries.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT);
             INSERT INTO conversation_summaries VALUES ('s-missing', '动画工作流讨论', '先确认导出帧率', '[\"file:///Users/ciel/Projects/Plobi\"]', '2026-12-20T01:30:00Z');",
        )
        .unwrap();
        drop(conn);

        let spec = GuestSessionSpec {
            vendor: "sample-uri".into(),
            shape: "sqlite-rows".into(),
            table: "conversation_summaries".into(),
            id_column: "conversation_id".into(),
            title_column: "title".into(),
            title_fallback_column: "preview".into(),
            project_column: "workspace_uris".into(),
            project_mode: "json-uri-list".into(),
            updated_column: "last_modified_time".into(),
            ..Default::default()
        };

        let (project, msgs) = read_sqlite_summary_fallback(&db_path, &spec, "s-missing").unwrap();
        assert_eq!(project, "/Users/ciel/Projects/Plobi");
        assert_eq!(msgs.len(), 1);
        assert!(msgs[0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("先确认导出帧率"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_json_session_dir_and_reads_messages() {
        let tmp = std::env::temp_dir().join(format!("plobi-json-sess-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(
            tmp.join("s1.json"),
            r#"{"session_id":"s1","prompt":"<user_input>重构网关</user_input>","cwd":"/Users/ciel/Projects/Plobi","ended_at":1766000000000}"#,
        ).unwrap();
        std::fs::write(
            tmp.join("s1.messages.json"),
            r#"{"messages":[{"role":"user","content":[{"type":"text","text":"<user_input>重构网关</user_input>"}],"ts":1766000000000},{"role":"assistant","content":"好的，先整理模块。","ts":1766000005000}]}"#,
        ).unwrap();
        let spec = GuestSessionSpec {
            vendor: "sample-json".into(),
            shape: "json-session-dir".into(),
            transcript_shape: "json-messages".into(),
            strip_wrapper: "user_input".into(),
            ..Default::default()
        };
        let found = discover_json_session_dir_mode(
            &spec,
            &tmp,
            "Plobi",
            &["/Users/ciel/Projects/Plobi".into()],
            false,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "重构网关");
        let (_, msgs) = read_json_messages_transcript(&tmp, &spec, "s1").unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["text"], "重构网关");
        assert_eq!(msgs[1]["role"], "assistant");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discovers_sqlite_kv_json_and_reads_transcript() {
        let tmp = std::env::temp_dir().join(format!("plobi-kv-json-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db_path = tmp.join("state.vscdb");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE kvTable (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO kvTable VALUES ('item:c1', '{"name":"Plobi 布局修复","lastUpdatedAt":1766000000000,"fullConversationHeadersOnly":[{"bubbleId":"b1"},{"bubbleId":"b2"}],"conversationMap":{"b1":{"type":1,"text":"修一下菜单"},"b2":{"type":2,"text":"已修好"}}}');"#,
        ).unwrap();
        drop(conn);
        let spec = GuestSessionSpec {
            vendor: "sample-kv".into(),
            shape: "sqlite-kv-json".into(),
            transcript_shape: "sqlite-kv-json".into(),
            kv_table: "kvTable".into(),
            kv_key_prefix: "item:".into(),
            kv_role_types: vec![
                ("1".into(), "user".into()),
                ("2".into(), "assistant".into()),
            ],
            kv_text_keys: vec!["text".into()],
            ..Default::default()
        };
        let found = discover_sqlite_kv_json_mode(
            &spec,
            &db_path,
            "Plobi",
            &["/Users/ciel/Projects/Plobi".into()],
            false,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].native_session_id, "c1");
        let (_, msgs) = read_sqlite_kv_json_transcript(&db_path, &spec, "c1").unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["text"], "修一下菜单");
        assert_eq!(msgs[1]["role"], "assistant");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_sqlite_turn_pairs_and_sqlite_parts_transcripts() {
        let tmp = std::env::temp_dir().join(format!("plobi-turn-parts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        // sqlite-turn-pairs
        let tp_db = tmp.join("turns.db");
        let conn = Connection::open(&tp_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
             INSERT INTO turns VALUES ('s1', 1, '检查接口', '已检查完毕', '2026-12-20T03:00:00Z');",
        ).unwrap();
        drop(conn);
        let tp_spec = GuestSessionSpec {
            vendor: "sample-tp".into(),
            shape: "sqlite-rows".into(),
            transcript_shape: "sqlite-turn-pairs".into(),
            transcript_table: "turns".into(),
            transcript_id_column: "session_id".into(),
            transcript_order_column: "turn_index".into(),
            transcript_ts_column: "timestamp".into(),
            turn_user_column: "user_message".into(),
            turn_assistant_column: "assistant_response".into(),
            ..Default::default()
        };
        let (_, tp_msgs) = read_sqlite_turn_pairs_transcript(&tp_db, &tp_spec, "s1").unwrap();
        assert_eq!(tp_msgs.len(), 2);
        assert_eq!(tp_msgs[0]["role"], "user");
        assert_eq!(tp_msgs[0]["text"], "检查接口");
        assert_eq!(tp_msgs[1]["role"], "assistant");
        assert_eq!(tp_msgs[1]["text"], "已检查完毕");

        // sqlite-parts
        let pt_db = tmp.join("parts.db");
        let conn = Connection::open(&pt_db).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part (message_id TEXT, time_created INTEGER, data TEXT);
             INSERT INTO message VALUES ('m1', 's2', 1766000000000, '{"role":"user"}');
             INSERT INTO message VALUES ('m2', 's2', 1766000005000, '{"role":"assistant"}');
             INSERT INTO part VALUES ('m1', 1, '{"type":"text","text":"修复构建"}');
             INSERT INTO part VALUES ('m2', 2, '{"type":"text","text":"构建已通过"}');"#,
        )
        .unwrap();
        drop(conn);
        let pt_spec = GuestSessionSpec {
            vendor: "sample-pt".into(),
            shape: "sqlite-rows".into(),
            transcript_shape: "sqlite-parts".into(),
            transcript_table: "message".into(),
            transcript_id_column: "session_id".into(),
            transcript_order_column: "time_created".into(),
            transcript_ts_column: "time_created".into(),
            transcript_part_table: "part".into(),
            transcript_part_message_column: "message_id".into(),
            transcript_part_content_column: "data".into(),
            transcript_part_order_column: "time_created".into(),
            transcript_message_id_column: "id".into(),
            transcript_data_column: "data".into(),
            transcript_role_field: "role".into(),
            user_text_field: "text".into(),
            ..Default::default()
        };
        let (_, pt_msgs) = read_sqlite_parts_transcript(&pt_db, &pt_spec, "s2").unwrap();
        assert_eq!(pt_msgs.len(), 2);
        assert_eq!(pt_msgs[0]["role"], "user");
        assert_eq!(pt_msgs[0]["text"], "修复构建");
        assert_eq!(pt_msgs[1]["role"], "assistant");
        assert_eq!(pt_msgs[1]["text"], "构建已通过");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cua_plugin_routing_matches_os() {
        assert_eq!(cua_plugin_name_for_os("macos"), "Cua-Macos");
        assert_eq!(cua_plugin_name_for_os("windows"), "Cua-Windows");
        assert_eq!(cua_plugin_name_for_os("linux"), "Cua-Linux");
    }
}
