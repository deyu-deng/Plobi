use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

const SYSTEM_PROXY_ENV_KEYS: &[&str] = &[
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "https_proxy",
    "http_proxy",
    "all_proxy",
];

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostProxyMode {
    Direct,
    #[default]
    System,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostProxyRule {
    pub pattern: String,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostProxyConfig {
    #[serde(default)]
    pub mode: HostProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub no_proxy: String,
    #[serde(default)]
    pub rules: Vec<HostProxyRule>,
}

impl Default for HostProxyConfig {
    fn default() -> Self {
        Self {
            mode: HostProxyMode::System,
            url: String::new(),
            no_proxy: String::new(),
            rules: Vec::new(),
        }
    }
}

/// Masks embedded credentials in `scheme://user:pass@host` proxy URLs.
pub fn redact_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let (Some(scheme_end), Some(at_pos)) = (trimmed.find("://"), trimmed.rfind('@')) {
        let host_start = scheme_end + 3;
        if at_pos > host_start {
            return format!("{}***@{}", &trimmed[..host_start], &trimmed[at_pos + 1..]);
        }
    }
    trimmed.to_string()
}

/// Validates a proxy URL (`http://`, `https://`, `socks5://`, `socks5h://`) or allows empty strings.
pub fn validate_proxy_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid proxy URL '{trimmed}': {e}"))?;
    match parsed.scheme() {
        "http" | "https" | "socks5" | "socks5h" => {
            if parsed.host_str().is_none() {
                return Err(format!("Proxy URL missing host: '{trimmed}'"));
            }
            Ok(())
        }
        other => Err(format!(
            "Unsupported proxy scheme '{other}' (expected http, https, socks5, or socks5h)"
        )),
    }
}

/// Detects the active system proxy from standard environment variables.
pub fn detect_system_proxy_with<F>(env_lookup: F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    SYSTEM_PROXY_ENV_KEYS
        .iter()
        .find_map(|key| env_lookup(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()))
}

pub fn detect_system_proxy() -> Option<String> {
    detect_system_proxy_with(|key| std::env::var(key).ok())
}

fn non_empty_trimmed(raw: &str) -> Option<String> {
    let t = raw.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

fn host_matches_pattern(host: &str, raw_pattern: &str) -> bool {
    let pat = raw_pattern.trim().to_ascii_lowercase();
    if pat.is_empty() {
        return false;
    }
    if pat == "*" {
        return true;
    }
    if let Some(suffix) = pat.strip_prefix("*.") {
        return host == suffix || host.ends_with(&format!(".{suffix}"));
    }
    if let Some(suffix) = pat.strip_prefix('.') {
        return host == suffix || host.ends_with(&format!(".{suffix}"));
    }
    host == pat
}

fn no_proxy_entry_matches(host: &str, raw_entry: &str) -> bool {
    let pat = raw_entry.trim().to_ascii_lowercase();
    if pat.is_empty() {
        return false;
    }
    if host_matches_pattern(host, &pat) {
        return true;
    }
    !pat.starts_with('*') && !pat.starts_with('.') && host.ends_with(&format!(".{pat}"))
}

fn host_in_no_proxy<F>(host: &str, cfg_no_proxy: &str, include_env: bool, env_lookup: &F) -> bool
where
    F: Fn(&str) -> Option<String>,
{
    if is_loopback_host(host) {
        return true;
    }
    let matches_list = |list: &str| {
        list.split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .any(|pat| no_proxy_entry_matches(host, pat))
    };
    if matches_list(cfg_no_proxy) {
        return true;
    }
    if include_env {
        for key in ["NO_PROXY", "no_proxy"] {
            if let Some(val) = env_lookup(key) {
                if matches_list(&val) {
                    return true;
                }
            }
        }
    }
    false
}

/// Resolves the effective proxy URL (if any) for `target_url` given host proxy rules & mode.
pub fn resolve_proxy_for_url<F>(
    cfg: &HostProxyConfig,
    target_url: &str,
    env_lookup: F,
) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    let host = Url::parse(target_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));

    if let Some(ref h) = host {
        for rule in &cfg.rules {
            if !host_matches_pattern(h, &rule.pattern) {
                continue;
            }
            let action = rule.action.trim();
            if action.eq_ignore_ascii_case("direct") {
                return None;
            }
            if action.eq_ignore_ascii_case("proxy") {
                return non_empty_trimmed(&cfg.url)
                    .or_else(|| detect_system_proxy_with(&env_lookup));
            }
            if !action.is_empty() {
                return Some(action.to_string());
            }
        }

        if host_in_no_proxy(
            h,
            &cfg.no_proxy,
            cfg.mode == HostProxyMode::System,
            &env_lookup,
        ) {
            return None;
        }
    }

    match cfg.mode {
        HostProxyMode::Direct => None,
        HostProxyMode::Manual => non_empty_trimmed(&cfg.url),
        HostProxyMode::System => detect_system_proxy_with(&env_lookup),
    }
}

