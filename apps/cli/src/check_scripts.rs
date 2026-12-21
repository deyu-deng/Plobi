use std::fs;
use std::path::{Path, PathBuf};

const SCRIPT_SUFFIXES: &[&str] = &[".ps1", ".cmd", ".bat"];
const SKIP_PARTS: &[&str] = &[
    "node_modules",
    ".venv",
    "third_party",
    "build",
    "dist",
    "release",
    ".git",
    "target",
];
const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];
const CMDLET_BINDING: &str = "[CmdletBinding()]";

fn is_script(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let lower = format!(".{}", ext.to_ascii_lowercase());
            SCRIPT_SUFFIXES.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn has_non_ascii(data: &[u8]) -> bool {
    data.iter().any(|&b| b > 0x7F)
}

fn has_bom(data: &[u8]) -> bool {
    data.starts_with(UTF8_BOM)
}

fn has_top_level_param(lines: &[&str]) -> bool {
    lines.iter().any(|line| line.starts_with("param("))
}

fn param_block_not_first(data: &[u8]) -> Option<String> {
    let stripped_bytes = data.strip_prefix(UTF8_BOM).unwrap_or(data);
    let text = String::from_utf8_lossy(stripped_bytes);
    let lines: Vec<&str> = text.lines().collect();

    if !has_top_level_param(&lines) {
        return None;
    }

    let mut in_block_comment = false;

    for (idx, line) in lines.iter().enumerate() {
        let stripped = line.trim();

        if in_block_comment {
            if stripped.contains("#>") {
                in_block_comment = false;
            }
            continue;
        }

        if stripped.is_empty() {
            continue;
        }

        if stripped.starts_with("<#") {
            in_block_comment = !stripped.contains("#>");
            continue;
        }

        if stripped.starts_with('#') {
            continue;
        }

        if stripped.starts_with(CMDLET_BINDING) {
            continue;
        }

        if line.starts_with("param(") {
            return None;
        }

        return Some(format!(
            "param block is not the first statement (code appeared at line {}) — PowerShell requires param before any executable statement",
            idx + 1
        ));
    }

    None
}

fn check_file(path: &Path) -> Vec<String> {
    let data = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) => return vec![format!("unreadable: {err}")],
    };

    let mut problems = Vec::new();

    if has_non_ascii(&data) && !has_bom(&data) {
        problems.push(
            "contains non-ASCII bytes without UTF-8 BOM — Windows PowerShell 5.1 parses BOM-less scripts using the system ANSI codepage"
                .to_string(),
        );
    }

    let is_ps1 = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("ps1"))
        .unwrap_or(false);
    if is_ps1 {
        if let Some(problem) = param_block_not_first(&data) {
            problems.push(problem);
        }
    }

    problems
}

fn walk_scripts(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if SKIP_PARTS.contains(&name) {
                    continue;
                }
            }
            walk_scripts(&path, out);
        } else if file_type.is_file() && is_script(&path) {
            out.push(path);
        }
    }
}

pub fn run(paths: &[PathBuf]) -> i32 {
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let targets: Vec<PathBuf> = if paths.is_empty() {
        let mut found = Vec::new();
        walk_scripts(&root, &mut found);
        found.sort();
        found
    } else {
        paths.to_vec()
    };

    let mut problems = Vec::new();
    let mut checked = 0usize;

    for path in &targets {
        if !path.is_file() {
            eprintln!("unreadable: {}", path.display());
            return 2;
        }
        checked += 1;
        let display_path = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .display()
            .to_string();
        for problem in check_file(path) {
            problems.push(format!("{display_path}: {problem}"));
        }
    }

    if !problems.is_empty() {
        eprintln!(
            "RED — {} Windows script issue(s) found:",
            problems.len()
        );
        for p in &problems {
            eprintln!("  - {p}");
        }
        return 1;
    }

    println!(
        "GREEN — {checked} Windows script(s): non-ASCII files have UTF-8 BOM and param blocks are first"
    );
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_bom_and_comment_before_param() {
        let script = "\u{feff}<#\nheader comment\n#>\n# line comment\n[CmdletBinding()]\nparam(\n  [string]$Name = \"测试\"\n)\nWrite-Host $Name\n";
        let bytes = script.as_bytes();
        assert!(has_non_ascii(bytes));
        assert!(has_bom(bytes));
        assert_eq!(param_block_not_first(bytes), None);
    }

    #[test]
    fn rejects_code_before_param() {
        let script = "\u{feff}[Console]::OutputEncoding = [Text.Encoding]::UTF8\n[CmdletBinding()]\nparam([string]$Foo)\n";
        assert!(param_block_not_first(script.as_bytes()).is_some());
    }

    #[test]
    fn accepts_ascii_without_bom() {
        let script = b"param([string]$Foo)\nWrite-Host $Foo\n";
        assert!(!has_non_ascii(script));
        assert_eq!(param_block_not_first(script), None);
    }
}
