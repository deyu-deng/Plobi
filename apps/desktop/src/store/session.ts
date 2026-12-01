import { atom, computed } from 'nanostores'

import { lastVisibleMessageIsUser } from '@/app/chat/thread-loading'
import type { ContextSuggestion } from '@/app/types'
import type { PlobiConnection } from '@/global'
import type { ChatMessage } from '@/lib/chat-messages'
import { persistString, storedString } from '@/lib/storage'
import { updateAtom, type Updater } from '@/lib/store-utils'
import type { SessionInfo, UsageStats } from '@/types/plobi'

const WORKSPACE_CWD_KEY = 'plobi.desktop.workspace-cwd'

// The last chat the user had open, so a relaunch lands back on it instead of an
// empty new-chat. Stored (not runtime) id — the route is keyed by stored id.
const LAST_SESSION_KEY = 'plobi.desktop.lastSessionId'

export const getRememberedSessionId = (): null | string => storedString(LAST_SESSION_KEY)
export const setRememberedSessionId = (id: null | string) => persistString(LAST_SESSION_KEY, id)

let configuredDefaultProjectDir = ''

function workspaceCwdKey(connection: PlobiConnection | null = $connection.get()): string {
  if (connection?.mode !== 'remote') {
    return WORKSPACE_CWD_KEY
  }

  const base = encodeURIComponent(connection.baseUrl || 'remote')
  const profile = encodeURIComponent(connection.profile || 'default')

  return `${WORKSPACE_CWD_KEY}.remote.${base}.${profile}`
}

export const getRememberedWorkspaceCwd = (): string => storedString(workspaceCwdKey())?.trim() || ''

export const getConfiguredDefaultProjectDir = (): string => configuredDefaultProjectDir

export async function syncConfiguredDefaultProjectDir(): Promise<string> {
  const settings = window.plobiDesktop?.settings?.getDefaultProjectDir

  if (!settings) {
    configuredDefaultProjectDir = ''

    return ''
  }

  const { dir } = await settings()
  configuredDefaultProjectDir = dir?.trim() || ''

  return configuredDefaultProjectDir
}

/** Align the renderer workspace with the main-process default (home dir when
 *  packaged, optional Settings override). Clears stale install-dir paths that
 *  PR #37586's localStorage stickiness can preserve across the #37536 fix. */
export async function ensureDefaultWorkspaceCwd(): Promise<void> {
  const sanitize = window.plobiDesktop?.sanitizeWorkspaceCwd

  if (!sanitize) {
    return
  }

  await syncConfiguredDefaultProjectDir()
  const configured = getConfiguredDefaultProjectDir()

  const seedLiveCwd = (cwd: string) => {
    if (cwd && !$activeSessionId.get()) {
      setCurrentCwd(cwd)
    }
  }

  const remembered = getRememberedWorkspaceCwd()

  if ($connection.get()?.mode === 'remote') {
    seedLiveCwd(remembered)

    return
  }

  if (configured) {
    const { cwd } = await sanitize(configured)
    seedLiveCwd(cwd)

    return
  }

  if (remembered) {
    const { cwd } = await sanitize(remembered)
    seedLiveCwd(cwd)
  }
}

export function applyConfiguredDefaultProjectDir(dir: null | string | undefined): void {
  configuredDefaultProjectDir = dir?.trim() || ''

  // Cache only — new chats read this via workspaceCwdForNewSession(). Do not
  // rewrite the live workspace (or localStorage) while a session is active.
  if (configuredDefaultProjectDir && !$activeSessionId.get()) {
    setCurrentCwd(configuredDefaultProjectDir)
  }
}

/** Durable id for pinning. Auto-compression rotates a conversation's session
 *  id (root -> continuation tip), so pins keyed on the live id evaporate. The
 *  lineage root is stable across every compression, so we pin on that. */
export const sessionPinId = (session: Pick<SessionInfo, '_lineage_root_id' | 'id'>): string =>
  session._lineage_root_id ?? session.id

