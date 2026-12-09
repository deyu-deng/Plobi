/**
 * Whether a session's *base-side* queue is currently full, per session.
 *
 * Why a state and not a counter: pressing Enter against a full queue used to raise
 * one toast per press. The state has not changed between those presses, so the
 * second toast is pure noise that teaches the user to ignore the first one. This
 * remembers "we already said full" and lets the caller notify only on the edges —
 * the moment it becomes full, and the moment it has room again.
 *
 * Deliberately not reactive: nothing renders it, and a plain Map keeps the toast
 * call site free of re-render bookkeeping.
 */
const fullCaps = new Map<string, number>()

const keyFor = (sessionId: null | string | undefined): string => sessionId ?? ''

/**
 * Announce "queue is full" for this session? True on the edge (first time, or when
 * the cap changed), false while the same session stays full at the same cap.
 */
export function noteQueueFull(sessionId: null | string | undefined, max: unknown): boolean {
  const key = keyFor(sessionId)
  const cap = typeof max === 'number' && Number.isFinite(max) && max > 0 ? Math.floor(max) : 0

  if (fullCaps.get(key) === cap && fullCaps.has(key)) {
    return false
  }

  fullCaps.set(key, cap)

  return true
}

/**
 * Announce "you can send again"? True exactly once per full episode, when the
 * queue is observed with room for the first time after being full.
 */
export function noteQueueHasRoom(sessionId: null | string | undefined): boolean {
  const key = keyFor(sessionId)

  if (!fullCaps.delete(key)) {
    return false
  }

  return true
}

/** Forget a session entirely, e.g. after a stop wiped its queue. */
export function resetQueueFullNotice(sessionId: null | string | undefined): void {
  fullCaps.delete(keyFor(sessionId))
}

export function isQueueFull(sessionId: null | string | undefined): boolean {
  return fullCaps.has(keyFor(sessionId))
}
