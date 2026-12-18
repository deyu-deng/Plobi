pub mod acp_routes;
pub mod agent_routes;
pub mod agenda_routes;
pub mod compat_routes;
pub mod cron_routes;
pub mod env_routes;
pub mod feature_routes;
pub mod hub;
pub mod hub_routes;
pub mod learning_routes;
pub mod model_routes;
pub mod ops_routes;
pub mod plugin_routes;
pub mod routes;
pub mod scheduler;
pub mod session_routes;
pub mod settings_routes;
pub mod skills_routes;
pub mod system_routes;
pub mod stream;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
pub use hub::{BroadcastEnvelope, EventHub};
use plobi_runtime::{RuntimeEvent, TurnConfig};
pub use routes::{dispatch_route, percent_decode_segment, GatewayState};
pub use scheduler::spawn_cron_runner;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
pub use stream::{format_raw_sse, format_sse_event, GatewayBody, SSE_CHANNEL_CAPACITY};
use stream::sse_response;
use thiserror::Error;
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

const MAX_REQUEST_BODY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum GatewayError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

pub type GatewayResult<T> = Result<T, GatewayError>;

#[derive(Deserialize)]
struct ChatPayload {
    /// Optional explicit ledger ID; omitted in the canonical one-Agent-one-thread model.
    session_id: Option<String>,
    #[serde(default = "default_agent_id")]
    agent_id: String,
    message: String,
    #[serde(default)]
    model: String,
    provider_id: Option<String>,
    system_prompt: Option<String>,
    workspace_root: Option<String>,
    max_iterations: Option<usize>,
    compact_budget_tokens: Option<usize>,
}

fn default_agent_id() -> String {
    "default".to_string()
}

impl ChatPayload {
    fn into_turn_config(self, state: &GatewayState) -> Result<(TurnConfig, String), String> {
        let model_opt = (!self.model.trim().is_empty()).then_some(self.model.as_str());
        let cwd_opt = self.workspace_root.as_deref();
        let session_id = match self.session_id.filter(|s| !s.trim().is_empty()) {
            Some(id) => id,
            None => state
                .db
                .ensure_agent_thread(&self.agent_id, "desktop", model_opt, cwd_opt)
                .map_err(|e| e.to_string())?
                .id,
        };
        let cfg = TurnConfig {
            session_id,
            agent_id: self.agent_id,
            provider_id: self.provider_id,
            model: self.model,
            system_prompt: self.system_prompt,
            workspace_root: self
                .workspace_root
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(".")),
            max_iterations: self.max_iterations.unwrap_or(12),
            max_tokens: None,
            compact_budget_tokens: self.compact_budget_tokens,
            compact_keep_recent: 12,
        };
        Ok((cfg, self.message))
    }
}

/// Starts the Rust HTTP gateway server on `addr` and returns the bound socket address
/// plus a join handle for the accept loop.
pub async fn spawn_gateway(
    addr: SocketAddr,
    state: Arc<GatewayState>,
) -> GatewayResult<(SocketAddr, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind(addr).await?;
    let local_addr = listener.local_addr()?;

    let handle = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let io = TokioIo::new(stream);
            let st = state.clone();
            tokio::spawn(async move {
                let svc = service_fn(move |req| {
                    let st = st.clone();
                    async move { Ok::<_, hyper::Error>(handle_request(req, st).await) }
                });
                let _ = http1::Builder::new().serve_connection(io, svc).await;
            });
        }
    });

    Ok((local_addr, handle))
}

fn json_response(status: StatusCode, body: Value) -> Response<GatewayBody> {
    let bytes = if status == StatusCode::NO_CONTENT {
        Vec::new()
    } else {
        serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec())
    };
    Response::builder()
        .status(status)
        .header("content-type", "application/json; charset=utf-8")
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-allow-methods",
            "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        )
        .header("access-control-allow-headers", "content-type, authorization, x-plobi-session-token")
        .body(GatewayBody::Full(Full::new(Bytes::from(bytes))))
        .unwrap()
}

fn json_error(status: StatusCode, message: impl Into<String>) -> Response<GatewayBody> {
    json_response(status, json!({ "error": message.into() }))
}

async fn handle_request(
    req: Request<Incoming>,
    state: Arc<GatewayState>,
) -> Response<GatewayBody> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query_map: BTreeMap<String, String> = req
        .uri()
        .query()
        .map(|q| {
            url::form_urlencoded::parse(q.as_bytes())
                .into_owned()
                .collect()
        })
        .unwrap_or_default();

    let body = match Limited::new(req.into_body(), MAX_REQUEST_BODY_BYTES)
        .collect()
        .await
    {
        Ok(c) => c.to_bytes(),
        Err(_) => {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "request body exceeds 8 MiB limit",
            )
        }
    };

    if method == Method::GET && path == "/api/events" {
        return handle_events_stream(&state, query_map.get("session_id").cloned());
    }
    if method == Method::POST && path == "/api/chat" {
        return handle_chat(&body, &state).await;
    }
    if method == Method::POST && path == "/api/chat/stream" {
        return handle_chat_stream(&body, &state);
    }
    if method == Method::POST {
        if let Some(name) = settings_routes::extract_mcp_test_server(&path) {
            return handle_mcp_test(&name, &state).await;
        }
        if let Some(agent_id) = acp_routes::extract_acp_test_id(&path) {
            return handle_acp_test(&agent_id, &state).await;
        }
    }

    let (status, payload) = dispatch_route(&method, &path, &query_map, &body, &state);
    json_response(status, payload)
}

