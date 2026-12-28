use crate::acp_routes::dispatch_acp_route;
use crate::agenda_routes::dispatch_agenda_route;
use crate::agent_routes::dispatch_agent_route;
use crate::compat_routes::dispatch_compat_route;
use crate::cron_routes::dispatch_cron_route;
use crate::dispatch_routes::dispatch_governance_route;
use crate::dossier_routes::dispatch_dossier_route;
use crate::env_routes::dispatch_env_route;
use crate::feature_routes::dispatch_feature_route;
use crate::hub::EventHub;
use crate::hub_routes::dispatch_hub_route;
use crate::interactions::{dispatch_interaction_route, InteractionBroker};
use crate::learning_routes::dispatch_learning_route;
use crate::model_routes::dispatch_model_route;
use crate::notes_routes::dispatch_notes_route;
use crate::offload_resume::dispatch_offload_resume_route;
use crate::ops_routes::dispatch_ops_route;
use crate::plugin_data_routes::dispatch_plugin_data_route;
use crate::plugin_routes::{dispatch_plugin_route, sync_plugin_backends};
use crate::projection_routes::dispatch_projection_route;
use crate::session_routes::dispatch_session_route;
use crate::settings_routes::{dispatch_settings_route, plobi_home_for_state};
use crate::skills_routes::dispatch_skills_route;
use crate::sources_routes::dispatch_sources_route;
use crate::system_routes::dispatch_system_route;
use crate::virtuoso_routes::dispatch_virtuoso_route;
use hyper::{Method, StatusCode};
use plobi_acp::AcpRegistry;
use plobi_core::read_env_value;
use plobi_cron::CronScheduler;
use plobi_mcp::McpManager;
use plobi_providers::{
    build_registry_from_env_with_client, AnthropicProvider, OpenAiCompatibleProvider,
    ProviderConfig, ProviderKind, ProviderRegistry,
};
use plobi_proxy::{build_http_client_for_proxy, HostProxyConfig};
use plobi_runtime::{AgentRuntime, DelegationEngine};
use plobi_state::{SessionDb, StateError};
use plobi_tools::ToolRegistry;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::watch;

pub struct ActiveTurnHandle {
    pub turn_id: u64,
    pub cancel_tx: watch::Sender<bool>,
    pub steer_queue: plobi_runtime::SteerQueue,
}

/// Desktop <-> gateway contract version reported by `/health` and `/api/status`.
pub const DESKTOP_BACKEND_CONTRACT: u32 = 2;

pub struct GatewayState {
    pub db: Arc<SessionDb>,
    pub tools: Arc<ToolRegistry>,
    pub cron: Arc<Mutex<CronScheduler>>,
    pub cron_path: Option<PathBuf>,
    pub plobi_home: Option<PathBuf>,
    pub repo_plugins_dir: Option<PathBuf>,
    pub(crate) shared_repo_plugins_dir: Arc<RwLock<Option<PathBuf>>>,
    pub mcp: Arc<McpManager>,
    pub mcp_path: Option<PathBuf>,
    pub acp: Arc<Mutex<AcpRegistry>>,
    pub acp_path: Option<PathBuf>,
    pub providers: Arc<RwLock<ProviderRegistry>>,
    pub runtime: Option<Arc<AgentRuntime>>,
    pub delegation: Arc<DelegationEngine>,
    pub hub: EventHub,
    pub active_turns: Arc<Mutex<HashMap<String, ActiveTurnHandle>>>,
    pub next_turn_id: AtomicU64,
    pub interactions: Arc<InteractionBroker>,
    pub plugin_services: Arc<crate::plugin_service_routes::PluginServiceManager>,
}

impl GatewayState {
    pub fn new(
        db: Arc<SessionDb>,
        tools: Arc<ToolRegistry>,
        cron: Arc<Mutex<CronScheduler>>,
    ) -> Self {
        let providers = Arc::new(RwLock::new(ProviderRegistry::new()));
        let delegation = Arc::new(DelegationEngine::new(
            db.clone(),
            providers.clone(),
            tools.clone(),
        ));
        Self {
            db,
            tools,
            cron,
            cron_path: None,
            plobi_home: None,
            repo_plugins_dir: None,
            shared_repo_plugins_dir: Arc::new(RwLock::new(None)),
            mcp: Arc::new(McpManager::new()),
            mcp_path: None,
            acp: Arc::new(Mutex::new(AcpRegistry::new())),
            acp_path: None,
            providers,
            runtime: None,
            delegation,
            hub: EventHub::default(),
            active_turns: Arc::new(Mutex::new(HashMap::new())),
            next_turn_id: AtomicU64::new(0),
            interactions: Arc::new(InteractionBroker::new()),
            plugin_services: Arc::new(crate::plugin_service_routes::PluginServiceManager::new()),
        }
    }

