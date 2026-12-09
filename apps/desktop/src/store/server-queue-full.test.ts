import { beforeEach, describe, expect, it } from 'vitest'

import { isQueueFull, noteQueueFull, noteQueueHasRoom, resetQueueFullNotice } from './server-queue-full'

describe('server queue full notice', () => {
  beforeEach(() => {
    resetQueueFullNotice('s1')
    resetQueueFullNotice('s2')
  })

  it('announces the first time a session is full', () => {
    expect(noteQueueFull('s1', 10)).toBe(true)
    expect(isQueueFull('s1')).toBe(true)
  })

  it('stays quiet while the same session stays full', () => {
    // 每按一次 Enter 都弹同一条警告，用户只会学会无视它。
    expect(noteQueueFull('s1', 10)).toBe(true)
    expect(noteQueueFull('s1', 10)).toBe(false)
    expect(noteQueueFull('s1', 10)).toBe(false)
  })

  it('treats a different cap as a different state', () => {
    expect(noteQueueFull('s1', 10)).toBe(true)
    expect(noteQueueFull('s1', 20)).toBe(true)
  })

  it('keeps sessions independent', () => {
    expect(noteQueueFull('s1', 10)).toBe(true)
    expect(noteQueueFull('s2', 10)).toBe(true)
  })

  it('announces recovery exactly once', () => {
    noteQueueFull('s1', 10)

    expect(noteQueueHasRoom('s1')).toBe(true)
    expect(noteQueueHasRoom('s1')).toBe(false)
    expect(isQueueFull('s1')).toBe(false)
  })

  it('does not announce recovery for a session that was never full', () => {
    expect(noteQueueHasRoom('s1')).toBe(false)
  })

  it('re-announces full after a recovery', () => {
    noteQueueFull('s1', 10)
    noteQueueHasRoom('s1')

    expect(noteQueueFull('s1', 10)).toBe(true)
  })

  it('treats a missing cap as its own state instead of crashing', () => {
    expect(noteQueueFull('s1', undefined)).toBe(true)
    expect(noteQueueFull('s1', undefined)).toBe(false)
  })
})
