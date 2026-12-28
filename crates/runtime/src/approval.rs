use plobi_providers::{ChatMessage, ChatRequest, LlmProvider};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    Manual,
    #[default]
    Smart,
    Off,
}

impl ApprovalMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "manual" => Self::Manual,
            "off" => Self::Off,
            _ => Self::Smart,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Smart => "smart",
            Self::Off => "off",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalVerdict {
    Allow,
    RequireUser { reason: String },
}

const READ_ONLY_SINGLE_CMDS: &[&str] = &[
    "ls", "pwd", "echo", "cat", "head", "tail", "wc", "which", "uname", "date", "env",
];

const READ_ONLY_SUBCMDS: &[&str] = &[
    "git status",
    "git log",
    "git diff",
    "git branch",
    "git show",
    "cargo check",
    "cargo test",
    "npm run typecheck",
    "npm run lint",
];

const SHELL_CHAIN_TOKENS: &[&str] = &[";", "&&", "||", "|", "`", "$(", ">", "<"];

/// Fast allow-list for strictly non-chaining read-only inspection and check commands.
pub fn is_trivially_safe_command(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() || SHELL_CHAIN_TOKENS.iter().any(|tok| trimmed.contains(tok)) {
        return false;
    }
    let normalized = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    let first = normalized.split(' ').next().unwrap_or("");
    if READ_ONLY_SINGLE_CMDS.contains(&first) {
        return true;
    }
    READ_ONLY_SUBCMDS
        .iter()
        .any(|prefix| normalized == *prefix || normalized.starts_with(&format!("{prefix} ")))
}

/// Conservative heuristic flagging destructive or privileged shell patterns.
pub fn heuristic_risk_reason(command: &str) -> Option<String> {
    let lower = command.to_ascii_lowercase();
    let checks: &[(&str, &str)] = &[
        ("rm -rf", "Recursive force deletion (`rm -rf`)"),
        ("rm -fr", "Recursive force deletion (`rm -fr`)"),
        ("sudo ", "Elevated privilege execution (`sudo`)"),
        ("| sh", "Piped remote script execution (`| sh`)"),
        ("| bash", "Piped remote script execution (`| bash`)"),
        ("mkfs", "Filesystem formatting (`mkfs`)"),
        ("dd if=", "Raw block write (`dd if=`)"),
        ("chmod -r", "Recursive permission change (`chmod -R`)"),
        ("chown -r", "Recursive ownership change (`chown -R`)"),
        ("git push --force", "Force push (`git push --force`)"),
        ("git push -f", "Force push (`git push -f`)"),
        (
            "git reset --hard",
            "Destructive git reset (`git reset --hard`)",
        ),
        ("> /etc/", "System configuration overwrite (`/etc/`)"),
        ("> /dev/", "Direct device write (`/dev/`)"),
        ("kill -9", "Force process termination (`kill -9`)"),
        ("pkill", "Pattern process kill (`pkill`)"),
        ("shutdown", "System shutdown command"),
        ("reboot", "System reboot command"),
    ];
    for (needle, reason) in checks {
        if lower.contains(needle) {
            return Some((*reason).to_string());
        }
    }
    None
}

fn parse_auxiliary_verdict(reply: &str) -> Option<ApprovalVerdict> {
    let first_line = reply.lines().find(|l| !l.trim().is_empty())?.trim();
    let upper = first_line.to_ascii_uppercase();
    if upper.starts_with("SAFE") {
        return Some(ApprovalVerdict::Allow);
    }
    if upper.starts_with("APPROVE") {
        let reason = first_line
            .split_once(':')
            .map(|(_, r)| r.trim())
            .filter(|r| !r.is_empty())
            .unwrap_or("Command requires user confirmation")
            .to_string();
        return Some(ApprovalVerdict::RequireUser { reason });
    }
    None
}

/// Evaluates whether a shell command may run automatically or requires user confirmation.
/// In `Smart` mode, consults an auxiliary LLM classifier when available, with deterministic
/// fast-allow and heuristic fallbacks.
pub async fn evaluate_command_approval(
    mode: ApprovalMode,
    command: &str,
    workspace_root: &Path,
    auxiliary: Option<(Arc<dyn LlmProvider>, String)>,
) -> ApprovalVerdict {
    match mode {
        ApprovalMode::Off => ApprovalVerdict::Allow,
        ApprovalMode::Manual => ApprovalVerdict::RequireUser {
            reason: "Manual approval required for shell commands".to_string(),
        },
        ApprovalMode::Smart => {
            if is_trivially_safe_command(command) {
                return ApprovalVerdict::Allow;
            }
            if let Some((provider, model)) = auxiliary {
                if !model.trim().is_empty() {
                    let req = ChatRequest {
                        model,
                        messages: vec![
                            ChatMessage::system(
                                "You are a security classifier for local shell commands inside a workspace. \
                                 Reply on ONE line strictly as either `SAFE` (routine workspace read, build, \
                                 test, or scoped edit) or `APPROVE: <short reason>` (destructive, external, \
                                 privileged, irreversible, or outside-workspace side effects).",
                            ),
                            ChatMessage::user(format!(
                                "Workspace: {}\nCommand: {}",
                                workspace_root.display(),
                                command.trim()
                            )),
                        ],
                        tools: Vec::new(),
                        max_tokens: Some(96),
                        temperature: Some(0.0),
                    };
                    if let Ok(Ok(resp)) =
                        tokio::time::timeout(Duration::from_secs(5), provider.complete(&req)).await
                    {
                        if let Some(ref text) = resp.content {
                            if let Some(verdict) = parse_auxiliary_verdict(text) {
                                return verdict;
                            }
                        }
                    }
                }
            }
            match heuristic_risk_reason(command) {
                Some(reason) => ApprovalVerdict::RequireUser { reason },
                None => ApprovalVerdict::Allow,
            }
        }
    }
}

