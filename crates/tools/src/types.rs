use plobi_providers::ToolDefinition;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use thiserror::Error;

pub type ToolFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Error)]
pub enum ToolError {
    #[error("tool '{0}' not found")]
    NotFound(String),
    #[error("invalid arguments: {0}")]
    InvalidArguments(String),
    #[error("execution error: {0}")]
    Execution(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

pub type ToolResult<T> = Result<T, ToolError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOrigin {
    Builtin,
    Runtime,
    Mcp,
    Plugin,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDescriptor {
    pub name: String,
    pub toolset: String,
    pub origin: ToolOrigin,
    pub source_id: String,
    pub description: String,
    pub parameters: Value,
    pub requires_approval: bool,
    pub subagent_allowed: bool,
}

impl ToolDescriptor {
    pub fn to_definition(&self) -> ToolDefinition {
        ToolDefinition {
            name: self.name.clone(),
            description: self.description.clone(),
            parameters: self.parameters.clone(),
        }
    }
}

fn normalized_set<'a>(items: impl IntoIterator<Item = &'a str>) -> BTreeSet<String> {
    items
        .into_iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Declarative filter applied uniformly across built-in, runtime, MCP, and plugin tools.
#[derive(Debug, Clone, Default)]
pub struct ToolFilter {
    pub allowed_toolsets: Option<BTreeSet<String>>,
    pub disabled_toolsets: BTreeSet<String>,
    pub blocked_tools: BTreeSet<String>,
    pub subagent_leaf_only: bool,
}

impl ToolFilter {
    pub fn matches(&self, desc: &ToolDescriptor) -> bool {
        if self.blocked_tools.contains(&desc.name) {
            return false;
        }
        if self.subagent_leaf_only && !desc.subagent_allowed {
            return false;
        }

        let toolset = desc.toolset.to_ascii_lowercase();
        let source = desc.source_id.to_ascii_lowercase();
        if !self.disabled_toolsets.is_empty() {
            let disabled = normalized_set(self.disabled_toolsets.iter().map(String::as_str));
            if disabled.contains(&toolset)
                || disabled.contains(&source)
                || (toolset == "filesystem" && disabled.contains("file"))
            {
                return false;
            }
        }

        if let Some(ref allowed_raw) = self.allowed_toolsets {
            let allowed = normalized_set(allowed_raw.iter().map(String::as_str));
            let matched = allowed.contains(&toolset)
                || allowed.contains(&source)
                || (toolset == "filesystem" && allowed.contains("file"))
                || (toolset == "file" && allowed.contains("filesystem"));
            if !matched {
                return false;
            }
        }

        true
    }
}

#[derive(Debug, Clone)]
pub struct ToolContext {
    pub workspace_root: PathBuf,
    pub plobi_home: Option<PathBuf>,
    pub session_id: String,
    pub agent_id: String,
    pub spawn_depth: usize,
}

impl Default for ToolContext {
    fn default() -> Self {
        Self {
            workspace_root: PathBuf::from("."),
            plobi_home: None,
            session_id: String::new(),
            agent_id: "default".to_string(),
            spawn_depth: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolOutput {
    pub content: String,
    pub is_error: bool,
}

impl ToolOutput {
    pub fn ok(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: false,
        }
    }

    pub fn err(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: true,
        }
    }
}

/// Unified asynchronous tool interface for built-in, runtime, MCP, and plugin tools.
pub trait Tool: Send + Sync {
    fn name(&self) -> &str;
    fn toolset(&self) -> &str {
        "core"
    }
    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Builtin
    }
    fn source_id(&self) -> &str {
        "builtin"
    }
    fn description(&self) -> &str;
    fn parameters_schema(&self) -> Value;
    fn requires_approval(&self) -> bool {
        false
    }
    fn subagent_allowed(&self) -> bool {
        true
    }
    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>>;

    fn descriptor(&self) -> ToolDescriptor {
        ToolDescriptor {
            name: self.name().to_string(),
            toolset: self.toolset().to_string(),
            origin: self.origin(),
            source_id: self.source_id().to_string(),
            description: self.description().to_string(),
            parameters: self.parameters_schema(),
            requires_approval: self.requires_approval(),
            subagent_allowed: self.subagent_allowed(),
        }
    }

    fn definition(&self) -> ToolDefinition {
        self.descriptor().to_definition()
    }
}

/// Ergonomic synchronous subset implemented by local filesystem/shell/memory/skill tools.
pub trait SyncTool: Send + Sync {
    fn name(&self) -> &str;
    fn toolset(&self) -> &str {
        "core"
    }
    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Builtin
    }
    fn source_id(&self) -> &str {
        "builtin"
    }
    fn description(&self) -> &str;
    fn parameters_schema(&self) -> Value;
    fn requires_approval(&self) -> bool {
        false
    }
    fn subagent_allowed(&self) -> bool {
        true
    }
    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput>;
}

impl<T: SyncTool> Tool for T {
    fn name(&self) -> &str {
        SyncTool::name(self)
    }

    fn toolset(&self) -> &str {
        SyncTool::toolset(self)
    }

    fn origin(&self) -> ToolOrigin {
        SyncTool::origin(self)
    }

    fn source_id(&self) -> &str {
        SyncTool::source_id(self)
    }

    fn description(&self) -> &str {
        SyncTool::description(self)
    }

    fn parameters_schema(&self) -> Value {
        SyncTool::parameters_schema(self)
    }

    fn requires_approval(&self) -> bool {
        SyncTool::requires_approval(self)
    }

    fn subagent_allowed(&self) -> bool {
        SyncTool::subagent_allowed(self)
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let res = self.execute_sync(ctx, args);
        Box::pin(async move { res })
    }
}

/// Dynamic external tool provider (MCP servers, plugins, etc.) mounted into `ToolRegistry`.
pub trait ToolSource: Send + Sync {
    fn source_id(&self) -> &str;
    fn list_descriptors(&self) -> Vec<ToolDescriptor>;
    fn owns_tool(&self, name: &str) -> bool {
        self.list_descriptors().iter().any(|d| d.name == name)
    }
    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        name: &'a str,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>>;
}
