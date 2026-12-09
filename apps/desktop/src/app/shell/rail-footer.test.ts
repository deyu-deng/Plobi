import { describe, expect, it } from 'vitest'

import { AGENTS_ROUTE, CRON_ROUTE, KNOWLEDGE_ROUTE, MESSAGING_ROUTE } from '../routes'

import { registryWithOfficialPlugins as withOfficialPlugins } from './official-plugin-slots.fixture'
import {
  opensForRoute,
  pickRailFooterItems,
  RAIL_FOOTER_IDS,
  railFooterSlotMap,
  railFooterSlots,
  railSlotKey
} from './rail-footer'
import { HOST_PINNED_RAIL_IDS } from './slot-registry'
import type { StatusbarItem } from './statusbar-controls'

/**
 * 左栏底栏那一列（用户 12-03 拍的口径）。
 *
 * 「**本意我希望都是插件化的**。但是我希望宿主规定肯定要有**设置、网关，子代理**。
 * 然后其他的都插件化，但是我们要**预置官方插件『日程』『定时任务』『代理』**」，
 * 外加「**我们本来就是底栏最左边应该有一个设置按钮的呀**」。
 *
 * ⇒ 这一档钉五件事：
 * ① 钉死的三件（设置／网关／子代理）**永远在最前**，设置**最左**，且**关不掉**；
 * ② 其余（日程／出口＝代理／定时任务）**来自注册表**，用户关掉就真的没有；
 * ③ 插件**能往底栏插一格**（宿主给容器，插件给内容）；
 * ④ 声明字段（icon／labelKey／props.opens）被**真的消费**，不再只读 id 与 order；
 * ⑤ 没挂上或该藏的那一格不占位。
 *
 * ⚠️ 这里是 12-03 之前的旧结论被推翻的地方：那版把「设置·命令中心·排程·日程」
 * 判成「全局的那几条在上面那排」——顶上那排是**旧 UI 形态**，早已不存在。
 */

const item = (id: string, extra: Partial<StatusbarItem> = {}): StatusbarItem => ({ id, ...extra })

const EVERY_TODAY = [
  item('haptics'),
  item('keybinds'),
  item('system:settings'),
  item('command-center'),
  item('gateway-health'),
  item('agents'),
  item('cron'),
  item('agenda'),
  item('mind-pending'),
  item('egress'),
  item('running-timer'),
  item('session-timer'),
  item('version-client'),
  item('version-backend')
]

