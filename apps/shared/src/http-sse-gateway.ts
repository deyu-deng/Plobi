import type { ConnectionState, GatewayEvent, GatewayEventName } from './json-rpc-gateway'
import { type GatewayAuthMode, GatewayReauthRequiredError, type ResolveGatewayWsUrlDeps } from './websocket-url'

export interface HttpGatewayTarget {
  baseUrl: string
  token?: string
}

export interface HttpGatewayConnectionInput {
  authMode?: GatewayAuthMode | null
  baseUrl?: string | null
  profile?: null | string
  token?: string | null
  wsUrl?: string | null
}

export type GatewayTargetInput = string | HttpGatewayConnectionInput

export interface HttpSseGatewayClientOptions {
  closedErrorMessage?: string
  connectErrorMessage?: string
  connectTimeoutMs?: number
  fetchImpl?: typeof fetch
  notConnectedErrorMessage?: string
  requestTimeoutMs?: number
}

const ANY = '*'
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000

const NOOP_READ_RESPONSES: Record<string, () => unknown> = {
  'commands.catalog': () => ({ commands: [] }),
  'complete.path': () => ({ items: [] }),
  'complete.slash': () => ({ items: [] }),
  'handoff.state': () => ({ active: false }),
  'magpie.import_scan': () => ({ sources: [] }),
  'pet.info': () => ({ enabled: false, pets: [] }),
  'pet.info.meta': () => ({ enabled: false, pets: [] }),
  'process.list': () => ({ processes: [] })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function enc(segment: string): string {
  return encodeURIComponent(segment)
}

/**
 * Parses a legacy CLI-style `/model` switch value such as
 * `"deepseek-v4.1-flash --provider custom:magpie --session"`
 * into structured `{ model, provider }` fields without leaking flags into `model`.
 */
export function parseModelSwitchValue(raw: string): { model: string; provider?: string } {
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  const modelParts: string[] = []
  let provider: string | undefined

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!

    if (token === '--session' || token === '--persist') {
      continue
    }

    if (token === '--provider') {
      const next = tokens[i + 1]

      if (next) {
        provider = next
        i += 1
      }

      continue
    }

    if (token.startsWith('--provider=')) {
      const value = token.slice('--provider='.length).trim()

      if (value) {
        provider = value
      }

      continue
    }

    modelParts.push(token)
  }

  const model = modelParts.join(' ').trim()

  return provider ? { model, provider } : { model }
}

function mintClientSessionId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

  return `desktop-${rand}`
}

/**
 * Normalizes a string URL (http/https or legacy ws/wss `/api/ws`) or connection object
 * into `{ baseUrl, token }` for direct Rust HTTP + SSE requests.
 */
export function normalizeGatewayHttpTarget(input: GatewayTargetInput): HttpGatewayTarget {
  if (typeof input === 'string') {
    const raw = input.trim()

    if (!raw) {
      throw new Error('Gateway URL is empty')
    }

    let parsed: URL

    try {
      parsed = new URL(raw)
    } catch {
      return { baseUrl: raw.replace(/\/+$/, '') }
    }

    if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:'
    } else if (parsed.protocol === 'wss:') {
      parsed.protocol = 'https:'
    }

    const queryToken = parsed.searchParams.get('token') || parsed.searchParams.get('ticket') || undefined
    parsed.search = ''
    parsed.hash = ''
    const cleanPath = parsed.pathname.replace(/\/api\/ws\/?$/, '').replace(/\/+$/, '')
    parsed.pathname = cleanPath || '/'

    return {
      baseUrl: parsed.toString().replace(/\/+$/, ''),
      ...(queryToken ? { token: queryToken } : {})
    }
  }

  const base = str(input.baseUrl).trim().replace(/\/+$/, '')
  const explicitToken = str(input.token).trim() || undefined

  if (base) {
    return {
      baseUrl: base,
      ...(explicitToken ? { token: explicitToken } : {})
    }
  }

  const wsUrl = str(input.wsUrl).trim()

  if (wsUrl) {
    const parsed = normalizeGatewayHttpTarget(wsUrl)

    return {
      baseUrl: parsed.baseUrl,
      ...(explicitToken ?? parsed.token ? { token: explicitToken ?? parsed.token } : {})
    }
  }

  throw new Error('Gateway connection has neither baseUrl nor wsUrl')
}

