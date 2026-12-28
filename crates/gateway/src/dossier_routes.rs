//! Self-contained routes for the `dossier` plugin.
//!
//! Stores per-agent structured dossier data under `<PLOBI_HOME>/data/dossier/agents/<agentId>/`
//! (`dossier.json` and `tasks.json`). Has zero dependency on the legacy `/api/surface` namespace.

use crate::http_util::{bad_request, internal_error, parse_json, save_json_atomic};
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn ok_env(data: Value) -> (StatusCode, Value) {
    (StatusCode::OK, json!({ "ok": true, "data": data }))
}

fn err_env(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Value) {
    (status, json!({ "ok": false, "error": msg.into() }))
}

fn is_valid_agent_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.starts_with('.')
}

fn dossier_agent_dir(state: &GatewayState, agent_id: &str) -> PathBuf {
    plobi_home_for_state(state)
        .join("data")
        .join("dossier")
        .join("agents")
        .join(agent_id.trim())
}

fn now_iso_date() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DossierStage {
    id: String,
    title: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DossierProfile {
    #[serde(default)]
    status: String,
    #[serde(default)]
    goal: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    updated: String,
    #[serde(default)]
    stages: Vec<DossierStage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DossierTaskItem {
    id: String,
    title: String,
    #[serde(default)]
    done: bool,
    #[serde(default, rename = "doneBy", alias = "done_by")]
    done_by: String,
    #[serde(default, rename = "updatedAt", alias = "updated_at")]
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DossierTaskDay {
    date: String,
    #[serde(default)]
    items: Vec<DossierTaskItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DossierTasksFile {
    #[serde(default)]
    days: Vec<DossierTaskDay>,
}

#[derive(Deserialize)]
struct ToggleTaskPayload {
    date: String,
    id: String,
    done: bool,
}

fn build_agent_docs(dir: &Path) -> Vec<Value> {
    let mut docs = Vec::new();
    let candidates = [
        ("plan", "计划", "plan.md"),
        ("progress", "进展", "progress.md"),
        ("status", "状态", "STATUS.md"),
    ];
    for (key, label, filename) in candidates {
        let fp = dir.join(filename);
        let exists = fp.is_file();
        let (text, chars, updated) = if exists {
            let content = fs::read_to_string(&fp).unwrap_or_default();
            let count = content.chars().count();
            let truncated = count > 80_000;
            let body = if truncated {
                content.chars().take(80_000).collect::<String>()
            } else {
                content
            };
            (body, count, format_modified(&fp))
        } else {
            (String::new(), 0, String::new())
        };
        if !exists {
            continue;
        }
        docs.push(json!({
            "key": key,
            "label": label,
            "filename": filename,
            "exists": exists,
            "chars": chars,
            "updated": updated,
            "path": filename,
            "fsPath": fp.to_string_lossy(),
            "text": text,
            "truncated": chars > 80_000,
        }));
    }
    docs
}

fn build_agent_payload(state: &GatewayState, agent_id: &str) -> Value {
    let home = plobi_home_for_state(state);
    let roster_agent = plobi_runtime::find_roster_agent(&home, agent_id);
    let dir = dossier_agent_dir(state, agent_id);
    let profile_path = dir.join("dossier.json");

    let (profile_exists, profile_error, profile) = if profile_path.is_file() {
        match fs::read_to_string(&profile_path)
            .ok()
            .and_then(|s| serde_json::from_str::<DossierProfile>(&s).ok())
        {
            Some(p) => (true, String::new(), p),
            None => (
                true,
                "failed to parse dossier.json".to_string(),
                DossierProfile::default(),
            ),
        }
    } else {
        (false, String::new(), DossierProfile::default())
    };

    let done_count = profile.stages.iter().filter(|s| s.done).count();
    let total_count = profile.stages.len();
    let display_name = roster_agent
        .as_ref()
        .map(|a| a.display_name.clone())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| agent_id.to_string());
    let work_paths = roster_agent
        .as_ref()
        .map(|a| a.project_paths.clone())
        .unwrap_or_default();
    let work_path = work_paths.first().cloned().unwrap_or_default();
    let role = roster_agent
        .as_ref()
        .map(|a| a.category.clone())
        .unwrap_or_default();
    let updated = if !profile.updated.is_empty() {
        profile.updated
    } else if profile_exists {
        format_modified(&profile_path)
    } else {
        String::new()
    };
    let status = if !profile.status.is_empty() {
        profile.status
    } else {
        "active".to_string()
    };

    json!({
        "id": agent_id,
        "name": agent_id,
        "displayName": display_name,
        "category": "",
        "categoryLabel": "",
        "role": role,
        "description": "",
        "homeLabel": "",
        "homePath": dir.to_string_lossy(),
        "hasHome": dir.is_dir(),
        "instanceReady": roster_agent.is_some() || dir.is_dir(),
        "workPath": work_path,
        "workPaths": work_paths,
        "status": status,
        "goal": profile.goal,
        "summary": profile.summary,
        "stages": profile.stages,
        "profileExists": profile_exists,
        "profileError": profile_error,
        "updated": updated,
        "milestones": {
            "done": done_count,
            "total": total_count,
        },
        "docs": build_agent_docs(&dir),
    })
}

fn read_tasks_payload(state: &GatewayState, agent_id: &str) -> Value {
    let tasks_path = dossier_agent_dir(state, agent_id).join("tasks.json");
    if !tasks_path.is_file() {
        return json!({
            "exists": false,
            "error": null,
            "days": [],
        });
    }
    match fs::read_to_string(&tasks_path)
        .map_err(|e| e.to_string())
        .and_then(|s| serde_json::from_str::<DossierTasksFile>(&s).map_err(|e| e.to_string()))
    {
        Ok(file) => json!({
            "exists": true,
            "error": null,
            "days": file.days,
        }),
        Err(err) => json!({
            "exists": true,
            "error": err,
            "days": [],
        }),
    }
}

fn handle_toggle_task(state: &GatewayState, agent_id: &str, body: &[u8]) -> (StatusCode, Value) {
    let payload: ToggleTaskPayload = match parse_json(body, "dossier task toggle") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let tasks_path = dossier_agent_dir(state, agent_id).join("tasks.json");
    let mut file: DossierTasksFile = if tasks_path.is_file() {
        match fs::read_to_string(&tasks_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
        {
            Some(f) => f,
            None => {
                return err_env(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to read tasks.json",
                )
            }
        }
    } else {
        return ok_env(json!({
            "exists": false,
            "error": null,
            "days": [],
        }));
    };

    let today = now_iso_date();
    for day in &mut file.days {
        if day.date == payload.date {
            for item in &mut day.items {
                if item.id == payload.id {
                    item.done = payload.done;
                    item.done_by = if payload.done {
                        "user".to_string()
                    } else {
                        String::new()
                    };
                    item.updated_at = today.clone();
                }
            }
        }
    }

    if let Err(err) = save_json_atomic(&tasks_path, &file) {
        return internal_error(err);
    }

    ok_env(json!({
        "exists": true,
        "error": null,
        "days": file.days,
    }))
}

/// Handles self-contained dossier plugin routes:
/// - `GET /api/dossier/agents`
/// - `GET /api/dossier/agents/{agentId}`
/// - `GET /api/dossier/agents/{agentId}/tasks`
/// - `POST /api/dossier/agents/{agentId}/tasks/toggle`
pub fn dispatch_dossier_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    if method == Method::GET && path == "/api/dossier/agents" {
        let home = plobi_home_for_state(state);
        let roster = plobi_runtime::load_roster(&home);
        let agents: Vec<Value> = roster
            .iter()
            .map(|a| build_agent_payload(state, &a.id))
            .collect();
        let with_home = agents
            .iter()
            .filter(|a| a["hasHome"].as_bool().unwrap_or(false))
            .count();
        let ready = agents
            .iter()
            .filter(|a| a["instanceReady"].as_bool().unwrap_or(false))
            .count();
        let total = agents.len();
        return Some(ok_env(json!({
            "roster": home.join("roster.json").to_string_lossy(),
            "agents": agents,
            "totals": {
                "agents": total,
                "withHome": with_home,
                "withoutHome": total.saturating_sub(with_home),
                "ready": ready,
                "notReady": total.saturating_sub(ready),
            }
        })));
    }

    let rest = path.strip_prefix("/api/dossier/agents/")?;
    if method == Method::POST {
        if let Some(agent_id) = rest.strip_suffix("/tasks/toggle") {
            let decoded = crate::routes::percent_decode_segment(agent_id);
            if !is_valid_agent_id(&decoded) {
                return Some(bad_request("invalid agent id"));
            }
            return Some(handle_toggle_task(state, &decoded, body));
        }
        return None;
    }

    if method == Method::GET {
        if let Some(agent_id) = rest.strip_suffix("/tasks") {
            let decoded = crate::routes::percent_decode_segment(agent_id);
            if !is_valid_agent_id(&decoded) {
                return Some(bad_request("invalid agent id"));
            }
            return Some(ok_env(read_tasks_payload(state, &decoded)));
        }
        if !rest.contains('/') {
            let decoded = crate::routes::percent_decode_segment(rest);
            if !is_valid_agent_id(&decoded) {
                return Some(bad_request("invalid agent id"));
            }
            return Some(ok_env(build_agent_payload(state, &decoded)));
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

    #[test]
    fn dossier_returns_empty_state_instead_of_404_and_toggles_tasks() {
        let tmp =
            std::env::temp_dir().join(format!("plobi-dossier-gw-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Missing dossier returns 200 empty state (never 404).
        let (st, resp) =
            dispatch_dossier_route(&Method::GET, "/api/dossier/agents/plobi-agent", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(resp["ok"], true);
        assert_eq!(resp["data"]["id"], "plobi-agent");
        assert_eq!(resp["data"]["profileExists"], false);

        // Missing tasks returns exists=false.
        let (st, tasks) = dispatch_dossier_route(
            &Method::GET,
            "/api/dossier/agents/plobi-agent/tasks",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(tasks["data"]["exists"], false);

        // Seed tasks.json and toggle one task.
        let dir = dossier_agent_dir(&state, "plobi-agent");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("tasks.json"),
            r#"{"days":[{"date":"2026-12-19","items":[{"id":"t1","title":"Check dossier","done":false,"doneBy":"","updatedAt":""}]}]}"#,
        )
        .unwrap();

        let toggle_body =
            serde_json::to_vec(&json!({ "date": "2026-12-19", "id": "t1", "done": true })).unwrap();
        let (st, toggled) = dispatch_dossier_route(
            &Method::POST,
            "/api/dossier/agents/plobi-agent/tasks/toggle",
            &toggle_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled["data"]["days"][0]["items"][0]["done"], true);
        assert_eq!(toggled["data"]["days"][0]["items"][0]["doneBy"], "user");

        let _ = fs::remove_dir_all(&tmp);
    }
}
