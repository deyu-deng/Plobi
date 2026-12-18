use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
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

fn load_items(path: &Path) -> Vec<AgendaItem> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<AgendaItem>>(&raw).ok())
        .unwrap_or_default()
}

fn save_items(path: &Path, items: &[AgendaItem]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), text.as_bytes()).map(|_| ())
}

fn extract_agenda_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/agenda/")?.trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') || rest == "pending" {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn is_valid_status(status: &str) -> bool {
    matches!(status, "pending" | "in_progress" | "done" | "cancelled")
}

/// Handles `/api/agenda`, `/api/agenda/pending`, and `/api/agenda/{id}`.
pub fn dispatch_agenda_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/agenda") => {
            let items = load_items(&agenda_path(state));
            Some((StatusCode::OK, json!({ "items": items })))
        }
        (&Method::GET, "/api/agenda/pending") => {
            let items: Vec<AgendaItem> = load_items(&agenda_path(state))
                .into_iter()
                .filter(|it| it.status == "pending" || it.status == "in_progress")
                .collect();
            Some((
                StatusCode::OK,
                json!({ "count": items.len(), "items": items }),
            ))
        }
        (&Method::POST, "/api/agenda") => {
            let Ok(payload) = serde_json::from_slice::<CreateAgendaPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid agenda json" }),
                ));
            };
            let title = payload.title.trim();
            if title.is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "agenda title must not be empty" }),
                ));
            }
            let path = agenda_path(state);
            let mut items = load_items(&path);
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
            match save_items(&path, &items) {
                Ok(()) => Some((StatusCode::CREATED, json!({ "ok": true, "item": item }))),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::PATCH, p) if p.starts_with("/api/agenda/") => {
            let id = extract_agenda_id(p)?;
            let Ok(payload) = serde_json::from_slice::<PatchAgendaPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid agenda patch json" }),
                ));
            };
            if let Some(ref st) = payload.status {
                if !is_valid_status(st) {
                    return Some((
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "invalid agenda status" }),
                    ));
                }
            }
            let path = agenda_path(state);
            let mut items = load_items(&path);
            let Some(item) = items.iter_mut().find(|it| it.id == id) else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("agenda item '{id}' not found") }),
                ));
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
            match save_items(&path, &items) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "item": updated }))),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::DELETE, p) if p.starts_with("/api/agenda/") => {
            let id = extract_agenda_id(p)?;
            let path = agenda_path(state);
            let mut items = load_items(&path);
            let before = items.len();
            items.retain(|it| it.id != id);
            if items.len() == before {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("agenda item '{id}' not found") }),
                ));
            }
            match save_items(&path, &items) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "deleted": id }))),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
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

        let create = serde_json::to_vec(&json!({
            "id": "a1",
            "title": "Finish Rust gateway smoke test",
            "notes": "Verify live HTTP responses"
        }))
        .unwrap();
        let (st, created) =
            dispatch_agenda_route(&Method::POST, "/api/agenda", &create, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["item"]["id"], "a1");

        let (st, pending) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pending["count"], 1);

        // Rejects invalid status
        let bad = serde_json::to_vec(&json!({ "status": "bogus" })).unwrap();
        let (st, _) =
            dispatch_agenda_route(&Method::PATCH, "/api/agenda/a1", &bad, &state).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Mark done -> pending drops to 0
        let done = serde_json::to_vec(&json!({ "status": "done" })).unwrap();
        let (st, _) =
            dispatch_agenda_route(&Method::PATCH, "/api/agenda/a1", &done, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, pending_after) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pending_after["count"], 0);

        // Delete removes item
        let (st, _) =
            dispatch_agenda_route(&Method::DELETE, "/api/agenda/a1", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, _) =
            dispatch_agenda_route(&Method::DELETE, "/api/agenda/a1", &[], &state).unwrap();
        assert_eq!(st, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
