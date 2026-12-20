use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::plugin_routes::{disabled_plugins_from_config, discover_for_state};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_plugin::{PluginRuntime, PLUGIN_BACKEND_PREFIX};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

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

fn now_utc_iso() -> String {
    let secs = std::time::SystemTime::now()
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
        seen.insert(slug.to_ascii_lowercase());
        let enabled = !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        let sendable = enabled && entry.manifest.acp.is_some();
        let count = bindings
            .iter()
            .filter(|b| b.vendor.eq_ignore_ascii_case(&slug) && !b.archived)
            .count();
        sources.push(json!({
            "vendor": slug,
            "readable": enabled,
            "sendable": sendable,
            "sessions": count,
            "root": entry.dir_path.to_string_lossy(),
            "reason": if !enabled {
                "插件已停用"
            } else if entry.manifest.acp.is_none() {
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
            let sources = external_sources_for_state(state);
            let sessions: Vec<Value> = load_bindings(state)
                .into_iter()
                .filter(|b| b.agent_id.is_empty() || b.agent_id == agent_id)
                .map(|b| {
                    let (_, native_ok) = find_resume_strategy(state, &b.vendor);
                    json!({
                        "id": b.native_session_id,
                        "thread_id": b.thread_id,
                        "vendor": b.vendor,
                        "project": b.cwd,
                        "title": if b.title.is_empty() { b.native_session_id.clone() } else { b.title },
                        "context_summary": b.context_summary,
                        "title_writable": true,
                        "archived": b.archived,
                        "pinned": b.pinned,
                        "related": true,
                        "related_source": "host_binding",
                        "sendable": native_ok,
                        "mode": b.mode,
                        "updated_at": b.updated_at,
                    })
                })
                .collect();
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "projects": [],
                        "reason": "",
                        "sessions": sessions,
                        "sources": sources,
                    }
                }),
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
}
