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
 *
 * Depth alone only answers "is anything waiting". `entries` carries the order the
 * base will actually run in, and `selfPosition` remembers where the message the
 * *user* just sent landed, so the composer can say "you are #N" instead of "some
 * messages are queued".
 */
export interface PromptQueueEntry {
  /** 1-based slot in the base's queue: 1 runs as the next turn. */
  position: number
  preview: string
}

export interface PromptQueueState {
  depth: number
  max: number
  entries: PromptQueueEntry[]
  /** Where the message this user just sent landed, or null when none is waiting. */
  selfPosition: number | null
}

const keyFor = (sessionId: null | string | undefined): string => sessionId ?? ''

const floorPositive = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** Server order, or `1..depth` when the payload carried only a count (which is
 *  all a reconnect gets from `session.info`). Ordering is the base's, never ours:
 *  local guesses about it are exactly what this store exists to avoid. */
function normaliseEntries(raw: unknown, depth: number): PromptQueueEntry[] {
  const list = Array.isArray(raw) ? raw : []
  const parsed: PromptQueueEntry[] = []

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue
    }

    const position = floorPositive((item as { position?: unknown }).position)

    if (position === 0) {
      continue
    }

    const preview = (item as { preview?: unknown }).preview
    parsed.push({ position, preview: typeof preview === 'string' ? preview : '' })
  }

  if (parsed.length > 0) {
    return parsed.sort((a, b) => a.position - b.position).slice(0, depth)
  }

  return Array.from({ length: depth }, (_, index) => ({ position: index + 1, preview: '' }))
}

const sameEntries = (a: PromptQueueEntry[], b: PromptQueueEntry[]): boolean =>
  a.length === b.length &&
  a.every((entry, index) => entry.position === b[index].position && entry.preview === b[index].preview)

export const $promptQueues = atom<Record<string, PromptQueueState>>({})

export const $activePromptQueue = computed([$promptQueues, $activeSessionId], (queues, activeId) => {
  return queues[keyFor(activeId)] ?? null
})

export function setPromptQueue(
  sessionId: null | string | undefined,
  depth: number,
  max: number,
  entries?: unknown
): void {
  const key = keyFor(sessionId)
  const queues = $promptQueues.get()
  const safeDepth = floorPositive(depth)
  const safeMax = floorPositive(max)

  if (safeDepth === 0) {
    if (!(key in queues)) {
      return
    }

    const next = { ...queues }
    delete next[key]
    $promptQueues.set(next)

    return
  }

  const nextEntries = normaliseEntries(entries, safeDepth)
  const existing = queues[key]

  // A self position beyond the new depth means that message already ran (the
  // base drained it), so it must not keep claiming a slot it no longer holds.
  const selfPosition =
    existing && existing.selfPosition !== null && existing.selfPosition <= safeDepth ? existing.selfPosition : null

  if (
    existing &&
    existing.depth === safeDepth &&
    existing.max === safeMax &&
    existing.selfPosition === selfPosition &&
    sameEntries(existing.entries, nextEntries)
  ) {
    return
  }

  $promptQueues.set({
    ...queues,
    [key]: { depth: safeDepth, entries: nextEntries, max: safeMax, selfPosition }
  })
}

/** Record where the message the user just sent landed (`position` from the
 *  submit ack). Ignored when no queue state exists — a bare ack must not invent a
 *  queue with no cap to render. */
export function setQueueSelfPosition(sessionId: null | string | undefined, position: number | null): void {
  const key = keyFor(sessionId)
  const queues = $promptQueues.get()
  const existing = queues[key]

  if (!existing) {
    return
  }

  const safe = position !== null && floorPositive(position) > 0 ? floorPositive(position) : null

  if (existing.selfPosition === safe) {
    return
  }

  $promptQueues.set({ ...queues, [key]: { ...existing, selfPosition: safe } })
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
