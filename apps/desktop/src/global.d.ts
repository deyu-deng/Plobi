import type {
  PetOverlayBounds,
  PetOverlayControl,
  PetOverlayOpenRequest,
  PetOverlayStatePayload
} from './store/pet-overlay'

export {}

declare global {
  interface Window {
    plobiDesktop: {
      // Resolve a backend connection. Omit `profile` (or pass the primary) for
      // the window's backend; pass a named profile to lazily spawn/reuse that
      // profile's backend from the pool.
      getConnection: (profile?: string | null) => Promise<PlobiConnection>
      // Reconnect-after-wake recovery: liveness-probe the cached PRIMARY backend
      // and drop it if a remote one has gone unreachable, so the next
      // getConnection() rebuilds a reachable descriptor instead of the renderer
      // re-dialing a dead remote forever. No-op for local backends (they
      // self-heal via the child 'exit' handler). `rebuilt` is true when a stale
      // remote cache was dropped.
      revalidateConnection: () => Promise<{ ok: boolean; rebuilt: boolean }>
      // Keepalive: mark a pool profile backend as recently used so the idle
      // reaper spares it while its chat is active.
      touchBackend: (profile?: string | null) => Promise<{ ok: boolean }>
      getGatewayWsUrl: (profile?: null | string) => Promise<string>
      // Restart the bundled magpie sidecar so it re-reads plugins and sign-ins.
      // Used after importing this machine's existing configuration: magpie only
      // reads them at boot, so without this the import looks like it did nothing.
      restartMagpie: () => Promise<{ port: null | number; reason: null | string; started: boolean }>
      // Sidecar-only update: upstream ships the adapter layer far more often
      // than Plobi ships an installer, so the sidecar may run a downloaded,
      // verified build without a new Plobi release. `check` asks upstream for
      // the latest tag only; `apply` downloads (~74MB), verifies the sha256,
      // swaps the pointer and restarts the sidecar. Neither ever fires by
      // itself — both are user-initiated from the gateway menu in the
      // statusbar, next to the sidecar ledger.
      checkMagpieUpdate: () => Promise<{
        ok: boolean
        running: null | string
        latest: null | string
        bytes: number
        updateAvailable: boolean
        reason: null | string
      }>
      applyMagpieUpdate: () => Promise<{
        ok: boolean
        version: null | string
        started: boolean
        port: null | number
        reason: null | string
      }>
      // What the running apply is doing right now. `apply` can hold the IPC for
      // minutes on a slow link, so progress is pushed instead of awaited; the
      // returned unsubscribe mirrors `updates.onProgress`.
      onMagpieUpdateProgress: (callback: (progress: MagpieUpdateProgress) => void) => () => void
      // Open (or focus) a standalone OS window for a single chat session so
      // the user can work with multiple chats side by side. Returns ok:false
      // with an error code when the sessionId is empty/invalid. `watch` opens
      // a spectator window (lazy resume — no agent build) for live-streaming
      // a running subagent's session.
      openSessionWindow: (sessionId: string, opts?: { watch?: boolean }) => Promise<{ ok: boolean; error?: string }>
      // Open (or focus) a compact secondary window on the new-session draft.
      openNewSessionWindow: () => Promise<{ ok: boolean; error?: string }>
      // The pop-out pet overlay: a transparent always-on-top window hosting only
      // the mascot. The main renderer drives it (open/close/drag + state push);
      // the overlay sends control messages back (pop-in, composer submit).
      petOverlay: {
        open: (request: PetOverlayOpenRequest) => Promise<{ ok: boolean; bounds?: PetOverlayBounds }>
        close: () => Promise<{ ok: boolean }>
        setBounds: (bounds: PetOverlayBounds) => void
        setIgnoreMouse: (ignore: boolean) => void
        setFocusable: (focusable: boolean) => void
        pushState: (payload: PetOverlayStatePayload) => void
        control: (payload: PetOverlayControl) => void
        onState: (callback: (payload: PetOverlayStatePayload) => void) => () => void
        onControl: (callback: (payload: PetOverlayControl) => void) => () => void
      }
      getBootProgress: () => Promise<DesktopBootProgress>
      getConnectionConfig: (profile?: null | string) => Promise<DesktopConnectionConfig>
      saveConnectionConfig: (payload: DesktopConnectionConfigInput) => Promise<DesktopConnectionConfig>
      applyConnectionConfig: (payload: DesktopConnectionConfigInput) => Promise<DesktopConnectionConfig>
      testConnectionConfig: (payload: DesktopConnectionConfigInput) => Promise<DesktopConnectionTestResult>
      probeConnectionConfig: (remoteUrl: string) => Promise<DesktopConnectionProbeResult>
      oauthLoginConnectionConfig: (remoteUrl: string) => Promise<DesktopOauthLoginResult>
      oauthLogoutConnectionConfig: (remoteUrl?: string) => Promise<DesktopOauthLogoutResult>
      // Plobi Cloud: one portal login powers discovery + silent per-agent
      // sign-in (cloud-auto-discovery Phase 3).
      cloud: {
        status: () => Promise<DesktopCloudStatus>
        login: () => Promise<DesktopCloudStatus & { ok: boolean }>
        logout: () => Promise<DesktopCloudStatus & { ok: boolean }>
        discover: (org?: string) => Promise<DesktopCloudDiscoverResult>
        agentSignIn: (dashboardUrl: string) => Promise<DesktopCloudAgentSignInResult>
      }
      profile: {
        get: () => Promise<DesktopActiveProfile>
        // Persists the desktop's profile choice and relaunches the local
        // backend under the new PLOBI_HOME (reloads the window). Pass null to
        // clear the preference.
        set: (name: string | null) => Promise<DesktopActiveProfile>
      }
      api: <T>(request: PlobiApiRequest) => Promise<T>
      notify: (payload: PlobiNotification) => Promise<boolean>
      requestMicrophoneAccess: () => Promise<boolean>
      readFileDataUrl: (filePath: string) => Promise<string>
      readFileBytes: (filePath: string) => Promise<ArrayBuffer>
      readFileText: (filePath: string) => Promise<PlobiReadFileTextResult>
      selectPaths: (options?: PlobiSelectPathsOptions) => Promise<string[]>
      writeClipboard: (text: string) => Promise<boolean>
      writeFileBuffer: (filePath: string, data: ArrayBuffer | Uint8Array) => Promise<{ path: string }>
      writeFileBufferAtomic?: (filePath: string, data: ArrayBuffer | Uint8Array) => Promise<{ path: string }>
      genofficePreloadUrl: (kind: 'slides' | 'sheets' | 'word') => Promise<string>
      genofficeRequestClose?: (kind: 'slides' | 'sheets' | 'word', webContentsId: number) => Promise<boolean>
      genofficeQueryDirty?: (kind: 'slides' | 'sheets' | 'word', webContentsId: number) => Promise<boolean | null>
      saveImageFromUrl: (url: string) => Promise<boolean>
      saveImageBuffer: (data: ArrayBuffer | Uint8Array, ext: string) => Promise<string>
      saveClipboardImage: () => Promise<string>
      getPathForFile: (file: File) => string
      normalizePreviewTarget: (target: string, baseDir?: string) => Promise<PlobiPreviewTarget | null>
      watchPreviewFile: (url: string) => Promise<PlobiPreviewWatch>
      stopPreviewFileWatch: (id: string) => Promise<boolean>
      setTitleBarTheme?: (payload: PlobiTitleBarTheme) => void
      setNativeTheme?: (mode: 'dark' | 'light' | 'system') => void
      setTranslucency?: (payload: { intensity: number }) => void
      setPreviewShortcutActive?: (active: boolean) => void
      openExternal: (url: string) => Promise<void>
      openPreviewInBrowser?: (url: string) => Promise<void>
      fetchLinkTitle: (url: string) => Promise<string>
      sanitizeWorkspaceCwd: (cwd?: null | string) => Promise<{ cwd: string; sanitized: boolean }>
      settings: {
        getDefaultProjectDir: () => Promise<{ defaultLabel: string; dir: null | string; resolvedCwd: string }>
        pickDefaultProjectDir: () => Promise<{ canceled: boolean; dir: null | string }>
        setDefaultProjectDir: (dir: null | string) => Promise<{ dir: null | string }>
      }
      zoom?: {
        get: () => Promise<{ level: number; percent: number }>
        setPercent: (percent: number) => void
        onChanged: (callback: (payload: { level: number; percent: number }) => void) => () => void
      }
      revealLogs: () => Promise<{ ok: boolean; path: string; error?: string }>
      getRecentLogs: () => Promise<{ path: string; lines: string[] }>
      readDir: (path: string) => Promise<PlobiReadDirResult>
      statFile?: (path: string) => Promise<{ error?: string; mtimeMs: number; size: number }>
      setOpenFilesSnapshot?: (snapshot: {
        agentId: string
        files: Array<{ active: boolean; dirty: boolean | null; editor: string; path: string; title: string }>
        workspace: string
      }) => Promise<boolean>
      convertLegacyOffice?: (path: string) => Promise<{
        error?: string
        ok: boolean
        path?: string
        reused?: boolean
      }>
      gitRoot?: (path: string) => Promise<string | null>
      searchWorkspaceFiles?: (
        root: string,
        query: string,
        refresh?: boolean
      ) => Promise<PlobiWorkspaceFileSearchResult>
      invalidateWorkspaceIndex?: (root?: string) => Promise<boolean>
      listWorkspaceApplications?: () => Promise<PlobiWorkspaceApplication[]>
      openWorkspaceWithApplication?: (root: string, appId: string) => Promise<{ error?: string; ok: boolean }>
      listFileApplications?: (filePath: string) => Promise<PlobiFileApplication[]>
      openFileWithApplication?: (filePath: string, appPath?: string) => Promise<{ error?: string; ok: boolean }>
      // Reveal a path in the OS file manager (Finder / Explorer).
      revealPath?: (path: string) => Promise<boolean>
      // Rename a file/folder in place (new base name, same parent dir).
      renamePath?: (path: string, newName: string) => Promise<{ path: string }>
      // Write a small UTF-8 text file (hardened path, parent must exist).
      writeTextFile?: (path: string, content: string) => Promise<{ path: string }>
      // Move a file/folder to the OS trash (recoverable).
      trashPath?: (path: string) => Promise<boolean>
      // Git-driven worktree management for the "Start work" flow.
      git?: {
        worktreeList: (repoPath: string) => Promise<PlobiGitWorktree[]>
        worktreeAdd: (
          repoPath: string,
          options?: { name?: string; branch?: string; base?: string; existingBranch?: string }
        ) => Promise<{ path: string; branch: string; repoRoot: string }>
        worktreeRemove: (
          repoPath: string,
          worktreePath: string,
          options?: { force?: boolean }
        ) => Promise<{ removed: string }>
        branchSwitch: (repoPath: string, branch: string) => Promise<{ branch: string }>
        // Local branches for the "convert a branch into a worktree" picker.
        branchList: (repoPath: string) => Promise<PlobiGitBranch[]>
        // Compact working-tree status for the composer coding rail. Null on a
        // non-repo / remote backend (where the Electron probe can't run).
        repoStatus: (repoPath: string) => Promise<PlobiRepoStatus | null>
        // Working-tree-vs-HEAD unified diff for one file (the preview's diff
        // view). Empty string when the file is unchanged or not in a repo.
        fileDiff: (repoPath: string, filePath: string) => Promise<string>
        // Codex-style review pane: changed files per scope, per-file diff, and
        // stage / unstage / revert.
        review: {
          list: (repoPath: string, scope: PlobiReviewScope, baseRef?: null | string) => Promise<PlobiReviewList>
          diff: (
            repoPath: string,
            filePath: string,
            scope: PlobiReviewScope,
            baseRef?: null | string,
            staged?: boolean
          ) => Promise<string>
          stage: (repoPath: string, filePath?: null | string) => Promise<{ ok: boolean }>
          unstage: (repoPath: string, filePath?: null | string) => Promise<{ ok: boolean }>
          revert: (repoPath: string, filePath?: null | string) => Promise<{ ok: boolean }>
          revParse: (repoPath: string, ref?: null | string) => Promise<null | string>
          commit: (repoPath: string, message: string, push: boolean) => Promise<{ ok: boolean }>
          // Diff (staged-or-all) + recent commit subjects for drafting a
          // commit message. Reads only; empty strings off-repo.
          commitContext: (repoPath: string) => Promise<{ diff: string; recent: string }>
          push: (repoPath: string) => Promise<{ ok: boolean }>
          shipInfo: (repoPath: string) => Promise<PlobiReviewShipInfo>
          createPr: (repoPath: string) => Promise<{ url: string }>
        }
        // Repo-first discovery: scan bounded roots for git repos (depth-capped).
        scanRepos: (roots: string[], options?: { maxDepth?: number }) => Promise<{ root: string; label: string }[]>
      }
      terminal: {
        dispose: (id: string) => Promise<boolean>
        onData: (id: string, callback: (payload: string) => void) => () => void
        onExit: (id: string, callback: (payload: PlobiTerminalExit) => void) => () => void
        resize: (id: string, size: { cols: number; rows: number }) => Promise<boolean>
        start: (options?: { cols?: number; cwd?: string; rows?: number }) => Promise<PlobiTerminalSession>
        write: (id: string, data: string) => Promise<boolean>
      }
      onClosePreviewRequested?: (callback: () => void) => () => void
      onOpenUpdatesRequested?: (callback: () => void) => () => void
      onDeepLink?: (
        callback: (payload: { kind: string; name: string; params: Record<string, string> }) => void
      ) => () => void
      signalDeepLinkReady?: () => Promise<{ ok: boolean }>
      onWindowStateChanged?: (callback: (payload: PlobiWindowState) => void) => () => void
      onFocusSession?: (callback: (sessionId: string) => void) => () => void
      onNotificationAction?: (callback: (payload: { actionId: string; sessionId?: string }) => void) => () => void
      onPreviewFileChanged: (callback: (payload: PlobiPreviewFileChanged) => void) => () => void
      onBackendExit: (callback: (payload: BackendExit) => void) => () => void
      // Soft gateway-mode apply: primary backend was torn down without a window
      // reload. Wipe session lists (skeletons) and re-dial.
      onConnectionApplied?: (callback: () => void) => () => void
      onPowerResume?: (callback: () => void) => () => void
      onBootProgress: (callback: (payload: DesktopBootProgress) => void) => () => void
      // One quota app the local hub serves, pushed when the hub is live. `models`
      // is the hub's catalog for `id` with the `<id>/` prefix already stripped and
      // filtered to what picking would actually serve; `blocked` carries the hub's
      // own reason for every model it dropped (`credential_expired`, `no_tools`, …);
      // `answered` is true only for a frame the hub actually replied to, so "we could
      // not ask" can never be rendered as "nothing is pickable".
      onQuotaApps?: (
        callback: (
          apps: Array<{ apiKey: string; answered: boolean; baseUrl: string; blocked: Record<string, string>; id: string; models: string[] }>
        ) => void
      ) => () => void
      // Ask the main process to re-read the hub and push a fresh frame — the picker
      // calls this when it opens. The renderer's own fetch is preflighted and the hub
      // sends no CORS headers, so this is the only way to get a current verdict.
      requestQuotaApps?: () => Promise<boolean>
      authCatalog?: () => Promise<
        Array<{
          aggregate: boolean
          id: string
          kind: 'none' | 'local_session' | 'cli_login' | 'oauth'
          live: boolean
          /** Has the user signed in? `live` can still be false when the egress node is down. */
          signed_in: boolean
          installed: boolean
          login_reason: string
          login?: null | { detail?: string; state?: string; url?: string }
          name: string
          reason: string
          /** The one field the control shape reads (ready / signed_out / …). */
          state: 'ready' | 'signed_out' | 'not_installed' | 'not_enabled' | 'unavailable'
          /** A code, not a sentence: the renderer translates it. */
          reason_code: string
          app_kind: 'api' | 'cli' | 'desktop-app'
          login_method: string
          /** Official download page — desktop apps only, `null` for CLIs. */
          download: null | string
          /** How a CLI gets installed when we can automate it (`npm` / `pip` / …). */
          install_kind: null | string
          install_command: null | string
          intro_key: string
        }>
      >
      getBootstrapState: () => Promise<DesktopBootstrapState>
      resetBootstrap: () => Promise<{ ok: boolean }>
      repairBootstrap: () => Promise<{ ok: boolean }>
      cancelBootstrap: () => Promise<{ ok: boolean; cancelled: boolean }>
      onBootstrapEvent: (callback: (payload: DesktopBootstrapEvent) => void) => () => void
      getVersion: () => Promise<DesktopVersionInfo>
      getRemoteDisplayReason?: () => Promise<string | null>
      updates: {
        check: () => Promise<DesktopUpdateStatus>
        releaseCheck: () => Promise<DesktopReleaseInfo>
        releaseInstall: () => Promise<DesktopReleaseInstallResult>
        apply: (opts?: DesktopUpdateApplyOptions) => Promise<DesktopUpdateApplyResult>
        getBranch: () => Promise<{ branch: string }>
        setBranch: (name: string) => Promise<{ branch: string }>
        onProgress: (callback: (payload: DesktopUpdateProgress) => void) => () => void
      }
      uninstall: {
        summary: () => Promise<DesktopUninstallSummary>
        run: (mode: DesktopUninstallMode) => Promise<DesktopUninstallResult>
      }
      themes: {
        // Download a VS Code Marketplace extension and return the raw color
        // theme files it contributes. The renderer converts + persists them.
        fetchMarketplace: (id: string) => Promise<DesktopMarketplaceThemeResult>
        // Search the Marketplace for color-theme extensions. An empty query
        // returns the most-installed themes.
        searchMarketplace: (query: string) => Promise<DesktopMarketplaceSearchItem[]>
      }
      // Plobi Gateway (bezel) — local desktop-quota aggregator.
      plobiGateway: {
        start: () => Promise<{ ok: boolean; running: boolean; baseUrl?: string; pid?: number | null; error?: string }>
        stop: () => Promise<{ ok: boolean; running: boolean }>
        status: () => Promise<{ running: boolean; pid: number | null; baseUrl: string; port: number }>
        /** Where the hub expects its config (`~`-redacted), for the empty-state hint. */
        configPath: () => Promise<{ configPath: null | string; hubFound: boolean }>
        /**
         * Install one CLI leg. Only an app id crosses the bridge — the command is
         * looked up in the hub's own manifest, so the renderer cannot smuggle one.
         */
        install: (appId: string) => Promise<{
          ok: boolean
          /** Did the probe see it afterwards? */
          installed?: boolean
          /** e.g. 'not_cli', 'no_install_recipe', 'install_failed', 'HUB_UNREACHABLE'. */
          code?: string
          detail?: string
          /** Desktop apps answer with their official download page instead. */
          download?: null | string
          /** Last lines of the installer's output, for the failure line. */
          tail?: string
          exitCode?: number | null
        }>
        auth: (appId: string, method?: string) => Promise<{
          ok: boolean
          token?: string
          baseUrl?: string
          models?: string[]
          /** Hub api key. Present when the app rides the shared product hub. */
          apiKey?: string
          /** Machine-readable failure code, e.g. 'AGY_NOT_FOUND'. */
          code?: string
          /** One-line install command shown to the user when the CLI is missing. */
          installHint?: string
          error?: string
        }>
      }
    }
  }
}

