use crate::fs_tools::{EditFileTool, ListDirTool, ReadFileTool, WriteFileTool};
use crate::memory_tool::MemoryUpdateTool;
use crate::search_tools::GrepSearchTool;
use crate::shell_tool::RunCommandTool;
use crate::skill_tool::ReadSkillTool;
use crate::types::{Tool, ToolContext, ToolDescriptor, ToolError, ToolFilter, ToolOutput, ToolResult, ToolSource};
use plobi_providers::ToolDefinition;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Arc, RwLock};

/// Unified tool registry shared across built-in tools, runtime tools, MCP sources, and plugins.
/// Uses `std::sync::RwLock` so lock guards are dropped before any `.await`.
#[derive(Default)]
pub struct ToolRegistry {
    tools: RwLock<BTreeMap<String, Arc<dyn Tool>>>,
    sources: RwLock<BTreeMap<String, Arc<dyn ToolSource>>>,
}

impl ToolRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates a registry pre-populated with Plobi's core built-in tools.
    pub fn with_builtins() -> Self {
        let reg = Self::new();
        reg.register(Arc::new(ReadFileTool));
        reg.register(Arc::new(WriteFileTool));
        reg.register(Arc::new(EditFileTool));
        reg.register(Arc::new(ListDirTool));
        reg.register(Arc::new(GrepSearchTool));
        reg.register(Arc::new(RunCommandTool));
        reg.register(Arc::new(MemoryUpdateTool));
        reg.register(Arc::new(ReadSkillTool));
        reg
    }

    pub fn register(&self, tool: Arc<dyn Tool>) {
        if let Ok(mut guard) = self.tools.write() {
            guard.insert(tool.name().to_string(), tool);
        }
    }

    pub fn unregister(&self, name: &str) -> bool {
        self.tools
            .write()
            .ok()
            .and_then(|mut g| g.remove(name))
            .is_some()
    }

    pub fn register_source(&self, source: Arc<dyn ToolSource>) {
        if let Ok(mut guard) = self.sources.write() {
            guard.insert(source.source_id().to_string(), source);
        }
    }

    pub fn unregister_source(&self, source_id: &str) -> bool {
        self.sources
            .write()
            .ok()
            .and_then(|mut g| g.remove(source_id))
            .is_some()
    }

    pub fn get(&self, name: &str) -> Option<Arc<dyn Tool>> {
        self.tools.read().ok().and_then(|g| g.get(name).cloned())
    }

    pub fn descriptor_for(&self, name: &str) -> Option<ToolDescriptor> {
        if let Some(tool) = self.get(name) {
            return Some(tool.descriptor());
        }
        let sources: Vec<Arc<dyn ToolSource>> = self
            .sources
            .read()
            .ok()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        for src in sources {
            if let Some(desc) = src.list_descriptors().into_iter().find(|d| d.name == name) {
                return Some(desc);
            }
        }
        None
    }

    pub fn list_descriptors(&self, filter: Option<&ToolFilter>) -> Vec<ToolDescriptor> {
        let mut by_name: BTreeMap<String, ToolDescriptor> = BTreeMap::new();
        if let Ok(guard) = self.tools.read() {
            for tool in guard.values() {
                let desc = tool.descriptor();
                if filter.is_none_or(|f| f.matches(&desc)) {
                    by_name.insert(desc.name.clone(), desc);
                }
            }
        }
        let sources: Vec<Arc<dyn ToolSource>> = self
            .sources
            .read()
            .ok()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        for src in sources {
            for desc in src.list_descriptors() {
                if filter.is_none_or(|f| f.matches(&desc)) {
                    by_name.entry(desc.name.clone()).or_insert(desc);
                }
            }
        }
        by_name.into_values().collect()
    }

    pub fn list_definitions(&self, toolsets: Option<&[&str]>) -> Vec<ToolDefinition> {
        let filter = toolsets.map(|allowed| ToolFilter {
            allowed_toolsets: Some(allowed.iter().map(|s| (*s).to_string()).collect()),
            ..Default::default()
        });
        self.list_descriptors(filter.as_ref())
            .into_iter()
            .map(|d| d.to_definition())
            .collect()
    }

    pub fn list_definitions_filtered(&self, filter: &ToolFilter) -> Vec<ToolDefinition> {
        self.list_descriptors(Some(filter))
            .into_iter()
            .map(|d| d.to_definition())
            .collect()
    }

    pub async fn dispatch(
        &self,
        ctx: &ToolContext,
        name: &str,
        args: &Value,
    ) -> ToolResult<ToolOutput> {
        if let Some(tool) = self.get(name) {
            return tool.execute(ctx, args).await;
        }
        let sources: Vec<Arc<dyn ToolSource>> = self
            .sources
            .read()
            .ok()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        for src in sources {
            if src.owns_tool(name) {
                return src.execute(ctx, name, args).await;
            }
        }
        Err(ToolError::NotFound(name.to_string()))
    }

    pub fn len(&self) -> usize {
        self.list_descriptors(None).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}
