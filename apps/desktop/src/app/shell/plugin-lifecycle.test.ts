import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  claimPluginFrame,
  MAX_RESIDENT_PLUGIN_FRAMES,
  nextPluginFrameKey,
  PLUGIN_READY_MAX_ATTEMPTS,
  PLUGIN_READY_RETRY_DELAYS_MS,
  PLUGIN_READY_TIMEOUT_MS,
  pluginReadyRetryDelayMs,
  releasePluginFrame,
  resetPluginFrameResidency,
  residentPluginFrameKeys,
  selectFramesToEvict,
  subscribePluginFrameEviction
} from './plugin-lifecycle'

/**
 * 生命周期策略的判据（P2 · 深档机制第四刀）。
 *
 * 钉两件事：**退避重试的节奏**（1s、3s，共 3 次尝试，之后不再自动重挂）与
 * **常驻上限**（2 枚，超出按最久未使用卸载，刚挂的那枚永远不会被自己挤掉）。
 */
beforeEach(() => {
  resetPluginFrameResidency()
})

describe('ready 超时的退避重试', () => {
  it('超时还是 10000ms（沿用 P1 的口径，这次不动数）', () => {
    expect(PLUGIN_READY_TIMEOUT_MS).toBe(10_000)
  })

  it('间隔是 1s、3s；用尽之后不再自动重试', () => {
    expect([...PLUGIN_READY_RETRY_DELAYS_MS]).toEqual([1_000, 3_000])
    expect(pluginReadyRetryDelayMs(0)).toBe(1_000)
    expect(pluginReadyRetryDelayMs(1)).toBe(3_000)
    expect(pluginReadyRetryDelayMs(2)).toBeNull()
    expect(pluginReadyRetryDelayMs(99)).toBeNull()
  })

  it('总共 3 次尝试（首次 + 2 次重试）', () => {
    expect(PLUGIN_READY_MAX_ATTEMPTS).toBe(3)
  })

  it('非法下标（负数 / 小数）当用尽处理，不抛', () => {
    expect(pluginReadyRetryDelayMs(-1)).toBeNull()
    expect(pluginReadyRetryDelayMs(0.5)).toBeNull()
    expect(pluginReadyRetryDelayMs(Number.NaN)).toBeNull()
  })
})

describe('常驻上限', () => {
  it('上限是 2 枚（理由见 plugin-lifecycle.ts 的注释，不是"可配置"）', () => {
    expect(MAX_RESIDENT_PLUGIN_FRAMES).toBe(2)
  })

  it('没超上限 ⇒ 一个都不逐出', () => {
    expect(selectFramesToEvict([])).toEqual([])
    expect(selectFramesToEvict(['a'])).toEqual([])
    expect(selectFramesToEvict(['a', 'b'])).toEqual([])
  })

  it('超过上限 ⇒ 从最久未用的那头开始逐出', () => {
    expect(selectFramesToEvict(['a', 'b', 'c'])).toEqual(['a'])
    expect(selectFramesToEvict(['a', 'b', 'c', 'd'])).toEqual(['a', 'b'])
  })

  it('刚挂上（末尾）的那一枚永远不会被逐出', () => {
    expect(selectFramesToEvict(['a', 'b', 'c'], 0)).toEqual(['a', 'b'])
    expect(selectFramesToEvict(['a'], 0)).toEqual([])
  })

  it('认领第 3 枚 ⇒ 第 1 枚被逐出，并且被通知到', () => {
    const evictedKeys: string[] = []
    const unsubscribe = subscribePluginFrameEviction(key => evictedKeys.push(key))

    expect(claimPluginFrame('a')).toEqual([])
    expect(claimPluginFrame('b')).toEqual([])
    expect(claimPluginFrame('c')).toEqual(['a'])

    expect(evictedKeys).toEqual(['a'])
    expect([...residentPluginFrameKeys()]).toEqual(['b', 'c'])

    unsubscribe()
  })

  it('退订之后不再收到逐出通知', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePluginFrameEviction(listener)

    unsubscribe()
    claimPluginFrame('a')
    claimPluginFrame('b')
    claimPluginFrame('c')

    expect(listener).not.toHaveBeenCalled()
  })

  it('交还常驻位之后，再挂一枚不会把别人挤掉', () => {
    claimPluginFrame('a')
    claimPluginFrame('b')
    releasePluginFrame('a')

    expect(claimPluginFrame('c')).toEqual([])
    expect([...residentPluginFrameKeys()]).toEqual(['b', 'c'])
  })

  it('重复认领同一枚只是刷新它的新鲜度（不占两个位）', () => {
    claimPluginFrame('a')
    claimPluginFrame('b')
    claimPluginFrame('a')

    expect([...residentPluginFrameKeys()]).toEqual(['b', 'a'])
    expect(claimPluginFrame('c')).toEqual(['b'])
  })

  it('交还一个不存在的 key 不算出错', () => {
    expect(() => releasePluginFrame('nobody')).not.toThrow()
  })
})

describe('iframe 的 key', () => {
  it('每次都不一样（同一插件开两处不会撞）', () => {
    const first = nextPluginFrameKey('plobi-hello')
    const second = nextPluginFrameKey('plobi-hello')

    expect(first).not.toBe(second)
    expect(first.startsWith('plobi-hello#')).toBe(true)
  })
})
