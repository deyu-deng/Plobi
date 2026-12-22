export interface ConfigFieldSchema {
  category?: string
  description?: string
  /**
   * The field's own name — the backend's wording for it.
   *
   * The screen's own copy (`t.settings.fieldLabels` / `FIELD_LABELS`) wins when it
   * knows the key; this is the fallback for fields **the screen doesn't know** —
   * e.g. the ones a plugin declares for its own settings section (裁定 239,
   * 用户 11-25 23:3x) ⇒ 那一段里插件自己的字段也有一句人话，不是一串键名。
   */
  label?: string
  option_labels?: Record<string, string>
  options?: unknown[]
  /**
   * Where `options` came from. `registry` means the backend computed the
   * list from its provider registries (built-ins, plugins, command providers
   * the user declared) — those are authoritative. Anything else means the
   * list is the schema's own static one, which drifts, so the screen falls
   * back to its local table for that key.
   */
  options_source?: string
  type?: 'boolean' | 'list' | 'number' | 'select' | 'string' | 'text'
}

export interface ConfigSchemaResponse {
  category_order?: string[]
  fields: Record<string, ConfigFieldSchema>
}

/** What a plugin puts into a UI slot (裁定 239 — the shallow, declarative step). */
export interface SlotContribution {
  /** 填哪个 slot（声明里的 id）。 */
  slotId: string
  /** 屏上/路由那一侧用的短名。 */
  id: string
  icon?: string
  label?: string
  route?: string
  /**
   * 这一格显示应用的哪一页。
   *
   * 两种写法：宿主那张 view 表里的名字（`notes`／`diary`／`knowledge`…），
   * 或**插件自带界面**的 `plugin:<插件目录名>[/<入口>]`（`plobi-plugin://` 那套）。
   * 工作区页签（`workspace/tabs`）必须有它——没有 view 的页签打开是一片白，
   * 后端在这一层就把那条声明忽略掉（`plobi_cli/plugins.py`）。
   */
  view?: string
  /**
   * 插件**自己新增**一格时给的位置／区域（填宿主声明过的 slot 时不填）。
   *
   * 后端已经把声明里的合写 `position: workspace/tabs` 拆成 `workspace` ＋ `tabs`
   * 再下发；这里按字符串收，由 `slot-registry.ts` 的 `normalizeContribution`
   * 收窄成封闭枚举（不认识的位置名就丢掉，不硬塞）。
   */
  position?: string
  region?: string
  kind?: string
  /** 同一块区域里的先后（不给就排在后面）。 */
  order?: number
  /** 点的动作（`toggle` 那一族；工作区页签不用它）。 */
  action?: string
  /** 声明里的形状意图（原样收下，由声明表翻成真值）。 */
  shape?: Record<string, unknown>
  /** 在哪些壳里出现（`l1`／`l2`）；不给就两个壳都有。 */
  shells?: string[]
  /** 命令面板那一列的搜索词。 */
  keywords?: string[]
  /**
   * 设置屏那一族（用户 11-25 23:3x：一段＝一组配置字段）：这一段显示哪几个
   * 配置字段（完整的配置键，如 `plugins.entries.my-plugin.api_key`）。
   */
  keys?: string[]
  /** 谁提供的（`builtin`＝出厂预装；其余是插件的 `key`）。 */
  providedBy?: string
}

export interface SlotContributionsResponse {
  contributions: SlotContribution[]
}

export interface AudioTranscriptionResponse {
  ok: boolean
  provider?: string
  transcript: string
}

export interface AudioSpeakResponse {
  ok: boolean
  data_url: string
  mime_type: string
  provider?: string
}

export interface ElevenLabsVoice {
  label: string
  name: string
  voice_id: string
}

export interface ElevenLabsVoicesResponse {
  available: boolean
  voices: ElevenLabsVoice[]
}

export interface OAuthProviderStatus {
  error?: string
  expires_at?: null | string
  has_refresh_token?: boolean
  last_refresh?: null | string
  logged_in: boolean
  source?: null | string
  source_label?: null | string
  token_preview?: null | string
}

export interface OAuthProvider {
  cli_command: string
  /** Shell command that clears an external provider's credentials, run in the
   *  embedded terminal. Null when Plobi doesn't know how to remove it. */
  disconnect_command?: null | string
  disconnect_hint?: null | string
  disconnectable?: boolean
  docs_url: string
  flow: 'device_code' | 'external' | 'pkce'
  id: string
  name: string
  status: OAuthProviderStatus
}

export interface OAuthProvidersResponse {
  providers: OAuthProvider[]
}

export type OAuthStartResponse =
  | {
      auth_url: string
      expires_in: number
      flow: 'pkce'
      session_id: string
    }
  | {
      expires_in: number
      flow: 'device_code'
      poll_interval: number
      session_id: string
      user_code: string
      verification_url: string
    }

export interface OAuthSubmitResponse {
  message?: string
  ok: boolean
  status: 'approved' | 'error'
}

export interface OAuthPollResponse {
  error_message?: null | string
  expires_at?: null | number
  session_id: string
  status: 'approved' | 'denied' | 'error' | 'expired' | 'pending'
}

export interface MemoryProviderOAuthStatus {
  auth: 'apikey' | 'oauth' | null
  connected: boolean
  detail: string
  state: 'connected' | 'error' | 'idle' | 'pending'
}

export interface EnvVarInfo {
  advanced: boolean
  category: string
  // True when this var is a messaging-platform credential owned by a card on
  // the dedicated Messaging page. The Keys page hides these to avoid
  // duplicating the richer channel-configuration UI.
  channel_managed?: boolean
  description: string
  is_password: boolean
  is_set: boolean
  // True when POST /api/env/probe knows how to check this credential live, so
  // the row earns a "Test" button. Registry: plobi_cli/env_probe.py — a row can
  // only advertise a check that actually exists.
  probe?: boolean
  // Backend-derived provider grouping hints (from the unified provider catalog
  // in plobi_cli/provider_catalog.py). When present, the Keys tab groups by
  // this provider identity — the SAME one `plobi model` uses — instead of
  // desktop-only env-var prefix guesses. Empty for non-provider env vars.
  provider?: string
  provider_label?: string
  redacted_value: null | string
  tools: string[]
  url: null | string
}