export interface DesktopMarketplaceSearchItem {
  extensionId: string
  displayName: string
  publisher: string
  description: string
  installs: number
}

export interface DesktopMarketplaceThemeFile {
  label: string
  /** VS Code's `uiTheme` for this entry (vs-dark / vs / hc-black). */
  uiTheme?: string
  /** Raw theme JSON (JSONC) text, parsed + converted by the renderer. */
  contents: string
}

export interface DesktopMarketplaceThemeResult {
  extensionId: string
  displayName: string
  themes: DesktopMarketplaceThemeFile[]
}

export interface PlobiTerminalSession {
  cwd: string
  id: string
  shell: string
}

export interface PlobiTerminalExit {
  code: number | null
  signal: string | null
}

export interface DesktopVersionInfo {
  /** The SHELL's version — what the user installed (and what an update replaces). */
  appVersion: string
  /**
   * The agent's version, read from the home checkout. Null when there is no
   * checkout yet (a packaged build before its first bootstrap).
   */
  backendVersion: string | null
  electronVersion: string
  nodeVersion: string
  platform: string
  plobiRoot: string
}

/**
 * What the Releases page says about a NEWER build of the desktop shell.
 *
 * This is a different question from "how far behind is the agent checkout"
 * (`DesktopUpdateStatus`): that one is about the Python side in the home
 * directory, this one is about the app the user is looking at.
 */
