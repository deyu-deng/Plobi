use crate::http_util::{bad_request, internal_error, parse_json};
use crate::routes::GatewayState;
use crate::settings_routes::{
    load_structured_config, plobi_home_for_state, save_structured_config,
};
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

fn is_ignored_skill_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "index-cache" | "optional-mcps" | "__pycache__" | "node_modules"
        )
}

fn scan_skills_recursive(
    dir: &Path,
    category: Option<&str>,
    depth: usize,
    source: &str,
    disabled: &BTreeSet<String>,
    seen: &mut BTreeSet<String>,
    out: &mut Vec<Value>,
) {
    if depth > 3 {
        return;
    }
    // Support paths that point directly at a skill directory containing SKILL.md
    // (e.g. `plugins/note/skills/notes-workflow`).
    let direct_skill_md = dir.join("SKILL.md");
    if direct_skill_md.is_file() {
        let dir_name = dir
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "skill".to_string());
        if !is_ignored_skill_dir(&dir_name) {
            let raw = std::fs::read_to_string(&direct_skill_md).unwrap_or_default();
            let (fm_name, fm_desc) = parse_frontmatter(&raw);
            let name = fm_name.unwrap_or_else(|| dir_name.clone());
            if seen.insert(name.clone()) {
                let enabled = !disabled.contains(&name) && !disabled.contains(&dir_name);
                out.push(json!({
                    "name": name,
                    "description": fm_desc.unwrap_or_default(),
                    "category": category.unwrap_or("general"),
                    "source": source,
                    "provenance": source,
                    "path": direct_skill_md.display().to_string(),
                    "enabled": enabled,
                }));
            }
        }
        return;
    }

    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut subdirs: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    subdirs.sort();

    for path in subdirs {
        let Some(dir_name_os) = path.file_name() else {
            continue;
        };
        let dir_name = dir_name_os.to_string_lossy().to_string();
        if is_ignored_skill_dir(&dir_name) {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        if skill_md.is_file() {
            let raw = std::fs::read_to_string(&skill_md).unwrap_or_default();
            let (fm_name, fm_desc) = parse_frontmatter(&raw);
            let name = fm_name.unwrap_or_else(|| dir_name.clone());
            if seen.insert(name.clone()) {
                let enabled = !disabled.contains(&name) && !disabled.contains(&dir_name);
                out.push(json!({
                    "name": name,
                    "description": fm_desc.unwrap_or_default(),
                    "category": category.unwrap_or("general"),
                    "source": source,
                    "provenance": source,
                    "path": skill_md.display().to_string(),
                    "enabled": enabled,
                }));
            }
        } else {
            let next_cat = category.unwrap_or(&dir_name);
            scan_skills_recursive(
                &path,
                Some(next_cat),
                depth + 1,
                source,
                disabled,
                seen,
                out,
            );
        }
    }
}

fn user_home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_dir())
}

fn expand_home_path(raw: &str, user_home: &Path) -> Option<std::path::PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return Some(user_home.join(rest));
    }
    if trimmed == "~" {
        return Some(user_home.to_path_buf());
    }
    let p = std::path::PathBuf::from(trimmed);
    if p.is_absolute() {
        Some(p)
    } else {
        Some(user_home.join(p))
    }
}

fn guest_skill_source_label(dir_name: &str, manifest_name: &str) -> String {
    let dl = dir_name.to_ascii_lowercase();
    let ml = manifest_name.to_ascii_lowercase();
    let slug = dl
        .strip_prefix("guest-")
        .or_else(|| ml.strip_prefix("guest-"))
        .or_else(|| ml.strip_suffix("-guest"))
        .unwrap_or(&ml)
        .trim();
    format!("local:{slug}")
}

