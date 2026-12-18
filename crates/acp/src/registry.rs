use crate::types::{AcpAgentEntry, AcpError, AcpResult};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct AcpRegistry {
    #[serde(default)]
    agents: BTreeMap<String, AcpAgentEntry>,
}

impl AcpRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(path: &Path) -> AcpResult<Self> {
        if !path.exists() {
            return Ok(Self::new());
        }
        let raw = std::fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, path: &Path) -> AcpResult<()> {
        let bytes = serde_json::to_vec_pretty(self)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), &bytes)
            .map_err(AcpError::Storage)?;
        Ok(())
    }

    /// Persists ACP agents while omitting ephemeral entries (e.g. `plugin:` backends).
    pub fn save_excluding_prefix(&self, path: &Path, prefix: &str) -> AcpResult<()> {
        let filtered = AcpRegistry {
            agents: self
                .agents
                .iter()
                .filter(|(k, _)| !k.starts_with(prefix))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
        };
        filtered.save(path)
    }

    pub fn register(&mut self, entry: AcpAgentEntry) {
        self.agents.insert(entry.id.clone(), entry);
    }

    pub fn remove(&mut self, id: &str) -> Option<AcpAgentEntry> {
        self.agents.remove(id)
    }

    pub fn get(&self, id: &str) -> AcpResult<&AcpAgentEntry> {
        self.agents
            .get(id)
            .ok_or_else(|| AcpError::NotFound(id.to_string()))
    }

    pub fn find_by_capability(&self, capability: &str) -> Vec<&AcpAgentEntry> {
        self.agents
            .values()
            .filter(|a| a.enabled && a.capabilities.iter().any(|c| c == capability))
            .collect()
    }

    pub fn list(&self) -> Vec<&AcpAgentEntry> {
        self.agents.values().collect()
    }
}