/** Verdict from POST /api/env/probe for a Tools & Keys credential. */
export interface EnvProbeResult {
  message: string
  ok: boolean
  // False = the probe itself could not run (offline, nothing listening). The UI
  // must not present that as a wrong credential.
  reachable: boolean
  // What the service actually answered with (e.g. 你好 → Hello) — the honest
  // proof a translation engine works, not just that it accepted the key.
  sample?: string
  // Model ids the endpoint advertises. Only the OPENAI_BASE_URL probe fills
  // it in; the provider wizard reads the first one as the default model.
  models?: string[] | null
}

export interface EnvProbeResponse extends EnvProbeResult {
  // False when the key has no registered probe.
  supported: boolean
}

export type MemoryProviderFieldKind = 'secret' | 'select' | 'text'

export interface MemoryProviderFieldOption {
  description: string
  label: string
  value: string
}

export interface MemoryProviderField {
  description: string
  is_set: boolean
  key: string
  kind: MemoryProviderFieldKind
  label: string
  options: MemoryProviderFieldOption[]
  placeholder: string
  value: string
}

export interface MemoryProviderConfig {
  fields: MemoryProviderField[]
  label: string
  name: string
}

export interface MessagingEnvVarInfo {
  advanced: boolean
  description: string
  is_password: boolean
  is_set: boolean
  key: string
  prompt: string
  redacted_value: null | string
  required: boolean
  url: null | string
}

export interface MessagingHomeChannel {
  chat_id: string
  name: string
  platform: string
  thread_id?: string
}

export interface MessagingPlatformInfo {
  configured: boolean
  description: string
  docs_url: string
  enabled: boolean
  env_vars: MessagingEnvVarInfo[]
  error_code?: null | string
  error_message?: null | string
  gateway_running: boolean
  home_channel?: MessagingHomeChannel | null
  id: string
  name: string
  state?: null | string
  updated_at?: null | string
}

export interface MessagingPlatformsResponse {
  platforms: MessagingPlatformInfo[]
}

export interface MessagingPlatformUpdate {
  clear_env?: string[]
  enabled?: boolean
  env?: Record<string, string>
}

export interface MessagingPlatformTestResponse {
  message: string
  ok: boolean
  state?: null | string
}

export interface GatewayReadyPayload {
  skin?: unknown
}

export interface PlobiConfig {
  agent?: {
    reasoning_effort?: string
    personalities?: Record<string, unknown>
    service_tier?: string
  }
  display?: {
    personality?: string
    skin?: string
    /** 忙时 Enter 干什么：`interrupt`｜`queue`｜`steer`（底座那一个键）。 */
    busy_input_mode?: string
  }
  terminal?: {
    cwd?: string
  }
  stt?: {
    enabled?: boolean
  }
  voice?: {
    max_recording_seconds?: number
    auto_tts?: boolean
  }
}

export type PlobiConfigRecord = Record<string, unknown>

export interface ModelInfoResponse {
  auto_context_length?: number
  capabilities?: Record<string, unknown>
  config_context_length?: number
  effective_context_length?: number
  model: string
  provider: string
}

export interface ModelPricing {
  /** Formatted $/Mtok input price, e.g. "$3.00", or "free", or "" if unknown. */
  input: string
  /** Formatted $/Mtok output price. */
  output: string
  /** Formatted $/Mtok cached-input price, or null when the model has none. */
  cache: string | null
  /** True when the model costs nothing (free tier eligible). */
  free: boolean
}

export interface ModelOptionProvider {
  is_current?: boolean
  models?: string[]
  name: string
  slug: string
  /** UI-only stable key when several display groups share one routing slug
   *  (e.g. the local quota hub exposes WorkBuddy and Antigravity under the
   *  same `bezel` route). It also carries that row's **identity**: the segment
   *  after `::` is the software name (`bezel::workbuddy` ⇒ `workbuddy`).
   *  Never send this to the backend — send the **identity**
   *  (`providerIdentity()`), not the routing slug: the gateway's slug is an
   *  internal machine id and must not reach the user's config
   *  (WP-PROVIDER-SOFTWARE-IDENTITY, 主人 11-17 18:5x). */
  ui_key?: string
  total_models?: number
  warning?: string
  /** Gateway availability verdict: false when the hub leg is down (proxy/VPN
   *  node unreachable, quota exhausted, missing CLI, refused). The chat pickers
   *  must not offer a leg that the hub says is dead even if credentials/models
   *  still look present. */
  live?: boolean
  /** Gateway selection verdict: false when the leg exists but must not be
   *  offered (live=false, or the hub chooses to hide a leg). Filter chat pickers
   *  with `selectable !== false`. */
  selectable?: boolean
  /** Human-readable reason behind `live=false` / `selectable=false`, e.g.
   *  "VPN 节点连不上" or "no CLI". Surfaced on disabled rows. */
  unselectable_reason?: string
  /** True when the provider has usable credentials. False for canonical
   *  providers surfaced by `include_unconfigured` that the user hasn't set up
   *  yet — render these with a setup affordance instead of hiding them. */
  authenticated?: boolean
  /** Auth flow for an unconfigured provider: "api_key" can be activated inline
   *  by pasting `key_env`; anything else (oauth_*, external, aws_sdk, …) needs
   *  the `plobi model` CLI / onboarding OAuth flow. */
  auth_type?: string
  /** Env var to paste an API key into, for unconfigured `api_key` providers. */
  key_env?: string
  /** True for providers defined via the user's `providers:` config block. */
  is_user_defined?: boolean
  /** Per-model pricing keyed by model id (present when the picker requested
   *  pricing and the provider supports live pricing). */
  pricing?: Record<string, ModelPricing>
  /** Nous only: whether the current account is on the free tier. */
  free_tier?: boolean
  /** Nous only: paid models a free-tier user cannot select (shown disabled). */
  unavailable_models?: string[]
  /** Per-model option support, keyed by model id (present when the picker
   *  requested capabilities). Lets the UI gate fast/reasoning controls. */
  capabilities?: Record<string, ModelCapabilities>
}

