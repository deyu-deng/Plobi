//! Generic, zero-hardcoding sources host routes & unified lossless source pool.
//!
//! Host responsibilities are strictly generic:
//! - Enumerate every plugin declaring `collection.id == "sources"` in `plugin.json`.
//! - Always surface the built-in `file` import category so users can import local files
//!   losslessly into the unified source pool (`<plobi_home>/sources/pool.json`).
//! - Manage generic per-source `enabled` toggle, `cadence` schedule, and generic `setup`
//!   parameters in `<plobi_home>/sources.json`.
//! - Provide generic Agent tools (`sources_collect`, `sources_search`) under toolset `sources`.
//!
//! Source-specific credentials, group admission, sidecars, and parsing belong inside each
//! plugin's own self-contained package/settings view — never hardcoded in the host.

use crate::http_util::{
    bad_request, internal_error, parse_json, read_json_or_default, save_json_atomic,
};
use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_tools::{
    ToolContext, ToolDescriptor, ToolError, ToolFuture, ToolOrigin, ToolOutput, ToolResult,
    ToolSource,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SUPPORTED_IMPORT_EXTS: &[&str] = &["ics", "ical", "csv", "md", "txt", "opml"];

/// Upper bound for one source-plugin collection run (spawn + MCP handshake +
/// `tools/call`). A misbehaving plugin must never pin a gateway worker forever.
const COLLECT_TIMEOUT_SECS: u64 = 120;
const COLLECT_TIMEOUT_POLL_MS: u64 = 100;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SourceUserConfig {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    cadence: String,
    #[serde(default)]
    last_run_at: String,
    #[serde(default)]
    last_state: String,
    #[serde(default)]
    last_detail: String,
    #[serde(default)]
    setup: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SourcesConfigFile {
    #[serde(default)]
    sources: BTreeMap<String, SourceUserConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PoolItem {
    pub id: String,
    pub source: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub path: String,
    pub imported_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_iso_approx() -> String {
    format!("{}Z", now_secs())
}

fn sources_config_path(home: &Path) -> PathBuf {
    home.join("sources.json")
}

fn sources_pool_path(home: &Path) -> PathBuf {
    home.join("sources").join("pool.json")
}

fn load_sources_config(home: &Path) -> SourcesConfigFile {
    read_json_or_default(&sources_config_path(home))
}

/// Resolves effective settings for a source plugin from the host's canonical
/// `config.yaml` (`plugins.settings.<id>`) overlaid by `sources.json` `setup`.
/// Plugins receive these arguments directly over MCP `tools/call` and never
/// need to parse host configuration files.
fn resolve_source_setup_args(
    home: &Path,
    plugin: &plobi_plugin::DiscoveredPlugin,
    cfg: &SourcesConfigFile,
) -> Value {
    let mut merged = serde_json::Map::new();
    let cfg_path = plobi_core::config_path_for_home(home);
    if let Ok(raw) = std::fs::read_to_string(&cfg_path) {
        if let Ok(yaml_val) = serde_yaml::from_str::<Value>(&raw) {
            if let Some(settings_root) = yaml_val
                .get("plugins")
                .and_then(|p| p.get("settings"))
                .and_then(Value::as_object)
            {
                let mut keys: Vec<&str> = vec![&plugin.dir_name, &plugin.manifest.name];
                for alias in &plugin.manifest.aliases {
                    keys.push(alias.as_str());
                }
                for key in keys {
                    if let Some(entry_map) = settings_root.get(key).and_then(Value::as_object) {
                        for (k, v) in entry_map {
                            merged.insert(k.clone(), v.clone());
                        }
                    }
                }
            }
        }
    }
    if let Some(src_entry) = cfg.sources.get(&plugin.manifest.name) {
        for (k, v) in &src_entry.setup {
            merged.insert(k.clone(), v.clone());
        }
    }
    Value::Object(merged)
}

fn save_sources_config(home: &Path, cfg: &SourcesConfigFile) -> Result<(), String> {
    save_json_atomic(&sources_config_path(home), cfg)
}

fn load_pool(home: &Path) -> Vec<PoolItem> {
    read_json_or_default(&sources_pool_path(home))
}

fn save_pool(home: &Path, items: &[PoolItem]) -> Result<(), String> {
    save_json_atomic(&sources_pool_path(home), items)
}

fn discover_source_plugins(
    home: &Path,
    repo_plugins_dir: Option<&Path>,
) -> Vec<plobi_plugin::DiscoveredPlugin> {
    let default_repo = plobi_plugin::resolve_dev_plugins_dir(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
    );
    let repo_ref = repo_plugins_dir.or(default_repo.as_deref());
    let roots = plobi_plugin::plugin_roots(false, None, Some(home), repo_ref);
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for plugin in plobi_plugin::discover_plugins(&roots) {
        let is_source = plugin
            .manifest
            .collection
            .as_ref()
            .is_some_and(|c| c.id == "sources");
        if is_source && seen.insert(plugin.manifest.name.clone()) {
            out.push(plugin);
        }
    }
    out.sort_by(|a, b| a.manifest.name.cmp(&b.manifest.name));
    out
}

/// Clears the "still running" flag when the enclosing collection call returns, so
/// the watchdog thread exits instead of killing an already finished process.
struct CollectGuard(Arc<AtomicBool>);

impl Drop for CollectGuard {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn terminate_process(pid: u32) {
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .arg("-9")
            .arg(pid.to_string())
            .status();
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status();
    }
}

/// Runs the blocking stdio MCP collection off the async runtime so a slow plugin
/// cannot pin a tokio worker thread.
async fn collect_in_background(
    home: PathBuf,
    plugin: plobi_plugin::DiscoveredPlugin,
    setup_args: Value,
) -> (bool, String, String) {
    let handle =
        tokio::task::spawn_blocking(move || invoke_source_mcp_collect(&home, &plugin, &setup_args));
    match handle.await {
        Ok(outcome) => outcome,
        Err(err) => (
            false,
            "error".to_string(),
            format!("采集任务执行失败：{err}"),
        ),
    }
}

/// Spawns a source plugin's stdio MCP server once, discovers its `*_collect` tool,
/// and invokes it with the saved `setup` parameters.
fn invoke_source_mcp_collect(
    home: &Path,
    plugin: &plobi_plugin::DiscoveredPlugin,
    setup_args: &Value,
) -> (bool, String, String) {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};

    let Some(plobi_plugin::PluginMcpBackend::Stdio { command, args, env }) =
        plugin.manifest.mcp.as_ref()
    else {
        return (
            false,
            "error".to_string(),
            format!(
                "信源插件 '{}' 未声明可用的本地采集后端（mcp stdio）。",
                plugin.manifest.name
            ),
        );
    };

    let resolved_cmd = plobi_plugin::resolve_command_path(&plugin.dir_path, command);
    let resolved_args = plobi_plugin::resolve_plugin_args(&plugin.dir_path, args);
    let plugin_env = plobi_plugin::build_plugin_env(&plugin.dir_path, Some(home), env);

    let mut child = match Command::new(&resolved_cmd)
        .args(&resolved_args)
        .current_dir(&plugin.dir_path)
        .envs(plugin_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(err) => {
            return (
                false,
                "error".to_string(),
                format!("启动采集插件 '{}' 失败：{err}", plugin.manifest.name),
            );
        }
    };

    let child_pid = child.id();
    let timed_out = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicBool::new(false));
    {
        let timed_out = Arc::clone(&timed_out);
        let finished = Arc::clone(&finished);
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(COLLECT_TIMEOUT_SECS);
            while Instant::now() < deadline {
                if finished.load(Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(COLLECT_TIMEOUT_POLL_MS));
            }
            if finished.load(Ordering::SeqCst) {
                return;
            }
            timed_out.store(true, Ordering::SeqCst);
            terminate_process(child_pid);
        });
    }
    let _collect_guard = CollectGuard(Arc::clone(&finished));

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (
            false,
            "error".to_string(),
            "无法打开插件 stdin 通道。".to_string(),
        );
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (
            false,
            "error".to_string(),
            "无法打开插件 stdout 通道。".to_string(),
        );
    };
    let mut reader = BufReader::new(stdout);

    let mut send_rpc = |req: &Value| -> Option<Value> {
        let line = serde_json::to_string(req).ok()?;
        stdin.write_all(line.as_bytes()).ok()?;
        stdin.write_all(b"\n").ok()?;
        stdin.flush().ok()?;
        let mut resp_line = String::new();
        loop {
            resp_line.clear();
            let n = reader.read_line(&mut resp_line).ok()?;
            if n == 0 {
                return None;
            }
            let trimmed = resp_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                return Some(val);
            }
        }
    };

    let _ = send_rpc(&json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "plobi-sources", "version": "0.1.0" }
        }
    }));

    let tools_resp = send_rpc(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    }));
    let collect_tool = tools_resp
        .as_ref()
        .and_then(|v| v.pointer("/result/tools"))
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| t.get("name").and_then(Value::as_str))
                .find(|name| *name == "collect" || name.ends_with("_collect"))
                .map(ToString::to_string)
        });

    let Some(tool_name) = collect_tool else {
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        return (
            false,
            "error".to_string(),
            if timed_out.load(Ordering::SeqCst) {
                format!(
                    "信源插件 '{}' 采集超时（{}s），已终止插件进程。",
                    plugin.manifest.name, COLLECT_TIMEOUT_SECS
                )
            } else {
                format!(
                    "信源插件 '{}' 未提供 *_collect 采集工具。",
                    plugin.manifest.name
                )
            },
        );
    };

    let call_resp = send_rpc(&json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": setup_args,
        }
    }));
    drop(stdin);
    let _ = child.wait();

    let Some(resp) = call_resp else {
        return (
            false,
            "error".to_string(),
            if timed_out.load(Ordering::SeqCst) {
                format!(
                    "信源插件 '{}' 采集超时（{}s），已终止插件进程。",
                    plugin.manifest.name, COLLECT_TIMEOUT_SECS
                )
            } else {
                format!("信源插件 '{}' 采集无响应。", plugin.manifest.name)
            },
        );
    };

    if let Some(err_msg) = resp.pointer("/error/message").and_then(Value::as_str) {
        return (false, "error".to_string(), err_msg.to_string());
    }

    let is_err = resp
        .pointer("/result/isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let text = resp
        .pointer("/result/content/0/text")
        .and_then(Value::as_str)
        .unwrap_or("");
    if let Ok(parsed) = serde_json::from_str::<Value>(text) {
        let ok = parsed.get("ok").and_then(Value::as_bool).unwrap_or(!is_err);
        let state_label = parsed
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or(if ok { "ok" } else { "error" })
            .to_string();
        let raw_detail = parsed
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| parsed.get("error").and_then(Value::as_str))
            .unwrap_or(text)
            .to_string();
        let detail = annotate_collect_error(&raw_detail, ok);
        return (ok, state_label, detail);
    }

    let detail = annotate_collect_error(
        if text.is_empty() {
            "采集完成。"
        } else {
            text
        },
        !is_err,
    );
    (
        !is_err,
        if is_err { "error" } else { "ok" }.to_string(),
        detail,
    )
}

