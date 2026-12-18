pub mod context;

pub use context::{compact_if_needed, estimate_history_tokens, estimate_message_tokens, project_messages};
use plobi_mcp::{extract_tool_output_text, McpManager};
use plobi_providers::{
    ChatRequest, ProviderError, ProviderRegistry, StreamEvent, TokenUsage, ToolDefinition,
};
use plobi_state::{AppendMessageParams, SessionDb, StateError};
use plobi_tools::{ToolContext, ToolRegistry};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum RuntimeError {
    #[error("state error: {0}")]
    State(#[from] StateError),
    #[error("provider error: {0}")]
    Provider(#[from] ProviderError),
    #[error("max tool-calling iterations ({0}) exceeded")]
    MaxIterationsExceeded(usize),
    #[error("turn cancelled")]
    Cancelled,
}

pub type RuntimeResult<T> = Result<T, RuntimeError>;

#[derive(Debug, Clone)]
pub struct TurnConfig {
    pub session_id: String,
    pub agent_id: String,
    pub provider_id: Option<String>,
    pub model: String,
    pub system_prompt: Option<String>,
    pub workspace_root: PathBuf,
    pub max_iterations: usize,
    pub max_tokens: Option<u32>,
    /// Optional automatic context compaction budget (in estimated tokens).
    pub compact_budget_tokens: Option<usize>,
    pub compact_keep_recent: usize,
}

impl Default for TurnConfig {
    fn default() -> Self {
        Self {
            session_id: String::new(),
            agent_id: "default".to_string(),
            provider_id: None,
            model: String::new(),
            system_prompt: None,
            workspace_root: PathBuf::from("."),
            max_iterations: 12,
            max_tokens: None,
            compact_budget_tokens: None,
            compact_keep_recent: 12,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TurnOutcome {
    pub session_id: String,
    pub final_text: String,
    pub iterations: usize,
    pub tool_calls_executed: usize,
    pub total_usage: TokenUsage,
}

/// Real-time events emitted by `AgentRuntime::run_turn_stream`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuntimeEvent {
    TurnStart {
        session_id: String,
    },
    TextDelta {
        text: String,
    },
    ReasoningDelta {
        text: String,
    },
    ToolStart {
        id: String,
        name: String,
        arguments: Value,
    },
    ToolResult {
        id: String,
        name: String,
        ok: bool,
        output: String,
    },
    InteractionRequest {
        kind: String,
        request_id: String,
        payload: Value,
    },
    SessionInfo {
        payload: Value,
    },
    Usage {
        usage: TokenUsage,
    },
    TurnDone {
        outcome: TurnOutcome,
    },
    Error {
        message: String,
    },
}

/// Core Agent ReAct execution loop backed by `SessionDb`, `ProviderRegistry`, and `ToolRegistry`.
pub struct AgentRuntime {
    db: Arc<SessionDb>,
    providers: Arc<RwLock<ProviderRegistry>>,
    tools: Arc<ToolRegistry>,
    mcp: Option<Arc<McpManager>>,
}

impl AgentRuntime {
    pub fn new(
        db: Arc<SessionDb>,
        providers: Arc<ProviderRegistry>,
        tools: Arc<ToolRegistry>,
    ) -> Self {
        Self::with_shared_providers(db, Arc::new(RwLock::new((*providers).clone())), tools)
    }

    /// Shares a hot-reloadable `ProviderRegistry` across the runtime and gateway state.
    pub fn with_shared_providers(
        db: Arc<SessionDb>,
        providers: Arc<RwLock<ProviderRegistry>>,
        tools: Arc<ToolRegistry>,
    ) -> Self {
        Self {
            db,
            providers,
            tools,
            mcp: None,
        }
    }

    pub fn with_mcp(mut self, mcp: Arc<McpManager>) -> Self {
        self.mcp = Some(mcp);
        self
    }

    pub async fn run_turn(&self, cfg: &TurnConfig, user_input: &str) -> RuntimeResult<TurnOutcome> {
        self.run_turn_inner(cfg, user_input, None, None).await
    }

    /// Runs a full ReAct turn while streaming normalized `RuntimeEvent`s to `on_event`.
    pub async fn run_turn_stream(
        &self,
        cfg: &TurnConfig,
        user_input: &str,
        on_event: &(dyn Fn(RuntimeEvent) + Send + Sync),
    ) -> RuntimeResult<TurnOutcome> {
        self.run_turn_inner(cfg, user_input, None, Some(on_event))
            .await
    }

    /// Runs a cancellable ReAct turn while streaming normalized `RuntimeEvent`s to `on_event`.
    pub async fn run_turn_stream_cancellable(
        &self,
        cfg: &TurnConfig,
        user_input: &str,
        cancel_rx: tokio::sync::watch::Receiver<bool>,
        on_event: &(dyn Fn(RuntimeEvent) + Send + Sync),
    ) -> RuntimeResult<TurnOutcome> {
        self.run_turn_inner(cfg, user_input, Some(cancel_rx), Some(on_event))
            .await
    }

    fn resolve_provider(&self, provider_id: Option<&str>) -> RuntimeResult<Arc<dyn plobi_providers::LlmProvider>> {
        let guard = self
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let provider = match provider_id {
            Some(id) => guard.get(id)?,
            None => guard.default_provider()?,
        };
        Ok(provider)
    }

    async fn run_turn_inner(
        &self,
        cfg: &TurnConfig,
        user_input: &str,
        mut cancel_rx: Option<tokio::sync::watch::Receiver<bool>>,
        on_event: Option<&(dyn Fn(RuntimeEvent) + Send + Sync)>,
    ) -> RuntimeResult<TurnOutcome> {
        let is_cancelled = |rx: &Option<tokio::sync::watch::Receiver<bool>>| -> bool {
            rx.as_ref().is_some_and(|r| *r.borrow())
        };
        if is_cancelled(&cancel_rx) {
            return Err(RuntimeError::Cancelled);
        }

        let provider = self.resolve_provider(cfg.provider_id.as_deref())?;

        if let Some(sink) = on_event {
            sink(RuntimeEvent::TurnStart {
                session_id: cfg.session_id.clone(),
            });
        }

        self.db.append_message(&AppendMessageParams {
            session_id: cfg.session_id.clone(),
            role: "user".to_string(),
            content: Some(json!(user_input)),
            ..Default::default()
        })?;

        if let Some(budget) = cfg.compact_budget_tokens {
            let _ = compact_if_needed(&self.db, &cfg.session_id, budget, cfg.compact_keep_recent);
        }

        let mut tool_defs = self.tools.list_definitions(None);
        if let Some(ref mcp) = self.mcp {
            for spec in mcp.list_tool_specs() {
                tool_defs.push(ToolDefinition {
                    name: spec.namespaced_name(),
                    description: spec.description,
                    parameters: spec.input_schema,
                });
            }
        }
        let tool_ctx = ToolContext {
            workspace_root: cfg.workspace_root.clone(),
            session_id: cfg.session_id.clone(),
            agent_id: cfg.agent_id.clone(),
        };

        let mut total_usage = TokenUsage::default();
        let mut tool_calls_executed = 0usize;
        let max_iters = cfg.max_iterations.max(1);

        for iter in 1..=max_iters {
            if is_cancelled(&cancel_rx) {
                return Err(RuntimeError::Cancelled);
            }
            let history = self.db.get_messages(&cfg.session_id, false, None, false)?;
            let messages = project_messages(cfg.system_prompt.as_deref(), history);
            let req = ChatRequest {
                model: cfg.model.clone(),
                messages,
                tools: tool_defs.clone(),
                max_tokens: cfg.max_tokens,
                temperature: None,
            };

            let resp = {
                let llm_fut = async {
                    match on_event {
                        Some(sink) => {
                            provider
                                .complete_stream(&req, &|ev| match ev {
                                    StreamEvent::TextDelta { text } => {
                                        sink(RuntimeEvent::TextDelta { text });
                                    }
                                    StreamEvent::ReasoningDelta { text } => {
                                        sink(RuntimeEvent::ReasoningDelta { text });
                                    }
                                    StreamEvent::Usage { usage } => {
                                        sink(RuntimeEvent::Usage { usage });
                                    }
                                    StreamEvent::ToolCallDelta { .. } | StreamEvent::Done { .. } => {}
                                })
                                .await
                        }
                        None => provider.complete(&req).await,
                    }
                };
                match cancel_rx.as_mut() {
                    Some(rx) => {
                        tokio::select! {
                            res = llm_fut => res?,
                            _ = async {
                                while !*rx.borrow() {
                                    if rx.changed().await.is_err() {
                                        std::future::pending::<()>().await;
                                    }
                                }
                            } => {
                                return Err(RuntimeError::Cancelled);
                            }
                        }
                    }
                    None => llm_fut.await?,
                }
            };
            total_usage.add_assign(&resp.usage);

            let _ = self.db.update_token_counts(
                &cfg.session_id,
                resp.usage.input_tokens,
                resp.usage.output_tokens,
                resp.usage.cache_read_tokens,
                resp.usage.cache_write_tokens,
                resp.usage.reasoning_tokens,
                Some(&resp.model),
                Some(provider.id()),
            );

            let tool_calls_json = if resp.tool_calls.is_empty() {
                None
            } else {
                serde_json::to_value(&resp.tool_calls).ok()
            };

            self.db.append_message(&AppendMessageParams {
                session_id: cfg.session_id.clone(),
                role: "assistant".to_string(),
                content: resp.content.as_ref().map(|s| json!(s)),
                tool_calls: tool_calls_json,
                finish_reason: Some(resp.finish_reason.as_str().to_string()),
                ..Default::default()
            })?;

            // Execute requested tool calls even if a provider erroneously sets finish_reason="stop".
            if resp.tool_calls.is_empty() {
                let outcome = TurnOutcome {
                    session_id: cfg.session_id.clone(),
                    final_text: resp.content.unwrap_or_default(),
                    iterations: iter,
                    tool_calls_executed,
                    total_usage,
                };
                if let Some(sink) = on_event {
                    sink(RuntimeEvent::TurnDone {
                        outcome: outcome.clone(),
                    });
                }
                return Ok(outcome);
            }

            for call in &resp.tool_calls {
                if is_cancelled(&cancel_rx) {
                    return Err(RuntimeError::Cancelled);
                }
                tool_calls_executed += 1;
                if let Some(sink) = on_event {
                    sink(RuntimeEvent::ToolStart {
                        id: call.id.clone(),
                        name: call.name.clone(),
                        arguments: call.arguments.clone(),
                    });
                }
                let (ok, output) = if call.name.starts_with("mcp__") {
                    match self.mcp {
                        Some(ref mcp) => {
                            match mcp
                                .call_namespaced_tool(&call.name, call.arguments.clone())
                                .await
                            {
                                Ok(val) => extract_tool_output_text(&val),
                                Err(err) => (false, format!("MCP tool error: {err}")),
                            }
                        }
                        None => (
                            false,
                            format!(
                                "MCP tool error: no MCP manager configured for '{}'",
                                call.name
                            ),
                        ),
                    }
                } else {
                    match self.tools.dispatch(&tool_ctx, &call.name, &call.arguments) {
                        Ok(out) => (true, out.content),
                        Err(err) => (false, format!("Tool error: {err}")),
                    }
                };
                if let Some(sink) = on_event {
                    sink(RuntimeEvent::ToolResult {
                        id: call.id.clone(),
                        name: call.name.clone(),
                        ok,
                        output: output.clone(),
                    });
                }
                self.db.append_message(&AppendMessageParams {
                    session_id: cfg.session_id.clone(),
                    role: "tool".to_string(),
                    content: Some(json!(output)),
                    tool_call_id: Some(call.id.clone()),
                    tool_name: Some(call.name.clone()),
                    ..Default::default()
                })?;
            }
        }

        Err(RuntimeError::MaxIterationsExceeded(max_iters))
    }
}

#[cfg(test)]
mod tests;
