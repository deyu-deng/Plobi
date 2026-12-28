use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterAgent {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub display_name_en: String,
    #[serde(default = "default_category")]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub project_paths: Vec<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
    #[serde(default)]
    pub disabled_toolsets: Vec<String>,
    #[serde(default)]
    pub disabled_skills: Vec<String>,
    #[serde(default)]
    pub disabled_mcp_servers: Vec<String>,
    #[serde(default)]
    pub archived: bool,
}

fn default_category() -> String {
    "butler".to_string()
}

impl RosterAgent {
    pub fn default_entry(id: &str) -> Self {
        let slug = sanitize_agent_id(id);
        let clean = if slug.is_empty() {
            "default".to_string()
        } else {
            slug
        };
        Self {
            id: clean.clone(),
            name: clean.clone(),
            display_name: if clean == "default" {
                "Plobi".to_string()
            } else {
                clean
            },
            display_name_en: String::new(),
            category: default_category(),
            description: String::new(),
            icon: String::new(),
            color: String::new(),
            project_paths: Vec::new(),
            model: None,
            provider: None,
            approval_mode: None,
            disabled_toolsets: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_mcp_servers: Vec::new(),
            archived: false,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct RosterAgentPatch {
    pub display_name: Option<String>,
    pub display_name_en: Option<String>,
    pub category: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub project_paths: Option<Vec<String>>,
    pub approval_mode: Option<String>,
}

pub fn sanitize_agent_id(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if (ch == '-' || ch == '_' || ch.is_whitespace()) && !last_dash && !out.is_empty() {
            out.push(if ch == '_' { '_' } else { '-' });
            last_dash = true;
        }
    }
    out.trim_matches(|c| c == '-' || c == '_').to_string()
}

pub fn suggest_agent_name(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        return (format!("ag_{ts}"), String::new());
    }
    let ascii_slug = sanitize_agent_id(trimmed);
    if !ascii_slug.is_empty() && trimmed.is_ascii() {
        (ascii_slug, trimmed.to_string())
    } else if !ascii_slug.is_empty() {
        (ascii_slug, String::new())
    } else {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        (format!("ag_{ts}"), String::new())
    }
}

pub fn roster_path(plobi_home: &Path) -> PathBuf {
    plobi_home.join("agents").join("roster.json")
}

pub fn soul_path_for(plobi_home: &Path, agent_id: &str) -> PathBuf {
    let slug = sanitize_agent_id(agent_id);
    let clean = if slug.is_empty() {
        "default".to_string()
    } else {
        slug
    };
    plobi_home.join("souls").join(format!("{clean}.md"))
}

pub fn load_roster(plobi_home: &Path) -> Vec<RosterAgent> {
    let path = roster_path(plobi_home);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<RosterAgent>>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_roster(plobi_home: &Path, agents: &[RosterAgent]) -> Result<(), String> {
    let path = roster_path(plobi_home);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(agents).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), text.as_bytes()).map(|_| ())
}

pub fn find_roster_agent(plobi_home: &Path, agent_id: &str) -> Option<RosterAgent> {
    let needle = agent_id.trim().to_ascii_lowercase();
    load_roster(plobi_home)
        .into_iter()
        .find(|a| a.id.eq_ignore_ascii_case(&needle))
}

pub fn read_agent_soul(plobi_home: &Path, agent_id: &str) -> String {
    let path = soul_path_for(plobi_home, agent_id);
    std::fs::read_to_string(path).unwrap_or_default()
}

pub fn write_agent_soul(plobi_home: &Path, agent_id: &str, content: &str) -> Result<(), String> {
    let path = soul_path_for(plobi_home, agent_id);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), content.as_bytes())
        .map(|_| ())
}

pub fn upsert_roster_agent(
    plobi_home: &Path,
    mut agent: RosterAgent,
    initial_soul: Option<&str>,
) -> Result<RosterAgent, String> {
    let slug = sanitize_agent_id(&agent.id);
    if slug.is_empty() {
        return Err("agent id must contain ASCII letters or digits".to_string());
    }
    agent.id = slug.clone();
    agent.name = slug.clone();
    if agent.display_name.trim().is_empty() {
        agent.display_name = slug.clone();
    }
    if agent.category.trim().is_empty() {
        agent.category = default_category();
    }

    let mut rows = load_roster(plobi_home);
    if let Some(idx) = rows.iter().position(|r| r.id == slug) {
        rows[idx] = agent.clone();
    } else {
        rows.push(agent.clone());
    }
    save_roster(plobi_home, &rows)?;

    if let Some(soul) = initial_soul {
        write_agent_soul(plobi_home, &slug, soul)?;
    }
    if let Some(primary_dir) = agent
        .project_paths
        .first()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        let p = Path::new(primary_dir);
        if p.parent().is_some_and(Path::exists) {
            let _ = std::fs::create_dir_all(p);
        }
    }
    Ok(agent)
}