export interface DesktopReleaseInfo {
  ok: boolean
  /** The shell's own version (what is running right now). */
  current: string
  /** The newest published version, when we could reach GitHub. */
  latest: string | null
  tag: string | null
  htmlUrl: string | null
  /** true when `latest` is newer than `current`. */
  newer: boolean
  /** true when this machine can install it in place (Windows / Linux). */
  canUpdate: boolean
  assetName: string | null
  assetUrl: string | null
  assetSize: number
  reason: string | null
  /** The HTTP status of the lookup; 0 when the request never made it. */
  status: number
  checkedAt: number
}

export interface DesktopReleaseInstallResult {
  ok: boolean
  reason?: string
  message?: string
  latest?: string
  tag?: string
  /** true when the app is quitting and the helper takes over from here. */
  restarting?: boolean
}

export type DesktopUninstallMode = 'full' | 'gui' | 'lite'

export interface DesktopUninstallSummary {
  plobi_home: string
  agent_installed: boolean
  gui_installed: boolean
  source_built_artifacts: string[]
  packaged_app_paths: string[]
  userdata_dir: string
  userdata_exists: boolean
  platform: string
  running_app_path?: null | string
  probe?: string
}

export interface DesktopUninstallResult {
  ok: boolean
  mode?: DesktopUninstallMode
  willRemoveAppBundle?: boolean
  scriptPath?: string
  error?: string
  message?: string
}

