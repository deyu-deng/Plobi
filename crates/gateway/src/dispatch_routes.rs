//! SuperAgent-inspired Dispatch & Governance routes (`tickets`, `escalations`,
//! `decisions`, `lessons`, and `policy`).
//!
//! Inspired by DeepSeek's `dsh-superagent` architecture:
//! - Separates event origins (`Source` / `Trigger`) from authorized work (`Ticket` + `Mandate`).
//! - Supports `accept_mode` (`off` | `observe` | `auto`) for inferred candidates while
//!   allowing explicit requests in all modes.
//! - Tracks human escalations, immutable decision ledger entries, reusable authorization
//!   rules (`Lesson`), and fast-path thread subscriptions.
//! - Persists atomically under `<PLOBI_HOME>/data/dispatch/`.

use crate::http_util::{bad_request, internal_error, parse_json, save_json_atomic};
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use plobi_runtime::RuntimeEvent;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn ok_env(data: Value) -> (StatusCode, Value) {
    (StatusCode::OK, json!({ "ok": true, "data": data }))
}

fn err_env(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Value) {
    (status, json!({ "ok": false, "error": msg.into() }))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let ms = now_ms();
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{ms}_{seq:04}")
}

fn dispatch_dir(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("data").join("dispatch")
}

fn policy_path(state: &GatewayState) -> PathBuf {
    dispatch_dir(state).join("policy.json")
}

fn tickets_path(state: &GatewayState) -> PathBuf {
    dispatch_dir(state).join("tickets.json")
}

fn decisions_path(state: &GatewayState) -> PathBuf {
    dispatch_dir(state).join("decisions.json")
}

fn lessons_path(state: &GatewayState) -> PathBuf {
    dispatch_dir(state).join("lessons.json")
}

fn load_json_or_default<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    if !path.is_file() {
        return T::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<T>(&s).ok())
        .unwrap_or_default()
}