export interface ModelCapabilities {
  fast: boolean
  reasoning: boolean
}

export interface ModelOptionsResponse {
  model?: string
  provider?: string
  providers?: ModelOptionProvider[]
}

export interface PaginatedSessions {
  limit: number
  offset: number
  sessions: SessionInfo[]
  total: number
  /** Listable conversation count per **agent** (children excluded), keyed by
   *  roster `name`; the conductor bucket is `default`. Lets the sidebar scope its
   *  "Load more" footer to the active agent instead of the global total.
   *  Present only on `/api/agents/sessions`. */
  agent_totals?: Record<string, number>
  /** @deprecated 旧的按 profile 家名分桶的总账（2026-11-05 profile 连根拔）。
   *  键同样是名册 name，只是名字还留着老口径；新代码读 {@link agent_totals}，
   *  取不到时再回落这一份以兼容未升级的后端。 */
  profile_totals?: Record<string, number>
  /** Per-profile read failures from the cross-profile aggregator (e.g. a locked
   *  or corrupt state.db). Present only on `/api/agents/sessions`. */
  errors?: Array<{ profile: string; error: string }>
}

export interface RpcEvent<T = unknown> {
  payload?: T
  session_id?: string
  type: string
}

export interface SessionCreateResponse {
  info?: SessionRuntimeInfo
  message_count?: number
  messages?: SessionMessage[]
  session_id: string
  stored_session_id?: string
}

export interface SessionInfo {
  archived?: boolean
  cwd?: null | string
  /** Git branch checked out in {@link cwd} when the session started/resumed.
   *  The sidebar groups main-checkout sessions by this so feature-branch work
   *  doesn't collapse under a single directory-named "main" row. Null for
   *  non-git workspaces and sessions created before branch capture landed. */
  git_branch?: null | string
  /** Git repo root that owns {@link cwd} — the authoritative project key,
   *  resolved server-side at cwd-set (and backfilled for history). The sidebar
   *  groups by this instead of probing git in the GUI. Null for non-git
   *  workspaces and not-yet-backfilled rows. */
  git_repo_root?: null | string
  ended_at: null | number
  id: string
  /** Original root id of a compression chain, when this entry is a projected
   *  continuation tip. Stable across compressions — used as the durable id for
   *  pins so a pinned conversation survives auto-compression. */
  _lineage_root_id?: null | string
  input_tokens: number
  is_active: boolean
  last_active: number
  message_count: number
  model: null | string
  output_tokens: number
  /** Parent conversation when this row is a /branch fork. */
  parent_session_id?: null | string
  preview: null | string
  source: null | string
  started_at: number
  title: null | string
  tool_call_count: number
  /** Origin platform when this session was handed off from a messaging
   *  platform (e.g. a Telegram thread continued in the desktop app). The live
   *  {@link source} becomes local (tui/desktop) after a handoff, so the origin
   *  is preserved here to surface the platform badge on the row. */
  handoff_platform?: null | string
  /** Handoff lifecycle: 'pending' | 'in_progress' | 'completed' | 'failed'. */
  handoff_state?: null | string
  handoff_error?: null | string
  /** Owning **agent** — the roster `name`, i.e. `sessions.agent_id` in the
   *  ledger. Empty string = 指挥 / unowned: that is the schema's own
   *  convention (缺口 B), so "no owner" is never `undefined` here. Written by
   *  the backend on every list response; the desktop keys all ownership
   *  decisions (sidebar nesting, 指挥 bypass sweep, scope hand-offs) off it. */
  agent_id: string
  /** @deprecated 旧的归属标签（家名 → 后来是名册 name）。2026-11-05 起归属键
   *  一律读 {@link agent_id}；这个字段只剩「随响应回来什么就留着什么」的兼容
   *  用途，**不要再拿它做判断**。 */
  profile?: string
  /** @deprecated 由 {@link profile} 派生，随它一起废弃。指挥判据改用
   *  `agent_id === ''`。 */
  is_default_profile?: boolean
}

export interface SessionMessage {
  /** 谁发起的这条问：`owner` / `l1:<会话号>` / null（早于记录，没记）。 */
  asked_by?: null | string
  codex_reasoning_items?: unknown
  content: unknown
  context?: unknown
  name?: string
  reasoning?: null | string
  reasoning_content?: null | string
  reasoning_details?: unknown
  role: 'assistant' | 'system' | 'tool' | 'user'
  /**
   * 这条在回哪几条消息（裁定 196 ④）。列里是 **JSON 数组**（`["12","34"]`），
   * 早于多锚点的旧行是**裸 id**（`"12"`）⇒ 两种都得认。
   */
  reply_to?: null | string | string[]
  /** 富文本正文（裁定 2026-12-03）：发出去那一刻带 chip 的原文，只给渲染用。 */
  rich_body?: null | string
  text?: unknown
  timestamp?: number
  tool_call_id?: null | string
  tool_calls?: unknown
  tool_name?: string
}

/** 一轮外包的读数（`GET /api/agents/:id/offloads` 的行）。金额算不出时 cost 缺席。 */
export type OffloadRound = {
  agent?: string
  artifacts?: { path?: string; sha256_12?: string }[]
  brief?: string
  cost_status?: string
  cwd?: string
  duration_seconds?: number
  external_session?: string
  external_session_source?: string
  failure?: string
  /** 结局三态（`done`/`waiting`/`failed`）；老台账行没有这一格。 */
  outcome?: string
  /** 等的是哪一类（`permission`/`answer`/`turn`）。 */
  waiting_on?: string
  permission_flag?: string
  ts?: string
  usage?: null | Record<string, unknown>
}

