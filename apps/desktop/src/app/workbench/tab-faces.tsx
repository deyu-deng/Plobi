/**
 * 工作区那几枚「宿主自带状态」的页签脸：日程（`agenda`）、评审（`review`）、笔记（`notes`），
 * 以及文件 / 终端 / 浏览器那三格。
 *
 * 为什么要这一层：`app/views.ts` 的 `VIEW_RENDERERS` 里那张表是
 * `ComponentType<any>`——按声明渲染那一刻**不带 props**（`desktop-controller`
 * 里就是 `<Renderer />`）。知识库、日程那种页面自己会取状态，所以无所谓；但
 * `ReviewPane` 要一个 `key`（换 agent 换 cwd 就重挂，否则 diff 会串台），
 * `AgentNotesList` 更要一个 `agentId`（笔记是按 Agent 归属的投影）。
 *
 * 所以这两格各包一层薄壳：**状态从哪儿来由宿主说了算，插件只声明"这一格在
 * 不在"**。声明分别在各插件的 `plugin.yaml` 里（`review` 在 `plugins/plobi-review`，
 * `notes` 与侧栏那枚「知识库」同属 `plugins/plobi-knowledge`，`view: notes`），
 * 关掉插件那几格就整格消失。
 */
import { useStore } from '@nanostores/react'

import { AgendaBoard } from '@/app/agenda'
import { AgentNotesList } from '@/app/chat/right-rail/notes-list'
import { DossierFace } from '@/app/dossier/dossier-panel'
import { RightSidebarPane } from '@/app/right-sidebar'
import { ReviewPane } from '@/app/right-sidebar/review'
import { TerminalPaneChrome } from '@/app/right-sidebar/terminal/chrome'
import { BrowserTabPanel } from '@/app/workbench/browser-tab'
import { useWorkbenchTabHost } from '@/app/workbench/tab-host'
import { useI18n } from '@/i18n'
import { useActiveAgentId } from '@/store/agent-scope'
import { $agentCwd } from '@/store/session'

/**
 * 日程页签：官方插件 `plobi-agenda` 声明的那一格（`workspace/tabs/agenda`，`view: agenda`）。
 *
 * **页签就是页签**（用户 12-09）——这里只给板子本体（`AgendaBoard`），
 * 不套 `Panel`/`OverlayView`：那套浮层外壳是**侧栏/底栏图标点开**时的形态
 * （`desktop-controller` 里的 `AgendaView`）。早先两者共用浮层那一份 ⇒ 页签里冒出
 * 一张 fixed 居中卡，遮罩压住页签栏，X 又拿不到 `onClose` 关不掉。
 */
export function AgendaTabFace() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-2 pt-1">
      <AgendaBoard layout="stacked" />
    </div>
  )
}

/** 评审页签：没有 cwd 就没有可评审的仓，直接不渲染（与门控同一口径）。 */
export function ReviewTabFace() {
  const agentCwd = useStore($agentCwd)

  if (!agentCwd.trim()) {
    return null
  }

  // `key` 跟着 cwd 走：换一个 agent 就是另一个仓，diff 与选中文件都得重来。
  return <ReviewPane embedded key={agentCwd} />
}

/**
 * 笔记页签：笔记是**按 Agent 归属的投影**，没有 Agent（指挥 / 裸聊）就没有可列的
 * 那一摞——直接不渲染（与 `desktop-controller` 里原来的 `activeAgentId ? … : null`
 * 同一口径）。
 *
 * `key` 跟着 agentId 走：换一个 Agent 就换一份笔记，列表与空态计数都得重新取。
 */
export function NotesTabFace() {
  const agentId = useActiveAgentId()

  if (!agentId) {
    return null
  }

  return <AgentNotesList agentId={agentId} key={agentId} />
}

/**
 * 档案看板页签：官方插件 `plobi-dossier` 声明的工作区右栏页签（`workspace/tabs/dossier`，
 * `view: dossier-tab`）。以「项目进度看板」形态展示当前首席的 STATUS 摘要、阶段里程碑、
 * 关键产物、每日任务清单与相关笔记。
 */
export function DossierTabFace() {
  const agentId = useActiveAgentId()

  if (!agentId) {
    return null
  }

  return <DossierFace agentId={agentId} key={agentId} mode="board" />
}

/**
 * 文件页签：树 + 预览，靠的是 `window.plobiDesktop.readDir`（preload 桥）与
 * 「点文件把路径插进输入框」那件事，**两样都只在宿主**（`tab-host.tsx` 的
 * context + `$agentCwd`），所以只能内建渲染，不能搬进 `plugin:` 的 iframe。
 *
 * `key` 跟着 cwd 走：换一个 Agent 就是另一棵树，展开态与预览都得重来。
 * 没有 cwd（裸聊）⇒ 不渲染，与原来 `agentCwd.trim() ? … : null` 同一口径。
 */
export function FilesTabFace() {
  const agentCwd = useStore($agentCwd)
  const host = useWorkbenchTabHost()

  if (!agentCwd.trim() || !host) {
    return null
  }

  return (
    <RightSidebarPane
      cwd={agentCwd}
      embedded
      key={agentCwd}
      onActivateFile={path => host.insertContextPathInlineRef(path)}
      onActivateFolder={path => host.insertContextPathInlineRef(path, true)}
      onOpenFile={host.openFileTab}
      onToggleWorkspaceSidebar={() => host.setFileBrowserOpen(false)}
    />
  )
}

/**
 * 终端页签：PTY 那一头在**主进程**（`window.plobiDesktop.terminal`，node-pty 的
 * 会话），页面这头是一层常驻 overlay 追着同一个 DOM 走——iframe 里两样都摸不到。
 *
 * 指挥（l1）与首席（l2）**都照给**：原来两处三元
 * （`desktop-controller` 的 l2 分支 `isL1Workbench ? null : <TerminalPaneChrome />`、
 * l1 分支 `isL1Workbench ? <TerminalPaneChrome /> : null`）互为补集，各自恒真/恒假，
 * 线上两腿本来就都是这一枚 chrome。这一格下沉时**照原样保留**，不趁机改行为。
 */
export function TerminalTabFace() {
  return <TerminalPaneChrome />
}

/**
 * 浏览器页签：那一格是一个 `<webview>`，要窗口开着 `webviewTag`、还要
 * `persist:plobi-browser` 那个分区（`electron/session-windows.ts`）——iframe 里
 * 拿不到，只能内建渲染。文案走 `useI18n`，与原来 `t.workbench.browser` 同一份。
 */
export function BrowserTabFace() {
  const { t } = useI18n()

  return <BrowserTabPanel labels={t.workbench.browser} />
}
