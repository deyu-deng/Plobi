import { beforeEach, describe, expect, it } from 'vitest'

import { $promptQueues, clearPromptQueue, seedPromptQueueFromInfo, setPromptQueue } from './prompt-queue'

describe('prompt queue store', () => {
  beforeEach(() => {
    $promptQueues.set({})
  })

  it('records depth and cap per session', () => {
    setPromptQueue('s1', 2, 10)
    setPromptQueue('s2', 5, 10)

    expect($promptQueues.get()).toEqual({
      s1: { depth: 2, max: 10 },
      s2: { depth: 5, max: 10 }
    })
  })

  it('drops the entry at depth zero so the row disappears', () => {
    setPromptQueue('s1', 2, 10)
    setPromptQueue('s1', 0, 10)

    expect($promptQueues.get()).toEqual({})
  })

  it('ignores a repeated identical update (no needless re-render)', () => {
    setPromptQueue('s1', 2, 10)
    const before = $promptQueues.get()

    setPromptQueue('s1', 2, 10)

    expect($promptQueues.get()).toBe(before)
  })

  it('normalises nonsense numbers into an empty queue', () => {
    setPromptQueue('s1', 2, 10)
    setPromptQueue('s1', Number.NaN, Number.NaN)

    expect($promptQueues.get()).toEqual({})
  })

  it('seeds from session.info, which is all a reconnect gets', () => {
    seedPromptQueueFromInfo('s1', 3, 10)

    expect($promptQueues.get().s1).toEqual({ depth: 3, max: 10 })
  })

  it('ignores a session.info without a count instead of zeroing a live depth', () => {
    setPromptQueue('s1', 3, 10)

    seedPromptQueueFromInfo('s1', undefined, 10)

    // A payload that does not mention the queue must not wipe what an event
    // already told us.
    expect($promptQueues.get().s1).toEqual({ depth: 3, max: 10 })
  })

  it('clears a session explicitly', () => {
    setPromptQueue('s1', 3, 10)
    clearPromptQueue('s1')

    expect($promptQueues.get()).toEqual({})
  })
})
