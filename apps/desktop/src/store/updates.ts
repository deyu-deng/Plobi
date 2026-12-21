/**
 * Desktop self-update store. Tracks distance from the configured branch,
 * surfaces it as an ambient pill, and orchestrates the apply flow.
 */

import { atom } from 'nanostores'

import type {
  DesktopReleaseInfo,
  DesktopReleaseInstallResult,
  DesktopUpdateApplyOptions,
  DesktopUpdateApplyResult,
  DesktopUpdateProgress,
  DesktopUpdateStage,
  DesktopUpdateStatus,
  DesktopVersionInfo
} from '@/global'
import { translateNow } from '@/i18n'
import { persistString, storedString } from '@/lib/storage'
import { checkPlobiUpdate, getActionStatus, updatePlobi } from '@/plobi'
import { dismissNotification, notify } from '@/store/notifications'
import { $connection } from '@/store/session'
import type { BackendUpdateCheckResponse } from '@/types/plobi'

export interface UpdateApplyState {
  applying: boolean
  stage: DesktopUpdateStage
  message: string
  percent: number | null
  error: string | null
  /** When the stage is 'manual': the exact command the user should run
   *  (CLI install with no staged updater). */
  command: string | null
  log: readonly { stage: DesktopUpdateStage; message: string; at: number }[]
}

const IDLE: UpdateApplyState = {
  applying: false,
  stage: 'idle',
  message: '',
  percent: null,
  error: null,
  command: null,
  log: []
}

export const $desktopVersion = atom<DesktopVersionInfo | null>(null)
export const $updateApply = atom<UpdateApplyState>(IDLE)

/** The newest published desktop build (and whether it is newer than ours). */
export const $desktopRelease = atom<DesktopReleaseInfo | null>(null)
/** True while the one-click install is running (the app quits at the end). */
export const $releaseInstalling = atom<boolean>(false)
export const $updateChecking = atom<boolean>(false)
export const $updateOverlayOpen = atom<boolean>(false)
export const $updateStatus = atom<DesktopUpdateStatus | null>(null)

// Client and backend are independently updatable; each keeps its own state.
export const $backendUpdateStatus = atom<DesktopUpdateStatus | null>(null)
export const $backendUpdateApply = atom<UpdateApplyState>(IDLE)
export const $backendUpdateChecking = atom<boolean>(false)

export type UpdateTarget = 'client' | 'backend'
export const $updateOverlayTarget = atom<UpdateTarget>('client')

/**
 * 这一轮更新是谁发起的。错误态上那个「重试」必须重跑**同一件事**——把装壳
 * 的失败丢去重跑 checkout 的更新，等于把用户推到另一条路上。
 */
export type UpdateSource = 'checkout' | 'backend' | 'release'
export const $updateSource = atom<UpdateSource>('checkout')

export const setUpdateOverlayOpen = (open: boolean) => $updateOverlayOpen.set(open)

export const openUpdateOverlayFor = (target: UpdateTarget) => {
  $updateOverlayTarget.set(target)
  $updateOverlayOpen.set(true)
  void (target === 'backend' ? checkBackendUpdates() : checkUpdates())
}

export const resetUpdateApplyState = () => {
  $updateApply.set(IDLE)
  $backendUpdateApply.set(IDLE)
}

const UPDATE_TOAST_ID = 'desktop-update-available'
// Time-based snooze instead of per-sha dismissal: this repo lands ~100 commits
// a day, so a "don't show this exact sha again" guard re-popped the toast on
// every new commit. We instead suppress the toast for a cooldown window that
// (re)starts whenever the user closes it.
const UPDATE_TOAST_SNOOZE_KEY = 'plobi:update-toast-snooze-until'
const UPDATE_TOAST_COOLDOWN_MS = 24 * 60 * 60 * 1000

function snoozeUpdateToast(): void {
  persistString(UPDATE_TOAST_SNOOZE_KEY, String(Date.now() + UPDATE_TOAST_COOLDOWN_MS))
}

function isUpdateToastSnoozed(): boolean {
  const until = Number(storedString(UPDATE_TOAST_SNOOZE_KEY) || 0)

  return Number.isFinite(until) && Date.now() < until
}