/** Merge a fresh server session page into the in-memory list, keeping any
 *  row the server omitted that we still want visible — both still-"working"
 *  sessions and pinned sessions.
 *
 *  Two reasons the server drops a row we must keep:
 *
 *  1. A brand-new session's first user message isn't flushed to the SessionDB
 *     until its turn is persisted, so `listSessions(min_messages=1)` skips
 *     sessions that are mid-first-response. Because every `message.complete`
 *     triggers a full refresh, a hard replace makes concurrent new chats vanish
 *     the instant any one of them finishes.
 *  2. The sidebar lists only the most-recent page (`SIDEBAR_SESSIONS_PAGE_SIZE`)
 *     ordered by activity. A pinned conversation that hasn't been touched in a
 *     while falls off that page, so a hard replace silently evicts it from the
 *     in-memory list — and because the Pinned section resolves pins against
 *     that list, the pin "disappears until you refresh".
 *
 *  `keepIds` carries both the working set and the pinned set. Pins are stored
 *  on the durable lineage-root id (see {@link sessionPinId}), while the loaded
 *  row surfaces under its live compression tip, so we match a survivor by
 *  either its live `id` or its `_lineage_root_id`. Optimistic deletes/archives
 *  drop the row from `previous` (and unpin it), so a removed session can't be
 *  resurrected here. */
export function mergeSessionPage(
  previous: SessionInfo[],
  incoming: SessionInfo[],
  keepIds: Iterable<string>
): SessionInfo[] {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds)

  // Dedupe `incoming` by lineage FIRST. The backend can return the same
  // session twice in a single page (cross-profile UNION in listSessions,
  // concurrent-write race during turn persist, or a duplicated state.db row
  // from before this guard). Without this step the dup leaks straight into
  // `$sessions` and renders as two identical sidebar rows that survive a
  // hard restart (the dup row is already persisted). Later row wins on key
  // collision (it carries the freshest title / preview / cwd).
  const dedupedIncoming = new Map<string, SessionInfo>()

  for (const session of incoming) {
    dedupedIncoming.set(session._lineage_root_id ?? session.id, session)
  }

  const dedupedIncomingList = [...dedupedIncoming.values()]

  // Carry a known title onto a row that arrives title-less, so a freshly
  // submitted session (e.g. a branch draft) holds its placeholder instead of
  // flashing its raw message preview in the gap between persist and the async
  // auto-titler. A real clear sets the local title null first, so this never
  // masks one.
  const prevById = new Map(previous.map(session => [session.id, session]))

  const merged = dedupedIncomingList.map(session => {
    if (session.title?.trim()) {
      return session
    }

    const carried = prevById.get(session.id)?.title?.trim()

    return carried ? { ...session, title: carried } : session
  })

  if (keep.size === 0) {
    return merged
  }

  const incomingIds = new Set(merged.map(session => session.id))

  // Deduplicate by compression lineage: when auto-compression rotates the tip
  // id (old #4 → new #5), the incoming page carries the new tip but the
  // previous list still holds the old one.  Without lineage-level dedup both
  // rows survive as separate sidebar entries (fixes #43483).
  const incomingLineageKeys = new Set(merged.map(session => session._lineage_root_id ?? session.id))

  const survivors = previous.filter(
    session =>
      !incomingIds.has(session.id) &&
      !incomingLineageKeys.has(session._lineage_root_id ?? session.id) &&
      (keep.has(session.id) || (session._lineage_root_id != null && keep.has(session._lineage_root_id)))
  )

  return survivors.length ? [...survivors, ...merged] : merged
}

export const $connection = atom<PlobiConnection | null>(null)
export const $gatewayState = atom('idle')
export const $sessions = atom<SessionInfo[]>([])
export const $sessionsTotal = atom<number>(0)
// Cron-job sessions (source === 'cron') are fetched as their own list so the
// scheduler's always-newest sessions never crowd recents out of the page
// budget. Powers the collapsed "Cron jobs" sidebar section.
export const $cronSessions = atom<SessionInfo[]>([])
// Max cron sessions fetched for the sidebar section (single bounded page). When
// the fetch returns exactly this many rows we know more exist, so the section
// badge renders "N+". Lives here so the controller (fetch) and sidebar (badge)
// share one source of truth without a circular import.
export const CRON_SECTION_LIMIT = 50
// Messaging-platform sessions (telegram/discord/...) are fetched as their own
// slice — separate from local recents — so each platform renders a
// self-managed sidebar section and never interleaves with (or buries) local
// chats in the recents page. One combined fetch seeds every platform; a
// platform that exceeds this cap gets its own per-platform "load more".
export const $messagingSessions = atom<SessionInfo[]>([])
export const MESSAGING_SECTION_LIMIT = 100
// Exact per-platform conversation totals, keyed by source id. Empty until a
// per-platform "load more" fetch resolves it (the combined seed fetch only
// knows the aggregate), so sections fall back to their loaded count.
export const $messagingPlatformTotals = atom<Record<string, number>>({})
// True when the combined seed fetch hit MESSAGING_SECTION_LIMIT, so at least
// one platform may have more rows on disk than were loaded.
export const $messagingTruncated = atom<boolean>(false)
// Listable conversation count per profile (children excluded), keyed by profile
// name. Lets the sidebar scope its "Load more" footer to the active profile so a
// huge default profile doesn't keep "Load more" visible while browsing a small
// one. Empty for single-profile users (fall back to $sessionsTotal).
export const $sessionProfileTotals = atom<Record<string, number>>({})
export const $sessionsLoading = atom(true)
export const $activeSessionId = atom<string | null>(null)
export const $selectedStoredSessionId = atom<string | null>(null)
export const $messages = atom<ChatMessage[]>([])

