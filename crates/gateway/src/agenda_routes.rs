use crate::http_util::{
    bad_request, extract_single_segment, internal_error, not_found, parse_json, save_json_atomic,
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
    pub notes: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub start_at: Option<String>,
    #[serde(default)]
    pub end_at: Option<String>,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub details: Vec<Value>,
    #[serde(default)]
    pub recurrence: Option<String>,
    #[serde(default)]
    pub recurrence_until: Option<String>,
    #[serde(default)]
    pub event_type: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

fn default_status() -> String {
    "pending".to_string()
}

fn default_kind() -> String {
    "task".to_string()
}

fn default_source() -> String {
    "manual".to_string()
}

#[derive(Deserialize)]
struct CreateAgendaPayload {
    #[serde(default)]
    id: Option<String>,
    title: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    start_at: Option<String>,
    #[serde(default)]
    end_at: Option<String>,
    #[serde(default)]
    due_at: Option<String>,
    #[serde(default)]
    details: Vec<Value>,
    #[serde(default)]
    recurrence: Option<String>,
    #[serde(default)]
    recurrence_until: Option<String>,
    #[serde(default)]
    event_type: Option<String>,
}

#[derive(Deserialize)]
struct PatchAgendaPayload {
    title: Option<String>,
    notes: Option<Option<String>>,
    location: Option<Option<String>>,
    kind: Option<String>,
    status: Option<String>,
    start_at: Option<String>,
    end_at: Option<Option<String>>,
    due_at: Option<Option<String>>,
    details: Option<Vec<Value>>,
    recurrence: Option<Option<String>>,
    recurrence_until: Option<Option<String>>,
    event_type: Option<Option<String>>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn agenda_path(state: &GatewayState) -> PathBuf {
    crate::plugin_data_routes::plugin_collection_path(state, "agenda", "items")
}

fn legacy_agenda_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("agenda")
        .join("items.json")
}

fn load_agenda_items(state: &GatewayState) -> Vec<AgendaItem> {
    let legacy = legacy_agenda_path(state);
    crate::plugin_data_routes::read_plugin_collection_or_legacy(state, "agenda", "items", &legacy)
}

fn extract_agenda_id(path: &str) -> Option<String> {
    let seg = extract_single_segment(path, "/api/agenda/", "")?;
    (seg != "pending" && seg != "day").then_some(seg)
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

fn parse_ymd(s: &str) -> Option<(i32, u32, u32)> {
    let date_part = s.get(..10)?;
    let mut parts = date_part.split('-');
    let y = parts.next()?.parse::<i32>().ok()?;
    let m = parts.next()?.parse::<u32>().ok()?;
    let d = parts.next()?.parse::<u32>().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some((y, m, d))
}

/// Howard Hinnant's civil-from-days inverse: days since Unix epoch (1970-01-01).
fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = m as i64;
    let d = d as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn item_anchor_start(it: &AgendaItem) -> Option<&str> {
    it.start_at
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| it.due_at.as_deref().filter(|s| !s.trim().is_empty()))
}

fn item_matches_date(it: &AgendaItem, target_date: &str) -> bool {
    if target_date.is_empty() {
        return true;
    }
    let Some(anchor) = item_anchor_start(it) else {
        return false;
    };
    if anchor.starts_with(target_date) {
        return true;
    }
    let Some(freq) = it
        .recurrence
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
    else {
        return false;
    };
    if freq.is_empty() || freq == "none" {
        return false;
    }
    let Some((sy, sm, sd)) = parse_ymd(anchor) else {
        return false;
    };
    let Some((ty, tm, td)) = parse_ymd(target_date) else {
        return false;
    };
    let s_days = days_from_civil(sy, sm, sd);
    let t_days = days_from_civil(ty, tm, td);
    if t_days < s_days {
        return false;
    }
    if let Some(until) = it
        .recurrence_until
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        if let Some((uy, um, ud)) = parse_ymd(until) {
            if t_days > days_from_civil(uy, um, ud) {
                return false;
            }
        }
    }
    match freq.as_str() {
        "daily" => true,
        "weekly" => (t_days - s_days) % 7 == 0,
        "monthly" => td == sd,
        _ => false,
    }
}

