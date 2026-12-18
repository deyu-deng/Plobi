use crate::hub::EventHub;
use crate::routes::GatewayState;
use hyper::{Method, StatusCode};
use plobi_runtime::{InteractionHandler, RuntimeEvent};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tokio::sync::oneshot;

struct PendingInteraction {
    request_id: String,
    session_id: String,
    kind: String,
    payload: Value,
    tx: oneshot::Sender<Value>,
}

/// Generic broker for turn-scoped interactive prompts (`approval`, `clarify`, `sudo`, `secret`).
#[derive(Default)]
pub struct InteractionBroker {
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, PendingInteraction>>,
}

impl InteractionBroker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a pending interaction for `(session_id, kind)` and returns `(request_id, rx)`.
    pub fn register(
        &self,
        session_id: impl Into<String>,
        kind: impl Into<String>,
        payload: Value,
    ) -> (String, oneshot::Receiver<Value>) {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let request_id = format!("req_{seq}");
        let (tx, rx) = oneshot::channel();
        let entry = PendingInteraction {
            request_id: request_id.clone(),
            session_id: session_id.into(),
            kind: kind.into(),
            payload,
            tx,
        };
        if let Ok(mut guard) = self.pending.lock() {
            guard.insert(request_id.clone(), entry);
        }
        (request_id, rx)
    }

    /// Lists active interaction requests (optionally filtered by `session_id`).
    pub fn list_pending(&self, session_id: Option<&str>) -> Vec<Value> {
        let Ok(guard) = self.pending.lock() else {
            return Vec::new();
        };
        guard
            .values()
            .filter(|p| session_id.is_none_or(|sid| p.session_id == sid))
            .map(|p| {
                json!({
                    "request_id": p.request_id,
                    "session_id": p.session_id,
                    "kind": p.kind,
                    "payload": p.payload,
                })
            })
            .collect()
    }

    /// Resolves a pending interaction by exact `request_id`, or latest matching `(session_id, kind)`.
    pub fn respond(
        &self,
        session_id: Option<&str>,
        kind: Option<&str>,
        request_id: Option<&str>,
        response: Value,
    ) -> bool {
        let removed = {
            let Ok(mut guard) = self.pending.lock() else {
                return false;
            };
            let key = if let Some(rid) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
                guard.contains_key(rid).then(|| rid.to_string())
            } else {
                guard
                    .values()
                    .filter(|entry| {
                        session_id
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .is_none_or(|sid| entry.session_id == sid)
                            && kind
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .is_none_or(|k| entry.kind == k)
                    })
                    .max_by(|a, b| a.request_id.cmp(&b.request_id))
                    .map(|e| e.request_id.clone())
            };
            key.and_then(|k| guard.remove(&k))
        };

        let Some(entry) = removed else {
            return false;
        };
        entry.tx.send(response).is_ok()
    }

    /// Drops all pending interactions associated with `session_id` (e.g. on interrupt/completion).
    pub fn cancel_session(&self, session_id: &str) -> usize {
        let Ok(mut guard) = self.pending.lock() else {
            return 0;
        };
        let before = guard.len();
        guard.retain(|_, v| v.session_id != session_id);
        before.saturating_sub(guard.len())
    }
}

/// Bridges `AgentRuntime`'s interaction requests (`approval`, `clarify`, etc.) onto
/// `EventHub` SSE streams and resolves them via `InteractionBroker`.
pub fn make_runtime_interaction_handler(
    interactions: std::sync::Arc<InteractionBroker>,
    hub: EventHub,
) -> InteractionHandler {
    std::sync::Arc::new(move |session_id, kind, payload| {
        let broker = interactions.clone();
        let hub = hub.clone();
        Box::pin(async move {
            let (request_id, rx) = broker.register(session_id.clone(), kind.clone(), payload.clone());
            hub.publish(
                session_id,
                RuntimeEvent::InteractionRequest {
                    kind,
                    request_id,
                    payload,
                },
            );
            rx.await.ok()
        })
    })
}

#[derive(Deserialize)]
struct RespondPayload {
    session_id: Option<String>,
    request_id: Option<String>,
    kind: Option<String>,
    response: Option<Value>,
    choice: Option<Value>,
    decision: Option<Value>,
    approved: Option<bool>,
    answer: Option<Value>,
    answers: Option<Value>,
}

impl RespondPayload {
    fn normalized_response(&self) -> Value {
        if let Some(ref resp) = self.response {
            return resp.clone();
        }
        if let Some(ref choice) = self.choice {
            return json!({ "choice": choice });
        }
        if let Some(ref decision) = self.decision {
            return json!({ "decision": decision });
        }
        if let Some(approved) = self.approved {
            return json!({ "approved": approved });
        }
        if let Some(ref answers) = self.answers {
            return json!({ "answers": answers });
        }
        if let Some(ref answer) = self.answer {
            return json!({ "answer": answer });
        }
        json!({})
    }
}

/// Handles `/api/interactions/*`, `/api/approval/respond`, and `/api/clarify/respond`.
pub fn dispatch_interaction_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    let default_kind = match (method, path) {
        (&Method::POST, "/api/interactions/respond") => None,
        (&Method::POST, "/api/approval/respond") => Some("approval"),
        (&Method::POST, "/api/clarify/respond") => Some("clarify"),
        _ => return None,
    };

    let Ok(payload) = serde_json::from_slice::<RespondPayload>(body) else {
        return Some((
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid interaction response json" }),
        ));
    };

    let kind = payload
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(default_kind);
    let resolved = state.interactions.respond(
        payload.session_id.as_deref(),
        kind,
        payload.request_id.as_deref(),
        payload.normalized_response(),
    );
    Some((
        StatusCode::OK,
        json!({ "ok": true, "resolved": resolved }),
    ))
}