export interface DesktopUpdateCommit {
  sha: string
  summary: string
  author: string
  at: number
}

export interface DesktopUpdateStatus {
  supported: boolean
  updateAvailable?: boolean
  /**
   * 这份状态是从哪条通道算出来的。
   * `release` = 只跟已发布安装包比版本，`behind` 只表示「有没有新版」(0/1)，
   * 不代表落后几个提交；`git` = 真按 `origin/<branch>` 数提交。
   * 文案必须分通道说话，别把 1 说成「落后 1 个提交」。
   */
  channel?: 'release' | 'git'
  branch?: string
  currentBranch?: string
  reason?: string
  message?: string
  error?: string
  behind?: number
  currentSha?: string
  targetSha?: string
  commits?: DesktopUpdateCommit[]
  dirty?: boolean
  fetchedAt?: number
}

export type DesktopUpdateDirtyStrategy = 'abort' | 'stash' | 'force'

export interface DesktopUpdateApplyOptions {
  dirtyStrategy?: DesktopUpdateDirtyStrategy
}

export interface DesktopUpdateApplyResult {
  ok: boolean
  branch?: string
  error?: string
  message?: string
  /** True when no staged updater exists (CLI install) and the user should run
   *  `plobi update` themselves. `command` is the exact line to run. */
  manual?: boolean
  command?: string
  plobiRoot?: string
  /** True when the backend was updated but the GUI couldn't be relaunched in
   *  place (AppImage / dev run): the new version loads on next launch. */
  backendUpdated?: boolean
  /** False when the running GUI package was NOT replaced by this update
   *  (Linux GUI/backend skew, or a sandbox-blocked relaunch). Distinguishes
   *  "backend only" outcomes from a real in-place GUI relaunch. (#45205) */
  guiUpdated?: boolean
  /** True for the Linux GUI/backend-skew terminal state: backend updated but
   *  the running AppImage/.deb/.rpm shell is unchanged and must be
   *  reinstalled. Renders a closeable "update the desktop app" message. */
  guiSkew?: boolean
  /** True when the update finished but the app must be quit + reopened by hand
   *  (e.g. the rebuilt sandbox helper isn't launchable): keep a working
   *  window, don't auto-quit into a dead app. (#45205) */
  manualRestart?: boolean
  /** True when the auto-relaunch was skipped specifically because the rebuilt
   *  chrome-sandbox helper is not launchable (not root:root + setuid). */
  sandboxBlocked?: boolean
  /** True when a detached relauncher took over (macOS bundle swap / Linux
   *  re-exec): the app is about to quit and reopen itself. */
  handedOff?: boolean
}