// Must match tui_gateway's DESKTOP_BACKEND_CONTRACT that this build was written
// against. The backend reports its own value in session runtime info; a lower
// value (or none — a pre-GUI checkout) means GUI<->backend skew.
// v2: requires the file.attach RPC (remote-gateway non-image file upload).
const REQUIRED_BACKEND_CONTRACT = 2
const SKEW_TOAST_ID = 'backend-contract-skew'
// The contract check runs on every session.resume (applyRuntimeInfo), so
// without a snooze the warning re-popped on every thread the user opened, even
// right after they closed it. Mirror the update toast: persist a cooldown when
// the user dismisses it. It still reminds again after the window if the backend
// is still behind, and clears immediately once the backend catches up.
const SKEW_TOAST_SNOOZE_KEY = 'plobi:backend-skew-toast-snooze-until'
const SKEW_TOAST_COOLDOWN_MS = 24 * 60 * 60 * 1000

function snoozeSkewToast(): void {
  persistString(SKEW_TOAST_SNOOZE_KEY, String(Date.now() + SKEW_TOAST_COOLDOWN_MS))
}

function isSkewToastSnoozed(): boolean {
  const until = Number(storedString(SKEW_TOAST_SNOOZE_KEY) || 0)

  return Number.isFinite(until) && Date.now() < until
}

const RELEASE_TOAST_ID = 'desktop-release-available'
// 一个版本号一辈子只该被打扰一次 —— 但「一次」是**这一版**的事，不是「这个
// 进程」的事：用户没看见（关机了、没在看）就得下次开机还提醒他。所以「已看过」
// 记在**版本号**上、且**用户关掉那一声时才记**；同一个进程里同一个号最多响一次
// （别每 30 分钟响一遍），出了新号才再响。
const RELEASE_TOAST_SEEN_KEY = 'plobi:release-toast-seen-version'
const releaseToastShown = new Set<string>()

/**
 * 有新版的桌面端时响一声。分支更新那把尺用冷却窗口，是因为 main 一天能落
 * 上百笔；发布物不会——一个版本号值得被打扰一次，不值得被打扰一百次。
 */
export function maybeNotifyDesktopRelease(release: DesktopReleaseInfo | null): void {
  if (!release?.newer || !release.latest) {
    return
  }

  if ($releaseInstalling.get()) {
    return
  }

  if (releaseToastShown.has(release.latest)) {
    return
  }

  if (storedString(RELEASE_TOAST_SEEN_KEY) === release.latest) {
    return
  }

  releaseToastShown.add(release.latest)

  notify({
    action: {
      label: translateNow('notifications.updatePlobi'),
      onClick: () => {
        persistString(RELEASE_TOAST_SEEN_KEY, release.latest)
        openUpdateOverlayFor('client')
      }
    },
    durationMs: 0,
    icon: 'gift',
    id: RELEASE_TOAST_ID,
    kind: 'info',
    message: translateNow('settings.about.updateReadyVersion', release.latest),
    onDismiss: () => persistString(RELEASE_TOAST_SEEN_KEY, release.latest),
    title: translateNow('notifications.updateReadyTitle')
  })
}

const INSTALL_METHOD_TOAST_ID = 'install-method-not-supported'
// Same time-based snooze pattern as the update/skew toasts: the warning is
// re-derived from every session.info (session.create/resume/activate all
// route through applyRuntimeInfo), so without a snooze it would re-pop on
// every session switch even right after the user dismissed it.
const INSTALL_METHOD_TOAST_SNOOZE_KEY = 'plobi:install-method-toast-snooze-until'
const INSTALL_METHOD_TOAST_COOLDOWN_MS = 24 * 60 * 60 * 1000

function snoozeInstallMethodToast(): void {
  persistString(INSTALL_METHOD_TOAST_SNOOZE_KEY, String(Date.now() + INSTALL_METHOD_TOAST_COOLDOWN_MS))
}

function isInstallMethodToastSnoozed(): boolean {
  const until = Number(storedString(INSTALL_METHOD_TOAST_SNOOZE_KEY) || 0)

  return Number.isFinite(until) && Date.now() < until
}

/**
 * Guard against a desktop GUI talking to a backend that predates its contract
 * (e.g. a bb/gui-built app pointed at a `main` checkout). Rather than failing
 * cryptically downstream, surface a warning with a one-click align that runs
 * the normal update flow (which self-heals to the right branch).
 *
 * Runs on every session open; closing the toast snoozes it for a cooldown so it
 * doesn't nag on every thread switch.
 */
