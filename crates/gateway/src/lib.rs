pub mod acp_routes;
pub mod agenda_routes;
pub mod agent_routes;
pub mod app_control;
pub mod coedit_routes;
pub mod compat_routes;
pub mod cron_routes;
pub mod dispatch_routes;
pub mod dossier_routes;
pub mod env_routes;
pub mod feature_routes;
pub(crate) mod http_util;
pub mod hub;
pub mod hub_routes;
pub mod interactions;
pub mod learning_routes;
pub mod model_routes;
pub mod notes_routes;
pub mod offload_resume;
pub mod ops_routes;
pub mod plugin_data_routes;
pub mod plugin_routes;
pub mod plugin_service_routes;
pub mod projection_routes;
pub mod routes;
pub mod scheduler;
pub mod session_routes;
pub mod settings_routes;
pub mod skills_routes;
pub mod sources_routes;
pub mod stream;
pub mod system_routes;
pub mod virtuoso_routes;

use plobi_tools::ToolFilter;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
pub use hub::{BroadcastEnvelope, EventHub};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
pub use interactions::make_runtime_interaction_handler;
use plobi_providers::TokenUsage;
use plobi_runtime::{ApprovalMode, RuntimeError, RuntimeEvent, TurnConfig, TurnOutcome};
pub use routes::{dispatch_route, percent_decode_segment, ActiveTurnHandle, GatewayState};
pub use scheduler::spawn_cron_runner;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use stream::sse_response;
pub use stream::{format_raw_sse, format_sse_event, GatewayBody, SSE_CHANNEL_CAPACITY};
use thiserror::Error;
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{mpsc, watch};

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
    #[serde(default, alias = "text")]
    message: String,
    #[serde(default)]
    model: String,
    provider_id: Option<String>,
    system_prompt: Option<String>,
    #[serde(alias = "cwd")]
    workspace_root: Option<String>,
    approval_mode: Option<String>,
    max_iterations: Option<usize>,
    compact_budget_tokens: Option<usize>,
    #[serde(default)]
    interrupt: bool,
}

#[derive(Deserialize)]
struct InterruptPayload {
    session_id: String,
}

#[derive(Deserialize)]
struct SteerPayload {
    session_id: String,
    #[serde(alias = "message")]
    text: String,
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
            None => {
                state
                    .db
                    .ensure_agent_thread(&self.agent_id, "desktop", model_opt, cwd_opt)
                    .map_err(|e| e.to_string())?
                    .id
            }
        };
        let cfg = build_turn_config(
            state,
            session_id,
            self.agent_id,
            self.provider_id,
            self.model,
            self.system_prompt,
            self.workspace_root,
            self.approval_mode,
            self.max_iterations,
            self.compact_budget_tokens,
        );
        Ok((cfg, self.message))
    }
}

