use crate::approval::parse_approval_response;
use crate::clarify_tool::InteractionHandler;
use plobi_tools::{
    Tool, ToolContext, ToolError, ToolFuture, ToolOrigin, ToolOutput, ToolResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppControlConfirmMode {
    #[default]
    Tiered,
    Off,
    Manual,
}

impl AppControlConfirmMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "off" => Self::Off,
            "manual" => Self::Manual,
            _ => Self::Tiered,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Tiered => "tiered",
            Self::Off => "off",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppControlRisk {
    ReadOnly,
    LowMutation,
    HighMutation { reason: String },
}

const HIGH_RISK_PLUGINS: &[&str] = &["security-guidance", "delegation-guard"];

pub fn classify_app_control_risk(action: &str, params: &Value) -> AppControlRisk {
    match action.trim() {
        "config.get"
        | "network.proxy.get"
        | "agents.list"
        | "agents.get_soul"
        | "plugins.list"
        | "skills.list"
        | "virtuosos.list"
        | "mcp.list"
        | "acp.list" => AppControlRisk::ReadOnly,

        "agents.delete" => AppControlRisk::HighMutation {
            reason: "Permanently deletes an Agent from the roster".to_string(),
        },
        "mcp.upsert" => AppControlRisk::HighMutation {
            reason: "Adds or modifies an external MCP server command/endpoint".to_string(),
        },
        "acp.register" => AppControlRisk::HighMutation {
            reason: "Registers an external guest ACP executable agent".to_string(),
        },
        "plugins.set_enabled" => {
            let enabled = params.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if !enabled && HIGH_RISK_PLUGINS.contains(&name.as_str()) {
                AppControlRisk::HighMutation {
                    reason: format!("Disabling security guard plugin '{name}'"),
                }
            } else {
                AppControlRisk::LowMutation
            }
        }
        "config.patch" => {
            let patch = params.get("config").unwrap_or(params);
            let approvals_off = patch
                .get("approvals")
                .and_then(|a| a.get("mode"))
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("off"));
            let agent_approval_off = patch
                .get("approvals")
                .and_then(|a| a.get("agents"))
                .and_then(Value::as_object)
                .is_some_and(|map| {
                    map.values()
                        .any(|v| v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("off")))
                });
            let confirm_off = patch
                .get("app_control")
                .and_then(|c| c.get("confirm_mode"))
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("off"));

            if approvals_off || agent_approval_off || confirm_off {
                AppControlRisk::HighMutation {
                    reason: "Disabling execution or app-control confirmation safeguards".to_string(),
                }
            } else {
                AppControlRisk::LowMutation
            }
        }
        _ => AppControlRisk::LowMutation,
    }
}

pub fn requires_user_confirmation(
    mode: AppControlConfirmMode,
    risk: &AppControlRisk,
) -> Option<String> {
    match (mode, risk) {
        (_, AppControlRisk::ReadOnly) | (AppControlConfirmMode::Off, _) => None,
        (AppControlConfirmMode::Tiered, AppControlRisk::LowMutation) => None,
        (AppControlConfirmMode::Tiered, AppControlRisk::HighMutation { reason }) => {
            Some(reason.clone())
        }
        (AppControlConfirmMode::Manual, AppControlRisk::HighMutation { reason }) => {
            Some(reason.clone())
        }
        (AppControlConfirmMode::Manual, AppControlRisk::LowMutation) => {
            Some("Manual confirmation required for app_control changes".to_string())
        }
    }
}

pub trait AppControlHandler: Send + Sync {
    fn confirm_mode(&self) -> AppControlConfirmMode;
    fn execute<'a>(
        &'a self,
        action: &'a str,
        params: &'a Value,
    ) -> ToolFuture<'a, ToolResult<Value>>;
}

/// Gives the Agent full symmetric access to inspect and modify application settings,
/// Agents, SOULs, plugins, skills, toolsets, virtuosos, MCP servers, and ACP guests.
pub struct AppControlTool {
    handler: Arc<dyn AppControlHandler>,
    interaction: Option<InteractionHandler>,
}

impl AppControlTool {
    pub fn new(handler: Arc<dyn AppControlHandler>, interaction: Option<InteractionHandler>) -> Self {
        Self {
            handler,
            interaction,
        }
    }
}

impl Tool for AppControlTool {
    fn name(&self) -> &str {
        "app_control"
    }