// Streaming-stable derivations of $messages. During a token stream the array
// is replaced ~30×/s; components that only care about coarse facts (is the
// thread empty? is the tail a user message?) subscribe to these instead of
// $messages so per-token flushes don't re-render them — nanostores' `computed`
// only notifies when the derived VALUE changes.
export const $messagesEmpty = computed($messages, messages => messages.length === 0)
export const $lastVisibleMessageIsUser = computed($messages, lastVisibleMessageIsUser)

export const $freshDraftReady = atom(false)
export const $busy = atom(false)
export const $awaitingResponse = atom(false)
// 哪台设备正拿着当前会话的写租约（S2 多端协作）。非空即锁输入：这一端再
// 写也只会被后端 fence 拒掉，让它以为发出去了更糟。与会话 id 一起存，避免
// 切换会话后残留的锁把另一个无关会话也冻住。
export const $sessionLeaseHolder = atom<{ sessionId: string; name: string } | null>(null)
// Stored-session id whose most recent resume FAILED terminally (the gateway RPC
// rejected AND the REST transcript fallback also failed), leaving the window
// with no runtime and an empty transcript. Drives use-route-resume's self-heal:
// while this matches the routed session the loader would otherwise latch
// forever (messagesEmpty && !activeSessionId), so the hook re-attempts the
// resume on the next render/focus/reconnect instead of stranding the window.
// Null whenever the active route has a healthy (or in-flight) resume.
export const $resumeFailedSessionId = atom<string | null>(null)
// Stored-session id whose resume has EXHAUSTED its bounded auto-retries (the
// terminal-failure latch above kept failing through all MAX_RESUME_RETRIES
// attempts). Distinct from $resumeFailedSessionId, which is armed *during* the
// backoff window too: this fires only once auto-recovery has given up, so the
// chat view can swap the perpetual loader for an explicit error + manual Retry
// affordance. A fresh resumeSession() (manual Retry, reconnect, reselect)
// clears it and resets the retry counter. Null whenever the active route has a
// healthy, in-flight, or still-auto-retrying resume.
export const $resumeExhaustedSessionId = atom<string | null>(null)
// Effective approval-bypass state mirrored from the gateway (session.info).
// Persistence lives in the backend config (approvals.mode), so this is a plain
// reflection of the truth the gateway reports rather than its own store.
export const $yoloActive = atom(false)
// 会话的三档审批（用户 10-31：YOLO 变成 Qoder 那种权限下拉）。后端 session.info
// 直接报 `approval_mode`（manual / smart / off），这里做镜像**并记住上一次**：
// 已有会话仍以网关报的为准（gateway-event / session.info 会覆盖这里），
// 存的这份只当"新对话草稿的默认档"，否则每次重启都弹回「每次询问」。
export type ApprovalMode = 'manual' | 'smart' | 'off'
const APPROVAL_MODE_KEY = 'plobi.desktop.composer.approval-mode'
const APPROVAL_MODE_AGENT_KEY = 'plobi.desktop.composer.approval-mode.agent'

function storedApprovalMode(): ApprovalMode {
  const raw = storedString(APPROVAL_MODE_KEY)

  return raw === 'smart' || raw === 'off' || raw === 'manual' ? raw : 'manual'
}

function approvalModeAgentKey(agentKey: string): string {
  return `${APPROVAL_MODE_AGENT_KEY}.${encodeURIComponent(agentKey)}`
}

/**
 * 某个 Agent 记住的那一档（用户 11-21：「每个 Agent 各记各的」）。
 */
export function rememberedApprovalMode(agentKey: string): ApprovalMode | undefined {
  const raw = storedString(approvalModeAgentKey(agentKey))

  return raw === 'smart' || raw === 'off' || raw === 'manual' ? raw : undefined
}

