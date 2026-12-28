use crate::acp_routes::{persist_acp, sync_guest_tool};
use crate::agent_routes::user_roster_json;
use crate::feature_routes::{
    build_host_proxy_json, load_host_proxy_config, save_host_proxy_config, set_toolset_enabled,
};
use crate::interactions::make_runtime_interaction_handler;
use crate::plugin_routes::{
    disabled_plugins_from_config, scan_plugins, set_plugin_enabled, sync_plugin_backends,
};
use crate::routes::GatewayState;
use crate::settings_routes::{
    deep_merge_json, load_structured_config, plobi_home_for_state, save_structured_config,
};
use crate::skills_routes::{list_skills_json, set_skill_enabled};
use crate::system_routes::{
    peer_devices_list_json, peer_devices_pair, peer_devices_set_scopes, peer_devices_sync,
};
use crate::virtuoso_routes::{list_virtuosos_json, update_virtuoso_role};
use plobi_acp::AcpAgentEntry;
use plobi_mcp::McpServerConfig;
use plobi_runtime::{
    delete_roster_agent, dissolve_roster_agent, patch_roster_agent, read_agent_soul,
    sanitize_agent_id, set_agent_model_override, set_agent_tool_prefs, suggest_agent_name,
    upsert_roster_agent, write_agent_soul, AppControlConfirmMode, AppControlHandler,
    AppControlTool, RosterAgent, RosterAgentPatch, RuntimeEvent,
};
use plobi_state::SessionDb;
use plobi_tools::{ToolError, ToolFuture, ToolResult};
use serde_json::{json, Value};
use std::sync::{Arc, Weak};

/// Bridges `AgentRuntime`'s `app_control` tool directly onto `GatewayState`,
/// guaranteeing 100% symmetry between Agent self-modification and desktop UI controls.
pub struct GatewayAppControl {
    state: Weak<GatewayState>,
}

impl GatewayAppControl {
    pub fn new(state: Weak<GatewayState>) -> Self {
        Self { state }
    }

    fn upgrade_state(&self) -> ToolResult<Arc<GatewayState>> {
        self.state
            .upgrade()
            .ok_or_else(|| ToolError::Execution("gateway state no longer active".into()))
    }
}

fn require_str<'a>(params: &'a Value, key: &str) -> ToolResult<&'a str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::InvalidArguments(format!("missing non-empty '{key}'")))
}

fn optional_str_vec(params: &Value, key: &str) -> Option<Vec<String>> {
    params.get(key).and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect()
    })
}

pub(crate) fn publish_change(state: &GatewayState, action: &str, detail: Value) {
    state.hub.publish(
        SessionDb::canonical_agent_thread_id("default"),
        RuntimeEvent::SessionInfo {
            payload: json!({
                "event": "app_state_changed",
                "action": action,
                "detail": detail,
            }),
        },
    );
}

impl AppControlHandler for GatewayAppControl {
    fn confirm_mode(&self) -> AppControlConfirmMode {
        let Some(state) = self.state.upgrade() else {
            return AppControlConfirmMode::Tiered;
        };
        let cfg = load_structured_config(&state);
        cfg.get("app_control")
            .and_then(|c| c.get("confirm_mode"))
            .and_then(Value::as_str)
            .map(AppControlConfirmMode::from_str_lossy)
            .unwrap_or(AppControlConfirmMode::Tiered)
    }