fn to_response_json(it: &AgendaItem) -> Value {
    let start_at = item_anchor_start(it).unwrap_or("").to_string();
    let event_type = it.event_type.clone().unwrap_or_else(|| {
        if it.end_at.as_deref().is_some_and(|e| !e.trim().is_empty()) {
            "range".to_string()
        } else {
            "deadline".to_string()
        }
    });
    json!({
        "id": it.id,
        "title": it.title,
        "notes": it.notes,
        "location": it.location,
        "kind": it.kind,
        "source": it.source,
        "status": it.status,
        "start_at": start_at,
        "end_at": it.end_at,
        "due_at": it.due_at,
        "details": it.details,
        "recurrence": it.recurrence,
        "recurrence_until": it.recurrence_until,
        "event_type": event_type,
        "created_at": it.created_at.to_string(),
        "updated_at": it.updated_at.to_string(),
    })
}

/// Handles `/api/agenda`, `/api/agenda/day`, `/api/agenda/pending`, `/api/agenda/{id}`, and
/// `/api/agenda/{id}/{confirm,dismiss,complete}`.
pub fn dispatch_agenda_route(
    method: &Method,
    path: &str,
    query_map: &std::collections::BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/agenda") => {
            let items: Vec<AgendaItem> = load_agenda_items(state);
            let out: Vec<Value> = items.iter().map(to_response_json).collect();
            Some((StatusCode::OK, json!(out)))
        }
        (&Method::GET, "/api/agenda/day") | (&Method::GET, "/api/handset/agenda/day") => {
            let date = query_map
                .get("date")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            let items: Vec<AgendaItem> = load_agenda_items(state);
            let events: Vec<Value> = items
                .into_iter()
                .filter(|it| item_matches_date(it, date))
                .map(|it| {
                    let mut val = to_response_json(&it);
                    if !date.is_empty() {
                        if let Some(orig_start) = val.get("start_at").and_then(Value::as_str) {
                            if let Some(time_part) = orig_start.get(10..) {
                                if !orig_start.starts_with(date) {
                                    val["start_at"] = json!(format!("{date}{time_part}"));
                                    if let Some(orig_end) =
                                        val.get("end_at").and_then(Value::as_str)
                                    {
                                        if let Some(end_time) = orig_end.get(10..) {
                                            val["end_at"] = json!(format!("{date}{end_time}"));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    val["overlaps"] = json!([]);
                    val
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
            let items: Vec<Value> = load_agenda_items(state)
                .into_iter()
                .filter(|it| it.status == "pending" || it.status == "in_progress")
                .map(|it| to_response_json(&it))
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
            let mut items: Vec<AgendaItem> = load_agenda_items(state);
            let now = now_secs();
            let id = payload
                .id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("ag-{now}-{}", items.len() + 1));
            let start_at = payload
                .start_at
                .filter(|s| !s.trim().is_empty())
                .or_else(|| payload.due_at.clone().filter(|s| !s.trim().is_empty()));
            let due_at = payload
                .due_at
                .filter(|s| !s.trim().is_empty())
                .or_else(|| start_at.clone());
            let end_at = payload.end_at.filter(|s| !s.trim().is_empty());
            let event_type = payload
                .event_type
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    Some(
                        if end_at.is_some() {
                            "range"
                        } else {
                            "deadline"
                        }
                        .to_string(),
                    )
                });
            let item = AgendaItem {
                id,
                title: title.to_string(),
                notes: payload.notes,
                location: payload.location,
                kind: payload.kind.unwrap_or_else(default_kind),
                source: payload.source.unwrap_or_else(default_source),
                status: default_status(),
                start_at,
                end_at,
                due_at,
                details: payload.details,
                recurrence: payload.recurrence.filter(|s| !s.trim().is_empty()),
                recurrence_until: payload.recurrence_until.filter(|s| !s.trim().is_empty()),
                event_type,
                created_at: now,
                updated_at: now,
            };
            items.retain(|it| it.id != item.id);
            items.push(item.clone());
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::CREATED, to_response_json(&item))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, p) if extract_agenda_action(p).is_some() => {
            let (id, action) = extract_agenda_action(p)?;
            let next_status = match action {
                "confirm" => "confirmed",
                "dismiss" => "dismissed",
                "complete" => {
                    let completed = serde_json::from_slice::<Value>(body)
                        .ok()
                        .and_then(|v| v.get("completed").and_then(Value::as_bool))
                        .unwrap_or(true);
                    if completed {
                        "done"
                    } else {
                        "confirmed"
                    }
                }
                _ => return None,
            };
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = load_agenda_items(state);
            let Some(item) = items.iter_mut().find(|it| it.id == id) else {
                return Some(not_found(format!("agenda item '{id}' not found")));
            };
            item.status = next_status.to_string();
            item.updated_at = now_secs();
            let updated = item.clone();
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::OK, to_response_json(&updated))),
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
            let mut items: Vec<AgendaItem> = load_agenda_items(state);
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
            if let Some(loc) = payload.location {
                item.location = loc;
            }
            if let Some(k) = payload.kind {
                if !k.trim().is_empty() {
                    item.kind = k;
                }
            }
            if let Some(st) = payload.status {
                item.status = st;
            }
            if let Some(sa) = payload.start_at {
                item.start_at = (!sa.trim().is_empty()).then_some(sa.clone());
                if item.due_at.is_none() {
                    item.due_at = (!sa.trim().is_empty()).then_some(sa);
                }
            }
            if let Some(ea) = payload.end_at {
                item.end_at = ea;
            }
            if let Some(da) = payload.due_at {
                item.due_at = da;
            }
            if let Some(d) = payload.details {
                item.details = d;
            }
            if let Some(rec) = payload.recurrence {
                item.recurrence = rec;
            }
            if let Some(ru) = payload.recurrence_until {
                item.recurrence_until = ru;
            }
            if let Some(et) = payload.event_type {
                item.event_type = et;
            }
            item.updated_at = now_secs();
            let updated = item.clone();
            match save_json_atomic(&path, &items) {
                Ok(()) => Some((StatusCode::OK, to_response_json(&updated))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::DELETE, p) if p.starts_with("/api/agenda/") => {
            let id = extract_agenda_id(p)?;
            let path = agenda_path(state);
            let mut items: Vec<AgendaItem> = load_agenda_items(state);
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

    fn test_state(tag: &str) -> (GatewayState, PathBuf) {
        let tmp = std::env::temp_dir().join(format!("plobi-agenda-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        let state = GatewayState::new(
            db,
            Arc::new(ToolRegistry::new()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        (state, tmp)
    }

    #[test]
    fn agenda_crud_and_pending_filter_work() {
        let (state, tmp) = test_state("crud");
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
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pending.as_array().unwrap().len(), 1);

        // Rejects invalid status
        let bad = serde_json::to_vec(&json!({ "status": "bogus" })).unwrap();
        let (st, _) =
            dispatch_agenda_route(&Method::PATCH, "/api/agenda/a1", &empty, &bad, &state).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Complete action -> pending drops to 0
        let (st, completed) = dispatch_agenda_route(
            &Method::POST,
            "/api/agenda/a1/complete",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(completed["status"], "done");
        // Undo completion -> status flips back to confirmed without deleting
        let undo = serde_json::to_vec(&json!({ "completed": false })).unwrap();
        let (st, undone) = dispatch_agenda_route(
            &Method::POST,
            "/api/agenda/a1/complete",
            &empty,
            &undo,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(undone["status"], "confirmed");
        let (st, _) = dispatch_agenda_route(
            &Method::POST,
            "/api/agenda/a1/complete",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, pending_after) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/pending", &empty, &[], &state)
                .unwrap();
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

    #[test]
    fn agenda_accepts_desktop_null_notes_and_weekly_recurrence() {
        let (state, tmp) = test_state("desktop-shape");
        let empty = std::collections::BTreeMap::new();
        let payload = serde_json::to_vec(&json!({
            "title": "马克思主义基本原理",
            "start_at": "2026-12-21T13:25",
            "end_at": "2026-12-21T15:50",
            "location": "西2-303",
            "notes": null,
            "kind": "course",
            "details": [],
            "recurrence": "weekly",
            "event_type": "range"
        }))
        .unwrap();
        let (st, created) =
            dispatch_agenda_route(&Method::POST, "/api/agenda", &empty, &payload, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["location"], "西2-303");
        assert_eq!(created["kind"], "course");
        assert_eq!(created["recurrence"], "weekly");
        assert_eq!(created["event_type"], "range");

        // Next week's Monday should include the weekly recurring class
        let mut next_week = std::collections::BTreeMap::new();
        next_week.insert("date".to_string(), "2026-12-28".to_string());
        let (st, day) =
            dispatch_agenda_route(&Method::GET, "/api/agenda/day", &next_week, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(day["events"].as_array().unwrap().len(), 1);
        assert_eq!(day["events"][0]["start_at"], "2026-12-28T13:25");
        assert_eq!(day["events"][0]["end_at"], "2026-12-28T15:50");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
