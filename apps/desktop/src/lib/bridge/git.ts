import type {
  PlobiGitBranch,
  PlobiGitWorktree,
  PlobiRepoStatus,
  PlobiReviewList,
  PlobiReviewScope,
  PlobiReviewShipInfo
} from '../../global'

import { tauriInvoke } from './runtime'

export function createGitBridge() {
  return {
    git: {
      worktreeList: (repoPath: string) =>
        tauriInvoke<PlobiGitWorktree[]>('plobi_git_worktree_list', { repoPath }),
      worktreeAdd: (
        repoPath: string,
        options?: { base?: string; branch?: string; existingBranch?: string; name?: string }
      ) =>
        tauriInvoke<{ branch: string; path: string; repoRoot: string }>('plobi_git_worktree_add', {
          base: options?.base ?? null,
          branch: options?.branch ?? null,
          existingBranch: options?.existingBranch ?? null,
          name: options?.name ?? null,
          repoPath
        }),
      worktreeRemove: (repoPath: string, worktreePath: string, options?: { force?: boolean }) =>
        tauriInvoke<{ removed: string }>('plobi_git_worktree_remove', {
          force: options?.force ?? false,
          repoPath,
          worktreePath
        }),
      branchList: (repoPath: string) =>
        tauriInvoke<PlobiGitBranch[]>('plobi_git_branch_list', { repoPath }),
      branchSwitch: (repoPath: string, branch: string) =>
        tauriInvoke<{ branch: string }>('plobi_git_branch_switch', { branch, repoPath }),
      repoStatus: (repoPath: string) =>
        tauriInvoke<PlobiRepoStatus | null>('plobi_git_repo_status', { repoPath }),
      fileDiff: (repoPath: string, filePath: string) =>
        tauriInvoke<string>('plobi_git_file_diff', { filePath, repoPath }),
      scanRepos: (roots: string[], options?: { maxDepth?: number }) =>
        tauriInvoke<Array<{ label: string; root: string }>>('plobi_git_scan_repos', {
          maxDepth: options?.maxDepth ?? null,
          roots
        }),
      review: {
        list: (repoPath: string, scope: PlobiReviewScope, baseRef?: null | string) =>
          tauriInvoke<PlobiReviewList>('plobi_git_review_list', {
            baseRef: baseRef ?? null,
            repoPath,
            scope
          }),
        diff: (
          repoPath: string,
          filePath: string,
          scope: PlobiReviewScope,
          baseRef?: null | string,
          staged?: boolean
        ) =>
          tauriInvoke<string>('plobi_git_review_diff', {
            baseRef: baseRef ?? null,
            filePath,
            repoPath,
            scope,
            staged: staged ?? false
          }),
        stage: (repoPath: string, filePath?: null | string) =>
          tauriInvoke<{ ok: boolean }>('plobi_git_review_stage', { filePath: filePath ?? null, repoPath }),
        unstage: (repoPath: string, filePath?: null | string) =>
          tauriInvoke<{ ok: boolean }>('plobi_git_review_unstage', { filePath: filePath ?? null, repoPath }),
        revert: (repoPath: string, filePath?: null | string) =>
          tauriInvoke<{ ok: boolean }>('plobi_git_review_revert', { filePath: filePath ?? null, repoPath }),
        revParse: (repoPath: string, ref?: null | string) =>
          tauriInvoke<null | string>('plobi_git_review_rev_parse', { reference: ref ?? null, repoPath }),
        commit: (repoPath: string, message: string, push: boolean) =>
          tauriInvoke<{ ok: boolean }>('plobi_git_review_commit', { message, push: push ?? false, repoPath }),
        commitContext: (repoPath: string) =>
          tauriInvoke<{ diff: string; recent: string }>('plobi_git_review_commit_context', { repoPath }),
        push: (repoPath: string) =>
          tauriInvoke<{ ok: boolean }>('plobi_git_review_push', { repoPath }),
        shipInfo: (repoPath: string) =>
          tauriInvoke<PlobiReviewShipInfo>('plobi_git_review_ship_info', { repoPath }),
        createPr: (repoPath: string) =>
          tauriInvoke<{ url: string }>('plobi_git_review_create_pr', { repoPath })
      }
    }
  }
}
