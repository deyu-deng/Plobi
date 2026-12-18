use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::{load_structured_config, plobi_home_for_state, save_structured_config};
use hyper::{Method, StatusCode};
use plobi_plugin::{is_safe_plugin_name, load_manifest};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Deserialize)]
struct CapabilityGrantPayload {
    plugin: String,
    capability: String,
    #[serde(default = "default_true")]
    granted: bool,
}

fn default_true() -> bool {
    true
}

fn disabled_plugins_from_config(cfg: &Value) -> BTreeSet<String> {
    cfg.get("plugins")
        .and_then(|p| p.get("disabled"))
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn scan_plugins_dir(dir: &Path, disabled: &BTreeSet<String>) -> (Vec<Value>, Vec<Value>) {
    let mut plugins = Vec::new();
    let mut slots = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (plugins, slots);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if !is_safe_plugin_name(&dir_name) {
            continue;
        }
        let (manifest, has_manifest) = load_manifest(&path, &dir_name);
        let enabled = !disabled.contains(&manifest.name) && !disabled.contains(&dir_name);

        if enabled {
            for slot in &manifest.slots {
                slots.push(slot.clone());
            }
        }

        plugins.push(json!({
            "name": manifest.name,
            "dir": dir_name,
            "version": manifest.version,
            "developer": manifest.developer,
            "description": manifest.description,
            "ui_entry": manifest.ui_entry,
            "capabilities": manifest.capabilities,
            "has_backend": manifest.has_backend(),
            "mcp": manifest.mcp,
            "acp": manifest.acp,
            "enabled": enabled,
            "has_manifest": has_manifest,
        }));
    }
    plugins.sort_by(|a, b| {
        a["name"]
            .as_str()
            .unwrap_or("")
            .cmp(b["name"].as_str().unwrap_or(""))
    });
    (plugins, slots)
}

fn parse_agent_plugin_toggle(path: &str) -> Option<(String, bool)> {
    let rest = path.strip_prefix("/api/dashboard/agent-plugins/")?;
    if let Some(name) = rest.strip_suffix("/enable") {
        let decoded = percent_decode_segment(name.trim_end_matches('/'));
        return is_safe_plugin_name(&decoded).then_some((decoded, true));
    }
    if let Some(name) = rest.strip_suffix("/disable") {
        let decoded = percent_decode_segment(name.trim_end_matches('/'));
        return is_safe_plugin_name(&decoded).then_some((decoded, false));
    }
    None
}

fn parse_agent_plugin_delete(path: &str) -> Option<String> {
    let rest = path
        .strip_prefix("/api/dashboard/agent-plugins/")?
        .trim_end_matches('/');
    if rest.contains('/') || rest == "install" {
        return None;
    }
    let decoded = percent_decode_segment(rest);
    is_safe_plugin_name(&decoded).then_some(decoded)
}

fn set_plugin_enabled(state: &GatewayState, name: &str, enabled: bool) -> Result<(), String> {
    let mut cfg = load_structured_config(state);
    let mut disabled = disabled_plugins_from_config(&cfg);
    if enabled {
        disabled.remove(name);
    } else {
        disabled.insert(name.to_string());
    }
    let list: Vec<Value> = disabled.into_iter().map(Value::String).collect();
    if let Some(root) = cfg.as_object_mut() {
        let plugins_obj = root
            .entry("plugins".to_string())
            .or_insert_with(|| json!({}));
        if let Some(map) = plugins_obj.as_object_mut() {
            map.insert("disabled".to_string(), Value::Array(list));
        }
    }
    save_structured_config(state, &cfg)
}

