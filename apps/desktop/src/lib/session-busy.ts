import type { MutableRefObject } from 'react'

import { $busy } from '@/store/session'

/**
 * Is the conversation the user is looking at busy *right now*?
 *
 * `busyRef` exists because event handlers and timers cannot read React state
 * without going through a render. But it is written from an effect, so it lags
 * exactly one commit behind: anything that runs between `$busy` flipping and the
 * effect firing (a keypress handler, a resolved promise, a stream event) reads
 * the previous value. That window is where "the turn already started but the
 * caret still thinks we are idle" bugs live — the message gets handed to a busy
 * session instead of queued, or a refusal fires on an idle one.
 *
 * `$busy` is the store itself, updated synchronously at the source, so OR-ing it
 * in closes the gap without waiting for a commit. Always ask this helper instead
 * of touching `busyRef.current` directly; a bare read is a latent off-by-one.
 */
export function isSessionBusy(busyRef: MutableRefObject<boolean>): boolean {
  return busyRef.current || $busy.get()
}
