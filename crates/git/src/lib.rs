mod parsers;
mod review;
mod types;

pub use parsers::{parse_worktrees, sanitize_branch};
pub use review::{
    file_diff_vs_head, review_commit, review_commit_context, review_create_pr, review_diff,
    review_list, review_push, review_revert, review_ship_info, review_stage, review_unstage,
};
pub use types::*;

use parsers::{parse_numstat, parse_status_v2_line};
use plobi_core::HostResult;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;

const REPO_STATUS_FILE_CAP: usize = 200;
const SKIP_SCAN_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    "Library",
];

pub(crate) fn run_git(repo_path: &str, args: &[&str]) -> HostResult<String> {
    let cwd = Path::new(repo_path);
    if !cwd.exists() {
        return Err("Repository path does not exist".into());
    }
    let output = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git exited with status {}", output.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub(crate) fn default_branch(repo_path: &str) -> Option<String> {
    if let Ok(remote) = run_git(
        repo_path,
        &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    ) {
        let name = remote.trim().strip_prefix("origin/").unwrap_or(remote.trim());
        if !name.is_empty() {
            return Some(name.to_string());
        }
    }
    for trunk in ["main", "master"] {
        let ref_name = format!("refs/heads/{trunk}");
        if run_git(repo_path, &["show-ref", "--verify", &ref_name]).is_ok() {
            return Some(trunk.to_string());
        }
    }
    None
}

pub fn list_worktrees(repo_path: &str) -> Vec<WorktreeEntry> {
    run_git(repo_path, &["worktree", "list", "--porcelain"])
        .map(|out| parse_worktrees(&out))
        .unwrap_or_default()
}

pub fn list_branches(repo_path: &str) -> Vec<BranchEntry> {
    let Ok(out) = run_git(
        repo_path,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "--sort=-committerdate",
            "refs/heads",
        ],
    ) else {
        return Vec::new();
    };
    let trees = list_worktrees(repo_path);
    let mut by_branch = HashMap::new();
    for tree in trees {
        if let Some(branch) = tree.branch {
            by_branch.insert(branch, tree.path);
        }
    }
    let trunk = default_branch(repo_path);
    out.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|name| BranchEntry {
            checked_out: by_branch.contains_key(name),
            is_default: trunk.as_deref() == Some(name),
            worktree_path: by_branch.get(name).cloned(),
            name: name.to_string(),
        })
        .collect()
}

pub fn switch_branch(repo_path: &str, branch: &str) -> HostResult<BranchSwitchResult> {
    let target = sanitize_branch(branch);
    if target.is_empty() {
        return Err("Branch name is required.".into());
    }
    run_git(repo_path, &["switch", &target])?;
    Ok(BranchSwitchResult { branch: target })
}