/// Builds a complete `TurnConfig` from `config.yaml`, the agent roster, and plugin
/// contexts. Shared by live chat turns and background cron turns so scheduled jobs
/// run with the exact same home, model, tool filters, and plugin context as chat.
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_turn_config(
    state: &GatewayState,
    session_id: String,
    agent_id: String,
    provider_id: Option<String>,
    model: String,
    system_prompt: Option<String>,
    workspace_root: Option<String>,
    approval_mode: Option<String>,
    max_iterations: Option<usize>,
    compact_budget_tokens: Option<usize>,
) -> TurnConfig {
    let home = settings_routes::plobi_home_for_state(state);
    let structured_cfg = settings_routes::load_structured_config(state);
    let roster_agent = plobi_runtime::find_roster_agent(&home, &agent_id);

    let configured_approval = approval_mode
        .as_deref()
        .or_else(|| {
            roster_agent
                .as_ref()
                .and_then(|a| a.approval_mode.as_deref())
        })
        .or_else(|| {
            structured_cfg
                .get("approvals")
                .and_then(|a| a.get("agents"))
                .and_then(|m| m.get(&agent_id))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            structured_cfg
                .get("approvals")
                .and_then(|a| a.get("mode"))
                .and_then(Value::as_str)
        });
    let approval_mode = configured_approval
        .map(ApprovalMode::from_str_lossy)
        .unwrap_or(ApprovalMode::Smart);

    let mut disabled_skills = skills_routes::disabled_skills_from_config(&structured_cfg);
    let mut disabled_toolsets = feature_routes::read_disabled_toolsets(&structured_cfg);
    if let Some(ref ra) = roster_agent {
        for s in &ra.disabled_skills {
            disabled_skills.insert(s.clone());
        }
        for ts in &ra.disabled_toolsets {
            disabled_toolsets.insert(ts.clone());
        }
        for mcp in &ra.disabled_mcp_servers {
            disabled_toolsets.insert(format!("mcp:{mcp}"));
        }
    }
    let tool_filter = (!disabled_toolsets.is_empty()).then(|| ToolFilter {
        disabled_toolsets,
        ..Default::default()
    });

    let effective_provider = provider_id
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            roster_agent
                .as_ref()
                .and_then(|a| a.provider.clone())
                .filter(|s| !s.trim().is_empty())
        })
        .or_else(|| {
            structured_cfg
                .get("provider")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
        });
    let effective_model = if !model.trim().is_empty() {
        model
    } else {
        roster_agent
            .as_ref()
            .and_then(|a| a.model.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                structured_cfg
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or(model)
    };

    let aux_cfg = structured_cfg
        .get("auxiliary")
        .and_then(|a| a.get("smart_approve"));
    let auxiliary_provider_id = aux_cfg
        .and_then(|s| s.get("provider"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let auxiliary_model = aux_cfg
        .and_then(|s| s.get("model"))
        .and_then(Value::as_str)
        .map(ToString::to_string);

    let workspace_root = workspace_root.map(PathBuf::from).unwrap_or_else(|| {
        roster_agent
            .as_ref()
            .and_then(|a| a.project_paths.first())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
    });
    let plugin_contexts = collect_plugin_contexts(&home, &workspace_root, &structured_cfg);

    let configured_max_iterations = structured_cfg
        .get("agent")
        .and_then(|a| a.get("max_turns"))
        .and_then(Value::as_u64)
        .map(|v| (v as usize).clamp(1, 200));
    TurnConfig {
        session_id,
        agent_id,
        provider_id: effective_provider,
        model: effective_model,
        system_prompt,
        workspace_root,
        plobi_home: Some(home),
        approval_mode,
        auxiliary_provider_id,
        auxiliary_model,
        disabled_skills,
        tool_filter,
        plugin_contexts,
        spawn_depth: 0,
        max_iterations: max_iterations.or(configured_max_iterations).unwrap_or(30),
        max_tokens: None,
        compact_budget_tokens,
        compact_keep_recent: 12,
    }
}

/// Collects declarative `context` entries from enabled plugins in the same
/// converged root order used by the rest of the gateway.
pub(crate) fn collect_plugin_contexts(
    home: &std::path::Path,
    workspace_root: &std::path::Path,
    structured_cfg: &Value,
) -> Vec<plobi_runtime::PluginContextEntry> {
    let disabled: std::collections::BTreeSet<String> = structured_cfg
        .get("plugins")
        .and_then(|p| p.get("disabled"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    let repo_plugins = plobi_plugin::resolve_dev_plugins_dir(
        &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
    );
    let roots = plobi_plugin::plugin_roots(false, None, Some(home), repo_plugins.as_deref());
    let mut out = Vec::new();
    for plugin in plobi_plugin::discover_plugins(&roots) {
        if disabled.contains(&plugin.manifest.name) || disabled.contains(&plugin.dir_name) {
            continue;
        }
        for decl in plugin.manifest.context {
            let cap = decl.max_chars.unwrap_or(8_192);
            let mut parts: Vec<String> = Vec::new();
            let inline = decl.content.trim();
            if !inline.is_empty() {
                parts.push(inline.to_string());
            }
            for raw_path in &decl.files {
                let expanded = raw_path
                    .replace("${PLOBI_HOME}", &home.to_string_lossy())
                    .replace("${WORKSPACE}", &workspace_root.to_string_lossy());
                let resolved = if std::path::Path::new(&expanded).is_absolute() {
                    PathBuf::from(expanded)
                } else {
                    if expanded.contains("..") {
                        continue;
                    }
                    plugin.dir_path.join(expanded)
                };
                if let Ok(text) = std::fs::read_to_string(&resolved) {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        parts.push(trimmed.to_string());
                    }
                }
            }
            if parts.is_empty() {
                continue;
            }
            let joined = parts.join("\n\n");
            let content = if joined.chars().count() > cap {
                let truncated: String = joined.chars().take(cap).collect();
                format!("{truncated}\n...[truncated]")
            } else {
                joined
            };
            out.push(plobi_runtime::PluginContextEntry {
                plugin: plugin.manifest.name.clone(),
                id: decl.id,
                tier: decl.tier,
                scope: decl.scope,
                order: decl.order,
                content,
            });
        }
    }
    out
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
        .header(
            "access-control-allow-headers",
            "content-type, authorization, x-plobi-session-token",
        )
        .body(GatewayBody::Full(Full::new(Bytes::from(bytes))))
        .unwrap()
}

fn json_error(status: StatusCode, message: impl Into<String>) -> Response<GatewayBody> {
    json_response(status, json!({ "error": message.into() }))
}

async fn handle_request(req: Request<Incoming>, state: Arc<GatewayState>) -> Response<GatewayBody> {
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
    let range_header = req
        .headers()
        .get(hyper::header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);

    let content_type_header = req
        .headers()
        .get(hyper::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let raw_query = req.uri().query().map(ToString::to_string);
    let body_limit = if plugin_service_routes::is_plugin_service_route(&path) {
        32 * 1024 * 1024
    } else {
        MAX_REQUEST_BODY_BYTES
    };
    let body = match Limited::new(req.into_body(), body_limit).collect().await {
        Ok(c) => c.to_bytes(),
        Err(_) => {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "request body exceeds size limit",
            )
        }
    };

    if plugin_service_routes::is_plugin_service_route(&path) {
        return plugin_service_routes::handle_plugin_service_route(
            &method,
            &path,
            raw_query.as_deref(),
            range_header.as_deref(),
            content_type_header.as_deref(),
            &body,
            &state,
        )
        .await;
    }

    if method == Method::GET && path == "/api/events" {
        return handle_events_stream(&state, query_map.get("session_id").cloned());
    }
    if method == Method::POST && path == "/api/chat" {
        return handle_chat(&body, &state).await;
    }
    if method == Method::POST && path == "/api/chat/submit" {
        return handle_chat_submit(&body, &state);
    }
    if method == Method::POST && path == "/api/chat/stream" {
        return handle_chat_stream(&body, &state);
    }
    if method == Method::POST && path == "/api/chat/interrupt" {
        return handle_chat_interrupt(&body, &state);
    }
    if method == Method::POST && path == "/api/chat/steer" {
        return handle_chat_steer(&body, &state);
    }
    if method == Method::POST {
        if let Some(session_id) = extract_session_interrupt_id(&path) {
            return interrupt_session(&session_id, &state);
        }
        if let Some(session_id) = extract_session_steer_id(&path) {
            return handle_session_steer_body(&session_id, &body, &state);
        }
        if let Some(name) = settings_routes::extract_mcp_test_server(&path) {
            return handle_mcp_test(&name, &state).await;
        }
        if let Some(agent_id) = acp_routes::extract_acp_test_id(&path) {
            return handle_acp_test(&agent_id, &state).await;
        }
        if let Some((agent_id, vendor, session_id)) =
            offload_resume::extract_external_send_parts(&path)
        {
            let (status, payload) = offload_resume::handle_external_session_send(
                &agent_id,
                &vendor,
                &session_id,
                &body,
                &state,
            )
            .await;
            return json_response(status, payload);
        }
        if path == "/api/env/probe" {
            let (status, payload) = hub_routes::handle_env_probe(&body, &state).await;
            return json_response(status, payload);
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
                    let is_global_app_event = matches!(
                        &env.event,
                        RuntimeEvent::SessionInfo { payload }
                            if payload.get("event").and_then(Value::as_str)
                                == Some("app_state_changed")
                    );
                    if !is_global_app_event {
                        if let Some(ref only) = session_filter {
                            if &env.session_id != only {
                                continue;
                            }
                        }
                    }
                    let data = serde_json::to_string(&env).unwrap_or_else(|_| "{}".to_string());
                    if tx
                        .send(format_raw_sse("session_event", &data))
                        .await
                        .is_err()
                    {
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

struct ActiveTurnGuard {
    session_id: String,
    turn_id: u64,
    state: Arc<GatewayState>,
}

impl Drop for ActiveTurnGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.active_turns.lock() {
            let matches = guard
                .get(&self.session_id)
                .is_some_and(|h| h.turn_id == self.turn_id);
            if matches {
                guard.remove(&self.session_id);
            }
        }
        self.state.interactions.cancel_session(&self.session_id);
    }
}

fn extract_session_interrupt_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/sessions/")?;
    let raw = rest.strip_suffix("/interrupt")?.trim_end_matches('/');
    if raw.is_empty() || raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(raw))
}

fn extract_session_steer_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/sessions/")?;
    let raw = rest.strip_suffix("/steer")?.trim_end_matches('/');
    if raw.is_empty() || raw.contains('/') {
        return None;
    }
    Some(percent_decode_segment(raw))
}

fn prepare_chat_turn(
    body: &[u8],
    state: &GatewayState,
) -> Result<(Arc<plobi_runtime::AgentRuntime>, TurnConfig, String, bool), Response<GatewayBody>> {
    let Some(runtime) = state.runtime.clone() else {
        return Err(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "no LLM runtime configured on gateway",
        ));
    };
    if state.list_provider_ids().is_empty() {
        return Err(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "No LLM provider configured. Add an API key in Settings -> Providers.",
        ));
    }
    let Ok(payload) = serde_json::from_slice::<ChatPayload>(body) else {
        return Err(json_error(StatusCode::BAD_REQUEST, "invalid chat json"));
    };
    let interrupt = payload.interrupt;
    let (cfg, user_message) = payload
        .into_turn_config(state)
        .map_err(|err| json_error(StatusCode::INTERNAL_SERVER_ERROR, err))?;
    Ok((runtime, cfg, user_message, interrupt))
}

