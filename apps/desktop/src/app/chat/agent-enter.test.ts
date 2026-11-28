import { describe, expect, it } from 'vitest'

import {
  beginEntering,
  beginReturningToChief,
  endEntering,
  enterFailure,
  showsTransition,
  swapLabel,
} from './agent-enter'

/**
 * `WP-RAIL-SWITCH-LOADING` 的两条钉子。断的是关系，不是文案：
 * 失败必须**不再顶着"加载中"**（那正是今天立下的口径 27 的反面），
 * 三种失败是三个键，过渡必须覆盖"点下去那一帧"到"转录到"整段。
 */

describe('进 L2 的过渡节点', () => {
  it('点下去那一帧就有态，任何一条出口都不许把它留在场上', () => {
    const entering = beginEntering('日程秘书')

    expect(showsTransition(entering)).toBe(true)
    expect(entering.label).toBe('日程秘书')

    // 三条出口：成功、被更新的一次进入顶掉、以及失败——都不许留在 entering。
    for (const exit of [endEntering(), enterFailure('bind'), enterFailure('spawn', 'boom')]) {
      expect(showsTransition(exit)).toBe(false)
    }

    // 失败给的是**那一句**（键在界面上本地化），不是一根转不完的圈。
    const failed = enterFailure('no-overview')

    expect(failed.status).toBe('failed')
    expect(failed.reasonKey).toBe('agentEnterNoOverview')
    expect(showsTransition(failed)).toBe(false)
  })

  it('三种失败是三个键，未知种类不猜；遮罩上永远不出现 profile 目录名', () => {
    const keys = ['no-overview', 'spawn', 'bind'].map(code => enterFailure(code as 'bind').reasonKey)

    expect(new Set(keys).size).toBe(3)
    // 不认识的种类：不挑一个最像的顶上去，也不给一个能本地化的键。
    const unknown = enterFailure('whatever' as 'bind')

    expect(unknown.reasonKey).toBeNull()
    expect(unknown.detail).toContain('没记到')

    const agents = [{ id: 'agenda', name: '日程秘书' }]

    expect(swapLabel(agents, 'AGENDA')).toBe('日程秘书')          // 大小写不敏感
    expect(swapLabel(agents, 'l2-course-eet-b')).toBeNull()      // 查不到 ⇒ null，交给中性那句
    expect(swapLabel(agents, null)).toBeNull()
  })
})

/**
 * 回首席那一段也要有态（用户 11-28 22:4x：「从首席界面返回指挥的时候没有加载态。
 * 总是标题变成：指挥，但是聊天内容还是上一个界面的。很久都没有变化。」）
 *
 * 病根：进 L2 会点亮进入态，**回 L1 不会** ⇒ 那段 await（换网关 → 刷新会话 →
 * resume 总秘书那张嘴）期间中间栏一直显示上一个 L2 的转录，而标题已经跟着
 * `level` 变成「指挥」了 ⇒ 看着像卡住。
 *
 * 判据是关系：**回首席与进 L2 是同一种形状**（都是"换一张嘴"，都要有进入态），
 * 所以它复用同一台状态机，而不是另写一条。
 */
describe('回首席的过渡节点', () => {
  it('回首席与进 L2 同形：都有进入态，名字都是那位指挥', () => {
    const returning = beginReturningToChief('指挥')

    expect(showsTransition(returning)).toBe(true)
    expect(returning.label).toBe('指挥')
    expect(returning.reasonKey).toBeNull()

    // 出口与进 L2 完全同一条：成功与失败都不许留在 entering。
    expect(showsTransition(endEntering())).toBe(false)
    expect(showsTransition(enterFailure('bind'))).toBe(false)
  })

  it('名字空着时进中性那句，不许显示一个空标签', () => {
    const returning = beginReturningToChief('')

    expect(showsTransition(returning)).toBe(true)
    expect(returning.label).toBeNull()
  })
})
