import type { ThreadMessageLike } from '@assistant-ui/react'

import { COMPACTION_DONE_TOKEN, isCompactionSummaryText } from '@/lib/compaction-markers'
import { dedupeGeneratedImageEchoesInParts } from '@/lib/generated-images'
import { mediaDisplayLabel, mediaMarkdownHref } from '@/lib/media'
import { normalize } from '@/lib/text'
import { parseTodos } from '@/lib/todos'
import { stripInternalDirectives } from '@/lib/visible-user-text'
import type { SessionMessage, UsageStats } from '@/types/plobi'

export type ChatMessagePart = Exclude<ThreadMessageLike['content'], string>[number]

export type ChatMessage = {
  id: string
  role: SessionMessage['role']
  parts: ChatMessagePart[]
  timestamp?: number
  pending?: boolean
  error?: string
  branchGroupId?: string
  hidden?: boolean
  /** Composer attachment ref strings (`@file:...`, `@image:...`) sent with this user message. */
  attachmentRefs?: string[]
  /** assistant-ui 的官方扩展缝：发起方一类的自定义读数走 metadata.custom。 */
  metadata?: { custom?: Record<string, unknown> }
}

/**
 * `messages.asked_by` → 徽标该说什么。**认不出的值不硬归成已知那三种**：
 * 原样把 token 显示出来，比悄悄标成"秘书"或"我"诚实（同 R-073 那条口径）。
 *
 * undefined 表示这条不是从库里读出来的（比如刚敲下去、乐观渲染的那一条）—— 不给徽标。
 */
export function askedByBadge(
  askedBy: unknown,
): { kind: 'me' | 'secretary' | 'unrecorded' | 'other'; raw: string } | null {
  if (askedBy === undefined) {
    return null
  }

  const raw = String(askedBy ?? '').trim()

  if (!raw || raw === 'null') {
    return { kind: 'unrecorded', raw: '' }
  }

  if (raw === 'owner') {
    return { kind: 'me', raw }
  }

  if (raw === 'l1' || raw.startsWith('l1:')) {
    return { kind: 'secretary', raw }
  }

  return { kind: 'other', raw }
}

export type ExternalSpeakerKind = 'agent' | 'cron' | 'system'

export type ExternalSpeaker = { kind: ExternalSpeakerKind; name: string }

/**
 * 这一条是不是「外面来的」——既不是主人手打，也不是这屏 Agent 自己的回答（裁定 201）。
 *
 * `kind` 优先（新数据都有）；老数据 `kind` 为空时按 `asked_by` 前缀推，
 * **不看正文**——正文前缀迟早会被摘掉。
 */
export function externalSenderOf(
  kind: unknown,
  askedBy: unknown,
  text?: unknown,
): ExternalSpeaker | null {
  const k = typeof kind === 'string' ? kind.trim().toLowerCase() : ''
  const raw = typeof askedBy === 'string' ? askedBy.trim() : ''

  if (k === 'system') {
    return { kind: 'system', name: raw.startsWith('say:') ? raw.slice(4).trim() : '' }
  }

  if (k === 'cron' || raw.startsWith('cron:')) {
    return { kind: 'cron', name: '' }
  }

  if (k === 'agent' || raw.startsWith('say:')) {
    const name = raw.startsWith('say:') ? raw.slice(4).trim() : raw.startsWith('l1') ? '总秘书' : ''

    return { kind: 'agent', name }
  }

  // 兜底：网关的历史那一臂只带 `role + text`（`tui_gateway/server.py:4961`），
  // `asked_by` / `kind` 都到不了界面。正文前缀还在，就先按它认——等网关把两列
  // 带上之后这一段自然失效，不用改调用方。
  const body = typeof text === 'string' ? text : ''

  if (body.startsWith('[Cron 结果 · ') || body.startsWith('[定时任务 · ')) {
    return { kind: 'cron', name: '' }
  }

  if (body.startsWith('[来自 ')) {
    return { kind: 'agent', name: '' }
  }

  // 秘书（或别家）代问的那一行：`plugins/plobi-core/agent_ask.py` 发的第一行是
  // `【{asker}代问】`。两列都没到界面时（刚进来的那一趟），这是屏上唯一一份"这条不是
  // 主人自己打的"的证据——用户 11-04 指着截图问的正是它被署成了自己。
  const relayed = /^【(.{1,40}?)代问】/.exec(body)

  if (relayed?.[1]) {
    return { kind: 'agent', name: relayed[1].trim() }
  }

  return null
}

/**
 * `[来自 X · 时间]` / `[Cron 结果 · 作业 · 时间]` → `{ speaker, body }`。
 *
 * 那段前缀对**模型**仍然有用（Agent 靠它认出谁在跟它说话），所以存储保留；
 * 屏上显示时去掉——身份改由 `kind` + `asked_by` 表达（裁定 196）。
 */
