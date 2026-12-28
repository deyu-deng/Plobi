use plobi_core::HostResult;
use plobi_git::{
    BranchEntry, BranchSwitchResult, CommitContext, CreatePrResult, OkResult, RepoStatus,
    ReviewList, ScannedRepo, ShipInfo, WorktreeAddResult, WorktreeEntry, WorktreeRemoveResult,
};

#[tauri::command]
pub fn plobi_git_worktree_list(repo_path: String) -> Vec<WorktreeEntry> {
    plobi_git::list_worktrees(&repo_path)
}

#[tauri::command]
pub fn plobi_git_worktree_add(
    repo_path: String,
    name: Option<String>,
    branch: Option<String>,
    base: Option<String>,
    existing_branch: Option<String>,
) -> HostResult<WorktreeAddResult> {
    plobi_git::worktree_add(
        &repo_path,
        name.as_deref(),
        branch.as_deref(),
        base.as_deref(),
        existing_branch.as_deref(),
    )
}

#[tauri::command]
pub fn plobi_git_worktree_remove(
    repo_path: String,
    worktree_path: String,
    force: Option<bool>,
) -> HostResult<WorktreeRemoveResult> {
    plobi_git::worktree_remove(&repo_path, &worktree_path, force.unwrap_or(false))
}

#[tauri::command]
pub fn plobi_git_branch_list(repo_path: String) -> Vec<BranchEntry> {
    plobi_git::list_branches(&repo_path)
}

#[tauri::command]
pub fn plobi_git_branch_switch(
    repo_path: String,
    branch: String,
) -> HostResult<BranchSwitchResult> {
    plobi_git::switch_branch(&repo_path, &branch)
}

#[tauri::command]
pub fn plobi_git_repo_status(repo_path: String) -> Option<RepoStatus> {
    plobi_git::repo_status(&repo_path)
}

#[tauri::command]
pub fn plobi_git_scan_repos(roots: Vec<String>, max_depth: Option<usize>) -> Vec<ScannedRepo> {
    plobi_git::scan_repos(&roots, max_depth.unwrap_or(3))
}

#[tauri::command]
pub fn plobi_git_file_diff(repo_path: String, file_path: String) -> String {
    plobi_git::file_diff_vs_head(&repo_path, &file_path)
}

#[tauri::command]
pub fn plobi_git_review_list(
    repo_path: String,
    scope: String,
    base_ref: Option<String>,
) -> ReviewList {
    plobi_git::review_list(&repo_path, &scope, base_ref.as_deref())
}

#[tauri::command]
pub fn plobi_git_review_diff(
    repo_path: String,
    file_path: String,
    scope: String,
    base_ref: Option<String>,
    staged: Option<bool>,
) -> String {
    plobi_git::review_diff(
        &repo_path,
        &file_path,
        &scope,
        base_ref.as_deref(),
        staged.unwrap_or(false),
    )
}

#[tauri::command]
pub fn plobi_git_review_stage(
    repo_path: String,
    file_path: Option<String>,
) -> HostResult<OkResult> {
    plobi_git::review_stage(&repo_path, file_path.as_deref())
}

#[tauri::command]
pub fn plobi_git_review_unstage(
    repo_path: String,
    file_path: Option<String>,
) -> HostResult<OkResult> {
    plobi_git::review_unstage(&repo_path, file_path.as_deref())
}

#[tauri::command]
pub fn plobi_git_review_revert(
    repo_path: String,
    file_path: Option<String>,
) -> HostResult<OkResult> {
    plobi_git::review_revert(&repo_path, file_path.as_deref())
}

#[tauri::command]
pub fn plobi_git_review_rev_parse(repo_path: String, reference: Option<String>) -> Option<String> {
    plobi_git::rev_parse(&repo_path, reference.as_deref())
}

#[tauri::command]
pub fn plobi_git_review_commit(
    repo_path: String,
    message: String,
    push: Option<bool>,
) -> HostResult<OkResult> {
    plobi_git::review_commit(&repo_path, &message, push.unwrap_or(false))
}

#[tauri::command]
pub fn plobi_git_review_commit_context(repo_path: String) -> CommitContext {
    plobi_git::review_commit_context(&repo_path)
}

#[tauri::command]
pub fn plobi_git_review_push(repo_path: String) -> HostResult<OkResult> {
    plobi_git::review_push(&repo_path)
}

#[tauri::command]
pub fn plobi_git_review_ship_info(repo_path: String) -> ShipInfo {
    plobi_git::review_ship_info(&repo_path)
}

#[tauri::command]
pub fn plobi_git_review_create_pr(repo_path: String) -> HostResult<CreatePrResult> {
    plobi_git::review_create_pr(&repo_path)
}
