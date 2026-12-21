import {
  type GatewayEvent,
  GatewayReauthRequiredError,
  HttpSseGatewayClient,
  normalizeGatewayHttpTarget,
  resolveGatewayHttpTarget,
  translateRuntimeEventToGatewayEvent
} from '@plobi/shared'
import { describe, expect, it, vi } from 'vitest'

describe('normalizeGatewayHttpTarget & resolveGatewayHttpTarget', () => {
  it('normalizes legacy ws/wss URLs and extracts auth tokens', () => {
    expect(normalizeGatewayHttpTarget('wss://example.com/sub/api/ws?token=abc')).toEqual({
      baseUrl: 'https://example.com/sub',
      token: 'abc'
    })
    expect(normalizeGatewayHttpTarget('http://127.0.0.1:8765/')).toEqual({
      baseUrl: 'http://127.0.0.1:8765'
    })
  })

  it('throws GatewayReauthRequiredError when oauth ticket refresh fails', async () => {
    await expect(
      resolveGatewayHttpTarget(
        { getGatewayWsUrl: async () => Promise.reject(new Error('expired')) },
        { authMode: 'oauth', baseUrl: 'https://remote.example.com' }
      )
    ).rejects.toBeInstanceOf(GatewayReauthRequiredError)
  })
})

describe('translateRuntimeEventToGatewayEvent', () => {
  it('maps Rust RuntimeEvent frames onto desktop GatewayEvent names', () => {
    expect(
      translateRuntimeEventToGatewayEvent('sess-1', {
        type: 'turn_start',
        session_id: 'sess-1'
      })
    ).toEqual({ type: 'message.start', session_id: 'sess-1' })

    expect(
      translateRuntimeEventToGatewayEvent('sess-1', {
        type: 'text_delta',
        text: '你好'
      })
    ).toEqual({ type: 'message.delta', session_id: 'sess-1', payload: { text: '你好' } })

    expect(
      translateRuntimeEventToGatewayEvent('sess-1', {
        type: 'tool_start',
        id: 'tc_1',
        name: 'read_file',
        arguments: { path: 'a.txt' }
      })
    ).toEqual({
      type: 'tool.start',
      session_id: 'sess-1',
      payload: { id: 'tc_1', call_id: 'tc_1', name: 'read_file', tool: 'read_file', arguments: { path: 'a.txt' } }
    })

    expect(
      translateRuntimeEventToGatewayEvent('sess-1', {
        type: 'turn_done',
        outcome: { session_id: 'sess-1', final_text: 'done', total_usage: { input_tokens: 10, output_tokens: 5 } }
      })
    ).toEqual({
      type: 'message.complete',
      session_id: 'sess-1',
      payload: { text: 'done', usage: { input_tokens: 10, output_tokens: 5, input: 10, output: 5, total: 15 } }
    })
  })
})

describe('HttpSseGatewayClient', () => {
  it('connects over HTTP+SSE, streams chunked events, and routes RPC methods to REST', async () => {
    const calls: Array<{ headers: Record<string, string>; method: string; url: string; body?: string }> = []
    const events: GatewayEvent[] = []

    const enc = new TextEncoder()

    const sseChunks = [
      ': connected\n\n',
      'event: session_event\ndata: {"session_id":"s1","event":{"type":"turn_start","session_id":"s1"}}\n\n',
      'event: session_event\ndata: {"session_id":"s1","event":{"type":"text_delta"',
      ',"text":"hello rust"}}\n\n'
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = (init?.headers as Record<string, string>) ?? {}
      calls.push({ url, method, headers, body: typeof init?.body === 'string' ? init.body : undefined })

      if (url.endsWith('/api/status')) {
        return new Response(JSON.stringify({ ok: true, engine: 'rust' }), { status: 200 })
      }

      if (url.endsWith('/api/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of sseChunks) {
              controller.enqueue(enc.encode(chunk))
            }
          }
        })

        return new Response(stream, { status: 200 })
      }

      if (url.endsWith('/api/chat/submit')) {
        return new Response(JSON.stringify({ status: 'accepted', session_id: 's1' }), { status: 202 })
      }

      if (url.endsWith('/api/setup/status')) {
        return new Response(JSON.stringify({ ok: true, provider_configured: true }), { status: 200 })
      }

      if (url.endsWith('/api/sessions/s1/cwd')) {
        return new Response(JSON.stringify({ ok: true, cwd: '/tmp/ws' }), { status: 200 })
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const client = new HttpSseGatewayClient({ fetchImpl: fetchMock as unknown as typeof fetch })
    client.onEvent(ev => events.push(ev))

    await client.connect({ baseUrl: 'http://127.0.0.1:9999', token: 'secret-tok' })
    expect(client.connectionState).toBe('open')

    // Give background SSE pump a microtask to drain buffered chunks.
    await new Promise(r => setTimeout(r, 10))
    expect(events.some(e => e.type === 'gateway.ready')).toBe(true)
    expect(events.some(e => e.type === 'message.start' && e.session_id === 's1')).toBe(true)
    expect(events.some(e => e.type === 'message.delta' && (e.payload as { text?: string })?.text === 'hello rust')).toBe(
      true
    )

    const submitAck = await client.request<{ status: string }>('prompt.submit', {
      session_id: 's1',
      text: 'hi'
    })

    expect(submitAck.status).toBe('accepted')

    const setup = await client.request<{ provider_configured: boolean }>('setup.status')
    expect(setup.provider_configured).toBe(true)

    const cwdRes = await client.request<{ ok: boolean }>('session.cwd.set', { session_id: 's1', cwd: '/tmp/ws' })
    expect(cwdRes.ok).toBe(true)

    await client.request('session.steer', { session_id: 's1', text: 'nudge gently' })
    const steerCall = calls.find(c => c.url.endsWith('/api/chat/steer'))
    expect(steerCall?.method).toBe('POST')
    expect(steerCall?.body).toBe(JSON.stringify({ session_id: 's1', text: 'nudge gently' }))

    await client.request('config.set', {
      key: 'model',
      session_id: 's1',
      value: 'deepseek-v4.1-flash --provider custom:magpie --session'
    })
    const modelSetCall = calls.find(c => c.url.endsWith('/api/model/set'))
    expect(modelSetCall?.body).toBe(JSON.stringify({ model: 'deepseek-v4.1-flash', provider: 'custom:magpie' }))

    await client.request('devices.list')
    await client.request('devices.pair', { name: 'MacBook', host: '127.0.0.1' })
    await client.request('devices.set_scopes', { device_id: 'd1', scopes: { agent_config: true } })
    await client.request('devices.sync', { device_id: 'd1' })
    expect(calls.some(c => c.method === 'GET' && c.url.endsWith('/api/devices'))).toBe(true)
    expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/api/devices/pair'))).toBe(true)
    expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/api/devices/scopes'))).toBe(true)
    expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/api/devices/sync'))).toBe(true)

    // Read-only unmigrated RPCs degrade cleanly without throwing
    await expect(client.request('process.list')).resolves.toEqual({ processes: [] })
    await expect(client.request('unknown.mutating.method')).rejects.toThrow(/not yet migrated/i)

    // Auth headers propagated on every request
    expect(calls[0]?.headers.Authorization).toBe('Bearer secret-tok')
    expect(calls[0]?.headers['X-Plobi-Session-Token']).toBe('secret-tok')

    client.close()
    expect(client.connectionState).toBe('closed')
  })
})