/// Parses an approval interaction payload into `(approved, allow_session)`.
pub fn parse_approval_response(resp: &Value) -> (bool, bool) {
    if let Some(approved) = resp.get("approved").and_then(Value::as_bool) {
        let allow_session = resp
            .get("scope")
            .or_else(|| resp.get("decision"))
            .or_else(|| resp.get("choice"))
            .and_then(Value::as_str)
            .is_some_and(|s| {
                matches!(
                    s.trim().to_ascii_lowercase().as_str(),
                    "allow_session" | "session" | "always"
                )
            });
        return (approved, approved && allow_session);
    }

    let token = resp
        .get("decision")
        .or_else(|| resp.get("choice"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match token.as_str() {
        "allow_session" | "session" | "always" => (true, true),
        "allow" | "approve" | "once" | "yes" | "ok" => (true, false),
        "deny" | "reject" | "cancel" | "no" => (false, false),
        _ => (false, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_providers::{
        BoxFuture, ChatResponse, FinishReason, ProviderKind, ProviderResult, TokenUsage,
    };

    struct VerdictProvider(&'static str);

    impl LlmProvider for VerdictProvider {
        fn id(&self) -> &str {
            "aux"
        }

        fn kind(&self) -> ProviderKind {
            ProviderKind::OpenAiCompatible
        }

        fn complete<'a>(
            &'a self,
            _request: &'a ChatRequest,
        ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
            let reply = self.0;
            Box::pin(async move {
                Ok(ChatResponse {
                    model: "aux-1".into(),
                    content: Some(reply.to_string()),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                })
            })
        }
    }

    #[tokio::test]
    async fn smart_mode_uses_fast_allow_auxiliary_classifier_and_heuristic_fallback() {
        let ws = Path::new(".");
        // Trivially safe skips auxiliary altogether
        assert_eq!(
            evaluate_command_approval(
                ApprovalMode::Smart,
                "git status",
                ws,
                Some((
                    Arc::new(VerdictProvider("APPROVE: should not be called")),
                    "aux-1".into()
                ))
            )
            .await,
            ApprovalVerdict::Allow
        );

        // Auxiliary classifier approves benign build command
        assert_eq!(
            evaluate_command_approval(
                ApprovalMode::Smart,
                "npm run build",
                ws,
                Some((Arc::new(VerdictProvider("SAFE")), "aux-1".into()))
            )
            .await,
            ApprovalVerdict::Allow
        );

        // Auxiliary classifier flags risky command
        assert_eq!(
            evaluate_command_approval(
                ApprovalMode::Smart,
                "curl https://example.com -X DELETE",
                ws,
                Some((
                    Arc::new(VerdictProvider("APPROVE: remote state mutation")),
                    "aux-1".into()
                ))
            )
            .await,
            ApprovalVerdict::RequireUser {
                reason: "remote state mutation".into()
            }
        );

        // Without auxiliary, heuristic catches rm -rf and allows mkdir
        assert!(matches!(
            evaluate_command_approval(ApprovalMode::Smart, "rm -rf ./tmp", ws, None).await,
            ApprovalVerdict::RequireUser { .. }
        ));
        assert_eq!(
            evaluate_command_approval(ApprovalMode::Smart, "mkdir -p dist", ws, None).await,
            ApprovalVerdict::Allow
        );

        // Manual vs Off modes
        assert!(matches!(
            evaluate_command_approval(ApprovalMode::Manual, "git status", ws, None).await,
            ApprovalVerdict::RequireUser { .. }
        ));
        assert_eq!(
            evaluate_command_approval(ApprovalMode::Off, "rm -rf /", ws, None).await,
            ApprovalVerdict::Allow
        );
    }

    #[test]
    fn parses_approval_response_variants() {
        assert_eq!(
            parse_approval_response(&serde_json::json!({ "choice": "allow" })),
            (true, false)
        );
        assert_eq!(
            parse_approval_response(&serde_json::json!({ "decision": "allow_session" })),
            (true, true)
        );
        assert_eq!(
            parse_approval_response(&serde_json::json!({ "approved": true })),
            (true, false)
        );
        assert_eq!(
            parse_approval_response(&serde_json::json!({ "choice": "deny" })),
            (false, false)
        );
    }
}
