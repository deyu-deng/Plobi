use crate::acp_routes::dispatch_acp_route;
use crate::agent_routes::dispatch_agent_route;
use crate::agenda_routes::dispatch_agenda_route;
use crate::compat_routes::dispatch_compat_route;
use crate::cron_routes::dispatch_cron_route;
use crate::env_routes::dispatch_env_route;
use crate::feature_routes::dispatch_feature_route;
use crate::hub::EventHub;
use crate::hub_routes::dispatch_hub_route;
use crate::learning_routes::dispatch_learning_route;
use crate::model_routes::dispatch_model_route;
use crate::ops_routes::dispatch_ops_route;
use crate::plugin_routes::dispatch_plugin_route;
use crate::session_routes::dispatch_session_route;
use crate::settings_routes::dispatch_settings_route;
use crate::skills_routes::dispatch_skills_route;
use crate::system_routes::dispatch_system_route;
use hyper::{Method, StatusCode};
use plobi_acp::AcpRegistry;
use plobi_cron::CronScheduler;
use plobi_mcp::McpManager;
use plobi_providers::ProviderRegistry;
use plobi_runtime::AgentRuntime;
use plobi_state::{SessionDb, StateError};
use plobi_tools::ToolRegistry;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub struct GatewayState {
    pub db: Arc<SessionDb>,
    pub tools: Arc<ToolRegistry>,
    pub cron: Arc<Mutex<CronScheduler>>,
    pub cron_path: Option<PathBuf>,
    pub plobi_home: Option<PathBuf>,
    pub mcp: Arc<McpManager>,
    pub mcp_path: Option<PathBuf>,
    pub acp: Arc<Mutex<AcpRegistry>>,
    pub acp_path: Option<PathBuf>,
    pub providers: Option<Arc<ProviderRegistry>>,
    pub runtime: Option<Arc<AgentRuntime>>,
    pub hub: EventHub,
}

impl GatewayState {
    pub fn new(
        db: Arc<SessionDb>,
        tools: Arc<ToolRegistry>,
        cron: Arc<Mutex<CronScheduler>>,
    ) -> Self {
        Self {
            db,
            tools,
            cron,
            cron_path: None,
            plobi_home: None,
            mcp: Arc::new(McpManager::new()),
            mcp_path: None,
            acp: Arc::new(Mutex::new(AcpRegistry::new())),
            acp_path: None,
            providers: None,
            runtime: None,
            hub: EventHub::default(),
        }
    }

    pub fn with_cron_path(mut self, path: PathBuf) -> Self {
        self.cron_path = Some(path);
        self
    }

    pub fn with_plobi_home(mut self, home: PathBuf) -> Self {
        self.plobi_home = Some(home);
        self
    }

    pub fn with_mcp(mut self, mcp: Arc<McpManager>) -> Self {
        self.mcp = mcp;
        self
    }

    pub fn with_mcp_path(mut self, path: PathBuf) -> Self {
        self.mcp_path = Some(path);
        self
    }

    pub fn with_acp(mut self, acp: Arc<Mutex<AcpRegistry>>) -> Self {
        self.acp = acp;
        self
    }

    pub fn with_acp_path(mut self, path: PathBuf) -> Self {
        self.acp_path = Some(path);
        self
    }

    pub fn with_providers(mut self, providers: Arc<ProviderRegistry>) -> Self {
        self.providers = Some(providers);
        self
    }

    pub fn with_runtime(mut self, runtime: Arc<AgentRuntime>) -> Self {
        self.runtime = Some(runtime);
        self
    }
}

pub(crate) fn state_error_to_http(err: StateError) -> (StatusCode, Value) {
    let status = match err {
        StateError::NotFound(_) => StatusCode::NOT_FOUND,
        StateError::TitleConflict { .. } | StateError::LeaseLost { .. } => StatusCode::CONFLICT,
        StateError::InvalidArgument(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, json!({ "error": err.to_string() }))
}

pub(crate) fn parse_bool_query(query_map: &BTreeMap<String, String>, key: &str) -> bool {
    query_map
        .get(key)
        .map(|v| v == "true" || v == "1")
        .unwrap_or(false)
}

/// Decodes percent-encoded URL path segments (e.g. `telegram%3A123` -> `telegram:123`).
pub fn percent_decode_segment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Pure in-process HTTP route dispatcher for unit testing and `spawn_gateway`.
pub fn dispatch_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> (StatusCode, Value) {
    if method == Method::OPTIONS {
        return (StatusCode::NO_CONTENT, Value::Null);
    }

    if let Some(resp) = dispatch_settings_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_model_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_plugin_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_ops_route(method, path, state) {
        return resp;
    }
    if let Some(resp) = dispatch_feature_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_learning_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_compat_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_hub_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_agent_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_system_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_agenda_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_skills_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_env_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_acp_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_cron_route(method, path, body, state) {
        return resp;
    }

    match (method, path) {
        (&Method::GET, "/health") | (&Method::GET, "/api/status") => (
            StatusCode::OK,
            json!({
                "ok": true,
                "status": "ok",
                "engine": "rust",
                "version": env!("CARGO_PKG_VERSION"),
                "schema_version": state.db.schema_version(),
                "fts_enabled": state.db.fts_enabled(),
                "providers_configured": state
                    .providers
                    .as_ref()
                    .map(|p| p.list_ids().len())
                    .unwrap_or(0),
                "runtime_enabled": state.runtime.is_some(),
                "event_subscribers": state.hub.subscriber_count(),
            }),
        ),
        (&Method::GET, "/api/providers") => {
            let (ids, default_id) = match state.providers.as_ref() {
                Some(reg) => (reg.list_ids(), reg.default_id().map(ToString::to_string)),
                None => (Vec::new(), None),
            };
            (
                StatusCode::OK,
                json!({ "providers": ids, "default": default_id }),
            )
        }
        (&Method::GET, "/api/search") | (&Method::GET, "/api/sessions/search") => {
            let q = query_map.get("q").map(String::as_str).unwrap_or("");
            let agent_id = query_map.get("agent_id").map(String::as_str);
            let source = query_map.get("source").map(String::as_str);
            let limit = query_map
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(20);
            match state.db.search_messages(q, agent_id, source, limit) {
                Ok(hits) => (StatusCode::OK, json!({ "hits": hits })),
                Err(err) => state_error_to_http(err),
            }
        }
        (&Method::GET, "/api/tools") => {
            let defs = state.tools.list_definitions(None);
            (StatusCode::OK, json!({ "tools": defs }))
        }
        _ => dispatch_session_route(method, path, query_map, body, state)
            .unwrap_or_else(|| (StatusCode::NOT_FOUND, json!({ "error": "not_found" }))),
    }
}
