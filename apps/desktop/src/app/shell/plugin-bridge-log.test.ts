import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PluginBridgeErrorCode } from './plugin-bridge'
import {
  PLUGIN_BRIDGE_LOG_CAPACITY,
  pluginBridgeDenialBelongsTo,
  pluginBridgeDenials,
  pluginBridgeDenialsFor,
  recordPluginBridgeDenial,
  resetPluginBridgeDenials,
  subscribePluginBridgeDenials
} from './plugin-bridge-log'

/**
 * 被拒记录的 ring buffer（设置页那张卡摆"最近被拒了哪几条"）。
 *
 * 钉三件事：① 满了**挤最旧的**（不是攒满清空，也不是留最新的几条重新编号）；
 * ② 快照每次换引用（`useSyncExternalStore` 靠引用比较重画）；③ 归属判断认三套写法。
 * 顺带钉"只记请求名、不记 payload"——记录对象里根本没有 payload 这一格。
 */

afterEach(() => {
  resetPluginBridgeDenials()
})

function entry(plugin: string, request = 'fs.write', code: PluginBridgeErrorCode = 'capability_not_declared') {
  return { at: 1_700_000_000_000, code, plugin, request }
}

describe('ring buffer 容量与挤出', () => {
  it('容量是 32（理由见文件头：一个 useEffect 连发五六个请求 ≈ 6 个插件 × 5 种）', () => {
    expect(PLUGIN_BRIDGE_LOG_CAPACITY).toBe(32)
  })

  it('空的时候是空数组', () => {
    resetPluginBridgeDenials()

    expect(pluginBridgeDenials()).toEqual([])
  })

  it('没超容量时按发生顺序留着（旧 → 新）', () => {
    recordPluginBridgeDenial(entry('plobi-a', 'fs.read', 'bridge_disabled'))
    recordPluginBridgeDenial(entry('plobi-b', 'fs.write'))

    expect(pluginBridgeDenials().map(item => item.plugin)).toEqual(['plobi-a', 'plobi-b'])
  })

  it('超容量时从最旧的挤出去，最后一条一定还在', () => {
    for (let index = 0; index < PLUGIN_BRIDGE_LOG_CAPACITY + 5; index += 1) {
      recordPluginBridgeDenial({ ...entry(`plobi-p${index}`), at: index })
    }

    const kept = pluginBridgeDenials()

    expect(kept).toHaveLength(PLUGIN_BRIDGE_LOG_CAPACITY)
    // 前 5 条（p0…p4）被挤掉，窗口右端是最后写进去的那条。
    expect(kept[0].plugin).toBe('plobi-p5')
    expect(kept[kept.length - 1].plugin).toBe(`plobi-p${PLUGIN_BRIDGE_LOG_CAPACITY + 4}`)
  })

  it('记录里只有谁／试了什么／被哪条规则拦的／何时，没有 payload', () => {
    recordPluginBridgeDenial(entry('plobi-a', 'fs.write'))

    const [only] = pluginBridgeDenials()

    expect(Object.keys(only).sort()).toEqual(['at', 'code', 'plugin', 'request'])
  })
})

describe('快照与订阅', () => {
  it('每次记一条就换一个新引用（值相同的旧引用不能被当成"没变"）', () => {
    const before = pluginBridgeDenials()

    recordPluginBridgeDenial(entry('plobi-a'))

    const after = pluginBridgeDenials()

    expect(after).not.toBe(before)
    expect(before).toHaveLength(0)
    expect(after).toHaveLength(1)
  })

  it('订阅者在每次记录时被叫一次，退订后不再叫', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePluginBridgeDenials(listener)

    recordPluginBridgeDenial(entry('plobi-a'))
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    recordPluginBridgeDenial(entry('plobi-b'))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('reset 清空并通知（下一条用例不带上一条的记录）', () => {
    const listener = vi.fn()

    recordPluginBridgeDenial(entry('plobi-a'))
    subscribePluginBridgeDenials(listener)
    resetPluginBridgeDenials()

    expect(pluginBridgeDenials()).toEqual([])
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('归属判断（dir 与卡片身份三套写法都认）', () => {
  it('同一个插件：dir、plobi- 前缀、路径键的末段都算同一个', () => {
    const record = entry('plobi-agenda')

    expect(pluginBridgeDenialBelongsTo(record, 'plobi-agenda')).toBe(true)
    expect(pluginBridgeDenialBelongsTo(record, 'agenda')).toBe(true)
    expect(pluginBridgeDenialBelongsTo(entry('observability/langfuse'), 'langfuse')).toBe(true)
  })

  it('别的插件不算，空身份不算', () => {
    expect(pluginBridgeDenialBelongsTo(entry('plobi-agenda'), 'plobi-core')).toBe(false)
    expect(pluginBridgeDenialBelongsTo(entry('plobi-agenda'), '')).toBe(false)
  })

  it('按插件筛只留自己的那几条（设置页一张卡只摆自己）', () => {
    recordPluginBridgeDenial(entry('plobi-agenda', 'fs.write'))
    recordPluginBridgeDenial(entry('plobi-core', 'net.fetch', 'bridge_disabled'))
    recordPluginBridgeDenial(entry('plobi-agenda', 'model.invoke'))

    const mine = pluginBridgeDenialsFor('agenda')

    expect(mine.map(item => item.request)).toEqual(['fs.write', 'model.invoke'])
  })
})