pub(crate) fn list_skills_json(state: &GatewayState) -> Vec<Value> {
    let cfg = load_structured_config(state);
    let disabled = disabled_skills_from_config(&cfg);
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
    let home = plobi_home_for_state(state);
    let user_home = user_home_dir();
    let mut seen = BTreeSet::new();
    let mut skills = Vec::new();
    scan_skills_recursive(
        &home.join("skills"),
        None,
        0,
        "user",
        &disabled,
        &mut seen,
        &mut skills,
    );

    // Generic plugin-bundled skills discovery: any enabled plugin declaring `skills: [...]`
    // in `plugin.json` contributes its own self-contained SKILL.md files.
    // Enabled guest plugins declaring `projection.skills_dir` also expose their local
    // skill directories here, keeping vendor paths out of host code.
    let default_repo = plobi_plugin::resolve_dev_plugins_dir(
        &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),
    );
    let repo_ref = state
        .repo_plugins_dir
        .as_deref()
        .or(default_repo.as_deref());
    let roots = plobi_plugin::plugin_roots(false, None, Some(&home), repo_ref);
    let mut plugin_local_skill_dirs: Vec<(std::path::PathBuf, String)> = Vec::new();
    for plugin in plobi_plugin::discover_plugins(&roots) {
        if disabled_plugins.contains(&plugin.manifest.name)
            || disabled_plugins.contains(&plugin.dir_name)
        {
            continue;
        }
        let source_label = format!("plugin:{}", plugin.manifest.name);
        for rel in &plugin.manifest.skills {
            if !plobi_plugin::is_safe_relative_dir(rel) {
                continue;
            }
            let dir = plugin.dir_path.join(rel.trim());
            if dir.is_dir() {
                scan_skills_recursive(
                    &dir,
                    Some(&plugin.manifest.name),
                    0,
                    &source_label,
                    &disabled,
                    &mut seen,
                    &mut skills,
                );
            }
        }
        if let (Some(ref uh), Some(ref proj)) = (&user_home, &plugin.manifest.projection) {
            if let Some(ref raw_skills_dir) = proj.skills_dir {
                if let Some(resolved) = expand_home_path(raw_skills_dir, uh) {
                    let label = guest_skill_source_label(&plugin.dir_name, &plugin.manifest.name);
                    plugin_local_skill_dirs.push((resolved, label));
                }
            }
        }
    }

    // Repo-bundled skills (`<repo>/skills/`).
    let bundled_skills_candidates = [
        state
            .repo_plugins_dir
            .as_deref()
            .and_then(|p| p.parent())
            .map(|p| p.join("skills")),
        Some(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skills")),
    ];
    if let Some(bundled_skills_dir) = bundled_skills_candidates
        .into_iter()
        .flatten()
        .find(|p| p.is_dir())
    {
        scan_skills_recursive(
            &bundled_skills_dir,
            None,
            0,
            "builtin",
            &disabled,
            &mut seen,
            &mut skills,
        );
    }

    // Generic shared local skills directory (`.agents/skills`) plus any
    // `projection.skills_dir` declared by enabled guest plugins.
    if let Some(ref uh) = user_home {
        let generic_dir = uh.join(".agents/skills");
        if generic_dir.is_dir() {
            scan_skills_recursive(
                &generic_dir,
                None,
                0,
                "local:agents",
                &disabled,
                &mut seen,
                &mut skills,
            );
        }
    }
    for (local_dir, label) in plugin_local_skill_dirs {
        if local_dir.is_dir() {
            scan_skills_recursive(
                &local_dir,
                None,
                0,
                &label,
                &disabled,
                &mut seen,
                &mut skills,
            );
        }
    }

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
        (&Method::GET, "/api/skills") => Some((StatusCode::OK, json!(list_skills_json(state)))),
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
        let top_skill_dir = tmp.join("skills").join("demo-skill");
        let nested_skill_dir = tmp.join("skills").join("creative").join("nested-skill");
        let ignored_dir = tmp.join("skills").join(".hidden").join("skip-me");
        std::fs::create_dir_all(&top_skill_dir).unwrap();
        std::fs::create_dir_all(&nested_skill_dir).unwrap();
        std::fs::create_dir_all(&ignored_dir).unwrap();
        std::fs::write(
            top_skill_dir.join("SKILL.md"),
            "---\nname: demo-skill\ndescription: A test skill\n---\n# Demo\n",
        )
        .unwrap();
        std::fs::write(
            nested_skill_dir.join("SKILL.md"),
            "---\nname: nested-skill\ndescription: A nested skill\n---\n# Nested\n",
        )
        .unwrap();
        std::fs::write(ignored_dir.join("SKILL.md"), "# skip").unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, listed) = dispatch_skills_route(&Method::GET, "/api/skills", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let arr = listed.as_array().unwrap();
        let find_skill = |name: &str| arr.iter().find(|s| s["name"] == name).unwrap();
        let demo = find_skill("demo-skill");
        assert_eq!(demo["category"], "general");
        assert_eq!(demo["description"], "A test skill");
        assert_eq!(demo["enabled"], true);
        let nested = find_skill("nested-skill");
        assert_eq!(nested["category"], "creative");
        assert_eq!(nested["description"], "A nested skill");
        assert_eq!(find_skill("agenda-workflow")["provenance"], "plugin:Agenda");
        assert_eq!(
            find_skill("wechat-source")["provenance"],
            "plugin:Source-Wechat"
        );
        assert!(!arr.iter().any(|s| s["name"] == "skip-me"));

        let disable_body =
            serde_json::to_vec(&json!({ "name": "demo-skill", "enabled": false })).unwrap();
        let (st, _) =
            dispatch_skills_route(&Method::POST, "/api/skills/toggle", &disable_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, after) = dispatch_skills_route(&Method::GET, "/api/skills", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let after_demo = after
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["name"] == "demo-skill")
            .unwrap();
        assert_eq!(after_demo["enabled"], false);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
