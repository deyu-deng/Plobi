import { HttpSseGatewayClient } from '@plobi/shared'

import type {
  ActionResponse,
  ActionStatusResponse,
  AgendaEvent,
  AgendaEventCreate,
  AgendaEventPatch,
  AgentOffloadsData,
  AnalyticsResponse,
  AudioSpeakResponse,
  AudioTranscriptionResponse,
  AuxiliaryModelsResponse,
  BackendUpdateCheckResponse,
  ComputerUseStatus,
  ConfigSchemaResponse,
  CronJob,
  CronJobCreatePayload,
  CronJobUpdates,
  CuratorStatusResponse,
  DebugShareResponse,
  ElevenLabsVoicesResponse,
  EnvProbeResponse,
  EnvVarInfo,
  HostProxyMode,
  HostProxyRecord,
  HostProxyRule,
  LogsResponse,
  McpCatalogResponse,
  McpServerSummary,
  MemoryProviderConfig,
  MemoryProviderOAuthStatus,
  MemoryStatusResponse,
  MessagingPlatformsResponse,
  MessagingPlatformTestResponse,
  MessagingPlatformUpdate,
  MoaConfigResponse,
  ModelAssignmentRequest,
  ModelAssignmentResponse,
  ModelInfoResponse,
  ModelOptionsResponse,
  NetworkEgressRecord,
  NetworkPoolImport,
  NetworkSection,
  NetworkStatus,
  NetworkSubscriptionImport,
  OAuthPollResponse,
  OAuthProvidersResponse,
  OAuthStartResponse,
  OAuthSubmitResponse,
  PaginatedSessions,
  PlobiConfig,
  PlobiConfigRecord,
  ProfileSoul,
  ProfilesResponse,
  SessionInfo,
  SessionMessagesResponse,
  SessionSearchResponse,
  SkillHubPreview,
  SkillHubScanResult,
  SkillHubSearchResponse,
  SkillHubSourcesResponse,
  SkillInfo,
  SlotContributionsResponse,
  StarmapGraph,
  StatusResponse,
  ToolsetConfig,
  ToolsetInfo,
  ToolsetModelsResponse
} from '@/types/plobi'

// Desktop startup fires a burst of read-only data calls (config, profiles,
// model info/options, cron) the moment the backend passes readiness. On a
// profile-heavy or remote install these can each take tens of seconds — e.g.
// /api/profiles runs list_profiles(), which does a recursive skill-tree walk
// per profile — so the 15s default (DEFAULT_FETCH_TIMEOUT_MS in hardening.ts)
// times out a backend that is alive-but-busy, surfacing as a spurious
// "Timed out connecting to Plobi backend" that hangs the UI (#48504).
//
// Give the boot burst a generous per-call timeout instead of raising the
// global default: interactive/runtime calls and the liveness poll (/api/status)
// keep the short default so a genuinely-dead backend is still detected fast.
export const STARTUP_REQUEST_TIMEOUT_MS = 60_000
const DEFAULT_GATEWAY_REQUEST_TIMEOUT_MS = 30_000
const SESSION_LIST_REQUEST_TIMEOUT_MS = 60_000
// config.set(model) can block server-side on the deferred agent build before it
// can apply the switch (tui_gateway/server.py: _CONFIG_SET_AGENT_WAIT_S = 60s).
// With both sides on 30s the two deadlines fired together, so the frontend hung
// up first and a switch that already succeeded came back as
// "request timed out: config.set" — the composer then rolled the model back.
// Stay comfortably above the backend budget so the backend always answers first.
export const CONFIG_SET_REQUEST_TIMEOUT_MS = 90_000
// prompt.submit is effectively fire-and-forget: turn completion is signaled by
// stream / message.complete events, NOT by the RPC return. A long turn (MoA
// presets running references + aggregator in series, deep reasoning, large tool
// chains) can legitimately take minutes to ACK, so bounding the ack by the
// generic 30s default surfaces a false "request timed out" toast while the turn
// is still running and will succeed (issue #55024). Match the backend's
// agent-turn ceiling (agent.gateway_timeout = 1800s) so the ack timeout only
// ever fires when the turn itself would have been abandoned server-side.
export const PROMPT_SUBMIT_REQUEST_TIMEOUT_MS = 1_800_000

export type {
  ActionResponse,
  ActionStatusResponse,
  AnalyticsDailyEntry,
  AnalyticsModelEntry,
  AnalyticsResponse,
  AnalyticsSkillEntry,
  AnalyticsSkillsSummary,
  AnalyticsTotals,
  AudioSpeakResponse,
  AudioTranscriptionResponse,
  AuxiliaryModelsResponse,
  BackendUpdateCheckResponse,
  ComputerUseCheck,
  ComputerUsePermissionSource,
  ComputerUseStatus,
  ConfigFieldSchema,
  ConfigSchemaResponse,
  CronJob,
  CronJobCreatePayload,
  CronJobSchedule,
  CronJobUpdates,
  CuratorStatusResponse,
  DebugShareResponse,
  ElevenLabsVoice,
  ElevenLabsVoicesResponse,
  EnvProbeResponse,
  EnvVarInfo,
  GatewayReadyPayload,
  LogsResponse,
  McpCatalogEntry,
  McpCatalogResponse,
  McpServerSummary,
  McpServerTestResponse,
  MemoryProviderConfig,
  MemoryProviderOAuthStatus,
  MemoryStatusResponse,
  MessagingEnvVarInfo,
  MessagingHomeChannel,
  MessagingPlatformInfo,
  MessagingPlatformsResponse,
  MessagingPlatformTestResponse,
  MessagingPlatformUpdate,
  MoaConfigResponse,
  MoaModelSlot,
  ModelAssignmentRequest,
  ModelAssignmentResponse,
  ModelInfoResponse,
  ModelOptionProvider,
  ModelOptionsResponse,
  PaginatedSessions,
  PlobiConfig,
  PlobiConfigRecord,
  ProfileCreatePayload,
  ProfileInfo,
  ProfileSetupCommand,
  ProfileSoul,
  ProfilesResponse,
  ProjectFolder,
  ProjectInfo,
  ProjectsPayload,
  RpcEvent,
  SessionCreateResponse,
  SessionInfo,
  SessionMessage,
  SessionMessagesResponse,
  SessionResumeResponse,
  SessionRuntimeInfo,
  SessionSearchResponse,
  SessionSearchResult,
  SkillHubInstalledEntry,
  SkillHubPreview,
  SkillHubResult,
  SkillHubScanResult,
  SkillHubSearchResponse,
  SkillHubSource,
  SkillHubSourcesResponse,
  SkillInfo,
  SlotContributionsResponse,
  StaleAuxAssignment,
  StarmapGraph,
  StatusResponse,
  ToolsetConfig,
  ToolsetInfo,
  ToolsetModel,
  ToolsetModelsResponse
} from '@/types/plobi'

export class PlobiGateway extends HttpSseGatewayClient {
  constructor() {
    super({
      closedErrorMessage: 'Plobi gateway connection closed',
      connectErrorMessage: 'Could not connect to Plobi gateway',
      notConnectedErrorMessage: 'Plobi gateway is not connected',
      requestTimeoutMs: DEFAULT_GATEWAY_REQUEST_TIMEOUT_MS
    })
  }
}

// Profile that profile-scoped REST settings (config/env/skills/tools/model/…)
// should target. Mirrors $scopeAgent, pushed in from the store via
// setApiRequestProfile so this module needs no store import (avoids a cycle).
// Electron main consumes request.profile to pick which backend *process* serves
// the call; each pooled backend already has its own PLOBI_HOME, so no backend
// change is needed. Null → primary, so single-profile users are unaffected.
let _apiProfile: null | string = null

export function setApiRequestProfile(profile: null | string): void {
  _apiProfile = profile || null
}

function profileScoped(): { profile?: string } {
  return _apiProfile ? { profile: _apiProfile } : {}
}

export async function listSessions(
  limit = 40,
  minMessages = 0,
  archived: 'exclude' | 'include' | 'only' = 'exclude',
  order: 'created' | 'recent' = 'recent'
): Promise<PaginatedSessions> {
  const result = await window.plobiDesktop.api<PaginatedSessions>({
    path:
      `/api/sessions?limit=${limit}&offset=0&min_messages=${Math.max(0, minMessages)}` +
      `&archived=${archived}&order=${order}`,
    timeoutMs: SESSION_LIST_REQUEST_TIMEOUT_MS
  })

  return {
    ...result,
    sessions: result.sessions.slice(0, limit),
    offset: 0
  }
}

// Unified, read-only session list aggregated across ALL profiles. Served by the
// primary backend straight off each profile's state.db — no per-profile backend
// is spawned. Single-profile users get the same rows as listSessions(), tagged
// profile="default".
// Source scoping lets callers split the unified list into independent slices:
// recents pass `excludeSources: ['cron']`, the cron-jobs section passes
// `source: 'cron'`. Without this a burst of (always-newest) cron sessions
// consumes the whole recents page and starves real conversations.
export interface SessionSourceFilter {
  source?: string
  excludeSources?: string[]
}

export async function listAllProfileSessions(
  limit = 40,
  minMessages = 0,
  archived: 'exclude' | 'include' | 'only' = 'exclude',
  order: 'created' | 'recent' = 'recent',
  profile: 'all' | (string & {}) = 'all',
  filter: SessionSourceFilter = {}
): Promise<PaginatedSessions> {
  const sourceParam = filter.source ? `&source=${encodeURIComponent(filter.source)}` : ''

  const excludeParam = filter.excludeSources?.length
    ? `&exclude_sources=${encodeURIComponent(filter.excludeSources.join(','))}`
    : ''

  // 2026-11-05（profile 连根拔 · 2b-1）：走新别名 /api/agents/sessions，圈定键
  // 只用 agent=名册 name，不再发 profile=。
  const scope = encodeURIComponent(profile)

  const result = await window.plobiDesktop.api<PaginatedSessions>({
    path:
      `/api/agents/sessions?limit=${limit}&offset=0&min_messages=${Math.max(0, minMessages)}` +
      `&archived=${archived}&order=${order}&agent=${scope}${sourceParam}${excludeParam}`,
    timeoutMs: SESSION_LIST_REQUEST_TIMEOUT_MS
  })

  return {
    ...result,
    sessions: result.sessions.slice(0, limit),
    offset: 0
  }
}