export type AgentOffloadsData = {
  agent: string
  bound_folder: null | string
  cost_status: string
  rounds: OffloadRound[]
  total_rounds: number
  total_usd: null | number
  unattributed_reason: string
}

export interface SessionMessagesPagination {
  has_more?: boolean
  limit: number | null
  offset: number
  returned: number
  total?: number
}

export interface SessionMessagesResponse {
  messages: SessionMessage[]
  pagination?: SessionMessagesPagination
  session_id: string
}

export interface SessionResumeResponse {
  info?: SessionRuntimeInfo
  message_count: number
  messages: SessionMessage[]
  resumed: string
  session_id: string
}

export interface SessionRuntimeInfo {
  branch?: string
  config_warning?: string
  credential_warning?: string
  cwd?: string
  desktop_contract?: number
  fast?: boolean
  install_warning?: string
  model?: string
  personality?: string
  provider?: string
  reasoning_effort?: string
  running?: boolean
  service_tier?: string
  skills?: Record<string, string[]> | string[]
  tools?: Record<string, string[]>
  usage?: Partial<UsageStats>
  version?: string
  yolo?: boolean
  /** 会话三档审批（manual / smart / off）；桌面输入框那枚下拉读它。 */
  approval_mode?: 'manual' | 'smart' | 'off'
}

export interface UsageStats {
  calls: number
  context_max?: number
  context_percent?: number
  context_used?: number
  cost_usd?: number
  input: number
  output: number
  total: number
}

/** One graph node in the star map (learned skill or memory chunk). */
export interface StarmapNode {
  id: string
  label: string
  kind: 'memory' | 'skill'
  memorySource?: 'memory' | 'profile'
  timestamp?: null | number
  category: string
  useCount: number
  state: string
  createdBy: null | string
  pinned: boolean
}

/** A declared `related_skills` link; both endpoints are guaranteed to be nodes. */
export interface StarmapEdge {
  source: string
  target: string
}

export interface StarmapCluster {
  category: string
  count: number
}

/** Freeform memory rendered as a card — never a graph node. */
export interface StarmapMemoryCard {
  source: 'memory' | 'profile'
  timestamp?: null | number
  title: string
  body: string
}

export interface StarmapGraph {
  nodes: StarmapNode[]
  edges: StarmapEdge[]
  clusters: StarmapCluster[]
  memory: StarmapMemoryCard[]
  stats: Record<string, unknown>
}

export interface ContextUsageCategory {
  color: string
  id: string
  label: string
  tokens: number
}

export interface ContextBreakdown {
  categories: ContextUsageCategory[]
  context_max: number
  context_percent: number
  context_used: number
  estimated_total: number
  model?: string
}

export interface AnalyticsDailyEntry {
  actual_cost: number
  api_calls: number
  cache_read_tokens: number
  day: string
  estimated_cost: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  sessions: number
}

export interface AnalyticsModelEntry {
  api_calls: number
  estimated_cost: number
  input_tokens: number
  model: string
  output_tokens: number
  sessions: number
}

export interface AnalyticsResponse {
  by_model: AnalyticsModelEntry[]
  daily: AnalyticsDailyEntry[]
  period_days: number
  skills: {
    summary: AnalyticsSkillsSummary
    top_skills: AnalyticsSkillEntry[]
  }
  /** Per-tool-name call counts. Absent on older backends. */
  tools?: AnalyticsToolEntry[]
  totals: AnalyticsTotals
}

export interface AnalyticsToolEntry {
  count: number
  percentage: number
  tool: string
}

export interface AnalyticsSkillEntry {
  last_used_at: null | number
  manage_count: number
  percentage: number
  skill: string
  total_count: number
  view_count: number
}

export interface AnalyticsSkillsSummary {
  distinct_skills_used: number
  total_skill_actions: number
  total_skill_edits: number
  total_skill_loads: number
}

export interface AnalyticsTotals {
  total_actual_cost: number
  total_api_calls: null | number
  total_cache_read: null | number
  total_estimated_cost: number
  total_input: null | number
  total_output: null | number
  total_reasoning: null | number
  total_sessions: number
}

// Agenda (AI-secretary M1). Mirrors plobi/agenda/store.py::Event — keep the
// two in sync; the board renders `pending` rows against `prev_value`.
export type AgendaKind = 'class' | 'ddl' | 'meeting' | 'task'
export type AgendaStatus = 'cancelled' | 'confirmed' | 'done' | 'pending'
export type AgendaSource = 'dingtalk' | 'manual' | 'timetable' | 'wechat'

export interface AgendaEvidence {
  msg_id?: string
  /**
   * Who said it (WP-EXTRACT-CONTEXT puts this on evidence; empty means the
   * extractor could not name a person — the board says "unknown" instead of
   * passing the talker id off as a name).
   */
  sender?: string
  sent_at?: string
  snippet?: string
  talker?: string
  /** Human-readable conversation name (group / contact), when chatlog has one. */
  talker_name?: string
  /** Venue / room mentioned in the message — distinct from `AgendaEvent.location`
   *  which is the explicitly-typed field on the row. */
  location?: string
}

export interface AgendaPrevValue {
  end_at?: null | string
  start_at?: string
  title?: string
}

/** 用户 10-23：日程的具体安排（一条一个可勾选小项）。 */
export interface AgendaDetailItem {
  done: boolean
  id: string
  text: string
}

/** 用户 10-23：附件元数据；`path` 指向家目录里的副本，不是用户原来的位置。 */
export interface AgendaAttachment {
  added_at: string
  id: string
  name: string
  path: string
  size: number
}

export type AgendaEventType = 'deadline' | 'range'
export type AgendaRecurrence = 'daily' | 'monthly' | 'none' | 'weekly'