export function splitSpeakerPrefix(text: string): { speaker: string; body: string } {
  const s = text ?? ''

  // 代问那一行的前缀是中文方括号，形状与上面那两种不同，单独认（同一份身份不重复说：
  // 屏上由名字那一行讲，正文不再带 `【X代问】`）。
  const relayed = /^【(.{1,40}?)代问】\r?\n?/.exec(s)

  if (relayed?.[1]) {
    return { speaker: relayed[1].trim(), body: s.slice(relayed[0].length) }
  }

  if (!s.startsWith('[')) {
    return { speaker: '', body: s }
  }

  const close = s.indexOf(']')

  if (close <= 0 || close > 160) {
    return { speaker: '', body: s }
  }

  const head = s.slice(1, close)

  if (head.startsWith('来自 ')) {
    return { speaker: head.slice(3).split(' · ')[0]?.trim() ?? '', body: s.slice(close + 1).replace(/^\r?\n/, '') }
  }

  if (head.startsWith('Cron 结果') || head.startsWith('定时任务')) {
    return { speaker: head.split(' · ')[1]?.trim() ?? '', body: s.slice(close + 1).replace(/^\r?\n/, '') }
  }

  return { speaker: '', body: s }
}

export type MessageSegment = { kind: 'text'; text: string } | { kind: 'file'; path: string }

/**
 * 把正文里 `[文件] 路径` 那几行拆出来单独渲染（裁定 196 ④）。
 *
 * `say`/`ask` 的 `parts` 里带文件指针时，正文是「一段话 + [文件] 路径」；指针混在
 * 段落里读起来像正文。拆出来渲染成卡片，文字仍按原样保留换行。
 */
export function splitFilePointers(text: string): MessageSegment[] {
  const segments: MessageSegment[] = []
  let buffer: string[] = []

  const flush = () => {
    const merged = buffer.join('\n').trimEnd()

    if (merged.trim()) {
      segments.push({ kind: 'text', text: merged })
    }

    buffer = []
  }

  for (const line of (text ?? '').split('\n')) {
    if (line.startsWith('[文件] ')) {
      flush()
      const path = line.slice('[文件] '.length).trim()

      if (path) {
        segments.push({ kind: 'file', path })
      }

      continue
    }

    buffer.push(line)
  }

  flush()

  return segments
}

export type QuotedPreview = { id: string; text: string }

/**
 * 被引用那条的预览：去掉说话人前缀、压成一行、截 80 字。
 * 找不到（id 指空、老数据）就 ``null``——界面上宁可不显示，也不挂一条空引用。
 */
export function quotedPreview(row: unknown): QuotedPreview | null {
  if (!row || typeof row !== 'object') {
    return null
  }

  const source = row as { id?: unknown; content?: unknown }
  const id = source.id === undefined || source.id === null ? '' : String(source.id)
  const raw = typeof source.content === 'string' ? source.content : ''
  const body = splitSpeakerPrefix(raw).body.replace(/\s+/g, ' ').trim()

  if (!id || !body) {
    return null
  }

  return { id, text: body.slice(0, 80) }
}

/**
 * `messages.reply_to` 那一列的值 ⇒ **一串 id**。
 *
 * 列里是 **JSON 数组**（`["12","34"]`，多锚点那阵之后写的）；早于多锚点的旧行是
 * **裸 id**（`"12"`）⇒ 两种都得认。读出来是数组的按数组读，是别的按单值读。
 */
export function replyToIds(value: unknown): string[] {
  if (value === null || value === undefined) {
    return []
  }

  if (Array.isArray(value)) {
    return value.map(item => String(item).trim()).filter(Boolean)
  }

  const text = String(value).trim()

  if (!text) {
    return []
  }

  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)

      if (Array.isArray(parsed)) {
        return parsed.map(item => String(item).trim()).filter(Boolean)
      }
    } catch {
      // 不是 JSON ⇒ 当裸 id 读（老行）
    }
  }

  return [text]
}

/** 这一条在回哪几条 ⇒ 那几条的预览（按锚点顺序；指空的老数据不显示）。 */
export function quotedPreviews(value: unknown, rawById: Map<string, SessionMessage>): QuotedPreview[] {
  return replyToIds(value)
    .map(id => quotedPreview(rawById.get(id)))
    .filter((preview): preview is QuotedPreview => preview !== null)
}