pub fn rev_parse(repo_path: &str, reference: Option<&str>) -> Option<String> {
    let target = reference.filter(|s| !s.trim().is_empty()).unwrap_or("HEAD");
    run_git(repo_path, &["rev-parse", target])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn repo_status(repo_path: &str) -> Option<RepoStatus> {
    let out = run_git(repo_path, &["status", "--porcelain=v2", "--branch"]).ok()?;
    let mut branch: Option<String> = None;
    let mut detached = false;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut staged = 0usize;
    let mut unstaged = 0usize;
    let mut untracked = 0usize;
    let mut conflicted = 0usize;
    let mut files = Vec::new();

    for line in out.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            let head = rest.trim();
            if head == "(detached)" {
                detached = true;
            } else {
                branch = Some(head.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if let Some((path, is_staged, is_unstaged, is_untracked, is_conflicted, _)) =
            parse_status_v2_line(line)
        {
            if is_staged {
                staged += 1;
            }
            if is_unstaged {
                unstaged += 1;
            }
            if is_untracked {
                untracked += 1;
            }
            if is_conflicted {
                conflicted += 1;
            }
            if files.len() < REPO_STATUS_FILE_CAP {
                files.push(RepoStatusFile {
                    path,
                    staged: is_staged,
                    unstaged: is_unstaged,
                    untracked: is_untracked,
                    conflicted: is_conflicted,
                });
            }
        }
    }

    let changed = files.len();
    let numstat = run_git(repo_path, &["diff", "--numstat", "HEAD"])
        .map(|s| parse_numstat(&s))
        .unwrap_or_default();
    let (mut added, mut removed) = (0u64, 0u64);
    for (a, r) in numstat.values() {
        added += a;
        removed += r;
    }

    Some(RepoStatus {
        branch,
        default_branch: default_branch(repo_path),
        detached,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
        conflicted,
        changed,
        added,
        removed,
        files,
    })
}

fn scan_dir_for_repos(dir: &Path, depth: usize, max_depth: usize, out: &mut Vec<ScannedRepo>) {
    if depth > max_depth || !dir.is_dir() {
        return;
    }
    if dir.join(".git").exists() {
        let root = dir.to_string_lossy().to_string();
        let label = dir
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| root.clone());
        out.push(ScannedRepo { root, label });
        return;
    }
    if depth == max_depth {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || SKIP_SCAN_DIRS.contains(&name_str.as_ref()) {
            continue;
        }
        scan_dir_for_repos(&path, depth + 1, max_depth, out);
    }
}

pub fn scan_repos(roots: &[String], max_depth: usize) -> Vec<ScannedRepo> {
    let capped_depth = max_depth.clamp(1, 5);
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    for root in roots {
        let mut found = Vec::new();
        scan_dir_for_repos(Path::new(root), 0, capped_depth, &mut found);
        for repo in found {
            if seen.insert(repo.root.clone()) {
                results.push(repo);
            }
        }
    }
    results.sort_by_key(|a| a.label.to_lowercase());
    results
}

pub fn worktree_add(
    repo_path: &str,
    name: Option<&str>,
    branch: Option<&str>,
    base: Option<&str>,
    existing_branch: Option<&str>,
) -> HostResult<WorktreeAddResult> {
    let repo_root = run_git(repo_path, &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_string();
    let worktrees_dir = Path::new(&repo_root).join(".worktrees");
    std::fs::create_dir_all(&worktrees_dir)
        .map_err(|e| format!("Failed to create .worktrees dir: {e}"))?;

    if let Some(existing) = existing_branch.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_dir = sanitize_branch(existing).replace('/', "-");
        if safe_dir.is_empty() {
            return Err("Invalid branch name.".into());
        }
        let target_str = worktrees_dir.join(&safe_dir).to_string_lossy().to_string();
        run_git(&repo_root, &["worktree", "add", &target_str, existing])?;
        return Ok(WorktreeAddResult {
            path: target_str,
            branch: existing.to_string(),
            repo_root,
        });
    }

    let raw_branch = branch
        .filter(|s| !s.trim().is_empty())
        .or_else(|| name.filter(|s| !s.trim().is_empty()))
        .unwrap_or("task");
    let clean = sanitize_branch(raw_branch);
    let final_branch = if clean.is_empty() { "plobi/task".to_string() } else { clean };
    let safe_dir = final_branch.replace('/', "-");
    let target_str = worktrees_dir.join(&safe_dir).to_string_lossy().to_string();
    let base_ref = base.filter(|s| !s.trim().is_empty()).unwrap_or("HEAD");
    run_git(
        &repo_root,
        &["worktree", "add", "-b", &final_branch, &target_str, base_ref],
    )?;
    Ok(WorktreeAddResult {
        path: target_str,
        branch: final_branch,
        repo_root,
    })
}

pub fn worktree_remove(
    repo_path: &str,
    worktree_path: &str,
    force: bool,
) -> HostResult<WorktreeRemoveResult> {
    if worktree_path.trim().is_empty() {
        return Err("Worktree path is required.".into());
    }
    if force {
        run_git(repo_path, &["worktree", "remove", "--force", worktree_path])?;
    } else {
        run_git(repo_path, &["worktree", "remove", worktree_path])?;
    }
    Ok(WorktreeRemoveResult {
        removed: worktree_path.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::{safe_repo_file, truncate_utf8_bytes};

    #[test]
    fn sanitizes_branch_names() {
        assert_eq!(sanitize_branch("  feat/my  branch!! "), "feat/my-branch");
        assert_eq!(sanitize_branch("..//fix---bug//.."), "fix-bug");
        assert_eq!(sanitize_branch("   "), "");
    }

    #[test]
    fn parses_porcelain_worktrees() {
        let sample = "\
worktree /repo/main
HEAD abcdef
branch refs/heads/main

worktree /repo/.worktrees/task-1
HEAD 123456
branch refs/heads/plobi/task-1
locked

worktree /repo/.worktrees/det
HEAD 789012
detached
";
        let list = parse_worktrees(sample);
        assert_eq!(list.len(), 3);
        assert!(list[0].is_main);
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert!(!list[1].is_main);
        assert!(list[1].locked);
        assert_eq!(list[1].branch.as_deref(), Some("plobi/task-1"));
        assert!(list[2].detached);
        assert_eq!(list[2].branch, None);
    }

    #[test]
    fn parses_status_v2_and_numstat() {
        let tracked = parse_status_v2_line("1 M. N... 100644 100644 100644 abc def src/app.ts");
        assert_eq!(
            tracked,
            Some(("src/app.ts".to_string(), true, false, false, false, "M".to_string()))
        );
        let untracked = parse_status_v2_line("? new.txt");
        assert_eq!(
            untracked,
            Some(("new.txt".to_string(), false, false, true, false, "?".to_string()))
        );
        let stats = parse_numstat("12\t4\tsrc/app.ts\n-\t-\tbin.png\n");
        assert_eq!(stats.get("src/app.ts"), Some(&(12, 4)));
        assert_eq!(stats.get("bin.png"), Some(&(0, 0)));
    }

    #[test]
    fn truncates_utf8_on_char_boundary_and_blocks_traversal() {
        let cjk = "你好世界"; // 12 bytes, 3 bytes per char
        assert_eq!(truncate_utf8_bytes(cjk, 5), "你");
        assert_eq!(truncate_utf8_bytes(cjk, 6), "你好");
        assert_eq!(truncate_utf8_bytes(cjk, 20), "你好世界");

        let tmp = std::env::temp_dir().join(format!("plobi-git-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("ok.txt"), "safe").unwrap();

        let root_str = tmp.to_string_lossy().to_string();
        assert!(safe_repo_file(&root_str, "ok.txt").is_some());
        assert!(safe_repo_file(&root_str, "../etc/passwd").is_none());
        assert!(safe_repo_file(&root_str, "/etc/passwd").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