async fn handle_acp_test(agent_id: &str, state: &GatewayState) -> Response<GatewayBody> {
    let entry = {
        let Ok(guard) = state.acp.lock() else {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "acp lock poisoned");
        };
        guard.get(agent_id).ok().cloned()
    };
    let Some(entry) = entry else {
        return json_error(
            StatusCode::NOT_FOUND,
            format!("acp agent '{agent_id}' not found"),
        );
    };
    match plobi_acp::probe_acp_agent(&entry).await {
        Ok(info) => json_response(
            StatusCode::OK,
            json!({ "ok": true, "agent_id": agent_id, "server_info": info }),
        ),
        Err(err) => json_response(
            StatusCode::OK,
            json!({ "ok": false, "agent_id": agent_id, "error": err.to_string() }),
        ),
    }
}

async fn handle_mcp_test(server_name: &str, state: &GatewayState) -> Response<GatewayBody> {
    let Some(cfg) = state.mcp.get_server(server_name) else {
        return json_error(
            StatusCode::NOT_FOUND,
            format!("mcp server '{server_name}' not found"),
        );
    };
    match state.mcp.probe_server(&cfg).await {
        Ok(specs) => {
            let tools: Vec<Value> = specs
                .into_iter()
                .map(|s| json!({ "name": s.name, "description": s.description }))
                .collect();
            json_response(StatusCode::OK, json!({ "ok": true, "tools": tools }))
        }
        Err(err) => json_response(
            StatusCode::OK,
            json!({ "ok": false, "error": err.to_string(), "tools": [] }),
        ),
    }
}

fn handle_events_stream(
    state: &GatewayState,
    session_filter: Option<String>,
) -> Response<GatewayBody> {
    let mut rx_hub = state.hub.subscribe();
    let (tx, rx) = mpsc::channel::<Bytes>(SSE_CHANNEL_CAPACITY);

    tokio::spawn(async move {
        let _ = tx.send(Bytes::from(": connected\n\n")).await;
        loop {
            match rx_hub.recv().await {
                Ok(env) => {
                    if let Some(ref only) = session_filter {
                        if &env.session_id != only {
                            continue;
                        }
                    }
                    let data = serde_json::to_string(&env).unwrap_or_else(|_| "{}".to_string());
                    if tx.send(format_raw_sse("session_event", &data)).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Lagged(skipped)) => {
                    let msg = format!(r#"{{"skipped":{skipped}}}"#);
                    if tx.send(format_raw_sse("lagged", &msg)).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Closed) => break,
            }
        }
    });

    sse_response(rx)
}

async fn handle_chat(body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let Some(ref runtime) = state.runtime else {
        return json_response(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "no LLM runtime configured on gateway" }),
        );
    };
    let Ok(payload) = serde_json::from_slice::<ChatPayload>(body) else {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid chat json" }),
        );
    };

    let (cfg, user_message) = match payload.into_turn_config(state) {
        Ok(pair) => pair,
        Err(err) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": err }),
            )
        }
    };
    match runtime.run_turn(&cfg, &user_message).await {
        Ok(outcome) => json_response(StatusCode::OK, json!(outcome)),
        Err(err) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": err.to_string() }),
        ),
    }
}

fn handle_chat_stream(body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let Some(runtime) = state.runtime.clone() else {
        return json_response(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "no LLM runtime configured on gateway" }),
        );
    };
    let Ok(payload) = serde_json::from_slice::<ChatPayload>(body) else {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid chat json" }),
        );
    };

    let (cfg, user_message) = match payload.into_turn_config(state) {
        Ok(pair) => pair,
        Err(err) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": err }),
            )
        }
    };
    let session_id = cfg.session_id.clone();
    let hub = state.hub.clone();
    let (tx, rx) = mpsc::channel::<Bytes>(SSE_CHANNEL_CAPACITY);

    tokio::spawn(async move {
        let tx_ev = tx.clone();
        let hub_ev = hub.clone();
        let sid_ev = session_id.clone();
        let res = runtime
            .run_turn_stream(&cfg, &user_message, &move |ev| {
                hub_ev.publish(sid_ev.clone(), ev.clone());
                let _ = tx_ev.try_send(format_sse_event(&ev));
            })
            .await;
        if let Err(err) = res {
            let ev = RuntimeEvent::Error {
                message: err.to_string(),
            };
            hub.publish(session_id, ev.clone());
            let _ = tx.send(format_sse_event(&ev)).await;
        }
    });

    sse_response(rx)
}

#[cfg(test)]
mod tests;