/**
 * 这个 Agent 该落在哪一档：它自己记住的那一档 ⇒ 没有就落在「上次那档」
 * （用户 11-21：「新建的 Agent 先用你上次那档」）。
 */
export function approvalModeForAgent(agentKey: string): ApprovalMode {
  return rememberedApprovalMode(agentKey) ?? storedApprovalMode()
}

export const $approvalMode = atom<ApprovalMode>(storedApprovalMode())
// 新对话草稿上还没有运行时会话：此时选定的档位先记下，会话一建好就补交（见 use-session-actions）。
export const $approvalModePending = atom(false)
export const $currentCwd = atom(getRememberedWorkspaceCwd())
export const $currentBranch = atom('')
export const $currentUsage = atom<UsageStats>({
  calls: 0,
  input: 0,
  output: 0,
  total: 0
})
export const $sessionStartedAt = atom<number | null>(null)
export const $turnStartedAt = atom<number | null>(null)
export const $introPersonality = atom('')
export const $currentPersonality = atom('')
export const $availablePersonalities = atom<string[]>([])
export const $introSeed = atom(0)
export const $contextSuggestions = atom<ContextSuggestion[]>([])
export const $modelPickerOpen = atom(false)
export const $sessionPickerOpen = atom(false)

export const setConnection = (next: Updater<PlobiConnection | null>) => updateAtom($connection, next)
export const setGatewayState = (next: Updater<string>) => updateAtom($gatewayState, next)
export const setSessions = (next: Updater<SessionInfo[]>) => updateAtom($sessions, next)
export const setSessionsTotal = (next: Updater<number>) => updateAtom($sessionsTotal, next)
export const setCronSessions = (next: Updater<SessionInfo[]>) => updateAtom($cronSessions, next)
export const setMessagingSessions = (next: Updater<SessionInfo[]>) => updateAtom($messagingSessions, next)
export const setMessagingPlatformTotals = (next: Updater<Record<string, number>>) =>
  updateAtom($messagingPlatformTotals, next)
export const setMessagingTruncated = (next: Updater<boolean>) => updateAtom($messagingTruncated, next)
export const setSessionProfileTotals = (next: Updater<Record<string, number>>) =>
  updateAtom($sessionProfileTotals, next)
export const setSessionsLoading = (next: Updater<boolean>) => updateAtom($sessionsLoading, next)
export const setActiveSessionId = (next: Updater<string | null>) => updateAtom($activeSessionId, next)
export const setSelectedStoredSessionId = (next: Updater<string | null>) => updateAtom($selectedStoredSessionId, next)
export const setMessages = (next: Updater<ChatMessage[]>) => updateAtom($messages, next)
export const setFreshDraftReady = (next: Updater<boolean>) => updateAtom($freshDraftReady, next)
export const setResumeFailedSessionId = (next: Updater<string | null>) => updateAtom($resumeFailedSessionId, next)
export const setResumeExhaustedSessionId = (next: Updater<string | null>) => updateAtom($resumeExhaustedSessionId, next)
export const setBusy = (next: Updater<boolean>) => updateAtom($busy, next)
export const setAwaitingResponse = (next: Updater<boolean>) => updateAtom($awaitingResponse, next)

export const setYoloActive = (next: Updater<boolean>) => updateAtom($yoloActive, next)

/**
 * 屏上那枚药丸显示什么（**镜像**）。
 *
 * **只有用户的动作写记忆**：网关报回来的「生效档」只是**显示**，它不许写记忆——
 * 网关报的是「会话自己的档 ‖ 全局兜底」，而全局兜底是「每次询问」⇒ 拿它写记忆
 * 就把你上次选的那一档擦了（用户 11-21：「每次打开一个 Agent，都不会记住我上次的选择」）。
 */
export const setApprovalMode = (next: Updater<ApprovalMode>) => {
  updateAtom($approvalMode, next)
}

/**
 * 用户**自己**选了那一档 ⇒ 记下来（这个 Agent 记一份 ＋ 「上次那档」记一份）。
 */
export const rememberApprovalMode = (agentKey: string, next: Updater<ApprovalMode>) => {
  updateAtom($approvalMode, next)
  const mode = $approvalMode.get()

  persistString(approvalModeAgentKey(agentKey), mode)
  persistString(APPROVAL_MODE_KEY, mode)
}

