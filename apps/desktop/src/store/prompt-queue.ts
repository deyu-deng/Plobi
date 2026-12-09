import { atom, computed } from 'nanostores'

import { $activeSessionId } from './session'

/**
 * How many turns the *gateway* is holding for a session, i.e. messages that the
 * desktop already submitted but the base put in its waiting line because a turn
 * was still running. This is a different queue from `store/composer-queue.ts`:
 * that one lives here and the user can edit it; this one lives in the base and
 * the user can only be told about it.
 *
 * The distinction matters because a message in the base's queue looks sent: the
 * composer cleared, the bubble is gone, and nothing happens for minutes. The
 * depth is therefore carried per session and rendered as a visible counter.
 */
export interface PromptQueueState {
  depth: number
  max: number
}

const keyFor = (sessionId: null | string | undefined): string => sessionId ?? ''

export const $promptQueues = atom<Record<string, PromptQueueState>>({})

export const $activePromptQueue = computed([$promptQueues, $activeSessionId], (queues, activeId) => {
  return queues[keyFor(activeId)] ?? null
})

export function setPromptQueue(sessionId: null | string | undefined, depth: number, max: number): void {
  const key = keyFor(sessionId)
  const queues = $promptQueues.get()
  const safeDepth = Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : 0
  const safeMax = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0

  if (safeDepth === 0) {
    if (!(key in queues)) {
      return
    }

    const next = { ...queues }
    delete next[key]
    $promptQueues.set(next)

    return
  }

  const existing = queues[key]

  if (existing && existing.depth === safeDepth && existing.max === safeMax) {
    return
  }

  $promptQueues.set({ ...queues, [key]: { depth: safeDepth, max: safeMax } })
}

/** Apply the count carried by `session.info`, which is the only thing that
 *  survives a reload/reconnect: `session.queue` events fired while the window
 *  was closed are simply gone. */
export function seedPromptQueueFromInfo(
  sessionId: null | string | undefined,
  depth: unknown,
  max: unknown
): void {
  if (typeof depth !== 'number') {
    return
  }

  setPromptQueue(sessionId, depth, typeof max === 'number' ? max : 0)
}

export function clearPromptQueue(sessionId: null | string | undefined): void {
  setPromptQueue(sessionId, 0, 0)
}