export function reportBackendContract(contract: number | undefined): void {
  // Single-installer builds bundle the matching backend, and older/minimal
  // status payloads may omit the field altogether. Only warn on an explicit
  // numeric contract version that is behind REQUIRED_BACKEND_CONTRACT.
  if (typeof contract !== 'number' || !Number.isFinite(contract)) {
    dismissNotification(SKEW_TOAST_ID)

    return
  }

  if (contract >= REQUIRED_BACKEND_CONTRACT) {
    dismissNotification(SKEW_TOAST_ID)
    // Backend caught up — forget any prior snooze so a future regression warns
    // immediately rather than staying silent for the rest of the window.
    persistString(SKEW_TOAST_SNOOZE_KEY, null)

    return
  }

  if (isSkewToastSnoozed()) {
    return
  }

  notify({
    action: {
      label: translateNow('notifications.updatePlobi'),
      onClick: () => {
        snoozeSkewToast()
        void applyBackendUpdate()
      }
    },
    durationMs: 0,
    id: SKEW_TOAST_ID,
    kind: 'warning',
    message: translateNow('notifications.backendOutOfDateMessage'),
    onDismiss: () => snoozeSkewToast(),
    title: translateNow('notifications.backendOutOfDateTitle')
  })
}

export function reportInstallMethodWarning(message: string | undefined): void {
  if (!message) {
    dismissNotification(INSTALL_METHOD_TOAST_ID)

    return
  }

  if (isInstallMethodToastSnoozed()) {
    return
  }

  notify({
    durationMs: 0,
    id: INSTALL_METHOD_TOAST_ID,
    kind: 'warning',
    message,
    onDismiss: () => snoozeInstallMethodToast(),
    title: translateNow('notifications.installMethodUnsupportedTitle')
  })
}

/**
 * Fire a toast when an update is available, at most once per cooldown window.
 * Closing the toast — dismissing it or opening the updates window from it —
 * (re)starts the cooldown, so a busy upstream branch doesn't re-spam the user
 * on every new commit. The snooze is persisted, so it survives relaunches too.
 */
export function maybeNotifyUpdateAvailable(status: DesktopUpdateStatus | null) {
  if (!status || status.supported === false || status.error || !status.targetSha) {
    return
  }

  if ((status.behind ?? 0) <= 0) {
    return
  }

  if (isUpdateToastSnoozed()) {
    return
  }

  if ($updateApply.get().applying) {
    return
  }

  const behind = status.behind ?? 0

  notify({
    action: {
      label: translateNow('notifications.seeWhatsNew'),
      onClick: () => {
        snoozeUpdateToast()
        openUpdatesWindow()
      }
    },
    durationMs: 0,
    icon: 'gift',
    id: UPDATE_TOAST_ID,
    kind: 'info',
    message: translateNow('notifications.updateReadyMessage', behind),
    onDismiss: () => snoozeUpdateToast(),
    title: translateNow('notifications.updateReadyTitle')
  })
}

export function openUpdatesWindow(): void {
  openUpdateOverlayFor(isRemoteMode() ? 'backend' : 'client')
}

/**
 * Start applying the available update for the active target right away. Opens
 * the updates overlay first so the user sees apply progress (the overlay
 * renders ApplyingView once `applying` flips true), then kicks off the install.
 * Used by the "Update now" affordance on the About panel, which would otherwise
 * only be able to open the changelog overlay.
 */
export function startActiveUpdate(): void {
  const target: UpdateTarget = isRemoteMode() ? 'backend' : 'client'
  $updateOverlayTarget.set(target)
  $updateOverlayOpen.set(true)
  void (target === 'backend' ? applyBackendUpdate() : applyUpdates())
}

/** Re-read the running app's version from the Electron main process and
 *  publish it on `$desktopVersion`. Called when the About panel mounts, the
 *  update flow finishes, and the window regains focus, so the About text
 *  stays in sync with the just-installed binary instead of frozen at the
 *  value captured at first-load. */