export interface AgendaEvent {
  attachments?: AgendaAttachment[]
  confirm_seq?: null | number
  confirm_seq_at?: null | string
  created_at: string
  end_at?: null | string
  /** `range` = time block with start/end; `deadline` = point/line marker. */
  event_type?: AgendaEventType
  evidence?: AgendaEvidence | null
  id: string
  kind: AgendaKind
  /** WP-DAY-FACE: optional venue / room — flat field the backend exposes on the row. */
  location?: null | string
  /** WP-DAY-FACE: free-form notes the user typed (manual events). */
  notes?: null | string
  /** 具体安排：可勾选清单；整份替换，不合并。 */
  details?: AgendaDetailItem[]
  /**
   * WP-AGENDA-VIEW: ids this row overlaps, **computed by the backend**
   * (`plobi/agenda/planning.py` `compute_event_overlaps`, half-open `[start, end)`
   * with a missing end treated as a point). Only `/api/agenda/day` rows carry it —
   * the plain list route omits it. The renderer must *carry* this, never re-derive it
   * (`Docs/specs/handset-app.md` §3.1「别自己再算一遍冲突」, 裁定 139④).
   */
  overlaps?: null | string[]
  prev_value?: AgendaPrevValue | null
  recurrence?: AgendaRecurrence | null
  recurrence_until?: null | string
  source: AgendaSource
  start_at: string
  status: AgendaStatus
  title: string
  updated_at: string
}

export interface AgendaEventCreate {
  details?: AgendaDetailItem[]
  end_at?: string
  event_type?: AgendaEventType
  kind?: AgendaKind
  /** WP-DAY-FACE: optional venue. The server treats null / missing identically. */
  location?: null | string
  /** WP-DAY-FACE: optional free-form notes. */
  notes?: null | string
  recurrence?: AgendaRecurrence | null
  recurrence_until?: null | string
  start_at: string
  title: string
}

export interface AgendaEventPatch {
  details?: AgendaDetailItem[]
  end_at?: null | string
  event_type?: AgendaEventType | null
  kind?: AgendaKind
  location?: null | string
  notes?: null | string
  recurrence?: AgendaRecurrence | null
  recurrence_until?: null | string
  start_at?: string
  title?: string
}

/** Wire shape for `GET /api/agenda/day?date=YYYY-MM-DD`. */
export interface AgendaDay {
  /**
   * Optional confirmed avoid-windows (e.g. "Lunchtime 12:00–13:00", "Focus block").
   * Drawn full-width as a faint, untitled, pointer-events:none band behind the
   * regular blocks. Older / older-shape responses omit the field → the renderer
   * simply skips it (裁定 39 / WP-AXIS-TODAY). Naive local ISO; empty array ==
   * no bands, also rendered as nothing.
   */
  avoid_windows?: AgendaAvoidWindow[]
  /**
   * WP-AGENDA-VIEW: the day's overlap pairs, **computed by the backend**
   * (`planning.py` `compute_event_overlaps` → the same list `/api/handset/agenda/day`
   * returns to the phone). Absent on older responses → the caller shows "conflict data
   * not loaded", never derives it locally (handset-app §3.1, 裁定 139④).
   */
  conflicts?: AgendaConflict[]
  date: string
  events: AgendaEvent[]
}

/**
 * WP-AGENDA-VIEW: one backend-reported overlap. `start_at` / `end_at` are the
 * **intersection** of the two rows, not either row's own bounds.
 */
export interface AgendaConflict {
  end_at: string
  left_id: string
  right_id: string
  start_at: string
}

/** Confirmed slot the user has reserved (renderer skips rendering collisions). */
export interface AgendaAvoidWindow {
  end_at: string
  start_at: string
}

/**
 * WP-CRON-RECIPIENT: where a run's output actually landed. Written by
 * `cron/scheduler._deliver_to_recipient_window` and persisted by
 * `mark_job_run` as the job's `last_delivery` — the only place the delivery
 * trace is kept (the message itself lives in the recipient's own session).
 */
export interface CronDeliveryRecord {
  at: string
  message_id: string
  session_created?: boolean
  session_id: string
  to: string
  via: string
}

export interface CronJob {
  /** 这一趟正在跑（后端拿当刻在跑的 job id 比出来的）；能"停止"的只有这种。 */
  running?: boolean
  /** 已经有人请求停这一趟（标记已写，等运行路径在下一个边界收）。 */
  cancel_requested?: boolean
  /** 错过一轮时补不补跑。缺省＝老行为（晚到照跑一次）。 */
  catch_up?: boolean
  /** 每个任务自己的宽限（分钟）；缺省＝按频率算。 */
  grace_minutes?: null | number
  /** 累积错过的轮数（`catch_up=false` 时才会涨）。 */
  missed_runs?: number
  last_missed_at?: null | string
  last_status?: null | string
  deliver?: null | string
  enabled: boolean
  id: string
  last_error?: null | string
  /** 这一轮结果真正发到了哪一屏；没投（脚本作业、或发去平台那一档）为 null。 */
  last_delivery?: null | CronDeliveryRecord
  last_run_at?: null | string
  name?: null | string
  next_run_at?: null | string
  no_agent?: boolean
  prompt?: null | string
  /** 谁来跑这件事（名册那一行的 Agent 名）。缺省＝按创建处的身份跑。不是「送到哪个通道」——那是 `deliver`。 */
  recipient?: null | string
  schedule?: CronJobSchedule
  schedule_display?: null | string
  script?: null | string
  state?: null | string
}

export interface CronJobCreatePayload {
  deliver?: string
  name?: string
  no_agent?: boolean
  prompt?: string
  recipient?: string
  schedule: string
  script?: string
  script_content?: string
  catch_up?: boolean
  grace_minutes?: null | number
}

export interface CronJobSchedule {
  display?: string
  expr?: string
  kind?: string
}

