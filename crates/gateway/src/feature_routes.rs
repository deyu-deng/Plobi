use crate::http_util::{bad_request, internal_error, parse_json};
use crate::plugin_routes::is_plugin_enabled;
use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::{
    deep_merge_json, load_structured_config, plobi_home_for_state, save_structured_config,
};
use hyper::{Method, StatusCode};
use plobi_proxy::{
    detect_system_proxy, redact_proxy_url, validate_proxy_url, HostProxyConfig, HostProxyMode,
};
use plobi_tools::ToolOrigin;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
struct PausedPayload {
    paused: bool,
}

#[derive(Deserialize)]
struct ToolsetTogglePayload {
    enabled: bool,
}

pub(crate) fn read_disabled_toolsets(cfg: &Value) -> BTreeSet<String> {
    cfg.get("toolsets")
        .and_then(|t| t.get("disabled"))
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn builtin_toolset_description(name: &str) -> &'static str {
    match name {
        "filesystem" => "Read, write, edit, and list files inside the active workspace.",
        "search" => "Search text and filenames across the active workspace.",
        "terminal" => "Execute shell commands with approval guardrails.",
        "memory" => "Persist durable facts into MEMORY.md and USER.md.",
        "skills" => "Load full SKILL.md instructions for enabled skills.",
        "interaction" => "Ask the user concise clarifying questions.",
        "app_control" => "Inspect and update Plobi config, roster, plugins, and toolsets.",
        "delegation" => "Delegate parallel tasks to subagents.",
        "external_sessions" => "Search, read, and resume external CLI agent sessions.",
        "virtuosos" => "Dispatch specialist work to configured Virtuosos.",
        "guests" => "Hand off work to external ACP guest agents.",
        _ => "",
    }
}