export type GatewayEventPayload = {
  text?: string
  rendered?: string
  status?: string
  message?: string
  id?: string
  event?: string
  action?: string
  detail?: unknown
  name?: string
  tool_id?: string
  tool_call_id?: string
  args?: unknown
  arguments?: unknown
  context?: string
  input?: unknown
  preview?: string
  result?: unknown
  summary?: string
  error?: string | boolean
  inline_diff?: string
  duration_s?: number
  todos?: unknown
  model?: string
  provider?: string
  reasoning_effort?: string
  service_tier?: string
  fast?: boolean
  yolo?: boolean
  approval_mode?: 'manual' | 'smart' | 'off'
  running?: boolean
  cwd?: string
  branch?: string
  credential_warning?: string
  install_warning?: string
  personality?: string
  usage?: Partial<UsageStats>
  // agent.terminal.output — live chunk for a read-only agent terminal tab
  process_id?: string
  chunk?: string
  // clarify.request
  request_id?: string
  question?: string
  choices?: string[] | null
  // approval.request (dangerous command / execute_code) — session-keyed
  command?: string
  description?: string
  // False when a tirith content-security warning forbids a permanent allow.
  allow_permanent?: boolean
  // secret.request (skill credential capture)
  env_var?: string
  prompt?: string
  // terminal.read.request (GUI agent reading the in-app terminal pane)
  start?: number
  count?: number
  // status.update (kind=process → background process completion/watch-match)
  kind?: string
  // session.title (live auto-title push) — stored session id + generated title
  session_id?: string
  title?: string
  // session.queue / session.queue_cleared / session.queue_restored — how many
  // prompts are waiting behind the busy turn, out of what ceiling, and whether
  // a stop or a restart took them away.
  depth?: number
  max?: number
  // Ordered rows of the base's queue (position = the slot it runs in, 1 = next
  // turn, plus a preview so the user can recognise their own message).
  entries?: { position?: number; preview?: string; queued_at?: number }[]
  cleared?: number
  restored?: number
  // session.info carries the queue so a reconnect can seed the depth without
  // waiting for the next push.
  queued_prompt_count?: number
  queued_prompt_max?: number
  // moa.reference / moa.aggregating (Mixture of Agents per-model relay)
  label?: string
  index?: number
  aggregator?: string
  // notification.show (base AgentNotice: credits gauge, lease loss) — `key`
  // identifies the notice, `level` is info | warn | error | success.
  key?: string
  level?: string
  ttl_ms?: number | null
}

export function textPart(text: string): ChatMessagePart {
  return { type: 'text', text }
}

export function reasoningPart(text: string): ChatMessagePart {
  return { type: 'reasoning', text }
}

const MEDIA_LINE_RE = /(^|\n)[\t ]*[`"']?MEDIA:\s*(?<line>`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)[`"']?[\t ]*(\n|$)/g

const MEDIA_TAG_RE = /[`"']?MEDIA:\s*(?<inline>`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)[`"']?/g

function unquoteMediaPath(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]

  return quote && quote === trimmed.at(-1) && ['"', "'", '`'].includes(quote) ? trimmed.slice(1, -1) : trimmed
}

function mediaLink(value: string): string {
  const path = unquoteMediaPath(value)

  return `[${mediaDisplayLabel(path)}](${mediaMarkdownHref(path)})`
}

export function renderMediaTags(text: string): string {
  return text
    .replace(
      MEDIA_LINE_RE,
      (_match, lead: string, value: string, trailer: string) => `${lead}${mediaLink(value)}${trailer}`
    )
    .replace(MEDIA_TAG_RE, (_match, value: string) => mediaLink(value))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
}

export function assistantTextPart(text: string): ChatMessagePart {
  return textPart(renderMediaTags(text))
}

