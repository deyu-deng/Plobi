use crate::fs_tools::{EditFileTool, ListDirTool, ReadFileTool, WriteFileTool};
use crate::memory_tool::MemoryUpdateTool;
use crate::search_tools::GrepSearchTool;
use crate::shell_tool::RunCommandTool;
use crate::types::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use plobi_providers::ToolDefinition;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Default)]
pub struct ToolRegistry {
    tools: BTreeMap<String, Arc<dyn Tool>>,
}

impl ToolRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates a registry pre-populated with Plobi's core built-in tools.
    pub fn with_builtins() -> Self {
        let mut reg = Self::new();
        reg.register(Arc::new(ReadFileTool));
        reg.register(Arc::new(WriteFileTool));
        reg.register(Arc::new(EditFileTool));
        reg.register(Arc::new(ListDirTool));
        reg.register(Arc::new(GrepSearchTool));
        reg.register(Arc::new(RunCommandTool));
        reg.register(Arc::new(MemoryUpdateTool));
        reg
    }

    pub fn register(&mut self, tool: Arc<dyn Tool>) {
        self.tools.insert(tool.name().to_string(), tool);
    }

    pub fn get(&self, name: &str) -> Option<Arc<dyn Tool>> {
        self.tools.get(name).cloned()
    }

    pub fn list_definitions(&self, toolsets: Option<&[&str]>) -> Vec<ToolDefinition> {
        self.tools
            .values()
            .filter(|t| match toolsets {
                None => true,
                Some(allowed) => allowed.contains(&t.toolset()),
            })
            .map(|t| t.definition())
            .collect()
    }

    pub fn dispatch(&self, ctx: &ToolContext, name: &str, args: &Value) -> ToolResult<ToolOutput> {
        let tool = self
            .get(name)
            .ok_or_else(|| ToolError::NotFound(name.to_string()))?;
        tool.execute(ctx, args)
    }

    pub fn len(&self) -> usize {
        self.tools.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tools.is_empty()
    }
}
