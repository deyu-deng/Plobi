use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const MAX_CONTEXT_FILE_CHARS: usize = 16_384;
const MAX_MEMORY_FILE_CHARS: usize = 8_192;

/// Prompt cache tier in the converged ordered context pipeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextTier {
    Stable = 0,
    Context = 1,
    Volatile = 2,
}

impl ContextTier {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "stable" => Self::Stable,
            "volatile" => Self::Volatile,
            _ => Self::Context,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Context => "context",
            Self::Volatile => "volatile",
        }
    }
}

/// Resolved context contribution declared by an enabled plugin manifest (`plugin.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginContextEntry {
    pub plugin: String,
    pub id: String,
    pub tier: String,
    pub scope: String,
    pub order: i32,
    pub content: String,
}

/// Diagnostic record describing one slot injected into the final system prompt.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContextInjectionRecord {
    pub id: String,
    pub source: String,
    pub tier: String,
    pub order: i32,
    pub chars: usize,
}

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
    /// Declarative context entries collected from enabled plugins.
    pub plugin_contexts: Vec<PluginContextEntry>,
}

struct PipelineSlot {
    tier: ContextTier,
    order: i32,
    id: String,
    source: String,
    body: String,
}

fn is_conductor_slug(slug: &str) -> bool {
    slug.is_empty() || slug == "default" || slug.eq_ignore_ascii_case("secretary")
}

fn scope_matches(scope: &str, is_conductor: bool) -> bool {
    match scope.trim().to_ascii_lowercase().as_str() {
        "conductor" | "l1" => is_conductor,
        "principal" | "l2" | "agent" => !is_conductor,
        _ => true,
    }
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

fn is_ignored_skill_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "index-cache" | "optional-mcps" | "__pycache__" | "node_modules"
        )
}

fn scan_skills_recursive(
    dir: &Path,
    depth: usize,
    disabled: &BTreeSet<String>,
    seen: &mut BTreeSet<String>,
    out: &mut Vec<(String, String)>,
) {
    if depth > 3 {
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
            let (fm_name, fm_desc) = parse_skill_frontmatter(&raw);
            let name = fm_name.unwrap_or_else(|| dir_name.clone());
            if disabled.contains(&name) || disabled.contains(&dir_name) {
                continue;
            }
            if seen.insert(name.clone()) {
                out.push((name, fm_desc.unwrap_or_default()));
            }
        } else {
            scan_skills_recursive(&path, depth + 1, disabled, seen, out);
        }
    }
}