export async function refreshDesktopVersion(): Promise<DesktopVersionInfo | null> {
  if (typeof window === 'undefined') {
    return null
  }

  // Best-effort UI sync: callers (checkUpdates, startUpdatePoller, window
  // focus handler) all kick this off with `void refreshDesktopVersion()`,
  // so any rejection from the IPC bridge (e.g. main process shutting down
  // mid-reload, or the bridge not yet ready on first paint) would surface
  // as an unhandled promise rejection in the renderer. Swallow it.
  try {
    const next = await window.plobiDesktop?.getVersion?.()

    if (next) {
      $desktopVersion.set(next)
    }

    return next ?? null
  } catch {
    return null
  }
}

function isRemoteMode(): boolean {
  return $connection.get()?.mode === 'remote'
}

function mapBackendCheck(res: BackendUpdateCheckResponse): DesktopUpdateStatus {
  const behind = res.behind ?? 0

  return {
    supported: res.can_apply,
    message: res.message ?? undefined,
    updateAvailable: res.update_available,
    // 通道决定了 behind 怎么读：release 通道下它是「有没有新版」的 0/1，
    // 拿去当提交数会写出「落后 1 个提交」这种假话。
    channel: res.channel === 'git' ? 'git' : 'release',
    behind: behind > 0 ? behind : 0,
    targetSha: res.update_available ? `backend:${res.current_version}` : undefined,
    commits: res.commits,
    fetchedAt: Date.now()
  }
}

export async function checkBackendUpdates(): Promise<DesktopUpdateStatus | null> {
  if (!isRemoteMode() || $backendUpdateChecking.get()) {
    return $backendUpdateStatus.get()
  }

  $backendUpdateChecking.set(true)

  try {
    const status = mapBackendCheck(await checkPlobiUpdate(true))
    $backendUpdateStatus.set(status)
    maybeNotifyUpdateAvailable(status)

    return status
  } catch (error) {
    const fallback: DesktopUpdateStatus = {
      supported: $backendUpdateStatus.get()?.supported ?? true,
      error: 'check-failed',
      message: error instanceof Error ? error.message : String(error),
      fetchedAt: Date.now()
    }

    $backendUpdateStatus.set(fallback)

    return fallback
  } finally {
    $backendUpdateChecking.set(false)
  }
}

export async function checkUpdates(): Promise<DesktopUpdateStatus | null> {
  const bridge = window.plobiDesktop?.updates

  if (!bridge || $updateChecking.get()) {
    return $updateStatus.get()
  }

  $updateChecking.set(true)

  try {
    const status = await bridge.check()
    $updateStatus.set(status)
    maybeNotifyUpdateAvailable(status)
    void refreshDesktopVersion()

    return status
  } catch (error) {
    const previous = $updateStatus.get()

    const fallback: DesktopUpdateStatus = {
      supported: previous?.supported ?? true,
      branch: previous?.branch,
      error: 'check-failed',
      message: error instanceof Error ? error.message : String(error),
      fetchedAt: Date.now()
    }

    $updateStatus.set(fallback)

    return fallback
  } finally {
    $updateChecking.set(false)
  }
}

/**
 * 「有没有新版的桌面端」——和 `checkUpdates`（后端 checkout 离 origin/main
 * 多远）是两件事：这一条问的是**壳**，也就是用户眼前这个程序。
 */
export async function checkDesktopRelease(): Promise<DesktopReleaseInfo | null> {
  const bridge = window.plobiDesktop?.updates

  if (!bridge?.releaseCheck) {
    return $desktopRelease.get()
  }

  try {
    const info = await bridge.releaseCheck()
    $desktopRelease.set(info)
    maybeNotifyDesktopRelease(info)

    return info
  } catch {
    return $desktopRelease.get()
  }
}

/**
 * 装壳这一路，renderer 最多陪多久。
 *
 * main 侧的下载是「source × attempt」双层循环（每个 attempt 各有 30 分钟超时），
 * 失败时先写 `download: fail` 再跑下一个 attempt ⇒ `stage:'error'` 那条终态
 * **迟迟不来**，IPC promise 一直 pending ⇒ 谁也没复位 `$releaseInstalling` ⇒
 * 按钮上的圈永远转下去（11-23，tkt_505d77d2a4e3 / WP-UPDATE-SPINNER-UNSTUCK）。
 *
 * 所以 renderer 这边自己兜底：**这么久里下载的字节数一动不动**就算它卡死了。
 * 400 MB 的包 1% 是 4 MB —— 十分钟连 4 MB 都没下到的连接，基本等于死了。
 */
export const RELEASE_INSTALL_STALL_MS = 10 * 60 * 1000