fn annotate_collect_error(detail: &str, ok: bool) -> String {
    if ok || detail.contains("校园网") || detail.contains("VPN") {
        return detail.to_string();
    }
    let lower = detail.to_ascii_lowercase();
    let is_tls_or_net = lower.contains("tls")
        || lower.contains("ssl")
        || lower.contains("certificate")
        || lower.contains("handshake")
        || lower.contains("connection reset")
        || lower.contains("could not resolve host");
    if is_tls_or_net {
        format!("{detail}（可能是校园网或 VPN 未连接，或目标站点暂时不可达）")
    } else {
        detail.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RosterEntry {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default = "default_roster_kind")]
    kind: String,
    #[serde(default)]
    last_at: String,
    #[serde(default = "default_true_bool")]
    resolved: bool,
}

fn default_roster_kind() -> String {
    "private".to_string()
}

fn default_true_bool() -> bool {
    true
}

fn is_plugin_conversation_scoped(plugin: &plobi_plugin::DiscoveredPlugin) -> bool {
    plugin
        .manifest
        .settings_schema
        .iter()
        .any(|f| f.field_type == "conversations")
}

fn sessions_dir(home: &Path, plugin_id: &str) -> PathBuf {
    home.join("data").join(plugin_id).join("sessions")
}

fn conversations_roster_path(home: &Path, plugin_id: &str) -> PathBuf {
    sessions_dir(home, plugin_id).join("conversations.json")
}