// Mutations take the owning `profile` so Electron routes them to that profile's
// backend (remote pool or local primary) via request.profile — matching the
// read path. A remote session's row lives only on its remote host, so a mutation
// that hit the local primary would no-op or 404. Omit for the current/default.
export function setSessionArchived(id: string, archived: boolean, profile?: string | null): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...(profile ? { profile } : {}),
    path: `/api/sessions/${encodeURIComponent(id)}`,
    method: 'PATCH',
    body: { archived }
  })
}

export function searchSessions(query: string): Promise<SessionSearchResponse> {
  return window.plobiDesktop.api<SessionSearchResponse>({
    path: `/api/sessions/search?q=${encodeURIComponent(query)}`
  })
}

/**
 * 请求作用域查询串（2026-11-16 传输层改名刀）。
 *
 * 参数名已从 `profile` 改成 `agent`（`profile` 不再表示第二套身份，只是「那一份
 * 磁盘家」的旧词）。这里**双写**两个参数同一个值：新后端读 `agent`（优先），
 * 装着的旧后端（0.3.1 及以前）读 `profile`，升级窗口里两边都不失联。
 */
function scopeQuery(profile: string): string {
  const value = encodeURIComponent(profile)

  return `?agent=${value}&profile=${value}`
}

// Resolves a single session row by id on one backend (the active profile, or
// the given `profile`). The backend resolves exact ids and unique prefixes and
// 404s when the id isn't on that profile — so a cheap by-id lookup replaces the
// cross-profile list scan when locating an unknown id's owner.
export function getSession(id: string, profile?: string | null): Promise<SessionInfo> {
  const suffix = profile ? scopeQuery(profile) : ''

  return window.plobiDesktop.api<SessionInfo>({
    ...(profile ? { profile } : {}),
    path: `/api/sessions/${encodeURIComponent(id)}${suffix}`
  })
}

export interface GetSessionMessagesOptions {
  fromEnd?: boolean
  limit?: number
  offset?: number
}

// Reads another profile's transcript. For a remote profile Electron reroutes
// this GET to the remote backend (which serves its own state.db); for a local
// profile the primary opens that profile's state.db via ?profile=. Omit for
// the current/default profile.
export function getSessionMessages(
  id: string,
  profile?: string | null,
  options?: GetSessionMessagesOptions
): Promise<SessionMessagesResponse> {
  const params = new URLSearchParams()

  if (profile) {
    params.set('agent', profile)
    params.set('profile', profile)
  }

  if (options?.limit != null) {params.set('limit', String(options.limit))}

  if (options?.offset != null && options.offset > 0) {params.set('offset', String(options.offset))}

  if (options?.fromEnd) {params.set('from_end', 'true')}
  const qs = params.toString()
  const suffix = qs ? `?${qs}` : ''

  return window.plobiDesktop.api<SessionMessagesResponse>({
    ...(profile ? { profile } : {}),
    path: `/api/sessions/${encodeURIComponent(id)}/messages${suffix}`
  })
}

export function getAgentOffloads(agentId: string): Promise<{ data: AgentOffloadsData, ok: boolean }> {
  return window.plobiDesktop.api<{ data: AgentOffloadsData, ok: boolean }>({
    path: `/api/agents/${encodeURIComponent(agentId)}/offloads`
  })
}

/**
 * 点一行外包记录，回到那台外部软件里的同一条会话。
 *
 * 白名单、argv、以及"这台怎么起那家 Agent"全在后端（`plobi/console/router.py` 的
 * `resume_external_session`）—— 渲染进程只交 `(agent, session_id)`，**不交命令、也不交目录**：
 * 工作区由后端从台账那一行取（`cwd_is_allowed` 只拒四个仓，其余目录放行，所以自由串等于放开任意目录）。
 * 后端拒了会以非 2xx 回来（`fetchJson` 对 >=400 是 reject），调用方要把话说给人听。
 */
export interface OffloadResumeOptions {
  contextSummary?: string
  cwd?: string
  mode?: 'fork' | 'resume'
  title?: string
  vendor?: string
}

export interface OffloadResumeResponse {
  context_summary?: string
  data?: { agent: string, argv: string[], cwd: string, pid: number }
  mode?: 'fork' | 'resume'
  native_resume_supported?: boolean
  native_session_id?: string
  ok: boolean
  resume_strategy?: string
  thread_id?: string
  updated_at?: string
  vendor?: string
}

export function offloadResume(
  agent: string,
  sessionId: string,
  options?: OffloadResumeOptions
): Promise<OffloadResumeResponse> {
  return window.plobiDesktop.api<OffloadResumeResponse>({
    body: {
      agent,
      session_id: sessionId,
      ...(options?.vendor ? { vendor: options.vendor } : {}),
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.title ? { title: options.title } : {}),
      ...(options?.contextSummary ? { context_summary: options.contextSummary } : {}),
      ...(options?.mode ? { mode: options.mode } : {})
    },
    method: 'POST',
    path: '/api/offload/resume'
  })
}

export type ProjectionSyncStatus = 'conflict' | 'in_sync' | 'missing' | 'skipped'

export interface ProjectionItemStatus {
  actual_digest?: null | string
  detail: string
  expected_digest?: null | string
  format?: string
  kind: 'instructions' | 'mcp' | 'skills'
  last_synced_digest?: null | string
  root_key?: string
  server_count?: number
  status: ProjectionSyncStatus
  strategy?: string
  target_path: string
}

export interface ProjectionStatusResponse {
  canonical_root: string
  mcp_server_count: number
  ok: boolean
  plugins: Array<{
    enabled: boolean
    items: ProjectionItemStatus[]
    label: string
    plugin: string
  }>
  summary: {
    conflict: number
    in_sync: number
    missing: number
  }
}

export function getProjectionStatus(): Promise<ProjectionStatusResponse> {
  return window.plobiDesktop.api<ProjectionStatusResponse>({
    path: '/api/projections/status'
  })
}

export function syncProjections(options?: {
  force?: boolean
  plugin?: string
  strategy?: 'copy' | 'symlink'
  targets?: Array<'instructions' | 'mcp' | 'skills'>
}): Promise<{
  conflicts: number
  ok: boolean
  results: Array<{ detail: string, kind: string, plugin: string, status: ProjectionSyncStatus, target_path: string }>
  synced: number
}> {
  return window.plobiDesktop.api({
    body: options ?? {},
    method: 'POST',
    path: '/api/projections/sync'
  })
}

export function deleteSession(id: string, profile?: string | null): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...(profile ? { profile } : {}),
    path: `/api/sessions/${encodeURIComponent(id)}`,
    method: 'DELETE'
  })
}

/** Delete many sessions in one transaction (capped at 500 ids server-side). */
export function bulkDeleteSessions(
  ids: string[],
  profile?: string | null
): Promise<{ ok: boolean; deleted: number }> {
  return window.plobiDesktop.api<{ ok: boolean; deleted: number }>({
    ...(profile ? { profile } : {}),
    path: '/api/sessions/bulk-delete',
    method: 'POST',
    body: { ids, ...(profile ? { profile } : {}) }
  })
}

export function renameSession(
  id: string,
  title: string,
  profile?: string | null
): Promise<{ ok: boolean; title: string }> {
  return window.plobiDesktop.api<{ ok: boolean; title: string }>({
    ...(profile ? { profile } : {}),
    path: `/api/sessions/${encodeURIComponent(id)}`,
    method: 'PATCH',
    body: { title, ...(profile ? { profile } : {}) }
  })
}

