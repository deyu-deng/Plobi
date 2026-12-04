/**
 * Console API layer — the ONLY module the conductor console talks to for data.
 *
 * Backend wiring is meant to replace this file's implementations and nothing
 * else: every endpoint below mirrors the hard-frozen contract in
 * `Docs/specs/console-ui.md` §5 and returns the same `{ ok, data }`
 * envelope shape. Callers never touch `window.plobiDesktop.api` directly.
 *
 * Current state per endpoint:
 * - `/api/agents` — LIVE (`GET /api/agents`, WP-BE-1). The backend seeds the
 *   agenda principal into the registry at startup, so an empty answer here really does
 *   mean "no principal registered yet" and the rail shows its empty state.
 *   The conductor center does NOT use a console chat endpoint at all: per
 *   ARCH-RULINGS 2026-09-02 裁定 2 there is deliberately no `POST /api/chat`
 *   here — the center reuses the base session store + gateway path (the same
 *   `submitText` / `$messages` the full-screen chat uses).
 * - `/api/agenda/*` — LIVE, delegated to `@/plobi`, which already speaks to
 *   the real `plobi/agenda` backend. Delegating (rather than mocking) is what
 *   keeps the console and the full-screen board on one data source.
 *
 * Reuse note: no new HTTP plumbing here. Mocked endpoints answer from module
 * memory; live endpoints reuse the existing request helpers.
 */

import { confirmAgendaEvent, dismissAgendaEvent, getAgenda } from '@/plobi'
import { removeAgendaEvent, upsertAgendaEvent } from '@/store/agenda'
import type { AgendaEvent } from '@/types/plobi'

import type {
  Agent,
  AgentCreateRequest,
  AgentNotesView,
  AgentOverview,
  AgentSubagent,
  AgentSubagentLog,
  Artifact,
  OutsourcedApp,
  OutsourcedSessionTarget,
  ProjectFile,
  TaskBoardItem
} from './types'
import { MOCK_L2_MODEL } from './types'