fn conversations_decisions_path(home: &Path, plugin_id: &str) -> PathBuf {
    sessions_dir(home, plugin_id).join("decisions.json")
}

fn conversations_allowlist_path(home: &Path, plugin_id: &str) -> PathBuf {
    sessions_dir(home, plugin_id).join("allowlist.json")
}

fn build_conversations_payload(
    home: &Path,
    repo_plugins_dir: Option<&Path>,
    source_id: &str,
) -> Value {
    let plugins = discover_source_plugins(home, repo_plugins_dir);
    let Some(plugin) = plugins
        .iter()
        .find(|p| p.manifest.name == source_id || p.dir_name == source_id)
    else {
        return json!({
            "ok": true,
            "data": {
                "state": "not_supported",
                "reason": "",
                "conversations": []
            }
        });
    };

    if !is_plugin_conversation_scoped(plugin) {
        return json!({
            "ok": true,
            "data": {
                "state": "not_supported",
                "reason": "",
                "conversations": []
            }
        });
    }

    let plugin_id = &plugin.manifest.name;
    let decisions: BTreeMap<String, String> =
        read_json_or_default(&conversations_decisions_path(home, plugin_id));
    let mut roster: Vec<RosterEntry> =
        read_json_or_default(&conversations_roster_path(home, plugin_id));

    // Fallback: if no full roster file exists yet, surface any IDs already present in allowlist.json.
    if roster.is_empty() {
        let allowlist: Vec<String> =
            read_json_or_default(&conversations_allowlist_path(home, plugin_id));
        for entry_id in allowlist {
            let trimmed = entry_id.trim();
            if trimmed.is_empty() {
                continue;
            }
            roster.push(RosterEntry {
                id: trimmed.to_string(),
                name: trimmed.to_string(),
                kind: if trimmed.ends_with("@chatroom") {
                    "group".to_string()
                } else if trimmed.starts_with("gh_") {
                    "official".to_string()
                } else {
                    "private".to_string()
                },
                last_at: String::new(),
                resolved: false,
            });
        }
    }

    if roster.is_empty() {
        return json!({
            "ok": true,
            "data": {
                "state": "unavailable",
                "reason": "未读取到本机会话名单，请先启动或配置该采集服务后刷新。",
                "conversations": []
            }
        });
    }

    let conversations: Vec<Value> = roster
        .into_iter()
        .map(|entry| {
            let status = decisions
                .get(&entry.id)
                .map(String::as_str)
                .unwrap_or("pending");
            let display_name = if entry.name.trim().is_empty() {
                entry.id.clone()
            } else {
                entry.name
            };
            json!({
                "id": entry.id,
                "name": display_name,
                "kind": entry.kind,
                "status": status,
                "last_at": entry.last_at,
                "resolved": entry.resolved
            })
        })
        .collect();

    json!({
        "ok": true,
        "data": {
            "state": "ok",
            "reason": "",
            "conversations": conversations
        }
    })
}