let releaseInstallWatchdog: ReturnType<typeof setTimeout> | null = null
/**
 * 第几轮装壳。每轮 `installDesktopRelease()` 领一个号 ⇒ 上一轮那个迟迟不结算的
 * promise 回来时，不许再动这一轮的状态。
 */
let releaseInstallGeneration = 0
/**
 * 上一次看到的下载百分比。`undefined` = 还没见过任何进度。
 *
 * main 每 500ms 报一次下载进度（`electron/desktop-release.ts`），报的是**同一个
 * 文件的大小**：卡死的 attempt 里，这个数字一动不动地刷屏。所以「有进度事件」
 * 不等于「有进展」——只有 percent 变了才算。
 */
let lastReleasePercent: number | null | undefined = undefined
/**
 * 兜底已经判死过一轮（promise 还 pending，但界面已经放人走了）。这时迟到的
 * 非终态进度不许把「正在升级」复活——用户已经能点了。
 */
let releaseInstallAborted = false

function clearReleaseInstallWatchdog(): void {
  if (releaseInstallWatchdog !== null) {
    clearTimeout(releaseInstallWatchdog)
    releaseInstallWatchdog = null
  }
}

/**
 * 装壳卡死了 ⇒ 用户有权脱离转圈。
 *
 * main 那边可能还在闷头重试（每个 attempt 各 30 分钟），但界面不能因为**它**
 * 还没说话就把用户锁在一个转不完的圈里：这一刀只管 renderer 的兜底。
 */
function armReleaseInstallWatchdog(generation: number): void {
  clearReleaseInstallWatchdog()

  releaseInstallWatchdog = setTimeout(() => {
    releaseInstallWatchdog = null

    // 已经不是装壳这一路了（结算过了／用户改跑了别的更新）⇒ 不许越权改状态。
    if (generation !== releaseInstallGeneration || !$releaseInstalling.get() || $updateSource.get() !== 'release') {
      return
    }

    $releaseInstalling.set(false)
    releaseInstallAborted = true
    $updateApply.set({
      ...IDLE,
      applying: false,
      stage: 'error',
      error: 'install-stalled',
      message: translateNow('updates.errorBody')
    })
  }, RELEASE_INSTALL_STALL_MS)
}

/** 记一次「下载真的动了吗」。动了就把兜底时钟重新起算。 */
function noteReleaseInstallProgress(percent: number | null): void {
  if (!$releaseInstalling.get()) {
    return
  }

  // `percent: null` 是日志行，不是进度（main 侧算不出总量时才这样）⇒
  // 既不给兜底续命，也不改判据。
  if (percent === null) {
    return
  }

  // 同一个数字又来一遍 ⇒ 字节没动 ⇒ 不许给它续命。
  if (lastReleasePercent !== undefined && percent === lastReleasePercent) {
    return
  }

  lastReleasePercent = percent
  armReleaseInstallWatchdog(releaseInstallGeneration)
}

/**
 * 一步升级：下载新版的安装包 → 退出 → helper 装壳 ＋ 把后端带到同一个 tag
 * → 拉起来。壳与后端落在**同一个版本号**上（裁定 208）。
 *
 * 这条路自己管进度：主进程发来的 'fetch'／'restart' 会被 `ingestProgress`
 * 吃进 `$updateApply`（弹层据此显示「下载中…／正在重启 Plobi…」），但从
 * 点下去到第一条进度到达之间还有一段空窗，所以这里先自己占住 'fetch'。
 */