fn register_active_turn(
    state: &Arc<GatewayState>,
    session_id: &str,
) -> (u64, watch::Receiver<bool>, plobi_runtime::SteerQueue) {
    let turn_id = state.next_turn_id.fetch_add(1, Ordering::Relaxed) + 1;
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let steer_queue = plobi_runtime::new_steer_queue();
    let prev = state.active_turns.lock().ok().and_then(|mut guard| {
        guard.insert(
            session_id.to_string(),
            ActiveTurnHandle {
                turn_id,
                cancel_tx,
                steer_queue: steer_queue.clone(),
            },
        )
    });
    if let Some(old) = prev {
        let _ = old.cancel_tx.send(true);
    }
    (turn_id, cancel_rx, steer_queue)
}

fn enqueue_steer(state: &GatewayState, session_id: &str, text: &str) -> Option<usize> {
    let trimmed_sid = session_id.trim();
    let trimmed_text = text.trim();
    if trimmed_sid.is_empty() || trimmed_text.is_empty() {
        return None;
    }
    let pending = state.active_turns.lock().ok().and_then(|guard| {
        let handle = guard.get(trimmed_sid)?;
        let mut q = handle.steer_queue.lock().ok()?;
        q.push_back(trimmed_text.to_string());
        Some(q.len())
    })?;
    state.hub.publish(
        trimmed_sid.to_string(),
        RuntimeEvent::SessionInfo {
            payload: json!({
                "event": "steer_queued",
                "session_id": trimmed_sid,
                "text": trimmed_text,
                "pending": pending,
            }),
        },
    );
    Some(pending)
}

