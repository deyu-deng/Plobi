use crate::http_util::{bad_request, internal_error, parse_json};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state, save_structured_config};
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Deserialize)]
struct ToggleSkillPayload {
    name: String,
    enabled: bool,
}

fn parse_frontmatter(raw: &str) -> (Option<String>, Option<String>) {
    let mut name = None;
    let mut description = None;
    let trimmed = raw.trim_start();
    let Some(rest) = trimmed.strip_prefix("---") else {
        return (None, None);
    };
    let Some(end_idx) = rest.find("\n---") else {
        return (None, None);
    };
    for line in rest[..end_idx].lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("name:") {
            let clean = v.trim().trim_matches('"').trim_matches('\'');
            if !clean.is_empty() {
                name = Some(clean.to_string());
            }
        } else if let Some(v) = line.strip_prefix("description:") {
            let clean = v.trim().trim_matches('"').trim_matches('\'');
            if !clean.is_empty() {
                description = Some(clean.to_string());
            }
        }
    }
    (name, description)
}

pub(crate) fn disabled_skills_from_config(cfg: &Value) -> BTreeSet<String> {
    cfg.get("skills")
        .and_then(|s| s.get("disabled"))
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn scan_skills_dir(dir: &Path, source: &str, disabled: &BTreeSet<String>, out: &mut Vec<Value>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        let raw = std::fs::read_to_string(&skill_md).unwrap_or_default();
        let (fm_name, fm_desc) = parse_frontmatter(&raw);
        let name = fm_name.unwrap_or_else(|| dir_name.clone());
        let enabled = !disabled.contains(&name) && !disabled.contains(&dir_name);
        out.push(json!({
            "name": name,
            "description": fm_desc.unwrap_or_default(),
            "source": source,
            "path": skill_md.display().to_string(),
            "enabled": enabled,
        }));
    }
}

pub(crate) fn list_skills_json(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = disabled_skills_from_config(&cfg);
    let home = plobi_home_for_state(state);
    let mut skills = Vec::new();
    scan_skills_dir(&home.join("skills"), "user", &disabled, &mut skills);
    skills.sort_by(|a, b| {
        a["name"]
            .as_str()
            .unwrap_or("")
            .cmp(b["name"].as_str().unwrap_or(""))
    });
    skills
}

pub(crate) fn set_skill_enabled(
    state: &GatewayState,
    target: &str,
    enabled: bool,
) -> Result<(), String> {
    let mut cfg = load_structured_config(state);
    let mut disabled = disabled_skills_from_config(&cfg);
    if enabled {
        disabled.remove(target);
    } else {
        disabled.insert(target.to_string());
    }
    let next_list: Vec<Value> = disabled.into_iter().map(Value::String).collect();
    if let Some(root) = cfg.as_object_mut() {
        let skills_obj = root
            .entry("skills".to_string())
            .or_insert_with(|| json!({}));
        if let Some(s_map) = skills_obj.as_object_mut() {
            s_map.insert("disabled".to_string(), Value::Array(next_list));
        }
    }
    save_structured_config(state, &cfg)
}

/// Handles `/api/skills` and `/api/skills/toggle`.
pub fn dispatch_skills_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        // 桌面契约：GET /api/skills 返回**裸数组** SkillInfo[]
        // （plobi.ts::getSkills / getSkillsForAgent 都声明 Promise<SkillInfo[]>）。
        // 包成 {"skills":...} 会让前端 .filter/.map 直接崩。
        (&Method::GET, "/api/skills") => {
            Some((StatusCode::OK, json!(list_skills_json(state))))
        }
        (&Method::POST, "/api/skills/toggle") => {
            let payload: ToggleSkillPayload = match parse_json(body, "skills toggle") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let target = payload.name.trim();
            if target.is_empty() {
                return Some(bad_request("skill name must not be empty"));
            }
            match set_skill_enabled(state, target, payload.enabled) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({ "ok": true, "name": target, "enabled": payload.enabled }),
                )),
                Err(err) => Some(internal_error(err)),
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
    fn lists_skills_from_disk_and_toggles_enabled_state() {
        let tmp = std::env::temp_dir().join(format!("plobi-skills-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let skill_dir = tmp.join("skills").join("demo-skill");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: demo-skill\ndescription: A test skill\n---\n# Demo\n",
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, listed) = dispatch_skills_route(&Method::GET, "/api/skills", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(listed["skills"].as_array().unwrap().len(), 1);
        assert_eq!(listed["skills"][0]["name"], "demo-skill");
        assert_eq!(listed["skills"][0]["description"], "A test skill");
        assert_eq!(listed["skills"][0]["enabled"], true);

        let disable_body =
            serde_json::to_vec(&json!({ "name": "demo-skill", "enabled": false })).unwrap();
        let (st, _) =
            dispatch_skills_route(&Method::POST, "/api/skills/toggle", &disable_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, after) = dispatch_skills_route(&Method::GET, "/api/skills", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(after["skills"][0]["enabled"], false);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