/// Builds a `reqwest::Client` honoring host `HostProxyConfig` (`Direct`, `System`, `Manual`, `no_proxy`, and `rules`).
pub fn build_http_client_for_proxy(
    cfg: &HostProxyConfig,
    timeout: Option<Duration>,
) -> Result<reqwest::Client, String> {
    if cfg.mode == HostProxyMode::Manual || !cfg.url.trim().is_empty() {
        validate_proxy_url(&cfg.url)?;
    }
    for rule in &cfg.rules {
        let act = rule.action.trim();
        if !act.is_empty()
            && !act.eq_ignore_ascii_case("direct")
            && !act.eq_ignore_ascii_case("proxy")
        {
            validate_proxy_url(act)?;
        }
    }

    let mut builder = reqwest::Client::builder().pool_max_idle_per_host(8);
    if let Some(t) = timeout {
        builder = builder.timeout(t);
    }

    if cfg.mode == HostProxyMode::Direct && cfg.rules.is_empty() {
        builder = builder.no_proxy();
    } else {
        let cfg_cloned = cfg.clone();
        let proxy = reqwest::Proxy::custom(move |target| {
            resolve_proxy_for_url(&cfg_cloned, target.as_str(), |k| std::env::var(k).ok())
                .and_then(|u| reqwest::Url::parse(&u).ok())
        });
        builder = builder.proxy(proxy);
    }

    builder.build().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn resolves_direct_system_manual_no_proxy_and_domain_rules() {
        let mut env = BTreeMap::new();
        env.insert("HTTPS_PROXY", "http://127.0.0.1:7890".to_string());
        env.insert("NO_PROXY", "internal.local".to_string());
        let lookup = |k: &str| env.get(k).cloned();

        // Direct ignores env proxy unless overridden by a rule
        let direct = HostProxyConfig {
            mode: HostProxyMode::Direct,
            ..Default::default()
        };
        assert_eq!(
            resolve_proxy_for_url(&direct, "https://api.openai.com/v1/chat", lookup),
            None
        );

        // System reads env and honors NO_PROXY + loopback bypass
        let system = HostProxyConfig::default();
        assert_eq!(
            resolve_proxy_for_url(&system, "https://api.openai.com/v1/chat", lookup).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            resolve_proxy_for_url(&system, "http://127.0.0.1:11434/v1", lookup),
            None
        );
        assert_eq!(
            resolve_proxy_for_url(&system, "https://api.internal.local/v1", lookup),
            None
        );

        // Manual + rules override mode
        let manual = HostProxyConfig {
            mode: HostProxyMode::Manual,
            url: "http://127.0.0.1:8888".to_string(),
            no_proxy: ".corp.local".to_string(),
            rules: vec![
                HostProxyRule {
                    pattern: "*.anthropic.com".to_string(),
                    action: "direct".to_string(),
                },
                HostProxyRule {
                    pattern: "openrouter.ai".to_string(),
                    action: "http://127.0.0.1:9999".to_string(),
                },
            ],
        };
        assert_eq!(
            resolve_proxy_for_url(&manual, "https://api.anthropic.com/v1/messages", lookup),
            None
        );
        assert_eq!(
            resolve_proxy_for_url(&manual, "https://openrouter.ai/api/v1", lookup).as_deref(),
            Some("http://127.0.0.1:9999")
        );
        assert_eq!(
            resolve_proxy_for_url(&manual, "https://api.openai.com/v1", lookup).as_deref(),
            Some("http://127.0.0.1:8888")
        );
        assert_eq!(
            resolve_proxy_for_url(&manual, "https://git.corp.local/api", lookup),
            None
        );
    }

    #[test]
    fn redacts_and_validates_proxy_urls_and_builds_client() {
        let cred_url = ["http", "://", "alice", ":", "secret", "@127.0.0.1:7890"].concat();
        assert_eq!(redact_proxy_url(&cred_url), "http://***@127.0.0.1:7890");
        assert!(validate_proxy_url("http://127.0.0.1:7890").is_ok());
        assert!(validate_proxy_url("socks5://127.0.0.1:1080").is_ok());
        assert!(validate_proxy_url("ftp://127.0.0.1:21").is_err());

        let cfg = HostProxyConfig {
            mode: HostProxyMode::Manual,
            url: "http://127.0.0.1:7890".to_string(),
            no_proxy: "localhost".to_string(),
            rules: vec![],
        };
        assert!(build_http_client_for_proxy(&cfg, Some(Duration::from_secs(10))).is_ok());
    }
}