export function chatMessageText(message: ChatMessage): string {
  return message.parts
    .filter((part): part is Extract<ChatMessagePart, { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('')
}

const ATTACHED_CONTEXT_MARKER_RE = /(?:^|\n)--- Attached Context ---\s*\n/
const CONTEXT_WARNINGS_MARKER_RE = /(?:^|\n)--- Context Warnings ---[\s\S]*$/
const CONTEXT_REF_RE = /@(file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+)/g

function textFromUnknown(value: unknown, depth = 0): string {
  if (typeof value === 'string') {
    return value
  }

  if (value === null || value === undefined) {
    return ''
  }

  if (depth > 2) {
    return ''
  }

  if (Array.isArray(value)) {
    return value.map(item => textFromUnknown(item, depth + 1)).join('')
  }

  if (typeof value === 'object') {
    const row = value as Record<string, unknown>
    const textValue = row.text ?? row.output_text ?? row.content ?? row.message
    const nestedText = textFromUnknown(textValue, depth + 1)

    if (nestedText) {
      return nestedText
    }

    try {
      return JSON.stringify(value)
    } catch {
      return ''
    }
  }

  return String(value)
}

function displayContentForMessage(role: SessionMessage['role'], content: unknown): string {
  const textContent = textFromUnknown(content)

  if (role !== 'user') {
    return textContent
  }

  // WP-UI-NO-INTERNALS: the §8.2 hard route appends its directive to the stored
  // user turn. Everything the human reads (bubble, edit composer, up-arrow
  // history) is built from this string, so the directive is trimmed here — the
  // stored row itself is left alone.
  const stripped = stripInternalDirectives(textContent)
  const marker = stripped.match(ATTACHED_CONTEXT_MARKER_RE)

  if (!marker || marker.index === undefined) {
    return stripped.replace(CONTEXT_WARNINGS_MARKER_RE, '').trim()
  }

  const visibleText = stripped.slice(0, marker.index).replace(CONTEXT_WARNINGS_MARKER_RE, '').trim()
  const attachedContext = stripped.slice(marker.index + marker[0].length)
  const refs = [...new Set(Array.from(attachedContext.matchAll(CONTEXT_REF_RE)).map(match => match[0]))]

  return [refs.join('\n'), visibleText].filter(Boolean).join('\n\n') || visibleText
}

const STREAM_PART: Record<'reasoning' | 'text', (text: string) => ChatMessagePart> = {
  reasoning: reasoningPart,
  text: textPart
}

// Coalesce a streaming delta into the most recent same-type part within the
// current segment, where a segment is bounded by any non-streaming part (a
// tool call, image, …). The opposite streaming channel (text <-> reasoning) is
// transparent, so a reasoning burst between two content deltas can't shred one
// sentence into text / Thinking / text — the fragmentation models that
// interleave reasoning_content + content otherwise produce. Tool calls still
// open a fresh part, preserving narration order across steps.
function appendStreamPart(
  parts: ChatMessagePart[],
  type: 'reasoning' | 'text',
  delta: string
): { index: number; parts: ChatMessagePart[] } {
  const next = [...parts]

  for (let i = next.length - 1; i >= 0; i--) {
    const part = next[i]

    if (part.type === type) {
      next[i] = { ...part, text: `${(part as { text: string }).text}${delta}` } as ChatMessagePart

      return { index: i, parts: next }
    }

    if (part.type !== 'text' && part.type !== 'reasoning') {
      break
    }
  }

  next.push(STREAM_PART[type](delta))

  return { index: next.length - 1, parts: next }
}

export function appendTextPart(parts: ChatMessagePart[], delta: string): ChatMessagePart[] {
  return appendStreamPart(parts, 'text', delta).parts
}

export function appendReasoningPart(parts: ChatMessagePart[], delta: string): ChatMessagePart[] {
  return appendStreamPart(parts, 'reasoning', delta).parts
}

export function appendAssistantTextPart(parts: ChatMessagePart[], delta: string): ChatMessagePart[] {
  const { index, parts: next } = appendStreamPart(parts, 'text', delta)
  const part = next[index]

  if (part?.type !== 'text') {
    return next
  }

  const mayContainMedia =
    delta.includes('MEDIA:') || delta.includes('DIA:') || delta.includes('EDIA:') || delta.includes('IA:')

  if (mayContainMedia || part.text.includes('MEDIA:')) {
    const rendered = renderMediaTags(part.text)

    if (rendered !== part.text) {
      next[index] = { ...part, text: rendered }
    }
  }

  return next
}

export function hasToolPart(message: ChatMessage): boolean {
  return message.parts.some(part => part.type === 'tool-call')
}

function toolId(payload: GatewayEventPayload | undefined): string {
  return payload?.tool_id || payload?.tool_call_id || payload?.id || ''
}

let liveToolCounter = 0

function nextLiveToolId(name: string): string {
  liveToolCounter += 1

  return `live-tool:${name}:${liveToolCounter}`
}

function firstStringField(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key]

    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }

  return ''
}

function normalizeToolMatchValue(value: string): string {
  return normalize(value)
}

function collectToolMatchValues(query: string, context: string, preview: string): string[] {
  return [...new Set([query, context, preview].map(normalizeToolMatchValue).filter(Boolean))]
}

function toolPayloadMatchValues(payload: GatewayEventPayload | undefined): string[] {
  const payloadArgs = liveToolArgs(payload)
  const query = firstStringField(payloadArgs, ['search_term', 'query'])
  const context = typeof payload?.context === 'string' ? payload.context.trim() : ''
  const preview = typeof payload?.preview === 'string' ? payload.preview.trim() : ''

  return collectToolMatchValues(query, context, preview)
}

function toolPartMatchValues(part: ChatMessagePart): string[] {
  if (part.type !== 'tool-call' || !part.args || typeof part.args !== 'object') {
    return []
  }

  const args = part.args as Record<string, unknown>
  const query = firstStringField(args, ['search_term', 'query'])
  const context = typeof args.context === 'string' ? args.context.trim() : ''
  const preview = typeof args.preview === 'string' ? args.preview.trim() : ''

  return collectToolMatchValues(query, context, preview)
}

function hasToolMatchOverlap(left: string[], right: string[]): boolean {
  if (!left.length || !right.length) {
    return false
  }

  const rightSet = new Set(right)

  return left.some(value => rightSet.has(value))
}