export function getGlobalModelInfo(): Promise<ModelInfoResponse> {
  return window.plobiDesktop.api<ModelInfoResponse>({
    ...profileScoped(),
    path: '/api/model/info',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export function getStatus(): Promise<StatusResponse> {
  return window.plobiDesktop.api<StatusResponse>({
    ...profileScoped(),
    path: '/api/status'
  })
}

export function getLogs(params: {
  component?: string
  file?: string
  level?: string
  lines?: number
  search?: string
}): Promise<LogsResponse> {
  const query = new URLSearchParams()

  if (params.file) {
    query.set('file', params.file)
  }

  if (typeof params.lines === 'number') {
    query.set('lines', String(params.lines))
  }

  if (params.level && params.level !== 'ALL') {
    query.set('level', params.level)
  }

  if (params.component && params.component !== 'all') {
    query.set('component', params.component)
  }

  if (params.search) {
    query.set('search', params.search)
  }

  const suffix = query.toString()

  return window.plobiDesktop.api<LogsResponse>({
    ...profileScoped(),
    path: suffix ? `/api/logs?${suffix}` : '/api/logs'
  })
}

export function getPlobiConfig(): Promise<PlobiConfig> {
  return window.plobiDesktop.api<PlobiConfig>({
    ...profileScoped(),
    path: '/api/config',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export function getPlobiConfigRecord(): Promise<PlobiConfigRecord> {
  return window.plobiDesktop.api<PlobiConfigRecord>({
    ...profileScoped(),
    path: '/api/config'
  })
}

export function getPlobiConfigDefaults(): Promise<PlobiConfigRecord> {
  return window.plobiDesktop.api<PlobiConfigRecord>({
    ...profileScoped(),
    path: '/api/config/defaults',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export function getPlobiConfigSchema(): Promise<ConfigSchemaResponse> {
  return window.plobiDesktop.api<ConfigSchemaResponse>({
    ...profileScoped(),
    path: '/api/config/schema'
  })
}

/**
 * What the installed plugins put into the shell's mount points (裁定 239).
 *
 * The plugin declares it in its ``plugin.yaml`` (``slots:``) — declarative, the
 * shallow step: no plugin code runs in the interface.
 */
export function getPlobiSlots(): Promise<SlotContributionsResponse> {
  return window.plobiDesktop.api<SlotContributionsResponse>({
    ...profileScoped(),
    path: '/api/slots'
  })
}

/** 每个已装插件**要什么能力**（深档机制 · 规格 ``specs/plugin-sandbox.md`` §2.4）。 */
export interface PluginCapabilityRow {
  key: string
  name: string
  version: string
  /** 必需的那几项（装上即同意）。 */
  permissions: string[]
  /** 可选的那几项（**要用户点头**才放行）。 */
  optional_permissions: string[]
  /** 它的边界（`net.hosts`／`fs.paths` 那种）。 */
  limits: Record<string, unknown>
  /** 有效放行（用户那一票算过之后）。 */
  granted: Record<string, boolean>
  /** 用户撤销过的那几项。 */
  revoked: string[]
  /** 缺边界 ⇒ 那几项**不可放行**。 */
  ungrantable: string[]
}

export interface PluginCapabilitiesResponse {
  plugins: PluginCapabilityRow[]
}

/** 宿主读得出的那一份能力清单。 */
export function getPlobiPluginCapabilities(): Promise<PluginCapabilitiesResponse> {
  return window.plobiDesktop.api<PluginCapabilitiesResponse>({
    ...profileScoped(),
    path: '/api/plugin-capabilities'
  })
}

/**
 * 装着的插件**一览**（`GET /api/dashboard/plugins` 那一份）。
 *
 * 这是插件页要的那张表：名字、版本、说明、来源、有没有在跑、是不是实验性，以及
 * 授权要用的两格（`official` 来源判定 ＋ `fingerprint` 内容指纹，都由后端算）。
 * 除了 `/api/plugin-capabilities`（能力面）之外，插件页还需要「它在不在、能不能关」
 * 这几件事——那些只在清单接口里。
 */
export interface PluginHubRow {
  /**
   * 技术标识（清单的 `name`）。
   *
   * 开关、授权、内容指纹比对、工作区页签归属全按它查——**不是给用户看的标题**，
   * 别拿它上屏。
   */
  name: string
  /**
   * 界面标题用的中文名（清单的 `display_name`，后端缺失时回退成 `name`）。
   *
   * 卡片标题、搜索、排序都用这一格；`name` 只作技术标识。
   */
  display_name: string
  version: string
  description: string
  /** 插件开发者（清单 `developer` 字段，缺省回退 `author`，如 `Plobi`）。 */
  developer?: string
  /** 从哪来：`bundled`（随包）／`user`（装进来的）／`git`／`project`。 */
  source: string
  /** 后端算过的状态：`enabled` 开着／`disabled` 用户关掉／`inactive` 没启用过。 */
  runtime_status?: string
  /** 声明了 `experimental: true` 的还在试。 */
  experimental?: boolean
  /**
   * manifest 的 `permissions`（**必需**能力：装上即声明）。
   *
   * 这一格是"插件界面能调用宿主哪些能力"的**声明**，后端只回闭集里的名字
   * （`PLUGIN_CLOSED_CAPABILITIES`），闭集外的已在后端滤掉并记了日志。
   * 放行结论不在这里——它由 `plugin-grant.ts` 按「全局开关 ＋ 是否实验性 ＋
   * 用户点过没」现算，写死在这里会跟用户随后拨的开关对不上。
   */
  permissions?: string[]
  /** manifest 的 `optional_permissions`（可选能力：**默认不放行**，要用户点头）。 */
  optional_permissions?: string[]
  /** 插件目录（关掉／打开时按名字寻址，不是按它）。 */
  path?: string
  /** 带 Web 控制台面板（和设置页无关，原样收着）。 */
  has_dashboard_manifest?: boolean
  /** 装进来的才能删／更新。 */
  can_remove?: boolean
  /** 声明支持独立更新（如 Magpie 或 git 来源插件）。 */
  updatable?: boolean
  /** 它要的工具还没授权（行上给一句提示）。 */
  auth_required?: boolean
  auth_command?: string
  /** 插件在仓库/插件目录里的键（分类目录下的带路径，如 `model-providers/anthropic`）。 */
  key?: string
  /** manifest 自己说的种类：`standalone`／`platform`／`model-provider`。 */
  kind?: string
  /**
   * **宿主侧判过的**来源：是不是官方预置（`bundled` 或落在 `plobi.official.*` 命名空间）。
   *
   * 判定放在后端是有意的：manifest 自己写 `source` / `experimental` 改不动它，所以
   * "官方 ⇒ 稳定版"这条不会被插件自报放宽（见 `plugin-grant.ts: isOfficialPluginSource`）。
   */
  official?: boolean
  /**
   * 这一版插件的**内容指纹**（后端算的 sha256，含清单与代码）。
   *
   * 批准绑在指纹上：授权记录里记的指纹跟这一格不一致 ⇒ 视为未批准（`plugin_changed`），
   * 因为"用户当时点头的那一版"已经不是这一版了。取不到（entrypoint 插件没有目录）时
   * 后端给空串，前端判成 `unknown` 并拒绝授权。
   */
  fingerprint?: string
  /**
   * 卡片上那一枚图标的名字（manifest 的 `icon`，没有就取它声明的第一格 slot 的 `icon`）。
   *
   * 多数插件没写，卡片按名字首字母兜底，所以这里是**可缺**的。
   */
  icon?: string
  /**
   * 这一行插件往**工作区页签**里放的那几格（`plugin.yaml` 的
   * `position: workspace/tabs`）。
   *
   * 与 `/api/slots` 那份全屏清单同一个源：那边回答"工作区该有哪几页"，
   * 这边回答"**这个插件**放了哪几页、页签打开看哪个界面（`view`）"。
   * 缺 `view` 的那条后端已经丢掉了，所以收进来的每一条都带 `view`。
   */
  workspace_tabs?: PluginHubWorkspaceTab[]
  /**
   * 这个插件归哪个**插件集**（`plugin.yaml` 的 `collection`），没声明就是没有。
   *
   * 插件集是管理维度：一堆插件平铺在屏上谁也找不着，凑成一个集才有"按功能分区"
   * 可言（订阅聚合、模型接入…）。集不是插件，不参与启停、不占授权位。
   */
  collection?: PluginCollection
  /** 插件声明的工具集（兼容字符串或 manifest 对象）。 */
  toolsets?: PluginManifestListItem[]
  /** 插件声明的工具列表（兼容字符串或 manifest 对象）。 */
  provides_tools?: PluginManifestListItem[]
  /** 插件附带的技能列表（兼容字符串或 manifest 对象）。 */
  skills?: PluginManifestListItem[]
  /** 插件声明的 MCP 服务器列表（兼容字符串或 manifest 对象）。 */
  mcp_servers?: PluginManifestListItem[]
  /** 客席软件插件声明的多路接入腿（ACP / CLI / GUI / MCP 等）。 */
  guest_legs?: Array<Record<string, unknown>>
  /** 插件声明了自包含的 `catalog` 后端命令（宿主通用渲染其返回的卡片列表）。 */
  has_catalog?: boolean
  /** 三轴正交分类：来源信任级。 */
  origin?: PluginOrigin
  /** 三轴正交分类：功能域。 */
  category?: PluginCategory | string
  /** 三轴正交分类：执行形态。 */
  runtime?: PluginRuntime
  /** 可选多标签（用于插件列表与能力发现的多维筛选）。 */
  tags?: string[]
  /** 宿主 manifest 校验告警（空数组表示完全符合规范）。 */
  manifest_warnings?: string[]
  /** 插件声明的上下文注入项（`plugin.json` 的 `context`）。 */
  context?: PluginContextInjection[]
  /** 插件声明的持久化数据目录（`plugin.json` 的 `data_dirs`）。 */
  data_dirs?: string[]
  /** 插件声明的 MCP 后端配置（`stdio` 或 `streamable-http`）。 */
  mcp?: Record<string, unknown> | null
  /** 插件声明的 ACP 客席后端配置。 */
  acp?: Record<string, unknown> | null
  /** 插件声明的私有设置项（在插件详情页通用渲染，不污染宿主设置页）。 */
  settings_schema?: PluginSettingField[]
  /** 插件声明的独立远端仓与发版配置（支持单独改码、发版与更新）。 */
  upstream?: PluginUpstream | null
  /** 兼容旧包名/旧目录名的别名表。 */
  aliases?: string[]
  /** 插件自声明的多语言显示名与简介。 */
  i18n?: Record<string, PluginLocaleStrings>
}

export interface PluginLocaleStrings {
  display_name?: string
  description?: string
}

export interface PluginUpstream {
  repo: string
  branch?: string | null
  release_api?: string | null
  asset_pattern?: string | null
  manifest_path?: string | null
  sha256_url?: string | null
}

export interface PluginSettingOption {
  value: string
  label?: string
}

export interface PluginSettingField {
  key: string
  label?: string
  type: 'string' | 'password' | 'boolean' | 'number' | 'select' | 'list' | 'directory' | string
  default?: unknown
  description?: string
  required?: boolean
  options?: PluginSettingOption[]
}

export interface PluginSettingsResponse {
  ok: boolean
  plugin: string
  schema: PluginSettingField[]
  values: Record<string, unknown>
}

export interface PluginContextInjection {
  id?: string
  file?: string
  path?: string
  position?: string
  priority?: number
  max_chars?: number
  description?: string
  [field: string]: unknown
}

export type PluginOrigin = 'official' | 'community' | 'local-created' | 'system'

export type PluginCategory =
  | 'productivity'
  | 'workspace'
  | 'knowledge'
  | 'comms'
  | 'models'
  | 'agents'
  | 'media'
  | 'sources'
  | 'core'

export type PluginRuntime =
  | 'mcp-stdio'
  | 'mcp-http'
  | 'acp-guest'
  | 'provider'
  | 'host-enhanced'
  | 'skill-only'
  | 'ui-only'

/** 宿主通用的插件目录卡片条目（由插件自包含的 `catalog` 命令返回）。 */
export interface PluginCatalogEntry {
  id: string
  name: string
  package?: string
  providers?: string[]
  description?: string
  summary?: string | { en?: string; zh?: string; [lang: string]: string | undefined }
  icon?: string
  version?: string
  enabled: boolean
}

export interface PluginCatalogResponse {
  ok: boolean
  plugin?: string
  source: string
  stale: boolean
  entries: PluginCatalogEntry[]
}

export interface QuotaRelayCard extends PluginCatalogEntry {
  plugin?: string
}

export function getPluginCatalog(pluginName: string, refresh = false): Promise<PluginCatalogResponse> {
  const encoded = encodeURIComponent(pluginName)

  return window.plobiDesktop.api<PluginCatalogResponse>({
    ...profileScoped(),
    path: refresh ? `/api/plugins/${encoded}/catalog/refresh` : `/api/plugins/${encoded}/catalog`,
    method: refresh ? 'POST' : 'GET'
  })
}

export function getQuotaRelayCards(): Promise<{ cards: QuotaRelayCard[] }> {
  return window.plobiDesktop.api<{ cards: QuotaRelayCard[] }>({
    ...profileScoped(),
    path: '/api/quota-relays'
  })
}

export interface CustomProviderEndpoint {
  id: string
  name: string
  base_url: string
  api_key: string
  protocol: 'openai' | 'anthropic'
  enabled: boolean
  models?: string[]
}

export function getCustomProviders(): Promise<{ providers: CustomProviderEndpoint[] }> {
  return window.plobiDesktop.api<{ providers: CustomProviderEndpoint[] }>({
    ...profileScoped(),
    path: '/api/providers/custom'
  })
}

export function saveCustomProviders(
  providers: CustomProviderEndpoint[]
): Promise<{ ok: boolean; providers: CustomProviderEndpoint[] }> {
  return window.plobiDesktop.api<{ ok: boolean; providers: CustomProviderEndpoint[] }>({
    ...profileScoped(),
    path: '/api/providers/custom',
    method: 'PUT',
    body: { providers }
  })
}

export function togglePluginCatalogEntry(
  pluginName: string,
  entry: Omit<PluginCatalogEntry, 'enabled'>,
  enabled: boolean
): Promise<{ ok: boolean; plugin: string; id: string; enabled: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; plugin: string; id: string; enabled: boolean }>({
    ...profileScoped(),
    path: `/api/plugins/${encodeURIComponent(pluginName)}/catalog/toggle`,
    method: 'POST',
    body: { ...entry, enabled }
  })
}

export function getPluginSettings(pluginName: string): Promise<PluginSettingsResponse> {
  return window.plobiDesktop.api<PluginSettingsResponse>({
    ...profileScoped(),
    path: `/api/plugins/${encodeURIComponent(pluginName)}/settings`
  })
}

export function savePluginSettings(
  pluginName: string,
  values: Record<string, unknown>
): Promise<{ ok: boolean; plugin: string; values: Record<string, unknown> }> {
  return window.plobiDesktop.api<{ ok: boolean; plugin: string; values: Record<string, unknown> }>({
    ...profileScoped(),
    path: `/api/plugins/${encodeURIComponent(pluginName)}/settings`,
    method: 'PUT',
    body: { values }
  })
}

/** `plugin.yaml` 中 skills / toolsets / provides_tools / mcp_servers 的兼容条目类型。 */
export type PluginManifestListItem =
  | string
  | {
      id?: string
      key?: string
      name?: string
      label?: string
      description?: string
      path?: string
      [field: string]: unknown
    }

/** 插件集（分组）的展示信息，由该集里第一个声明它的插件带出来。 */
export interface PluginCollection {
  id: string
  name: string
  description?: string
  order?: number
  i18n?: Record<string, string>
}

/**
 * 插件贡献的一枚工作区页签（`plugin.yaml`：`position: workspace/tabs` 那一条）。
 *
 * `view` 的写法与 `SlotContribution.view` 一致：宿主 view 表里的名字
 * （`notes`／`diary`／`knowledge`…）或插件自带界面的
 * `plugin:<插件目录名>[/<入口>]`。
 */
export interface PluginHubWorkspaceTab {
  /** 页签短名（`slots:` 那一条的 `id`）。 */
  id?: string
  /** 声明里填的 slot 全名（`workspace/tabs/<id>`）。 */
  slot_id?: string
  label?: string
  icon?: string
  /** 打开这枚页签看哪一页（后端已校验过，不会为空）。 */
  view?: string
  /** 同一排里的先后（不给就排在后面）。 */
  order?: number
}

export interface OfficialPluginCatalogRow {
  name: string
  key: string
  display_name: string
  version: string
  description: string
  developer?: string
  kind?: string
  icon?: string
  collection?: PluginCollection
  i18n?: Record<string, PluginLocaleStrings>
  upstream?: PluginUpstream | null
  aliases?: string[]
  installed: boolean
}

export interface PluginHubResponse {
  plugins?: PluginHubRow[]
  official_catalog?: OfficialPluginCatalogRow[]
  orphan_dashboard_plugins?: unknown[]
}

/** 读插件一览（`/api/dashboard/plugins/hub`：agent 插件＋面板插件元数据）。 */
export function getPlobiPluginHub(): Promise<PluginHubResponse> {
  return window.plobiDesktop.api<PluginHubResponse>({
    ...profileScoped(),
    path: '/api/dashboard/plugins/hub'
  })
}

/** 重新扫一遍插件目录（顶上那个刷新）。 */
export function rescanPlobiPlugins(): Promise<{ ok?: boolean; count?: number }> {
  return window.plobiDesktop.api<{ ok?: boolean; count?: number }>({
    ...profileScoped(),
    path: '/api/dashboard/plugins/rescan'
  })
}

export interface PluginUpdateResponse {
  ok: boolean
  name: string
  version: string
  source: string
  updatable: boolean
  updated: boolean
  fingerprint: string
  message: string
}

/** 校验并同步单个插件（支持远端 upstream 状态回报，不修改其他插件）。 */
export function updatePlobiPlugin(name: string): Promise<PluginUpdateResponse> {
  return window.plobiDesktop.api<PluginUpdateResponse>({
    ...profileScoped(),
    path: `/api/dashboard/agent-plugins/${encodeURIComponent(name)}/update`,
    method: 'POST'
  })
}

/** 从 git 仓库或本地包装一个第三方插件（装上即启用，与后端默认一致）。 */
export function installPlobiPlugin(
  identifier: string
): Promise<{ ok?: boolean; name?: string; error?: string }> {
  return window.plobiDesktop.api<{ ok?: boolean; name?: string; error?: string }>({
    ...profileScoped(),
    path: '/api/dashboard/agent-plugins/install',
    method: 'POST',
    body: { identifier, force: false, enable: true }
  })
}

/** 打开／关掉一个插件（`plugins.enabled` 那两套集合落盘）。 */
export function setPlobiPluginEnabled(
  name: string,
  enabled: boolean
): Promise<{ ok?: boolean }> {
  return window.plobiDesktop.api<{ ok?: boolean }>({
    ...profileScoped(),
    path: `/api/dashboard/agent-plugins/${encodeURIComponent(name)}/${enabled ? 'enable' : 'disable'}`,
    method: 'POST'
  })
}

/**
 * 卸掉一个**装进来的**插件（`DELETE /api/dashboard/agent-plugins/<name>`）。
 *
 * 只对 hub 里 `can_remove: true` 的行有意义：后端把「装进来的」判在
 * `source ∈ {user, git}` 且目录落在 `~/.plobi/plugins` 之下——随包预置的
 * （`bundled`）与项目目录里带的（`project`）一律删不动，请求会 400。
 *
 * 前端此前**一次都没调过**这接口（`can_remove` 那格也就成了摆设），于是
 * 「装上来的插件卸不掉」——用户 12-09 点到的正是这条。
 */
export function removePlobiPlugin(name: string): Promise<{ ok?: boolean }> {
  return window.plobiDesktop.api<{ ok?: boolean }>({
    ...profileScoped(),
    path: `/api/dashboard/agent-plugins/${encodeURIComponent(name)}`,
    method: 'DELETE'
  })
}

/**
 * 用户**点头**（或撤销）一项能力 ⇒ 落盘。
 *
 * 这条调用就是「**用户点了一下**」的那一下 ⇒ 运行期追加能力**必须走它**（插件自己
 * 不能触发）。
 */
export function grantPlobiPluginCapability(
  plugin: string,
  capability: string,
  granted: boolean
): Promise<{ plugin: string; capability: string; granted: boolean }> {
  return window.plobiDesktop.api<{ plugin: string; capability: string; granted: boolean }>({
    ...profileScoped(),
    path: '/api/plugin-capabilities/grant',
    method: 'POST',
    body: { plugin, capability, granted }
  })
}

export function savePlobiConfig(config: PlobiConfigRecord): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: '/api/config',
    method: 'PUT',
    body: { config }
  })
}

/** The egress table as an editor can round-trip it (whole-section replace).
 *
 *  Not `/api/config`: that endpoint deep-merges, so a rule or exit deleted in
 *  the UI would survive on disk — the same trap the MCP editor had and fixed
 *  with its own replace route. */
export function getNetworkProxy(): Promise<HostProxyRecord> {
  return window.plobiDesktop.api<HostProxyRecord>({
    ...profileScoped(),
    path: '/api/network/proxy'
  })
}

export function saveNetworkProxy(proxy: {
  mode: HostProxyMode
  url?: string
  no_proxy?: string
  rules?: HostProxyRule[]
}): Promise<{ ok: boolean; proxy: HostProxyRecord }> {
  return window.plobiDesktop.api<{ ok: boolean; proxy: HostProxyRecord }>({
    ...profileScoped(),
    path: '/api/network/proxy',
    method: 'PUT',
    body: { proxy }
  })
}

export function getNetworkEgress(): Promise<NetworkEgressRecord> {
  return window.plobiDesktop.api<NetworkEgressRecord>({
    ...profileScoped(),
    path: '/api/network/egress'
  })
}

/** `engine` is what supervision did with the table just saved (off / restarted / refused). */
export function saveNetworkEgress(
  network: NetworkSection | null
): Promise<{ ok: boolean; engine?: { state: string; detail: string; probe?: string } }> {
  return window.plobiDesktop.api<{ ok: boolean; engine?: { state: string; detail: string; probe?: string } }>({
    ...profileScoped(),
    path: '/api/network/egress',
    method: 'PUT',
    body: { network }
  })
}

/**
 * Read someone's existing mihomo pool into table shape. Read-only, and the answer carries
 * `*_env` **names** only — the values stay in the pool file and `.env`, never in this response.
 */
export function importNetworkPool(path: string): Promise<NetworkPoolImport> {
  return window.plobiDesktop.api<NetworkPoolImport>({
    ...profileScoped(),
    body: { path },
    method: 'POST',
    path: '/api/network/egress/import-pool'
  })
}

/**
 * Pull (or paste, or read out of a local client) a subscription and get table shape back. The answer
 * carries `*_env` **names** only — the credentials were written to the root `.env` by the import
 * itself, so nothing that crosses this IPC, gets logged, or ends up in a screenshot can contain a
 * password.
 *
 * `client` reads the subscription out of a desktop client's own cache: some providers ship a client
 * and no "copy subscription link" button, but the config it fetched is already on this box.
 */
export function importNetworkSubscription(input: { keepGroups?: boolean; refresh?: boolean; save?: boolean; text?: string; url?: string }): Promise<NetworkSubscriptionImport> {
  return window.plobiDesktop.api<NetworkSubscriptionImport>({
    ...profileScoped(),
    body: {
      keep_groups: input.keepGroups ?? false,
      refresh: input.refresh ?? false,
      save: input.save ?? false,
      text: input.text ?? '',
      url: input.url ?? ''
    },
    method: 'POST',
    path: '/api/network/egress/import-subscription'
  })
}

/**
 * Whether a refresh link is already stored. A **boolean** — the link itself is a credential
 * and never comes back out of the backend (it lives in the root `.env`).
 */
export function getNetworkSubscription(): Promise<{ saved: boolean; env?: string }> {
  return window.plobiDesktop.api<{ saved: boolean; env?: string }>({
    ...profileScoped(),
    path: '/api/network/egress/subscription'
  })
}

export interface NetworkPacResult {
  ok: boolean
  path?: string
  pac_path?: string
  bytes?: number
  campus_domains?: string[]
  error?: string
}

/** Generate a `proxy.pac` file via `plugins/egress-driver` for external desktop apps. */
export function generateNetworkPac(input?: {
  proxyUrl?: string
  campusDomains?: string[]
  rules?: Array<{ match: string; via: string }>
  outputPath?: string
}): Promise<NetworkPacResult> {
  return window.plobiDesktop.api<NetworkPacResult>({
    ...profileScoped(),
    body: {
      ...(input?.proxyUrl ? { proxy_url: input.proxyUrl } : {}),
      ...(input?.campusDomains ? { campus_domains: input.campusDomains } : {}),
      ...(input?.rules ? { rules: input.rules } : {}),
      ...(input?.outputPath ? { output_path: input.outputPath } : {})
    },
    method: 'POST',
    path: '/api/network/egress/pac'
  })
}

/** What routing is doing right now — the same reading `plobi network status` prints. */
export function getNetworkStatus(): Promise<NetworkStatus> {
  return window.plobiDesktop.api<NetworkStatus>({
    ...profileScoped(),
    path: '/api/network/status'
  })
}

/** Hand this machine's system proxy to Plobi (or hand it back), and apply it now.
 *
 *  Not part of Save: the switch is a machine-level action with its own refusal
 *  reasons (no table, exit not carrying traffic, unreadable current settings), and
 *  those words have to reach the pane instead of only the log. */
export function setNetworkSystemProxy(
  enabled: boolean
): Promise<{ ok: boolean; enabled: boolean; proxy?: { state: string; detail: string; lines?: string[] } }> {
  return window.plobiDesktop.api<{
    ok: boolean
    enabled: boolean
    proxy?: { state: string; detail: string; lines?: string[] }
  }>({
    ...profileScoped(),
    path: '/api/network/system-proxy',
    method: 'POST',
    body: { enabled }
  })
}

export function getMemoryProviderConfig(provider: string): Promise<MemoryProviderConfig> {
  return window.plobiDesktop.api<MemoryProviderConfig>({
    path: `/api/memory/providers/${encodeURIComponent(provider)}/config`
  })
}

export function saveMemoryProviderConfig(provider: string, values: Record<string, string>): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    path: `/api/memory/providers/${encodeURIComponent(provider)}/config`,
    method: 'PUT',
    body: { values }
  })
}

export function getEnvVars(): Promise<Record<string, EnvVarInfo>> {
  return window.plobiDesktop.api<Record<string, EnvVarInfo>>({
    ...profileScoped(),
    path: '/api/env'
  })
}

export function setEnvVar(key: string, value: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: '/api/env',
    method: 'PUT',
    body: { key, value }
  })
}

