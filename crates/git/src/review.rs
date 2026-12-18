use crate::parsers::{
    collect_name_status_files, parse_numstat, parse_status_v2_line, safe_repo_file,
    truncate_utf8_bytes,
};
use crate::types::{CommitContext, CreatePrResult, OkResult, ReviewFile, ReviewList, ReviewPr, ShipInfo};
use crate::{default_branch, run_git};
use plobi_core::HostResult;
use std::path::Path;
use std::process::Command;

pub fn file_diff_vs_head(repo_path: &str, file_path: &str) -> String {
    run_git(repo_path, &["diff", "HEAD", "--", file_path]).unwrap_or_default()
}

pub fn review_stage(repo_path: &str, file_path: Option<&str>) -> HostResult<OkResult> {
    match file_path.filter(|s| !s.is_empty()) {
        Some(file) => run_git(repo_path, &["add", "--", file])?,
        None => run_git(repo_path, &["add", "-A"])?,
    };
    Ok(OkResult { ok: true })
}

pub fn review_unstage(repo_path: &str, file_path: Option<&str>) -> HostResult<OkResult> {
    match file_path.filter(|s| !s.is_empty()) {
        Some(file) => run_git(repo_path, &["reset", "-q", "HEAD", "--", file])?,
        None => run_git(repo_path, &["reset", "-q", "HEAD"])?,
    };
    Ok(OkResult { ok: true })
}

pub fn review_commit(repo_path: &str, message: &str, push: bool) -> HostResult<OkResult> {
    let staged = run_git(repo_path, &["diff", "--cached", "--name-only"])?;
    if staged.trim().is_empty() {
        run_git(repo_path, &["add", "-A"])?;
    }
    run_git(repo_path, &["commit", "-m", message])?;
    if push {
        let _ = review_push(repo_path)?;
    }
    Ok(OkResult { ok: true })
}

pub fn review_push(repo_path: &str) -> HostResult<OkResult> {
    if run_git(repo_path, &["rev-parse", "--abbrev-ref", "@{u}"]).is_ok() {
        run_git(repo_path, &["push"])?;
    } else if let Ok(branch) = run_git(repo_path, &["branch", "--show-current"]) {
        let name = branch.trim();
        if !name.is_empty() {
            run_git(repo_path, &["push", "-u", "origin", name])?;
        }
    }
    Ok(OkResult { ok: true })
}

