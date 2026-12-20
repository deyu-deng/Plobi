use crate::http_util::{
    bad_request, extract_single_segment, internal_error, not_found, parse_json,
    read_json_or_default, save_json_atomic,
};
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgendaItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub due_at: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

fn default_status() -> String {
    "pending".to_string()
}

#[derive(Deserialize)]
struct CreateAgendaPayload {
    #[serde(default)]
    id: Option<String>,
    title: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    due_at: Option<String>,
}

#[derive(Deserialize)]
struct PatchAgendaPayload {
    title: Option<String>,
    notes: Option<String>,
    status: Option<String>,
    due_at: Option<String>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn agenda_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("agenda").join("items.json")
}

fn extract_agenda_id(path: &str) -> Option<String> {
    let seg = extract_single_segment(path, "/api/agenda/", "")?;
    (seg != "pending").then_some(seg)
}

fn extract_agenda_action(path: &str) -> Option<(String, &str)> {
    let rest = path.strip_prefix("/api/agenda/")?;
    let (id, action) = rest.split_once('/')?;
    if id.is_empty() || action.contains('/') {
        return None;
    }
    match action {
        "confirm" | "dismiss" | "complete" => Some((id.to_string(), action)),
        _ => None,
    }
}

fn is_valid_status(status: &str) -> bool {
    matches!(
        status,
        "pending" | "confirmed" | "in_progress" | "done" | "dismissed" | "cancelled"
    )
}

