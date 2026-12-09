import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $notifications } from '@/store/notifications'
import { $promptQueues } from '@/store/prompt-queue'
import type { RpcEvent } from '@/types/plobi'

import { useMessageStream } from './index'

const SID = 'session-1'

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
    vi.restoreAllMocks()
  })

  it('tracks the base queue depth per session', async () => {
    await mountStream()

    emit('session.queue', { depth: 3, max: 10 })

    expect($promptQueues.get()[SID]).toEqual({ depth: 3, max: 10 })
  })

  it('keeps a background session queue out of the foreground counter', async () => {
    await mountStream()

    emit('session.queue', { depth: 2, max: 10 }, 'other-session')

    expect($promptQueues.get()[SID]).toBeUndefined()
    expect($promptQueues.get()['other-session']).toEqual({ depth: 2, max: 10 })
  })

  it('picks the count back up from session.info after a reconnect', async () => {
    await mountStream()

    emit('session.info', { queued_prompt_count: 2, queued_prompt_max: 10 })

    // Reconnects get no replay of session.queue — without this the composer
    // looks idle while two turns still wait behind it.
    expect($promptQueues.get()[SID]).toEqual({ depth: 2, max: 10 })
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

  it('announces a queue that survived a restart', async () => {
    await mountStream()

    emit('session.queue_restored', { restored: 2 })

    const toast = $notifications.get().find(item => item.id === `queue-restored:${SID}`)
    expect(toast?.kind).toBe('info')
    expect(toast?.message).toContain('2')
  })
})