function findToolPartIndex(
  parts: ChatMessagePart[],
  name: string,
  stableId: string,
  payload: GatewayEventPayload | undefined,
  phase: 'running' | 'complete'
): number {
  const matchValues = toolPayloadMatchValues(payload)
  const overlaps = (index: number) => hasToolMatchOverlap(matchValues, toolPartMatchValues(parts[index]))

  if (stableId) {
    const stableIndex = parts.findIndex(part => part.type === 'tool-call' && part.toolCallId === stableId)

    if (stableIndex >= 0) {
      return stableIndex
    }

    // Some live streams start without an id, then complete with one. Fall
    // through to pending same-name/context matching so the completion updates
    // the synthetic live row instead of appending a duplicate completed row.
    if (phase === 'running' && !matchValues.length) {
      return -1
    }
  }

  const pendingIndices = parts
    .map((part, index) => ({ part, index }))
    .filter(({ part }) => part.type === 'tool-call' && part.toolName === name && part.result === undefined)
    .map(({ index }) => index)

  if (pendingIndices.length === 0) {
    return -1
  }

  if (matchValues.length) {
    const contextualIndex = pendingIndices.find(overlaps)

    if (contextualIndex !== undefined) {
      return contextualIndex
    }
  }

  if (pendingIndices.length === 1) {
    const [singlePendingIndex] = pendingIndices

    if (phase === 'running' && matchValues.length && !overlaps(singlePendingIndex)) {
      return stableId ? singlePendingIndex : -1
    }

    return singlePendingIndex
  }

  // Completion events without stable IDs frequently arrive after multiple
  // same-name starts (parallel tool calls). Resolve them oldest-first so we
  // don't collapse an entire burst into a single row.
  if (phase === 'complete') {
    return pendingIndices[0]
  }

  if (stableId) {
    return pendingIndices[0]
  }

  // For progress/running events with no stable id, update the most-recent
  // pending same-name tool instead of creating a phantom extra row.
  return pendingIndices.at(-1) ?? -1
}

// Carry todo state across sparse progress payloads: if this todo event lacks
// a `todos` field, fall back to whatever we previously stored on the part.
function carryTodos(payload: GatewayEventPayload | undefined, ...prev: unknown[]): { todos: unknown } | undefined {
  if (payload && Object.hasOwn(payload, 'todos')) {
    const next = parseTodos(payload.todos)

    return next === null ? undefined : { todos: next }
  }

  if (payload?.name !== 'todo') {
    return undefined
  }

  for (const p of prev) {
    const carried = parseTodos(recordFromUnknown(p)?.todos)

    if (carried !== null) {
      return { todos: carried }
    }
  }

  return undefined
}

function toolArgs(payload: GatewayEventPayload | undefined, prevArgs?: unknown): Record<string, unknown> {
  const prev = parseMaybeJsonObject(prevArgs)
  const eventArgs = liveToolArgs(payload)

  return {
    ...prev,
    ...eventArgs,
    ...(payload?.context ? { context: payload.context } : {}),
    ...(payload?.preview ? { preview: payload.preview } : {}),
    ...carryTodos(payload, prevArgs)
  }
}

function toolResult(
  payload: GatewayEventPayload | undefined,
  prevResult?: unknown,
  prevArgs?: unknown
): Record<string, unknown> {
  const parsedResult = parseMaybeJsonObject(payload?.result)

  return {
    ...parsedResult,
    ...(payload?.inline_diff ? { inline_diff: payload.inline_diff } : {}),
    ...(payload?.summary ? { summary: payload.summary } : {}),
    ...(payload?.message ? { message: payload.message } : {}),
    ...(payload?.preview ? { preview: payload.preview } : {}),
    ...(payload?.duration_s !== undefined ? { duration_s: payload.duration_s } : {}),
    ...carryTodos(payload, prevResult, prevArgs),
    ...(payload?.error ? { error: payload.error } : {})
  }
}

export function upsertToolPart(
  parts: ChatMessagePart[],
  payload: GatewayEventPayload | undefined,
  phase: 'running' | 'complete'
): ChatMessagePart[] {
  const stableId = toolId(payload)
  const name = payload?.name || 'tool'
  const next = [...parts]

  const index = findToolPartIndex(next, name, stableId, payload, phase)

  const prev = index >= 0 ? next[index] : null
  const prevArgs = prev && 'args' in prev ? prev.args : undefined
  const prevResult = prev && 'result' in prev ? prev.result : undefined
  const args = toolArgs(payload, prevArgs)

  const id =
    stableId ||
    (prev && 'toolCallId' in prev && typeof prev.toolCallId === 'string' ? prev.toolCallId : '') ||
    nextLiveToolId(name)

  const base = {
    type: 'tool-call' as const,
    toolCallId: id,
    toolName: name,
    args: args as never,
    argsText: JSON.stringify(args),
    ...(phase === 'complete' && { result: toolResult(payload, prevResult, prevArgs), isError: Boolean(payload?.error) })
  } satisfies ChatMessagePart

  if (index === -1) {
    return [...next, base]
  }

  next[index] = { ...next[index], ...base }

  return next
}