fn collect_skills_index(skills_dir: &Path, disabled: &BTreeSet<String>) -> Vec<(String, String)> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    scan_skills_recursive(skills_dir, 0, disabled, &mut seen, &mut out);
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Converged, single-entry ordered context injection pipeline.
///
/// Every built-in and plugin-declared context snippet is registered as a
/// `PipelineSlot`, filtered by scope (`all` / `conductor` / `principal`), sorted
/// deterministically by `(tier, order, id)`, and grouped into the three cache tiers
/// (`stable` / `context` / `volatile`).
pub fn assemble_system_prompt_with_report(
    ctx: &PromptContext,
) -> (String, Vec<ContextInjectionRecord>) {
    let slug = safe_agent_slug(&ctx.agent_id);
    let conductor = is_conductor_slug(&slug);
    let mut slots: Vec<PipelineSlot> = Vec::new();

    // 1. Built-in identity / SOUL (stable, order 10)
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
    let identity_body = match soul {
        Some(text) => text,
        None if conductor => {
            "你是本机 **Plobi 指挥**（conductor）：接下用户的需求，判断与拆解，优先派给名册中负责对应项目/领域摊位的**首席**（principal），没有对应负责人时再调度**名手**（virtuoso）或**客席**（外部 AI 软件），自己负责统筹、排期、配置与把结果整合成简洁的人话。"
                .to_string()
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
            identity
        }
    };
    slots.push(PipelineSlot {
        tier: ContextTier::Stable,
        order: 10,
        id: "identity".to_string(),
        source: "builtin".to_string(),
        body: identity_body,
    });

    // 2. Built-in tool guidance (stable, order 20)
    slots.push(PipelineSlot {
        tier: ContextTier::Stable,
        order: 20,
        id: "tool-guidance".to_string(),
        source: "builtin".to_string(),
        body: "Tool guidance:\n\
               - File tools (`read_file`, `write_file`, `edit_file`, `list_dir`, `grep_search`) are sandboxed to the active workspace.\n\
               - Use `run_command` carefully; high-risk or manual-mode commands may pause for user approval.\n\
               - Use `memory_update` to persist durable facts to `MEMORY.md` or `USER.md`, and `read_skill` to load full skill instructions before acting.\n\
               - When `call_virtuoso` or `delegate_task` is available: handle trivial local lookups directly, dispatch noisy or domain-heavy work to the fitting Virtuoso (`call_virtuoso`), and fan out independent parallel exploration or review via `delegate_task`.\n\
               - When `app_control` is available: you can inspect and update app config, Agent roster/SOULs/models/tool-prefs, plugins, skills, toolsets, virtuosos, MCP servers, and ACP guests directly on the user's behalf.\n\
               - When `clarify` is available and user requirements are genuinely ambiguous, ask a concise question rather than guessing."
            .to_string(),
    });

    // 3. Optional caller-supplied extra system prompt (stable, order 30)
    if let Some(ref extra) = ctx.extra_system_prompt {
        let trimmed = extra.trim();
        if !trimmed.is_empty() {
            slots.push(PipelineSlot {
                tier: ContextTier::Stable,
                order: 30,
                id: "extra-system-prompt".to_string(),
                source: "caller".to_string(),
                body: trimmed.to_string(),
            });
        }
    }

    // 4. Enabled skills index (stable, order 40)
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
            slots.push(PipelineSlot {
                tier: ContextTier::Stable,
                order: 40,
                id: "skills".to_string(),
                source: "builtin".to_string(),
                body: lines.join("\n"),
            });
        }
    }

    // 5. Workspace instruction files (context, order 10..12)
    for (idx, fname) in ["AGENTS.md", ".cursorrules", "CLAUDE.md"]
        .iter()
        .enumerate()
    {
        if let Some(body) = read_capped(&ctx.workspace_root.join(fname), MAX_CONTEXT_FILE_CHARS) {
            slots.push(PipelineSlot {
                tier: ContextTier::Context,
                order: 10 + idx as i32,
                id: format!("workspace:{fname}"),
                source: "builtin".to_string(),
                body: format!("<workspace_file name=\"{fname}\">\n{body}\n</workspace_file>"),
            });
        }
    }

    // 6. Local Mind index file (context, order 20)
    if let Some(ref home) = ctx.plobi_home {
        if let Some(body) =
            read_capped(&home.join("mind").join("AGENTS.md"), MAX_CONTEXT_FILE_CHARS)
        {
            slots.push(PipelineSlot {
                tier: ContextTier::Context,
                order: 20,
                id: "mind:AGENTS.md".to_string(),
                source: "builtin".to_string(),
                body: format!("<mind_file name=\"AGENTS.md\">\n{body}\n</mind_file>"),
            });
        }
    }

    // 7. Volatile memory snapshot (volatile, order 10..20)
    if let Some(ref home) = ctx.plobi_home {
        for (idx, fname) in ["MEMORY.md", "USER.md"].iter().enumerate() {
            let body = read_first_existing(
                &[
                    home.join("memories").join(fname),
                    home.join("memory").join(fname),
                ],
                MAX_MEMORY_FILE_CHARS,
            );
            if let Some(content) = body {
                slots.push(PipelineSlot {
                    tier: ContextTier::Volatile,
                    order: (idx as i32 + 1) * 10,
                    id: format!("memory:{fname}"),
                    source: "builtin".to_string(),
                    body: format!("<memory target=\"{fname}\">\n{content}\n</memory>"),
                });
            }
        }
    }

    // 8. Declarative plugin-contributed context entries (same unified pipeline)
    for entry in &ctx.plugin_contexts {
        let trimmed = entry.content.trim();
        if trimmed.is_empty() || !scope_matches(&entry.scope, conductor) {
            continue;
        }
        let tier = ContextTier::parse(&entry.tier);
        let id = if entry.id.trim().is_empty() {
            entry.plugin.clone()
        } else {
            entry.id.trim().to_string()
        };
        slots.push(PipelineSlot {
            tier,
            order: entry.order,
            id: id.clone(),
            source: format!("plugin:{}", entry.plugin),
            body: format!(
                "<plugin_context plugin=\"{}\" id=\"{}\">\n{}\n</plugin_context>",
                entry.plugin, id, trimmed
            ),
        });
    }

    // Single deterministic ordering across all built-in + plugin sources.
    slots.sort_by(|a, b| {
        a.tier
            .cmp(&b.tier)
            .then_with(|| a.order.cmp(&b.order))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut report: Vec<ContextInjectionRecord> = Vec::with_capacity(slots.len());
    let mut tier_buckets: [Vec<String>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    for slot in slots {
        report.push(ContextInjectionRecord {
            id: slot.id,
            source: slot.source,
            tier: slot.tier.as_str().to_string(),
            order: slot.order,
            chars: slot.body.chars().count(),
        });
        tier_buckets[slot.tier as usize].push(slot.body);
    }

    let sections: Vec<String> = tier_buckets
        .into_iter()
        .filter(|b| !b.is_empty())
        .map(|b| b.join("\n\n"))
        .collect();
    (sections.join("\n\n---\n\n"), report)
}

/// Assembles a deterministic 3-tier system prompt once per session to preserve prompt caching.
pub fn assemble_system_prompt(ctx: &PromptContext) -> String {
    assemble_system_prompt_with_report(ctx).0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolates_per_agent_soul_orders_plugins_and_is_deterministic() {
        let tmp = std::env::temp_dir().join(format!("plobi-prompt-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let home = tmp.join("home");
        let ws = tmp.join("ws");
        std::fs::create_dir_all(home.join("souls")).unwrap();
        std::fs::create_dir_all(home.join("memories")).unwrap();
        std::fs::create_dir_all(home.join("mind")).unwrap();
        std::fs::create_dir_all(home.join("skills/alpha")).unwrap();
        std::fs::create_dir_all(home.join("skills/beta")).unwrap();
        std::fs::create_dir_all(&ws).unwrap();

        std::fs::write(home.join("souls/default.md"), "CONDUCTOR SOUL").unwrap();
        std::fs::write(home.join("souls/writer.md"), "WRITER SOUL").unwrap();
        std::fs::write(ws.join("AGENTS.md"), "Follow Rust conventions.").unwrap();
        std::fs::write(home.join("mind/AGENTS.md"), "Local mind rules.").unwrap();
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

        let plugin_contexts = vec![
            PluginContextEntry {
                plugin: "late".into(),
                id: "late-ctx".into(),
                tier: "context".into(),
                scope: "all".into(),
                order: 90,
                content: "LATE CONTEXT".into(),
            },
            PluginContextEntry {
                plugin: "early".into(),
                id: "early-ctx".into(),
                tier: "context".into(),
                scope: "principal".into(),
                order: 5,
                content: "EARLY PRINCIPAL CONTEXT".into(),
            },
            PluginContextEntry {
                plugin: "conductor-only".into(),
                id: "cond-ctx".into(),
                tier: "stable".into(),
                scope: "conductor".into(),
                order: 15,
                content: "CONDUCTOR ONLY".into(),
            },
        ];

        let (researcher_prompt, report) = assemble_system_prompt_with_report(&PromptContext {
            plobi_home: Some(home.clone()),
            workspace_root: ws.clone(),
            agent_id: "researcher".into(),
            display_name: Some("Plobi-Agent".into()),
            category: Some("projects".into()),
            description: None,
            project_paths: vec!["/tmp/proj".into()],
            disabled_skills: disabled.clone(),
            extra_system_prompt: None,
            plugin_contexts: plugin_contexts.clone(),
        });
        assert!(!researcher_prompt.contains("CONDUCTOR SOUL"));
        assert!(!researcher_prompt.contains("CONDUCTOR ONLY"));
        assert!(researcher_prompt.contains("Plobi-Agent"));
        assert!(researcher_prompt.contains("Local mind rules."));
        assert!(researcher_prompt.contains("Follow Rust conventions."));
        assert!(researcher_prompt.contains("- remembers build flags"));
        assert!(researcher_prompt.contains("- prefers concise replies"));
        assert!(researcher_prompt.contains("- alpha: Active alpha skill"));
        assert!(!researcher_prompt.contains("Disabled beta skill"));

        // Verify strict ordering inside context tier: early-ctx (5) < workspace:AGENTS.md (10) < mind:AGENTS.md (20) < late-ctx (90)
        let pos_early = researcher_prompt.find("EARLY PRINCIPAL CONTEXT").unwrap();
        let pos_ws = researcher_prompt.find("Follow Rust conventions.").unwrap();
        let pos_mind = researcher_prompt.find("Local mind rules.").unwrap();
        let pos_late = researcher_prompt.find("LATE CONTEXT").unwrap();
        assert!(pos_early < pos_ws && pos_ws < pos_mind && pos_mind < pos_late);
        assert!(report.iter().any(|r| r.source == "plugin:early"));

        // Conductor receives conductor-only plugin context and NOT principal-only context
        let conductor_prompt = assemble_system_prompt(&PromptContext {
            plobi_home: Some(home.clone()),
            workspace_root: ws.clone(),
            agent_id: "default".into(),
            disabled_skills: disabled.clone(),
            plugin_contexts,
            ..Default::default()
        });
        assert!(conductor_prompt.contains("CONDUCTOR SOUL"));
        assert!(conductor_prompt.contains("CONDUCTOR ONLY"));
        assert!(!conductor_prompt.contains("EARLY PRINCIPAL CONTEXT"));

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
