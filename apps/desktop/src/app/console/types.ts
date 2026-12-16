/**
 * 指挥 console domain types.
 *
 * Shapes follow the hard-frozen public API contract in
 * `Docs/specs/console-ui.md` §5 (response envelope `{ ok, data }`) and
 * the agent state machine in §4.2.
 *
 * Reuse note: agenda events are NOT re-declared here — the console shares
 * `AgendaEvent` from `@/types/plobi` with the existing full-screen board so
 * there is exactly one shape for schedule rows.
 */

import type { AgendaEvent } from '@/types/plobi'

/** Every console response is unwrapped from this envelope. */
export interface ApiEnvelope<T> {
  data?: T
  error?: string
  ok: boolean
}

/** §4.2 — the four agent states the left rail must be able to render. */
export type AgentStatus = 'awaiting_approval' | 'error' | 'idle' | 'working'

export const AGENT_STATUSES: readonly AgentStatus[] = [
  'idle',
  'working',
  'awaiting_approval',
  'error'
]

/**
 * §5 POST /api/agents — human-created principal (配备).
 * conductor still must not auto-spawn except one agenda principal (S2).
 */
export interface AgentCreateRequest {
  /** Optional custom registry id; omitted to auto-generate a time-ordered opaque id (`ag_...`). */
  id?: string
  /**
   * Sidebar taxonomy group (R-012): `projects` / `butler` / `events` /
   * `research`. Forwarded to the agent registry; read-side defaults to
   * `butler` when absent (see `Agent.category`). Added by WP-CREATE-CAT.
   */
  category?: string
  /**
   * Workspace the agent works in (WP-STUDIO, 裁定 36.1). The backend already
   * accepts this and `mkdir`s it (`POST /api/agents`); the dialog only sends
   * it for the categories that need a folder (`projects` / `research`) and
   * never sends it for `butler`.
   */
  projectPath?: string
  /**
   * WP-AGENT-CREATE-UPGRADE（用户 10-16「一个 Agent 肯定也要可以添加多个文件夹」）：
   * 完整绑定清单，主文件夹在前。单文件夹发 `projectPath` 即可；发了清单时
   * 后端取第一个为主文件夹（驱动 terminal.cwd 与右栏挂载）。
   */
  projectPaths?: string[]
  /** Default `principal`. Never `conductor`. */
  role?: 'principal'
  /**
   * Human-typed display name, now sent **as typed** (2026-09-16). The backend
   * reads `body["name"]` into its `display` slot; `id` stays the lowercased
   * slug because it doubles as the Plobi profile name. The rail still prints
   * `id` until the backend serves a display name on the agent row — see
   * `Docs/AGENT-TASK-AGENT-DISPLAY-NAME.md`.
   */
  name?: string
  /**
   * 英文名（2026-11-16 i18n 定名刀）。`name` 存中文名，这一格存英文名；
   * 显示时按语言取，缺英文名回退中文名。英文名**不参与门牌**——
   * `id` 才是门牌，由英文名规范化而来。
   */
  displayNameEn?: string
  description?: string
  mindSubtree?: string
  cloneFrom?: string
  /**
   * WP-AGENT-CREATE-UPGRADE（用户 10-16「之前底座还可以选择图标和颜色」）：
   * 建册可选，与项目条目同形；空 = 默认渲染（profile 确定性色 / 无图标）。
   */
  icon?: string
  color?: string
}

