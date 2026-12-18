pub mod approval;
pub mod context;
pub mod prompt;

pub use approval::{
    evaluate_command_approval, heuristic_risk_reason, is_trivially_safe_command,
    parse_approval_response, ApprovalMode, ApprovalVerdict,
};
pub use context::{
    compact_if_needed, estimate_history_tokens, estimate_message_tokens, project_messages,
};
use plobi_mcp::{extract_tool_output_text, McpManager};
use plobi_providers::{
    ChatRequest, LlmProvider, ProviderError, ProviderRegistry, StreamEvent, TokenUsage,
    ToolDefinition,
};
use plobi_state::{AppendMessageParams, SessionDb, StateError};
use plobi_tools::{ToolContext, ToolRegistry};
pub use prompt::{assemble_system_prompt, PromptContext};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, RwLock};
use thiserror::Error;

pub type InteractionFuture = Pin<Box<dyn Future<Output = Option<Value>> + Send>>;
pub type InteractionHandler = Arc<dyn Fn(String, String, Value) -> InteractionFuture + Send + Sync>;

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
    pub plobi_home: Option<PathBuf>,
    pub approval_mode: ApprovalMode,
    pub auxiliary_provider_id: Option<String>,
    pub auxiliary_model: Option<String>,
    pub disabled_skills: BTreeSet<String>,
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
            plobi_home: None,
            approval_mode: ApprovalMode::Smart,
            auxiliary_provider_id: None,
            auxiliary_model: None,
            disabled_skills: BTreeSet::new(),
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
    interaction_handler: Option<InteractionHandler>,
}

fn is_cancelled(rx: &Option<tokio::sync::watch::Receiver<bool>>) -> bool {
    rx.as_ref().is_some_and(|r| *r.borrow())
}

async fn wait_for_cancel(rx: &mut tokio::sync::watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

async fn race_cancel<T>(
    fut: impl Future<Output = T>,
    cancel_rx: Option<&mut tokio::sync::watch::Receiver<bool>>,
) -> RuntimeResult<T> {
    match cancel_rx {
        Some(rx) => {
            if *rx.borrow() {
                return Err(RuntimeError::Cancelled);
            }
            tokio::select! {
                val = fut => Ok(val),
                _ = wait_for_cancel(rx) => Err(RuntimeError::Cancelled),
            }
        }
        None => Ok(fut.await),
    }
}

fn clarify_tool_definition() -> ToolDefinition {
    ToolDefinition {
        name: "clarify".to_string(),
        description: "Ask the user a concise clarifying question (with optional multiple-choice options) when requirements are ambiguous.".to_string(),
        parameters: json!({
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The question to display to the user."
                },
                "choices": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional list of suggested choices."
                }
            },
            "required": ["question"]
        }),
    }
}

