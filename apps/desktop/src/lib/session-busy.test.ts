import { describe, expect, it } from 'vitest'

import { $busy } from '@/store/session'

import { isSessionBusy } from './session-busy'

function ref(value: boolean) {
  return { current: value }
}

describe('isSessionBusy', () => {
  it('reports busy when the ref has caught up', () => {
    $busy.set(false)

    expect(isSessionBusy(ref(true))).toBe(true)
  })

  it('reports busy from the store before the ref catches up', () => {
    // The window this helper exists for: `$busy` flipped, the syncing effect has
    // not run yet, so the ref still says idle. A bare ref read would refuse the
    // queue and send the message into the running turn.
    $busy.set(true)

    expect(isSessionBusy(ref(false))).toBe(true)
  })

  it('reports idle only when both agree', () => {
    $busy.set(false)

    expect(isSessionBusy(ref(false))).toBe(false)
  })

  it('stays busy while the store lags behind a hand-set ref', () => {
    // Interrupt/reset handlers write the ref first; the store catches up later.
    $busy.set(false)

    expect(isSessionBusy(ref(true))).toBe(true)
  })
})
