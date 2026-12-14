type Method = string
import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  net as electronNet,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray
} from 'electron'
import nodePty from 'node-pty'

/**
 * Where this file lives. The main is bundled as **ESM** (`bundle-electron-main.mjs`:
 * `format: 'esm'`), and ESM has no `__dirname` — asking for it threw
 * `__dirname is not defined` and took the whole desktop down with it.
 */
const ELECTRON_DIR = path.dirname(fileURLToPath(import.meta.url))

import { appIconPaths, type TrayIconKind, trayIconPaths } from './app-icon-paths'
import { resolveAppUserModelId, resolveNotificationActivation } from './app-identity'
import { dashboardFallbackArgs, serveBackendArgs, sourceDeclaresServe } from './backend-command'
import { buildDesktopBackendEnv, dedupeEnvKeys, desktopCliSearchPath, normalizePlobiHomeRoot } from './backend-env'
import { canImportBezelCli, canImportPlobiCli, verifyPlobiCli } from './backend-probes'
import { waitForDashboardPortAnnouncement } from './backend-ready'
import { reconcileGatewayKey } from './bezel-key-reconcile'
import { BOOTSTRAP_MARKER_SCHEMA_VERSION, evaluateBootstrapMarker } from './bootstrap-marker'
import { detectRemoteDisplay, isWindowsBinaryPathInWsl, isWslEnvironment } from './bootstrap-platform'
import { runBootstrap } from './bootstrap-runner'
import {
  chatlogConfigDir,
  describeKeyFailure,
  type HandoffOutcome,
  handoffServerConfig,
  KEY_SCAN_TIMEOUT_MS,
  keyFingerprint,
  serverConfigReady,
  SIDECAR_ADDR
} from './chatlog-keys'
import {
  chatlogLedgerRow,
  type CollectorAnswer,
  NO_ANSWER,
  readCollectorAnswer,
  spawnableBinary
} from './chatlog-status'
import {
  authModeFromStatus,
  buildGatewayWsUrl,
  buildGatewayWsUrlWithTicket,
  connectionScopeKey,
  cookiesHaveLiveSession,
  cookiesHavePrivySession,
  cookiesHaveSession,
  modeIsRemoteLike,
  normalizeRemoteBaseUrl,
  normAuthMode,
  pathWithGlobalRemoteProfile,
  profileRemoteOverride,
  resolveAuthMode,
  resolveTestWsUrl,
  tokenPreview
} from './connection-config'
import { adoptServedDashboardToken } from './dashboard-token'
import { directoryUsable, resolveDataRoot, resolveElectronUserDataRoot } from './data-root'
import {
  createBackendRespawnGuard,
  createDeferredSubsystemLedger,
  createSidecarRespawnPlan,
  KEY_RECONCILE_ROW_ID,
  missingProfileDetail,
  profileBackendRowId,
  TRAY_RESTART_ROW_ID
} from './deferred-sidecars'
import { createChangeOnlyLogger, formatDiagnosticRows } from './desktop-log'
import {
  canSelfUpdate,
  compareVersions,
  downloadAsset,
  pickInstallerAsset,
  releaseLookup,
  resolveUpdateHelperLogPath,
  spawnUpdateHelper,
  writeUpdateHelper
} from './desktop-release'
import {
  buildDevAutostartScript,
  DEV_AUTOSTART_FILENAME,
  mergeShellSettings,
  readShellSettings,
  shouldHideOnClose,
  shouldQuitOnAllWindowsClosed,
  startHiddenFromLaunch,
  trayLanguage,
  trayStrings
} from './desktop-shell'
import {
  buildPosixCleanupScript,
  buildWindowsCleanupScript,
  modeRemovesAgent,
  modeRemovesUserData,
  resolveRemovableAppPath,
  shouldRemoveAppBundle,
  uninstallArgsForMode
} from './desktop-uninstall'
import {
  applyDesktopProxy,
  describeDesktopProxy,
  desktopProxyConfig,
  egressRuntimeDir,
  releaseEgressOnQuit
} from './egress-proxy'
import {
  type EgressIndicator,
  type EgressTone,
  egressTooltip,
  egressTrayStrings,
  overlayToneDot,
  readEgressIndicator,
  remoteEgressIndicator
} from './egress-tray'
import { EMBED_SESSION_PARTITION, installEmbedReferer } from './embed-referer'
import { invalidateWorkspaceIndex, searchWorkspaceIndex } from './fs-index'
import { readDirForIpc } from './fs-read-dir'
import { statFileForIpc } from './fs-stat'
import { probeGatewayWebSocket } from './gateway-ws-probe'
import { registerGenOffice } from './genoffice'
import {
  hasProxyEnv,
  parseChromiumProxyResult,
  proxyFromProxyRules,
  proxyUrlToGitEnv
} from './git-proxy'
import { scanGitRepos } from './git-repo-scan'
import {
  fileDiffVsHead,
  repoStatus,
  reviewCommit,
  reviewCommitContext,
  reviewCreatePr,
  reviewDiff,
  reviewList,
  reviewPush,
  reviewRevert,
  reviewRevParse,
  reviewShipInfo,
  reviewStage,
  reviewUnstage
} from './git-review-ops'
import { gitRootForIpc } from './git-root'
import { addWorktree, listBranches, listWorktrees, removeWorktree, switchBranch } from './git-worktree-ops'
import {
  BYTES_READ_MAX_BYTES,
  DATA_URL_READ_MAX_BYTES,
  DEFAULT_FETCH_TIMEOUT_MS,
  encryptDesktopSecret as encryptDesktopSecretStrict,
  resolveReadableFileForIpc,
  resolveRequestedPathForIpc,
  resolveTimeoutMs,
  TEXT_PREVIEW_SOURCE_MAX_BYTES
} from './hardening'
import { createLinkTitleWindow, guardLinkTitleSession, readLinkTitleWindowTitle } from './link-title-window'
import {
  compareMagpieVersion,
  fetchLatestRelease,
  installBuild,
  magpiePartPath,
  packagedFloorVersion,
  readCurrent,
  resolveUpdatedBuild
} from './magpie-channel'
import { ensureMagpieSidecar, magpieEnv, restartMagpieSidecar, startMagpieWatchdog, stopMagpieSidecar, stopMagpieWatchdog } from './magpie-sidecar'
import { serializeJsonBody, setJsonRequestHeaders } from './oauth-net-request'
import { convertLegacyOffice } from './office-convert'
import { pluginRoots } from './plugin-protocol'
import { registerPluginProtocol, registerPluginScheme } from './plugin-protocol-wiring'
import { resolveProjectInterpreter } from './python-resolution'
import {
  buildSessionWindowUrl,
  chatWindowWebPreferences,
  createSessionWindowRegistry,
  SESSION_WINDOW_MIN_HEIGHT,
  SESSION_WINDOW_MIN_WIDTH
} from './session-windows'
import { nativeOverlayWidth as computeNativeOverlayWidth, macTitleBarOverlayHeight } from './titlebar-overlay-width'
import {
  buildHiddenHandoffLauncher,
  buildWindowsRestartHandoff,
  createRestartGuard,
  deriveElectronLegCommand,
  planRelaunch,
  planRestartConfirmation,
  restartLabels,
  waitForTreeGone
} from './tray-restart'
import { resolveBehindCount, shouldCountCommits } from './update-count'
import { readLiveUpdateMarker, writeUpdateMarker } from './update-marker'
import { runRebuildWithRetry } from './update-rebuild'
import {
  buildRelaunchScript,
  collectRelaunchArgs,
  collectRelaunchEnv,
  decideRelaunchOutcome,
  resolveUnpackedRelease,
  sandboxFallbackFromEnv,
  sandboxPreflight
} from './update-relaunch'
import { isOfficialSshRemote, OFFICIAL_REPO_HTTPS_URL } from './update-remote'
import { fetchMarketplaceThemes, searchMarketplaceThemes } from './vscode-marketplace'
import {
  computeWindowOptions,
  debounce,
  sanitizeWindowState,
  MIN_HEIGHT as WINDOW_MIN_HEIGHT,
  MIN_WIDTH as WINDOW_MIN_WIDTH
} from './window-state'
import { readWindowsRegistryString, readWindowsUserEnvVar } from './windows-user-env'
import { isPackagedInstallPath as isPackagedInstallPathUnderRoots } from './workspace-cwd'
import { listWorkspaceApplications, openWorkspaceWithApplication } from './workspace-open'
import { readWslWindowsClipboardImage } from './wsl-clipboard-image'

const USER_DATA_OVERRIDE = process.env.PLOBI_DESKTOP_USER_DATA_DIR

if (USER_DATA_OVERRIDE) {
  const resolvedUserData = path.resolve(USER_DATA_OVERRIDE)
  fs.mkdirSync(resolvedUserData, { recursive: true })
  app.setPath('userData', resolvedUserData)
} else {
  // Electron keeps its own state (window geometry, connection.json, update
  // bookkeeping) in userData, which defaults to `%APPDATA%\plobi` for BOTH the
  // packaged app and `npm run dev`. Two processes, one directory: the single
  // instance lock has one winner and the loser exits — you cannot run the dev
  // tree while the installed copy is open. Dev moves to `Plobi-Dev`.
  const electronUserData = resolveElectronUserDataRoot({
    isPackaged: app.isPackaged || Boolean(process.env.PLOBI_DESKTOP_IS_PACKAGED),
    appDataDir: app.getPath('appData'),
    appName: app.getName()
  })

  if (electronUserData !== app.getPath('userData')) {
    fs.mkdirSync(electronUserData, { recursive: true })
    app.setPath('userData', electronUserData)
  }
}

const DEV_SERVER = process.env.PLOBI_DESKTOP_DEV_SERVER
const IS_PACKAGED = app.isPackaged || Boolean(process.env.PLOBI_DESKTOP_IS_PACKAGED)
// WP-TRAY-SLIM — 托盘诊断明细默认不进菜单，无论 dev 还是打包态（用户只该看到健康摘要
// 与操作项）。只有显式 PLOBI_TRAY_DEBUG=1 才把 bezel-key 对账行、detail tooltip 与
// egress 全量 rows 放回托盘；完整诊断明细始终落在 logs/desktop.log。
const TRAY_DEBUG = process.env.PLOBI_TRAY_DEBUG === '1' || process.env.PLOBI_TRAY_DEBUG === 'true'

// 装机后不碰命令行（口径 32）：随包的引擎三件套在 app 资源里，Python 侧无从自己发现
// `process.resourcesPath`，只能由这里交给每一个子进程。源码态没有这个变量 ⇒
// `agent/egress/engine_files.py` 退回 `$PLOBI_HOME/egress`，行为与今天一致。
if (IS_PACKAGED && process.resourcesPath && !process.env.PLOBI_EGRESS_ASSET_DIR) {
  process.env.PLOBI_EGRESS_ASSET_DIR = path.join(process.resourcesPath, 'egress')
}

const IS_MAC = process.platform === 'darwin'
const IS_WINDOWS = process.platform === 'win32'
const IS_WSL = isWslEnvironment()
// Truthful macOS kernel major (Tahoe = 25). Product version lies (16 vs 26) per
// build SDK, so gate Tahoe workarounds on Darwin instead.
const DARWIN_MAJOR = IS_MAC ? Number.parseInt(os.release(), 10) || 0 : 0
const APP_ROOT = app.getAppPath()

// Preload must be plain JS — Electron's sandbox can't run .ts, and tsx's
// ESM loader is broken on Electron 40's Node (ERR_INVALID_RETURN_PROPERTY_VALUE).
// Dev (`npm run dev`) and prod both load the esbuild output from dist/.
const PRELOAD_PATH = path.join(APP_ROOT, 'dist', 'electron-preload.js')

function hiddenWindowsChildOptions(options: any = {}): ExecFileSyncOptionsWithStringEncoding {
  if (!IS_WINDOWS || Object.prototype.hasOwnProperty.call(options, 'windowsHide')) {
    return options as any
  }

  return { ...options, windowsHide: true } as any
}

// Remote displays (SSH X11 forwarding, VNC, RDP) make Chromium's GPU
// compositor flicker — accelerated layers can't be presented cleanly over the
// wire, so the window flashes during scroll/streaming/animation. Local
// Windows/macOS (and WSLg, which renders locally via vGPU) composite on the
// GPU and never see it. Fall back to software rendering when a remote display
// is detected; it's rock-steady over the wire and the CPU cost is negligible
// next to the connection's latency. Must run before app `ready` — these
// switches only apply pre-launch. Override with PLOBI_DESKTOP_DISABLE_GPU
// (1/true → always disable, 0/false → keep GPU on).
const REMOTE_DISPLAY_REASON = detectRemoteDisplay()

if (REMOTE_DISPLAY_REASON) {
  app.disableHardwareAcceleration()
  // Belt-and-suspenders for X11/VNC, where the Viz compositor can still glitch
  // with only --disable-gpu: force compositing onto the CPU too.
  app.commandLine.appendSwitch('disable-gpu-compositing')
  console.log(
    `[plobi] remote display detected (${REMOTE_DISPLAY_REASON}); disabling GPU hardware acceleration to prevent flicker`
  )
}

// WSLg: Chromium blocklists the Mesa vGPU → software compositing → typing lag.
// /dev/dxg means a real GPU is available; un-blocklist it. Skipped when a remote
// display already forced software (SSH'd-into-WSL).
if (IS_WSL && !REMOTE_DISPLAY_REASON && fs.existsSync('/dev/dxg')) {
  app.commandLine.appendSwitch('ignore-gpu-blocklist')
  app.commandLine.appendSwitch('enable-gpu-rasterization')
  app.commandLine.appendSwitch('enable-zero-copy')
  console.log('[plobi] WSL GPU passthrough (/dev/dxg) detected; enabling GPU acceleration')
}

ipcMain.handle('plobi:get-remote-display-reason', () => REMOTE_DISPLAY_REASON)

// Keep the renderer running at full speed while the window is in the background
// or occluded. The chat transcript streams to screen through a
// requestAnimationFrame-gated flush; Chromium pauses rAF (and clamps timers)
// for backgrounded/occluded renderers, so without these the live answer stalls
// whenever the window loses focus (switching to your editor mid-turn, detached
// devtools, another window covering it) and only paints on refocus or refresh.
// `backgroundThrottling: false` on the BrowserWindow covers the blurred case;
// these process-level switches additionally stop Chromium from backgrounding or
// occlusion-throttling the renderer. Must run before app `ready`.
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-background-timer-throttling')

const SOURCE_REPO_ROOT = path.resolve(APP_ROOT, '../..')

// Build-time install stamp -- the git ref this .exe was built against.
//
// Written by apps/desktop/scripts/write-build-stamp.mjs during `npm run build`
// and bundled into packaged apps via electron-builder's extraResources entry,
// so the runtime stamp ends up at process.resourcesPath/install-stamp.json
// after install. The bootstrap runner (Phase 1D) reads it to know which
// commit to clone when running install.ps1 stages at first launch.
//
// Returns null when the file is missing (dev runs from a checkout where
// build hasn't been invoked, or schema mismatch). Callers must handle null.
//
// Schema:
//   { schemaVersion: 1, commit, branch, builtAt, dirty, source }
const INSTALL_STAMP_SCHEMA_VERSION = 1

function loadInstallStamp() {
  // Try packaged location first (resources/install-stamp.json), then the
  // dev/local build output (apps/desktop/build/install-stamp.json) so
  // someone running `npm run start` after a local `npm run build` also
  // sees a stamp without needing a packaged build.
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'install-stamp.json') : null,
    path.join(APP_ROOT, 'build', 'install-stamp.json')
  ].filter(Boolean)

  for (const p of candidates) {
    try {
      const raw = fs.readFileSync(p, 'utf8')
      const parsed = JSON.parse(raw)

      if (parsed && typeof parsed === 'object' && typeof parsed.commit === 'string' && parsed.commit.length >= 7) {
        if (parsed.schemaVersion !== INSTALL_STAMP_SCHEMA_VERSION) {
          console.warn(
            `[plobi] install-stamp.json schemaVersion ${parsed.schemaVersion} != expected ${INSTALL_STAMP_SCHEMA_VERSION}; ignoring`
          )

          continue
        }

        return Object.freeze({
          schemaVersion: parsed.schemaVersion,
          commit: parsed.commit,
          branch: parsed.branch || null,
          builtAt: parsed.builtAt || null,
          dirty: Boolean(parsed.dirty),
          source: parsed.source || null,
          path: p
        })
      }
    } catch (e) {
      console.warn(`[plobi] install-stamp.json found at ${p} , but parsing failed with ${e}`)
      // Either ENOENT or malformed JSON; try the next candidate
    }
  }

  return null
}

const INSTALL_STAMP = loadInstallStamp()

if (INSTALL_STAMP) {
  console.log(
    `[plobi] install stamp: ${INSTALL_STAMP.commit.slice(0, 12)}${INSTALL_STAMP.branch ? ` (${INSTALL_STAMP.branch})` : ''}${INSTALL_STAMP.dirty ? ' [DIRTY]' : ''} from ${INSTALL_STAMP.source || 'unknown'}`
  )
} else if (IS_PACKAGED) {
  // Dev builds without a stamp are normal; packaged builds without one
  // mean the bootstrap won't know what to clone. Surface clearly.
  console.error(
    '[plobi] WARNING: no install-stamp.json found in packaged build. First-launch bootstrap will not have a pinned ref to install.'
  )
}

// PLOBI_HOME — the user-facing root for everything Plobi-related.
//
// TWO INSTALLS, TWO HOMES (WP-DATA-ISOLATION).
//
// This used to walk one ladder for both the packaged app and `npm run dev`, and
// one rung of that ladder read `HKCU\Environment\PLOBI_HOME` — the door plate a
// developer pins with `setx`. The result was that the app sitting in the Start
// menu read and wrote the same directory the dev tree was using. Bump a version,
// `setx` a new home, and the player's install silently follows.
//
// The ladder now forks (see `data-root.ts` for the full rationale):
//
//   packaged   PLOBI_DESKTOP_DATA_DIR → installer's recorded choice → %LOCALAPPDATA%\Plobi
//   dev        PLOBI_DESKTOP_DATA_DIR → PLOBI_HOME (env, then registry) → %LOCALAPPDATA%\Plobi-Dev
//
// The packaged branch never consults `PLOBI_HOME`. That is the whole point.
function readInstallerRecordedDataDir() {
  if (!IS_WINDOWS) {
    return ''
  }

  return readWindowsRegistryString('HKCU\\Software\\Plobi', 'DataDir') || ''
}

const DATA_ROOT = resolveDataRoot({
  isPackaged: IS_PACKAGED,
  explicitDir:
    process.env.PLOBI_DESKTOP_DATA_DIR ||
    // Tests pin every artifact under one throwaway dir; keep that absolute.
    (USER_DATA_OVERRIDE ? path.join(path.resolve(USER_DATA_OVERRIDE), 'plobi-home') : ''),
  // Only the dev branch is allowed to see PLOBI_HOME — handed over as '' when
  // packaged so a stale `setx` cannot reach in even by accident.
  homeEnv: IS_PACKAGED ? '' : process.env.PLOBI_HOME || readWindowsUserEnvVar('PLOBI_HOME') || '',
  // 开发态专用门牌（2026-11-08 WP-DATA-ISOLATION）：只认进程 env，不查注册表——
  // 它的全部意义就是"开发者这次启动亲手给的那一格"。装机版一律不给。
  devHomeEnv: IS_PACKAGED ? '' : process.env.PLOBI_DEV_HOME || '',
  installRecordedDir: readInstallerRecordedDataDir(),
  localAppData: process.env.LOCALAPPDATA || '',
  home: app.getPath('home'),
  // 数据目录可能被选在移动硬盘/副盘上（安装器允许手打路径）。那块盘不在这台
  // 机器上时，旧行为会拿一格不存在的路径去首启 mkdir，当场 ENOENT 把启动掐死。
  // 探针只读不建：摸不到就退下一档，退到哪一档由 source 报出来。
  isDirUsable: directoryUsable
})

const PLOBI_HOME = normalizePlobiHomeRoot(DATA_ROOT.root)

// WHERE THE DATA WENT — printed once, on startup. When someone reports "my
// sessions vanished", this line says which rung picked the home, and whether
// this process is the packaged app or the dev tree.
try {
  console.log(`[plobi] PLOBI_HOME=${PLOBI_HOME} (source=${DATA_ROOT.source}, packaged=${IS_PACKAGED})`)

  if (DATA_ROOT.source.endsWith('-unusable')) {
    // 说得具体一点：默认格都摸不到时启动还会继续，但数据会落在别处——不吭声
    // 的改道比崩溃更难查（用户以为"我的会话丢了"）。
    console.warn(
      `[plobi] data directory fell back to ${PLOBI_HOME} (source=${DATA_ROOT.source}) — ` +
        'the preferred location is not reachable right now (drive missing or not writable)'
    )
  }
} catch {
  // A missing stdout must never take the app down.
}

function plobiManagedNodePathEntries() {
  // NOTE: keep this ordering in sync with iter_plobi_node_dirs() in
  // plobi_constants.py — this Node main process cannot import the Python
  // module, so the platform-ordering rule is mirrored here.
  const root = path.join(PLOBI_HOME, 'node')
  const bin = path.join(root, 'bin')
  const entries = IS_WINDOWS ? [root, bin] : [bin, root]

  return entries.filter(directoryExists)
}

function pathWithPlobiManagedNode(...entries) {
  return [...plobiManagedNodePathEntries(), ...entries, process.env.PATH].filter(Boolean).join(path.delimiter)
}

// ACTIVE_PLOBI_ROOT — the canonical mutable Plobi install. Same path
// install.ps1 / install.sh use, so a desktop-only user and a CLI-only user end
// up with identical layouts and can share one install.
const ACTIVE_PLOBI_ROOT = path.join(PLOBI_HOME, 'plobi-agent')
// VENV_ROOT — venv lives inside the repo, exactly like install.ps1 does it.
const VENV_ROOT = path.join(ACTIVE_PLOBI_ROOT, 'venv')
// BOOTSTRAP_COMPLETE_MARKER — written by the first-launch bootstrap runner
// (Phase 1D) after install.ps1 has completed all stages and the user has
// finished initial configuration. Presence of this marker means the install
// is in a known-good state and we can skip the bootstrap flow on subsequent
// boots, going straight to `resolvePlobiBackend()`. Missing or stale marker
// means we re-run the bootstrap; install.ps1's stages are idempotent so a
// re-run on an already-good install just discovers everything in place.
//
// We deliberately put the marker INSIDE ACTIVE_PLOBI_ROOT (not alongside)
// so that deleting the checkout to start fresh also deletes the marker --
// avoids the confusing "marker exists but checkout is gone" state.
const BOOTSTRAP_COMPLETE_MARKER = path.join(ACTIVE_PLOBI_ROOT, '.plobi-bootstrap-complete')

const DESKTOP_CONNECTION_CONFIG_PATH = path.join(app.getPath('userData'), 'connection.json')
const DESKTOP_UPDATE_CONFIG_PATH = path.join(app.getPath('userData'), 'updates.json')
const DESKTOP_WINDOW_STATE_PATH = path.join(app.getPath('userData'), 'window-state.json')
// active-profile.json records which Plobi profile the desktop launches its
// local backend as. When set, startPlobi() passes `plobi --profile <name>
// dashboard …`, which deterministically pins PLOBI_HOME (see
// _apply_profile_override in plobi_cli/main.py) and bypasses the sticky
// ~/.plobi/active_profile file. Unset (null) preserves the legacy behavior:
// no --profile flag, so the backend honors active_profile / default.
const DESKTOP_PROFILE_CONFIG_PATH = path.join(app.getPath('userData'), 'active-profile.json')
// Mirrors plobi_cli.profiles._PROFILE_ID_RE so we never hand the backend a
// value its profile resolver would reject and exit on.
const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
// Branch we track for self-update. The GUI work has merged to main, so this
// tracks main. User can also override at runtime via
// plobiDesktop.updates.setBranch().
const DEFAULT_UPDATE_BRANCH = 'main'
// desktop.log lives under PLOBI_HOME/logs/ so it sits next to agent.log,
// errors.log, gateway.log produced by plobi_logging.setup_logging — one log
// directory per user, regardless of which UI surface produced the line.
const DESKTOP_LOG_PATH = path.join(PLOBI_HOME, 'logs', 'desktop.log')

// Read-only visibility for agents: the desktop publishes which files the human
// currently has open and whether a text editor has unsaved edits. The file
// lives under the root home so profile-scoped agents resolve the same snapshot.
const OPEN_FILES_SNAPSHOT_PATH = path.join(PLOBI_HOME, 'runtime', 'open-files.json')

function normalizeOpenFilesSnapshot(raw: unknown) {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const files = Array.isArray(source.files) ? source.files.slice(0, 100) : []

  return {
    agentId: String(source.agentId || '').slice(0, 200),
    files: files
      .map(item => {
        const file = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        const pathValue = String(file.path || '').slice(0, 4096)

        if (!pathValue) {
          return null
        }

        return {
          active: Boolean(file.active),
          dirty: file.dirty === true ? true : file.dirty === false ? false : null,
          editor: file.editor === 'genoffice' ? 'genoffice' : 'text',
          path: pathValue,
          title: String(file.title || '').slice(0, 256)
        }
      })
      .filter(Boolean),
    updatedAt: new Date().toISOString(),
    workspace: String(source.workspace || '').slice(0, 4096)
  }
}

async function writeOpenFilesSnapshot(raw: unknown) {
  const snapshot = normalizeOpenFilesSnapshot(raw)
  const directory = path.dirname(OPEN_FILES_SNAPSHOT_PATH)
  const temporary = `${OPEN_FILES_SNAPSHOT_PATH}.${process.pid}.tmp`
  await fs.promises.mkdir(directory, { recursive: true })
  await fs.promises.writeFile(temporary, JSON.stringify(snapshot, null, 2), 'utf8')
  await fs.promises.rename(temporary, OPEN_FILES_SNAPSHOT_PATH)
}

const DESKTOP_LOG_FLUSH_MS = 120
const DESKTOP_LOG_BUFFER_MAX_CHARS = 64 * 1024
// Bound desktop.log on disk. It is an append-only forensic log, so a boot loop
// (version-skew crash -> backend exits instantly -> renderer keeps hitting
// Retry) appends the full bootstrap transcript every attempt and grows without
// bound — we have seen it reach ~326 GB and exhaust the disk, which then breaks
// update/install (no room for git/venv/npm temp files).
//
// Mirror the Python logs (plobi_logging.py RotatingFileHandler, maxBytes x
// backupCount): cascade live -> .1 -> .2 -> .3, drop the oldest. Steady-state
// stays bounded at ~(backupCount + 1) x cap however hard the app loops.
//
// Bounding alone never RECLAIMS an already-huge file: a plain rotation just
// renames the monster to .1 and strands it for a cycle a healthy app may never
// reach. A multi-GB boot-loop transcript has no diagnostic value, so anything
// past the discard ceiling is deleted outright — the updated app self-heals a
// disk a stale build filled, on the next launch.
const DESKTOP_LOG_MAX_BYTES = 10 * 1024 * 1024
const DESKTOP_LOG_BACKUP_COUNT = 3
const DESKTOP_LOG_DISCARD_BYTES = DESKTOP_LOG_MAX_BYTES * 4
const desktopLogBackupPath = n => `${DESKTOP_LOG_PATH}.${n}`
const BOOT_FAKE_MODE = process.env.PLOBI_DESKTOP_BOOT_FAKE === '1'

const BOOT_FAKE_STEP_MS = (() => {
  const raw = Number.parseInt(String(process.env.PLOBI_DESKTOP_BOOT_FAKE_STEP_MS || ''), 10)

  if (!Number.isFinite(raw) || raw <= 0) {
    return 650
  }

  return Math.max(120, raw)
})()

const APP_NAME = process.env.PLOBI_DESKTOP_APP_NAME || 'Plobi'
const TITLEBAR_HEIGHT = 34
const MACOS_TRAFFIC_LIGHTS_HEIGHT = 14

const WINDOW_BUTTON_POSITION = {
  x: 24,
  y: TITLEBAR_HEIGHT / 2 - MACOS_TRAFFIC_LIGHTS_HEIGHT / 2
}

// Right-edge window-control reservation lives in titlebar-overlay-width.ts
// (pure + unit-testable); computeNativeOverlayWidth() applies it per platform.
// It's only the pre-layout fallback — the renderer measures the exact overlay
// width live via the Window Controls Overlay API.
const APP_ICON_PATHS = appIconPaths({
  platform: process.platform,
  appRoot: APP_ROOT,
  resourcesPath: process.resourcesPath,
  unpackedRoot: unpackedPathFor(APP_ROOT),
  join: path.join
})

let rendererTitleBarTheme = null
const terminalSessions = new Map()

// Force the NATIVE window appearance (vibrancy material, titlebar, the
// pre-first-paint window background) to follow the APP theme instead of the
// OS appearance. With `vibrancy` set, macOS paints an NSVisualEffectView that
// tracks the window's effective appearance and ignores `backgroundColor` —
// so a dark-themed app on a light-mode Mac flashes a white material on every
// new window until the renderer covers it. The renderer reports its mode via
// 'plobi:native-theme' ('dark' | 'light' | 'system'); we pin
// nativeTheme.themeSource to it and persist the value so cold launches paint
// correctly before the renderer has even loaded.
const NATIVE_THEME_CONFIG_PATH = path.join(app.getPath('userData'), 'native-theme.json')
const THEME_SOURCES = new Set(['dark', 'light', 'system'])

function readPersistedThemeSource() {
  try {
    const parsed = JSON.parse(fs.readFileSync(NATIVE_THEME_CONFIG_PATH, 'utf8'))

    if (parsed && THEME_SOURCES.has(parsed.themeSource)) {
      return parsed.themeSource
    }
  } catch {
    // Missing / malformed → follow the OS like a fresh install.
  }

  return 'system'
}

function writePersistedThemeSource(mode) {
  try {
    fs.mkdirSync(path.dirname(NATIVE_THEME_CONFIG_PATH), { recursive: true })
    fs.writeFileSync(NATIVE_THEME_CONFIG_PATH, JSON.stringify({ themeSource: mode }, null, 2), 'utf8')
  } catch (error) {
    rememberLog(`[theme] write native theme failed: ${error.message}`)
  }
}

nativeTheme.themeSource = readPersistedThemeSource()

// Window translucency (see-through window). One lever, 0–100; 0 = off (the
// default). Mapped to the native window opacity so the desktop shows through
// the whole window. Persisted so a cold launch applies it at window creation,
// before the renderer reports its value. macOS + Windows only; `setOpacity` is
// a no-op on Linux. See store/translucency.
const TRANSLUCENCY_CONFIG_PATH = path.join(app.getPath('userData'), 'translucency.json')

function clampIntensity(value) {
  const n = Math.round(Number(value))

  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0
}

function readPersistedTranslucency() {
  try {
    return clampIntensity(JSON.parse(fs.readFileSync(TRANSLUCENCY_CONFIG_PATH, 'utf8')).intensity)
  } catch {
    return 0
  }
}

function writePersistedTranslucency(intensity) {
  try {
    fs.mkdirSync(path.dirname(TRANSLUCENCY_CONFIG_PATH), { recursive: true })
    fs.writeFileSync(TRANSLUCENCY_CONFIG_PATH, JSON.stringify({ intensity }, null, 2), 'utf8')
  } catch (error) {
    rememberLog(`[translucency] write failed: ${error.message}`)
  }
}

let translucencyIntensity = readPersistedTranslucency()

// Map the 0–100 lever to a window opacity. Floor at 0.3 so the most see-through
// setting is still usable rather than nearly invisible. 0 → fully opaque.
function windowOpacity() {
  return 1 - (translucencyIntensity / 100) * 0.7
}

// Re-apply translucency to a live window (runtime toggle, no recreation).
// `setOpacity` is a no-op on Linux, which is fine — it just stays opaque there.
function applyWindowTranslucency(win) {
  if (!win || win.isDestroyed() || typeof win.setOpacity !== 'function') {
    return
  }

  try {
    win.setOpacity(windowOpacity())
  } catch (error) {
    rememberLog(`[translucency] apply failed: ${error.message}`)
  }
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

// Background color to paint a window with BEFORE its renderer loads, so a new
// (or reopened) window doesn't flash white/light in dark mode. Prefer the theme
// the renderer last reported; fall back to the OS preference on first launch.
function getWindowBackgroundColor() {
  if (rendererTitleBarTheme && isHexColor(rendererTitleBarTheme.background)) {
    return rendererTitleBarTheme.background
  }

  return nativeTheme.shouldUseDarkColors ? '#111111' : '#f7f7f7'
}

// Transparent WCO — renderer chrome shows through. rgba(0,0,0,0) can fall back
// to GetFrameColor() on some Electron builds; rgba(1,0,0,0) is the escape hatch.
const TITLEBAR_OVERLAY_COLOR = 'rgba(1, 0, 0, 0)'

function getTitleBarOverlayOptions() {
  if (IS_MAC) {
    // Tahoe (Darwin 25+) misplaces the traffic lights when the overlay has a
    // nonzero height (electron#49183); 0 there keeps them at the configured
    // inset. See macTitleBarOverlayHeight.
    return { height: macTitleBarOverlayHeight({ darwinMajor: DARWIN_MAJOR, titlebarHeight: TITLEBAR_HEIGHT }) }
  }

  // WSLg paints WCO via the RDP host's own min/max/close, so requesting
  // an Electron overlay there just leaves a dead gap. Plain Linux (KDE,
  // GNOME) can use the native overlay — let it through.
  if (!IS_WINDOWS && IS_WSL) {
    return false
  }

  return {
    color: TITLEBAR_OVERLAY_COLOR,
    height: TITLEBAR_HEIGHT,
    symbolColor:
      rendererTitleBarTheme && isHexColor(rendererTitleBarTheme.foreground)
        ? rendererTitleBarTheme.foreground
        : nativeTheme.shouldUseDarkColors
          ? '#f7f7f7'
          : '#242424'
  }
}

// Push refreshed overlay options to a live window after a theme/appearance
// change. No-op only on plain (non-WSL) Linux, where getTitleBarOverlayOptions()
// returns false; the try/catch additionally guards builds where
// setTitleBarOverlay isn't supported.
function applyTitleBarOverlay(win) {
  const options = getTitleBarOverlayOptions()

  if (!options || typeof options !== 'object') {
    return
  }

  try {
    win?.setTitleBarOverlay?.(options)
  } catch {
    // Overlay not supported on this platform/build — leave the frameless
    // titlebar as-is.
  }
}

const MEDIA_MIME_TYPES = {
  '.avi': 'video/x-msvideo',
  '.bmp': 'image/bmp',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp'
}

const PREVIEW_HTML_EXTENSIONS = new Set(['.html', '.htm'])
const PREVIEW_WATCH_DEBOUNCE_MS = 120
const LOCAL_PREVIEW_HOSTS = new Set(['0.0.0.0', '127.0.0.1', '::1', '[::1]', 'localhost'])
const TEXT_PREVIEW_MAX_BYTES = 512 * 1024

const PREVIEW_LANGUAGE_BY_EXT = {
  '.c': 'c',
  '.conf': 'ini',
  '.cpp': 'cpp',
  '.css': 'css',
  '.csv': 'csv',
  '.go': 'go',
  '.graphql': 'graphql',
  '.h': 'c',
  '.hpp': 'cpp',
  '.html': 'html',
  '.java': 'java',
  '.js': 'javascript',
  '.json': 'json',
  '.jsx': 'jsx',
  '.kt': 'kotlin',
  '.lua': 'lua',
  '.md': 'markdown',
  '.mjs': 'javascript',
  '.py': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.sh': 'shell',
  '.sql': 'sql',
  '.svg': 'xml',
  '.toml': 'toml',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.txt': 'text',
  '.xml': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.zsh': 'shell'
}

function looksBinary(buffer) {
  if (!buffer.length) {
    return false
  }

  let suspicious = 0

  for (const byte of buffer) {
    if (byte === 0) {
      return true
    }

    // Allow common whitespace controls: tab, LF, CR.
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) {
      suspicious += 1
    }
  }

  return suspicious / buffer.length > 0.12
}

function previewFileMetadata(filePath, mimeType) {
  let byteSize = 0
  let binary = false

  try {
    const stat = fs.statSync(filePath)
    byteSize = stat.size

    if (!mimeType.startsWith('image/')) {
      const fd = fs.openSync(filePath, 'r')

      try {
        const sample = Buffer.alloc(Math.min(byteSize, 4096))
        const bytesRead = fs.readSync(fd, sample, 0, sample.length, 0)
        binary = looksBinary(sample.subarray(0, bytesRead))
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch {
    // Metadata is best-effort; the read handlers surface hard errors later.
  }

  return {
    binary,
    byteSize,
    large: byteSize > TEXT_PREVIEW_MAX_BYTES
  }
}

app.setName(APP_NAME)

// Windows toast notifications silently no-op unless an AppUserModelID is set:
// `new Notification().show()` returns without error and nothing appears. The
// AUMID must match the installed Start Menu shortcut's AUMID, which
// electron-builder derives from the build `appId` (com.plobi.desktop) —
// keep this string in sync with package.json `build.appId`. macOS/Linux don't
// need this, so gate it on Windows. (Fixes: desktop approval/turn notifications
// never firing on Windows.)
//
// 只在**装机态**占这个身份（2026-11-08 用户截图实锤）：点通知时 Windows 按 AUMID
// 唤起「登记在这个 AUMID 上的可执行文件」。开发态跑的是 dev 树的 electron.exe
// （不是产品 exe），它若也占着 com.plobi.desktop，系统唤起的就是**不带 app 路径**
// 的 electron.exe ⇒ 弹出 Electron 那页默认窗口（标题栏与任务栏图标都是它的）。
// 判据见 app-identity.ts（用 process.defaultApp，不用会被烤成 true 的 app.isPackaged）。
const aumid = resolveAppUserModelId({
  isWindows: IS_WINDOWS,
  isDefaultApp: Boolean(process.defaultApp),
  productAumid: 'com.plobi.desktop'
})

if (aumid) {
  app.setAppUserModelId(aumid)
}

// Seed the native About panel with the live Plobi version. This is refreshed
// on every open via the explicit "About" menu handler (refreshAboutPanel), so
// an in-place `plobi update` mid-session is reflected without an app restart;
// the seed here just covers the first open and any non-menu invocation path.
app.setAboutPanelOptions({
  applicationName: APP_NAME,
  applicationVersion: resolvePlobiVersion(),
  copyright: 'Copyright © 2026 Vareo'
})

// Custom scheme for streaming local media (video/audio) into the renderer.
// Reading large media through `readFileDataUrl` failed: it base64-loads the
// whole file into memory and is hard-capped at DATA_URL_READ_MAX_BYTES (16 MB),
// so any non-trivial video silently refused to load. Streaming via a protocol
// handler removes the size cap and gives the <video> element seekable,
// range-aware playback. Must be registered before the app is ready.
const MEDIA_PROTOCOL = 'plobi-media'

// Only audio/video may be streamed. Without this the handler would read any
// non-blocklisted local file (no size cap) for any `fetch(plobi-media://…)`.
const STREAMABLE_MEDIA_EXTS = new Set([
  '.avi',
  '.flac',
  '.m4a',
  '.mkv',
  '.mov',
  '.mp3',
  '.mp4',
  '.ogg',
  '.opus',
  '.wav',
  '.webm'
])

protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_PROTOCOL,
    privileges: {
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true
    }
  }
])

// 插件界面的独立 origin（深档机制第三刀）——**必须在 app ready 之前**注册特权。
registerPluginScheme()

function registerMediaProtocol() {
  protocol.handle(MEDIA_PROTOCOL, async request => {
    let resolvedPath

    try {
      const url = new URL(request.url)

      const filePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''))

      ;({ resolvedPath } = await resolveReadableFileForIpc(filePath, { purpose: 'Media stream' }))
    } catch {
      return new Response('Media not found', { status: 404 })
    }

    if (!STREAMABLE_MEDIA_EXTS.has(path.extname(resolvedPath).toLowerCase())) {
      return new Response('Unsupported media type', { status: 415 })
    }

    // Delegate to Electron's net stack on a file:// URL — it resolves the
    // content-type and honors Range requests so seeking works. Forward the
    // renderer's headers (notably Range) and skip custom-protocol re-entry.
    return electronNet.fetch(pathToFileURL(resolvedPath).toString(), {
      bypassCustomProtocolHandlers: true,
      headers: request.headers
    })
  })
}

let mainWindow = null
// Tray icon shown for the lifetime of the process. Closing the window hides it
// instead of quitting (see the close handler in createWindow), so the tray is
// the only way back to a hidden window and the only way to really quit.
let tray = null
// True once the user has parked the window in the tray. A boot that is still in
// flight can fire `ready-to-show` afterwards, and its show() would yank the
// window back out of the tray — this keeps a deliberate close closed.
let windowParkedInTray = false
// win.maximize() also SHOWS the window ("shows but does not focus"), so a
// hidden autostart boot must not run it at creation time. Remember it here and
// apply it the first time the window is actually shown instead.
let pendingStartMaximize = false
let plobiProcess = null
let connectionPromise = null
// True while connection-config:apply soft-rehomes the primary — suppresses the
// backend-exit toast so an intentional kill doesn't look like a crash.
let softRehomeInProgress = false
// Additional per-profile backends, keyed by profile name. The PRIMARY backend
// (the desktop's launch profile) stays managed by plobiProcess +
// connectionPromise + startPlobi(); this pool only holds EXTRA profile
// backends spawned lazily when a session belongs to a different profile. A user
// with no named profiles never populates this map, so their experience is
// byte-for-byte the single-backend behavior.
const backendPool = new Map() // profile -> { process, port, token, connectionPromise, lastActiveAt }
// Keep the pool light: cap concurrent profile backends (LRU eviction) and reap
// idle ones. A user idles at exactly the primary backend; pool backends only
// exist while a non-primary profile is actively being chatted through.
const POOL_MAX_BACKENDS = Math.max(1, Number(process.env.PLOBI_DESKTOP_POOL_MAX) || 3)
const POOL_IDLE_MS = Math.max(60_000, Number(process.env.PLOBI_DESKTOP_POOL_IDLE_MS) || 10 * 60_000)
// A backend touched within this window has a live renderer socket (the keepalive
// pings every 60s for every open profile). LRU eviction must spare these — a
// concurrent multi-profile session keeps several backends "fresh" at once, and
// killing one to honor the soft cap would abort a running agent.
const POOL_KEEPALIVE_FRESH_MS = 90_000
let poolIdleReaper = null
// Auto-reload budget for renderer crashes. A deterministic startup crash would
// otherwise loop forever (reload → crash → reload), pinning CPU and spamming
// logs. Allow a few reloads per rolling window, then stop and leave the dead
// window so the user can read the error / quit.
const RENDERER_RELOAD_WINDOW_MS = 60_000
const RENDERER_RELOAD_MAX = 3
// Grace window for a hung (not dead) renderer. Chromium fires 'unresponsive'
// after ~30s without a main-thread ack, but a large state rehydrate can still
// finish on its own; only a renderer still hung after this long gets reloaded.
const UNRESPONSIVE_RELOAD_GRACE_MS = 15_000
let rendererReloadTimes = []
// Latched bootstrap failure: when the first-launch install fails, we hold
// onto the error so subsequent startPlobi() calls (e.g. the renderer's
// ensureGatewayOpen retrying after the WS won't open) return the same error
// instead of re-running install.ps1 in a hot loop. Cleared explicitly by
// the renderer's "Reload and retry" path or by quitting the app.
let bootstrapFailure = null
// Latched non-bootstrap backend spawn failure — stops getConnection() from
// respawning plobi serve backend children in a tight loop while boot is broken.
let backendStartFailure = null
// Active first-launch install, so the renderer's Cancel button (and app quit)
// can abort the in-flight install.sh/ps1 instead of leaving it running.
let bootstrapAbortController = null
let connectionConfigCache = null
let connectionConfigCacheMtime = null
const plobiLog = []
const previewWatchers = new Map()
let previewShortcutActive = false
let desktopLogBuffer = ''
let desktopLogFlushTimer = null
let desktopLogFlushPromise = Promise.resolve()
let lastDesktopLogFlushWarnAt = 0
let nativeThemeListenerInstalled = false

// R-051 — the single source of truth for the two subsystems R-047 pushed to the
// last tier (bezel :8000, chatlog :5030). Declared here, next to bootProgressState,
// so the very first boot payload already carries both rows as `probing`: a
// subsystem that was never reached must read as "not checked yet", never as
// absent. Both surfaces — the tray menu and the renderer — read rows() from this
// one ledger; there is deliberately no second status store.
const deferredSidecarLedger = createDeferredSubsystemLedger()

let bootProgressState = {
  error: null,
  fakeMode: BOOT_FAKE_MODE,
  message: 'Waiting to start Plobi backend',
  phase: 'idle',
  progress: 0,
  running: false,
  // R-051 — the deferred-subsystem rows (bezel :8000, chatlog :5030). This is the
  // SAME array the tray menu renders; see ./deferred-sidecars.ts and
  // refreshTrayMenu(). One ledger, two renderings, never two status systems.
  // Seeded from the ledger so both rows are on screen as `probing` from the very
  // first payload — an unchecked subsystem must never render as an absent one.
  sidecars: deferredSidecarLedger.rows(),
  timestamp: Date.now()
}

// Pure planner: ordered fs ops to bound a live log of `size`. [] = nothing.
// Each step is ['rm', path] or ['mv', src, dst]; executed best-effort so a
// missing chain link never aborts the rest.
function planDesktopLogRotation(size) {
  if (size < DESKTOP_LOG_MAX_BYTES) {
    return []
  }

  const backups = n => Array.from({ length: n }, (_, i) => desktopLogBackupPath(i + 1))

  // Pathological boot-loop log: reclaim live + every backup outright.
  if (size > DESKTOP_LOG_DISCARD_BYTES) {
    return [DESKTOP_LOG_PATH, ...backups(DESKTOP_LOG_BACKUP_COUNT)].map(p => ['rm', p])
  }

  // Cascade: drop oldest, shift each up, live -> .1.
  const ops = [['rm', desktopLogBackupPath(DESKTOP_LOG_BACKUP_COUNT)]]

  for (let i = DESKTOP_LOG_BACKUP_COUNT - 1; i >= 1; i--) {
    ops.push(['mv', desktopLogBackupPath(i), desktopLogBackupPath(i + 1)])
  }

  ops.push(['mv', DESKTOP_LOG_PATH, desktopLogBackupPath(1)])

  return ops
}

function rotateDesktopLogIfNeededSync() {
  let size

  try {
    size = fs.statSync(DESKTOP_LOG_PATH).size
  } catch {
    return // No live file yet — the append (re)creates it.
  }

  for (const [op, src, dst] of planDesktopLogRotation(size)) {
    try {
      if (op === 'rm') {
        fs.rmSync(src, { force: true })
      } else {
        fs.renameSync(src, dst)
      }
    } catch {
      // Best-effort — logging must never block startup/shutdown.
    }
  }
}

async function rotateDesktopLogIfNeededAsync() {
  let size

  try {
    size = (await fs.promises.stat(DESKTOP_LOG_PATH)).size
  } catch {
    return // No live file yet — the append (re)creates it.
  }

  for (const [op, src, dst] of planDesktopLogRotation(size)) {
    try {
      if (op === 'rm') {
        await fs.promises.rm(src, { force: true })
      } else {
        await fs.promises.rename(src, dst)
      }
    } catch {
      // Best-effort — logging must never crash the shell.
    }
  }
}

function flushDesktopLogBufferSync() {
  if (!desktopLogBuffer) {
    return
  }

  const chunk = desktopLogBuffer
  desktopLogBuffer = ''

  try {
    fs.mkdirSync(path.dirname(DESKTOP_LOG_PATH), { recursive: true })
    rotateDesktopLogIfNeededSync()
    fs.appendFileSync(DESKTOP_LOG_PATH, chunk)
  } catch {
    // Logging must never block app startup/shutdown.
  }
}

function flushDesktopLogBufferAsync() {
  if (!desktopLogBuffer) {
    return desktopLogFlushPromise
  }

  const chunk = desktopLogBuffer
  desktopLogBuffer = ''

  desktopLogFlushPromise = desktopLogFlushPromise
    .then(async () => {
      await fs.promises.mkdir(path.dirname(DESKTOP_LOG_PATH), { recursive: true })
      await rotateDesktopLogIfNeededAsync()
      await fs.promises.appendFile(DESKTOP_LOG_PATH, chunk)
    })
    .catch(err => {
      // Logging must never crash the desktop shell — but stay visible:
      // a silent flush failure is exactly what a zero-byte desktop.log looks
      // like. Throttle to once per 30s so a broken path can't spam stderr.
      const now = Date.now()

      if (now - (lastDesktopLogFlushWarnAt || 0) > 30_000) {
        lastDesktopLogFlushWarnAt = now
        console.error(`[plobi] desktop.log flush failed: ${err?.message || err}`)
      }
    })

  return desktopLogFlushPromise
}

function scheduleDesktopLogFlush() {
  if (desktopLogFlushTimer) {
    return
  }

  desktopLogFlushTimer = setTimeout(() => {
    desktopLogFlushTimer = null
    void flushDesktopLogBufferAsync()
  }, DESKTOP_LOG_FLUSH_MS)
}

function rememberLog(chunk) {
  const text = String(chunk || '').trim()

  if (!text) {
    return
  }

  const lines = text.split(/\r?\n/).map(line => `[plobi] ${line}`)
  plobiLog.push(...lines)

  if (plobiLog.length > 300) {
    plobiLog.splice(0, plobiLog.length - 300)
  }

  desktopLogBuffer += `${lines.join('\n')}\n`

  if (desktopLogBuffer.length >= DESKTOP_LOG_BUFFER_MAX_CHARS) {
    if (desktopLogFlushTimer) {
      clearTimeout(desktopLogFlushTimer)
      desktopLogFlushTimer = null
    }

    void flushDesktopLogBufferAsync()

    return
  }

  scheduleDesktopLogFlush()
}

// Startup self-check for the desktop.log pipeline: if the path resolver or
// flush machinery ever regresses, the first line of every run makes it
// visible instead of a silent zero-byte log.
rememberLog(`[boot] desktop log ready at ${DESKTOP_LOG_PATH}`)

function openExternalUrl(rawUrl) {
  const raw = String(rawUrl || '').trim()

  if (!raw) {
    return false
  }

  let parsed

  try {
    parsed = new URL(raw)
  } catch {
    return false
  }

  // `file://` URLs come from the artifacts panel (the renderer can't open
  // them itself because Chromium blocks file:// navigation from the app
  // origin). Hand them to `shell.openPath`, which dispatches to the OS
  // file association. If the OS can't open it (`error` is a non-empty
  // string), fall back to revealing the file in the system file manager.
  if (parsed.protocol === 'file:') {
    let localPath

    try {
      localPath = resolveRequestedPathForIpc(parsed.toString(), { purpose: 'Open external file' })
    } catch {
      return false
    }

    void shell
      .openPath(localPath)
      .then(error => {
        if (!error) {
          return
        }

        rememberLog(`[file] openPath failed: ${error}; revealing in folder instead`)

        try {
          shell.showItemInFolder(localPath)
        } catch (revealError) {
          rememberLog(`[file] showItemInFolder failed: ${revealError.message}`)
        }
      })
      .catch(error => rememberLog(`[file] openPath rejected: ${error.message}`))

    return true
  }

  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    return false
  }

  const url = parsed.toString()

  if (IS_WSL) {
    rememberLog(`[link] opening via WSL→Windows: ${url}`)

    const proc = spawn('cmd.exe', ['/c', 'start', '""', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })

    proc.on('error', error => {
      rememberLog(`[link] cmd.exe start failed: ${error.message}; falling back to xdg-open`)
      shell.openExternal(url).catch(fallback => rememberLog(`[link] xdg-open failed: ${fallback.message}`))
    })
    proc.unref()

    return true
  }

  shell.openExternal(url).catch(error => rememberLog(`[link] openExternal failed: ${error.message}`))

  return true
}

async function openPreviewInBrowser(rawUrl) {
  const raw = String(rawUrl || '').trim()

  if (!raw) {
    return false
  }

  let parsed

  try {
    parsed = new URL(raw)
  } catch {
    return false
  }

  if (parsed.protocol === 'file:') {
    let localPath

    try {
      localPath = resolveRequestedPathForIpc(parsed.toString(), { purpose: 'Open preview in browser' })
    } catch {
      return false
    }

    await shell.openExternal(pathToFileURL(localPath).toString())

    return true
  }

  return openExternalUrl(raw)
}

function ensureWslWindowsFonts() {
  if (!IS_WSL) {
    return
  }

  const fontsDir = ['/mnt/c/Windows/Fonts', '/mnt/c/windows/fonts'].find(candidate => {
    try {
      return fs.statSync(candidate).isDirectory()
    } catch {
      return false
    }
  })

  if (!fontsDir) {
    return
  }

  try {
    const confDir = path.join(app.getPath('home'), '.config', 'fontconfig', 'conf.d')
    const confPath = path.join(confDir, '99-plobi-wsl-windows-fonts.conf')
    let existing = ''

    try {
      existing = fs.readFileSync(confPath, 'utf8')
    } catch {
      existing = ''
    }

    if (existing.includes(fontsDir)) {
      return
    }

    fs.mkdirSync(confDir, { recursive: true })
    fs.writeFileSync(
      confPath,
      `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <dir>${fontsDir}</dir>\n</fontconfig>\n`
    )
    rememberLog(`[fonts] wired WSL Windows fonts for renderer: ${fontsDir}`)

    const cache = spawn('fc-cache', ['-f', fontsDir], { detached: true, stdio: 'ignore' })
    cache.on('error', () => undefined)
    cache.unref()
  } catch (error) {
    rememberLog(`[fonts] WSL font setup skipped: ${error.message}`)
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function clampBootProgress(value) {
  const numeric = Number(value)

  if (!Number.isFinite(numeric)) {
    return 0
  }

  return Math.max(0, Math.min(100, Math.round(numeric)))
}

function broadcastBootProgress() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:boot-progress', bootProgressState)
}

// Bootstrap-event broadcast channel + state. The bootstrap runner emits a
// stream of events (manifest, stage, log, complete, failed) that the renderer
// install overlay subscribes to. We also keep a running snapshot:
//   - manifest: the stage list (rendered as a checklist in the overlay)
//   - stages:   per-stage state ('pending' | 'running' | 'succeeded' |
//               'skipped' | 'failed') keyed by stage name
//   - active:   true while a bootstrap is in flight; false otherwise
//   - error:    last 'failed' event's error message
//   - log:      bounded ring buffer of the last 200 log lines for the
//               "Show details" affordance in the overlay
//
// The snapshot is queryable via the plobi:bootstrap:get IPC handler so a
// reloaded renderer (e.g. devtools reload during dev) recovers state.
// Bootstrap log ring: bounded buffer so a long install (npm + playwright
// downloads can emit thousands of lines) doesn't grow unbounded in memory
// AND so the renderer's getBootstrapState() reply stays a reasonable size.
// We keep enough to cover an entire failed stage's transcript so the
// 'Copy output' button gives the user actually-actionable context, not
// just the last few lines.
const BOOTSTRAP_LOG_RING_MAX = 500

let bootstrapState = {
  active: false,
  manifest: null,
  stages: {},
  error: null,
  log: [],
  startedAt: null,
  completedAt: null,
  unsupportedPlatform: null
}

function broadcastBootstrapEvent(ev) {
  if (ev.type === 'manifest') {
    bootstrapState.manifest = ev
    bootstrapState.active = true
    bootstrapState.startedAt = bootstrapState.startedAt || Date.now()
    bootstrapState.stages = {}

    for (const stage of ev.stages || []) {
      bootstrapState.stages[stage.name] = { state: 'pending', json: null, durationMs: null, error: null }
    }
  } else if (ev.type === 'stage') {
    bootstrapState.stages[ev.name] = {
      state: ev.state,
      durationMs: ev.durationMs ?? null,
      json: ev.json ?? null,
      error: ev.error ?? null
    }
  } else if (ev.type === 'log') {
    bootstrapState.log.push({ ts: Date.now(), stage: ev.stage || null, line: ev.line, stream: ev.stream || 'stdout' })

    if (bootstrapState.log.length > BOOTSTRAP_LOG_RING_MAX) {
      bootstrapState.log.splice(0, bootstrapState.log.length - BOOTSTRAP_LOG_RING_MAX)
    }
  } else if (ev.type === 'complete') {
    bootstrapState.active = false
    bootstrapState.completedAt = Date.now()
    bootstrapState.error = null
    bootstrapState.unsupportedPlatform = null
  } else if (ev.type === 'failed') {
    bootstrapState.active = false
    bootstrapState.error = ev.error || 'unknown error'
  } else if (ev.type === 'unsupported-platform') {
    bootstrapState.active = false
    bootstrapState.unsupportedPlatform = {
      platform: ev.platform,
      activeRoot: ev.activeRoot,
      installCommand: ev.installCommand,
      docsUrl: ev.docsUrl
    }
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:bootstrap:event', ev)
}

function getBootstrapState() {
  return bootstrapState
}

function updateBootProgress(update, options: { allowDecrease?: boolean } = {}) {
  const nextProgressRaw =
    typeof update.progress === 'number' ? clampBootProgress(update.progress) : bootProgressState.progress

  const nextProgress = options.allowDecrease ? nextProgressRaw : Math.max(bootProgressState.progress, nextProgressRaw)

  bootProgressState = {
    ...bootProgressState,
    ...update,
    error: update.error === undefined ? bootProgressState.error : update.error,
    fakeMode: BOOT_FAKE_MODE || Boolean(update.fakeMode),
    progress: nextProgress,
    timestamp: Date.now()
  }

  if (update.message) {
    rememberLog(`[boot] ${update.message}`)
  }

  broadcastBootProgress()
}

async function advanceBootProgress(phase, message, progress) {
  updateBootProgress({
    phase,
    message,
    progress,
    running: true,
    error: null
  })

  if (BOOT_FAKE_MODE) {
    await sleep(BOOT_FAKE_STEP_MS)
  }
}

function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function directoryExists(filePath) {
  try {
    return fs.statSync(filePath).isDirectory()
  } catch {
    return false
  }
}

// --- in-app update mutual exclusion (#50238) -------------------------------
// The Tauri updater writes PLOBI_HOME/.plobi-update-in-progress for the whole
// duration of an `--update` run (see update.rs UpdateMarkerGuard). If the user
// relaunches the desktop mid-update — because the window vanished with no
// progress and looks crashed — a fresh instance must NOT spawn its own local
// backend: that backend re-locks the venv shim, the updater's straggler cleanup
// (`force_kill_other_plobi`, taskkill /IM plobi.exe) kills it, the launch
// fails with the 45s "backend didn't come up" error, and the relaunch/kill
// cycle loops. Instead the fresh instance parks until the update finishes, then
// brings the backend up itself (it is the surviving instance — the updater's
// own relaunch hits our single-instance lock and quits). Marker parsing +
// staleness self-heal live in update-marker.ts (unit-tested).

// How long we'll park the launch waiting for a live update to finish before
// giving up and starting the backend anyway (belt-and-suspenders alongside the
// marker's own age ceiling; covers a stuck-but-alive updater).
const UPDATE_WAIT_TIMEOUT_MS = 20 * 60 * 1000
const UPDATE_WAIT_POLL_MS = 1000
// How long the desktop lingers on the "updating, don't reopen" overlay after
// spawning the detached updater, before it quits to release the venv shim. The
// old 600ms was long enough to register the child process but far too short for
// the user to READ the overlay — the window just vanished, looked like a crash,
// and the user relaunched mid-update (the #50238 restart-loop trigger). A
// couple of seconds lets the message land and bridges the gap until the
// updater's own progress window appears. (#50419)
const UPDATE_HANDOFF_DWELL_MS = 2500

// Block until no live update is in progress (or we hit the wait timeout).
// Emits a boot-progress phase so the renderer shows "Update in progress…"
// rather than a frozen splash. Returns true if it parked at all.
async function waitForUpdateToFinish() {
  let marker = readLiveUpdateMarker(PLOBI_HOME)

  if (!marker) {
    return false
  }

  rememberLog(`[updates] update in progress (pid=${marker.pid}); deferring backend start until it finishes`)
  const deadline = Date.now() + UPDATE_WAIT_TIMEOUT_MS

  while (marker && Date.now() < deadline) {
    await advanceBootProgress(
      'backend.update-wait',
      'An update is finishing — Plobi will start automatically when it completes…',
      12
    )
    await new Promise(r => setTimeout(r, UPDATE_WAIT_POLL_MS))
    marker = readLiveUpdateMarker(PLOBI_HOME)
  }

  if (marker) {
    rememberLog('[updates] update still in progress after wait timeout; starting backend anyway')
  } else {
    rememberLog('[updates] update finished; proceeding with backend start')
  }

  return true
}

function unpackedPathFor(filePath) {
  return filePath.replace(/app\.asar(?=$|[\\/])/, 'app.asar.unpacked')
}

function findOnPath(command, options: any = {}) {
  if (!command) {
    return null
  }

  if (path.isAbsolute(command) || command.includes(path.sep) || (IS_WINDOWS && command.includes('/'))) {
    if (!fileExists(command)) {
      return null
    }

    if (isWindowsBinaryPathInWsl(command, { isWsl: IS_WSL })) {
      return null
    }

    return command
  }

  const pathEntries = String(options.searchPath || process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)

  // On Windows, try PATHEXT extensions BEFORE the bare (empty-extension) name.
  // A real command must resolve via its .exe/.cmd (Windows command-resolution
  // semantics consult PATHEXT); an extensionless file — e.g. a Git-Bash
  // shell-script shim named `plobi` — must not shadow `plobi.cmd`/`plobi.exe`.
  // The empty entry is kept LAST so callers that already include the extension
  // (py.exe, pwsh.exe, powershell.exe) still resolve.
  const extensions = IS_WINDOWS
    ? [...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean), '']
    : ['']

  for (const entry of pathEntries) {
    for (const extension of extensions) {
      const candidate = path.join(entry, `${command}${extension}`)

      if (fileExists(candidate)) {
        return candidate
      }
    }
  }

  return null
}

function isCommandScript(command) {
  return IS_WINDOWS && /\.(cmd|bat)$/i.test(command || '')
}

function unwrapWindowsVenvPlobiCommand(command, backendArgs) {
  if (!IS_WINDOWS || !command || isCommandScript(command)) {
    return null
  }

  const resolved = path.resolve(String(command))

  if (!/^plobi(?:\.exe)?$/i.test(path.basename(resolved))) {
    return null
  }

  const scriptsDir = path.dirname(resolved)

  if (path.basename(scriptsDir).toLowerCase() !== 'scripts') {
    return null
  }

  const venvRoot = path.dirname(scriptsDir)
  const python = getVenvPython(venvRoot)

  if (!fileExists(python)) {
    return null
  }

  const root = path.dirname(venvRoot)

  // Smoke-test the venv interpreter before trusting it. A venv whose update
  // died mid-`pip install` still has python.exe + plobi.exe on disk, but the
  // backend dies on its first import (e.g. ModuleNotFoundError: dotenv) before
  // the gateway ever binds. Returning it here also BYPASSED the caller's
  // `--version` probe, so Retry/"Repair install" re-resolved the same broken
  // venv forever instead of falling through to the bootstrap installer.
  // Mirror isActiveRuntimeUsable(): probe with the checkout on PYTHONPATH so a
  // healthy source-tree venv passes.
  if (
    !canImportPlobiCli(python, {
      env: {
        PYTHONPATH: [...(directoryExists(root) ? [root] : []), process.env.PYTHONPATH]
          .filter(Boolean)
          .join(path.delimiter)
      }
    })
  ) {
    rememberLog(
      `Ignoring venv Plobi at ${python}: runtime import probe failed (broken/partial venv); falling through to bootstrap.`
    )

    return null
  }

  return {
    label: `existing Plobi Python at ${python}`,
    command: python,
    args: ['-m', 'plobi_cli.main', ...backendArgs],
    bootstrap: false,
    env: buildDesktopBackendEnv({
      plobiHome: PLOBI_HOME,
      pythonPathEntries: [...(directoryExists(root) ? [root] : []), ...getVenvSitePackagesEntries(venvRoot)],
      venvRoot
    }),
    kind: 'python',
    // Surfaced so backendSupportsServe() can read this runtime's source for the
    // `serve` capability check instead of falling back to a heavyweight probe.
    root,
    shell: false
  }
}

// Does the resolved runtime understand the `serve` subcommand? The desktop
// spawns `plobi serve`; runtimes older than serve only have `dashboard`. We
// detect support so getBackendArgsForRuntime() can route old runtimes through
// the legacy `dashboard --no-open` form instead of crashing on an unknown
// subcommand (would brick every user mid-upgrade — #54568 follow-up).
//
// Fast path: read the runtime's own dashboard.py (instant, covers managed
// installs, dev checkouts, and the Windows venv). Fallback: probe the CLI once
// (covers a bare `plobi` resolved from PATH with no known source root). Result
// is cached per resolved runtime so we probe at most once per backend.
const _serveSupportCache = new Map()

function backendSupportsServe(backend) {
  if (!backend || !backend.command) {
    return true
  }

  const key = `${backend.command}::${backend.root || ''}`

  if (_serveSupportCache.has(key)) {
    return _serveSupportCache.get(key)
  }

  let supported = null

  if (backend.root) {
    try {
      const src = fs.readFileSync(path.join(backend.root, 'plobi_cli', 'subcommands', 'dashboard.py'), 'utf8')
      supported = sourceDeclaresServe(src)
    } catch {
      supported = null // source unreadable — fall through to the probe
    }
  }

  if (supported === null) {
    try {
      const prefix = backend.args && backend.args[0] === '-m' ? backend.args.slice(0, 2) : []
      execFileSync(backend.command, [...prefix, 'serve', '--help'], {
        cwd: backend.root || undefined,
        // dedupeEnvKeys：继承来的环境可能带大小写重复的键（HTTPS_PROXY 与
        // https_proxy 这类，沙箱代理塞的）。Node 不介意，PowerShell / .NET 一碰就抛
        // ⇒ 子进程 exit 1073807364 ⇒ bootstrap 被杀 ⇒ 后端起不来 ⇒ 首席进不去。
        env: { ...dedupeEnvKeys(process.env), PLOBI_HOME, ...(backend.env || {}) },
        timeout: 15000,
        stdio: 'ignore',
        windowsHide: true
      })
      supported = true
    } catch {
      supported = false
    }
  }

  _serveSupportCache.set(key, supported)
  rememberLog(
    `[backend] \`serve\` ${supported ? 'supported' : 'unsupported → routing via legacy `dashboard`'} for ${backend.label || key}`
  )

  return supported
}

// Given a resolved backend whose args target `serve`, return the args the
// runtime actually understands: unchanged when `serve` is supported, or
// rewritten to `dashboard --no-open` for older runtimes.
function getBackendArgsForRuntime(backend) {
  return backendSupportsServe(backend) ? backend.args : dashboardFallbackArgs(backend.args)
}

function normalizeExecutablePathForCompare(commandPath) {
  if (!commandPath) {
    return null
  }

  let resolved = path.resolve(String(commandPath))

  try {
    resolved = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved)
  } catch {
    // Fallback to path.resolve() above.
  }

  return IS_WINDOWS ? resolved.toLowerCase() : resolved
}

function looksLikeDesktopAppBinary(commandPath) {
  if (!IS_WINDOWS || !commandPath) {
    return false
  }

  const normalizedCandidate = normalizeExecutablePathForCompare(commandPath)
  const normalizedCurrentExec = normalizeExecutablePathForCompare(process.execPath)

  if (normalizedCandidate && normalizedCurrentExec && normalizedCandidate === normalizedCurrentExec) {
    return true
  }

  let resolved = path.resolve(String(commandPath))

  try {
    resolved = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved)
  } catch {
    // Keep resolved path fallback.
  }

  const resourcesDir = path.join(path.dirname(resolved), 'resources')

  return (
    fileExists(path.join(resourcesDir, 'app.asar')) || directoryExists(path.join(resourcesDir, 'app.asar.unpacked'))
  )
}

function isPlobiSourceRoot(root) {
  return directoryExists(root) && fileExists(path.join(root, 'plobi_cli', 'main.py'))
}

/**
 * R-051 — the ONE interpreter ladder for every Python the desktop spawns lives in
 * ./python-resolution.ts. This wrapper is the main-backend rung set:
 * `$PLOBI_DESKTOP_PYTHON`, then `<root>/.venv`, `<root>/venv`, then the
 * bootstrap install's venv — and *every* candidate has to pass `canImportPlobiCli`
 * before it is handed back.
 *
 * The old final rung was a bare, unguarded `findSystemPython()`. On macOS that is
 * `/usr/bin/python3` (CommandLineTools 3.9, none of Plobi's dependencies), so the
 * "fallback" produced a guaranteed `ModuleNotFoundError` in the child and an
 * unexplainable boot failure in the UI. Returning `null` instead is the fix:
 * `createPythonBackend` propagates it, `resolvePlobiBackend` falls through to the
 * remaining rungs and ultimately the bootstrap UI, and the reason from the resolver
 * is logged verbatim so it is findable. Never a doomed argv.
 *
 * @param {string} root - Checkout / install root whose venv we want.
 * @param {string[]} [extraRoots] - Additional roots, e.g. the bootstrap install.
 */
function resolveBackendPython(root, extraRoots = []) {
  const resolution = resolveProjectInterpreter({
    extraRoots,
    label: 'the Plobi backend',
    platform: process.platform,
    startDir: root,
    usable: (python: string) => canImportPlobiCli(python, { cwd: root })
  })

  if (!resolution.python && resolution.reason) {
    rememberLog(`[python] no usable interpreter for ${root}: ${resolution.reason}`)
  }

  return resolution
}

function findSystemPython() {
  if (!IS_WINDOWS) {
    // POSIX systems: PATH lookup is safe.
    for (const command of ['python3', 'python']) {
      const candidate = findOnPath(command)

      if (candidate) {
        return candidate
      }
    }

    return null
  }

  // Windows: PATH-based detection has TWO landmines we have to dodge.
  //
  //  (1) The Microsoft Store "Python stub" lives at
  //      %LOCALAPPDATA%\Microsoft\WindowsApps\python.exe and is on PATH
  //      by default on modern Windows. It's a redirector that opens the
  //      Store window if no Store Python is installed. Running it for
  //      `-m venv` would either succeed (real Store install — fine) or
  //      pop the Store dialog (bad UX during boot).
  //  (2) `py.exe` (Python launcher) is missing from per-user installs
  //      that didn't check the launcher option, so PATH-only checks
  //      miss real Python 3.13 installs (user-reported case).
  //
  // We also restrict ourselves to Python 3.11–3.13. 3.14 is the latest
  // CPython but several Plobi deps (notably pywinpty's Rust-built
  // windows_x86_64_msvc crate) don't yet publish 3.14 wheels, and
  // `pip install -e .` falls back to source-build, which fails without
  // a Rust toolchain. install.ps1 sidesteps this by pinning to 3.11
  // via uv; until we add the same uv-managed Python pathway here, the
  // simplest fix is to refuse 3.14 detection and let the NSIS prereq
  // page offer to install 3.11 alongside.
  //
  // Strategy: probe in three passes, in order from most-precise to
  // least-precise, and ONLY use PATH lookup as a last resort after
  // confirming the candidate isn't the WindowsApps redirector.
  //
  //  Pass 1: PEP 514 registry — every standards-compliant Python
  //          installer registers itself at SOFTWARE\Python\PythonCore.
  //          The MS Store stub does NOT register here, so a hit means
  //          a real Python install. Versions are explicit so we
  //          inherently filter 3.14 out.
  //  Pass 2: Filesystem probe of standard install locations
  //          (Program Files, LocalAppData\Programs\Python). Same
  //          version filtering by directory name.
  //  Pass 3: PATH lookup of `py.exe` (the launcher itself never
  //          triggers the Store) — but call it with a version flag so
  //          we resolve to a SPECIFIC supported version, not whatever
  //          py.exe's default is (which on a 3.14-only box would be
  //          3.14).

  const SUPPORTED_VERSIONS = ['3.11', '3.12', '3.13']
  const SUPPORTED_VERSIONS_NO_DOT = ['311', '312', '313']

  // Pass 1: registry. Use `reg query` since main process doesn't have
  // a reliable in-process registry API across all electron versions.
  for (const hive of ['HKLM', 'HKCU']) {
    for (const version of SUPPORTED_VERSIONS) {
      try {
        const out = execFileSync(
          'reg',
          ['query', `${hive}\\SOFTWARE\\Python\\PythonCore\\${version}\\InstallPath`, '/ve', '/reg:64'],
          hiddenWindowsChildOptions({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        )

        // Output format: "    (Default)    REG_SZ    C:\Path\To\Python\"
        const match = out.match(/REG_SZ\s+(.+?)\s*$/m)

        if (match) {
          const installPath = match[1].trim()
          const pythonExe = path.join(installPath, 'python.exe')

          if (fileExists(pythonExe)) {
            return pythonExe
          }
        }
      } catch {
        // Key not present — try next.
      }
    }
  }

  // Pass 2: filesystem probe of standard locations.
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files'
  const localAppData = process.env.LOCALAPPDATA || ''

  for (const versionDir of SUPPORTED_VERSIONS_NO_DOT) {
    const systemWide = path.join(programFiles, `Python${versionDir}`, 'python.exe')

    if (fileExists(systemWide)) {
      return systemWide
    }

    if (localAppData) {
      const perUser = path.join(localAppData, 'Programs', 'Python', `Python${versionDir}`, 'python.exe')

      if (fileExists(perUser)) {
        return perUser
      }
    }
  }

  // Pass 3: py.exe with explicit version flag. The launcher itself is
  // safe to invoke (no Store popup) and `py -3.13 -c "import sys;
  // print(sys.executable)"` resolves to the actual python.exe path of
  // the requested version. We try in version-priority order so the
  // first hit wins.
  const pyExe = findOnPath('py.exe')

  if (pyExe) {
    for (const version of SUPPORTED_VERSIONS) {
      try {
        const out = execFileSync(
          pyExe,
          [`-${version}`, '-c', 'import sys; print(sys.executable)'],
          hiddenWindowsChildOptions({
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          })
        )

        const candidate = out.trim()

        if (candidate && fileExists(candidate)) {
          return candidate
        }
      } catch {
        // py couldn't find that version — try next.
      }
    }
  }

  // We deliberately do NOT fall back to plain `python.exe` on PATH.
  // Without a way to verify the version safely (running `python -V`
  // risks the Microsoft Store popup), accepting whatever's there
  // could land us on 3.14 and trigger the Rust-build-from-source
  // failure. Better to return null and let the NSIS prereq page
  // offer to install a known-good 3.11 via winget.
  return null
}

// findGitBash — locate bash.exe on Windows. Plobi' terminal tool requires
// bash (POSIX shell), and on Windows that's almost always Git for Windows'
// bundled Git Bash. We check the same set of locations tools/environments/
// local.py:_find_bash() checks at runtime, so a positive result here means
// the agent will be able to start a terminal too.
//
// On non-Windows hosts bash is part of the OS and this just returns the
// first bash on PATH.
function findGitBash() {
  if (!IS_WINDOWS) {
    return findOnPath('bash')
  }

  // 这个查找必须与后端那份一致（tools/environments/local.py::_find_bash）——
  // 两边宽严不一就会出现「后端能跑、桌面说没装 Git」这种红框（2026-11-07 实测）。
  const candidates = []

  // ① install.ps1 钉的那一格（User 环境变量）：它已经把系统 Git 的根算过了。
  const pinned = String(process.env.PLOBI_GIT_BASH_PATH || '').trim()

  if (pinned) {
    candidates.push(pinned)
  }

  // ② 我们自己的便携 Git：装机器时解到**数据目录**下面（不在 %LOCALAPPDATA%\plobi）。
  if (PLOBI_HOME) {
    candidates.push(path.join(PLOBI_HOME, 'git', 'bin', 'bash.exe'))
    candidates.push(path.join(PLOBI_HOME, 'git', 'usr', 'bin', 'bash.exe'))
  }

  // ③ Git for Windows 的标准位置。
  const localAppData = process.env.LOCALAPPDATA || ''
  candidates.push(path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'))
  candidates.push(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'))

  if (localAppData) {
    candidates.push(path.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'))
  }

  // ④ PATH 上的 git.exe ⇒ 它的根就是 Git 的根（覆盖 D:\Software\Git 这类自定义根）。
  const gitExe = findOnPath('git')

  if (gitExe) {
    const gitRoot = path.dirname(path.dirname(gitExe))
    candidates.push(path.join(gitRoot, 'bin', 'bash.exe'))
    candidates.push(path.join(gitRoot, 'usr', 'bin', 'bash.exe'))
  }

  for (const candidate of candidates) {
    if (fileExists(candidate)) {
      return candidate
    }
  }

  // ⑤ 最后 — PATH 上的 bash（WSL / MSYS2 / 自装的那份）。
  return findOnPath('bash')
}

function getVenvPython(venvRoot) {
  return path.join(venvRoot, IS_WINDOWS ? path.join('Scripts', 'python.exe') : path.join('bin', 'python'))
}

// Windows console-window flashes are governed by the *parent's* console, not by
// each child spawn. A GUI-subsystem parent (pythonw.exe) has no console, so every
// console-subsystem child it spawns (git, gh, cmd, ...) must allocate its own —
// which flashes a window. A console-subsystem parent (python.exe) instead owns a
// single console that all of its children inherit, so none of them flash.
//
// Note this change adds no new creationflag: the backend spawn is ALREADY wrapped
// in hiddenWindowsChildOptions() (windowsHide: true), but that setting is INERT
// against pythonw.exe — a GUI-subsystem process has no console for it to act on.
// Switching the backend to the venv's console python.exe is what makes the
// existing wrapper load-bearing: with windowsHide the process comes up owning a
// *windowless* console (verified at runtime — it has an attachable console whose
// window handle is NULL), and its children inherit that one windowless console
// instead of each allocating a visible one.
//
// This makes "no flashing windows" a property of the one backend launch rather
// than a flag that has to be remembered at every descendant spawn site. Restoring
// console python also restores stdout, so the backend announces its port on the
// normal PLOBI_DASHBOARD_READY stdout line and no ready-file side channel is
// needed.

function getVenvSitePackagesEntries(venvRoot) {
  const entries = []

  if (!venvRoot) {
    return entries
  }

  if (IS_WINDOWS) {
    const sitePackages = path.join(venvRoot, 'Lib', 'site-packages')

    if (directoryExists(sitePackages)) {
      entries.push(sitePackages)
    }

    return entries
  }

  const version = (() => {
    try {
      const cfg = fs.readFileSync(path.join(venvRoot, 'pyvenv.cfg'), 'utf8')
      const match = cfg.match(/^version_info\s*=\s*(\d+\.\d+)/im)

      return match ? match[1].trim() : null
    } catch {
      return null
    }
  })()

  if (version) {
    const sitePackages = path.join(venvRoot, 'lib', `python${version}`, 'site-packages')

    if (directoryExists(sitePackages)) {
      entries.push(sitePackages)
    }
  }

  return entries
}

function makeDashboardReadyFile() {
  const dir = path.join(app.getPath('userData'), 'backend-ready')
  fs.mkdirSync(dir, { recursive: true })

  return path.join(dir, `dashboard-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.json`)
}

// resolveGitBinary — locate git.exe on Windows. A fresh installer-driven
// install only has PortableGit under %LOCALAPPDATA%\plobi\git (never on
// PATH), so a bare spawn('git') ENOENTs and self-update checks fail with
// "Couldn't check for updates". Mirror findGitBash: PortableGit first, then
// standard Git-for-Windows locations, then PATH. Cached after first probe.
let _gitBinaryCache = null

function resolveGitBinary() {
  if (_gitBinaryCache) {
    return _gitBinaryCache
  }

  if (!IS_WINDOWS) {
    _gitBinaryCache = findOnPath('git') || 'git'

    return _gitBinaryCache
  }

  const localAppData = process.env.LOCALAPPDATA || ''
  const candidates = []

  if (localAppData) {
    candidates.push(path.join(localAppData, 'plobi', 'git', 'cmd', 'git.exe'))
    candidates.push(path.join(localAppData, 'plobi', 'git', 'bin', 'git.exe'))
  }

  candidates.push(path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Git', 'cmd', 'git.exe'))
  candidates.push(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'cmd', 'git.exe'))

  if (localAppData) {
    candidates.push(path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'))
  }

  _gitBinaryCache = candidates.find(fileExists) || findOnPath('git') || 'git'

  return _gitBinaryCache
}

// resolveGhBinary — locate the GitHub CLI. GUI-launched apps get a minimal PATH
// that omits Homebrew (/opt/homebrew/bin, /usr/local/bin) where `gh` usually
// lives, so a bare spawn('gh') ENOENTs even though `gh` works in the user's
// terminal. Check the common install locations first, then PATH. Cached.
let _ghBinaryCache = null

function resolveGhBinary() {
  if (_ghBinaryCache) {
    return _ghBinaryCache
  }

  const candidates = []

  if (IS_WINDOWS) {
    candidates.push(path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'))

    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'gh.exe'))
    }
  } else {
    const home = app.getPath('home')
    candidates.push('/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh', path.join(home, '.local', 'bin', 'gh'))
  }

  _ghBinaryCache = candidates.find(fileExists) || findOnPath('gh') || 'gh'

  return _ghBinaryCache
}

function recentPlobiLog() {
  return plobiLog.slice(-20).join('\n')
}

// ─── Self-update (git-pull against the running backend's plobi root) ──────

function readDesktopUpdateConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DESKTOP_UPDATE_CONFIG_PATH, 'utf8'))
    const branch = typeof parsed?.branch === 'string' ? parsed.branch.trim() : ''

    return { branch: branch || DEFAULT_UPDATE_BRANCH }
  } catch {
    return { branch: DEFAULT_UPDATE_BRANCH }
  }
}

// Atomic file write: temp + rename (atomic on all platforms). Prevents
// partial writes on crash/power loss that corrupt JSON config files.
function writeFileAtomic(targetPath, data, encoding?: BufferEncoding) {
  const tmp = targetPath + '.tmp'
  fs.writeFileSync(tmp, data, encoding)
  fs.renameSync(tmp, targetPath)
}

function writeDesktopUpdateConfig(config) {
  fs.mkdirSync(path.dirname(DESKTOP_UPDATE_CONFIG_PATH), { recursive: true })
  writeFileAtomic(DESKTOP_UPDATE_CONFIG_PATH, JSON.stringify(config, null, 2))
}

// ─── Main-window geometry persistence (window-state.json) ──────────────────

function readWindowState() {
  try {
    return sanitizeWindowState(JSON.parse(fs.readFileSync(DESKTOP_WINDOW_STATE_PATH, 'utf8')))
  } catch {
    return null
  }
}

// Persist the window's restored (non-maximized) bounds plus its maximized flag.
// getNormalBounds() keeps the pre-maximize size, so un-maximizing next session
// lands back where the user actually sized the window.
function persistWindowState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) {
    return
  }

  try {
    const { x, y, width, height } = mainWindow.getNormalBounds()
    fs.mkdirSync(path.dirname(DESKTOP_WINDOW_STATE_PATH), { recursive: true })
    // Merge rather than overwrite: the tray/autostart flags live in this same
    // file (it is the desktop's one settings document), and a resize must not
    // delete them.
    writeFileAtomic(
      DESKTOP_WINDOW_STATE_PATH,
      JSON.stringify({ ...readWindowStateFileRaw(), x, y, width, height, isMaximized: mainWindow.isMaximized() }, null, 2)
    )
  } catch (err) {
    rememberLog(`[window-state] persist failed: ${err?.message || err}`)
  }
}

// resized/moved fire many times mid-drag on Linux; debounce to one write.
const schedulePersistWindowState = debounce(persistWindowState, 250)

// ─── Desktop shell settings (tray + autostart) ─────────────────────────────
// These flags ride in window-state.json alongside the geometry — same file,
// same read/write shape as every other desktop preference, so there is no
// second settings store to keep in sync. The policy (defaults, merge rules) is
// pure and unit-tested in desktop-shell.ts.

function readWindowStateFileRaw() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DESKTOP_WINDOW_STATE_PATH, 'utf8'))

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readShellSettingsState() {
  return readShellSettings(readWindowStateFileRaw())
}

function writeShellSettings(patch) {
  try {
    fs.mkdirSync(path.dirname(DESKTOP_WINDOW_STATE_PATH), { recursive: true })
    writeFileAtomic(DESKTOP_WINDOW_STATE_PATH, JSON.stringify(mergeShellSettings(readWindowStateFileRaw(), patch), null, 2), 'utf8')
  } catch (err) {
    rememberLog(`[shell] write settings failed: ${err?.message || err}`)
  }
}

// Dev checkouts have no installer to own "launch at login", so the tray toggle
// drops a hidden-window WScript launcher in the user's Startup folder instead —
// the same pattern as the existing chatlog / bezel autostart scripts. Packaged
// builds register with the OS through app.setLoginItemSettings.
const STARTUP_FOLDER = IS_WINDOWS
  ? path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  : null

const DEV_DESKTOP_AUTOSTART_PATH = STARTUP_FOLDER ? path.join(STARTUP_FOLDER, DEV_AUTOSTART_FILENAME) : null
// `npm run dev` brings up both the Vite dev server (5174) and Electron, which
// is exactly how the desktop is started by hand. Run it through cmd so PATH
// resolution of npm.cmd matches the user's shell.
const DEV_DESKTOP_COMMAND = 'cmd /c npm run dev'

/**
 * Make the OS-side autostart artifacts match `enabled`. Safe to call on every
 * launch: writing the script is idempotent, so a launcher deleted by hand while
 * the setting is still ON comes back on the next boot.
 */
function syncAutostartArtifacts(enabled) {
  if (IS_PACKAGED) {
    try {
      app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] })
      rememberLog(`[autostart] login item openAtLogin=${enabled}`)
    } catch (err) {
      rememberLog(`[autostart] setLoginItemSettings failed: ${err?.message || err}`)
    }

    return
  }

  if (!IS_WINDOWS || !DEV_DESKTOP_AUTOSTART_PATH) {
    rememberLog('[autostart] dev-mode autostart is Windows-only; skipped')

    return
  }

  try {
    if (enabled) {
      fs.mkdirSync(path.dirname(DEV_DESKTOP_AUTOSTART_PATH), { recursive: true })
      fs.writeFileSync(
        DEV_DESKTOP_AUTOSTART_PATH,
        buildDevAutostartScript({
          workingDirectory: APP_ROOT,
          command: DEV_DESKTOP_COMMAND,
          environment: { PLOBI_DESKTOP_START_HIDDEN: '1' }
        }),
        'utf8'
      )
      rememberLog(`[autostart] dev launcher written: ${DEV_DESKTOP_AUTOSTART_PATH}`)
    } else if (fs.existsSync(DEV_DESKTOP_AUTOSTART_PATH)) {
      fs.rmSync(DEV_DESKTOP_AUTOSTART_PATH, { force: true })
      rememberLog(`[autostart] dev launcher removed: ${DEV_DESKTOP_AUTOSTART_PATH}`)
    }
  } catch (err) {
    rememberLog(`[autostart] dev launcher write failed: ${err?.message || err}`)
  }
}

/** Tray toggle → persist the preference, then make the OS agree with it. */
function applyAutostart(enabled) {
  writeShellSettings({ openAtLogin: enabled })
  syncAutostartArtifacts(enabled)
  // Re-read from disk so a failed write shows up as the checkbox flipping back
  // instead of the menu claiming a setting that was never saved.
  refreshTrayMenu()
}

// Match the backend's source resolution but bias toward a real git checkout.
// Dev → SOURCE_REPO_ROOT. Packaged/CLI install → ACTIVE_PLOBI_ROOT.
// PLOBI_DESKTOP_PLOBI_ROOT always wins so devs can pin a worktree.
function resolveUpdateRoot() {
  const candidates = [
    process.env.PLOBI_DESKTOP_PLOBI_ROOT && path.resolve(process.env.PLOBI_DESKTOP_PLOBI_ROOT),
    !IS_PACKAGED && isPlobiSourceRoot(SOURCE_REPO_ROOT) ? SOURCE_REPO_ROOT : null,
    isPlobiSourceRoot(ACTIVE_PLOBI_ROOT) ? ACTIVE_PLOBI_ROOT : null
  ].filter(Boolean)

  return candidates.find(c => directoryExists(path.join(c, '.git'))) || candidates[0] || ACTIVE_PLOBI_ROOT
}

// ─── A route out for git children (root fix for the update check) ───────────
//
// `session.setProxy()` teaches **Chromium** how to leave this machine
// (egress-proxy.ts). A spawned `git` is not Chromium: it gets whatever
// environment we hand it and has to route itself. On a machine whose direct
// egress to github.com is intercepted (直连官方源被本机代理拦) and whose GUI
// environment carries no proxy variables, that child dies with
// `Failed to connect to github.com:443` — and the About panel can only say
// "We couldn't reach the update server" (it even receives the real reason and
// drops it; see about-settings.tsx).
//
// One reading, several renderings (裁定 94): nothing here DECIDES routing. It
// only translates an answer that already exists into `http_proxy`-shaped env
// vars, in this order —
//   1. explicit override   PLOBI_GIT_PROXY / PLOBI_DESKTOP_GIT_PROXY
//   2. already-all-there   the launcher's own env wins; we never overwrite it
//   3. the egress table    desktopProxyConfig(view).proxyRules
//   4. the OS's answer     session.resolveProxy() (covers WinINET/system)
//   5. direct              no proxy env at all
// Cached for a few minutes because resolveProxy() and the backend poll both
// cost a round trip, and every git child would otherwise repeat them.

const GIT_PROXY_CACHE_MS = 5 * 60_000
let gitProxyCache: { at: number; url: string | null } | null = null
let gitProxyInFlight: Promise<string | null> | null = null

function explicitGitProxyOverride(): string | null {
  const raw = process.env.PLOBI_GIT_PROXY || process.env.PLOBI_DESKTOP_GIT_PROXY

  return raw && raw.trim() ? raw.trim() : null
}

async function resolveGitProxyUrlUncached(): Promise<string | null> {
  const override = explicitGitProxyOverride()

  if (override) {
    return override
  }

  // The launcher already gave us a route (a terminal that exported
  // https_proxy=…). Respect it rather than substituting a second opinion.
  if (hasProxyEnv(process.env as any)) {
    return null
  }

  const egressAnswer: any = egressObservation?.answer
  const view = egressAnswer?.desktop_proxy ?? null
  const fromTable = proxyFromProxyRules(desktopProxyConfig(view).proxyRules)

  if (fromTable) {
    return fromTable
  }

  try {
    // What Chromium would use for this exact host — includes the machine's own
    // system/WinINET proxy settings, which git cannot read by itself.
    const answer = await session.defaultSession.resolveProxy(OFFICIAL_REPO_HTTPS_URL)

    return parseChromiumProxyResult(answer)
  } catch (err) {
    rememberLog(`[git-proxy] resolveProxy failed: ${String((err as Error)?.message || err)}`)

    return null
  }
}

async function resolveGitProxyUrl(): Promise<string | null> {
  const now = Date.now()

  if (gitProxyCache && now - gitProxyCache.at < GIT_PROXY_CACHE_MS) {
    return gitProxyCache.url
  }

  if (!gitProxyInFlight) {
    gitProxyInFlight = resolveGitProxyUrlUncached()
      .then(url => {
        gitProxyCache = { at: Date.now(), url }

        return url
      })
      .finally(() => {
        gitProxyInFlight = null
      })
  }

  return gitProxyInFlight
}

async function runGit(args, options: any = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const proxyUrl = await resolveGitProxyUrl()
  const proxyEnv = proxyUrl ? proxyUrlToGitEnv(proxyUrl) : {}

  return new Promise((resolve, reject) => {
    const child = spawn(
      resolveGitBinary(),
      IS_WINDOWS ? ['-c', 'windows.appendAtomically=false', ...args] : args,
      hiddenWindowsChildOptions({
        cwd: options.cwd,
        env: {
          ...process.env,
          ...(proxyEnv as any),
          ...((options.env || {}) as any),
          GIT_TERMINAL_PROMPT: '0'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      })
    )

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => {
      const text = chunk.toString()
      stdout += text
      options.onLine?.('stdout', text)
    })
    child.stderr.on('data', chunk => {
      const text = chunk.toString()
      stderr += text
      options.onLine?.('stderr', text)
    })
    child.once('error', reject)
    child.once('exit', code => resolve({ code, stdout, stderr }))
  })
}

const firstLine = text => (text || '').split('\n').find(Boolean) || ''

async function getOriginUrl(updateRoot) {
  const origin = await runGit(['remote', 'get-url', 'origin'], { cwd: updateRoot })

  return origin.code === 0 ? origin.stdout.trim() : ''
}

function emitUpdateProgress(payload) {
  const merged = { stage: 'idle', message: '', percent: null, error: null, ...payload, at: Date.now() }
  rememberLog(`[updates] ${merged.stage}: ${merged.message || merged.error || ''}`)

  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('plobi:updates:progress', merged)
  }
}

// Self-heal the tracked update branch: if origin no longer publishes it (e.g.
// bb/gui was merged into main and deleted), fall back to main and persist so
// every later check/apply follows main — no manual flip, even for already-
// installed clients. Read-only ls-remote probe; only flips on a definitive
// "ref absent" (exit 2), never on a transient network error, so a flaky
// connection can't strand a user on the wrong branch.
async function resolveHealedBranch(updateRoot, branch) {
  if (!branch || branch === 'main') {
    return branch || 'main'
  }

  const originUrl = await getOriginUrl(updateRoot)
  const remote = isOfficialSshRemote(originUrl) ? OFFICIAL_REPO_HTTPS_URL : 'origin'
  const probe = await runGit(['ls-remote', '--exit-code', '--heads', remote, branch], { cwd: updateRoot })

  if (probe.code !== 2) {
    return branch
  }

  rememberLog(`[updates] origin/${branch} is gone (merged?); falling back to main`)
  const config = readDesktopUpdateConfig()

  if (config.branch !== 'main') {
    writeDesktopUpdateConfig({ ...config, branch: 'main' })
  }

  return 'main'
}

async function checkUpdates() {
  const updateRoot = resolveUpdateRoot()
  let { branch } = readDesktopUpdateConfig()
  const gitDir = path.join(updateRoot, '.git')

  // 面向用户的安装版只跟 release 安装包更新，不查 git。
  // 打包后的后端住在一份 shallow 检出里（$PLOBI_HOME/plobi-agent）：`git fetch`
  // 一移动远端 tip，HEAD 就「落后」了，而清掉它只能靠开发者手工 ff —— 用户点不动。
  // 留着这条通道，等于给用户挂一个永远消不掉的红点。
  if (IS_PACKAGED) {
    return {
      supported: false,
      reason: 'release-channel-only',
      message: 'This build ships as an installer — updates arrive through the release channel.',
      plobiRoot: updateRoot,
      branch
    }
  }

  if (!directoryExists(gitDir)) {
    return {
      supported: false,
      reason: 'not-a-git-checkout',
      message: `${updateRoot} isn't a git checkout — desktop self-update only runs against a source install.`,
      plobiRoot: updateRoot,
      branch
    }
  }

  branch = await resolveHealedBranch(updateRoot, branch)
  const originUrl = await getOriginUrl(updateRoot)

  if (isOfficialSshRemote(originUrl)) {
    const git = args => runGit(args, { cwd: updateRoot }).then(r => r.stdout.trim())

    const [currentSha, target, dirtyStr, currentBranch] = await Promise.all([
      git(['rev-parse', 'HEAD']),
      runGit(['ls-remote', OFFICIAL_REPO_HTTPS_URL, `refs/heads/${branch}`], { cwd: updateRoot }),
      git(['status', '--porcelain']),
      git(['rev-parse', '--abbrev-ref', 'HEAD'])
    ])

    const targetSha = firstLine(target.stdout).split(/\s+/)[0] || ''

    if (target.code !== 0 || !targetSha) {
      return {
        supported: true,
        branch,
        error: 'fetch-failed',
        message: firstLine(target.stderr) || 'git ls-remote failed.',
        plobiRoot: updateRoot,
        fetchedAt: Date.now()
      }
    }

    return {
      supported: true,
      branch,
      currentBranch,
      behind: currentSha && currentSha === targetSha ? 0 : 1,
      currentSha,
      targetSha,
      commits: [],
      dirty: dirtyStr.length > 0,
      plobiRoot: updateRoot,
      fetchedAt: Date.now()
    }
  }

  const fetched = await runGit(['fetch', '--quiet', 'origin', branch], { cwd: updateRoot })

  if (fetched.code !== 0) {
    return {
      supported: true,
      branch,
      error: 'fetch-failed',
      message: firstLine(fetched.stderr) || 'git fetch failed.',
      plobiRoot: updateRoot,
      fetchedAt: Date.now()
    }
  }

  const git = args => runGit(args, { cwd: updateRoot }).then(r => r.stdout.trim())

  const [currentSha, targetSha, dirtyStr, currentBranch, shallowStr, mergeBaseStr] = await Promise.all([
    git(['rev-parse', 'HEAD']),
    git(['rev-parse', `origin/${branch}`]),
    git(['status', '--porcelain']),
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['rev-parse', '--is-shallow-repository']),
    // merge-base exits non-zero with empty stdout when HEAD shares no common
    // ancestor with the freshly fetched tip — exactly the shallow-clone case.
    git(['merge-base', 'HEAD', `origin/${branch}`])
  ])

  const isShallow = shallowStr === 'true'
  const hasMergeBase = Boolean(mergeBaseStr)

  // Only enumerate the commit count when it is meaningful. On a shallow checkout
  // with no merge-base, `rev-list --count` walks the entire remote ancestry
  // (thousands of commits, see #51922) and resolveBehindCount discards the
  // result anyway in favour of a SHA compare — so skip the expensive query.
  const countStr = shouldCountCommits({ isShallow, hasMergeBase })
    ? await git(['rev-list', `HEAD..origin/${branch}`, '--count'])
    : ''

  const behind = resolveBehindCount({
    countStr,
    currentSha,
    targetSha,
    isShallow,
    hasMergeBase
  })

  const commits = behind > 0 ? await readCommitLog(updateRoot, branch) : []

  return {
    supported: true,
    branch,
    currentBranch,
    behind,
    currentSha,
    targetSha,
    commits,
    dirty: dirtyStr.length > 0,
    plobiRoot: updateRoot,
    fetchedAt: Date.now()
  }
}

async function readCommitLog(cwd, branch) {
  const SEP = '\x1f'
  const REC = '\x1e'

  const { stdout } = await runGit(
    ['log', `HEAD..origin/${branch}`, `--pretty=format:%H${SEP}%s${SEP}%an${SEP}%at${REC}`, '-n', '40'],
    { cwd }
  )

  return stdout
    .split(REC)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [sha, summary, author, at] = line.split(SEP)

      return { sha, summary, author, at: Number.parseInt(at, 10) * 1000 }
    })
}

let updateInFlight = false

// Set to true when the desktop is about to quit so a detached swap/install/
// uninstall script can take over. On macOS, app.quit() closes windows but
// window-all-closed deliberately keeps the process alive (standard Electron
// macOS convention). Without this flag the process never exits — the detached
// hand-off script spins its PID-wait for the full timeout, and the user sees a
// blank app with no window (and an uninstall that appears to do nothing). When
// set, window-all-closed calls app.quit() on every platform so the process
// actually dies and the hand-off script can proceed immediately.
let isQuittingForHandoff = false

// Set when the user really means to quit (tray "Quit Plobi", or any app.quit()
// path — see the before-quit handler). Without it the close handler would just
// re-hide the window and the app would be unquittable. Typed loosely because
// main.ts is the untyped Electron entry; the decision itself lives in the pure,
// unit-tested shouldHideOnClose() / shouldQuitOnAllWindowsClosed() helpers.
let isQuittingByUser = false

// WP-QUIT-CLEAN (11-05): the quit gate every spawn path shares.
//
// Measured in desktop.log (quit → backend 'exit' → `[boot] Starting`): `before-quit` kills the
// backend, the renderer sees the socket die and re-dials `plobi:connection` → `ensureBackend` →
// `startPlobi` → a *new* backend is spawned while the app is on its way out. The tree-kill has
// already run, so that child is never stopped by us and survives as an orphan holding the port.
// The three spawn entries therefore ask this one question instead of each growing its own copy.
const QUITTING_START_REFUSED = 'Plobi is quitting; refusing to start another backend'

function assertNotQuitting(): void {
  if (isQuittingByUser) {
    throw new Error(QUITTING_START_REFUSED)
  }
}

// Cold-boot straight into the tray when the OS launcher (packaged: --hidden) or
// the dev Startup script (PLOBI_DESKTOP_START_HIDDEN=1) asks for it.
const START_HIDDEN = startHiddenFromLaunch({ argv: process.argv, env: process.env })

// Resolve the staged updater binary. The Tauri installer copies itself to
// PLOBI_HOME/plobi-setup.exe on a successful install (see
// apps/bootstrap-installer paths::copy_self_to_plobi_home). That binary owns
// ALL repo mutation — running `plobi update` + rebuilding the desktop — so
// the desktop never touches its own bits while running. Returns null when the
// updater isn't staged (e.g. a dev/source run that never went through the
// installer); callers degrade gracefully.
function resolveUpdaterBinary() {
  const name = IS_WINDOWS ? 'plobi-setup.exe' : 'plobi-setup'
  const candidate = path.join(PLOBI_HOME, name)

  return fileExists(candidate) ? candidate : null
}

function repairMacUpdaterHelper(updater) {
  if (!IS_MAC || !updater) {
    return
  }

  try {
    execFileSync('/usr/bin/xattr', ['-cr', updater], { stdio: 'ignore' })
  } catch (err) {
    rememberLog(`[updates] macOS updater helper quarantine repair skipped: ${err.message}`)
  }

  try {
    execFileSync('/usr/bin/codesign', ['--verify', updater], { stdio: 'ignore' })

    return
  } catch {
    // Unsigned or invalid helper. Apply a local ad-hoc signature so Gatekeeper
    // does not block the staged updater before it can run.
  }

  try {
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', updater], { stdio: 'ignore' })
    rememberLog('[updates] repaired macOS updater helper signature')
  } catch (err) {
    rememberLog(`[updates] macOS updater helper signature repair skipped: ${err.message}`)
  }
}

// Path to the venv shim whose lock decides whether `plobi update` can write
// fresh entry points. On Windows this is the file the running backend
// `plobi.exe` holds open; on POSIX it's never mandatory-locked.
function venvPlobiShimPath(updateRoot) {
  return IS_WINDOWS
    ? path.join(updateRoot, 'venv', 'Scripts', 'plobi.exe')
    : path.join(updateRoot, 'venv', 'bin', 'plobi')
}

// Best-effort lock probe mirroring the Rust updater's is_locked(): a running
// .exe on Windows refuses an O_RDWR open with a sharing violation. On POSIX
// this practically always succeeds (no mandatory locking), so it returns false
// — correct, since the shim-contention brick is Windows-only.
function isShimLocked(shimPath) {
  if (!IS_WINDOWS) {
    return false
  }

  let fd

  try {
    fd = fs.openSync(shimPath, 'r+')

    return false
  } catch (err) {
    // ENOENT ⇒ not there ⇒ nothing locking it. Anything else (EBUSY/EPERM/
    // EACCES) on Windows means a live handle holds it.
    return err && err.code !== 'ENOENT'
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        void 0
      }
    }
  }
}

// Force-kill the entire process TREE rooted at each PID. Node's child.kill()
// only signals the direct child, so on Windows a backend `plobi.exe` that
// spawned its own grandchildren (a `plobi` REPL, a pty terminal session, the
// gateway) would survive and keep the venv shim locked. taskkill /T /F reaps
// the whole tree synchronously. Windows-only: this is called solely from the
// Windows shim-unlock path, and the backend is NOT spawned detached (so it's
// not a process-group leader — a POSIX negative-pgid kill would be meaningless
// here anyway). POSIX teardown stays with the existing before-quit SIGTERM.
function forceKillProcessTree(pid) {
  if (!IS_WINDOWS) {
    return
  }

  if (!Number.isInteger(pid) || pid <= 0) {
    return
  }

  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], hiddenWindowsChildOptions({ stdio: 'ignore' }))
  } catch {
    // Already gone, or no permission — best effort; the unlock wait below is
    // the real gate.
  }
}

// Before handing off the update on Windows, the desktop MUST stop every backend
// it spawned and WAIT for the venv shim to actually unlock. The old code did
// `plobiProcess.kill('SIGTERM')` + `app.quit()` fire-and-forget: SIGTERM on
// Windows doesn't reap the backend's grandchildren, and quit didn't wait for
// teardown, so the updater raced a still-locked `plobi.exe`, the quarantine
// rename failed, uv's `pip install` hit "Access is denied", and the git path
// bailed into a full ZIP re-download that ALSO couldn't write the locked shim —
// a half-applied install (ryanc's update.log). Here we tree-kill the primary +
// pool backends and poll the shim until it's writable (or a bounded timeout),
// so by the time we spawn the updater the lock is genuinely gone.
//
// Windows-only: the venv-shim mandatory lock is a Windows phenomenon. On
// macOS/Linux there's no REPLACE-on-running-exe block, the existing before-quit
// SIGTERM + app.quit() teardown already works (the macOS path is flawless), and
// aggressively SIGKILL-ing the backend here would be an untested behavior change
// for no benefit. So we no-op off Windows and leave that path exactly as it was.
async function releaseBackendLockForUpdate(updateRoot) {
  return releaseBackendLock(updateRoot, 'updates')
}

// Shared backend teardown + venv-shim unlock wait. Used by BOTH the self-update
// hand-off and the desktop uninstaller — they have the identical Windows
// problem: the desktop's backend (and the grandchildren IT spawned — a plobi
// REPL, a pty terminal, the gateway) keep `plobi.exe` and other files in the
// venv mandatory-locked, so any in-place replace/delete of the install tree
// races a live handle and half-fails (#37532). We tree-kill every backend PID
// the desktop owns, then poll the shim until it's genuinely writable.
//
// `tag` only flavors the log lines. No-op off Windows (POSIX has no mandatory
// locks — the before-quit SIGTERM + the cleanup script's own PID-wait suffice).
async function releaseBackendLock(updateRoot, tag) {
  if (!IS_WINDOWS) {
    return { unlocked: true }
  }

  // Collect every backend PID the desktop owns: primary window backend + pool.
  const pids = []

  if (plobiProcess && Number.isInteger(plobiProcess.pid)) {
    pids.push(plobiProcess.pid)
  }

  for (const entry of backendPool.values()) {
    if (entry.process && Number.isInteger(entry.process.pid)) {
      pids.push(entry.process.pid)
    }
  }

  // Graceful first (lets Python flush), then tree-kill to catch grandchildren.
  if (plobiProcess && !plobiProcess.killed) {
    try {
      plobiProcess.kill('SIGTERM')
    } catch {
      void 0
    }
  }

  stopAllPoolBackends()

  for (const pid of pids) {
    forceKillProcessTree(pid)
  }

  const shim = venvPlobiShimPath(updateRoot)
  const deadlineMs = Date.now() + 15000

  while (Date.now() < deadlineMs) {
    if (!isShimLocked(shim)) {
      rememberLog(`[${tag}] venv shim unlocked; safe to proceed`)

      return { unlocked: true }
    }

    // A supervised backend can respawn between kill and check (grandchildren,
    // pool entries registered mid-teardown). Re-collect and re-kill each pass
    // instead of trusting the initial sweep.
    const stragglers = []

    if (plobiProcess && Number.isInteger(plobiProcess.pid)) {
      stragglers.push(plobiProcess.pid)
    }

    for (const entry of backendPool.values()) {
      if (entry.process && Number.isInteger(entry.process.pid)) {
        stragglers.push(entry.process.pid)
      }
    }

    for (const pid of stragglers) {
      forceKillProcessTree(pid)
    }

    await new Promise(r => setTimeout(r, 300))
  }

  // Do NOT proceed past a held lock: handing off to the updater while another
  // process (a second desktop window, a user terminal, an unkillable child)
  // still maps the venv's files guarantees a half-updated venv — the updater's
  // dependency sync dies on access-denied partway through uninstalls, leaving
  // imports broken (the July 2026 brotlicffi/_sodium.pyd incidents). Failing
  // the update loudly and keeping the app running is strictly better than a
  // bricked install that needs manual venv surgery.
  rememberLog(
    `[${tag}] venv shim still locked after 15s; aborting hand-off (something outside this app holds the venv)`
  )

  return { unlocked: false }
}

// applyUpdates — hand off to the installer's --update flow, then exit.
//
// The desktop is a pure consumer: it does NOT git pull / pip install / rebuild
// itself (the old open-coded git dance lived here and drifted from
// `plobi update`). Instead we spawn the staged Plobi-Setup binary with
// --update and quit, so it can run `plobi update` (which refuses while we
// hold the venv shim) and rebuild the desktop with our exe already gone.
//
// Detection (checkUpdates / commit changelog / "N behind") stays in the UI;
// only this apply action changed.
async function applyUpdates(opts = {}) {
  if (updateInFlight) {
    throw new Error('An update is already in progress.')
  }

  updateInFlight = true

  try {
    const updater = resolveUpdaterBinary()

    if (!updater && !IS_WINDOWS) {
      // macOS/Linux drag-install: no staged Tauri plobi-setup. Unlike Windows
      // (where a venv-shim file lock forces the quit→hand-off→rebuild dance),
      // there's no mandatory file locking here, so the desktop can drive the
      // whole update itself: `plobi update` (backend) + `plobi desktop
      // --build-only` (OS-aware GUI rebuild), then swap the running .app bundle
      // with the freshly built one and relaunch.
      return await applyUpdatesPosixInApp(opts)
    }

    if (!updater) {
      // No staged updater binary — this is a CLI-installed user (they ran
      // `plobi desktop`, never the Tauri installer that self-copies
      // plobi-setup.exe into PLOBI_HOME). They DO have a working `plobi`
      // on PATH / in the venv, so the correct path is the one-liner in their
      // native medium. We show the EXACT command, branch-pinned to the
      // checkout they're on — bare `plobi update` defaults to main and would
      // silently switch a bb/gui (or any non-main) install off-branch. Mirror
      // the GUI button's contract: append --branch <current> for non-main
      // checkouts, keep it bare for main so the card stays clean.
      const updateRoot = resolveUpdateRoot()
      let command = 'plobi update'

      try {
        const head = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: updateRoot })
        const current = (head.stdout || '').trim()

        if (head.code === 0 && current && current !== 'HEAD') {
          const branch = await resolveHealedBranch(updateRoot, current)

          if (branch !== 'main') {
            command = `plobi update --branch ${branch}`
          }
        }
      } catch {
        // Best-effort: fall back to bare `plobi update` if branch detection fails.
      }

      rememberLog(`[updates] no staged updater; surfacing manual \`${command}\` for CLI install at ${updateRoot}`)
      emitUpdateProgress({ stage: 'manual', message: command, percent: null })

      return { ok: true, manual: true, command, plobiRoot: updateRoot }
    }

    emitUpdateProgress({
      stage: 'restart',
      message:
        'Updating Plobi — this window will close and the updater will open. Don’t reopen Plobi yourself; it restarts automatically when the update finishes.',
      percent: 100
    })
    repairMacUpdaterHelper(updater)

    const updateRoot = resolveUpdateRoot()
    const { branch: configuredBranch } = readDesktopUpdateConfig()
    const branch = await resolveHealedBranch(updateRoot, configuredBranch || DEFAULT_UPDATE_BRANCH)
    const updaterArgs = ['--update', '--branch', branch]
    const targetApp = IS_MAC ? runningAppBundle() : null

    if (targetApp) {
      updaterArgs.push('--target-app', targetApp)
    }

    const venvBin = path.join(updateRoot, 'venv', IS_WINDOWS ? 'Scripts' : 'bin')

    // Stop our own backend(s) and wait for the venv shim to unlock BEFORE we
    // spawn the updater. Without this the updater races a still-locked
    // plobi.exe (held by the backend child / its grandchildren) and the update
    // bricks. See releaseBackendLockForUpdate for the full failure analysis.
    const lock = await releaseBackendLockForUpdate(updateRoot)

    if (!lock.unlocked) {
      // Something OUTSIDE this app holds the venv (a second window, a user
      // terminal running plobi, an unkillable child). Handing off anyway
      // guarantees a half-updated venv — abort loudly instead and let the
      // user close the holder and retry. Restart our own backend so the app
      // keeps working after the failed attempt.
      const message =
        'Update aborted: another process is holding the Plobi install open ' +
        '(a second Plobi window or a terminal running plobi?). Close it and retry.'

      emitUpdateProgress({ stage: 'error', message, percent: null })
      startPlobi().catch(() => {})

      return { ok: false, error: message }
    }

    // Detached so the updater outlives this process — it needs us GONE before
    // `plobi update` will run (the venv shim is locked while we live).
    const child = spawn(updater, updaterArgs, {
      cwd: PLOBI_HOME,
      env: {
        ...process.env,
        PLOBI_HOME,
        PATH: pathWithPlobiManagedNode(venvBin)
      },
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })

    child.unref()

    // Write the update-in-progress marker IMMEDIATELY — before the 2.5s
    // quit dwell. The Tauri updater won't write its own marker for several
    // seconds (window init + manifest), and during that gap our renderer
    // can reconnect and spawn a fresh backend that re-locks .pyd files in
    // the venv. By writing the marker ourselves the renderer's
    // waitForUpdateToFinish() gate sees a live update and parks instead.
    // The updater overwrites this with its own PID later; same format.
    if (Number.isInteger(child.pid)) {
      writeUpdateMarker(PLOBI_HOME, child.pid)
    }

    rememberLog(`[updates] launched updater: ${updater} ${updaterArgs.join(' ')}; exiting desktop to release venv shim`)

    // Linger on the "updating — don't reopen" overlay long enough for the user
    // to actually read it (and to bridge the gap until the updater's own window
    // appears), THEN quit to release the venv shim. The updater rebuilds and
    // relaunches us when it's done. (#50419 — a 600ms quit looked like a crash
    // and lured users into the #50238 relaunch loop.)
    isQuittingForHandoff = true
    setTimeout(() => {
      app.quit()
    }, UPDATE_HANDOFF_DWELL_MS)

    return { ok: true, handedOff: true, updater }
  } finally {
    updateInFlight = false
  }
}

async function handOffWindowsBootstrapRecovery(reason) {
  if (!IS_WINDOWS || !IS_PACKAGED) {
    return false
  }

  const updater = resolveUpdaterBinary()

  if (!updater) {
    return false
  }

  const updateRoot = resolveUpdateRoot()
  const { branch: configuredBranch } = readDesktopUpdateConfig()

  const branch = directoryExists(path.join(updateRoot, '.git'))
    ? await resolveHealedBranch(updateRoot, configuredBranch || DEFAULT_UPDATE_BRANCH)
    : configuredBranch || DEFAULT_UPDATE_BRANCH

  const venvBin = path.join(updateRoot, 'venv', IS_WINDOWS ? 'Scripts' : 'bin')
  const venvPlobi = path.join(venvBin, IS_WINDOWS ? 'plobi.exe' : 'plobi')
  const venvPython = path.join(venvBin, IS_WINDOWS ? 'python.exe' : 'python')

  // Choose the gentle in-place --update when ANY real-install signal is present,
  // not just the `plobi.exe` console-script shim. That shim is generated at the
  // END of venv setup and is absent in exactly the interrupted/quarantined states
  // this recovery exists to heal — gating on it alone forced the destructive
  // --repair (full venv recreate) and drove reinstall loops. The venv interpreter
  // and the bootstrap-complete marker are present earlier and are better signals.
  const haveRealInstall =
    fileExists(venvPython) || fileExists(venvPlobi) || fileExists(path.join(updateRoot, '.plobi-bootstrap-complete'))

  const updaterArgs = haveRealInstall ? ['--update', '--branch', branch] : ['--repair', '--branch', branch]

  await releaseBackendLockForUpdate(updateRoot)

  const child = spawn(updater, updaterArgs, {
    cwd: PLOBI_HOME,
    env: {
      ...process.env,
      PLOBI_HOME,
      PATH: pathWithPlobiManagedNode(venvBin)
    },
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  })

  child.unref()

  // Same marker pre-write as applyUpdates — see comment there. The recovery
  // hand-off has the same window where the renderer can respawn a backend
  // before the updater writes its own marker.
  if (Number.isInteger(child.pid)) {
    writeUpdateMarker(PLOBI_HOME, child.pid)
  }

  rememberLog(
    `[bootstrap] handed off ${reason} recovery to updater: ${updater} ${updaterArgs.join(' ')}; exiting desktop to release app.asar`
  )
  // Same dwell as the in-app update hand-off (#50419): give the updater's
  // window time to appear before we vanish, so the recovery doesn't look like
  // a crash and provoke a mid-recovery relaunch.
  isQuittingForHandoff = true
  setTimeout(() => {
    app.quit()
  }, UPDATE_HANDOFF_DWELL_MS)

  return true
}

// Resolve the plobi CLI to drive an in-app update: prefer the venv shim in
// the install we're updating, fall back to `plobi` on PATH.
function resolvePlobiCliBinary(updateRoot) {
  const venvPlobi = path.join(updateRoot, 'venv', 'bin', 'plobi')

  if (fileExists(venvPlobi)) {
    return venvPlobi
  }

  return findOnPath('plobi') || null
}

// Spawn a command and stream each output line to the update progress channel.
function runStreamedUpdate(command, args, { cwd, env, stage }: any = {}) {
  return new Promise(resolve => {
    let child

    try {
      child = spawn(
        command,
        args,
        hiddenWindowsChildOptions({
          cwd,
          env: { ...dedupeEnvKeys(process.env), ...(env || {}) },
          stdio: ['ignore', 'pipe', 'pipe']
        })
      )
    } catch (err) {
      resolve({ code: 1, error: err.message })

      return
    }

    const emitLines = chunk => {
      for (const line of chunk.toString().split('\n')) {
        const trimmed = line.trim()

        if (trimmed) {
          emitUpdateProgress({ stage, message: trimmed, percent: null })
        }
      }
    }

    child.stdout.on('data', emitLines)
    child.stderr.on('data', emitLines)
    child.once('error', err => resolve({ code: 1, error: err.message }))
    child.once('exit', code => resolve({ code }))
  })
}

// The running app's .app bundle (packaged macOS): execPath is
// <App>.app/Contents/MacOS/<exe>; climb three levels to the bundle root.
function runningAppBundle() {
  if (!IS_MAC) {
    return null
  }

  let dir = path.dirname(app.getPath('exe')) // .../Contents/MacOS

  for (let i = 0; i < 2; i++) {
    dir = path.dirname(dir)
  } // -> .../X.app

  return dir.endsWith('.app') ? dir : null
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

// macOS/Linux in-app update: backend (`plobi update`) + OS-aware GUI rebuild
// (`plobi desktop --build-only`), then atomically swap the running .app bundle
// with the freshly built one and relaunch. Degrades to "backend updated,
// restart to load the new GUI" if the swap can't be performed.
async function applyUpdatesPosixInApp(opts: any) {
  const updateRoot = resolveUpdateRoot()
  const plobi = resolvePlobiCliBinary(updateRoot)

  if (!plobi) {
    emitUpdateProgress({ stage: 'manual', message: 'plobi update', percent: null })

    return { ok: true, manual: true, command: 'plobi update', plobiRoot: updateRoot }
  }

  // Put the Plobi-managed Node and the venv on PATH so `plobi desktop`'s
  // npm build can find them on a machine with no system Node. Windows portable
  // Node lives directly under %LOCALAPPDATA%\plobi\node, not node\bin.
  const env: Record<string, string> = {
    PLOBI_HOME,
    PATH: pathWithPlobiManagedNode(path.join(updateRoot, 'venv', 'bin'))
  }

  // `plobi update` reaps stale `plobi serve` backends (a code update
  // leaves the running process serving old Python against the freshly-updated
  // JS bundle). But OUR backend is one of those processes, and killing it
  // mid-update produces the boot→kill→crash loop in #37532 — the desktop
  // already restarts its own backend via the rebuild+relaunch below, so the
  // reap must spare it. Hand the live backend's PID to the update process;
  // _kill_stale_dashboard_processes reads PLOBI_DESKTOP_CHILD_PID and excludes
  // it while still reaping any genuinely-orphaned backends. (#37532)
  // Exclude every desktop-managed backend (primary + all pool profiles) from
  // the update reaper. _kill_stale_dashboard_processes accepts a comma-separated
  // list (a single int still parses for back-compat).
  const desktopChildPids = []

  if (plobiProcess && Number.isInteger(plobiProcess.pid)) {
    desktopChildPids.push(plobiProcess.pid)
  }

  for (const entry of backendPool.values()) {
    if (entry.process && Number.isInteger(entry.process.pid)) {
      desktopChildPids.push(entry.process.pid)
    }
  }

  if (desktopChildPids.length) {
    env.PLOBI_DESKTOP_CHILD_PID = desktopChildPids.join(',')
  }

  // Branch-pin so a non-main checkout doesn't get switched to main (and self-heal
  // to main when the pinned branch no longer exists on origin).
  let branchArgs = []

  try {
    const head = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: updateRoot })
    const current = (head.stdout || '').trim()

    if (head.code === 0 && current && current !== 'HEAD') {
      branchArgs = ['--branch', await resolveHealedBranch(updateRoot, current)]
    }
  } catch {
    // best effort
  }

  emitUpdateProgress({ stage: 'update', message: 'Updating Plobi (git + dependencies)…', percent: 10 })

  const updated = (await runStreamedUpdate(plobi, ['update', '--yes', ...branchArgs], {
    cwd: updateRoot,
    env,
    stage: 'update'
  })) as any

  if (updated.code !== 0) {
    emitUpdateProgress({ stage: 'error', message: 'plobi update failed.', error: updated.error || 'update-failed' })

    return { ok: false, error: 'plobi update failed' }
  }

  emitUpdateProgress({ stage: 'rebuild', message: 'Rebuilding the desktop app…', percent: 60 })

  // Retry-once: a first rebuild can fail on a still-settling tree or a
  // self-healed (network-blocked) Electron download; a second run builds clean
  // off the healed dist so we reach the swap+relaunch below instead of bailing.
  const rebuilt = await runRebuildWithRetry(attempt => {
    if (attempt > 0) {
      emitUpdateProgress({ stage: 'rebuild', message: 'Retrying the desktop rebuild…', percent: 60 })
    }

    return runStreamedUpdate(plobi, ['desktop', '--build-only'], { cwd: updateRoot, env, stage: 'rebuild' })
  })

  if (rebuilt.code !== 0) {
    emitUpdateProgress({
      stage: 'error',
      message: 'Backend updated, but the desktop rebuild failed. Restart Plobi to retry.',
      error: rebuilt.error || 'rebuild-failed'
    })

    return { ok: false, backendUpdated: true, error: 'desktop rebuild failed' }
  }

  // Linux in-app update terminal state (#45205). `plobi desktop --build-only`
  // rebuilds the unpacked app in place under apps/desktop/release/<plat>-unpacked.
  // We can only HONESTLY relaunch into the new GUI when the *running* binary IS
  // that rebuilt one — i.e. execPath lives under release/<plat>-unpacked. The
  // outcome is decided by three signals (see update-relaunch.ts):
  //
  //   underUnpacked + sandboxOk  → 'relaunch': detached watcher re-execs us in
  //       place (mirrors the macOS handoff). Without it the update succeeds but
  //       the app never restarts and the overlay hangs on "applying" forever.
  //   !underUnpacked             → 'guiSkew': the running shell is an AppImage/
  //       .deb/.rpm/dev/unresolved binary we did NOT replace. Claiming "loads
  //       next launch" is a lie (GUI/backend skew, #37541) — surface an
  //       explicit closeable terminal state telling the user the GUI package
  //       was NOT changed and must be updated/reinstalled.
  //   underUnpacked + !sandboxOk → 'manual': we'd be relaunching the rebuilt
  //       binary, but a fresh rebuild can leave chrome-sandbox without
  //       root:root + setuid (mode 4755) and Electron then refuses to launch
  //       ("quit and never came back"). DO NOT quit into a dead app — keep the
  //       working window and surface the closeable manual-restart state.
  if (!IS_MAC) {
    const unpackedDir = resolveUnpackedRelease(process.execPath, updateRoot, process.platform)
    const underUnpacked = unpackedDir !== null

    const preflight = underUnpacked
      ? sandboxPreflight(unpackedDir, p => fs.statSync(p))
      : { ok: false, reason: 'not-under-unpacked', path: null }

    const sandboxFallback = sandboxFallbackFromEnv(process.env, process.argv.slice(1))
    const sandboxOk = preflight.ok || sandboxFallback

    if (underUnpacked && !preflight.ok) {
      rememberLog(
        `[updates] sandbox preflight: not launchable (${preflight.reason}) at ${preflight.path}; ` +
          `fallback=${sandboxFallback ? 'env/--no-sandbox' : 'none'}`
      )
    }

    const outcome = decideRelaunchOutcome({ underUnpacked, sandboxOk })

    if (outcome === 'relaunch') {
      emitUpdateProgress({ stage: 'restart', message: 'Restarting Plobi…', percent: 100 })
      // Preserve launch context across the re-exec: replay the original args
      // (filtered of Electron internals) and the env/cwd that define which
      // backend/profile/root this instance talks to. Without this the
      // relaunched instance comes up with default context instead of the user's.
      const relaunchArgs = collectRelaunchArgs(process.argv.slice(1))
      const relaunchEnv = collectRelaunchEnv(process.env)

      const relaunchScript = buildRelaunchScript({
        pid: process.pid,
        execPath: process.execPath,
        args: relaunchArgs,
        env: relaunchEnv,
        cwd: process.cwd()
      })

      const scriptPath = path.join(app.getPath('temp'), `plobi-desktop-update-${Date.now()}.sh`)

      try {
        fs.writeFileSync(scriptPath, relaunchScript, { mode: 0o755 })
        const child = spawn('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' })
        child.unref()
        rememberLog(
          `[updates] launched linux relaunch: ${scriptPath} -> ${process.execPath} ` +
            `(args=${relaunchArgs.length}, env=${Object.keys(relaunchEnv).length})`
        )
        isQuittingForHandoff = true
        setTimeout(() => app.quit(), UPDATE_HANDOFF_DWELL_MS)

        return { ok: true, handedOff: true }
      } catch (err) {
        rememberLog(`[updates] linux relaunch failed: ${err.message}; falling back to manual restart`)

        return {
          ok: true,
          backendUpdated: true,
          guiUpdated: false,
          manualRestart: true,
          message: 'Backend updated. Quit and reopen Plobi to load the new version.'
        }
      }
    }

    if (outcome === 'guiSkew') {
      emitUpdateProgress({
        stage: 'guiSkew',
        message:
          'Backend updated, but the desktop app package was not changed. ' +
          'Update or reinstall the Plobi desktop app to match.',
        percent: 100
      })
      rememberLog(
        `[updates] gui/backend skew: execPath ${process.execPath} not under release/*-unpacked; ` +
          'backend updated, GUI package unchanged (AppImage/.deb/.rpm/dev/unresolved)'
      )

      return { ok: true, backendUpdated: true, guiUpdated: false, guiSkew: true }
    }

    // outcome === 'manual': we're the rebuilt binary, but its sandbox helper is
    // not launchable and no fallback applies. Keep this working window alive.
    rememberLog(
      `[updates] sandbox not launchable (${preflight.reason}); skipping auto-relaunch, ` +
        'returning manual-restart so the user keeps a working window'
    )

    return {
      ok: true,
      backendUpdated: true,
      guiUpdated: false,
      manualRestart: true,
      sandboxBlocked: true,
      message:
        'Backend updated. The rebuilt app can’t relaunch automatically ' +
        '(sandbox helper needs root). Quit and reopen Plobi to finish.'
    }
  }

  const rebuiltApp = [
    path.join(updateRoot, 'apps', 'desktop', 'release', 'mac-arm64', 'Plobi.app'),
    path.join(updateRoot, 'apps', 'desktop', 'release', 'mac', 'Plobi.app')
  ].find(directoryExists)

  const targetApp = runningAppBundle()

  // No bundle to swap (dev run, Linux AppImage, or unresolved paths): the
  // backend is updated; the next launch picks up the rebuilt GUI.
  if (!rebuiltApp || !targetApp) {
    emitUpdateProgress({
      stage: 'done',
      message: 'Backend updated. Restart Plobi to load the new version.',
      percent: 100
    })

    return { ok: true, backendUpdated: true, rebuiltApp: rebuiltApp || null }
  }

  emitUpdateProgress({ stage: 'restart', message: 'Installing the updated app and restarting…', percent: 95 })

  // Detached swapper: wait for THIS process to exit (so the bundle is free),
  // ditto the rebuilt app over the running one, clear quarantine, relaunch.
  const swapScript = `#!/bin/bash
set -u
APP_PID=${process.pid}
SRC=${shellQuote(rebuiltApp)}
DST=${shellQuote(targetApp)}
for _ in $(seq 1 240); do
  kill -0 "$APP_PID" 2>/dev/null || break
  sleep 0.5
done
if [ "$SRC" != "$DST" ]; then
  if /usr/bin/ditto "$SRC" "$DST.plobi-update-new"; then
    rm -rf "$DST.plobi-update-old" 2>/dev/null || true
    mv "$DST" "$DST.plobi-update-old" 2>/dev/null || rm -rf "$DST"
    mv "$DST.plobi-update-new" "$DST"
    rm -rf "$DST.plobi-update-old" 2>/dev/null || true
  fi
fi
/usr/bin/xattr -dr com.apple.quarantine "$DST" 2>/dev/null || true
/usr/bin/open "$DST"
`

  const scriptPath = path.join(app.getPath('temp'), `plobi-desktop-update-${Date.now()}.sh`)

  try {
    fs.writeFileSync(scriptPath, swapScript, { mode: 0o755 })
  } catch (err) {
    emitUpdateProgress({
      stage: 'done',
      message: 'Backend + app updated. Restart Plobi to load the new version.',
      percent: 100
    })
    rememberLog(`[updates] could not write swap script: ${err.message}; rebuilt app at ${rebuiltApp}`)

    return { ok: true, backendUpdated: true, rebuiltApp }
  }

  const child = spawn('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' })
  child.unref()
  rememberLog(`[updates] launched mac swap+relaunch: ${scriptPath} (${rebuiltApp} -> ${targetApp})`)

  isQuittingForHandoff = true
  setTimeout(() => app.quit(), 600)

  return { ok: true, handedOff: true, rebuiltApp, targetApp }
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

// Bootstrap-complete marker helpers. The marker is written ONCE by the
// first-launch bootstrap runner (Phase 1D) after install.ps1 stages succeed
// AND the user has finished initial configuration. On every subsequent boot
// we check `isBootstrapComplete()` and skip the bootstrap flow entirely if
// the marker is present and current-schema.
//
// Marker schema (version 1):
//   {
//     schemaVersion: 1,
//     pinnedCommit: "<40-char SHA>",       // what install.ps1 was driven against
//     pinnedBranch: "<branch name>" | null,
//     completedAt:  "<ISO 8601>",
//     desktopVersion: "<app.getVersion()>"  // for forensics
//   }
function readBootstrapMarker() {
  return readJson(BOOTSTRAP_COMPLETE_MARKER)
}

// Marker-independent: is the canonical install at ACTIVE_PLOBI_ROOT actually
// runnable right now? A complete CLI install (`install.sh --include-desktop`)
// or a DMG launch over a prior CLI install satisfies this WITHOUT the desktop
// ever having written the bootstrap marker -- so we must be able to recognise
// "already installed" off the filesystem alone, not just the marker.
function isActiveRuntimeUsable() {
  const venvPython = getVenvPython(VENV_ROOT)

  return (
    isPlobiSourceRoot(ACTIVE_PLOBI_ROOT) &&
    fileExists(venvPython) &&
    canImportPlobiCli(venvPython, {
      env: {
        PYTHONPATH: [ACTIVE_PLOBI_ROOT, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter)
      }
    })
  )
}

function isBootstrapComplete() {
  const marker = readBootstrapMarker()

  // marker 缺失时不要白跑一次 canImportPlobiCli 探测（首启动是最常见的路径）。
  const verdict = evaluateBootstrapMarker(
    marker,
    marker ? isActiveRuntimeUsable() : false,
    app.getVersion()
  )

  if (verdict.needsRebuild) {
    // 运行时副本属于别的桌面版本（升级后仍在跑旧副本）。补写 marker 治不了这个，
    // 必须让 bootstrap 流程把 `~/Plobi/plobi-agent` 按当前版本重装一遍。
    rememberLog(`[bootstrap] rebuild required: ${verdict.reason}`)
  } else if (verdict.needsRepair) {
    // 0.3.0 / 0.3.1 的 bundled 装机写下的是 `pinnedCommit: null` —— 老校验从不放行
    // 这种 marker，于是这些机器每次启动都跳过「已装可用」这一档，转去 PATH 里找
    // `plobi`，找不到就重跑整段 bootstrap。「运行时可用」已经是安装能用的硬证据，
    // 把凭证字段补成合法的合成值，别让它们每次开机都重装一遍。
    try {
      const repaired = writeBootstrapMarker({
        pinnedBranch: typeof (marker as any)?.pinnedBranch === 'string' ? (marker as any).pinnedBranch : '',
        pinnedCommit: ''
      })

      rememberLog(`[bootstrap] repaired marker (${verdict.reason}); pinnedCommit -> ${repaired.pinnedCommit}`)
    } catch (err) {
      rememberLog(`[bootstrap] could not repair marker: ${(err as Error).message}`)
    }
  } else if (!verdict.complete) {
    rememberLog(`[bootstrap] not complete: ${verdict.reason}`)
  }

  // 注意：这里刻意**不**校验「当前 checkout 是否还停在 pinned commit」——用户通过
  // 应用内更新或 `plobi update` 挪 HEAD 是合法的，marker 只声明「这台机器上成功
  // 跑完过 bootstrap」。但必须额外要求 venv 真的能起来：中断安装 / 分家的 home 会
  // 留下「有 marker、有源码、没 venv」的状态，信它等于起一个死后端。
  return verdict.complete
}

function writeBootstrapMarker(payload) {
  fs.mkdirSync(path.dirname(BOOTSTRAP_COMPLETE_MARKER), { recursive: true })

  const merged = {
    schemaVersion: BOOTSTRAP_MARKER_SCHEMA_VERSION,
    // 2026-11-11 FIX: a bundled install (no git checkout, no -Commit pin) has
    // no real commit to record. The old `|| null` produced a marker that
    // isBootstrapComplete() ALWAYS rejected -- the validator requires
    // pinnedCommit to be a string of >= 7 chars, so null / '' never passed.
    // Every boot then re-judged "no Plobi install found", fell through to the
    // PATH lookup for `plobi`, and when that missed it re-ran the entire
    // bootstrap -- whose venv stage `taskkill /IM plobi.exe` matched the
    // desktop shell's own image name and killed it (the 0.3.0 setup crash).
    // 'bundled' is a deliberate synthetic, schema-valid attestation: the marker
    // says "install.ps1 completed in this install dir", NOT "HEAD is <sha>".
    pinnedCommit: payload.pinnedCommit || 'bundled',
    pinnedBranch: payload.pinnedBranch || null,
    completedAt: new Date().toISOString(),
    desktopVersion: app.getVersion()
  }

  writeFileAtomic(BOOTSTRAP_COMPLETE_MARKER, JSON.stringify(merged, null, 2) + '\n', 'utf8')

  return merged
}

function resolveWebDist() {
  const override = process.env.PLOBI_DESKTOP_WEB_DIST

  if (override && directoryExists(path.resolve(override))) {
    return path.resolve(override)
  }

  const unpackedDist = path.join(unpackedPathFor(APP_ROOT), 'dist')

  if (directoryExists(unpackedDist)) {
    return unpackedDist
  }

  // Final fallback: APP_ROOT/dist. When packaged with asar:true this lives
  // INSIDE app.asar — not a servable filesystem directory — so the embedded
  // dashboard backend 404s on static routes (see #41327, #39472). The durable
  // fix is unpacking dist/ (PR #41411 adds dist/** to asarUnpack so the tier-2
  // unpackedDist above resolves). If we still land here while packaged, log it
  // so the cause isn't silent.
  const fallback = path.join(APP_ROOT, 'dist')

  if (IS_PACKAGED && /app\.asar(?=$|[\\/])/.test(fallback) && !directoryExists(fallback)) {
    rememberLog(
      `[web-dist] dashboard frontend dir resolved to an asar-internal path that ` +
        `is not a real directory: ${fallback}. Static routes will 404. ` +
        `Ensure dist/** is unpacked (asarUnpack) or set PLOBI_DESKTOP_WEB_DIST.`
    )
  }

  return fallback
}

function resolveRendererIndex() {
  const candidates = [path.join(APP_ROOT, 'dist', 'index.html'), path.join(resolveWebDist(), 'index.html')]
  const found = candidates.find(fileExists)

  if (found) {
    return found
  }

  // Nothing on disk. A packaged build with no renderer bundle blank-pages with
  // a bare ERR_FILE_NOT_FOUND and no clue why (see #39484). Surface the cause
  // and the fix before Electron loads the missing file.
  rememberLog(
    `[renderer] index.html not found — the desktop app was packaged without a ` +
      `renderer bundle. Tried: ${candidates.join(', ')}. ` +
      `Rebuild with: plobi desktop --force-build`
  )

  return candidates[0]
}

// True when `dir` lives inside the packaged app bundle / install tree.
// Packaged Electron's process.cwd() (and npm's INIT_CWD when dev tooling
// leaked into a release build) often resolve here — e.g. win-unpacked on
// Windows — which is exactly where PR #37536 item 16 said we must NOT run.
function isPackagedInstallPath(dir) {
  return isPackagedInstallPathUnderRoots(dir, {
    isPackaged: IS_PACKAGED,
    installRoots: [
      APP_ROOT,
      path.dirname(process.execPath),
      resolveRemovableAppPath(process.execPath, process.platform, process.env)
    ]
  })
}

function resolvePlobiCwd() {
  // In a packaged build, `process.cwd()` resolves to the install root (e.g.
  // `…/win-unpacked` on Windows or `/Applications/Plobi.app/Contents/...`
  // on macOS). Sessions spawned there leave files inside the app bundle
  // and bewilder users when "where did my files go?" is the install dir.
  // The user-configurable default project directory wins over everything,
  // followed by env hints (only honored when packaged if they point at a
  // real directory), then the home dir.
  const candidates = [
    readDefaultProjectDir(),
    process.env.PLOBI_DESKTOP_CWD,
    IS_PACKAGED ? null : process.env.INIT_CWD,
    IS_PACKAGED ? null : process.cwd(),
    !IS_PACKAGED ? SOURCE_REPO_ROOT : null,
    app.getPath('home')
  ]

  for (const candidate of candidates) {
    if (!candidate) {
      continue
    }

    const resolved = path.resolve(String(candidate))

    if (isPackagedInstallPath(resolved)) {
      continue
    }

    if (directoryExists(resolved)) {
      return resolved
    }
  }

  return app.getPath('home')
}

function sanitizeWorkspaceCwd(cwd) {
  const trimmed = typeof cwd === 'string' ? cwd.trim() : ''

  if (!trimmed || isPackagedInstallPath(trimmed)) {
    return { cwd: resolvePlobiCwd(), sanitized: Boolean(trimmed) }
  }

  try {
    const resolved = path.resolve(trimmed)

    if (directoryExists(resolved)) {
      return { cwd: resolved, sanitized: false }
    }
  } catch {
    // Fall through to the resolved default.
  }

  return { cwd: resolvePlobiCwd(), sanitized: Boolean(trimmed) }
}

// Persisted "Default project directory" — surfaced as a setting in the
// renderer (see app/settings/sessions-settings.tsx). Stored as JSON in
// userData so it survives self-updates without bleeding into the new
// install. `null` means "no preference, fall back to the usual chain".
const DEFAULT_PROJECT_DIR_CONFIG_FILENAME = 'project-dir.json'

function defaultProjectDirConfigPath() {
  return path.join(app.getPath('userData'), DEFAULT_PROJECT_DIR_CONFIG_FILENAME)
}

function readDefaultProjectDir() {
  try {
    const raw = fs.readFileSync(defaultProjectDirConfigPath(), 'utf8')
    const parsed = JSON.parse(raw)

    if (parsed && typeof parsed.dir === 'string' && parsed.dir.trim()) {
      const resolved = path.resolve(parsed.dir)

      if (directoryExists(resolved)) {
        return resolved
      }
    }
  } catch {
    // Missing / unreadable / malformed → fall through to the rest of the
    // candidate chain.
  }

  return null
}

function writeDefaultProjectDir(dir) {
  const target = defaultProjectDirConfigPath()
  const payload = dir ? JSON.stringify({ dir: path.resolve(dir) }, null, 2) : JSON.stringify({}, null, 2)

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, payload, 'utf8')
  } catch (error) {
    rememberLog(`[settings] write default project dir failed: ${error.message}`)
  }
}

function createPythonBackend(root, label, backendArgs, options: any = {}) {
  // `runtimeRoot`：解释器与 venv 去哪里找，默认就是代码根。安装包例外 ——
  // `resources/backend` 只有源码树 + requirements.txt + wheelhouse，没有 venv
  // （见 scripts/collect-backend-bundle.mjs），所以必须借 bootstrap 树的解释器，
  // 但 PYTHONPATH 仍然以代码根打头，跑的必须是随包的那份代码。
  const runtimeRoot = options.runtimeRoot || root
  const { python } = resolveBackendPython(runtimeRoot, runtimeRoot === root ? [] : [runtimeRoot])

  if (!python) {
    return null
  }

  const venvRoot = path.join(runtimeRoot, 'venv')
  const venvPython = getVenvPython(venvRoot)
  const command = IS_WINDOWS && fileExists(venvPython) ? venvPython : python

  return {
    kind: 'python',
    label,
    command,
    args: ['-m', 'plobi_cli.main', ...backendArgs],
    env: buildDesktopBackendEnv({
      plobiHome: PLOBI_HOME,
      pythonPathEntries: [root, ...getVenvSitePackagesEntries(venvRoot)],
      venvRoot
    }),
    root,
    bootstrap: Boolean(options.bootstrap),
    shell: false
  }
}

// createActiveBackend — build a backend pointing at ACTIVE_PLOBI_ROOT, the
// canonical install location shared with the CLI installer. The venv at
// VENV_ROOT may not exist yet on first run; bootstrap=true tells
// ensureRuntime() to create / refresh it before launch.
function createActiveBackend(backendArgs) {
  // Same gated ladder as the source checkout, rooted at the bootstrap install so
  // `<install>/venv` and `<install>/.venv` are both candidates. The previous
  // `findSystemPython()` tail was the second ungated rung of the R-051 bug.
  const { python } = resolveBackendPython(ACTIVE_PLOBI_ROOT, [ACTIVE_PLOBI_ROOT])

  if (!python) {
    // Returning null lets resolvePlobiBackend fall through to PATH `plobi`, the
    // probed plobi_cli module, and finally the bootstrap UI — all honest states.
    return null
  }

  return {
    kind: 'python',
    label: `Plobi at ${ACTIVE_PLOBI_ROOT}`,
    command: python,
    args: ['-m', 'plobi_cli.main', ...backendArgs],
    env: buildDesktopBackendEnv({
      plobiHome: PLOBI_HOME,
      pythonPathEntries: [ACTIVE_PLOBI_ROOT, ...getVenvSitePackagesEntries(VENV_ROOT)],
      venvRoot: VENV_ROOT
    }),
    root: ACTIVE_PLOBI_ROOT,
    bootstrap: true,
    shell: false
  }
}

function resolvePlobiBackend(backendArgs) {
  // 1. Explicit override -- PLOBI_DESKTOP_PLOBI_ROOT points at a developer
  //    checkout. Honour it as-is (no bootstrap; the user is driving).
  const overrideRoot = process.env.PLOBI_DESKTOP_PLOBI_ROOT && path.resolve(process.env.PLOBI_DESKTOP_PLOBI_ROOT)

  if (overrideRoot && isPlobiSourceRoot(overrideRoot)) {
    const backend = createPythonBackend(overrideRoot, `Plobi source at ${overrideRoot}`, backendArgs)

    if (backend) {
      return backend
    }
  }

  // 2. Packaged: the backend that ships inside the app, at <resources>/backend
  //    (`extraResources`: `build/backend` → `resources/backend`, gathered by
  //    scripts/collect-backend-bundle.mjs). An installed copy must run the code
  //    that shipped with it -- before this rung, a packaged app skipped straight
  //    to the bootstrap clone in PLOBI_HOME and ran whatever stale copy happened
  //    to sit at D:\Data\AppData\plobi\plobi-agent, so source fixes never reached
  //    the running app. Only used when the bundle can actually produce a backend
  //    (root looks like a checkout and an interpreter resolves); otherwise we log
  //    and keep falling through, because a broken bundle must not be worse than
  //    the clone it would replace.
  if (IS_PACKAGED) {
    const packagedRoot = path.join(process.resourcesPath, 'backend')

    if (isPlobiSourceRoot(packagedRoot)) {
      const backend = createPythonBackend(packagedRoot, `Plobi bundled at ${packagedRoot}`, backendArgs)

      if (backend) {
        return backend
      }

      // 安装包不带 venv（只有源码树 + requirements.txt + wheelhouse），所以上面
      // 那次必然返回 null —— 这一档等于死代码：后端一路回落到 PLOBI_HOME 里那份
      // bootstrap 克隆，于是「升级安装包」只换了外壳，跑的仍是老克隆里的 Python
      // 源码，随包修好的 bug 永远到不了运行中的后端（2026-11-12 实测 desktop.log
      // 每次启动都打 `packaged backend ... has no usable interpreter`）。
      // 这里借 bootstrap 树的解释器与 site-packages，代码仍以 packagedRoot 打头。
      const borrowed = createPythonBackend(
        packagedRoot,
        `Plobi bundled at ${packagedRoot} (runtime borrowed from ${ACTIVE_PLOBI_ROOT})`,
        backendArgs,
        { runtimeRoot: ACTIVE_PLOBI_ROOT }
      )

      if (borrowed) {
        // 借来的解释器必须真的能从随包这棵树里 import 出 plobi_cli（依赖版本
        // 对得上），否则宁可让下面的回落接住，也不要起一个 import 就死的后端。
        if (canImportPlobiCli(borrowed.command, { cwd: packagedRoot })) {
          return borrowed
        }

        rememberLog(`[backend] packaged backend at ${packagedRoot} cannot import plobi_cli through ${borrowed.command}; falling through`)
      }

      rememberLog(`[backend] packaged backend at ${packagedRoot} has no usable interpreter; falling through`)
    } else {
      rememberLog(`[backend] packaged backend not usable at ${packagedRoot}; falling through`)
    }
  }

  // 3. Development source -- when running `npm run dev` from a checkout, the
  //    cloned repo at SOURCE_REPO_ROOT takes precedence over ACTIVE and any
  //    installed `plobi` on PATH so local Python edits are actually exercised.
  //    (In dev with no checkout, SOURCE_REPO_ROOT won't pass isPlobiSourceRoot.)
  if (!IS_PACKAGED && isPlobiSourceRoot(SOURCE_REPO_ROOT)) {
    const backend = createPythonBackend(SOURCE_REPO_ROOT, `Plobi source at ${SOURCE_REPO_ROOT}`, backendArgs)

    if (backend) {
      return backend
    }
  }

  // 4. Bootstrap-complete ACTIVE_PLOBI_ROOT -- the canonical install at
  //    %LOCALAPPDATA%\plobi\plobi-agent (Windows) or ~/.plobi/plobi-agent.
  //    The bootstrap marker means install.ps1 stages finished and the user
  //    completed initial configuration; we trust the install and go straight
  //    to spawning plobi. Updates flow through the in-app update path
  //    (applyUpdates -> git pull) or `plobi update` from the CLI.
  if (isBootstrapComplete()) {
    const active = createActiveBackend(backendArgs)

    // A bootstrap-complete marker can still point at a half-installed venv
    // (nothing in it imports plobi_cli). Falling through is better than spawning
    // an interpreter we already proved cannot run the backend.
    if (active) {
      return active
    }
  }

  // 5. Existing `plobi` on PATH -- installed via install.ps1 / install.sh from
  //    a previous tool-only setup, or pip-installed system-wide. Use it but
  //    do NOT write a bootstrap marker; the user did this themselves and we
  //    don't want to take ownership of an install we didn't perform.
  //    PLOBI_DESKTOP_IGNORE_EXISTING=1 forces the bootstrap path for testing.
  if (process.env.PLOBI_DESKTOP_IGNORE_EXISTING !== '1') {
    let plobiCommand = null
    const plobiOverride = process.env.PLOBI_DESKTOP_PLOBI

    if (plobiOverride) {
      const resolvedOverride = findOnPath(plobiOverride)

      if (resolvedOverride) {
        plobiCommand = resolvedOverride
      } else if (!isWindowsBinaryPathInWsl(plobiOverride, { isWsl: IS_WSL })) {
        plobiCommand = plobiOverride
      } else {
        rememberLog(`Ignoring Windows Plobi override under WSL: ${plobiOverride}`)
      }
    } else {
      // A Finder/Dock launch inherits launchd's minimal PATH, which omits the
      // per-user bin dirs where an existing CLI install lives (~/.local/bin).
      // Search an augmented PATH that reuses the backend's sane-PATH builder so
      // an already-installed `plobi` is reachable from the GUI exactly as it is
      // from a shell. Resolution order is unchanged -- this only widens step 4.
      plobiCommand = findOnPath('plobi', {
        searchPath: desktopCliSearchPath({
          home: app.getPath('home'),
          plobiHome: PLOBI_HOME,
          venvRoot: VENV_ROOT,
          currentPath: String(process.env.PATH || '')
        })
      })
    }

    if (plobiCommand) {
      if (looksLikeDesktopAppBinary(plobiCommand)) {
        rememberLog(`Ignoring desktop app executable on PATH while resolving Plobi CLI: ${plobiCommand}`)
        plobiCommand = null
      }
    }

    if (plobiCommand) {
      const unwrapped = unwrapWindowsVenvPlobiCommand(plobiCommand, backendArgs)

      if (unwrapped) {
        return unwrapped
      }

      // Smoke-test the candidate before trusting it. A `plobi` shim
      // left behind by a half-uninstalled pip install (or a venv
      // entry-point pointing at a deleted interpreter) still resolves
      // via findOnPath but explodes on spawn -- the user then sees a
      // dead backend instead of the first-launch installer. The cheap
      // `--version` probe (see backend-probes.ts) catches that case
      // and lets the resolver fall through to step 6 / bootstrap.
      const shellForProbe = isCommandScript(plobiCommand)

      if (verifyPlobiCli(plobiCommand, { shell: shellForProbe })) {
        return (
          unwrapWindowsVenvPlobiCommand(plobiCommand, backendArgs) || {
            label: `existing Plobi CLI at ${plobiCommand}`,
            command: plobiCommand,
            args: backendArgs,
            bootstrap: false,
            env: {},
            kind: 'command',
            shell: shellForProbe
          }
        )
      }

      rememberLog(
        `Ignoring existing Plobi CLI at ${plobiCommand}: --version probe failed; falling through to bootstrap.`
      )
    }
  }

  // 6. Last-ditch: pip-installed plobi_cli module via system Python.
  //    Same rationale as #4 -- the user installed this; we use it but don't
  //    take ownership.
  const python = findSystemPython()

  if (python) {
    // Same smoke-test rationale as step 4: a system Python in the
    // SUPPORTED_VERSIONS range can be registered (PEP 514) without
    // having plobi_cli installed -- common on dev boxes that have
    // a python.org install from prior unrelated work. Returning that
    // backend hands the spawn step a guaranteed ModuleNotFoundError.
    // Verify the import works before trusting the candidate; on
    // failure, fall through to step 6 so the bootstrap runner pulls
    // a uv-managed 3.11 into %LOCALAPPDATA%\plobi\plobi-agent\venv.
    if (canImportPlobiCli(python)) {
      return {
        kind: 'python',
        label: `installed plobi_cli module via ${python}`,
        command: python,
        args: ['-m', 'plobi_cli.main', ...backendArgs],
        bootstrap: false,
        env: {},
        shell: false
      }
    }

    rememberLog(`Ignoring system Python ${python}: plobi_cli is not importable; falling through to bootstrap.`)
  }

  // 7. Nothing usable yet -- signal the bootstrap runner that we need to
  //    clone+install. Phase 1D's bootstrap-runner consumes this sentinel
  //    and drives install.ps1 stages with a progress UI. Until 1D lands,
  //    callers see the sentinel and surface it as a user-facing error
  //    explaining what's missing.
  //
  //    We deliberately do NOT throw here -- throwing inside
  //    resolvePlobiBackend was the old "no payload" path and forced the
  //    user into a dead end. With the bootstrap protocol, "no install yet"
  //    is a recoverable state the GUI can drive through.
  return {
    kind: 'bootstrap-needed',
    label: 'Plobi Agent not installed yet; bootstrap required',
    command: null,
    args: backendArgs,
    bootstrap: true,
    env: {},
    shell: false,
    // Hints for the bootstrap runner / UI layer:
    activeRoot: ACTIVE_PLOBI_ROOT,
    installStamp: INSTALL_STAMP, // may be null in dev
    isPackaged: IS_PACKAGED,
    platform: process.platform
  }
}

async function ensureRuntime(backend) {
  if (!backend.bootstrap) {
    await advanceBootProgress('runtime.external', `Using ${backend.label}`, 32)

    return backend
  }

  // backend.kind === 'bootstrap-needed' means resolvePlobiBackend couldn't
  // find anything to spawn. Hand off to the bootstrap runner which drives the
  // platform installer, writes the bootstrap-complete marker on success, then
  // we re-resolve to get the now-installed backend.
  //
  // Phase 1D status: bootstrap runs but events go to desktop.log only
  // (renderer window isn't created until later in startBackend). Phase 1E
  // will rewire startup to spawn the window first and route bootstrap events
  // to a renderer-side install overlay.
  if (backend.kind === 'bootstrap-needed') {
    rememberLog('[bootstrap] no Plobi install found; starting first-launch bootstrap')

    if (await handOffWindowsBootstrapRecovery('bootstrap-needed')) {
      const handoffError: Error & { isBootstrapFailure?: boolean; bootstrapHandedOff?: boolean } = new Error(
        'Plobi recovery was handed off to Plobi Setup. The desktop will restart when recovery completes.'
      )

      handoffError.isBootstrapFailure = true
      handoffError.bootstrapHandedOff = true
      bootstrapFailure = handoffError
      throw handoffError
    }

    // Eagerly flip the bootstrap UI state to 'active' so the renderer
    // shows the install overlay BEFORE the runner finishes fetching the
    // manifest (which on slow networks can take tens of seconds and would
    // otherwise leave the user staring at the generic 'Preparing' splash).
    // We emit a synthetic manifest with an empty stages list -- the real
    // manifest event will overwrite it once install.ps1 -Manifest returns.
    try {
      broadcastBootstrapEvent({
        type: 'manifest',
        stages: [],
        protocolVersion: null
      })
    } catch {
      void 0
    }

    bootstrapAbortController = new AbortController()

    const bootstrapResult = await runBootstrap({
      installStamp: backend.installStamp,
      activeRoot: backend.activeRoot,
      sourceRepoRoot: SOURCE_REPO_ROOT,
      plobiHome: PLOBI_HOME,
      // The installer page recorded a data directory => the user picked it.
      userChoseDataDir: Boolean(readInstallerRecordedDataDir()),
      logRoot: path.join(PLOBI_HOME, 'logs'),
      abortSignal: bootstrapAbortController.signal,
      onEvent: ev => {
        // Tee every bootstrap event to (a) the desktop log for forensics
        // and (b) the renderer for live progress UI. Either may be absent;
        // tolerate both gracefully so a renderer crash doesn't stall the
        // bootstrap and a log-write failure doesn't suppress the UI signal.
        try {
          rememberLog(`[bootstrap] ${JSON.stringify(ev)}`)
        } catch {
          void 0
        }

        try {
          broadcastBootstrapEvent(ev)
        } catch {
          void 0
        }
      },
      writeMarker: writeBootstrapMarker
    })

    bootstrapAbortController = null

    if (bootstrapResult.cancelled) {
      const cancelledError = new Error('Plobi install was cancelled.') as any
      cancelledError.isBootstrapFailure = true
      cancelledError.bootstrapCancelled = true
      bootstrapFailure = cancelledError
      throw cancelledError
    }

    if (!bootstrapResult.ok) {
      const bootstrapError = new Error(
        `Plobi bootstrap failed${bootstrapResult.failedStage ? ` at stage '${bootstrapResult.failedStage}'` : ''}: ` +
          `${bootstrapResult.error || 'unknown error'}. ` +
          `Check ${path.join(PLOBI_HOME, 'logs', 'desktop.log')} for the full transcript.`
      ) as any

      bootstrapError.isBootstrapFailure = true
      bootstrapError.failedStage = bootstrapResult.failedStage || null
      // Latch the failure so subsequent startPlobi() calls return this
      // same error without re-running install.ps1.  Cleared by the
      // plobi:bootstrap:reset IPC (renderer's "Reload and retry").
      bootstrapFailure = bootstrapError
      throw bootstrapError
    }

    rememberLog('[bootstrap] bootstrap complete; marker written. Re-resolving backend.')

    // Re-resolve now that the install exists. The new resolution lands in
    // step 3 (bootstrap-complete marker) and we recurse to wire venvPython.
    return ensureRuntime(resolvePlobiBackend(backend.args))
  }

  // bootstrap=true with a real backend (createActiveBackend path) means we
  // have a checkout and need to ensure the venv-derived Python command is
  // wired into the backend before launch. Same code path the old factory
  // sync flow exited through, minus all the factory/pip/marker machinery
  // (install.ps1 owns those concerns now and the bootstrap-complete marker
  // attests they ran successfully).
  if (!isPlobiSourceRoot(ACTIVE_PLOBI_ROOT)) {
    throw new Error(
      `Plobi install at ${ACTIVE_PLOBI_ROOT} is missing or incomplete. ` +
        'Reinstall via the desktop installer or scripts/install.ps1.'
    )
  }

  // On Windows, preflight Git Bash. Plobi' terminal tool calls bash.exe
  // directly (tools/environments/local.py); without it the agent can't run
  // terminal commands. install.ps1's Stage-Git puts PortableGit under the data
  // directory, which findGitBash() picks up, so for any user who completed the
  // bootstrap this is a no-op. For users who got here via an external `plobi`
  // on PATH, this check still helps.
  if (IS_WINDOWS && !findGitBash()) {
    throw new Error(
      'Git for Windows is required for Plobi on Windows (provides Git Bash, ' +
        "which the agent's terminal tool uses). Install it from " +
        'https://git-scm.com/download/win or run `winget install -e --id Git.Git`, ' +
        'then relaunch Plobi.'
    )
  }

  const venvPython = getVenvPython(VENV_ROOT)

  if (!fileExists(venvPython)) {
    // No venv at the expected location AND no bootstrap-needed sentinel
    // means we have a half-installed checkout: .git exists, source files
    // exist, but venv is missing or broken. This shouldn't happen in
    // normal flow because isBootstrapComplete() requires
    // isPlobiSourceRoot() and the bootstrap writes the marker only after
    // install.ps1 succeeds. If we hit this, the user (or a deleted venv)
    // broke the invariant; tell them to re-run the install.
    throw new Error(
      `Plobi venv missing at ${VENV_ROOT}. Re-run the desktop installer or ` + '`scripts/install.ps1` to rebuild it.'
    )
  }

  backend.command = getVenvPython(VENV_ROOT)
  backend.label = `Plobi at ${ACTIVE_PLOBI_ROOT} (venv: ${VENV_ROOT})`
  updateBootProgress({
    phase: 'runtime.ready',
    message: 'Plobi runtime is ready',
    progress: 82,
    running: true,
    error: null
  })

  return backend
}

function fetchJson(url, token, options: any = {}) {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body))
    const parsed = new URL(url)
    const client = parsed.protocol === 'https:' ? https : http
    const timeoutMs = resolveTimeoutMs(options.timeoutMs, DEFAULT_FETCH_TIMEOUT_MS)

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`Unsupported Plobi backend URL protocol: ${parsed.protocol}`))

      return
    }

    const req = client.request(
      parsed,
      {
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Plobi-Session-Token': token,
          ...(body ? { 'Content-Length': String(body.length) } : {}),
          // WP-AGENT-SINGLE-GATEWAY §3.3：调用方透传的请求级身份头（桌面
          // plobi:api 桥带 X-Plobi-Agent，后端 request_profile() 读）。
          ...(options.headers || {})
        }
      },
      res => {
        const chunks = []
        res.on('error', reject)
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')

          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`${res.statusCode}: ${text || res.statusMessage}`))

            return
          }

          if (!text) {
            resolve(null)

            return
          }

          // A 2xx response whose body is HTML means the request fell through
          // to the SPA index.html (e.g. an unregistered /api path). JSON.parse
          // would throw an opaque `Unexpected token '<'` here, so surface a
          // clear diagnostic with the offending URL instead.
          const looksHtml = /^\s*<(?:!doctype|html)/i.test(text)
          const contentType = String(res.headers['content-type'] || '')

          if (looksHtml || contentType.includes('text/html')) {
            reject(
              new Error(
                `Expected JSON from ${url} but got HTML (status ${res.statusCode}). ` +
                  'The endpoint is likely missing on the Plobi backend.'
              )
            )

            return
          }

          try {
            resolve(JSON.parse(text))
          } catch {
            reject(new Error(`Invalid JSON from ${url} (status ${res.statusCode}): ${text.slice(0, 200)}`))
          }
        })
      }
    )

    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timed out connecting to Plobi backend after ${timeoutMs}ms`))
    })

    if (body) {
      req.write(body)
    }

    req.end()
  })
}

function fetchPublicJson(url, options: any = {}) {
  // Credential-free JSON GET/POST for public gateway endpoints
  // (``/api/status``, ``/api/auth/providers``). Unlike ``fetchJson`` it sends
  // NO ``X-Plobi-Session-Token`` header — used by the auth-mode probe before
  // any credentials exist, and any time we must not leak a token to an
  // endpoint that doesn't need one.
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body))
    let parsed

    try {
      parsed = new URL(url)
    } catch (error) {
      reject(new Error(`Invalid URL: ${error.message}`))

      return
    }

    const client = parsed.protocol === 'https:' ? https : http
    const timeoutMs = resolveTimeoutMs(options.timeoutMs, DEFAULT_FETCH_TIMEOUT_MS)

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`Unsupported Plobi backend URL protocol: ${parsed.protocol}`))

      return
    }

    const req = client.request(
      parsed,
      {
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(body ? { 'Content-Length': String(body.length) } : {})
        }
      },
      res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')

          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`${res.statusCode}: ${text || res.statusMessage}`))

            return
          }

          if (!text) {
            resolve(null)

            return
          }

          const looksHtml = /^\s*<(?:!doctype|html)/i.test(text)
          const contentType = String(res.headers['content-type'] || '')

          if (looksHtml || contentType.includes('text/html')) {
            reject(
              new Error(
                `Expected JSON from ${url} but got HTML (status ${res.statusCode}). ` +
                  'The endpoint is likely missing on the Plobi backend.'
              )
            )

            return
          }

          try {
            resolve(JSON.parse(text))
          } catch {
            reject(new Error(`Invalid JSON from ${url} (status ${res.statusCode}): ${text.slice(0, 200)}`))
          }
        })
      }
    )

    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timed out connecting to Plobi backend after ${timeoutMs}ms`))
    })

    if (body) {
      req.write(body)
    }

    req.end()
  })
}

function mimeTypeForPath(filePath) {
  const ext = path.extname(filePath || '').toLowerCase()

  return MEDIA_MIME_TYPES[ext] || 'application/octet-stream'
}

function extensionForMimeType(mimeType) {
  const type = String(mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase()

  if (type === 'image/png') {
    return '.png'
  }

  if (type === 'image/jpeg') {
    return '.jpg'
  }

  if (type === 'image/gif') {
    return '.gif'
  }

  if (type === 'image/webp') {
    return '.webp'
  }

  if (type === 'image/bmp') {
    return '.bmp'
  }

  if (type === 'image/svg+xml') {
    return '.svg'
  }

  return ''
}

function filenameFromUrl(rawUrl, fallback = 'image') {
  try {
    const parsed = new URL(rawUrl)
    const base = path.basename(decodeURIComponent(parsed.pathname || ''))

    return base && base.includes('.') ? base : fallback
  } catch {
    return fallback
  }
}

// Link title resolution — curl (tier 1) → hidden BrowserWindow (tier 2).
const titleCache = new Map()
const titleInflight = new Map()
const TITLE_CACHE_LIMIT = 500
const TITLE_BYTE_BUDGET = 96 * 1024
const TITLE_TIMEOUT_MS = 5000
const TITLE_MAX_REDIRECTS = 3

// Browser-shaped UA — many bot-walled sites (GetYourGuide, Cloudflare-protected
// pages) refuse anything that doesn't look like a real Chrome.
const TITLE_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

const TITLE_ERROR_RE =
  /\b(access denied|attention required|captcha|error|forbidden|just a moment|request blocked|too many requests)\b/i

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

// Tier-2 renderer fallback config. Only invoked when curl came back empty or
// matched TITLE_ERROR_RE — keeps cold/CDN-cached pages on the cheap path.
const RENDER_TITLE_MAX_CONCURRENT = 2
const RENDER_TITLE_TIMEOUT_MS = 8000
const RENDER_TITLE_GRACE_MS = 700

// Resource types we cancel before the network even fires — keeps the hidden
// renderer fast and cuts third-party tracking noise.
const RENDER_TITLE_BLOCKED_RESOURCES = new Set([
  'cspReport',
  'font',
  'imageset',
  'media',
  'object',
  'ping',
  'stylesheet'
])

let linkTitleSession = null
let oauthSession = null
let renderTitleInFlight = 0
const renderTitleQueue = []

function canonicalTitleCacheKey(rawUrl) {
  const value = String(rawUrl || '').trim()

  if (!value) {
    return ''
  }

  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./i, '').toLowerCase()
    const pathname = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/'

    return `${host}${pathname}${url.search || ''}`
  } catch {
    return value
  }
}

function cacheTitle(key, title) {
  if (titleCache.size >= TITLE_CACHE_LIMIT) {
    titleCache.delete(titleCache.keys().next().value)
  }

  titleCache.set(key, title)
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, k) => HTML_ENTITIES[k.toLowerCase()] ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16) || 32))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10) || 32))
}

function parseHtmlTitle(html) {
  const raw = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]

  return raw ? decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim() : ''
}

function fetchHtmlTitleWithCurl(rawUrl: string): Promise<string> {
  return new Promise(resolve => {
    const url = String(rawUrl || '').trim()

    if (!url) {
      return resolve('')
    }

    const args = [
      '--silent',
      '--show-error',
      '--location',
      '--max-redirs',
      String(TITLE_MAX_REDIRECTS),
      '--max-time',
      String(Math.max(2, Math.ceil(TITLE_TIMEOUT_MS / 1000))),
      '--connect-timeout',
      '4',
      '--user-agent',
      TITLE_USER_AGENT,
      '--header',
      'Accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      '--header',
      'Accept-Language: en-US,en;q=0.7',
      '--header',
      'Accept-Encoding: identity',
      '--raw',
      url
    ]

    const child = spawn('curl', args, hiddenWindowsChildOptions({ stdio: ['ignore', 'pipe', 'ignore'] }))
    const chunks = []
    let bytes = 0

    child.stdout.on('data', chunk => {
      if (bytes >= TITLE_BYTE_BUDGET) {
        return
      }

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const remaining = TITLE_BYTE_BUDGET - bytes
      const next = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer
      chunks.push(next)
      bytes += next.length
    })

    child.on('error', () => resolve(''))
    child.on('close', () => {
      if (!chunks.length) {
        return resolve('')
      }

      resolve(parseHtmlTitle(Buffer.concat(chunks).toString('utf8')))
    })
  })
}

function getLinkTitleSession() {
  if (linkTitleSession || !app.isReady()) {
    return linkTitleSession
  }

  linkTitleSession = session.fromPartition('plobi:link-titles', { cache: false })
  linkTitleSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: RENDER_TITLE_BLOCKED_RESOURCES.has(details.resourceType) })
  })
  guardLinkTitleSession(linkTitleSession)

  return linkTitleSession
}

function dequeueRenderTitle() {
  while (renderTitleInFlight < RENDER_TITLE_MAX_CONCURRENT && renderTitleQueue.length) {
    const item = renderTitleQueue.shift()
    renderTitleInFlight += 1
    runRenderTitleJob(item.url).then(title => {
      renderTitleInFlight -= 1
      item.resolve(title)
      dequeueRenderTitle()
    })
  }
}

function runRenderTitleJob(rawUrl) {
  return new Promise(resolve => {
    if (!app.isReady()) {
      return resolve('')
    }

    const partitionSession = getLinkTitleSession()

    if (!partitionSession) {
      return resolve('')
    }

    let settled = false
    let window = null
    let hardTimer = null
    let graceTimer = null

    const finish = title => {
      if (settled) {
        return
      }

      settled = true

      if (hardTimer) {
        clearTimeout(hardTimer)
      }

      if (graceTimer) {
        clearTimeout(graceTimer)
      }

      const value = (title || '').replace(/\s+/g, ' ').trim()

      try {
        if (window && !window.isDestroyed()) {
          window.destroy()
        }
      } catch {
        // BrowserWindow may already be torn down; ignore.
      }

      resolve(value)
    }

    try {
      window = createLinkTitleWindow(BrowserWindow, partitionSession)
    } catch {
      return finish('')
    }

    const finishWithTitle = () => finish(readLinkTitleWindowTitle(window))

    const scheduleGrace = () => {
      if (graceTimer) {
        clearTimeout(graceTimer)
      }

      graceTimer = setTimeout(finishWithTitle, RENDER_TITLE_GRACE_MS)
    }

    hardTimer = setTimeout(finishWithTitle, RENDER_TITLE_TIMEOUT_MS)

    window.webContents.setUserAgent(TITLE_USER_AGENT)
    window.webContents.on('page-title-updated', scheduleGrace)
    window.webContents.on('did-finish-load', scheduleGrace)
    window.webContents.on('did-fail-load', (_event, _code, _desc, _validatedURL, isMainFrame) => {
      if (isMainFrame) {
        finish('')
      }
    })

    window
      .loadURL(rawUrl, {
        httpReferrer: 'https://www.google.com/',
        userAgent: TITLE_USER_AGENT
      })
      .catch(() => finish(''))
  })
}

function fetchHtmlTitleWithRenderer(rawUrl: string): Promise<string> {
  return new Promise(resolve => {
    renderTitleQueue.push({ resolve, url: rawUrl })
    dequeueRenderTitle()
  })
}

// Strips known error/captcha titles (e.g. "GetYourGuide – Error", "Just a
// moment...") so they don't get cached as the resolved title.
function usableTitle(value: string): string {
  return value && !TITLE_ERROR_RE.test(value) ? value : ''
}

function fetchLinkTitle(rawUrl) {
  const url = String(rawUrl || '').trim()
  const key = canonicalTitleCacheKey(url)

  if (!key) {
    return Promise.resolve('')
  }

  if (titleCache.has(key)) {
    return Promise.resolve(titleCache.get(key))
  }

  if (titleInflight.has(key)) {
    return titleInflight.get(key)
  }

  const pending = fetchHtmlTitleWithCurl(url)
    .catch(() => '')
    .then(value => usableTitle((value || '').slice(0, 240)))
    .then(
      async value => value || usableTitle(((await fetchHtmlTitleWithRenderer(url).catch(() => '')) || '').slice(0, 240))
    )
    .then(clean => {
      cacheTitle(key, clean)
      titleInflight.delete(key)

      return clean
    })

  titleInflight.set(key, pending)

  return pending
}

async function resourceBufferFromUrl(rawUrl) {
  if (!rawUrl) {
    throw new Error('Missing URL')
  }

  if (rawUrl.startsWith('data:')) {
    const match = rawUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/s)

    if (!match) {
      throw new Error('Invalid data URL')
    }

    const mimeType = match[1] || 'application/octet-stream'
    const encoded = match[3] || ''
    const buffer = match[2] ? Buffer.from(encoded, 'base64') : Buffer.from(decodeURIComponent(encoded), 'utf8')

    return { buffer, mimeType }
  }

  if (/^file:/i.test(rawUrl)) {
    const { resolvedPath } = await resolveReadableFileForIpc(rawUrl, { purpose: 'Image file' })
    const buffer = await fs.promises.readFile(resolvedPath)

    return { buffer, mimeType: mimeTypeForPath(resolvedPath) }
  }

  const parsed = new URL(rawUrl)
  const client = parsed.protocol === 'https:' ? https : http

  return new Promise((resolve, reject) => {
    const req = client.get(parsed, res => {
      if ((res.statusCode || 500) >= 400) {
        reject(new Error(`Failed to fetch ${rawUrl}: ${res.statusCode}`))
        res.resume()

        return
      }

      const chunks = []
      res.on('error', reject)
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          buffer: Buffer.concat(chunks),
          mimeType: res.headers['content-type'] || 'application/octet-stream'
        })
      })
    })

    req.on('error', reject)
  })
}

async function copyImageFromUrl(rawUrl) {
  const { buffer } = (await resourceBufferFromUrl(rawUrl)) as any
  const image = nativeImage.createFromBuffer(buffer)

  if (image.isEmpty()) {
    throw new Error('Could not read image')
  }

  clipboard.writeImage(image)
}

async function saveImageFromUrl(rawUrl) {
  const { buffer, mimeType } = (await resourceBufferFromUrl(rawUrl)) as any
  const fallbackName = filenameFromUrl(rawUrl, `image${extensionForMimeType(mimeType) || '.png'}`)

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Image',
    defaultPath: fallbackName
  })

  if (result.canceled || !result.filePath) {
    return false
  }

  await fs.promises.writeFile(result.filePath, buffer)

  return true
}

async function writeComposerImage(buffer, ext = '.png') {
  const rawExt = String(ext || '.png')
    .trim()
    .toLowerCase()

  const normalizedExt = rawExt.startsWith('.') ? rawExt : `.${rawExt}`
  const safeExt = /^\.[a-z0-9]{1,5}$/.test(normalizedExt) ? normalizedExt : '.png'
  const dir = path.join(app.getPath('userData'), 'composer-images')
  await fs.promises.mkdir(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
  const random = crypto.randomBytes(3).toString('hex')
  const filePath = path.join(dir, `composer_${stamp}_${random}${safeExt}`)
  await fs.promises.writeFile(filePath, buffer)

  return filePath
}

function previewLabelForUrl(url) {
  return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
}

function expandUserPath(filePath) {
  const value = String(filePath || '').trim()

  if (value === '~') {
    return app.getPath('home')
  }

  if (value.startsWith(`~${path.sep}`) || value.startsWith('~/')) {
    return path.join(app.getPath('home'), value.slice(2))
  }

  return value
}

async function previewFileTarget(rawTarget, baseDir) {
  const raw = String(rawTarget || '').trim()
  const base = baseDir ? path.resolve(expandUserPath(baseDir)) : resolvePlobiCwd()

  let resolved = resolveRequestedPathForIpc(/^file:/i.test(raw) ? raw : expandUserPath(raw), {
    baseDir: base,
    purpose: 'Preview target'
  })

  if (directoryExists(resolved)) {
    resolved = path.join(resolved, 'index.html')
  }

  const ext = path.extname(resolved).toLowerCase()

  if (!fileExists(resolved)) {
    return null
  }

  ;({ resolvedPath: resolved } = await resolveReadableFileForIpc(resolved, { purpose: 'Preview target' }))

  const mimeType = mimeTypeForPath(resolved)
  const metadata = previewFileMetadata(resolved, mimeType)
  const isHtml = PREVIEW_HTML_EXTENSIONS.has(ext)
  const isImage = mimeType.startsWith('image/')
  const previewKind = isHtml ? 'html' : isImage ? 'image' : metadata.binary ? 'binary' : 'text'

  return {
    binary: metadata.binary,
    byteSize: metadata.byteSize,
    kind: 'file',
    large: metadata.large,
    label: path.basename(resolved),
    language: PREVIEW_LANGUAGE_BY_EXT[ext] || 'text',
    mimeType,
    path: resolved,
    previewKind,
    source: raw,
    url: pathToFileURL(resolved).toString()
  }
}

function previewUrlTarget(rawTarget) {
  const raw = String(rawTarget || '').trim()
  const url = new URL(raw)

  if (!['http:', 'https:'].includes(url.protocol)) {
    return null
  }

  if (!LOCAL_PREVIEW_HOSTS.has(url.hostname.toLowerCase())) {
    return null
  }

  if (url.hostname === '0.0.0.0') {
    url.hostname = '127.0.0.1'
  }

  return {
    kind: 'url',
    label: previewLabelForUrl(url),
    source: raw,
    url: url.toString()
  }
}

async function normalizePreviewTarget(rawTarget, baseDir) {
  const raw = String(rawTarget || '').trim()

  if (!raw) {
    return null
  }

  try {
    if (/^https?:\/\//i.test(raw)) {
      return previewUrlTarget(raw)
    }

    return await previewFileTarget(raw, baseDir)
  } catch {
    return null
  }
}

async function filePathFromPreviewUrl(rawUrl) {
  const { resolvedPath } = await resolveReadableFileForIpc(String(rawUrl || ''), { purpose: 'Preview file' })

  return resolvedPath
}

function sendPreviewFileChanged(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:preview-file-changed', payload)
}

async function watchPreviewFile(rawUrl) {
  const filePath = await filePathFromPreviewUrl(rawUrl)
  const watchDir = path.dirname(filePath)
  const targetName = path.basename(filePath)
  const id = crypto.randomBytes(12).toString('base64url')
  let timer = null

  const watcher = fs.watch(watchDir, (_eventType, filename) => {
    const changedName = filename ? path.basename(String(filename)) : ''

    if (changedName && changedName !== targetName) {
      return
    }

    if (timer) {
      clearTimeout(timer)
    }

    timer = setTimeout(() => {
      timer = null

      if (!fileExists(filePath)) {
        return
      }

      sendPreviewFileChanged({ id, path: filePath, url: pathToFileURL(filePath).toString() })
    }, PREVIEW_WATCH_DEBOUNCE_MS)
  })

  previewWatchers.set(id, {
    close: () => {
      if (timer) {
        clearTimeout(timer)
      }

      watcher.close()
    }
  })

  return { id, path: filePath }
}

function stopPreviewFileWatch(id) {
  const watcher = previewWatchers.get(id)

  if (!watcher) {
    return false
  }

  watcher.close()
  previewWatchers.delete(id)

  return true
}

function closePreviewWatchers() {
  for (const id of previewWatchers.keys()) {
    stopPreviewFileWatch(id)
  }
}

async function waitForPlobi(baseUrl, token) {
  // READY can fire before the event loop is responsive (Windows cold import /
  // GIL stalls — see web_server lifespan comments and "event loop stalled Ns"
  // in gui.log). A single 15s hung /api/status probe used to burn most of the
  // wait budget and surface "Timed out connecting … after 15000ms" even though
  // the socket was already listening. Prefer short probes + a longer overall
  // deadline so we ride out transient stalls without failing the boot.
  //
  // 2.5s per-probe timeout was far shorter than the backend's ~40s cold start
  // and leaked "… after 2500ms" into the boot-failure UI, misreporting a
  // still-starting backend as dead. Align with backend-probes.ts
  // PROBE_TIMEOUT_MS (15000) so a single probe can ride out a cold-import /
  // GIL-stall window; the 90s deadline still bounds the whole wait.
  const deadline = Date.now() + 90_000
  const probeTimeoutMs = 15_000
  let lastError = null

  while (Date.now() < deadline) {
    try {
      await fetchJson(`${baseUrl}/api/status`, token, { timeoutMs: probeTimeoutMs })

      return
    } catch (error) {
      lastError = error
      await new Promise(resolve => setTimeout(resolve, 400))
    }
  }

  throw new Error(`Plobi backend did not become ready: ${lastError?.message || 'timeout'}`)
}

function getWindowButtonPosition() {
  if (!IS_MAC) {
    return null
  }

  return mainWindow?.getWindowButtonPosition?.() || WINDOW_BUTTON_POSITION
}

function getNativeOverlayWidth() {
  return computeNativeOverlayWidth({ isWindows: IS_WINDOWS, isWsl: IS_WSL, isMac: IS_MAC })
}

function getWindowState() {
  return {
    isFullscreen: Boolean(mainWindow?.isFullScreen?.()),
    nativeOverlayWidth: getNativeOverlayWidth(),
    windowButtonPosition: getWindowButtonPosition()
  }
}

function sendBackendExit(payload) {
  // Intentional soft re-home (gateway mode apply) kills the child on purpose —
  // don't surface the "backend stopped" error toast / boot-failure path.
  if (softRehomeInProgress) {
    return
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:backend-exit', payload)
}

function sendClosePreviewRequested() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:close-preview-requested')
}

// Tell the renderer the machine just woke. Sleep silently drops the
// renderer's WebSocket to the local backend; the renderer reconnects on this
// signal so the chat composer doesn't stay stuck on "Starting Plobi...".
function sendPowerResume() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:power-resume')
}

let powerResumeRegistered = false

function registerPowerResumeListeners() {
  if (powerResumeRegistered) {
    return
  }

  powerResumeRegistered = true

  try {
    // 'resume' covers sleep/wake; 'unlock-screen' covers lock/unlock without a
    // full suspend. Either can drop an idle socket.
    powerMonitor.on('resume', sendPowerResume)
    powerMonitor.on('unlock-screen', sendPowerResume)
  } catch {
    // powerMonitor is unavailable before app 'ready' on some platforms; the
    // caller registers after 'ready', so this should not normally throw.
  }
}

function getAppIconPath() {
  return APP_ICON_PATHS.find(fileExists)
}

function sendOpenUpdatesRequested() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:open-updates')

  if (!mainWindow.isVisible()) {
    mainWindow.show()
  }

  mainWindow.focus()
}

function sendWindowStateChanged(nextIsFullscreen?: boolean) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  const state = getWindowState()

  if (typeof nextIsFullscreen === 'boolean') {
    state.isFullscreen = nextIsFullscreen
  }

  webContents.send('plobi:window-state-changed', state)
}

function buildApplicationMenu() {
  const template = []

  const checkForUpdatesItem = {
    label: 'Check for Updates…',
    click: () => sendOpenUpdatesRequested()
  }

  if (IS_MAC) {
    template.push({
      label: APP_NAME,
      submenu: [
        { label: `About ${APP_NAME}`, click: () => showAboutPanelFresh() },
        checkForUpdatesItem,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    })
  }

  template.push({
    label: 'File',
    submenu: [
      IS_MAC
        ? {
            accelerator: 'CommandOrControl+W',
            click: () => {
              if (previewShortcutActive) {
                sendClosePreviewRequested()
              } else {
                mainWindow?.close()
              }
            },
            label: 'Close'
          }
        : { role: 'quit' }
    ]
  })
  template.push({
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'delete' },
      { role: 'selectAll' }
    ]
  })
  template.push({
    label: 'View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      {
        label: 'Actual Size',
        accelerator: 'CommandOrControl+0',
        click: () => {
          setAndPersistZoomLevel(mainWindow, 0)
        }
      },
      {
        label: 'Zoom In',
        accelerator: 'CommandOrControl+Plus',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            setAndPersistZoomLevel(mainWindow, mainWindow.webContents.getZoomLevel() + 0.1)
          }
        }
      },
      {
        label: 'Zoom Out',
        accelerator: 'CommandOrControl+-',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            setAndPersistZoomLevel(mainWindow, mainWindow.webContents.getZoomLevel() - 0.1)
          }
        }
      },
      { type: 'separator' },
      { role: 'togglefullscreen' }
    ]
  })
  template.push({
    label: 'Window',
    submenu: IS_MAC
      ? [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }]
      : [{ role: 'minimize' }, { role: 'close' }]
  })
  template.push({
    label: 'Help',
    role: 'help',
    submenu: [checkForUpdatesItem]
  })

  return Menu.buildFromTemplate(template)
}

function toggleDevTools(window) {
  // DevTools is enabled in packaged builds so users can diagnose renderer
  // issues without needing a dev build. Trade-off: tiny attack surface
  // increase versus a much better support story when WS connection or
  // CSP issues surface in the field.
  const { webContents } = window

  if (webContents.isDevToolsOpened()) {
    webContents.closeDevTools()
  } else {
    webContents.openDevTools({ mode: 'detach' })
  }
}

function installDevToolsShortcut(window) {
  // F12 / Cmd+Opt+I works in both dev and packaged builds.
  window.webContents.on('before-input-event', (event, input) => {
    const key = input.key.toLowerCase()

    const isInspectShortcut =
      input.key === 'F12' ||
      (IS_MAC && input.meta && input.alt && key === 'i') ||
      (!IS_MAC && input.control && input.shift && key === 'i')

    if (!isInspectShortcut) {
      return
    }

    event.preventDefault()
    toggleDevTools(window)
  })
}

function installPreviewShortcut(window) {
  window.webContents.on('before-input-event', (event, input) => {
    const key = String(input.key || '').toLowerCase()
    const isPreviewCloseShortcut = key === 'w' && (IS_MAC ? input.meta : input.control) && !input.alt && !input.shift

    if (!isPreviewCloseShortcut || !previewShortcutActive) {
      return
    }

    event.preventDefault()
    sendClosePreviewRequested()
  })
}

// Zoom level is persisted in the renderer's own localStorage (per-origin,
// survives reloads/restarts) rather than a main-process JSON file. The main
// process owns setZoomLevel, so we mirror each change into localStorage and
// read it back on did-finish-load to re-apply after reloads or crash recovery.
import {
  clampZoomLevel,
  installZoomReassertOnWindowEvents,
  percentToZoomLevel,
  ZOOM_STORAGE_KEY,
  zoomLevelToPercent
} from './zoom'

function setAndPersistZoomLevel(window, zoomLevel) {
  if (!window || window.isDestroyed()) {
    return
  }

  const next = clampZoomLevel(zoomLevel)
  window.webContents.setZoomLevel(next)
  // Keep any open settings UI in sync, including changes made via the
  // keyboard shortcuts or the View menu.
  window.webContents.send('plobi:zoom:changed', { level: next, percent: zoomLevelToPercent(next) })
  window.webContents
    .executeJavaScript(
      `try { localStorage.setItem(${JSON.stringify(ZOOM_STORAGE_KEY)}, ${JSON.stringify(String(next))}) } catch {}`
    )
    .catch(error => rememberLog(`[zoom] persist failed: ${error?.message || error}`))
}

function restorePersistedZoomLevel(window) {
  if (!window || window.isDestroyed()) {
    return
  }

  window.webContents
    .executeJavaScript(
      `(() => { try { return localStorage.getItem(${JSON.stringify(ZOOM_STORAGE_KEY)}) } catch { return null } })()`
    )
    .then(stored => {
      if (stored == null || !window || window.isDestroyed()) {
        return
      }

      const level = clampZoomLevel(Number(stored))
      window.webContents.setZoomLevel(level)
    })
    .catch(error => rememberLog(`[zoom] restore failed: ${error?.message || error}`))
}

function installZoomShortcuts(window) {
  // Override Ctrl/Cmd + +/-/0 with half the default zoom step (0.1 vs 0.2).
  // The menu items handle this on macOS (where the menu is always present),
  // but on Linux/Windows the menu is null and Chromium's default handler
  // would use the full 0.2 step, so we intercept here for consistency.
  const ZOOM_STEP = 0.1
  window.webContents.on('before-input-event', (event, input) => {
    const mod = IS_MAC ? input.meta : input.control

    if (!mod || input.alt || input.shift) {
      return
    }

    const key = input.key

    if (key === '0') {
      event.preventDefault()
      setAndPersistZoomLevel(window, 0)
    } else if (key === '=' || key === '+') {
      event.preventDefault()
      setAndPersistZoomLevel(window, window.webContents.getZoomLevel() + ZOOM_STEP)
    } else if (key === '-') {
      event.preventDefault()
      setAndPersistZoomLevel(window, window.webContents.getZoomLevel() - ZOOM_STEP)
    }
  })
}

function installContextMenu(window) {
  window.webContents.on('context-menu', (_event, params) => {
    const template = []
    const hasSelection = Boolean(params.selectionText?.trim())
    const hasImage = params.mediaType === 'image' && Boolean(params.srcURL)
    const hasLink = Boolean(params.linkURL)
    const isEditable = Boolean(params.isEditable)

    if (hasImage) {
      template.push(
        {
          label: 'Open Image',
          click: () => {
            if (params.srcURL && !params.srcURL.startsWith('data:')) {
              openExternalUrl(params.srcURL)
            }
          },
          enabled: !params.srcURL.startsWith('data:')
        },
        {
          label: 'Copy Image',
          click: () => {
            void copyImageFromUrl(params.srcURL).catch(error => rememberLog(`Copy image failed: ${error.message}`))
          }
        },
        {
          label: 'Copy Image Address',
          click: () => clipboard.writeText(params.srcURL)
        },
        {
          label: 'Save Image As...',
          click: () => {
            void saveImageFromUrl(params.srcURL).catch(error => rememberLog(`Save image failed: ${error.message}`))
          }
        }
      )
    }

    if (hasLink) {
      if (template.length) {
        template.push({ type: 'separator' })
      }

      template.push(
        {
          label: 'Open Link',
          click: () => openExternalUrl(params.linkURL)
        },
        {
          label: 'Copy Link',
          click: () => clipboard.writeText(params.linkURL)
        }
      )
    }

    // Spell-check suggestions for the misspelled word under the caret.
    // Chromium surfaces them on `params.dictionarySuggestions`; we offer the
    // top 5 plus a "Add to dictionary" affordance.
    const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions : []

    if (isEditable && params.misspelledWord && suggestions.length > 0) {
      if (template.length) {
        template.push({ type: 'separator' })
      }

      for (const suggestion of suggestions.slice(0, 5)) {
        template.push({
          label: suggestion,
          click: () => window.webContents.replaceMisspelling(suggestion)
        })
      }

      template.push({ type: 'separator' })
      template.push({
        label: 'Add to dictionary',
        click: () => window.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      })
    }

    if (hasSelection || isEditable) {
      if (template.length) {
        template.push({ type: 'separator' })
      }

      if (isEditable) {
        template.push(
          { role: 'cut', enabled: params.editFlags.canCut },
          { role: 'copy', enabled: params.editFlags.canCopy },
          { role: 'paste', enabled: params.editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', enabled: params.editFlags.canSelectAll }
        )
      } else {
        template.push({ role: 'copy', enabled: params.editFlags.canCopy })
      }
    }

    if (!template.length) {
      template.push({ role: 'selectAll' })
    }

    Menu.buildFromTemplate(template).popup({ window })
  })
}

// Microphone capture for the voice composer. The renderer drives mic access
// through getUserMedia, which Chromium gates behind these two session hooks.
//
// The naive `details.mediaTypes.includes('audio')` check works on macOS but
// breaks on Windows: Chromium frequently fires the mic permission request with
// an empty/undefined `mediaTypes`, so the strict check denies it and
// getUserMedia throws NotAllowedError ("Microphone permission was denied").
// We therefore treat an audio-capture request as allowed whenever it's the
// 'media'/'audioCapture' permission AND mediaTypes either includes 'audio' OR
// is empty/absent (the Windows case). Video is still denied.
function isAudioCapturePermission(permission, details) {
  if (permission === 'audioCapture') {
    return true
  }

  if (permission !== 'media') {
    return false
  }

  const mediaTypes = details?.mediaTypes

  if (!Array.isArray(mediaTypes) || mediaTypes.length === 0) {
    // Windows: mediaTypes is often empty for a mic request. Don't deny on
    // missing metadata. (A video request would carry mediaTypes:['video'].)
    return true
  }

  return mediaTypes.includes('audio') && !mediaTypes.includes('video')
}

function installMediaPermissions() {
  // Async request handler: the prompt-style path (most platforms).
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(isAudioCapturePermission(permission, details))
  })

  // Synchronous check handler: Chromium consults this for getUserMedia on
  // Windows in addition to (or instead of) the request handler. Without it,
  // the check defaults to false and the mic is denied before the request
  // handler ever runs.
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, _origin, details) => {
    if (permission === 'media' || permission === ('audioCapture' as any) /* todo: is this needed? */) {
      // details.mediaType is a single string here (not the mediaTypes array).
      const mediaType = details?.mediaType

      if (mediaType === 'video') {
        return false
      }

      return true
    }

    return false
  })
}

// ---------------------------------------------------------------------------
// OAuth remote-gateway auth.
//
// Hosted Plobi gateways gate the dashboard behind an OAuth provider (e.g.
// Nous Research) instead of a static session token. The auth model is
// fundamentally different from the token path:
//
//   * REST is authed by HttpOnly session cookies (``plobi_session_at``),
//     established by a browser redirect round-trip (/login → IDP →
//     /auth/callback sets cookies). We cannot read the HttpOnly cookie value
//     in JS — instead we let an Electron BrowserWindow complete the round
//     trip into a PERSISTENT session partition, and thereafter route our REST
//     through Electron's ``net`` bound to that same partition so the cookie
//     jar attaches the cookie automatically.
//   * WebSocket upgrades require a single-use ``?ticket=`` minted at
//     ``POST /api/auth/ws-ticket`` (cookie-authed). The legacy ``?token=``
//     path is unconditionally rejected by gated gateways.
//   * Nous Portal now issues a 24h ROTATING, reuse-detected refresh token
//     alongside the ~15-min access token (Portal NAS #293 / plobi #37247).
//     Both are set as HttpOnly cookies (``plobi_session_at`` ~15 min,
//     ``plobi_session_rt`` 24h). When the AT cookie lapses but the RT cookie
//     is still alive, the gateway middleware transparently rotates a fresh AT
//     on the next authenticated request — so connectivity must NOT be gated on
//     the AT cookie alone. We probe liveness by actually minting a ws-ticket
//     (which triggers that server-side refresh) and treat a real 401 as
//     "needs re-login"; the AT-or-RT cookie presence check is only a cheap
//     "is the user signed in at all?" gate / display signal.
// ---------------------------------------------------------------------------

const OAUTH_SESSION_PARTITION = 'persist:plobi-remote-oauth'

function getOauthSession() {
  if (oauthSession || !app.isReady()) {
    return oauthSession
  }

  oauthSession = session.fromPartition(OAUTH_SESSION_PARTITION)

  return oauthSession
}

// Bare + prefixed variants of the session cookies live in
// connection-config.ts (cookiesHaveSession / cookiesHaveLiveSession). See
// that module for details.

async function hasOauthSessionCookie(baseUrl) {
  const sess = getOauthSession()

  if (!sess) {
    return false
  }

  const parsed = new URL(baseUrl)

  try {
    // Query by URL so the cookie jar applies Domain/Path/Secure scoping for us.
    const cookies = await sess.cookies.get({ url: baseUrl })

    return cookiesHaveSession(cookies)
  } catch {
    // Fall back to a host match if the URL query path errors.
    try {
      const cookies = await sess.cookies.get({ domain: parsed.hostname })

      return cookiesHaveSession(cookies)
    } catch {
      return false
    }
  }
}

// Like hasOauthSessionCookie, but returns true when EITHER a live access-token
// cookie OR a (longer-lived) refresh-token cookie is present. This is the right
// "is the user signed in at all?" check: an expired AT with a live RT is still
// a connectable session because the gateway rotates a fresh AT server-side on
// the next authenticated request. Gating on the AT alone forces a needless full
// re-login every ~15 min. Used for the Settings "connected" indicator and as a
// cheap early-out before attempting a network round-trip in resolveRemoteBackend.
async function hasLiveOauthSession(baseUrl) {
  const sess = getOauthSession()

  if (!sess) {
    return false
  }

  const parsed = new URL(baseUrl)

  try {
    const cookies = await sess.cookies.get({ url: baseUrl })

    return cookiesHaveLiveSession(cookies)
  } catch {
    try {
      const cookies = await sess.cookies.get({ domain: parsed.hostname })

      return cookiesHaveLiveSession(cookies)
    } catch {
      return false
    }
  }
}

async function clearOauthSession(baseUrl) {
  const sess = getOauthSession()

  if (!sess) {
    return
  }

  try {
    const cookies = await sess.cookies.get(baseUrl ? { url: baseUrl } : {})
    await Promise.all(
      cookies.map(c => {
        const scheme = c.secure ? 'https' : 'http'
        const cookieUrl = `${scheme}://${c.domain.replace(/^\./, '')}${c.path || '/'}`

        return sess.cookies.remove(cookieUrl, c.name).catch(() => undefined)
      })
    )
  } catch {
    // Best effort — a stale cookie self-expires anyway.
  }
}

// Open a gateway login window in the OAuth session partition, resolving once
// the access-token cookie appears (login done) or rejecting if the user closes
// the window first. The window navigates through the IDP and back to
// /auth/callback, which sets the session cookies on the partition; we poll the
// cookie jar rather than try to read the HttpOnly value.
//
// `silent` selects the URL the window loads, which decides interactive-vs-silent:
//   - silent=false (default): load ``/login`` — the public interstitial that
//     renders the "Log in with X" provider chooser. This is the interactive
//     remote-gateway login the settings UI drives.
//   - silent=true: load the PROTECTED root ``/`` instead. ``/login`` is a public
//     route, so loading it NEVER triggers the gate's auto-SSO and always shows
//     the chooser. Loading a protected page with no session cookie makes the
//     gate run ``_auto_sso_response``: single registered provider + a live
//     portal session in this partition → a silent 302 through
//     ``/auth/login`` → portal ``/oauth/authorize`` (auto-approves org members)
//     → ``/auth/callback``, which sets the gateway cookie with NO interactive
//     prompt. This is the per-agent cloud cascade (decisions.md Q5).
function openOauthLoginWindow(baseUrl, { silent = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!app.isReady()) {
      reject(new Error('Desktop is not ready to start an OAuth login.'))

      return
    }

    const sess = getOauthSession()

    if (!sess) {
      reject(new Error('OAuth session partition is unavailable.'))

      return
    }

    let settled = false
    let win = null
    let pollTimer = null
    let revealTimer = null

    const finish = err => {
      if (settled) {
        return
      }

      settled = true

      if (pollTimer) {
        clearInterval(pollTimer)
      }

      if (revealTimer) {
        clearTimeout(revealTimer)
      }

      try {
        if (win && !win.isDestroyed()) {
          win.destroy()
        }
      } catch {
        // window already torn down
      }

      if (err) {
        reject(err)
      } else {
        resolve({ baseUrl, ok: true })
      }
    }

    const checkCookie = async () => {
      if (settled) {
        return
      }

      if (await hasOauthSessionCookie(baseUrl)) {
        finish(null)
      }
    }

    try {
      win = new BrowserWindow({
        width: 520,
        height: 720,
        title: silent ? 'Connecting to Plobi Cloud agent…' : 'Sign in to Plobi gateway',
        autoHideMenuBar: true,
        // Silent cascade: start HIDDEN. The auto-SSO 302 chain completes in
        // well under a second, so the window normally never needs to show. We
        // only reveal it as a fallback if the cascade DOESN'T complete quickly
        // (e.g. the portal session lapsed and the gate fell through to the
        // interactive chooser) — see the reveal timer below.
        show: !silent,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          session: sess,
          webSecurity: true
        }
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))

      return
    }

    // Re-check the cookie jar on every successful navigation (the callback
    // redirect is the moment cookies get set) plus a low-frequency poll as a
    // belt-and-braces fallback for IDPs that finish via in-page JS.
    win.webContents.on('did-navigate', () => void checkCookie())
    win.webContents.on('did-redirect-navigation', () => void checkCookie())
    win.webContents.on('did-frame-navigate', () => void checkCookie())
    pollTimer = setInterval(() => void checkCookie(), 750)

    // Silent-mode reveal fallback: if the cascade hasn't settled shortly, the
    // auto-SSO didn't go through silently (no portal session, multi-provider,
    // loop-guard tripped, etc.) and the window is now showing an interactive
    // page. Reveal it so the user can complete sign-in manually rather than
    // staring at nothing. Cleared on finish().
    if (silent && win) {
      revealTimer = setTimeout(() => {
        try {
          if (!settled && win && !win.isDestroyed() && !win.isVisible()) {
            win.show()
          }
        } catch {
          // window torn down
        }
      }, 2500)
    }

    win.on('closed', () => {
      if (!settled) {
        finish(new Error('Login window closed before authentication completed.'))
      }
    })

    // ``next`` is intentionally omitted: the gateway lands on ``/`` after
    // login, which is a valid authenticated page that sets the cookies. We
    // only care that the cookie jar is populated.
    //
    // silent=true loads the protected root so the gate auto-SSOs (no chooser);
    // silent=false loads the public ``/login`` chooser for interactive sign-in.
    const normalizedBase = normalizeRemoteBaseUrl(baseUrl)
    const loginUrl = silent ? `${normalizedBase}/` : `${normalizedBase}/login`
    win.loadURL(loginUrl).catch(error => {
      finish(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

// JSON request routed through the OAuth session partition so the HttpOnly
// session cookie is attached automatically by Electron's net stack. Used for
// authed REST against a gated gateway, including minting WS tickets.
function fetchJsonViaOauthSession(url, options: any = {}) {
  return new Promise((resolve, reject) => {
    const sess = getOauthSession()

    if (!sess) {
      reject(new Error('OAuth session partition is unavailable.'))

      return
    }

    let parsed

    try {
      parsed = new URL(url)
    } catch (error) {
      reject(new Error(`Invalid URL: ${error.message}`))

      return
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`Unsupported Plobi backend URL protocol: ${parsed.protocol}`))

      return
    }

    const body = serializeJsonBody(options.body)
    const timeoutMs = resolveTimeoutMs(options.timeoutMs, DEFAULT_FETCH_TIMEOUT_MS)

    const request = electronNet.request({
      method: options.method || 'GET',
      url,
      session: sess,
      useSessionCookies: true,
      redirect: 'follow'
    } as any)

    setJsonRequestHeaders(request)

    // WP-AGENT-SINGLE-GATEWAY §3.3：与 fetchJson 同一条身份通道——OAuth 模式下
    // 桌面 plobi:api 桥同样把 X-Plobi-Agent 带下去（后端按请求解析身份）。
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        request.setHeader(key, String(value))
      }
    }

    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true

      try {
        request.abort()
      } catch {
        // already finished
      }

      reject(new Error(`Timed out connecting to Plobi backend after ${timeoutMs}ms`))
    }, timeoutMs)

    request.on('response', res => {
      const chunks = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        if (timedOut) {
          return
        }

        clearTimeout(timer)
        const text = Buffer.concat(chunks).toString('utf8')
        const statusCode = res.statusCode || 500

        if (statusCode >= 400) {
          const err = new Error(`${statusCode}: ${text || ''}`) as any
          err.statusCode = statusCode
          reject(err)

          return
        }

        if (!text) {
          resolve(null)

          return
        }

        const looksHtml = /^\s*<(?:!doctype|html)/i.test(text)
        const contentType = String(res.headers['content-type'] || res.headers['Content-Type'] || '')

        if (looksHtml || contentType.includes('text/html')) {
          reject(new Error(`Expected JSON from ${url} but got HTML (status ${statusCode}).`))

          return
        }

        try {
          resolve(JSON.parse(text))
        } catch {
          reject(new Error(`Invalid JSON from ${url} (status ${statusCode}): ${text.slice(0, 200)}`))
        }
      })
    })
    request.on('error', error => {
      if (timedOut) {
        return
      }

      clearTimeout(timer)
      reject(error)
    })

    if (body) {
      request.write(body)
    }

    request.end()
  })
}

// Mint a single-use WS ticket for a gated gateway. Returns the ticket string.
// Throws (with statusCode 401) if the session cookie is missing/expired —
// callers treat that as "needs re-login".
async function mintGatewayWsTicket(baseUrl) {
  const body = (await fetchJsonViaOauthSession(`${baseUrl}/api/auth/ws-ticket`, {
    method: 'POST',
    timeoutMs: 8_000
  })) as any

  const ticket = body?.ticket

  if (!ticket || typeof ticket !== 'string') {
    throw new Error('Gateway did not return a WS ticket.')
  }

  return ticket
}

// Build a fresh WS URL for the *current* connection. Critical for reconnects:
// OAuth WS tickets are single-use with a ~30s TTL, so the ticket baked into
// the cached connection's wsUrl is stale on the second connect. The renderer
// calls this immediately before every gateway.connect() so each WS upgrade
// carries a freshly-minted ticket. For local/token connections this just
// reuses the static token (no minting needed).
async function freshGatewayWsUrl(profile) {
  // WP-AGENT-SINGLE-GATEWAY §3.5：WS 的**身份不在连接上，在 RPC 上**——
  // `session.create` 的 params 带 profile，落到 session.profile_home，最终写成
  // 行级 `sessions.agent_id`。所以本地恒连主后端那一个网关；换 Agent 不换连接。
  // 仍按 profile 解析的唯一情形是它配了自己的**远程**后端（connection.json
  // `profiles[name]`）——那时必须回那个后端的 ws URL，否则连接会静默落回主后端。
  // A null/empty profile resolves to the primary, so legacy callers and
  // single-profile users are unchanged.
  const connection = await ensureBackend(profile)

  if (connection.authMode === 'oauth') {
    const ticket = await mintGatewayWsTicket(connection.baseUrl)

    return buildGatewayWsUrlWithTicket(connection.baseUrl, ticket)
  }

  // Local/token: the cached wsUrl already carries the (long-lived) token.
  return connection.wsUrl
}

// --- Plobi Cloud discovery + silent per-agent sign-in (cloud-auto-discovery
// Phase 3) ---------------------------------------------------------------
//
// The "cloud" connection mode lets a user sign in to the Nous portal ONCE in
// the OAuth session partition, then (a) discover their hosted agents and (b)
// connect to any of them with no second interactive sign-in. Both ride the one
// portal session cookie living in `persist:plobi-remote-oauth`:
//   - discovery  → GET {portal}/api/agents over the partition-bound net; the
//     portal session cookie authenticates it (NAS Phase 2.5 accepts the cookie).
//   - cascade    → opening an agent's own /login in the same partition hits the
//     portal's silent auto-approve (org member, existing session) and 302s back
//     with that agent's session cookie — no prompt. Each agent still completes
//     its own PKCE exchange; SSO removes the human click, not a security check.

// Canonical Nous portal base URL, overridable for staging/dev. Mirrors the CLI
// convention (plobi_cli/auth.py DEFAULT_NOUS_PORTAL_URL + the same env names)
// so a single override flips every Plobi surface to the same portal.
const DEFAULT_NOUS_PORTAL_URL = 'https://portal.nousresearch.com'

function resolvePortalBaseUrl() {
  const raw = process.env.PLOBI_PORTAL_BASE_URL || process.env.NOUS_PORTAL_BASE_URL || DEFAULT_NOUS_PORTAL_URL

  return String(raw).trim().replace(/\/+$/, '')
}

// Whether the OAuth partition currently holds a live Nous portal session — the
// credential that powers both discovery and the silent cascade. The portal
// authenticates via PRIVY, not the Plobi gateway session cookies, so this
// checks for the `privy-token` cookie on the portal host (NOT
// hasLiveOauthSession, which looks for plobi_session_at/rt that the portal
// never sets). See connection-config.ts cookiesHavePrivySession.
async function hasLivePortalSession() {
  const sess = getOauthSession()

  if (!sess) {
    return false
  }

  const portalBaseUrl = resolvePortalBaseUrl()
  const parsed = new URL(portalBaseUrl)

  try {
    const cookies = await sess.cookies.get({ url: portalBaseUrl })

    return cookiesHavePrivySession(cookies)
  } catch {
    try {
      const cookies = await sess.cookies.get({ domain: parsed.hostname })

      return cookiesHavePrivySession(cookies)
    } catch {
      return false
    }
  }
}

// Drive a one-time interactive portal sign-in in the OAuth partition. Unlike
// openOauthLoginWindow (which targets a gateway's /login), this lands on the
// portal itself so the resulting session cookie is portal-scoped — the cookie
// that authenticates discovery AND is reused for every silent per-agent
// cascade. Resolves once the portal session cookie appears.
function openPortalLoginWindow() {
  const portalBaseUrl = resolvePortalBaseUrl()

  return new Promise((resolve, reject) => {
    if (!app.isReady()) {
      reject(new Error('Desktop is not ready to start a Plobi Cloud sign-in.'))

      return
    }

    const sess = getOauthSession()

    if (!sess) {
      reject(new Error('OAuth session partition is unavailable.'))

      return
    }

    let settled = false
    let win = null
    let pollTimer = null

    const finish = err => {
      if (settled) {
        return
      }

      settled = true

      if (pollTimer) {
        clearInterval(pollTimer)
      }

      try {
        if (win && !win.isDestroyed()) {
          win.destroy()
        }
      } catch {
        // window already torn down
      }

      if (err) {
        reject(err)
      } else {
        resolve({ portalBaseUrl, ok: true })
      }
    }

    const checkCookie = async () => {
      if (settled) {
        return
      }

      // A live portal (Privy) session cookie means sign-in completed.
      if (await hasLivePortalSession()) {
        finish(null)
      }
    }

    try {
      win = new BrowserWindow({
        width: 520,
        height: 720,
        title: 'Sign in to Plobi Cloud',
        autoHideMenuBar: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          session: sess,
          webSecurity: true
        }
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))

      return
    }

    win.webContents.on('did-navigate', () => void checkCookie())
    win.webContents.on('did-redirect-navigation', () => void checkCookie())
    win.webContents.on('did-frame-navigate', () => void checkCookie())
    pollTimer = setInterval(() => void checkCookie(), 750)

    win.on('closed', () => {
      if (!settled) {
        finish(new Error('Sign-in window closed before authentication completed.'))
      }
    })

    // Land on the portal root; any authenticated portal page sets the session
    // cookie. We only care that the partition cookie jar is populated.
    win.loadURL(portalBaseUrl).catch(error => {
      finish(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

// Discover the hosted (Plobi Cloud) agents the signed-in user can see. Calls
// the NAS trimmed-summary endpoint over the partition-bound net, so the portal
// session cookie is attached automatically (no bearer needed — NAS accepts the
// cookie). Returns { agents } on success, or { needsOrgSelection: true, orgs }
// when the user belongs to multiple orgs and hasn't picked one yet (NAS 409
// org_selection_required). Pass `org` (a slug/id from a prior org list) to
// scope discovery to that org. Throws a needsCloudLogin-tagged error when no
// portal session is present.
async function discoverCloudAgents(org?: string) {
  const portalBaseUrl = resolvePortalBaseUrl()

  if (!(await hasLivePortalSession())) {
    const err = new Error(
      'You are not signed in to Plobi Cloud. Open Settings → Gateway, choose Plobi Cloud, and sign in.'
    ) as any

    err.needsCloudLogin = true
    throw err
  }

  const orgQuery = org ? `?org=${encodeURIComponent(org)}` : ''
  let body

  try {
    body = (await fetchJsonViaOauthSession(`${portalBaseUrl}/api/agents${orgQuery}`, {
      method: 'GET',
      timeoutMs: 15_000
    })) as any
  } catch (error) {
    // A 401 means the portal session lapsed between the liveness check and the
    // call — surface it as a re-login, not a generic failure.
    if (error && error.statusCode === 401) {
      const err = new Error('Your Plobi Cloud session has expired. Open Settings → Gateway and sign in again.') as any
      err.needsCloudLogin = true
      err.cause = error
      throw err
    }

    // A 409 means we're a multi-org user who hasn't picked an org. The body
    // carries the user's org list; surface it so the renderer shows a picker
    // and re-calls discovery with the chosen org. (fetchJsonViaOauthSession
    // throws on >=400 with err.statusCode + err.message "409: <json body>".)
    if (error && error.statusCode === 409) {
      const orgs = parseOrgSelectionError(error)

      if (orgs) {
        return { needsOrgSelection: true, orgs }
      }
    }

    throw error
  }

  return { agents: trimCloudAgents(body), org: trimCloudOrg(body?.org) }
}

// Project a NAS response org ({ id, slug, name, isPersonal }) to the trimmed
// shape the renderer persists, or null when absent/malformed.
function trimCloudOrg(org) {
  if (!org || typeof org !== 'object' || typeof org.id !== 'string') {
    return null
  }

  return {
    id: org.id,
    slug: typeof org.slug === 'string' ? org.slug : null,
    name: typeof org.name === 'string' ? org.name : org.id,
    isPersonal: Boolean(org.isPersonal),
    role: typeof org.role === 'string' ? org.role : 'MEMBER'
  }
}

// Extract the org list from a 409 org_selection_required error body. The error
// message is "409: <raw json>" (see fetchJsonViaOauthSession); parse defensively
// and return null if it isn't the shape we expect (caller then rethrows).
function parseOrgSelectionError(error) {
  const msg = String(error?.message || '')
  const jsonStart = msg.indexOf('{')

  if (jsonStart < 0) {
    return null
  }

  let parsed

  try {
    parsed = JSON.parse(msg.slice(jsonStart))
  } catch {
    return null
  }

  if (parsed?.error !== 'org_selection_required' || !Array.isArray(parsed.orgs)) {
    return null
  }

  return parsed.orgs
    .filter(o => o && typeof o === 'object' && typeof o.id === 'string')
    .map(o => ({
      id: o.id,
      slug: typeof o.slug === 'string' ? o.slug : null,
      name: typeof o.name === 'string' ? o.name : o.id,
      isPersonal: Boolean(o.isPersonal),
      role: typeof o.role === 'string' ? o.role : 'MEMBER'
    }))
}

// Project NAS's agent rows to the trimmed DTO the renderer consumes.
function trimCloudAgents(body) {
  const agents = Array.isArray(body?.agents) ? body.agents : []

  return agents
    .filter(a => a && typeof a === 'object' && typeof a.id === 'string')
    .map(a => ({
      id: a.id,
      name: typeof a.name === 'string' ? a.name : a.id,
      status: typeof a.status === 'string' ? a.status : 'unknown',
      dashboardUrl: typeof a.dashboardUrl === 'string' ? a.dashboardUrl : null,
      dashboardGatewayState: typeof a.dashboardGatewayState === 'string' ? a.dashboardGatewayState : 'unknown'
    }))
}

// Silent per-agent sign-in: open the selected agent dashboard's /login in the
// SAME OAuth partition. Because the user already holds a live portal session
// there, the agent's /oauth/authorize auto-approves (org member) and 302s back,
// setting that agent's gateway session cookie WITHOUT a second interactive
// prompt. Reuses openOauthLoginWindow — the window self-closes the instant the
// agent's session cookie lands (a silent flow finishes in well under a second;
// if the portal session were absent it would fall through to an interactive
// login, which the discovery gate already prevents). Returns once the agent's
// gateway session cookie is present.
async function cloudAgentSilentSignIn(dashboardUrl) {
  const baseUrl = normalizeRemoteBaseUrl(dashboardUrl)

  // Pre-req: a live portal session must exist, or this would surface an
  // interactive prompt rather than a silent cascade. Discovery already gates on
  // this, but a selection can arrive after the session lapsed.
  if (!(await hasLivePortalSession())) {
    const err = new Error('Your Plobi Cloud session has expired. Sign in to Plobi Cloud again.') as any
    err.needsCloudLogin = true
    throw err
  }

  await openOauthLoginWindow(baseUrl, { silent: true })

  return { baseUrl, connected: await hasOauthSessionCookie(baseUrl) }
}

function encryptDesktopSecret(value) {
  return encryptDesktopSecretStrict(value, safeStorage)
}

function decryptDesktopSecret(secret) {
  if (!secret || typeof secret !== 'object') {
    return ''
  }

  const value = String(secret.value || '')

  if (!value) {
    return ''
  }

  if (secret.encoding === 'safeStorage') {
    try {
      return safeStorage.decryptString(Buffer.from(value, 'base64'))
    } catch {
      return ''
    }
  }

  return value
}

// Validate + normalize the per-profile remote overrides map read from disk.
// Drops malformed names/entries and keeps only the recognized fields so a
// hand-edited or stale connection.json can't inject junk into resolution.
function sanitizeConnectionProfiles(raw: Record<string, any>) {
  if (!raw || typeof raw !== 'object') {
    return {}
  }

  const out = {}

  for (const [name, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object') {
      continue
    }

    if (name !== 'default' && !PROFILE_NAME_RE.test(name)) {
      continue
    }

    const cleaned: {
      mode: 'remote' | 'local' | 'cloud'
      url?: string
      authMode?: string
      token?: object
      org?: string
    } = {
      mode: modeIsRemoteLike(entry.mode) ? entry.mode : 'local'
    }

    const url = String(entry.url || '').trim()

    if (url) {
      cleaned.url = url
    }

    cleaned.authMode = normAuthMode(entry.authMode)

    if ((entry as any).token && typeof entry.token === 'object') {
      cleaned.token = entry.token
    }

    // Preserve the Plobi Cloud org tag on cloud-mode entries so Settings can
    // reopen into the same org for a per-profile cloud connection.
    if (cleaned.mode === 'cloud') {
      const org = String(entry.org || '').trim()

      if (org) {
        cleaned.org = org
      }
    }

    out[name] = cleaned
  }

  return out
}

function readDesktopConnectionConfig() {
  // Check if file changed on disk since last read (e.g. modified by another
  // process or an external tool).  Our own writes update the cache inline
  // via writeDesktopConnectionConfig, but external changes would be missed.
  let mtime = null

  try {
    mtime = fs.statSync(DESKTOP_CONNECTION_CONFIG_PATH).mtimeMs
  } catch {
    mtime = null
  }

  if (connectionConfigCache && connectionConfigCacheMtime === mtime) {
    return connectionConfigCache
  }

  let config = { mode: 'local', remote: {}, profiles: {} }

  try {
    const raw = fs.readFileSync(DESKTOP_CONNECTION_CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw)

    if (parsed && typeof parsed === 'object') {
      const remote = parsed.remote && typeof parsed.remote === 'object' ? parsed.remote : {}
      // authMode lives on the remote sub-object: 'oauth' (cookie + ws-ticket)
      // or 'token' (legacy static session token). Default to 'token' for
      // backward compatibility with configs written before OAuth support.
      remote.authMode = remote.authMode === 'oauth' ? 'oauth' : 'token'
      config = {
        mode: modeIsRemoteLike(parsed.mode) ? parsed.mode : 'local',
        remote,
        // Per-profile remote overrides: each profile may point at its own
        // backend (local spawn or its own remote URL). Preserved verbatim so
        // profileRemoteOverride() can resolve them; normalized lazily on save.
        profiles: sanitizeConnectionProfiles(parsed.profiles)
      }
    }
  } catch {
    // Missing or malformed connection settings should fall back to local.
  }

  connectionConfigCache = config
  connectionConfigCacheMtime = mtime

  return config
}

function writeDesktopConnectionConfig(config) {
  fs.mkdirSync(path.dirname(DESKTOP_CONNECTION_CONFIG_PATH), { recursive: true })
  writeFileAtomic(DESKTOP_CONNECTION_CONFIG_PATH, JSON.stringify(config, null, 2))
  connectionConfigCache = config
  connectionConfigCacheMtime = fs.statSync(DESKTOP_CONNECTION_CONFIG_PATH).mtimeMs
}

// Returns the desktop's chosen profile name, or null when unset. "default" is
// a valid stored value (pins the root PLOBI_HOME explicitly); null means "no
// preference" and preserves the legacy launch (no --profile flag).
function readActiveDesktopProfile() {
  try {
    const raw = fs.readFileSync(DESKTOP_PROFILE_CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    const name = parsed && typeof parsed.profile === 'string' ? parsed.profile.trim() : ''

    if (name && (name === 'default' || PROFILE_NAME_RE.test(name))) {
      return name
    }
  } catch {
    // Missing or malformed → no preference.
  }

  return null
}

function writeActiveDesktopProfile(name) {
  const value = typeof name === 'string' ? name.trim() : ''

  if (value && value !== 'default' && !PROFILE_NAME_RE.test(value)) {
    throw new Error(`Invalid profile name: ${value}`)
  }

  fs.mkdirSync(path.dirname(DESKTOP_PROFILE_CONFIG_PATH), { recursive: true })
  writeFileAtomic(DESKTOP_PROFILE_CONFIG_PATH, JSON.stringify({ profile: value || null }, null, 2))

  return value || null
}

// Sanitize a connection config into the renderer-facing shape. With no
// `profile` this describes the global/default connection (the existing
// behavior); with a `profile` it describes that profile's per-profile remote
// override (or an empty "local/inherit" view when the profile has none).
async function sanitizeDesktopConnectionConfig(config = readDesktopConnectionConfig(), profile = null) {
  const key = connectionScopeKey(profile)
  const scoped = key ? config.profiles?.[key] || null : null
  const block = key ? scoped || {} : config.remote || {}

  const envOverride = key ? false : Boolean(process.env.PLOBI_DESKTOP_REMOTE_URL)

  const remoteToken = decryptDesktopSecret(block.token)
  const authMode = normAuthMode(block.authMode)
  const remoteUrl = envOverride ? String(process.env.PLOBI_DESKTOP_REMOTE_URL || '') : String(block.url || '')
  // The env override forces a plain remote connection. Otherwise reflect the
  // saved mode, preserving 'cloud' (a Plobi Cloud connection — Q6) so the UI
  // reopens into the cloud picker; any non-remote-like value collapses to local.
  const savedMode = key ? scoped?.mode : config.mode
  const mode = envOverride ? 'remote' : modeIsRemoteLike(savedMode) ? savedMode : 'local'

  let remoteOauthConnected = false

  if (authMode === 'oauth' && remoteUrl) {
    try {
      // Display signal: treat a live RT cookie as "connected" even if the AT
      // cookie has lapsed — the gateway refreshes the AT on the next request,
      // so the session is still usable. The authoritative liveness check is
      // the ws-ticket mint in resolveRemoteBackend at actual connect time.
      remoteOauthConnected = await hasLiveOauthSession(remoteUrl)
    } catch {
      remoteOauthConnected = false
    }
  }

  return {
    mode,
    // Echo the scope back so the UI knows which profile (if any) this reflects.
    profile: key,
    remoteAuthMode: authMode,
    remoteOauthConnected,
    remoteUrl,
    // The persisted Plobi Cloud org (slug/id) for a cloud connection, or '' for
    // remote/local. Lets Settings → Gateway reopen into the same org.
    cloudOrg: mode === 'cloud' ? String(block.org || '') : '',
    remoteTokenPreview: tokenPreview(remoteToken),
    remoteTokenSet: Boolean(remoteToken),
    // The env override only forces the global/primary connection; a per-profile
    // scope is never overridden by PLOBI_DESKTOP_REMOTE_URL.
    envOverride
  }
}

// Build + validate a `{ url, authMode, token }` remote block. OAuth gateways
// authenticate via the login-window session cookie (verified at connect time in
// resolveRemoteBackend), so only token-auth remotes require a saved token.
// `org` (optional) is the Plobi Cloud org slug/id the instance was discovered
// under — persisted so Settings can reopen into the same org; omitted from the
// block when empty so plain remote connections stay unchanged.
function buildRemoteBlock(remoteUrl, authMode, token, org?: string) {
  if (authMode !== 'oauth' && !decryptDesktopSecret(token)) {
    throw new Error('Remote gateway session token is required.')
  }

  const block: { url: string; authMode: string; token: object; org?: string } = {
    url: normalizeRemoteBaseUrl(remoteUrl),
    authMode,
    token
  }

  const orgValue = typeof org === 'string' ? org.trim() : ''

  if (orgValue) {
    block.org = orgValue
  }

  return block
}

function coerceDesktopConnectionConfig(input: any = {}, existing = readDesktopConnectionConfig(), options: any = {}) {
  const persistToken = options.persistToken !== false
  const key = connectionScopeKey(input.profile)
  // 'cloud' and 'remote' both persist a remote-shaped block; 'cloud' is
  // remembered as its own provenance (Q6) and resolves to remote downstream.
  // Anything else collapses to local.
  const mode = modeIsRemoteLike(input.mode) ? input.mode : 'local'
  const remoteLike = modeIsRemoteLike(mode)

  // The block being edited: a per-profile entry or the global remote block.
  const rawExistingBlock = key ? existing.profiles?.[key] || {} : existing.remote || {}
  // Leaving a CLOUD connection unselects it: a cloud block's url/org/token
  // describe a discovered Plobi Cloud instance, NOT a user-owned remote gateway,
  // so switching to local or remote must NOT inherit them (otherwise the stale
  // cloud URL lingers and re-selecting Cloud looks "already connected"). When the
  // saved block was cloud and the new mode is not cloud, start from an empty
  // block. (remote↔local toggles still preserve a real remote URL as before.)
  const existingMode = key ? existing.profiles?.[key]?.mode : existing.mode
  const leavingCloud = existingMode === 'cloud' && mode !== 'cloud'
  const existingBlock = leavingCloud ? {} : rawExistingBlock
  const remoteUrl = String(input.remoteUrl ?? existingBlock.url ?? '').trim()
  // authMode: explicit input wins; otherwise inherit the saved value, default 'token'.
  const authMode = resolveAuthMode(input.remoteAuthMode, existingBlock.authMode)
  // Cloud org: only meaningful for 'cloud' mode. Explicit input wins; otherwise
  // inherit the saved org. A plain 'remote' connection never carries an org
  // (switching cloud→remote drops it), so it stays unset unless mode is cloud.
  const cloudOrg = mode === 'cloud' ? String(input.cloudOrg ?? existingBlock.org ?? '').trim() : ''
  const incomingToken = typeof input.remoteToken === 'string' ? input.remoteToken.trim() : ''

  const nextToken = incomingToken
    ? persistToken
      ? encryptDesktopSecret(incomingToken)
      : { encoding: 'plain', value: incomingToken }
    : existingBlock.token

  if (key) {
    // Per-profile scope: a remote/cloud entry pins this profile to its own
    // backend; a local entry clears the override so the profile inherits the
    // default. The mode tag (remote vs cloud) is preserved on the entry.
    const profiles = { ...(existing.profiles || {}) }

    if (remoteLike) {
      profiles[key] = { mode, ...buildRemoteBlock(remoteUrl, authMode, nextToken, cloudOrg) }
    } else {
      delete profiles[key]
    }

    return {
      mode: modeIsRemoteLike(existing.mode) ? existing.mode : 'local',
      remote: existing.remote || {},
      profiles
    }
  }

  const nextRemote = remoteLike
    ? buildRemoteBlock(remoteUrl, authMode, nextToken, cloudOrg)
    : { url: remoteUrl ? normalizeRemoteBaseUrl(remoteUrl) : remoteUrl, authMode, token: nextToken }

  // Preserve per-profile overrides when saving the global connection.
  return { mode, remote: nextRemote, profiles: existing.profiles || {} }
}

// Build a remote backend connection descriptor from an already-resolved remote
// config. Handles both auth models (OAuth ws-ticket vs static session token)
// and is shared by the per-profile, env, and global resolution paths. `token`
// is the DECRYPTED static token (or null in OAuth mode). `source` is a label
// for diagnostics ('profile' | 'env' | 'settings').
async function buildRemoteConnection(rawUrl, authMode, token, source) {
  const baseUrl = normalizeRemoteBaseUrl(rawUrl)

  if (authMode === 'oauth') {
    // OAuth gateway: auth comes from the session cookies in the OAuth
    // partition. Liveness is NOT "is the access-token cookie present?" —
    // Portal issues a 24h rotating refresh token (plobi #37247), and the
    // gateway middleware transparently rotates a fresh ~15-min access token
    // from it on the next authenticated request. So a session with an expired
    // AT cookie but a live RT cookie is still perfectly connectable. We
    // early-out only when neither cookie is present, then mint a ws-ticket as
    // the authoritative liveness check.
    if (!(await hasLiveOauthSession(baseUrl))) {
      const err = new Error(
        'Remote Plobi gateway uses OAuth, but you are not signed in. ' +
          'Open Settings → Gateway and click "Sign in", or switch back to Local.'
      ) as any

      err.needsOauthLogin = true
      throw err
    }

    let ticket

    try {
      ticket = await mintGatewayWsTicket(baseUrl)
    } catch (error) {
      const err = new Error(
        'Your remote gateway session has expired. ' + 'Open Settings → Gateway and click "Sign in" again.'
      ) as any

      err.needsOauthLogin = true
      err.cause = error
      throw err
    }

    return {
      baseUrl,
      mode: 'remote',
      source,
      authMode: 'oauth',
      // No static token in OAuth mode; REST is cookie-authed via the partition.
      token: null,
      wsUrl: buildGatewayWsUrlWithTicket(baseUrl, ticket)
    }
  }

  if (!token) {
    throw new Error(
      'Remote Plobi gateway is selected, but no session token is saved. ' +
        'Open Settings → Gateway and save a token, or switch back to Local.'
    )
  }

  return {
    baseUrl,
    mode: 'remote',
    source,
    authMode: 'token',
    token,
    wsUrl: buildGatewayWsUrl(baseUrl, token)
  }
}

// Resolve the remote backend for a given profile, or null when that profile
// should run a LOCAL backend. Precedence:
//   1. explicit per-profile remote override (connection.json `profiles[name]`)
//   2. env override (PLOBI_DESKTOP_REMOTE_URL/_TOKEN) — applies app-wide
//   3. global remote (connection.json `mode: 'remote'`)
// A null/empty profile resolves the env/global remote, so legacy callers and
// the connection test (which pass no profile) are unchanged.
async function resolveRemoteBackend(profile) {
  const config = readDesktopConnectionConfig()

  // 1. Per-profile override — "a profile with its own remote host". Wins even
  //    over the env override so an explicitly-configured profile always
  //    reaches its intended backend.
  const override = profileRemoteOverride(config, profile)

  if (override) {
    const token = override.authMode === 'oauth' ? null : decryptDesktopSecret(override.token)

    return buildRemoteConnection(override.url, override.authMode, token, 'profile')
  }

  // 2. Env override (global, token-auth only).
  const rawEnvUrl = process.env.PLOBI_DESKTOP_REMOTE_URL
  const rawEnvToken = process.env.PLOBI_DESKTOP_REMOTE_TOKEN

  if (rawEnvUrl) {
    if (!rawEnvToken) {
      throw new Error(
        'PLOBI_DESKTOP_REMOTE_URL is set but PLOBI_DESKTOP_REMOTE_TOKEN is not. ' +
          'Both must be provided to connect to a remote Plobi backend.'
      )
    }

    return buildRemoteConnection(rawEnvUrl, 'token', rawEnvToken, 'env')
  }

  // 3. Global remote (or cloud — cloud resolves to a remote backend, Q6).
  if (!modeIsRemoteLike(config.mode)) {
    return null
  }

  const authMode = normAuthMode(config.remote?.authMode)
  const token = authMode === 'oauth' ? null : decryptDesktopSecret(config.remote?.token)

  return buildRemoteConnection(config.remote?.url, authMode, token, 'settings')
}

// A remote profile's sessions live on its remote host's state.db, not on a local
// file the primary can open — so reads for it must route to the remote backend,
// not the local-disk fast path. These three helpers drive that (see
// interceptSessionReadForRemote).
function profileHasRemoteOverride(profile) {
  return Boolean(profileRemoteOverride(readDesktopConnectionConfig(), profile))
}

function configuredRemoteProfileNames() {
  const config = readDesktopConnectionConfig()

  return Object.keys(config.profiles || {}).filter(name => profileRemoteOverride(config, name))
}

// True when the app is in app-global remote mode (Settings → "All profiles" →
// Remote/Cloud, or the env override): a SINGLE remote backend serves every
// profile via ?profile=. Cloud counts — it resolves to a remote backend (Q6).
// Distinct from per-profile overrides — here there's one host for all.
function globalRemoteActive() {
  if (process.env.PLOBI_DESKTOP_REMOTE_URL) {
    return true
  }

  return modeIsRemoteLike(readDesktopConnectionConfig().mode)
}

// GET a profile's resolved backend (remote pool or local primary), parsed JSON.
async function fetchJsonForProfile(profile, path) {
  return requestJsonForProfile(profile, path, 'GET')
}

// Issue an arbitrary method against a profile's resolved backend, parsed JSON.
async function requestJsonForProfile(profile: string, path: string, method: Method, body?: string) {
  const conn = await ensureBackend(profile)
  const url = `${conn.baseUrl}${path}`
  const opts = { method, body, timeoutMs: DEFAULT_FETCH_TIMEOUT_MS }

  return conn.authMode === 'oauth' ? fetchJsonViaOauthSession(url, opts) : fetchJson(url, conn.token, opts)
}

async function probeRemoteAuthMode(rawUrl) {
  // Determine how a remote gateway expects callers to authenticate, WITHOUT
  // sending any credentials. ``/api/status`` is public on every Plobi
  // gateway (it backs the portal liveness probe) and reports:
  //   auth_required: true  → OAuth gate is engaged (cookie + ws-ticket auth)
  //   auth_required: false → loopback/--insecure: legacy session-token auth
  // ``/api/auth/providers`` (also public, only meaningful when gated) gives
  // the human-facing provider name(s) for the login button label.
  //
  // The settings UI calls this as the user types a URL so it can render an
  // OAuth login button vs a session-token entry box. Network/parse failures
  // surface as ``reachable: false`` rather than throwing, so a half-typed or
  // unreachable URL degrades to "can't tell yet" instead of a hard error.
  const baseUrl = normalizeRemoteBaseUrl(rawUrl)

  let status

  try {
    status = await fetchPublicJson(`${baseUrl}/api/status`, { timeoutMs: 8_000 })
  } catch (error: any) {
    return {
      baseUrl,
      reachable: false,
      authMode: 'unknown',
      providers: [],
      version: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }

  const authRequired = authModeFromStatus(status) === 'oauth'
  let providers = []

  if (authRequired) {
    // Best-effort: a gated gateway exposes the registered providers so the
    // button can read "Sign in with Nous Research" instead of a generic
    // label, and so a username/password provider can be distinguished from
    // an OAuth-redirect one (``supports_password``). A failure here doesn't
    // change the auth mode, so swallow it.
    try {
      const body = (await fetchPublicJson(`${baseUrl}/api/auth/providers`, { timeoutMs: 8_000 })) as any

      if (Array.isArray(body?.providers)) {
        providers = body.providers
          .filter(p => p && typeof p === 'object')
          .map(p => ({
            name: String(p.name || ''),
            displayName: String(p.display_name || p.name || ''),
            supportsPassword: Boolean(p.supports_password)
          }))
          .filter(p => p.name)
      }
    } catch {
      // Provider listing is optional metadata; the auth mode is already known.
    }
  }

  return {
    baseUrl,
    reachable: true,
    authMode: authRequired ? 'oauth' : 'token',
    providers,
    version: status?.version || null,
    error: null
  }
}

async function testDesktopConnectionConfig(input: any = {}) {
  const config = coerceDesktopConnectionConfig(input, readDesktopConnectionConfig(), { persistToken: false })
  const key = connectionScopeKey(input.profile)
  // The block under test: a per-profile entry or the global remote. Coerce has
  // already normalized the URL and resolved token inheritance for the scope.
  const block = key ? config.profiles?.[key] || null : config.remote

  const wantRemote =
    modeIsRemoteLike(block?.mode) || (!key && modeIsRemoteLike(config.mode)) || (modeIsRemoteLike(input.mode) && block)

  // ``/api/status`` is public on every gateway (no creds needed), so a
  // reachability test works for local, token, and oauth modes alike — we only
  // need a base URL. For a remote config we normalize the URL from the input;
  // for local we fall back to the resolved/started backend.
  let baseUrl
  let token = null
  let authMode = 'token'

  if (wantRemote && block?.url) {
    baseUrl = normalizeRemoteBaseUrl(block.url)
    authMode = normAuthMode(block.authMode)

    if (authMode !== 'oauth') {
      token = decryptDesktopSecret(block.token)
    }
  } else {
    const remote = (await resolveRemoteBackend(key)) || (await startPlobi())
    baseUrl = remote.baseUrl
    token = remote.token
    authMode = normAuthMode(remote.authMode)
  }

  const status = (await fetchJson(`${baseUrl}/api/status`, token, { timeoutMs: 8_000 })) as any

  // The HTTP status check above proves the backend is reachable, but the chat
  // surface only works once the renderer's live WebSocket to ``/api/ws``
  // connects — a separate transport with separate server-side guards (Host/
  // Origin, ws-ticket/token auth). Validating only the HTTP side produced a
  // false-positive "reachable" while the real boot still failed with "Could not
  // connect to Plobi gateway". Mirror the renderer's connect here so the test
  // reflects the full path the app actually uses.
  const wsUrl = await resolveTestWsUrl(baseUrl, authMode, token, { mintTicket: mintGatewayWsTicket })

  // Skip the WS leg only when the runtime genuinely lacks a WebSocket (so an
  // older Electron/Node never fails the test spuriously); Electron's main
  // process ships a global WebSocket on every supported version.
  if (wsUrl && typeof globalThis.WebSocket === 'function') {
    const probe = await probeGatewayWebSocket(wsUrl, { WebSocketImpl: globalThis.WebSocket })

    if (!probe.ok) {
      throw new Error(
        `Reached the gateway over HTTP, but the live WebSocket (/api/ws) connection failed: ${probe.reason} ` +
          'The HTTP check can pass while the WebSocket is blocked by a proxy, firewall, or gateway auth/origin guard.'
      )
    }
  }

  return {
    ok: true,
    baseUrl,
    version: status?.version || null
  }
}

function resetBootProgressForReconnect() {
  updateBootProgress(
    {
      error: null,
      message: 'Restarting desktop connection',
      phase: 'backend.resolve',
      progress: 4,
      running: true
    },
    { allowDecrease: true }
  )
}

function stopBackendChild(child) {
  if (!child || child.killed) {
    return
  }

  try {
    if (IS_WINDOWS && Number.isInteger(child.pid)) {
      forceKillProcessTree(child.pid)
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // Already gone.
  }
}

// Soft gateway-mode apply: tear down the primary without resetting boot UI or
// reloading the renderer. The shell stays up; the renderer wipes session lists
// (so skeletons retrigger) and re-dials. Distinct from hard re-home (profile
// switch / crash recovery), which still resets boot progress + reloads.
function resetPlobiConnection({ soft = false } = {}) {
  connectionPromise = null
  backendStartFailure = null

  stopBackendChild(plobiProcess)

  plobiProcess = null

  if (!soft) {
    resetBootProgressForReconnect()
  }
}

// Re-home the primary backend: reset connection state, then wait for the live
// dashboard process to actually exit (SIGKILL after 5s) so the next
// startPlobi() spawns fresh instead of racing the dying one. Shared by the
// connection-config and profile switch flows.
async function teardownPrimaryBackendAndWait({ soft = false } = {}) {
  // Capture the reference before resetPlobiConnection() nulls plobiProcess.
  const dying = plobiProcess && !plobiProcess.killed ? plobiProcess : null

  if (soft) {
    softRehomeInProgress = true
  }

  try {
    resetPlobiConnection({ soft })
    await waitForBackendExit(dying)
  } finally {
    if (soft) {
      softRehomeInProgress = false
    }
  }
}

function sendConnectionApplied() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  const { webContents } = mainWindow

  if (!webContents || webContents.isDestroyed()) {
    return
  }

  webContents.send('plobi:connection:applied')
}

async function waitForBackendExit(child, timeoutMs = 5000) {
  if (!child) {
    return
  }

  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }

  await new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      try {
        if (IS_WINDOWS && Number.isInteger(child.pid)) {
          forceKillProcessTree(child.pid)
        } else {
          child.kill('SIGKILL')
        }
      } catch {
        // Already gone.
      }

      resolve()
    }, timeoutMs)

    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

// The profile the primary (window) backend runs as. readActiveDesktopProfile()
// returns the desktop's stored preference, or null when unset (legacy launch
// that defers to active_profile / default).
function primaryProfileKey() {
  return readActiveDesktopProfile() || 'default'
}

// Per-profile respawn backoff. A pool backend that exits 1 used to be re-spawned
// by the very next caller (every 15 s status poll and every REST call routes
// through ensureBackend), which turned "the profile directory was never
// materialised" into 1173 identical Start/Error/exit cycles in desktop.log and a
// panel stuck on "checking" — a real fault that never reached a visible state.
// The guard owns the interval math (see ./deferred-sidecars.ts); the timers live
// here because this is the only place that can spawn.
const backendRespawnGuard = createBackendRespawnGuard()
const backendRespawnTimers = new Map()

// Stop tracking a profile's failed attempts. Returns whether a gate was held, so
// a success that never failed stays silent.
function clearPoolBackendRespawn(profile) {
  const timer = backendRespawnTimers.get(profile)

  if (timer) {
    clearTimeout(timer)
    backendRespawnTimers.delete(profile)
  }

  return backendRespawnGuard.clear(profile)
}

// Called when the pool stops *intending* to serve a profile (delete, LRU evict,
// idle reap): the backoff ends and its row leaves the ledger, so a profile the
// user removed does not stay red forever with nothing left to fix.
function forgetPoolBackendRow(profile) {
  clearPoolBackendRespawn(profile)

  if (deferredSidecarLedger.forget(profileBackendRowId(profile))) {
    updateBootProgress({ sidecars: deferredSidecarLedger.rows() })
    refreshTrayMenu()
  }
}

// Record one failed attempt: the visible `red` row first, then the schedule.
function reportPoolBackendFailure(profile, error) {
  const message = error instanceof Error ? error.message : String(error)
  const { attempt, autoRetry, delayMs, permanent } = backendRespawnGuard.arm(profile, message)

  // A profile that can never come up says so the same way every time. Put the cause
  // and the way out on the row once, and stop treating it like a backend that might
  // come up — the retry timer is what turned roster rows into thousands of
  // identical spawn cycles (see isMissingProfileFailure: three CLI shapes, one class).
  reportDeferredSubsystem(profileBackendRowId(profile), 'red', permanent ? missingProfileDetail(profile, message) : message)

  if (permanent) {
    rememberLog(
      `Plobi backend for profile "${profile}" can never come up as named, ` +
        'so no respawn timer was armed. The status row says which of the three CLI shapes ' +
        'this was (missing profile / unusable name / reserved name) and what would change it; ' +
        'a repeat request costs one line per hold window, not another process boot'
    )

    return
  }

  if (!autoRetry) {
    rememberLog(
      `Plobi backend for profile "${profile}" gave up auto-retry after ${attempt} attempts; ` +
        'it will be tried again on the next request for this profile'
    )

    return
  }

  rememberLog(
    `Plobi backend for profile "${profile}" is on respawn backoff (attempt ${attempt}, ` +
      `retrying in ${Math.round(delayMs / 1000)}s)`
  )

  const previous = backendRespawnTimers.get(profile)

  if (previous) {
    clearTimeout(previous)
  }

  const timer = setTimeout(() => {
    backendRespawnTimers.delete(profile)
    // Recovery path: if the profile directory appeared in the meantime, this
    // spawn succeeds and the red row flips back to ready on its own.
    ensureBackend(profile).catch(() => {})
  }, delayMs)

  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  backendRespawnTimers.set(profile, timer)
}

// Resolve a backend connection for the given profile. Routes the primary
// profile to startPlobi() (the window backend: boot UI, bootstrap, remote
// mode), and any OTHER profile to a lazily-spawned pool backend. An empty /
// unknown profile resolves to the primary, so all legacy callers are unchanged.
async function ensureBackend(profile) {
  assertNotQuitting()

  const key = profile && String(profile).trim() ? String(profile).trim() : primaryProfileKey()

  if (key === primaryProfileKey()) {
    return startPlobi()
  }

  // WP-AGENT-SINGLE-GATEWAY §3.1 + §3.5：本地**只有主后端一个进程**。
  // 「跟哪个 Agent 说话」是请求属性（REST 走 `X-Plobi-Agent` 头，WS 走 RPC 的
  // session.create params → session.profile_home → 行级 `sessions.agent_id`），
  // 不再靠「起一个带 `--profile` 的进程」来承载——那条路正是每个分身一个后端
  // 进程树的根源。唯一还要按 profile 解析连接的情况是**它配了自己的远程后端**
  // （connection.json `profiles[name]`），那是真需求，走下面的池路径（那里
  // entry.process 恒为 null，不起本地子进程）。
  if (!profileHasRemoteOverride(key)) {
    return startPlobi()
  }

  const existing = backendPool.get(key)

  if (existing) {
    existing.lastActiveAt = Date.now()

    return existing.connectionPromise
  }

  // Backoff gate: refuse to spawn again until the next attempt is due, and say
  // why. Returning null here is what stops the crash loop; the thrown message
  // carries the CLI's own error line so a blocked caller is not left guessing.
  const blocked = backendRespawnGuard.blockReason(key)

  if (blocked) {
    rememberLog(blocked)

    throw new Error(blocked)
  }

  evictLruPoolBackends(POOL_MAX_BACKENDS - 1)

  const entry = { process: null, port: null, token: null, connectionPromise: null, lastActiveAt: Date.now() }
  entry.connectionPromise = spawnPoolBackend(key, entry)
    .then(connection => {
      // Up again: drop the gate and let the red row go quiet by itself.
      if (clearPoolBackendRespawn(key)) {
        reportDeferredSubsystem(
          profileBackendRowId(key),
          'ready',
          `Plobi backend for profile "${key}" is up on port ${entry.port ?? '?'}`
        )
      }

      return connection
    })
    .catch(error => {
      backendPool.delete(key)
      reportPoolBackendFailure(key, error)
      throw error
    })
  backendPool.set(key, entry)
  startPoolIdleReaper()

  return entry.connectionPromise
}

// Mark a pool profile as recently used so the idle reaper spares it. The
// renderer calls this when it opens a profile's chat WS and periodically while
// streaming, since the main process can't see the direct renderer↔backend WS.
function touchPoolBackend(profile) {
  const key = profile && String(profile).trim() ? String(profile).trim() : null

  if (!key) {
    return
  }

  const entry = backendPool.get(key)

  if (entry) {
    entry.lastActiveAt = Date.now()
  }
}

// Evict least-recently-used pool backends until at most `keep` remain — but only
// ever evict backends without a live renderer socket (stale beyond the keepalive
// window). When every backend is actively kept alive we let the pool exceed the
// soft cap rather than kill a running session.
function evictLruPoolBackends(keep) {
  if (backendPool.size <= keep) {
    return
  }

  const now = Date.now()

  const evictable = [...backendPool.entries()]
    .filter(([, entry]) => now - (entry.lastActiveAt || 0) > POOL_KEEPALIVE_FRESH_MS)
    .sort((a, b) => (a[1].lastActiveAt || 0) - (b[1].lastActiveAt || 0))

  let removable = backendPool.size - Math.max(0, keep)

  for (const [profile] of evictable) {
    if (removable <= 0) {
      break
    }

    rememberLog(`Evicting idle profile backend "${profile}" (LRU cap ${POOL_MAX_BACKENDS})`)
    stopPoolBackend(profile)
    removable -= 1
  }
}

function startPoolIdleReaper() {
  if (poolIdleReaper) {
    return
  }

  poolIdleReaper = setInterval(() => {
    const now = Date.now()

    for (const [profile, entry] of [...backendPool.entries()]) {
      if (now - (entry.lastActiveAt || 0) > POOL_IDLE_MS) {
        rememberLog(`Reaping idle profile backend "${profile}" (idle > ${Math.round(POOL_IDLE_MS / 1000)}s)`)
        stopPoolBackend(profile)
      }
    }

    if (backendPool.size === 0 && poolIdleReaper) {
      clearInterval(poolIdleReaper)
      poolIdleReaper = null
    }
  }, 60_000)

  if (typeof poolIdleReaper.unref === 'function') {
    poolIdleReaper.unref()
  }
}

// Spawn an additional dashboard backend pinned to a named profile. Mirrors the
// local-spawn portion of startPlobi() but without the boot-progress UI,
// bootstrap, or remote handling (those belong to the primary backend only).
async function spawnPoolBackend(profile, entry) {
  // Same gate as the primary: a pool backend spawned during quit is the same orphan with a
  // different name. `stopAllPoolBackends()` already ran in `before-quit`, so nothing would ever
  // stop this child.
  assertNotQuitting()

  // A profile may point at its OWN remote backend (connection.json
  // `profiles[name]`), or inherit the app-wide remote (env / global settings).
  // In either case there is no local child to spawn — we just verify the
  // remote is reachable and hand back its connection descriptor. The pool
  // entry keeps `entry.process === null`, which stopPoolBackend/evict already
  // tolerate.
  const remote = await resolveRemoteBackend(profile)

  if (remote) {
    await waitForPlobi(remote.baseUrl, remote.token)

    return {
      ...remote,
      profile,
      logs: plobiLog.slice(-80),
      ...getWindowState()
    }
  }

  // 单后端（裁定 168）：本地不再为 profile 起第二个进程。走到这里只有一种
  // 可能——调用方认为该 profile 有自己独立的落点，但它既不是主后端、也没有
  // 配远程后端。此时诚实的做法是报错，而不是悄悄起一个带 `--profile` 的
  // 子进程把架构退回多后端。
  throw new Error(
    `No separate backend for profile "${profile}": a local profile shares the single ` +
      'primary backend (identity is per-request; configure a remote backend in ' +
      'connection.json if this profile must run elsewhere).'
  )
}

function stopPoolBackend(profile) {
  const entry = backendPool.get(profile)

  if (!entry) {
    forgetPoolBackendRow(profile)

    return
  }

  backendPool.delete(profile)
  forgetPoolBackendRow(profile)
  stopBackendChild(entry.process)
}

async function teardownPoolBackendAndWait(profile) {
  const entry = backendPool.get(profile)

  if (!entry) {
    forgetPoolBackendRow(profile)

    return
  }

  backendPool.delete(profile)

  forgetPoolBackendRow(profile)
  stopBackendChild(entry.process)

  await waitForBackendExit(entry.process)
}

function stopAllPoolBackends() {
  for (const profile of [...backendPool.keys()]) {
    stopPoolBackend(profile)
  }
}

function profileNameFromDeleteRequest(request) {
  if (!request || String(request.method || 'GET').toUpperCase() !== 'DELETE') {
    return null
  }

  const match = String(request.path || '').match(/^\/api\/profiles\/([^/?#]+)(?:[?#].*)?$/)

  if (!match) {
    return null
  }

  let raw = ''

  try {
    raw = decodeURIComponent(match[1])
  } catch {
    return null
  }

  const name = raw.trim()

  if (!name) {
    return null
  }

  if (name.toLowerCase() === 'default') {
    return 'default'
  }

  return name.toLowerCase()
}

// Returns the profile name whose backend was torn down, or null when the
// request is not a profile-delete.  The caller uses this to skip ensureBackend
// for the just-torn-down profile — otherwise ensureBackend respawns a pool
// backend whose ensure_plobi_home() recreates the deleted profile directory.
async function prepareProfileDeleteRequest(request) {
  const profile = profileNameFromDeleteRequest(request)

  if (!profile || profile === 'default' || !PROFILE_NAME_RE.test(profile)) {
    return null
  }

  if (profile === primaryProfileKey()) {
    writeActiveDesktopProfile('default')
    await teardownPrimaryBackendAndWait()

    return profile
  }

  await teardownPoolBackendAndWait(profile)

  return profile
}

async function startPlobi() {
  // Quit gate first: this is the call the renderer makes on every reconnect, including the one
  // triggered by our own 'backend exit' broadcast during quit. It has to answer before the
  // latched-failure checks, or a quit that happens to follow a failed boot would report the
  // stale error instead of "we are on our way out".
  assertNotQuitting()

  // Latched-failure short-circuit: once bootstrap has failed in this
  // process, every subsequent startPlobi() call re-throws the same error
  // without re-running install.ps1. This prevents the renderer's
  // ensureGatewayOpen retries (and any other getConnection callers) from
  // restarting a 5-10 minute install loop while the user is still reading
  // the failure overlay.
  if (bootstrapFailure) {
    throw bootstrapFailure
  }

  if (backendStartFailure) {
    throw backendStartFailure
  }

  if (connectionPromise) {
    return connectionPromise
  }

  connectionPromise = (async () => {
    await advanceBootProgress('backend.resolve', 'Resolving Plobi backend', 8)
    // Resolve for the desktop's primary profile so a per-profile remote
    // override on the active profile is honored (falls back to env / global).
    const remote = await resolveRemoteBackend(primaryProfileKey())

    if (remote) {
      await advanceBootProgress('backend.remote', `Connecting to remote Plobi backend at ${remote.baseUrl}`, 24)
      await waitForPlobi(remote.baseUrl, remote.token)
      updateBootProgress({
        phase: 'backend.ready',
        message: 'Remote Plobi backend is ready',
        progress: 94,
        running: true,
        error: null
      })

      return {
        baseUrl: remote.baseUrl,
        mode: 'remote',
        source: remote.source,
        authMode: remote.authMode || 'token',
        token: remote.token,
        wsUrl: remote.wsUrl,
        logs: plobiLog.slice(-80),
        ...getWindowState()
      }
    }

    // Mutual exclusion with an in-app update (#50238). If this instance was
    // relaunched while the Tauri updater is still applying an update, spawning
    // a local backend now re-locks the venv shim and gets killed by the
    // updater's straggler cleanup — looping. Park until the update finishes (or
    // is detected stale), THEN start the backend. Local backends only; remote
    // connections returned above and never touch the install tree.
    await waitForUpdateToFinish()

    // One product, one version: a packaged install carries the backend source
    // inside resources/backend, and the live backend in PLOBI_HOME/plobi-agent
    // must be byte-identical to it. A release upgrade already does this via
    // the update helper; this startup check covers the other ways the two can
    // drift (a bootstrap clone left by an older install, a half-finished
    // upgrade). It is silent, idempotent and dev-safe — see backend-align.ts.
    // Must run BEFORE ensureRuntime: the align installer replaces source files
    // under plobi-agent, which must not be locked by a backend we just spawned.
    if (IS_PACKAGED && INSTALL_STAMP) {
      // 必须 await。对齐 installer 会删掉并重写 plobi-agent 下的源码树，而下一行
      // 的 ensureRuntime 马上就要在同一棵树里起后端。原来是 fire-and-forget：
      // 后端进程先把 python.exe / .py 句柄锁住，installer 的 Remove-Item 静默失败
      // 后照旧 Copy-Item -Recurse，源码被复制进旧目录（<dir>\<dir> 嵌套），
      // installer 还报 ok:true —— 桌面端于是永远卡在 CONNECTING（0.3.6 现场）。
      try {
        const { launchBackendAlign } = await import('./backend-align')

        const outcome = await launchBackendAlign(
          {
            agentDir: path.join(PLOBI_HOME, 'plobi-agent'),
            bundledBackend: path.join(process.resourcesPath, 'backend'),
            bootstrapMarker: path.join(PLOBI_HOME, 'plobi-agent', '.plobi-bootstrap-complete')
          },
          line => rememberLog(line)
        )

        if (outcome.aligned) {
          // 源码树刚被换成包内那份，凭证也要跟着落到当前桌面版本，否则下次启动
          // evaluateBootstrapMarker() 会判成「运行时属于别的版本」并触发重建。
          try {
            writeBootstrapMarker({ pinnedBranch: '', pinnedCommit: 'bundled' })
            rememberLog('[backend-align] bootstrap marker refreshed for this desktop version')
          } catch (err) {
            rememberLog(`[backend-align] could not write bootstrap marker: ${(err as Error).message}`)
          }
        } else if (!outcome.skipped) {
          rememberLog(
            `[backend-align] live backend is STILL stale after the align (exit=${String(outcome.exitCode)}). ` +
            'The desktop is about to start the old source in ' + path.join(PLOBI_HOME, 'plobi-agent') + '.'
          )
        }
      } catch (err) {
        rememberLog(`[backend-align] check failed: ${String(err)}`)
      }
    }

    const token = crypto.randomBytes(32).toString('base64url')
    // --host/--port resolved by serveBackendArgs: defaults to 127.0.0.1:<ephemeral>
    // (loopback + OS-assigned port) so the desktop auto-discovery contract is
    // preserved; flips to 0.0.0.0:8787 when PLOBI_LAN=1 is set (process env or
    // $PLOBI_HOME/.env) so the Plobi App on the same Wi-Fi can pair.
    // WP-AGENT-SINGLE-GATEWAY §3.2：主后端**不再带身份旗**——后端进程不带
    // `--profile`。「当前在跟哪个 Agent 说话」是请求属性（REST 走
    // `X-Plobi-Agent` 头、WS 走 RPC 的 session.create params），不是进程属性；
    // 身份旗只会把整个进程的 PLOBI_HOME 钉死到某一家。
    // `active-profile.json` 保留读写——它现在是 renderer 侧的 UI 状态（记住上次
    // 选中的 Agent，用户 22:1x 拍「跨重启记住」），但不再参与后端启动。
    // 零数据迁移：`--profile default` 本来就 ≡ 顶层家（resolve_profile_env）。
    const backendArgs = serveBackendArgs()

    await advanceBootProgress('backend.runtime', 'Resolving Plobi runtime', 28)
    const backend = await ensureRuntime(resolvePlobiBackend(backendArgs))
    // Route old runtimes (no `serve`) through the legacy `dashboard --no-open`.
    backend.args = getBackendArgsForRuntime(backend)
    const plobiCwd = resolvePlobiCwd()
    const webDist = resolveWebDist()
    const readyFile = backend.readyFile ? makeDashboardReadyFile() : null

    await advanceBootProgress('backend.spawn', `Starting Plobi backend via ${backend.label}`, 84)
    rememberLog(`Starting Plobi backend via ${backend.label}`)

    // 2b-1：`PLOBI_AGENT_ID` 是**子进程**的身份键，真 `-p` 不在这个进程里——
    // electron 起的主后端是全 Agent 共享的一条（见上面 §3.2：身份是请求属性）。
    // 万一 electron 自己是被 `plobi -p ...` 拉起来的，env 里会带着上一层的
    // 身份；直接继承会把这条共享后端的所有会话都记到同一家头上，所以显式摘掉。
    // 真正需要双写的 worker 在 Python 侧：plobi_cli/kanban_db.py 里同处写
    // `-p <派生 slug>` 与 `PLOBI_AGENT_ID=<名册 name>`。
    const backendEnv: NodeJS.ProcessEnv = {
      // dedupeEnvKeys：继承来的 `plobi_home` / `mind_root` 这类**另一种拼写**会在
      // Node 里与我们要注入的 PLOBI_HOME / MIND_ROOT 并存（Node 的 env 对象区分大小写，
      // Windows 的环境块不区分）⇒ 子进程到底读到哪一行取决于块内顺序。
      // 先按"后写覆盖"收敛成一种拼写，下面 backend.env 里那三格才真的说了算。
      ...dedupeEnvKeys(process.env),
      // Explicitly pin PLOBI_HOME for the child so Python's get_plobi_home()
      // resolves to the SAME location our resolvePlobiHome() picked. Without
      // this pin, Python falls back to ~/.plobi on every platform — fine on
      // mac/linux (where our default matches), but on Windows our default is
      // %LOCALAPPDATA%\plobi, which differs from C:\Users\<u>\.plobi.
      // Mismatch would split config / sessions / .env / logs across two
      // directories. install.ps1 sets PLOBI_HOME via setx; the desktop
      // can't reliably do that, so we set it inline for every spawn.
      PLOBI_HOME,
      ...backend.env,
      // 数据目录下的 bin 里是 uv 与我们自带的 ripgrep —— 它是这次启动刚装出来的，
      // 进程自己的 PATH 里还没有 ⇒ 显式加上，Agent 的工具就能直接用 rg。
      PATH: pathWithPlobiManagedNode(path.join(PLOBI_HOME, 'bin'), String(backend.env?.PATH || '')),
      TERMINAL_CWD: plobiCwd,
      PLOBI_DASHBOARD_SESSION_TOKEN: token,
      // Marks this dashboard backend as desktop-spawned so it runs the cron
      // scheduler tick loop (the gateway isn't running under the app).
      PLOBI_DESKTOP: '1',
      PLOBI_WEB_DIST: webDist,
      // The backend reads the quota catalogue from the hub we started (裁定 46:
      // one catalogue, one truth). Handing it the base we actually use keeps
      // the two processes on the same hub even when the port is overridden
      // (a dev run beside an installed one, or a test hub).
      PLOBI_BEZEL_URL: PRODUCT_QUOTA_BASE,
      ...(readyFile ? { PLOBI_DESKTOP_READY_FILE: readyFile } : {})
    }

    delete backendEnv.PLOBI_AGENT_ID

    plobiProcess = spawn(
      backend.command,
      backend.args,
      hiddenWindowsChildOptions({
        cwd: plobiCwd,
        env: backendEnv,
        shell: backend.shell,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    )

    plobiProcess.stdout.on('data', rememberLog)
    plobiProcess.stderr.on('data', rememberLog)
    let backendReady = false
    let rejectBackendStart = null

    const backendStartFailed = new Promise((_resolve, reject) => {
      rejectBackendStart = reject
    })

    plobiProcess.once('error', error => {
      rememberLog(`Plobi backend failed to start: ${error.message}`)
      updateBootProgress(
        {
          error: error.message,
          message: `Plobi backend failed to start: ${error.message}`,
          phase: 'backend.error',
          running: false
        },
        { allowDecrease: true }
      )
      plobiProcess = null
      connectionPromise = null
      sendBackendExit({ code: null, signal: null, error: error.message })
      rejectBackendStart?.(error)
    })
    plobiProcess.once('exit', (code, signal) => {
      rememberLog(`Plobi backend exited (${signal || code})`)
      plobiProcess = null
      connectionPromise = null
      sendBackendExit({ code, signal })

      if (!backendReady) {
        const message = `Plobi backend exited before it became ready (${signal || code}).`
        updateBootProgress(
          {
            error: message,
            message,
            phase: 'backend.error',
            running: false
          },
          { allowDecrease: true }
        )
        rejectBackendStart?.(
          new Error(
            `Plobi backend exited before it became ready (${signal || code}). Log: ${DESKTOP_LOG_PATH}\n${recentPlobiLog()}`
          )
        )
      }
    })

    await advanceBootProgress('backend.port', 'Waiting for Plobi backend to launch', 86)

    // Discover the ephemeral port the child bound to
    const port = await Promise.race([
      waitForDashboardPortAnnouncement(plobiProcess, { readyFile }),
      backendStartFailed
    ])

    if (readyFile) {
      fs.unlink(readyFile, () => {})
    }

    const baseUrl = `http://127.0.0.1:${port}`
    await advanceBootProgress('backend.wait', 'Waiting for Plobi backend to become ready', 90)
    await Promise.race([waitForPlobi(baseUrl, token), backendStartFailed])
    backendReady = true
    backendStartFailure = null

    const authToken = await adoptServedDashboardToken(baseUrl, token, {
      // The exit/error handlers null plobiProcess when the child dies.
      childAlive: () => plobiProcess !== null && plobiProcess.exitCode === null && !plobiProcess.killed,
      rememberLog
    })

    updateBootProgress({
      phase: 'backend.ready',
      message: 'Plobi backend is ready. Finalizing desktop startup',
      progress: 94,
      running: true,
      error: null
    })

    // R-019 MVP: product sidecars (chatlog :5030 + bezel :8000). Never block boot.
    ensureLocalSidecars()

    return {
      baseUrl,
      mode: 'local',
      source: 'local',
      authMode: 'token',
      token: authToken,
      wsUrl: `ws://127.0.0.1:${port}/api/ws?token=${encodeURIComponent(authToken)}`,
      logs: plobiLog.slice(-80),
      ...getWindowState()
    }
  })().catch(error => {
    const message = error instanceof Error ? error.message : String(error)
    backendStartFailure = error instanceof Error ? error : new Error(message)
    updateBootProgress(
      {
        error: message,
        message: `Desktop boot failed: ${message}`,
        phase: 'backend.error',
        running: false
      },
      { allowDecrease: true }
    )
    connectionPromise = null
    throw error
  })

  return connectionPromise
}

// Shared navigation guards + window chrome wiring applied to every window
// (the primary plus any secondary session windows). Factored out of
// createWindow() so secondary windows can't drift from the main window's
// security posture: external links open in the OS browser, in-app navigation
// stays confined to the dev server / packaged file URL, and the preview /
// devtools / zoom / context-menu affordances behave identically everywhere.
//
// `zoom` is opt-out for the pet overlay: it sizes its own OS window to fit the
// sprite in unzoomed CSS px (overlayWindowSize -> setBounds) and has its own
// Alt+wheel scale, so inheriting the global UI zoom would render the mascot
// larger than its window and crop it. Chat windows keep zoom on.
function wireCommonWindowHandlers(win, { zoom = true }: { zoom?: boolean } = {}) {
  installPreviewShortcut(win)
  installDevToolsShortcut(win)

  if (zoom) {
    installZoomShortcuts(win)
    // Re-apply persisted zoom on show/restore (Windows drops webContents zoom on
    // minimize/restore) and on first load (reloads / crash recovery).
    installZoomReassertOnWindowEvents(win, () => restorePersistedZoomLevel(win))
    win.webContents.once('did-finish-load', () => restorePersistedZoomLevel(win))
  }

  installContextMenu(win)
  win.webContents.setWindowOpenHandler(details => {
    openExternalUrl(details.url)

    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if ((DEV_SERVER && url.startsWith(DEV_SERVER)) || (!DEV_SERVER && url.startsWith('file:'))) {
      return
    }

    event.preventDefault()
    openExternalUrl(url)
  })
}

// Secondary "session windows" — one extra OS window per chat so a user can
// work with multiple chats side by side. The registry guarantees one window
// per sessionId (re-opening focuses the existing window) and self-cleans on
// close. The primary mainWindow is never tracked here. Pure logic + the URL
// builder live in session-windows.ts so they stay unit-testable.
const sessionWindows = createSessionWindowRegistry()

function focusWindow(win) {
  if (!win || win.isDestroyed()) {
    return
  }

  if (win.isMinimized()) {
    win.restore()
  }

  if (!win.isVisible()) {
    win.show()
  }

  win.focus()
}

function spawnSecondaryWindow({
  sessionId,
  watch,
  newSession
}: { sessionId?: string; watch?: boolean; newSession?: boolean } = {}) {
  const icon = getAppIconPath()

  const win = new BrowserWindow({
    width: SESSION_WINDOW_MIN_WIDTH,
    height: SESSION_WINDOW_MIN_HEIGHT,
    minWidth: SESSION_WINDOW_MIN_WIDTH,
    minHeight: SESSION_WINDOW_MIN_HEIGHT,
    title: 'Plobi',
    titleBarStyle: 'hidden',
    titleBarOverlay: getTitleBarOverlayOptions(),
    trafficLightPosition: IS_MAC ? WINDOW_BUTTON_POSITION : undefined,
    vibrancy: IS_MAC ? 'sidebar' : undefined,
    opacity: windowOpacity(),
    icon,
    // Don't show until the renderer's first themed paint is ready. macOS
    // `vibrancy` ignores `backgroundColor` and paints a translucent OS
    // material (which follows the OS appearance, not the app theme), so a
    // dark-themed app on a light-mode Mac flashes white until the renderer
    // covers it. ready-to-show fires after the boot-time paint in
    // themes/context.tsx, so the window appears already themed.
    show: false,
    backgroundColor: getWindowBackgroundColor(),
    webPreferences: chatWindowWebPreferences(PRELOAD_PATH)
  })

  if (IS_MAC) {
    win.setWindowButtonPosition?.(WINDOW_BUTTON_POSITION)
  }

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
    }
  })

  win.on('enter-full-screen', () => sendWindowStateChanged(true))
  win.on('leave-full-screen', () => sendWindowStateChanged(false))

  wireCommonWindowHandlers(win)

  win.loadURL(
    buildSessionWindowUrl(sessionId, {
      devServer: DEV_SERVER,
      rendererIndexPath: DEV_SERVER ? undefined : resolveRendererIndex(),
      watch,
      newSession
    })
  )

  return win
}

// Open (or focus) a standalone window for a single chat session.
function createSessionWindow(sessionId, { watch = false } = {}) {
  return sessionWindows.openOrFocus(sessionId, () => spawnSecondaryWindow({ sessionId, watch }))
}

// Open a fresh compact window on the new-session draft (#/). Not registry-keyed:
// like ⌘N in a browser, every press opens a new window — and a draft window that
// later converts to a real session must not get refocused as if it were blank.
function createNewSessionWindow() {
  return spawnSecondaryWindow({ newSession: true })
}

// The pet overlay: a single transparent, frameless, always-on-top window that
// hosts ONLY the floating mascot. Shift-clicking the in-window pet "pops it out"
// here so it can leave the app's bounds and stay visible while Plobi is
// minimized (Codex-style task-completion glance). It carries no gateway
// connection of its own — the main renderer is the single source of truth and
// pushes pet state over IPC (plobi:pet-overlay:state); the overlay just renders
// it. Control flows back (pop-in, composer submit) via plobi:pet-overlay:control.
let petOverlayWindow = null

function petOverlayUrl() {
  if (DEV_SERVER) {
    return `${DEV_SERVER.endsWith('/') ? DEV_SERVER.slice(0, -1) : DEV_SERVER}/?win=overlay#/`
  }

  return `${pathToFileURL(resolveRendererIndex()).toString()}?win=overlay#/`
}

function spawnPetOverlayWindow(bounds) {
  const win = new BrowserWindow({
    width: Math.max(80, Math.round(bounds?.width || 220)),
    height: Math.max(80, Math.round(bounds?.height || 220)),
    x: Number.isFinite(bounds?.x) ? Math.round(bounds.x) : undefined,
    y: Number.isFinite(bounds?.y) ? Math.round(bounds.y) : undefined,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Windows/Linux need this so the helper window does not get its own
    // taskbar/alt-tab entry. On macOS, cmd-tab is app-level and this can make
    // the whole app look like it vanished when the only newly-created visible
    // window is a frameless overlay. Use NSPanel + Mission Control hiding below
    // instead, leaving the main Plobi app as the Dock/cmd-tab anchor.
    skipTaskbar: !IS_MAC,
    hasShadow: false,
    alwaysOnTop: true,
    // macOS panels are non-activating helper windows and can float over full
    // screen spaces without becoming the app's main switcher window.
    type: IS_MAC ? 'panel' : undefined,
    hiddenInMissionControl: IS_MAC,
    // Non-activating: the overlay must never become the app's key/main window,
    // or it (a frameless, taskbar-skipping panel) becomes the app's switcher
    // anchor and the Plobi icon drops out of cmd/alt-tab — especially when the
    // main window is minimized. We flip this on only while the composer needs
    // the keyboard (see plobi:pet-overlay:set-focusable).
    focusable: false,
    show: false,
    // Fully transparent — the renderer paints only the sprite + bubble.
    backgroundColor: '#00000000',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: true,
      // Keep the sprite animating + bubble updating while the main window is
      // minimized/blurred — the whole point of the overlay.
      backgroundThrottling: false
    }
  })

  // Float above other apps and follow the user across desktops so the pet is
  // always reachable. `floating` + `type: panel` is the macOS NSPanel path; the
  // more aggressive `screen-saver` level can interfere with normal app/window
  // switching semantics.
  win.setAlwaysOnTop(true, IS_MAC ? 'floating' : 'screen-saver')
  win.setHiddenInMissionControl?.(true)

  try {
    // Electron docs: macOS may transform process type on each
    // setVisibleOnAllWorkspaces() call unless skipTransformProcessType=true,
    // which briefly hides the Dock/cmd-tab presence. Keep Plobi in the normal
    // ForegroundApplication class so shift-clicking the pet never drops the app
    // out of app switchers.
    win.setVisibleOnAllWorkspaces(
      true,
      IS_MAC ? { visibleOnFullScreen: true, skipTransformProcessType: true } : undefined
    )
  } catch {
    // Not supported everywhere — best effort.
  }

  // Pet overlay opts out of global UI zoom (see wireCommonWindowHandlers): it
  // owns its window-fit + scale, and inheriting zoom would crop the sprite.
  wireCommonWindowHandlers(win, { zoom: false })

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.showInactive()
    }
  })

  win.on('closed', () => {
    if (petOverlayWindow === win) {
      petOverlayWindow = null
    }

    // If the overlay went away on its own (e.g. ⌘W), tell the main renderer to
    // pop the pet back in so it doesn't stay hidden. Harmless echo when we're
    // the ones who closed it (popInPet already cleared the active flag).
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('plobi:pet-overlay:control', { type: 'pop-in' })
    }
  })

  win.loadURL(petOverlayUrl())

  return win
}

function openPetOverlay(bounds) {
  if (petOverlayWindow && !petOverlayWindow.isDestroyed()) {
    if (bounds) {
      petOverlayWindow.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.max(80, Math.round(bounds.width)),
        height: Math.max(80, Math.round(bounds.height))
      })
    }

    petOverlayWindow.showInactive()

    return petOverlayWindow
  }

  petOverlayWindow = spawnPetOverlayWindow(bounds)

  return petOverlayWindow
}

function closePetOverlay() {
  if (petOverlayWindow && !petOverlayWindow.isDestroyed()) {
    petOverlayWindow.close()
  }

  petOverlayWindow = null
}

// ─── Tray ──────────────────────────────────────────────────────────────────

/** Bring the main window back from the tray, recreating it if it was destroyed. */
function showMainWindow() {
  windowParkedInTray = false

  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()

    return
  }

  // Maximize first: maximize() shows the window itself, so doing it after the
  // show() would flash a restored-size frame before the maximize lands.
  consumePendingStartMaximize()
  focusWindow(mainWindow)
}

// Deferred counterpart of the maximize() in createWindow(): the user had the
// window maximized last session and this launch started hidden, so restore that
// the moment they actually ask to see the window.
function consumePendingStartMaximize() {
  if (!pendingStartMaximize) {
    return
  }

  pendingStartMaximize = false

  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMaximized()) {
    mainWindow.maximize()
  }
}

/** Tray display language: pick the ledger row name matching the tray locale. */
function deferredRowName(row: { name: { en: string; zh: string } }, language: ReturnType<typeof trayLanguage>) {
  return language === 'zh' ? row.name.zh : row.name.en
}

// ─── WP-TRAY-SLIM — user-facing tray labels for the deferred ledger ─────────
// The ledger rows are the single source of truth for BOTH renderings (tray
// menu and boot-progress payload), and the boot payload is a diagnostics
// surface, so the ledger itself keeps raw names, ports and English state
// words. This tray-side wrapper is where developer vocabulary is translated
// for users:
//
//   * ports (`:8000`, `:5030`) are diagnostics, not product vocabulary — dropped;
//   * the state word becomes plain language (正常 / 延后 / 检查中 / 异常) instead of
//     the internal `ready` / `deferred` / `probing` / `red`;
//   * developer-only rows stay visible only in an unpackaged dev run, where
//     the tray is a debugging surface — packaged users only see rows they can
//     understand at a glance.
const DEFERRED_TRAY_STATE_WORDS: Record<string, { zh: string; en: string }> = {
  ready: { zh: '正常', en: 'ok' },
  probing: { zh: '检查中', en: 'checking' },
  deferred: { zh: '延后（非故障）', en: 'deferred (not a fault)' },
  red: { zh: '异常', en: 'error' }
}

/** True when the row exists for developers, not for end users. */
function isDeveloperLedgerRow(id: string): boolean {
  return id === KEY_RECONCILE_ROW_ID
}

/** User-facing tray label for one deferred-ledger row (no ports, plain wording). */
function trayDeferredLabel(
  row: { id: string; name: { en: string; zh: string }; state: string },
  language: ReturnType<typeof trayLanguage>
) {
  const stateWord = DEFERRED_TRAY_STATE_WORDS[row.state]
  const state = stateWord ? (language === 'zh' ? stateWord.zh : stateWord.en) : row.state

  // chatlog's vendor name is developer vocabulary; users just see WeChat collection.
  const name =
    row.id === 'chatlog'
      ? language === 'zh'
        ? '微信采集'
        : 'WeChat collection'
      : deferredRowName(row, language)

  return `${name} · ${state}`
}

// ─── WP-TRAY-RESTART —「重启应用」 ────────────────────────────────────────────
//
// Why this is not `app.relaunch()`: this box runs the desktop in DEV mode, where
// Electron is a *child* of `cmd /c npm run dev` → `concurrently` → Vite + this
// process (the very chain `syncAutostartArtifacts` writes into the Startup folder).
// Relaunching only Electron would leave the old Vite and the old backend running
// and point a fresh window at a server that is about to die — a button that reports
// success while the code stays old, which is the complaint that produced this task.
//
// The confirmation is unconditional (甲), on purpose: proving "nothing is in
// flight" needs a cross-process read of cron ticks, 首席 delegation trees and
// TUI/gateway sessions, and every one of those lives in another process's memory
// (`cron/scheduler.py:299`, `plobi/delegation/tracker.py:71-75`,
// `tui_gateway/server.py:5954`), while the one readable summary
// (`gateway/status.py:887-890`) fail-OPENs to "not busy". See ./tray-restart.ts
// for the full citation list; do not invert that default.
const restartGuard = createRestartGuard()

/** How long the tray restart waits for an answer before releasing its guard. */
const RESTART_CONFIRM_TIMEOUT_MS = 10 * 60 * 1000

function listPlobiTreeProcesses(): Array<{ pid: number; name: string; commandLine: string; ppid?: number }> {
  if (!IS_WINDOWS) {
    return []
  }

  // Keyed on the COMMAND LINE, never on an image name — the gateway runs as
  // `pythonw.exe -m plobi_cli.main gateway run` and a `python.exe` filter does not
  // see it at all (裁定 92; my own live probe hit exactly that blind spot today).
  // ParentProcessId rides along so the restart wait can exclude our own ancestry:
  // in dev, concurrently / vite are our PARENTS and only die because we exit —
  // counting them as leftovers made every dev restart time out (R-087).
  const script =
    'Get-CimInstance Win32_Process | ForEach-Object { if ($_.CommandLine) { ' +
    '"{0}`t{1}`t{2}`t{3}" -f $_.ProcessId, $_.Name, $_.CommandLine, $_.ParentProcessId } }'

  const out = execFileSync(
    windowsPowerShellPath() || 'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    hiddenWindowsChildOptions({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 24 * 1024 * 1024 })
  )

  const rows: Array<{ pid: number; name: string; commandLine: string; ppid?: number }> = []

  for (const line of String(out || '').split(/\r?\n/)) {
    const fields = line.split('\t')
    const pid = Number(fields[0])

    if (!Number.isInteger(pid) || pid <= 0) {
      continue
    }

    // The last column is ParentProcessId; everything between the name and it is
    // the command line (command lines can themselves contain tabs).
    const ppid = fields.length >= 4 ? Number(fields[fields.length - 1]) : Number.NaN

    rows.push({
      pid,
      name: fields[1] || '',
      commandLine: fields.slice(2, fields.length >= 4 ? -1 : undefined).join('\t'),
      ...(Number.isInteger(ppid) && ppid > 0 ? { ppid } : {})
    })
  }

  return rows
}

/**
 * Every pid in the dev session tree this process belongs to, EXCEPT ourselves
 * (裁定 WP-TRAY-RESTART-REPAIR 补丁 — the exclusion widened from the parent
 * chain to the whole session). Walk from `process.pid` up to the session root:
 * the topmost ancestor still present in the table. Measured live 2026-10-14
 * that root is `cmd /c npm run dev` (its own parent, the vbs launcher, is long
 * gone from the table). Then take that root's ENTIRE subtree — the vite branch
 * hangs off `concurrently` as a COUSIN of the app, not an ancestor, and all of
 * it only dies when we do. A plobi process outside the subtree is a foreign
 * tree and still counts as a leftover; that is what keeps the wait honest.
 *
 * Boundaries: the upward walk carries a seen-set (pids get reused and a stale
 * ParentProcessId can close a cycle), and if NO ancestry is visible at all the
 * result degrades to nothing — everything on screen might be foreign, and the
 * wait must fail closed rather than exclude the world (R-053 direction).
 */
function ownDevTreePids(entries: Array<{ pid: number; ppid?: number }>, selfPid: number): number[] {
  const byPid = new Map<number, { pid: number; ppid?: number }>()
  const childrenByParent = new Map<number, number[]>()

  for (const entry of entries) {
    byPid.set(entry.pid, entry)

    if (entry.ppid && entry.ppid > 0) {
      const siblings = childrenByParent.get(entry.ppid)

      if (siblings) {
        siblings.push(entry.pid)
      } else {
        childrenByParent.set(entry.ppid, [entry.pid])
      }
    }
  }

  const chain: number[] = []
  const seen = new Set<number>([selfPid])
  let cursor = selfPid

  for (;;) {
    const parent = byPid.get(cursor)?.ppid

    // Only climb to a parent that is itself in the table: the session root is
    // the topmost ancestor the table can still see (live-measured: `cmd /c
    // npm run dev` 9340, whose own parent 6460 is long gone). Climbing one
    // step past it would crown a phantom pid that owns no process.
    if (!parent || !byPid.has(parent) || seen.has(parent)) {
      break
    }

    seen.add(parent)
    chain.push(parent)
    cursor = parent
  }

  if (chain.length === 0) {
    return []
  }

  const tree: number[] = []
  const emitted = new Set<number>()
  const queue = [chain[chain.length - 1]]

  while (queue.length > 0) {
    const pid = queue.shift() as number

    if (emitted.has(pid)) {
      continue
    }

    emitted.add(pid)

    if (pid !== selfPid) {
      tree.push(pid)
    }

    for (const child of childrenByParent.get(pid) || []) {
      if (!emitted.has(child)) {
        queue.push(child)
      }
    }
  }

  return tree
}

function ownedBackendPids(): number[] {
  const pids: number[] = []

  if (plobiProcess && Number.isInteger(plobiProcess.pid)) {
    pids.push(plobiProcess.pid)
  }

  for (const entry of backendPool.values()) {
    if (entry.process && Number.isInteger(entry.process.pid)) {
      pids.push(entry.process.pid)
    }
  }

  return pids
}

function teardownOwnedBackends(): void {
  // SIGTERM first so Python can flush, then the tree kill that catches
  // grandchildren — the same order the updater hand-off uses (releaseBackendLock).
  if (plobiProcess && !plobiProcess.killed) {
    try {
      plobiProcess.kill('SIGTERM')
    } catch {
      void 0
    }
  }

  stopAllPoolBackends()

  for (const pid of ownedBackendPids()) {
    forceKillProcessTree(pid)
  }
}

function announceRestart(labels, detail) {
  try {
    if (tray && !tray.isDestroyed()) {
      tray.displayBalloon({ iconType: 'info', title: labels.restart, content: detail })
    }
  } catch (err) {
    rememberLog(`[tray-restart] balloon failed: ${err?.message || err}`)
  }
}

async function restartFromTray() {
  const labels = restartLabels(app.getLocale())

  if (!restartGuard.begin()) {
    rememberLog('[tray-restart] refused: a restart is already in flight')

    return
  }

  const report = (state, observed) => {
    const row = reportDeferredSubsystem(TRAY_RESTART_ROW_ID, state, observed)

    if (!row) {
      rememberLog(`[tray-restart] LEDGER DROPPED the result "${state}": ${observed}`)
    }

    announceRestart(labels, observed)
  }

  try {
    const gate = planRestartConfirmation({
      probeErrors: ['这台没有跨进程可读的「有没有活在跑」面：cron 本轮、未回的子分身委派、TUI 会话都在各自进程的内存里']
    })

    // 审计轨迹归日志，不归对话框：确认框只留用户态的两三句（R-086）。
    rememberLog(`[tray-restart] confirm reasons: ${gate.reasons.join('；') || '（无条件询问）'}`)

    if (gate.ask) {
      // 先上一行台账再弹框：这台是隐藏自启（vbs 里 PLOBI_DESKTOP_START_HIDDEN=1），
      // 模态框可能压根不出现，用户看到的就是"点了没反应"。那一行必须先把"在等你回答"说出来。
      report('probing', labels.awaitingConfirm)

      const options = {
        buttons: [labels.confirmGo, labels.confirmCancel],
        cancelId: 1,
        defaultId: 1,
        detail: labels.confirmBody,
        message: labels.confirmTitle,
        title: labels.confirmTitle,
        type: 'warning' as const
      }

      const host = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null

      // 有限出口：`restartGuard.end()` 只在下面的 finally 里放，而一条永不返回的 await
      // 就把重启功能永久锁死（裁定 115 现核到的正是这个形状）。到点按"未确认"收，闸门照放。
      // 代价照实说：10 分钟后才回来点确认的人，那一下是空点击——台账已写着"闸门已释放"。
      const stalled = new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), RESTART_CONFIRM_TIMEOUT_MS)
      })

      const choice = await Promise.race([
        host ? dialog.showMessageBox(host, options) : dialog.showMessageBox(options),
        stalled
      ])

      if (!choice) {
        report('deferred', labels.dialogStalled)
        rememberLog(`[tray-restart] confirm dialog unanswered within ${RESTART_CONFIRM_TIMEOUT_MS}ms; guard released`)

        return
      }

      if (choice.response !== 0) {
        // Cancelled: nothing was touched — say so on the same surface, quietly
        // succeeding at "did nothing" is how a button gets distrusted.
        report('deferred', labels.cancelled)
        rememberLog('[tray-restart] cancelled by user')

        return
      }
    }

    const plan = planRelaunch({
      devCommand: IS_PACKAGED ? undefined : DEV_DESKTOP_COMMAND,
      devCwd: IS_PACKAGED ? undefined : APP_ROOT,
      devLauncherAvailable: IS_WINDOWS,
      execPath: process.execPath,
      isPackaged: IS_PACKAGED,
      isWindows: IS_WINDOWS
    })

    if (plan.kind === 'unsupported') {
      report('red', `${labels.unsupported}（${plan.note}）`)

      return
    }

    if (plan.kind === 'packaged') {
      // WP-TRAY-RESTART-PACKAGED (12-01): 打包态**不等待**「旧树消失」，也不在这里
      // teardown 后端。两次现场都证明这条路走不通：
      //  · 旧树 = 本进程 + 它自己的 renderer/GPU/utility helper。helper 只在本进程退出
      //    之后才消失，所以 15s 等待必然超时 → failedNotGone → 主进程从未退出，
      //    `relaunch(...)` 一次都没执行（托盘上只看到"重启失败"）；
      //  · 就算等到了，`app.exit(0)` 会**绕过** `before-quit`，而那个钩子是唯一把系统
      //    代理交还机器的地方 —— 跳过它，机器会一直指着已死的代理端口（"没网"）。
      // 标准交班只有两步：`relaunch(...)` + `app.quit()`。后端、sidecar、看门狗由
      // `before-quit` 之后的整树 taskkill 一并收走，不需要先手动拆一遍。
      report('ready', labels.donePackaged)
      isQuittingForHandoff = true
      rememberLog('[tray-restart] packaged: relaunch immediately, no wait on our own tree')
      // `--hidden` arrives via the login item (setLoginItemSettings above) and
      // `relaunch()` re-uses our own argv by default — so without this filter a
      // restart the user clicked in the tray would come back hidden again.
      app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--hidden') })
      app.quit()

      return
    }

    report('probing', labels.restarting)
    teardownOwnedBackends()

    let gone
    let ownTreePids: number[] = []

    try {
      // Snapshot OUR dev session tree before waiting (裁定 WP-TRAY-RESTART-REPAIR
      // 补丁): everything from the `npm run dev` session root down — including
      // the vite branch, a cousin of this process — exits only when we do, so
      // none of it may count as leftover; a plobi tree outside it still does.
      //
      // The SAME snapshot is what the handoff later uses to tell "the leftover
      // holding port 5174 is our own vite (reuse it)" from "a stranger owns it
      // (refuse)" — measured 10-15: the old vite does not reliably die with us.
      ownTreePids = ownDevTreePids(listPlobiTreeProcesses(), process.pid)

      rememberLog(`[tray-restart] own tree excluded from the wait: ${ownTreePids.join(',') || '（空——看不到会话根）'}`)
      gone = await waitForTreeGone(listPlobiTreeProcesses, {
        ownTreePids,
        // Electron helper 也是本进程的后代：同 exe + `--type=`，等它们等于等自己。
        selfExecPath: process.execPath,
        intervalMs: 500,
        selfPid: process.pid,
        timeoutMs: 15000
      })
    } catch (err) {
      // A process table we cannot read is not proof of an empty one: relaunching
      // into a live tree collides on ports and file locks.
      rememberLog(`[tray-restart] cannot read the process table: ${String(err?.message || err)}`)
      report('red', `${labels.failedNotGone}（读不到进程表：${String(err?.message || err)}）`)

      return
    }

    if (!gone.ok) {
      const who = gone.lingering.slice(0, 3).map((entry) => `${entry.pid}/${entry.name}`).join('、')

      // 这条分支以前只在托盘上说一句就完了，日志里什么都没有 —— 事后无法判断是
      // 谁把等待拖满的。失败也要留下名字。
      rememberLog(
        `[tray-restart] old tree still alive after ${gone.waitedMs}ms: ${gone.lingering.length} 个 [${gone.lingering
          .slice(0, 10)
          .map((entry) => `${entry.pid}/${entry.name}`)
          .join('、')}]`
      )
      report('red', `${labels.failedNotGone}（残留 ${gone.lingering.length} 个：${who}）`)

      return
    }

    // Dev: hand off to a detached script, because the tree we must replace is our
    // own ancestry — we cannot kill it from inside without dying mid-teardown, and
    // the new Vite cannot bind port 5174 while the old one still holds it.
    //
    // Two landings were wrong before (user 10-15 09:1x: clicked restart, no window
    // came back, only "一个莫名其妙的命令行窗口"):
    //  · the batch lived in `app.getPath('temp')` = %LOCALAPPDATA%\Temp — the C drive,
    //    which this machine's own policy forbids for runtime droppings;
    //  · it was spawned straight from `cmd.exe`, so it attached to OUR console: visible,
    //    and killed by our own teardown (outcome log: `exited with code -1073741510`
    //    = STATUS_CONTROL_C_EXIT, with no Electron ever relaunched).
    // So: write both files under $PLOBI_HOME, and start the batch through a hidden
    // wscript launcher — window style 0, its own console, immune to our CTRL events.
    //
    // And when the port does NOT free: measured 10-15, the old dev tree's Vite can
    // outlive us (`concurrently -k` should have taken it down, it didn't), so waiting
    // alone would turn every restart into a logged refusal. The owner picked 甲 —
    // reuse that leftover and relaunch only the Electron leg — never kill it, and only
    // when the holder's pid is in the tree snapshot above AND its command line still
    // says vite. Anything else on 5174 stays a refusal.
    const handoffDir = path.join(PLOBI_HOME, 'logs', 'handoff')
    const stamp = Date.now()
    const scriptPath = path.join(handoffDir, `plobi-desktop-restart-${stamp}.bat`)
    const launcherPath = path.join(handoffDir, `plobi-desktop-restart-${stamp}.vbs`)
    // Fixed-name outcome log under $PLOBI_HOME/logs/: the handoff runs detached
    // with stdio ignored, so its giveup/relaunch ending must be written to a file
    // or "did the restart even happen" is unanswerable after the fact.
    const handoffLogPath = path.join(PLOBI_HOME, 'logs', 'tray-restart-handoff.log')

    const reuseCommand = deriveElectronLegCommand(plan.command)

    fs.mkdirSync(handoffDir, { recursive: true })
    fs.writeFileSync(scriptPath, buildWindowsRestartHandoff({
      command: plan.command,
      outcomeLogPath: handoffLogPath,
      waitPid: process.pid,
      workingDirectory: plan.cwd,
      // 端口没让位时复用谁（用户 10-15 拍甲）：只有拿得到「Electron 那一条腿」的命令、
      // 且退出前拍到过自己那棵树的 pid 清单，才允许判定占用者是我们自己的 vite。
      reuseCommand,
      ownTreePids
    }), 'utf8')
    fs.writeFileSync(launcherPath, buildHiddenHandoffLauncher(scriptPath), 'utf8')

    const child = spawn('wscript.exe', ['//NoLogo', launcherPath], hiddenWindowsChildOptions({
      detached: true,
      stdio: 'ignore'
    }))

    child.unref()
    report('ready', `${labels.doneDev}（handoff=${path.basename(scriptPath)}）`)
    rememberLog(`[tray-restart] handoff launched hidden: ${scriptPath} via ${path.basename(launcherPath)} (outcome log: ${handoffLogPath})`)
    isQuittingForHandoff = true
    setTimeout(() => app.quit(), 300)
  } catch (err) {
    report('red', `${labels.failedRelaunch}：${String(err?.message || err)}`)
  } finally {
    restartGuard.end()
  }
}

// ─── Egress indicator (WP-EGRESS-ROUTING) ──────────────────────────────────
//
// The tray's one source for "is my egress actually carrying traffic right now"
// is the backend's `/api/network/status` — the same reading `plobi network
// status` prints (`agent/egress/status.py`). This process maps that answer and
// never re-judges it: no local port probe, no second liveness rule (裁定 94/102).
// In remote mode the answer describes a different machine, so the icon stays plain.

const EGRESS_POLL_MS = 5 * 60_000
let egressObservation: { remote: boolean; answer: unknown } = { remote: false, answer: null }
let egressPollBusy = false
let egressPollTimer: ReturnType<typeof setInterval> | null = null
let egressBadgeTone: EgressTone | null = null
// 完整诊断明细只进 desktop.log；同一读数不重复刷屏（WP-TRAY-SLIM）。
let lastEgressDiagKey = ''

function egressStrings() {
  return egressTrayStrings(trayLanguage(app.getLocale()))
}

function egressIndicatorNow(): EgressIndicator {
  const strings = egressStrings()

  return egressObservation.remote
    ? remoteEgressIndicator(strings)
    : readEgressIndicator(egressObservation.answer, strings)
}

/** Read the answer without starting anything: an indicator never boots a backend. */
async function readEgressAnswer(): Promise<{ remote: boolean; answer: unknown }> {
  if (!connectionPromise) {
    return { remote: false, answer: null }
  }

  const connection = await connectionPromise

  if (connection?.mode === 'remote' || !connection?.baseUrl || !connection?.token) {
    return { remote: connection?.mode === 'remote', answer: null }
  }

  return { remote: false, answer: await fetchJson(`${connection.baseUrl}/api/network/status`, connection.token) }
}

/**
 * The desktop's own three-plus-one lanes. `defaultSession` alone is not enough: the embed
 * partition, the remote-OAuth partition and the link-title fetcher each reach the network
 * themselves, so a table that says "hand everything to the engine" must be said to all of them
 * (WP-EGRESS-ROUTING; 口径 32's "装机后不碰命令行" includes the app's own traffic).
 */
function desktopEgressSessions(): any[] {
  const lanes: any[] = [session.defaultSession]

  try {
    lanes.push(session.fromPartition(EMBED_SESSION_PARTITION))
    lanes.push(session.fromPartition(OAUTH_SESSION_PARTITION))
    lanes.push(session.fromPartition('plobi:link-titles', { cache: false }))
  } catch (err) {
    rememberLog(`[egress-proxy] one lane is not reachable: ${String((err as Error)?.message || err)}`)
  }

  return lanes
}

let lastDesktopProxyKey = ''

async function applyDesktopEgressProxy(answer: any) {
  const view = answer?.desktop_proxy ?? null
  const key = JSON.stringify(desktopProxyConfig(view))

  if (key === lastDesktopProxyKey) {
    return
  }

  const result = await applyDesktopProxy(desktopEgressSessions(), view)

  lastDesktopProxyKey = key
  rememberLog(
    `[egress-proxy] ${describeDesktopProxy(result.config, view)} · ${result.applied} 档` +
      (result.failed.length ? ` · 没应用成功：${result.failed.join('，')}` : '')
  )
}

async function pollEgressIndicator() {
  if (egressPollBusy) {
    return
  }

  egressPollBusy = true

  try {
    egressObservation = await readEgressAnswer()
  } catch (err) {
    egressObservation = { remote: false, answer: null }
    rememberLog(`[egress-tray] the backend did not answer: ${err?.message || err}`)
  } finally {
    egressPollBusy = false
  }

  // Same read, second rendering: the tray dot and the sessions must not disagree about what
  // the table says, so this consumes the snapshot the indicator already fetched.
  await applyDesktopEgressProxy(egressObservation?.answer).catch((err: any) => {
    rememberLog(`[egress-proxy] applying it failed: ${String(err?.message || err)}`)
  })

  // WP-TRAY-SLIM — the full diagnostic rows (rules, listen, pid, engine files, path,
  // ruling numbers) never surface in the menu by default; they still land here, in
  // logs/desktop.log, for developers. Same snapshot as the menu, logged on change.
  const egressDiag = egressIndicatorNow()
  const egressDiagKey = JSON.stringify(egressDiag.rows.map(row => [row.label, row.toolTip]))

  if (egressDiagKey !== lastEgressDiagKey) {
    lastEgressDiagKey = egressDiagKey
    rememberLog(`[egress-tray] diagnostics: ${formatDiagnosticRows(egressDiag.rows)}`)
  }

  applyEgressBadge()
  refreshTrayMenu()
}

/** Repaint from the base icon plus one dot — never from the last painted frame. */
function applyEgressBadge() {
  if (!tray || tray.isDestroyed()) {
    return
  }

  const indicator = egressIndicatorNow()

  try {
    tray.setToolTip(`${trayStrings(app.getLocale()).tooltip} · ${egressTooltip(egressStrings(), indicator)}`)
  } catch (err) {
    rememberLog(`[egress-tray] tooltip failed: ${err?.message || err}`)
  }

  const tone: EgressTone = indicator.badge ? indicator.tone : 'off'

  if (tone === egressBadgeTone) {
    return
  }

  egressBadgeTone = tone

  try {
    // macOS：换图，不画点。template 语义下彩色角标根本不该出现（系统只认黑色与
    // alpha），所以「异常」由 badge 变体那枚黑点表达，颜色区分让给菜单与 tooltip。
    if (IS_MAC) {
      const image = trayTemplateImage(tone === 'off' ? 'base' : 'badge')

      if (image) {
        tray.setImage(image)

        return
      }
    }

    const image = trayIconImage()
    const { width, height } = image.getSize()

    if (width > 0 && height > 0) {
      const painted = overlayToneDot(image.toBitmap(), width, height, tone)

      tray.setImage(nativeImage.createFromBuffer(Buffer.from(painted), { width, height }))
    }
  } catch (err) {
    egressBadgeTone = null
    rememberLog(`[egress-tray] badge paint failed: ${err?.message || err}`)
  }
}

// Build the tray menu from the persisted settings. Rebuilt (not just once) so
// the checkbox can never disagree with what actually got written to disk.
function refreshTrayMenu() {
  if (!tray) {
    return
  }

  const labels = trayStrings(app.getLocale())
  const language = trayLanguage(app.getLocale())
  const { openAtLogin } = readShellSettingsState()
  const egressText = egressStrings()
  const egress = egressIndicatorNow()

  try {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: labels.show, click: () => showMainWindow() },
        { label: labels.openAtLogin, type: 'checkbox', checked: openAtLogin, click: item => applyAutostart(item.checked) },
        // WP-TRAY-RESTART — the whole-tree restart. Its outcome is reported through
        // the same ledger row as the sidecars (rendering #1 tray, #2 boot payload), so
        // "restarted" never lives only in desktop.log.
        { label: restartLabels(app.getLocale()).restart, click: () => void restartFromTray() },
        // R-051 — rendering #1 of the deferred-subsystem ledger. The boot-progress
        // payload is rendering #2 of the very same rows(); adding a row here must
        // never need a parallel status store. A subsystem that was postponed by
        // R-047 is shown as "deferred", never hidden and never coloured green.
        // WP-TRAY-SLIM — what users see is the tray-side wrapper: plain names,
        // no ports, no internal state words; developer-only rows (gateway-key
        // reconciliation) and full diagnostic tooltips stay behind an explicit
        // PLOBI_TRAY_DEBUG=1 — otherwise the tray is user-facing even in dev.
        { type: 'separator' },
        {
          label: labels.deferredGroup,
          submenu: deferredSidecarLedger
            .rows()
            .filter(row => (TRAY_DEBUG ? true : !isDeveloperLedgerRow(row.id)))
            .map(row => ({
              enabled: false,
              label: trayDeferredLabel(row, language),
              ...(TRAY_DEBUG ? { toolTip: row.detail } : {})
            }))
        },
        // WP-EGRESS-ROUTING — rendering #3 of the one egress reading (the other two
        // are `plobi network status` and the settings panel). Disabled rows: this
        // group reports, it never starts or stops anything — that is `plobi network
        // start|stop|reload`'s job, and a tray click must not become a second owner
        // of the engine's lifecycle. WP-TRAY-SLIM — the menu carries only the health
        // summary line (no rule counts, ports, pids or membership tables) by default;
        // the full diagnostic rows come back only with PLOBI_TRAY_DEBUG=1 and always
        // live in logs/desktop.log regardless.
        {
          label: `${egressText.group} · ${egressText.tone[egress.tone]}`,
          submenu: TRAY_DEBUG
            ? egress.rows.map(row => ({ enabled: false, label: row.label, toolTip: row.toolTip }))
            : [{ enabled: false, label: egressText.tone[egress.tone] }]
        },
        { type: 'separator' },
        {
          label: labels.quit,
          click: () => {
            isQuittingByUser = true
            app.quit()
          }
        }
      ])
    )
  } catch (err) {
    rememberLog(`[tray] menu build failed: ${err?.message || err}`)
  }
}

// 16px is what the Windows notification area actually paints; the app icon is
// 180px+, so downscale explicitly. A missing icon must never take the app down
// — an empty image still gives a working (if invisible) tray.
const TRAY_ICON_INPUTS = {
  appRoot: APP_ROOT,
  resourcesPath: process.resourcesPath,
  join: path.join
}

/**
 * macOS 菜单栏只吃 template image：纯黑 + alpha、透明底、18×18pt，亮/暗色由系统
 * 自带的反相管线负责。喂彩色满幅的应用图标，结果就是用户 11-11 截图里那一格——
 * 一块带底色的方块，比旁边 Wi-Fi、电池、放大镜都大一圈、也花一圈。
 */
function trayTemplateImage(kind: TrayIconKind) {
  const iconPath = trayIconPaths(TRAY_ICON_INPUTS, kind).find(fileExists)

  if (!iconPath) {
    return null
  }

  const image = nativeImage.createFromPath(iconPath)

  if (image.isEmpty()) {
    return null
  }

  // 显式设 template：不靠文件名后缀撞运气，重绘回来的 image 也走同一套反相。
  image.setTemplateImage(true)

  return image
}

function trayIconImage() {
  // macOS 优先走模板剪影；模板图万一缺失，宁可落到旧逻辑显出图标，也不让托盘空掉。
  if (IS_MAC) {
    const template = trayTemplateImage('base')

    if (template) {
      return template
    }
  }

  try {
    const iconPath = getAppIconPath()

    if (!iconPath) {
      return nativeImage.createEmpty()
    }

    const image = nativeImage.createFromPath(iconPath)

    if (image.isEmpty()) {
      return nativeImage.createEmpty()
    }

    return IS_WINDOWS ? image.resize({ width: 16, height: 16 }) : image
  } catch (err) {
    rememberLog(`[tray] icon load failed: ${err?.message || err}`)

    return nativeImage.createEmpty()
  }
}

function createTray() {
  if (tray) {
    return
  }

  try {
    tray = new Tray(trayIconImage())
    tray.setToolTip(trayStrings(app.getLocale()).tooltip)
    refreshTrayMenu()
    // First paint shows "no answer yet", then the poll replaces it. The interval is
    // slow on purpose: every read makes the engine shoot one real request, and a
    // tray dot is not worth a probe storm.
    applyEgressBadge()
    void pollEgressIndicator()

    if (!egressPollTimer) {
      egressPollTimer = setInterval(() => void pollEgressIndicator(), EGRESS_POLL_MS)
    }

    rememberLog('[tray] ready')
    // Left click is the "show me the window" gesture on Windows/Linux; macOS
    // opens the menu on left click, which is the same menu.
    tray.on('click', () => showMainWindow())
  } catch (err) {
    tray = null
    rememberLog(`[tray] create failed: ${err?.message || err}`)
  }
}

// Windows-only and once ever: on the first hide-to-tray, tell the user the app
// is still running so a vanished window doesn't read as a crash.
function maybeShowTrayBalloon() {
  if (!tray || !IS_WINDOWS) {
    return
  }

  if (readShellSettingsState().trayBalloonShown) {
    return
  }

  writeShellSettings({ trayBalloonShown: true })

  try {
    const labels = trayStrings(app.getLocale())
    tray.displayBalloon({ title: labels.balloonTitle, content: labels.balloonBody })
  } catch (err) {
    rememberLog(`[tray] balloon failed: ${err?.message || err}`)
  }
}

function createWindow({ hidden = false }: { hidden?: boolean } = {}) {
  const icon = getAppIconPath()
  const savedWindowState = readWindowState()
  mainWindow = new BrowserWindow({
    ...computeWindowOptions(savedWindowState, screen.getAllDisplays()),
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    title: 'Plobi',
    // Frameless title bar on every platform so the renderer can paint the
    // "hide sidebar" button (and other left-side titlebar tools) flush with
    // the top edge — matching the macOS layout where the traffic lights sit
    // inside the same band. On Windows/Linux, titleBarOverlay tells Electron
    // to paint native min/max/close in the top-right of the renderer; on
    // macOS it just reserves a content inset alongside the traffic lights.
    titleBarStyle: 'hidden',
    titleBarOverlay: getTitleBarOverlayOptions(),
    trafficLightPosition: IS_MAC ? WINDOW_BUTTON_POSITION : undefined,
    vibrancy: IS_MAC ? 'sidebar' : undefined,
    opacity: windowOpacity(),
    icon,
    // Hidden until the first themed paint so macOS `vibrancy` (which ignores
    // `backgroundColor` and follows the OS appearance) can't flash a light
    // material before the renderer paints the app theme. See createSessionWindow.
    show: false,
    backgroundColor: getWindowBackgroundColor(),
    // Shared with the secondary session windows (chatWindowWebPreferences) so
    // both keep `backgroundThrottling: false` — the chat transcript streams via
    // a requestAnimationFrame-gated flush that Chromium pauses for blurred
    // windows, stalling the live answer until refocus. See session-windows.ts.
    webPreferences: chatWindowWebPreferences(PRELOAD_PATH)
  })

  registerGenOffice(mainWindow)

  if (IS_MAC) {
    mainWindow.setWindowButtonPosition?.(WINDOW_BUTTON_POSITION)

    // macOS dock icon ownership (2026-11-11): a packaged build already carries
    // its icon in `Contents/Info.plist` (`CFBundleIconFile` → icon.icns), and
    // that is the artwork macOS has been showing — until this line replaced it
    // with `apple-touch-icon.png`, an iOS-style full-bleed 180px square with no
    // transparent margin. The dock then rendered a hard square that matched
    // nothing else in the dock. So: only the dev host (Electron.app, which has
    // no Plobi icon of its own) gets setIcon, and it gets the padded variant.
    if (icon && !app.isPackaged) {
      app.dock?.setIcon(icon)
    }
  }

  if (!IS_MAC) {
    if (!nativeThemeListenerInstalled) {
      nativeThemeListenerInstalled = true
      nativeTheme.on('updated', () => {
        applyTitleBarOverlay(mainWindow)
      })
    }
  }

  // maximize() shows the window as a side effect, so on a hidden boot it is
  // deferred to the first real show rather than skipped outright.
  const startMaximized = savedWindowState?.isMaximized === true

  if (startMaximized && !hidden) {
    mainWindow.maximize()
  }

  pendingStartMaximize = startMaximized && hidden

  mainWindow.once('ready-to-show', () => {
    // An autostart launch stays in the tray: the window and its renderer are
    // live (the backend still connects), it just never becomes visible until
    // the user picks "Show Plobi" from the tray menu.
    if (!hidden && !windowParkedInTray && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
    }
  })

  mainWindow.on('will-enter-full-screen', () => sendWindowStateChanged(true))
  mainWindow.on('enter-full-screen', () => sendWindowStateChanged(true))
  mainWindow.on('will-leave-full-screen', () => sendWindowStateChanged(false))
  mainWindow.on('leave-full-screen', () => sendWindowStateChanged(false))

  // Reopen where the user left off. resized/moved settle once per drag; close is
  // the cross-platform backstop, flushed synchronously before the window is gone.
  mainWindow.on('resized', schedulePersistWindowState)
  mainWindow.on('moved', schedulePersistWindowState)
  mainWindow.on('maximize', schedulePersistWindowState)
  mainWindow.on('unmaximize', schedulePersistWindowState)
  mainWindow.on('close', event => {
    schedulePersistWindowState.flush()

    if (!shouldHideOnClose({ isQuittingByUser, isQuittingForHandoff, hasTray: Boolean(tray) })) {
      return
    }

    // Close parks the window in the tray instead of ending the process, so the
    // Python backend plus every sidecar it spawned (chatlog, bezel) keep
    // running. Only an explicit quit or an updater hand-off really closes.
    event.preventDefault()

    if (mainWindow && !mainWindow.isDestroyed()) {
      windowParkedInTray = true
      mainWindow.hide()
      rememberLog('[shell] window hidden to tray; backend keeps running')
    }

    maybeShowTrayBalloon()
  })

  // The overlay rides the main window — closing the app's primary window must
  // tear it down too (otherwise it strands as an orphan that blocks
  // window-all-closed from quitting on Windows/Linux).
  mainWindow.on('closed', () => closePetOverlay())

  wireCommonWindowHandlers(mainWindow)

  // Reload the renderer at most RENDERER_RELOAD_MAX times per rolling window,
  // shared by the crash path and the hang path. A deterministically broken
  // page (bad bundle, wedged state) must not turn into a reload loop.
  const reloadRendererGuarded = why => {
    const now = Date.now()

    rendererReloadTimes = rendererReloadTimes.filter(t => now - t < RENDERER_RELOAD_WINDOW_MS)

    if (rendererReloadTimes.length >= RENDERER_RELOAD_MAX) {
      rememberLog(
        `[renderer] suppressing reload: ${rendererReloadTimes.length} reloads within ${RENDERER_RELOAD_WINDOW_MS}ms (likely a crash loop) — ${why}`
      )

      return
    }

    rendererReloadTimes.push(now)

    setImmediate(() => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return
      }

      try {
        mainWindow.webContents.reload()
      } catch (err) {
        rememberLog(`[renderer] reload after ${why} failed: ${err?.message || err}`)
      }
    })
  }

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    rememberLog(`[renderer] render-process-gone reason=${details?.reason} exitCode=${details?.exitCode}`)

    if (details?.reason === 'crashed' || details?.reason === 'oom') {
      reloadRendererGuarded('crash')
    }
  })

  // ── A hung renderer is a frozen window, and it must heal itself too ──────
  // The crash handler above only fires when the *process* dies. A renderer
  // whose main thread is wedged keeps its process alive, so nothing reloads
  // it and the window just sits there: spinner frozen, composer dead, no
  // error anywhere — only a log line nobody reads.
  //
  // Measured 2026-12-12: after a sleep/wake (02:14 suspend → 08:38 resume)
  // 'unresponsive' fired four times between 09:11 and 09:51, each logged and
  // dropped; the user had to kill the app by hand. So: give the page the
  // grace window to come back, then reload it through the same limiter the
  // crash path uses.
  let unresponsiveReloadTimer = null

  const cancelUnresponsiveReload = () => {
    if (unresponsiveReloadTimer) {
      clearTimeout(unresponsiveReloadTimer)
      unresponsiveReloadTimer = null
    }
  }

  mainWindow.webContents.on('unresponsive', () => {
    rememberLog('[renderer] webContents became unresponsive')

    cancelUnresponsiveReload()

    unresponsiveReloadTimer = setTimeout(() => {
      unresponsiveReloadTimer = null

      if (!mainWindow || mainWindow.isDestroyed()) {
        return
      }

      rememberLog(`[renderer] still unresponsive after ${UNRESPONSIVE_RELOAD_GRACE_MS}ms — reloading`)

      reloadRendererGuarded('hang')
    }, UNRESPONSIVE_RELOAD_GRACE_MS)
  })

  mainWindow.webContents.on('responsive', () => {
    rememberLog('[renderer] webContents responsive again')

    cancelUnresponsiveReload()
  })

  mainWindow.on('closed', () => {
    cancelUnresponsiveReload()
  })

  // ── A white window is a dead renderer, and it must heal itself ──────────
  // In dev, a half-saved module (an editor writes a file in two steps) makes
  // vite reload the page; the new module fails to evaluate, and the renderer
  // sits there **alive but blank**. The crash handler above never fires — the
  // process is perfectly fine — so nothing reloads it and the window stays
  // white until someone presses Ctrl+R (measured 2026-11-10, twice in one
  // afternoon: the page's own client is gone with the crash, so vite's next
  // successful save never reaches it).
  //
  // So ask the page whether it mounted. If it did not, reload it — at most
  // once every 15 s (a broken build is a normal moment in dev, not a shipped
  // one, and a shipped one must not become a reload loop).
  if (!app.isPackaged) {
    let blankRounds = 0
    let nextReloadAt = 0

    const blankWatch = setInterval(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
        return
      }

      void mainWindow.webContents
        .executeJavaScript('Boolean(document.querySelector("#root") && document.querySelector("#root").firstElementChild)')
        .then(mounted => {
          if (mounted) {
            blankRounds = 0

            return
          }

          blankRounds += 1
          const now = Date.now()

          if (now < nextReloadAt) {
            return
          }

          nextReloadAt = now + 15000
          rememberLog(`[renderer] the page is alive but did not mount (round ${blankRounds}); reloading it`)
          mainWindow.webContents.reload()
        })
        .catch(() => {
          // the page is mid-navigation — the next round looks again
        })
    }, 5000)

    mainWindow.on('closed', () => clearInterval(blankWatch))
  }

  // Electron always passes the event first. The canonical (Electron 36+) shape
  // is (event, messageDetails); the deprecated positional shape is
  // (event, level, message, line, sourceId). Handle both. `level` is numeric
  // (0..3), where 3 === error.
  mainWindow.webContents.on('console-message', (_event, detailsOrLevel, message, line, sourceId) => {
    const details = detailsOrLevel && typeof detailsOrLevel === 'object' ? detailsOrLevel : null
    const level = details ? details.level : detailsOrLevel
    const isError = details ? details.level === 'error' : level === 3

    if (!isError) {
      return
    }

    const text = details ? details.message : message
    const src = details ? details.sourceUrl : sourceId
    const lineNo = details ? details.lineNumber : line
    rememberLog(`[renderer console] ${text} (${src}:${lineNo})`)
  })

  if (DEV_SERVER) {
    mainWindow.loadURL(DEV_SERVER)
  } else {
    mainWindow.loadURL(pathToFileURL(resolveRendererIndex()).toString())
  }

  mainWindow.webContents.once('did-finish-load', () => {
    // Zoom restore is handled by wireCommonWindowHandlers (shared with session
    // windows); no need to reapply it here.
    broadcastBootProgress()
    sendWindowStateChanged()
    startPlobi().catch(error => rememberLog(error.stack || error.message))
  })
}

// During quit this answers `null` instead of throwing: the renderer is about to be torn down, and
// an exception here only makes it retry the same question harder. `null` is what "no backend to
// hand you" already looks like to every caller.
ipcMain.handle('plobi:connection', async (_event, profile) =>
  isQuittingByUser ? null : ensureBackend(profile)
)
// Reconnect-after-wake recovery. A REMOTE primary backend has no child process,
// so the 'exit'/'error' handlers that would clear a dead connectionPromise never
// fire — once the remote becomes unreachable across a sleep/wake the renderer
// re-dials the same dead descriptor forever and the composer stays stuck on
// "Starting Plobi…". Before the renderer's backoff loop reconnects, it asks us
// to confirm the cached PRIMARY backend is still reachable; if a remote one is
// not, we drop the cache so the next getConnection() rebuilds it. Local backends
// self-heal via their child 'exit' handler, so we never touch them here.
ipcMain.handle('plobi:connection:revalidate', async () => {
  if (!connectionPromise) {
    return { ok: true, rebuilt: false }
  }

  let conn = null

  try {
    conn = await connectionPromise
  } catch {
    // The cached boot already rejected (its own catch nulls connectionPromise);
    // nothing to revalidate — the next getConnection() builds fresh.
    return { ok: true, rebuilt: false }
  }

  if (!conn || conn.mode !== 'remote' || !conn.baseUrl) {
    return { ok: true, rebuilt: false }
  }

  const base = conn.baseUrl.replace(/\/+$/, '')

  try {
    await fetchPublicJson(`${base}/api/status`, { timeoutMs: 2_500 })

    return { ok: true, rebuilt: false }
  } catch {
    // Unreachable remote: drop the stale cache so the renderer's next reconnect
    // tick rebuilds a fresh, reachable descriptor. resetPlobiConnection only
    // nulls connectionPromise for a remote (no child to SIGTERM).
    rememberLog('Cached remote Plobi backend failed liveness probe; dropping stale connection.')
    resetPlobiConnection()

    return { ok: true, rebuilt: true }
  }
})
ipcMain.handle('plobi:backend:touch', async (_event, profile) => {
  touchPoolBackend(profile)

  return { ok: true }
})
ipcMain.handle('plobi:gateway:ws-url', async (_event, profile) => freshGatewayWsUrl(profile))
ipcMain.handle('plobi:window:openSession', async (_event, sessionId, opts) => {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return { ok: false, error: 'invalid-session-id' }
  }

  createSessionWindow(sessionId.trim(), { watch: opts?.watch === true })

  return { ok: true }
})
ipcMain.handle('plobi:window:openNewSession', async () => {
  createNewSessionWindow()

  return { ok: true }
})

// --- Text size (zoom) -------------------------------------------------------
// The settings UI drives the same clamped zoom scale as the Ctrl/Cmd
// shortcuts and the View menu. Reads and writes target the asking window.
ipcMain.handle('plobi:zoom:get', event => {
  const window = BrowserWindow.fromWebContents(event.sender)
  const level = window && !window.isDestroyed() ? window.webContents.getZoomLevel() : 0

  return { level, percent: zoomLevelToPercent(level) }
})
ipcMain.on('plobi:zoom:set-percent', (event, percent) => {
  const window = BrowserWindow.fromWebContents(event.sender)

  if (!window || window.isDestroyed()) {
    return
  }

  setAndPersistZoomLevel(window, percentToZoomLevel(Number(percent)))
})

// --- Pet overlay (pop-out mascot) -----------------------------------------
// `request` is `{ bounds, screen }`. A fresh pop-out passes viewport-space
// bounds (screen=false): convert to screen space by adding the main window's
// content origin so the pet lands where it sat in-window. A remembered/dragged
// spot passes screen-space bounds (screen=true) and is used as-is. We return the
// resolved screen bounds so the renderer can persist exactly where it opened.
ipcMain.handle('plobi:pet-overlay:open', async (_event, request) => {
  const bounds = request && request.bounds ? request.bounds : request
  const isScreen = Boolean(request && request.screen)
  let screenBounds = bounds

  try {
    if (bounds && !isScreen && mainWindow && !mainWindow.isDestroyed()) {
      const content = mainWindow.getContentBounds()
      screenBounds = {
        x: content.x + (bounds.x || 0),
        y: content.y + (bounds.y || 0),
        width: bounds.width,
        height: bounds.height
      }
    }
  } catch {
    // Fall back to raw bounds if the window geometry is unavailable.
  }

  openPetOverlay(screenBounds)

  return { ok: true, bounds: screenBounds }
})
ipcMain.handle('plobi:pet-overlay:close', async () => {
  closePetOverlay()

  return { ok: true }
})
// Drag/resize: the overlay reports new absolute screen bounds (it already knows
// the pointer's screen coords). Drag keeps the size constant; the wheel-to-scale
// gesture grows/shrinks it so the sprite is never cropped by the window edge.
// The window is created non-resizable (no stray edge-drag on the transparent
// frameless panel), which on Windows/Linux also blocks programmatic setBounds
// sizing — so briefly flip resizable on whenever the size actually changes.
ipcMain.on('plobi:pet-overlay:set-bounds', (_event, bounds) => {
  if (!petOverlayWindow || petOverlayWindow.isDestroyed() || !bounds) {
    return
  }

  const win = petOverlayWindow
  const width = Math.max(80, Math.round(bounds.width))
  const height = Math.max(80, Math.round(bounds.height))
  const [curW, curH] = win.getSize()
  const resizing = width !== curW || height !== curH

  if (resizing && !win.isResizable()) {
    win.setResizable(true)
  }

  win.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width, height })

  if (resizing) {
    win.setResizable(false)
  }
})
// Click-through: the overlay window is a full rectangle but only the pet pixels
// should be interactive. The renderer toggles this as the cursor enters/leaves
// the sprite so transparent margins pass clicks to whatever is behind.
ipcMain.on('plobi:pet-overlay:ignore-mouse', (_event, ignore) => {
  if (petOverlayWindow && !petOverlayWindow.isDestroyed()) {
    petOverlayWindow.setIgnoreMouseEvents(Boolean(ignore), { forward: true })
  }
})
// The overlay is a non-activating panel (focusable:false) so it never steals
// the app's cmd/alt-tab anchor from the main window. But the pop-up composer
// needs the keyboard, so the renderer asks us to flip it focusable + focus it
// while the composer is open, then back to non-activating when it closes.
ipcMain.on('plobi:pet-overlay:set-focusable', (_event, focusable) => {
  if (!petOverlayWindow || petOverlayWindow.isDestroyed()) {
    return
  }

  petOverlayWindow.setFocusable(Boolean(focusable))

  if (focusable) {
    petOverlayWindow.focus()
  }
})
// Main renderer → overlay: forward the latest pet state for the overlay to render.
ipcMain.on('plobi:pet-overlay:state', (_event, payload) => {
  if (petOverlayWindow && !petOverlayWindow.isDestroyed()) {
    petOverlayWindow.webContents.send('plobi:pet-overlay:state', payload)
  }
})
// Overlay → main renderer: control messages (pop back in, composer submit).
ipcMain.on('plobi:pet-overlay:control', (_event, payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  // Double-click toggles the app window: hide it away if it's up front, bring it
  // back if it's minimized/buried. Pure window control — nothing for the
  // renderer to do, so don't forward it.
  if (payload && payload.type === 'toggle-app') {
    if (mainWindow.isMinimized() || !mainWindow.isVisible()) {
      mainWindow.show()
      mainWindow.focus()
    } else {
      mainWindow.minimize()
    }

    return
  }

  // The mail icon means "take me to the app": raise the main window (it may be
  // minimized or buried) before the renderer navigates to the latest thread.
  if (payload && payload.type === 'open-app') {
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }

    mainWindow.show()
    mainWindow.focus()
  }

  mainWindow.webContents.send('plobi:pet-overlay:control', payload)
})
ipcMain.handle('plobi:bootstrap:reset', async () => {
  // Renderer's "Reload and retry" path. Clear the latched failure and
  // reset connection state so the next startPlobi() call restarts the
  // full backend flow (including a fresh runBootstrap pass).
  rememberLog('[bootstrap] reset requested by renderer; clearing latched failure')
  await teardownPrimaryBackendAndWait()
  bootstrapFailure = null
  backendStartFailure = null
  bootstrapState = {
    active: false,
    manifest: null,
    stages: {},
    error: null,
    log: [],
    startedAt: null,
    completedAt: null,
    unsupportedPlatform: null
  }

  return { ok: true }
})
ipcMain.handle('plobi:bootstrap:repair', async () => {
  // Forceful repair: drop the bootstrap-complete marker so the next
  // startPlobi() re-runs the full installer (refreshing a broken/partial
  // venv), and clear any latched failure + live connection. The renderer
  // reloads afterwards to re-drive the boot flow from scratch.
  rememberLog('[bootstrap] repair requested by renderer; clearing marker + latched failure')

  try {
    if (fileExists(BOOTSTRAP_COMPLETE_MARKER)) {
      fs.rmSync(BOOTSTRAP_COMPLETE_MARKER, { force: true })
    }
  } catch (error) {
    rememberLog(`[bootstrap] failed to remove marker during repair: ${error.message}`)
  }

  bootstrapFailure = null
  backendStartFailure = null
  resetPlobiConnection()

  return { ok: true }
})
ipcMain.handle('plobi:bootstrap:cancel', async () => {
  // Renderer's Cancel button during first-launch install. Abort the running
  // install script (SIGTERM via the runner's abortSignal). runBootstrap
  // resolves with { cancelled: true }, which surfaces the recovery overlay.
  if (bootstrapAbortController) {
    try {
      bootstrapAbortController.abort()
    } catch {
      void 0
    }

    return { ok: true, cancelled: true }
  }

  return { ok: false, cancelled: false }
})
ipcMain.handle('plobi:boot-progress:get', async () => bootProgressState)
ipcMain.handle('plobi:bootstrap:get', async () => getBootstrapState())

// --- Product sidecars (R-019 MVP) -------------------------------------------
// Desktop boot owns chatlog (:5030) and the shared product bezel (:8000).
// Distinct from per-app Desktop Quota gateways (8019/8020/8021). Soft-fail only
// — a red sidecar must never block the Plobi backend or the window.
let chatlogChild: ReturnType<typeof spawn> | null = null
// 裁 176：该自己起来的东西必须自己起来。子进程**非本意**退出后排一次有界重拉；
// 我们自己关掉的（重启它、退出应用）不排——否则每次正常关闭都会多拉一发。
const chatlogRespawn = createSidecarRespawnPlan()
let chatlogTeardownByUs = false

/**
 * R-051 — record one real observation and re-render BOTH surfaces of the ledger.
 *
 * Every call site below passes what it actually saw (`observed`), never an
 * assumption. Failure of a postponed subsystem downgrades the row to `deferred`;
 * it is never elided and never recoloured as success, and a live port flips the
 * same row to `ready` immediately. This is the desktop mirror of
 * `deferred_row()` in scripts/plobi/doctor.py.
 *
 * @param {string} id - 'bezel' | 'chatlog'
 * @param {'deferred'|'probing'|'ready'} state
 * @param {string} observed - the observed outcome, shown verbatim in the UI
 */
function reportDeferredSubsystem(id, state, observed) {
  const row = deferredSidecarLedger.record(id, { observed, state })

  if (!row) {
    return null
  }

  // Rendering #2: the boot-progress payload, on the channel the renderer already
  // subscribes to. Deliberately does NOT touch `running` / `progress` / `error`,
  // so a deferred sidecar can never hold the boot screen open or fail the boot.
  updateBootProgress({ sidecars: deferredSidecarLedger.rows() })

  // Rendering #1: the tray menu, from the same rows().
  refreshTrayMenu()

  return row
}

/**
 * Loopback-only HTTP GET that never rides a proxy. Node's `http` module makes a
 * plain TCP connection by construction (no EnvHttpProxyAgent, no Chromium proxy
 * stack), and `agent: false` disables keep-alive pooling so every probe is a
 * fresh connect. During early boot the system proxy transition is exactly the
 * wrong thing to consult for a 127.0.0.1 probe — it can swallow the request and
 * turn a healthy gateway into a false "did not become healthy in time". This is
 * the single helper used for every bezel healthz read in this file.
 */
function probeLocalHttpDirect(url: string, timeoutMs = 2000, headers: Record<string, string> = {}): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false

    const done = (ok: boolean) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(ok)
      }
    }

    const timer = setTimeout(() => done(false), timeoutMs)
    timer.unref?.()

    try {
      const req = http.get(url, { agent: false, headers }, res => {
        res.resume()
        done(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300)
      })

      req.setTimeout(timeoutMs, () => {
        req.destroy()
        done(false)
      })
      req.on('error', () => done(false))
    } catch {
      done(false)
    }
  })
}

/**
 * TCP reachability probe for a loopback listener. Port-first judgement in the
 * bezel health poll: "is anything listening yet" is answered by a raw connect
 * (immune to proxy / HTTP semantics), and only then is /healthz asked over HTTP.
 */
function probeLocalPort(port: number, timeoutMs = 1500, host = '127.0.0.1'): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false

    const done = (ok: boolean) => {
      if (!settled) {
        settled = true
        socket.destroy()
        clearTimeout(timer)
        resolve(ok)
      }
    }

    const timer = setTimeout(() => done(false), timeoutMs)
    timer.unref?.()

    const socket = net.connect({ host, port })
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function probeLocalHttp(url: string, timeoutMs = 2000): Promise<boolean> {
  return probeLocalHttpDirect(url, timeoutMs)
}

/**
 * The chatlog collector's status has exactly ONE source: the `state` the backend computes in
 * `plobi/collectors/chatlog/sidecar.py` and hands back through the existing
 * `/api/collect/talkers` surface (no new REST, §3.3).
 *
 * This replaced two local judgements that each kept their own copy of the truth:
 * `resolveChatlogBinary()` kept its own hard-coded candidates (a repo build directory plus an
 * absolute drive-letter path) beside Python's own `binary_candidates()`, and `chatlogHealthy()`
 * probed :5030 a second time
 * beside the backend's `chatlog_is_healthy`. Both are gone — 桌面不再判第二遍.
 *
 * A backend that does not answer is reported as such (`NO_ANSWER` → a deferred row saying the
 * backend did not answer). It is never quietly treated as "the collector is fine, just idle",
 * and never re-probed here.
 */
async function chatlogCollectorAnswer(): Promise<CollectorAnswer> {
  try {
    const connection = await ensureBackend(null)

    const response = await fetch(`${connection.baseUrl}/api/collect/talkers`, {
      headers: { 'X-Plobi-Session-Token': connection.token },
      signal: AbortSignal.timeout(4000)
    })

    return readCollectorAnswer(response.status, await response.json().catch(() => null))
  } catch {
    return NO_ANSWER
  }
}

/** Read decrypt keys for CLI flags. Never log the values. */
function loadChatlogCliKeys(): { dataDir?: string; dataKey?: string; imgKey?: string } {
  const fromEnv = {
    dataDir: process.env.CHATLOG_DATA_DIR || undefined,
    dataKey: process.env.CHATLOG_DATA_KEY || undefined,
    imgKey: process.env.CHATLOG_IMG_KEY || undefined
  }

  if (fromEnv.dataKey) {
    return fromEnv
  }

  try {
    const cfgPath = path.join(os.homedir(), '.chatlog', 'chatlog.json')

    if (!fs.existsSync(cfgPath)) {
      return fromEnv
    }

    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, any>
    const history = Array.isArray(raw.history) ? raw.history : []
    const latest = history.length > 0 ? history[history.length - 1] : raw

    return {
      dataDir: latest?.data_dir || raw.data_dir || fromEnv.dataDir,
      dataKey: latest?.data_key || raw.data_key || fromEnv.dataKey,
      imgKey: latest?.img_key || raw.img_key || fromEnv.imgKey
    }
  } catch {
    return fromEnv
  }
}

/** PIDs currently running under the `chatlog.exe` image name (CSV output, no header). */
function listChatlogImagePids(): string[] {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq chatlog.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })

    return out
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.startsWith('"'))
      .map(line => line.split('","')[1])
      .filter((pid): pid is string => Boolean(pid && /^\d+$/.test(pid)))
  } catch {
    return []
  }
}

/**
 * 裁定 105 补的三条边界。旧形状是 `taskkill /F /IM chatlog.exe`——**按映像名全局杀**，
 * 谁起的都杀（包括上一天留下的、归口不明的裸进程），且 `stdio: 'ignore'` ⇒ **杀了谁零记录**。
 *
 * 现在：只杀**自己那个子进程**；拿不到它就**只报不清**。清单先取、结果落进当场可见的台账与日志。
 * 行为变化照实说：过去那种"开机 VBS 起了一具从不监听 :5030 的裸 chatlog.exe"会被静默清掉，
 * 现在不会被清——它会留在台账那一行里，由用户决定。
 */
function killStrayChatlogProcesses(): void {
  if (!IS_WINDOWS) {
    return
  }

  const pids = listChatlogImagePids()

  if (pids.length === 0) {
    return
  }

  const owned = chatlogChild && !chatlogChild.killed ? String(chatlogChild.pid) : null
  const targets = owned ? pids.filter(pid => pid === owned) : []

  if (targets.length === 0) {
    const observed = `found chatlog.exe process(es) ${pids.join(', ')} — none started by this boot; left alone`

    reportDeferredSubsystem('chatlog', 'deferred', observed)
    rememberLog(`[sidecar] ${observed}`)

    return
  }

  chatlogTeardownByUs = true

  for (const pid of targets) {
    try {
      execFileSync('taskkill', ['/F', '/PID', pid], { windowsHide: true, timeout: 5000 })
      rememberLog(`[sidecar] chatlog: killed our own child pid=${pid}`)
    } catch (error) {
      rememberLog(`[sidecar] chatlog: taskkill pid=${pid} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** 密钥值的指纹：只用来在台账上回答"取到没取到、和上一把是不是同一把"，不可逆推。 */
function keysFingerprintOf(value: string): string {
  return keyFingerprint(value)
}

/**
 * 让 sidecar 拿到微信数据密钥，并且**不经由命令行、不落 stdout**。
 *
 * 顺序是有意的：先认 `chatlog-server.json`（已经交接过就别再摸一次微信进程内存），
 * 没有才跑 `chatlog key`。跑 `key` 时 stdio 全丢——它把密钥原样打到 stdout
 * （`cmd_key.go:34`），而我们只关心它写没写自己的配置文件（`UpdateConfig`）。
 */
function prepareChatlogSidecar(exe: string, legacyDataKey?: string): HandoffOutcome {
  const configDir = chatlogConfigDir(PLOBI_HOME)
  const workDir = path.join(configDir, 'work')

  if (!serverConfigReady(configDir) && !legacyDataKey) {
    try {
      execFileSync(exe, ['key'], {
        cwd: path.dirname(exe),
        env: { ...process.env, CHATLOG_DIR: configDir },
        // stdout 仍然必须是 'ignore'：`cmd_key.go:34` 把密钥原样打在那条流上。
        // 只多接一路 stderr —— 以前 stdio 全丢 ⇒ 上游那句真话（`no valid key found`）我们从来没拿到过。
        stdio: ['ignore', 'ignore', 'pipe'],
        // 上游一次失败的全地址空间扫描实测跑满 167 秒（裁定 124 一）；90 秒那档必先杀进程，
        // 于是面上永远只剩 Node 的 ETIMEDOUT —— 判据要的是上游那句错，不是我们的放弃时刻。
        timeout: KEY_SCAN_TIMEOUT_MS,
        windowsHide: true
      })
    } catch (error) {
      const failure = error as { stderr?: unknown; status?: number | null; signal?: string | null; code?: string }

      return {
        ok: false,
        reason: 'no-key',
        // 这句只写"上游自己说了什么 + 我们这边发生了什么"。旧那句「PC 微信在登录态吗」
        // 把 10-11 已实测排除的三条原因（权限／版本／登录态）当成唯一解释（裁定 124）。
        detail: describeKeyFailure({
          stderr: failure.stderr,
          status: failure.status,
          signal: failure.signal,
          code: failure.code,
          timedOut: failure.code === 'ETIMEDOUT'
        }),
        fingerprint: '',
        dataDir: '',
        wroteServerConfig: false
      }
    }
  }

  return handoffServerConfig(configDir, workDir)
}

async function ensureChatlogServer(): Promise<void> {
  const answer = await chatlogCollectorAnswer()
  const row = chatlogLedgerRow(answer)

  if (answer.state === 'ready') {
    reportDeferredSubsystem('chatlog', 'ready', row.body)
    rememberLog(`[sidecar] chatlog ${row.body}`)

    return
  }

  const exe = spawnableBinary(answer)

  if (!exe) {
    // 缺哪一步由服务端说，桌面只转述那一句；这里不再列产物候选、也不再自己探 :5030。
    reportDeferredSubsystem('chatlog', row.level, row.body)
    rememberLog(`[sidecar] chatlog skipped: ${row.body}`)

    return
  }

  killStrayChatlogProcesses()
  await new Promise(resolve => setTimeout(resolve, 400))

  const afterClearing = await chatlogCollectorAnswer()

  if (afterClearing.state === 'ready') {
    reportDeferredSubsystem('chatlog', 'ready', chatlogLedgerRow(afterClearing).body)
    rememberLog('[sidecar] chatlog became reachable after clearing our own child')

    return
  }

  const keys = loadChatlogCliKeys()
  const sidecar = prepareChatlogSidecar(exe, keys.dataKey)

  if (!sidecar.ok) {
    // 起不来的真原因就说这个原因，不许冒充"没产物"或"没配 CHATLOG_DATA_KEY"那一格：
    // `server` 在没有 data_key 时是直接退出（上游 manager.go:349）。
    reportDeferredSubsystem('chatlog', 'red', `微信数据读取所需密钥获取失败：${sidecar.detail}`)
    rememberLog(`[sidecar] chatlog key handoff failed: ${sidecar.detail}`)

    return
  }

  if (keys.dataKey && keysFingerprintOf(keys.dataKey) !== sidecar.fingerprint) {
    rememberLog(
      `[sidecar] chatlog: 环境变量/家目录那把密钥（…${keysFingerprintOf(keys.dataKey)}）与 sidecar 自己取到的（…${sidecar.fingerprint}）不是同一把 —— 服务端用的是后者`
    )
  }

  rememberLog(`[sidecar] chatlog key ready …${sidecar.fingerprint}（${sidecar.detail}）`)

  // 命令行里只出现地址，不出现密钥：地址不是秘密，密钥是（裁定 110 一）。
  const args = ['server', '--addr', SIDECAR_ADDR]

  try {
    if (chatlogChild && !chatlogChild.killed) {
      chatlogTeardownByUs = true
      stopBackendChild(chatlogChild)
      chatlogChild = null
    }

    chatlogChild = spawn(exe, args, {
      cwd: path.dirname(exe),
      env: {
        ...process.env,
        // 钉死配置目录，省得 sidecar 往 C:\Users\<user>\.chatlog 写（裁定 109 三：运行数据禁残留 C 盘）
        CHATLOG_DIR: chatlogConfigDir(PLOBI_HOME)
      },
      // stdout/stderr 一律丢掉：上游把合并后的整包服务配置打进日志（conf.go:93 那句里就含
      // data_key/img_key），逐行 rememberLog 等于把微信数据密钥抄进台账。
      // 面上"活着没活着"由 :5030 的探活说了算，不靠它打了什么。
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: false,
      windowsHide: true
    })

    chatlogChild.on('exit', (code: number | null) => {
      rememberLog(`[chatlog] exited code=${code}`)
      chatlogChild = null

      if (chatlogTeardownByUs) {
        // 我们自己关的：不算失败，计数清零，等下面那一路重新拉起来。
        chatlogTeardownByUs = false
        chatlogRespawn.reset()

        return
      }

      const plan = chatlogRespawn.fail()

      if (plan.autoRetry) {
        rememberLog(`[chatlog] unexpected exit; re-ensuring in ${plan.delayMs}ms (attempt ${plan.attempt})`)
        // `ensureLocalSidecars` 本身就是 fire-and-forget（两个 ensure 各自把失败报进台账），
        // 所以这里不再套一层 catch——它返回 void，`.catch` 在类型上就不存在。
        setTimeout(() => void ensureLocalSidecars(), plan.delayMs)
      } else {
        // 到顶了：说一句人话，别再排定时器（这文件上面那两次风暴就是这么来的）。
        reportDeferredSubsystem('chatlog', 'red',
          `微信消息采集服务连续 ${plan.attempt} 次启动失败，已停止自动重试；重启应用后可再次尝试`)
      }
      // No ledger write here on purpose: a child that dies before the port ever
      // answers is already reported by the poll below, and reporting from the exit
      // handler as well would let a teardown we initiated ourselves flip a row.
    })

    const deadline = Date.now() + 15000

    while (Date.now() < deadline) {
      const polled = await chatlogCollectorAnswer()

      if (polled.state === 'ready') {
        chatlogRespawn.reset()
        reportDeferredSubsystem('chatlog', 'ready', `${chatlogLedgerRow(polled).body}`)
        rememberLog('[sidecar] chatlog answering on :5030 after spawn')

        return
      }

      await new Promise(resolve => setTimeout(resolve, 1000))
    }

    // RED, not deferred: the binary EXISTS on this machine and we did spawn it, so
    // this is "attempted and not healthy" — doctor.py's `reachable but non-200 =
    // RED` judgement, not R-047's "nothing here could even be started". Reporting
    // it as deferred is what painted a yellow warning card on every single boot.
    // The *why* is the collector's own sentence, not a desktop guess (it used to
    // speculate "(WeChat login / CHATLOG_DATA_KEY?)" here).
    const last = await chatlogCollectorAnswer()

    reportDeferredSubsystem('chatlog', 'red', `微信采集服务启动后仍不可用：${chatlogLedgerRow(last).body}`)
    rememberLog(`[sidecar] chatlog spawned but red: ${chatlogLedgerRow(last).body}`)
  } catch (error) {
    // RED: a spawn that threw is a fault on a service we deliberately tried to
    // bring up. The only chatlog row that stays `deferred` is the no-binary one.
    reportDeferredSubsystem('chatlog', 'red', `spawn failed: ${error instanceof Error ? error.message : String(error)}`)
    rememberLog(`[sidecar] chatlog spawn failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// The product quota hub is the single catalog source (裁定 46): the renderer must
// render what it serves, never keep its own copy. So the hub's coordinates live
// here, next to the code that spawns it — the one place that knows the port/key —
// and are handed to the renderer rather than hardcoded there.
const PRODUCT_QUOTA_PORT = Number(process.env.PLOBI_BEZEL_PORT || 8000)
const PRODUCT_QUOTA_BASE = `http://127.0.0.1:${PRODUCT_QUOTA_PORT}/v1`

function productQuotaApiKey(): string {
  return process.env.PLOBI_PROVIDER_KEY || process.env.BEZEL_API_KEY || process.env.PLOBI_BEZEL_API_KEY || 'sk-local-dev-key'
}

// WP-AIGW-KEY-LITERALS (consumer's half, 裁定 94). Both sides of one rule:
// reconcile before every send, and make the result a surface the user actually
// sees. `rememberLog` alone was not enough -- that lands in `logs/desktop.log`
// and the log ring, which nobody opens while the app looks healthy. The boot
// ledger (`reportDeferredSubsystem` -> boot payload + tray menu) is the existing
// chain, so no new UI and no new REST endpoint is invented here.
//
// There is no fs.watch on `config.yaml`, and nothing is cached: "reconcile again"
// means the *next send* re-reads the bytes from disk, not that an edit becomes
// red on its own. Say it that way in any report.
function reportBezelKeyReconciliation() {
  let check

  try {
    const bezelDir = resolveBezelDir()
    // One source, one answer. Ask `productBezelConfigPath` -- the same function the
    // gateway itself is spawned against -- instead of re-deriving `<hub>/config.yaml`
    // here. The two agree while the bundle carries its own config; they part company
    // exactly when it does not. In that case the seed writes to
    // `PLOBI_HOME/plobi-agent/bezel/config.yaml`, the gateway starts on *that*
    // file and serves fine, while a local `<hub>/config.yaml` rule would keep
    // reporting `NOT CHECKED` about a config nobody is using -- a red the user
    // cannot act on, which is the one thing this check must never produce.
    const cfgPath = bezelDir ? productBezelConfigPath(bezelDir) : null
    check = reconcileGatewayKey(cfgPath && fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : null)

    if (!bezelDir) {
      check = { ...check, summary: `${check.summary}; no bundled gateway in this build` }
    }
  } catch (error) {
    // Anything the read itself throws is "we could not look", never "consistent".
    check = reconcileGatewayKey(null)
    check = { ...check, summary: `${check.summary}; read error ${String(error)}` }
  }

  if (!check.match) {rememberLog(`[${KEY_RECONCILE_ROW_ID}] ${check.summary}`)}
  reportDeferredSubsystem(KEY_RECONCILE_ROW_ID, check.match ? 'ready' : 'red', check.summary)

  return check
}

// Derive the connected quota apps from the live hub catalog, grouped by `provider`
// (never by id prefix — a mock channel serves `workbuddy/...` ids, so a prefix
// match invents a channel that isn't there) with the `<provider>/` prefix stripped.
// `mock` and empty providers never reach the selector (R-017). Returns [] when the
// hub is down, so callers keep the last good list rather than wipe it.
//
// The hub annotates every row with whether picking that model would actually work
// (`selectable` + `unselectable_reason`, Code `aaee050b`), and this is the only place
// allowed to read the hub: the renderer's own fetch is preflighted and the hub sends no
// CORS headers (see `src/global.d.ts`). So the verdict — *and the reason behind it* —
// rides through on the app record instead of being re-derived in the UI. A provider
// whose models are all unusable is still listed, with an empty `models` and its
// `blocked` reasons: the picker must not offer it, but Settings has to explain it.
/**
 * 额度目录那一族的落笔器：**状态没变就不落笔**。
 *
 * 2026-11-18 装机现场：目录读不到时，轮询每轮都写一遍同一句话，一次开机刷了四行
 * 一样的（`product quota catalog unavailable (TypeError: fetch failed); key state
 * unchanged by this call`）——同一句话说四遍，加上那句内部自述，读的人只看见刷屏。
 * 现在同一句只在状态变时落一次；恢复正常后擦掉这把钥匙，下次再坏仍要出声。
 */
const quotaCatalogLog = createChangeOnlyLogger(line => rememberLog(line))

// 本机 hub 的冷启动竞态：shell 先醒、hub 后起，第一次 GET 必然 ECONNREFUSED。
// 2026-11-08 装机现场两条日志落在同一秒——
// `[quota_hub] starting on http://127.0.0.1:8000` 和
// `product quota catalog unavailable (TypeError: fetch failed)`——
// 失败纯粹是因为它还没开始监听，不是目录坏了。回环上退避两次（0.15s + 0.45s）
// 足够跨过这个窗口；若 hub 真没装 / 真坏了，只多花 0.6s，最终仍落到下面
// catch 的那一笔上（那里负责"只说一次"）。
const QUOTA_CATALOG_BOOT_RETRY_MS = [150, 450]

async function fetchQuotaCatalog(timeoutMs = 8000): Promise<Response> {
  const url = `${PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')}/v1/models`
  const headers = { Authorization: `Bearer ${productQuotaApiKey()}` }

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      if (attempt >= QUOTA_CATALOG_BOOT_RETRY_MS.length) {
        throw error
      }

      await new Promise(resolve => setTimeout(resolve, QUOTA_CATALOG_BOOT_RETRY_MS[attempt]))
    }
  }
}

async function discoverProductQuotaApps(): Promise<Array<{ answered: boolean; apiKey: string; baseUrl: string; blocked: Record<string, string>; id: string; models: string[] }>> {
  // Reconcile first, then send: this is one of the two places the shell hands
  // its key to the hub.
  reportBezelKeyReconciliation()

  try {
    const res = await fetchQuotaCatalog()

    // 问到了（哪怕 hub 答的是 401）：状态变了，擦掉那把钥匙——下次再读不到，
    // 那才是一件新事，值得再落一笔。
    quotaCatalogLog.clear('catalog')

    if (!res.ok) {
      // A hub that rejects our key answered 401, not "no apps". Swallowing it
      // into `[]` is what let a stale key read as "config is fine, the hub is
      // just empty" (裁定 94 item 4), so the auth-shaped statuses are reported
      // against the reconciliation instead of disappearing.
      if (res.status === 401 || res.status === 403) {
        const check = reportBezelKeyReconciliation()
        reportDeferredSubsystem(
          KEY_RECONCILE_ROW_ID,
          'red',
          `hub rejected the shell key (HTTP ${res.status}); ${check.summary}`
        )
      }

      return []
    }

    const data = (await res.json()) as {
      data?: Array<{
        id?: string
        provider?: string
        provider_name?: string
        selectable?: boolean
        unselectable_reason?: string
      }>
    }

    const byProvider = new Map<string, { blocked: Record<string, string>; models: string[]; name: string }>()

    for (const row of data.data ?? []) {
      const provider = (row?.provider ?? '').trim()
      const id = (row?.id ?? '').trim()

      if (!provider || provider === 'mock' || !id) {
        continue
      }

      const name = id.startsWith(`${provider}/`) ? id.slice(provider.length + 1) : id
      const entry = byProvider.get(provider) ?? { blocked: {}, models: [], name: '' }

      // The product's own name for this group ("WorkBuddy", "WorkBuddy AI").
      // Without it the picker would print the slug — a machine word on screen.
      if (row.provider_name) {
        entry.name = row.provider_name
      }

      // `selectable === false` is the only thing that removes a model from the list.
      // A hub that sends no annotation at all is a hub we did not ask, not a hub that
      // said "dead" — same rule the gateway itself follows, kept identical here.
      if (row.selectable === false) {
        entry.blocked[name] = row.unselectable_reason || 'unavailable'
      } else {
        entry.models.push(name)
      }

      byProvider.set(provider, entry)
    }

    const productKey = productQuotaApiKey()

    // Registering here (not only at spawn time) means a hub the user started
    // themselves — which this shell never spawned and so never handed a key to
    // — still gets a key for the proxy, because we reconciled against the very
    // same source the catalog read used.
    rememberQuotaHubKey(PRODUCT_QUOTA_BASE, productKey)

    return [...byProvider.entries()].map(([id, entry]) => ({
      id,
      name: entry.name || undefined,
      models: entry.models,
      blocked: entry.blocked,
      // Only a response we actually parsed sets this. Every failure branch below
      // returns [] instead, so "we could not ask" can never be dressed up as
      // "the hub answered: nothing is pickable" (this machine has burned fake-0
      // readings twice).
      answered: true,
      baseUrl: PRODUCT_QUOTA_BASE,
      apiKey: productKey
    }))
  } catch (error) {
    // Unreachable/timeout is not "our key was accepted": say which of the two it
    // was, so a hub that is simply down never reads as a key problem -- or the
    // other way round.
    //
    // 只写「发生了什么」：原来那句 `; key state unchanged by this call` 是写给
    // 自个儿看的内部自述，对读日志的人没有信息量——删掉。
    quotaCatalogLog.emit(
      'catalog',
      `[sidecar] product quota catalog unavailable (${String(error)})`
    )

    return []
  }
}

// Push the derived catalog to every window. The renderer subscribes on the same
// channel the boot overlay already uses, so a hub that comes up after cold boot
// still connects its apps without a manual click.
async function broadcastProductQuotaApps(): Promise<void> {
  const apps = await discoverProductQuotaApps()

  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }

    const { webContents } = window

    if (!webContents || webContents.isDestroyed()) {
      continue
    }

    webContents.send('plobi:quota-apps', apps)
  }
}

// ---------------------------------------------------------------------------
// Quota hub request proxy
//
// The renderer must not open the hub connection itself. A POST carrying
// `Authorization` plus `application/json` is not a CORS-"simple" request, so
// Chromium preflights it — and the hub serves no CORS layer at all (nothing in
// bezel's app adds an Access-Control-Allow-Origin), so the preflight fails and
// the turn dies as "Failed to fetch" before a single token is spent. Node has
// no same-origin policy, so the socket belongs here; the hub key stays here too
// instead of being handed out to every window.
//
// The origin allow-list is what keeps this from being a general HTTP proxy: only
// origins this process itself published resolve to a key, and an unpublished
// origin is refused before any request is made.
// ---------------------------------------------------------------------------

const quotaHubKeys = new Map<string, string>()
const quotaStreams = new Map<string, AbortController>()

function quotaHubOrigin(rawUrl: string): string {
  return new URL(rawUrl).origin
}

function rememberQuotaHubKey(baseUrl: string, apiKey: string): void {
  if (!baseUrl || !apiKey) {
    return
  }

  try {
    quotaHubKeys.set(quotaHubOrigin(baseUrl), apiKey)
  } catch {
    rememberLog(`[sidecar] not registering unparseable quota hub url ${baseUrl}`)
  }
}

type QuotaStreamRequest = { requestId?: string; url?: string; body?: unknown }

ipcMain.handle('plobi:quota-stream', async (event, req: QuotaStreamRequest) => {
  const requestId = String(req?.requestId ?? '')
  const target = String(req?.url ?? '')
  const { sender } = event

  const post = (payload: Record<string, unknown>): void => {
    if (!sender.isDestroyed()) {
      sender.send('plobi:quota-stream-frame', payload)
    }
  }

  let origin = ''

  try {
    origin = quotaHubOrigin(target)
  } catch {
    post({ requestId, kind: 'error', error: `not a valid quota hub url: ${target}` })

    return false
  }

  const apiKey = quotaHubKeys.get(origin)

  if (!apiKey) {
    post({ requestId, kind: 'error', error: `quota hub ${origin} was not started by this app` })

    return false
  }

  const controller = new AbortController()

  quotaStreams.set(requestId, controller)

  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(req?.body ?? {}),
      signal: controller.signal
    })

    post({
      requestId,
      kind: 'status',
      status: response.status,
      statusText: response.statusText
    })

    if (!response.ok || !response.body) {
      post({ requestId, kind: 'body', text: await response.text().catch(() => '') })

      return true
    }

    const reader = response.body.getReader()

    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        break
      }

      if (value) {
        post({ requestId, kind: 'chunk', bytes: new Uint8Array(value) })
      }
    }

    post({ requestId, kind: 'done' })

    return true
  } catch (error) {
    post({ requestId, kind: 'error', error: String(error) })

    return false
  } finally {
    quotaStreams.delete(requestId)
  }
})

ipcMain.handle('plobi:quota-stream:abort', (_event, requestId: string) => {
  quotaStreams.get(String(requestId ?? ''))?.abort()

  return true
})

// Ask the hub for its catalog and push the answer to every window, right now. The
// model picker calls this the moment it opens: what a leg can do changes underneath a
// running app (an Antigravity sign-in here lasts about an hour), and the read is one
// local GET that spends no vendor tokens.
ipcMain.handle('plobi:quota-apps:refresh', async () => {
  await broadcastProductQuotaApps()

  return true
})

// A slow backstop for the same channel, so a leg that renews itself while the app sits
// open comes back without the user having to reopen anything. Gated on the window being
// actually on screen: parked in the tray, polling buys nothing (the picker re-asks on
// open) and costs 1,440 hub reads a day.
const QUOTA_APPS_POLL_MS = 60_000
let quotaAppsPollTimer: ReturnType<typeof setInterval> | null = null

function startQuotaAppsPolling(): void {
  if (quotaAppsPollTimer) {
    return
  }

  quotaAppsPollTimer = setInterval(() => {
    if (windowParkedInTray) {
      return
    }

    void broadcastProductQuotaApps()
  }, QUOTA_APPS_POLL_MS)
}

startQuotaAppsPolling()

// BEZEL red→ready self-heal: boot can paint bezel red when the gateway is merely
// slow to answer (cold interpreter start / proxy-transition swallow) and nothing
// after boot re-checks it — the "gateway did not become healthy in time" toast
// then sits on the tray forever. Poll quietly every 30s; only a row that is
// actually red triggers a direct probe, and a healthy :8000 flips the row back
// to ready (mirrors the chatlog poll's ready flip above). R-051 is preserved:
// a no-config row (deferred) is never touched, and a genuinely unreachable hub
// stays red until it really answers.
const BEZEL_RECOVER_POLL_MS = 30_000
let bezelRecoverTimer: ReturnType<typeof setInterval> | null = null

function startBezelRecoverPolling(): void {
  if (bezelRecoverTimer) {
    return
  }

  bezelRecoverTimer = setInterval(() => {
    const row = deferredSidecarLedger.rows().find(r => r.id === 'bezel')

    if (!row || row.state !== 'red') {
      return
    }
    void (async () => {
      const ok = await probeLocalHttp(`${PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')}/healthz`)

      if (ok) {
        reportDeferredSubsystem('bezel', 'ready', `本地额度服务已恢复（:${PRODUCT_QUOTA_PORT} 已应答）`)
        rememberLog(`[sidecar] product bezel recovered on :${PRODUCT_QUOTA_PORT} — ledger row flipped red→ready`)
      }
    })()
  }, BEZEL_RECOVER_POLL_MS)
}

startBezelRecoverPolling()

function stopQuotaAppsPolling(): void {
  if (!quotaAppsPollTimer) {
    return
  }

  clearInterval(quotaAppsPollTimer)
  quotaAppsPollTimer = null
}

/**
 * The default gateway config this app ships (`extraResources`: electron/hub-config.default.yaml
 * → `resources/hub-config.default.yaml`), in the order worth trying.
 */
function defaultBezelConfigCandidates(): string[] {
  return [
    // Packaged: electron-builder copies it to the resources root.
    path.join(process.resourcesPath, 'hub-config.default.yaml'),
    // Dev: dist/electron-main.mjs -> ../electron/bezel-config.default.yaml, and the
    // source tree itself when the app path is the desktop package.
    // The main is bundled as ESM, where `__dirname` does not exist — asking for it
    // threw `__dirname is not defined` and took the whole gateway down with it
    // (the packaged path above hits first, which is why only the dev run saw it).
    path.resolve(ELECTRON_DIR, '..', 'electron', 'hub-config.default.yaml'),
    path.join(app.getAppPath(), 'electron', 'hub-config.default.yaml')
  ]
}

/**
 * Which config file the product hub should run with.
 *
 * An existing `config.yaml` inside `providers/hub/` always wins -- that is the
 * developer's file, or the one a previous run left behind. When it is missing:
 *
 * - hub in the repo (dev): write next to the code, where `providers/hub/` has it;
 * - hub inside a packaged app: `resources/backend/providers/hub` is install-directory content.
 *   On a Program Files layout it is not writable by the user at all, and on every
 *   layout an upgrade replaces it. So the config goes to
 *   `<PLOBI_HOME>/plobi-agent/bezel/config.yaml` -- the same place the
 *   bootstrap clone keeps it -- and the code keeps running from the bundle.
 */
function productBezelConfigPath(hubDir: string): string {
  const inHub = path.join(hubDir, 'providers', 'hub', 'config.yaml')

  if (fs.existsSync(inHub)) {
    return inHub
  }

  // Pre-de-shell installs kept the config at <PLOBI_HOME>/plobi-agent/bezel/config.yaml.
  // An installed copy must keep reading its own settings instead of silently
  // starting from the ToS-safe profile, so the old file wins while it exists.
  const legacy = path.join(PLOBI_HOME, 'plobi-agent', 'bezel', 'config.yaml')

  if (IS_PACKAGED && fs.existsSync(legacy)) {
    return legacy
  }

  const packaged = IS_PACKAGED && path.resolve(hubDir).toLowerCase().startsWith(path.resolve(process.resourcesPath).toLowerCase())

  return packaged ? path.join(PLOBI_HOME, 'plobi-agent', 'providers', 'hub', 'config.yaml') : inHub
}

/**
 * Write the shipped default config when `providers/hub/` has none, and say so.
 *
 * A fresh install has no `config.yaml` — before this, the only copy was a
 * developer's file in the repo, so on a user's machine the gateway simply could
 * not start and the whole Desktop Quotas pillar stayed blank with nothing the
 * user could do. Writing the default here is not a workaround: the config is not
 * user data (every leg reads its credentials from that machine's own app store),
 * so the file we write is the same one `providers/hub/` would have had.
 *
 * Never overwrites: a config that exists is somebody's choice, possibly edited.
 */
function seedDefaultBezelConfig(configPath: string): boolean {
  const candidates = defaultBezelConfigCandidates()

  const template = candidates.find(candidate => {
    try {
      return fs.existsSync(candidate)
    } catch {
      return false
    }
  })

  if (!template) {
    rememberLog(`[sidecar] no default bezel config template found (looked in ${candidates.join(', ')})`)

    return false
  }

  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })

    if (fs.existsSync(configPath)) {
      return true
    }

    fs.copyFileSync(template, configPath)
    rememberLog(`[sidecar] wrote default bezel config ${configPath} from ${template}`)

    return true
  } catch (error) {
    rememberLog(`[sidecar] could not write default bezel config at ${configPath}: ${(error as Error).message}`)

    return false
  }
}

async function ensureProductBezel(): Promise<void> {
  // Probe the port this build actually owns — never a fixed :8000. The packaged
  // App's bundled bezel always sits on 8000; probing it from the dev build would
  // make dev "adopt" the installed gateway and skip starting its own hub.
  const quotaOrigin = PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')

  if (
    (await probeLocalHttp(`${quotaOrigin}/healthz`)) ||
    (await probeLocalHttp(`${PRODUCT_QUOTA_BASE}/models`))
  ) {
    reportDeferredSubsystem('bezel', 'ready', `answered on :${PRODUCT_QUOTA_PORT} before boot reached the sidecars`)
    rememberLog(`[sidecar] product bezel already healthy on :${PRODUCT_QUOTA_PORT}`)
    // Already up — still hand the catalog to the renderer so a hub that started
    // before the window subscribed doesn't leave the selector empty.
    void broadcastProductQuotaApps()

    return
  }

  const hubDir = resolveBezelDir()

  // No hub anywhere: this build cannot start Desktop Quotas, and pretending it is
  // merely "deferred" would leave the user staring at an empty list. Report it.
  if (!hubDir) {
    reportDeferredSubsystem(
      'bezel',
      'red',
      '找不到内置额度网关，请重新安装 Plobi'
    )
    rememberLog('[sidecar] product bezel: no bezel sources found in this build')

    return
  }

  const configPath = productBezelConfigPath(hubDir)

  if (!fs.existsSync(configPath) && !seedDefaultBezelConfig(configPath)) {
    reportDeferredSubsystem('bezel', 'red', `缺少额度网关配置且无法生成默认配置：${configPath}`)
    rememberLog(`[sidecar] product bezel config missing at ${configPath} and no template could be written`)

    return
  }

  // The other place the shell hands its key out (裁定 94 item 4): the hub is
  // started with it, so it reconciles first too.
  reportBezelKeyReconciliation()
  const apiKey = productQuotaApiKey()

  const result = await startBezelGateway('product', configPath, {}, {
    port: PRODUCT_QUOTA_PORT,
    apiKey,
    timeoutMs: 60000,
    // Run the code from the bundle even when the config lives in PLOBI_HOME.
    hubDir
  })

  if (result.ok) {
    reportDeferredSubsystem('bezel', 'ready', `本地额度服务已就绪`)
    rememberLog(`[sidecar] product bezel ready on :${PRODUCT_QUOTA_PORT} pid=${result.pid ?? '?'}`)
    // The hub just came up: derive + push its catalog so the model selector
    // populates itself. Fire-and-forget — a slow CLI discovery must not stall
    // the boot ledger's ready flip.
    void broadcastProductQuotaApps()
  } else {
    // `result.error` is the R-051 payoff: with a gated interpreter ladder this is
    // now a specific, human-readable reason ("no project Python under …, run uv
    // sync") instead of the old 60-second "did not become healthy in time".
    // RED, not deferred: the config EXISTS at this point (the no-config path
    // returned earlier as `deferred`), so a gateway that config promises but
    // never delivers is a fault the user has to see.
    reportDeferredSubsystem('bezel', 'red', result.error || 'gateway did not become healthy in time')
    rememberLog(`[sidecar] product bezel failed: ${result.error || 'unknown'}`)
  }
}

/** Fire-and-forget; safe to call on every backend.ready. */
function ensureLocalSidecars(): void {
  // Both `ensure*` helpers already report their own legitimate deferrals from
  // inside (chatlog: no binary; bezel: no gateway config) and `return` there. So
  // reaching either catch below means the probe itself raised — an unhandled
  // throw in code that was genuinely trying to bring the service up. Same
  // judgement as doctor.py's reachable-but-non-200 rule: that is RED, not
  // deferred, and must not be folded back into "postponed, not a fault".
  void ensureChatlogServer().catch(error => {
    reportDeferredSubsystem('chatlog', 'red', `ensure raised: ${error instanceof Error ? error.message : String(error)}`)
    rememberLog(`[sidecar] chatlog ensure error: ${error instanceof Error ? error.message : String(error)}`)
  })
  void ensureProductBezel().catch(error => {
    reportDeferredSubsystem('bezel', 'red', `ensure raised: ${error instanceof Error ? error.message : String(error)}`)
    rememberLog(`[sidecar] bezel ensure error: ${error instanceof Error ? error.message : String(error)}`)
  })
}

// --- Plobi Gateway (bezel) — local desktop-quota aggregator -----------------
// Bridges the user's own bezel (OpenAI-compatible HTTP gateway) into onboarding
// as a first-class "Use Plobi Gateway" option. bezel is spawned as a child
// process here; the renderer drives Start/Stop/Status and points the local
// endpoint at it. Fully separate from the core plobi_cli backend so a failure
// here never breaks the app's normal boot path.
// Per-app bezel gateway children, keyed by appId (e.g. 'antigravity', 'workbuddy').
// Each desktop-quota app runs its own bezel process on a dedicated port so the
// OAuth-based Antigravity route and the token-less Workbuddy route stay isolated
// and can be connected/disconnected independently.
const bezelChildren = new Map<string, any>()

function getBezelChild(appId: string): any {
  return bezelChildren.get(appId) ?? null
}

function setBezelChild(appId: string, child: any): void {
  bezelChildren.set(appId, child)
}

function clearBezelChild(appId: string): void {
  bezelChildren.delete(appId)
}

// The bezel child's stdout/stderr. console.log alone is NOT enough: a packaged
// main process's console goes nowhere, so every gateway startup failure — the
// 2026-10-19 `h2` ImportError that surfaced only as a bare 20-second "gateway
// did not become healthy in time" — was invisible in every log file. Mirror it
// into desktop.log, the file the status ledger's red rows point the user at.
const logBezel = (s: string) => {
  try {
    for (const line of s.split('\n')) {
      if (!line.trim()) {
        continue
      }

      console.log(`[bezel] ${line.trimEnd()}`)
      rememberLog(`[bezel] ${line.trimEnd()}`)
    }
  } catch {
    /* ignore */
  }
}

// True if `dir` looks like a usable bezel source tree: it exists and contains the
// desktop config we ship. We check for the config (not just the folder) so a
// stale empty directory doesn't shadow a real one.
/**
 * Which directory a config file belongs to, i.e. the cwd `python -m providers.hub`
 * needs. Configs live at `<hubRoot>/providers/hub/config.yaml`, so two levels up
 * is the answer in every layout we ship; the walk-up is only there so a caller
 * that hands us a config from somewhere else still starts the hub from a real
 * root instead of from `providers/hub` (where `providers` is not importable).
 */
function hubRootFromConfigPath(configPath: string): string {
  let cursor = path.dirname(configPath)

  for (let i = 0; i < 5; i++) {
    if (isBezelDir(cursor)) {return cursor}
    const parent = path.dirname(cursor)

    if (parent === cursor) {break}
    cursor = parent
  }

  return path.resolve(path.dirname(configPath), '..', '..')
}

function isBezelDir(dir: string): boolean {
  try {
    // A hub root is the directory that makes `python -m providers.hub` importable.
    return fs.existsSync(path.join(dir, 'providers', 'hub', 'main.py'))
  } catch {
    return false
  }
}

/**
 * The import root for the local quota hub, or `null` when this build cannot find
 * one. "Hub dir" everywhere else in this file means this value: the `cwd` the
 * hub is spawned in, and the directory `providers/hub/config.yaml` resolves
 * under. Note that it is the *grandparent* of the package -- `python -m
 * providers.hub` needs `providers` importable, not the package itself.
 *
 * The rungs, top first:
 *  1. `PLOBI_HUB_DIR` / `PLOBI_BEZEL_DIR` -- explicit override, wins everywhere
 *     (packaged builds, non-standard layouts, tests).
 *  2. Packaged: `<resources>/backend` -- the runtime tree this app ships.
 *     `providers/` is one of the collected `RUNTIME_DIRS`, so the hub is already
 *     inside; before it was, a fresh install fell through to a developer path
 *     that does not exist on a user's machine, reported `deferred`, and left the
 *     whole Desktop Quotas screen empty.
 *  3. Dev layout: apps/desktop -> apps -> repo root (then `<repo>/Code`, where
 *     the sources actually live).
 *  4. Walk up from the app path looking for the same shape. This covers running
 *     win-unpacked from inside the source tree, where the checkout carries a
 *     working .venv while a bootstrap clone may not.
 *  5. Bootstrap-installed clone (`PLOBI_HOME/plobi-agent`).
 *
 * Returns `null` -- never a made-up path -- when nothing matched. The old final
 * rung handed back `devPath` unconditionally, so "config missing" and "we looked
 * in a directory that cannot exist here" were the same message, and nothing
 * upstream could tell them apart. Callers must now say what they do without a hub.
 */
function resolveBezelDir(): string | null {
  // 1) Explicit override (for packaged builds or non-standard layouts).
  const explicitDir = process.env.PLOBI_HUB_DIR || process.env.PLOBI_BEZEL_DIR

  if (explicitDir) {
    return explicitDir
  }

  // Two levels of indirection worth spelling out: the *package* is
  // `providers/hub`, but the import root -- the `cwd` for `python -m
  // providers.hub`, and the anchor `productBezelConfigPath` walks back down from
  // -- is its grandparent. Every rung therefore tests a candidate root, and the
  // source tree keeps that root one level deeper (`<repo>/Code`) than the
  // shipped layout (`<resources>/backend`).
  const hubRootIn = (dir: string): string | null => {
    if (isBezelDir(dir)) {return dir}

    const nested = path.join(dir, 'Code')

    return isBezelDir(nested) ? nested : null
  }

  // 2) Packaged: the runtime tree we ship next to the app's other resources.
  //    `providers/` travels with the backend bundle, so the hub is already in
  //    there -- the pre-de-shell `resources/bezel` copy is gone, nothing to keep in sync.
  if (IS_PACKAGED) {
    const packagedDir = path.join(process.resourcesPath, 'backend')

    if (isBezelDir(packagedDir)) {
      return packagedDir
    }

    rememberLog(`[sidecar] packaged hub not usable at ${packagedDir} — falling through`)
  }

  // 3) Dev layout: apps/desktop -> apps -> repo root -> Code.
  const devRoot = hubRootIn(path.resolve(app.getAppPath(), '..', '..'))

  if (devRoot) {
    return devRoot
  }

  // 4) Walk up from the app path. Covers running win-unpacked from inside the
  //    source tree, where the checkout carries a working .venv.
  let cursor = app.getAppPath()

  for (let i = 0; i < 8; i++) {
    const parent = path.dirname(cursor)

    if (parent === cursor) {break}
    const candidate = hubRootIn(parent)

    if (candidate) {
      return candidate
    }

    cursor = parent
  }

  // 5) Bootstrap-installed backend clone (PLOBI_HOME/plobi-agent).
  //    After first-launch bootstrap the full Plobi repo is cloned into PLOBI_HOME,
  //    so a packaged desktop can find a hub there too.
  const plobiHome = process.env.PLOBI_HOME?.trim()

  if (plobiHome) {
    const bootstrapPath = path.join(plobiHome, 'plobi-agent')

    if (isBezelDir(bootstrapPath)) {
      return bootstrapPath
    }
  }

  return null
}

/**
 * R-051 — resolve the interpreter for the bezel gateway through the SAME ladder as
 * the main backend (./python-resolution.ts), gated by `canImportBezelCli` instead of
 * `canImportPlobiCli`.
 *
 * This is the exact bug the old shape caused on macOS: `Code/bezel/.venv` holds only
 * a Windows `Scripts/` tree copied off the decommissioned box, so the two POSIX
 * candidates never existed, the bootstrap-clone rung existed but was skipped by the
 * walk order, and the final unguarded `findSystemPython()` returned
 * `/usr/bin/python3` (CommandLineTools 3.9). The child then died at
 * `bezel/auth/antigravity_oauth.py:37` on `ModuleNotFoundError: No module named
 * 'httpx'` — a guaranteed failure dressed up as a fallback.
 *
 * Walking *up* from the bezel directory reaches `<repoRoot>/.venv` (uv-managed 3.13,
 * httpx present), which is the interpreter `uv sync` owns and what `cd bezel &&
 * uv run python -m providers.hub start` uses.
 *
 * @param {string} bezelDir - The bezel directory that will be the child's cwd.
 * @returns {{python: null | string, reason: null | string}}
 */
function resolveBezelInterpreter(bezelDir: string) {
  const resolution = resolveProjectInterpreter({
    extraRoots: [path.join(PLOBI_HOME, 'plobi-agent')],
    label: 'the local quota hub',
    platform: process.platform,
    startDir: bezelDir,
    usable: (python: string) => canImportBezelCli(python, { cwd: bezelDir })
  })

  if (!resolution.python && resolution.reason) {
    rememberLog(`[python] no usable interpreter for bezel at ${bezelDir}: ${resolution.reason}`)
  }

  return resolution
}

function resolveBezelConfig(bezelDir: string, appId?: string): string {
  // When an explicit appId is given and its dedicated desktop config exists,
  // prefer it so the Desktop Quotas connect flow and the auto-start resume
  // path use the same per-app gateway config.
  if (appId) {
    const appCfg = path.join(bezelDir, 'providers', 'hub', `config.${appId}-desktop.yaml`)

    if (fs.existsSync(appCfg)) {
      return appCfg
    }
  }

  // Otherwise prefer an explicit local config.yaml; fall back to the
  // ToS-safe profile (mock + CLI only) so first-run onboarding does not
  // enable reverse / token-scrape providers by default.
  const preferred = path.join(bezelDir, 'providers', 'hub', 'config.yaml')

  if (fs.existsSync(preferred)) {
    return preferred
  }

  const safe = path.join(bezelDir, 'providers', 'hub', 'profiles', 'safe.yaml')

  if (fs.existsSync(safe)) {
    return safe
  }

  return preferred
}

// --- bezel composite-token persistence -------------------------------------
// The composite "rt|projectId|mpid" token minted by `bezel auth antigravity`
// used to live only in a transient env var (and, in our testing, /tmp). That
// meant every app restart forced a re-login. We persist it to userData instead:
// per-user, never synced to iCloud, outside any git repo, so the gateway can
// self-heal after a restart with zero user awareness. Stored 0o600.
function bezelTokenFilePath(): string {
  return path.join(app.getPath('userData'), 'bezel-token.txt')
}

function persistBezelToken(token: string): boolean {
  try {
    fs.writeFileSync(bezelTokenFilePath(), token, { mode: 0o600 })

    return true
  } catch {
    return false
  }
}

function loadBezelToken(): string | undefined {
  try {
    const p = bezelTokenFilePath()

    if (!fs.existsSync(p)) {return undefined}
    const t = fs.readFileSync(p, 'utf8').trim()

    return t || undefined
  } catch {
    return undefined
  }
}

// Whether the user's `agy` CLI (Antigravity / Google Cloud Code) is installed
// and resolvable on PATH. Mirrors the resolution bezel itself uses
// (shutil.which, which honours PATHEXT on Windows), so a gateway started here
// will find the same binary the provider spawns.
function isAgyOnPath(): boolean {
  try {
    if (IS_WINDOWS) {
      // `where` is the Windows builtin that respects PATH + PATHEXT.
      execFileSync('where', ['agy'], { stdio: 'ignore', windowsHide: true, timeout: 8000 })
    } else {
      execFileSync('sh', ['-c', 'command -v agy'], { stdio: 'ignore', timeout: 8000 })
    }

    return true
  } catch {
    return false
  }
}

// Spawn the bezel gateway with a specific config + extra env, then poll its
// health endpoint until ready (or time out). Best-effort: returns ok:false with
// a baseUrl of undefined on failure so callers can treat the gateway as
// optional. The renderer still shows the connected app's models from its own
// persisted store even when the gateway isn't up yet.
// On Windows, desktop GUI apps do NOT inherit the system proxy as environment
// variables. bezel's httpx client honours HTTP(S)_PROXY env vars (trust_env),
// so without this it would try to reach Google directly and fail with
// ConnectError. Read the WinHTTP/IE proxy from the registry and forward it to
// the bezel child process (and its OAuth bootstrap) as env vars.
function resolveSystemProxyEnv(): Record<string, string> {
  const out: Record<string, string> = {}

  if (process.platform !== 'win32') {return out}

  // Explicit environment wins over the (often stale) Windows registry entry.
  // The registry keeps the last proxy address even after the user turns the
  // switch off, so honouring it unconditionally poisons every child with a
  // dead proxy (the same failure the 2026-10-14 trust_env incident produced).
  const envHttp = process.env.HTTP_PROXY || process.env.http_proxy || ''
  const envHttps = process.env.HTTPS_PROXY || process.env.https_proxy || ''

  if (envHttp || envHttps) {
    if (envHttp) {
      out.HTTP_PROXY = out.http_proxy = envHttp
    }

    if (envHttps) {
      out.HTTPS_PROXY = out.https_proxy = envHttps
    }

    out.NO_PROXY = out.no_proxy = 'localhost,127.0.0.1'

    return out
  }

  try {
    const raw = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 5000 }
    ).toString()

    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(raw)

    if (!enabled) {return out}
    const m = raw.match(/ProxyServer\s+REG_SZ\s+(.+)/)

    if (!m) {return out}

    let httpProxy = ''
    let httpsProxy = ''
    let socksProxy = ''

    for (const part of m[1].trim().split(';')) {
      const [rawKey, rawValue] = part.includes('=')
        ? part.split('=', 2)
        : ['http', part]

      const value = (rawValue || '').trim()

      if (!value) {continue}

      const withScheme = (scheme: string) =>
        /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `${scheme}://${value}`

      if (rawKey.toLowerCase() === 'https') {
        httpsProxy = withScheme('http')
      } else if (rawKey.toLowerCase() === 'socks' || rawKey.toLowerCase() === 'socks5') {
        socksProxy = withScheme('socks5')
      } else {
        httpProxy = withScheme('http')
      }
    }

    if (httpProxy) {out.HTTP_PROXY = out.http_proxy = httpProxy}

    if (httpsProxy) {out.HTTPS_PROXY = out.https_proxy = httpsProxy}
    else if (httpProxy) {out.HTTPS_PROXY = out.https_proxy = httpProxy}

    if (socksProxy && !out.HTTPS_PROXY) {out.ALL_PROXY = out.all_proxy = socksProxy}

    if (out.HTTP_PROXY || out.HTTPS_PROXY || out.ALL_PROXY) {
      out.NO_PROXY = out.no_proxy = 'localhost,127.0.0.1'
    }
  } catch {
    /* no system proxy configured — leave env untouched */
  }

  return out
}

// Self-heal budget for the local hub. Measured 2026-10-28 in the live desktop log:
// `bezel product (8000) exited with code 1073807364`, and from then on every poll logged
// "product quota catalog unavailable (TypeError: fetch failed)" — the picker had no
// quota models until the whole app was restarted, because the exit handler only logged.
// A hub that dies mid-run is a child process, not a product state: bring it back, at
// most three times per ten minutes, and forget the budget once it answers healthz again.
const BEZEL_RESTART_WINDOW_MS = 10 * 60_000
const BEZEL_RESTART_MAX = 3
const BEZEL_RESTART_DELAY_MS = 5_000
const bezelRestartBudget: Record<string, { count: number; first: number }> = {}

function mayRestartBezel(appId: string): boolean {
  const now = Date.now()
  const slot = bezelRestartBudget[appId]

  if (!slot || now - slot.first > BEZEL_RESTART_WINDOW_MS) {
    bezelRestartBudget[appId] = { count: 1, first: now }

    return true
  }

  if (slot.count >= BEZEL_RESTART_MAX) {
    return false
  }

  slot.count += 1

  return true
}

async function startBezelGateway(
  appId: string,
  configPath: string,
  extraEnv: Record<string, string>,
  opts: { port: number; apiKey: string; timeoutMs?: number; hubDir?: string } = { port: 8019, apiKey: 'sk-local-antigravity', timeoutMs: 60000 }
): Promise<{ ok: boolean; baseUrl?: string; pid?: number | null; error?: string }> {
  if (!fs.existsSync(configPath)) {
    return { ok: false, error: `Local quota hub config not found at ${configPath}` }
  }

  // If a gateway for this app is already running, reuse it instead of spawning
  // a second process that would fail to bind the same port (e.g. a repeated
  // connect click). Only reuse when it actually answers healthz.
  const existing = getBezelChild(appId)

  if (existing !== null && !existing.killed) {
    const existingBase = `http://127.0.0.1:${opts.port}/v1`

    try {
      const probe = await probeLocalHttpDirect(`${existingBase.replace(/\/v1$/, '')}/healthz`, 3000, {
        Authorization: `Bearer ${opts.apiKey}`
      })

      if (probe) {
        return { ok: true, baseUrl: existingBase, pid: existing.pid ?? null }
      }
    } catch {
      // stale child — fall through and respawn below
    }
  }

  // The code directory and the config file are not the same thing once the hub
  // ships inside the app: the shipped `providers/hub` tree is read-only in a
  // Program Files layout and is replaced on every upgrade, while the config has
  // to survive both. `hubDir` is where `python -m providers.hub` must run; `configPath`
  // is whatever file the caller decided the user's settings live in.
  const bezelDir = opts.hubDir ?? hubRootFromConfigPath(configPath)
  // R-051: a gateway we cannot even import must fail *now*, with the reason, rather
  // than spawning an interpreter that dies on the first import and burns the whole
  // health-poll timeout. The reason string is what the deferred ledger shows.
  const { python, reason } = resolveBezelInterpreter(bezelDir)

  if (!python) {
    return { ok: false, error: reason || 'no usable Python interpreter for the local quota hub' }
  }

  // Prefer an explicitly-passed token (e.g. from the auth flow); fall back to a
  // previously persisted one so a restart can self-heal without re-login.
  const token = extraEnv.ANTIGRAVITY_REFRESH_TOKEN ?? loadBezelToken() ?? ''
  // magpie is the vendor layer behind the subscription legs: the gateway reads
  // its provider list and its model catalogue, so it has to be up before we ask
  // it anything — and the gateway must talk to the same copy we start.
  const magpie = await ensureMagpieSidecar(PLOBI_HOME)
  // Starting it once was the whole story until now: the cached `running` answer
  // meant a magpie that died an hour later was never replaced, and the gateway
  // kept pointing at a port with nothing behind it (`the local gateway is
  // unreachable`). The watchdog is what makes "the sidecar is up" a state we
  // keep, not a fact we assumed at boot.
  startMagpieWatchdog(PLOBI_HOME)
  const env = { ...magpieEnv(PLOBI_HOME, magpie.port), PLOBI_HOME, ...resolveSystemProxyEnv(), PLOBI_PROVIDER_CONFIG: configPath, BEZEL_CONFIG: configPath, PYTHONUNBUFFERED: '1', ...(token ? { ANTIGRAVITY_REFRESH_TOKEN: token } : {}), ...(magpie.binary ? { PLOBI_MAGPIE_BINARY: magpie.binary } : {}), ...extraEnv }
  const baseUrl = `http://127.0.0.1:${opts.port}/v1`

  let child: ReturnType<typeof spawn>

  try {
    child = spawn(
      python,
      ['-m', 'providers.hub', 'start', '--config', configPath, '--host', '127.0.0.1', '--port', String(opts.port)],
      hiddenWindowsChildOptions({ cwd: bezelDir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: false })
    )
  } catch (err) {
    return { ok: false, error: `failed to spawn the local quota hub: ${String(err)}` }
  }

  child.stdout?.on('data', (d: Buffer) => logBezel(d.toString()))
  child.stderr?.on('data', (d: Buffer) => logBezel(d.toString()))
  child.on('exit', (code: number | null) => {
    clearBezelChild(appId)
    logBezel(`bezel ${appId} (${opts.port}) exited with code ${code}`)

    // Only the product hub carries the picker's quota models; a per-app gateway is
    // started on demand by a click, and that click is its retry. Quitting means the
    // child was supposed to die.
    if (appId !== 'product' || isQuittingByUser || isQuittingForHandoff) {
      return
    }

    if (!mayRestartBezel(appId)) {
      logBezel(`bezel ${appId}: left down — ${BEZEL_RESTART_MAX} restarts inside 10 min already`)

      return
    }

    logBezel(`bezel ${appId}: restarting in ${BEZEL_RESTART_DELAY_MS / 1000}s`)

    setTimeout(() => {
      void startBezelGateway(appId, configPath, extraEnv, opts).then(result => {
        if (!result.ok) {
          logBezel(`bezel ${appId}: restart failed — ${result.error ?? 'unknown'}`)
        }
      })
    }, BEZEL_RESTART_DELAY_MS)
  })

  setBezelChild(appId, child)

  // Poll healthz until ready. Port-first: a raw TCP connect answers "is the
  // listener up at all" without riding any proxy; only when the port answers do
  // we ask /healthz over direct HTTP (each read keeps its own short abort so a
  // stalled tick never eats the whole window). The window itself is long (60s)
  // so a slow first import / cold interpreter start is not misreported.
  const deadline = Date.now() + (opts.timeoutMs ?? 60000)

  while (Date.now() < deadline) {
    if (await probeLocalPort(opts.port)) {
      const ok = await probeLocalHttpDirect(`${baseUrl.replace(/\/v1$/, '')}/healthz`, 3000, {
        Authorization: `Bearer ${opts.apiKey}`
      })

      if (ok) {
        // It answers again: this is a fresh run, not a crash loop.
        delete bezelRestartBudget[appId]

        return { ok: true, baseUrl, pid: child.pid ?? null }
      }
    }

    await new Promise(resolve => setTimeout(resolve, 750))
  }

  return { ok: false, error: 'gateway did not become healthy in time', baseUrl, pid: child.pid ?? null }
}

const BEZEL_PORT = 8019
// Per-app gateway ports / api keys. Antigravity keeps the legacy 8019; Workbuddy
// gets its own 8020 so the two routes never contend for a port / key.
const BEZEL_APP_PORTS: Record<string, number> = { antigravity: 8019, workbuddy: 8020, cursor: 8021 }

function bezelPortFor(appId: string): number {
  return BEZEL_APP_PORTS[appId] ?? BEZEL_PORT
}

function bezelApiKeyFor(appId: string): string {
  return `sk-local-${appId}`
}

/**
 * The gateway config path, with the user's home directory collapsed to `~`.
 *
 * Only used to explain an empty Desktop Quotas screen ("this is the file the hub
 * needs"), so it is a diagnostic, not a filesystem API: no home directory, no
 * user name, and nothing outside the bezel directory is ever revealed.
 */
function redactHomeInPath(target: string): string {
  const home = app.getPath('home')

  if (!home) {
    return target
  }

  return target.toLowerCase().startsWith(home.toLowerCase()) ? `~${target.slice(home.length)}` : target
}

ipcMain.handle('plobi-gateway:config-path', async () => {
  try {
    const hubDir = resolveBezelDir()

    if (!hubDir) {
      return { configPath: null, hubFound: false }
    }

    return { configPath: redactHomeInPath(productBezelConfigPath(hubDir)), hubFound: true }
  } catch (error) {
    rememberLog(`[sidecar] plobi-gateway:config-path failed: ${(error as Error).message}`)

    return { configPath: null, hubFound: false }
  }
})

ipcMain.handle('plobi-gateway:status', async (_event, appId: string = 'antigravity') => {
  const child = getBezelChild(appId)
  const running = child !== null && !child.killed
  const port = bezelPortFor(appId)

  return {
    running,
    pid: running ? child.pid : null,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    port
  }
})

ipcMain.handle('plobi-gateway:start', async (_event, appId: string = 'antigravity') => {
  const port = bezelPortFor(appId)
  const apiKey = bezelApiKeyFor(appId)
  const existing = getBezelChild(appId)

  if (existing !== null && !existing.killed) {
    return { ok: true, running: true, baseUrl: `http://127.0.0.1:${port}/v1` }
  }

  const bezelDir = resolveBezelDir()

  if (!bezelDir) {
    return { ok: false, error: 'The local quota gateway is missing from this build' }
  }

  const configPath = resolveBezelConfig(bezelDir, appId)

  if (!fs.existsSync(configPath)) {
    return { ok: false, error: `Local quota hub config not found at ${configPath}` }
  }

  // Reuse a previously persisted composite token so Start after a restart works
  // without the user re-running `bezel auth`.
  const token = loadBezelToken()

  const gw = await startBezelGateway(
    appId,
    configPath,
    { ...(token ? { ANTIGRAVITY_REFRESH_TOKEN: token } : {}) },
    { port, apiKey, timeoutMs: 60000 }
  )

  if (!gw.ok) {
    return { ok: false, error: gw.error || 'local quota hub failed to start' }
  }

  return { ok: true, running: true, baseUrl: gw.baseUrl, pid: gw.pid ?? null }
})

ipcMain.handle('plobi-gateway:stop', async (_event, appId?: string) => {
  const ids = appId ? [appId] : [...bezelChildren.keys()]

  for (const id of ids) {
    const child = getBezelChild(id)

    if (child) {
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }

      clearBezelChild(id)
    }
  }

  return { ok: true, running: false }
})

/**
 * Open a sign-in link in the user's browser, at most once per link.
 *
 * Deduplicated on purpose: the settings view re-reads this catalog on a timer, and a
 * browser that opens a fresh tab on every poll is worse than one that never opens.
 */
const openedAuthUrls = new Set<string>()

function openAuthUrlOnce(key: string, url: string): void {
  if (!url || openedAuthUrls.has(key)) {
    return
  }

  openedAuthUrls.add(key)
  openExternalUrl(url)
}

/**
 * The sign-in catalog: every leg a click can connect, with the hub's live verdict.
 *
 * This is what replaces the shell's two hardcoded name lists
 * (`DESKTOP_QUOTA_APPS` / `QUOTA_APP_PEERS` in providers-settings). Those had to be
 * edited whenever a leg was added, and — measured 2026-10-26 — they were how one
 * software ended up with two rows in the picker after the hub renamed a channel.
 * The hub knows which legs exist; the renderer asks it.
 */
async function fetchAuthCatalog(): Promise<
  Array<{
    id: string
    name: string
    kind: 'none' | 'local_session' | 'cli_login' | 'oauth'
    live: boolean
    /** Has the user signed in? `live` can still be false when the egress node is down. */
    signed_in: boolean
    installed: boolean
    reason: string
    login_reason: string
    aggregate: boolean
    // ── First-run guidance (2026-11-07) ──────────────────────────────────────
    // The hub answers for EVERY adapted app, installed or not, so the card can
    // offer a `+` that actually leads somewhere. `state` is the one field the
    // control shape reads; `reason_code` is a code the renderer translates.
    state: 'ready' | 'signed_out' | 'not_installed' | 'not_enabled' | 'unavailable'
    reason_code: string
    app_kind: 'api' | 'cli' | 'desktop-app'
    login_method: string
    download: null | string
    install_kind: null | string
    install_command: null | string
    intro_key: string
    login?: { state?: string; detail?: string; url?: string } | null
  }>
> {
  const base = PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')

  try {
    const res = await fetch(`${base}/plobi/auth`, {
      headers: { Authorization: `Bearer ${productQuotaApiKey()}` },
      signal: AbortSignal.timeout(8000)
    })

    if (!res.ok) {
      rememberLog(`[auth] catalog read failed: HTTP ${res.status}`)

      return []
    }

    const data = (await res.json()) as { data?: Array<Record<string, unknown>> }

    const rows = (data.data ?? []).map(row => ({
      id: String(row.id ?? ''),
      name: String(row.name ?? row.id ?? ''),
      kind: (String(row.kind ?? 'none') as 'none' | 'local_session' | 'cli_login' | 'oauth'),
      live: Boolean(row.live),
      signed_in: row.signed_in === undefined ? Boolean(row.live) : Boolean(row.signed_in),
      installed: row.installed === undefined ? Boolean(row.live) : Boolean(row.installed),
      reason: String(row.reason ?? ''),
      login_reason: String(row.login_reason ?? ''),
      aggregate: Boolean(row.aggregate),
      // A hub from before this field existed answers nothing here; falling back to
      // the credential verdict keeps an old hub readable instead of throwing.
      state: (row.state
        ? String(row.state)
        : row.live
          ? 'ready'
          : row.installed === false
            ? 'not_installed'
            : 'signed_out') as 'ready' | 'signed_out' | 'not_installed' | 'not_enabled' | 'unavailable',
      reason_code: String(row.reason_code ?? (row.live ? 'ok' : 'credential_missing')),
      app_kind: (String(row.app_kind ?? 'app') as 'api' | 'cli' | 'desktop-app'),
      login_method: String(row.login_method ?? 'unknown'),
      download: (row.download ?? null) as null | string,
      install_kind: (row.install_kind ?? null) as null | string,
      install_command: (row.install_command ?? null) as null | string,
      intro_key: String(row.intro_key ?? row.id ?? ''),
      login: (row.login ?? null) as { state?: string; detail?: string; url?: string } | null
    }))

    // A sign-in link the hub found *after* the click still has to reach the browser. The
    // hub is a detached child process: its own `webbrowser` may resolve nothing, and this
    // process is the one that owns the desktop's browser.
    for (const row of rows) {
      if (row.login?.state === 'pending' && row.login.url) {
        openAuthUrlOnce(`${row.id}|${row.login.url}`, row.login.url)
      }
    }

    return rows
  } catch (error) {
    // An unreachable hub is not "you have no legs": the renderer keeps its last
    // catalog on screen rather than blanking the screen the user was reading.
    rememberLog(`[auth] catalog read failed: ${(error as Error).message}`)

    return []
  }
}

/**
 * Install one CLI leg through the hub.
 *
 * The renderer never carries a command: it names a leg, and the hub looks up the
 * install command in its own `ADAPTED_APPS` manifest. That is the whole reason this
 * hop exists — a renderer-supplied command string would be a remote shell.
 * Desktop apps are deliberately not handled here (their installers cannot be driven
 * headlessly); the card offers the official download page instead.
 */
async function installViaHub(appId: string): Promise<{
  code?: string
  detail?: string
  download?: null | string
  exitCode?: number | null
  installed?: boolean
  ok: boolean
  tail?: string
}> {
  const base = PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')

  try {
    const res = await fetch(`${base}/plobi/install/${encodeURIComponent(appId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${productQuotaApiKey()}` },
      signal: AbortSignal.timeout(11 * 60 * 1000)
    })

    if (!res.ok) {
      return { ok: false, code: `HTTP_${res.status}`, detail: `本地额度服务拒绝了这次安装请求（HTTP ${res.status}）` }
    }

    const body = (await res.json()) as {
      code?: string
      detail?: string
      download?: null | string
      exit_code?: number | null
      installed?: boolean
      ok?: boolean
      tail?: string
    }

    return {
      ok: Boolean(body.ok),
      installed: Boolean(body.installed),
      code: body.code,
      detail: body.detail,
      download: body.download ?? null,
      tail: body.tail,
      exitCode: body.exit_code ?? null
    }
  } catch (error) {
    return { ok: false, code: 'HUB_UNREACHABLE', detail: (error as Error).message }
  }
}

ipcMain.handle('plobi-gateway:install', async (_event, appId: string) => installViaHub(appId))

// `method` is the lane the user picked on the card (their plugin's own label: a
// browser flow, a key prompt, …). Omitted ⇒ the hub's default lane, which is what
// every caller did before 22 vendors' lane lists reached the screen.
ipcMain.handle('plobi-gateway:auth', async (_event, appId: string, method?: string) => {
  const bezelDir = resolveBezelDir()

  if (appId === 'workbuddy') {
    // WorkBuddy is magpie's provider now (2026-11-09 全量迁移): the hub runs
    // `magpie plugin login workbuddy`, magpie opens the browser, and the
    // provider's models show up in the catalogue afterwards. Asking the hub
    // "do you already serve a WorkBuddy channel?" first was a dead end — the
    // channel is what the sign-in *creates*, so demanding it up front made
    // this button fail for every provider that was not signed in yet.
    return authViaHub(appId, method)
  }

  if (appId === 'cursor') {
    if (!bezelDir) {
      return { ok: false, error: 'The local quota gateway is missing from this build' }
    }

    return authCursor(bezelDir)
  }

  // Antigravity used to have a branch of its own here: it started a *second* gateway
  // (`config.antigravity-desktop.yaml`, its own port) and drove `bezel auth
  // antigravity` from the shell. The card list and the model picker read the product
  // hub on :8000, which never learned that a login had just happened — measured
  // 2026-10-28: he finished Google sign-in twice and the card stayed a `+`. The hub owns
  // that leg (`GET /plobi/auth` answers kind=oauth), so it now takes the generic path.
  // Anything else asks the hub how it signs in, instead of the shell carrying a list
  // of product names. The hub owns the answer (`GET /plobi/auth`: local_session /
  // cli_login / oauth / none), runs the CLI's own login command, and hands the URL it
  // printed to the browser — the user never types a command (his ruling 2026-10-26).
  // A leg whose login we have not wired says so in its own words; it must not read as
  // a credential failure, because it is not one.
  return authViaHub(appId, method)
})

/**
 * Sign in to a hub-owned leg by having the hub run its own login flow.
 *
 * Deliberately thin: the hub decides *how* (a CLI's login argv, or Antigravity's
 * PKCE), opens the browser itself, and reports the outcome under
 * `GET /plobi/auth/{id}` while the desktop polls. This function owns only two
 * things — handing the key over and telling the caller what the hub said — so a new
 * leg never means editing this file again.
 */
async function authViaHub(
  appId: string,
  method?: string
): Promise<{ ok: boolean; code?: string; error?: string; url?: string }> {
  const base = PRODUCT_QUOTA_BASE.replace(/\/v1$/, '')

  try {
    const res = await fetch(`${base}/plobi/auth/${encodeURIComponent(appId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${productQuotaApiKey()}`,
        'Content-Type': 'application/json'
      },
      // The lane by its own name. The hub matches it against what the plugin
      // reported; an unknown name falls back to its default instead of reaching
      // a CLI as garbage.
      body: JSON.stringify({ method: method ?? null }),
      signal: AbortSignal.timeout(15000)
    })

    if (!res.ok) {
      return { ok: false, code: `HTTP_${res.status}`, error: `本地额度服务拒绝了这次登录请求（HTTP ${res.status}）` }
    }

    const session = (await res.json()) as { detail?: string; kind?: string; state?: string; url?: string }

    if (session.kind === 'none') {
      return { ok: false, code: 'NOT_WIRED', error: session.detail || '这一条腿还没接上点一下就能登录的路' }
    }

    // The hub now waits a moment for the link before answering, so a leg whose CLI prints
    // a sign-in URL has it here. Opening it is this process's job, not the hub's.
    if (session.url) {
      openAuthUrlOnce(`${appId}|${session.url}`, session.url)
    }

    // `pending` is the normal answer for a CLI login: the browser is opening and the
    // CLI is waiting for the user. The card turns green when the hub's catalog reports
    // the leg live again, so do not report that as a failure here.
    return { ok: true, code: session.state, url: session.url, error: session.detail }
  } catch (error) {
    return { ok: false, code: 'HUB_UNREACHABLE', error: `连不上本地额度服务：${(error as Error).message}` }
  }
}

ipcMain.handle('plobi-auth:catalog', async () => fetchAuthCatalog())

// Antigravity: Google OAuth (browser login) → persist composite refresh token →
// start the token-based gateway on 8019.
async function authAntigravity(bezelDir: string): Promise<{
  ok: boolean
  baseUrl?: string
  models?: string[]
  code?: string
  error?: string
}> {
  const configPath = path.join(bezelDir, 'providers', 'hub', 'config.antigravity-desktop.yaml')

  if (!fs.existsSync(configPath)) {
    return { ok: false, error: `Local quota hub config not found at ${configPath}` }
  }

  const { python, reason } = resolveBezelInterpreter(bezelDir)

  if (!python) {
    return { ok: false, code: 'NO_INTERPRETER', error: reason || 'no usable Python interpreter for the local quota hub' }
  }


  // Reuse a legacy token only if the user already had one. New OAuth runs no
  // longer print the token: `bezel auth` stores it under PLOBI_HOME and the
  // provider discovers it on startup. That keeps the secret out of stdout/logs
  // and out of this process's own token file.
  const legacyToken = loadBezelToken()

  if (hasStoredAntigravityAccount()) {
    const probe = await runBezelProbe(python, bezelDir)

    if (!probe.ok) {
      return {
        ok: false,
        code: 'NETWORK_UNREACHABLE',
        error: probe.advice || 'Google 端点不可达。请检查代理设置后重试。'
      }
    }
  }

  if (!hasStoredAntigravityAccount()) {
    logBezel('auth: no stored Antigravity account — opening Google sign-in')

    try {
      const ok = await runBezelAuthAntigravity(python, bezelDir)

      if (!ok) {
        return { ok: false, code: 'AUTH_FAILED', error: 'Antigravity OAuth authentication failed or was cancelled.' }
      }

      logBezel('auth: OAuth account stored; gateway will discover it from PLOBI_HOME')
    } catch (err: any) {
      logBezel(`auth: bezel auth antigravity error: ${err?.message ?? err}`)

      return {
        ok: false,
        code: 'AUTH_ERROR',
        error: `Antigravity authentication error: ${err?.message ?? String(err)}`
      }
    }
  } else {
    logBezel('auth: stored Antigravity account found')
  }

  const extraEnv: Record<string, string> = { BEZEL_KEY: 'sk-local-antigravity' }

  if (legacyToken) {
    extraEnv.ANTIGRAVITY_REFRESH_TOKEN = legacyToken
  }

  return finishGatewayAuth('antigravity', configPath, extraEnv)
}

// Cursor: no OAuth — it rides on the user's already-logged-in Cursor session
// (token + machine ids read from %APPDATA%\Cursor\User\globalStorage). Detect
// the local Cursor data, then start the gateway on 8021.
async function authCursor(bezelDir: string): Promise<{
  ok: boolean
  baseUrl?: string
  models?: string[]
  code?: string
  installHint?: string
  error?: string
}> {
  const configPath = path.join(bezelDir, 'providers', 'hub', 'config.cursor-desktop.yaml')

  if (!fs.existsSync(configPath)) {
    return { ok: false, error: `Local quota hub config not found at ${configPath}` }
  }

  const found = detectLocalCursor()
  logBezel(`auth: cursor local detection -> ${found ? 'found' : 'none'}`)

  if (!found) {
    return {
      ok: false,
      code: 'CURSOR_NOT_FOUND',
      installHint: '未检测到本地 Cursor：请确认 Cursor 桌面端已安装并至少成功登录过一次。',
      error: 'No local Cursor detected (state.vscdb not found in the Cursor user data dir).'
    }
  }

  return finishGatewayAuth('cursor', configPath, { BEZEL_KEY: 'sk-local-cursor' })
}

// Whether a local Cursor installation has a session we can read.
function detectLocalCursor(): boolean {
  try {
    const base = path.join(
      app.getPath('appData'),
      'Cursor',
      'User',
      'globalStorage',
      'state.vscdb'
    )

    return fs.existsSync(base)
  } catch {
    return false
  }
}

// Shared tail for both providers: start the per-app gateway and return its live
// model catalog (fetched from /v1/models, filtered by provider).
async function finishGatewayAuth(
  appId: string,
  configPath: string,
  extraEnv: Record<string, string>
): Promise<{ ok: boolean; baseUrl?: string; models?: string[]; error?: string }> {
  const port = bezelPortFor(appId)
  const apiKey = bezelApiKeyFor(appId)

  logBezel(`auth: starting ${appId} gateway (${configPath})`)

  const gw = await startBezelGateway(appId, configPath, extraEnv, { port, apiKey, timeoutMs: 60000 })

  if (!gw.ok) {
    return { ok: false, error: gw.error || 'local quota hub failed to start' }
  }

  const models = await fetchGatewayModels(gw.baseUrl ?? `http://127.0.0.1:${port}/v1`, apiKey, appId)

  return { ok: true, baseUrl: gw.baseUrl, models: models ?? [] }
}

// Fetch the live model catalog for one app from its bezel gateway's /v1/models.
async function fetchGatewayModels(baseUrl: string, apiKey: string, appId: string): Promise<string[] | null> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/v1$/, '')}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000)
    })

    if (!res.ok) {
      return null
    }

    const data = (await res.json()) as { data?: Array<{ id?: string; provider?: string }> }

    const ids = (data.data ?? [])
      .filter((m) => m?.provider === appId && typeof m.id === 'string')
      .map((m) => m.id!.replace(new RegExp(`^${appId}/`), ''))
      .filter(Boolean)

    return ids.length ? ids : null
  } catch {
    return null
  }
}

function runBezelProbe(
  python: string,
  bezelDir: string
): Promise<{ ok: boolean; advice?: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      python,
      ['-m', 'providers.hub', 'probe', '--json'],
      hiddenWindowsChildOptions({
        cwd: bezelDir,
        env: { ...process.env, PLOBI_HOME, ...resolveSystemProxyEnv(), PYTHONUNBUFFERED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false
      })
    )

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString()
    })
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString()
    })

    const timeout = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      reject(new Error('网络探针超时'))
    }, 20_000)

    child.on('exit', (code: number | null) => {
      clearTimeout(timeout)

      try {
        const parsed = JSON.parse(stdout.trim())
        resolve({ ok: Boolean(parsed.ok), advice: String(parsed.advice || '') })
      } catch {
        reject(new Error(stderr.trim() || `network probe exited with code ${code}`))
      }
    })
  })
}

function antigravityAccountsPath(): string {
  return path.join(PLOBI_HOME, 'plobi', 'antigravity_accounts.json')
}

function hasStoredAntigravityAccount(): boolean {
  try {
    const raw = fs.readFileSync(antigravityAccountsPath(), 'utf8')
    const data = JSON.parse(raw) as { accounts?: Array<{ refresh_token?: string }> }

    return Boolean(data.accounts?.some(a => Boolean(a?.refresh_token)))
  } catch {
    return false
  }
}

// Run `bezel auth antigravity` and wait for it to store the account. The token
// is never parsed from stdout: it lives in PLOBI_HOME/plobi/antigravity_accounts.json
// with owner-only permissions, and the provider discovers it from there.
function runBezelAuthAntigravity(python: string, bezelDir: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      python,
      ['-m', 'providers.hub', 'auth', 'antigravity'],
      hiddenWindowsChildOptions({ cwd: bezelDir, env: { ...process.env, PLOBI_HOME, ...resolveSystemProxyEnv(), PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: false })
    )

    let stdout = ''
    let stderr = ''

    child.stdout?.on('data', (d: Buffer) => {
      const chunk = d.toString()
      stdout += chunk
      logBezel(`[bezel-auth] ${chunk.trimEnd()}`)
    })

    child.stderr?.on('data', (d: Buffer) => {
      const chunk = d.toString()
      stderr += chunk
      logBezel(`[bezel-auth:err] ${chunk.trimEnd()}`)
    })

    // Timeout after 5 minutes (user may need time to complete Google sign-in)
    const timeout = setTimeout(() => {
      logBezel('auth: bezel auth antigravity timed out after 5 minutes')

      try { child.kill() } catch { /* ignore */ }
      reject(new Error('Authentication timed out — please try again.'))
    }, 300_000)

    child.on('exit', (code: number | null) => {
      clearTimeout(timeout)

      if (code !== 0) {
        reject(new Error(stderr.trim() || `local quota hub auth exited with code ${code}`))

        return
      }

      // The token is deliberately not printed. The child writes it to the
      // owner-only account file; success means that file now names an account.
      if (!hasStoredAntigravityAccount()) {
        reject(new Error('OAuth finished but no Antigravity account was stored.'))

        return
      }

      resolve(true)
    })
  })
}

ipcMain.handle('plobi:connection-config:get', async (_event, profile) =>
  sanitizeDesktopConnectionConfig(readDesktopConnectionConfig(), profile)
)
ipcMain.handle('plobi:connection-config:test', async (_event, payload) => testDesktopConnectionConfig(payload))
ipcMain.handle('plobi:connection-config:probe', async (_event, rawUrl) => probeRemoteAuthMode(rawUrl))
ipcMain.handle('plobi:connection-config:oauth-login', async (_event, rawUrl) => {
  // Open the gateway's OAuth login window and wait for the session cookie to
  // land in the OAuth partition. The caller (settings UI) typically saves the
  // remote config with authMode='oauth' first, then calls this. We normalize
  // the URL defensively so a login can be driven from a raw URL too.
  const baseUrl = normalizeRemoteBaseUrl(rawUrl)
  await openOauthLoginWindow(baseUrl)

  return { ok: true, baseUrl, connected: await hasOauthSessionCookie(baseUrl) }
})
ipcMain.handle('plobi:connection-config:oauth-logout', async (_event, rawUrl) => {
  const baseUrl = rawUrl ? normalizeRemoteBaseUrl(rawUrl) : ''
  await clearOauthSession(baseUrl || undefined)

  // Report against the SAME liveness notion the Settings indicator uses
  // (AT-or-RT) so a logout that left any session cookie behind is reflected
  // as still-connected rather than silently signed-out.
  return { ok: true, connected: baseUrl ? await hasLiveOauthSession(baseUrl) : false }
})

// --- Plobi Cloud (cloud-auto-discovery Phase 3) ---
// One portal login in the OAuth partition powers both discovery and the silent
// per-agent cascade. See the discovery/cascade helpers above.
ipcMain.handle('plobi:cloud:status', async () => ({
  portalBaseUrl: resolvePortalBaseUrl(),
  signedIn: await hasLivePortalSession()
}))
ipcMain.handle('plobi:cloud:login', async () => {
  await openPortalLoginWindow()

  return { ok: true, signedIn: await hasLivePortalSession() }
})
ipcMain.handle('plobi:cloud:logout', async () => {
  await clearOauthSession(resolvePortalBaseUrl())

  return { ok: true, signedIn: await hasLivePortalSession() }
})
ipcMain.handle('plobi:cloud:discover', async (_event, org) => {
  // Returns { agents } or { needsOrgSelection: true, orgs }. `org` (optional)
  // scopes discovery to a chosen org for multi-org users.
  return discoverCloudAgents(typeof org === 'string' && org ? org : undefined)
})
ipcMain.handle('plobi:cloud:agent-sign-in', async (_event, dashboardUrl) => {
  // Silent per-agent sign-in via the shared portal session. Returns the agent's
  // gateway baseUrl + whether its session cookie landed; the renderer then
  // saves a cloud-mode connection pointed at this dashboardUrl.
  return cloudAgentSilentSignIn(dashboardUrl)
})
ipcMain.handle('plobi:connection-config:save', async (_event, payload) => {
  const config = coerceDesktopConnectionConfig(payload)
  writeDesktopConnectionConfig(config)

  return sanitizeDesktopConnectionConfig(config, payload?.profile)
})
ipcMain.handle('plobi:connection-config:apply', async (_event, payload) => {
  const config = coerceDesktopConnectionConfig(payload)
  writeDesktopConnectionConfig(config)

  const key = connectionScopeKey(payload?.profile)

  if (key && key !== primaryProfileKey()) {
    // Editing a NON-primary profile's connection: don't disturb the window's
    // primary backend. Drop the profile's pooled backend so the next switch
    // re-resolves against the new remote/local target.
    stopPoolBackend(key)
  } else {
    // Global / primary connection: soft re-home. Tear down the window backend
    // without resetting boot UI or reloading — the shell stays, the renderer
    // wipes session lists (skeletons) and re-dials on plobi:connection:applied.
    await teardownPrimaryBackendAndWait({ soft: true })
    sendConnectionApplied()
  }

  return sanitizeDesktopConnectionConfig(config, payload?.profile)
})

ipcMain.handle('plobi:profile:get', async () => ({ profile: readActiveDesktopProfile() }))
ipcMain.handle('plobi:profile:set', async (_event, name) => {
  const next = writeActiveDesktopProfile(name)

  // WP-AGENT-SINGLE-GATEWAY §3.6：**切换 Agent 不再换家、不再重启后端**。
  // 旧行为是 soft-rehome——杀掉主后端再以新 PLOBI_HOME 起一个，因为后端进程
  // 的身份就是它的家。单后端后身份是请求级的（REST 走 `X-Plobi-Agent` 头、
  // WS 走 RPC 的 session.create params），换 Agent 只是换一个请求参数，
  // 进程不用动、窗口不用 reload——顺带把「切一下分身就整窗闪一下」也去掉了。
  // `active-profile.json` 现在纯粹是 renderer 侧的 UI 状态（跨重启记住选中）。
  return { profile: next }
})

// 导入本机配置后重启侧车：magpie 只在启动时读插件与登录信息，不重启的话
// 用户走完引导面对的仍是一个没有 provider 的网关，看起来就像导入失败了。
ipcMain.handle('plobi:magpie:restart', async () => {
  try {
    const sidecar = await restartMagpieSidecar(PLOBI_HOME)

    return { started: sidecar.started, port: sidecar.port, reason: sidecar.reason ?? null }
  } catch (err) {
    return { started: false, port: null, reason: String(err) }
  }
})

// magpie 的适配器层（各家 provider 的额度形状）随它自己的版本走，上游一天几版，
// Plobi 不可能跟着一天发一个安装包。所以侧车允许跑一个「我们下载并校验过」的版本，
// 落在 <PLOBI_HOME>/magpie-runtime/bin/<version>/（不放在 <PLOBI_HOME>/magpie 里：
// 那是 magpie 自己的 XDG 配置目录，备份会连可执行一起卷走），包内那份退居兜底
// （起不来就自动退回去，见 magpie-sidecar 的 fallBackFromUpdate）。包内副本带
// version.json，版本更高的包内副本会压住指针，客户端升版不会被旧下载顶住。
//
// 这里只提供入口，不自动下载：一次 74MB，静默替用户拉流量不合适，何时更新交给界面。
ipcMain.handle('plobi:magpie:update:check', async () => {
  try {
    // 「当前」不是指针里那个：包内副本更新过之后，指针会被 resolveUpdatedBuild
    // 压回去（rule 6），界面得显示实际在跑的那个版本，否则升级客户端后按钮还
    // 提示「可更新到更旧的包内版」。包内没写 version.json 的老构建退回读指针。
    const floor = packagedFloorVersion()
    const running = resolveUpdatedBuild(PLOBI_HOME)?.version ?? floor ?? readCurrent(PLOBI_HOME)?.version ?? null
    const latest = await fetchLatestRelease()
    // 同版本不算更新；比在跑的还旧更不算（rule 7：同一通道被换成旧包时，
    // 不能让它冒充更新把用户降级）。
    const updateAvailable = Boolean(latest && (running ? compareMagpieVersion(latest.version, running) > 0 : true))
    const stale = Boolean(latest && floor && compareMagpieVersion(latest.version, floor) < 0)

    return {
      ok: Boolean(latest),
      running,
      latest: latest?.version ?? null,
      bytes: latest?.size ?? 0,
      updateAvailable,
      reason: !latest
        ? '上游没有可用的发布（网络不通，或该平台的产物没带上校验和）'
        : stale
          ? `上游发布 ${latest.version} 比包内 ${floor} 还旧，已忽略`
          : null
    }
  } catch (err) {
    return { ok: false, running: null, latest: null, bytes: 0, updateAvailable: false, reason: String(err) }
  }
})

// 同一时刻只允许一个下载任务：按钮点两下不该变成两个 74MB 的并发下载。
let magpieUpdateInFlight: Promise<{ ok: boolean; version: string | null; started: boolean; port: number | null; reason: string | null }> | null = null

/**
 * 把进度推给界面，而不是等 apply 这个 IPC 自己返回。
 *
 * 96MB 在后台拉、界面只有一句「正在更新…」时，用户无法分辨是在走还是卡死；
 * 2026-11-20 那次更新失败，界面上就是这个样子。
 */
function sendMagpieUpdateProgress(progress: {
  phase: 'applying' | 'download' | 'failed' | 'probe' | 'restart' | 'verify'
  percent: null | number
  message: null | string
}) {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      win.webContents.send('plobi:magpie:update:progress', progress)
    } catch {
      // a window that is closing is not a reason to lose the update
    }
  }
}

/** 下载期间按 `.part` 的真实大小报进度：curl 不给回调，磁盘会。 */
function watchMagpieDownload(version: string, total: number): () => void {
  if (total <= 0) {return () => {}
}

  const part = magpiePartPath(PLOBI_HOME, version)
  let last = -1

  const timer = setInterval(() => {
    let percent: number

    try {
      percent = Math.min(99, Math.round((fs.statSync(part).size / total) * 100))
    } catch {
      return // not created yet, or already renamed into place
    }

    if (percent === last) {return}
    last = percent
    sendMagpieUpdateProgress({ phase: 'download', percent, message: null })
  }, 600)

  return () => clearInterval(timer)
}

/**
 * curl / sha256 / rename 的原文不是给用户看的。
 *
 * 之前失败时界面显示的是 `curl exited 28: ...`，用户唯一能做的就是再点一次。
 * 这里只翻译已经认识的几种，其余保留原文并指向日志——编一句听起来合理的
 * 假原因比原文更糟。
 */
function describeMagpieUpdateFailure(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)

  if (/sha256 mismatch/i.test(text)) {return '下载的字节与上游 SHA256SUMS 不一致，这次下载已丢弃'
}

  if (/curl exited 6|Could not resolve host/i.test(text)) {return '连不上上游发布地址（DNS 解析失败），请检查网络或代理'
}

  if (/curl exited 7|Failed to connect/i.test(text)) {return '连不上上游发布地址，请检查网络或代理'
}

  if (/curl exited 28|timed out|timeout/i.test(text)) {return '下载超时：网络太慢，或代理没有放行大文件'
}

  if (/curl exited 35/i.test(text)) {return '与上游的 TLS 握手失败，通常是代理拦截'
}

  if (/no digest|SHA256SUMS/i.test(text)) {return '上游这一版没提供校验和，为了不装来路不明的二进制已放弃'
}

  if (/EPERM|EBUSY|rename|being used/i.test(text)) {return '二进制被占用，换不上去（侧车可能没退干净，重启应用后再试）'
}

  return text.length > 200 ? `${text.slice(0, 200)}…（详见 logs/desktop.log）` : text
}

ipcMain.handle('plobi:magpie:update:apply', async () => {
  if (magpieUpdateInFlight) {
    return magpieUpdateInFlight
  }

  magpieUpdateInFlight = (async () => {
    let stopWatching = () => {}

    try {
      sendMagpieUpdateProgress({ phase: 'applying', percent: null, message: null })

      const latest = await fetchLatestRelease()

      if (!latest) {
        sendMagpieUpdateProgress({ phase: 'failed', percent: null, message: '上游没有可用的发布' })

        return { ok: false, version: null, started: false, port: null, reason: '上游没有可用的发布' }
      }

      // rule 7：装之前先跟「实际在跑的版本」比一次。同版本重装是白拉 74MB，
      // 更旧的版本是降级。installBuild 里还有一道 floor 闸，这里给的是人话原因。
      const floor = packagedFloorVersion()
      const running = resolveUpdatedBuild(PLOBI_HOME)?.version ?? floor ?? null

      if (running && compareMagpieVersion(latest.version, running) <= 0) {
        return {
          ok: true,
          version: running,
          started: false,
          port: null,
          reason: `当前已经是 ${running}，上游 ${latest.version} 不比它新，没有下载`
        }
      }

      // 从这一刻起进度按磁盘说话：part 文件长到 total，就是下载走完了。
      sendMagpieUpdateProgress({ phase: 'download', percent: 0, message: null })
      stopWatching = watchMagpieDownload(latest.version, latest.size)

      // 校验不过会在这里抛出去，指针保持不动，旧版本继续跑。
      await installBuild(PLOBI_HOME, latest, process.platform, { floor })
      stopWatching()
      sendMagpieUpdateProgress({ phase: 'verify', percent: 100, message: null })

      // 换完二进制必须重启侧车：它只在启动时加载 plugins/登录态，也不存在热替换这回事。
      // 新版本起不来的话 ensureMagpieSidecar 会标坏它并回退（先是上一个可用下载版，
      // 没有才退回包内），所以这里拿到的 started 就是最终结论。
      sendMagpieUpdateProgress({ phase: 'restart', percent: null, message: null })
      const sidecar = await restartMagpieSidecar(PLOBI_HOME)

      // 报「实际在跑的那一版」，不是「刚写进指针的那一版」：指针说的是意图，
      // /api/hello 说的是事实，2026-11-20 那次静默失败正是两者不一致。
      const version = sidecar.version ?? resolveUpdatedBuild(PLOBI_HOME)?.version ?? null

      if (sidecar.started) {
        sendMagpieUpdateProgress({ phase: 'probe', percent: 100, message: null })
        rememberLog(`[magpie] serving ${version ?? 'version unknown'} on port ${sidecar.port ?? '?'}`)
      } else {
        sendMagpieUpdateProgress({ phase: 'failed', percent: null, message: sidecar.reason ?? '新版本没有应答' })
      }

      return {
        ok: sidecar.started,
        version,
        started: sidecar.started,
        port: sidecar.port,
        reason: sidecar.reason ?? (sidecar.started ? null : '新版本已下载，但没能起起来，已退回上一版')
      }
    } catch (err) {
      // The reason used to die here: it went back to the renderer once and nowhere
      // else, which is why a failed 74 MB self-update on 2026-11-11 left two `.part`
      // files and zero log lines. Desktop.log is where red rows point people.
      const reason = describeMagpieUpdateFailure(err)
      rememberLog(`[magpie] update failed: ${err instanceof Error ? err.message : String(err)}`)
      sendMagpieUpdateProgress({ phase: 'failed', percent: null, message: reason })

      return { ok: false, version: null, started: false, port: null, reason }
    } finally {
      stopWatching()
      magpieUpdateInFlight = null
    }
  })()

  return magpieUpdateInFlight
})

ipcMain.on('plobi:previewShortcutActive', (_event, active) => {
  previewShortcutActive = Boolean(active)
})

ipcMain.handle('plobi:requestMicrophoneAccess', async () => {
  if (!IS_MAC || typeof systemPreferences.askForMediaAccess !== 'function') {
    return true
  }

  return systemPreferences.askForMediaAccess('microphone')
})

// Re-route remote-profile session requests to the owning remote backend. Returns
// `undefined` when not interceptable (caller takes the normal local path), else
// the response. Reads tag the owner agent as ?agent=<name>（老调用方仍带
// ?profile=，两者同值）; mutations carry it in request.profile. Either way, a
// remote agent's session lives only on its remote host, so the request must go
// there (where it serves its own state.db).
//   GET    /api/agents/sessions          → splice each remote agent's rows in
//   GET    /api/sessions/{id}[/messages] → read from remote
//   DELETE /api/sessions/{id}            → delete on remote
//   PATCH  /api/sessions/{id}            → rename/archive on remote
async function interceptSessionRequestForRemote(request) {
  if (typeof request?.path !== 'string') {
    return undefined
  }

  const method = (request.method || 'GET').toUpperCase()

  let parsed

  try {
    parsed = new URL(request.path, 'http://x')
  } catch {
    return undefined
  }

  const { pathname, searchParams } = parsed

  // 2026-11-05（profile 连根拔 · 2b-2）：会话列表只认 /api/agents/sessions。
  // 老 profile 版路径已从产品面撤除，本拦截不再为它保留分支（后端旧路由留到 2c 一并删）。
  // 圈定键仍 agent 优先、profile 仅作读旧参数兜底。
  const isSessionsListPath = pathname === '/api/agents/sessions'

  if (method === 'GET' && isSessionsListPath) {
    const remoteProfiles = configuredRemoteProfileNames()

    if (remoteProfiles.length === 0) {
      return undefined // no remote profiles → local fast path
    }

    const requested = (searchParams.get('agent') || searchParams.get('profile') || 'all').trim() || 'all'

    if (requested !== 'all') {
      return profileHasRemoteOverride(requested) ? remoteSessionList(requested, searchParams) : undefined
    }

    return mergeRemoteProfileSessions(searchParams, remoteProfiles)
  }

  // Per-session read/mutation. Owner is in ?agent= (reads；老调用方带
  // ?profile=，0.3.1 后端只认旧名) or request.profile (mutations). Two remote
  // shapes:
  //  - per-profile override: route to that profile's own remote, sans profile
  //    param (it serves its own state.db natively).
  //  - global remote mode: ONE backend serves every agent via ?agent=/`?profile=`，
  //    so route there and KEEP the identity param so it opens the right state.db.
  if (/^\/api\/sessions\/[^/]+(\/messages)?$/.test(pathname)) {
    // 读取序与后端 request_agent() 同一份：?agent= → ?profile= → request.profile。
    // 双写窗口里两个 query 名同值，先读新名不改变任何既有行为，只是不再让旧名占首位。
    const profile = (searchParams.get('agent') || searchParams.get('profile') || request.profile || '').trim()

    if (!profile) {
      return undefined
    }

    if (profileHasRemoteOverride(profile)) {
      if (method === 'GET') {
        return fetchJsonForProfile(profile, pathname)
      }

      const body = request.body && typeof request.body === 'object' ? { ...request.body } : request.body

      if (body) {
        delete body.profile
      }

      return requestJsonForProfile(profile, pathname, method, body)
    }

    if (globalRemoteActive()) {
      // Single global backend: keep the identity on the query so it opens the
      // right state.db —— `?agent=` 主名、`?profile=` 同值双写（装着的 0.3.1
      // 后端只认旧名，升级窗口两边都不失联）。
      const sep = pathname.includes('?') ? '&' : '?'
      const owner = new URLSearchParams({ agent: profile, profile })
      const path = `${pathname}${sep}${owner.toString()}`

      if (method === 'GET') {
        return fetchJsonForProfile(null, path)
      }

      const body = request.body && typeof request.body === 'object' ? { ...request.body, profile } : { profile }

      return requestJsonForProfile(null, path, method, body)
    }

    return undefined
  }

  return undefined
}

const rowsOf = data => (Array.isArray(data?.sessions) ? data.sessions : [])

// A remote agent's session list, read from its remote host and tagged with the
// desktop-facing agent name (the remote's /api/sessions doesn't know it).
async function remoteSessionList(profile, searchParams) {
  const qs = new URLSearchParams(searchParams)
  qs.delete('profile') // remote serves its own db; no cross-profile read there
  qs.delete('agent') // 同一个理由：新名一并摘掉，否则远端会当成「只看这个 agent」
  const data = await fetchJsonForProfile(profile, `/api/sessions?${qs}`)

  for (const s of rowsOf(data)) {
    // 归属键是新契约的 `agent_id`（名册 name）。`profile` 仍是同一个值，
    // 只为还没升级的渲染层保留；判断「谁家的会话」一律走 `agent_id`。
    s.agent_id = profile
    s.profile = profile
    s.is_default_profile = false
  }

  return { ...(data as any), sessions: rowsOf(data) }
}

// Unified list: primary's local aggregate, with each remote profile's stale local
// rows/totals swapped for the remote's real ones, re-sorted by recency and
// re-windowed to the requested page. A dead remote contributes nothing rather
// than breaking the sidebar.
async function mergeRemoteProfileSessions(searchParams, remoteProfiles) {
  const limit = Math.max(1, Number(searchParams.get('limit')) || 20)
  const offset = Math.max(0, Number(searchParams.get('offset')) || 0)
  const order = searchParams.get('order') === 'created' ? 'started_at' : 'last_active'

  const primary = await ensureBackend(null)

  // 2026-11-05（profile 连根拔 · 2b-1）：主后端改打新别名 /api/agents/sessions。
  // 老调用方只填 ?profile= 时补一份 ?agent=（后端 agent 优先、profile 兜底）。
  const primaryParams = new URLSearchParams(searchParams)

  if (!primaryParams.get('agent') && primaryParams.get('profile')) {
    primaryParams.set('agent', primaryParams.get('profile') as string)
  }

  const base = (await fetchJson(`${primary.baseUrl}/api/agents/sessions?${primaryParams}`, primary.token, {
    method: 'GET',
    timeoutMs: DEFAULT_FETCH_TIMEOUT_MS
  }).catch(() => ({ sessions: [], total: 0, agent_totals: {}, profile_totals: {} }))) as any

  // Over-fetch each remote from offset 0 (limit+offset rows) so the merged window
  // is correct for this page — mirrors the primary's per-profile over-fetch.
  const remoteParams = new URLSearchParams(searchParams)
  remoteParams.set('limit', String(limit + offset))
  remoteParams.set('offset', '0')

  // 归属键统一取 `agent_id`（名册 name），`profile` 只作未升级后端/老渲染层的回落。
  const ownerOf = s => String(s?.agent_id ?? s?.profile ?? '').trim()
  const remoteSet = new Set(remoteProfiles)
  const merged = rowsOf(base).filter(s => !remoteSet.has(ownerOf(s)))
  // agent_totals 是新名；老后端只回 profile_totals，两者取其一再合并（键都是名册 name）。
  const agentTotals = { ...(base.agent_totals || base.profile_totals || {}) }
  let total = (Number(base.total) || 0) - remoteProfiles.reduce((n, p) => n + (agentTotals[p] || 0), 0)

  // Swap each remote profile's stale local rows/total for the remote's real ones.
  await Promise.all(
    remoteProfiles.map(async name => {
      const list = await remoteSessionList(name, remoteParams).catch(() => null)

      if (!list) {
        delete agentTotals[name] // dead remote → drop its stale local total too

        return
      }

      const rows = rowsOf(list)
      merged.push(...rows)
      agentTotals[name] = Number(list.total) || rows.length
      total += agentTotals[name]
    })
  )

  const recency = s => s?.[order] ?? s?.started_at ?? 0
  merged.sort((a, b) => recency(b) - recency(a))

  // 两个键都回：渲染层读 agent_totals，未升级的那一版读 profile_totals（同值）。
  return {
    ...(base as any),
    sessions: merged.slice(offset, offset + limit),
    total,
    agent_totals: agentTotals,
    profile_totals: agentTotals
  }
}

ipcMain.handle('plobi:api', async (_event, request) => {
  // Remote-profile session requests would otherwise hit the local primary off
  // each profile's on-disk state.db — fine for local profiles, but a remote
  // profile's sessions live on its remote host, so the UI's IDs 404 (or mutations
  // no-op) the moment they run there. Route reads + mutations to the remote.
  const rerouted = await interceptSessionRequestForRemote(request)

  if (rerouted !== undefined) {
    return rerouted
  }

  // WP-AGENT-SINGLE-GATEWAY §3.3：桌面只起一个后端——「当前在跟哪个 Agent
  // 说话」不再是进程属性（plobi --profile <name>），而是随请求带下去的参数。
  // ensureBackend(null) 恒回主后端：删除分身家后的 tornDownProfile 特判随之
  // 失去意义（不再需要为删除让路去选进程），但 prepareProfileDeleteRequest
  // 的其余副作用保留。身份经 X-Plobi-Agent 请求头带下去（后端
  // request_agent() 读它；query ?agent= 那条 global-remote 路由仍由
  // pathWithGlobalRemoteProfile 追加，两条同语义、header 优先）。
  await prepareProfileDeleteRequest(request)

  const profile = request?.profile
  const connection = await ensureBackend(null)
  const timeoutMs = resolveTimeoutMs(request?.timeoutMs, DEFAULT_FETCH_TIMEOUT_MS)

  // HTTP 头的值只许 latin-1，而名册身份可以是中文课程名（这台 25 条里 11 条是）。把那样的名字
  // 塞进 `X-Plobi-Agent`，Node 在请求发出前就抛 `Invalid character in header content`——坏的
  // 不是"这一格没身份"，是整座 `plobi:api` 桥（11-05 底栏那一屏就是这样空成 Direct 的）。
  // 后端 `request_agent()` 两条同语义（header → `?agent=` → `?profile=`），非 ASCII 就退到带得住的那条。
  const headerSafeProfile = /^[\x20-\x7e]*$/.test(String(profile ?? '').trim())

  const requestPath = pathWithGlobalRemoteProfile(request.path, profile, {
    forceProfileQuery: !headerSafeProfile,
    globalRemote: globalRemoteActive(),
    profileRemoteOverride: profileHasRemoteOverride(profile)
  })

  const url = `${connection.baseUrl}${requestPath}`

  const fetchOptions = {
    method: request?.method,
    body: request?.body,
    timeoutMs,
    ...(profile && headerSafeProfile ? { headers: { 'X-Plobi-Agent': String(profile) } } : {})
  }

  // OAuth gateways authenticate REST via the HttpOnly session cookie held in
  // the OAuth partition — route through Electron's net stack bound to that
  // session so the cookie attaches automatically. Token/local modes keep using
  // the static session-token header.
  if (connection.authMode === 'oauth') {
    return fetchJsonViaOauthSession(url, fetchOptions)
  }

  return fetchJson(url, connection.token, fetchOptions)
})

ipcMain.handle('plobi:notify', (_event, payload) => {
  if (!Notification.isSupported()) {
    return false
  }

  // Action buttons render only on signed macOS builds; elsewhere they're dropped
  // and the body click still works.
  const actions = Array.isArray(payload?.actions) ? payload.actions : []

  const notification = new Notification({
    title: payload?.title || 'Plobi',
    body: payload?.body || '',
    silent: Boolean(payload?.silent),
    actions: actions.map(action => ({ type: 'button', text: String(action?.text || '') }))
  })

  notification.on('click', () => {
    // 点通知 = 把应用叫回来。窗口还在（可见或收在托盘里）就把它叫到前面；
    // 已经没了（正在退出）就重开一扇——点了通知却什么都没发生，比不做更糟。
    if (resolveNotificationActivation(Boolean(mainWindow && !mainWindow.isDestroyed())) === 'reopen') {
      createWindow()

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show()
        mainWindow.focus()
      }

      return
    }

    focusWindow(mainWindow)

    if (payload?.sessionId) {
      mainWindow.webContents.send('plobi:focus-session', payload.sessionId)
    }
  })
  notification.on('action', (_actionEvent, index) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return
    }

    const action = actions[index]

    if (action?.id) {
      mainWindow.webContents.send('plobi:notification-action', { sessionId: payload?.sessionId, actionId: action.id })
    }
  })
  notification.show()

  return true
})

ipcMain.handle('plobi:readFileDataUrl', async (_event, filePath) => {
  const { resolvedPath } = await resolveReadableFileForIpc(filePath, {
    maxBytes: DATA_URL_READ_MAX_BYTES,
    purpose: 'File preview'
  })

  const data = await fs.promises.readFile(resolvedPath)

  return `data:${mimeTypeForPath(resolvedPath)};base64,${data.toString('base64')}`
})

// Whole-file bytes without the base64 detour — PDF preview needs the entire
// buffer for pdf.js, and the data-URL route tops out at 16 MB (textbooks here
// are 46 MB and 124 MB). Structured clone hands the renderer an ArrayBuffer
// directly; no encoding, no third-larger intermediate string.
ipcMain.handle('plobi:readFileBytes', async (_event, filePath) => {
  const { resolvedPath } = await resolveReadableFileForIpc(filePath, {
    maxBytes: BYTES_READ_MAX_BYTES,
    purpose: 'File preview'
  })

  const data = await fs.promises.readFile(resolvedPath)

  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
})

ipcMain.handle('plobi:readFileText', async (_event, filePath) => {
  const { resolvedPath, stat } = await resolveReadableFileForIpc(filePath, {
    maxBytes: TEXT_PREVIEW_SOURCE_MAX_BYTES,
    purpose: 'Text preview'
  })

  const ext = path.extname(resolvedPath).toLowerCase()
  const handle = await fs.promises.open(resolvedPath, 'r')
  const bytesToRead = Math.min(stat.size, TEXT_PREVIEW_MAX_BYTES)

  try {
    const buffer = Buffer.alloc(bytesToRead)
    const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0)

    return {
      binary: looksBinary(buffer.subarray(0, Math.min(bytesRead, 4096))),
      byteSize: stat.size,
      language: PREVIEW_LANGUAGE_BY_EXT[ext] || 'text',
      mimeType: mimeTypeForPath(resolvedPath),
      path: resolvedPath,
      text: buffer.subarray(0, bytesRead).toString('utf8'),
      truncated: stat.size > TEXT_PREVIEW_MAX_BYTES
    }
  } finally {
    await handle.close()
  }
})

ipcMain.handle('plobi:selectPaths', async (_event, options: any = {}) => {
  const properties = options?.directories ? ['openDirectory'] : ['openFile']

  if (options?.multiple !== false) {
    properties.push('multiSelections')
  }

  let resolvedDefaultPath

  if (options?.defaultPath) {
    try {
      resolvedDefaultPath = path.resolve(String(options.defaultPath))
    } catch {
      resolvedDefaultPath = undefined
    }
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title: options?.title || 'Add context',
    defaultPath: resolvedDefaultPath,
    properties: properties as any,
    filters: Array.isArray(options?.filters) ? options.filters : undefined
  })

  if (result.canceled) {
    return []
  }

  return result.filePaths
})

ipcMain.handle('plobi:writeClipboard', (_event, text) => {
  clipboard.writeText(String(text || ''))

  return true
})

ipcMain.handle('plobi:saveImageFromUrl', (_event, url) => saveImageFromUrl(String(url || '')))

ipcMain.handle('plobi:saveImageBuffer', async (_event, payload) => {
  const data = payload?.data

  if (!data) {
    throw new Error('saveImageBuffer: missing data')
  }

  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)

  return writeComposerImage(buffer, payload?.ext || '.png')
})

ipcMain.handle('plobi:saveClipboardImage', async () => {
  const image = clipboard.readImage()

  if (image && !image.isEmpty()) {
    return writeComposerImage(image.toPNG(), '.png')
  }

  // WSL2/WSLg doesn't bridge clipboard *images* from the Windows host to the
  // Linux clipboard Electron reads, so a host screenshot looks empty above.
  // Pull it straight off the Windows clipboard via PowerShell as a fallback.
  if (IS_WSL) {
    const png = readWslWindowsClipboardImage()

    if (png) {
      return writeComposerImage(png, '.png')
    }
  }

  return ''
})

ipcMain.handle('plobi:normalizePreviewTarget', (_event, target, baseDir) =>
  normalizePreviewTarget(String(target || ''), baseDir ? String(baseDir) : '')
)

ipcMain.handle('plobi:watchPreviewFile', (_event, url) => watchPreviewFile(String(url || '')))

ipcMain.handle('plobi:stopPreviewFileWatch', (_event, id) => stopPreviewFileWatch(String(id || '')))

ipcMain.on('plobi:titlebar-theme', (_event, payload) => {
  if (!payload || !isHexColor(payload.background) || !isHexColor(payload.foreground)) {
    return
  }

  rendererTitleBarTheme = {
    background: payload.background,
    foreground: payload.foreground
  }
  applyTitleBarOverlay(mainWindow)
})

// Pin the native appearance to the app theme (see NATIVE_THEME_CONFIG_PATH).
ipcMain.on('plobi:native-theme', (_event, mode) => {
  if (!THEME_SOURCES.has(mode)) {
    return
  }

  if (nativeTheme.themeSource !== mode) {
    nativeTheme.themeSource = mode
    writePersistedThemeSource(mode)
  }
})

// See-through window translucency. Persist + re-apply opacity to every open
// window at runtime (no recreation, so caching/sessions are untouched).
ipcMain.on('plobi:translucency', (_event, payload) => {
  const next = clampIntensity(payload && payload.intensity)

  if (next === translucencyIntensity) {
    return
  }

  translucencyIntensity = next
  writePersistedTranslucency(next)

  for (const win of BrowserWindow.getAllWindows()) {
    applyWindowTranslucency(win)
  }
})

ipcMain.handle('plobi:openExternal', (_event, url) => {
  if (!openExternalUrl(url)) {
    throw new Error('Invalid external URL')
  }
})

ipcMain.handle('plobi:openPreviewInBrowser', async (_event, url) => {
  if (!(await openPreviewInBrowser(url))) {
    throw new Error('Invalid preview URL')
  }
})

// User-configurable default project directory. The renderer reads this on
// settings mount and seeds the value into the picker; writing back persists
// it via writeDefaultProjectDir so resolvePlobiCwd picks it up on the next
// session spawn (no app restart needed).
ipcMain.handle('plobi:setting:defaultProjectDir:get', async () => ({
  dir: readDefaultProjectDir(),
  defaultLabel: app.getPath('home'),
  resolvedCwd: resolvePlobiCwd()
}))

ipcMain.handle('plobi:workspace:sanitize', async (_event, cwd) => sanitizeWorkspaceCwd(cwd))

ipcMain.handle('plobi:setting:defaultProjectDir:set', async (_event, dir) => {
  const next = typeof dir === 'string' && dir.trim() ? dir.trim() : null

  if (next) {
    try {
      fs.mkdirSync(next, { recursive: true })
    } catch (error) {
      throw new Error(`Could not create directory: ${error.message}`)
    }
  }

  writeDefaultProjectDir(next)

  return { dir: next }
})

ipcMain.handle('plobi:setting:defaultProjectDir:pick', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Choose default project directory',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: readDefaultProjectDir() || app.getPath('home')
  })

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true, dir: null }
  }

  return { canceled: false, dir: result.filePaths[0] }
})

ipcMain.handle('plobi:fetchLinkTitle', (_event, url) => fetchLinkTitle(url))

ipcMain.handle('plobi:logs:reveal', async () => {
  try {
    await fs.promises.mkdir(path.dirname(DESKTOP_LOG_PATH), { recursive: true })

    if (!fileExists(DESKTOP_LOG_PATH)) {
      await fs.promises.appendFile(DESKTOP_LOG_PATH, '')
    }

    shell.showItemInFolder(DESKTOP_LOG_PATH)

    return { ok: true, path: DESKTOP_LOG_PATH }
  } catch (error) {
    return { ok: false, path: DESKTOP_LOG_PATH, error: error.message }
  }
})

ipcMain.handle('plobi:logs:recent', async () => ({ path: DESKTOP_LOG_PATH, lines: plobiLog.slice(-200) }))

function isExecutableFile(filePath) {
  if (!filePath || !path.isAbsolute(filePath)) {
    return false
  }

  try {
    fs.accessSync(filePath, fs.constants.X_OK)

    return true
  } catch {
    return false
  }
}

function posixShellSpec(shellPath) {
  const shellName = path.basename(shellPath)
  const interactiveArgs = shellName.includes('zsh') || shellName.includes('bash') ? ['-il'] : ['-i']

  return { args: interactiveArgs, command: shellPath, name: shellName }
}

// Windows PowerShell 5.1 ships at a fixed System32 path on every Windows box;
// prefer it only after PowerShell 7+ (`pwsh`).
function windowsPowerShellPath() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const builtin = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

  return isExecutableFile(builtin) ? builtin : findOnPath('powershell.exe')
}

// Map a resolved shell path to its spawn spec, picking interactive flags by
// family: PowerShell drops its logo banner (so the prompt sits flush like the
// POSIX shells), cmd needs nothing, and everything else (zsh/bash/fish/sh…)
// gets POSIX interactive-login flags.
function shellSpecFor(shellPath) {
  const name = path.basename(shellPath).toLowerCase()

  if (name.startsWith('pwsh') || name.startsWith('powershell')) {
    return { args: ['-NoLogo'], command: shellPath, name }
  }

  if (name.startsWith('cmd')) {
    return { args: [], command: shellPath, name }
  }

  return posixShellSpec(shellPath)
}

// Best installed Windows shell: PowerShell 7+ (`pwsh`), then Windows PowerShell
// 5.1, then comspec/cmd.exe as the universal fallback.
function windowsShellSpec() {
  const command =
    findOnPath('pwsh.exe') || findOnPath('pwsh') || windowsPowerShellPath() || process.env.COMSPEC || 'cmd.exe'

  return shellSpecFor(command)
}

// Resolve the interactive shell for the embedded terminal: an explicit user
// override wins, otherwise auto-detect the best one installed for the platform.
function terminalShellCommand() {
  // PLOBI_DESKTOP_SHELL is the cross-platform escape hatch (a path or a bare
  // name on PATH); $SHELL is honored on POSIX, where it's the user's canonical
  // choice, but ignored on Windows, where it's usually a stray MSYS/Git path
  // node-pty can't spawn natively.
  const override = (process.env.PLOBI_DESKTOP_SHELL || (IS_WINDOWS ? '' : process.env.SHELL) || '').trim()

  if (override) {
    const resolved = isExecutableFile(override) ? override : findOnPath(override)

    if (resolved) {
      return shellSpecFor(resolved)
    }
  }

  if (IS_WINDOWS) {
    return windowsShellSpec()
  }

  const shellPath = ['/bin/zsh', '/bin/bash', '/bin/sh'].find(candidate => isExecutableFile(candidate))

  return posixShellSpec(shellPath || '/bin/sh')
}

function safeTerminalCwd(cwd) {
  const candidate = path.resolve(String(cwd || app.getPath('home')))

  try {
    const stat = fs.statSync(candidate)

    return stat.isDirectory() ? candidate : path.dirname(candidate)
  } catch {
    return app.getPath('home')
  }
}

function terminalShellEnv() {
  const env = { ...process.env }

  // Electron is commonly launched through `npm run dev`; do not leak npm's
  // managed prefix into a user's interactive shell (nvm/proto warn loudly).
  for (const key of Object.keys(env)) {
    if (key === 'npm_config_prefix' || key.startsWith('npm_config_') || key.startsWith('npm_package_')) {
      delete env[key]
    }
  }

  // Strip color/theme-detection vars that ride along when Electron is launched
  // from a non-tty agent shell (Cursor's runner sets NO_COLOR/FORCE_COLOR=0
  // /TERM=dumb; some terminals set COLORFGBG which would flip Plobi' TUI into
  // light-mode). Our PTY is a real xterm-compat terminal — force truecolor.
  delete env.NO_COLOR
  delete env.FORCE_COLOR
  delete env.COLORFGBG

  env.COLORTERM = 'truecolor'
  env.LC_CTYPE = env.LC_CTYPE || 'UTF-8'
  env.TERM = 'xterm-256color'
  env.TERM_PROGRAM = 'Plobi'
  env.TERM_PROGRAM_VERSION = app.getVersion()

  // Let a plobi/--tui launched in this pane know it's embedded in the desktop
  // GUI (build_environment_hints surfaces this). Distinct from PLOBI_DESKTOP,
  // which marks the agent *backend* and gates cron/gateway behavior.
  env.PLOBI_DESKTOP_TERMINAL = '1'

  return env
}

function terminalChannel(id, suffix) {
  return `plobi:terminal:${id}:${suffix}`
}

function disposeTerminalSession(id) {
  const sessionInfo = terminalSessions.get(id)

  if (!sessionInfo) {
    return false
  }

  terminalSessions.delete(id)

  try {
    sessionInfo.pty.kill()
  } catch {
    // Process may already be gone.
  }

  return true
}

ipcMain.handle('plobi:fs:readDir', async (_event, dirPath) => readDirForIpc(dirPath))

ipcMain.handle('plobi:fs:stat', async (_event, filePath) => statFileForIpc(String(filePath || '')))

ipcMain.handle('plobi:office:convert-legacy', async (_event, filePath) =>
  convertLegacyOffice(String(filePath || ''), {
    cacheDir: path.join(PLOBI_HOME, 'cache', 'office-convert')
  })
)

ipcMain.handle('plobi:open-files:set', async (_event, snapshot) => {
  try {
    await writeOpenFilesSnapshot(snapshot)

    return true
  } catch {
    return false
  }
})

ipcMain.handle('plobi:fs:searchIndex', async (_event, root, query, refresh) => {
  try {
    return await searchWorkspaceIndex(String(root || ''), String(query || ''), { refresh: Boolean(refresh) })
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'index-error',
      indexedFiles: 0,
      results: [],
      truncated: false
    }
  }
})

ipcMain.handle('plobi:fs:invalidateIndex', (_event, root) => {
  invalidateWorkspaceIndex(root ? String(root) : undefined)

  return true
})

ipcMain.handle('plobi:workspace:apps', async () => listWorkspaceApplications())

ipcMain.handle('plobi:workspace:openWith', async (_event, root, appId) =>
  openWorkspaceWithApplication(String(root || ''), String(appId || ''))
)

ipcMain.handle('plobi:fs:gitRoot', async (_event, startPath) => gitRootForIpc(startPath))

// Reveal a path in the OS file manager (Finder / Explorer / Files).
ipcMain.handle('plobi:fs:reveal', async (_event, targetPath) => {
  const target = String(targetPath || '').trim()

  if (!target) {
    return false
  }

  try {
    shell.showItemInFolder(target)

    return true
  } catch {
    return false
  }
})

// Rename a file/folder in place. The renderer passes the existing path + a new
// base name; the destination is resolved in the SAME parent dir so a rename can
// never move the item elsewhere or traverse out. Rejects on a name collision.
ipcMain.handle('plobi:fs:rename', async (_event, targetPath, newName) => {
  const src = String(targetPath || '').trim()
  const name = String(newName || '').trim()

  if (!src || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error('Invalid rename')
  }

  const dst = path.join(path.dirname(src), name)

  if (dst === src) {
    return { path: dst }
  }

  if (fs.existsSync(dst)) {
    throw new Error(`"${name}" already exists`)
  }

  await fs.promises.rename(src, dst)

  return { path: dst }
})

// Write a small UTF-8 text file (e.g. a project's IDEA.md at creation). The path
// is hardened (resolveRequestedPathForIpc) and the parent must already exist —
// this never creates directory trees or escapes the allowed roots, and content
// is size-capped so it can't be abused as a bulk-write primitive.
ipcMain.handle('plobi:fs:writeText', async (_event, filePath, content) => {
  const raw = String(filePath || '').trim()

  if (!raw) {
    throw new Error('Invalid path')
  }

  const text = String(content ?? '')

  if (text.length > 1_000_000) {
    throw new Error('Content too large')
  }

  const resolved = resolveRequestedPathForIpc(expandUserPath(raw), { purpose: 'Write text file' })

  if (!directoryExists(path.dirname(resolved))) {
    throw new Error('Parent directory does not exist')
  }

  await fs.promises.writeFile(resolved, text, 'utf8')

  return { path: resolved }
})

// Binary sibling of the text writer above. Used by the local spreadsheet
// editor to write an .xlsx buffer back without going through a text codec.
ipcMain.handle('plobi:fs:writeBuffer', async (_event, filePath, data) => {
  const raw = String(filePath || '').trim()

  if (!raw) {
    throw new Error('Invalid path')
  }

  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer)

  if (bytes.byteLength > 25_000_000) {
    throw new Error('File too large')
  }

  const resolved = resolveRequestedPathForIpc(expandUserPath(raw), { purpose: 'Write file' })

  if (!directoryExists(path.dirname(resolved))) {
    throw new Error('Parent directory does not exist')
  }

  await fs.promises.writeFile(resolved, Buffer.from(bytes))

  return { path: resolved }
})

// Same contract as writeBuffer, but the bytes land through a temp file and a
// rename: a half-written PDF (crash, power loss) would otherwise destroy the
// document the user still has open.
ipcMain.handle('plobi:fs:writeBufferAtomic', async (_event, filePath, data) => {
  const raw = String(filePath || '').trim()

  if (!raw) {
    throw new Error('Invalid path')
  }

  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer)

  if (bytes.byteLength > 25_000_000) {
    throw new Error('File too large')
  }

  const resolved = resolveRequestedPathForIpc(expandUserPath(raw), { purpose: 'Write file' })

  if (!directoryExists(path.dirname(resolved))) {
    throw new Error('Parent directory does not exist')
  }

  const temp = path.join(
    path.dirname(resolved),
    `.${path.basename(resolved)}.plobi-${process.pid}-${Date.now()}.tmp`
  )

  try {
    await fs.promises.writeFile(temp, Buffer.from(bytes))
    await fs.promises.rename(temp, resolved)
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => {})

    throw error
  }

  return { path: resolved }
})

// Move a file/folder to the OS trash (recoverable) — the VS Code "Delete"
// default. `shell.trashItem` routes to Finder/Explorer/Files trash per platform.
ipcMain.handle('plobi:fs:trash', async (_event, targetPath) => {
  const target = String(targetPath || '').trim()

  if (!target) {
    throw new Error('Invalid delete')
  }

  await shell.trashItem(target)

  return true
})

// Git-driven worktree management ("Start work" flow). Errors surface to the
// renderer as rejected promises so it can toast a friendly message.
ipcMain.handle('plobi:git:worktreeList', async (_event, repoPath) => listWorktrees(repoPath, resolveGitBinary()))

ipcMain.handle('plobi:git:worktreeAdd', async (_event, repoPath, options) =>
  addWorktree(repoPath, options || {}, resolveGitBinary())
)

ipcMain.handle('plobi:git:worktreeRemove', async (_event, repoPath, worktreePath, options) =>
  removeWorktree(repoPath, worktreePath, options || {}, resolveGitBinary())
)

ipcMain.handle('plobi:git:branchSwitch', async (_event, repoPath, branch) =>
  switchBranch(repoPath, branch, resolveGitBinary())
)

ipcMain.handle('plobi:git:branchList', async (_event, repoPath) => listBranches(repoPath, resolveGitBinary()))

// Compact repo status (branch, ahead/behind, change counts + files) for the
// composer coding rail. Returns null on a non-repo / remote backend so the rail
// hides cleanly rather than erroring.
ipcMain.handle('plobi:git:repoStatus', async (_event, repoPath) => repoStatus(repoPath, resolveGitBinary()))

// Codex-style review pane: list changed files for a scope, fetch one file's
// unified diff, and stage / unstage / revert. Reads return empty on failure;
// mutations reject so the renderer can toast.
ipcMain.handle('plobi:git:review:list', async (_event, repoPath, scope, baseRef) =>
  reviewList(repoPath, scope, baseRef, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:diff', async (_event, repoPath, filePath, scope, baseRef, staged) =>
  reviewDiff(repoPath, filePath, scope, baseRef, staged, resolveGitBinary())
)
// Working-tree-vs-HEAD diff for one file (the preview's "show the diff" view).
ipcMain.handle('plobi:git:fileDiff', async (_event, repoPath, filePath) =>
  fileDiffVsHead(repoPath, filePath, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:stage', async (_event, repoPath, filePath) =>
  reviewStage(repoPath, filePath ?? null, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:unstage', async (_event, repoPath, filePath) =>
  reviewUnstage(repoPath, filePath ?? null, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:revert', async (_event, repoPath, filePath) =>
  reviewRevert(repoPath, filePath ?? null, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:revParse', async (_event, repoPath, ref) =>
  reviewRevParse(repoPath, ref, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:commit', async (_event, repoPath, message, push) =>
  reviewCommit(repoPath, message, Boolean(push), resolveGitBinary())
)
ipcMain.handle('plobi:git:review:commitContext', async (_event, repoPath) =>
  reviewCommitContext(repoPath, resolveGitBinary())
)
ipcMain.handle('plobi:git:review:push', async (_event, repoPath) => reviewPush(repoPath, resolveGitBinary()))
ipcMain.handle('plobi:git:review:shipInfo', async (_event, repoPath) => reviewShipInfo(repoPath, resolveGhBinary()))
ipcMain.handle('plobi:git:review:createPr', async (_event, repoPath) =>
  reviewCreatePr(repoPath, resolveGitBinary(), resolveGhBinary())
)

// Repo-first project discovery: scan bounded roots for git repos (pure fs walk,
// no native addon). Never throws to the renderer — failures yield an empty list.
ipcMain.handle('plobi:git:scanRepos', async (_event, roots, options) => {
  try {
    return await scanGitRepos(roots || [], options || {})
  } catch {
    return []
  }
})

ipcMain.handle('plobi:terminal:start', async (event, payload = {}) => {
  const id = crypto.randomUUID()
  const { args, command, name } = terminalShellCommand()
  const cwd = safeTerminalCwd(payload?.cwd)
  const cols = Math.max(2, Number.parseInt(String(payload?.cols || 80), 10) || 80)
  const rows = Math.max(2, Number.parseInt(String(payload?.rows || 24), 10) || 24)

  const ptyProcess = nodePty.spawn(command, args, {
    cols,
    cwd,
    env: terminalShellEnv(),
    name: 'xterm-256color',
    rows
  })

  terminalSessions.set(id, { pty: ptyProcess, webContentsId: event.sender.id })

  const send = (suffix, payload) => {
    if (event.sender.isDestroyed()) {
      return
    }

    event.sender.send(terminalChannel(id, suffix), payload)
  }

  ptyProcess.onData(data => send('data', data))
  ptyProcess.onExit(({ exitCode, signal }) => {
    terminalSessions.delete(id)
    send('exit', { code: exitCode, signal: signal || null })
  })
  event.sender.once('destroyed', () => disposeTerminalSession(id))

  return { cwd, id, shell: name }
})

ipcMain.handle('plobi:terminal:write', (_event, id, data) => {
  const sessionInfo = terminalSessions.get(String(id || ''))

  if (!sessionInfo) {
    return false
  }

  sessionInfo.pty.write(String(data || ''))

  return true
})

ipcMain.handle('plobi:terminal:resize', (_event, id, size = {}) => {
  const sessionInfo = terminalSessions.get(String(id || ''))

  if (!sessionInfo) {
    return false
  }

  const cols = Math.max(2, Number.parseInt(String(size?.cols || 80), 10) || 80)
  const rows = Math.max(2, Number.parseInt(String(size?.rows || 24), 10) || 24)

  sessionInfo.pty.resize(cols, rows)

  return true
})
ipcMain.handle('plobi:terminal:dispose', (_event, id) => disposeTerminalSession(String(id || '')))

ipcMain.handle('plobi:updates:check', async () =>
  checkUpdates().catch(error => ({
    supported: true,
    branch: readDesktopUpdateConfig().branch,
    error: 'check-failed',
    message: error?.message || String(error),
    fetchedAt: Date.now()
  }))
)

ipcMain.handle('plobi:updates:apply', async (_event, payload) =>
  applyUpdates(payload || {}).catch(error => ({
    ok: false,
    error: 'apply-failed',
    message: error?.message || String(error)
  }))
)

// ---- 「这台机器上有没有新版的桌面端」 -----------------------------------
//
// 面板上那个「立即更新」以前只管**后端**（家目录里的 checkout），壳自己
// 不会换 —— 于是用户看到「已是最新」却什么都没发生。这两个 IPC 把两件事
// 合成一个动作：下载新版的安装包 → 退出 → helper 装壳 ＋ 把后端带到同一
// 个 tag → 拉起来（裁定 208：桌面与 Python 包一条号）。
ipcMain.handle('plobi:updates:release-check', async () => {
  const current = resolvePlobiVersion()
  const lookup = await releaseLookup.lookup()

  if (!lookup.release) {
    return {
      ok: false,
      // 说清楚是哪一种：连不上 / 被限流 / 仓库还没有 release / 回来的不是发布物。
      // 以前这里一律写 'unreachable'，被 GitHub 限流（403）也报成「连不上」。
      reason: lookup.reason ?? 'unreachable',
      status: lookup.status,
      current,
      canUpdate: false,
      checkedAt: lookup.checkedAt
    }
  }

  const release = lookup.release
  const newer = compareVersions(release.version, current) > 0
  const asset = newer ? pickInstallerAsset(release) : null

  return {
    ok: true,
    current,
    latest: release.version,
    tag: release.tag,
    htmlUrl: release.htmlUrl,
    newer,
    canUpdate: Boolean(asset) && canSelfUpdate(),
    assetName: asset?.name ?? null,
    assetUrl: asset?.browser_download_url ?? null,
    assetSize: asset?.size ?? 0,
    status: lookup.status,
    reason: newer && !asset ? 'no-installer-for-this-platform' : null,
    checkedAt: lookup.checkedAt
  }
})

// helper 是「装完再拉起新版」的唯一执行者。spawn() 返回了 pid 只说明
// CreateProcess 没当场报错，不说明它活过了第一秒：脚本被清理、杀软拦下、
// cmd 拿不到权限，都会在几十毫秒内退出。而那时我们已经在退出的路上，用户看到的
// 只是「应用关了、版本没变、日志里连心跳都没有」。
//
// 判活以**日志首行心跳**为准，pid 只作辅助证据。
//
// pid 在场只能证明 CreateProcess 没报错，证明不了脚本跑对了：0.3.5 那次
// cmd.exe 把纯 LF 的批处理读岔了行，helper 进程活了一秒多、pid 检查全绿，
// 脚本却一条命令都没执行，安装器一次也没被调用。心跳是 helper 写在
// 「等本应用退出」**之前**的第一条输出，所以「心跳落盘 + 进程还在」才算真起来了。
// 心跳正常在几十毫秒内落盘，5s 是给被杀软插队扫描的余量。
async function waitForHelperLiveness(pid: number, logPath: string): Promise<boolean> {
  const isAlive = (): boolean => {
    try {
      process.kill(pid, 0)

      return true
    } catch (error) {
      // EPERM = 进程还在，只是不归我们管（提权场景），同样算活着。
      return (error as NodeJS.ErrnoException)?.code === 'EPERM'
    }
  }

  const hasHeartbeat = (): boolean => {
    try {
      return fs.readFileSync(logPath, 'utf8').includes('plobi update helper started')
    } catch {
      // 文件还没建出来 = 心跳还没落盘。
      return false
    }
  }

  const deadline = Date.now() + 5000

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150))

    if (!isAlive()) {
      return false
    }

    if (hasHeartbeat()) {
      return true
    }
  }

  return false
}

// 防重入：连点两下「更新」会起两份 helper、两个安装器同时改同一个目录，
// 结果是装一半（UI 上也拦了，但 UI 状态可以被刷新/新窗口重置，主进程得自己守）。
let releaseInstallInFlight = false

async function runReleaseInstall() {
  const current = resolvePlobiVersion()
  // 用**缓存里那一份**（用户刚在界面上看到的就是它），不要再打一次 GitHub。
  const lookup = await releaseLookup.lookup()
  const release = lookup.release

  if (!release) {
    return { ok: false, reason: lookup.reason ?? 'unreachable' }
  }

  if (compareVersions(release.version, current) <= 0) {
    return { ok: false, reason: 'up-to-date', latest: release.version }
  }

  const asset = pickInstallerAsset(release)

  if (!asset) {
    return { ok: false, reason: 'no-installer-for-this-platform' }
  }

  if (!canSelfUpdate()) {
    return { ok: false, reason: 'manual-required', latest: release.version }
  }

  emitUpdateProgress({
    stage: 'fetch',
    message: `正在下载 ${asset.name}…`,
    percent: null
  })

  const dest = path.join(os.tmpdir(), asset.name)

  // 带上 `asset.size`：下载器据此判断"这份是不是已经下完的那份"（复用而不是
  // 重拉 400 MB），也在收尾时对尺寸，别把半截包递进安装器。
  //
  // 传**整个资产**而不是 `browser_download_url`：那个地址在 `github.com` 上，
  // 本机这个域名 443 直接连不上。下载器会自己按「镜像 → 资产 API（会 302 到
  // CDN）→ 原地址」逐条去试，并把 curl 的失败原因写进日志——所以把
  // `rememberLog` 一起递进去，出问题时日志里能看到 (28)/(56)，而不是只有
  // 「下载失败」四个字。
  // 下载进度必须往上报：400 MB 的包，界面拿着 `percent: null` 只能画一根不动
  // 的条子，八秒后弹 stale —— 用户看到的是「更新卡死」，实际一直好好的。
  // 封顶 99：100 留给「安装器已经接手」，别提前把话说满。
  const onDownloadProgress = (received: number, total: number): void => {
    const percent = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : null

    emitUpdateProgress({ stage: 'fetch', message: `正在下载 ${asset.name}…`, percent })
  }

  const downloaded = await downloadAsset(
    asset,
    dest,
    undefined,
    asset.size,
    rememberLog,
    onDownloadProgress
  )

  if (!downloaded) {
    emitUpdateProgress({ stage: 'error', message: '下载新版安装包失败。', percent: null })

    return { ok: false, reason: 'download-failed' }
  }

  // 后端那一半要动 checkout，得先把 venv 的锁松开（我们自己那个后端进程
  // 还开着的话，它锁着的文件动不了）。
  const lock = await releaseBackendLockForUpdate(resolveUpdateRoot())

  if (!lock.unlocked) {
    emitUpdateProgress({ stage: 'error', message: '还有别的进程占着安装目录，更新没开始。', percent: null })

    return { ok: false, reason: 'locked' }
  }

  const helper = writeUpdateHelper({
    installerPath: dest,
    installDir: path.dirname(process.execPath),
    appPath: process.execPath,
    plobiHome: PLOBI_HOME,
    tag: release.tag
  })

  // 冒烟：helper 是**追加**写日志的，上一轮留下的心跳会让本次判活直接误判成
  // 「起来了」。先把旧日志挪成 .prev（挪不动就删；都做不到就如实退回弱证据，
  // 见下面的注释），保证读到的首行心跳一定属于这次 spawn。
  const helperLog = resolveUpdateHelperLogPath()

  try {
    if (fs.existsSync(helperLog)) {
      fs.renameSync(helperLog, `${helperLog}.prev`)
    }
  } catch {
    try {
      fs.unlinkSync(helperLog)
    } catch {
      // 两样都失败：本次只能靠「心跳文本存在」这条弱证据，仍有极小的误判概率
      // （上轮心跳残留）。不拦更新——失败的那次安装会在 UI 上表现为版本没变，
      // 与直接放过相比，阻断一次本来能成功的更新代价更大。
    }
  }

  const helperPid = spawnUpdateHelper(helper)

  // 自证：helper 没起来就**不能**退出。后端锁已经松了、marker 还没写，
  // 直接 app.quit() 的结果是「窗口关了、版本没变、下次启动还要重新装后端」。
  // 先确认它真的跑起来了（心跳落盘），再谈退出。
  if (!helperPid || !(await waitForHelperLiveness(helperPid, helperLog))) {
    await startPlobi().catch(() => undefined)
    emitUpdateProgress({
      stage: 'error',
      message: '更新助手没能启动，安装没有开始。当前版本未改动，请重试。',
      percent: null
    })

    return { ok: false, reason: 'helper-spawn-failed' }
  }

  // 标记「更新正在进行」：helper 装完会拉起新版本，那时它看到这个标记就
  // 先等 helper 收工（老规矩，见 update-marker.ts）。
  writeUpdateMarker(PLOBI_HOME, helperPid)

  emitUpdateProgress({
    stage: 'restart',
    message: '正在安装新版并重启…',
    percent: 100
  })

  setTimeout(() => {
    app.quit()
  }, 400)

  return { ok: true, restarting: true, latest: release.version, tag: release.tag }
}

ipcMain.handle('plobi:updates:release-install', async () => {
  if (releaseInstallInFlight) {
    return { ok: false, reason: 'already-running', message: '更新已经在进行，等它装完就行。' }
  }

  releaseInstallInFlight = true

  try {
    return await runReleaseInstall()
  } finally {
    releaseInstallInFlight = false
  }
})

ipcMain.handle('plobi:updates:branch:get', async () => readDesktopUpdateConfig())

ipcMain.handle('plobi:updates:branch:set', async (_event, name) => {
  const branch = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_UPDATE_BRANCH
  writeDesktopUpdateConfig({ branch })

  return { branch }
})

// Resolve the SHELL's own version -- the one the user installed (the
// installer writes package.json's version into the app bundle). This is
// what "关于 → Version" must show: the thing the user can actually update.
//
// It used to read the BACKEND's `plobi_cli.__version__` instead, because
// the Electron app's version "historically drifted (stuck at 0.0.2)".
// That drift is gone: 裁定 208 gave the product ONE number (desktop
// package.json == pyproject.toml == the tag), so the shell's version IS
// the product version. Reading the backend's file here made the panel
// print "0.1.0" on a 0.3.2 install -- because the agent checkout is a
// separate git tree with its own version -- i.e. two numbers wearing one
// label (2026-11-06 acceptance run).
function resolvePlobiVersion() {
  return app.getVersion()
}

// The BACKEND's version, read from the agent checkout in the home
// directory. It is a DIFFERENT thing (a git checkout, updated on its own
// schedule), so it gets its own line in the About panel -- never the
// shell's number under the shell's label.
function resolveBackendVersion(): string | null {
  try {
    // Which backend is actually RUNNING, not which clone happens to sit in
    // PLOBI_HOME. `resolvePlobiBackend()` prefers `resources/backend` in a
    // packaged build (rung 2), but this used to read `resolveUpdateRoot()` —
    // the bootstrap clone — so a 0.3.1 app reported 「后端 v0.3.0」 from a
    // directory nothing was running (2026-11-11).
    const candidates = [
      IS_PACKAGED ? path.join(process.resourcesPath, 'backend') : null,
      resolveUpdateRoot()
    ].filter(Boolean) as string[]

    for (const root of candidates) {
      const initPath = path.join(root, 'plobi_cli', '__init__.py')

      if (!fileExists(initPath)) {
        continue
      }

      const raw = fs.readFileSync(initPath, 'utf8')
      const match = raw.match(/__version__\s*=\s*["']([^"']+)["']/)

      if (match) {
        return match[1]
      }
    }
  } catch {
    // No agent checkout yet (a packaged build before its first bootstrap).
  }

  return null
}

// Re-resolve the live Plobi version and push it into the native About panel
// just before showing it, so an in-place `plobi update` is reflected without
// an app restart. macOS only — `showAboutPanel()` is a no-op elsewhere, and the
// other platforms don't use this menu item.
function showAboutPanelFresh() {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: resolvePlobiVersion(),
    copyright: 'Copyright © 2026 Vareo'
  })
  app.showAboutPanel()
}

ipcMain.handle('plobi:version', async () => ({
  appVersion: resolvePlobiVersion(),
  backendVersion: resolveBackendVersion(),
  electronVersion: process.versions.electron,
  nodeVersion: process.versions.node,
  platform: process.platform,
  plobiRoot: resolveUpdateRoot()
}))

// ===========================================================================
// Uninstall — remove the Chat GUI (and optionally the agent / user data).
// ===========================================================================
//
// The renderer's About → Danger Zone surfaces three options that mirror the
// CLI exactly: GUI only, Lite (keep user data), Full. We ask the agent to do
// the actual removal via `plobi uninstall …` so the cross-platform PATH /
// registry / service / node-symlink cleanup all lives in one place
// (plobi_cli/uninstall.py + plobi_cli/gui_uninstall.py).
//
// getUninstallSummary() shells out to `--gui-summary` (a fast, no-side-effect
// JSON probe) so the UI can gate options on what's actually installed — and
// detect a missing agent (a future "lite client" that ships without the
// bundled agent), hiding the agent/full options when there's nothing to remove.

function uninstallVenvPython() {
  return getVenvPython(VENV_ROOT)
}

async function getUninstallSummary() {
  const py = uninstallVenvPython()
  const agentRoot = ACTIVE_PLOBI_ROOT

  // Fast JS-side fallback used when the agent venv is gone (lite client) or the
  // probe fails — the renderer still needs *something* to render options from.
  const fallback = () => ({
    plobi_home: PLOBI_HOME,
    agent_installed: isPlobiSourceRoot(agentRoot) && fileExists(py),
    gui_installed: true,
    source_built_artifacts: [],
    packaged_app_paths: [],
    userdata_dir: app.getPath('userData'),
    userdata_exists: true,
    platform: process.platform,
    probe: 'fallback'
  })

  if (!fileExists(py)) {
    return fallback()
  }

  return new Promise(resolve => {
    let stdout = ''
    let settled = false

    const done = value => {
      if (settled) {
        return
      }

      settled = true
      resolve(value)
    }

    try {
      const child = spawn(
        py,
        ['-m', 'plobi_cli.main', 'uninstall', '--gui-summary'],
        hiddenWindowsChildOptions({
          cwd: agentRoot,
          env: { ...process.env, PLOBI_HOME, NO_COLOR: '1' },
          stdio: ['ignore', 'pipe', 'ignore']
        })
      )

      child.stdout.on('data', chunk => {
        stdout += chunk.toString()
      })
      child.on('error', () => done(fallback()))
      child.on('exit', code => {
        if (code !== 0) {
          return done(fallback())
        }

        try {
          const line = stdout.trim().split('\n').filter(Boolean).pop() || '{}'
          const parsed = JSON.parse(line)
          // The app bundle the renderer would be removing on *this* machine,
          // resolved from the running exe (the Python probe only knows the
          // standard locations, not where THIS build actually runs from).
          parsed.running_app_path = resolveRemovableAppPath(process.execPath, process.platform, process.env)
          done(parsed)
        } catch {
          done(fallback())
        }
      })
      setTimeout(() => done(fallback()), 8000)
    } catch {
      done(fallback())
    }
  })
}

async function runDesktopUninstall(mode) {
  let uninstallArgs

  try {
    uninstallArgs = uninstallArgsForMode(mode)
  } catch (error) {
    return { ok: false, error: 'invalid-mode', message: error.message }
  }

  const venvPy = uninstallVenvPython()

  if (!fileExists(venvPy)) {
    return {
      ok: false,
      error: 'agent-missing',
      message: `Can't run the uninstaller: no Plobi agent venv at ${VENV_ROOT}.`
    }
  }

  // Interpreter choice (Finding 3): lite/full rmtree the venv that holds the
  // running python.exe. On Windows a running .exe is mandatory-locked, so the
  // rmtree must NOT be driven by the venv's own interpreter — use a system
  // Python with PYTHONPATH=<agentRoot> so `import plobi_cli` resolves from
  // source while the venv is torn down. gui-only doesn't touch the venv, so the
  // venv python is fine there. If no system Python exists (the Windows edge
  // case), fall back to the venv python — gui-only is unaffected; lite/full may
  // leave venv remnants the user can delete, which we log.
  let py = venvPy
  let pythonPath = null

  if (modeRemovesAgent(mode)) {
    const sysPy = findSystemPython()

    if (sysPy) {
      py = sysPy
      pythonPath = ACTIVE_PLOBI_ROOT
    } else if (IS_WINDOWS) {
      rememberLog(
        '[uninstall] no system Python found for lite/full on Windows; falling back ' +
          'to the venv python — venv files locked by the running interpreter may ' +
          'remain and need manual deletion.'
      )
    }
  }

  const appPath = resolveRemovableAppPath(process.execPath, process.platform, process.env)
  const removeBundle = shouldRemoveAppBundle(IS_PACKAGED, appPath) ? appPath : null

  // CRITICAL (Windows): tear down every backend the desktop owns and wait for
  // the venv shim to unlock BEFORE the cleanup script runs. lite/full delete
  // the venv, and even gui-only removes the install tree's GUI artifacts — a
  // live backend grandchild (gateway / pty / REPL) holding a mandatory file
  // lock would make the script's rmdir half-fail (#37532 for the update path).
  // Reuses the incident-hardened update teardown; no-op on macOS/Linux.
  try {
    await releaseBackendLock(ACTIVE_PLOBI_ROOT, 'uninstall')
  } catch (error) {
    rememberLog(`[uninstall] backend teardown errored (continuing): ${error.message}`)
  }

  const scriptArgs = {
    desktopPid: process.pid,
    pythonExe: py,
    pythonPath,
    agentRoot: ACTIVE_PLOBI_ROOT,
    uninstallArgs,
    appPath: removeBundle,
    plobiHome: PLOBI_HOME
  }

  let scriptPath
  let runner
  let runnerArgs

  try {
    if (IS_WINDOWS) {
      scriptPath = path.join(app.getPath('temp'), `plobi-uninstall-${Date.now()}.cmd`)
      fs.writeFileSync(scriptPath, buildWindowsCleanupScript(scriptArgs))
      runner = process.env.ComSpec || 'cmd.exe'
      runnerArgs = ['/c', scriptPath]
    } else {
      scriptPath = path.join(app.getPath('temp'), `plobi-uninstall-${Date.now()}.sh`)
      fs.writeFileSync(scriptPath, buildPosixCleanupScript(scriptArgs), { mode: 0o755 })
      runner = '/bin/bash'
      runnerArgs = [scriptPath]
    }
  } catch (error) {
    return { ok: false, error: 'script-write-failed', message: error.message }
  }

  try {
    const child = spawn(runner, runnerArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })

    child.unref()
  } catch (error) {
    return { ok: false, error: 'spawn-failed', message: error.message }
  }

  rememberLog(
    `[uninstall] launched detached cleanup (${mode}): ${scriptPath} ` +
      `(removesAgent=${modeRemovesAgent(mode)} removesUserData=${modeRemovesUserData(mode)} bundle=${removeBundle || 'none'})`
  )

  // Give the renderer a beat to show its "uninstalling…" state, then quit so
  // the venv python shim + app bundle unlock and the cleanup script can run.
  isQuittingForHandoff = true
  setTimeout(() => app.quit(), 800)

  return { ok: true, mode, willRemoveAppBundle: Boolean(removeBundle), scriptPath }
}

ipcMain.handle('plobi:uninstall:summary', async () => getUninstallSummary())
ipcMain.handle('plobi:uninstall:run', async (_event, payload) => {
  const mode = payload && typeof payload === 'object' ? payload.mode : payload

  return runDesktopUninstall(String(mode || ''))
})

// Download a VS Code Marketplace extension and return the raw color-theme JSON
// it contributes. No theme code is executed — we only read JSON from the .vsix.
ipcMain.handle('plobi:vscode-theme:fetch', async (_event, id) => fetchMarketplaceThemes(String(id || '')))

// Search the Marketplace for color-theme extensions (empty query = top installs).
ipcMain.handle('plobi:vscode-theme:search', async (_event, query) => searchMarketplaceThemes(String(query || ''), 20))

// ---------------------------------------------------------------------------
// plobi:// deep links (e.g. plobi://blueprint/morning-brief?time=08:00).
// A docs/dashboard "Send to App" button opens this URL; we route it into the
// running app's chat composer. Three delivery paths: macOS 'open-url',
// Win/Linux running-app 'second-instance' (argv), Win/Linux cold-start argv.
// ---------------------------------------------------------------------------
const PLOBI_PROTOCOL = 'plobi'
let _pendingDeepLink = null
let _rendererReadyForDeepLink = false

function _extractDeepLink(argv) {
  if (!Array.isArray(argv)) {
    return null
  }

  return argv.find(a => typeof a === 'string' && a.startsWith(`${PLOBI_PROTOCOL}://`)) || null
}

function handleDeepLink(url) {
  if (!url || typeof url !== 'string') {
    return
  }

  let parsed

  try {
    parsed = new URL(url)
  } catch {
    rememberLog(`[deeplink] ignoring malformed url: ${url}`)

    return
  }

  // plobi://blueprint/<key>?slot=val  -> host="blueprint", path="/<key>"
  const kind = parsed.hostname || ''
  const name = decodeURIComponent((parsed.pathname || '').replace(/^\//, ''))
  const params = {}
  parsed.searchParams.forEach((v, k) => {
    params[k] = v
  })
  const payload = { kind, name, params }

  if (!_rendererReadyForDeepLink || !mainWindow || mainWindow.isDestroyed()) {
    _pendingDeepLink = payload

    return
  }

  try {
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }

    mainWindow.focus()
    mainWindow.webContents.send('plobi:deep-link', payload)
    rememberLog(`[deeplink] delivered ${kind}/${name}`)
  } catch (err) {
    rememberLog(`[deeplink] delivery failed: ${err.message}`)
  }
}

// Renderer calls this (via IPC) once it has mounted its deep-link listener, so
// a link that arrived during boot/install is flushed exactly once.
ipcMain.handle('plobi:deep-link-ready', () => {
  _rendererReadyForDeepLink = true

  if (_pendingDeepLink) {
    const queued = _pendingDeepLink
    _pendingDeepLink = null
    handleDeepLink(
      `${PLOBI_PROTOCOL}://${queued.kind}/${encodeURIComponent(queued.name)}` +
        (Object.keys(queued.params).length ? '?' + new URLSearchParams(queued.params).toString() : '')
    )
  }

  return { ok: true }
})

function registerDeepLinkProtocol() {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      // Dev: register with the electron exec path + entry script so the OS can
      // relaunch us with the URL.
      app.setAsDefaultProtocolClient(PLOBI_PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient(PLOBI_PROTOCOL)
    }
  } catch (err) {
    rememberLog(`[deeplink] protocol registration failed: ${err.message}`)
  }
}

// Single-instance lock: deep links on a running app (Win/Linux) arrive as a
// second-instance argv. Without the lock a second `plobi://` launch spawns a
// whole new app instead of routing into the running one.
const _gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!_gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const url = _extractDeepLink(argv)

    if (url) {
      handleDeepLink(url)
    }

    // A second launch is the user asking for the app: bring back a window that
    // is parked in the tray (or gone), instead of leaving them staring at
    // nothing because the process was already alive.
    showMainWindow()
  })
}

// macOS delivers deep links via 'open-url' — register early (can fire before
// whenReady; handleDeepLink queues until the renderer is ready).
app.on('open-url', (event, url) => {
  event.preventDefault()
  handleDeepLink(url)
})

app.whenReady().then(() => {
  if (IS_MAC) {
    Menu.setApplicationMenu(buildApplicationMenu())
  } else {
    Menu.setApplicationMenu(null)
  }

  installMediaPermissions()
  registerMediaProtocol()
  // 插件界面的**独立 origin**（深档机制第三刀 · 规格 specs/plugin-sandbox.md §2.3）：
  // 插件的 `ui/` 产物从 `plobi-plugin://<插件目录名>/` 发出去（独立 origin ＋ 不可放宽的
  // CSP ＋ 路径不许跑出 `ui/` 那一格）⇒ 插件的界面碰不到宿主 DOM 与内存。
  // 插件目录在两处：随包那份（装机态＝resources 里的 `plugins/`，源码态＝仓里的
  // `plugins/`）与用户那份（`$PLOBI_HOME/plugins`，只有源码态认）。
  // 认哪些根、谁优先由 `pluginRoots()` 定（纯函数，见 `electron/plugin-protocol.ts`）：
  // 装机态只认 `resourcesPath/plugins`；源码态 `$PLOBI_HOME/plugins` 压在仓里那份上面。
  // `app.isPackaged`（这里折成 `IS_PACKAGED`）就在这一层读，纯函数里不碰 electron。
  registerPluginProtocol(
    pluginRoots({
      packaged: IS_PACKAGED,
      resourcesPath: process.resourcesPath,
      plobiHome: PLOBI_HOME,
      repoPluginsDir: path.resolve(APP_ROOT, '..', '..', 'plugins')
    })
  )
  installEmbedReferer()
  registerDeepLinkProtocol()
  ensureWslWindowsFonts()
  configureSpellChecker()
  registerPowerResumeListeners()
  createWindow({ hidden: START_HIDDEN })
  createTray()

  // Keep the OS launcher in sync with the persisted preference on every launch:
  // a Startup script deleted by hand while the toggle is still ON comes back.
  syncAutostartArtifacts(readShellSettingsState().openAtLogin)

  // Win/Linux cold start: the launching plobi:// URL is in our own argv.
  const _coldStartLink = _extractDeepLink(process.argv)

  if (_coldStartLink) {
    handleDeepLink(_coldStartLink)
  }

  app.on('activate', () => {
    // Recreate the primary window if it's gone, otherwise raise it — including
    // when it is parked in the tray, so a dock click/taskbar click is the same
    // gesture as the tray menu item. Guarded on mainWindow directly (not just
    // total window count) so it still restores the main window when only
    // secondary session windows remain open.
    showMainWindow()
  })
})

// Seed Chromium's spellchecker with the system locale (falling back to en-US).
// On macOS Electron uses the native spellchecker which ignores this list, but
// on Windows/Linux Chromium downloads Hunspell dictionaries on demand and
// won't enable any without an explicit language.
function configureSpellChecker() {
  try {
    const defaultSession = session.defaultSession

    if (!defaultSession || typeof defaultSession.setSpellCheckerLanguages !== 'function') {
      return
    }

    const available = defaultSession.availableSpellCheckerLanguages || []
    const locale = (app.getLocale && app.getLocale()) || 'en-US'
    const candidates = [locale, locale.split('-')[0], 'en-US', 'en']
    const chosen = candidates.find(lang => available.includes(lang)) || 'en-US'

    defaultSession.setSpellCheckerLanguages([chosen])
  } catch (error) {
    rememberLog(`Spellchecker setup failed: ${error.message}`)
  }
}

// ─── Hand the machine's proxy back on quit (WP-EGRESS-ROUTING) ──────────────
// 判据与落点都在 `egress-proxy.ts`（那一族带反例件），这里只留一次调用：
// `before-quit` 往下就是 `taskkill /T /F`，后端、引擎与看门狗同一瞬间没命，
// 没人再有机会把系统代理交还——机器会指着那个死端口，每个读系统代理的应用都报「没网」。
function restoreSystemProxyOnQuit(): void {
  // WP-QUIT-CLEAN (11-05): handing the registry back is only half of it. The two detached helpers
  // survive this process by design (their spawners are intentionally dead pids), so nothing here
  // can stop them — and both would undo the hand-back: the watchdog's `taken-over` rule puts the
  // takeover straight back within one 20s tick, and the perpetual proxy guard stays alive forever
  // with a pid file naming a dead pid. `releaseEgressOnQuit` does the registry write it always did
  // and drops a timestamped quit marker that each helper checks against its own start time.
  releaseEgressOnQuit(rememberLog, egressRuntimeDir(PLOBI_HOME))
}

app.on('before-quit', () => {
  // Any quit path — tray "Quit Plobi", the macOS app menu, an updater
  // hand-off — must be able to close windows for real. Flipping this here (not
  // only in the tray handler) means the close handler can never turn a quit
  // into a hide and strand an unquittable headless process.
  isQuittingByUser = true

  // Give the machine its internet back before the tree-kill below takes the engine
  // (and any chance to restore the system proxy) with it.
  restoreSystemProxyOnQuit()

  // No timer may outlive the app it polls for.
  stopQuotaAppsPolling()

  // Drop the notification-area icon explicitly so a Windows shell can't keep
  // painting a dead tray entry.
  if (tray) {
    try {
      tray.destroy()
    } catch {
      void 0
    }

    tray = null
  }

  // The always-on-top overlay isn't a "real" app window; close it so a stray
  // pet can't keep the process alive or float over a quit app.
  closePetOverlay()

  // Quitting mid-install should stop the installer, not orphan it.
  if (bootstrapAbortController) {
    try {
      bootstrapAbortController.abort()
    } catch {
      void 0
    }
  }

  if (desktopLogFlushTimer) {
    clearTimeout(desktopLogFlushTimer)
    desktopLogFlushTimer = null
  }

  flushDesktopLogBufferSync()
  closePreviewWatchers()

  // Kill open PTYs before environment teardown to avoid the node-pty#904
  // ThreadSafeFunction SIGABRT race.
  for (const id of [...terminalSessions.keys()]) {
    disposeTerminalSession(id)
  }

  stopBackendChild(plobiProcess)
  stopAllPoolBackends()

  if (chatlogChild) {
    chatlogTeardownByUs = true
    stopBackendChild(chatlogChild)
    chatlogChild = null
  }

  for (const [appId, child] of [...bezelChildren.entries()]) {
    stopBackendChild(child)
    clearBezelChild(appId)
  }

  // magpie is the vendor layer behind the quota legs: it goes down with us.
  // The watchdog goes first — a restart it had in flight would otherwise spawn
  // the gateway again on the way out.
  stopMagpieWatchdog()
  stopMagpieSidecar()
})

app.on('window-all-closed', () => {
  // macOS convention: keep the process alive in the Dock when the user closes
  // the last window. Windows/Linux now do the same, because the tray (and the
  // backend it keeps alive) has to outlive the window — closing the window
  // hides it, so reaching here at all means the window was really destroyed.
  //
  // The exception is a hand-off to a detached updater / swap / uninstall
  // script: the process MUST exit so the script can replace or remove the
  // bundle and relaunch — without this the script's PID-wait spins to its full
  // timeout and the user is left with an invisible app (or an uninstall that
  // appears to do nothing). An explicit user quit must also really quit.
  if (shouldQuitOnAllWindowsClosed({ isMac: IS_MAC, isQuittingByUser, isQuittingForHandoff, hasTray: Boolean(tray) })) {
    app.quit()
  }
})