export type DesktopUpdateStage =
  | 'idle'
  | 'prepare'
  | 'fetch'
  | 'pull'
  | 'pydeps'
  | 'update'
  | 'rebuild'
  | 'restart'
  | 'done'
  | 'manual'
  /** Backend updated but the running GUI package (AppImage/.deb/.rpm) was NOT
   *  changed — the user must update/reinstall the desktop app. Terminal,
   *  closeable; never claims the GUI was updated. (#45205) */
  | 'guiSkew'
  | 'error'

export interface DesktopUpdateProgress {
  stage: DesktopUpdateStage
  message: string
  percent: number | null
  error: string | null
  at: number
}

/**
 * One tick of `plobi:magpie:update:progress`.
 *
 * `apply` can hold its IPC open for minutes on a 96MB download, so the main
 * process pushes progress instead of the renderer waiting on the promise. The
 * download percent is measured from the `.part` file on disk — curl reports
 * nothing mid-transfer — and the other phases are the honest signposts between
 * "bytes are here" and "a build is answering on a port".
 */
export interface MagpieUpdateProgress {
  phase: 'applying' | 'download' | 'failed' | 'probe' | 'restart' | 'verify'
  percent: number | null
  message: string | null
}

export interface PlobiConnection {
  baseUrl: string
  isFullscreen: boolean
  // The live, RESOLVED connection mode. Only ever 'local' or 'remote' — a
  // 'cloud' saved-config entry resolves to a 'remote' connection under the hood
  // (cloud-auto-discovery Q3/Q6), so this never carries 'cloud'.
  mode?: 'local' | 'remote'
  authMode?: 'oauth' | 'token'
  nativeOverlayWidth: number
  source?: 'env' | 'local' | 'settings'
  token: string
  wsUrl: string
  logs: string[]
  // Set for pool (non-primary) backends so the renderer knows which profile a
  // connection belongs to.
  profile?: string
  windowButtonPosition: { x: number; y: number } | null
}