export const setApprovalModePending = (next: Updater<boolean>) => updateAtom($approvalModePending, next)

export const setCurrentCwd = (next: Updater<string>) => {
  updateAtom($currentCwd, next)
  persistString(workspaceCwdKey(), $currentCwd.get().trim() || null)
}

/**
 * The folder the **currently open Agent** is bound to, or `''` when we are in
 * L1 / a bare chat.
 *
 * 为什么要有这一个 atom（2026-10-21 用户报「不管进什么 Agent，右边的目录都是
 * Aura 的」）：`$currentCwd` 一直是**一份**全局状态，三种东西轮流往里写——
 * (a) `config.yaml` 的 `terminal.cwd`（L1 的默认工作目录）、(b) 上次记住的目录
 * （`setCurrentCwd` 每次都写 localStorage）、(c) 概览里那个 Agent 的绑定目录。
 * 结果是：进 L2 时 cwd 刚被设成 Agent 的目录，`refreshPlobiConfig`（切 profile
 * 会触发）见「当前没有活跃会话」就把它打回 `terminal.cwd` —— 而那个值在这台机器
 * 上正是 `D:\projects\Aura`，于是**每个 Agent 的右栏都长着 Aura 的目录**。
 *
 * 现在的作用域模型：进了 L2，`$agentCwd` 非空 ⇒ 它是这一屏的唯一权威，
 * L1 那两路（config / remembered）都不许再覆盖它，而且 `setAgentCwd` **不写**
 * localStorage（记住的是 L1 的工作目录，不该被某个 Agent 的目录顶掉）。
 * 回到 L1 时 `releaseAgentCwd()` 抹掉它，cwd 回到 L1 该有的值。
 */
export const $agentCwd = atom('')

/** Bind the workspace to an Agent. Empty string = this Agent has no folder. */
export const setAgentCwd = (next: Updater<string>) => {
  updateAtom($agentCwd, () => {
    const value = typeof next === 'function' ? next($agentCwd.get()) : next

    return (value ?? '').trim()
  })
  updateAtom($currentCwd, () => $agentCwd.get())
}

/**
 * Leave the Agent scope: drop the binding and restore the L1 workspace.
 *
 * 只还原到「L1 该有的那个目录」——remembered 优先、其次配置的默认项目目录；
 * 都没有就留空（裸聊，不继承上一个 Agent 的目录）。
 */
export const releaseAgentCwd = () => {
  if (!$agentCwd.get()) {
    return
  }

  setAgentCwd('')
  const restored = getRememberedWorkspaceCwd() || getConfiguredDefaultProjectDir()
  updateAtom($currentCwd, () => restored)
}

export const workspaceCwdForNewSession = (): string => {
  if ($connection.get()?.mode === 'remote') {
    return getRememberedWorkspaceCwd()
  }

  // A bare new chat starts DETACHED — no inherited cwd, so the composer's coding
  // rail (which keys off $currentCwd) shows no branch and the first message runs
  // in the gateway's default rather than silently in the last repo you touched.
  // Only an explicit default-project-dir setting pre-attaches. Entering a
  // project/worktree attaches its cwd directly (startSessionInWorkspace), so the
  // "remember where I was when I'm in a project" case is unaffected.
  return getConfiguredDefaultProjectDir()
}

export const setCurrentBranch = (next: Updater<string>) => updateAtom($currentBranch, next)
export const setCurrentUsage = (next: Updater<UsageStats>) => updateAtom($currentUsage, next)
export const setSessionStartedAt = (next: Updater<number | null>) => updateAtom($sessionStartedAt, next)
export const setTurnStartedAt = (next: Updater<number | null>) => updateAtom($turnStartedAt, next)
export const setIntroPersonality = (next: Updater<string>) => updateAtom($introPersonality, next)
export const setCurrentPersonality = (next: Updater<string>) => updateAtom($currentPersonality, next)
export const setAvailablePersonalities = (next: Updater<string[]>) => updateAtom($availablePersonalities, next)
export const setIntroSeed = (next: Updater<number>) => updateAtom($introSeed, next)
export const setContextSuggestions = (next: Updater<ContextSuggestion[]>) => updateAtom($contextSuggestions, next)
export const setModelPickerOpen = (next: Updater<boolean>) => updateAtom($modelPickerOpen, next)
export const setSessionPickerOpen = (next: Updater<boolean>) => updateAtom($sessionPickerOpen, next)

export * from './composer-persistence'
export * from './session-ids'
export * from './session-watchdog'
