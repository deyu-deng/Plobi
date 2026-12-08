import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { createClientSessionState } from '@/lib/chat-runtime'
import { LEASE_LOST_NOTICE_KEY } from '@/lib/gateway-events'
import { $notifications } from '@/store/notifications'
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

/** Mirrors the gateway's notice_callback payload shape (snake_case keys). */
const notice = (key: string, level = 'error') =>
  act(() =>
    handleEvent!({
      payload: { id: key, key, kind: 'sticky', level, text: 'raw back-end text', ttl_ms: null },
      session_id: SID,
      type: 'notification.show'
    })
  )

describe('useMessageStream lease-lost notice', () => {
  beforeEach(() => {
    handleEvent = null
    $notifications.set([])
  })

  afterEach(() => {
    cleanup()
    $notifications.set([])
    vi.restoreAllMocks()
  })

  it('turns the lease-lost notice into a visible error toast', async () => {
    await mountStream()

    notice(LEASE_LOST_NOTICE_KEY)

    const entry = $notifications.get().find(item => item.id === `gateway-notice:${LEASE_LOST_NOTICE_KEY}`)

    // The whole point: the user gets told, instead of the turn vanishing.
    expect(entry).toBeDefined()
    expect(entry?.kind).toBe('error')
    expect(entry?.title).not.toBe('')
    expect(entry?.message).not.toBe('')
    // Localised copy, not the back-end's English-only payload text.
    expect(entry?.message).not.toBe('raw back-end text')
  })

  it('stays quiet for the credits gauge notices the status bar owns', async () => {
    await mountStream()

    notice('credits.usage', 'warn')

    expect($notifications.get()).toHaveLength(0)
  })
})
