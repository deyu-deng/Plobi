pub mod egress;

pub use egress::{
    build_http_client_for_proxy, detect_system_proxy, detect_system_proxy_with, redact_proxy_url,
    resolve_proxy_for_url, validate_proxy_url, HostProxyConfig, HostProxyMode, HostProxyRule,
};

use plobi_core::{connection_scope_key, HostResult};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use url::Url;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProxyRequest {
    pub path: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyResponseEnvelope {
    pub status: u16,
    pub ok: bool,
    pub data: Value,
}

/// Builds a shared `reqwest::Client` reused across proxy and probe calls.
pub fn build_shared_client() -> HostResult<reqwest::Client> {
    reqwest::Client::builder()
        .pool_max_idle_per_host(8)
        .build()
        .map_err(|e| e.to_string())
}

/// Normalizes a remote/local gateway base URL (`http://` or `https://`, no trailing slash).
pub fn normalize_base_url(raw_url: &str) -> HostResult<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Gateway URL is required.".into());
    }
    let mut parsed = Url::parse(trimmed).map_err(|e| format!("Invalid gateway URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(format!(
            "Gateway URL must be http:// or https://, got {}",
            parsed.scheme()
        ));
    }
    parsed.set_fragment(None);
    parsed.set_query(None);
    let clean_path = parsed.path().trim_end_matches('/').to_string();
    parsed.set_path(&clean_path);
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

/// Mirrors `connection-config.ts::buildGatewayWsUrl`.
pub fn build_gateway_ws_url(base_url: &str, token: Option<&str>) -> HostResult<String> {
    let normalized = normalize_base_url(base_url)?;
    let parsed = Url::parse(&normalized).map_err(|e| e.to_string())?;
    let ws_scheme = if parsed.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    let host = parsed.host_str().ok_or("Missing host in gateway URL")?;
    let port_part = parsed
        .port()
        .map(|p| format!(":{p}"))
        .unwrap_or_default();
    let prefix = parsed.path().trim_end_matches('/');
    let mut ws_url = format!("{ws_scheme}://{host}{port_part}{prefix}/api/ws");
    if let Some(tok) = token.filter(|s| !s.is_empty()) {
        ws_url.push_str("?token=");
        ws_url.push_str(&encode_query_value(tok));
    }
    Ok(ws_url)
}

/// Mirrors `connection-config.ts::pathWithGlobalRemoteProfile`.
/// Dual-writes `?agent=` and `?profile=` so both current and legacy backends understand scope.
pub fn path_with_agent_scope(path: &str, profile: Option<&str>) -> String {
    let Some(scoped) = connection_scope_key(profile) else {
        return path.to_string();
    };
    let Ok(mut parsed) = Url::parse(&format!("http://plobi.local{path}")) else {
        return path.to_string();
    };
    let has_scope = parsed
        .query_pairs()
        .any(|(k, _)| k == "agent" || k == "profile");
    if has_scope {
        return path.to_string();
    }
    parsed
        .query_pairs_mut()
        .append_pair("agent", &scoped)
        .append_pair("profile", &scoped);
    let mut out = parsed.path().to_string();
    if let Some(q) = parsed.query() {
        out.push('?');
        out.push_str(q);
    }
    if let Some(f) = parsed.fragment() {
        out.push('#');
        out.push_str(f);
    }
    out
}

/// Forwards a renderer `plobi:api` request to the active gateway backend.
pub async fn proxy_api_request(
    client: &reqwest::Client,
    base_url: &str,
    session_token: Option<&str>,
    req: ApiProxyRequest,
) -> HostResult<Value> {
    let base = normalize_base_url(base_url)?;
    let scoped_path = path_with_agent_scope(&req.path, req.profile.as_deref());
    let target = if scoped_path.starts_with('/') {
        format!("{base}{scoped_path}")
    } else {
        format!("{base}/{scoped_path}")
    };

    let method_str = req.method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let method = Method::from_bytes(method_str.as_bytes()).map_err(|e| e.to_string())?;

    let mut headers = HeaderMap::new();
    if let Some(tok) = session_token.filter(|s| !s.is_empty()) {
        if let Ok(val) = HeaderValue::from_str(tok) {
            headers.insert(HeaderName::from_static("x-plobi-session-token"), val);
        }
    }
    if let Some(custom) = req.headers {
        for (k, v) in custom {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&v),
            ) {
                headers.insert(name, val);
            }
        }
    }

    let mut builder = client.request(method, &target).headers(headers);
    if let Some(body) = req.body {
        builder = builder.json(&body);
    }

    let resp = builder.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;

    if !status.is_success() {
        return Err(format!("HTTP {} from {scoped_path}: {text}", status.as_u16()));
    }

    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::String(text)))
}

fn encode_query_value(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}
