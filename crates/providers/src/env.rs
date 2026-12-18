use crate::anthropic::AnthropicProvider;
use crate::openai::OpenAiCompatibleProvider;
use crate::registry::ProviderRegistry;
use crate::types::{ProviderConfig, ProviderKind};
use std::collections::BTreeMap;
use std::sync::Arc;

/// Builds a `ProviderRegistry` from environment variables (or a custom lookup closure).
///
/// Each provider activates when both its credential (or host for Ollama) and base URL are
/// supplied, keeping the crate free of hardcoded remote endpoints:
/// - `openai`: `OPENAI_API_KEY` + `OPENAI_BASE_URL` (+ optional `OPENAI_MODEL`)
/// - `anthropic`: `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL` (+ optional `ANTHROPIC_MODEL`)
/// - `deepseek`: `DEEPSEEK_API_KEY` + `DEEPSEEK_BASE_URL` (+ optional `DEEPSEEK_MODEL`)
/// - `openrouter`: `OPENROUTER_API_KEY` + `OPENROUTER_BASE_URL` (+ optional `OPENROUTER_MODEL`)
/// - `ollama`: `OLLAMA_BASE_URL` or `OLLAMA_HOST` (+ optional `OLLAMA_MODEL`)
pub fn build_registry_from_env<F>(get_var: F) -> ProviderRegistry
where
    F: Fn(&str) -> Option<String>,
{
    build_registry_from_env_with_client(get_var, None)
}

/// Builds a `ProviderRegistry` using an optional preconfigured `reqwest::Client` (e.g. proxy-aware).
pub fn build_registry_from_env_with_client<F>(
    get_var: F,
    client: Option<reqwest::Client>,
) -> ProviderRegistry
where
    F: Fn(&str) -> Option<String>,
{
    let non_empty = |key: &str| get_var(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let mut reg = ProviderRegistry::new();
    let client = client.unwrap_or_default();

    if let (Some(key), Some(base_url)) = (non_empty("OPENAI_API_KEY"), non_empty("OPENAI_BASE_URL")) {
        let default_model = non_empty("OPENAI_MODEL").unwrap_or_else(|| "gpt-4o".to_string());
        if let Ok(p) = OpenAiCompatibleProvider::with_client(
            ProviderConfig {
                id: "openai".to_string(),
                kind: ProviderKind::OpenAiCompatible,
                base_url,
                api_key: Some(key),
                default_model,
                extra_headers: BTreeMap::new(),
            },
            client.clone(),
        ) {
            reg.register(Arc::new(p));
        }
    }

    if let (Some(key), Some(base_url)) = (
        non_empty("ANTHROPIC_API_KEY"),
        non_empty("ANTHROPIC_BASE_URL"),
    ) {
        let default_model =
            non_empty("ANTHROPIC_MODEL").unwrap_or_else(|| "claude-sonnet-4-20250514".to_string());
        if let Ok(p) = AnthropicProvider::with_client(
            ProviderConfig {
                id: "anthropic".to_string(),
                kind: ProviderKind::Anthropic,
                base_url,
                api_key: Some(key),
                default_model,
                extra_headers: BTreeMap::new(),
            },
            client.clone(),
        ) {
            reg.register(Arc::new(p));
        }
    }

    if let (Some(key), Some(base_url)) = (
        non_empty("DEEPSEEK_API_KEY"),
        non_empty("DEEPSEEK_BASE_URL"),
    ) {
        let default_model =
            non_empty("DEEPSEEK_MODEL").unwrap_or_else(|| "deepseek-chat".to_string());
        if let Ok(p) = OpenAiCompatibleProvider::with_client(
            ProviderConfig {
                id: "deepseek".to_string(),
                kind: ProviderKind::OpenAiCompatible,
                base_url,
                api_key: Some(key),
                default_model,
                extra_headers: BTreeMap::new(),
            },
            client.clone(),
        ) {
            reg.register(Arc::new(p));
        }
    }

    if let (Some(key), Some(base_url)) = (
        non_empty("OPENROUTER_API_KEY"),
        non_empty("OPENROUTER_BASE_URL"),
    ) {
        let default_model = non_empty("OPENROUTER_MODEL")
            .unwrap_or_else(|| "anthropic/claude-sonnet-4".to_string());
        if let Ok(p) = OpenAiCompatibleProvider::with_client(
            ProviderConfig {
                id: "openrouter".to_string(),
                kind: ProviderKind::OpenAiCompatible,
                base_url,
                api_key: Some(key),
                default_model,
                extra_headers: BTreeMap::new(),
            },
            client.clone(),
        ) {
            reg.register(Arc::new(p));
        }
    }

    if let Some(base_url) = non_empty("OLLAMA_BASE_URL").or_else(|| non_empty("OLLAMA_HOST")) {
        let normalized = if base_url.ends_with("/v1") {
            base_url
        } else {
            format!("{}/v1", base_url.trim_end_matches('/'))
        };
        let default_model =
            non_empty("OLLAMA_MODEL").unwrap_or_else(|| "qwen2.5-coder:latest".to_string());
        if let Ok(p) = OpenAiCompatibleProvider::with_client(
            ProviderConfig {
                id: "ollama".to_string(),
                kind: ProviderKind::Ollama,
                base_url: normalized,
                api_key: None,
                default_model,
                extra_headers: BTreeMap::new(),
            },
            client,
        ) {
            reg.register(Arc::new(p));
        }
    }

    if let Some(preferred) = non_empty("PLOBI_DEFAULT_PROVIDER") {
        let _ = reg.set_default(preferred);
    }

    reg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_registry_from_env_and_honors_default_override() {
        let mut map = BTreeMap::new();
        map.insert("OPENAI_API_KEY", "sk-openai");
        map.insert("OPENAI_BASE_URL", "https://example.invalid/v1");
        map.insert("ANTHROPIC_API_KEY", "sk-ant");
        map.insert("ANTHROPIC_BASE_URL", "https://example.invalid/anthropic/v1");
        map.insert("OLLAMA_HOST", "https://example.invalid/ollama");
        map.insert("PLOBI_DEFAULT_PROVIDER", "anthropic");

        let reg = build_registry_from_env(|k| map.get(k).map(|v| (*v).to_string()));
        assert_eq!(reg.list_ids(), vec!["anthropic", "ollama", "openai"]);
        assert_eq!(reg.default_id(), Some("anthropic"));
    }
}
