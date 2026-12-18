use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use thiserror::Error;

pub const JSONRPC_VERSION: &str = "2.0";

#[derive(Debug, Error)]
pub enum McpError {
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("server '{0}' not found")]
    ServerNotFound(String),
    #[error("invalid mcp tool name '{0}'")]
    InvalidToolName(String),
    #[error("rpc error ({code}): {message}")]
    Rpc { code: i64, message: String },
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("storage error: {0}")]
    Storage(String),
}

pub type McpResult<T> = Result<T, McpError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Value,
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

impl JsonRpcRequest {
    pub fn new(id: impl Into<Value>, method: impl Into<String>, params: Option<Value>) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION.to_string(),
            id: id.into(),
            method: method.into(),
            params,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "transport", rename_all = "snake_case")]
pub enum McpTransport {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    StreamableHttp {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct McpServerConfig {
    pub name: String,
    #[serde(flatten)]
    pub transport: McpTransport,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct McpToolSpec {
    pub server: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

impl McpToolSpec {
    /// Returns the collision-safe namespaced tool name (`mcp__<server>__<tool>`).
    pub fn namespaced_name(&self) -> String {
        format!("mcp__{}__{}", self.server, self.name)
    }
}

/// Splits a namespaced MCP tool name (`mcp__<server>__<tool>`) into `(server, tool)`.
pub fn parse_namespaced_tool(full_name: &str) -> McpResult<(String, String)> {
    let rest = full_name
        .strip_prefix("mcp__")
        .ok_or_else(|| McpError::InvalidToolName(full_name.to_string()))?;
    let (server, tool) = rest
        .split_once("__")
        .ok_or_else(|| McpError::InvalidToolName(full_name.to_string()))?;
    if server.is_empty() || tool.is_empty() {
        return Err(McpError::InvalidToolName(full_name.to_string()));
    }
    Ok((server.to_string(), tool.to_string()))
}

/// Shared MCP `initialize` params payload.
pub fn initialize_params(client_name: &str, client_version: &str) -> Value {
    json!({
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {
            "name": client_name,
            "version": client_version
        }
    })
}

/// Shared parser normalizing `tools/list` JSON results into `Vec<McpToolSpec>`.
pub fn parse_tools_list_result(server_name: &str, result: &Value) -> Vec<McpToolSpec> {
    let mut specs = Vec::new();
    if let Some(arr) = result.get("tools").and_then(Value::as_array) {
        for item in arr {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            if name.is_empty() {
                continue;
            }
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let input_schema = item
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object" }));
            specs.push(McpToolSpec {
                server: server_name.to_string(),
                name,
                description,
                input_schema,
            });
        }
    }
    specs
}
