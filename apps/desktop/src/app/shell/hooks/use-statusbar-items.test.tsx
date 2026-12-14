import { describe, expect, it } from 'vitest'

import { registryWithOfficialPlugins as withOfficialPlugins } from '../official-plugin-slots.fixture'

import { dropStatusItemsWithoutSlot } from './use-statusbar-items'

/**
 * 用户 12-03「开关要真的增删」的第三处：状态栏那一列。
 *
 * 规则不认插件名——状态栏项 id 与 `sidebar/bottom` 上声明的格子同名就由注册表说了算。
 * 这里用**两个**不同插件（日程、定时任务）验同一条规则，证明它不是给某一个写死的。
 */
describe('停用的插件不从状态栏上留一枚（乙方案第三处）', () => {
  const items = [{ id: 'command-center' }, { id: 'agents' }, { id: 'agenda' }, { id: 'cron' }]

  it('全开时四枚都在', () => {
    expect(dropStatusItemsWithoutSlot(items, withOfficialPlugins()).map(item => item.id)).toEqual([
      'command-center',
      'agents',
      'agenda',
      'cron'
    ])
  })

  it('停用 plobi-agenda ⇒ 日程那一枚不在，其余不动', () => {
    const kept = dropStatusItemsWithoutSlot(items, withOfficialPlugins({ disabledPlugins: ['plobi-agenda'] }))

    expect(kept.map(item => item.id)).toEqual(['command-center', 'agents', 'cron'])
  })

  it('同一条规则对定时任务也成立（不是给日程特判）', () => {
    const kept = dropStatusItemsWithoutSlot(items, withOfficialPlugins({ disabledPlugins: ['plobi.official.cron'] }))

    expect(kept.map(item => item.id)).toEqual(['command-center', 'agents', 'agenda'])
  })

  it('与状态栏无关的那些项不受影响（没有同名声明就不归注册表管）', () => {
    const kept = dropStatusItemsWithoutSlot([{ id: 'client-version' }], withOfficialPlugins({ disabledPlugins: ['plobi-agenda'] }))

    expect(kept.map(item => item.id)).toEqual(['client-version'])
  })

  /**
   * 用户 12-09：这一枚挂哪一格，别靠 `id` 与槽位同名去猜。
   *
   * 判据换成 `railSlotId`（没写才退回 `id`）：管道项可以叫 `open-agenda`，
   * 只要它说清自己挂在 `agenda` 那一格，插件被关掉时它就跟着没有；
   * 反过来 id 叫 `agenda`、`railSlotId` 却指着别的格，也不许因此蒙过这一条。
   */
  it('认 railSlotId 不认 id：改个名照样跟着插件开关走', () => {
    const renamed = { id: 'open-agenda', railSlotId: 'agenda' }

    expect(
      dropStatusItemsWithoutSlot([renamed], withOfficialPlugins()).map(item => item.id)
    ).toEqual(['open-agenda'])
    expect(
      dropStatusItemsWithoutSlot([renamed], withOfficialPlugins({ disabledPlugins: ['plobi-agenda'] }))
    ).toEqual([])
  })
})