function recordFromUnknown(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function parseMaybeJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }

  if (typeof value !== 'string' || !value.trim()) {
    return {}
  }

  try {
    const parsed = JSON.parse(value)

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function firstNonEmptyObject(...values: unknown[]): Record<string, unknown> {
  for (const value of values) {
    const parsed = parseMaybeJsonObject(value)

    if (Object.keys(parsed).length > 0) {
      return parsed
    }
  }

  return {}
}

function liveToolArgs(payload: GatewayEventPayload | undefined): Record<string, unknown> {
  const direct = firstNonEmptyObject(payload?.args, payload?.arguments)
  const input = firstNonEmptyObject(payload?.input)
  const fn = recordFromUnknown(input.function)

  const nested = firstNonEmptyObject(
    input.args,
    input.arguments,
    input.parameters,
    input.input,
    fn?.arguments,
    fn?.args,
    fn?.parameters
  )

  return {
    ...input,
    ...nested,
    ...direct
  }
}

function parseStoredToolResult(content: unknown): unknown {
  if (content && typeof content === 'object') {
    return content
  }

  const textContent = textFromUnknown(content)

  if (!textContent.trim()) {
    return ''
  }

  try {
    return JSON.parse(textContent)
  } catch {
    return textContent
  }
}

function toolPartFromStoredCall(call: unknown, fallbackIndex: number): ChatMessagePart {
  const row = recordFromUnknown(call) ?? {}
  const fn = recordFromUnknown(row.function)
  const id = String(row.id || row.tool_call_id || `stored-tool-${fallbackIndex}`)

  const toolName = String(
    row.name || row.tool_name || fn?.name || (recordFromUnknown(row.input)?.name as string | undefined) || 'tool'
  )

  const args = firstNonEmptyObject(fn?.arguments, row.arguments, row.args, row.input)

  return {
    type: 'tool-call',
    toolCallId: id,
    toolName,
    args: args as never,
    argsText: Object.keys(args).length ? JSON.stringify(args) : ''
  }
}

// Locate the stored call a role=tool row belongs to. Exact tool_call_id first;
// when the row carries an id but no call matches it (the persisted assistant
// row can lose per-call ids, e.g. after compaction), fall back to the oldest
// same-name call that is still waiting for a result so the payload lands on
// the real call part instead of appending a duplicate degraded row.
function matchStoredToolPartIndex(
  parts: ChatMessagePart[],
  toolCallId: string | undefined,
  toolName: string
): number {
  if (toolCallId) {
    const byId = parts.findIndex(part => part.type === 'tool-call' && part.toolCallId === toolCallId)

    if (byId >= 0) {
      return byId
    }

    return parts.findIndex(
      part => part.type === 'tool-call' && part.toolName === toolName && part.result === undefined
    )
  }

  return parts.findIndex(part => part.type === 'tool-call' && part.toolName === toolName)
}

function applyStoredToolResult(messages: ChatMessage[], toolMessage: SessionMessage): boolean {
  const toolCallId = toolMessage.tool_call_id || undefined
  const toolName = toolMessage.tool_name || toolMessage.name || 'tool'
  const content = toolMessage.content || toolMessage.text || toolMessage.context || toolMessage.name

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]

    if (message.role !== 'assistant') {
      continue
    }

    const partIndex = matchStoredToolPartIndex(message.parts, toolCallId, toolName)

    if (partIndex < 0) {
      continue
    }

    const parts = [...message.parts]
    const existing = parts[partIndex]
    parts[partIndex] = {
      ...existing,
      result: parseStoredToolResult(content),
      isError: false
    } as ChatMessagePart
    messages[i] = { ...message, parts }

    return true
  }

  return false
}

function applyStoredToolResultToParts(parts: ChatMessagePart[], toolMessage: SessionMessage): ChatMessagePart[] | null {
  const toolCallId = toolMessage.tool_call_id || undefined
  const toolName = toolMessage.tool_name || toolMessage.name || 'tool'
  const content = toolMessage.content || toolMessage.text || toolMessage.context || toolMessage.name

  const partIndex = matchStoredToolPartIndex(parts, toolCallId, toolName)

  if (partIndex < 0) {
    return null
  }

  const next = [...parts]
  const existing = next[partIndex]
  next[partIndex] = {
    ...existing,
    result: parseStoredToolResult(content),
    isError: false
  } as ChatMessagePart

  return next
}

function storedToolMessagePart(toolMessage: SessionMessage, fallbackIndex: number): ChatMessagePart {
  const name = toolMessage.tool_name || toolMessage.name || 'tool'
  const context = textFromUnknown(toolMessage.context || toolMessage.text || toolMessage.content || '')
  const args = context ? { context } : {}

  // The stored row carries the tool's full result payload (usually a JSON
  // string). Parse it so a transcript rebuild that lost the assistant
  // tool_calls row (compaction / rewind) still surfaces the real structured
  // card — intent/route/briefing on `plobi_secretary_ask` — instead of a
  // `{context: "<raw json>"}` wrapper that renders like an empty result.
  const parsed = parseStoredToolResult(toolMessage.content || toolMessage.text || toolMessage.context)
  const parsedRecord = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  const result = parsedRecord && Object.keys(parsedRecord).length > 0 ? parsedRecord : context ? { context } : {}

  return {
    type: 'tool-call',
    toolCallId: toolMessage.tool_call_id || `stored-tool-message-${fallbackIndex}`,
    toolName: name,
    args: args as never,
    argsText: Object.keys(args).length ? JSON.stringify(args) : '',
    result,
    isError: false
  }
}