fn ensure_agent_in_rows(rows: &mut Vec<RosterAgent>, agent_id: &str) -> Result<usize, String> {
    let slug = sanitize_agent_id(agent_id);
    if slug.is_empty() {
        return Err("invalid agent id".to_string());
    }
    if let Some(idx) = rows.iter().position(|r| r.id == slug) {
        Ok(idx)
    } else {
        rows.push(RosterAgent::default_entry(&slug));
        Ok(rows.len() - 1)
    }
}

pub fn patch_roster_agent(
    plobi_home: &Path,
    agent_id: &str,
    patch: RosterAgentPatch,
) -> Result<RosterAgent, String> {
    let mut rows = load_roster(plobi_home);
    let idx = ensure_agent_in_rows(&mut rows, agent_id)?;
    let row = &mut rows[idx];
    if let Some(v) = patch.display_name {
        row.display_name = v;
    }
    if let Some(v) = patch.display_name_en {
        row.display_name_en = v;
    }
    if let Some(v) = patch.category {
        if !v.trim().is_empty() {
            row.category = v.trim().to_string();
        }
    }
    if let Some(v) = patch.description {
        row.description = v;
    }
    if let Some(v) = patch.icon {
        row.icon = v;
    }
    if let Some(v) = patch.color {
        row.color = v;
    }
    if let Some(paths) = patch.project_paths {
        row.project_paths = paths
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
    }
    if let Some(mode) = patch.approval_mode {
        let clean = mode.trim().to_ascii_lowercase();
        row.approval_mode = if clean.is_empty() { None } else { Some(clean) };
    }
    let updated = row.clone();
    save_roster(plobi_home, &rows)?;
    Ok(updated)
}

pub fn dissolve_roster_agent(plobi_home: &Path, agent_id: &str) -> Result<RosterAgent, String> {
    let slug = sanitize_agent_id(agent_id);
    if slug == "default" {
        return Err("cannot dissolve default agent".to_string());
    }
    let mut rows = load_roster(plobi_home);
    let idx = ensure_agent_in_rows(&mut rows, &slug)?;
    rows[idx].archived = true;
    let updated = rows[idx].clone();
    save_roster(plobi_home, &rows)?;
    Ok(updated)
}

pub fn delete_roster_agent(plobi_home: &Path, agent_id: &str) -> Result<bool, String> {
    let slug = sanitize_agent_id(agent_id);
    if slug.is_empty() {
        return Err("invalid agent id".to_string());
    }
    if slug == "default" {
        return Err("cannot delete default agent".to_string());
    }
    let mut rows = load_roster(plobi_home);
    let before = rows.len();
    rows.retain(|r| r.id != slug);
    let removed = rows.len() < before;
    save_roster(plobi_home, &rows)?;
    let soul = soul_path_for(plobi_home, &slug);
    if soul.is_file() {
        let _ = std::fs::remove_file(soul);
    }
    Ok(removed)
}

pub fn rename_roster_agent(
    plobi_home: &Path,
    old_id: &str,
    new_id_raw: &str,
    dry_run: bool,
) -> Result<Value, String> {
    let old_slug = sanitize_agent_id(old_id);
    let new_slug = sanitize_agent_id(new_id_raw);
    if old_slug.is_empty() || new_slug.is_empty() {
        return Err("agent ids must not be empty".to_string());
    }
    if old_slug == "default" {
        return Err("cannot rename default agent".to_string());
    }
    if old_slug == new_slug {
        return Err("newName matches current agent id".to_string());
    }
    let mut rows = load_roster(plobi_home);
    if rows.iter().any(|r| r.id == new_slug) {
        return Err(format!("agent '{new_slug}' already exists"));
    }

    if dry_run {
        return Ok(json!({
            "old": old_slug,
            "new": new_slug,
            "steps": [
                format!("Rename roster row '{old_slug}' -> '{new_slug}'"),
                format!("Move soul file souls/{old_slug}.md -> souls/{new_slug}.md"),
            ],
        }));
    }

    let idx = ensure_agent_in_rows(&mut rows, &old_slug)?;
    rows[idx].id = new_slug.clone();
    rows[idx].name = new_slug.clone();
    save_roster(plobi_home, &rows)?;

    let old_soul = soul_path_for(plobi_home, &old_slug);
    let new_soul = soul_path_for(plobi_home, &new_slug);
    if old_soul.is_file() {
        if let Some(parent) = new_soul.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::rename(old_soul, new_soul);
    }

    Ok(json!({
        "id": new_slug,
        "previousId": old_slug,
    }))
}