/** Naive local ISO, matching the shape the agenda backend already speaks. */
function localIso(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00`
}

function dayWindow(day: 'today' | 'tomorrow'): { from: string; to: string } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)

  if (day === 'tomorrow') {
    start.setDate(start.getDate() + 1)
  }

  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  end.setMilliseconds(-1)

  return { from: localIso(start), to: localIso(end) }
}

/** Stand-in latency so the loading state is actually observable in dev. */
const MOCK_LATENCY_MS = 120

function settle<T>(value: T): Promise<T> {
  return new Promise(resolve => {
    window.setTimeout(() => resolve(value), MOCK_LATENCY_MS)
  })
}

// --- §5 endpoints ----------------------------------------------------------

function unwrapEnvelope<T>(payload: unknown): T {
  if (payload && typeof payload === 'object' && 'ok' in payload) {
    const envelope = payload as { ok: boolean; data?: T; error?: string }

    // R-013 扩写（2026-10-06）：拒绝创建的回包是 `{ ok: false, error }`——**没有**
    // `data` 这一格。旧判据要求 `ok` 和 `data` 同时在场才算信封，于是它原样被当成
    // Agent 返回，弹窗拿到一个没有 id 的对象，重名被静默吞掉。`ok: false` 先拒。
    if (!envelope.ok) {
      throw new Error(envelope.error || 'console API request failed')
    }

    if (!('data' in envelope) || envelope.data === undefined) {
      throw new Error(envelope.error || 'console API request failed')
    }

    return envelope.data
  }

  return payload as T
}

/**
 * §5 GET /api/agents — exactly what the registry holds, nothing invented.
 *
 * ⚠️ 失败**必须抛**，不许在这里折成 `[]`。旧写法把「后端没答上来」和「名册真的空的」
 * 压成同一个返回值，于是 2026-10-26 那次「改完一个 Agent 的工作目录，左栏全部消失」
 * 现场里：请求打到错误端口拿 404 → 这里返回 `[]` → 上层把错误位清成 `null` →
 * 24 行名册整栏不见、屏幕上一句提示都没有（用户只能以为数据丢了）。
 * 空名册与读不到是两件事，只有调用方（`store/agents`）能同时看见这两件。
 */
export async function fetchAgents(options: { includeL1?: boolean } = {}): Promise<Agent[]> {
  const path = options.includeL1 ? '/api/agents?include_l1=1' : '/api/agents'
  const payload = await window.plobiDesktop.api<unknown>({ path })
  const rows = unwrapEnvelope<Agent[]>(payload)

  if (!Array.isArray(rows)) {
    throw new Error('console API /api/agents 的回包不是一个列表')
  }

  return rows
}

/** §5 POST /api/agents — human-created project principal (裁定 18). */
export async function createAgent(req: AgentCreateRequest): Promise<Agent> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: req,
    method: 'POST',
    path: '/api/agents'
  })

  return unwrapEnvelope<Agent>(payload)
}

/**
 * POST /api/agents/suggest-name —— 中文名 → 英文名 → 门牌（2026-11-16 i18n 定名刀）。
 *
 * 新建表单里用户只填中文名，英文名那个框靠这里预填（可改）。翻译只有三条路
 * （用户 2026-11-22）：纯 ASCII 原样、本地引擎、Google 引擎——自维护词表和 LLM
 * 翻译都删了，所以也没有「deep 才认真翻」这一层。
 *
 * `refresh` 是那个刷新按钮：点一次就重新翻一次（后端不缓存）。
 *
 * 翻不出来时 `englishName` 是空串——那**不是错误**，是「这个框请你填」。
 * 所以这里不抛：把一次取名做成会失败的请求，等于让信箱在翻译不通时打不开。
 */
export async function suggestAgentName(
  name: string,
  options: { refresh?: boolean } = {}
): Promise<{ agentId: string; englishName: string }> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: { name, refresh: options.refresh === true },
    method: 'POST',
    path: '/api/agents/suggest-name'
  })

  const data = unwrapEnvelope<{ agentId?: string; englishName?: string }>(payload)

  return { agentId: data?.agentId ?? '', englishName: data?.englishName ?? '' }
}

/**
 * 归档一个 Agent（裁定 19）：它的家收进 `_archived/`，名册那一行标 archived。
 *
 * 左栏「三个点」菜单里的那一项。归档不是删除——数据还在，只是它不再出现在
 * 左栏、也不再被派活。这一步要用户点头，所以调用方（菜单）先弹确认。
 */
export async function dissolveAgent(agentId: string): Promise<Agent> {
  const payload = await window.plobiDesktop.api<unknown>({
    method: 'POST',
    path: `/api/agents/${encodeURIComponent(agentId)}/dissolve`
  })

  return unwrapEnvelope<Agent>(payload)
}

/**
 * 改一条**已有的** Agent（用户 10-21：「可以编辑更多信息，比如修改添加工作目录。
 * 重命名等等」）。
 *
 * 走 `PATCH /api/agents/:id` 这个窄口，**不用** `POST /api/agents`：那个端点是
 * upsert，按 body 全量重建整条记录——没带上的 role/model/provider 会被清成默认。
 * 这里只送用户真改过的那几格。
 */
export async function updateAgent(
  agentId: string,
  patch: {
    color?: string
    description?: string
    displayName?: string
    /**
     * 英文名（2026-11-16 i18n 定名刀）：与 `displayName` 是同一件东西的两种语言写法，
     * 不是另一个身份。门牌 `agent_id` 由它派生，见 `agentIdFromEnglish`。
     */
    displayNameEn?: string
    icon?: string
    /** 完整清单，主文件夹在前（后端取首个驱动 terminal.cwd 与右栏挂载）。 */
    projectPaths?: string[]
  }
): Promise<Agent> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: patch,
    method: 'PATCH',
    path: `/api/agents/${encodeURIComponent(agentId)}`
  })

  return unwrapEnvelope<Agent>(payload)
}

/** 身份名改名（`name` 那一格，不是显示名）。
 *
 * 与 `updateAgent` 是两件事：那一格只改人和这个 Agent 的关系，这一格改的是身份本身，
 * 会带着会话历史、记忆、日程、看板上的卡、Mind 那棵子树一起换名字。
 * `dryRun` 只回「会动哪几处」的清单，一个盘都不碰——确认面板要的就是它。
 */
async function postAgentRename(
  agentId: string,
  newName: string,
  dryRun: boolean
): Promise<{ id: string; previousId: string } | { steps: string[]; old: string; new: string }> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: { dryRun, newName },
    method: 'POST',
    path: `/api/agents/${encodeURIComponent(agentId)}/rename`
  })

  return unwrapEnvelope<{ id: string; previousId: string }>(payload)
}

export function previewAgentRename(agentId: string, newName: string) {
  return postAgentRename(agentId, newName, true) as Promise<{
    steps: string[]
    old: string
    new: string
  }>
}

export function renameAgent(agentId: string, newName: string) {
  return postAgentRename(agentId, newName, false) as Promise<{
    id: string
    previousId: string
  }>
}

/** 全局真源 + per-agent 开关（2026-10-19 用户裁定）：只写「这个 Agent 关掉了
 *  哪些」的三份黑名单（名册行偏好）。传空对象 = 只读当前偏好。资产名单不归
 *  这里管——全量列表各自从 /api/skills、/api/tools/toolsets、mcp config 拉。 */
export async function putAgentToolPrefs(
  agentId: string,
  prefs: {
    disabledMcpServers?: string[]
    disabledSkills?: string[]
    disabledToolsets?: string[]
  }
): Promise<{
  disabledMcpServers: string[]
  disabledSkills: string[]
  disabledToolsets: string[]
  id: string
}> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: prefs,
    method: 'PUT',
    path: `/api/agents/${encodeURIComponent(agentId)}/tool-prefs`
  })

  return unwrapEnvelope(payload)
}

/**
 * WP-AGENT-MODEL-PICKER-MOUNT：给**这一个** Agent 设／撤名册那一行的模型覆盖。
 *
 * 走的是后端现成那张嘴（裁定 166 决定二那句「不新建 API」）：路由落
 * `plobi_cli/web_server.py` 的 `PUT /api/agents/{name}/model`，它再调
 * `plobi.agents.registry.set_profile_model_override` 写**名册那一行**——不往任何分身家写文件。
 * 键是 `profile_name`，也就是行上那个 `Agent.profile`（不是 `Agent.id`：两者在旧数据里会不同）。
 *
 * `qualified === null` ＝ **撤回这一行的覆盖**（两键都显式给空串）。那是 `WP-MODEL-OVERRIDE-CLEAR`
 * 落的语义：撤回必须能表达，否则「跟随默认」就是一颗必然 400 的按钮。
 * 这里不拆 `provider/model`——拆法是 `agent-model-overrides.ts` 的 `splitQualified`，由调用点负责，
 * 这一层只管把两个键**都带上**（缺键会被后端当成"你没说你要干什么"而 400，那是故意的）。
 */
export async function putAgentModel(
  profileName: string,
  assignment: { model: string; provider: string } | null
): Promise<{ cleared: boolean; model: string; ok: boolean; provider: string }> {
  const payload = await window.plobiDesktop.api<unknown>({
    body: assignment ?? { model: '', provider: '' },
    method: 'PUT',
    path: `/api/agents/${encodeURIComponent(profileName)}/model`
  })

  return unwrapEnvelope(payload)
}

/**
 * [SPEC-QUESTION] spec §5 names this `GET /api/agenda/events?day=today|tomorrow`
 * while the live backend (see `getAgenda` in `@/plobi`) answers
 * `GET /api/agenda?from=&to=`. Built as specified at the call site (day-based)
 * and translated here, so a contract change touches this function alone.
 */
export async function fetchAgendaEvents(day: 'today' | 'tomorrow'): Promise<AgendaEvent[]> {
  const { from, to } = dayWindow(day)

  return getAgenda(from, to)
}

/**
 * Console-only alias for "the whole agenda, no day window" — delegates to the
 * same `getAgenda()` the full-screen board uses, so the right rail and the
 * board share one source of truth (spec §3.3). The right-rail hook calls THIS
 * (not `@/plobi` directly) so the console keeps a single data-entry point and
 * never speaks to `window.plobiDesktop.api` outside this file.
 */
export async function fetchAllAgendaEvents(): Promise<AgendaEvent[]> {
  return getAgenda()
}

/**
 * Confirm or dismiss a pending event (spec §5 `POST
 * /api/agenda/events/:id/confirm` with `action: confirm|dismiss`).
 *
 * [SPEC-QUESTION] the live backend exposes confirm and dismiss as two separate
 * endpoints (`@/plobi` → `/api/agenda/:id/confirm|dismiss`), not one endpoint
 * with an `action` body. Translated here so a contract change touches this
 * function alone. Dismissing a proposed event answers `{ deleted: true }`
 * instead of a row — normalized to `ok: true` for the caller.
 *
 * Write-back: the shared `$agendaEvents` store (the SAME one the right rail and
 * full-screen board render) is updated in place, so confirming/dismissing a
 * card in the conductor center column immediately reflects in the rail without waiting
 * for the next poll (U5-seg1). Mirrors `AgendaView.handleConfirm/ Dismiss`.
 */
function isDeletedReply(value: unknown): value is { deleted: true; id: string } {
  return typeof value === 'object' && value !== null && 'deleted' in value
}

export async function confirmAgendaEventAction(
  eventId: string,
  action: 'confirm' | 'dismiss'
): Promise<{ ok: true }> {
  if (action === 'confirm') {
    const updated = await confirmAgendaEvent(eventId)

    upsertAgendaEvent(updated)

    return { ok: true }
  }

  const result = await dismissAgendaEvent(eventId)

  if (isDeletedReply(result)) {
    removeAgendaEvent(eventId)
  } else {
    upsertAgendaEvent(result)
  }

  return { ok: true }
}

// --- §5 endpoints (U4, S2 首席 workbench) ------------------------------------
// All mocked: the backend's agent/:id surface (subagents / outsourced / files
// / board / artifacts) is not built yet. Mock data is keyed by agent id; an
// unknown id rejects so the workbench can show its error state.
//
// The S2 *conversation* is NOT part of this surface: per ARCH-RULINGS 2026-09-02
// the S2 center reuses the base session store + gateway path (the same
// `submitText` / `$messages` the full-screen chat uses), so there is no
// `/api/agents/:id/chat` and no console `POST /api/chat` here (裁定 2).

const MOCK_OVERVIEW: Record<string, AgentOverview> = {
  'agenda-secretary': {
    agent: {
      id: 'agenda-secretary',
      model: MOCK_L2_MODEL,
      name: '日程安排',
      status: 'working',
      todayCalls: 37
    },
    sessionId: 'sess-agenda-secretary-7f3a9c',
    todayCostUsd: 0.42,
    todayTokens: 18420
  }
}

const MOCK_SUBAGENTS: Record<string, AgentSubagent[]> = {
  'agenda-secretary': [
    { id: 'sub-extractor', name: '消息提取', status: 'working' },
    { id: 'sub-confirmer', name: '确认判定', status: 'idle' },
    { id: 'sub-reminder', name: '提醒投递', status: 'error' }
  ]
}

const MOCK_OUTSOURCED: Record<string, OutsourcedApp[]> = {
  'agenda-secretary': [
    {
      iconKey: 'cursor',
      id: 'cursor',
      name: 'Cursor',
      sessions: [
        { id: 'cur-1', title: '高数课表解析' },
        { id: 'cur-2', title: '钉钉周报生成' }
      ]
    },
    {
      iconKey: 'marvis',
      id: 'marvis',
      name: 'Marvis',
      sessions: [{ id: 'mar-1', title: '行程整理' }]
    }
  ]
}

// Work logs are keyed by `<agentId>/<subagentId>`. Not in the §5 contract yet —
// see the [WAIT-BACKEND] note on `getAgentSubagentLog` below.
const MOCK_SUBAGENT_LOGS: Record<string, string[]> = {
  'agenda-secretary/sub-extractor': [
    '09:02:11 开始扫描 课程群(3) 新消息 12 条',
    '09:02:12 命中时间片段：「下周一高数改到 3-4 节」',
    '09:02:12 提交候选事件 #17（pending）',
    '09:02:13 扫描完成，无其他时间表达式'
  ],
  'agenda-secretary/sub-confirmer': [
    '09:02:20 待确认队列 1 条，等待人工确认',
    '09:02:20 空闲'
  ],
  'agenda-secretary/sub-reminder': [
    '09:05:02 投递提醒失败：DINGTALK_WEBHOOK_URL 未配置',
    '09:05:02 状态置为 error，等待重试'
  ]
}

const MOCK_FILES: Record<string, ProjectFile[]> = {
  'agenda-secretary': [
    { name: '秋季课表.md', path: 'plobi/agenda/秋季课表.md', sizeBytes: 4096, updatedAt: '2026-08-30T09:10:00' },
    { name: '待确认事件.json', path: 'plobi/agenda/待确认事件.json', sizeBytes: 2048, updatedAt: '2026-08-30T10:02:00' }
  ]
}

const MOCK_BOARD: Record<string, TaskBoardItem[]> = {
  'agenda-secretary': [
    { column: '进行中', id: 't1', title: '解析课程群消息' },
    { column: '进行中', id: 't2', title: '生成周报草稿' },
    { column: '已完成', id: 't3', title: '同步日历' }
  ]
}

const MOCK_ARTIFACTS: Record<string, Artifact[]> = {
  'agenda-secretary': [
    { id: 'a1', kind: 'doc', previewText: '本周日程摘要（Markdown）', title: '周报' },
    { id: 'a2', kind: 'image', previewText: '日程甘特图.png', title: '甘特图' }
  ]
}

function lookup<T>(table: Record<string, T[]>, id: string): T[] {
  const found = table[id]

  if (!found) {
    throw new Error(`agent "${id}" not found`)
  }

  return found.map(item => ({ ...item }))
}

function lookupOne<T>(table: Record<string, T>, id: string): T {
  const found = table[id]

  if (!found) {
    throw new Error(`agent "${id}" not found`)
  }

  return { ...found }
}

export async function getAgentOverview(agentId: string): Promise<AgentOverview> {
  try {
    const payload = await window.plobiDesktop.api<unknown>({
      path: `/api/agents/${encodeURIComponent(agentId)}/overview`
    })

    return unwrapEnvelope<AgentOverview>(payload)
  } catch {
    return settle(lookupOne(MOCK_OVERVIEW, agentId))
  }
}

export async function getAgentSubagents(agentId: string): Promise<AgentSubagent[]> {
  return settle(lookup(MOCK_SUBAGENTS, agentId))
}

export async function getAgentOutsourced(agentId: string): Promise<OutsourcedApp[]> {
  return settle(lookup(MOCK_OUTSOURCED, agentId))
}

/**
 * GET /api/agents/:id/notes (WP-MIND-NOTES-VIEW) — LIVE, no mock.
 *
 * Deliberately the one agent endpoint that never falls back to fixture data: an
 * unreachable brain must show as an error, not as "this agent has no notes".
 * `unwrapEnvelope` already throws on `{ ok: false, error }`, which is what the
 * backend returns (503) when `MIND_ROOT` is unset.
 */
export async function getAgentNotes(agentId: string): Promise<AgentNotesView> {
  const payload = await window.plobiDesktop.api<unknown>({
    path: `/api/agents/${encodeURIComponent(agentId)}/notes`
  })

  return unwrapEnvelope<AgentNotesView>(payload)
}

/**
 * Work log for one guest sub-agent (spec §6: "点击 → 跳转该子 Agent 的工作日志").
 *
 * [WAIT-BACKEND] spec §5 has no endpoint for this. Mocked locally so the
 * click-through interaction the spec hard-freezes actually exists; swap the
 * body for `window.plobiDesktop.api({ path: '/api/agents/:id/subagents/:sid/log' })`
 * once the backend grows it. An unknown sub-agent rejects so the dialog can
 * show its error state.
 */
export async function getAgentSubagentLog(agentId: string, subagentId: string): Promise<AgentSubagentLog> {
  const lines = MOCK_SUBAGENT_LOGS[`${agentId}/${subagentId}`]

  if (!lines) {
    throw new Error(`log for sub-agent "${subagentId}" not found`)
  }

  return settle({ lines: [...lines] })
}

/**
 * Deep-link target for a conversation inside an outsourced app (spec §6).
 *
 * [WAIT-BACKEND] the real 唤起机制 is soft-frozen — the backend (or a local
 * launcher registry) has to produce the per-app URL/protocol. Until then this
 * answers a plain https landing page for the app so the jump is exercisable and
 * the UI only depends on `OutsourcedSessionTarget`.
 */
export async function getOutsourcedSessionTarget(
  appId: string,
  sessionId: string
): Promise<OutsourcedSessionTarget> {
  return settle({ url: `https://example.com/plobi/outsourced/${encodeURIComponent(appId)}/${encodeURIComponent(sessionId)}` })
}

export async function getAgentFiles(agentId: string): Promise<ProjectFile[]> {
  return settle(lookup(MOCK_FILES, agentId))
}

export async function getAgentBoard(agentId: string): Promise<TaskBoardItem[]> {
  return settle(lookup(MOCK_BOARD, agentId))
}

export async function getAgentArtifacts(agentId: string): Promise<Artifact[]> {
  return settle(lookup(MOCK_ARTIFACTS, agentId))
}