/**
 * Live check for a provider credential. A named alias of probeEnvVar so the
 * provider wizard keeps its own vocabulary while both settings surfaces share
 * one request shape — and the model list a custom endpoint serves survives.
 */
export async function validateProviderCredential(
  key: string,
  value: string,
  apiKey?: string
): Promise<{ ok: boolean; reachable: boolean; message: string; models?: string[] }> {
  // One implementation: the shared probe, then the wizard's own reading of it.
  const probe = await probeEnvVar(key, value, apiKey)

  return {
    ok: probe.ok,
    reachable: probe.reachable,
    message: probe.message,
    models: probe.models ?? undefined
  }
}

export function deleteEnvVar(key: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: '/api/env',
    method: 'DELETE',
    body: { key }
  })
}

export function revealEnvVar(key: string): Promise<{ key: string; value: string }> {
  return window.plobiDesktop.api<{ key: string; value: string }>({
    ...profileScoped(),
    path: '/api/env/reveal',
    method: 'POST',
    body: { key }
  })
}

/**
 * Live check for any credential the settings pages can test — a provider key, a
 * translation engine, a self-hosted endpoint. The backend keeps one probe
 * registry (plobi_cli/env_probe.py), so this is the only call both pages make.
 *
 * Pass `value` to test a draft the user has typed but not saved; omit it to test
 * whatever is already stored. `apiKey` is only read by probes that need a second
 * secret to reach the service (a custom OPENAI_BASE_URL behind auth).
 *
 * Three states: `ok` accepted, `ok:false` + `reachable:true` means the
 * credential is wrong, `reachable:false` means the probe could not run at all
 * (offline, nothing listening).
 */