fn update_conversation_decision(
    home: &Path,
    repo_plugins_dir: Option<&Path>,
    source_id: &str,
    conv_id: &str,
    status: &str,
) -> Result<Value, String> {
    let plugins = discover_source_plugins(home, repo_plugins_dir);
    let plugin = plugins
        .iter()
        .find(|p| p.manifest.name == source_id || p.dir_name == source_id)
        .ok_or_else(|| format!("unknown source plugin '{source_id}'"))?;
    let plugin_id = &plugin.manifest.name;

    let normalized_status = if status == "excluded" {
        "excluded"
    } else if status == "known" {
        "known"
    } else {
        "pending"
    };

    let mut decisions: BTreeMap<String, String> =
        read_json_or_default(&conversations_decisions_path(home, plugin_id));
    decisions.insert(conv_id.to_string(), normalized_status.to_string());
    save_json_atomic(&conversations_decisions_path(home, plugin_id), &decisions)?;

    // Keep allowlist.json aligned with the current roster minus explicitly excluded entries.
    let roster: Vec<RosterEntry> =
        read_json_or_default(&conversations_roster_path(home, plugin_id));
    if !roster.is_empty() {
        let allowed: Vec<String> = roster
            .iter()
            .filter(|r| decisions.get(&r.id).map(String::as_str) != Some("excluded"))
            .map(|r| r.id.clone())
            .collect();
        save_json_atomic(&conversations_allowlist_path(home, plugin_id), &allowed)?;
    }

    Ok(build_conversations_payload(
        home,
        repo_plugins_dir,
        source_id,
    ))
}