pub fn set_agent_model_override(
    plobi_home: &Path,
    agent_id: &str,
    provider: &str,
    model: &str,
) -> Result<(bool, String, String), String> {
    let mut rows = load_roster(plobi_home);
    let idx = ensure_agent_in_rows(&mut rows, agent_id)?;
    let p = provider.trim().to_string();
    let m = model.trim().to_string();
    let cleared = p.is_empty() && m.is_empty();
    rows[idx].provider = (!p.is_empty()).then(|| p.clone());
    rows[idx].model = (!m.is_empty()).then(|| m.clone());
    save_roster(plobi_home, &rows)?;
    Ok((cleared, p, m))
}

fn clean_list(items: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for item in items {
        let s = item.trim().to_string();
        if !s.is_empty() && seen.insert(s.clone()) {
            out.push(s);
        }
    }
    out
}

pub fn set_agent_tool_prefs(
    plobi_home: &Path,
    agent_id: &str,
    disabled_toolsets: Option<Vec<String>>,
    disabled_skills: Option<Vec<String>>,
    disabled_mcp_servers: Option<Vec<String>>,
) -> Result<RosterAgent, String> {
    let mut rows = load_roster(plobi_home);
    let idx = ensure_agent_in_rows(&mut rows, agent_id)?;
    if let Some(ts) = disabled_toolsets {
        rows[idx].disabled_toolsets = clean_list(ts);
    }
    if let Some(sk) = disabled_skills {
        rows[idx].disabled_skills = clean_list(sk);
    }
    if let Some(mcp) = disabled_mcp_servers {
        rows[idx].disabled_mcp_servers = clean_list(mcp);
    }
    let updated = rows[idx].clone();
    save_roster(plobi_home, &rows)?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roster_crud_soul_model_prefs_rename_dissolve_and_default_guard() {
        let tmp = std::env::temp_dir().join(format!("plobi-roster-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let mut agent = RosterAgent::default_entry("Code Researcher!");
        agent.id = "researcher".to_string();
        agent.display_name = "研究助手".to_string();
        agent.display_name_en = "Researcher".to_string();
        let created = upsert_roster_agent(&tmp, agent, Some("Be thorough.")).unwrap();
        assert_eq!(created.id, "researcher");
        assert_eq!(read_agent_soul(&tmp, "researcher"), "Be thorough.");

        let patched = patch_roster_agent(
            &tmp,
            "researcher",
            RosterAgentPatch {
                icon: Some("microscope".into()),
                color: Some("#3b82f6".into()),
                project_paths: Some(vec![tmp.to_string_lossy().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(patched.icon, "microscope");
        assert_eq!(patched.project_paths.len(), 1);

        let (cleared, prov, mdl) =
            set_agent_model_override(&tmp, "researcher", "openai", "gpt-4.1").unwrap();
        assert!(!cleared);
        assert_eq!(prov, "openai");
        assert_eq!(mdl, "gpt-4.1");

        let prefs = set_agent_tool_prefs(
            &tmp,
            "researcher",
            Some(vec!["terminal".into()]),
            Some(vec!["beta".into()]),
            Some(vec!["linear".into()]),
        )
        .unwrap();
        assert_eq!(prefs.disabled_toolsets, vec!["terminal"]);

        let dry = rename_roster_agent(&tmp, "researcher", "Analyst", true).unwrap();
        assert_eq!(dry["new"], "analyst");
        let applied = rename_roster_agent(&tmp, "researcher", "Analyst", false).unwrap();
        assert_eq!(applied["id"], "analyst");
        assert_eq!(read_agent_soul(&tmp, "analyst"), "Be thorough.");

        let archived = dissolve_roster_agent(&tmp, "analyst").unwrap();
        assert!(archived.archived);

        assert!(delete_roster_agent(&tmp, "default").is_err());
        assert!(dissolve_roster_agent(&tmp, "default").is_err());
        assert!(delete_roster_agent(&tmp, "analyst").unwrap());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