export function probeEnvVar(key: string, value?: string, apiKey?: string): Promise<EnvProbeResponse> {
  return window.plobiDesktop.api<EnvProbeResponse>({
    ...profileScoped(),
    path: '/api/env/probe',
    method: 'POST',
    body: { key, value: value ?? '', api_key: apiKey ?? '' }
  })
}

export function listOAuthProviders(): Promise<OAuthProvidersResponse> {
  return window.plobiDesktop.api<OAuthProvidersResponse>({
    ...profileScoped(),
    path: '/api/providers/oauth'
  })
}

export function disconnectOAuthProvider(providerId: string): Promise<{ ok: boolean; provider: string }> {
  return window.plobiDesktop.api<{ ok: boolean; provider: string }>({
    ...profileScoped(),
    path: `/api/providers/oauth/${encodeURIComponent(providerId)}`,
    method: 'DELETE'
  })
}

export function startOAuthLogin(providerId: string): Promise<OAuthStartResponse> {
  return window.plobiDesktop.api<OAuthStartResponse>({
    ...profileScoped(),
    path: `/api/providers/oauth/${encodeURIComponent(providerId)}/start`,
    method: 'POST',
    body: {}
  })
}

export function submitOAuthCode(providerId: string, sessionId: string, code: string): Promise<OAuthSubmitResponse> {
  return window.plobiDesktop.api<OAuthSubmitResponse>({
    ...profileScoped(),
    path: `/api/providers/oauth/${encodeURIComponent(providerId)}/submit`,
    method: 'POST',
    body: { session_id: sessionId, code }
  })
}

export function pollOAuthSession(providerId: string, sessionId: string): Promise<OAuthPollResponse> {
  return window.plobiDesktop.api<OAuthPollResponse>({
    ...profileScoped(),
    path: `/api/providers/oauth/${encodeURIComponent(providerId)}/poll/${encodeURIComponent(sessionId)}`
  })
}

export function cancelOAuthSession(sessionId: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: `/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}`,
    method: 'DELETE'
  })
}