fn spawn_turn_task(
    runtime: Arc<plobi_runtime::AgentRuntime>,
    cfg: TurnConfig,
    user_message: String,
    state: Arc<GatewayState>,
    sse_tx: Option<mpsc::Sender<Bytes>>,
) {
    let session_id = cfg.session_id.clone();
    let (turn_id, cancel_rx, steer_queue) = register_active_turn(&state, &session_id);

    tokio::spawn(async move {
        let _guard = ActiveTurnGuard {
            session_id: session_id.clone(),
            turn_id,
            state: state.clone(),
        };
        let tx_ev = sse_tx.clone();
        let hub_ev = state.hub.clone();
        let sid_ev = session_id.clone();

        let res = runtime
            .run_turn_stream_steerable(&cfg, &user_message, cancel_rx, steer_queue, &move |ev| {
                hub_ev.publish(sid_ev.clone(), ev.clone());
                if let Some(ref tx) = tx_ev {
                    let _ = tx.try_send(format_sse_event(&ev));
                }
            })
            .await;

        match res {
            Ok(_) => {}
            Err(RuntimeError::Cancelled) => {
                let done = RuntimeEvent::TurnDone {
                    outcome: TurnOutcome {
                        session_id: session_id.clone(),
                        final_text: String::new(),
                        iterations: 0,
                        tool_calls_executed: 0,
                        total_usage: TokenUsage::default(),
                    },
                };
                state.hub.publish(session_id, done.clone());
                if let Some(ref tx) = sse_tx {
                    let _ = tx.send(format_sse_event(&done)).await;
                }
            }
            Err(err) => {
                let ev = RuntimeEvent::Error {
                    message: err.to_string(),
                };
                state.hub.publish(session_id, ev.clone());
                if let Some(ref tx) = sse_tx {
                    let _ = tx.send(format_sse_event(&ev)).await;
                }
            }
        }
    });
}