/**
 * Resolves HTTP + SSE connection credentials for the active desktop connection.
 * Preserves OAuth ticket refresh checks when connecting to an OAuth-gated remote gateway.
 */
export async function resolveGatewayHttpTarget(
  deps: ResolveGatewayWsUrlDeps,
  conn: HttpGatewayConnectionInput
): Promise<HttpGatewayTarget> {
  if (conn.authMode === 'oauth') {
    if (!deps.getGatewayWsUrl) {
      throw new GatewayReauthRequiredError(
        'Your remote gateway session needs to be refreshed. Open Settings -> Gateway and click "Sign in" again.'
      )
    }

    try {
      const wsUrl = await deps.getGatewayWsUrl(conn.profile ?? null)
      const fromWs = normalizeGatewayHttpTarget(wsUrl)
      const explicitBase = str(conn.baseUrl).trim().replace(/\/+$/, '')
      const explicitToken = str(conn.token).trim() || undefined

      return {
        baseUrl: explicitBase || fromWs.baseUrl,
        ...(explicitToken ?? fromWs.token ? { token: explicitToken ?? fromWs.token } : {})
      }
    } catch (error) {
      throw new GatewayReauthRequiredError(
        'Your remote gateway session has expired. Open Settings -> Gateway and click "Sign in" again.',
        { cause: error }
      )
    }
  }

  return normalizeGatewayHttpTarget(conn)
}

function mapUsagePayload(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) {
    return {}
  }

  const input = typeof raw.input_tokens === 'number' ? raw.input_tokens : typeof raw.input === 'number' ? raw.input : 0
  const output =
    typeof raw.output_tokens === 'number' ? raw.output_tokens : typeof raw.output === 'number' ? raw.output : 0

  return {
    ...raw,
    input,
    output,
    total: input + output
  }
}

/** Translates a Rust `RuntimeEvent` (or `BroadcastEnvelope`) into a desktop `GatewayEvent`. */
export function translateRuntimeEventToGatewayEvent(sessionId: string, raw: unknown): GatewayEvent | null {
  if (!isRecord(raw)) {
    return null
  }

  const type = str(raw.type)

  switch (type) {
    case 'turn_start':
      return { session_id: str(raw.session_id, sessionId), type: 'message.start' }
    case 'text_delta':
      return { payload: { text: str(raw.text) }, session_id: sessionId, type: 'message.delta' }
    case 'reasoning_delta':
      return { payload: { text: str(raw.text) }, session_id: sessionId, type: 'reasoning.delta' }
    case 'tool_start':
      return {
        payload: {
          arguments: raw.arguments,
          call_id: raw.id,
          id: raw.id,
          name: raw.name,
          tool: raw.name
        },
        session_id: sessionId,
        type: 'tool.start'
      }
    case 'tool_result':
      return {
        payload: {
          call_id: raw.id,
          id: raw.id,
          name: raw.name,
          ok: raw.ok,
          output: raw.output,
          result: raw.output,
          tool: raw.name
        },
        session_id: sessionId,
        type: 'tool.complete'
      }
    case 'usage':
      return {
        payload: { usage: mapUsagePayload(raw.usage) },
        session_id: sessionId,
        type: 'session.info'
      }
    case 'turn_done': {
      const outcome = isRecord(raw.outcome) ? raw.outcome : {}

      return {
        payload: {
          text: str(outcome.final_text),
          usage: mapUsagePayload(outcome.total_usage)
        },
        session_id: str(outcome.session_id, sessionId),
        type: 'message.complete'
      }
    }
    case 'error': {
      const message = str(raw.message, 'Plobi turn failed')

      return {
        payload: { error: message, message },
        session_id: sessionId,
        type: 'error'
      }
    }
    case 'interaction_request': {
      const kind = str(raw.kind)
      const eventName: GatewayEventName =
        kind === 'clarify'
          ? 'clarify.request'
          : kind === 'sudo'
            ? 'sudo.request'
            : kind === 'secret'
              ? 'secret.request'
              : 'approval.request'
      const inner = isRecord(raw.payload) ? raw.payload : {}

      return {
        payload: { ...inner, kind, request_id: raw.request_id },
        session_id: sessionId,
        type: eventName
      }
    }
    case 'session_info':
      return {
        payload: isRecord(raw.payload) ? raw.payload : {},
        session_id: sessionId,
        type: 'session.info'
      }
    default:
      return type ? { payload: raw, session_id: sessionId, type } : null
  }
}