// Memory-provider OAuth connect (provider-keyed; 404s for providers without an
// OAuth flow). Profile-scoped: the grant lands in the active profile's config.
export function startMemoryProviderOAuth(provider: string): Promise<MemoryProviderOAuthStatus> {
  return window.plobiDesktop.api<MemoryProviderOAuthStatus>({
    ...profileScoped(),
    path: `/api/memory/providers/${encodeURIComponent(provider)}/oauth/start`,
    method: 'POST'
  })
}

export function getMemoryProviderOAuthStatus(provider: string): Promise<MemoryProviderOAuthStatus> {
  return window.plobiDesktop.api<MemoryProviderOAuthStatus>({
    ...profileScoped(),
    path: `/api/memory/providers/${encodeURIComponent(provider)}/oauth/status`
  })
}

export function getSkills(): Promise<SkillInfo[]> {
  return window.plobiDesktop.api<SkillInfo[]>({
    ...profileScoped(),
    path: '/api/skills'
  })
}

export function getStarmapGraph(): Promise<StarmapGraph> {
  return window.plobiDesktop.api<StarmapGraph>({
    ...profileScoped(),
    // Backend REST contract — stays /api/learning even though the UI feature is
    // now "star map". Renaming this would break against an un-upgraded backend.
    path: '/api/learning/graph'
  })
}

export interface LearningNodeDetail {
  content: string
  kind: 'memory' | 'skill'
  label: string
  ok: boolean
}

export function getLearningNode(id: string): Promise<LearningNodeDetail> {
  return window.plobiDesktop.api<LearningNodeDetail>({
    ...profileScoped(),
    path: `/api/learning/node?id=${encodeURIComponent(id)}`
  })
}

export function deleteLearningNode(id: string): Promise<{ message: string; ok: boolean }> {
  return window.plobiDesktop.api<{ message: string; ok: boolean }>({
    ...profileScoped(),
    path: '/api/learning/node',
    method: 'DELETE',
    body: { id }
  })
}

export function editLearningNode(id: string, content: string): Promise<{ message: string; ok: boolean }> {
  return window.plobiDesktop.api<{ message: string; ok: boolean }>({
    ...profileScoped(),
    path: '/api/learning/node',
    method: 'PUT',
    body: { content, id }
  })
}

export function toggleSkill(name: string, enabled: boolean): Promise<{ ok: boolean; name: string; enabled: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; enabled: boolean }>({
    ...profileScoped(),
    path: '/api/skills/toggle',
    method: 'PUT',
    body: { name, enabled }
  })
}

export interface McpTestResult {
  ok: boolean
  error?: string
  tools: { name: string; description: string }[]
  /** Capability counts (absent on older backends / failed probes). */
  prompts?: number
  resources?: number
}

/** Connect to the server, list its tools, disconnect. Slow (spawns/handshakes
 *  for real) — well past the 15s default fetch timeout. */
export function testMcpServer(name: string): Promise<McpTestResult> {
  return window.plobiDesktop.api<McpTestResult>({
    ...profileScoped(),
    path: `/api/mcp/servers/${encodeURIComponent(name)}/test`,
    method: 'POST',
    timeoutMs: 60_000
  })
}

/** Replace the whole `mcp_servers` map (the mcp.json editor's save). Unlike
 *  `savePlobiConfig`, this REPLACES rather than deep-merges, so deletes,
 *  re-enables (dropping `enabled: false`), and removed nested fields persist. */
export function saveMcpServers(servers: Record<string, Record<string, unknown>>): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: '/api/mcp/servers',
    method: 'PUT',
    body: { servers }
  })
}

/** Run the OAuth flow for an HTTP server — opens the system browser and blocks
 *  until the user finishes (or gives up), hence the very generous timeout. */
export function authMcpServer(name: string): Promise<McpTestResult> {
  return window.plobiDesktop.api<McpTestResult>({
    ...profileScoped(),
    path: `/api/mcp/servers/${encodeURIComponent(name)}/auth`,
    method: 'POST',
    timeoutMs: 300_000
  })
}

export function getToolsets(): Promise<ToolsetInfo[]> {
  return window.plobiDesktop.api<ToolsetInfo[]>({
    ...profileScoped(),
    path: '/api/tools/toolsets'
  })
}

export interface ToolsetCatalogEntry {
  name: string
  description: string
  plugin: string
  plugin_version: string
  tools: string[]
  installed: boolean
  download_url?: string
  sha256?: string
}

export interface ToolsetCatalogResponse {
  toolsets: ToolsetCatalogEntry[]
  source: string
}

export function getToolsetsCatalog(): Promise<ToolsetCatalogResponse> {
  return window.plobiDesktop.api<ToolsetCatalogResponse>({
    ...profileScoped(),
    path: '/api/tools/toolsets/catalog'
  })
}

export function installToolsetFromCatalog(payload: {
  name?: string
  plugin?: string
}): Promise<{ ok: boolean; error?: string }> {
  return window.plobiDesktop.api<{ ok: boolean; error?: string }>({
    ...profileScoped(),
    body: payload,
    method: 'POST',
    path: '/api/tools/toolsets/install'
  })
}

export function toggleToolset(
  name: string,
  enabled: boolean
): Promise<{ ok: boolean; name: string; enabled: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; enabled: boolean }>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}`,
    method: 'PUT',
    body: { enabled }
  })
}

// --- Agent 作用域变体（全局真源 + per-agent 开关，2026-10-19 用户裁定）------
// 显式带 profile 家名，不 ride $scopeAgent 的 ambient scope——
// Agent 界面里的面板必须读写「这个 Agent」的名册行，与当前网关在哪个
// profile 无关。后端按 profile→名册行分叉：行在场 = 读写行黑名单。

/** 一个 Agent 的生效技能表：全局名单 − 它名册行的黑名单。
 *
 *  10-31：作用域键是**名册 id**（``agent``），不再是 profile 家名——profile
 *  是裁 42 / ADR-0013 要拆掉的概念，产品面上不该再出现。 */
export function getSkillsForAgent(agent: string): Promise<SkillInfo[]> {
  return window.plobiDesktop.api<SkillInfo[]>({
    path: `/api/skills?agent=${encodeURIComponent(agent)}`
  })
}

export function toggleSkillForAgent(
  agent: string,
  name: string,
  enabled: boolean
): Promise<{ ok: boolean; name: string; enabled: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; enabled: boolean }>({
    path: '/api/skills/toggle',
    method: 'PUT',
    body: { name, enabled, agent }
  })
}

export function getToolsetsForAgent(agent: string): Promise<ToolsetInfo[]> {
  return window.plobiDesktop.api<ToolsetInfo[]>({
    path: `/api/tools/toolsets?agent=${encodeURIComponent(agent)}`
  })
}

/** 全局 mcp_servers 名单（唯一真源）。显式**不带** profile override——ambient
 *  scope 会跟着 $scopeAgent 走，进首席时可能指到 Agent 家（空壳），
 *  全局名单必须恒读顶层 config。`enabled: false` 是全局运行时闸（同 CLI）。 */
export function getGlobalMcpServers(): Promise<Record<string, Record<string, unknown>>> {
  return window.plobiDesktop
    .api<{ mcp_servers?: Record<string, Record<string, unknown>> }>({ path: '/api/config' })
    .then(record => (record.mcp_servers && typeof record.mcp_servers === 'object' ? record.mcp_servers : {}))
}

export function toggleToolsetForAgent(
  agent: string,
  name: string,
  enabled: boolean
): Promise<{ ok: boolean; name: string; enabled: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; enabled: boolean }>({
    path: `/api/tools/toolsets/${encodeURIComponent(name)}`,
    method: 'PUT',
    body: { enabled, agent }
  })
}

export function getToolsetConfig(name: string): Promise<ToolsetConfig> {
  return window.plobiDesktop.api<ToolsetConfig>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}/config`
  })
}

export function getToolsetModels(name: string, provider?: string): Promise<ToolsetModelsResponse> {
  const suffix = provider ? `?provider=${encodeURIComponent(provider)}` : ''

  return window.plobiDesktop.api<ToolsetModelsResponse>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}/models${suffix}`
  })
}

export function selectToolsetModel(
  name: string,
  model: string,
  provider?: string
): Promise<{ ok: boolean; name: string; model: string }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; model: string }>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}/model`,
    method: 'PUT',
    body: { model, provider }
  })
}