pub(crate) fn build_toolsets_list(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = read_disabled_toolsets(&cfg);
    let disabled_plugins: BTreeSet<String> = cfg
        .get("plugins")
        .and_then(|p| p.get("disabled"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    struct ToolsetAcc {
        source: String,
        enabled: bool,
        configured: bool,
        description: String,
        tools: Vec<Value>,
    }

    let mut grouped: BTreeMap<String, ToolsetAcc> = BTreeMap::new();

    // Seed configured MCP servers so servers with 0 cached tools still show up cleanly.
    for server in state.mcp.list_servers() {
        let key = format!("mcp:{}", server.name);
        grouped.insert(
            key.clone(),
            ToolsetAcc {
                source: "mcp".to_string(),
                enabled: server.enabled && !disabled.contains(&key),
                configured: true,
                description: format!("MCP server '{}'", server.name),
                tools: Vec::new(),
            },
        );
    }

    // Populate all active tools from the single unified `ToolRegistry`, grouped by real toolset.
    for desc in state.tools.list_descriptors(None) {
        let (key, source) = match desc.origin {
            ToolOrigin::Builtin => (desc.toolset.clone(), "builtin".to_string()),
            ToolOrigin::Runtime => (desc.toolset.clone(), "runtime".to_string()),
            ToolOrigin::Plugin => (desc.toolset.clone(), "plugin".to_string()),
            ToolOrigin::Mcp => (desc.source_id.clone(), "mcp".to_string()),
        };
        let entry = grouped.entry(key.clone()).or_insert_with(|| ToolsetAcc {
            source,
            enabled: !disabled.contains(&key),
            configured: true,
            description: builtin_toolset_description(&key).to_string(),
            tools: Vec::new(),
        });
        entry.tools.push(json!(desc.name));
    }

    // Merge toolsets declared by enabled plugins (`plugin.json` -> `toolsets[]`).
    let home = plobi_home_for_state(state);
    let repo_plugins = state.repo_plugins_dir.clone().or_else(|| {
        plobi_plugin::resolve_dev_plugins_dir(
            &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
        )
    });
    let roots = plobi_plugin::plugin_roots(false, None, Some(&home), repo_plugins.as_deref());
    for plugin in plobi_plugin::discover_plugins(&roots) {
        if disabled_plugins.contains(&plugin.manifest.name)
            || disabled_plugins.contains(&plugin.dir_name)
        {
            continue;
        }
        for ts in plugin.manifest.toolsets {
            let (raw_name, raw_desc, raw_tools) = if let Some(s) = ts.as_str() {
                (
                    s.trim().to_string(),
                    plugin.manifest.description.clone(),
                    Vec::new(),
                )
            } else if let Some(obj) = ts.as_object() {
                let name = obj
                    .get("name")
                    .or_else(|| obj.get("key"))
                    .or_else(|| obj.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let desc = obj
                    .get("description")
                    .or_else(|| obj.get("label"))
                    .and_then(Value::as_str)
                    .unwrap_or(&plugin.manifest.description)
                    .trim()
                    .to_string();
                let tools = obj
                    .get("tools")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|s| json!(s))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                (name, desc, tools)
            } else {
                continue;
            };
            if raw_name.is_empty() {
                continue;
            }
            let entry = grouped
                .entry(raw_name.clone())
                .or_insert_with(|| ToolsetAcc {
                    source: format!("plugin:{}", plugin.manifest.name),
                    enabled: !disabled.contains(&raw_name),
                    configured: true,
                    description: raw_desc.clone(),
                    tools: Vec::new(),
                });
            if entry.description.is_empty() && !raw_desc.is_empty() {
                entry.description = raw_desc;
            }
            for tool_val in raw_tools {
                if !entry.tools.contains(&tool_val) {
                    entry.tools.push(tool_val);
                }
            }
        }
    }

    grouped
        .into_iter()
        .filter(|(name, acc)| {
            !(acc.source == "mcp" && name.starts_with("mcp:plugin:") && acc.tools.is_empty())
        })
        .map(|(name, acc)| {
            json!({
                "name": name,
                "enabled": acc.enabled,
                "configured": acc.configured,
                "description": acc.description,
                "source": acc.source,
                "tools": acc.tools,
            })
        })
        .collect()
}

fn extract_toolset_name(path: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/tools/toolsets/")?
        .trim_end_matches('/');
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn extract_toolset_subpath(path: &str, suffix: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/tools/toolsets/")?
        .strip_suffix(suffix)?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(percent_decode_segment(rest))
}

fn scan_learning_graph(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let mut nodes = Vec::new();
    let mut edges = Vec::new();

    let mem_dir = home.join("memories");
    if let Ok(entries) = std::fs::read_dir(&mem_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("md") {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    let bytes = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    nodes.push(json!({
                        "id": format!("memory:{stem}"),
                        "label": stem,
                        "kind": "memory",
                        "size": bytes,
                    }));
                }
            }
        }
    }

    let skills_dir = home.join("skills");
    if let Ok(entries) = std::fs::read_dir(&skills_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && p.join("SKILL.md").is_file() {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    nodes.push(json!({
                        "id": format!("skill:{name}"),
                        "label": name,
                        "kind": "skill",
                    }));
                    if nodes.iter().any(|n| n["id"] == "memory:MEMORY") {
                        edges.push(json!({
                            "source": "memory:MEMORY",
                            "target": format!("skill:{name}"),
                            "kind": "references",
                        }));
                    }
                }
            }
        }
    }

    json!({ "nodes": nodes, "edges": edges })
}