function authHeaders(token?: string): Record<string, string> {
  if (!token) {
    return {}
  }

  return {
    Authorization: `Bearer ${token}`,
    'X-Plobi-Session-Token': token
  }
}

function parseSseBlock(block: string): { data: string; event: string } | null {
  let eventName = 'message'
  const dataLines: string[] = []

  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(':')) {
      continue
    }

    if (rawLine.startsWith('event:')) {
      eventName = rawLine.slice(6).trim()
    } else if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice(5).trimStart())
    }
  }

  if (dataLines.length === 0) {
    return null
  }

  return { data: dataLines.join('\n'), event: eventName }
}

/**
 * HTTP + SSE gateway client targeting the Rust `plobi` gateway (`crates/gateway`).
 * Exposes the same event/state/request contract used across `apps/desktop`.
 */
export class HttpSseGatewayClient {
  private target: HttpGatewayTarget | null = null
  private state: ConnectionState = 'idle'
  private sseAbort: AbortController | null = null
  private readonly eventHandlers = new Map<string, Set<(event: GatewayEvent) => void>>()
  private readonly stateHandlers = new Set<(state: ConnectionState) => void>()
  private readonly options: Required<Omit<HttpSseGatewayClientOptions, 'fetchImpl'>> &
    Pick<HttpSseGatewayClientOptions, 'fetchImpl'>

  constructor(options: HttpSseGatewayClientOptions = {}) {
    this.options = {
      closedErrorMessage: options.closedErrorMessage ?? 'Plobi gateway connection closed',
      connectErrorMessage: options.connectErrorMessage ?? 'Could not connect to Plobi gateway',
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      fetchImpl: options.fetchImpl,
      notConnectedErrorMessage: options.notConnectedErrorMessage ?? 'Plobi gateway is not connected',
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    }
  }

  get connectionState(): ConnectionState {
    return this.state
  }

  private getFetch(): typeof fetch {
    return this.options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  async connect(input: GatewayTargetInput): Promise<void> {
    if (this.state === 'open' || this.state === 'connecting') {
      return
    }

    const target = normalizeGatewayHttpTarget(input)
    this.setState('connecting')
    this.sseAbort?.abort()
    const controller = new AbortController()
    this.sseAbort = controller

    const fetchFn = this.getFetch()
    const connectAbort = new AbortController()
    const onAbort = () => connectAbort.abort()
    controller.signal.addEventListener('abort', onAbort, { once: true })
    const timer =
      this.options.connectTimeoutMs > 0
        ? setTimeout(() => connectAbort.abort(), this.options.connectTimeoutMs)
        : undefined

    try {
      const statusResp = await fetchFn(`${target.baseUrl}/api/status`, {
        headers: authHeaders(target.token),
        method: 'GET',
        signal: connectAbort.signal
      })

      if (!statusResp.ok) {
        throw new Error(`${this.options.connectErrorMessage} (HTTP ${statusResp.status})`)
      }

      const eventsResp = await fetchFn(`${target.baseUrl}/api/events`, {
        headers: {
          Accept: 'text/event-stream',
          ...authHeaders(target.token)
        },
        method: 'GET',
        signal: controller.signal
      })

      if (!eventsResp.ok) {
        throw new Error(`${this.options.connectErrorMessage} (events HTTP ${eventsResp.status})`)
      }

      this.target = target
      this.setState('open')
      this.dispatchEvent({ type: 'gateway.ready' })

      if (eventsResp.body) {
        void this.pumpSseStream(eventsResp.body, controller)
      }
    } catch (error) {
      if (this.sseAbort === controller) {
        this.sseAbort = null
      }

      this.target = null
      this.setState('error')
      throw error instanceof Error ? error : new Error(this.options.connectErrorMessage)
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }

      controller.signal.removeEventListener('abort', onAbort)
    }
  }