export interface CronJobUpdates {
  deliver?: string
  enabled?: boolean
  name?: string
  no_agent?: boolean
  prompt?: string
  script?: null | string
  script_content?: string
  catch_up?: boolean
  /** `null` ＝改回「按频率算」。 */
  grace_minutes?: null | number
  /** `null` ＝改回「不指定」（按创建处的身份跑）。省略＝不动这一格。 */
  recipient?: null | string
  schedule?: string
}

export interface ProfileCreatePayload {
  clone_all?: boolean
  clone_from?: null | string
  clone_from_default?: boolean
  name: string
  no_skills?: boolean
}

export interface ProfileInfo {
  has_env: boolean
  is_default: boolean
  model: null | string
  name: string
  path: string
  provider: null | string
  skill_count: number
}

export interface ProfileSetupCommand {
  command: string
}

// ── Projects ───────────────────────────────────────────────────────────────
// A first-class, per-profile, human-named workspace spanning one or more
// folders. Mirrors plobi_cli/projects_db.Project.to_dict().
export interface ProjectFolder {
  path: string
  label: null | string
  is_primary: boolean
  added_at: number
  // Stable cross-device identity. Mounted folders use `mount:<folder_id>`, so
  // the same folder keeps its uid on every machine. Absent on rows written by
  // builds that predate the sync-metadata layer.
  uid?: string
  // The mounted device the directory lives on; null/absent means this machine.
  // A remote folder's `path` carries the same device as a prefix
  // (`win01://D:/Courses`), so `path` alone is always unambiguous.
  device_id?: null | string
}

// A device a project folder can be mounted from (`tools/mounted_folders.py`).
// Directories under `remote_root` are read/written in place over SSH — nothing
// is copied locally, so the project sees the far side's real files.
export interface MountedDevice {
  id: string
  label: string
  host: string
  user: string
  remote_root: string
  port: number
  key_path: string
}

// A peer machine known to this gateway (`devices.*` JSON-RPC surface, backed by
// `plobi_cli/device_peers.py`). `token_fingerprint` is a hash — the pairing
// token itself is never echoed back, and is returned exactly once by
// `devices.pair`. An unpaired device keeps `token_fingerprint === ''` and has
// every scope forced to false.
export interface PeerDevice {
  device_id: string
  name: string
  platform: string
  host: string
  port: number
  user: string
  app_version: string
  schema: number
  paired_at: number
  last_seen_at: number
  token_fingerprint: string
  scopes: Record<string, boolean>
  paired: boolean
}

export interface DevicesPayload {
  devices: PeerDevice[]
  // Every scope name the backend understands, so the UI can render switches
  // for scopes a given device has never set (`agent_config`, `chat_history`,
  // `memory_summary` today).
  scopes: string[]
}

export interface ProjectInfo {
  id: string
  slug: string
  name: string
  description: null | string
  icon: null | string
  color: null | string
  board_slug: null | string
  primary_path: null | string
  archived: boolean
  created_at: number
  folders: ProjectFolder[]
}

export interface ProjectsPayload {
  projects: ProjectInfo[]
  active_id: null | string
}

export interface ProfileSoul {
  content: string
  exists: boolean
}

export interface ProfilesResponse {
  profiles: ProfileInfo[]
}

export interface SkillInfo {
  category: string
  description: string
  enabled: boolean
  name: string
  /** Total observed activity (use + view + patch). Absent on older backends. */
  usage?: number
  /** 'agent' = learned/local (editable), 'bundled' = ships with Plobi, 'hub' = installed. */
  provenance?: 'agent' | 'bundled' | 'hub'
}

export interface ToolsetInfo {
  configured: boolean
  description: string
  enabled: boolean
  /** This toolset's tools would actually reach the model right now (its own
   *  gate passed). NOT the same as `enabled` (the switch). Absent on older
   *  backends. */
  available?: boolean
  label: string
  name: string
  tools: string[]
}

export interface ToolEnvVar {
  key: string
  prompt: string
  url: string | null
  default: string | null
  is_set: boolean
}

export interface ToolProvider {
  name: string
  badge: string
  tag: string
  env_vars: ToolEnvVar[]
  post_setup: string | null
  requires_nous_auth: boolean
  /** True when this is the provider currently written to config (mirrors the
   *  CLI `plobi tools` active-provider detection). */
  is_active: boolean
  /** This backend can actually run right now (its own probe passed). A row
   *  that needs no API key can still be false — e.g. DuckDuckGo needs the
   *  `ddgs` package. Absent on older backends. */
  available?: boolean
}

export interface ToolsetConfig {
  name: string
  has_category: boolean
  providers: ToolProvider[]
  /** Name of the currently active provider, or null if none is configured. */
  active_provider: string | null
}

/** One model row from a toolset backend's catalog (image/video gen). */
export interface ToolsetModel {
  id: string
  display: string
  speed: string
  strengths: string
  price: string
}

/** Shape of `GET /api/tools/toolsets/{name}/models`. */
export interface ToolsetModelsResponse {
  name: string
  has_models: boolean
  provider?: string | null
  plugin?: string | null
  models: ToolsetModel[]
  current: string | null
  default: string | null
}

/** Shape of `GET /api/tools/computer-use/status`.
 *
 *  cua-driver runs on macOS, Windows, and Linux. `ready` is the single OS-aware
 *  readiness signal: on macOS both TCC grants (Accessibility + Screen
 *  Recording, which attach to cua-driver's own `com.trycua.driver` identity,
 *  not Plobi); elsewhere, driver health from `cua-driver doctor`. `null`
 *  means unknown (binary missing / probe failed). */
export interface ComputerUsePermissionSource {
  attribution?: string
  executable?: string
  note?: string
  pid?: number
  responsible_ppid?: number
}

export interface ComputerUseCheck {
  label: string
  status: string
  message: string
}

