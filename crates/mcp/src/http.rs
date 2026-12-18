use crate::types::{
    initialize_params, parse_tools_list_result, JsonRpcRequest, JsonRpcResponse, McpError,
    McpResult, McpToolSpec,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const MCP_HTTP_TIMEOUT_SECS: u64 = 30;

/// JSON-RPC 2.0 client for MCP Streamable HTTP (`application/json` and `text/event-stream`).
pub struct McpHttpClient {
    server_name: String,
    url: String,
    headers: BTreeMap<String, String>,
    client: reqwest::Client,
    session_id: Option<String>,
    next_id: AtomicU64,
}

fn parse_sse_jsonrpc(raw: &str, expected_id: u64) -> Option<JsonRpcResponse> {
    let normalized = raw.replace("\r\n", "\n");
    let expected = json!(expected_id);
    let mut fallback: Option<JsonRpcResponse> = None;

    for block in normalized.split("\n\n") {
        let mut data_lines = Vec::new();
        for line in block.lines() {
            if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.trim_start());
            }
        }
        if data_lines.is_empty() {
            continue;
        }
        let joined = data_lines.join("\n");
        let Ok(resp) = serde_json::from_str::<JsonRpcResponse>(&joined) else {
            continue;
        };
        if resp.id == expected {
            return Some(resp);
        }
        if resp.result.is_some() || resp.error.is_some() {
            fallback = Some(resp);
        }
    }
    fallback
}