fn disabled_plugins_set(state: &GatewayState) -> BTreeSet<String> {
    let cfg = load_structured_config(state);
    cfg.get("plugins")
        .and_then(|p| p.get("disabled"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn build_sources_payload(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let src_cfg = load_sources_config(&home);
    let pool = load_pool(&home);
    let disabled_plugins = disabled_plugins_set(state);
    let plugins = discover_source_plugins(&home, state.repo_plugins_dir.as_deref());

    let mut pool_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut pool_kinds: BTreeMap<String, BTreeMap<String, usize>> = BTreeMap::new();
    for item in &pool {
        *pool_counts.entry(item.source.clone()).or_insert(0) += 1;
        *pool_kinds
            .entry(item.source.clone())
            .or_default()
            .entry(item.kind.clone())
            .or_insert(0) += 1;
    }

    let mut rows: Vec<Value> = Vec::new();
    let mut category_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    // Built-in generic file import category is always present.
    category_map.insert("file".to_string(), Vec::new());

    for plugin in plugins {
        let id = plugin.manifest.name.clone();
        let plugin_enabled =
            !disabled_plugins.contains(&id) && !disabled_plugins.contains(&plugin.dir_name);
        let user = src_cfg.sources.get(&id);
        let enabled = user.and_then(|u| u.enabled).unwrap_or(plugin_enabled);
        let enabled_origin = if user.and_then(|u| u.enabled).is_some() {
            "config"
        } else {
            "spec"
        };
        let cadence = user.map(|u| u.cadence.clone()).unwrap_or_default();
        let cadence_origin = if !cadence.is_empty() {
            Some("config")
        } else {
            None
        };
        let last_run_at = user.map(|u| u.last_run_at.as_str()).unwrap_or("");
        let last_state = user.map(|u| u.last_state.as_str()).unwrap_or("");
        let last_detail = user.map(|u| u.last_detail.as_str()).unwrap_or("");
        let setup_map = user.map(|u| &u.setup).cloned().unwrap_or_default();
        let has_issue = !last_state.is_empty() && last_state != "ok";
        let (status, status_code, status_detail) = if !enabled {
            ("disconnected", "disabled", "")
        } else if has_issue {
            let ui_status = if last_state == "unconfigured" {
                "unconfigured"
            } else {
                "error"
            };
            (ui_status, last_state, last_detail)
        } else {
            ("connected", "ok", last_detail)
        };
        // Category comes strictly from the plugin's own manifest declaration.
        // Zero source-name branching in the host.
        let category = if !plugin.manifest.category.trim().is_empty() {
            plugin.manifest.category.trim().to_string()
        } else {
            "software".to_string()
        };
        let _ = plobi_plugin::provision_plugin_data_dirs(&home, &plugin);
        category_map
            .entry(category.clone())
            .or_default()
            .push(id.clone());

        let count = pool_counts.get(&id).copied().unwrap_or(0);
        let kinds = pool_kinds.get(&id).cloned().unwrap_or_default();

        let conversation_scoped = plugin
            .manifest
            .settings_schema
            .iter()
            .any(|f| f.field_type == "conversations");

        rows.push(json!({
            "source": id,
            "display_name": if plugin.manifest.display_name.is_empty() { &id } else { &plugin.manifest.display_name },
            "summary": plugin.manifest.description,
            "category": category,
            "enabled": enabled,
            "enabled_origin": enabled_origin,
            "collecting": enabled,
            "has_builder": plugin.manifest.has_backend(),
            "status": status,
            "status_code": status_code,
            "status_detail": status_detail,
            "last_run_at": last_run_at,
            "last_state": last_state,
            "last_created_at": "",
            "cadence": cadence,
            "cadence_origin": cadence_origin,
            "pool_count": count,
            "pool_kinds": kinds,
            "events": 0,
            "age_days": Value::Null,
            "note": "",
            "requires_manual_setup": false,
            "setup": setup_map,
            // Host exposes only the universal cadence field; plugin-specific credentials
            // and options live inside the plugin's own detail/settings view.
            "setup_fields": [{
                "key": "cadence",
                "kind": "cadence",
                "label": "Cadence",
                "help": "Universal collection schedule (cron expression).",
                "required": false
            }],
            "secrets": {},
            "needs_setup": false,
            "conversation_scoped": conversation_scoped,
            "touched_after_last_write": false
        }));
    }

    let categories: Vec<Value> = category_map
        .into_iter()
        .map(|(id, sources)| json!({ "id": id, "sources": sources }))
        .collect();

    json!({
        "ok": true,
        "data": {
            "categories": categories,
            "checked_at": now_iso_approx(),
            "sources": rows,
            "stale_after_days": 7,
            "verdict": "ok"
        }
    })
}

fn extract_source_subpath(path: &str, suffix: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/collect/sources/")?
        .strip_suffix(suffix)?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn import_file_into_pool(home: &Path, path_str: &str) -> Result<Value, (StatusCode, Value)> {
    let path = Path::new(path_str);
    if !path.is_file() {
        return Err(bad_request(format!("file not found: {path_str}")));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !SUPPORTED_IMPORT_EXTS.contains(&ext.as_str()) {
        return Err(bad_request(format!(
            "unsupported file extension '.{ext}'; supported: {}",
            SUPPORTED_IMPORT_EXTS.join(", ")
        )));
    }
    let content = std::fs::read_to_string(path).map_err(|e| internal_error(e.to_string()))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path_str)
        .to_string();

    let mut pool = load_pool(home);
    let id = format!("file:{path_str}");
    let now = now_secs();
    let (created, updated, unchanged) = if let Some(existing) = pool.iter_mut().find(|i| i.id == id)
    {
        if existing.content == content {
            (0usize, 0usize, 1usize)
        } else {
            existing.content = content;
            existing.title = file_name.clone();
            existing.kind = ext.clone();
            existing.imported_at = now;
            (0usize, 1usize, 0usize)
        }
    } else {
        pool.push(PoolItem {
            id,
            source: "file".to_string(),
            kind: ext.clone(),
            title: file_name.clone(),
            content,
            path: path_str.to_string(),
            imported_at: now,
        });
        (1usize, 0usize, 0usize)
    };
    save_pool(home, &pool).map_err(internal_error)?;
    Ok(json!({
        "ok": true,
        "data": {
            "file": file_name,
            "format": ext,
            "parsed": 1,
            "created": created,
            "updated": updated,
            "unchanged": unchanged
        }
    }))
}

fn search_pool(
    home: &Path,
    query: &str,
    source_filter: Option<&str>,
    limit: usize,
) -> Vec<PoolItem> {
    let q = query.trim().to_ascii_lowercase();
    load_pool(home)
        .into_iter()
        .filter(|item| {
            if let Some(src) = source_filter.filter(|s| !s.trim().is_empty()) {
                if item.source != src {
                    return false;
                }
            }
            if q.is_empty() {
                return true;
            }
            item.title.to_ascii_lowercase().contains(&q)
                || item.content.to_ascii_lowercase().contains(&q)
                || item.source.to_ascii_lowercase().contains(&q)
        })
        .take(limit)
        .collect()
}

pub fn dispatch_sources_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    let home = plobi_home_for_state(state);

    match (method, path) {
        (&Method::GET, "/api/collect/sources") => {
            Some((StatusCode::OK, build_sources_payload(state)))
        }
        (&Method::GET, "/api/collect/sources/external") => Some((
            StatusCode::OK,
            json!({ "ok": true, "data": { "packages": [] } }),
        )),
        (&Method::GET, "/api/collect/talkers") => Some((
            StatusCode::OK,
            json!({ "talkers": [], "pending": 0, "total": 0 }),
        )),
        (&Method::GET, "/api/collect/pool") | (&Method::GET, "/api/collect/pool/search") => {
            let q = query_map.get("q").map(String::as_str).unwrap_or("");
            let src = query_map.get("source").map(String::as_str);
            let limit = query_map
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(50)
                .clamp(1, 200);
            let items = search_pool(&home, q, src, limit);
            Some((
                StatusCode::OK,
                json!({ "ok": true, "data": { "count": items.len(), "items": items } }),
            ))
        }
        (&Method::POST, "/api/collect/import") => {
            let payload: Value = match parse_json(body, "collect import") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let path_str = payload
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if path_str.is_empty() {
                return Some(bad_request("path must not be empty"));
            }
            Some(match import_file_into_pool(&home, path_str) {
                Ok(val) => (StatusCode::OK, val),
                Err(resp) => resp,
            })
        }
        (&Method::POST, p) if p.starts_with("/api/collect/sources/") => {
            if let Some(id) = extract_source_subpath(p, "/enabled") {
                let payload: Value = match parse_json(body, "source enabled") {
                    Ok(v) => v,
                    Err(resp) => return Some(resp),
                };
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let mut cfg = load_sources_config(&home);
                cfg.sources.entry(id.clone()).or_default().enabled = Some(enabled);
                return Some(match save_sources_config(&home, &cfg) {
                    Ok(()) => (
                        StatusCode::OK,
                        json!({ "ok": true, "data": { "source": id, "enabled": enabled } }),
                    ),
                    Err(err) => internal_error(err),
                });
            }
            if let Some(id) = extract_source_subpath(p, "/setup") {
                let payload: Value = match parse_json(body, "source setup") {
                    Ok(v) => v,
                    Err(resp) => return Some(resp),
                };
                let params = payload
                    .get("params")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                let mut cfg = load_sources_config(&home);
                let entry = cfg.sources.entry(id.clone()).or_default();
                for (k, v) in params {
                    if k == "cadence" {
                        if let Some(s) = v.as_str() {
                            entry.cadence = s.trim().to_string();
                        }
                    } else {
                        entry.setup.insert(k, v);
                    }
                }
                return Some(match save_sources_config(&home, &cfg) {
                    Ok(()) => (
                        StatusCode::OK,
                        json!({ "ok": true, "data": { "source": id, "saved": true } }),
                    ),
                    Err(err) => internal_error(err),
                });
            }
            if let Some(id) = extract_source_subpath(p, "/try") {
                let mut cfg = load_sources_config(&home);
                let plugins = discover_source_plugins(&home, state.repo_plugins_dir.as_deref());
                let plugin = plugins.into_iter().find(|pl| pl.manifest.name == id);
                let (ok, state_label, detail) = match plugin {
                    // Route dispatch is a synchronous fn, so this call cannot move to
                    // spawn_blocking; the watchdog inside the collector still caps the
                    // run at COLLECT_TIMEOUT_SECS and reaps the plugin process.
                    Some(pl) => {
                        let setup_args = resolve_source_setup_args(&home, &pl, &cfg);
                        invoke_source_mcp_collect(&home, &pl, &setup_args)
                    }
                    None => (
                        false,
                        "error".to_string(),
                        format!("未找到信源插件 '{id}'。"),
                    ),
                };

                let entry = cfg.sources.entry(id.clone()).or_default();
                entry.last_run_at = now_iso_approx();
                entry.last_state = state_label.clone();
                entry.last_detail = detail.clone();
                let _ = save_sources_config(&home, &cfg);
                return Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "ok": ok,
                            "source": id,
                            "state": state_label,
                            "detail": detail
                        }
                    }),
                ));
            }
            if let Some(id) = extract_source_subpath(p, "/prepare") {
                return Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "ok": true,
                            "detail": format!("Source '{id}' is ready for plugin-managed setup.")
                        }
                    }),
                ));
            }
            if let Some(id) = extract_source_subpath(p, "/conversations") {
                let payload: Value = match parse_json(body, "conversation decision") {
                    Ok(v) => v,
                    Err(resp) => return Some(resp),
                };
                let conv_id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if conv_id.is_empty() {
                    return Some(bad_request("conversation id must not be empty"));
                }
                let status = payload
                    .get("status")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("pending");
                return Some(
                    match update_conversation_decision(
                        &home,
                        state.repo_plugins_dir.as_deref(),
                        &id,
                        conv_id,
                        status,
                    ) {
                        Ok(val) => (StatusCode::OK, val),
                        Err(err) => bad_request(err),
                    },
                );
            }
            None
        }
        (&Method::GET, p) if p.starts_with("/api/collect/sources/") => {
            if let Some(id) = extract_source_subpath(p, "/conversations") {
                return Some((
                    StatusCode::OK,
                    build_conversations_payload(&home, state.repo_plugins_dir.as_deref(), &id),
                ));
            }
            None
        }
        _ => None,
    }
}

