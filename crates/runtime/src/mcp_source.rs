use plobi_mcp::{extract_tool_output_text, McpManager};
use plobi_tools::{
    ToolContext, ToolDescriptor, ToolFuture, ToolOrigin, ToolOutput, ToolResult, ToolSource,
};
use serde_json::Value;
use std::sync::Arc;

/// Bridges external MCP servers from `McpManager` into the unified `ToolRegistry`.
pub struct McpToolSource {
    mcp: Arc<McpManager>,
}

impl McpToolSource {
    pub fn new(mcp: Arc<McpManager>) -> Self {
        Self { mcp }
    }
}

impl ToolSource for McpToolSource {
    fn source_id(&self) -> &str {
        "mcp"
    }

    fn list_descriptors(&self) -> Vec<ToolDescriptor> {
        self.mcp
            .list_tool_specs()
            .into_iter()
            .map(|spec| {
                let source = format!("mcp:{}", spec.server);
                ToolDescriptor {
                    name: spec.namespaced_name(),
                    toolset: source.clone(),
                    origin: ToolOrigin::Mcp,
                    source_id: source,
                    description: spec.description,
                    parameters: spec.input_schema,
                    requires_approval: false,
                    subagent_allowed: true,
                }
            })
            .collect()
    }

    fn owns_tool(&self, name: &str) -> bool {
        name.starts_with("mcp__")
    }

    fn execute<'a>(
        &'a self,
        _ctx: &'a ToolContext,
        name: &'a str,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let name = name.to_string();
        let arguments = args.clone();
        Box::pin(async move {
            match self.mcp.call_namespaced_tool(&name, arguments).await {
                Ok(val) => {
                    let (ok, content) = extract_tool_output_text(&val);
                    Ok(ToolOutput {
                        content,
                        is_error: !ok,
                    })
                }
                Err(err) => Ok(ToolOutput::err(format!("MCP tool error: {err}"))),
            }
        })
    }
}