pub(crate) fn load_host_proxy_config(state: &GatewayState) -> HostProxyConfig {
    let cfg = load_structured_config(state);
    cfg.pointer("/network/proxy")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

pub(crate) fn build_host_proxy_json(state: &GatewayState, cfg: &HostProxyConfig) -> Value {
    let sys = detect_system_proxy().map(|u| redact_proxy_url(&u));
    json!({
        "mode": cfg.mode,
        "url": redact_proxy_url(&cfg.url),
        "no_proxy": cfg.no_proxy,
        "rules": cfg.rules,
        "system_proxy": sys,
        "vpn_plugin_enabled": is_plugin_enabled(state, "egress-driver"),
    })
}

pub(crate) fn save_host_proxy_config(
    state: &GatewayState,
    proxy: &HostProxyConfig,
) -> Result<(), String> {
    if proxy.mode == HostProxyMode::Manual || !proxy.url.trim().is_empty() {
        validate_proxy_url(&proxy.url)?;
    }
    for rule in &proxy.rules {
        let act = rule.action.trim();
        if !act.is_empty()
            && !act.eq_ignore_ascii_case("direct")
            && !act.eq_ignore_ascii_case("proxy")
        {
            validate_proxy_url(act)?;
        }
    }
    let mut cfg = load_structured_config(state);
    let proxy_val = serde_json::to_value(proxy).map_err(|e| e.to_string())?;
    deep_merge_json(&mut cfg, &json!({ "network": { "proxy": proxy_val } }));
    save_structured_config(state, &cfg)?;
    let _ = state.reload_providers();
    Ok(())
}

pub(crate) fn set_toolset_enabled(
    state: &GatewayState,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    let mut cfg = load_structured_config(state);
    let mut disabled = read_disabled_toolsets(&cfg);
    if enabled {
        disabled.remove(name);
    } else {
        disabled.insert(name.to_string());
    }
    let list: Vec<Value> = disabled.into_iter().map(Value::String).collect();
    deep_merge_json(&mut cfg, &json!({ "toolsets": { "disabled": list } }));
    save_structured_config(state, &cfg)
}

fn build_toolsets_catalog(state: &GatewayState) -> (Vec<Value>, &'static str) {
    let cfg = load_structured_config(state);
    let (registry_plugins, source, _) = crate::plugin_routes::fetch_and_cache_registry(state, &cfg);
    let installed_names: BTreeSet<String> = build_toolsets_list(state)
        .into_iter()
        .filter_map(|v| {
            v.get("name")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .collect();

    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    for plugin in registry_plugins {
        let p_name = plugin
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let p_ver = plugin
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let p_desc = plugin
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let dl_url = plugin
            .get("download_url")
            .or_else(|| plugin.get("url"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let sha = plugin
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let local_path = plugin
            .get("local_path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let Some(toolsets) = plugin.get("toolsets").and_then(Value::as_array) else {
            continue;
        };
        for ts in toolsets {
            let (ts_name, ts_desc, ts_tools) = if let Some(s) = ts.as_str() {
                (s.trim().to_string(), p_desc.to_string(), Vec::new())
            } else if let Some(obj) = ts.as_object() {
                let n = obj
                    .get("name")
                    .or_else(|| obj.get("key"))
                    .or_else(|| obj.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let d = obj
                    .get("description")
                    .or_else(|| obj.get("label"))
                    .and_then(Value::as_str)
                    .unwrap_or(p_desc)
                    .trim()
                    .to_string();
                let t = obj
                    .get("tools")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|s| json!(s))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                (n, d, t)
            } else {
                continue;
            };
            if ts_name.is_empty() || !seen.insert(ts_name.clone()) {
                continue;
            }
            out.push(json!({
                "name": ts_name,
                "description": ts_desc,
                "plugin": p_name,
                "plugin_version": p_ver,
                "tools": ts_tools,
                "installed": installed_names.contains(&ts_name),
                "download_url": dl_url,
                "local_path": local_path,
                "sha256": sha,
            }));
        }
    }
    (out, source)
}

/// Handles peripheral dashboard routes: `/api/tools/toolsets/{name}`, `/api/curator*`,
/// `/api/learning*`, `/api/network/{system-proxy,egress}`, `/api/messaging/platforms`,
/// and `/api/plobi/update/check`.
pub fn dispatch_feature_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/tools/toolsets/catalog") => {
            let (catalog, source) = build_toolsets_catalog(state);
            Some((
                StatusCode::OK,
                json!({
                    "toolsets": catalog,
                    "source": source,
                }),
            ))
        }
        (&Method::POST, "/api/tools/toolsets/install") => {
            let payload: Value = match parse_json(body, "toolset install") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let target_ts = payload
                .get("name")
                .or_else(|| payload.get("toolset"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let target_plugin = payload
                .get("plugin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if target_ts.is_empty() && target_plugin.is_empty() {
                return Some(bad_request("missing toolset 'name' or backing 'plugin'"));
            }
            let (catalog, _) = build_toolsets_catalog(state);
            let matched = catalog.iter().find(|item| {
                (!target_ts.is_empty() && item["name"].as_str() == Some(target_ts))
                    || (!target_plugin.is_empty() && item["plugin"].as_str() == Some(target_plugin))
            });
            let Some(entry) = matched else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({
                        "ok": false,
                        "error": format!("toolset '{}' not found in plugin catalog", if !target_ts.is_empty() { target_ts } else { target_plugin }),
                    }),
                ));
            };
            let dl_url = entry["download_url"].as_str().unwrap_or("").trim();
            let plugin_name = entry["plugin"].as_str().unwrap_or("");
            if dl_url.is_empty() {
                let local_path = entry["local_path"].as_str().unwrap_or("").trim();
                if !local_path.is_empty() && std::path::Path::new(local_path).is_dir() {
                    let forwarded = serde_json::to_vec(&json!({
                        "path": local_path,
                        "name": plugin_name,
                    }))
                    .unwrap_or_default();
                    return Some(crate::plugin_routes::install_local_plugin(
                        state, &forwarded,
                    ));
                }
                return Some(bad_request("backing plugin is missing download_url"));
            }
            let sha = entry["sha256"].as_str().unwrap_or("");
            Some(crate::plugin_routes::install_remote_plugin(
                state,
                dl_url,
                sha,
                plugin_name,
            ))
        }
        (&Method::GET, p) if p.starts_with("/api/tools/toolsets/") => {
            if let Some(name) = extract_toolset_subpath(p, "/config") {
                let exists = build_toolsets_list(state)
                    .iter()
                    .any(|ts| ts["name"].as_str() == Some(name.as_str()));
                return Some(if exists {
                    (
                        StatusCode::OK,
                        json!({
                            "name": name,
                            "has_category": false,
                            "providers": [],
                            "active_provider": Value::Null,
                        }),
                    )
                } else {
                    (
                        StatusCode::NOT_FOUND,
                        json!({ "error": format!("toolset '{name}' not found") }),
                    )
                });
            }
            let name = extract_toolset_name(p)?;
            let found = build_toolsets_list(state)
                .into_iter()
                .find(|ts| ts["name"].as_str() == Some(name.as_str()));
            Some(match found {
                Some(ts) => (StatusCode::OK, json!({ "toolset": ts })),
                None => (
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("toolset '{name}' not found") }),
                ),
            })
        }
        (m, p)
            if (m == &Method::POST || m == &Method::PUT)
                && p.starts_with("/api/tools/toolsets/") =>
        {
            let name = extract_toolset_name(p)?;
            let Ok(payload) = serde_json::from_slice::<ToolsetTogglePayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid toolset toggle json" }),
                ));
            };
            Some(match set_toolset_enabled(state, &name, payload.enabled) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "name": name, "enabled": payload.enabled }),
                ),
                Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": err })),
            })
        }
        (&Method::GET, "/api/curator") => {
            let cfg = load_structured_config(state);
            let paused = cfg
                .get("curator")
                .and_then(|c| c.get("paused"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            Some((
                StatusCode::OK,
                json!({
                    "paused": paused,
                    "pending_count": 0,
                    "last_run_at": Value::Null,
                }),
            ))
        }
        (&Method::POST, "/api/curator/paused") => {
            let Ok(payload) = serde_json::from_slice::<PausedPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid curator paused json" }),
                ));
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(
                &mut cfg,
                &json!({ "curator": { "paused": payload.paused } }),
            );
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "paused": payload.paused }),
                ),
                Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": err })),
            })
        }
        (&Method::GET, "/api/learning") => {
            let graph = scan_learning_graph(state);
            let node_count = graph["nodes"].as_array().map(|a| a.len()).unwrap_or(0);
            Some((
                StatusCode::OK,
                json!({
                    "enabled": true,
                    "node_count": node_count,
                    "recent": [],
                }),
            ))
        }
        (&Method::GET, "/api/learning/graph") => Some((StatusCode::OK, scan_learning_graph(state))),
        (&Method::GET, "/api/network/system-proxy") => {
            let proxy_env = detect_system_proxy().map(|raw| redact_proxy_url(&raw));
            Some((
                StatusCode::OK,
                json!({
                    "enabled": proxy_env.is_some(),
                    "proxy_url": proxy_env,
                }),
            ))
        }
        (&Method::GET, "/api/network/proxy") => {
            let proxy_cfg = load_host_proxy_config(state);
            Some((StatusCode::OK, build_host_proxy_json(state, &proxy_cfg)))
        }
        (&Method::PUT, "/api/network/proxy") => {
            let incoming: Value = match parse_json(body, "network proxy") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let proxy_val = incoming.get("proxy").unwrap_or(&incoming);
            let mut next: HostProxyConfig = match serde_json::from_value(proxy_val.clone()) {
                Ok(c) => c,
                Err(err) => {
                    return Some(bad_request(format!("invalid network proxy config: {err}")))
                }
            };
            next.url = next.url.trim().to_string();
            next.no_proxy = next.no_proxy.trim().to_string();
            if let Err(err) = save_host_proxy_config(state, &next) {
                return Some(bad_request(err));
            }
            let payload = build_host_proxy_json(state, &next);
            crate::app_control::publish_change(state, "network.proxy.set", payload.clone());
            Some((StatusCode::OK, json!({ "ok": true, "proxy": payload })))
        }
        (&Method::GET, "/api/network/egress") => {
            let cfg = load_structured_config(state);
            let egress = cfg
                .get("network")
                .and_then(|n| n.get("egress"))
                .cloned()
                .unwrap_or_else(|| json!({ "mode": "direct", "nodes": {} }));
            Some((StatusCode::OK, json!({ "network": { "egress": egress } })))
        }
        (&Method::PUT, "/api/network/egress") => {
            let incoming: Value = match parse_json(body, "network egress") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let egress_val = incoming
                .pointer("/network/egress")
                .or_else(|| incoming.get("egress"))
                .cloned()
                .unwrap_or(incoming);
            if !egress_val.is_object() {
                return Some(bad_request("egress payload must be a JSON object"));
            }
            let mut cfg = load_structured_config(state);
            let root_map = cfg.as_object_mut().unwrap();
            let network_entry = root_map
                .entry("network".to_string())
                .or_insert_with(|| json!({}));
            if let Some(net_map) = network_entry.as_object_mut() {
                net_map.insert("egress".to_string(), egress_val);
            }
            let egress_enabled = is_plugin_enabled(state, "egress-driver");
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "engine": {
                            "state": if egress_enabled { "plugin-managed" } else { "plugin-disabled" },
                            "detail": if egress_enabled {
                                "Saved to config.json; managed by plugins/egress-driver."
                            } else {
                                "Saved to config.json; enable plugins/egress-driver to apply egress rules."
                            }
                        }
                    }),
                ),
                Err(err) => internal_error(err),
            })
        }
        (&Method::GET, "/api/messaging/platforms") => {
            Some((StatusCode::OK, json!({ "platforms": [] })))
        }
        (&Method::GET, "/api/plobi/update/check") => Some((
            StatusCode::OK,
            json!({
                "current_version": env!("CARGO_PKG_VERSION"),
                "latest_version": env!("CARGO_PKG_VERSION"),
                "update_available": false,
            }),
        )),
        _ => None,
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
    fn toolset_toggle_curator_learning_and_update_routes_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-feat-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("memories")).unwrap();
        std::fs::create_dir_all(tmp.join("skills").join("demo-skill")).unwrap();
        std::fs::write(tmp.join("memories").join("MEMORY.md"), "hello").unwrap();
        std::fs::write(
            tmp.join("skills").join("demo-skill").join("SKILL.md"),
            "# demo",
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Toggle filesystem toolset off & verify detail reflects it
        let off = serde_json::to_vec(&json!({ "enabled": false })).unwrap();
        let (st, toggled) = dispatch_feature_route(
            &Method::POST,
            "/api/tools/toolsets/filesystem",
            &off,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled["enabled"], false);

        let (st, detail) =
            dispatch_feature_route(&Method::GET, "/api/tools/toolsets/filesystem", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail["toolset"]["enabled"], false);

        let (st, cfg) = dispatch_feature_route(
            &Method::GET,
            "/api/tools/toolsets/filesystem/config",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cfg["name"], "filesystem");
        assert_eq!(cfg["has_category"], false);
        assert_eq!(cfg["providers"], json!([]));

        let on = serde_json::to_vec(&json!({ "enabled": true })).unwrap();
        let (st, toggled_on) =
            dispatch_feature_route(&Method::PUT, "/api/tools/toolsets/filesystem", &on, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(toggled_on["enabled"], true);

        // Curator pause round-trip
        let (st, _) = dispatch_feature_route(
            &Method::POST,
            "/api/curator/paused",
            &serde_json::to_vec(&json!({ "paused": true })).unwrap(),
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, cur) = dispatch_feature_route(&Method::GET, "/api/curator", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cur["paused"], true);

        // Learning graph scans memories + skills
        let (st, graph) =
            dispatch_feature_route(&Method::GET, "/api/learning/graph", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(graph["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(graph["edges"].as_array().unwrap().len(), 1);

        // Update check & messaging platforms
        let (st, upd) =
            dispatch_feature_route(&Method::GET, "/api/plobi/update/check", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(upd["update_available"], false);

        let (st, msg) =
            dispatch_feature_route(&Method::GET, "/api/messaging/platforms", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(msg["platforms"], json!([]));

        // Host Network Proxy + Egress save & readback (independently preserved)
        let proxy_put = serde_json::to_vec(&json!({
            "mode": "manual",
            "url": "http://127.0.0.1:7890",
            "no_proxy": "localhost, .corp.local",
            "rules": [{ "pattern": "*.anthropic.com", "action": "direct" }]
        }))
        .unwrap();
        let (st, saved_proxy) =
            dispatch_feature_route(&Method::PUT, "/api/network/proxy", &proxy_put, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(saved_proxy["proxy"]["mode"], "manual");
        assert_eq!(saved_proxy["proxy"]["url"], "http://127.0.0.1:7890");

        let egress_put = serde_json::to_vec(&json!({
            "network": { "egress": { "mode": "rule", "nodes": { "hk-1": { "type": "ss" } } } }
        }))
        .unwrap();
        let (st, saved_egress) =
            dispatch_feature_route(&Method::PUT, "/api/network/egress", &egress_put, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(saved_egress["ok"], true);

        let (st, read_proxy) =
            dispatch_feature_route(&Method::GET, "/api/network/proxy", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(read_proxy["url"], "http://127.0.0.1:7890");
        assert_eq!(read_proxy["rules"][0]["action"], "direct");

        let (st, read_egress) =
            dispatch_feature_route(&Method::GET, "/api/network/egress", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(read_egress["network"]["egress"]["mode"], "rule");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn build_toolsets_list_includes_repo_plugin_toolsets_when_dir_is_set() {
        let tmp = std::env::temp_dir().join(format!("plobi-ts-repo-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let repo_plugins = plobi_plugin::resolve_dev_plugins_dir(
            &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
        )
        .expect("expected plugin manifests in dev plugins dir");

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone())
        .with_repo_plugins_dir(repo_plugins);

        let list = build_toolsets_list(&state);
        let names: BTreeSet<&str> = list.iter().filter_map(|v| v["name"].as_str()).collect();
        for expected in [
            "agenda",
            "note",
            "office-cli",
            "browser",
            "diary",
            "dossier",
            "delegation",
            "virtuosos",
        ] {
            assert!(
                names.contains(expected),
                "expected plugin toolset '{expected}' in {names:?}"
            );
        }

        assert!(
            list.len() > 10,
            "expected built-in + plugin toolsets, got {}",
            list.len()
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn toolsets_catalog_and_install_resolve_plugin_toolsets() {
        let tmp = std::env::temp_dir().join(format!("plobi-toolset-cat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(
            tmp.join("config.yaml"),
            format!(
                "plugins:\n  registry_url: {}\n",
                ["https", "://", "registry.invalid", "/plugins-index.json"].concat()
            ),
        )
        .unwrap();
        let dl_url = ["https", "://", "example.invalid", "/sample-1.0.0.tar.gz"].concat();
        std::fs::write(
            tmp.join("plugins_index_cache.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "plugins": [{
                    "name": "sample-ext",
                    "version": "1.0.0",
                    "description": "Sample extension",
                    "download_url": dl_url,
                    "toolsets": [{
                        "name": "sample_tools",
                        "description": "Downloadable sample tools",
                        "tools": ["sample_ping"]
                    }]
                }]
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

        let (st, cat) =
            dispatch_feature_route(&Method::GET, "/api/tools/toolsets/catalog", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        let items = cat["toolsets"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["name"], "sample_tools");
        assert_eq!(items[0]["plugin"], "sample-ext");
        assert_eq!(items[0]["installed"], false);

        let (st_miss, _) = dispatch_feature_route(
            &Method::POST,
            "/api/tools/toolsets/install",
            &serde_json::to_vec(&json!({ "name": "nonexistent_toolset" })).unwrap(),
            &state,
        )
        .unwrap();
        assert_eq!(st_miss, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
