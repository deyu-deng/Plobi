use crate::types::{SyncTool, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::path::Path;

const MAX_SKILL_CHARS: usize = 32_000;

pub struct ReadSkillTool;

fn parse_skill_frontmatter_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim_start();
    let rest = trimmed.strip_prefix("---")?;
    let end_idx = rest.find("\n---")?;
    for line in rest[..end_idx].lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("name:") {
            let clean = v.trim().trim_matches('"').trim_matches('\'');
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn is_safe_skill_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.contains("..")
}

fn read_capped_skill(path: &Path) -> ToolResult<String> {
    let raw = std::fs::read_to_string(path)?;
    if raw.chars().count() <= MAX_SKILL_CHARS {
        return Ok(raw);
    }
    let truncated: String = raw.chars().take(MAX_SKILL_CHARS).collect();
    Ok(format!("{truncated}\n...[truncated]"))
}

impl SyncTool for ReadSkillTool {
    fn name(&self) -> &str {
        "read_skill"
    }

    fn toolset(&self) -> &str {
        "skills"
    }

    fn description(&self) -> &str {
        "Loads full SKILL.md instructions for an installed skill by directory name or frontmatter name."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Skill identifier listed in <skills>."
                }
            },
            "required": ["name"]
        })
    }

    fn execute_sync(&self, ctx: &ToolContext, args: &Value) -> ToolResult<ToolOutput> {
        let requested = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .ok_or_else(|| ToolError::InvalidArguments("missing string field 'name'".into()))?;
        if !is_safe_skill_name(requested) {
            return Err(ToolError::InvalidArguments(format!(
                "invalid skill name '{requested}'"
            )));
        }

        let skills_dir = match ctx.plobi_home {
            Some(ref home) => home.join("skills"),
            None => ctx.workspace_root.join(".plobi").join("skills"),
        };
        if !skills_dir.is_dir() {
            return Err(ToolError::NotFound(format!("skill '{requested}'")));
        }

        let direct = skills_dir.join(requested).join("SKILL.md");
        if direct.is_file() {
            return Ok(ToolOutput::ok(read_capped_skill(&direct)?));
        }

        let wanted_lower = requested.to_ascii_lowercase();
        if let Ok(entries) = std::fs::read_dir(&skills_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let skill_md = path.join("SKILL.md");
                if !skill_md.is_file() {
                    continue;
                }
                let dir_matches = entry
                    .file_name()
                    .to_str()
                    .is_some_and(|n| n.eq_ignore_ascii_case(&wanted_lower));
                if dir_matches {
                    return Ok(ToolOutput::ok(read_capped_skill(&skill_md)?));
                }
                let raw = std::fs::read_to_string(&skill_md).unwrap_or_default();
                if parse_skill_frontmatter_name(&raw)
                    .is_some_and(|fm| fm.eq_ignore_ascii_case(&wanted_lower))
                {
                    return Ok(ToolOutput::ok(read_capped_skill(&skill_md)?));
                }
            }
        }

        Err(ToolError::NotFound(format!("skill '{requested}'")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_skill_by_dir_or_frontmatter_and_blocks_traversal() {
        let tmp = std::env::temp_dir().join(format!("plobi-skill-tool-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("home/skills/my-skill")).unwrap();
        std::fs::write(
            tmp.join("home/skills/my-skill/SKILL.md"),
            "---\nname: friendly-alias\ndescription: Test skill\n---\nFull Body",
        )
        .unwrap();

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.join("home")),
            session_id: "s-skill".into(),
            ..Default::default()
        };
        let tool = ReadSkillTool;

        let by_dir = tool
            .execute_sync(&ctx, &json!({ "name": "my-skill" }))
            .unwrap();
        assert!(by_dir.content.contains("Full Body"));

        let by_fm = tool
            .execute_sync(&ctx, &json!({ "name": "FRIENDLY-ALIAS" }))
            .unwrap();
        assert!(by_fm.content.contains("Full Body"));

        assert!(tool
            .execute_sync(&ctx, &json!({ "name": "../secret" }))
            .is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
