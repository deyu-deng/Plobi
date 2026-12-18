use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const MAX_CONTEXT_FILE_CHARS: usize = 16_384;
const MAX_MEMORY_FILE_CHARS: usize = 8_192;

#[derive(Debug, Clone, Default)]
pub struct PromptContext {
    pub plobi_home: Option<PathBuf>,
    pub workspace_root: PathBuf,
    pub agent_id: String,
    pub disabled_skills: BTreeSet<String>,
    pub extra_system_prompt: Option<String>,
}

fn safe_agent_slug(raw: &str) -> String {
    let trimmed = raw.trim();
    let cleaned: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

fn read_capped(path: &Path, max_chars: usize) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= max_chars {
        return Some(trimmed.to_string());
    }
    let truncated: String = trimmed.chars().take(max_chars).collect();
    Some(format!("{truncated}\n...[truncated]"))
}

fn parse_skill_frontmatter(raw: &str) -> (Option<String>, Option<String>) {
    let trimmed = raw.trim_start();
    let Some(rest) = trimmed.strip_prefix("---") else {
        return (None, None);
    };
    let Some(end_idx) = rest.find("\n---") else {
        return (None, None);
    };
    let mut name = None;
    let mut desc = None;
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
                desc = Some(clean.to_string());
            }
        }
    }
    (name, desc)
}

