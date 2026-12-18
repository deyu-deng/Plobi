use crate::routes::{percent_decode_segment, GatewayState};
use hyper::{Method, StatusCode};
use plobi_cron::{parse_schedule, CronExpr, CronJob, CronSchedule, CronScheduler};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
struct CreateCronPayload {
    id: String,
    name: String,
    schedule: String,
    prompt: String,
    session_id: Option<String>,
    #[serde(default = "default_true")]
    enabled: bool,
}

fn default_true() -> bool {
    true
}

fn now_unix_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn compute_initial_next_run(schedule: &CronSchedule, now: f64) -> Option<f64> {
    match schedule {
        CronSchedule::EverySeconds { seconds } => Some(now + (*seconds as f64)),
        CronSchedule::OneShot { run_at } => Some(*run_at),
        CronSchedule::CronExpr { expr } => CronExpr::parse(expr).ok()?.next_after(now),
    }
}

fn persist_cron(scheduler: &CronScheduler, state: &GatewayState) {
    if let Some(ref path) = state.cron_path {
        let _ = scheduler.save(path);
    }
}

fn extract_cron_id(path: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/cron/jobs/")
        .or_else(|| path.strip_prefix("/api/cron/"))?;
    let trimmed = rest.trim_end_matches('/');
    if trimmed.is_empty() || trimmed.contains('/') {
        return None;
    }
    Some(percent_decode_segment(trimmed))
}

fn extract_cron_action(path: &str, suffix: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/cron/jobs/")
        .or_else(|| path.strip_prefix("/api/cron/"))?;
    let id_raw = rest.strip_suffix(suffix)?.trim_end_matches('/');
    if id_raw.is_empty() || id_raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(id_raw))
}

/// Handles `/api/cron` and frontend-compatible `/api/cron/jobs` aliases.
pub fn dispatch_cron_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/cron") | (&Method::GET, "/api/cron/jobs") => {
            let jobs = state
                .cron
                .lock()
                .map(|c| c.list().into_iter().cloned().collect::<Vec<_>>())
                .unwrap_or_default();
            if path == "/api/cron/jobs" {
                Some((StatusCode::OK, json!(jobs)))
            } else {
                Some((StatusCode::OK, json!({ "jobs": jobs })))
            }
        }
        (&Method::POST, "/api/cron") | (&Method::POST, "/api/cron/jobs") => {
            let Ok(payload) = serde_json::from_slice::<CreateCronPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid cron job json" }),
                ));
            };
            if payload.id.trim().is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "cron job id must not be empty" }),
                ));
            }
            let schedule = match parse_schedule(&payload.schedule) {
                Ok(s) => s,
                Err(err) => {
                    return Some((StatusCode::BAD_REQUEST, json!({ "error": err.to_string() })))
                }
            };
            let next_run_at = if payload.enabled {
                compute_initial_next_run(&schedule, now_unix_secs())
            } else {
                None
            };
            let job = CronJob {
                id: payload.id.clone(),
                name: payload.name,
                schedule,
                prompt: payload.prompt,
                session_id: payload.session_id,
                enabled: payload.enabled,
                last_run_at: None,
                next_run_at,
            };
            let created_json = json!(job);
            if let Ok(mut guard) = state.cron.lock() {
                guard.upsert(job);
                persist_cron(&guard, state);
            }
            Some((StatusCode::CREATED, created_json))
        }
        (&Method::GET, p) if p.starts_with("/api/cron/") => {
            let id = extract_cron_id(p)?;
            let Ok(guard) = state.cron.lock() else {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "cron lock poisoned" }),
                ));
            };
            match guard.list().into_iter().find(|j| j.id == id) {
                Some(job) => Some((StatusCode::OK, json!(job))),
                None => Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("cron job '{id}' not found") }),
                )),
            }
        }
        (&Method::POST, p) if p.starts_with("/api/cron/") => {
            let (id, enable) = extract_cron_action(p, "/pause")
                .map(|id| (id, false))
                .or_else(|| extract_cron_action(p, "/resume").map(|id| (id, true)))?;
            let Ok(mut guard) = state.cron.lock() else {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "cron lock poisoned" }),
                ));
            };
            let Some(mut job) = guard.list().into_iter().find(|j| j.id == id).cloned() else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("cron job '{id}' not found") }),
                ));
            };
            job.enabled = enable;
            job.next_run_at = if enable {
                compute_initial_next_run(&job.schedule, now_unix_secs())
            } else {
                None
            };
            let out = json!(job);
            guard.upsert(job);
            persist_cron(&guard, state);
            Some((StatusCode::OK, out))
        }
        (&Method::DELETE, p) if p.starts_with("/api/cron/") => {
            let id = extract_cron_id(p)?;
            let Ok(mut guard) = state.cron.lock() else {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "cron lock poisoned" }),
                ));
            };
            match guard.remove(&id) {
                Ok(_) => {
                    persist_cron(&guard, state);
                    Some((StatusCode::OK, json!({ "ok": true, "deleted": id })))
                }
                Err(err) => Some((StatusCode::NOT_FOUND, json!({ "error": err.to_string() }))),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn cron_jobs_alias_supports_get_pause_resume_and_delete() {
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        );
        let body = serde_json::to_vec(&json!({
            "id": "hb",
            "name": "Heartbeat",
            "schedule": "every 10m",
            "prompt": "ping"
        }))
        .unwrap();
        let (st, created) =
            dispatch_cron_route(&Method::POST, "/api/cron/jobs", &body, &state).unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert!(created["next_run_at"].as_f64().is_some());

        let (st, list) =
            dispatch_cron_route(&Method::GET, "/api/cron/jobs", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list.as_array().unwrap().len(), 1);

        let (st, paused) =
            dispatch_cron_route(&Method::POST, "/api/cron/jobs/hb/pause", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(paused["enabled"], false);
        assert!(paused["next_run_at"].is_null());

        let (st, resumed) =
            dispatch_cron_route(&Method::POST, "/api/cron/jobs/hb/resume", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(resumed["enabled"], true);
        assert!(resumed["next_run_at"].as_f64().is_some());

        let (st, del) =
            dispatch_cron_route(&Method::DELETE, "/api/cron/jobs/hb", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["ok"], true);
    }
}
