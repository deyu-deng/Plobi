import { useStore } from '@nanostores/react'
import { useQueryClient } from '@tanstack/react-query'
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

import { beginEntering, beginReturningToChief, endEntering, enterFailure } from '@/app/chat/agent-enter'
import { $agentEnter, settleAgentEnter } from '@/app/chat/agent-enter-store'
import { MindPendingPoller } from '@/app/mind-pending-overlay'
import { MonitorRegion } from '@/app/shell/monitor-region'
import { BootFailureOverlay } from '@/components/boot-failure-overlay'
import { DesktopInstallOverlay } from '@/components/desktop-install-overlay'
import { GatewayConnectingOverlay } from '@/components/gateway-connecting-overlay'
import { DesktopOnboardingOverlay } from '@/components/onboarding'
import { PageLoader } from '@/components/page-loader'
import { Pane, PaneMain } from '@/components/pane-shell'
import { RemoteDisplayBanner } from '@/components/remote-display-banner'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useI18n } from '@/i18n'
import { fileUrl } from '@/lib/file-url'
import { isFocusWithin } from '@/lib/keybinds/combo'
import { mediaKind } from '@/lib/media'
import { readKey, storageKey, writeKey } from '@/lib/storage'
import { cn } from '@/lib/utils'
import { $agendaError, $agendaEvents, $agendaLoading } from '@/store/agenda'
import { chatSurfaceReturnPath, rememberChatSurface } from '@/store/chat-surface'
import { useSkinCommand } from '@/themes/use-skin-command'
import type { AgendaEvent } from '@/types/plobi'

import { storedSessionIdForNotification } from '../lib/session-ids'
import { setAgentScope } from '../store/agent-scope'
import type { ComposerAttachment } from '../store/composer'
import {
  $cardFocus,
  $cardFocusAnimating,
  $chatCardNarrow,
  $fileBrowserOpen,
  $monitorFloatPosition,
  $monitorPeekOpen,
  $monitorPinned,
  $monitorSlotVisible,
  $panesFlipped,
  $shellSwapped,
  $sidebarOpen,
  setCardFocus,
  setChatCardWidth,
  setFileBrowserOpen,
  setMonitorFloatPosition,
  setShellSwapped,
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  toggleShellSwapped
} from '../store/layout'
import { respondToApprovalAction } from '../store/native-notifications'
import { type PreviewTarget } from '../store/preview'
import { $dirtyPreviewUrls } from '../store/preview-edit'
import { $reviewOpen, closeReview, openReview } from '../store/review'
import {
  $newChatProfile,
  $profiles,
  $profileScope,
  $scopeAgent,
  ensureGatewayProfile,
  normalizeProfileKey,
  refreshProfiles
} from '../store/scope'
import {
  $activeSessionId,
  $agentCwd,
  $currentCwd,
  $freshDraftReady,
  $gatewayState,
  $messagingSessions,
  $resumeExhaustedSessionId,
  $resumeFailedSessionId,
  $selectedStoredSessionId,
  $sessions,
  getRememberedSessionId,
  releaseAgentCwd,
  setAgentCwd,
  setAwaitingResponse,
  setBusy,
  setCurrentModel,
  setCurrentProvider,
  setMessages,
  setRememberedSessionId
} from '../store/session'
import { onSessionsChanged } from '../store/session-sync'
import { openUpdatesWindow, startUpdatePoller, stopUpdatePoller } from '../store/updates'
import { isSecondaryWindow } from '../store/windows'
import { $requestedWorkbenchTab, $workbenchFileOpenRequest } from '../store/workbench-tabs'

import { requestComposerFocus, requestComposerInsert } from './chat/composer/focus'
import { useComposerActions } from './chat/hooks/use-composer-actions'
import { ChatSidebar } from './chat/sidebar'
import { CommandPalette } from './command-palette'
import { getAgentOverview } from './console/api'
import { agentScope, L1_SCOPE } from './console/chat/scope'
import { AddEventForm } from './console/right/add-event'
import { RailEventDetail } from './console/right/event-detail'
import { Timeline } from './console/right/timeline'
import {
  $agendaAvoidWindows,
  $agendaRhythmOff,
  refreshAgendaTimeline,
  useAgendaTimeline
} from './console/right/use-agenda-timeline'
import { $consoleAgents, refreshConsoleAgents } from './console/store/agents'
import {
  bindL1GatewayIfMasterExists,
  findKnownOverviewSession,
  l1ForgetsNewChatProfile,
  l2IdentityKey,
  l2NotNavigable,
  pickL1Mouth,
  readL1MainSessionId,
  resolveL1HomeProfile,
  secretaryShellLabel,
  writeL1MainSessionId
} from './desktop-controller-utils'
import { LegacySessionRedirect, SecretaryCenterPane } from './desktop-views'
import { useGatewayBoot } from './gateway/hooks/use-gateway-boot'
import { useGatewayRequest } from './gateway/hooks/use-gateway-request'
import { useScopeSync } from './gateway/hooks/use-scope-sync'
import { useBackgroundPolling } from './hooks/use-background-polling'
import { useKeybinds } from './hooks/use-keybinds'
import { usePetBridge } from './hooks/use-pet-bridge'
import { SIDEBAR_COLLAPSE_MEDIA_QUERY } from './layout-constants'
import { ModelPickerOverlay } from './model-picker-overlay'
import { ModelVisibilityOverlay } from './model-visibility-overlay'
import { FileActionDialogs } from './right-sidebar/file-actions'
import { RemoteFolderPicker } from './right-sidebar/files/remote-picker'
import { $terminalTakeover, setTerminalTakeover } from './right-sidebar/store'
import { PersistentTerminal } from './right-sidebar/terminal/persistent'
import { closeActiveTerminal } from './right-sidebar/terminal/terminals'
import {
  HOME_ROUTE,
  isShellPageView,
  NEW_CHAT_ROUTE,
  routeSessionId,
  sessionRoute,
  SETTINGS_ROUTE,
  type ShellLevel,
  shellLevelForPath
} from './routes'
import { SessionPickerOverlay } from './session-picker-overlay'
import { SessionSwitcher } from './session-switcher'
import { useContextSuggestions } from './session/hooks/use-context-suggestions'
import { useConversationReset } from './session/hooks/use-conversation-reset'
import { useCwdActions } from './session/hooks/use-cwd-actions'
import { useMessageErrorDismiss } from './session/hooks/use-message-error-dismiss'
import { useMessageStream } from './session/hooks/use-message-stream'
import { useModelControls } from './session/hooks/use-model-controls'
import { usePlobiConfig } from './session/hooks/use-plobi-config'
import { usePreviewRouting } from './session/hooks/use-preview-routing'
import { usePromptActions } from './session/hooks/use-prompt-actions'
import { useRouteResume } from './session/hooks/use-route-resume'
import { useSessionActions } from './session/hooks/use-session-actions'
import { useSessionListActions } from './session/hooks/use-session-list-actions'
import { useSessionPinToggle } from './session/hooks/use-session-pin-toggle'
import { useSessionStateCache } from './session/hooks/use-session-state-cache'
import { useTranscriptRehydration } from './session/hooks/use-transcript-rehydration'
import { useWorkspaceSessionStart } from './session/hooks/use-workspace-session-start'
import { AppShell } from './shell/app-shell'
import { cardDragProps, useCardDrop } from './shell/card-drag'
import { useContainerWidth } from './shell/container-width'
import { useDraggableFloat } from './shell/floating-position'
import { useOverlayRouting } from './shell/hooks/use-overlay-routing'
import { useStatusSnapshot } from './shell/hooks/use-status-snapshot'
import { useStatusbarItems } from './shell/hooks/use-statusbar-items'
import { ModelMenuPanel } from './shell/model-menu-panel'
import { workspaceTabDefsFor } from './shell/slot-registry'
import { useSlotRegistry } from './shell/slot-registry-context'
import type { StatusbarItem } from './shell/statusbar-controls'
import { useSystemTools } from './shell/system-tools'
import type { TitlebarTool } from './shell/titlebar-controls'
import { useGroupRegistry } from './shell/use-group-registry'
import { resolveWorkbenchAsideClass } from './shell/workbench-aside-class'
import { UpdatesOverlay } from './updates-overlay'
import { parsePluginView, viewRenderer } from './views'
import { FileHandlerFallback } from './workbench/file-handler-fallback'
import { resolveFileHandler, useDisabledPluginIds } from './workbench/file-handler-registry'
import { fileKindForPath } from './workbench/file-kind'
import { LocalFilePreview } from './workbench/file-preview'
import { FileWorkbenchShell } from './workbench/file-workbench-shell'
import { isModelPath } from './workbench/model-paths'
import { type RightRailTabDef, type RightRailTabId, RightRailWorkbench } from './workbench/right-rail'
import { fallbackWorkbenchTabId } from './workbench/tab-fallback'
import { type WorkbenchTabHost, WorkbenchTabHostProvider } from './workbench/tab-host'

const AgendaView = lazy(async () => ({ default: (await import('./agenda')).AgendaView }))
const AgentsView = lazy(async () => ({ default: (await import('./agents')).AgentsView }))
const ArtifactsView = lazy(async () => ({ default: (await import('./artifacts')).ArtifactsView }))
const CommandCenterView = lazy(async () => ({ default: (await import('./command-center')).CommandCenterView }))
const CronView = lazy(async () => ({ default: (await import('./cron')).CronView }))
const StarmapView = lazy(async () => ({ default: (await import('./starmap')).StarmapView }))
const MessagingView = lazy(async () => ({ default: (await import('./messaging')).MessagingView }))
const PluginsView = lazy(async () => ({ default: (await import('./plugins')).PluginsView }))
const SettingsView = lazy(async () => ({ default: (await import('./settings')).SettingsView }))

const OfficeFilePreview = lazy(async () => ({
  default: (await import('./workbench/office-preview')).OfficeFilePreview
}))

const MediaPreview = lazy(async () => ({
  default: (await import('./workbench/media-preview')).MediaPreview
}))

const ArchivePreview = lazy(async () => ({
  default: (await import('./workbench/archive-preview')).ArchivePreview
}))

const ThreePreview = lazy(async () => ({
  default: (await import('./workbench/three-preview')).ThreePreview
}))

const SkillsView = lazy(async () => ({ default: (await import('./skills')).SkillsView }))
const KnowledgeView = lazy(async () => ({ default: (await import('./note')).KnowledgeView }))
const DiaryView = lazy(async () => ({ default: (await import('./diary')).DiaryView }))

const DiaryCaptureOverlay = lazy(async () => ({
  default: (await import('./diary/capture-overlay')).DiaryCaptureOverlay
}))

const PetGenerateOverlay = lazy(async () => ({
  default: (await import('./pet-generate/pet-generate-overlay')).PetGenerateOverlay
}))

// ── 档案卡的两种形态 ────────────────────────────────────────────────────────
// **默认并排**（对话右侧占一列）——Qoder 的实证（11-09 11:5x 从 asar 取）：它的
// `taskMonitorMode` 偏好默认 `"fix"`（「固定在任务右侧」），会话内的监控面板本体是
// 280px 的 **flex 兄弟列**（区域 `CHAT_SESSION_B1_2_REGION`），**不是 absolute 浮层**
// ⇒ 对话从不被它遮挡。浮层是用户主动切出来的另一种形态（Qoder 的 `"floating"`）。
//
// 抬头右上角那枚**图钉**在两者之间切；默认形态由 `store/layout.ts` 的
// `$monitorPinned` 决定（默认 `true`＝并排）。
//
// 浮层压在**抬头下面**（`--card-header-height` 之下）：抬头右边那几枚——档案图标本身、
// 全屏、收起——都住在那一行，压上去就点不到了（11-09 现场：档案卡一露脸就把自己的
// 开关盖住了）。`calc` 里减号两边不留空格是**非法值**（浏览器整条丢掉，这一档就白写了），
// Tailwind 的写法是 `calc(100%_-_2rem)`。
// 浮层形态的**壳**：统一到 `monitor-panel.tsx` 那一个（Qoder 口径：11-18 10:0x 实物截图 ③ ——
// `fixed z-[1000] w-[280px] rounded-lg border border-border-tertiary shadow-lg`，
// 内部那些块**不描边**，靠字色与留白分层）。**这里只给定位**（贴着对话卡的那一行之下；
// 拖过之后改用 left/top 落位，位置记在 store 里）—— 形状是那一个件说了算，不再各写一份。

// 固定列形态：**没有左边线**（Qoder 的 `B1-2` aside 本体类名里没有 border）——
// 那一列靠留白与对话区分开，不靠描边。宽度也是那一个件给的 280px（Qoder `w-[280px]`）。
const DOSSIER_PINNED = 'max-w-[45%] shrink-0'

// ── 文件页签按工作区记住 ──────────────────────────────────────────────────
// 用户 10-31：在 A 这个 Agent 里开着页签，切去 B 说句话再回来，页签全没了。
// 页签本来就属于 Agent 的文件夹，切走时该收起来而不是丢掉——所以按 cwd 分格存，
// 内存一份（同一次运行内立刻可用）+ localStorage 一份（重启后还在）。
// 文件被删/移走时不报错：那一条恢复失败就跳过，界面照常。
type OpenFileTabs = Record<string, { def: RightRailTabDef; target: PreviewTarget }>

const FILE_TABS_STORAGE = 'desktop.workbench.fileTabs'

