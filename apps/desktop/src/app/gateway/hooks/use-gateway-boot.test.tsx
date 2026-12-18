import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $desktopBoot } from '@/store/boot'
import { $gatewayState } from '@/store/session'

import { useGatewayBoot } from './use-gateway-boot'

// End-to-end-ish repro of the "remote VPS → stuck on CONNECTING, no Settings"
// bug that drives the REAL useGatewayBoot hook + REAL PlobiGateway (HttpSseGatewayClient)
// through a fake HTTP+SSE fetch transport we fully control.

interface FakeSseStream {
  drop: () => void
  url: string
}

const fakeSse = {
  drops: [] as Array<() => void>,
  instances: [] as FakeSseStream[],
  mode: 'open' as 'fail' | 'open'
}

function createControllableSseFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)

    if (url.endsWith('/api/status')) {
      if (fakeSse.mode === 'fail') {
        throw new Error('ECONNREFUSED')
      }

      return new Response(JSON.stringify({ ok: true, engine: 'rust' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200
      })
    }

    if (url.endsWith('/api/events')) {
      if (fakeSse.mode === 'fail') {
        throw new Error('SSE unavailable')
      }

      let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllerRef = controller
          controller.enqueue(new TextEncoder().encode(': connected\n\n'))
        }
      })

      const drop = () => {
        try {
          controllerRef?.close()
        } catch {
          // ignore already-closed stream
        }
      }

      fakeSse.drops.push(drop)
      fakeSse.instances.push({ drop, url })

      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream' },
        status: 200
      })
    }

    return new Response(JSON.stringify({}), { status: 200 })
  })
}

function fakeDesktop() {
  const conn = {
    authMode: 'token' as const,
    baseUrl: 'https://vps.example.com',
    profile: 'default',
    token: 't',
    wsUrl: 'wss://vps.example.com/api/ws?token=t'
  }

  return {
    getConnection: vi.fn(async () => conn),
    getGatewayWsUrl: vi.fn(async () => conn.wsUrl),
    getBootProgress: vi.fn(async () => ({
      error: null,
      fakeMode: false,
      message: '',
      phase: 'init',
      progress: 0,
      running: true,
      timestamp: Date.now()
    })),
    onBootProgress: vi.fn(() => () => undefined),
    onBackendExit: vi.fn(() => () => undefined),
    onConnectionApplied: vi.fn(() => () => undefined),
    onPowerResume: vi.fn(() => () => undefined),
    onWindowStateChanged: vi.fn(() => () => undefined),
    touchBackend: vi.fn(async () => undefined),
    profile: { get: vi.fn(async () => ({ profile: 'default' })) }
  }
}

function Harness() {
  useGatewayBoot({
    handleGatewayEvent: () => undefined,
    onConnectionReady: () => undefined,
    onGatewayReady: () => undefined,
    refreshPlobiConfig: async () => undefined,
    refreshSessions: async () => undefined
  })

  return null
}

const originalFetch = globalThis.fetch

beforeEach(() => {
  vi.useFakeTimers()
  fakeSse.mode = 'open'
  fakeSse.instances = []
  fakeSse.drops = []
  ;(globalThis as { fetch: unknown }).fetch = createControllableSseFetch()
  ;(window as { plobiDesktop?: unknown }).plobiDesktop = fakeDesktop()
  $gatewayState.set('idle')
  $desktopBoot.set({
    error: null,
    fakeMode: false,
    message: '',
    phase: 'init',
    progress: 0,
    running: true,
    timestamp: Date.now(),
    visible: true
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  ;(globalThis as { fetch: unknown }).fetch = originalFetch
  delete (window as { plobiDesktop?: unknown }).plobiDesktop
})

// Let pending microtasks and zero-delay timers settle.
async function flushAsync() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

// Drive the exponential backoff forward by its full cap so the next scheduled
// reconnect attempt actually runs (1s,2s,4s,8s,15s,15s…). Returns after the
// attempt's async work settles.
async function advanceBackoff() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
}

describe('useGatewayBoot remote reconnect loop (real hook, fake HTTP+SSE)', () => {
  it('INITIAL boot against a dead VPS: getConnection hangs (waitForPlobi) → app sits in the connecting combo, then fails', async () => {
    let rejectConn: (e: Error) => void = () => undefined
    const desktop = fakeDesktop()
    desktop.getConnection = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectConn = reject
        })
    )
    ;(window as { plobiDesktop?: unknown }).plobiDesktop = desktop

    render(<Harness />)
    await flushAsync()

    expect(fakeSse.instances).toHaveLength(0)
    expect($gatewayState.get()).not.toBe('open')
    expect($desktopBoot.get().error).toBeNull()

    await act(async () => {
      rejectConn(new Error('Plobi backend did not become ready: timeout'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect($desktopBoot.get().error).toBeTruthy()
  })

  it('a remote that drops post-boot keeps looping with NO boot.error before escalation', async () => {
    render(<Harness />)
    await flushAsync()

    expect($gatewayState.get()).toBe('open')
    expect($desktopBoot.get().error).toBeNull()
    expect(fakeSse.instances).toHaveLength(1)

    fakeSse.mode = 'fail'
    act(() => fakeSse.instances[0].drop())
    await flushAsync()

    await advanceBackoff()

    expect($gatewayState.get()).not.toBe('open')
    expect($desktopBoot.get().error).toBeNull()
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(2)
  })

  it('FIX: after the prolonged drop the hook raises a recoverable boot error (the escape hatch)', async () => {
    render(<Harness />)
    await flushAsync()
    expect($desktopBoot.get().error).toBeNull()

    fakeSse.mode = 'fail'
    act(() => fakeSse.instances[0].drop())
    await flushAsync()

    for (let i = 0; i < 8; i += 1) {
      await advanceBackoff()
    }

    expect($desktopBoot.get().error).toBeTruthy()
  })

  it('FIX: a successful reconnect clears the recoverable error', async () => {
    render(<Harness />)
    await flushAsync()

    fakeSse.mode = 'fail'
    act(() => fakeSse.instances[0].drop())
    await flushAsync()

    for (let i = 0; i < 8; i += 1) {
      await advanceBackoff()
    }

    expect($desktopBoot.get().error).toBeTruthy()

    fakeSse.mode = 'open'
    await advanceBackoff()

    expect($gatewayState.get()).toBe('open')
    expect($desktopBoot.get().error).toBeNull()
  })
})