export async function installDesktopRelease(): Promise<DesktopReleaseInstallResult> {
  const bridge = window.plobiDesktop?.updates

  if (!bridge?.releaseInstall) {
    return { ok: false, reason: 'unavailable' }
  }

  $releaseInstalling.set(true)
  dismissNotification(RELEASE_TOAST_ID)
  $updateSource.set('release')
  // 这一次安装自己的百分比起算：上一次安装留下的数字不能拿来判这一次。
  lastReleasePercent = undefined
  releaseInstallAborted = false
  // 领一个新号：上一轮那个迟迟不结算的 promise 回来时，不许再动这一轮的状态。
  releaseInstallGeneration += 1
  const generation = releaseInstallGeneration

  armReleaseInstallWatchdog(generation)
  $updateApply.set({
    ...IDLE,
    applying: true,
    stage: 'fetch',
    message: translateNow('settings.about.downloadingUpdate')
  })

  try {
    const result = await bridge.releaseInstall()

    // 上一轮（已被兜底判死、或者用户已经改跑了别的更新）的迟到结果 ⇒ 丢掉。
    if (generation !== releaseInstallGeneration) {
      return result
    }

    if (!result.ok) {
      // 装不成就是装不成：落在可关闭的错误态上，不留一个转不出来的圈。
      $updateApply.set({
        ...IDLE,
        applying: false,
        stage: 'error',
        error: 'apply-failed',
        message: result.message ?? translateNow('updates.errorBody')
      })
      $releaseInstalling.set(false)
      clearReleaseInstallWatchdog()

      return result
    }

    // 成功：主进程已经拉起 helper，400ms 后退出应用；'restart' 那条进度由
    // `ingestProgress` 落到 `$updateApply`，弹层停在「正在重启」。
    //
    // 成功路径**不复位** `$releaseInstalling`：这一次应用是要退出的，把「正在装」
    // 说成失败是撒谎。真正让圈收掉的是那条 'restart' 终态（见 `ingestProgress`）。
    clearReleaseInstallWatchdog()

    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)

    if (generation === releaseInstallGeneration) {
      $updateApply.set({ ...IDLE, applying: false, stage: 'error', error: 'apply-failed', message })
      $releaseInstalling.set(false)
      clearReleaseInstallWatchdog()
    }

    return {
      ok: false,
      reason: 'install-failed',
      message
    }
  }
}

export async function applyUpdates(opts: DesktopUpdateApplyOptions = {}): Promise<DesktopUpdateApplyResult> {
  const bridge = window.plobiDesktop?.updates

  if (!bridge) {
    return { ok: false, error: 'unavailable', message: 'Desktop bridge unavailable.' }
  }

  dismissNotification(UPDATE_TOAST_ID)
  $updateSource.set('checkout')
  $updateApply.set({ ...IDLE, applying: true, stage: 'prepare', message: 'Starting update…' })

  try {
    const result = await bridge.apply(opts)

    // CLI install with no staged updater: not an error — the user just runs
    // `plobi update` themselves. Land on a dedicated manual state so the
    // overlay shows the command + copy button instead of a dead retry loop.
    if (result?.manual) {
      $updateApply.set({
        ...IDLE,
        applying: false,
        stage: 'manual',
        message: result.command ?? 'plobi update',
        command: result.command ?? 'plobi update'
      })

      return result
    }

    // A detached relauncher took over (macOS bundle swap / Linux re-exec): the
    // app is about to quit and reopen, so hold the "Restarting…" view until it
    // does. Every other resolved outcome MUST land on a terminal, closeable
    // state: the apply IPC resolves here, but the progress stream may have left
    // us on a non-terminal stage (e.g. 'done'/'rebuild'), which renders as a
    // spinner with no close button — the exact hang this guards against.
    // Linux GUI/backend skew (#45205): the backend was updated but the running
    // desktop app PACKAGE was not changed (AppImage/.deb/.rpm). We must NOT tell
    // the user "the new version loads next launch" — that's false; this packaged
    // shell keeps running old GUI code against the new backend. Land on the
    // dedicated, closeable guiSkew terminal state telling them to update/reinstall
    // the desktop app.
    if (result?.guiSkew) {
      $updateApply.set({
        ...IDLE,
        applying: false,
        stage: 'guiSkew',
        message: result.message ?? translateNow('updates.guiSkewBody')
      })

      return result
    }

    // Backend updated but the app couldn't auto-relaunch (e.g. the rebuilt
    // sandbox helper isn't launchable): keep a closeable manual-restart state so
    // the user keeps a working window instead of a dead app or a stuck spinner.
    if (result?.ok && result?.manualRestart) {
      $updateApply.set({
        ...IDLE,
        applying: false,
        stage: 'manual',
        message: result.message ?? translateNow('updates.manualPickedUp')
      })

      return result
    }

    if (!result?.handedOff) {
      if (result?.ok) {
        // Updated, but couldn't relaunch in place (AppImage / dev run). Dismiss
        // the overlay and let the user know the new version loads next launch
        // rather than stranding them on an un-closeable spinner.
        setUpdateOverlayOpen(false)
        resetUpdateApplyState()
        notify({
          durationMs: 8000,
          id: UPDATE_TOAST_ID,
          kind: 'success',
          message: translateNow('updates.manualPickedUp'),
          // No action button here, but it's still update-lifecycle news — keep
          // it with the other update toasts instead of the ambient bottom-right
          // stack.
          placement: 'default',
          title: translateNow('updates.allSetTitle')
        })
      } else {
        $updateApply.set({
          ...$updateApply.get(),
          applying: false,
          stage: 'error',
          error: result?.error ?? 'apply-failed',
          message: result?.message ?? translateNow('updates.errorBody')
        })
      }
    }

    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    $updateApply.set({ ...$updateApply.get(), applying: false, stage: 'error', error: 'apply-failed', message })

    return { ok: false, error: 'apply-failed', message }
  }
}

