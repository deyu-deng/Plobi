use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::routes::{parse_bool_query, state_error_to_http, GatewayState};
use crate::session_routes::{handle_compact, handle_restore, handle_rewind};
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use plobi_runtime::{
    delete_roster_agent, dissolve_roster_agent, find_roster_agent, load_roster, patch_roster_agent,
    read_agent_soul, rename_roster_agent, sanitize_agent_id, set_agent_model_override,
    set_agent_tool_prefs, suggest_agent_name, upsert_roster_agent, write_agent_soul, RosterAgent,
    RosterAgentPatch, RuntimeEvent,
};
use plobi_state::{ListSessionsQuery, SessionDb};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const RESERVED_AGENT_NAMES: &[&str] = &["roster", "sessions", "suggest-name", "active"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAgentPayload {
    id: Option<String>,
    name: Option<String>,
    display_name: Option<String>,
    display_name_en: Option<String>,
    category: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    project_path: Option<String>,
    project_paths: Option<Vec<String>>,
    soul: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchAgentPayload {
    display_name: Option<String>,
    display_name_en: Option<String>,
    category: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    project_paths: Option<Vec<String>>,
    approval_mode: Option<String>,
}

#[derive(Deserialize)]
struct SuggestNamePayload {
    name: String,
}

#[derive(Deserialize)]
struct SoulPayload {
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenamePayload {
    new_name: String,
    #[serde(default)]
    dry_run: bool,
}

#[derive(Deserialize)]
struct ModelOverridePayload {
    #[serde(default)]
    provider: String,
    #[serde(default)]
    model: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolPrefsPayload {
    disabled_toolsets: Option<Vec<String>>,
    disabled_skills: Option<Vec<String>>,
    disabled_mcp_servers: Option<Vec<String>>,
}

fn extract_agent_id_only(path: &str) -> Option<String> {
    let seg = extract_single_segment(path, "/api/agents/", "")?;
    (!RESERVED_AGENT_NAMES.contains(&seg.as_str())).then_some(seg)
}

fn extract_agent_subpath(path: &str, suffix: &str) -> Option<String> {
    let seg = extract_single_segment(path, "/api/agents/", suffix)?;
    (!RESERVED_AGENT_NAMES.contains(&seg.as_str())).then_some(seg)
}

fn resolve_agent_thread_id(
    state: &GatewayState,
    agent_id: &str,
) -> Result<String, (StatusCode, Value)> {
    state
        .db
        .ensure_agent_thread(agent_id, "desktop", None, None)
        .map(|t| t.id)
        .map_err(state_error_to_http)
}

fn is_default_roster_entry(a: &RosterAgent) -> bool {
    a.id == "default" || a.name.eq_ignore_ascii_case("secretary")
}

fn serialize_roster_entry(home: &std::path::Path, a: RosterAgent) -> Value {
    let mut val = serde_json::to_value(&a).unwrap_or_else(|_| json!({}));

    // 桌面 /api/agents/roster 的 `profiles` 同时充当 ProfileInfo[] 的来源
    // （plobi.ts::getProfiles -> store/scope.ts::refreshProfiles）。
    // 前端硬性要求：
    //   - is_default === true 的行才是"指挥"，才被允许占用保留名 default；
    //   - 缺这个标记时，name='default' 的行会被判定为冒名行并被**拒绝加载**。
    let is_default = is_default_roster_entry(&a);
    let profile_dir = if is_default {
        home.to_path_buf()
    } else {
        home.join("profiles").join(&a.name)
    };

    if let Some(map) = val.as_object_mut() {
        // Keep `id` as the lowercased URL slug, but expose the user's original
        // casing (`displayName`, e.g. "Plobi-Agent") as `name` across roster UI.
        if !a.display_name.trim().is_empty() {
            map.insert("name".to_string(), json!(a.display_name));
        }
        map.insert(
            "thread_id".to_string(),
            json!(SessionDb::canonical_agent_thread_id(&a.id)),
        );
        map.insert(
            "threadId".to_string(),
            json!(SessionDb::canonical_agent_thread_id(&a.id)),
        );
        map.insert(
            "projectPath".to_string(),
            json!(a.project_paths.first().cloned().unwrap_or_default()),
        );
        map.insert("status".to_string(), json!("idle"));
        map.insert("askable".to_string(), json!(true));
        map.insert("navigable".to_string(), json!(true));

        // ProfileInfo 契约字段
        map.insert("is_default".to_string(), json!(is_default));
        map.insert("path".to_string(), json!(profile_dir.to_string_lossy()));
        map.insert(
            "has_env".to_string(),
            json!(profile_dir.join(".env").is_file()),
        );
        map.insert(
            "skill_count".to_string(),
            json!(count_skill_dirs(&profile_dir)),
        );
    }
    val
}

/// 用户自建首席名册：不含指挥（`default` / `secretary`），
/// 供 `GET /api/agents`、`GET /api/agents/roster` 的 `agents` 字段与 `app_control` 使用。
pub(crate) fn user_roster_json(state: &GatewayState) -> Vec<Value> {
    let home = plobi_home_for_state(state);
    let mut by_id: BTreeMap<String, RosterAgent> = BTreeMap::new();
    for row in load_roster(&home) {
        if !is_default_roster_entry(&row) {
            by_id.insert(row.id.clone(), row);
        }
    }
    by_id
        .into_values()
        .map(|a| serialize_roster_entry(&home, a))
        .collect()
}

/// 完整 Profiles 视图：包含指挥（`default`，`is_default: true`）与所有用户自建首席，
/// 供 `ProfileInfo[]` 契约消费方使用。
pub(crate) fn merged_roster_json(state: &GatewayState) -> Vec<Value> {
    let home = plobi_home_for_state(state);
    let mut by_id: BTreeMap<String, RosterAgent> = BTreeMap::new();
    by_id.insert("default".to_string(), RosterAgent::default_entry("default"));
    for row in load_roster(&home) {
        by_id.insert(row.id.clone(), row);
    }
    by_id
        .into_values()
        .map(|a| serialize_roster_entry(&home, a))
        .collect()
}

/// 统计某个 profile 目录下可用 skill 数（`skills/<name>/SKILL.md` 形态）。
fn count_skill_dirs(profile_dir: &std::path::Path) -> usize {
    let Ok(entries) = std::fs::read_dir(profile_dir.join("skills")) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| entry.path().join("SKILL.md").is_file())
        .count()
}

fn publish_agent_changed(state: &GatewayState, action: &str, agent_id: &str) {
    state.hub.publish(
        SessionDb::canonical_agent_thread_id(agent_id),
        RuntimeEvent::SessionInfo {
            payload: json!({
                "event": "app_state_changed",
                "scope": "agents",
                "action": action,
                "agent_id": agent_id,
            }),
        },
    );
}

/// Handles canonical `/api/agents*` and `/api/profiles` routes under the
/// one-Agent-one-continuous-conversation model.
pub fn dispatch_agent_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/agents") => {
            let agents = user_roster_json(state);
            Some((StatusCode::OK, json!({ "ok": true, "data": agents })))
        }
        (&Method::GET, "/api/agents/active") => Some((
            StatusCode::OK,
            json!({ "active": "default", "current": "default" }),
        )),
        (&Method::GET, "/api/agents/roster") | (&Method::GET, "/api/profiles") => {
            let agents = user_roster_json(state);
            let profiles = merged_roster_json(state);
            Some((
                StatusCode::OK,
                json!({ "agents": agents, "profiles": profiles }),
            ))
        }
        (&Method::POST, "/api/agents") => {
            let payload: CreateAgentPayload = match parse_json(body, "create agent") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let display_name = payload
                .display_name
                .or(payload.name)
                .unwrap_or_default()
                .trim()
                .to_string();
            let raw_id = payload
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    if let Some(ref en) = payload.display_name_en {
                        let s = sanitize_agent_id(en);
                        if !s.is_empty() {
                            return s;
                        }
                    }
                    suggest_agent_name(&display_name).0
                });

            let mut project_paths = payload.project_paths.unwrap_or_default();
            if project_paths.is_empty() {
                if let Some(single) = payload.project_path.map(|s| s.trim().to_string()) {
                    if !single.is_empty() {
                        project_paths.push(single);
                    }
                }
            }

            let mut agent = RosterAgent::default_entry(&raw_id);
            if !display_name.is_empty() {
                agent.display_name = display_name;
            }
            if let Some(en) = payload.display_name_en {
                agent.display_name_en = en;
            }
            if let Some(cat) = payload.category {
                if !cat.trim().is_empty() {
                    agent.category = cat.trim().to_string();
                }
            }
            if let Some(desc) = payload.description {
                agent.description = desc;
            }
            if let Some(icon) = payload.icon {
                agent.icon = icon;
            }
            if let Some(color) = payload.color {
                agent.color = color;
            }
            agent.project_paths = project_paths;

            let home = plobi_home_for_state(state);
            let created = match upsert_roster_agent(&home, agent, payload.soul.as_deref()) {
                Ok(a) => a,
                Err(err) => return Some(bad_request(err)),
            };
            let _ = state.db.ensure_agent_thread(
                &created.id,
                "desktop",
                None,
                created.project_paths.first().map(String::as_str),
            );
            publish_agent_changed(state, "created", &created.id);
            Some((
                StatusCode::CREATED,
                json!({ "ok": true, "data": created, "agent": created }),
            ))
        }
        (&Method::POST, "/api/agents/suggest-name") => {
            let payload: SuggestNamePayload = match parse_json(body, "suggest-name") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let (agent_id, english_name) = suggest_agent_name(&payload.name);
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "data": {
                        "agentId": agent_id,
                        "englishName": english_name,
                    }
                }),
            ))
        }
        (&Method::GET, "/api/agents/sessions") => {
            let agent_filter = query_map
                .get("agent")
                .or_else(|| query_map.get("agent_id"))
                .cloned();
            let query = ListSessionsQuery {
                source: query_map.get("source").cloned(),
                agent_id: agent_filter,
                archived_only: parse_bool_query(query_map, "archived_only"),
                include_archived: parse_bool_query(query_map, "include_archived"),
                limit: query_map
                    .get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(100),
                offset: query_map
                    .get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0),
                ..Default::default()
            };
            Some(match state.db.list_sessions(&query) {
                Ok(sessions) => {
                    let mut agent_totals: BTreeMap<String, usize> = BTreeMap::new();
                    for s in &sessions {
                        let key = if s.agent_id.trim().is_empty() {
                            "default".to_string()
                        } else {
                            s.agent_id.clone()
                        };
                        *agent_totals.entry(key).or_insert(0) += 1;
                    }
                    (
                        StatusCode::OK,
                        json!({
                            "sessions": sessions,
                            "agent_totals": agent_totals,
                        }),
                    )
                }
                Err(err) => state_error_to_http(err),
            })
        }
        (&Method::GET, p) => {
            if let Some(agent_id) = extract_agent_subpath(p, "/overview") {
                let home = plobi_home_for_state(state);
                let roster = find_roster_agent(&home, &agent_id)
                    .unwrap_or_else(|| RosterAgent::default_entry(&agent_id));
                let primary_path = roster.project_paths.first().cloned().unwrap_or_default();
                let project_path_opt = (!primary_path.is_empty()).then_some(primary_path.as_str());
                let thread =
                    match state
                        .db
                        .ensure_agent_thread(&agent_id, "desktop", None, project_path_opt)
                    {
                        Ok(t) => t,
                        Err(err) => return Some(state_error_to_http(err)),
                    };
                let msg_count = state
                    .db
                    .get_messages(&thread.id, false, None, false)
                    .map(|m| m.len())
                    .unwrap_or(0);
                let mut agent_obj = serialize_roster_entry(&home, roster.clone());
                if let Some(map) = agent_obj.as_object_mut() {
                    map.insert(
                        "name".to_string(),
                        json!(if roster.display_name.is_empty() {
                            &roster.id
                        } else {
                            &roster.display_name
                        }),
                    );
                    map.insert("thread_id".to_string(), json!(thread.id));
                    map.insert("message_count".to_string(), json!(msg_count));
                    map.insert("todayCalls".to_string(), json!(msg_count));
                    if map.get("model").is_none_or(Value::is_null) {
                        map.insert("model".to_string(), json!(thread.model));
                    }
                    map.insert(
                        "cwd".to_string(),
                        json!(if primary_path.is_empty() {
                            thread.cwd.as_deref().unwrap_or_default()
                        } else {
                            &primary_path
                        }),
                    );
                }
                return Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "data": {
                            "agent": agent_obj,
                            "sessionId": thread.id,
                            "projectPath": primary_path,
                            "projectPaths": roster.project_paths,
                            "todayCostUsd": 0.0,
                            "todayTokens": 0,
                        }
                    }),
                ));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/files") {
                let home = plobi_home_for_state(state);
                let mut files: Vec<Value> = Vec::new();
                if let Some(roster) = find_roster_agent(&home, &agent_id) {
                    if let Some(root) = roster.project_paths.first() {
                        if let Ok(entries) = std::fs::read_dir(root) {
                            for entry in entries.flatten().take(100) {
                                let name = entry.file_name().to_string_lossy().to_string();
                                if name.starts_with('.')
                                    || matches!(name.as_str(), "node_modules" | "target" | ".git")
                                {
                                    continue;
                                }
                                let meta = entry.metadata().ok();
                                let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                                let updated_at = meta
                                    .and_then(|m| m.modified().ok())
                                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                    .map(|d| d.as_secs().to_string())
                                    .unwrap_or_default();
                                files.push(json!({
                                    "name": name,
                                    "path": entry.path().to_string_lossy(),
                                    "sizeBytes": size_bytes,
                                    "updatedAt": updated_at,
                                }));
                            }
                        }
                    }
                }
                return Some((StatusCode::OK, json!({ "ok": true, "data": files })));
            }
            if extract_agent_subpath(p, "/subagents").is_some()
                || extract_agent_subpath(p, "/outsourced").is_some()
                || extract_agent_subpath(p, "/board").is_some()
                || extract_agent_subpath(p, "/artifacts").is_some()
            {
                return Some((StatusCode::OK, json!({ "ok": true, "data": [] })));
            }
            if p.starts_with("/api/agents/") && p.contains("/subagents/") && p.ends_with("/log") {
                return Some((
                    StatusCode::OK,
                    json!({ "ok": true, "data": { "lines": [] } }),
                ));
            }
            if p == "/api/context/pipeline" {
                let agent_id = query_map
                    .get("agent")
                    .or_else(|| query_map.get("agent_id"))
                    .map(String::as_str)
                    .unwrap_or("default");
                let home = plobi_home_for_state(state);
                let cfg = crate::settings_routes::load_structured_config(state);
                let roster = find_roster_agent(&home, agent_id);
                let ws = roster
                    .as_ref()
                    .and_then(|r| r.project_paths.first())
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| std::path::PathBuf::from("."));
                let plugin_contexts = crate::collect_plugin_contexts(&home, &ws, &cfg);
                let disabled_skills = crate::skills_routes::disabled_skills_from_config(&cfg);
                let (_, slots) = plobi_runtime::assemble_system_prompt_with_report(
                    &plobi_runtime::PromptContext {
                        plobi_home: Some(home),
                        workspace_root: ws,
                        agent_id: agent_id.to_string(),
                        display_name: roster
                            .as_ref()
                            .map(|r| r.display_name.clone())
                            .filter(|s| !s.trim().is_empty()),
                        category: roster
                            .as_ref()
                            .map(|r| r.category.clone())
                            .filter(|s| !s.trim().is_empty()),
                        description: roster
                            .as_ref()
                            .map(|r| r.description.clone())
                            .filter(|s| !s.trim().is_empty()),
                        project_paths: roster
                            .as_ref()
                            .map(|r| r.project_paths.clone())
                            .unwrap_or_default(),
                        disabled_skills,
                        extra_system_prompt: None,
                        plugin_contexts,
                    },
                );
                return Some((
                    StatusCode::OK,
                    json!({ "ok": true, "agent": agent_id, "slots": slots }),
                ));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/soul") {
                let home = plobi_home_for_state(state);
                let content = read_agent_soul(&home, &agent_id);
                return Some((
                    StatusCode::OK,
                    json!({ "agent_id": agent_id, "content": content }),
                ));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/thread") {
                return Some(
                    match state
                        .db
                        .ensure_agent_thread(&agent_id, "desktop", None, None)
                    {
                        Ok(thread) => (StatusCode::OK, json!({ "thread": thread })),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/messages") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                let include_inactive = parse_bool_query(query_map, "include_inactive");
                let from_end = parse_bool_query(query_map, "from_end");
                let limit = query_map.get("limit").and_then(|v| v.parse::<usize>().ok());
                return Some(
                    match state
                        .db
                        .get_messages(&thread_id, include_inactive, limit, from_end)
                    {
                        Ok(messages) => (
                            StatusCode::OK,
                            json!({
                                "agent_id": agent_id,
                                "thread_id": thread_id,
                                "messages": messages,
                            }),
                        ),
                        Err(err) => state_error_to_http(err),
                    },
                );
            }
            if let Some(agent_id) = extract_agent_id_only(p) {
                let thread = match state
                    .db
                    .ensure_agent_thread(&agent_id, "desktop", None, None)
                {
                    Ok(t) => t,
                    Err(err) => return Some(state_error_to_http(err)),
                };
                let msg_count = state
                    .db
                    .get_messages(&thread.id, false, None, false)
                    .map(|m| m.len())
                    .unwrap_or(0);
                let home = plobi_home_for_state(state);
                let roster = find_roster_agent(&home, &agent_id)
                    .unwrap_or_else(|| RosterAgent::default_entry(&agent_id));
                let mut agent_obj = serde_json::to_value(&roster).unwrap_or_else(|_| json!({}));
                if let Some(map) = agent_obj.as_object_mut() {
                    map.insert("thread_id".to_string(), json!(thread.id));
                    map.insert("message_count".to_string(), json!(msg_count));
                    if map.get("model").is_none_or(Value::is_null) {
                        map.insert("model".to_string(), json!(thread.model));
                    }
                    if roster.project_paths.is_empty() {
                        map.insert("cwd".to_string(), json!(thread.cwd));
                    } else {
                        map.insert("cwd".to_string(), json!(roster.project_paths[0]));
                    }
                }
                return Some((
                    StatusCode::OK,
                    json!({
                        "agent": agent_obj,
                        "thread": thread,
                    }),
                ));
            }
            None
        }
        (&Method::PATCH, p) => {
            let agent_id = extract_agent_id_only(p)?;
            let payload: PatchAgentPayload = match parse_json(body, "patch agent") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let home = plobi_home_for_state(state);
            let updated = match patch_roster_agent(
                &home,
                &agent_id,
                RosterAgentPatch {
                    display_name: payload.display_name,
                    display_name_en: payload.display_name_en,
                    category: payload.category,
                    description: payload.description,
                    icon: payload.icon,
                    color: payload.color,
                    project_paths: payload.project_paths,
                    approval_mode: payload.approval_mode,
                },
            ) {
                Ok(a) => a,
                Err(err) => return Some(bad_request(err)),
            };
            publish_agent_changed(state, "updated", &updated.id);
            Some((StatusCode::OK, json!({ "ok": true, "data": updated })))
        }
        (&Method::PUT, p) => {
            if let Some(agent_id) = extract_agent_subpath(p, "/soul") {
                let payload: SoulPayload = match parse_json(body, "soul") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                let home = plobi_home_for_state(state);
                if let Err(err) = write_agent_soul(&home, &agent_id, &payload.content) {
                    return Some(internal_error(err));
                }
                publish_agent_changed(state, "soul_updated", &agent_id);
                return Some((StatusCode::OK, json!({ "ok": true, "agent_id": agent_id })));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/model") {
                let payload: ModelOverridePayload = match parse_json(body, "agent model") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                let home = plobi_home_for_state(state);
                match set_agent_model_override(&home, &agent_id, &payload.provider, &payload.model)
                {
                    Ok((cleared, provider, model)) => {
                        publish_agent_changed(state, "model_updated", &agent_id);
                        return Some((
                            StatusCode::OK,
                            json!({
                                "ok": true,
                                "data": {
                                    "ok": true,
                                    "cleared": cleared,
                                    "provider": provider,
                                    "model": model,
                                }
                            }),
                        ));
                    }
                    Err(err) => return Some(bad_request(err)),
                }
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/tool-prefs") {
                let payload: ToolPrefsPayload = match parse_json(body, "tool-prefs") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                let home = plobi_home_for_state(state);
                match set_agent_tool_prefs(
                    &home,
                    &agent_id,
                    payload.disabled_toolsets,
                    payload.disabled_skills,
                    payload.disabled_mcp_servers,
                ) {
                    Ok(updated) => {
                        publish_agent_changed(state, "tool_prefs_updated", &updated.id);
                        return Some((
                            StatusCode::OK,
                            json!({
                                "ok": true,
                                "data": {
                                    "id": updated.id,
                                    "disabledToolsets": updated.disabled_toolsets,
                                    "disabledSkills": updated.disabled_skills,
                                    "disabledMcpServers": updated.disabled_mcp_servers,
                                }
                            }),
                        ));
                    }
                    Err(err) => return Some(bad_request(err)),
                }
            }
            None
        }
        (&Method::DELETE, p) => {
            let agent_id = extract_agent_id_only(p)?;
            let home = plobi_home_for_state(state);
            match delete_roster_agent(&home, &agent_id) {
                Ok(removed) => {
                    publish_agent_changed(state, "deleted", &agent_id);
                    Some((
                        StatusCode::OK,
                        json!({ "ok": true, "deleted": agent_id, "removed": removed }),
                    ))
                }
                Err(err) => Some(bad_request(err)),
            }
        }
        (&Method::POST, p) => {
            if let Some(agent_id) = extract_agent_subpath(p, "/dissolve") {
                let home = plobi_home_for_state(state);
                return Some(match dissolve_roster_agent(&home, &agent_id) {
                    Ok(agent) => {
                        publish_agent_changed(state, "dissolved", &agent.id);
                        (StatusCode::OK, json!({ "ok": true, "data": agent }))
                    }
                    Err(err) => bad_request(err),
                });
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/rename") {
                let payload: RenamePayload = match parse_json(body, "rename") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                };
                let home = plobi_home_for_state(state);
                return Some(
                    match rename_roster_agent(&home, &agent_id, &payload.new_name, payload.dry_run)
                    {
                        Ok(data) => {
                            if !payload.dry_run {
                                publish_agent_changed(state, "renamed", &agent_id);
                            }
                            (StatusCode::OK, json!({ "ok": true, "data": data }))
                        }
                        Err(err) => bad_request(err),
                    },
                );
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/compact") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_compact(state, &thread_id, body, true));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/rewind") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_rewind(state, &thread_id, body));
            }
            if let Some(agent_id) = extract_agent_subpath(p, "/restore") {
                let thread_id = match resolve_agent_thread_id(state, &agent_id) {
                    Ok(id) => id,
                    Err(resp) => return Some(resp),
                };
                return Some(handle_restore(state, &thread_id, body));
            }
            None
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
    fn agent_detail_roster_lifecycle_and_reserved_paths_behave_cleanly() {
        let tmp = std::env::temp_dir().join(format!("plobi-agent-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        let empty = BTreeMap::new();

        assert!(extract_agent_id_only("/api/agents/roster").is_none());
        assert!(extract_agent_id_only("/api/agents/sessions").is_none());
        assert!(extract_agent_id_only("/api/agents/suggest-name").is_none());
        assert_eq!(
            extract_agent_id_only("/api/agents/nova").as_deref(),
            Some("nova")
        );

        let create_body = serde_json::to_vec(&json!({
            "id": "nova",
            "name": "诺瓦",
            "displayNameEn": "Nova",
            "icon": "sparkles",
            "color": "#8b5cf6",
            "soul": "Nova SOUL prompt"
        }))
        .unwrap();
        let (st, created) =
            dispatch_agent_route(&Method::POST, "/api/agents", &empty, &create_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["data"]["id"], "nova");
        assert_eq!(created["data"]["displayName"], "诺瓦");

        let (st, soul_get) =
            dispatch_agent_route(&Method::GET, "/api/agents/nova/soul", &empty, &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(soul_get["content"], "Nova SOUL prompt");

        let (st, overview_get) = dispatch_agent_route(
            &Method::GET,
            "/api/agents/nova/overview",
            &empty,
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(overview_get["ok"], true);
        assert_eq!(overview_get["data"]["agent"]["id"], "nova");
        assert_eq!(overview_get["data"]["agent"]["navigable"], true);
        assert!(overview_get["data"]["sessionId"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));

        let (st, list_env) =
            dispatch_agent_route(&Method::GET, "/api/agents", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let list_arr = list_env["data"].as_array().unwrap();
        let ids: Vec<&str> = list_arr.iter().filter_map(|a| a["id"].as_str()).collect();
        assert!(!ids.contains(&"default"));
        assert!(ids.contains(&"nova"));
        // Verify original casing from displayName is preserved in `name`.
        let nova_row = list_arr.iter().find(|a| a["id"] == "nova").unwrap();
        assert_eq!(nova_row["name"], "诺瓦");

        let (st, roster_env) =
            dispatch_agent_route(&Method::GET, "/api/agents/roster", &empty, &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let roster_agent_ids: Vec<&str> = roster_env["agents"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["id"].as_str())
            .collect();
        assert!(!roster_agent_ids.contains(&"default"));
        assert!(roster_agent_ids.contains(&"nova"));
        let default_profile = roster_env["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "default")
            .unwrap();
        assert_eq!(default_profile["is_default"], true);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
