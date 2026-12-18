use crate::types::{LlmProvider, ProviderError, ProviderResult};
use std::collections::BTreeMap;
use std::sync::Arc;

/// Registry holding configured LLM providers by ID.
#[derive(Clone, Default)]
pub struct ProviderRegistry {
    providers: BTreeMap<String, Arc<dyn LlmProvider>>,
    default_provider_id: Option<String>,
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replaces the entire registry contents in place (used for runtime hot-reload).
    pub fn replace_from(&mut self, other: Self) {
        self.providers = other.providers;
        self.default_provider_id = other.default_provider_id;
    }

    pub fn register(&mut self, provider: Arc<dyn LlmProvider>) {
        let id = provider.id().to_string();
        if self.default_provider_id.is_none() {
            self.default_provider_id = Some(id.clone());
        }
        self.providers.insert(id, provider);
    }

    pub fn set_default(&mut self, id: impl Into<String>) -> ProviderResult<()> {
        let id = id.into();
        if !self.providers.contains_key(&id) {
            return Err(ProviderError::NotFound(id));
        }
        self.default_provider_id = Some(id);
        Ok(())
    }

    pub fn default_id(&self) -> Option<&str> {
        self.default_provider_id.as_deref()
    }

    pub fn get(&self, id: &str) -> ProviderResult<Arc<dyn LlmProvider>> {
        self.providers
            .get(id)
            .cloned()
            .ok_or_else(|| ProviderError::NotFound(id.to_string()))
    }

    pub fn default_provider(&self) -> ProviderResult<Arc<dyn LlmProvider>> {
        let id = self
            .default_provider_id
            .as_deref()
            .ok_or_else(|| ProviderError::NotFound("default".to_string()))?;
        self.get(id)
    }

    pub fn list_ids(&self) -> Vec<String> {
        self.providers.keys().cloned().collect()
    }
}