/** §5 GET /api/agents — one row per principal worker. */
export interface Agent {
  /**
   * R-072：指挥的 `plobi_agent_ask` 问不问得到这一行（嘴的判据，不是点击的
   * 判据——日程秘书走 secretary_ask，所以 agenda 行 askable=false 却点得动）。
   * 左栏可不可点看 `navigable`，不看这个。
   */
  askable?: boolean
  /**
   * Sidebar taxonomy group (R-012): `projects` / `butler` / `events` /
   * `research` / `courses`. Served by the backend agent registry; legacy rows
   * without the field fold into `butler` on the client.
   */
  category?: string
  /**
   * 身份键 = 这一行的 `id`（名册 name）。
   *
   * 11-05 起（裁 178 乙案「名册行即身份」＋裁 180 单库 `sessions.agent_id`）：桌面进
   * 一个首席要 resume 它自己那条会话，靠的是这个身份键随请求带下去（REST 走
   * `X-Plobi-Agent` 头／非 ASCII 退到 `?profile=`，WS 走 `session.create` 的
   * `profile` 参数），后端按名册行解析。
   *
   * ⚠️ 曾经还有一格 `profile`（家名／派生 slug）：后端 11-06 把它从响应里删掉了
   * （`5fbafaa1`），桌面那几处读它的地方没跟着改 ⇒ 身份恒空 ⇒ 每个首席都开一张
   * 空草稿、从不 resume ⇒ 对话一换界面就消失（用户 11-10 23:02 报，
   * `WP-L2-MOUTH-RESUME`）。那一格**不再声明**——留一个恒空的字段就是下一次复发
   * 的入口。
   */
  id: string
  /**
   * 名册 role（用户 11-05：指挥也进名册，和五类首席分开标、地位平等）。
   * `conductor` = 主界面本体那一行；`principal` = 智能体名单（五类 category 一律挂这一档）。
   * 左栏名单只画首席，能力页靠它认出「这一行是指挥自己」，不再靠 profile 猜。
   */
  role?: string
  /**
   * 桌面左栏这一行能不能点进聊天页（后端 `agent_navigability`：点了之后
   * spawn 不会失败的形状）。absent = 旧后端没透出，前端按 profile 判据回落；
   * false = 不可点，`notNavigableReason` 说明为什么（课程是数据 / 保留名 /
   * 家还没落地）。
   */
  navigable?: boolean
  /**
   * `navigable === false` 时这一行为什么点不动（后端原句）。左栏把它放进
   * title——用户有权知道是「课是数据」还是「家还没落地」。
   */
  notNavigableReason?: string
  /**
   * R-013 扩写（2026-10-06）：这条分身在 Mind 里挂的项目子树（后端
   * `mind_subtree`，如 `Dossiers/projects/Nymo`）。没挂就是空串——左栏那对
   * `Nymo`/`nymo` 之所以伪装成两个项目，正因为真数据里只有一条挂了 Mind，
   * 这一格透出去才辨得出「同一个项目登记了两条」。
   */
  mindSubtree?: string
  /** Qualified model id, e.g. `deepseek/deepseek-chat` (ADR-0011 routing). Absent when the role has no route. */
  model?: string
  name: string
  /**
   * 英文名（2026-11-16 i18n 定名刀）。空串 = 这个 Agent 没有英文名，
   * 显示回退 `name`（中文名）。编辑表单要能把它读回输入框。
   */
  displayNameEn?: string
  /**
   * 主工作目录（2026-10-21 起随行透出）。与 overview 的 `projectPath` 同源
   * （名册 `project_path`），只是不再需要为「三个点 → 编辑」再打一次 overview。
   * 空串 = 没绑文件夹（butler 类）。
   */
  projectPath?: string
  /**
   * 完整绑定清单，主文件夹在前（WP-AGENT-CREATE-UPGRADE 的多文件夹）。
   * 编辑对话框用它回填；写回走 `PATCH /api/agents/:id` 的 `projectPaths`。
   */
  projectPaths?: string[]
  /**
   * 这个 Agent 现在手上真有活（后端按总账算：名下有一条没结束、且 5 分钟内
   * 有消息的会话）。**跨家**的——所以指挥视图里也能看见某个首席正在跑。
   * 左栏据此在 Agent 行上转那条 `arc-border` 光条。
   */
  working?: boolean
  status: AgentStatus
  todayCalls: number
  /**
   * WP-AGENT-CREATE-UPGRADE（用户 10-16）：建册可选图标/颜色随行透出，左栏按它
   * 渲染；空 = 默认（profile 确定性色 / 无图标）。
   */
  icon?: string
  color?: string
  /**
   * 全局真源 + per-agent 开关（2026-10-19 用户裁定）：三份黑名单随行透出——
   * 是「这个 Agent 关掉了哪些」的偏好，不是资产拷贝；资产名单始终来自
   * 各自的全局面（skills / toolsets / mcp_servers）。
   */
  disabledMcpServers?: string[]
  disabledSkills?: string[]
  disabledToolsets?: string[]
}