fn extract_clarify_output(resp: Option<Value>) -> (bool, String) {
    let Some(val) = resp else {
        return (false, "User did not respond to clarification".to_string());
    };
    if let Some(s) = val.as_str() {
        return (true, s.to_string());
    }
    for key in ["answer", "choice", "answers"] {
        if let Some(v) = val.get(key) {
            if let Some(s) = v.as_str() {
                return (true, s.to_string());
            }
            return (true, v.to_string());
        }
    }
    (true, val.to_string())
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
            interaction_handler: None,
        }
    }

    pub fn with_mcp(mut self, mcp: Arc<McpManager>) -> Self {
        self.mcp = Some(mcp);
        self
    }

    /// Attaches an async interactive prompt broker for `approval` and `clarify` requests.
    pub fn with_interaction_handler(mut self, handler: InteractionHandler) -> Self {
        self.interaction_handler = Some(handler);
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

    fn resolve_provider(&self, provider_id: Option<&str>) -> RuntimeResult<Arc<dyn LlmProvider>> {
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

    fn resolve_auxiliary_for_approval(
        &self,
        cfg: &TurnConfig,
        primary_provider: &Arc<dyn LlmProvider>,
    ) -> Option<(Arc<dyn LlmProvider>, String)> {
        if cfg.approval_mode != ApprovalMode::Smart {
            return None;
        }
        let aux_provider = match cfg.auxiliary_provider_id.as_deref() {
            Some(id) if !id.trim().is_empty() => self
                .resolve_provider(Some(id))
                .unwrap_or_else(|_| primary_provider.clone()),
            _ => primary_provider.clone(),
        };
        let model = cfg
            .auxiliary_model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| cfg.model.clone());
        if model.trim().is_empty() {
            None
        } else {
            Some((aux_provider, model))
        }
    }

    async fn run_turn_inner(
        &self,
        cfg: &TurnConfig,
        user_input: &str,
        mut cancel_rx: Option<tokio::sync::watch::Receiver<bool>>,
        on_event: Option<&(dyn Fn(RuntimeEvent) + Send + Sync)>,
    ) -> RuntimeResult<TurnOutcome> {
        if is_cancelled(&cancel_rx) {
            return Err(RuntimeError::Cancelled);
        }

        let provider = self.resolve_provider(cfg.provider_id.as_deref())?;

        if let Some(sink) = on_event {
            sink(RuntimeEvent::TurnStart {
                session_id: cfg.session_id.clone(),
            });
            sink(RuntimeEvent::SessionInfo {
                payload: json!({
                    "session_id": cfg.session_id,
                    "agent_id": cfg.agent_id,
                    "approval_mode": cfg.approval_mode.as_str(),
                }),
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

        // Assemble system prompt ONCE before the loop to keep per-conversation prompt caching warm.
        let effective_system_prompt: Option<String> = if let Some(ref explicit) = cfg.system_prompt {
            Some(explicit.clone())
        } else if cfg.plobi_home.is_some() {
            Some(assemble_system_prompt(&PromptContext {
                plobi_home: cfg.plobi_home.clone(),
                workspace_root: cfg.workspace_root.clone(),
                agent_id: cfg.agent_id.clone(),
                disabled_skills: cfg.disabled_skills.clone(),
                extra_system_prompt: None,
            }))
        } else {
            None
        };

        let mut tool_defs = self.tools.list_definitions(None);
        if self.interaction_handler.is_some() {
            tool_defs.push(clarify_tool_definition());
        }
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
            plobi_home: cfg.plobi_home.clone(),
            session_id: cfg.session_id.clone(),
            agent_id: cfg.agent_id.clone(),
        };

        let mut total_usage = TokenUsage::default();
        let mut tool_calls_executed = 0usize;
        let mut session_approved_all = false;
        let max_iters = cfg.max_iterations.max(1);

        for iter in 1..=max_iters {
            if is_cancelled(&cancel_rx) {
                return Err(RuntimeError::Cancelled);
            }
            let history = self.db.get_messages(&cfg.session_id, false, None, false)?;
            let messages = project_messages(effective_system_prompt.as_deref(), history);
            let req = ChatRequest {
                model: cfg.model.clone(),
                messages,
                tools: tool_defs.clone(),
                max_tokens: cfg.max_tokens,
                temperature: None,
            };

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
            let resp = race_cancel(llm_fut, cancel_rx.as_mut()).await??;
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

                let (ok, output) = if call.name == "clarify" {
                    match self.interaction_handler {
                        Some(ref handler) => {
                            let payload = json!({
                                "question": call.arguments.get("question").cloned().unwrap_or(Value::Null),
                                "choices": call.arguments.get("choices").cloned().unwrap_or_else(|| json!([])),
                            });
                            let reply = race_cancel(
                                handler(cfg.session_id.clone(), "clarify".to_string(), payload),
                                cancel_rx.as_mut(),
                            )
                            .await?;
                            extract_clarify_output(reply)
                        }
                        None => (
                            false,
                            "clarify is unavailable without an active interaction handler".to_string(),
                        ),
                    }
                } else if call.name.starts_with("mcp__") {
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
                    let mut denied_reason: Option<String> = None;
                    if call.name == "run_command" && !session_approved_all {
                        let cmd_text = call
                            .arguments
                            .get("command")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if !cmd_text.trim().is_empty() {
                            let aux = self.resolve_auxiliary_for_approval(cfg, &provider);
                            let verdict = evaluate_command_approval(
                                cfg.approval_mode,
                                cmd_text,
                                &cfg.workspace_root,
                                aux,
                            )
                            .await;
                            if let ApprovalVerdict::RequireUser { reason } = verdict {
                                if let Some(ref handler) = self.interaction_handler {
                                    let payload = json!({
                                        "tool": "run_command",
                                        "command": cmd_text,
                                        "reason": reason,
                                        "approval_mode": cfg.approval_mode.as_str(),
                                    });
                                    let reply = race_cancel(
                                        handler(
                                            cfg.session_id.clone(),
                                            "approval".to_string(),
                                            payload,
                                        ),
                                        cancel_rx.as_mut(),
                                    )
                                    .await?;
                                    let (approved, allow_session) = reply
                                        .as_ref()
                                        .map(parse_approval_response)
                                        .unwrap_or((false, false));
                                    if approved {
                                        if allow_session {
                                            session_approved_all = true;
                                        }
                                    } else {
                                        denied_reason = Some(reason);
                                    }
                                }
                            }
                        }
                    }

                    if let Some(reason) = denied_reason {
                        (false, format!("Command denied by user: {reason}"))
                    } else {
                        match self.tools.dispatch(&tool_ctx, &call.name, &call.arguments) {
                            Ok(out) => (true, out.content),
                            Err(err) => (false, format!("Tool error: {err}")),
                        }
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
