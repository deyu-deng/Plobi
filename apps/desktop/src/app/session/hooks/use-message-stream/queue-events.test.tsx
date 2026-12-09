import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $notifications } from '@/store/notifications'
import { $promptQueues } from '@/store/prompt-queue'
import { noteQueueFull, resetQueueFullNotice } from '@/store/server-queue-full'
import type { RpcEvent } from '@/types/plobi'

import { useMessageStream } from './index'

const SID = 'session-1'

/** 只带条数的推送（含 session.info）也会被排成 1..n 的位置。 */
const positions = (count: number) => Array.from({ length: count }, (_, i) => ({ position: i + 1, preview: '' }))

let handleEvent: ((event: RpcEvent) => void) | null = null

function Harness() {
  const activeSessionIdRef = useRef<string | null>(SID)
  const sessionStateByRuntimeIdRef = useRef(new Map<string, ClientSessionState>())
  const queryClientRef = useRef(new QueryClient())

  const stream = useMessageStream({
    activeSessionIdRef,
    hydrateFromStoredSession: vi.fn(async () => undefined),
    queryClient: queryClientRef.current,
    refreshPlobiConfig: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => undefined),
    sessionStateByRuntimeIdRef,
    updateSessionState: (sessionId, updater) => {
      const current = sessionStateByRuntimeIdRef.current.get(sessionId) ?? createClientSessionState()
      const next = updater(current)
      sessionStateByRuntimeIdRef.current.set(sessionId, next)

      return next
    }
  })

  useEffect(() => {
    handleEvent = stream.handleGatewayEvent
  }, [stream.handleGatewayEvent])

  return null
}

async function mountStream() {
  render(<Harness />)
  await waitFor(() => expect(handleEvent).not.toBeNull())
}

const emit = (type: string, payload: Record<string, unknown>, sessionId: string | null = SID) =>
  act(() =>
    handleEvent!({
      payload,
      ...(sessionId ? { session_id: sessionId } : {}),
      type
    } as RpcEvent)
  )

describe('useMessageStream base queue events', () => {
  beforeEach(() => {
    handleEvent = null
    $notifications.set([])
    $promptQueues.set({})
  })

  afterEach(() => {
    cleanup()
    $notifications.set([])
    $promptQueues.set({})
    resetQueueFullNotice(SID)
    vi.restoreAllMocks()
  })

  it('tracks the base queue depth per session', async () => {
    await mountStream()

    emit('session.queue', { depth: 3, max: 10 })

    expect($promptQueues.get()[SID]).toEqual({ depth: 3, entries: positions(3), max: 10, selfPosition: null })
  })

  it('keeps a background session queue out of the foreground counter', async () => {
    await mountStream()

    emit('session.queue', { depth: 2, max: 10 }, 'other-session')

    expect($promptQueues.get()[SID]).toBeUndefined()
    expect($promptQueues.get()['other-session']).toEqual({
      depth: 2,
      entries: positions(2),
      max: 10,
      selfPosition: null
    })
  })

  it('picks the count back up from session.info after a reconnect', async () => {
    await mountStream()

    emit('session.info', { queued_prompt_count: 2, queued_prompt_max: 10 })

    // Reconnects get no replay of session.queue — without this the composer
    // looks idle while two turns still wait behind it.
    expect($promptQueues.get()[SID]).toEqual({ depth: 2, entries: positions(2), max: 10, selfPosition: null })
  })

  it('clears the counter and says how many were cancelled on stop', async () => {
    await mountStream()
    emit('session.queue', { depth: 2, max: 10 })

    emit('session.queue_cleared', { cleared: 2 })

    expect($promptQueues.get()[SID]).toBeUndefined()
    const toast = $notifications.get().find(item => item.id === `queue-cleared:${SID}`)
    expect(toast?.kind).toBe('warning')
    expect(toast?.message).toContain('2')
  })

  it('stays silent when a stop had nothing waiting', async () => {
    await mountStream()

    emit('session.queue_cleared', { cleared: 0 })

    expect($notifications.get()).toEqual([])
  })

  it('carries the ordered rows so the panel can say which one is the user\'s', async () => {
    await mountStream()

    emit('session.queue', {
      depth: 2,
      entries: [
        { position: 1, preview: 'first' },
        { position: 2, preview: 'second' }
      ],
      max: 10
    })

    // 顺序是底座给的那个运行序，前端不重排。
    expect($promptQueues.get()[SID].entries).toEqual([
      { position: 1, preview: 'first' },
      { position: 2, preview: 'second' }
    ])
  })

  it('says "room again" once when a full queue drains, not on every push', async () => {
    await mountStream()
    // submit 那边报过 queue_full，会话才算进入"满"的状态。
    noteQueueFull(SID, 10)
    emit('session.queue', { depth: 10, max: 10 })
    expect($notifications.get()).toEqual([])

    emit('session.queue', { depth: 9, max: 10 })
    emit('session.queue', { depth: 8, max: 10 })

    const toasts = $notifications.get().filter(item => item.id === `queue-has-room:${SID}`)
    expect(toasts).toHaveLength(1)
    expect(toasts[0].kind).toBe('info')
  })

  it('announces a queue that survived a restart', async () => {
    await mountStream()

    emit('session.queue_restored', { restored: 2 })

    const toast = $notifications.get().find(item => item.id === `queue-restored:${SID}`)
    expect(toast?.kind).toBe('info')
    expect(toast?.message).toContain('2')
  })
})