function withUniqueToolCallIds(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>()

  return messages.map(message => {
    let changed = false

    const parts = message.parts.map((part, index) => {
      if (part.type !== 'tool-call') {
        return part
      }

      const id = part.toolCallId || `${message.id}-tool-${index}`

      if (!seen.has(id)) {
        seen.add(id)

        if (part.toolCallId) {
          return part
        }

        changed = true

        return { ...part, toolCallId: id } as ChatMessagePart
      }

      changed = true
      const uniqueId = `${id}-${message.id}-${index}`
      seen.add(uniqueId)

      return { ...part, toolCallId: uniqueId } as ChatMessagePart
    })

    return changed ? { ...message, parts } : message
  })
}

export function toChatMessages(messages: SessionMessage[]): ChatMessage[] {
  const result: ChatMessage[] = []
  let pendingToolParts: ChatMessagePart[] = []
  let pendingToolTimestamp: number | undefined
  let activeAssistantIndex: null | number = null

  // 引用条（裁定 196 ④）：先建一份 id→原始行，后面每条看一眼 `reply_to` 指向谁。
  const rawById = new Map<string, SessionMessage>()

  for (const row of messages) {
    const rawId = (row as { id?: unknown }).id

    if (rawId !== undefined && rawId !== null) {
      rawById.set(String(rawId), row)
    }
  }

  const clearPendingTools = () => {
    pendingToolParts = []
    pendingToolTimestamp = undefined
  }

  const appendPartsToActiveAssistant = (parts: ChatMessagePart[], timestamp?: number): boolean => {
    if (activeAssistantIndex === null) {
      return false
    }

    const active = result[activeAssistantIndex]

    if (!active || active.role !== 'assistant') {
      activeAssistantIndex = null

      return false
    }

    active.parts = [...active.parts, ...parts]
    active.timestamp = timestamp ?? active.timestamp

    return true
  }

  const flushPendingTools = (index: number) => {
    if (!pendingToolParts.length) {
      return
    }

    if (!appendPartsToActiveAssistant(pendingToolParts, pendingToolTimestamp)) {
      result.push({
        id: `${pendingToolTimestamp || Date.now()}-${index}-tools`,
        role: 'assistant',
        parts: pendingToolParts,
        timestamp: pendingToolTimestamp
      })
      activeAssistantIndex = result.length - 1
    }

    clearPendingTools()
  }

  messages.forEach((message, index) => {
    if (message.role === 'tool') {
      const updatedPendingToolParts = applyStoredToolResultToParts(pendingToolParts, message)

      if (updatedPendingToolParts) {
        pendingToolParts = updatedPendingToolParts

        return
      }

      if (applyStoredToolResult(result, message)) {
        return
      }

      pendingToolParts = [...pendingToolParts, storedToolMessagePart(message, index)]
      pendingToolTimestamp ??= message.timestamp

      return
    }

    const content = message.content || message.text || message.context || message.name
    const displayContent = displayContentForMessage(message.role, content)
    const parts: ChatMessagePart[] = []

    const reasoning =
      message.reasoning ||
      message.reasoning_content ||
      (typeof message.reasoning_details === 'string' ? message.reasoning_details : '')

    const hasCompactionSummary =
      isCompactionSummaryText(reasoning) || isCompactionSummaryText(displayContent)

    if (hasCompactionSummary) {
      const prev = result[result.length - 1]

      const alreadyNoted =
        prev?.role === 'system' &&
        prev.parts.some(part => part.type === 'text' && part.text === COMPACTION_DONE_TOKEN)

      if (!alreadyNoted) {
        flushPendingTools(index)
        activeAssistantIndex = null
        result.push({
          id: `compaction-done-${index}`,
          parts: [textPart(COMPACTION_DONE_TOKEN)],
          role: 'system',
          timestamp: message.timestamp
        })
      }
    }

    if (reasoning && message.role === 'assistant' && !isCompactionSummaryText(reasoning)) {
      parts.push(reasoningPart(reasoning))
    }

    if (displayContent && !isCompactionSummaryText(displayContent)) {
      parts.push(message.role === 'assistant' ? assistantTextPart(displayContent) : textPart(displayContent))
    }

    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      parts.push(...message.tool_calls.map((call, callIndex) => toolPartFromStoredCall(call, callIndex)))
    }

    if (!parts.length) {
      if (message.role !== 'assistant') {
        flushPendingTools(index)
        activeAssistantIndex = null
      }

      return
    }

    const isToolOnlyAssistant =
      message.role === 'assistant' && parts.length > 0 && parts.every(part => part.type === 'tool-call')

    if (isToolOnlyAssistant) {
      pendingToolParts = [...pendingToolParts, ...parts]
      pendingToolTimestamp ??= message.timestamp

      return
    }

    if (message.role === 'assistant') {
      if (pendingToolParts.length) {
        if (!appendPartsToActiveAssistant(pendingToolParts, message.timestamp ?? pendingToolTimestamp)) {
          parts.unshift(...pendingToolParts)
        }

        clearPendingTools()
      }

      const activeAssistant =
        activeAssistantIndex !== null && result[activeAssistantIndex]?.role === 'assistant'
          ? result[activeAssistantIndex]
          : null

      const currentHasToolCall = parts.some(part => part.type === 'tool-call')
      const activeHasToolCall = Boolean(activeAssistant?.parts.some(part => part.type === 'tool-call'))

      if (activeAssistant && (currentHasToolCall || activeHasToolCall)) {
        activeAssistant.parts = [...activeAssistant.parts, ...parts]
        activeAssistant.timestamp = message.timestamp ?? activeAssistant.timestamp

        return
      }
    } else {
      flushPendingTools(index)
    }

    // `kind` 是 10-24 才加的列（裁定 196/201）；老后端/老行没有它，读的时候按可选。
    const messageKind = (message as { kind?: unknown }).kind
    // 引用（裁定 196 ④）：这一条在回哪几条 ⇒ 那几条的预览（11-19 起可多个）。
    const quotes = quotedPreviews((message as { reply_to?: unknown }).reply_to, rawById)
    // 富文本正文（裁定 2026-12-03）：发出去那一刻带 chip 的原文。有它就能按用户
    // 摆的位置渲染引用块/附件；没有（老消息、纯文本）就回落成「引用条在前」。
    const rawRichBody = (message as { rich_body?: unknown }).rich_body
    const richBody = typeof rawRichBody === 'string' && rawRichBody.trim() ? rawRichBody : null

    result.push({
      id: `${message.timestamp || Date.now()}-${index}-${message.role}`,
      role: message.role,
      parts,
      timestamp: message.timestamp,
      // 渲染层（时间分隔头、助手消息那一刻的小字）读的是 `createdAt`；
      // 库里存的是 epoch 秒（可能带小数），这里只做一次换算。
      ...(typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)
        ? { createdAt: new Date(message.timestamp * 1000) }
        : {}),
      // 只有 user 行带发起方；`null` 也要带（那是"这条没记"，不是"没有这一格"）。
      ...(message.role === 'user' &&
      (message.asked_by !== undefined || messageKind !== undefined || quotes.length > 0 || richBody !== null)
        ? { metadata: { custom: { askedBy: message.asked_by, kind: messageKind, quotes, richBody } } }
        : {})
    })

    activeAssistantIndex = message.role === 'assistant' ? result.length - 1 : null
  })
  flushPendingTools(messages.length)

  const withoutGeneratedImageEchoes = result.map(message =>
    message.role === 'assistant' ? { ...message, parts: dedupeGeneratedImageEchoesInParts(message.parts) } : message
  )

  return withUniqueToolCallIds(
    withoutGeneratedImageEchoes.filter(m => chatMessageText(m).trim() || m.parts.some(part => part.type !== 'text'))
  )
}