/// Handles `/api/agenda`, `/api/agenda/pending`, `/api/agenda/{id}`, and
/// `/api/agenda/{id}/{confirm,dismiss,complete}`.
///
/// Desktop contract (`apps/desktop/src/plobi.ts::getAgenda` / `getPendingAgenda`)
/// expects bare JSON arrays `AgendaEvent[]` on list endpoints and direct event objects
/// on create/update/action endpoints.
pub fn dispatch_agenda_route(
    method: &Method,
    path: &str,
    query_map: &std::collections::BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/agenda") => {
            let items: Vec<AgendaItem> = read_json_or_default(&agenda_path(state));
            Some((StatusCode::OK, json!(items)))
        }
        (&Method::GET, "/api/agenda/day") | (&Method::GET, "/api/handset/agenda/day") => {
            let date = query_map
                .get("date")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            let items: Vec<AgendaItem> = read_json_or_default(&agenda_path(state));
            let events: Vec<Value> = items
                .into_iter()
                .filter(|it| {
                    if date.is_empty() {
                        true
                    } else {
                        it.due_at
                            .as_deref()
                            .is_some_and(|d| d.starts_with(date))
                    }
                })
                .map(|it| {
                    let start_at = it.due_at.clone().unwrap_or_else(|| {
                        if !date.is_empty() {
                            format!("{date}T09:00:00")
                        } else {
                            String::new()
                        }
                    });
                    json!({
                        "id": it.id,
                        "title": it.title,
                        "notes": it.notes,
                        "status": it.status,
                        "kind": "task",
                        "source": "manual",
                        "start_at": start_at,
                        "end_at": Value::Null,
                        "created_at": it.created_at.to_string(),
                        "updated_at": it.updated_at.to_string(),
                        "overlaps": []
                    })
                })
                .collect();
            Some((
                StatusCode::OK,
                json!({
                    "date": date,
                    "events": events,
                    "conflicts": [],
                    "avoid_windows": [],
                }),
            ))
        }
        (&Method::GET, "/api/agenda/pending") => {
            let items: Vec<AgendaItem> =
                read_json_or_default::<Vec<AgendaItem>>(&agenda_path(state))
                    .into_iter()
                    .filter(|it| it.status == "pending" || it.status == "in_progress")
                    .collect();
            Some((StatusCode::OK, json!(items)))
        }
        (&Method::POST, "/api/agenda") => {
            let payload: CreateAgendaPayload = match parse_json(body, "agenda") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let title = payload.title.trim();
            if title.is_empty() {
                return Some(bad_request("agenda title must not be empty"));
            }
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = read_json_or_default(&path);
            let now = now_secs();
            let id = payload
                .id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("ag-{now}-{}", items.len() + 1));
            let item = AgendaItem {
                id,
                title: title.to_string(),
                notes: payload.notes,
                status: default_status(),
                due_at: payload.due_at,
                created_at: now,
                updated_at: now,
            };
            items.retain(|it| it.id != item.id);
            items.push(item.clone());
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::CREATED, json!(item))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, p) if extract_agenda_action(p).is_some() => {
            let (id, action) = extract_agenda_action(p)?;
            let next_status = match action {
                "confirm" => "confirmed",
                "dismiss" => "dismissed",
                "complete" => "done",
                _ => return None,
            };
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = read_json_or_default(&path);
            let Some(item) = items.iter_mut().find(|it| it.id == id) else {
                return Some(not_found(format!("agenda item '{id}' not found")));
            };
            item.status = next_status.to_string();
            item.updated_at = now_secs();
            let updated = item.clone();
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::OK, json!(updated))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::PATCH, p) if p.starts_with("/api/agenda/") => {
            let id = extract_agenda_id(p)?;
            let payload: PatchAgendaPayload = match parse_json(body, "agenda patch") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            if let Some(ref st) = payload.status {
                if !is_valid_status(st) {
                    return Some(bad_request("invalid agenda status"));
                }
            }
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = read_json_or_default(&path);
            let Some(item) = items.iter_mut().find(|it| it.id == id) else {
                return Some(not_found(format!("agenda item '{id}' not found")));
            };
            if let Some(t) = payload.title {
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    item.title = trimmed.to_string();
                }
            }
            if let Some(n) = payload.notes {
                item.notes = n;
            }
            if let Some(st) = payload.status {
                item.status = st;
            }
            if payload.due_at.is_some() {
                item.due_at = payload.due_at;
            }
            item.updated_at = now_secs();
            let updated = item.clone();
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::OK, json!(updated))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::DELETE, p) if p.starts_with("/api/agenda/") => {
            let id = extract_agenda_id(p)?;
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = read_json_or_default(&path);
            let before = items.len();
            items.retain(|it| it.id != id);
            if items.len() == before {
                return Some(not_found(format!("agenda item '{id}' not found")));
            }
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "deleted": id }))),
                Err(err) => Some(internal_error(err)),
            }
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
    fn agenda_crud_and_pending_filter_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-agenda-gw-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let empty = std::collections::BTreeMap::new();
        let create = serde_json::to_vec(&json!({
            "id": "a1",
            "title": "Finish Rust gateway smoke test",
            "notes": "Verify live HTTP responses",
            "due_at": "2026-12-20T14:00:00"
        }))
        .unwrap();
        let (st, created) =
            dispatch_agenda_route(&Method::POST, "/api/agenda", &empty, &create, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["id"], "a1");

        let (st, all) =
            dispatch_agenda_route(&Method::GET, "/api/agenda", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(all.as_array().unwrap().len(), 1);

        let mut day_q = std::collections::BTreeMap::new();
        day_q.insert("date".to_string(), "2026-12-20".to_string());
        let (st, day) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/day", &day_q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(day["date"], "2026-12-20");
        assert_eq!(day["events"].as_array().unwrap().len(), 1);
        assert_eq!(day["conflicts"].as_array().unwrap().len(), 0);

        let (st, pending) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pending.as_array().unwrap().len(), 1);

        // Rejects invalid status
        let bad = serde_json::to_vec(&json!({ "status": "bogus" })).unwrap();
        let (st, _) =
            dispatch_agenda_route(&Method::PATCH, "/api/agenda/a1", &empty, &bad, &state).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Complete action -> pending drops to 0
        let (st, completed) =
            dispatch_agenda_route(&Method::POST, "/api/agenda/a1/complete", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(completed["status"], "done");
        let (st, pending_after) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pending_after.as_array().unwrap().len(), 0);

        // Delete removes item
        let (st, _) =
            dispatch_agenda_route(&Method::DELETE, "/api/agenda/a1", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, _) =
            dispatch_agenda_route(&Method::DELETE, "/api/agenda/a1", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