fn publish_dispatch_changed(state: &GatewayState, kind: &str) {
    state.hub.publish(
        "global".to_string(),
        RuntimeEvent::SessionInfo {
            payload: json!({
                "event": "app_state_changed",
                "scope": "dispatch",
                "kind": kind,
                "at_ms": now_ms(),
            }),
        },
    );
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispatchPolicy {
    /// `off` | `observe` | `auto` (DeepSeek SuperAgent accept mode for inferred candidates).
    #[serde(default = "default_accept_mode")]
    pub accept_mode: String,
    #[serde(default = "default_policy_version")]
    pub policy_version: String,
    /// Reserved extra worker slot so human messages/approvals never starve behind queues.
    #[serde(default = "default_true")]
    pub reserve_human_slot: bool,
    #[serde(default = "default_max_workers")]
    pub max_concurrent_workers: usize,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_accept_mode() -> String {
    "observe".to_string()
}

fn default_policy_version() -> String {
    "v1".to_string()
}

fn default_true() -> bool {
    true
}

fn default_max_workers() -> usize {
    3
}

impl Default for DispatchPolicy {
    fn default() -> Self {
        Self {
            accept_mode: default_accept_mode(),
            policy_version: default_policy_version(),
            reserve_human_slot: true,
            max_concurrent_workers: default_max_workers(),
            updated_at: now_secs(),
        }
    }
}

fn bump_policy_version(version: &str) -> String {
    if let Some(num_str) = version.strip_prefix('v') {
        if let Ok(n) = num_str.parse::<u64>() {
            return format!("v{}", n + 1);
        }
    }
    format!("v{}", now_secs())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TicketReport {
    pub state: String, // waiting | ready | blocked | failed | dropped
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub who: String,
    #[serde(default)]
    pub at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispatchTicket {
    pub id: String,
    pub goal: String,
    #[serde(default = "default_leg")]
    pub leg: String, // trigger | delegate | report
    /// Two-layer nested hierarchy (Router → Worker):
    /// - `conductor` (router) → `principal` (worker)
    /// - `principal` (router) → `virtuoso` | `guest` (worker)
    #[serde(default = "default_router_role")]
    pub router_role: String, // conductor | principal
    #[serde(default = "default_worker_role")]
    pub worker_role: String, // principal | virtuoso | guest
    #[serde(default)]
    pub worker_id: String,
    #[serde(default)]
    pub parent_agent: String,
    #[serde(default)]
    pub policy_version: String,
    #[serde(default)]
    pub refs: BTreeMap<String, String>,
    #[serde(default)]
    pub revoke_reason: String,
    #[serde(default)]
    pub scope: Value,
    #[serde(default = "default_ticket_status")]
    pub status: String, // observed | queued | active | waiting | blocked | awaiting_review | done | failed | revoked
    #[serde(default)]
    pub triggered_by: String, // explicit | webhook | github | feishu | cron | report | inferred
    #[serde(default)]
    pub subscriptions: Vec<String>,
    #[serde(default)]
    pub latest_report: Option<TicketReport>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_leg() -> String {
    "trigger".to_string()
}

fn default_router_role() -> String {
    "conductor".to_string()
}

fn default_worker_role() -> String {
    "principal".to_string()
}

fn default_ticket_status() -> String {
    "observed".to_string()
}

fn normalize_hierarchy(router_role: &str, worker_role: &str) -> (String, String) {
    let r = router_role.trim().to_ascii_lowercase();
    let w = worker_role.trim().to_ascii_lowercase();
    let resolved_router = match r.as_str() {
        "conductor" | "principal" => r,
        _ => match w.as_str() {
            "virtuoso" | "guest" => "principal".to_string(),
            _ => default_router_role(),
        },
    };
    let resolved_worker = match w.as_str() {
        "principal" | "virtuoso" | "guest" => w,
        _ => {
            if resolved_router == "principal" {
                "virtuoso".to_string()
            } else {
                default_worker_role()
            }
        }
    };
    (resolved_router, resolved_worker)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HumanDecision {
    pub id: String,
    pub ticket_id: String,
    pub kind: String, // accept | reject | comment | revoke | approve
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub actor: String,
    #[serde(default)]
    pub at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispatchLesson {
    pub id: String,
    #[serde(default = "default_lesson_status")]
    pub status: String, // proposed | approved | rejected | revoked
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub rule: String,
    #[serde(default)]
    pub question: String,
    #[serde(default)]
    pub user_words: String,
    #[serde(default)]
    pub evidence: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_lesson_status() -> String {
    "proposed".to_string()
}

#[derive(Default, Serialize, Deserialize)]
struct TicketsFile {
    #[serde(default)]
    tickets: Vec<DispatchTicket>,
}

#[derive(Default, Serialize, Deserialize)]
struct DecisionsFile {
    #[serde(default)]
    decisions: Vec<HumanDecision>,
}

#[derive(Default, Serialize, Deserialize)]
struct LessonsFile {
    #[serde(default)]
    lessons: Vec<DispatchLesson>,
}

#[derive(Deserialize)]
struct CreateTicketPayload {
    goal: String,
    #[serde(default = "default_leg")]
    leg: String,
    #[serde(default)]
    router_role: String,
    #[serde(default)]
    worker_role: String,
    #[serde(default)]
    worker_id: String,
    #[serde(default)]
    parent_agent: String,
    #[serde(default)]
    triggered_by: String,
    #[serde(default)]
    explicit: bool,
    #[serde(default)]
    refs: BTreeMap<String, String>,
    #[serde(default)]
    scope: Value,
    #[serde(default)]
    subscriptions: Vec<String>,
}

#[derive(Deserialize)]
struct DecisionPayload {
    kind: String,
    #[serde(default)]
    comment: String,
    #[serde(default)]
    actor: String,
}

#[derive(Deserialize)]
struct RevokePayload {
    #[serde(default)]
    reason: String,
}

#[derive(Deserialize)]
struct ReportPayload {
    state: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    who: String,
}

#[derive(Deserialize)]
struct SubscribePayload {
    topic: String,
}

#[derive(Deserialize)]
struct CreateLessonPayload {
    #[serde(default)]
    scope: String,
    #[serde(default)]
    rule: String,
    #[serde(default)]
    question: String,
    #[serde(default)]
    user_words: String,
    #[serde(default)]
    evidence: String,
}

#[derive(Deserialize)]
struct UpdatePolicyPayload {
    accept_mode: Option<String>,
    reserve_human_slot: Option<bool>,
    max_concurrent_workers: Option<usize>,
}

fn parse_limit(query_map: &BTreeMap<String, String>, default_limit: usize) -> usize {
    query_map
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .map(|n| n.clamp(1, 500))
        .unwrap_or(default_limit)
}

fn is_valid_accept_mode(mode: &str) -> bool {
    matches!(mode, "off" | "observe" | "auto")
}

fn record_decision(
    state: &GatewayState,
    ticket_id: &str,
    kind: &str,
    comment: &str,
    actor: &str,
) -> Result<HumanDecision, String> {
    let mut file: DecisionsFile = load_json_or_default(&decisions_path(state));
    let entry = HumanDecision {
        id: new_id("dec"),
        ticket_id: ticket_id.to_string(),
        kind: kind.to_string(),
        comment: comment.to_string(),
        actor: if actor.trim().is_empty() {
            "user".to_string()
        } else {
            actor.trim().to_string()
        },
        at_ms: now_ms(),
    };
    file.decisions.insert(0, entry.clone());
    save_json_atomic(&decisions_path(state), &file)?;
    Ok(entry)
}

fn handle_create_ticket(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let payload: CreateTicketPayload = match parse_json(body, "ticket create") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let goal = payload.goal.trim();
    if goal.is_empty() {
        return bad_request("goal must not be empty");
    }

    let policy: DispatchPolicy = load_json_or_default(&policy_path(state));
    let lessons: LessonsFile = load_json_or_default(&lessons_path(state));
    let is_explicit = payload.explicit || payload.triggered_by == "explicit";

    let status = if is_explicit {
        "queued".to_string()
    } else {
        match policy.accept_mode.as_str() {
            "off" => {
                return ok_env(json!({
                    "dropped": true,
                    "reason": "accept_mode is off; inferred candidate ignored",
                    "ticket": Value::Null
                }));
            }
            "auto" => {
                let has_approved_rule = lessons
                    .lessons
                    .iter()
                    .any(|l| l.status == "approved" && !l.rule.trim().is_empty());
                if has_approved_rule {
                    "queued".to_string()
                } else {
                    "observed".to_string()
                }
            }
            _ => "observed".to_string(),
        }
    };

    let (router_role, worker_role) =
        normalize_hierarchy(&payload.router_role, &payload.worker_role);
    let now = now_secs();
    let ticket = DispatchTicket {
        id: new_id("tkt"),
        goal: goal.to_string(),
        leg: if payload.leg.trim().is_empty() {
            "trigger".to_string()
        } else {
            payload.leg.trim().to_string()
        },
        router_role,
        worker_role,
        worker_id: payload.worker_id.trim().to_string(),
        parent_agent: payload.parent_agent.trim().to_string(),
        policy_version: policy.policy_version,
        refs: payload.refs,
        revoke_reason: String::new(),
        scope: if payload.scope.is_null() {
            json!({})
        } else {
            payload.scope
        },
        status,
        triggered_by: if payload.triggered_by.trim().is_empty() {
            if is_explicit {
                "explicit".to_string()
            } else {
                "inferred".to_string()
            }
        } else {
            payload.triggered_by.trim().to_string()
        },
        subscriptions: payload.subscriptions,
        latest_report: None,
        created_at: now,
        updated_at: now,
    };

    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    file.tickets.insert(0, ticket.clone());
    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    publish_dispatch_changed(state, "ticket_created");
    ok_env(json!({ "ticket": ticket }))
}

fn handle_ticket_decision(
    ticket_id: &str,
    body: &[u8],
    state: &GatewayState,
) -> (StatusCode, Value) {
    let payload: DecisionPayload = match parse_json(body, "ticket decision") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let kind = payload.kind.trim();
    if !matches!(kind, "accept" | "reject" | "comment" | "revoke") {
        return bad_request("kind must be accept, reject, comment, or revoke");
    }

    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    let Some(ticket) = file.tickets.iter_mut().find(|t| t.id == ticket_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("ticket '{ticket_id}' not found"),
        );
    };

    let now = now_secs();
    match kind {
        "accept" => {
            ticket.status = "active".to_string();
            ticket.updated_at = now;
        }
        "reject" | "revoke" => {
            ticket.status = "revoked".to_string();
            if !payload.comment.trim().is_empty() {
                ticket.revoke_reason = payload.comment.trim().to_string();
            }
            ticket.updated_at = now;
        }
        _ => {
            ticket.updated_at = now;
        }
    }
    let updated_ticket = ticket.clone();

    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    let decision = match record_decision(state, ticket_id, kind, &payload.comment, &payload.actor) {
        Ok(d) => d,
        Err(err) => return internal_error(err),
    };
    publish_dispatch_changed(state, "ticket_decision");
    ok_env(json!({ "ticket": updated_ticket, "decision": decision }))
}

fn handle_ticket_activate(ticket_id: &str, state: &GatewayState) -> (StatusCode, Value) {
    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    let Some(ticket) = file.tickets.iter_mut().find(|t| t.id == ticket_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("ticket '{ticket_id}' not found"),
        );
    };
    ticket.status = "active".to_string();
    ticket.updated_at = now_secs();
    let out = ticket.clone();
    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    publish_dispatch_changed(state, "ticket_activated");
    ok_env(json!({ "ticket": out }))
}

fn handle_ticket_revoke(ticket_id: &str, body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let reason = if body.is_empty() {
        String::new()
    } else {
        serde_json::from_slice::<RevokePayload>(body)
            .map(|p| p.reason)
            .unwrap_or_default()
    };

    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    let Some(ticket) = file.tickets.iter_mut().find(|t| t.id == ticket_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("ticket '{ticket_id}' not found"),
        );
    };
    ticket.status = "revoked".to_string();
    ticket.revoke_reason = reason.clone();
    ticket.updated_at = now_secs();
    let out = ticket.clone();

    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    let _ = record_decision(state, ticket_id, "revoke", &reason, "user");
    publish_dispatch_changed(state, "ticket_revoked");
    ok_env(json!({ "ticket": out }))
}

fn handle_ticket_report(ticket_id: &str, body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let payload: ReportPayload = match parse_json(body, "ticket report") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let report_state = payload.state.trim();
    if !matches!(
        report_state,
        "waiting" | "ready" | "blocked" | "failed" | "dropped"
    ) {
        return bad_request("report state must be waiting, ready, blocked, failed, or dropped");
    }

    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    let Some(ticket) = file.tickets.iter_mut().find(|t| t.id == ticket_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("ticket '{ticket_id}' not found"),
        );
    };
    ticket.latest_report = Some(TicketReport {
        state: report_state.to_string(),
        note: payload.note.trim().to_string(),
        who: payload.who.trim().to_string(),
        at_ms: now_ms(),
    });
    match report_state {
        "blocked" => ticket.status = "blocked".to_string(),
        "failed" => ticket.status = "failed".to_string(),
        "waiting" => ticket.status = "waiting".to_string(),
        "ready" => ticket.status = "awaiting_review".to_string(),
        _ => {}
    }
    ticket.updated_at = now_secs();
    let out = ticket.clone();

    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    publish_dispatch_changed(state, "ticket_reported");
    ok_env(json!({ "ticket": out }))
}

fn handle_ticket_subscribe(
    ticket_id: &str,
    body: &[u8],
    state: &GatewayState,
) -> (StatusCode, Value) {
    let payload: SubscribePayload = match parse_json(body, "ticket subscribe") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let topic = payload.topic.trim();
    if topic.is_empty() {
        return bad_request("topic must not be empty");
    }

    let mut file: TicketsFile = load_json_or_default(&tickets_path(state));
    let Some(ticket) = file.tickets.iter_mut().find(|t| t.id == ticket_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("ticket '{ticket_id}' not found"),
        );
    };
    if !ticket.subscriptions.iter().any(|s| s == topic) {
        ticket.subscriptions.push(topic.to_string());
    }
    ticket.updated_at = now_secs();
    let out = ticket.clone();

    if let Err(err) = save_json_atomic(&tickets_path(state), &file) {
        return internal_error(err);
    }
    ok_env(json!({ "ticket": out }))
}

fn handle_create_lesson(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let payload: CreateLessonPayload = match parse_json(body, "lesson create") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    if payload.rule.trim().is_empty() && payload.question.trim().is_empty() {
        return bad_request("rule or question must not be empty");
    }
    let now = now_secs();
    let lesson = DispatchLesson {
        id: new_id("lsn"),
        status: "proposed".to_string(),
        scope: payload.scope.trim().to_string(),
        rule: payload.rule.trim().to_string(),
        question: payload.question.trim().to_string(),
        user_words: payload.user_words.trim().to_string(),
        evidence: payload.evidence.trim().to_string(),
        created_at: now,
        updated_at: now,
    };
    let mut file: LessonsFile = load_json_or_default(&lessons_path(state));
    file.lessons.insert(0, lesson.clone());
    if let Err(err) = save_json_atomic(&lessons_path(state), &file) {
        return internal_error(err);
    }
    publish_dispatch_changed(state, "lesson_created");
    ok_env(json!({ "lesson": lesson }))
}

fn handle_lesson_action(
    lesson_id: &str,
    action: &str,
    state: &GatewayState,
) -> (StatusCode, Value) {
    let target_status = match action {
        "approve" => "approved",
        "reject" => "rejected",
        "revoke" => "revoked",
        _ => return bad_request("unsupported lesson action"),
    };

    let mut file: LessonsFile = load_json_or_default(&lessons_path(state));
    let Some(lesson) = file.lessons.iter_mut().find(|l| l.id == lesson_id) else {
        return err_env(
            StatusCode::NOT_FOUND,
            format!("lesson '{lesson_id}' not found"),
        );
    };
    lesson.status = target_status.to_string();
    lesson.updated_at = now_secs();
    let out = lesson.clone();
    if let Err(err) = save_json_atomic(&lessons_path(state), &file) {
        return internal_error(err);
    }

    // Bump policy version whenever an active rule set changes.
    if action == "approve" || action == "revoke" {
        let mut policy: DispatchPolicy = load_json_or_default(&policy_path(state));
        policy.policy_version = bump_policy_version(&policy.policy_version);
        policy.updated_at = now_secs();
        let _ = save_json_atomic(&policy_path(state), &policy);
    }

    let _ = record_decision(state, lesson_id, action, &out.rule, "user");
    publish_dispatch_changed(state, "lesson_updated");
    ok_env(json!({ "lesson": out }))
}

fn handle_update_policy(body: &[u8], state: &GatewayState) -> (StatusCode, Value) {
    let payload: UpdatePolicyPayload = match parse_json(body, "dispatch policy") {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let mut policy: DispatchPolicy = load_json_or_default(&policy_path(state));
    if let Some(mode) = payload.accept_mode {
        let trimmed = mode.trim();
        if !is_valid_accept_mode(trimmed) {
            return bad_request("accept_mode must be off, observe, or auto");
        }
        policy.accept_mode = trimmed.to_string();
    }
    if let Some(reserve) = payload.reserve_human_slot {
        policy.reserve_human_slot = reserve;
    }
    if let Some(max_w) = payload.max_concurrent_workers {
        policy.max_concurrent_workers = max_w.clamp(1, 16);
    }
    policy.policy_version = bump_policy_version(&policy.policy_version);
    policy.updated_at = now_secs();
    if let Err(err) = save_json_atomic(&policy_path(state), &policy) {
        return internal_error(err);
    }
    publish_dispatch_changed(state, "policy_updated");
    ok_env(json!({ "policy": policy }))
}

fn build_overview(state: &GatewayState) -> Value {
    let policy: DispatchPolicy = load_json_or_default(&policy_path(state));
    let tickets: TicketsFile = load_json_or_default(&tickets_path(state));
    let decisions: DecisionsFile = load_json_or_default(&decisions_path(state));
    let lessons: LessonsFile = load_json_or_default(&lessons_path(state));

    let mut by_status: BTreeMap<String, usize> = BTreeMap::new();
    let mut escalations = 0usize;
    let mut conductor_to_principal = 0usize;
    let mut principal_to_virtuoso = 0usize;
    let mut principal_to_guest = 0usize;
    for t in &tickets.tickets {
        *by_status.entry(t.status.clone()).or_insert(0) += 1;
        match (t.router_role.as_str(), t.worker_role.as_str()) {
            ("conductor", "principal") => conductor_to_principal += 1,
            ("principal", "virtuoso") => principal_to_virtuoso += 1,
            ("principal", "guest") => principal_to_guest += 1,
            _ => {}
        }
        if t.latest_report.is_some() && !matches!(t.status.as_str(), "done" | "revoked") {
            escalations += 1;
        }
    }
    let proposed_lessons = lessons
        .lessons
        .iter()
        .filter(|l| l.status == "proposed")
        .count();
    let approved_lessons = lessons
        .lessons
        .iter()
        .filter(|l| l.status == "approved")
        .count();

    json!({
        "policy": policy,
        "counts": {
            "total_tickets": tickets.tickets.len(),
            "escalations": escalations,
            "decisions": decisions.decisions.len(),
            "proposed_lessons": proposed_lessons,
            "approved_lessons": approved_lessons,
            "by_status": by_status,
            "hierarchy": {
                "conductor_to_principal": conductor_to_principal,
                "principal_to_virtuoso": principal_to_virtuoso,
                "principal_to_guest": principal_to_guest,
            },
        },
        "tickets": tickets.tickets,
        "decisions": decisions.decisions.iter().take(100).cloned().collect::<Vec<_>>(),
        "lessons": lessons.lessons,
    })
}

/// Dispatches all SuperAgent Dispatch & Governance routes:
/// - `GET /api/dispatch/overview`
/// - `GET|PUT /api/dispatch/policy`
/// - `GET|POST /api/tickets`
/// - `GET /api/tickets/escalations`
/// - `GET /api/tickets/{id}`
/// - `POST /api/tickets/{id}/{activate,revoke,decision,report,subscribe}`
/// - `GET /api/decisions`
/// - `GET|POST /api/lessons`
/// - `POST /api/lessons/{id}/{approve,reject,revoke}`
pub fn dispatch_governance_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    // Overview & policy
    if method == Method::GET && path == "/api/dispatch/overview" {
        return Some(ok_env(build_overview(state)));
    }
    if path == "/api/dispatch/policy" {
        if method == Method::GET {
            let policy: DispatchPolicy = load_json_or_default(&policy_path(state));
            return Some(ok_env(json!({ "policy": policy })));
        }
        if method == Method::PUT || method == Method::POST {
            return Some(handle_update_policy(body, state));
        }
    }

    // Decisions ledger
    if method == Method::GET && path == "/api/decisions" {
        let limit = parse_limit(query_map, 200);
        let file: DecisionsFile = load_json_or_default(&decisions_path(state));
        let slice: Vec<HumanDecision> = file.decisions.into_iter().take(limit).collect();
        return Some(ok_env(json!({ "decisions": slice })));
    }

    // Lessons (authorization rules)
    if path == "/api/lessons" {
        if method == Method::GET {
            let status_filter = query_map
                .get("status")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let limit = parse_limit(query_map, 50);
            let file: LessonsFile = load_json_or_default(&lessons_path(state));
            let lessons: Vec<DispatchLesson> = file
                .lessons
                .into_iter()
                .filter(|l| status_filter.map_or(true, |sf| l.status == sf))
                .take(limit)
                .collect();
            return Some(ok_env(json!({ "lessons": lessons })));
        }
        if method == Method::POST {
            return Some(handle_create_lesson(body, state));
        }
    }
    if method == Method::POST {
        if let Some(rest) = path.strip_prefix("/api/lessons/") {
            if let Some((raw_id, action)) = rest.split_once('/') {
                let id = crate::routes::percent_decode_segment(raw_id);
                if matches!(action, "approve" | "reject" | "revoke") {
                    return Some(handle_lesson_action(&id, action, state));
                }
            }
        }
    }

    // Tickets
    if path == "/api/tickets" {
        if method == Method::GET {
            let status_filter = query_map
                .get("status")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let leg_filter = query_map
                .get("leg")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let router_filter = query_map
                .get("router_role")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let worker_filter = query_map
                .get("worker_role")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let agent_filter = query_map
                .get("agent_id")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let limit = parse_limit(query_map, 50);
            let file: TicketsFile = load_json_or_default(&tickets_path(state));
            let tickets: Vec<DispatchTicket> = file
                .tickets
                .into_iter()
                .filter(|t| status_filter.map_or(true, |sf| t.status == sf))
                .filter(|t| leg_filter.map_or(true, |lf| t.leg == lf))
                .filter(|t| router_filter.map_or(true, |rf| t.router_role == rf))
                .filter(|t| worker_filter.map_or(true, |wf| t.worker_role == wf))
                .filter(|t| agent_filter.map_or(true, |af| t.parent_agent == af))
                .take(limit)
                .collect();
            return Some(ok_env(json!({ "tickets": tickets })));
        }
        if method == Method::POST {
            return Some(handle_create_ticket(body, state));
        }
    }

    if method == Method::GET && path == "/api/tickets/escalations" {
        let limit = parse_limit(query_map, 50);
        let file: TicketsFile = load_json_or_default(&tickets_path(state));
        let escalations: Vec<Value> = file
            .tickets
            .into_iter()
            .filter_map(|t| {
                let rep = t.latest_report?;
                if matches!(t.status.as_str(), "done" | "revoked") {
                    return None;
                }
                Some(json!({
                    "id": t.id,
                    "goal": t.goal,
                    "leg": t.leg,
                    "router_role": t.router_role,
                    "worker_role": t.worker_role,
                    "worker_id": t.worker_id,
                    "status": t.status,
                    "state": rep.state,
                    "one_line": if rep.note.is_empty() { t.goal.clone() } else { rep.note.clone() },
                    "note": rep.note,
                    "who": rep.who,
                    "at_ms": rep.at_ms,
                }))
            })
            .take(limit)
            .collect();
        return Some(ok_env(json!({ "tickets": escalations })));
    }

    let rest = path.strip_prefix("/api/tickets/")?;
    if method == Method::GET && !rest.contains('/') {
        let id = crate::routes::percent_decode_segment(rest);
        let file: TicketsFile = load_json_or_default(&tickets_path(state));
        return Some(match file.tickets.into_iter().find(|t| t.id == id) {
            Some(ticket) => ok_env(json!({ "ticket": ticket })),
            None => err_env(StatusCode::NOT_FOUND, format!("ticket '{id}' not found")),
        });
    }

    if method == Method::POST {
        if let Some((raw_id, action)) = rest.split_once('/') {
            let id = crate::routes::percent_decode_segment(raw_id);
            return match action {
                "decision" => Some(handle_ticket_decision(&id, body, state)),
                "activate" => Some(handle_ticket_activate(&id, state)),
                "revoke" => Some(handle_ticket_revoke(&id, body, state)),
                "report" => Some(handle_ticket_report(&id, body, state)),
                "subscribe" => Some(handle_ticket_subscribe(&id, body, state)),
                _ => None,
            };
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

    fn test_state(tag: &str) -> (GatewayState, PathBuf) {
        let tmp =
            std::env::temp_dir().join(format!("plobi-dispatch-test-{tag}-{}", std::process::id()));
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
    fn full_superagent_ticket_decision_lesson_and_policy_lifecycle() {
        let (state, tmp) = test_state("lifecycle");
        let q = BTreeMap::new();

        // 1. Default policy is observe mode.
        let (st, pol) =
            dispatch_governance_route(&Method::GET, "/api/dispatch/policy", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pol["data"]["policy"]["accept_mode"], "observe");

        // 2. Inferred trigger creates an observed ticket.
        let create_body = serde_json::to_vec(&json!({
            "goal": "Investigate failing CI test",
            "triggered_by": "github",
            "parent_agent": "plobi-agent",
            "scope": { "allowed_capabilities": ["read", "test"] }
        }))
        .unwrap();
        let (st, created) =
            dispatch_governance_route(&Method::POST, "/api/tickets", &q, &create_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        let ticket_id = created["data"]["ticket"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(created["data"]["ticket"]["status"], "observed");

        // 3. Report escalation surfaces in /api/tickets/escalations.
        let rep_body = serde_json::to_vec(&json!({
            "state": "blocked",
            "note": "Need permission to touch config",
            "who": "worker-1"
        }))
        .unwrap();
        let (st, _) = dispatch_governance_route(
            &Method::POST,
            &format!("/api/tickets/{ticket_id}/report"),
            &q,
            &rep_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, esc) =
            dispatch_governance_route(&Method::GET, "/api/tickets/escalations", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(esc["data"]["tickets"].as_array().unwrap().len(), 1);
        assert_eq!(esc["data"]["tickets"][0]["state"], "blocked");

        // 4. Subscribe fast-path topic.
        let sub_body = serde_json::to_vec(&json!({ "topic": "github:pr/42" })).unwrap();
        let (st, sub) = dispatch_governance_route(
            &Method::POST,
            &format!("/api/tickets/{ticket_id}/subscribe"),
            &q,
            &sub_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sub["data"]["ticket"]["subscriptions"][0], "github:pr/42");

        // 5. Human accept decision activates ticket and appends decision ledger.
        let dec_body =
            serde_json::to_vec(&json!({ "kind": "accept", "comment": "Go ahead" })).unwrap();
        let (st, dec) = dispatch_governance_route(
            &Method::POST,
            &format!("/api/tickets/{ticket_id}/decision"),
            &q,
            &dec_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(dec["data"]["ticket"]["status"], "active");

        let (st, decs) =
            dispatch_governance_route(&Method::GET, "/api/decisions", &q, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(decs["data"]["decisions"].as_array().unwrap().len(), 1);

        // 6. Propose and approve a lesson; policy_version bumps.
        let lsn_body = serde_json::to_vec(&json!({
            "scope": "github:ci",
            "rule": "Auto-accept failing unit test triage"
        }))
        .unwrap();
        let (st, lsn) =
            dispatch_governance_route(&Method::POST, "/api/lessons", &q, &lsn_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        let lesson_id = lsn["data"]["lesson"]["id"].as_str().unwrap().to_string();

        let (st, appr) = dispatch_governance_route(
            &Method::POST,
            &format!("/api/lessons/{lesson_id}/approve"),
            &q,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(appr["data"]["lesson"]["status"], "approved");

        let (st, pol2) =
            dispatch_governance_route(&Method::GET, "/api/dispatch/policy", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pol2["data"]["policy"]["policy_version"], "v2");

        // 7. Auto mode with approved lesson queues inferred triggers automatically.
        let pol_body = serde_json::to_vec(&json!({ "accept_mode": "auto" })).unwrap();
        let (st, _) =
            dispatch_governance_route(&Method::PUT, "/api/dispatch/policy", &q, &pol_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, auto_tkt) =
            dispatch_governance_route(&Method::POST, "/api/tickets", &q, &create_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(auto_tkt["data"]["ticket"]["status"], "queued");
        assert_eq!(auto_tkt["data"]["ticket"]["router_role"], "conductor");
        assert_eq!(auto_tkt["data"]["ticket"]["worker_role"], "principal");

        // 8. Principal -> Virtuoso / Guest nested layer & query filtering.
        let nested_virtuoso = serde_json::to_vec(&json!({
            "goal": "Render chart asset",
            "explicit": true,
            "worker_role": "virtuoso",
            "worker_id": "file-virtuoso",
            "parent_agent": "project-principal"
        }))
        .unwrap();
        let (st, nv) =
            dispatch_governance_route(&Method::POST, "/api/tickets", &q, &nested_virtuoso, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(nv["data"]["ticket"]["router_role"], "principal");
        assert_eq!(nv["data"]["ticket"]["worker_role"], "virtuoso");
        assert_eq!(nv["data"]["ticket"]["worker_id"], "file-virtuoso");

        let nested_guest = serde_json::to_vec(&json!({
            "goal": "Delegate patch to Codex guest",
            "explicit": true,
            "router_role": "principal",
            "worker_role": "guest",
            "worker_id": "codex"
        }))
        .unwrap();
        let (st, ng) =
            dispatch_governance_route(&Method::POST, "/api/tickets", &q, &nested_guest, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ng["data"]["ticket"]["router_role"], "principal");
        assert_eq!(ng["data"]["ticket"]["worker_role"], "guest");

        let mut pq = BTreeMap::new();
        pq.insert("router_role".to_string(), "principal".to_string());
        pq.insert("worker_role".to_string(), "guest".to_string());
        let (st, filtered) =
            dispatch_governance_route(&Method::GET, "/api/tickets", &pq, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(filtered["data"]["tickets"].as_array().unwrap().len(), 1);

        let (st, ov) =
            dispatch_governance_route(&Method::GET, "/api/dispatch/overview", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            ov["data"]["counts"]["hierarchy"]["conductor_to_principal"],
            2
        );
        assert_eq!(
            ov["data"]["counts"]["hierarchy"]["principal_to_virtuoso"],
            1
        );
        assert_eq!(ov["data"]["counts"]["hierarchy"]["principal_to_guest"], 1);

        let _ = fs::remove_dir_all(&tmp);
    }
}