/// Generic Agent tools exposed uniformly under toolset `sources`.
pub struct SourcesToolSource {
    plobi_home: PathBuf,
}

impl SourcesToolSource {
    pub fn new(plobi_home: PathBuf) -> Self {
        Self { plobi_home }
    }
}

impl ToolSource for SourcesToolSource {
    fn source_id(&self) -> &str {
        "sources"
    }

    fn list_descriptors(&self) -> Vec<ToolDescriptor> {
        vec![
            ToolDescriptor {
                name: "sources_collect".to_string(),
                toolset: "sources".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "sources".to_string(),
                description: "Trigger collection on a declared source plugin (or list declared source plugins when `source` is omitted).".to_string(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "source": { "type": "string", "description": "Optional source plugin name to trigger." }
                    }
                }),
                requires_approval: false,
                subagent_allowed: true,
            },
            ToolDescriptor {
                name: "sources_search".to_string(),
                toolset: "sources".to_string(),
                origin: ToolOrigin::Runtime,
                source_id: "sources".to_string(),
                description: "Search and read lossless entries stored in the unified sources pool.".to_string(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Keyword to search in title, content, or source name." },
                        "source": { "type": "string", "description": "Optional source filter (e.g. 'file')." },
                        "limit": { "type": "integer", "description": "Maximum results (default 10)." }
                    }
                }),
                requires_approval: false,
                subagent_allowed: true,
            },
        ]
    }

    fn execute<'a>(
        &'a self,
        _ctx: &'a ToolContext,
        name: &'a str,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let home = self.plobi_home.clone();
        Box::pin(async move {
            match name {
                "sources_collect" => {
                    let target = args
                        .get("source")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if let Some(src) = target {
                        let mut cfg = load_sources_config(&home);
                        let plugins = discover_source_plugins(&home, None);
                        let (ok, state_label, detail) =
                            match plugins.into_iter().find(|pl| pl.manifest.name == src) {
                                Some(pl) => {
                                    let setup_args = resolve_source_setup_args(&home, &pl, &cfg);
                                    collect_in_background(home.clone(), pl, setup_args)
                                        .await
                                }
                                None => (
                                    false,
                                    "error".to_string(),
                                    format!("未找到信源插件 '{src}'。"),
                                ),
                            };
                        let entry = cfg.sources.entry(src.to_string()).or_default();
                        entry.last_run_at = now_iso_approx();
                        entry.last_state = state_label.clone();
                        entry.last_detail = detail.clone();
                        let _ = save_sources_config(&home, &cfg);
                        Ok(ToolOutput::ok(
                            json!({ "ok": ok, "source": src, "state": state_label, "detail": detail })
                                .to_string(),
                        ))
                    } else {
                        let plugins: Vec<String> = discover_source_plugins(&home, None)
                            .into_iter()
                            .map(|p| p.manifest.name)
                            .collect();
                        Ok(ToolOutput::ok(json!({ "sources": plugins }).to_string()))
                    }
                }
                "sources_search" => {
                    let q = args.get("query").and_then(Value::as_str).unwrap_or("");
                    let src = args.get("source").and_then(Value::as_str);
                    let limit = args
                        .get("limit")
                        .and_then(Value::as_u64)
                        .unwrap_or(10)
                        .clamp(1, 50) as usize;
                    let items = search_pool(&home, q, src, limit);
                    Ok(ToolOutput::ok(
                        json!({ "count": items.len(), "items": items }).to_string(),
                    ))
                }
                _ => Err(ToolError::NotFound(name.to_string())),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn discovers_source_plugins_imports_files_and_searches_pool() {
        let tmp = std::env::temp_dir().join(format!("plobi-sources-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let sample_md = tmp.join("notes.md");
        std::fs::write(
            &sample_md,
            "# Meeting Notes\nDiscuss source pool unification.",
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, listed) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let cats = listed["data"]["categories"].as_array().unwrap();
        assert!(cats.iter().any(|c| c["id"] == "file"));
        assert!(!listed["data"]["sources"].as_array().unwrap().is_empty());

        // Import file losslessly into unified pool
        let imp_body = serde_json::to_vec(&json!({ "path": sample_md.to_string_lossy() })).unwrap();
        let (st, imp) = dispatch_sources_route(
            &Method::POST,
            "/api/collect/import",
            &BTreeMap::new(),
            &imp_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(imp["data"]["created"], 1);

        // Search unified pool
        let mut q = BTreeMap::new();
        q.insert("q".to_string(), "unification".to_string());
        let (st, found) =
            dispatch_sources_route(&Method::GET, "/api/collect/pool/search", &q, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(found["data"]["count"], 1);
        assert_eq!(found["data"]["items"][0]["source"], "file");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn conversation_scoped_sources_load_roster_and_persist_decisions() {
        let tmp = std::env::temp_dir().join(format!("plobi-conv-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Source-Wechat declares a `conversations` field in settings_schema.
        let roster_path = conversations_roster_path(&tmp, "Source-Wechat");
        save_json_atomic(
            &roster_path,
            &json!([
                { "id": "123@chatroom", "name": "研发群", "kind": "group", "last_at": "2026-12-19T10:00:00Z", "resolved": true },
                { "id": "wxid_alice", "name": "Alice", "kind": "private", "last_at": "2026-12-19T09:00:00Z", "resolved": true }
            ]),
        )
        .unwrap();

        let (st, listed) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let wechat = listed["data"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["source"] == "Source-Wechat")
            .unwrap();
        assert_eq!(wechat["conversation_scoped"], true);

        let (st, convs) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources/Source-Wechat/conversations",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(convs["data"]["state"], "ok");
        assert_eq!(convs["data"]["conversations"].as_array().unwrap().len(), 2);

        let toggle_body =
            serde_json::to_vec(&json!({ "id": "123@chatroom", "status": "excluded" })).unwrap();
        let (st, updated) = dispatch_sources_route(
            &Method::POST,
            "/api/collect/sources/Source-Wechat/conversations",
            &BTreeMap::new(),
            &toggle_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let group_row = updated["data"]["conversations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "123@chatroom")
            .unwrap();
        assert_eq!(group_row["status"], "excluded");

        let allowlist: Vec<String> =
            read_json_or_default(&conversations_allowlist_path(&tmp, "Source-Wechat"));
        assert_eq!(allowlist, vec!["wxid_alice".to_string()]);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn honest_status_surfaces_non_ok_states_and_missing_collect_error() {
        let tmp = std::env::temp_dir().join(format!("plobi-src-honest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let pdir = tmp.join("plugins").join("Source-Demo");
        std::fs::create_dir_all(&pdir).unwrap();
        std::fs::write(
            pdir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "Source-Demo",
                "display_name": "Demo Source",
                "version": "0.1.0",
                "collection": { "id": "sources", "name": "Sources", "order": 1 }
            }))
            .unwrap(),
        )
        .unwrap();

        let mut cfg = SourcesConfigFile::default();
        cfg.sources.insert(
            "Source-Demo".to_string(),
            SourceUserConfig {
                enabled: Some(true),
                last_state: "unconfigured".to_string(),
                last_detail: "尚未填写学号与密码。".to_string(),
                ..Default::default()
            },
        );
        save_sources_config(&tmp, &cfg).unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, listed) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let row = listed["data"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["source"] == "Source-Demo")
            .unwrap();
        assert_eq!(row["status"], "unconfigured");
        assert_eq!(row["status_code"], "unconfigured");
        assert_eq!(row["status_detail"], "尚未填写学号与密码。");

        let tls_hint = annotate_collect_error("curl: (35) LibreSSL SSL_connect: error", false);
        assert!(tls_hint.contains("VPN"));

        // Missing source plugin returns honest ok=false, state=error
        let src_tool = SourcesToolSource::new(tmp.clone());
        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.clone()),
            session_id: "s1".into(),
            agent_id: "default".into(),
            spawn_depth: 0,
        };
        let out = src_tool
            .execute(
                &ctx,
                "sources_collect",
                &json!({ "source": "Source-Missing" }),
            )
            .await
            .unwrap();
        let parsed: Value = serde_json::from_str(&out.content).unwrap();
        assert_eq!(parsed["ok"], false);
        assert_eq!(parsed["state"], "error");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn e2e_host_injects_config_yaml_settings_to_mcp_source_plugin() {
        let tmp = std::env::temp_dir().join(format!("plobi-src-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let pdir = tmp.join("plugins").join("Source-E2E");
        std::fs::create_dir_all(&pdir).unwrap();

        // A minimal stdio MCP source plugin that NEVER reads config.yaml or config.json.
        // It strictly consumes `arguments` injected by the host over MCP `tools/call`.
        std::fs::write(
            pdir.join("server.py"),
            r#"import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    mid = req.get("id")
    m = req.get("method")
    if m == "initialize":
        resp = {"jsonrpc":"2.0","id":mid,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"e2e","version":"1.0"}}}
    elif m == "tools/list":
        resp = {"jsonrpc":"2.0","id":mid,"result":{"tools":[{"name":"e2e_collect","inputSchema":{"type":"object"}}]}}
    elif m == "tools/call":
        args = (req.get("params") or {}).get("arguments") or {}
        u = str(args.get("username") or "").strip()
        p = str(args.get("password") or "").strip()
        if u and p:
            payload = {"ok": True, "state": "ok", "detail": f"received:{u}"}
        else:
            payload = {"ok": False, "state": "unconfigured", "detail": "missing credentials"}
        resp = {"jsonrpc":"2.0","id":mid,"result":{"content":[{"type":"text","text":json.dumps(payload)}],"isError": not (u and p)}}
    else:
        continue
    sys.stdout.write(json.dumps(resp) + "\n")
    sys.stdout.flush()
"#,
        )
        .unwrap();
        std::fs::write(
            pdir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "Source-E2E",
                "display_name": "E2E Source",
                "version": "0.1.0",
                "collection": { "id": "sources", "name": "Sources", "order": 1 },
                "mcp": { "transport": "stdio", "command": "python3", "args": ["server.py"] }
            }))
            .unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let src_tool = SourcesToolSource::new(tmp.clone());
        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.clone()),
            session_id: "e2e".into(),
            agent_id: "default".into(),
            spawn_depth: 0,
        };

        // 1. Before configuring config.yaml -> honest unconfigured state
        let out_missing = src_tool
            .execute(&ctx, "sources_collect", &json!({ "source": "Source-E2E" }))
            .await
            .unwrap();
        let p_missing: Value = serde_json::from_str(&out_missing.content).unwrap();
        assert_eq!(p_missing["ok"], false);
        assert_eq!(p_missing["state"], "unconfigured");

        let (_, listed_before) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        let row_before = listed_before["data"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["source"] == "Source-E2E")
            .unwrap();
        assert_eq!(row_before["status"], "unconfigured");

        // 2. Write settings via PUT /api/config -> host injects them directly over MCP
        let cfg_body = serde_json::to_vec(&json!({
            "config": {
                "plugins": {
                    "settings": {
                        "Source-E2E": {
                            "username": "u325010",
                            "password": "secret"
                        }
                    }
                }
            }
        }))
        .unwrap();
        let (st, _) = crate::settings_routes::dispatch_settings_route(
            &Method::PUT,
            "/api/config",
            &cfg_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let out_ok = src_tool
            .execute(&ctx, "sources_collect", &json!({ "source": "Source-E2E" }))
            .await
            .unwrap();
        let p_ok: Value = serde_json::from_str(&out_ok.content).unwrap();
        assert_eq!(p_ok["ok"], true);
        assert_eq!(p_ok["state"], "ok");
        assert_eq!(p_ok["detail"], "received:u325010");

        let (_, listed_after) = dispatch_sources_route(
            &Method::GET,
            "/api/collect/sources",
            &BTreeMap::new(),
            &[],
            &state,
        )
        .unwrap();
        let row_after = listed_after["data"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["source"] == "Source-E2E")
            .unwrap();
        assert_eq!(row_after["status"], "connected");
        assert_eq!(row_after["status_code"], "ok");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
