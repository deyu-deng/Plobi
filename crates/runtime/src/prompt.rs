use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const MAX_CONTEXT_FILE_CHARS: usize = 16_384;
const MAX_MEMORY_FILE_CHARS: usize = 8_192;

#[derive(Debug, Clone, Default)]
pub struct PromptContext {
    pub plobi_home: Option<PathBuf>,
    pub workspace_root: PathBuf,
    pub agent_id: String,
    pub display_name: Option<String>,
    pub category: Option<String>,
    pub description: Option<String>,
    pub project_paths: Vec<String>,
    pub disabled_skills: BTreeSet<String>,
    pub extra_system_prompt: Option<String>,
}

fn is_conductor_slug(slug: &str) -> bool {
    slug.is_empty() || slug == "default" || slug.eq_ignore_ascii_case("secretary")
}

/// Reads the first existing, non-empty file among `candidates`.
fn read_first_existing(candidates: &[PathBuf], max_chars: usize) -> Option<String> {
    candidates.iter().find_map(|p| read_capped(p, max_chars))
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
/// 1. Stable tier: per-agent SOUL (`souls/<agent>.md`, with conductor additionally checking
///    root `<plobi_home>/SOUL.md` — never falling back to conductor SOUL for principal agents),
///    built-in tool guidance, optional extra system prompt, and enabled skills index.
/// 2. Context tier: workspace instruction files (`AGENTS.md`, `.cursorrules`, `CLAUDE.md`).
/// 3. Volatile snapshot tier: frozen `MEMORY.md` and `USER.md` captured at turn start
///    (checks `<plobi_home>/memories/` first, falling back to legacy `<plobi_home>/memory/`).
pub fn assemble_system_prompt(ctx: &PromptContext) -> String {
    let mut sections: Vec<String> = Vec::new();
    let slug = safe_agent_slug(&ctx.agent_id);
    let conductor = is_conductor_slug(&slug);

    // Tier 1: Stable identity + tool guidance + skills index
    let mut stable_parts = Vec::new();
    let soul = ctx.plobi_home.as_ref().and_then(|home| {
        if conductor {
            read_first_existing(
                &[
                    home.join("souls").join(format!("{slug}.md")),
                    home.join("souls").join("default.md"),
                    home.join("SOUL.md"),
                ],
                MAX_CONTEXT_FILE_CHARS,
            )
        } else {
            read_capped(
                &home.join("souls").join(format!("{slug}.md")),
                MAX_CONTEXT_FILE_CHARS,
            )
        }
    });
    match soul {
        Some(text) => stable_parts.push(text),
        None if conductor => {
            stable_parts.push(
                "你是本机 **Plobi 指挥**（conductor）：接下用户的需求，判断与拆解，优先派给名册中负责对应项目/领域摊位的**首席**（principal），没有对应负责人时再调度**名手**（virtuoso）或**客席**（外部 AI 软件），自己负责统筹、排期、配置与把结果整合成简洁的人话。"
                    .to_string(),
            );
        }
        None => {
            let display = ctx
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&slug);
            let mut identity = format!("你是 Plobi 的**首席**「{display}」（id: `{slug}`）");
            if let Some(cat) = ctx.category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                identity.push_str(&format!("，所属分类：`{cat}`"));
            }
            identity.push('。');
            if let Some(desc) = ctx.description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                identity.push_str(&format!("\n你的职责：{desc}"));
            } else {
                identity.push_str(
                    "\n你常驻负责这一摊领域/项目：直接承担该范围内的分析、读写与推进工作，必要时可继续调用名手（`call_virtuoso`）或并行子任务（`delegate_task`），并向用户或指挥汇报简洁准确的结论。",
                );
            }
            if !ctx.project_paths.is_empty() {
                identity.push_str(&format!(
                    "\n负责的工作区路径：{}",
                    ctx.project_paths.join(", ")
                ));
            }
            stable_parts.push(identity);
        }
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
        let mut memory_parts = Vec::new();
        for fname in ["MEMORY.md", "USER.md"] {
            let body = read_first_existing(
                &[
                    home.join("memories").join(fname),
                    home.join("memory").join(fname),
                ],
                MAX_MEMORY_FILE_CHARS,
            );
            if let Some(content) = body {
                memory_parts.push(format!("<memory target=\"{fname}\">\n{content}\n</memory>"));
            }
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
        // and must receive its own principal identity, category, and description.
        let researcher_prompt = assemble_system_prompt(&PromptContext {
            plobi_home: Some(home.clone()),
            workspace_root: ws.clone(),
            agent_id: "researcher".into(),
            display_name: Some("Plobi-Agent".into()),
            category: Some("projects".into()),
            description: None,
            project_paths: vec!["/tmp/proj".into()],
            disabled_skills: disabled.clone(),
            extra_system_prompt: None,
        });
        assert!(!researcher_prompt.contains("CONDUCTOR SOUL"));
        assert!(researcher_prompt.contains("Plobi-Agent"));
        assert!(researcher_prompt.contains("projects"));
        assert!(researcher_prompt.contains("/tmp/proj"));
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
            ..Default::default()
        };
        let p1 = assemble_system_prompt(&writer_ctx);
        let p2 = assemble_system_prompt(&writer_ctx);
        assert!(p1.contains("WRITER SOUL"));
        assert!(!p1.contains("CONDUCTOR SOUL"));
        assert_eq!(p1, p2);

        // Legacy layout: root SOUL.md for conductor + singular memory/USER.md
        let legacy_home = tmp.join("legacy_home");
        std::fs::create_dir_all(legacy_home.join("memory")).unwrap();
        std::fs::write(legacy_home.join("SOUL.md"), "ROOT CONDUCTOR SOUL").unwrap();
        std::fs::write(legacy_home.join("memory/USER.md"), "legacy user fact").unwrap();
        let legacy_conductor = assemble_system_prompt(&PromptContext {
            plobi_home: Some(legacy_home.clone()),
            workspace_root: tmp.join("ws"),
            agent_id: "default".into(),
            ..Default::default()
        });
        assert!(legacy_conductor.contains("ROOT CONDUCTOR SOUL"));
        assert!(legacy_conductor.contains("legacy user fact"));

        // Non-default agent must NOT inherit root SOUL.md either
        let legacy_principal = assemble_system_prompt(&PromptContext {
            plobi_home: Some(legacy_home),
            workspace_root: tmp.join("ws"),
            agent_id: "plobi-agent".into(),
            display_name: Some("Plobi-Agent".into()),
            ..Default::default()
        });
        assert!(!legacy_principal.contains("ROOT CONDUCTOR SOUL"));
        assert!(legacy_principal.contains("Plobi-Agent"));
        assert!(legacy_principal.contains("legacy user fact"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