/** §5 GET /api/agents/:id/overview — S2 status card (U4). */
export interface AgentOverview {
  agent: Agent
  /** Independent per-agent session identity (§6). */
  sessionId: string
  todayCostUsd: number
  todayTokens: number
  /**
   * R-013 (裁定 20): the folder this principal agent is bound to (backend
   * `project_path`). Absent/empty for butler-type agents with no project —
   * the file tree must stay empty then, never inherit the previous cwd.
   */
  projectPath?: string
  /**
   * WP-AGENT-CREATE-UPGRADE：完整绑定清单（主文件夹在前）；单文件夹旧条目 =
   * 一元组。编辑弹窗回显用。
   */
  projectPaths?: string[]
}

export type AgentTaskResult = 'error' | 'failed' | 'ok' | 'pending'

/** §5 GET /api/agents/:id/tasks — S2 task stream (U4). */
export interface AgentTask {
  at: string
  /** Related event number, when the task acted on a schedule item. */
  eventSeq?: number
  id: string
  label: string
  outcome: string
  result: AgentTaskResult
}

/** §5 GET /api/agents/:id/subagents — an guest child agent (spec §6 left rail). */
export interface AgentSubagent {
  id: string
  name: string
  status: AgentStatus
}

/**
 * §5 GET /api/agents/:id/outsourced — an external app the principal delegates work
 * to (spec §6 left rail). Clicking a session jumps to that app's conversation.
 */
export interface OutsourcedApp {
  /** Stable id, e.g. `cursor`, `marvis`, `antigravity`. */
  id: string
  /** Display name, e.g. "Cursor". */
  name: string
  /** Icon key the UI resolves to a Codicon / asset (§6: icons required). */
  iconKey: string
  sessions: OutsourcedSession[]
}

export interface OutsourcedSession {
  /** Conversation id inside the external app. */
  id: string
  title: string
}

/**
 * §6 work log: clicking an guest sub-agent opens its log. The endpoint is not in
 * §5 yet — see the [WAIT-BACKEND] note on `getAgentSubagentLog`.
 */
export interface AgentSubagentLog {
  /** Raw log lines, oldest first (rendered verbatim by `LogView`). */
  lines: string[]
}

/**
 * Where an outsourced conversation lives inside its external app.
 *
 * [SPEC-QUESTION] §6 hard-freezes "click a conversation → jump to that app's
 * conversation" but soft-freezes the *唤起机制* (protocol / CLI / deep link).
 * Modelled as a plain URL so the UI can reuse the base `openExternalLink`
 * helper and only this shape has to change when the mechanism is decided.
 */
export interface OutsourcedSessionTarget {
  url: string
}

/** §5 GET /api/agents/:id/files — S2 right-rail project file board (spec §6). */
export interface ProjectFile {
  name: string
  path: string
  sizeBytes: number
  updatedAt: string
}

/** §5 GET /api/agents/:id/board — S2 right-rail task kanban (spec §6). */
export interface TaskBoardItem {
  column: string
  id: string
  title: string
}

/** §5 GET /api/agents/:id/artifacts — S2 right-rail artifact preview (§6). */
export interface Artifact {
  id: string
  kind: 'code' | 'doc' | 'image'
  title: string
  /** Short preview text (path, snippet, or caption) for the card body. */
  previewText: string
}

/**
 * 首席 model name for mock data. Single source of truth so the model name
 * is not duplicated across mock data + test fixtures. ADR-0011 specifies
 * 首席 uses "便宜模型或 bezel 聚合额度"; the actual default is in backend
 * config, this constant only governs mock/test data.
 */
export const MOCK_L2_MODEL = 'deepseek/deepseek-chat'

/** Re-exported so console modules never import the board's types ad hoc. */
export type ConsoleAgendaEvent = AgendaEvent

/**
 * GET /api/agents/:id/notes (WP-MIND-NOTES-VIEW). One note that declared, in its
 * own frontmatter, that it belongs to this agent — the note is filed where the
 * human put it, so this list is a label projection, never a copy.
 */
export interface AgentNote {
  belongs: string[]
  chars: number
  /** Surface-relative, for display. */
  path: string
  /** Absolute on disk — what the preview pane needs to open the note. */
  fsPath: string
  title: string
}

export interface AgentNotesView {
  agent: string
  budget: {
    max_entries: number
    max_payload_bytes: number
    truncated: boolean
    used_bytes: number
  }
  category: string
  note_roots: string[]
  notes: AgentNote[]
  totals: {
    matched: number
    scanned: number
    skipped: number
    with_frontmatter: number
  }
  /** `belongs:` values naming nothing registered — surfaced, never silently dropped. */
  unknown_belongs: string[]
}
