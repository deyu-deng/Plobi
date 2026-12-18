use crate::http::McpHttpClient;
use crate::registry::McpRegistry;
use crate::stdio::McpStdioClient;
use crate::types::{
    parse_namespaced_tool, McpError, McpResult, McpServerConfig, McpToolSpec, McpTransport,
};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::RwLock;

/// Coordinates registered MCP servers, discovered tool caches, and on-demand stdio execution.
/// Uses `std::sync::RwLock` internally so guards are never held across `.await` points.
#[derive(Debug, Default)]
pub struct McpManager {
    registry: RwLock<McpRegistry>,
    tool_cache: RwLock<BTreeMap<String, Vec<McpToolSpec>>>,
}

impl McpManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_registry(registry: McpRegistry) -> Self {
        Self {
            registry: RwLock::new(registry),
            tool_cache: RwLock::new(BTreeMap::new()),
        }
    }

    pub fn load_from(path: &Path) -> McpResult<Self> {
        Ok(Self::with_registry(McpRegistry::load(path)?))
    }

    pub fn save_to(&self, path: &Path) -> McpResult<()> {
        let reg = self
            .registry
            .read()
            .map_err(|_| McpError::Storage("mcp registry lock poisoned".into()))?;
        reg.save(path)
    }

    /// Saves user-configured MCP servers while omitting ephemeral `plugin:` entries.
    pub fn save_user_servers_to(&self, path: &Path) -> McpResult<()> {
        let reg = self
            .registry
            .read()
            .map_err(|_| McpError::Storage("mcp registry lock poisoned".into()))?;
        reg.save_excluding_prefix(path, "plugin:")
    }

    /// Reloads persistent MCP servers from `path` (dropping cached tool specs).
    pub fn reload_from(&self, path: &Path) -> McpResult<()> {
        let fresh = McpRegistry::load(path)?;
        if let Ok(mut reg) = self.registry.write() {
            *reg = fresh;
        }
        if let Ok(mut cache) = self.tool_cache.write() {
            cache.clear();
        }
        Ok(())
    }

    pub fn upsert_server(&self, config: McpServerConfig) {
        let name = config.name.clone();
        if let Ok(mut reg) = self.registry.write() {
            reg.upsert(config);
        }
        // Invalidate cached tools when a server definition changes.
        if let Ok(mut cache) = self.tool_cache.write() {
            cache.remove(&name);
        }
    }

    pub fn remove_server(&self, name: &str) -> Option<McpServerConfig> {
        let removed = self.registry.write().ok().and_then(|mut r| r.remove(name));
        if let Ok(mut cache) = self.tool_cache.write() {
            cache.remove(name);
        }
        removed
    }

    pub fn set_server_enabled(&self, name: &str, enabled: bool) -> bool {
        let updated = if let Ok(mut reg) = self.registry.write() {
            if let Some(existing) = reg.get(name).cloned() {
                let mut next = existing;
                next.enabled = enabled;
                reg.upsert(next);
                true
            } else {
                false
            }
        } else {
            false
        };
        if updated && !enabled {
            if let Ok(mut cache) = self.tool_cache.write() {
                cache.remove(name);
            }
        }
        updated
    }

    pub fn get_server(&self, name: &str) -> Option<McpServerConfig> {
        self.registry
            .read()
            .ok()
            .and_then(|r| r.get(name).cloned())
    }

    pub fn list_servers(&self) -> Vec<McpServerConfig> {
        self.registry
            .read()
            .map(|r| r.list_all().into_iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn cached_tools_for(&self, server_name: &str) -> Option<Vec<McpToolSpec>> {
        self.tool_cache
            .read()
            .ok()
            .and_then(|c| c.get(server_name).cloned())
    }

    /// Manually seeds or replaces cached tool specs for a server (useful for tests/preloading).
    pub fn set_cached_tools(&self, server_name: impl Into<String>, specs: Vec<McpToolSpec>) {
        if let Ok(mut cache) = self.tool_cache.write() {
            cache.insert(server_name.into(), specs);
        }
    }

    /// Returns cached tool specs across all currently enabled servers.
    pub fn list_tool_specs(&self) -> Vec<McpToolSpec> {
        let enabled_names: Vec<String> = self
            .registry
            .read()
            .map(|r| r.enabled_servers().into_iter().map(|s| s.name.clone()).collect())
            .unwrap_or_default();

        let Ok(cache) = self.tool_cache.read() else {
            return Vec::new();
        };

        let mut out = Vec::new();
        for name in enabled_names {
            if let Some(specs) = cache.get(&name) {
                out.extend(specs.iter().cloned());
            }
        }
        out
    }

    /// Spawns/probes an MCP server, lists its tools, updates the cache if still registered,
    /// and cleanly shuts down the probe process.
    pub async fn probe_server(&self, cfg: &McpServerConfig) -> McpResult<Vec<McpToolSpec>> {
        let specs = match &cfg.transport {
            McpTransport::Stdio { command, args, env } => {
                let mut client = McpStdioClient::spawn(&cfg.name, command, args, env)?;
                let res = async {
                    client
                        .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
                        .await?;
                    client.list_tools().await
                }
                .await;
                client.shutdown().await;
                res?
            }
            McpTransport::StreamableHttp { url, headers } => {
                let mut client = McpHttpClient::new(&cfg.name, url, headers.clone())?;
                client
                    .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
                    .await?;
                client.list_tools().await?
            }
        };

        if self.get_server(&cfg.name).is_some() {
            if let Ok(mut cache) = self.tool_cache.write() {
                cache.insert(cfg.name.clone(), specs.clone());
            }
        }
        Ok(specs)
    }

    /// Executes a namespaced MCP tool (`mcp__<server>__<tool>`) on demand.
    pub async fn call_namespaced_tool(&self, full_name: &str, arguments: Value) -> McpResult<Value> {
        let (server_name, tool_name) = parse_namespaced_tool(full_name)?;
        let cfg = self
            .get_server(&server_name)
            .ok_or_else(|| McpError::ServerNotFound(server_name.clone()))?;
        if !cfg.enabled {
            return Err(McpError::Protocol(format!(
                "MCP server '{}' is disabled",
                server_name
            )));
        }

        match &cfg.transport {
            McpTransport::Stdio { command, args, env } => {
                let mut client = McpStdioClient::spawn(&cfg.name, command, args, env)?;
                let res = async {
                    client
                        .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
                        .await?;
                    client.call_tool(&tool_name, arguments).await
                }
                .await;
                client.shutdown().await;
                res
            }
            McpTransport::StreamableHttp { url, headers } => {
                let mut client = McpHttpClient::new(&cfg.name, url, headers.clone())?;
                client
                    .initialize("plobi-desktop", env!("CARGO_PKG_VERSION"))
                    .await?;
                client.call_tool(&tool_name, arguments).await
            }
        }
    }
}

/// Normalizes an MCP `tools/call` JSON result into `(ok, text)`.
pub fn extract_tool_output_text(result: &Value) -> (bool, String) {
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    if let Some(items) = result.get("content").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for item in items {
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                parts.push(text.to_string());
            } else {
                parts.push(item.to_string());
            }
        }
        return (!is_error, parts.join("\n"));
    }

    (!is_error, result.to_string())
}