describe('左栏底栏那一列', () => {
  it('钉死的三件排最前，设置在最左边（用户 12-03）', () => {
    expect(HOST_PINNED_RAIL_IDS).toEqual(['system:settings', 'gateway-health', 'agents'])
    expect(RAIL_FOOTER_IDS.slice(0, HOST_PINNED_RAIL_IDS.length)).toEqual([...HOST_PINNED_RAIL_IDS])
    expect(RAIL_FOOTER_IDS[0]).toBe('system:settings')
    // 钉死的三件不能被写成"普通一格"。
    expect(railFooterSlots(withOfficialPlugins()).filter(slot => slot.pinned).map(slot => slot.id)).toEqual([...HOST_PINNED_RAIL_IDS])
  })

  it('其余按 order 升序：日程 → 出口（代理）→ 定时任务，都是官方预置插件', () => {
    const rest = railFooterSlots(withOfficialPlugins()).filter(slot => !slot.pinned)

    expect(rest.map(slot => slot.id)).toEqual(['agenda', 'egress', 'cron'])
    expect(rest.map(slot => slot.order)).toEqual([40, 45, 50])
    expect(rest.map(slot => slot.providedBy)).toEqual([
      'plobi.official.agenda',
      'plobi.official.proxy',
      'plobi.official.cron'
    ])
  })

  it('官方预置插件默认装、可以关；钉死的三件关不掉', () => {
    const registry = withOfficialPlugins({
      removed: ['sidebar/bottom/agenda', 'sidebar/bottom/cron', 'sidebar/bottom/gateway-health']
    })

    const ids = railFooterSlots(registry).map(slot => slot.id)

    expect(ids).not.toContain('agenda')
    expect(ids).not.toContain('cron')
    // 宿主自己那三格：别人把它删了也照旧在。
    expect(ids).toContain('system:settings')
    expect(ids).toContain('gateway-health')
    expect(ids).toContain('agents')
  })

  it('插件能往底栏插一格（宿主给容器，插件给内容）', () => {
    const registry = withOfficialPlugins({
      contributions: [{
        id: 'notes',
        icon: 'note',
        kind: 'status-item',
        labelKey: 'sidebar.nav.diary',
        order: 60,
        position: 'sidebar',
        region: 'bottom',
        slotId: 'sidebar/bottom/notes'
      }]
    })

    const slots = railFooterSlots(registry)
    const inserted = slots.find(slot => slot.id === 'notes')

    expect(slots.map(slot => slot.id)).toEqual(['system:settings', 'gateway-health', 'agents', 'agenda', 'egress', 'cron', 'notes'])
    expect(inserted?.pinned).toBe(false)
    expect(inserted?.icon).toBe('note')
    expect(inserted?.labelKey).toBe('sidebar.nav.diary')
  })

  it('声明字段被真的消费：icon／labelKey／由 route 算出的 opens 都读得到', () => {
    const slots = railFooterSlotMap()
    const settings = slots.get('system:settings')

    expect(settings?.icon).toBe('gear')
    expect(settings?.labelKey).toBe('sidebar.nav.settings')
    // 设置点开是整屏那张设置页（用户 12-09：opens 由 route 算，不再抄声明里那个
    // `'settings'` 散名字——`/settings` 落在 `OVERLAY_VIEWS` 里就是整屏）。
    expect(settings?.opens).toBe('overlay')
    expect(settings?.providedBy).toBe('builtin')

    // 网关／出口点开是面板，子代理是整屏 overlay。
    expect(slots.get('gateway-health')?.opens).toBe('panel')
    expect(slots.get('egress')?.opens).toBe('panel')
    expect(slots.get('agents')?.opens).toBe('overlay')
  })

  it('opens 路由驱动：有 route 的一律按落点算，不认声明里手写的散名字', () => {
    // 落点在整屏里的那几个（`OVERLAY_VIEWS`）——含 `cron` 与 `agents`。
    expect(opensForRoute(CRON_ROUTE)).toBe('overlay')
    expect(opensForRoute(AGENTS_ROUTE)).toBe('overlay')
    // 主区那一片的（`SHELL_PAGE_VIEWS` 之类）算 panel。
    expect(opensForRoute(MESSAGING_ROUTE)).toBe('panel')
    expect(opensForRoute(KNOWLEDGE_ROUTE)).toBe('panel')
    // 不在路由表里 / 没给 route ⇒ 交给声明自己说。
    expect(opensForRoute(undefined)).toBeUndefined()
    expect(opensForRoute('/not-a-route')).toBeUndefined()

    // 整列里凡是写得出 route 的那几格，opens 必须与路由算出来的一致。
    for (const slot of railFooterSlots()) {
      if (slot.route) {
        expect(`${slot.id}=${slot.opens}`).toBe(`${slot.id}=${opensForRoute(slot.route)}`)
      }
    }
  })

  it('作用域：子代理是这一摊的，网关／出口是整机的', () => {
    const scopes = new Map(railFooterSlots(withOfficialPlugins()).map(slot => [slot.id, slot.scope]))

    expect(scopes.get('agents')).toBe('agent')
    expect(scopes.get('gateway-health')).toBeUndefined()
    expect(scopes.get('egress')).toBeUndefined()
  })

  it('顺序以单子为准，状态栏那边怎么排的不算；没挂上或该藏的不占位', () => {
    const shuffled = [...EVERY_TODAY].reverse()

    expect(pickRailFooterItems(shuffled).map(i => i.id)).toEqual([...RAIL_FOOTER_IDS])

    // 还没挂上（管道这个时候没有这一格）⇒ 不占位。
    const withoutEgress = EVERY_TODAY.filter(i => i.id !== 'egress')

    expect(pickRailFooterItems(withoutEgress).map(i => i.id)).toEqual(
      RAIL_FOOTER_IDS.filter(id => id !== 'egress')
    )

    // 该藏的（hidden）⇒ 也不占位。
    const gatewayHidden = EVERY_TODAY.map(i => (i.id === 'gateway-health' ? item(i.id, { hidden: true }) : i))

    expect(pickRailFooterItems(gatewayHidden).map(i => i.id)).not.toContain('gateway-health')
  })

  it('左侧顶区那几个全局页面不再混进底栏（命令中心还是顶区的一条导航行）', () => {
    expect(RAIL_FOOTER_IDS).not.toContain('command-center')
    expect(RAIL_FOOTER_IDS).not.toContain('haptics')
    expect(RAIL_FOOTER_IDS).not.toContain('keybinds')
  })
  /**
   * 用户 12-09：「状态栏项别靠 id 撞名」。
   *
   * 此前一枚管道项要落到哪一格，靠的是**它的 `id` 与槽位 id 逐字相同**——`id` 同时
   * 当 React key、管道键、槽位键用。后果不是报错，是静悄悄少一枚：`system:settings`
   * 那种带前缀的格子，管道那枚写个 `settings` 就没了；反过来改个显示用的键，也掉。
   * 现在落哪一格由 `railSlotId` 说，`id` 随便起。
   */
  it('挂哪一格由 railSlotId 说，id 改叫什么都照样落进同一格', () => {
    const renamed = EVERY_TODAY.map(i =>
      i.id === 'gateway-health' ? { id: 'gateway', railSlotId: 'gateway-health' } : i
    )

    expect(railSlotKey({ id: 'gateway', railSlotId: 'gateway-health' })).toBe('gateway-health')
    // 没写 railSlotId 的退回 id（存量那几个不炸）。
    expect(railSlotKey({ id: 'agents' })).toBe('agents')
    // 顺序照旧、一枚不少——`gateway-health` 那一格仍然是它，只是管道里那枚改了名。
    expect(pickRailFooterItems(renamed).map(i => i.id)).toEqual([
      ...RAIL_FOOTER_IDS.map(id => (id === 'gateway-health' ? 'gateway' : id))
    ])
  })

  it('railSlotId 指错格子就不挂（错在声明，别指望它顶替别的格）', () => {
    const mistyped = EVERY_TODAY.map(i =>
      i.id === 'gateway-health' ? { id: 'gateway', railSlotId: 'gateway' } : i
    )

    expect(pickRailFooterItems(mistyped).map(i => i.id)).not.toContain('gateway-health')
    expect(pickRailFooterItems(mistyped).map(i => i.id)).not.toContain('gateway')
  })
})