impl McpHttpClient {
    pub fn new(
        server_name: impl Into<String>,
        url: impl Into<String>,
        headers: BTreeMap<String, String>,
    ) -> McpResult<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(MCP_HTTP_TIMEOUT_SECS))
            .build()
            .map_err(|e| McpError::Protocol(format!("failed to build HTTP client: {e}")))?;

        Ok(Self {
            server_name: server_name.into(),
            url: url.into(),
            headers,
            client,
            session_id: None,
            next_id: AtomicU64::new(1),
        })
    }

    pub async fn request(&mut self, method: &str, params: Option<Value>) -> McpResult<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req_payload = JsonRpcRequest::new(id, method, params);

        let mut builder = self
            .client
            .post(&self.url)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream");

        for (k, v) in &self.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        if let Some(ref sid) = self.session_id {
            builder = builder.header("mcp-session-id", sid.as_str());
        }

        let resp = builder
            .json(&req_payload)
            .send()
            .await
            .map_err(|e| {
                McpError::Protocol(format!(
                    "HTTP request failed for MCP '{}' ({method}): {e}",
                    self.server_name
                ))
            })?;

        let status = resp.status();
        if let Some(sid_hdr) = resp.headers().get("mcp-session-id") {
            if let Ok(sid_str) = sid_hdr.to_str() {
                let trimmed = sid_str.trim();
                if !trimmed.is_empty() {
                    self.session_id = Some(trimmed.to_string());
                }
            }
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        let body = resp.text().await.map_err(|e| {
            McpError::Protocol(format!(
                "failed reading HTTP body for MCP '{}' ({method}): {e}",
                self.server_name
            ))
        })?;

        if !status.is_success() {
            return Err(McpError::Protocol(format!(
                "MCP '{}' HTTP {status} on '{method}': {}",
                self.server_name,
                body.trim()
            )));
        }

        let rpc_resp = if content_type.contains("text/event-stream") {
            parse_sse_jsonrpc(&body, id).ok_or_else(|| {
                McpError::Protocol(format!(
                    "MCP '{}' SSE response missing JSON-RPC payload for '{method}'",
                    self.server_name
                ))
            })?
        } else {
            serde_json::from_str::<JsonRpcResponse>(&body).map_err(|e| {
                McpError::Protocol(format!(
                    "MCP '{}' returned invalid JSON-RPC payload for '{method}': {e}",
                    self.server_name
                ))
            })?
        };

        if let Some(err) = rpc_resp.error {
            return Err(McpError::Rpc {
                code: err.code,
                message: err.message,
            });
        }
        Ok(rpc_resp.result.unwrap_or(Value::Null))
    }

    pub async fn initialize(&mut self, client_name: &str, client_version: &str) -> McpResult<Value> {
        self.request(
            "initialize",
            Some(initialize_params(client_name, client_version)),
        )
        .await
    }

    pub async fn list_tools(&mut self) -> McpResult<Vec<McpToolSpec>> {
        let result = self.request("tools/list", None).await?;
        Ok(parse_tools_list_result(&self.server_name, &result))
    }

    pub async fn call_tool(&mut self, tool_name: &str, arguments: Value) -> McpResult<Value> {
        self.request(
            "tools/call",
            Some(json!({
                "name": tool_name,
                "arguments": arguments
            })),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{McpManager, McpServerConfig, McpTransport};
    use bytes::Bytes;
    use http_body_util::{BodyExt, Full};
    use hyper::body::Incoming;
    use hyper::server::conn::http1;
    use hyper::service::service_fn;
    use hyper::{Request, Response, StatusCode};
    use hyper_util::rt::TokioIo;
    use std::convert::Infallible;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    async fn spawn_mock_mcp_http(
        use_sse_for_call: bool,
    ) -> (
        String,
        Arc<Mutex<Vec<(Option<String>, Option<String>, String)>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let log: Arc<Mutex<Vec<(Option<String>, Option<String>, String)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let log_srv = log.clone();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let log_conn = log_srv.clone();
                tokio::spawn(async move {
                    let svc = service_fn(move |req: Request<Incoming>| {
                        let log_req = log_conn.clone();
                        async move {
                            let auth = req
                                .headers()
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .map(ToString::to_string);
                            let sid = req
                                .headers()
                                .get("mcp-session-id")
                                .and_then(|v| v.to_str().ok())
                                .map(ToString::to_string);
                            let bytes = req.into_body().collect().await.unwrap().to_bytes();
                            let rpc: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
                            let method = rpc["method"].as_str().unwrap_or("").to_string();
                            let id = rpc["id"].clone();
                            log_req.lock().unwrap().push((auth, sid, method.clone()));

                            match method.as_str() {
                                "initialize" => {
                                    let body = serde_json::to_vec(&json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": { "protocolVersion": "2024-11-05" }
                                    }))
                                    .unwrap();
                                    Ok::<_, Infallible>(
                                        Response::builder()
                                            .status(StatusCode::OK)
                                            .header("content-type", "application/json")
                                            .header("mcp-session-id", "sid-mock-42")
                                            .body(Full::new(Bytes::from(body)))
                                            .unwrap(),
                                    )
                                }
                                "tools/list" => {
                                    let body = serde_json::to_vec(&json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "tools": [{
                                                "name": "ping",
                                                "description": "HTTP Ping",
                                                "inputSchema": { "type": "object" }
                                            }]
                                        }
                                    }))
                                    .unwrap();
                                    Ok(Response::builder()
                                        .status(StatusCode::OK)
                                        .header("content-type", "application/json")
                                        .body(Full::new(Bytes::from(body)))
                                        .unwrap())
                                }
                                "tools/call" => {
                                    let arg = rpc["params"]["arguments"]["msg"]
                                        .as_str()
                                        .unwrap_or("none");
                                    let rpc_json = serde_json::to_string(&json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "isError": false,
                                            "content": [{ "type": "text", "text": format!("pong:{arg}") }]
                                        }
                                    }))
                                    .unwrap();
                                    if use_sse_for_call {
                                        let sse = format!("event: message\ndata: {rpc_json}\n\n");
                                        Ok(Response::builder()
                                            .status(StatusCode::OK)
                                            .header("content-type", "text/event-stream")
                                            .body(Full::new(Bytes::from(sse)))
                                            .unwrap())
                                    } else {
                                        Ok(Response::builder()
                                            .status(StatusCode::OK)
                                            .header("content-type", "application/json")
                                            .body(Full::new(Bytes::from(rpc_json)))
                                            .unwrap())
                                    }
                                }
                                _ => Ok(Response::builder()
                                    .status(StatusCode::BAD_REQUEST)
                                    .body(Full::new(Bytes::from_static(b"unknown method")))
                                    .unwrap()),
                            }
                        }
                    });
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), svc)
                        .await;
                });
            }
        });
        (format!("http://{addr}/mcp"), log, handle)
    }

    #[tokio::test]
    async fn streamable_http_probes_persists_session_header_and_executes_sse_calls() {
        let (url, log, srv) = spawn_mock_mcp_http(true).await;

        let mut headers = BTreeMap::new();
        headers.insert("authorization".to_string(), "Bearer secret".to_string());

        let mgr = McpManager::new();
        let cfg = McpServerConfig {
            name: "remote".into(),
            transport: McpTransport::StreamableHttp { url, headers },
            enabled: true,
        };
        mgr.upsert_server(cfg.clone());

        let specs = mgr.probe_server(&cfg).await.unwrap();
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].namespaced_name(), "mcp__remote__ping");

        let out = mgr
            .call_namespaced_tool("mcp__remote__ping", json!({ "msg": "hi" }))
            .await
            .unwrap();
        assert_eq!(out["content"][0]["text"], "pong:hi");

        let recorded = log.lock().unwrap().clone();
        // initialize (no sid yet) -> tools/list (sid-mock-42 echoed) -> initialize -> tools/call (sid-mock-42 echoed)
        assert_eq!(recorded.len(), 4);
        assert_eq!(recorded[0].0.as_deref(), Some("Bearer secret"));
        assert_eq!(recorded[0].1, None);
        assert_eq!(recorded[1].1.as_deref(), Some("sid-mock-42"));
        assert_eq!(recorded[3].1.as_deref(), Some("sid-mock-42"));

        srv.abort();
    }
}
