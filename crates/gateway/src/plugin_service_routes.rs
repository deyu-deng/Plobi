//! Generic lazy HTTP sidecar proxy for plugins declaring `"service"` in `plugin.json`.
//!
//! Routes `/api/plugins/<name>/service` and `/api/plugins/<name>/service/*` to the
//! plugin's own local HTTP process (spawned on first request and stopped on drop).
//! Keeps all plugin-specific protocols, runtimes, and static assets completely out
//! of the host gateway.

use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::plobi_home_for_state;
use crate::stream::GatewayBody;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use plobi_plugin::{
    build_plugin_env, discover_plugins, is_safe_plugin_name, plugin_roots, resolve_command_path,
    resolve_plugin_args, DiscoveredPlugin, PluginServiceManifest,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

const READY_PREFIX: &str = "PLOBI_PLUGIN_SERVICE_READY port=";
const START_TIMEOUT: Duration = Duration::from_secs(20);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const LOOPBACK_HOST: &str = "127.0.0.1";

struct ServiceProcess {
    port: u16,
    child: Mutex<Child>,
}

impl ServiceProcess {
    fn is_alive(&self) -> bool {
        self.child
            .lock()
            .ok()
            .and_then(|mut c| c.try_wait().ok())
            .is_some_and(|status| status.is_none())
    }
}

impl Drop for ServiceProcess {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
pub struct PluginServiceManager {
    processes: Mutex<HashMap<String, Arc<ServiceProcess>>>,
    spawn_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl PluginServiceManager {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            spawn_locks: Mutex::new(HashMap::new()),
        }
    }

    fn plugin_spawn_lock(&self, key: &str) -> Arc<Mutex<()>> {
        let mut guard = self
            .spawn_locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn get_or_spawn(
        &self,
        plugin: &DiscoveredPlugin,
        service: &PluginServiceManifest,
        home: &std::path::Path,
    ) -> Result<Arc<ServiceProcess>, String> {
        let key = plugin.manifest.name.clone();
        if let Ok(guard) = self.processes.lock() {
            if let Some(existing) = guard.get(&key) {
                if existing.is_alive() {
                    return Ok(existing.clone());
                }
            }
        }

        // Singleflight per plugin: serialize concurrent first requests so e.g.
        // /status + /host + /sdk/* never spawn duplicate sidecar processes.
        let lock = self.plugin_spawn_lock(&key);
        let _spawn_guard = lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Ok(guard) = self.processes.lock() {
            if let Some(existing) = guard.get(&key) {
                if existing.is_alive() {
                    return Ok(existing.clone());
                }
            }
        }

        let spawned = Arc::new(spawn_plugin_service(plugin, service, home)?);
        if let Ok(mut guard) = self.processes.lock() {
            guard.insert(key, spawned.clone());
        }
        Ok(spawned)
    }
}

fn executable_search_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let h = PathBuf::from(home);
        dirs.push(h.join(".local/bin"));
        dirs.push(h.join(".npm-global/bin"));
        dirs.push(h.join(".volta/bin"));
        dirs.push(h.join(".bun/bin"));
        dirs.push(h.join(".cargo/bin"));
    }
    dirs
}

fn resolve_executable(plugin_dir: &std::path::Path, raw: &str) -> String {
    let resolved = resolve_command_path(plugin_dir, raw);
    let p = std::path::Path::new(&resolved);
    if p.is_absolute() || p.components().count() > 1 {
        return resolved;
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&resolved);
            if candidate.is_file() {
                return candidate.to_string_lossy().to_string();
            }
        }
    }
    for fallback_dir in executable_search_dirs() {
        let candidate = fallback_dir.join(&resolved);
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }
    resolved
}