export interface PlobiTitleBarTheme {
  background: string
  foreground: string
}

export interface PlobiWindowState {
  isFullscreen: boolean
  nativeOverlayWidth: number
  windowButtonPosition: { x: number; y: number } | null
}

export interface DesktopActiveProfile {
  // The desktop's stored profile preference, or null when unset (legacy launch
  // that defers to the sticky active_profile / default).
  profile: string | null
}

export interface DesktopConnectionConfig {
  envOverride: boolean
  // The saved connection mode. 'cloud' is a Plobi Cloud connection: it carries
  // a remote-shaped block (remoteUrl = the selected agent's dashboardUrl,
  // remoteAuthMode 'oauth') but is remembered as cloud so settings reopens into
  // the cloud picker. Resolution treats cloud exactly as remote
  // (cloud-auto-discovery Q3/Q6).
  mode: 'local' | 'remote' | 'cloud'
  // The profile this config describes, or null for the global/default
  // connection. Per-profile entries let a profile point at its own backend.
  profile: null | string
  remoteAuthMode: 'oauth' | 'token'
  remoteOauthConnected: boolean
  remoteTokenPreview: string | null
  remoteTokenSet: boolean
  remoteUrl: string
  // For a 'cloud' connection: the persisted Plobi Cloud org (slug or id) the
  // connected instance was discovered under, so Settings → Gateway can reopen
  // into that org. Empty string for remote/local.
  cloudOrg: string
}

export interface DesktopConnectionConfigInput {
  mode: 'local' | 'remote' | 'cloud'
  // When set, the save/apply/test targets this profile's per-profile remote
  // override instead of the global connection.
  profile?: null | string
  remoteAuthMode?: 'oauth' | 'token'
  remoteToken?: string
  remoteUrl?: string
  // For a 'cloud' connection: the selected Plobi Cloud org (slug or id) to
  // persist so Settings can reopen into it. Ignored for remote/local modes.
  cloudOrg?: string
}

export interface DesktopConnectionTestResult {
  baseUrl: string
  ok: boolean
  version: string | null
}

export interface DesktopAuthProvider {
  name: string
  displayName: string
  // True when this provider authenticates with a username + password
  // (the gateway's /login page renders a credential form) rather than an
  // OAuth redirect. The session/cookie/ws-ticket machinery is identical;
  // only the login-page form and the desktop's button copy differ.
  supportsPassword?: boolean
}

export interface DesktopConnectionProbeResult {
  baseUrl: string
  reachable: boolean
  authMode: 'oauth' | 'token' | 'unknown'
  providers: DesktopAuthProvider[]
  version: string | null
  error: string | null
}

export interface DesktopOauthLoginResult {
  ok: boolean
  baseUrl: string
  connected: boolean
}

export interface DesktopOauthLogoutResult {
  ok: boolean
  connected: boolean
}

// --- Plobi Cloud (cloud-auto-discovery Phase 3) ---

export interface DesktopCloudStatus {
  // The portal base URL the desktop talks to (default or env-overridden).
  portalBaseUrl: string
  // Whether the OAuth partition holds a live Nous portal (Privy) session — the
  // portal authenticates via Privy, so this reflects the privy-token cookie, NOT
  // the plobi gateway session cookies. See cookiesHavePrivySession.
  signedIn: boolean
}

