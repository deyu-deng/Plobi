import { beforeEach, describe, expect, it } from 'vitest'

import {
  $promptQueues,
  clearPromptQueue,
  seedPromptQueueFromInfo,
  setPromptQueue,
  setQueueSelfPosition
} from './prompt-queue'

describe('prompt queue store', () => {
  beforeEach(() => {
    $promptQueues.set({})
  })

  // 只带条数的事件（reconnect 就是这种）也要能排出 1..depth 的位置，
  // 否则面板会说"有 2 条在等"却说不出它们各是第几条。
  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ position: i + 1, preview: '' }))
  const twoRows = rows(2)
  const fiveRows = rows(5)
  const threeRows = rows(3)

  it('records depth and cap per session', () => {
    setPromptQueue('s1', 2, 10)
    setPromptQueue('s2', 5, 10)

    expect($promptQueues.get()).toEqual({
      s1: { depth: 2, entries: twoRows, max: 10, selfPosition: null },
      s2: { depth: 5, entries: fiveRows, max: 10, selfPosition: null }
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

    expect($promptQueues.get().s1).toEqual({ depth: 3, entries: threeRows, max: 10, selfPosition: null })
  })

  it('ignores a session.info without a count instead of zeroing a live depth', () => {
    setPromptQueue('s1', 3, 10)

    seedPromptQueueFromInfo('s1', undefined, 10)

    // A payload that does not mention the queue must not wipe what an event
    // already told us.
    expect($promptQueues.get().s1).toEqual({ depth: 3, entries: threeRows, max: 10, selfPosition: null })
  })

  it('keeps the server order it was given instead of trusting arrival order', () => {
    // 底座的运行序就是它发来的 position，前端不重排也不猜。
    setPromptQueue('s1', 2, 10, [
      { position: 2, preview: 'second' },
      { position: 1, preview: 'first' }
    ])

    expect($promptQueues.get().s1.entries).toEqual([
      { position: 1, preview: 'first' },
      { position: 2, preview: 'second' }
    ])
  })

  it('remembers which slot the message the user just sent landed in', () => {
    setPromptQueue('s1', 3, 10, [
      { position: 1, preview: 'a' },
      { position: 2, preview: 'b' },
      { position: 3, preview: 'c' }
    ])
    setQueueSelfPosition('s1', 3)

    expect($promptQueues.get().s1.selfPosition).toBe(3)
  })

  it('drops the self position once the queue drains past it', () => {
    setPromptQueue('s1', 3, 10, [
      { position: 1, preview: 'a' },
      { position: 2, preview: 'b' },
      { position: 3, preview: 'c' }
    ])
    setQueueSelfPosition('s1', 3)

    setPromptQueue('s1', 2, 10, [
      { position: 1, preview: 'b' },
      { position: 2, preview: 'c' }
    ])

    expect($promptQueues.get().s1.selfPosition).toBeNull()
  })

  it('does not invent a queue when only a position arrives', () => {
    // 没有 depth/max 就没有可渲染的上限，凭空造一条只会显示"1/0"。
    setQueueSelfPosition('ghost', 2)

    expect($promptQueues.get()).toEqual({})
  })

  it('clears a session explicitly', () => {
    setPromptQueue('s1', 3, 10)
    clearPromptQueue('s1')

    expect($promptQueues.get()).toEqual({})
  })
})