fn resolve_branch_base(repo_path: &str, base_ref: Option<&str>) -> Option<String> {
    let target = base_ref
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .or_else(|| default_branch(repo_path))?;
    run_git(repo_path, &["merge-base", &target, "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn review_list(repo_path: &str, scope: &str, base_ref: Option<&str>) -> ReviewList {
    match scope {
        "branch" => {
            let Some(base) = resolve_branch_base(repo_path, base_ref) else {
                return ReviewList { files: Vec::new(), base: None };
            };
            let stats = run_git(repo_path, &["diff", "--numstat", &base, "HEAD"])
                .map(|s| parse_numstat(&s))
                .unwrap_or_default();
            let names = run_git(repo_path, &["diff", "--name-status", &base, "HEAD"]).unwrap_or_default();
            ReviewList {
                files: collect_name_status_files(&names, &stats, true),
                base: Some(base),
            }
        }
        "lastTurn" => {
            let Some(base) = base_ref.filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string()) else {
                return ReviewList { files: Vec::new(), base: None };
            };
            let stats = run_git(repo_path, &["diff", "--numstat", &base])
                .map(|s| parse_numstat(&s))
                .unwrap_or_default();
            let names = run_git(repo_path, &["diff", "--name-status", &base]).unwrap_or_default();
            ReviewList {
                files: collect_name_status_files(&names, &stats, false),
                base: Some(base),
            }
        }
        _ => {
            let Ok(out) = run_git(repo_path, &["status", "--porcelain=v2"]) else {
                return ReviewList { files: Vec::new(), base: None };
            };
            let staged_stats = run_git(repo_path, &["diff", "--cached", "--numstat"])
                .map(|s| parse_numstat(&s))
                .unwrap_or_default();
            let unstaged_stats = run_git(repo_path, &["diff", "--numstat"])
                .map(|s| parse_numstat(&s))
                .unwrap_or_default();
            let mut files = Vec::new();
            for line in out.lines() {
                if let Some((path, is_staged, is_unstaged, _, _, letter)) = parse_status_v2_line(line) {
                    if is_staged {
                        let (added, removed) = staged_stats.get(&path).copied().unwrap_or((0, 0));
                        files.push(ReviewFile {
                            path: path.clone(),
                            added,
                            removed,
                            status: letter.clone(),
                            staged: true,
                        });
                    }
                    if is_unstaged || (!is_staged && !is_unstaged) {
                        let (added, removed) = unstaged_stats.get(&path).copied().unwrap_or((0, 0));
                        files.push(ReviewFile {
                            path,
                            added,
                            removed,
                            status: letter,
                            staged: false,
                        });
                    }
                }
            }
            ReviewList { files, base: None }
        }
    }
}

pub fn review_diff(
    repo_path: &str,
    file_path: &str,
    scope: &str,
    base_ref: Option<&str>,
    staged: bool,
) -> String {
    match scope {
        "branch" => {
            let Some(base) = resolve_branch_base(repo_path, base_ref) else {
                return String::new();
            };
            run_git(repo_path, &["diff", &base, "HEAD", "--", file_path]).unwrap_or_default()
        }
        "lastTurn" => {
            let Some(base) = base_ref.filter(|s| !s.trim().is_empty()) else {
                return String::new();
            };
            run_git(repo_path, &["diff", base.trim(), "--", file_path]).unwrap_or_default()
        }
        _ => {
            if staged {
                run_git(repo_path, &["diff", "--cached", "--", file_path]).unwrap_or_default()
            } else {
                let d = run_git(repo_path, &["diff", "--", file_path]).unwrap_or_default();
                if !d.is_empty() {
                    return d;
                }
                let Some(target) = safe_repo_file(repo_path, file_path) else {
                    return String::new();
                };
                if target.is_file() {
                    std::fs::read_to_string(&target)
                        .map(|content| {
                            format!(
                                "--- /dev/null\n+++ b/{file_path}\n{}",
                                content.lines().map(|l| format!("+{l}\n")).collect::<String>()
                            )
                        })
                        .unwrap_or_default()
                } else {
                    String::new()
                }
            }
        }
    }
}

pub fn review_revert(repo_path: &str, file_path: Option<&str>) -> HostResult<OkResult> {
    match file_path.filter(|s| !s.is_empty()) {
        Some(file) => {
            let status = run_git(repo_path, &["status", "--porcelain", "--", file]).unwrap_or_default();
            if status.starts_with("??") {
                run_git(repo_path, &["clean", "-fd", "--", file])?;
            } else {
                let _ = run_git(repo_path, &["reset", "-q", "HEAD", "--", file]);
                run_git(repo_path, &["checkout", "--", file])?;
            }
        }
        None => {
            let _ = run_git(repo_path, &["reset", "-q", "HEAD"]);
            run_git(repo_path, &["checkout", "--", "."])?;
            let _ = run_git(repo_path, &["clean", "-fd"]);
        }
    }
    Ok(OkResult { ok: true })
}

pub fn review_commit_context(repo_path: &str) -> CommitContext {
    let staged = run_git(repo_path, &["diff", "--cached"]).unwrap_or_default();
    let diff = if !staged.trim().is_empty() {
        staged
    } else {
        run_git(repo_path, &["diff", "HEAD"]).unwrap_or_default()
    };
    let capped_diff = if diff.len() > 24_000 {
        format!("{}\n…(truncated)", truncate_utf8_bytes(&diff, 24_000))
    } else {
        diff
    };
    let recent = run_git(repo_path, &["log", "-n", "10", "--pretty=format:%s"]).unwrap_or_default();
    CommitContext {
        diff: capped_diff,
        recent,
    }
}

pub fn review_ship_info(repo_path: &str) -> ShipInfo {
    let cwd = Path::new(repo_path);
    if !cwd.exists() {
        return ShipInfo { gh_ready: false, pr: None };
    }
    let gh_ok = Command::new("gh")
        .args(["auth", "status"])
        .current_dir(cwd)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !gh_ok {
        return ShipInfo { gh_ready: false, pr: None };
    }
    let pr = Command::new("gh")
        .args(["pr", "view", "--json", "url,state,number"])
        .current_dir(cwd)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| serde_json::from_slice::<serde_json::Value>(&o.stdout).ok())
        .and_then(|v| {
            Some(ReviewPr {
                url: v.get("url")?.as_str()?.to_string(),
                state: v.get("state")?.as_str()?.to_string(),
                number: v.get("number")?.as_u64()?,
            })
        });
    ShipInfo { gh_ready: true, pr }
}

pub fn review_create_pr(repo_path: &str) -> HostResult<CreatePrResult> {
    let cwd = Path::new(repo_path);
    if !cwd.exists() {
        return Err("Repository path does not exist".into());
    }
    let output = Command::new("gh")
        .args(["pr", "create", "--fill"])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("Failed to run gh pr create: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("gh pr create exited with status {}", output.status)
        } else {
            stderr
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let url = stdout
        .lines()
        .rev()
        .find(|l| l.starts_with("http://") || l.starts_with("https://"))
        .unwrap_or(&stdout)
        .to_string();
    Ok(CreatePrResult { url })
}