/// Handles `/api/slots`, `/api/dashboard/plugins*`, `/api/dashboard/agent-plugins/*`,
/// and `/api/plugin-capabilities*`.
pub fn dispatch_plugin_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/slots") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (_, slots) =
                scan_plugins_dir(&plobi_home_for_state(state).join("plugins"), &disabled);
            Some((StatusCode::OK, json!({ "slots": slots })))
        }
        (&Method::GET, "/api/dashboard/plugins")
        | (&Method::GET, "/api/dashboard/plugins/hub")
        | (&Method::POST, "/api/dashboard/plugins/rescan") => {
            let cfg = load_structured_config(state);
            let disabled = disabled_plugins_from_config(&cfg);
            let (plugins, slots) =
                scan_plugins_dir(&plobi_home_for_state(state).join("plugins"), &disabled);
            Some((
                StatusCode::OK,
                json!({
                    "plugins": plugins,
                    "agent_plugins": plugins,
                    "panel_plugins": [],
                    "slots": slots,
                }),
            ))
        }
        (&Method::POST, p) if p.starts_with("/api/dashboard/agent-plugins/") => {
            let (name, enabled) = parse_agent_plugin_toggle(p)?;
            match set_plugin_enabled(state, &name, enabled) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({ "ok": true, "name": name, "enabled": enabled }),
                )),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::DELETE, p) if p.starts_with("/api/dashboard/agent-plugins/") => {
            let name = parse_agent_plugin_delete(p)?;
            let target = plobi_home_for_state(state).join("plugins").join(&name);
            if !target.is_dir() {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("plugin '{name}' not found") }),
                ));
            }
            if let Err(err) = std::fs::remove_dir_all(&target) {
                return Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                ));
            }
            let _ = set_plugin_enabled(state, &name, true);
            Some((StatusCode::OK, json!({ "ok": true, "deleted": name })))
        }
        (&Method::GET, "/api/plugin-capabilities") => {
            let cfg = load_structured_config(state);
            let caps = cfg
                .get("plugins")
                .and_then(|p| p.get("capabilities"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some((StatusCode::OK, json!({ "capabilities": caps })))
        }
        (&Method::POST, "/api/plugin-capabilities/grant") => {
            let Ok(payload) = serde_json::from_slice::<CapabilityGrantPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid capability grant json" }),
                ));
            };
            let plugin = payload.plugin.trim();
            let cap = payload.capability.trim();
            if !is_safe_plugin_name(plugin) || cap.is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid plugin or capability name" }),
                ));
            }
            let mut cfg = load_structured_config(state);
            if let Some(root) = cfg.as_object_mut() {
                let plugins_obj = root
                    .entry("plugins".to_string())
                    .or_insert_with(|| json!({}));
                if let Some(pm) = plugins_obj.as_object_mut() {
                    let caps_obj = pm
                        .entry("capabilities".to_string())
                        .or_insert_with(|| json!({}));
                    if let Some(cm) = caps_obj.as_object_mut() {
                        let plugin_caps = cm
                            .entry(plugin.to_string())
                            .or_insert_with(|| json!({}));
                        if let Some(entry_map) = plugin_caps.as_object_mut() {
                            entry_map.insert(cap.to_string(), json!(payload.granted));
                        }
                    }
                }
            }
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "plugin": plugin,
                        "capability": cap,
                        "granted": payload.granted,
                    }),
                )),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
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
    fn scans_plugins_slots_toggles_grants_and_deletes_safely() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-gw-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let pdir = tmp.join("plugins").join("office");
        std::fs::create_dir_all(&pdir).unwrap();
        std::fs::write(
            pdir.join("plugin.json"),
            serde_json::to_string(&json!({
                "name": "office",
                "version": "1.0.0",
                "developer": "Plobi",
                "slots": [{ "id": "office-panel", "title": "Office" }]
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

        let (st, hub) =
            dispatch_plugin_route(&Method::GET, "/api/dashboard/plugins/hub", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(hub["plugins"][0]["name"], "office");
        assert_eq!(hub["plugins"][0]["enabled"], true);
        assert_eq!(hub["slots"].as_array().unwrap().len(), 1);

        // Disable hides plugin slots
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/office/disable",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, slots_after) =
            dispatch_plugin_route(&Method::GET, "/api/slots", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(slots_after["slots"].as_array().unwrap().is_empty());

        // Capability grant persists
        let grant_body = serde_json::to_vec(&json!({
            "plugin": "office",
            "capability": "fs:read",
            "granted": true
        }))
        .unwrap();
        let (st, _) = dispatch_plugin_route(
            &Method::POST,
            "/api/plugin-capabilities/grant",
            &grant_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, caps) =
            dispatch_plugin_route(&Method::GET, "/api/plugin-capabilities", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(caps["capabilities"]["office"]["fs:read"], true);

        // Traversal delete is rejected
        assert!(dispatch_plugin_route(
            &Method::DELETE,
            "/api/dashboard/agent-plugins/..%2Fetc",
            &[],
            &state
        )
        .is_none());

        // Valid delete removes plugin dir
        let (st, del) = dispatch_plugin_route(
            &Method::DELETE,
            "/api/dashboard/agent-plugins/office",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], "office");
        assert!(!pdir.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