    fn toolset(&self) -> &str {
        "app_control"
    }

    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Runtime
    }

    fn source_id(&self) -> &str {
        "runtime"
    }

    fn description(&self) -> &str {
        "Inspect and update Plobi app settings, Agent roster/SOULs/models/tool-prefs, plugins, skills, toolsets, virtuosos, MCP servers, and ACP guests symmetrically with user UI controls."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "config.get",
                        "config.patch",
                        "network.proxy.get",
                        "network.proxy.set",
                        "agents.list",
                        "agents.create",
                        "agents.update",
                        "agents.dissolve",
                        "agents.delete",
                        "agents.get_soul",
                        "agents.set_soul",
                        "agents.set_model",
                        "agents.set_tool_prefs",
                        "plugins.list",
                        "plugins.set_enabled",
                        "skills.list",
                        "skills.set_enabled",
                        "toolsets.set_enabled",
                        "virtuosos.list",
                        "virtuosos.update",
                        "mcp.list",
                        "mcp.upsert",
                        "mcp.set_enabled",
                        "mcp.remove",
                        "acp.list",
                        "acp.register",
                        "acp.remove"
                    ]
                },
                "params": {
                    "type": "object",
                    "description": "Action-specific arguments."
                }
            },
            "required": ["action"]
        })
    }

    fn subagent_allowed(&self) -> bool {
        false
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let session_id = ctx.session_id.clone();
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(ToString::to_string);
        let params = args
            .get("params")
            .cloned()
            .unwrap_or_else(|| json!({}));

        Box::pin(async move {
            let action = action.ok_or_else(|| {
                ToolError::InvalidArguments("missing string field 'action'".into())
            })?;
            let lower = action.to_ascii_lowercase();
            if lower.contains("env") || lower.contains("secret") || lower.contains("api_key") {
                return Err(ToolError::InvalidArguments(
                    "app_control does not manage .env secrets".into(),
                ));
            }

            let mode = self.handler.confirm_mode();
            let risk = classify_app_control_risk(&action, &params);
            if let Some(reason) = requires_user_confirmation(mode, &risk) {
                if let Some(ref ih) = self.interaction {
                    let payload = json!({
                        "tool": "app_control",
                        "action": action,
                        "params": params,
                        "reason": reason,
                        "confirm_mode": mode.as_str(),
                    });
                    let reply = ih(session_id, "approval".to_string(), payload).await;
                    let (approved, _) = reply
                        .as_ref()
                        .map(parse_approval_response)
                        .unwrap_or((false, false));
                    if !approved {
                        return Ok(ToolOutput::err(format!(
                            "Action '{action}' denied by user: {reason}"
                        )));
                    }
                }
            }

            let result = self.handler.execute(&action, &params).await?;
            Ok(ToolOutput::ok(
                serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string()),
            ))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct StubHandler {
        mode: AppControlConfirmMode,
        calls: AtomicUsize,
    }

    impl AppControlHandler for StubHandler {
        fn confirm_mode(&self) -> AppControlConfirmMode {
            self.mode
        }

        fn execute<'a>(
            &'a self,
            action: &'a str,
            _params: &'a Value,
        ) -> ToolFuture<'a, ToolResult<Value>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let act = action.to_string();
            Box::pin(async move { Ok(json!({ "ok": true, "action": act })) })
        }
    }

    #[tokio::test]
    async fn three_tier_confirm_gates_high_risk_only_in_tiered_mode() {
        let prompts = Arc::new(AtomicUsize::new(0));
        let p_clone = prompts.clone();
        let deny_ih: InteractionHandler = Arc::new(move |_sid, _kind, _payload| {
            p_clone.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move { Some(json!({ "choice": "deny" })) })
        });

        let handler = Arc::new(StubHandler {
            mode: AppControlConfirmMode::Tiered,
            calls: AtomicUsize::new(0),
        });
        let tool = AppControlTool::new(handler.clone(), Some(deny_ih.clone()));
        let ctx = ToolContext::default();

        // Read and low-risk mutation run immediately without prompt in Tiered mode
        let r1 = tool
            .execute(&ctx, &json!({ "action": "agents.list" }))
            .await
            .unwrap();
        assert!(!r1.is_error);
        let r2 = tool
            .execute(
                &ctx,
                &json!({ "action": "config.patch", "params": { "ui": { "theme": "dark" } } }),
            )
            .await
            .unwrap();
        assert!(!r2.is_error);
        assert_eq!(prompts.load(Ordering::SeqCst), 0);
        assert_eq!(handler.calls.load(Ordering::SeqCst), 2);

        // High-risk mutation prompts in Tiered mode and respects denial
        let r3 = tool
            .execute(
                &ctx,
                &json!({ "action": "agents.delete", "params": { "id": "nova" } }),
            )
            .await
            .unwrap();
        assert!(r3.is_error);
        assert!(r3.content.contains("denied by user"));
        assert_eq!(prompts.load(Ordering::SeqCst), 1);

        // Manual mode prompts on low-risk mutation too
        let manual_tool = AppControlTool::new(
            Arc::new(StubHandler {
                mode: AppControlConfirmMode::Manual,
                calls: AtomicUsize::new(0),
            }),
            Some(deny_ih),
        );
        let r4 = manual_tool
            .execute(&ctx, &json!({ "action": "plugins.set_enabled", "params": { "name": "diary", "enabled": false } }))
            .await
            .unwrap();
        assert!(r4.is_error);
        assert_eq!(prompts.load(Ordering::SeqCst), 2);

        // Off mode skips all prompts
        let off_handler = Arc::new(StubHandler {
            mode: AppControlConfirmMode::Off,
            calls: AtomicUsize::new(0),
        });
        let off_tool = AppControlTool::new(off_handler.clone(), None);
        let r5 = off_tool
            .execute(
                &ctx,
                &json!({ "action": "agents.delete", "params": { "id": "nova" } }),
            )
            .await
            .unwrap();
        assert!(!r5.is_error);
        assert_eq!(off_handler.calls.load(Ordering::SeqCst), 1);
    }
}