fn spawn_plugin_service(
    plugin: &DiscoveredPlugin,
    service: &PluginServiceManifest,
    home: &std::path::Path,
) -> Result<ServiceProcess, String> {
    let command = resolve_executable(&plugin.dir_path, &service.command);
    if command.trim().is_empty() {
        return Err(format!(
            "plugin '{}' service.command is empty",
            plugin.manifest.name
        ));
    }
    let args = resolve_plugin_args(&plugin.dir_path, &service.args);
    let mut env = build_plugin_env(&plugin.dir_path, Some(home), &service.env);
    env.insert("PLOBI_SERVICE_HOST".to_string(), LOOPBACK_HOST.to_string());
    env.insert("PLOBI_SERVICE_PORT".to_string(), "0".to_string());

    let mut cmd = Command::new(&command);
    cmd.args(&args)
        .current_dir(&plugin.dir_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "failed to spawn service for plugin '{}' (`{command}`): {e}",
            plugin.manifest.name
        )
    })?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "plugin service stdout unavailable".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "plugin service stderr unavailable".to_string())?;

    let stderr_tail = Arc::new(Mutex::new(String::new()));
    let stderr_tail_writer = stderr_tail.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            let chunk = String::from_utf8_lossy(&buf[..n]);
            if let Ok(mut guard) = stderr_tail_writer.lock() {
                guard.push_str(&chunk);
                if guard.len() > 4096 {
                    let drop_len = guard.len() - 4096;
                    guard.drain(..drop_len);
                }
            }
        }
    });

    let (tx, rx) = std::sync::mpsc::channel::<Result<u16, String>>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let mut announced = false;
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => {
                    if !announced {
                        let _ = tx.send(Err(
                            "plugin service exited before announcing listening port".to_string(),
                        ));
                    }
                    break;
                }
                Ok(_) => {
                    if !announced {
                        if let Some(port) = parse_service_ready_port(&line) {
                            announced = true;
                            let _ = tx.send(Ok(port));
                        }
                    }
                }
                Err(err) => {
                    if !announced {
                        let _ = tx.send(Err(format!("plugin service stdout read failed: {err}")));
                    }
                    break;
                }
            }
        }
    });

    let format_with_stderr = |msg: String| {
        let tail = stderr_tail
            .lock()
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if tail.is_empty() {
            msg
        } else {
            format!("{msg} (stderr: {tail})")
        }
    };

    let deadline = Instant::now() + START_TIMEOUT;
    let remaining = deadline.saturating_duration_since(Instant::now());
    let port = match rx.recv_timeout(remaining) {
        Ok(Ok(p)) => p,
        Ok(Err(err)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format_with_stderr(err));
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format_with_stderr(format!(
                "timed out waiting for plugin '{}' service port announcement",
                plugin.manifest.name
            )));
        }
    };

    Ok(ServiceProcess {
        port,
        child: Mutex::new(child),
    })
}

pub fn parse_service_ready_port(line: &str) -> Option<u16> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix(READY_PREFIX)?;
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u16>().ok().filter(|&p| p > 0)
}

/// Parses `/api/plugins/<name>/service` or `/api/plugins/<name>/service/<rest>`.
pub fn parse_plugin_service_path(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix("/api/plugins/")?;
    let (raw_name, tail) = rest.split_once('/')?;
    let plugin_name = percent_decode_segment(raw_name);
    if !is_safe_plugin_name(&plugin_name) {
        return None;
    }
    if tail == "service" {
        return Some((plugin_name, "/".to_string()));
    }
    let sub = tail.strip_prefix("service/")?;
    Some((plugin_name, format!("/{sub}")))
}

pub fn is_plugin_service_route(path: &str) -> bool {
    parse_plugin_service_path(path).is_some()
}

fn cors_builder(status: StatusCode) -> hyper::http::response::Builder {
    Response::builder()
        .status(status)
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-allow-methods",
            "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        )
        .header(
            "access-control-allow-headers",
            "content-type, authorization, x-plobi-session-token, range",
        )
}

fn json_resp(status: StatusCode, body: Value) -> Response<GatewayBody> {
    let bytes = if status == StatusCode::NO_CONTENT {
        Vec::new()
    } else {
        serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec())
    };
    cors_builder(status)
        .header("content-type", "application/json; charset=utf-8")
        .body(GatewayBody::Full(Full::new(Bytes::from(bytes))))
        .unwrap()
}

fn find_plugin_with_service(
    state: &GatewayState,
    name: &str,
) -> Option<(DiscoveredPlugin, PluginServiceManifest)> {
    let home = plobi_home_for_state(state);
    let repo_plugins: Option<PathBuf> = state.repo_plugins_dir.clone().or_else(|| {
        plobi_plugin::resolve_dev_plugins_dir(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
        )
    });
    let roots = plugin_roots(false, None, Some(&home), repo_plugins.as_deref());
    for plugin in discover_plugins(&roots) {
        if plugin.manifest.matches_id(&plugin.dir_name, name) {
            if let Some(svc) = plugin.manifest.service.clone() {
                if svc.transport.eq_ignore_ascii_case("http") {
                    return Some((plugin, svc));
                }
            }
            return None;
        }
    }
    None
}

fn build_request_uri(sub_path: &str, raw_query: Option<&str>) -> String {
    match raw_query.filter(|q| !q.is_empty()) {
        Some(q) => format!("{sub_path}?{q}"),
        None => sub_path.to_string(),
    }
}

async fn forward_http1(
    port: u16,
    method: &Method,
    uri: &str,
    range_header: Option<&str>,
    content_type_header: Option<&str>,
    body: &[u8],
) -> Result<
    (
        StatusCode,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Bytes,
    ),
    String,