    pub fn with_cron_path(mut self, path: PathBuf) -> Self {
        self.cron_path = Some(path);
        self
    }

    pub fn with_plobi_home(mut self, home: PathBuf) -> Self {
        self.tools
            .register_source(Arc::new(crate::sources_routes::SourcesToolSource::new(
                home.clone(),
            )));
        self.tools.register_source(Arc::new(
            crate::offload_resume::ExternalSessionsToolSource::new(
                home.clone(),
                self.shared_repo_plugins_dir.clone(),
            ),
        ));
        self.plobi_home = Some(home);
        self
    }

    pub fn with_repo_plugins_dir(mut self, path: PathBuf) -> Self {
        if let Ok(mut guard) = self.shared_repo_plugins_dir.write() {
            *guard = Some(path.clone());
        }
        self.repo_plugins_dir = Some(path);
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

    pub fn with_providers(self, providers: Arc<ProviderRegistry>) -> Self {
        if let Ok(mut guard) = self.providers.write() {
            guard.replace_from((*providers).clone());
        }
        self
    }

    pub fn with_shared_providers(mut self, providers: Arc<RwLock<ProviderRegistry>>) -> Self {
        self.providers = providers.clone();
        self.delegation = Arc::new(DelegationEngine::new(
            self.db.clone(),
            providers,
            self.tools.clone(),
        ));
        self
    }

    pub fn with_delegation(mut self, delegation: Arc<DelegationEngine>) -> Self {
        self.delegation = delegation;
        self
    }

    pub fn with_runtime(mut self, runtime: Arc<AgentRuntime>) -> Self {
        self.runtime = Some(runtime);
        self
    }

    pub fn list_provider_ids(&self) -> Vec<String> {
        self.providers
            .read()
            .map(|r| r.list_ids())
            .unwrap_or_default()
    }

    pub fn default_provider_id(&self) -> Option<String> {
        self.providers
            .read()
            .ok()
            .and_then(|r| r.default_id().map(ToString::to_string))
    }

    /// Single source of truth for building `ProviderRegistry` from `<home>/config.yaml`
    /// (`network.proxy` + enabled `custom_providers`) and `<home>/.env` + process env.
    pub fn build_providers_for_home(home: &std::path::Path) -> ProviderRegistry {
        let env_file = home.join(".env");
        let cfg_path = plobi_core::config_path_for_home(home);
        let cfg: Value = std::fs::read_to_string(&cfg_path)
            .ok()
            .and_then(|text| serde_yaml::from_str::<Value>(&text).ok())
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        let proxy_cfg: HostProxyConfig = cfg
            .pointer("/network/proxy")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let client = build_http_client_for_proxy(&proxy_cfg, None).ok();
        let mut fresh = build_registry_from_env_with_client(
            |key| {
                read_env_value(Some(&env_file), key)
                    .or_else(|| std::env::var(key).ok().filter(|v| !v.trim().is_empty()))
            },
            client.clone(),
        );
        if let Some(custom_list) = cfg.get("custom_providers").and_then(Value::as_array) {
            for entry in custom_list {
                let enabled = entry
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                if !enabled {
                    continue;
                }
                let id = entry.get("id").and_then(Value::as_str).unwrap_or("").trim();
                let base_url = entry
                    .get("base_url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .trim_end_matches('/');
                if id.is_empty() || base_url.is_empty() {
                    continue;
                }
                let api_key = entry
                    .get("api_key")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let protocol = entry
                    .get("protocol")
                    .and_then(Value::as_str)
                    .unwrap_or("openai")
                    .trim();
                let default_model = entry
                    .get("models")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let slug = format!("custom:{id}");
                let is_anthropic = protocol.eq_ignore_ascii_case("anthropic");
                let p_cfg = ProviderConfig {
                    id: slug,
                    kind: if is_anthropic {
                        ProviderKind::Anthropic
                    } else {
                        ProviderKind::OpenAiCompatible
                    },
                    base_url: base_url.to_string(),
                    api_key,
                    default_model,
                    extra_headers: BTreeMap::new(),
                };
                let built: Option<Arc<dyn plobi_providers::LlmProvider>> = if is_anthropic {
                    match client.clone() {
                        Some(c) => AnthropicProvider::with_client(p_cfg, c)
                            .ok()
                            .map(|p| Arc::new(p) as _),
                        None => AnthropicProvider::new(p_cfg).ok().map(|p| Arc::new(p) as _),
                    }
                } else {
                    match client.clone() {
                        Some(c) => OpenAiCompatibleProvider::with_client(p_cfg, c)
                            .ok()
                            .map(|p| Arc::new(p) as _),
                        None => OpenAiCompatibleProvider::new(p_cfg)
                            .ok()
                            .map(|p| Arc::new(p) as _),
                    }
                };
                if let Some(provider) = built {
                    fresh.register(provider);
                }
            }
        }
        fresh
    }

    /// Rebuilds the active `ProviderRegistry` from `<plobi_home>/config.yaml` and `.env`.
    pub fn reload_providers(&self) -> Vec<String> {
        let fresh = Self::build_providers_for_home(&plobi_home_for_state(self));
        let ids = fresh.list_ids();
        if let Ok(mut guard) = self.providers.write() {
            guard.replace_from(fresh);
        }
        ids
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

    if let Some(resp) = dispatch_interaction_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_settings_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_model_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_plugin_data_route(method, path, body, state) {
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
    if let Some(resp) = dispatch_compat_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_hub_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_virtuoso_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_agent_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_system_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_agenda_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_dossier_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_governance_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_notes_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_skills_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_sources_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_env_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_projection_route(method, path, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_offload_resume_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_acp_route(method, path, query_map, body, state) {
        return resp;
    }
    if let Some(resp) = dispatch_cron_route(method, path, body, state) {
        return resp;
    }

    match (method, path) {
        (&Method::GET, "/health") | (&Method::GET, "/api/status") => {
            let provider_ids = state.list_provider_ids();
            (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "status": "ok",
                    "engine": "rust",
                    "version": env!("CARGO_PKG_VERSION"),
                    "desktop_contract": DESKTOP_BACKEND_CONTRACT,
                    "schema_version": state.db.schema_version(),
                    "fts_enabled": state.db.fts_enabled(),
                    "providers_configured": provider_ids.len(),
                    "runtime_enabled": state.runtime.is_some() && !provider_ids.is_empty(),
                    "event_subscribers": state.hub.subscriber_count(),
                }),
            )
        }

        (&Method::GET, "/api/providers") => (
            StatusCode::OK,
            json!({
                "providers": state.list_provider_ids(),
                "default": state.default_provider_id(),
            }),
        ),
        (&Method::POST, "/api/reload/env") => {
            let providers = state.reload_providers();
            (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "providers": providers,
                    "default": state.default_provider_id(),
                }),
            )
        }
        (&Method::POST, "/api/reload/mcp") => {
            if let Some(ref path) = state.mcp_path {
                let _ = state.mcp.reload_from(path);
            }
            let sync = sync_plugin_backends(state);
            (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "servers": state.mcp.list_servers().len(),
                    "backend_sync": sync,
                }),
            )
        }
        (&Method::GET, "/api/setup/status") => {
            let providers = state.list_provider_ids();
            (
                StatusCode::OK,
                json!({
                    "ok": true,
                    "provider_configured": !providers.is_empty(),
                    "providers": providers,
                    "default_provider": state.default_provider_id(),
                }),
            )
        }
        (&Method::GET, "/api/setup/runtime-check") => {
            let providers = state.list_provider_ids();
            let requested = query_map
                .get("provider")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let (ok, provider_out, err_out) = if state.runtime.is_none() {
                (
                    false,
                    requested.map(ToString::to_string),
                    Some("Agent runtime is not initialized on gateway".to_string()),
                )
            } else if providers.is_empty() {
                (
                    false,
                    requested.map(ToString::to_string),
                    Some(
                        "Add a provider credential before sending your first message.".to_string(),
                    ),
                )
            } else if let Some(req_p) = requested {
                let found = providers.iter().any(|p| p == req_p);
                if found {
                    (true, Some(req_p.to_string()), None)
                } else {
                    (
                        false,
                        Some(req_p.to_string()),
                        Some(format!("Provider '{req_p}' is not configured.")),
                    )
                }
            } else {
                (true, state.default_provider_id(), None)
            };
            (
                StatusCode::OK,
                json!({
                    "ok": ok,
                    "provider": provider_out,
                    "error": err_out,
                }),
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