const BACKEND_RETURN_POLL_MS = 1500
const BACKEND_RETURN_MAX_ATTEMPTS = 40

async function waitForBackendReturn(): Promise<boolean> {
  for (let attempt = 0; attempt < BACKEND_RETURN_MAX_ATTEMPTS; attempt += 1) {
    await new Promise(resolve => globalThis.setTimeout(resolve, BACKEND_RETURN_POLL_MS))

    try {
      await checkPlobiUpdate()

      return true
    } catch {
      continue
    }
  }

  return false
}

function finishBackendApply(returned: boolean): DesktopUpdateApplyResult {
  if (returned) {
    $backendUpdateApply.set(IDLE)
    setUpdateOverlayOpen(false)
    void checkBackendUpdates()

    return { ok: true, message: 'Backend update applied.' }
  }

  $backendUpdateApply.set({
    ...$backendUpdateApply.get(),
    applying: false,
    stage: 'error',
    error: 'apply-failed',
    message: translateNow('updates.applyStatus.noReturn')
  })

  return { ok: false, error: 'apply-failed', message: 'Backend did not come back online.' }
}

function ingestBackendActionStatus(status: Awaited<ReturnType<typeof getActionStatus>>): void {
  const current = $backendUpdateApply.get()

  const log = status.lines
    .filter(line => line.trim().length > 0)
    .map(line => ({ at: Date.now(), message: line, stage: current.stage }))
    .slice(-50)

  const latest = log.at(-1)?.message

  if (log.length === 0 && !latest) {
    return
  }

  $backendUpdateApply.set({
    ...current,
    log,
    message: latest ?? current.message
  })
}

export async function applyBackendUpdate(): Promise<DesktopUpdateApplyResult> {
  dismissNotification(UPDATE_TOAST_ID)
  $updateSource.set('backend')
  $backendUpdateApply.set({
    ...IDLE,
    applying: true,
    stage: 'prepare',
    message: translateNow('updates.applyStatus.preparing')
  })

  try {
    const started = await updatePlobi()

    if (!started.ok) {
      const message = (started as { message?: string }).message || translateNow('updates.applyStatus.notAvailable')
      const command = (started as { update_command?: string }).update_command || 'plobi update'
      $backendUpdateApply.set({ ...IDLE, applying: false, stage: 'manual', message, command })

      return { ok: false, error: 'manual', manual: true, message, command }
    }

    $backendUpdateApply.set({
      ...IDLE,
      applying: true,
      stage: 'pull',
      message: translateNow('updates.applyStatus.pulling')
    })

    let last: Awaited<ReturnType<typeof getActionStatus>> | null = null

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise(resolve => globalThis.setTimeout(resolve, 1500))

      try {
        last = await getActionStatus(started.name, 200)
        ingestBackendActionStatus(last)
      } catch {
        // The dashboard restarts mid-update, dropping this connection — expected, not a failure.
        $backendUpdateApply.set({
          ...$backendUpdateApply.get(),
          applying: true,
          stage: 'restart',
          message: translateNow('updates.applyStatus.restarting')
        })

        return finishBackendApply(await waitForBackendReturn())
      }

      if (last && !last.running) {
        break
      }
    }

    const ok = !!last && (last.exit_code ?? 1) === 0

    if (ok) {
      $backendUpdateApply.set({
        ...$backendUpdateApply.get(),
        applying: true,
        stage: 'restart',
        message: translateNow('updates.applyStatus.restarting')
      })

      return finishBackendApply(await waitForBackendReturn())
    }

    $backendUpdateApply.set({
      ...$backendUpdateApply.get(),
      applying: false,
      stage: 'error',
      error: 'apply-failed',
      message: translateNow('updates.applyStatus.failed')
    })

    return { ok: false, error: 'apply-failed', message: 'Backend update failed.' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    $backendUpdateApply.set({
      ...$backendUpdateApply.get(),
      applying: false,
      stage: 'error',
      error: 'apply-failed',
      message
    })

    return { ok: false, error: 'apply-failed', message }
  }
}