export interface ComputerUseStatus {
  /** `sys.platform`: "darwin" | "win32" | "linux" | ... */
  platform: string
  /** cua-driver has a runtime backend for this platform. */
  platform_supported: boolean
  /** cua-driver binary resolved on PATH. */
  installed: boolean
  /** e.g. "cua-driver 0.5.1", or null when unknown. */
  version: string | null
  /** Unified readiness — both TCC grants (macOS) or driver health (else). */
  ready: boolean | null
  /** Whether a permission grant flow exists (macOS-only TCC). */
  can_grant: boolean
  /** Cross-platform `cua-driver doctor` probes. */
  checks: ComputerUseCheck[]
  /** macOS TCC detail — `null` off macOS or when unknown. */
  accessibility: boolean | null
  screen_recording: boolean | null
  screen_recording_capturable: boolean | null
  source: ComputerUsePermissionSource | null
  /** Populated when the status probe itself failed. */
  error: string | null
}

export interface SessionSearchResult {
  /** Lineage root of the matched conversation. Stable across compression and
   *  used as the durable pin id; falls back to session_id when absent. */
  lineage_root?: string | null
  model: string | null
  role: string | null
  /** Live compression tip of the matched conversation — resume by this id. */
  session_id: string
  session_started: number | null
  snippet: string
  source: string | null
}

export interface SessionSearchResponse {
  results: SessionSearchResult[]
}

export interface LogsResponse {
  file: string
  lines: string[]
}

export interface PlatformStatus {
  error_code?: string
  error_message?: string
  state: string
  updated_at: string
}

export interface StatusResponse {
  active_sessions: number
  config_path: string
  config_version: number
  env_path: string
  gateway_exit_reason: string | null
  gateway_health_url: string | null
  gateway_pid: number | null
  gateway_platforms: Record<string, PlatformStatus>
  gateway_running: boolean
  gateway_state: string | null
  gateway_updated_at: string | null
  plobi_home: string
  latest_config_version: number
  release_date: string
  version: string
}

export interface ActionResponse {
  name: string
  ok: boolean
  pid: number
}

export interface ActionStatusResponse {
  exit_code: number | null
  lines: string[]
  name: string
  pid: number | null
  running: boolean
}

export interface BackendUpdateCommit {
  sha: string
  summary: string
  author: string
  at: number
}

/** Shape of `GET /api/plobi/update/check` — the backend's own update state.
 *  Used by the desktop's remote update overlay so the backend version (not the
 *  Electron client clone) drives "what's changed + Install" in remote mode. */
export interface BackendUpdateCheckResponse {
  install_method: string
  current_version: string
  /** `release` 通道下只表示「有没有新版」的 0/1，不是提交数。 */
  channel?: 'release' | 'git'
  behind: number | null
  update_available: boolean
  can_apply: boolean
  update_command: string | null
  message: string | null
  commits?: BackendUpdateCommit[]
}

export interface AuxiliaryTaskAssignment {
  base_url: string
  model: string
  provider: string
  task: string
}

export interface AuxiliaryModelsResponse {
  main: { model: string; provider: string }
  tasks: AuxiliaryTaskAssignment[]
}

export interface MoaModelSlot {
  provider: string
  model: string
}

export interface MoaConfigResponse {
  default_preset: string
  active_preset: string
  presets: Record<
    string,
    {
      aggregator: MoaModelSlot
      aggregator_temperature: number
      enabled: boolean
      max_tokens: number
      reference_models: MoaModelSlot[]
      reference_temperature: number
    }
  >
  aggregator: MoaModelSlot
  aggregator_temperature: number
  enabled: boolean
  max_tokens: number
  reference_models: MoaModelSlot[]
  reference_temperature: number
}

export interface ModelAssignmentRequest {
  /** Optional API key for a custom/local endpoint. Persisted to model.api_key
   *  (where the runtime reads it) for self-hosted endpoints that require auth.
   *  Only honored for custom/local providers on the main slot. */
  api_key?: string
  /** OpenAI-compatible endpoint URL. Only honored for custom/local providers
   *  on the main slot — wires a self-hosted endpoint into runtime resolution. */
  base_url?: string
  model: string
  provider: string
  scope: 'main' | 'auxiliary'
  task?: string
}

/** An auxiliary task still pinned to a provider that differs from the
 *  newly-selected main provider after a main-model switch. */
export interface StaleAuxAssignment {
  task: string
  provider: string
  model: string
}

/** One skill-hub source (official index, GitHub, skills.sh, …) as reported by
 *  `GET /api/skills/hub/sources`. */
export interface SkillHubSource {
  id: string
  label: string
  available?: boolean
  rate_limited?: boolean
  // False when the centralized index already covers this source, so the UI's
  // per-source search fan-out skips it (avoids redundant external API calls).
  searchable?: boolean
}

/** A searchable/installable hub skill from `GET /api/skills/hub/search`. */
export interface SkillHubResult {
  name: string
  description: string
  source: string
  identifier: string
  trust_level: string
  repo: string | null
  tags: string[]
}

export interface SkillHubInstalledEntry {
  name: string | null
  trust_level: string | null
  scan_verdict: string | null
}

export interface SkillHubSourcesResponse {
  sources: SkillHubSource[]
  index_available: boolean
  featured: SkillHubResult[]
  installed: Record<string, SkillHubInstalledEntry>
}

export interface SkillHubSearchResponse {
  results: SkillHubResult[]
  source_counts: Record<string, number>
  timed_out: string[]
  installed: Record<string, SkillHubInstalledEntry>
}

/** `GET /api/skills/hub/preview` — SKILL.md + manifest without installing. */
export interface SkillHubPreview {
  name: string
  description: string
  source: string
  identifier: string
  trust_level: string
  repo: string | null
  tags: string[]
  skill_md: string
  files: string[]
}

export interface SkillHubScanFinding {
  severity: string
  category: string
  file: string
  line: number | null
  description: string
}