function fileTabsKey(workspace: string): string {
  return `${storageKey(FILE_TABS_STORAGE)}.${workspace || 'conductor'}`
}

function persistFileTabs(workspace: string, files: OpenFileTabs) {
  try {
    const rows = Object.entries(files).map(([id, entry]) => ({
      id,
      target: entry.target,
      title: entry.def.title
    }))

    writeKey(fileTabsKey(workspace), JSON.stringify(rows))
  } catch {
    // 存不下就算了：页签只是便利，不该让一次写失败冒到界面上。
  }
}

function loadFileTabs(workspace: string): OpenFileTabs {
  try {
    let raw = readKey(fileTabsKey(workspace))

    // 兼容旧的 'l1' 存储键（迁移到 'conductor' 后不丢已有页签）
    if (!raw && workspace.startsWith('conductor::')) {
      const legacyKey = `${storageKey(FILE_TABS_STORAGE)}.l1::${workspace.slice('conductor::'.length)}`
      raw = readKey(legacyKey)
    }

    if (!raw) {
      return {}
    }

    const rows = JSON.parse(raw) as Array<{ id?: string; target?: PreviewTarget; title?: string }>
    const restored: OpenFileTabs = {}

    for (const row of rows) {
      if (!row?.id || !row.target || !row.id.startsWith('file:')) {
        continue
      }

      restored[row.id] = {
        def: { icon: 'file', id: row.id as RightRailTabId, title: row.title ?? row.id },
        target: row.target
      }
    }

    return restored
  } catch {
    return {}
  }
}