function ingestProgress(payload: DesktopUpdateProgress): void {
  const current = $updateApply.get()
  const log = [...current.log, { stage: payload.stage, message: payload.message, at: payload.at }].slice(-50)

  const terminal =
    payload.stage === 'error' ||
    payload.stage === 'restart' ||
    payload.stage === 'manual' ||
    payload.stage === 'guiSkew'

  // 装壳已经被判死（兜底复位过）⇒ 迟到的进度不许把它复活成「还在装」。
  if (releaseInstallAborted && !terminal) {
    return
  }

  if (terminal) {
    // 终态 = 这一轮装壳结束了 ⇒ 「正在升级」的圈必须当场收掉。
    //
    // 改前这条路径只动 `$updateApply`（`applying: !terminal` ⇒ false），**从不**
    // 碰 `$releaseInstalling` ⇒ main 那边因为重试而迟迟不发终态时，圈就永远
    // 转下去（11-23，tkt_505d77d2a4e3 / WP-UPDATE-SPINNER-UNSTUCK）。
    //
    // 注意：成功路径（`result.ok === true`）**不复位**——那一次应用是要退出的，
    // 真正让圈收掉的是主进程随后发来的那条 'restart' 终态。
    $releaseInstalling.set(false)
    releaseInstallAborted = false
    clearReleaseInstallWatchdog()
    lastReleasePercent = undefined
  } else {
    // 下载的字节动了没有？动了就给它续命，没动就让它按原定的时间到点。
    noteReleaseInstallProgress(payload.percent)
  }

  $updateApply.set({
    applying: !terminal,
    stage: payload.stage,
    message: payload.message,
    // Streamed log lines carry percent: null; keep the last milestone percent
    // (10/60/…) instead of resetting the bar to indeterminate on every line.
    percent: payload.percent ?? current.percent,
    error: payload.error,
    // 'manual' carries the command to run in its message field.
    command: payload.stage === 'manual' ? payload.message : current.command,
    log
  })
}

let pollerStarted = false
let backgroundTimer: ReturnType<typeof setInterval> | null = null
let lastFocusAt = 0
let connectionUnsub: (() => void) | null = null
let lastConnectionMode: string | undefined

/** Wire up background polling + progress streaming. Idempotent. */
export function startUpdatePoller(): void {
  if (pollerStarted || typeof window === 'undefined') {
    return
  }

  const bridge = window.plobiDesktop?.updates

  if (!bridge) {
    return
  }

  pollerStarted = true
  void checkUpdates()
  void checkBackendUpdates()
  void checkDesktopRelease()
  void refreshDesktopVersion()
  bridge.onProgress(ingestProgress)

  // The poller starts at mount, before the gateway connects — so the first
  // backend check above sees mode≠remote and no-ops. Re-check once the
  // connection resolves to remote.
  connectionUnsub = $connection.subscribe(conn => {
    if (conn?.mode === lastConnectionMode) {
      return
    }

    lastConnectionMode = conn?.mode

    if (conn?.mode === 'remote') {
      void checkBackendUpdates()
    }
  })

  window.addEventListener('focus', onFocus)
  backgroundTimer = setInterval(
    () => {
      void checkUpdates()
      void checkBackendUpdates()
      void checkDesktopRelease()
    },
    30 * 60 * 1000
  )
}

export function stopUpdatePoller(): void {
  if (backgroundTimer !== null) {
    clearInterval(backgroundTimer)
    backgroundTimer = null
  }

  connectionUnsub?.()
  connectionUnsub = null
  lastConnectionMode = undefined
  window.removeEventListener('focus', onFocus)
  pollerStarted = false
}

function onFocus() {
  const now = Date.now()

  if (now - lastFocusAt < 5 * 60 * 1000) {
    return
  }

  lastFocusAt = now
  void checkUpdates()
  void checkBackendUpdates()
  void checkDesktopRelease()
  void refreshDesktopVersion()
}