    fn execute<'a>(
        &'a self,
        action: &'a str,
        params: &'a Value,
    ) -> ToolFuture<'a, ToolResult<Value>> {
        let state_res = self.upgrade_state();
        let action = action.trim().to_string();
        let params = params.clone();

        Box::pin(async move {
            let state = state_res?;
            let home = plobi_home_for_state(&state);

            match action.as_str() {
                "config.get" => Ok(load_structured_config(&state)),
                "config.patch" => {
                    let patch = params.get("config").unwrap_or(&params);
                    if !patch.is_object() {
                        return Err(ToolError::InvalidArguments(
                            "config patch must be a JSON object".into(),
                        ));
                    }
                    let mut cfg = load_structured_config(&state);
                    deep_merge_json(&mut cfg, patch);
                    save_structured_config(&state, &cfg).map_err(ToolError::Execution)?;
                    if patch.get("plugins").is_some() || patch.get("delegation").is_some() {
                        let _ = sync_plugin_backends(&state);
                    }
                    if patch.get("network").is_some() {
                        let _ = state.reload_providers();
                    }
                    publish_change(&state, &action, patch.clone());
                    Ok(json!({ "ok": true, "config": cfg }))
                }

                "network.proxy.get" => {
                    let proxy_cfg = load_host_proxy_config(&state);
                    Ok(build_host_proxy_json(&state, &proxy_cfg))
                }
                "network.proxy.set" => {
                    let proxy_val = params.get("proxy").unwrap_or(&params);
                    let mut next: plobi_proxy::HostProxyConfig =
                        serde_json::from_value(proxy_val.clone()).map_err(|e| {
                            ToolError::InvalidArguments(format!(
                                "invalid network proxy config: {e}"
                            ))
                        })?;
                    next.url = next.url.trim().to_string();
                    next.no_proxy = next.no_proxy.trim().to_string();
                    save_host_proxy_config(&state, &next).map_err(ToolError::InvalidArguments)?;
                    let payload = build_host_proxy_json(&state, &next);
                    publish_change(&state, &action, payload.clone());
                    Ok(json!({ "ok": true, "proxy": payload }))
                }

                "agents.list" => Ok(json!({ "agents": user_roster_json(&state) })),
                "agents.create" => {
                    let display_name = params
                        .get("displayName")
                        .or_else(|| params.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let raw_id = params
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| {
                            params
                                .get("displayNameEn")
                                .and_then(Value::as_str)
                                .map(sanitize_agent_id)
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| suggest_agent_name(&display_name).0)
                        });
                    let mut agent = RosterAgent::default_entry(&raw_id);
                    if !display_name.is_empty() {
                        agent.display_name = display_name;
                    }
                    if let Some(en) = params.get("displayNameEn").and_then(Value::as_str) {
                        agent.display_name_en = en.to_string();
                    }
                    if let Some(cat) = params.get("category").and_then(Value::as_str) {
                        if !cat.trim().is_empty() {
                            agent.category = cat.trim().to_string();
                        }
                    }
                    if let Some(desc) = params.get("description").and_then(Value::as_str) {
                        agent.description = desc.to_string();
                    }
                    if let Some(icon) = params.get("icon").and_then(Value::as_str) {
                        agent.icon = icon.to_string();
                    }
                    if let Some(color) = params.get("color").and_then(Value::as_str) {
                        agent.color = color.to_string();
                    }
                    if let Some(paths) = optional_str_vec(&params, "projectPaths") {
                        agent.project_paths = paths;
                    } else if let Some(single) = params.get("projectPath").and_then(Value::as_str) {
                        if !single.trim().is_empty() {
                            agent.project_paths = vec![single.trim().to_string()];
                        }
                    }
                    let soul = params.get("soul").and_then(Value::as_str);
                    let created =
                        upsert_roster_agent(&home, agent, soul).map_err(ToolError::Execution)?;
                    let _ = state.db.ensure_agent_thread(
                        &created.id,
                        "desktop",
                        None,
                        created.project_paths.first().map(String::as_str),
                    );
                    publish_change(&state, &action, json!({ "id": created.id }));
                    Ok(json!({ "ok": true, "agent": created }))
                }
                "agents.update" => {
                    let id = require_str(&params, "id")?;
                    let updated = patch_roster_agent(
                        &home,
                        id,
                        RosterAgentPatch {
                            display_name: params
                                .get("displayName")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            display_name_en: params
                                .get("displayNameEn")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            category: params
                                .get("category")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            description: params
                                .get("description")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            icon: params
                                .get("icon")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            color: params
                                .get("color")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                            project_paths: optional_str_vec(&params, "projectPaths"),
                            approval_mode: params
                                .get("approvalMode")
                                .and_then(Value::as_str)
                                .map(ToString::to_string),
                        },
                    )
                    .map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "id": updated.id }));
                    Ok(json!({ "ok": true, "agent": updated }))
                }
                "agents.dissolve" => {
                    let id = require_str(&params, "id")?;
                    let dissolved =
                        dissolve_roster_agent(&home, id).map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "id": dissolved.id }));
                    Ok(json!({ "ok": true, "agent": dissolved }))
                }
                "agents.delete" => {
                    let id = require_str(&params, "id")?;
                    let removed = delete_roster_agent(&home, id).map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "id": id, "removed": removed }));
                    Ok(json!({ "ok": true, "deleted": id, "removed": removed }))
                }
                "agents.get_soul" => {
                    let id = require_str(&params, "id")?;
                    Ok(json!({ "id": id, "content": read_agent_soul(&home, id) }))
                }
                "agents.set_soul" => {
                    let id = require_str(&params, "id")?;
                    let content = params
                        .get("content")
                        .and_then(Value::as_str)
                        .ok_or_else(|| ToolError::InvalidArguments("missing 'content'".into()))?;
                    write_agent_soul(&home, id, content).map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "id": id }));
                    Ok(json!({ "ok": true, "id": id }))
                }
                "agents.set_model" => {
                    let id = require_str(&params, "id")?;
                    let provider = params.get("provider").and_then(Value::as_str).unwrap_or("");
                    let model = params.get("model").and_then(Value::as_str).unwrap_or("");
                    let (cleared, p, m) = set_agent_model_override(&home, id, provider, model)
                        .map_err(ToolError::Execution)?;
                    publish_change(
                        &state,
                        &action,
                        json!({ "id": id, "provider": p, "model": m }),
                    );
                    Ok(json!({ "ok": true, "cleared": cleared, "provider": p, "model": m }))
                }
                "agents.set_tool_prefs" => {
                    let id = require_str(&params, "id")?;
                    let updated = set_agent_tool_prefs(
                        &home,
                        id,
                        optional_str_vec(&params, "disabledToolsets"),
                        optional_str_vec(&params, "disabledSkills"),
                        optional_str_vec(&params, "disabledMcpServers"),
                    )
                    .map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "id": updated.id }));
                    Ok(json!({ "ok": true, "agent": updated }))
                }

                "plugins.list" => {
                    let cfg = load_structured_config(&state);
                    let disabled = disabled_plugins_from_config(&cfg);
                    let (plugins, slots) = scan_plugins(&state, &disabled);
                    Ok(json!({ "plugins": plugins, "slots": slots }))
                }
                "plugins.set_enabled" => {
                    let name = require_str(&params, "name")?;
                    let enabled =
                        params
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .ok_or_else(|| {
                                ToolError::InvalidArguments("missing bool 'enabled'".into())
                            })?;
                    set_plugin_enabled(&state, name, enabled).map_err(ToolError::Execution)?;
                    let sync = sync_plugin_backends(&state);
                    publish_change(&state, &action, json!({ "name": name, "enabled": enabled }));
                    Ok(
                        json!({ "ok": true, "name": name, "enabled": enabled, "backend_sync": sync }),
                    )
                }

                "skills.list" => Ok(json!({ "skills": list_skills_json(&state) })),
                "skills.set_enabled" => {
                    let name = require_str(&params, "name")?;
                    let enabled =
                        params
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .ok_or_else(|| {
                                ToolError::InvalidArguments("missing bool 'enabled'".into())
                            })?;
                    set_skill_enabled(&state, name, enabled).map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "name": name, "enabled": enabled }));
                    Ok(json!({ "ok": true, "name": name, "enabled": enabled }))
                }

                "toolsets.set_enabled" => {
                    let name = require_str(&params, "name")?;
                    let enabled =
                        params
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .ok_or_else(|| {
                                ToolError::InvalidArguments("missing bool 'enabled'".into())
                            })?;
                    set_toolset_enabled(&state, name, enabled).map_err(ToolError::Execution)?;
                    publish_change(&state, &action, json!({ "name": name, "enabled": enabled }));
                    Ok(json!({ "ok": true, "name": name, "enabled": enabled }))
                }

                "virtuosos.list" => Ok(list_virtuosos_json(&state)),
                "virtuosos.update" => {
                    let role = require_str(&params, "role")?;
                    let res = update_virtuoso_role(
                        &state,
                        role,
                        params.get("model").and_then(Value::as_str),
                        optional_str_vec(&params, "disabled_capabilities"),
                        optional_str_vec(&params, "enabled_capabilities"),
                    )
                    .map_err(|(_, body)| ToolError::Execution(body.to_string()))?;
                    publish_change(&state, &action, json!({ "role": role }));
                    Ok(json!({ "ok": true, "data": res }))
                }

                "mcp.list" => Ok(json!({ "servers": state.mcp.list_servers() })),
                "mcp.upsert" => {
                    let cfg: McpServerConfig =
                        serde_json::from_value(params.clone()).map_err(|e| {
                            ToolError::InvalidArguments(format!("invalid mcp config: {e}"))
                        })?;
                    if cfg.name.trim().is_empty() {
                        return Err(ToolError::InvalidArguments(
                            "mcp server name must not be empty".into(),
                        ));
                    }
                    let name = cfg.name.clone();
                    state.mcp.upsert_server(cfg);
                    if let Some(ref path) = state.mcp_path {
                        let _ = state.mcp.save_user_servers_to(path);
                    }
                    publish_change(&state, &action, json!({ "name": name }));
                    Ok(json!({ "ok": true, "name": name }))
                }
                "mcp.set_enabled" => {
                    let name = require_str(&params, "name")?;
                    let enabled =
                        params
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .ok_or_else(|| {
                                ToolError::InvalidArguments("missing bool 'enabled'".into())
                            })?;
                    if !state.mcp.set_server_enabled(name, enabled) {
                        return Err(ToolError::NotFound(format!("mcp server '{name}'")));
                    }
                    if let Some(ref path) = state.mcp_path {
                        let _ = state.mcp.save_user_servers_to(path);
                    }
                    publish_change(&state, &action, json!({ "name": name, "enabled": enabled }));
                    Ok(json!({ "ok": true, "name": name, "enabled": enabled }))
                }
                "mcp.remove" => {
                    let name = require_str(&params, "name")?;
                    let removed = state.mcp.remove_server(name).is_some();
                    if let Some(ref path) = state.mcp_path {
                        let _ = state.mcp.save_user_servers_to(path);
                    }
                    publish_change(&state, &action, json!({ "name": name, "removed": removed }));
                    Ok(json!({ "ok": true, "removed": removed }))
                }

                "acp.list" => {
                    let list = state
                        .acp
                        .lock()
                        .map(|r| r.list().into_iter().cloned().collect::<Vec<_>>())
                        .unwrap_or_default();
                    Ok(json!({ "agents": list }))
                }
                "acp.register" => {
                    let entry: AcpAgentEntry =
                        serde_json::from_value(params.clone()).map_err(|e| {
                            ToolError::InvalidArguments(format!("invalid acp entry: {e}"))
                        })?;
                    if entry.id.trim().is_empty() || entry.command.trim().is_empty() {
                        return Err(ToolError::InvalidArguments(
                            "acp id and command required".into(),
                        ));
                    }
                    let id = entry.id.clone();
                    {
                        let mut guard = state
                            .acp
                            .lock()
                            .map_err(|_| ToolError::Execution("acp lock poisoned".into()))?;
                        guard.register(entry);
                        persist_acp(&guard, &state);
                    }
                    let _ = sync_guest_tool(&state);
                    publish_change(&state, &action, json!({ "id": id }));
                    Ok(json!({ "ok": true, "id": id }))
                }
                "acp.remove" => {
                    let id = require_str(&params, "id")?;
                    let removed = {
                        let mut guard = state
                            .acp
                            .lock()
                            .map_err(|_| ToolError::Execution("acp lock poisoned".into()))?;
                        let r = guard.remove(id).is_some();
                        if r {
                            persist_acp(&guard, &state);
                        }
                        r
                    };
                    let _ = sync_guest_tool(&state);
                    publish_change(&state, &action, json!({ "id": id, "removed": removed }));
                    Ok(json!({ "ok": true, "removed": removed }))
                }

                "devices.list" => Ok(peer_devices_list_json(&state)),
                "devices.pair" => {
                    let res = peer_devices_pair(&state, &params)
                        .map_err(|(_, body)| ToolError::Execution(body.to_string()))?;
                    let device_id = res["device"]["device_id"].clone();
                    publish_change(&state, &action, json!({ "device_id": device_id }));
                    Ok(res)
                }
                "devices.set_scopes" => {
                    let res = peer_devices_set_scopes(&state, &params)
                        .map_err(|(_, body)| ToolError::Execution(body.to_string()))?;
                    let device_id = res["device"]["device_id"].clone();
                    publish_change(&state, &action, json!({ "device_id": device_id }));
                    Ok(res)
                }
                "devices.sync" => {
                    let res = peer_devices_sync(&state, &params)
                        .map_err(|(_, body)| ToolError::Execution(body.to_string()))?;
                    let device_id = res["peer"]["device_id"].clone();
                    publish_change(&state, &action, json!({ "device_id": device_id }));
                    Ok(res)
                }

                other => Err(ToolError::InvalidArguments(format!(
                    "unsupported app_control action '{other}'"
                ))),
            }
        })
    }
}