export function preserveLocalAssistantErrors(
  nextMessages: ChatMessage[],
  currentMessages: ChatMessage[]
): ChatMessage[] {
  const localById = new Map(currentMessages.map(message => [message.id, message]))

  const mergedNextMessages = nextMessages.map(message => {
    if (message.role !== 'assistant' || message.error || message.hidden) {
      return message
    }

    const local = localById.get(message.id)

    if (!local || local.role !== 'assistant' || !local.error || local.hidden) {
      return message
    }

    return {
      ...message,
      error: local.error,
      pending: false
    }
  })

  const existingIds = new Set(mergedNextMessages.map(message => message.id))
  const preserveIds = new Set<string>()
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim()
  const tailUserInNext = [...mergedNextMessages].reverse().find(message => message.role === 'user' && !message.hidden)
  const tailUserText = tailUserInNext ? normalize(chatMessageText(tailUserInNext)) : ''
  const tailUserRefs = tailUserInNext ? (tailUserInNext.attachmentRefs ?? []).join('\n') : ''

  const matchesTailUserInNext = (candidate: ChatMessage) =>
    Boolean(tailUserInNext) &&
    normalize(chatMessageText(candidate)) === tailUserText &&
    (candidate.attachmentRefs ?? []).join('\n') === tailUserRefs

  for (let index = 0; index < currentMessages.length; index += 1) {
    const message = currentMessages[index]

    if (message.role !== 'assistant' || !message.error || message.hidden || existingIds.has(message.id)) {
      continue
    }

    preserveIds.add(message.id)

    for (let probe = index - 1; probe >= 0; probe -= 1) {
      const candidate = currentMessages[probe]

      if (candidate.hidden) {
        continue
      }

      if (candidate.role === 'user' && !existingIds.has(candidate.id) && !matchesTailUserInNext(candidate)) {
        preserveIds.add(candidate.id)
      }

      break
    }
  }

  if (preserveIds.size === 0) {
    return mergedNextMessages
  }

  const preserved = currentMessages
    .filter(message => preserveIds.has(message.id))
    .map(message => ({ ...message, pending: false }))

  return [...mergedNextMessages, ...preserved]
}

export function branchGroupForUser(userMessage: ChatMessage): string {
  return `branch:${userMessage.id}`
}