fn collect_skills_index(skills_dir: &Path, disabled: &BTreeSet<String>) -> Vec<(String, String)> {
    let Ok(entries) = std::fs::read_dir(skills_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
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
        let (fm_name, fm_desc) = parse_skill_frontmatter(&raw);
        let name = fm_name.unwrap_or_else(|| dir_name.clone());
        if disabled.contains(&name) || disabled.contains(&dir_name) {
            continue;
        }
        out.push((name, fm_desc.unwrap_or_default()));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Assembles a deterministic 3-tier system prompt once per session to preserve prompt caching:
/// 1. Stable tier: per-agent SOUL (`souls/<agent>.md` only — never falling back to conductor SOUL
///    for principal agents), built-in tool guidance, optional extra system prompt, and enabled skills index.
/// 2. Context tier: workspace instruction files (`AGENTS.md`, `.cursorrules`, `CLAUDE.md`).
/// 3. Volatile snapshot tier: frozen `MEMORY.md` and `USER.md` captured at turn start.
pub fn assemble_system_prompt(ctx: &PromptContext) -> String {
    let mut sections: Vec<String> = Vec::new();
    let slug = safe_agent_slug(&ctx.agent_id);

    // Tier 1: Stable identity + tool guidance + skills index
    let mut stable_parts = Vec::new();
    let soul = ctx
        .plobi_home
        .as_ref()
        .and_then(|home| read_capped(&home.join("souls").join(format!("{slug}.md")), MAX_CONTEXT_FILE_CHARS));
    match soul {
        Some(text) => stable_parts.push(text),
        None => stable_parts.push(format!(
            "You are Plobi agent '{slug}', a concise, reliable assistant operating inside the user's workspace."
        )),
    }

    stable_parts.push(
        "Tool guidance:\n\
         - File tools (`read_file`, `write_file`, `edit_file`, `list_dir`, `grep_search`) are sandboxed to the active workspace.\n\
         - Use `run_command` carefully; high-risk or manual-mode commands may pause for user approval.\n\
         - Use `memory_update` to persist durable facts to `MEMORY.md` or `USER.md`, and `read_skill` to load full skill instructions before acting.\n\
         - When `call_virtuoso` or `delegate_task` is available: handle trivial local lookups directly, dispatch noisy or domain-heavy work to the fitting Virtuoso (`call_virtuoso`), and fan out independent parallel exploration or review via `delegate_task`.\n\
         - When `app_control` is available: you can inspect and update app config, Agent roster/SOULs/models/tool-prefs, plugins, skills, toolsets, virtuosos, MCP servers, and ACP guests directly on the user's behalf.\n\
         - When `clarify` is available and user requirements are genuinely ambiguous, ask a concise question rather than guessing."
            .to_string(),
    );

    if let Some(ref extra) = ctx.extra_system_prompt {
        let trimmed = extra.trim();
        if !trimmed.is_empty() {
            stable_parts.push(trimmed.to_string());
        }
    }

    if let Some(ref home) = ctx.plobi_home {
        let skills = collect_skills_index(&home.join("skills"), &ctx.disabled_skills);
        if !skills.is_empty() {
            let mut lines = vec!["<skills>".to_string()];
            for (name, desc) in skills {
                if desc.is_empty() {
                    lines.push(format!("- {name}"));
                } else {
                    lines.push(format!("- {name}: {desc}"));
                }
            }
            lines.push("</skills>".to_string());
            stable_parts.push(lines.join("\n"));
        }
    }
    sections.push(stable_parts.join("\n\n"));

    // Tier 2: Workspace context instructions
    let mut context_parts = Vec::new();
    for fname in ["AGENTS.md", ".cursorrules", "CLAUDE.md"] {
        if let Some(body) = read_capped(&ctx.workspace_root.join(fname), MAX_CONTEXT_FILE_CHARS) {
            context_parts.push(format!("<workspace_file name=\"{fname}\">\n{body}\n</workspace_file>"));
        }
    }
    if !context_parts.is_empty() {
        sections.push(context_parts.join("\n\n"));
    }

    // Tier 3: Volatile memory snapshot (frozen for the session)
    if let Some(ref home) = ctx.plobi_home {
        let mem_dir = home.join("memories");
        let mut memory_parts = Vec::new();
        if let Some(mem) = read_capped(&mem_dir.join("MEMORY.md"), MAX_MEMORY_FILE_CHARS) {
            memory_parts.push(format!("<memory target=\"MEMORY.md\">\n{mem}\n</memory>"));
        }
        if let Some(user_md) = read_capped(&mem_dir.join("USER.md"), MAX_MEMORY_FILE_CHARS) {
            memory_parts.push(format!("<memory target=\"USER.md\">\n{user_md}\n</memory>"));
        }
        if !memory_parts.is_empty() {
            sections.push(memory_parts.join("\n\n"));
        }
    }

    sections.join("\n\n---\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolates_per_agent_soul_includes_workspace_context_filters_skills_and_is_deterministic() {
        let tmp = std::env::temp_dir().join(format!("plobi-prompt-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let home = tmp.join("home");
        let ws = tmp.join("ws");
        std::fs::create_dir_all(home.join("souls")).unwrap();
        std::fs::create_dir_all(home.join("memories")).unwrap();
        std::fs::create_dir_all(home.join("skills/alpha")).unwrap();
        std::fs::create_dir_all(home.join("skills/beta")).unwrap();
        std::fs::create_dir_all(&ws).unwrap();

        std::fs::write(home.join("souls/default.md"), "CONDUCTOR SOUL").unwrap();
        std::fs::write(home.join("souls/writer.md"), "WRITER SOUL").unwrap();
        std::fs::write(ws.join("AGENTS.md"), "Follow Rust conventions.").unwrap();
        std::fs::write(home.join("memories/MEMORY.md"), "- remembers build flags").unwrap();
        std::fs::write(home.join("memories/USER.md"), "- prefers concise replies").unwrap();
        std::fs::write(
            home.join("skills/alpha/SKILL.md"),
            "---\nname: alpha\ndescription: Active alpha skill\n---\nBody",
        )
        .unwrap();
        std::fs::write(
            home.join("skills/beta/SKILL.md"),
            "---\nname: beta\ndescription: Disabled beta skill\n---\nBody",
        )
        .unwrap();

        let mut disabled = BTreeSet::new();
        disabled.insert("beta".to_string());

        // Non-default agent without a dedicated SOUL must NOT inherit default.md
        let researcher_prompt = assemble_system_prompt(&PromptContext {
            plobi_home: Some(home.clone()),
            workspace_root: ws.clone(),
            agent_id: "researcher".into(),
            disabled_skills: disabled.clone(),
            extra_system_prompt: None,
        });
        assert!(!researcher_prompt.contains("CONDUCTOR SOUL"));
        assert!(researcher_prompt.contains("agent 'researcher'"));
        assert!(researcher_prompt.contains("Follow Rust conventions."));
        assert!(researcher_prompt.contains("- remembers build flags"));
        assert!(researcher_prompt.contains("- prefers concise replies"));
        assert!(researcher_prompt.contains("- alpha: Active alpha skill"));
        assert!(!researcher_prompt.contains("Disabled beta skill"));

        // Writer agent loads its own SOUL and produces byte-identical output on repeat
        let writer_ctx = PromptContext {
            plobi_home: Some(home),
            workspace_root: ws,
            agent_id: "writer".into(),
            disabled_skills: disabled,
            extra_system_prompt: None,
        };
        let p1 = assemble_system_prompt(&writer_ctx);
        let p2 = assemble_system_prompt(&writer_ctx);
        assert!(p1.contains("WRITER SOUL"));
        assert!(!p1.contains("CONDUCTOR SOUL"));
        assert_eq!(p1, p2);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