/// Attaches the symmetric `app_control` runtime tool to a shared `GatewayState`
/// using a `Weak<GatewayState>` reference so no cycle is created.
pub fn attach_app_control(shared_state: &Arc<GatewayState>) {
    let handler: Arc<dyn AppControlHandler> =
        Arc::new(GatewayAppControl::new(Arc::downgrade(shared_state)));
    let interaction = make_runtime_interaction_handler(
        shared_state.interactions.clone(),
        shared_state.hub.clone(),
    );
    shared_state
        .tools
        .register(Arc::new(AppControlTool::new(handler, Some(interaction))));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::dispatch_route;
    use hyper::Method;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::{ToolContext, ToolRegistry};
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    #[tokio::test]
    async fn app_control_matches_http_routes_symmetrically() {
        let tmp = std::env::temp_dir().join(format!("plobi-ac-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plugins_dir = tmp.join("plugins");
        std::fs::create_dir_all(plugins_dir.join("diary")).unwrap();
        std::fs::create_dir_all(plugins_dir.join("virtuosos")).unwrap();
        std::fs::write(plugins_dir.join("diary/plugin.json"), r#"{"name":"diary"}"#).unwrap();
        std::fs::write(
            plugins_dir.join("virtuosos/plugin.json"),
            r#"{"name":"virtuosos","virtuosos":[{"key":"file","label":"文件","mark":"文","duty":"Handle files","default_toolsets":["filesystem"]}]}"#,
        )
        .unwrap();

        let state = Arc::new(
            GatewayState::new(
                Arc::new(SessionDb::open_in_memory().unwrap()),
                Arc::new(ToolRegistry::with_builtins()),
                Arc::new(Mutex::new(CronScheduler::new())),
            )
            .with_plobi_home(tmp.clone()),
        );
        let _ = sync_plugin_backends(&state);
        attach_app_control(&state);

        let ctx = ToolContext::default();

        // 1. Agent creates another Agent + sets its SOUL via app_control
        let res = state
            .tools
            .dispatch(
                &ctx,
                "app_control",
                &json!({
                    "action": "agents.create",
                    "params": {
                        "id": "writer",
                        "displayName": "写作助手",
                        "soul": "You write crisp prose."
                    }
                }),
            )
            .await
            .unwrap();
        assert!(!res.is_error);

        // Verify identical state visible via HTTP GET /api/agents and GET /api/agents/writer/soul
        let empty = BTreeMap::new();
        let (_, roster_http) = dispatch_route(&Method::GET, "/api/agents", &empty, &[], &state);
        assert!(roster_http["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["id"] == "writer" && a["displayName"] == "写作助手"));
        let (_, soul_http) =
            dispatch_route(&Method::GET, "/api/agents/writer/soul", &empty, &[], &state);
        assert_eq!(soul_http["content"], "You write crisp prose.");

        // 2. Patch config + toggle plugin + update virtuoso via app_control
        state
            .tools
            .dispatch(
                &ctx,
                "app_control",
                &json!({
                    "action": "config.patch",
                    "params": { "ui": { "theme": "midnight" } }
                }),
            )
            .await
            .unwrap();
        state
            .tools
            .dispatch(
                &ctx,
                "app_control",
                &json!({
                    "action": "plugins.set_enabled",
                    "params": { "name": "diary", "enabled": false }
                }),
            )
            .await
            .unwrap();
        state
            .tools
            .dispatch(
                &ctx,
                "app_control",
                &json!({
                    "action": "virtuosos.update",
                    "params": { "role": "file", "model": "fast-file-1" }
                }),
            )
            .await
            .unwrap();

        let (_, cfg_http) = dispatch_route(&Method::GET, "/api/config", &empty, &[], &state);
        assert_eq!(cfg_http["ui"]["theme"], "midnight");

        let (_, hub_http) = dispatch_route(
            &Method::GET,
            "/api/dashboard/plugins/hub",
            &empty,
            &[],
            &state,
        );
        let diary_row = hub_http["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "diary")
            .unwrap();
        assert_eq!(diary_row["enabled"], false);

        let (_, virt_http) =
            dispatch_route(&Method::GET, "/api/virtuosos/roles", &empty, &[], &state);
        assert_eq!(virt_http["data"]["roles"][0]["model"], "fast-file-1");

        // 3. Symmetric network.proxy.set + network.proxy.get via app_control
        let set_proxy = state
            .tools
            .dispatch(
                &ctx,
                "app_control",
                &json!({
                    "action": "network.proxy.set",
                    "params": {
                        "mode": "manual",
                        "url": "http://127.0.0.1:7890",
                        "no_proxy": "localhost"
                    }
                }),
            )
            .await
            .unwrap();
        assert!(!set_proxy.is_error);
        let (_, proxy_http) =
            dispatch_route(&Method::GET, "/api/network/proxy", &empty, &[], &state);
        assert_eq!(proxy_http["mode"], "manual");
        assert_eq!(proxy_http["url"], "http://127.0.0.1:7890");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