  close(): void {
    const controller = this.sseAbort
    this.sseAbort = null
    this.target = null

    if (controller) {
      controller.abort()
    }

    this.setState('closed')
  }

  on<P = unknown>(type: GatewayEventName, handler: (event: GatewayEvent<P>) => void): () => void {
    let handlers = this.eventHandlers.get(type)

    if (!handlers) {
      handlers = new Set()
      this.eventHandlers.set(type, handlers)
    }

    handlers.add(handler as (event: GatewayEvent) => void)

    return () => handlers?.delete(handler as (event: GatewayEvent) => void)
  }

  onAny(handler: (event: GatewayEvent) => void): () => void {
    return this.on(ANY as GatewayEventName, handler)
  }

  onEvent(handler: (event: GatewayEvent) => void): () => void {
    return this.onAny(handler)
  }

  onState(handler: (state: ConnectionState) => void): () => void {
    this.stateHandlers.add(handler)
    handler(this.state)

    return () => this.stateHandlers.delete(handler)
  }

  async request<T>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.options.requestTimeoutMs,
    signal?: AbortSignal
  ): Promise<T> {
    if (!this.target || this.state !== 'open') {
      throw new Error(this.options.notConnectedErrorMessage)
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const noopFactory = NOOP_READ_RESPONSES[method]

    if (noopFactory) {
      return noopFactory() as T
    }

    const httpCall = <R>(path: string, init: { body?: unknown; method?: string } = {}) =>
      this.httpJson<R>(this.target!, path, init, timeoutMs, signal, method)

    switch (method) {
      case 'prompt.submit': {
        const message = str(params.text) || str(params.message)
        const agentId = str(params.agent) || str(params.agent_id) || 'default'

        return (await httpCall('/api/chat/submit', {
          body: {
            agent_id: agentId,
            message,
            ...(params.session_id ? { session_id: params.session_id } : {}),
            ...(params.model ? { model: params.model } : {}),
            ...(params.provider ? { provider: params.provider } : {}),
            ...(params.cwd ? { workspace_root: params.cwd } : {})
          },
          method: 'POST'
        })) as T
      }
      case 'session.interrupt':
        return (await httpCall('/api/chat/interrupt', {
          body: { session_id: str(params.session_id) },
          method: 'POST'
        })) as T
      case 'session.steer':
        return (await httpCall('/api/chat/steer', {
          body: {
            session_id: str(params.session_id),
            text: str(params.text) || str(params.message)
          },
          method: 'POST'
        })) as T
      case 'session.create': {
        const id = str(params.session_id).trim() || mintClientSessionId()
        const agentId = str(params.profile).trim() || str(params.agent_id).trim() || 'default'

        await httpCall('/api/sessions', {
          body: {
            agent_id: agentId,
            cwd: params.cwd ?? null,
            id,
            model: params.model ?? null,
            source: str(params.source, 'desktop')
          },
          method: 'POST'
        })

        return {
          info: {
            ...(params.cwd ? { cwd: params.cwd } : {}),
            ...(params.model ? { model: params.model } : {}),
            ...(params.provider ? { provider: params.provider } : {})
          },
          session_id: id,
          stored_session_id: id
        } as T
      }
      case 'session.resume': {
        const sessionId = str(params.session_id).trim()

        if (!sessionId) {
          throw new Error('session.resume requires session_id')
        }

        const [sessionRes, msgRes] = await Promise.all([
          httpCall<{ session?: Record<string, unknown> }>(`/api/sessions/${enc(sessionId)}`),
          httpCall<{ messages?: unknown[] }>(`/api/sessions/${enc(sessionId)}/messages?limit=200`)
        ])
        const session = sessionRes.session ?? {}

        return {
          info: {
            ...(session.agent_id ? { agent_id: session.agent_id } : {}),
            ...(session.cwd ? { cwd: session.cwd } : {}),
            ...(session.git_branch ? { branch: session.git_branch } : {}),
            ...(session.model ? { model: session.model } : {})
          },
          messages: msgRes.messages ?? [],
          running: false,
          session_id: str(session.id, sessionId),
          stored_session_id: str(session.id, sessionId)
        } as T
      }
      case 'session.close': {
        const sessionId = str(params.session_id).trim()

        if (!sessionId) {
          return { ok: true } as T
        }

        return (await httpCall(`/api/sessions/${enc(sessionId)}/end`, {
          body: { reason: str(params.reason, 'closed') },
          method: 'POST'
        })) as T
      }
      case 'session.title': {
        const sessionId = str(params.session_id).trim()

        if (typeof params.title === 'string') {
          return (await httpCall(`/api/sessions/${enc(sessionId)}/title`, {
            body: { title: params.title },
            method: 'POST'
          })) as T
        }

        const res = await httpCall<{ session?: { title?: string } }>(`/api/sessions/${enc(sessionId)}`)

        return { title: res.session?.title ?? '' } as T
      }
      case 'session.cwd.set': {
        const sessionId = str(params.session_id).trim()

        return (await httpCall(`/api/sessions/${enc(sessionId)}/cwd`, {
          body: { cwd: str(params.cwd) },
          method: 'POST'
        })) as T
      }
      case 'session.usage':
      case 'session.context_breakdown': {
        const sessionId = str(params.session_id).trim()
        const res = await httpCall<{ session?: Record<string, unknown> }>(`/api/sessions/${enc(sessionId)}`)
        const s = res.session ?? {}
        const input = typeof s.input_tokens === 'number' ? s.input_tokens : 0
        const output = typeof s.output_tokens === 'number' ? s.output_tokens : 0

        return {
          calls: typeof s.api_call_count === 'number' ? s.api_call_count : 0,
          input,
          output,
          total: input + output,
          total_tokens: input + output
        } as T
      }
      case 'config.get':
        return await httpCall<T>('/api/config')
      case 'config.set': {
        const key = str(params.key).trim()

        if (key === 'model' && typeof params.value === 'string' && params.value.trim()) {
          const parsed = parseModelSwitchValue(params.value)
          const explicitProvider =
            typeof params.provider === 'string' && params.provider.trim() ? params.provider.trim() : undefined
          const provider = explicitProvider ?? parsed.provider

          return (await httpCall('/api/model/set', {
            body: {
              model: parsed.model,
              ...(provider ? { provider } : {})
            },
            method: 'POST'
          })) as T
        }

        if (key) {
          return (await httpCall('/api/config', {
            body: { config: { [key]: params.value } },
            method: 'PUT'
          })) as T
        }

        return (await httpCall('/api/config', {
          body: { config: params },
          method: 'PUT'
        })) as T
      }
      case 'model.options':
        return await httpCall<T>('/api/model/options')
      case 'reload.env':
        return (await httpCall('/api/reload/env', { body: {}, method: 'POST' })) as T
      case 'reload.mcp':
        return (await httpCall('/api/reload/mcp', { body: {}, method: 'POST' })) as T
      case 'setup.status':
        return await httpCall<T>('/api/setup/status')
      case 'setup.runtime_check': {
        const provider = str(params.provider).trim()
        const qs = provider ? `?provider=${enc(provider)}` : ''

        return await httpCall<T>(`/api/setup/runtime-check${qs}`)
      }
      case 'approval.respond':
        return (await httpCall('/api/approval/respond', { body: params, method: 'POST' })) as T
      case 'clarify.respond':
        return (await httpCall('/api/clarify/respond', { body: params, method: 'POST' })) as T
      case 'devices.list':
        return await httpCall<T>('/api/devices')
      case 'devices.pair':
        return (await httpCall('/api/devices/pair', { body: params, method: 'POST' })) as T
      case 'devices.set_scopes':
        return (await httpCall('/api/devices/scopes', { body: params, method: 'POST' })) as T
      case 'devices.sync':
        return (await httpCall('/api/devices/sync', { body: params, method: 'POST' })) as T
      default:
        throw new Error(`Method not yet migrated to Rust HTTP gateway: ${method}`)
    }
  }

  private async httpJson<R>(
    target: HttpGatewayTarget,
    path: string,
    init: { body?: unknown; method?: string },
    timeoutMs: number,
    externalSignal: AbortSignal | undefined,
    label: string
  ): Promise<R> {
    const controller = new AbortController()
    const onExternalAbort = () => controller.abort()

    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }

      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }

    let timedOut = false
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            controller.abort()
          }, timeoutMs)
        : undefined

    try {
      const headers: Record<string, string> = {
        ...authHeaders(target.token)
      }
      let serializedBody: string | undefined

      if (init.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        serializedBody = JSON.stringify(init.body)
      }

      const resp = await this.getFetch()(`${target.baseUrl}${path}`, {
        body: serializedBody,
        headers,
        method: init.method ?? 'GET',
        signal: controller.signal
      })

      const text = await resp.text()
      let parsed: unknown = null

      if (text) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
      }

      if (!resp.ok) {
        const msg =
          isRecord(parsed) && typeof parsed.error === 'string' && parsed.error
            ? parsed.error
            : `HTTP ${resp.status} (${label})`

        throw new Error(msg)
      }

      return (parsed ?? {}) as R
    } catch (error) {
      if (timedOut) {
        throw new Error(`request timed out: ${label}`)
      }

      throw error
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }

      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  private async pumpSseStream(body: ReadableStream<Uint8Array>, controller: AbortController): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      while (true) {
        const { done, value } = await reader.read()

        if (done) {
          break
        }

        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.search(/\r?\n\r?\n/)

        while (boundary !== -1) {
          const match = /\r?\n\r?\n/.exec(buffer.slice(boundary))
          const sepLen = match ? match[0].length : 2
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + sepLen)

          const frame = parseSseBlock(block)

          if (frame) {
            this.handleSseFrame(frame.event, frame.data)
          }

          boundary = buffer.search(/\r?\n\r?\n/)
        }
      }
    } catch {
      if (!controller.signal.aborted && this.sseAbort === controller) {
        this.sseAbort = null
        this.target = null
        this.setState('error')

        return
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }

    if (!controller.signal.aborted && this.sseAbort === controller) {
      this.sseAbort = null
      this.target = null
      this.setState('closed')
    }
  }

  private handleSseFrame(eventName: string, rawData: string): void {
    let parsed: unknown

    try {
      parsed = JSON.parse(rawData)
    } catch {
      return
    }

    if (eventName === 'session_event' && isRecord(parsed) && 'event' in parsed) {
      const sid = str(parsed.session_id)
      const gwEvent = translateRuntimeEventToGatewayEvent(sid, parsed.event)

      if (gwEvent) {
        this.dispatchEvent(gwEvent)
      }

      return
    }

    if (isRecord(parsed) && typeof parsed.type === 'string') {
      const gwEvent = translateRuntimeEventToGatewayEvent(str(parsed.session_id), parsed)

      if (gwEvent) {
        this.dispatchEvent(gwEvent)
      }
    }
  }

  private dispatchEvent(event: GatewayEvent): void {
    for (const handler of this.eventHandlers.get(event.type) ?? []) {
      handler(event)
    }

    for (const handler of this.eventHandlers.get(ANY) ?? []) {
      handler(event)
    }
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) {
      return
    }

    this.state = state

    for (const handler of this.stateHandlers) {
      handler(state)
    }
  }
}