export function selectToolsetProvider(
  name: string,
  provider: string
): Promise<{ ok: boolean; name: string; provider: string }> {
  return window.plobiDesktop.api<{ ok: boolean; name: string; provider: string }>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}/provider`,
    method: 'PUT',
    body: { provider }
  })
}

export function runToolsetPostSetup(name: string, key: string): Promise<ActionResponse & { key: string }> {
  return window.plobiDesktop.api<ActionResponse & { key: string }>({
    ...profileScoped(),
    path: `/api/tools/toolsets/${encodeURIComponent(name)}/post-setup`,
    method: 'POST',
    body: { key }
  })
}

export function getComputerUseStatus(): Promise<ComputerUseStatus> {
  return window.plobiDesktop.api<ComputerUseStatus>({
    ...profileScoped(),
    path: '/api/tools/computer-use/status'
  })
}

export function grantComputerUsePermissions(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/tools/computer-use/permissions/grant',
    method: 'POST'
  })
}

export function getMessagingPlatforms(): Promise<MessagingPlatformsResponse> {
  return window.plobiDesktop.api<MessagingPlatformsResponse>({
    path: '/api/messaging/platforms'
  })
}

export function updateMessagingPlatform(
  platformId: string,
  body: MessagingPlatformUpdate
): Promise<{ ok: boolean; platform: string }> {
  return window.plobiDesktop.api<{ ok: boolean; platform: string }>({
    path: `/api/messaging/platforms/${encodeURIComponent(platformId)}`,
    method: 'PUT',
    body
  })
}

export function testMessagingPlatform(platformId: string): Promise<MessagingPlatformTestResponse> {
  return window.plobiDesktop.api<MessagingPlatformTestResponse>({
    path: `/api/messaging/platforms/${encodeURIComponent(platformId)}/test`,
    method: 'POST'
  })
}

// --- Agenda (AI-secretary M1) ----------------------------------------------
// Core routes, not a dashboard plugin: the board is a daily surface and must
// not depend on `plugins.enabled` (docs/adr/0008-*.md).

export function getAgenda(from?: string, to?: string): Promise<AgendaEvent[]> {
  const query = new URLSearchParams()

  if (from) {
    query.set('from', from)
  }

  if (to) {
    query.set('to', to)
  }

  const suffix = query.size > 0 ? `?${query.toString()}` : ''

  return window.plobiDesktop.api<AgendaEvent[]>({ path: `/api/agenda${suffix}` })
}

export function getPendingAgenda(): Promise<AgendaEvent[]> {
  return window.plobiDesktop.api<AgendaEvent[]>({ path: '/api/agenda/pending' })
}

export function createAgendaEvent(body: AgendaEventCreate): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({ path: '/api/agenda', method: 'POST', body })
}

export function updateAgendaEvent(eventId: string, body: AgendaEventPatch): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({
    path: `/api/agenda/${encodeURIComponent(eventId)}`,
    method: 'PATCH',
    body
  })
}

export function deleteAgendaEvent(eventId: string): Promise<{ id: string; ok: boolean }> {
  return window.plobiDesktop.api<{ id: string; ok: boolean }>({
    path: `/api/agenda/${encodeURIComponent(eventId)}`,
    method: 'DELETE'
  })
}

export function addAgendaAttachment(eventId: string, path: string): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({
    body: { path },
    method: 'POST',
    path: `/api/agenda/${encodeURIComponent(eventId)}/attachments`
  })
}

export function removeAgendaAttachment(eventId: string, attachmentId: string): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({
    method: 'DELETE',
    path: `/api/agenda/${encodeURIComponent(eventId)}/attachments/${encodeURIComponent(attachmentId)}`
  })
}

export function confirmAgendaEvent(eventId: string): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({
    path: `/api/agenda/${encodeURIComponent(eventId)}/confirm`,
    method: 'POST'
  })
}

// Dismissing a proposed (brand-new) event deletes it, so the backend answers
// with `{deleted: true}` instead of a row.
export function dismissAgendaEvent(eventId: string): Promise<AgendaEvent | { deleted: true; id: string; ok: boolean }> {
  return window.plobiDesktop.api<AgendaEvent | { deleted: true; id: string; ok: boolean }>({
    path: `/api/agenda/${encodeURIComponent(eventId)}/dismiss`,
    method: 'POST'
  })
}

// WP-PLAN-COMPLETION-ACK 判据③：承认这条做完了（`completed: false` = 撤销承认，
// 不是删除）。返回整行，界面上那一格以服务端的答案为准，不做乐观猜测。
export function setAgendaEventCompleted(eventId: string, completed = true): Promise<AgendaEvent> {
  return window.plobiDesktop.api<AgendaEvent>({
    path: `/api/agenda/${encodeURIComponent(eventId)}/complete`,
    method: 'POST',
    body: { completed }
  })
}

export function getCronJobs(): Promise<CronJob[]> {
  return window.plobiDesktop.api<CronJob[]>({
    path: '/api/cron/jobs',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export function getCronJob(jobId: string): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}`
  })
}

export async function getCronJobRuns(jobId: string, limit = 20): Promise<SessionInfo[]> {
  const { runs } = await window.plobiDesktop.api<{ runs: SessionInfo[] }>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/runs?limit=${limit}`
  })

  return runs ?? []
}

/**
 * What a job's last runs actually said — the read half of `cron/output/*.md`.
 *
 * Separate from `getCronJobRuns` on purpose: that one lists run *sessions*, and a
 * `no_agent` (script) job creates none, so for that shape this is the only content
 * there is.  Newest first; bodies are truncated and redacted server-side.
 */
export async function getCronJobOutput(
  jobId: string,
  limit = 1
): Promise<Array<{ status?: string; body?: string; name?: string; truncated?: boolean; chars_total?: number }>> {
  const entries = await window.plobiDesktop.api<
  Array<{ status?: string; body?: string; name?: string; truncated?: boolean; chars_total?: number }>
  >({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/output?limit=${limit}`
  })

  return Array.isArray(entries) ? entries : []
}

export function getCronScripts(
  name?: string
): Promise<{ scripts: string[]; name?: string; content?: string }> {
  const qs = name ? `?name=${encodeURIComponent(name)}` : ''

  return window.plobiDesktop.api<{ scripts: string[]; name?: string; content?: string }>({
    path: `/api/cron/scripts${qs}`
  })
}

export function createCronJob(body: CronJobCreatePayload): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: '/api/cron/jobs',
    method: 'POST',
    body
  })
}

export function updateCronJob(jobId: string, updates: CronJobUpdates): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}`,
    method: 'PUT',
    body: { updates }
  })
}

export function pauseCronJob(jobId: string): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/pause`,
    method: 'POST'
  })
}

export function resumeCronJob(jobId: string): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/resume`,
    method: 'POST'
  })
}

export function triggerCronJob(jobId: string): Promise<CronJob> {
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/trigger`,
    method: 'POST'
  })
}

export function stopCronJob(jobId: string): Promise<CronJob> {
  // 停的是"正在跑的那一趟"，不是任务本身：后端写一个标记文件，运行路径在
  // 起跑前 / 交付前 / 脚本运行中读到它就收；任务与下一次计划都不动。
  return window.plobiDesktop.api<CronJob>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}/cancel`,
    method: 'POST'
  })
}

export function deleteCronJob(jobId: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    path: `/api/cron/jobs/${encodeURIComponent(jobId)}`,
    method: 'DELETE'
  })
}

export function getProfiles(): Promise<ProfilesResponse> {
  return window.plobiDesktop.api<ProfilesResponse>({
    // 2026-11-06：产品面身份键是名册 name，列表端点搬到 /api/agents/roster。
    path: '/api/agents/roster',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export function getProfileSoul(name: string): Promise<ProfileSoul> {
  return window.plobiDesktop.api<ProfileSoul>({
    // 2b-1：soul 走 /api/agents/{name}，路径参数是名册 name（不再是 slug）。
    path: `/api/agents/${encodeURIComponent(name)}/soul`
  })
}

export function updateProfileSoul(name: string, content: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    // 2b-1：同上，soul 写入也走 /api/agents/{name}。
    path: `/api/agents/${encodeURIComponent(name)}/soul`,
    method: 'PUT',
    body: { content }
  })
}

export function getUsageAnalytics(days = 30): Promise<AnalyticsResponse> {
  return window.plobiDesktop.api<AnalyticsResponse>({
    ...profileScoped(),
    path: `/api/analytics/usage?days=${Math.max(1, Math.floor(days))}`
  })
}

export function getGlobalModelOptions(opts?: {
  refresh?: boolean
  includeUnconfigured?: boolean
  explicitOnly?: boolean
}): Promise<ModelOptionsResponse> {
  const params = new URLSearchParams()

  if (opts?.refresh) {
    params.set('refresh', '1')
  }

  if (opts?.includeUnconfigured) {
    params.set('include_unconfigured', '1')
  }

  if (opts?.explicitOnly !== false) {
    params.set('explicit_only', '1')
  }

  return window.plobiDesktop.api<ModelOptionsResponse>({
    ...profileScoped(),
    path: params.size > 0 ? `/api/model/options?${params.toString()}` : '/api/model/options',
    timeoutMs: STARTUP_REQUEST_TIMEOUT_MS
  })
}

export interface RecommendedDefaultModel {
  provider: string
  model: string
  /** True/false for Nous (free vs paid tier); null for other providers. */
  free_tier: boolean | null
}

// Recommended default model for a freshly-authenticated provider. Mirrors the
// curation `plobi model` does — for Nous it honors the free/paid tier so a
// free user gets a free model instead of a paid default.
export function getRecommendedDefaultModel(provider: string): Promise<RecommendedDefaultModel> {
  return window.plobiDesktop.api<RecommendedDefaultModel>({
    ...profileScoped(),
    path: `/api/model/recommended-default?provider=${encodeURIComponent(provider)}`
  })
}

export function setGlobalModel(
  provider: string,
  model: string
): Promise<{ ok: boolean; provider: string; model: string }> {
  return window.plobiDesktop.api<{ ok: boolean; provider: string; model: string }>({
    ...profileScoped(),
    path: '/api/model/set',
    method: 'POST',
    body: {
      scope: 'main',
      provider,
      model
    }
  })
}

export function getAuxiliaryModels(): Promise<AuxiliaryModelsResponse> {
  return window.plobiDesktop.api<AuxiliaryModelsResponse>({
    ...profileScoped(),
    path: '/api/model/auxiliary'
  })
}

export function getMoaModels(): Promise<MoaConfigResponse> {
  return window.plobiDesktop.api<MoaConfigResponse>({
    ...profileScoped(),
    path: '/api/model/moa'
  })
}

export function saveMoaModels(body: MoaConfigResponse): Promise<MoaConfigResponse & { ok: boolean }> {
  return window.plobiDesktop.api<MoaConfigResponse & { ok: boolean }>({
    ...profileScoped(),
    path: '/api/model/moa',
    method: 'PUT',
    body
  })
}

export function setModelAssignment(body: ModelAssignmentRequest): Promise<ModelAssignmentResponse> {
  return window.plobiDesktop.api<ModelAssignmentResponse>({
    ...profileScoped(),
    path: '/api/model/set',
    method: 'POST',
    body
  })
}

export interface OnboardingProfileRequest {
  /** 用户主要拿 Plobi 做什么。 */
  purpose?: string
  /** 用户的工作领域。 */
  domain?: string
  /** 用户希望被称呼为什么（落 USER.md）。 */
  user_title?: string
  /** 给指挥取的名字（落 SOUL.md）。 */
  agent_name?: string
  /** 它的性格／说话的样子（落 SOUL.md）。 */
  agent_personality?: string
}

export interface OnboardingProfileResponse {
  ok: boolean
  user_entries_added: string[]
  soul_updated: boolean
  user_path: string
  soul_path: string
}

/**
 * 引导末步的答案 ⇒ **两份文件**（关于用户的落 `USER.md`，关于 Agent 自己的落顶层
 * `SOUL.md`）—— 主人 11-18 13:5x 定的落点。
 */
export function setOnboardingProfile(body: OnboardingProfileRequest): Promise<OnboardingProfileResponse> {
  return window.plobiDesktop.api<OnboardingProfileResponse>({
    ...profileScoped(),
    path: '/api/onboarding/profile',
    method: 'POST',
    body
  })
}

export function restartGateway(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/gateway/restart',
    method: 'POST'
  })
}