export function DesktopController() {
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const { t } = useI18n()

  const busyRef = useRef(false)
  const creatingSessionRef = useRef(false)

  const gatewayState = useStore($gatewayState)
  const activeSessionId = useStore($activeSessionId)
  const currentCwd = useStore($currentCwd)
  const agentCwd = useStore($agentCwd)
  const freshDraftReady = useStore($freshDraftReady)
  const resumeFailedSessionId = useStore($resumeFailedSessionId)
  const resumeExhaustedSessionId = useStore($resumeExhaustedSessionId)
  const selectedStoredSessionId = useStore($selectedStoredSessionId)
  const messagingSessions = useStore($messagingSessions)
  const terminalTakeover = useStore($terminalTakeover)
  const reviewOpen = useStore($reviewOpen)
  const fileBrowserOpen = useStore($fileBrowserOpen)
  const dirtyPreviewUrls = useStore($dirtyPreviewUrls)
  const panesFlipped = useStore($panesFlipped)
  const sidebarOpen = useStore($sidebarOpen)
  // 对话卡 ↔ 右栏卡互换（用户 10-31 选的换法）：交换后右栏当主区、对话进右侧窄卡。
  const swapped = useStore($shellSwapped)
  const cardFocus = useStore($cardFocus)
  const focusWorkbench = cardFocus === 'workbench'
  const focusChat = cardFocus === 'chat'
  // 焦点态：右栏那两条轨照旧渲染、只被收成 0 宽（列数不变 ⇒ 列宽过渡成立）。
  const railFocused = focusChat || focusWorkbench
  // 「只显示这一张卡」那一下的动效窗口（11-10）：焦点换掉的那 240ms 里，
  // 网格列宽有过渡、换面那张卡淡入一下；窗口一关，什么都不带延迟。
  const cardFocusAnimating = useStore($cardFocusAnimating)
  const chatDrop = useCardDrop('chat', toggleShellSwapped)
  const railDrop = useCardDrop('rail', toggleShellSwapped)
  const profileScope = useStore($profileScope)
  // WP-D: the conductor agenda rail reads the same single agenda store the full-screen
  // board renders; the controller subscribes so the base Pane can host it.
  const agendaEvents = useStore($agendaEvents)
  const agendaAvoidWindows = useStore($agendaAvoidWindows)
  const agendaRhythmOff = useStore($agendaRhythmOff)
  const agendaLoading = useStore($agendaLoading)
  const agendaError = useStore($agendaError)
  const consoleAgents = useStore($consoleAgents)
  // Below SIDEBAR_COLLAPSE_BREAKPOINT_PX there's no room for a docked rail —
  // collapse both sidebars (without touching their stored open state) so the
  // hover-reveal overlay becomes the way in. Restores once it's wide again.
  const narrowViewport = useMediaQuery(SIDEBAR_COLLAPSE_MEDIA_QUERY)

  const routedSessionId = routeSessionId(location.pathname)
  // WP-A: the secretary identity of the current route, a pure function of the
  // pathname (conductor landing `/` ↔ a specific principal `/agent/:id`). Only the left/right
  // rail CONTENT branches on it — the shell and center column don't.
  const level = useMemo(() => shellLevelForPath(location.pathname), [location.pathname])
  const routeToken = `${location.pathname}:${location.search}:${location.hash}`
  const routeTokenRef = useRef(routeToken)
  routeTokenRef.current = routeToken
  const getRouteToken = useCallback(() => routeTokenRef.current, [])
  // Last non-agent profile conductor successfully bound to. Returning from principal without
  // `master` must restore this — otherwise "stayed" keeps the agent profile and
  // the center resumes the principal transcript under conductor chrome.
  const l1GatewayProfileRef = useRef(normalizeProfileKey($scopeAgent.get() || 'default'))
  // 上一屏是谁（指挥 ↔ 首席切换时记一笔）。
  // 回首席那一段要有进入态（用户 11-28 22:4x：「从首席界面返回指挥的时候没有
  // 加载态。总是标题变成：指挥，但是聊天内容还是上一个界面的。很久都没有变化。」）
  // ⇒ **只有从首席回来才点亮**；冷启动直接落在首席时不该闪一下加载态。
  const previousLevelRef = useRef<ShellLevel | null>(null)
  // 记住"刚打开的那个聊天界面"（指挥 `/` 或某个首席 `/agent/:id`）：
  // 左栏那些页（知识库／日记／产物／消息／能力）左上角那枚退出键，靠它回到
  // 你刚才在跟谁说话那一面，而不是一律把你丢回指挥（用户 11-28 23:0x：
  // 「从首席进入知识库…再退出后应该要留在首席这一页，而不是返回指挥」）。
  // **只在聊天界面上记**——那些页之间互相跳（知识库 → 日记）不该把记忆冲掉。
  useEffect(() => {
    if (level) {
      rememberChatSurface(`${location.pathname}${location.search}${location.hash}`)
    }
  }, [level, location.hash, location.pathname, location.search])

  const {
    agentsOpen,
    agendaOpen,
    chatOpen,
    closeOverlayToPreviousRoute,
    commandCenterInitialSection,
    commandCenterOpen,
    cronOpen,
    currentView,
    openAgents,
    openCommandCenterSection,
    openStarmap,
    pluginsOpen,
    settingsOpen,
    starmapOpen,
    toggleCommandCenter
  } = useOverlayRouting()

  // WP-A: 指挥/首席 and the legacy chat share one three-pane shell. `chatOpen` only
  // covered `/new` + `/:sessionId`; widening it to the secretary routes keeps
  // the sidebar visible there too. Skills/messaging/artifacts are main-pane
  // pages (not overlays) — they keep the left rail so you can click out.
  const conversationShellOpen = chatOpen || level !== null
  const sidebarPaneOpen = conversationShellOpen || isShellPageView(currentView)

  // The secretary center's scope is a pure function of `level`. Memoized so the
  // center `ChatSurface` re-keys its store without remounting across conductor ↔ principal
  // navigation (WP-A acceptance: center + shell must not remount).
  const chatScope = useMemo(() => {
    if (level === 'l1') {
      return L1_SCOPE
    }

    return level ? agentScope(level.l2) : null
  }, [level])

  // WP-D: §5.3 right-column allocation — the agenda timeline is the conductor
  // secretary rail (首席 has a workspace boundary instead); the file tree and
  // terminal belong to the principal workspace. One branch per rail slot, no overlap.
  const isL2 = level !== 'l1' && level !== null
  // Preview rail must follow the secretary shell (real center ChatSurface),
  // never legacy `chatOpen` (`/:sessionId` / `/new`). Those paths briefly
  // reported chat while the center was only a Navigate→指挥, so a leftover
  // markdown tab stole the full main column (flash / stuck preview bug).
  const secretaryShellOpen = level !== null
  const activeAgentId = level && level !== 'l1' ? level.l2 : ''

  // 那一张卡（对话右上角这一族）的显隐与它跟着谁走：跟着**对话作用域**的那个
  // Agent（指挥是顶层 router，前端给的是作用域哨兵 `'l1'`，后端翻译成名册里那一行）。
  const monitorVisible = useStore($monitorSlotVisible)
  const monitorPinned = useStore($monitorPinned)
  const dossierAgentId = chatScope?.kind === 'agent' ? chatScope.id : 'l1'

  // ── 对话卡的**容器宽度**（这一刀唯一的宽度判据）─────────────────────────
  // Qoder 的机制（11-08 逆向报告）：**形状由宽度决定，状态变量只管「在不在」**。
  // 窄到装不下档案列时，**档案卡折叠**（不占位、不遮挡），入口只剩抬头右上角
  // 那枚图标 —— 点它以**贴头浮层**展开（Qoder 的 `floating` 形态）。
  // 用户 11-16 19:4x 拍板：这一列先只做容器查询。
  const [chatCardElement, setChatCardElement] = useState<HTMLDivElement | null>(null)
  const chatCardWidth = useContainerWidth(chatCardElement)
  const chatCardNarrow = useStore($chatCardNarrow)
  const monitorPeekOpen = useStore($monitorPeekOpen)

  // 档案卡浮层：**可拖动并记住位置**（Qoder 的浮层头部 `cursor-grab`，11-18 10:0x）。
  const monitorFloatPosition = useStore($monitorFloatPosition)

  const { handleProps: dossierFloatHandle } = useDraggableFloat({
    height: 560,
    margin: 16,
    onChange: setMonitorFloatPosition,
    position: monitorFloatPosition,
    width: 304
  })

  useEffect(() => {
    setChatCardWidth(chatCardWidth)
  }, [chatCardWidth])

  // 终端页签按 Agent 分家（10-31）：把当前路由的 Agent 身份写进 store。
  // 归属键只认这个值，不认会话 id —— 一个 Agent 一张嘴、一套页签；同一个
  // Agent 的多轮对话共用同一套。指挥 / 裸聊归一成 'l1'。
  useEffect(() => {
    setAgentScope(activeAgentId || 'l1')
  }, [activeAgentId])

  // The conductor rail owns the agenda poll; every other route leaves the store cold
  // (`enabled: false` → no seed, no 8s interval).
  useAgendaTimeline(level !== null)
  const [agendaAdding, setAgendaAdding] = useState(false)
  // 点轴上的块 → 右栏就地换成这条日程的详情（用户 10-31）。null ＝ 还在时间轴。
  // 存整条事件而不是 id：选中别的日子时那一行不在共享 store 里。
  const [railEvent, setRailEvent] = useState<AgendaEvent | null>(null)
  const [l1Tabs, setL1Tabs] = useState<RightRailTabId[]>([])
  const [l1Active, setL1Active] = useState<null | RightRailTabId>(null)
  const [l2Tabs, setL2Tabs] = useState<RightRailTabId[]>([])
  const [l2Active, setL2Active] = useState<null | RightRailTabId>(null)

  const [openFiles, setOpenFiles] = useState<
    Record<string, { def: RightRailTabDef; target: PreviewTarget }>
  >({})

  const [dirtyCloseTab, setDirtyCloseTab] = useState<null | RightRailTabId>(null)

  // 工作区页签：**从 slot 声明表派生**（裁定 239）——内置那几格是出厂预装的插件，
  // 插件带来的页签**自动出现**（用户 11-25 19:5x 拍定，与 DSH 的做法一致）。
  // 一张顺序 ＋ 按壳过滤：指挥那一排是首席的子序列，不必给每个壳各写一份清单。
  // **全应用一册**（`slot-registry-context.tsx` 拉那一次 `/api/slots` ＋ 配置里的
  // `slots.removed`）——侧边栏与对话卡那一列读的是同一册。
  const slotRegistry = useSlotRegistry()
  const disabledPlugins = useDisabledPluginIds()

  const l1TabDefs = useMemo(
    () => workspaceTabDefsFor(slotRegistry, 'l1', t),
    [slotRegistry, t]
  )

  const l2TabDefs = useMemo(
    () => workspaceTabDefsFor(slotRegistry, 'l2', t),
    [slotRegistry, t]
  )

  const workbenchTabDefsById = useMemo(
    () => new Map([...l1TabDefs, ...l2TabDefs].map(def => [def.id, def])),
    [l1TabDefs, l2TabDefs]
  )

  // 首席那一腿「review 没了落回哪一格」的唯一依据：**当前还剩的页签**里第一枚。
  //
  // 原来这里写死 `'files'`（`review` 关掉 / 没有 cwd 时落到文件栏）。文件页签下沉成
  // `plobi-files` 之后，`'files'` 随时可能不在栏里——插件一关，硬落过去就是一片空白
  // （`right-rail` 的空态只在 `availableTabs` 空时才出）。落点跟着声明走，
  // 判据收在 `workbench/tab-fallback.ts`（同一条口径另有一份单元测试钉着）。
  const l2FallbackTabId = useMemo(() => fallbackWorkbenchTabId(l2TabDefs), [l2TabDefs])

  // 插件页签的内容：**宿主按它声明的 view 把应用里的那一页真的渲染出来**
  // （不是一个占位——知识库是这块的样板，见 app/views.ts）。
  //
  // 顺带记下**哪几枚是插件自带界面**（`plugin:<目录>[/<入口>]`）：那几枚的内容是一个
  // 独立 origin 的 iframe（`PluginFrame`），一旦挂上就一直吃内存 ⇒ 交给右栏那层按
  // 「打开才实例化、切走就销毁」处理（`mountOnlyWhenActive`）。宿主的页签与
  // 落到宿主 view 的页签**不在**这个名单里，行为一个字节都不变。
  //
  // **策略是"卸载"，不是"保留但隐藏"**（P1 定死，理由三条）：
  // 1. 隐藏（`display:none`）只省了绘制，iframe 里的文档、脚本、定时器、postMessage
  //    通道全都还活着——一个插件页面偷偷 `setInterval` 就一直在烧 CPU，宿主拿它没辙
  //    （跨源，读不到里面）；
  // 2. 卸载才真的把内存还回去：插件界面是独立渲染进程，关掉即回收；
  // 3. 重新打开的代价可控：本地协议读一个 html 是毫秒级（`plobi-plugin://` 走
  //    `protocol.handle`，不走网络），比常驻一堆不可见的插件页面便宜得多。
  // 代价写在这里，别当没发生：切走再切回会**重新加载**，插件页面自己的临时状态
  // （输入框里的半句话、滚动位置）会丢——所以 P2 的能力桥里 `storage.get/set` 是
  // 必需项，插件要保住状态得自己往那儿存。
  const pluginTabContents = useMemo(() => {
    const out: Record<string, ReactNode> = {}
    const framedTabs: string[] = []

    for (const slot of slotRegistry.slotsFor('workspace', 'tabs')) {
      const content = slotRegistry.contentFor('workspace', 'tabs', slot.id)

      if (!content) {
        continue
      }

      const view = content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined)
      const Renderer = view ? viewRenderer(view) : undefined

      if (Renderer && view) {
        out[content.id] = <Renderer />

        // 名单只收**真的解析成插件目录**的那几枚（形状写错的 `plugin:` view 根本
        // 渲染不出来，也就不用替它安排销毁）。
        if (parsePluginView(view)) {
          framedTabs.push(content.id)
        }
      }
    }

    return { contents: out, framedTabs }
  }, [slotRegistry])

  const isL1Workbench = level === 'l1'

  // 预览轨没了（用户 11-09：「界面上只有两张卡片……不要那个预览轨了。删掉它的实现逻辑。」）：
  // 文件与笔记现在作为**工作区卡片**的页签打开（`store/workbench-tabs.ts` 的请求通道 ＋
  // 下面的 `openFileTab`），对话旁不再有第三块。剩下的信号只回答一个问题：
  // 「工作区卡片此刻有没有一条文件页签开着」——⌘/Ctrl+W 靠它决定是关页签还是关整窗。
  const activeWorkbenchTab = isL1Workbench ? l1Active : l2Active
  const workbenchFileTabOpen = Boolean(activeWorkbenchTab?.startsWith('file:'))

  // 文件页签两条腿共用一张 `openFiles` 表，但各自的标签栏是分开的（指挥是
  // agendaWorkbench，首席是 filesWorkbench）。所以「开一个文件」要按当前腿写进
  // 对应的 tab 列表，否则页签会落到另一条腿的栏里、或者干脆不显示。
  const openFileTab = useCallback(
    (target: PreviewTarget, titleOverride?: string) => {
      const key = target.path ?? target.url ?? 'preview'
      const title = titleOverride ?? key.split(/[\\/]/).filter(Boolean).pop() ?? key
      const id = `file:${key}` as RightRailTabId

      // 对话卡**单独展开**的时候，工作区卡片压根没渲染（`focusChat` 那条分支只留主区）
      // ⇒ 页签开着也看不见，用户只会觉得「点了没反应」。所以先把这一档退掉：
      // 两张卡并排回来，页签落在工作区卡片上，看得见。
      if ($cardFocus.get() === 'chat') {
        setCardFocus(null)
      }

      setOpenFiles(files => ({ ...files, [id]: { def: { icon: 'file', id, title }, target } }))

      if (isL1Workbench) {
        setL1Tabs(tabs => (tabs.includes(id) ? tabs : [...tabs, id]))
        setL1Active(id)
        setFileBrowserOpen(true)

        return
      }

      setL2Tabs(tabs => (tabs.includes(id) ? tabs : [...tabs, id]))
      setL2Active(id)
      setFileBrowserOpen(true)
    },
    [isL1Workbench]
  )

  // 「在工作区卡片里开一个页签」的请求通道（WP-TWO-CARDS）：档案卡「相关笔记」那一格、
  // 右栏那些独立组件够不着 `openFileTab`（它在组件内 state 里）⇒ 它们走这条通道，
  // 由这里落成**工作区卡片的一个页签**（预览轨已删，Qoder 那边文件也是这么开的）。
  useEffect(
    () =>
      $workbenchFileOpenRequest.subscribe(request => {
        if (!request) {
          return
        }

        openFileTab(request.target, request.title)
        $workbenchFileOpenRequest.set(null)
      }),
    [openFileTab]
  )

  // 「切到**某一格**页签」的请求（命令面板那颗信箱）：插件贡献的页签落在竖壳还是横壳、
  // 由声明表里的 `shells` 决定，命令面板不知道这层分工 ⇒ 这里按 defs 自己分流写页签。
  // 清了信箱之后用户再手动切走，不会被这颗值拽回来。
  useEffect(
    () =>
      $requestedWorkbenchTab.subscribe(id => {
        if (!id) {
          return
        }

        const tab = id as RightRailTabId
        const inL1 = l1TabDefs.some(def => def.id === tab)
        const inL2 = l2TabDefs.some(def => def.id === tab)

        if (inL1 && (isL1Workbench || !inL2)) {
          setL1Tabs(tabs => (tabs.includes(tab) ? tabs : [...tabs, tab]))
          setL1Active(tab)
        } else if (inL2) {
          setL2Tabs(tabs => (tabs.includes(tab) ? tabs : [...tabs, tab]))
          setL2Active(tab)
        }

        $requestedWorkbenchTab.set(null)
      }),
    [isL1Workbench, l1TabDefs, l2TabDefs]
  )

  // 附件点了在当前右栏开一个页签看内容（用户 10-31）。指挥的标签栏现在也收文件
  // 页签了（`openFileTab` 按腿分流），所以两条腿走同一条路。
  const openAgendaAttachment = useCallback(
    (attachment: { name: string; path: string }) => {
      openFileTab({
        kind: 'file',
        label: attachment.name,
        path: attachment.path,
        source: attachment.path,
        url: fileUrl(attachment.path)
      })
    },
    [openFileTab]
  )

  const handleWorkbenchTabChange = useCallback(
    (tab: RightRailTabId) => {
      if (isL1Workbench) {
        setL1Active(tab)
      } else {
        setL2Active(tab)
      }

      if (tab === 'review') {
        openReview()
      }

      if (tab === 'terminal') {
        setTerminalTakeover(true)
      }
    },
    [isL1Workbench]
  )

  const handleWorkbenchTabOpen = useCallback(
    (tab: RightRailTabId) => {
      if (isL1Workbench) {
        setL1Tabs(tabs => (tabs.includes(tab) ? tabs : [...tabs, tab]))
        setL1Active(tab)
        setFileBrowserOpen(true)
      } else {
        setL2Tabs(tabs => (tabs.includes(tab) ? tabs : [...tabs, tab]))
        setL2Active(tab)
        setFileBrowserOpen(true)
      }

      if (tab === 'review') {
        openReview()
      }

      if (tab === 'terminal') {
        setTerminalTakeover(true)
      }
    },
    [isL1Workbench]
  )

  const commitWorkbenchTabClose = useCallback(
    (tab: RightRailTabId) => {
      const tabs = isL1Workbench ? l1Tabs : l2Tabs
      const active = isL1Workbench ? l1Active : l2Active
      const index = tabs.indexOf(tab)
      const remaining = tabs.filter(id => id !== tab)
      const next = remaining[Math.min(index, remaining.length - 1)] ?? null

      if (isL1Workbench) {
        setL1Tabs(remaining)

        if (active === tab) {
          setL1Active(next)
        }
      } else {
        setL2Tabs(remaining)

        if (active === tab) {
          setL2Active(next)
        }
      }

      if (tab.startsWith('file:')) {
        setOpenFiles(files => {
          const next = { ...files }
          delete next[tab]

          return next
        })
      }

      if (tab === 'review') {
        closeReview()
      }

      if (tab === 'terminal') {
        setTerminalTakeover(false)
      }
    },
    [isL1Workbench, l1Active, l1Tabs, l2Active, l2Tabs]
  )

  const handleWorkbenchTabClose = useCallback(
    (tab: RightRailTabId) => {
      if (!tab.startsWith('file:')) {
        commitWorkbenchTabClose(tab)

        return
      }

      const target = openFiles[tab]?.target
      const filePath = target?.path ?? ''
      const officeEditable = /\.(xlsx|docx|pptx)$/iu.test(filePath)

      if (!officeEditable) {
        if (target?.url && dirtyPreviewUrls[target.url]) {
          setDirtyCloseTab(tab)

          return
        }

        commitWorkbenchTabClose(tab)

        return
      }

      commitWorkbenchTabClose(tab)
    },
    [commitWorkbenchTabClose, dirtyPreviewUrls, openFiles]
  )

  // Publish a read-only snapshot for agents: which files the human has open,
  // which editor owns them, and whether the editor has unsaved work. Debounced
  // so a burst of tab changes doesn't rewrite the file repeatedly; Office dirty
  // state is re-queried every few seconds because it lives in the webview.
  const publishOpenFilesSnapshot = useCallback(async () => {
    const activeTab = isL1Workbench ? l1Active : l2Active

    const files: Array<{
      active: boolean
      dirty: boolean | null
      editor: string
      path: string
      title: string
    }> = []

    for (const [id, entry] of Object.entries(openFiles)) {
      const path = entry.target.path ?? ''

      if (!path) {
        continue
      }

      const officePlugin = /\.(xlsx|docx|pptx)$/iu.test(path)
      const previewOnly = /\.(xls|pdf)$/iu.test(path)
      const editor = officePlugin ? 'plugin' : previewOnly ? 'preview' : 'text'

      const dirty =
        editor === 'text'
          ? Boolean(entry.target.url && dirtyPreviewUrls[entry.target.url])
          : null

      files.push({
        active: id === activeTab,
        dirty,
        editor,
        path,
        title: entry.def.title
      })
    }

    void window.plobiDesktop?.setOpenFilesSnapshot?.({
      agentId: activeAgentId || 'l1',
      files,
      workspace: agentCwd
    })
  }, [activeAgentId, agentCwd, dirtyPreviewUrls, isL1Workbench, l1Active, l2Active, openFiles])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void publishOpenFilesSnapshot()
    }, 250)

    return () => window.clearTimeout(timer)
  }, [publishOpenFilesSnapshot])

  useEffect(() => {
    const hasOffice = Object.values(openFiles).some(({ target }) =>
      /\.(xlsx|docx|pptx)$/iu.test(target.path ?? '')
    )

    if (!hasOffice) {
      return
    }

    const timer = window.setInterval(() => {
      void publishOpenFilesSnapshot()
    }, 4000)

    return () => window.clearInterval(timer)
  }, [openFiles, publishOpenFilesSnapshot])

  // The terminal is a right-rail tab now; the store stays the single open/close
  // signal so the status stack, command palette and keybinds keep working.
  useEffect(() => {
    if (!level) {
      return
    }

    if (terminalTakeover) {
      if (isL1Workbench) {
        setL1Tabs(tabs => (tabs.includes('terminal') ? tabs : [...tabs, 'terminal']))
        setL1Active('terminal')
        setFileBrowserOpen(true)
      } else {
        setL2Tabs(tabs => (tabs.includes('terminal') ? tabs : [...tabs, 'terminal']))
        setL2Active('terminal')
        setFileBrowserOpen(true)
      }

      return
    }

    if (l1Tabs.includes('terminal')) {
      const index = l1Tabs.indexOf('terminal')
      const remaining = l1Tabs.filter(id => id !== 'terminal')
      setL1Tabs(remaining)

      if (l1Active === 'terminal') {
        setL1Active(remaining[Math.min(index, remaining.length - 1)] ?? null)
      }
    }

    if (l2Tabs.includes('terminal')) {
      const index = l2Tabs.indexOf('terminal')
      const remaining = l2Tabs.filter(id => id !== 'terminal')
      setL2Tabs(remaining)

      if (l2Active === 'terminal') {
        setL2Active(remaining[Math.min(index, remaining.length - 1)] ?? null)
      }
    }
  }, [level, terminalTakeover])

  // Ctrl+G still drives `$reviewOpen`; the principal workbench follows it and opens the
  // same rail column instead of a second Pane.
  useEffect(() => {
    if (!isL2 || !reviewOpen || !agentCwd.trim()) {
      return
    }

    setL2Tabs(tabs => (tabs.includes('review') ? tabs : [...tabs, 'review']))
    setL2Active('review')
    setFileBrowserOpen(true)
  }, [agentCwd, isL2, reviewOpen])

  useEffect(() => {
    if (!isL2 || reviewOpen) {
      return
    }

    // 落点跟着「还剩哪些页签」走（`l2FallbackTabId`），不再写死 `files`。
    setL2Active(active => (active === 'review' ? l2FallbackTabId : active))
  }, [isL2, l2FallbackTabId, reviewOpen])

  // An Agent with no bound folder has no repo to review; keep the tab out of
  // the strip instead of letting it read the conductor remembered workspace.
  useEffect(() => {
    if (!isL2 || agentCwd.trim()) {
      return
    }

    setL2Tabs(tabs => tabs.filter(id => id !== 'review'))
    setL2Active(active => (active === 'review' ? l2FallbackTabId : active))
  }, [agentCwd, isL2, l2FallbackTabId])

  // The principal workbench is the counterpart of Qoder's right rail: show it once on
  // entering a workspace instead of hiding the tabs behind Ctrl+J.
  const l2WorkbenchAutoOpened = useRef(false)
  useEffect(() => {
    if (!isL2 || l2WorkbenchAutoOpened.current) {
      return
    }

    l2WorkbenchAutoOpened.current = true
    setFileBrowserOpen(true)
  }, [isL2])

  // 文件页签按「Agent 作用域 + 工作区」独立记住：避免指挥与其它 Agent 共享同一套页签。
  const fileTabsByWorkspace = useRef<Record<string, OpenFileTabs>>({})
  const openFilesRef = useRef(openFiles)
  openFilesRef.current = openFiles
  const fileTabsScope = isL1Workbench ? 'conductor' : activeAgentId || 'agent'
  const fileTabsScopeKey = `${fileTabsScope}::${agentCwd}`
  // 起点是空串：第一次进入某个作用域也要走「恢复」那一支，否则重启后明明存过也回不来。
  const previousWorkspaceRef = useRef<string>('')

  useEffect(() => {
    const previous = previousWorkspaceRef.current

    if (previous === fileTabsScopeKey) {
      return
    }

    previousWorkspaceRef.current = fileTabsScopeKey

    if (previous) {
      fileTabsByWorkspace.current[previous] = openFilesRef.current
    }

    const restored = fileTabsByWorkspace.current[fileTabsScopeKey] ?? loadFileTabs(fileTabsScopeKey)
    fileTabsByWorkspace.current[fileTabsScopeKey] = restored

    const fileIds = Object.keys(restored).filter(id => id.startsWith('file:')) as RightRailTabId[]

    setOpenFiles(restored)

    // 只更新当前腿自己的标签栏，不再把指挥打开的页签带进其它 Agent（或反向覆盖）。
    if (isL1Workbench) {
      setL1Tabs(tabs => [...tabs.filter(id => !id.startsWith('file:')), ...fileIds])
      setL1Active(active => (active?.startsWith('file:') ? (fileIds[0] ?? null) : active))
    } else {
      setL2Tabs(tabs => [...tabs.filter(id => !id.startsWith('file:')), ...fileIds])
      setL2Active(active => (active?.startsWith('file:') ? (fileIds[0] ?? l2FallbackTabId) : active))
    }
  }, [fileTabsScopeKey, isL1Workbench, l2FallbackTabId])

  // 页签一有变化就落盘，重启后还能回到原样。写失败静默（页签只是便利）。
  useEffect(() => {
    persistFileTabs(fileTabsScopeKey, openFiles)
  }, [fileTabsScopeKey, openFiles])

  // active 指着一条已经不在栏里的 id 时（关标签、清文件页签、附件被移走），
  // 落回第一个还在的标签——否则每个 panel 都是 hidden，整栏一片空白。
  useEffect(() => {
    if (l1Active && !l1Tabs.includes(l1Active)) {
      setL1Active(l1Tabs[0] ?? null)
    }
  }, [l1Active, l1Tabs])

  // 首席那一腿的同一件事，但判据是**这一格还能不能渲染**（`workbenchTabDefsById`
  // 里的声明 + 已打开的文件页签），不只是"还在 `l2Tabs` 里"：插件被关掉时，页签声明
  // 整条消失，`l2Tabs` 里那个 id 却还留着——不收拾就会停在一条渲染不出来的页签上。
  // 收拾的顺序：先看还有没有能渲染的页签，有就落第一格，没有就 `null`（右栏出空态）。
  useEffect(() => {
    if (!l2Active) {
      return
    }

    const renderable = (id: RightRailTabId) =>
      workbenchTabDefsById.has(id) || Boolean(openFiles[id])

    if (renderable(l2Active)) {
      return
    }

    setL2Active(l2Tabs.find(renderable) ?? null)
  }, [l2Active, l2Tabs, openFiles, workbenchTabDefsById])

  // 指挥的标签栏也收文件页签（用户 10-31：日程附件点开就在这一栏看内容）。
  const l1OpenTabDefs = l1Tabs
    .map(id => workbenchTabDefsById.get(id) ?? openFiles[id]?.def)
    .filter((def): def is RightRailTabDef => Boolean(def))

  const l2OpenTabDefs = l2Tabs
    .map(id => workbenchTabDefsById.get(id) ?? openFiles[id]?.def)
    .filter((def): def is RightRailTabDef => Boolean(def))



  useEffect(() => {
    if (!level) {
      return
    }

    document.title = secretaryShellLabel(level, t.console.chiefSecretary, consoleAgents)
  }, [consoleAgents, level, t.console.chiefSecretary])

  useEffect(() => {
    if (level !== 'l1') {
      return
    }

    const profile = normalizeProfileKey($scopeAgent.get() || 'default')

    if (readL1MainSessionId(profile)) {
      return
    }

    const id = selectedStoredSessionId || activeSessionId

    if (id) {
      writeL1MainSessionId(profile, id)
    }
  }, [activeSessionId, level, selectedStoredSessionId])

  const titlebarToolGroups = useGroupRegistry<TitlebarTool>()
  const statusbarItemGroups = useGroupRegistry<StatusbarItem>()
  const setStatusbarItemGroup = statusbarItemGroups.set

  const {
    activeSessionIdRef,
    ensureSessionState,
    runtimeIdByStoredSessionIdRef,
    selectedStoredSessionIdRef,
    sessionStateByRuntimeIdRef,
    syncSessionStateToView,
    updateSessionState
  } = useSessionStateCache({
    activeSessionId,
    busyRef,
    selectedStoredSessionId,
    setAwaitingResponse,
    setBusy,
    setMessages
  })

  const { connectionRef, gatewayRef, requestGateway } = useGatewayRequest()

  // ⌘/Ctrl+W 在「有文件页签开着」时关页签，否则交给主进程关整窗。
  // 预览轨删掉之后这个开关的语义跟着换了：判据从「预览轨在不在」变成「工作区卡里有没有
  // 文件页签」，壳层那边（`window_cmds` 的 `setPreviewShortcutActive`）一个字没改。
  useEffect(() => {
    window.plobiDesktop?.setPreviewShortcutActive?.(
      Boolean(secretaryShellOpen && workbenchFileTabOpen)
    )
  }, [workbenchFileTabOpen, secretaryShellOpen])

  useEffect(() => {
    startUpdatePoller()
    const unsubscribe = window.plobiDesktop?.onOpenUpdatesRequested?.(() => openUpdatesWindow())

    return () => {
      unsubscribe?.()
      stopUpdatePoller()
    }
  }, [])

  // Remember the open chat so a relaunch reopens it instead of an empty new-chat.
  useEffect(() => {
    if (routedSessionId) {
      setRememberedSessionId(routedSessionId)
    }
  }, [routedSessionId])

  // Restore that chat once, on cold start only (we're at the new-chat route and
  // haven't navigated yet). A dead/deleted id self-clears via the exhausted latch
  // below, so we never boot-loop into an error screen.
  //
  // U6: cold start now lands on `/` = the S1 console (spec §3.5), so this only
  // fires when the app boots straight into `/new` (the fresh-draft chat). The
  // remembered session stays one click away in the sidebar instead of hijacking
  // the landing surface.
  const restoredLastSessionRef = useRef(false)
  useEffect(() => {
    if (restoredLastSessionRef.current) {
      return
    }

    restoredLastSessionRef.current = true
    const lastSurface = chatSurfaceReturnPath()

    if (location.pathname === HOME_ROUTE && lastSurface.startsWith('/agent/')) {
      navigate(lastSurface, { replace: true })

      return
    }

    const last = getRememberedSessionId()

    if (last && location.pathname === NEW_CHAT_ROUTE) {
      navigate(sessionRoute(last), { replace: true })
    }
  }, [location.pathname, navigate])

  useEffect(() => {
    if (resumeExhaustedSessionId && getRememberedSessionId() === resumeExhaustedSessionId) {
      setRememberedSessionId(null)
    }
  }, [resumeExhaustedSessionId])

  // Notification click: the main process already focused the window; jump to its
  // session. Notifications are tagged with the gateway *runtime* session id, but
  // the chat route is keyed by the *stored* id — navigating with the runtime id
  // resumes a non-existent stored session ("session not found") and strands the
  // user. Translate runtime -> stored before navigating.
  useEffect(() => {
    const unsubscribe = window.plobiDesktop?.onFocusSession?.(sessionId => {
      if (sessionId) {
        navigate(sessionRoute(storedSessionIdForNotification(sessionId, runtimeIdByStoredSessionIdRef.current)))
      }
    })

    return () => unsubscribe?.()
  }, [navigate, runtimeIdByStoredSessionIdRef])

  // Notification action button (Approve/Reject) — resolve in place, no navigation.
  useEffect(() => {
    const unsubscribe = window.plobiDesktop?.onNotificationAction?.(({ actionId, sessionId }) => {
      void respondToApprovalAction(sessionId ?? null, actionId)
    })

    return () => unsubscribe?.()
  }, [])

  // plobi:// deep links (e.g. a docs "Send to App" button for an automation blueprint).
  // Build the equivalent /blueprint slash command from the payload and drop
  // it into the composer — the user reviews/edits, then sends; the agent (or
  // the shared command handler) creates the job. Signal readiness so a link
  // that arrived during boot is flushed exactly once.
  useEffect(() => {
    const unsubscribe = window.plobiDesktop?.onDeepLink?.(payload => {
      if (!payload || payload.kind !== 'blueprint' || !payload.name) {
        return
      }

      const slots = Object.entries(payload.params || {})
        .map(([k, v]) => {
          const sval = /\s/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v

          return `${k}=${sval}`
        })
        .join(' ')

      const command = `/blueprint ${payload.name}${slots ? ' ' + slots : ''}`
      requestComposerInsert(command, { mode: 'block', target: 'main' })
      requestComposerFocus('main')
    })

    // Tell the main process the renderer is ready to receive deep links.
    void window.plobiDesktop?.signalDeepLinkReady?.()

    return () => unsubscribe?.()
  }, [])

  // ⌘/Ctrl+W 关的是**工作区卡片**当前那条页签（预览轨删掉之后，页签只剩这一处了）。
  // 这个键盘监听是挂载时注册一次的，而「当前页签」和「关页签的动作」每渲染都变 ⇒
  // 走 ref 取最新值，别让闭包抱着一份旧的。
  const activeWorkbenchTabRef = useRef<null | RightRailTabId>(null)
  activeWorkbenchTabRef.current = activeWorkbenchTab
  const closeWorkbenchTabRef = useRef(handleWorkbenchTabClose)
  closeWorkbenchTabRef.current = handleWorkbenchTabClose

  useEffect(() => {
    const closeActiveWorkbenchTab = () => {
      const tab = activeWorkbenchTabRef.current

      if (tab) {
        closeWorkbenchTabRef.current(tab)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey || event.key.toLowerCase() !== 'w' || (!event.metaKey && !event.ctrlKey)) {
        return
      }

      // Terminal focused: ⌘W closes the active terminal. Ctrl+W is left untouched
      // for the shell's werase, and nothing else may steal ⌘/Ctrl+W from a
      // focused terminal (so it never closes a preview tab out from under it).
      if (isFocusWithin('[data-terminal]')) {
        if (event.metaKey && !event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          closeActiveTerminal()
        }

        return
      }

      // Otherwise ⌘/Ctrl+W closes the active workbench tab when one is open.
      if (activeWorkbenchTabRef.current) {
        event.preventDefault()
        event.stopPropagation()
        closeActiveWorkbenchTab()
      }
    }

    const unsubscribe = window.plobiDesktop?.onClosePreviewRequested?.(closeActiveWorkbenchTab)

    window.addEventListener('keydown', onKeyDown, { capture: true })

    return () => {
      unsubscribe?.()
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [])

  const {
    loadMoreMessagingForPlatform,
    loadMoreSessions,
    loadMoreSessionsForProfile,
    refreshCronJobs,
    refreshMessagingSessions,
    refreshSessions
  } = useSessionListActions({ profileScope })

  // Another window mutated the shared session list (e.g. a chat started in the
  // pop-out). Re-pull so the sidebar reflects it. Pop-outs have no sidebar, so
  // only real windows bother.
  useEffect(() => {
    if (isSecondaryWindow()) {
      return
    }

    return onSessionsChanged(() => void refreshSessions().catch(() => undefined))
  }, [refreshSessions])

  const { toggleSelectedPin } = useSessionPinToggle()

  const { inferenceStatus, statusSnapshot } = useStatusSnapshot(gatewayState, requestGateway)

  const updateActiveSessionRuntimeInfo = useCallback(
    (info: { branch?: string; cwd?: string }) => {
      const sessionId = activeSessionIdRef.current

      if (!sessionId) {
        return
      }

      updateSessionState(sessionId, state => ({
        ...state,
        branch: info.branch ?? state.branch,
        cwd: info.cwd ?? state.cwd
      }))
    },
    [activeSessionIdRef, updateSessionState]
  )

  const { refreshProjectBranch } = useCwdActions({
    activeSessionId,
    activeSessionIdRef,
    onSessionRuntimeInfo: updateActiveSessionRuntimeInfo,
    requestGateway
  })

  const { refreshPlobiConfig, sttEnabled, voiceMaxRecordingSeconds } = usePlobiConfig({
    activeSessionIdRef,
    refreshProjectBranch
  })

  const { refreshCurrentModel, selectModel, updateModelOptionsCache } = useModelControls({
    activeSessionId,
    isAgentSession: isL2,
    scope: chatScope,
    queryClient,
    requestGateway
  })

  const openProviderSettings = useCallback(() => {
    navigate(`${SETTINGS_ROUTE}?tab=providers`)
  }, [navigate])

  const modelMenuContent = useMemo(
    () =>
      gatewayState === 'open' ? (
        <ModelMenuPanel
          gateway={gatewayRef.current || undefined}
          onSelectModel={selectModel}
          requestGateway={requestGateway}
        />
      ) : null,
    [gatewayRef, gatewayState, requestGateway, selectModel]
  )

  useContextSuggestions({
    activeSessionId,
    activeSessionIdRef,
    currentCwd,
    gatewayState,
    requestGateway
  })

  const { hydrateFromStoredSession, refreshActiveMessagingTranscript } = useTranscriptRehydration({
    activeSessionIdRef,
    busyRef,
    selectedStoredSessionIdRef,
    updateSessionState
  })

  const {
    appendAssistantDelta,
    appendReasoningDelta,
    completeAssistantMessage,
    failAssistantMessage,
    handleGatewayEvent
  } = useMessageStream({
    activeSessionIdRef,
    hydrateFromStoredSession,
    queryClient,
    refreshPlobiConfig,
    refreshSessions,
    sessionStateByRuntimeIdRef,
    updateSessionState
  })

  // 预览轨删掉之后，这个 hook 只剩「路由」这一半职责（把 Agent 提到的文件送进工作区卡的
  // 页签）；`restartPreviewServer` 是给轨里那颗「重启预览服务器」按钮用的，随轨一起没了。
  const { handleDesktopGatewayEvent } = usePreviewRouting({
    activeSessionIdRef,
    baseHandleGatewayEvent: handleGatewayEvent,
    currentCwd,
    currentView,
    requestGateway,
    routedSessionId,
    selectedStoredSessionId
  })

  const {
    archiveSession,
    branchCurrentSession,
    branchStoredSession,
    createBackendSessionForSend,
    openSettings,
    removeSession,
    resumeSession,
    selectSidebarItem,
    startFreshSessionDraft
  } = useSessionActions({
    activeSessionId,
    activeSessionIdRef,
    busyRef,
    creatingSessionRef,
    ensureSessionState,
    getRouteToken,
    navigate,
    requestGateway,
    runtimeIdByStoredSessionIdRef,
    selectedStoredSessionId,
    selectedStoredSessionIdRef,
    sessionStateByRuntimeIdRef,
    syncSessionStateToView,
    updateSessionState
  })

  const { startFreshConversation, prepareFreshDraftInPlace } = useConversationReset({
    busyRef,
    activeSessionIdRef,
    selectedStoredSessionIdRef,
    level,
    startFreshSessionDraft
  })

  // Single global listener for every rebindable hotkey (incl. profile switching)
  // plus the on-screen keybind editor's capture mode.
  useKeybinds({
    // 裁定 38/39 (WP-AGENT-MOUTH): ⌘N must not open a second conversation for an
    // Agent. On a secretary route it restarts the one mouth that Agent already
    // has, in place; off it (mainline session chat) it still starts a new chat.
    startFreshSession: startFreshConversation,
    toggleCommandCenter,
    toggleSelectedPin
  })

  // Swapping the live gateway to another profile must re-pull that profile's
  // global model + active-profile pill. Both are nanostores, so the blanket
  // invalidateQueries() the profile store fires on swap doesn't touch them —
  // without this the statusbar keeps showing the previous profile's model
  // (the "forgets the LLM setting" report). gatewayState stays 'open' across a
  // swap (background sockets persist), so the open→open effect won't re-run.
  useScopeSync({
    activeSessionId,
    chatScope,
    freshDraftReady,
    gatewayState,
    refreshCurrentModel,
    refreshPlobiConfig,
    refreshSessions
  })

  const composer = useComposerActions({
    activeSessionId,
    currentCwd,
    requestGateway
  })

  const branchInNewChat = useCallback(
    async (messageId?: string) => {
      const branched = await branchCurrentSession(messageId)

      if (branched) {
        await refreshSessions().catch(() => undefined)
      }

      return branched
    },
    [branchCurrentSession, refreshSessions]
  )

  const { dismissError } = useMessageErrorDismiss({ activeSessionIdRef, updateSessionState })

  const { startSessionInWorkspace } = useWorkspaceSessionStart({ requestGateway, startFreshSessionDraft })

  const handleSkinCommand = useSkinCommand()

  const {
    cancelRun,
    editMessage,
    handleThreadMessagesChange,
    reloadFromMessage,
    restoreToMessage,
    steerPrompt,
    submitText,
    transcribeVoiceAudio
  } = usePromptActions({
    activeSessionId,
    activeSessionIdRef,
    branchCurrentSession: branchInNewChat,
    busyRef,
    createBackendSessionForSend,
    getRouteToken,
    handleSkinCommand,
    openMemoryGraph: openStarmap,
    refreshSessions,
    requestGateway,
    resumeStoredSession: resumeSession,
    selectedStoredSessionIdRef,
    // `/new` and its `/reset` alias restart the mouth this shell is showing
    // instead of routing to the retired `/new` chat surface.
    startFreshSessionDraft: startFreshConversation,
    sttEnabled,
    updateSessionState
  })

  // The popped-out pet drives two actions back into the app: send a prompt, and
  // open the most recent thread. Both are registered ONCE through refs that track
  // the latest callbacks — re-registering on every `submitText`/`resumeSession`
  // identity change left a brief window where the handler was nulled (cleanup
  // before re-register), which could drop a submit fired from the overlay (e.g.
  // creating a session from the new-session screen). The ref form keeps a stable,
  // always-current handler. Primary window only — it owns the overlay.
  const submitTextRef = useRef(submitText)
  submitTextRef.current = submitText
  const cancelRunRef = useRef(cancelRun)
  cancelRunRef.current = cancelRun
  const resumeSessionRef = useRef(resumeSession)
  resumeSessionRef.current = resumeSession
  const requestGatewayRef = useRef(requestGateway)

  // Stable callbacks backed by refs — safe to pass into useMemo/useEffect
  // without causing re-computation on every render.
  const stableCancel = useCallback(() => void cancelRunRef.current(), [])

  const stableSubmit = useCallback(
    (text: string, options?: { attachments?: ComposerAttachment[]; fromQueue?: boolean }) =>
      submitTextRef.current(text, options),
    []
  )

  requestGatewayRef.current = requestGateway
  const refreshSessionsRef = useRef(refreshSessions)
  refreshSessionsRef.current = refreshSessions

  // WP-C: bind the live gateway + transcript to the secretary identity of the
  // current route so conductor and principal never share one conversation (ARCH-RULINGS 裁定
  // 1/3). 指挥 → master when that profile exists; 首席 → the agent's profile + its
  // latest session (or a fresh in-place draft). Re-runs on every conductor↔principal switch.
  // Uses resumeSessionRef so identity churn on the callback does not re-bind
  // mid-conversation.
  useEffect(() => {
    if (!level || gatewayState !== 'open') {
      return
    }

    let cancelled = false

    // 上一屏是谁：只有**从首席回来**才点亮回首席那一段的进入态（冷启动落在
    // 首席时不该闪一下加载态）。
    const cameFromL2 = previousLevelRef.current !== null && previousLevelRef.current !== 'l1'

    previousLevelRef.current = level

    void (async () => {
      if (level === 'l1') {
        // 回首席也要有进入态（用户 11-28 22:4x：「从首席界面返回指挥的时候没有
        // 加载态。总是标题变成：指挥，但是聊天内容还是上一个界面的。很久都没有
        // 变化。」）——**病根**：进首席点亮进入态、回指挥不点亮 ⇒ 下面那段 await
        // （换网关 → 刷新会话 → resume 指挥那张嘴）期间，中间栏一直显示上一个
        // 首席的转录，而标题已经跟着 `level` 变成「指挥」了 ⇒ 看着像卡住。
        //
        // 与进首席 **同形**（都是"换一张嘴"）：复用同一台状态机，不另起一套。
        if (cameFromL2) {
          $agentEnter.set(beginReturningToChief(t.console.chiefSecretary))
        }

        // 回指挥就离开 Agent 作用域：右栏回到指挥自己的工作目录（remembered /
        // 配置的默认目录），而不是停在刚才那个 Agent 的文件夹里。
        releaseAgentCwd()

        // 「下一次新聊天去哪」的显式意图也必须跟着离开 Agent 作用域（2026-12-01
        // 用户报：回指挥后每条发言都被登记到 Resonote 名下、指挥的对话每次都被
        // 清成新对话）。`$newChatProfile` 旧语义是「只由用户显式切 profile 写入、
        // 由 New Session 快捷键清空」——从侧栏进过一次首席之后它就永久黏住那个
        // profile，而回指挥只换网关（`$scopeAgent`）不碰它。于是
        // `createBackendSessionForSend` 里 `$newChatProfile ?? $scopeAgent` 取到
        // 的是上一个 Agent ⇒ 会话 agent_id = 首席名、cwd = 那个项目、人设也是它；
        // 而回指挥侧栏按指挥格（agent_id 空串）捞会话永远捞不到 ⇒ 每次都
        // `prepareFreshDraftInPlace()`，读作「对话被清空」。清成 null 后回落到
        // `$scopeAgent`，即刚刚归位好的指挥 home。
        if (l1ForgetsNewChatProfile(level)) {
          $newChatProfile.set(null)
        }

        await refreshConsoleAgents()

        if (cancelled) {
          return
        }

        try {
          await refreshProfiles()
        } catch {
          return
        }

        if (cancelled) {
          return
        }

        // 裁定 6: no `master` profile → stay on the current gateway. Never
        // `ensureGatewayProfile('master')` for a missing profile (WP-G3).
        // Either way we MUST still bind a session for the active profile —
        // returning early left a stale principal runtime id in the center while the
        // sidebar showed "No sessions yet", so the next send 404'd.
        let masterBound: 'bound-master' | 'stayed'

        try {
          masterBound = await bindL1GatewayIfMasterExists({
            ensureGatewayProfile,
            profiles: $profiles.get()
          })
        } catch {
          return
        }

        if (cancelled) {
          return
        }

        let profileForSessions: string

        if (masterBound === 'bound-master') {
          profileForSessions = 'master'
        } else {
          // After principal the live gateway is often still on the agent profile.
          // Resolve back to the conductor home (remembered default/custom) before
          // picking the mainline — otherwise the center keeps the principal chat.
          // 首席的作用域键是**名册 name**（身份键那一族），不是名册响应里那一格
          // `profile`——它 11-06 起后端不再给（`5fbafaa1`）⇒ 恒空 ⇒ 这一份集合会
          // 恒空 ⇒ 「当前在跟哪个 Agent 说话」判不出来 ⇒ 指挥归位判据失灵。
          const agentProfiles = $consoleAgents
            .get()
            .map(agent => (agent.id || '').trim())
            .filter(Boolean)

          profileForSessions = resolveL1HomeProfile({
            activeProfile: $scopeAgent.get(),
            agentProfiles,
            rememberedHome: l1GatewayProfileRef.current
          })
          const live = normalizeProfileKey($scopeAgent.get() || 'default')

          if (live !== profileForSessions) {
            try {
              await ensureGatewayProfile(profileForSessions)
            } catch {
              prepareFreshDraftInPlace()

              return
            }

            if (cancelled) {
              return
            }

            if ($gatewayState.get() !== 'open') {
              prepareFreshDraftInPlace()

              return
            }
          }
        }

        await refreshSessionsRef.current().catch(() => undefined)

        if (cancelled) {
          return
        }

        // 指挥**只有一张嘴**（用户 10-30：「侧栏没有会话概念了。就一张嘴。永远都只有一张嘴。」）。
        // 那张嘴＝这个家上**最新的一条有内容的会话**——不再读"记住的主线"（它会
        // 把嘴钉在几天前那条上，之后每条新对话都被归档掉 ⇒「聊天记录不见了」）。
        const existing = pickL1Mouth($sessions.get(), profileForSessions)

        if (existing) {
          await resumeSessionRef.current(existing.id)
        } else {
          prepareFreshDraftInPlace()
        }

        if (cancelled) {
          return
        }

        l1GatewayProfileRef.current = profileForSessions

        return
      }

      const agentId = level.l2

      // 点下去这一帧就要有态：名字从名册缓存里拿（一次网络都不等）。
      const rosterRow = $consoleAgents.get().find(a => a.id === agentId)

      $agentEnter.set(beginEntering(rosterRow?.name || rosterRow?.id || ''))

      // 身份 = 名册那一行的 name（裁定 178 乙案「名册行即身份」＋裁定 180「单库 ＋
      // `sessions.agent_id` ＝名册 name」＋SINGLE-GATEWAY §3.4「身份是请求属性，不是
      // 进程属性」）：桌面把它随请求带下去，后端按名册行解析，落到 `sessions.agent_id`。
      //
      // ⚠️ 以前这里取的是名册响应里那一格 `profile`：11-06 已被 `5fbafaa1`
      // （`WP-PROFILE-CANCEL`）从响应里删掉了 ⇒ 取到的是**恒空串** ⇒ 下面那道
      // 「没有 profile ⇒ 数据条目」的门**恒真** ⇒ 每个首席都开一张空草稿、
      // **从不 resume 自己那条会话** ⇒ 对话一换界面就消失（用户 11-10 23:02 报）。
      // 派生 slug 与其翻译表 2026-11-16 已整层删除——名册行自己的 `id`
      // （`<role>-<name>` 门牌）就是那个身份键，桌面不必再算别的。
      const identity = l2IdentityKey(rosterRow, agentId)

      let sessionId = ''
      let overviewFailed = false
      // R-013 (裁定 20): the bound folder served by the overview. Stays null
      // when the overview itself failed — then the cwd is left untouched
      // rather than pretending we know the binding.
      let agentProjectPath: null | string = null

      try {
        const overview = await getAgentOverview(agentId)

        if (cancelled) {
          return
        }

        sessionId = overview.sessionId?.trim() || ''
        agentProjectPath = (overview.projectPath ?? '').trim()
      } catch {
        // Offline / mock miss — still try the registry-default profile name.
        overviewFailed = true
      }

      // Mount the agent's bound folder for the right-rail file tree.
      //
      // 2026-10-21 用户报「不管进什么 Agent，右边的目录都是 Aura 的」——两条
      // 一起修：① 这里改成 `setAgentCwd`（作用域绑定，不写指挥的 remembered，
      // 且让 `refreshPlobiConfig` 不许再用 `terminal.cwd` 盖它）；② 概览失败
      // 时**显式清空**，不再"保留不动"——上一版注释写的是"left untouched"，
      // 结果就是继承上一个 Agent（通常是 Aura）的目录，看起来像"目录不跟着走"。
      // 空目录（butler 类、没绑定文件夹）也走同一条：清空，显示空态提示。
      const mountAgentCwd = () => {
        setAgentCwd(overviewFailed ? '' : (agentProjectPath ?? ''))
      }

      if (cancelled) {
        return
      }

      // The agent's identity is registry-authoritative: it names WHICH agent this
      // screen talks to (row-level `sessions.agent_id`, 裁定 180). The desktop
      // carries it as a request attribute (`X-Plobi-Agent` / `?profile=` for REST,
      // `session.create`'s `profile` param for WS) — one backend serves every
      // agent (SINGLE-GATEWAY §3.3/§3.5). Do NOT gate the bind on `$profiles`
      // (the user-facing list from GET /api/profiles): agent identities are never
      // in that list, so the old gate silently skipped the bind and the first principal
      // message landed on the PRIMARY backend instead of the agent's. Bind
      // unconditionally; the registry is the source of truth.
      const previousProfile = $scopeAgent.get()

      // 「点进去会不会必然失败」这一格判据只有后端那一格 `navigable`（R-072）：
      // 没有运行时可绑的那种行（课程数据条目／保留名／已归档）⇒ 不给它起后端、
      // 不替它编一个家。走与「绑不上」同一条既有路径——留在原地、开一张新草稿，
      // 不排任何重试。区别只在过渡那句说什么：概览取不到要说"后端没答上"，
      // 取到了而这一行本来就没后端，要说中性那句。
      if (l2NotNavigable(rosterRow)) {
        if (overviewFailed) {
          $agentEnter.set(enterFailure('no-overview'))
        } else {
          $agentEnter.set(endEntering())
        }

        // 数据条目也要把右栏钉到**它自己**的目录（或清空），不留在上一个
        // Agent 的文件夹里——否则「点了这个、右栏还是上一个」看着就像坏了。
        setAgentCwd(agentProjectPath ?? '')
        prepareFreshDraftInPlace()

        return
      }

      // Refresh conductor home from the scope we're leaving when it is still an conductor
      // scope; keep the remembered home when hopping principal→principal (agent→agent).
      l1GatewayProfileRef.current = resolveL1HomeProfile({
        activeProfile: previousProfile,
        agentProfiles: $consoleAgents
          .get()
          .map(agent => (agent.id || '').trim())
          .filter(Boolean),
        rememberedHome: l1GatewayProfileRef.current
      })

      try {
        await ensureGatewayProfile(identity)
      } catch {
        $agentEnter.set(enterFailure('spawn'))
        await ensureGatewayProfile(previousProfile).catch(() => undefined)
        // 没绑上就回到指挥那一屏，cwd 也跟着回指挥——别让它停在半路的 Agent 目录。
        releaseAgentCwd()
        prepareFreshDraftInPlace()

        return
      }

      // `ensureGatewayProfile` activates the secondary socket even when the pool
      // backend is unreachable (it schedules a reconnect and leaves the gateway
      // connecting/closed). Verify the bind actually opened before trusting it —
      // otherwise the shell strands on a dead socket and principal looks "unenterable".
      // Revert to the prior profile and show an empty draft so `/agent/:id`
      // stays reachable.
      if ($gatewayState.get() !== 'open') {
        $agentEnter.set(enterFailure('bind'))
        await ensureGatewayProfile(previousProfile).catch(() => undefined)
        releaseAgentCwd()
        prepareFreshDraftInPlace()

        return
      }

      if (cancelled) {
        return
      }

      // Profile swap updates `$profileScope` immediately; refresh using the
      // live atom so N3's injected principal session is in `$sessions` before resume.
      await refreshSessionsRef.current().catch(() => undefined)

      if (cancelled) {
        return
      }

      // Only resume a session the desktop can see after that refresh. Overview
      // mock ids (and stale REST ids) would otherwise burn a failed resume
      // against the freshly switched profile.
      const knownSession = findKnownOverviewSession($sessions.get(), sessionId)

      if (knownSession && sessionId) {
        try {
          await resumeSessionRef.current(sessionId)

          mountAgentCwd()

          return
        } catch {
          // Fall through to an empty draft on this profile.
        }
      }

      if (cancelled) {
        return
      }

      // 概览取不到 ⇒ 后端没答上「这个 Agent 该显示哪条会话」⇒ 说真话，别装成
      // 「它还没有对话」。旧形状里这句被数据条目那道门带着走，而那道门 11-06
      // 之后恒真 ⇒ 这句话跟着一起不显示了（用户只看到一张空草稿）。
      if (overviewFailed) {
        $agentEnter.set(enterFailure('no-overview'))
      }

      prepareFreshDraftInPlace()
      mountAgentCwd()
    })().catch(() => undefined).finally(() => {
      // 六条出口走不到终态的那几条（含概览后提前 return 的分支）由这里兜住：
      // **只有还挂在进行中才清**，失败那句留在场上给人读完。
      if (!cancelled) {
        settleAgentEnter()
      }
    })

    return () => {
      cancelled = true
    }
  }, [level, gatewayState, prepareFreshDraftInPlace])

  usePetBridge({
    requestGatewayRef,
    resumeSessionRef,
    submitTextRef
  })

  useGatewayBoot({
    handleGatewayEvent: handleDesktopGatewayEvent,
    onConnectionReady: c => {
      connectionRef.current = c
    },
    onGatewayReady: g => {
      gatewayRef.current = g
    },
    refreshPlobiConfig,
    refreshSessions
  })

  useBackgroundPolling({
    gatewayState,
    refreshActiveMessagingTranscript,
    refreshCronJobs,
    refreshMessagingSessions
  })

  useRouteResume({
    activeSessionId,
    activeSessionIdRef,
    creatingSessionRef,
    currentView,
    freshDraftReady,
    gatewayState,
    locationPathname: location.pathname,
    resumeSession,
    resumeFailedSessionId,
    resumeExhaustedSessionId,
    routedSessionId,
    runtimeIdByStoredSessionIdRef,
    selectedStoredSessionId,
    selectedStoredSessionIdRef,
    startFreshSessionDraft
  })

  const { leftStatusbarItems, statusbarItems } = useStatusbarItems({
    agentsOpen,
    commandCenterOpen,
    extraLeftItems: statusbarItemGroups.flat.left,
    extraRightItems: statusbarItemGroups.flat.right,
    gatewayState,
    inferenceStatus,
    openAgents,
    freshDraftReady,
    openCommandCenterSection,
    requestGateway,
    statusSnapshot,
    toggleCommandCenter
  })

  // 左下那排状态图标搬进左栏（10-31）：展开时横排，收起时只剩「⋯」。
  const systemTools = useSystemTools(openSettings)

  const dockTools = systemTools.map(tool => ({
    disabled: tool.disabled,
    hidden: tool.hidden,
    href: tool.href,
    icon: tool.icon,
    id: `system:${tool.id}`,
    label: tool.title ?? tool.label,
    onSelect: tool.onSelect,
    title: tool.title ?? tool.label,
    to: tool.to,
    variant: 'action' as const
  }))

  const sidebarFooterItems = [...dockTools, ...leftStatusbarItems, ...statusbarItems]

  const sidebar = (
    <ChatSidebar
      currentView={currentView}
      footerItems={sidebarFooterItems}
      level={level}
      onArchiveSession={sessionId => void archiveSession(sessionId)}
      onDeleteSession={sessionId => void removeSession(sessionId)}
      onNavigate={selectSidebarItem}
      onResumeSession={sessionId => {
        // Secretary shells keep the URL (`/` / `/agent/:id`) and resume in place.
        // Navigating to `/:sessionId` nulls shellLevel and bounces home (WP-E).
        if (level) {
          void resumeSessionRef.current(sessionId)

          return
        }

        navigate(sessionRoute(sessionId))
      }}
    />
  )

  // The persistent xterm layer (one host per terminal tab), CSS-overlaid onto the
  // pane's <TerminalSlot />. Lives in main's stacking context (not the root overlay
  // layer) so pane resize handles still paint above it. Terminals own their state
  // (incl. a snapshotted cwd) independent of the session, so switching sessions
  // never rebuilds or closes them; toggling the pane never rebuilds the shells.
  const mainOverlays = <PersistentTerminal onAddSelectionToChat={composer.addTerminalSelectionAttachment} />

  const overlays = (
    <>
      <RemoteDisplayBanner />
      {!isSecondaryWindow() && <DesktopInstallOverlay />}
      {!isSecondaryWindow() && (
        <DesktopOnboardingOverlay
          enabled={gatewayState === 'open'}
          onCompleted={() => {
            void refreshPlobiConfig()
            void refreshCurrentModel()
            void queryClient.invalidateQueries({ queryKey: ['model-options'] })
          }}
          requestGateway={requestGateway}
        />
      )}
      <ModelPickerOverlay gateway={gatewayRef.current || undefined} onSelect={selectModel} />
      <SessionPickerOverlay onResume={resumeSession} />
      <ModelVisibilityOverlay gateway={gatewayRef.current || undefined} onOpenProviders={openProviderSettings} />
      <UpdatesOverlay />
      <MindPendingPoller />
      <GatewayConnectingOverlay />
      <BootFailureOverlay />
      <CommandPalette />
      <Suspense fallback={null}>
        <DiaryCaptureOverlay />
        <PetGenerateOverlay />
      </Suspense>
      <SessionSwitcher />
      <FileActionDialogs />
      <RemoteFolderPicker />
      <ConfirmDialog
        confirmLabel={t.preview.discardCloseConfirm}
        description={t.preview.discardCloseBody}
        destructive
        dismissOnConfirm
        onClose={() => setDirtyCloseTab(null)}
        onConfirm={() => {
          if (dirtyCloseTab) {
            commitWorkbenchTabClose(dirtyCloseTab)
          }

          setDirtyCloseTab(null)
        }}
        open={dirtyCloseTab !== null}
        title={t.preview.unsavedChanges}
      />

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsView
            gateway={gatewayRef.current}
            onClose={closeOverlayToPreviousRoute}
            onConfigSaved={() => {
              void refreshPlobiConfig()
              void refreshCurrentModel()
              void queryClient.invalidateQueries({ queryKey: ['model-options'] })
            }}
            onMainModelChanged={(provider, model) => {
              setCurrentProvider(provider)
              setCurrentModel(model)
              updateModelOptionsCache(provider, model, true)
              void refreshCurrentModel()
              void queryClient.invalidateQueries({ queryKey: ['model-options'] })
            }}
          />
        </Suspense>
      )}

      {pluginsOpen && (
        <Suspense fallback={null}>
          <PluginsView
            onClose={closeOverlayToPreviousRoute}
            onConfigSaved={() => {
              void refreshPlobiConfig()
              void refreshCurrentModel()
              void queryClient.invalidateQueries({ queryKey: ['model-options'] })
            }}
            onMainModelChanged={(provider, model) => {
              setCurrentProvider(provider)
              setCurrentModel(model)
              updateModelOptionsCache(provider, model, true)
              void refreshCurrentModel()
              void queryClient.invalidateQueries({ queryKey: ['model-options'] })
            }}
          />
        </Suspense>
      )}

      {commandCenterOpen && (
        <Suspense fallback={null}>
          <CommandCenterView
            initialSection={commandCenterInitialSection}
            onClose={closeOverlayToPreviousRoute}
            onDeleteSession={removeSession}
            onNavigateRoute={path => navigate(path)}
            onOpenSession={sessionId => navigate(sessionRoute(sessionId))}
          />
        </Suspense>
      )}

      {agentsOpen && (
        <Suspense fallback={null}>
          <AgentsView onClose={closeOverlayToPreviousRoute} />
        </Suspense>
      )}

      {cronOpen && (
        <Suspense fallback={null}>
          <CronView
            onClose={closeOverlayToPreviousRoute}
            onOpenSession={sessionId => navigate(sessionRoute(sessionId))}
          />
        </Suspense>
      )}

      {agendaOpen && (
        <Suspense fallback={null}>
          <AgendaView onClose={closeOverlayToPreviousRoute} />
        </Suspense>
      )}

      {starmapOpen && (
        <Suspense fallback={null}>
          <StarmapView onClose={closeOverlayToPreviousRoute} />
        </Suspense>
      )}
    </>
  )

  // WP-A: the conductor/principal center reuses the base Thread + ChatBar through the
  // console's `ChatSurface`. WP-C wires its submit to the REAL gateway
  // (`submitText` / `cancelRun`) so the conductor center streams through the base
  // session store — no mock transport, no `POST /api/chat` (裁定 2).
  // A null level (unknown path) bounces home like the old catch-all. The wrapper
  // provides the same titlebar clearance ConsoleHome's root used.
  // Stable component type (not a useMemo'd element) so conductor↔principal and model-picker
  // updates do not remount the center pane.

  // WP-E: the legacy pure-chat routes (`/new`, `/:sessionId`) are gone — every
  // conversation lives in the conductor or principal secretary shell now. Any navigate() to
  // the old routes falls through to the `*` secretary route below (null level →
  // bounced home), and `/console` still redirects to `/` (WP-A).
  const sidebarSide = panesFlipped ? 'right' : 'left'
  const railSide = panesFlipped ? 'left' : 'right'

  // 互换后这块栏内容进主区：不再有侧边描边、也不用再让顶栏（卡本身已经让过了）。
  //
  // **顶栏让位跟形态走，不跟位置走**（用户 11-10：「顶栏的高度还会变化」）：
  // 那 34px 的让位是**右栏形态**要的；卡片模式里画布自己已经让过 ⇒ 卡片模式一律不让，
  // 否则工作面卡被最大化进主区后，卡面顶部就多出一条 34px 的空带。
  // 口径与判据在 `shell/workbench-aside-class.ts`。
  const workbenchAsideClasses = cn(
    resolveWorkbenchAsideClass({ panesFlipped, swapped }),
    // 换面（工作面卡被提升进主区、还原回右栏）时淡入一下——复用仓里现成的关键帧，
    // 不碰样式表（那边在派别线手里）。
    cardFocusAnimating && 'animate-[sidebar-swap-in_180ms_ease-out]'
  )

  // 文件那一格（以及将来任何要摸宿主回调的页签）要的三只手：**留在宿主**，往下顺着
  // context 递（`workbench/tab-host.tsx`）。文件页签本身已下沉到官方插件
  // `plugins/plobi-files`，内容由 `pluginTabContents` 按 `view: files` 取宿主渲染器
  // （`views.ts` → `workbench/tab-faces.tsx` 的 `FilesTabFace`，自己从 store 取 cwd）。
  const workbenchTabHost = useMemo<WorkbenchTabHost>(
    () => ({
      insertContextPathInlineRef: composer.insertContextPathInlineRef,
      openFileTab,
      setFileBrowserOpen: open => setFileBrowserOpen(open)
    }),
    [composer.insertContextPathInlineRef, openFileTab]
  )

  const fileTabContents: Record<string, ReactNode> = Object.fromEntries(
    Object.entries(openFiles).map(([id, { target }]) => {
      const filePath = target.path ?? ''
      const resolved = resolveFileHandler(filePath, disabledPlugins)
      const textFallbackWhenDisabled = /\.(csv|tsv|ipynb)$/iu.test(filePath)
      const workspaceCwd = agentCwd || currentCwd

      const wrap = (body: ReactNode) => (
        <FileWorkbenchShell
          filePath={filePath}
          key={id}
          onActivateFile={path => composer.insertContextPathInlineRef(path)}
          onActivateFolder={path => composer.insertContextPathInlineRef(path)}
          onOpenFile={openFileTab}
          workspaceCwd={workspaceCwd}
        >
          {body}
        </FileWorkbenchShell>
      )

      if (resolved && !resolved.inlineAvailable && !textFallbackWhenDisabled) {
        return [id, wrap(<FileHandlerFallback path={filePath} resolved={resolved} />)]
      }

      const media = mediaKind(filePath)
      const isMedia = media === 'audio' || media === 'video'
      const isArchive = /\.zip$/iu.test(filePath) && Boolean(resolved?.inlineAvailable)
      const is3d = isModelPath(filePath) && Boolean(resolved?.inlineAvailable)

      const office =
        !isMedia &&
        !isArchive &&
        !is3d &&
        fileKindForPath(filePath) !== 'other' &&
        Boolean(resolved?.inlineAvailable)

      const body = isMedia ? (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <PageLoader label={t.common.loading} />
            </div>
          }
        >
          <MediaPreview labels={t.workbench.office} path={target.path ?? ''} />
        </Suspense>
      ) : isArchive ? (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <PageLoader label={t.common.loading} />
            </div>
          }
        >
          <ArchivePreview labels={t.workbench.office} path={target.path ?? ''} />
        </Suspense>
      ) : is3d ? (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <PageLoader label={t.common.loading} />
            </div>
          }
        >
          <ThreePreview
            labels={{
              loading: t.common.loading,
              openExternal: t.workbench.office.openExternal,
              readOnly: t.workbench.office.readOnly,
              unavailable: t.preview.unavailable
            }}
            path={target.path ?? ''}
          />
        </Suspense>
      ) : office ? (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <PageLoader label={t.common.loading} />
            </div>
          }
        >
          <OfficeFilePreview labels={t.workbench.office} onOpenFile={openFileTab} target={target} />
        </Suspense>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LocalFilePreview reloadKey={0} target={target} />
        </div>
      )

      return [id, wrap(body)]
    })
  )

  // 评审与笔记那两格的内容**都不再在这里给定**：`review` 已下沉到官方插件
  // `plugins/plobi-review`，`notes` 归 `plugins/note`（与侧栏那枚
  // 「知识库」同一个插件）。内容由 `pluginTabContents` 按它们声明的
  // `view: review` / `view: notes` 走宿主 `VIEW_RENDERERS`（`workbench/tab-faces.tsx`
  // 的 `ReviewTabFace` / `NotesTabFace`，自己取 cwd、agent 与重挂用的 `key`）。
  // 插件关掉 ⇒ 那几格不在声明表里，这里也就不再牵就。

  // 点开的日程（用户 10-31）：右栏就地换成这条的详情，返回才回到时间轴。
  // 动作（勾清单、改字段）会把新行写回共享 store，所以渲染时优先取 store 那份；
  // 别的日子那根轴上的行不在 store 里，就退回点进来时那一份。
  const shownRailEvent = railEvent
    ? (agendaEvents.find(event => event.id === railEvent.id) ?? railEvent)
    : null

  const agendaTabContent = shownRailEvent ? (
    <RailEventDetail
      event={shownRailEvent}
      onBack={() => setRailEvent(null)}
      onOpenAttachment={openAgendaAttachment}
    />
  ) : (
    <>
      {agendaAdding ? <AddEventForm onClose={() => setAgendaAdding(false)} /> : null}
      {/* 「加一条」原来挂在标签栏的 trailing 上，跟「新开标签」那个 + 长得一模一样
          （用户 10-31：两个加号分不清）。挪进日程内容里、带文字，标签栏只剩一个 +。 */}
      <div className="flex shrink-0 items-center justify-end px-2 pt-1">
        <Button
          aria-label={t.console.timeline.addEvent}
          className="gap-1"
          onClick={() => setAgendaAdding(open => !open)}
          size="xs"
          title={t.console.timeline.addEvent}
          variant="ghost"
        >
          <Codicon name="add" size="0.75rem" />
          {t.console.timeline.addEvent}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {/* 裁定 40: the today axis (with its "now" line) MUST mount even
           when the rail is still loading or the day payload is empty.
           Otherwise a fresh relaunch lands the user on the loader /
           error / empty-state and they never see today's axis. */}
        {agendaLoading && agendaEvents.length === 0 ? (
          <div aria-hidden="true" className="flex justify-center py-4">
            <PageLoader label={t.console.timeline.title} />
          </div>
        ) : null}
        {agendaError && agendaEvents.length === 0 ? (
          <div className="flex justify-center pb-2">
            <Button onClick={() => void refreshAgendaTimeline()} size="xs" variant="ghost">
              {t.console.timeline.retry}
            </Button>
          </div>
        ) : null}
        <Timeline
          avoidWindows={agendaAvoidWindows}
          events={agendaEvents}
          onSelectEvent={setRailEvent}
        />
        {agendaRhythmOff && !agendaLoading ? (
          <p className="px-2 pt-1 text-[0.7rem] text-muted-foreground/70" data-testid="timeline-rhythm-off">
            {t.agenda.rhythmOff}
          </p>
        ) : null}
      </div>
    </>
  )

  // WP-TWO-CARDS: 右栏开关现在就是「工作面卡」这一个开关（指挥/首席共用）——
  // 因为指挥的议程与首席的文件本来就是同一张卡里的不同页签，不再是两条轨。
  const shellRightRail =
    level !== null
      ? {
          open: fileBrowserOpen,
          toggle: () => {
            if (fileBrowserOpen) {
              setFileBrowserOpen(false)

              return
            }

            if (level !== 'l1') {
              // 栏里一格都没有时，**按声明挑一格**（`l2TabDefs` 的第 0 格）——不再写死
              // `files`：文件页签已经下沉成 `plobi-files`，插件关掉之后栏里没有那一格，
              // 硬塞一个 `files` 进去只会让右栏空着（`availableTabs` 空 ⇒ 出空态文案）。
              // 一格都没有（插件全关）就什么都不挑，空态就是空态。
              if (l2Tabs.length === 0) {
                const first = l2TabDefs[0]?.id

                if (first) {
                  setL2Tabs([first])
                  setL2Active(first)
                }
              } else if (l2Active === null) {
                setL2Active(l2Tabs[0])
              }
            }

            setFileBrowserOpen(true)
          }
        }
      : undefined

  // 最外侧那张大卡（用户 10-31：「两个符号时刻在最靠窗口边的卡片上面」）：
  // 正常态=工作面侧卡；互换态=对话侧卡；聚焦时=只剩的那张。
  const workbenchSideOpen = level !== null && fileBrowserOpen
  const workbenchIsEdge = focusWorkbench || (!swapped && !focusChat && workbenchSideOpen)
  const chatIsEdge = !workbenchIsEdge

  const workbenchEdgeControls = {
    collapse: focusWorkbench
      ? { label: t.titlebar.exitFocus, onClick: () => setCardFocus(null) }
      : {
          icon: panesFlipped ? 'layout-sidebar-left' : 'layout-sidebar-right',
          label: t.titlebar.collapseWorkbench,
          onClick: () => shellRightRail?.toggle()
        },
    maximize: {
      label: focusWorkbench ? t.titlebar.restoreChat : t.titlebar.maximizeCard,
      onClick: () => setCardFocus(focusWorkbench ? null : 'workbench')
    }
  }

  const chatEdgeControls = {
    collapse: focusChat
      ? { label: t.titlebar.exitFocus, onClick: () => setCardFocus(null) }
      : swapped
        ? {
            icon: 'layout-sidebar-left',
            label: t.titlebar.workbenchBackToRight,
            onClick: () => setShellSwapped(false)
          }
        : {
            icon: 'layout-sidebar-right',
            label: t.titlebar.expandWorkbench,
            onClick: () => shellRightRail?.toggle()
          },
    maximize: {
      label: focusChat ? t.titlebar.restoreChat : t.titlebar.showChatOnly,
      onClick: () => setCardFocus(focusChat ? null : 'chat')
    }
  }

  const filesWorkbench = (
    <WorkbenchTabHostProvider value={workbenchTabHost}>
      <aside aria-label={t.workbench.aria} className={workbenchAsideClasses}>
        <RightRailWorkbench
          activeTab={l2Active}
          availableTabs={l2TabDefs.filter(
            tab => !l2Tabs.includes(tab.id) && (tab.id !== 'review' || Boolean(agentCwd.trim()))
          )}
          contents={{
            agenda: agendaTabContent,
            // `files` / `terminal` / `browser` / `notes` / `review` 五格**都不在这里给**：
            // 它们已下沉为插件声明（`plobi-files` / `plobi-terminal` / `plobi-browser`
            // / `note` / `plobi-review`），内容由下面 `pluginTabContents` 按
            // 声明的 `view` 取宿主渲染器（`views.ts` 的 `VIEW_RENDERERS`，薄壳在
            // `workbench/tab-faces.tsx`，自己取 cwd / agent / 文案）——插件关掉，
            // 那一格随声明一起消失，这里也就不再牵就。
            ...pluginTabContents.contents,
            ...fileTabContents
          }}
          dragHandleProps={!focusWorkbench ? cardDragProps('rail') : undefined}
          edgeControls={workbenchIsEdge ? workbenchEdgeControls : undefined}
          labels={t.workbench}
          mountOnlyWhenActive={pluginTabContents.framedTabs}
          onTabChange={handleWorkbenchTabChange}
          onTabClose={handleWorkbenchTabClose}
          onTabOpen={handleWorkbenchTabOpen}
          tabs={l2OpenTabDefs}
        />
      </aside>
    </WorkbenchTabHostProvider>
  )

  // WP-TWO-CARDS: 这里原来是一条「只在首席出现」的文件轨。议程/文件两条轨的内容
  // 现在都收进了同一张工作面卡（`railCard`，按 level 自己切页签），承载它的 Pane
  // 改名叫 `workbenchCardPane`、定义挪到 `railCard` 之后（卡在 Pane 里寻址，
  // 放前面会踩 const 的 TDZ）。

  // Agent Capabilities rail（全局真源 + per-agent 开关，2026-10-19 用户裁定）：
  // 右栏这块 per-agent Capabilities 面板 2026-10-20 已按用户裁定拆掉：
  // 全局清单只住「设置 → Capabilities」，per-agent 的开关住左栏那一页
  // （同一个 Agent 自己的四张表），右栏不再有一份副本——它在宽屏下压着文件树，
  // 而且它列的本来就是全局清单，不是「这个 Agent 关掉了哪些」。


  // WP-D: the conductor secretary rail, rebuilt on the base Pane system. Same agenda
  // store and same four states the old console `RightRail` rendered — only the
  // chrome moved from a hand-rolled aside to the shell's right rail. This Pane
  // is conductor-only; principal gets the same `agendaTabContent` inside its own workbench.
  const agendaWorkbench = (
    <WorkbenchTabHostProvider value={workbenchTabHost}>
      <aside aria-label={t.workbench.aria} className={workbenchAsideClasses}>
        <RightRailWorkbench
          activeTab={l1Active}
          availableTabs={l1TabDefs.filter(tab => !l1Tabs.includes(tab.id))}
          contents={{
            agenda: agendaTabContent,
            // 与首席那一份同一套：`files` / `terminal` / `browser` 三格都由插件声明、
            // 由 `pluginTabContents` 按 `view` 取宿主渲染器（指挥这一腿没有文件页签，
            // 因为 `plobi-files` 只声明 `shells: [l2]`）。
            ...pluginTabContents.contents,
            // 文件页签（日程附件点开的那种）。内容和首席那份是同一张 `fileTabContents`。
            ...fileTabContents
          }}
          dragHandleProps={!focusWorkbench ? cardDragProps('rail') : undefined}
          edgeControls={workbenchIsEdge ? workbenchEdgeControls : undefined}
          labels={t.workbench}
          mountOnlyWhenActive={pluginTabContents.framedTabs}
          onTabChange={handleWorkbenchTabChange}
          onTabClose={handleWorkbenchTabClose}
          onTabOpen={handleWorkbenchTabOpen}
          tabs={l1OpenTabDefs}
        />
      </aside>
    </WorkbenchTabHostProvider>
  )

  // WP-TWO-CARDS: 这里原来是指挥的议程轨。它和文件轨合成了同一张工作面卡，
  // 内容由 `railCard` 按 level 切换（agendaWorkbench / filesWorkbench），
  // 不再单独占一列。

  // 右栏开关：指挥是日程栏，首席是工作台；对话卡抬头与顶栏重开共用这一份。
  const chatRoutes = (
    <Routes>
      {/* WP-A/E: `/` (指挥), `/agent/:id` (首席) and `/console` all fall through
          to the single `*` secretary route below, so the center
          `ChatSurface` stays mounted across conductor ↔ principal switches (only the
          left/right rail content changes). The legacy `/new` + `/:sessionId`
          pure-chat routes were removed (WP-E) — stray navigations to them
          land on `*` with a null level and bounce home. */}
      <Route
        element={
          <Suspense fallback={null}>
            <SkillsView setStatusbarItemGroup={setStatusbarItemGroup} />
          </Suspense>
        }
        path="skills"
      />
      <Route
        element={
          <Suspense fallback={null}>
            <MessagingView setStatusbarItemGroup={setStatusbarItemGroup} />
          </Suspense>
        }
        path="messaging"
      />
      <Route
        element={
          <Suspense fallback={null}>
            <ArtifactsView setStatusbarItemGroup={setStatusbarItemGroup} />
          </Suspense>
        }
        path="artifacts"
      />
      <Route
        element={
          <Suspense fallback={null}>
            <KnowledgeView />
          </Suspense>
        }
        path="note"
      />
      <Route
        element={
          <Suspense fallback={null}>
            <DiaryView />
          </Suspense>
        }
        path="diary"
      />
      {/* Overlay routes: center stays empty; the card mounts via
          `overlays` from `useOverlayRouting`. Missing a stub here lets
          `*` match, null `chatScope` → Navigate home (open full board bounce). */}
      <Route element={null} path="agenda" />
      <Route element={null} path="cron" />
      <Route element={null} path="plugins" />
      <Route element={null} path="settings" />
      <Route element={null} path="command-center" />
      <Route element={null} path="agents" />
      <Route element={null} path="starmap" />
      <Route element={<LegacySessionRedirect />} path="sessions/:sessionId" />
      <Route element={<Navigate replace to={HOME_ROUTE} />} path="console" />
      <Route
        element={
          <SecretaryCenterPane
            cancel={stableCancel}
            chatScope={chatScope}
            composer={composer}
            edgeControls={chatIsEdge ? chatEdgeControls : undefined}
            modelMenuContent={modelMenuContent}
            submit={stableSubmit}
          />
        }
        path="*"
      />
    </Routes>
  )

  // 互换后：右栏内容进主区，对话进右侧窄卡。两张卡都带落点，拖另一张过来就换回。
  // 「只隐藏对话」（10-31）：工作面独占主区，对话不渲染，侧边栏照旧。
  //
  // **那一张卡**＝对话右上角这一族（档案／待放行／写脑待批）共用的一张卡
  // （用户 11-19 17:0x「完全复用同样的组件」）：抬头右上角那三枚入口换的是
  // **这张卡显示哪一面**，不是开出三样东西。
  //
  // 形态还是那两种（用户 11-08 22:3x 给的 Qoder 实物截图：「任务监控」是浮在对话上的
  // 一张圆角卡片；抬头右上角那枚图钉把它钉成对话右侧的一列）。显隐口径在 store 里：
  // 对话卡全屏展开时默认显示，工作区在显示时默认收起，点抬头那几枚图标才展开。
  //
  // **浮层那一支不再由这里定位**（11-19 22:0x）：浮层挂到 `document.body`
  // （`monitor-region.tsx` 的 portal）⇒ 位置是**视口坐标** ⇒ 这里只给两样东西：
  // **锚**（这张卡，浮层默认落在它的右上角）与**拖出来的位置**（`$monitorFloatPosition`）。
  // 原来那种 `absolute` ＋ `right-4 top-…` 会被祖先的 `overflow-hidden` 裁掉
  // ⇒ 拖到工作区卡上就看不见了（用户 11-19 22:0x 报的那件事）。
  const chatCard = (
    <div
      className={cn(
        'relative flex h-full min-h-0',
        monitorVisible && monitorPinned && !chatCardNarrow ? 'flex-row' : 'flex-col'
      )}
      data-shell-card-drop={chatDrop.over ? '' : undefined}
      ref={setChatCardElement}
      {...chatDrop.dropProps}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{chatRoutes}</div>
      {monitorVisible && !chatCardNarrow ? (
        monitorPinned ? (
          <MonitorRegion agentId={dossierAgentId} className={DOSSIER_PINNED} />
        ) : (
          <MonitorRegion
            agentId={dossierAgentId}
            anchorElement={chatCardElement}
            floatPosition={monitorFloatPosition}
            headerDragProps={dossierFloatHandle}
          />
        )
      ) : null}
      {/* 窄形态：这张卡在对话卡里**折叠**（不占位、不遮挡），点抬头右上角那几枚图标
          以**贴头浮层**展开（压在抬头下面那一行之下，不盖住抬头右边那几枚）。
          窄了没有并排列可切 ⇒ 那枚图钉不出现。
          浮层挂到 `document.body`（portal）⇒ 拖到工作区卡上也不会被裁掉（11-19 22:0x）。 */}
      {chatCardNarrow && monitorPeekOpen ? (
        <MonitorRegion
          agentId={dossierAgentId}
          anchorElement={chatCardElement}
          floatPosition={monitorFloatPosition}
          headerDragProps={dossierFloatHandle}
          showPin={false}
        />
      ) : null}
    </div>
  )

  const railCard = (
    <div
      className="flex h-full min-h-0 flex-col"
      data-shell-card-drop={railDrop.over ? '' : undefined}
      {...railDrop.dropProps}
    >
      {level === 'l1' ? agendaWorkbench : filesWorkbench}
    </div>
  )

  // WP-TWO-CARDS: 承载工作面卡的唯一一条 Pane。议程（指挥）与文件（首席）两条轨的内容
  // 都在这张卡内部（`railCard` 按 level 切页签），外面不再有第二条轨。
  // 它和对话卡平级：各占一张 Pane、各自能拖宽；焦点态里被提升进主区的是同一张卡，
  // 所以这一列要让位（同一张卡不能渲染两份），照旧只收成 0 宽、不卸载 ——
  // 列数不变，列宽才能过渡。
  const CARD_MIN_WIDTH = 320
  const CARD_DEFAULT_WIDTH = 'clamp(20rem, 40vw, 42rem)'
  const CARD_MAX_WIDTH = '70%'

  const workbenchCardPane = (
    <Pane
      defaultOpen
      disabled={level === null || !fileBrowserOpen || railFocused}
      forceCollapsed={narrowViewport}
      id="file-browser"
      key="file-browser"
      maxWidth={CARD_MAX_WIDTH}
      minWidth={CARD_MIN_WIDTH}
      resizable
      side={railSide}
      width={CARD_DEFAULT_WIDTH}
    >
      {focusWorkbench ? null : railCard}
    </Pane>
  )

  // 互换后对话卡落到右侧栏原来的位置，与工作区卡片使用同一套对称宽度约束。
  const chatPane = (
    <Pane
      defaultOpen
      id="chat-pane"
      key="chat-pane"
      maxWidth={CARD_MAX_WIDTH}
      minWidth={CARD_MIN_WIDTH}
      resizable
      side="right"
      width={CARD_DEFAULT_WIDTH}
    >
      {chatCard}
    </Pane>
  )

  // PaneShell 只收**直接子元素**（Children.forEach 不钻 Fragment）：这一组必须平铺成数组，
  // 用 <>…</> 包起来的话 Pane 收不到槽位、就整块不渲染（10-31 自测：右栏与对话窄卡都消失）。
  // 焦点态（只显示这一张卡）**不卸载另一张卡**，只把它收成 0 宽。
  // 列**个数**一变，`grid-template-columns` 就无从插值 ⇒ 卡片只能硬跳（11-10 现场：
  // 最大化一点动静都没有）；列数不变时，那条 px 轨道可以从 320px 过渡到 0px ⇒ 卡片是「长大」的。
  // WP-TWO-CARDS: 桌面上永远只有两张卡 —— 对话卡与工作面卡，地位平等。
  // 默认（无焦点、未互换）即两张并排：对话卡在主区，工作面卡是一条可拖宽的列；
  // 互换后两者对调。焦点态只把其中一张放大进主区，另一张照旧渲染、收成 0 宽。
  // 原来那条 `normal` 分支（主区卡 + 一条可折叠右栏轨）已经删掉 —— 那正是要收敛掉的旧结构。
  const shellPanes = focusWorkbench
    ? [<PaneMain key="main">{railCard}</PaneMain>, workbenchCardPane]
    : swapped
      ? [<PaneMain key="main">{railCard}</PaneMain>, chatPane]
      : [<PaneMain key="main">{chatCard}</PaneMain>, workbenchCardPane]

  // 左栏也是一条 Pane：换边后它必须排在同侧最后（最外一列），否则会掉进对话和工作面中间
  // ——10-31 第二张截图那个 bug。正常态它排最前。
  const sidebarPane = !isSecondaryWindow() ? (
    <Pane
      disabled={!sidebarPaneOpen}
      forceWidth={sidebarOpen ? undefined : `${SIDEBAR_COLLAPSED_WIDTH}px`}
      id="chat-sidebar"
      key="chat-sidebar"
      maxWidth={SIDEBAR_MAX_WIDTH}
      minWidth={SIDEBAR_DEFAULT_WIDTH}
      resizable={sidebarOpen}
      side={sidebarSide}
      width={`${SIDEBAR_DEFAULT_WIDTH}px`}
    >
      {sidebar}
    </Pane>
  ) : null

  const orderedPanes = panesFlipped ? [...shellPanes, sidebarPane] : [sidebarPane, ...shellPanes]

  return (
    <AppShell
      leftTitlebarTools={titlebarToolGroups.flat.left}
      mainOverlays={mainOverlays}
      overlays={overlays}
      titlebarTools={titlebarToolGroups.flat.right}
    >
      {/* 顺序即列序：正常态 sidebar | 对话卡 | 工作面卡；换边后整条镜像，侧边栏排同侧最后 */}
      {orderedPanes}
    </AppShell>
  )
}