/** `GET /api/skills/hub/scan` — install-time security scan verdict. */
export interface SkillHubScanResult {
  name: string
  identifier: string
  source: string
  trust_level: string
  verdict: string
  summary: string
  policy: 'allow' | 'ask' | 'block'
  policy_reason: string | null
  findings: SkillHubScanFinding[]
  severity_counts: Record<string, number>
}

/** One configured MCP server row from `GET /api/mcp/servers`. */
export interface McpServerSummary {
  name: string
  source?: 'plugin' | 'user'
  plugin?: string | null
  transport: string
  command: string | null
  args: string[]
  url: string | null
  enabled: boolean
  tools: string[] | null
}

export interface McpServerTestResponse {
  ok: boolean
  error?: string
  tools: { name: string; description: string }[]
}

/** One Nous-approved MCP catalog entry from `GET /api/mcp/catalog`. */
export interface McpCatalogEntry {
  name: string
  description: string
  source: string
  transport: string
  auth_type: string
  required_env: { name: string; prompt: string; required: boolean }[]
  command: string | null
  args: string[]
  url: string | null
  install_url: string | null
  install_ref: string | null
  bootstrap: string[]
  default_enabled: string[] | null
  post_install: string
  needs_install: boolean
  installed: boolean
  enabled: boolean
}

export interface McpCatalogResponse {
  entries: McpCatalogEntry[]
  diagnostics: { name: string; kind: string; message: string }[]
}

/** `GET /api/memory` — active provider + built-in memory file sizes. */
export interface MemoryStatusResponse {
  active: string
  providers: { name: string; description: string; configured: boolean }[]
  builtin_files: { memory: number; user: number }
}

/** `GET /api/curator` — background skill-curator status. */
export interface CuratorStatusResponse {
  enabled: boolean
  paused: boolean
  interval_hours: number | null
  last_run_at: string | null
  min_idle_hours: number | null
  stale_after_days: number | null
  archive_after_days: number | null
}

/** `POST /api/ops/debug-share` — shareable diagnostics upload result. */
export interface DebugShareResponse {
  ok: boolean
  urls: Record<string, string>
  failures: Record<string, string>
  redacted: boolean
  auto_delete_seconds: number | null
}

export interface ModelAssignmentResponse {
  /** Persisted endpoint URL for custom/local providers (echoed back). */
  base_url?: string
  /** Toolset keys auto-routed through the Nous Tool Gateway as a result of
   *  switching the main provider to Nous. Empty unless provider === 'nous'
   *  and the user is a paid subscriber with unconfigured tools. */
  gateway_tools?: string[]
  model?: string
  ok: boolean
  provider?: string
  reset?: boolean
  scope?: string
  /** Auxiliary slots still pinned to a different provider than the new main.
   *  Switching main never clears aux pins; this lets the UI warn the user
   *  their helper tasks aren't following the switch. Only set on scope:'main'. */
  stale_aux?: StaleAuxAssignment[]
  tasks?: string[]
}

/** Egress routing (WP-EGRESS-ROUTING): the `network:` section as the runtime parses it. */
export interface NetworkEgressRule {
  match: string
  via: string
}

export interface NetworkEgressEngine {
  binary?: string
  /** Passed through by the editor: the compiler refuses a produced config without dns on this box. */
  dns?: Record<string, unknown>
  enabled?: boolean
  include_files?: string[]
  mixed_port?: number
}

export interface NetworkEgressBlock {
  engine?: NetworkEgressEngine
  groups?: Record<string, { include?: string[]; interval?: number; type?: string }>
  mirrors?: Record<string, string>
  nodes?: Record<string, Record<string, unknown>>
  proxies?: Record<string, { url?: string; url_env?: string }>
  rules?: NetworkEgressRule[]
  system_proxy?: { enabled?: boolean }
}

/** What `POST /api/network/egress/import-pool` answers: table shape, env-var **names**, notes. */
export interface NetworkPoolImport {
  egress?: { groups?: NetworkEgressBlock['groups']; nodes?: NetworkEgressBlock['nodes'] }
  env_names?: string[]
  notes?: string[]
  ok?: boolean
}

export interface NetworkSubscriptionImport {
  format?: string
  groups?: NetworkEgressBlock['groups']
  nodes?: NetworkEgressBlock['nodes']
  notes?: string[]
  ok?: boolean
  secret_env_names?: string[]
  source?: string
}

export interface NetworkSection {
  egress?: NetworkEgressBlock
  force_ipv4?: boolean
}

export type HostProxyMode = 'direct' | 'system' | 'manual'

export interface HostProxyRule {
  pattern: string
  action: string
}

export interface HostProxyRecord {
  mode: HostProxyMode
  url: string
  no_proxy: string
  rules: HostProxyRule[]
  system_proxy?: string | null
  vpn_plugin_enabled?: boolean
}

export interface NetworkEgressRecord {
  declared?: boolean
  engine_only_rules?: string[]
  env_dropped_rules?: string[]
  network?: NetworkSection | null
  unreadable?: string
}

export interface NetworkStatusRule {
  engine_only: boolean
  env_dropped: boolean
  match: string
  via: string
}

export interface NetworkStatusSystemProxy {
  /** False on platforms this slice is not implemented for — the switch must not pretend. */
  supported: boolean
  /** What the table says (the writable intent). */
  declared: boolean
  /** Whether the machine's own proxy settings currently point at our PAC. */
  ours: boolean
  pac_path: string
  backup_exists: boolean
  engine_port?: number
}

export interface NetworkStatus {
  declared: boolean
  downgrades: { exit: string; reason: string }[]
  engine: {
    config_source?: string
    detail: string
    enabled: boolean
    mixed_port: number
    notes: string[]
    pid?: number | null
    probe: string
    state: string
  }
  mirrors: Record<string, string>
  rules: NetworkStatusRule[]
  system_proxy?: NetworkStatusSystemProxy
  unreadable: string
}