fn interrupt_session(session_id: &str, state: &GatewayState) -> Response<GatewayBody> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "session_id must not be empty");
    }
    let interrupted = state
        .active_turns
        .lock()
        .ok()
        .and_then(|guard| guard.get(trimmed).map(|h| h.cancel_tx.send(true).is_ok()))
        .unwrap_or(false);
    state.interactions.cancel_session(trimmed);
    json_response(
        StatusCode::OK,
        json!({ "ok": true, "interrupted": interrupted, "session_id": trimmed }),
    )
}

fn handle_chat_interrupt(body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let Ok(payload) = serde_json::from_slice::<InterruptPayload>(body) else {
        return json_error(StatusCode::BAD_REQUEST, "invalid interrupt json");
    };
    interrupt_session(&payload.session_id, state)
}

fn steer_session(session_id: &str, text: &str, state: &GatewayState) -> Response<GatewayBody> {
    let trimmed_sid = session_id.trim();
    let trimmed_text = text.trim();
    if trimmed_sid.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "session_id must not be empty");
    }
    if trimmed_text.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "text must not be empty");
    }
    match enqueue_steer(state, trimmed_sid, trimmed_text) {
        Some(pending) => json_response(
            StatusCode::OK,
            json!({
                "ok": true,
                "status": "queued",
                "mode": "steer",
                "session_id": trimmed_sid,
                "pending": pending,
            }),
        ),
        None => json_response(
            StatusCode::OK,
            json!({
                "ok": false,
                "status": "idle",
                "session_id": trimmed_sid,
            }),
        ),
    }
}

fn handle_chat_steer(body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let Ok(payload) = serde_json::from_slice::<SteerPayload>(body) else {
        return json_error(StatusCode::BAD_REQUEST, "invalid steer json");
    };
    steer_session(&payload.session_id, &payload.text, state)
}

fn handle_session_steer_body(
    session_id: &str,
    body: &[u8],
    state: &GatewayState,
) -> Response<GatewayBody> {
    let Ok(value) = serde_json::from_slice::<Value>(body) else {
        return json_error(StatusCode::BAD_REQUEST, "invalid steer json");
    };
    let text = value
        .get("text")
        .or_else(|| value.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("");
    steer_session(session_id, text, state)
}

fn handle_chat_submit(body: &[u8], state: &Arc<GatewayState>) -> Response<GatewayBody> {
    let (runtime, cfg, user_message, interrupt) = match prepare_chat_turn(body, state) {
        Ok(quad) => quad,
        Err(resp) => return resp,
    };
    let session_id = cfg.session_id.clone();
    // When a turn is already active and the caller did not explicitly request an
    // interrupt, steer the message into the smallest safe boundary instead of
    // cancelling the active task.
    if !interrupt {
        if let Some(pending) = enqueue_steer(state, &session_id, &user_message) {
            return json_response(
                StatusCode::ACCEPTED,
                json!({
                    "status": "queued",
                    "mode": "steer",
                    "steered": true,
                    "pending": pending,
                    "session_id": session_id,
                }),
            );
        }
    }
    spawn_turn_task(runtime, cfg, user_message, state.clone(), None);
    json_response(
        StatusCode::ACCEPTED,
        json!({ "status": "accepted", "session_id": session_id }),
    )
}

async fn handle_chat(body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let (runtime, cfg, user_message, _interrupt) = match prepare_chat_turn(body, state) {
        Ok(quad) => quad,
        Err(resp) => return resp,
    };
    match runtime.run_turn(&cfg, &user_message).await {
        Ok(outcome) => json_response(StatusCode::OK, json!(outcome)),
        Err(err) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": err.to_string() }),
        ),
    }
}

fn handle_chat_stream(body: &[u8], state: &Arc<GatewayState>) -> Response<GatewayBody> {
    let (runtime, cfg, user_message, _interrupt) = match prepare_chat_turn(body, state) {
        Ok(quad) => quad,
        Err(resp) => return resp,
    };
    let (tx, rx) = mpsc::channel::<Bytes>(SSE_CHANNEL_CAPACITY);
    spawn_turn_task(runtime, cfg, user_message, state.clone(), Some(tx));
    sse_response(rx)
}

#[cfg(test)]
mod host_cleanliness_tests;
#[cfg(test)]
mod tests;