// A discovered Plobi Cloud agent — the trimmed DTO from NAS GET /api/agents.
export interface DesktopCloudAgent {
  id: string
  name: string
  status: string
  // null until the agent has a provisioned dashboard (show "provisioning…").
  dashboardUrl: string | null
  // "active" | "degraded" | "down" | "unknown".
  dashboardGatewayState: string
}

// An org the signed-in user belongs to — for the org picker shown when a
// multi-org user's discovery call needs disambiguation (NAS 409).
export interface DesktopCloudOrg {
  id: string
  slug: string | null
  name: string
  isPersonal: boolean
  // "OWNER" | "MEMBER".
  role: string
}

// Discovery result: either the agent list, OR a request to pick an org first
// (multi-org user, no org chosen yet). The renderer shows a picker on the
// latter and re-calls discover(org). On the agents branch, `org` echoes the
// authoritatively-resolved org the list was scoped to (from NAS), so the
// desktop persists it without relying on transient picker state.
export type DesktopCloudDiscoverResult =
  | { agents: DesktopCloudAgent[]; org?: DesktopCloudOrg | null; needsOrgSelection?: false }
  | { needsOrgSelection: true; orgs: DesktopCloudOrg[] }

export interface DesktopCloudAgentSignInResult {
  // The agent gateway base URL the silent sign-in targeted.
  baseUrl: string
  // Whether the agent's gateway session cookie landed (silent cascade done).
  connected: boolean
}

// R-051 — one row per subsystem R-047 postponed (bezel :8000, chatlog :5030).
// Owned by the MAIN process ledger in electron/deferred-sidecars.ts, which mirrors
// the `deferred` fourth status of scripts/plobi/doctor.py. The renderer never
// derives these; it renders what it was told, so the tray menu and the boot
// progress are two renderings of the same rows.
export interface DesktopDeferredSubsystem {
  enableHint: string
  id: string
  /** Localized name supplied by the main process. `ja` / `zh-hant` are optional
   *  so a window still renders when it was opened by an older main process. */
  name: { en: string; ja?: string; zh: string; 'zh-hant'?: string }
  /** 'ready': what was observed. 'deferred': observed cause + R-047 wording. 'red': observed cause + fault wording. */
  detail: string
  observed: string
  port: number
  /**
   * Same union as `DeferredSubsystemState` in electron/deferred-sidecars.ts — keep
   * the two in lockstep. `red` (attempted and never came up healthy) is a real
   * fault and MUST stay distinguishable from `deferred` (nothing on this machine
   * could even be attempted); the renderer branches on this field, never on the
   * detail string.
   */
  state: 'deferred' | 'probing' | 'ready' | 'red'
  timestamp: number
}

/** One frame of a main-proxied quota hub stream, keyed by `requestId`. */
export interface DesktopQuotaStreamFrame {
  requestId: string
  kind: 'status' | 'chunk' | 'body' | 'done' | 'error'
  status?: number
  statusText?: string
  bytes?: Uint8Array
  text?: string
  error?: string
}

export interface DesktopBootProgress {
  error: string | null
  fakeMode: boolean
  message: string
  phase: string
  progress: number
  running: boolean
  /** Deferred-subsystem rows — see DesktopDeferredSubsystem above. */
  sidecars?: DesktopDeferredSubsystem[]
  timestamp: number
}

// First-launch install ("bootstrap") event types -- emitted by
// electron/bootstrap-runner.ts and observed by the renderer install overlay.
// Mirrors the event shapes emitted by runBootstrap()'s onEvent callback.

export interface DesktopBootstrapStageDescriptor {
  name: string
  title?: string
  category?: string
  needs_user_input?: boolean
}

export type DesktopBootstrapStageState = 'pending' | 'running' | 'succeeded' | 'skipped' | 'failed'

export interface DesktopBootstrapStageResult {
  state: DesktopBootstrapStageState
  durationMs: number | null
  startedAt: number | null
  json: { ok: boolean; skipped?: boolean; reason?: string | null; stage: string } | null
  error: string | null
}

export interface DesktopBootstrapUnsupportedPlatform {
  platform: string
  activeRoot: string
  installCommand: string
  docsUrl: string
}

export interface DesktopBootstrapState {
  active: boolean
  manifest: { type: 'manifest'; stages: DesktopBootstrapStageDescriptor[]; protocolVersion: number | null } | null
  stages: Record<string, DesktopBootstrapStageResult>
  error: string | null
  log: Array<{ ts: number; stage: string | null; line: string; stream?: 'stdout' | 'stderr' }>
  startedAt: number | null
  completedAt: number | null
  unsupportedPlatform: DesktopBootstrapUnsupportedPlatform | null
}

export type DesktopBootstrapEvent =
  | { type: 'manifest'; stages: DesktopBootstrapStageDescriptor[]; protocolVersion: number | null }
  | {
      type: 'stage'
      name: string
      state: DesktopBootstrapStageState
      durationMs?: number
      json?: DesktopBootstrapStageResult['json']
      error?: string | null
    }
  | { type: 'log'; stage?: string | null; line: string; stream?: 'stdout' | 'stderr' }
  | { type: 'complete'; marker: Record<string, unknown> }
  | { type: 'failed'; stage?: string | null; error: string }
  | {
      type: 'unsupported-platform'
      platform: string
      activeRoot: string
      installCommand: string
      docsUrl: string
    }

