use crate::types::{ReviewFile, WorktreeEntry};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// Sanitizes a branch name to git-ref-safe characters (mirrors `git-worktree-ops.ts`).
pub fn sanitize_branch(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut last_dash = false;
    let mut last_slash = false;
    let mut last_dot = false;
    for ch in name.chars() {
        let mapped = if ch.is_whitespace() { '-' } else { ch };
        if !(mapped.is_ascii_alphanumeric() || matches!(mapped, '_' | '.' | '/' | '-')) {
            continue;
        }
        if (mapped == '-' && last_dash)
            || (mapped == '/' && last_slash)
            || (mapped == '.' && last_dot)
        {
            continue;
        }
        last_dash = mapped == '-';
        last_slash = mapped == '/';
        last_dot = mapped == '.';
        out.push(mapped);
    }
    out.trim_matches(|c| matches!(c, '-' | '.' | '/')).to_string()
}

/// Safely truncates `s` to at most `max_bytes` on a valid UTF-8 character boundary.
pub(crate) fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Resolves `rel_path` inside `repo_path`, rejecting absolute paths and `..` traversal.
pub(crate) fn safe_repo_file(repo_path: &str, rel_path: &str) -> Option<PathBuf> {
    let rel = Path::new(rel_path);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return None;
    }
    let root = Path::new(repo_path).canonicalize().ok()?;
    let joined = root.join(rel);
    let canon = joined.canonicalize().ok()?;
    if canon.starts_with(&root) {
        Some(canon)
    } else {
        None
    }
}

/// Parses `git worktree list --porcelain` output.
pub fn parse_worktrees(stdout: &str) -> Vec<WorktreeEntry> {
    let mut trees = Vec::new();
    let mut cur: Option<WorktreeEntry> = None;

    for raw in stdout.lines() {
        let line = raw.trim_end();
        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(prev) = cur.take() {
                trees.push(prev);
            }
            cur = Some(WorktreeEntry {
                path: path.trim().to_string(),
                branch: None,
                is_main: trees.is_empty(),
                detached: false,
                locked: false,
            });
        } else if let Some(entry) = cur.as_mut() {
            if let Some(b) = line.strip_prefix("branch ") {
                entry.branch = Some(
                    b.trim()
                        .strip_prefix("refs/heads/")
                        .unwrap_or(b.trim())
                        .to_string(),
                );
            } else if line == "detached" {
                entry.detached = true;
            } else if line.starts_with("locked") {
                entry.locked = true;
            }
        }
    }
    if let Some(last) = cur {
        trees.push(last);
    }
    trees
}

pub(crate) fn parse_numstat(output: &str) -> HashMap<String, (u64, u64)> {
    let mut map = HashMap::new();
    for line in output.lines() {
        let mut parts = line.splitn(3, '\t');
        let Some(a_str) = parts.next() else { continue };
        let Some(r_str) = parts.next() else { continue };
        let Some(path) = parts.next() else { continue };
        let added = a_str.parse::<u64>().unwrap_or(0);
        let removed = r_str.parse::<u64>().unwrap_or(0);
        let clean_path = path.trim().to_string();
        if !clean_path.is_empty() {
            map.insert(clean_path, (added, removed));
        }
    }
    map
}

pub(crate) fn parse_status_v2_line(line: &str) -> Option<(String, bool, bool, bool, bool, String)> {
    if let Some(rest) = line.strip_prefix("1 ") {
        let mut cols = rest.splitn(8, ' ');
        let xy = cols.next()?;
        for _ in 0..6 {
            cols.next()?;
        }
        let path = cols.next()?.trim().to_string();
        let x = xy.chars().next().unwrap_or('.');
        let y = xy.chars().nth(1).unwrap_or('.');
        let letter = if x != '.' { x } else { y };
        Some((path, x != '.', y != '.', false, false, letter.to_string()))
    } else if let Some(rest) = line.strip_prefix("2 ") {
        let mut cols = rest.splitn(9, ' ');
        let xy = cols.next()?;
        for _ in 0..7 {
            cols.next()?;
        }
        let paths = cols.next()?;
        let path = paths.split('\t').next().unwrap_or(paths).trim().to_string();
        let x = xy.chars().next().unwrap_or('.');
        let y = xy.chars().nth(1).unwrap_or('.');
        let letter = if x != '.' { x } else { y };
        Some((path, x != '.', y != '.', false, false, letter.to_string()))
    } else if let Some(rest) = line.strip_prefix("u ") {
        let mut cols = rest.splitn(10, ' ');
        for _ in 0..9 {
            cols.next()?;
        }
        let path = cols.next()?.trim().to_string();
        Some((path, false, true, false, true, "U".to_string()))
    } else {
        line.strip_prefix("? ")
            .map(|rest| (rest.trim().to_string(), false, false, true, false, "?".to_string()))
    }
}

pub(crate) fn collect_name_status_files(
    names: &str,
    stats: &HashMap<String, (u64, u64)>,
    staged: bool,
) -> Vec<ReviewFile> {
    names
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let status = parts.next()?.trim().chars().next().unwrap_or('M').to_string();
            let path = parts.next()?.trim().to_string();
            let (added, removed) = stats.get(&path).copied().unwrap_or((0, 0));
            Some(ReviewFile {
                path,
                added,
                removed,
                status,
                staged,
            })
        })
        .collect()
}