export function updatePlobi(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/plobi/update',
    method: 'POST'
  })
}

/** Query the connected backend's own update state. In remote mode this is the
 *  authoritative source for the backend's behind-count + "what's changed",
 *  distinct from the Electron client clone's git state. */
export function checkPlobiUpdate(force = false): Promise<BackendUpdateCheckResponse> {
  return window.plobiDesktop.api<BackendUpdateCheckResponse>({
    ...profileScoped(),
    path: `/api/plobi/update/check${force ? '?force=true' : ''}`
  })
}

export function getActionStatus(name: string, lines = 200): Promise<ActionStatusResponse> {
  return window.plobiDesktop.api<ActionStatusResponse>({
    ...profileScoped(),
    path: `/api/actions/${encodeURIComponent(name)}/status?lines=${Math.max(1, lines)}`
  })
}

export function transcribeAudio(dataUrl: string, mimeType?: string): Promise<AudioTranscriptionResponse> {
  return window.plobiDesktop.api<AudioTranscriptionResponse>({
    path: '/api/audio/transcribe',
    method: 'POST',
    body: {
      data_url: dataUrl,
      mime_type: mimeType
    }
  })
}

export function speakText(text: string): Promise<AudioSpeakResponse> {
  return window.plobiDesktop.api<AudioSpeakResponse>({
    path: '/api/audio/speak',
    method: 'POST',
    body: { text }
  })
}

export function getElevenLabsVoices(): Promise<ElevenLabsVoicesResponse> {
  return window.plobiDesktop.api<ElevenLabsVoicesResponse>({
    path: '/api/audio/elevenlabs/voices'
  })
}

// ---------------------------------------------------------------------------
// Skills hub — search / preview / scan / install (parity with `plobi skills`
// and the dashboard's Browse-hub tab). Installs spawn background actions whose
// logs are tailed via getActionStatus().
// ---------------------------------------------------------------------------

const HUB_REQUEST_TIMEOUT_MS = 45_000

export function getSkillHubSources(): Promise<SkillHubSourcesResponse> {
  return window.plobiDesktop.api<SkillHubSourcesResponse>({
    ...profileScoped(),
    path: '/api/skills/hub/sources',
    timeoutMs: HUB_REQUEST_TIMEOUT_MS
  })
}

export function searchSkillsHub(query: string, source = 'all', limit = 20): Promise<SkillHubSearchResponse> {
  const params = new URLSearchParams({ q: query, source, limit: String(limit) })

  return window.plobiDesktop.api<SkillHubSearchResponse>({
    ...profileScoped(),
    path: `/api/skills/hub/search?${params.toString()}`,
    timeoutMs: HUB_REQUEST_TIMEOUT_MS
  })
}

export function previewSkillHub(identifier: string): Promise<SkillHubPreview> {
  return window.plobiDesktop.api<SkillHubPreview>({
    ...profileScoped(),
    path: `/api/skills/hub/preview?identifier=${encodeURIComponent(identifier)}`,
    timeoutMs: HUB_REQUEST_TIMEOUT_MS
  })
}

export function scanSkillHub(identifier: string): Promise<SkillHubScanResult> {
  return window.plobiDesktop.api<SkillHubScanResult>({
    ...profileScoped(),
    path: `/api/skills/hub/scan?identifier=${encodeURIComponent(identifier)}`,
    timeoutMs: HUB_REQUEST_TIMEOUT_MS
  })
}

export function installSkillFromHub(identifier: string): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/skills/hub/install',
    method: 'POST',
    body: { identifier }
  })
}

export function uninstallSkillFromHub(name: string): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/skills/hub/uninstall',
    method: 'POST',
    body: { name }
  })
}

export function updateSkillsFromHub(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/skills/hub/update',
    method: 'POST',
    body: {}
  })
}

// ---------------------------------------------------------------------------
// MCP servers — structured list / test / enable toggle / catalog (parity with
// `plobi mcp` and the dashboard MCP page). Raw JSON editing stays in
// config.yaml via savePlobiConfig.
// ---------------------------------------------------------------------------

export function listMcpServers(): Promise<{ servers: McpServerSummary[] }> {
  return window.plobiDesktop.api<{ servers: McpServerSummary[] }>({
    ...profileScoped(),
    path: '/api/mcp/servers'
  })
}

export function setMcpServerEnabled(name: string, enabled: boolean): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    ...profileScoped(),
    path: `/api/mcp/servers/${encodeURIComponent(name)}/enabled`,
    method: 'PUT',
    body: { enabled }
  })
}

export function getMcpCatalog(): Promise<McpCatalogResponse> {
  return window.plobiDesktop.api<McpCatalogResponse>({
    ...profileScoped(),
    path: '/api/mcp/catalog'
  })
}

export function installMcpCatalogEntry(
  name: string,
  env: Record<string, string> = {}
): Promise<{ ok: boolean; name?: string; pid?: number; action?: string; background?: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; name?: string; pid?: number; action?: string; background?: boolean }>({
    ...profileScoped(),
    path: '/api/mcp/catalog/install',
    method: 'POST',
    body: { name, env, enable: true },
    timeoutMs: 60_000
  })
}

// ---------------------------------------------------------------------------
// Memory data + curator (parity with `plobi memory` / `plobi curator`).
// ---------------------------------------------------------------------------

export function getMemoryStatus(): Promise<MemoryStatusResponse> {
  return window.plobiDesktop.api<MemoryStatusResponse>({
    ...profileScoped(),
    path: '/api/memory'
  })
}

export function resetMemory(target: 'all' | 'memory' | 'user'): Promise<{ ok: boolean; deleted: string[] }> {
  return window.plobiDesktop.api<{ ok: boolean; deleted: string[] }>({
    ...profileScoped(),
    path: '/api/memory/reset',
    method: 'POST',
    body: { target }
  })
}

export function getCuratorStatus(): Promise<CuratorStatusResponse> {
  return window.plobiDesktop.api<CuratorStatusResponse>({
    ...profileScoped(),
    path: '/api/curator'
  })
}

export function setCuratorPaused(paused: boolean): Promise<{ ok: boolean; paused: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean; paused: boolean }>({
    ...profileScoped(),
    path: '/api/curator/paused',
    method: 'PUT',
    body: { paused }
  })
}

export function runCurator(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({
    ...profileScoped(),
    path: '/api/curator/run',
    method: 'POST',
    body: {}
  })
}

// ---------------------------------------------------------------------------
// Maintenance operations (parity with `plobi doctor` / `plobi security
// audit` / `plobi backup` / `plobi debug share` and the dashboard System
// page). All except debug share are spawn-based background actions tailed via
// getActionStatus().
// ---------------------------------------------------------------------------

export function runDoctor(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({ path: '/api/ops/doctor', method: 'POST', body: {} })
}

export function runSecurityAudit(): Promise<ActionResponse> {
  return window.plobiDesktop.api<ActionResponse>({ path: '/api/ops/security-audit', method: 'POST', body: {} })
}

export function runBackup(): Promise<ActionResponse & { archive?: string }> {
  return window.plobiDesktop.api<ActionResponse & { archive?: string }>({
    path: '/api/ops/backup',
    method: 'POST',
    body: {}
  })
}

export function runDebugShare(): Promise<DebugShareResponse> {
  return window.plobiDesktop.api<DebugShareResponse>({
    path: '/api/ops/debug-share',
    method: 'POST',
    body: {},
    // Synchronous upload of report + logs to the paste service.
    timeoutMs: 120_000
  })
}

// ---------------------------------------------------------------------------
// Handset / companion device pairing (`/api/pairing/*`).
// ---------------------------------------------------------------------------

export interface PairedHandsetDevice {
  deviceId: string
  name: string
  pairedAt: number
  lastSeenAt: number
}

export interface HandsetDevicesPayload {
  devices: PairedHandsetDevice[]
  codeExpiresAt: number
  pairingLockedUntil: number
}

export interface HandsetPairCodeResponse {
  code: string
  expiresAt: number
  ttlSeconds: number
}

export function listPairedHandsetDevices(): Promise<HandsetDevicesPayload> {
  return window.plobiDesktop.api<HandsetDevicesPayload>({
    path: '/api/pairing/devices'
  })
}

export function startHandsetDevicePairing(): Promise<HandsetPairCodeResponse> {
  return window.plobiDesktop.api<HandsetPairCodeResponse>({
    path: '/api/pairing/device/start',
    method: 'POST',
    body: {}
  })
}

export function revokeHandsetDevice(deviceId: string): Promise<{ ok: boolean }> {
  return window.plobiDesktop.api<{ ok: boolean }>({
    path: '/api/pairing/device/revoke',
    method: 'POST',
    body: { deviceId }
  })
}