export interface PlobiApiRequest {
  path: string
  method?: string
  body?: unknown
  timeoutMs?: number
  // Route this REST call to a specific profile's backend. Omit for the primary
  // (window) backend. Read-only cross-profile data is served by the primary, so
  // this is only needed for profile-scoped live/settings calls.
  profile?: string | null
}

export interface PlobiNotification {
  title?: string
  body?: string
  silent?: boolean
  kind?: string
  sessionId?: string
  actions?: { id: string; text: string }[]
}

export interface PlobiPreviewTarget {
  binary?: boolean
  byteSize?: number
  kind: 'file' | 'url'
  label: string
  large?: boolean
  language?: string
  mimeType?: string
  path?: string
  previewKind?: 'binary' | 'html' | 'image' | 'text'
  renderMode?: 'preview' | 'source'
  source: string
  url: string
}

export interface PlobiReadFileTextResult {
  binary?: boolean
  byteSize?: number
  language?: string
  mimeType?: string
  path: string
  text: string
  truncated?: boolean
}

export interface PlobiPreviewWatch {
  id: string
  path: string
}

// A real git worktree as reported by `git worktree list` (source of truth for
// the "Start work" flow), as opposed to the session-cwd-derived grouping above.
export interface PlobiGitWorktree {
  path: string
  branch: null | string
  isMain: boolean
  detached: boolean
  locked: boolean
}

// A local branch as offered by the "convert a branch into a worktree" picker.
// `checkedOut` means selecting opens that checkout; `isDefault` means selecting
// switches the main checkout instead of creating `.worktrees/main`.
export interface PlobiGitBranch {
  name: string
  checkedOut: boolean
  isDefault: boolean
  worktreePath: null | string
}

// A single changed path from `git status --porcelain=v2`, classified by state
// so the coding rail / switcher can group + open the right diff.
export interface PlobiRepoStatusFile {
  path: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  conflicted: boolean
}

// Compact working-tree status for the composer coding rail (parsed from
// `git status --porcelain=v2 --branch`).
export interface PlobiRepoStatus {
  branch: null | string
  // The repo's trunk ("main" / "master" / …), so the UI can offer "branch off
  // the default" from anywhere. Null when no trunk is detected.
  defaultBranch: null | string
  detached: boolean
  ahead: number
  behind: number
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  // Total distinct changed paths (tracked modified + conflicts + untracked).
  changed: number
  // +/- line counts of tracked changes vs HEAD (staged + unstaged). Untracked
  // files aren't in the diff, so they don't contribute lines.
  added: number
  removed: number
  // Capped changed-file list (REPO_STATUS_FILE_CAP) for the diff/open actions.
  files: PlobiRepoStatusFile[]
}

// Diff scope for the review pane, mirroring Codex: uncommitted working-tree
// changes, all changes vs the branch base, or everything since the current
// turn began.
export type PlobiReviewScope = 'branch' | 'lastTurn' | 'uncommitted'

// One changed file in the review pane (status letter, +/- lines, staged flag).
export interface PlobiReviewFile {
  path: string
  added: number
  removed: number
  // M(odified) A(dded) D(eleted) R(enamed) C(opied) U(nmerged) ?(untracked)
  status: string
  staged: boolean
}

export interface PlobiReviewList {
  files: PlobiReviewFile[]
  // The resolved base ref the scope diffed against (branch merge-base / turn
  // baseline), or null for the uncommitted scope.
  base: null | string
}

// The branch's PR (if any) as reported by `gh pr view`.
export interface PlobiReviewPr {
  url: string
  state: string
  number: number
}

// gh availability/auth + the current branch's PR — drives the review pane's PR
// button (disabled when gh isn't ready, "Open PR" vs "Create PR" otherwise).
export interface PlobiReviewShipInfo {
  ghReady: boolean
  pr: PlobiReviewPr | null
}

export interface PlobiReadDirEntry {
  name: string
  path: string
  isDirectory: boolean
}

export interface PlobiWorkspaceApplication {
  group: 'editor' | 'location' | 'terminal'
  id: string
  name: string
}

export interface PlobiFileApplication {
  id: string
  isDefault: boolean
  name: string
  path: string
}

export interface PlobiWorkspaceFileSearchResult {
  error?: string
  indexedFiles: number
  results: Array<{ name: string; path: string; relativeDir: string }>
  truncated: boolean
}

export interface PlobiReadDirResult {
  entries: PlobiReadDirEntry[]
  error?: string
}

export interface PlobiPreviewFileChanged {
  id: string
  path: string
  url: string
}

export interface PlobiSelectPathsOptions {
  title?: string
  defaultPath?: string
  directories?: boolean
  multiple?: boolean
  filters?: Array<{ name: string; extensions: string[] }>
}

export interface BackendExit {
  code: number | null
  signal: string | null
}
