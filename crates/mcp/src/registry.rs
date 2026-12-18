use crate::types::{McpError, McpResult, McpServerConfig};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct McpRegistry {
    #[serde(default)]
    servers: BTreeMap<String, McpServerConfig>,
}

impl McpRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(path: &Path) -> McpResult<Self> {
        if !path.exists() {
            return Ok(Self::new());
        }
        let raw = std::fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, path: &Path) -> McpResult<()> {
        let bytes = serde_json::to_vec_pretty(self)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), &bytes)
            .map_err(McpError::Storage)?;
        Ok(())
    }

    /// Persists all servers whose name does not start with `prefix` (keeping ephemeral plugin servers out of user config).
    pub fn save_excluding_prefix(&self, path: &Path, prefix: &str) -> McpResult<()> {
        let filtered = McpRegistry {
            servers: self
                .servers
                .iter()
                .filter(|(k, _)| !k.starts_with(prefix))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
        };
        filtered.save(path)
    }

    pub fn upsert(&mut self, config: McpServerConfig) {
        self.servers.insert(config.name.clone(), config);
    }

    pub fn remove(&mut self, name: &str) -> Option<McpServerConfig> {
        self.servers.remove(name)
    }

    pub fn get(&self, name: &str) -> Option<&McpServerConfig> {
        self.servers.get(name)
    }

    pub fn enabled_servers(&self) -> Vec<&McpServerConfig> {
        self.servers.values().filter(|s| s.enabled).collect()
    }

    pub fn list_all(&self) -> Vec<&McpServerConfig> {
        self.servers.values().collect()
    }
}
