use crate::http_util::{bad_request, extract_single_segment, internal_error, not_found, parse_json};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_runtime::{
    capability_key_to_toolsets, effective_virtuoso_toolsets, load_virtuoso_overrides,
    save_virtuoso_overrides, VirtuosoRoleConfig, VirtuosoRoleOverride, VIRTUOSO_CAPABILITY_POOL,
};
use plobi_state::ListSessionsQuery;
use plobi_tools::ToolOrigin;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
struct UpdateVirtuosoRolePayload {
    model: Option<String>,
    disabled_capabilities: Option<Vec<String>>,
    enabled_capabilities: Option<Vec<String>>,
}

fn legacy_capabilities_json() -> Vec<Value> {
    VIRTUOSO_CAPABILITY_POOL
        .iter()
        .map(|(key, label, _)| json!({ "key": key, "label": label }))
        .collect()
}

fn global_capabilities_json(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled_toolsets: BTreeSet<String> = cfg
        .get("toolsets")
        .and_then(|t| t.get("disabled"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let disabled_skills: BTreeSet<String> = cfg
        .get("skills")
        .and_then(|s| s.get("disabled"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_default();

    let mut items: Vec<Value> = Vec::new();
    let mut seen_keys = BTreeSet::new();

    // 1. Unified capabilities derived directly from `ToolRegistry` descriptors.
    for desc in state.tools.list_descriptors(None) {
        let (key, kind, label) = match desc.origin {
            ToolOrigin::Mcp => {
                let server = desc.source_id.strip_prefix("mcp:").unwrap_or(&desc.source_id);
                (
                    format!("mcp:{server}"),
                    "mcp",
                    format!("MCP: {server}"),
                )
            }
            ToolOrigin::Builtin | ToolOrigin::Runtime | ToolOrigin::Plugin => {
                let ts = desc.toolset.to_ascii_lowercase();
                (format!("toolset:{ts}"), "toolset", desc.toolset.clone())
            }
        };
        if !seen_keys.insert(key.clone()) {
            continue;
        }
        let global_enabled =
            !disabled_toolsets.contains(&desc.toolset.to_ascii_lowercase())
                && !disabled_toolsets.contains(&desc.source_id.to_ascii_lowercase());
        items.push(json!({
            "id": key,
            "key": key,
            "kind": kind,
            "label": label,
            "description": desc.description,
            "global_enabled": global_enabled,
        }));
    }

    // 2. Installed skills under `$PLOBI_HOME/skills`.
    let skills_dir = plobi_home_for_state(state).join("skills");
    if let Ok(entries) = std::fs::read_dir(skills_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() || !path.join("SKILL.md").is_file() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let key = format!("skill:{dir_name}");
            if !seen_keys.insert(key.clone()) {
                continue;
            }
            items.push(json!({
                "id": dir_name,
                "key": key,
                "kind": "skill",
                "label": dir_name,
                "global_enabled": !disabled_skills.contains(&dir_name.to_ascii_lowercase()),
            }));
        }
    }

    items
}

fn build_role_view(
    role: &VirtuosoRoleConfig,
    overrides: &BTreeMap<String, VirtuosoRoleOverride>,
) -> Value {
    let ov = overrides.get(&role.key).cloned().unwrap_or_default();
    let effective_toolsets = effective_virtuoso_toolsets(role, &ov);

    let mut effective_labels = Vec::new();
    let mut missing_labels = Vec::new();
    for (cap_key, label, _) in VIRTUOSO_CAPABILITY_POOL {
        let is_default = role
            .default_capabilities
            .iter()
            .any(|c| c.eq_ignore_ascii_case(cap_key));
        let cap_toolsets = capability_key_to_toolsets(cap_key);
        let active = cap_toolsets
            .iter()
            .all(|ts| effective_toolsets.contains(ts));
        if is_default {
            if active {
                effective_labels.push((*label).to_string());
            } else {
                missing_labels.push((*label).to_string());
            }
        } else if !cap_toolsets.is_empty() && active {
            effective_labels.push((*label).to_string());
        }
    }

    let cap_labels: Vec<String> = role
        .default_capabilities
        .iter()
        .map(|k| {
            VIRTUOSO_CAPABILITY_POOL
                .iter()
                .find(|(ck, _, _)| ck.eq_ignore_ascii_case(k))
                .map(|(_, label, _)| (*label).to_string())
                .unwrap_or_else(|| k.clone())
        })
        .collect();

    json!({
        "key": role.key,
        "label": role.label,
        "mark": role.mark,
        "duty": role.duty,
        "toolsets": role.default_toolsets,
        "capabilities": cap_labels,
        "default_capability_keys": role.default_capability_keys(),
        "effective_toolsets": effective_toolsets,
        "effective_capabilities": effective_labels,
        "missing_capabilities": missing_labels,
        "disabled_capabilities": ov.disabled_capabilities,
        "enabled_capabilities": ov.enabled_capabilities,
        "model": ov.model.filter(|m| !m.trim().is_empty()),
    })
}

pub(crate) fn list_virtuosos_json(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let overrides = load_virtuoso_overrides(&home);
    let roles: Vec<Value> = state
        .delegation
        .list_roles()
        .iter()
        .map(|r| build_role_view(r, &overrides))
        .collect();
    json!({
        "roles": roles,
        "capabilities": legacy_capabilities_json(),
        "global_capabilities": global_capabilities_json(state),
    })
}

pub(crate) fn update_virtuoso_role(
    state: &GatewayState,
    role_key: &str,
    model: Option<&str>,
    disabled_capabilities: Option<Vec<String>>,
    enabled_capabilities: Option<Vec<String>>,
) -> Result<Value, (StatusCode, Value)> {
    let Some(role) = state.delegation.get_role(role_key) else {
        return Err(not_found(format!("virtuoso role '{role_key}' not found")));
    };
    let home = plobi_home_for_state(state);
    let mut overrides = load_virtuoso_overrides(&home);
    let entry = overrides.entry(role.key.clone()).or_default();

    if let Some(model_raw) = model {
        let clean = model_raw.trim();
        entry.model = if clean.is_empty() {
            None
        } else {
            Some(clean.to_string())
        };
    }
    if let Some(disabled) = disabled_capabilities {
        entry.disabled_capabilities = disabled;
    }
    if let Some(enabled) = enabled_capabilities {
        entry.enabled_capabilities = enabled;
    }

    let updated_model = entry.model.clone();
    let updated_disabled = entry.disabled_capabilities.clone();
    let updated_enabled = entry.enabled_capabilities.clone();

    save_virtuoso_overrides(&home, &overrides).map_err(internal_error)?;
    Ok(json!({
        "role": role.key,
        "model": updated_model,
        "disabled_capabilities": updated_disabled,
        "enabled_capabilities": updated_enabled,
    }))
}

/// Handles `/api/virtuosos/roles`, `/api/virtuosos/roles/:role`,
/// `/api/agents/:id/virtuosos`, and `/api/delegation/status`.
pub fn dispatch_virtuoso_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/virtuosos/roles") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "data": list_virtuosos_json(state),
            }),
        )),
        (&Method::PUT, p) if p.starts_with("/api/virtuosos/roles/") => {
            let role_key = extract_single_segment(p, "/api/virtuosos/roles/", "")?;
            let payload: UpdateVirtuosoRolePayload = match parse_json(body, "virtuoso role") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            match update_virtuoso_role(
                state,
                &role_key,
                payload.model.as_deref(),
                payload.disabled_capabilities,
                payload.enabled_capabilities,
            ) {
                Ok(data) => Some((StatusCode::OK, json!({ "ok": true, "data": data }))),
                Err(resp) => Some(resp),
            }
        }
        (&Method::GET, p) if p.starts_with("/api/agents/") && p.ends_with("/virtuosos") => {
            let agent_id = extract_single_segment(p, "/api/agents/", "/virtuosos")?;
            if agent_id.trim().is_empty() {
                return Some(bad_request("agent_id must not be empty"));
            }

            let live_runs: BTreeMap<String, _> = state
                .delegation
                .list_active()
                .into_iter()
                .map(|r| (r.child_session_id.clone(), r))
                .collect();

            let sessions = state
                .db
                .list_sessions(&ListSessionsQuery {
                    source: Some("subagent".to_string()),
                    agent_id: Some(agent_id),
                    include_archived: true,
                    limit: 200,
                    ..Default::default()
                })
                .unwrap_or_default();

            let mut virtuosos = Vec::new();
            let mut live_count = 0usize;
            for sess in sessions {
                let role = sess
                    .model_config
                    .as_ref()
                    .and_then(|mc| mc.get("virtuoso_role"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let Some(role) = role else {
                    // Plain subagents without a virtuoso_role belong to the bottom bar, not Virtuosos strip.
                    continue;
                };
                let goal = sess
                    .model_config
                    .as_ref()
                    .and_then(|mc| mc.get("goal"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .unwrap_or_default();
                let active = live_runs.get(&sess.id);
                let is_running = active.is_some();
                if is_running {
                    live_count += 1;
                }
                virtuosos.push(json!({
                    "id": sess.id,
                    "parent_session_id": sess.parent_session_id.unwrap_or_default(),
                    "role": role,
                    "goal": goal,
                    "model": active.map(|a| a.model.clone()).or(sess.model).unwrap_or_default(),
                    "started_at": sess.started_at,
                    "messages": sess.message_count,
                    "tool_calls": active.map(|a| a.tool_calls as i64).unwrap_or(sess.tool_call_count),
                    "status": if is_running { "running" } else { "done" },
                }));
            }

            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "virtuosos": virtuosos,
                        "live": live_count,
                    }
                }),
            ))
        }
        (&Method::GET, "/api/delegation/status") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "limits": state.delegation.limits(),
                "active": state.delegation.list_active(),
            }),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_routes::sync_plugin_backends;
    use plobi_cron::CronScheduler;
    use plobi_state::{CreateSessionParams, SessionDb};
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn virtuoso_routes_sync_from_plugins_persist_overrides_and_gate_tools() {
        let tmp = std::env::temp_dir().join(format!("plobi-virt-gw-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let plugins_dir = tmp.join("plugins");
        std::fs::create_dir_all(plugins_dir.join("virtuosos")).unwrap();
        std::fs::create_dir_all(plugins_dir.join("agents")).unwrap();

        std::fs::write(
            plugins_dir.join("agents/plugin.json"),
            r#"{"name":"agents","version":"0.1.0"}"#,
        )
        .unwrap();
        std::fs::write(
            plugins_dir.join("virtuosos/plugin.json"),
            serde_json::to_string(&json!({
                "name": "virtuosos",
                "version": "0.1.0",
                "virtuosos": [
                    {
                        "key": "file",
                        "label": "文件",
                        "mark": "文",
                        "duty": "Manage workspace files",
                        "default_capabilities": ["read_files", "write_files"],
                        "default_toolsets": ["filesystem", "search"]
                    },
                    {
                        "key": "software",
                        "label": "软件",
                        "mark": "软",
                        "duty": "Run software tasks",
                        "default_capabilities": ["run_commands", "read_files"],
                        "default_toolsets": ["terminal", "filesystem"]
                    }
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        let state = GatewayState::new(
            db.clone(),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let sync = sync_plugin_backends(&state);
        assert_eq!(sync["virtuoso_roles"], 2);
        assert_eq!(sync["delegate_enabled"], true);
        assert_eq!(sync["virtuosos_enabled"], true);
        assert!(state.tools.get("delegate_task").is_some());
        assert!(state.tools.get("call_virtuoso").is_some());

        // GET /api/virtuosos/roles exposes synced roles + unified global_capabilities pool
        let (st, roles_resp) =
            dispatch_virtuoso_route(&Method::GET, "/api/virtuosos/roles", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let roles = roles_resp["data"]["roles"].as_array().unwrap();
        assert_eq!(roles.len(), 2);
        assert!(roles_resp["data"]["global_capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["key"] == "toolset:filesystem"));

        // PUT /api/virtuosos/roles/software updates model + disabled_capabilities
        let put_body = serde_json::to_vec(&json!({
            "model": "claude-sonnet-4",
            "disabled_capabilities": ["run_commands"]
        }))
        .unwrap();
        let (st, _) = dispatch_virtuoso_route(
            &Method::PUT,
            "/api/virtuosos/roles/software",
            &put_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, roles_after) =
            dispatch_virtuoso_route(&Method::GET, "/api/virtuosos/roles", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let sw = roles_after["data"]["roles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["key"] == "software")
            .unwrap();
        assert_eq!(sw["model"], "claude-sonnet-4");
        assert!(!sw["effective_toolsets"]
            .as_array()
            .unwrap()
            .contains(&json!("terminal")));

        // Verify GET /api/agents/default/virtuosos includes virtuoso subagent sessions and excludes plain leaf ones
        db.ensure_agent_thread("default", "desktop", None, None)
            .unwrap();
        db.create_session(&CreateSessionParams {
            id: "sub-virt-1".into(),
            source: "subagent".into(),
            agent_id: "default".into(),
            parent_session_id: Some("agent:default".into()),
            model_config: Some(json!({ "virtuoso_role": "software", "goal": "Build project" })),
            ..Default::default()
        })
        .unwrap();
        db.create_session(&CreateSessionParams {
            id: "sub-leaf-1".into(),
            source: "subagent".into(),
            agent_id: "default".into(),
            parent_session_id: Some("agent:default".into()),
            model_config: Some(json!({ "virtuoso_role": Value::Null, "goal": "Plain worker" })),
            ..Default::default()
        })
        .unwrap();
        let (st, vruns) = dispatch_virtuoso_route(
            &Method::GET,
            "/api/agents/default/virtuosos",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        let list = vruns["data"]["virtuosos"].as_array().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["role"], "software");

        // Disabling virtuosos plugin immediately unregisters call_virtuoso
        let (st, _) = crate::plugin_routes::dispatch_plugin_route(
            &Method::POST,
            "/api/dashboard/agent-plugins/virtuosos/disable",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(state.tools.get("call_virtuoso").is_none());
        assert!(state.tools.get("delegate_task").is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