> {
    let addr = format!("{LOOPBACK_HOST}:{port}");
    let stream = TcpStream::connect(&addr)
        .await
        .map_err(|e| format!("connect {addr} failed: {e}"))?;
    let io = TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|e| format!("http1 handshake failed: {e}"))?;

    tokio::spawn(async move {
        let _ = conn.await;
    });

    let mut req_builder = Request::builder()
        .method(method.clone())
        .uri(uri)
        .header("host", &addr)
        .header("connection", "close");
    if let Some(r) = range_header {
        req_builder = req_builder.header("range", r);
    }
    if let Some(ct) = content_type_header {
        req_builder = req_builder.header("content-type", ct);
    }
    let req = req_builder
        .body(Full::new(Bytes::copy_from_slice(body)))
        .map_err(|e| format!("build request failed: {e}"))?;

    let resp = sender
        .send_request(req)
        .await
        .map_err(|e| format!("plugin service request failed: {e}"))?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let cache_control = resp
        .headers()
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let content_range = resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let accept_ranges = resp
        .headers()
        .get("accept-ranges")
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);

    let data = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| format!("failed reading plugin service response: {e}"))?
        .to_bytes();

    Ok((
        status,
        content_type,
        cache_control,
        content_range,
        accept_ranges,
        data,
    ))
}

pub async fn handle_plugin_service_route(
    method: &Method,
    path: &str,
    raw_query: Option<&str>,
    range_header: Option<&str>,
    content_type_header: Option<&str>,
    body: &[u8],
    state: &GatewayState,
) -> Response<GatewayBody> {
    if method == Method::OPTIONS {
        return json_resp(StatusCode::NO_CONTENT, Value::Null);
    }

    let Some((plugin_name, sub_path)) = parse_plugin_service_path(path) else {
        return json_resp(
            StatusCode::NOT_FOUND,
            json!({ "error": "plugin service route not found" }),
        );
    };

    let Some((plugin, service)) = find_plugin_with_service(state, &plugin_name) else {
        return json_resp(
            StatusCode::NOT_FOUND,
            json!({ "error": format!("plugin '{plugin_name}' does not declare an HTTP service") }),
        );
    };

    let home = plobi_home_for_state(state);
    let proc = match state.plugin_services.get_or_spawn(&plugin, &service, &home) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            );
        }
    };

    let uri = build_request_uri(&sub_path, raw_query);
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        forward_http1(
            proc.port,
            method,
            &uri,
            range_header,
            content_type_header,
            body,
        ),
    )
    .await;

    let (status, content_type, cache_control, content_range, accept_ranges, data) = match result {
        Ok(Ok(tuple)) => tuple,
        Ok(Err(err)) => {
            return json_resp(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": err }),
            );
        }
        Err(_) => {
            return json_resp(
                StatusCode::GATEWAY_TIMEOUT,
                json!({ "ok": false, "error": "plugin service request timed out" }),
            );
        }
    };

    let mut builder = cors_builder(status);
    if let Some(ct) = content_type {
        builder = builder.header("content-type", ct);
    }
    if let Some(cc) = cache_control {
        builder = builder.header("cache-control", cc);
    }
    if let Some(cr) = content_range {
        builder = builder.header("content-range", cr);
    }
    if let Some(ar) = accept_ranges {
        builder = builder.header("accept-ranges", ar);
    }
    builder.body(GatewayBody::Full(Full::new(data))).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plugin_service_paths_and_rejects_traversal() {
        assert_eq!(
            parse_plugin_service_path("/api/plugins/office/service"),
            Some(("office".to_string(), "/".to_string()))
        );
        assert_eq!(
            parse_plugin_service_path("/api/plugins/office/service/status"),
            Some(("office".to_string(), "/status".to_string()))
        );
        assert_eq!(
            parse_plugin_service_path("/api/plugins/office/service/sdk/bundle/offline-editor.js"),
            Some((
                "office".to_string(),
                "/sdk/bundle/offline-editor.js".to_string()
            ))
        );
        assert_eq!(
            parse_plugin_service_path("/api/plugins/../service/status"),
            None
        );
        assert_eq!(parse_plugin_service_path("/api/plugins/office/other"), None);
        assert_eq!(parse_plugin_service_path("/api/office/status"), None);
    }

    #[test]
    fn parses_service_ready_port() {
        assert_eq!(
            parse_service_ready_port("PLOBI_PLUGIN_SERVICE_READY port=49231\n"),
            Some(49231)
        );
        assert_eq!(
            parse_service_ready_port("PLOBI_PLUGIN_SERVICE_READY port=0"),
            None
        );
        assert_eq!(parse_service_ready_port("noise line"), None);
    }
}
