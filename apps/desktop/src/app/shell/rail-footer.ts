import { isOverlayView, viewForRoute } from '../routes'

import {
  createSlotRegistry,
  DEFAULT_SLOT_DECLARATION,
  HOST_PINNED_RAIL_IDS,
  type SlotContent,
  type SlotDeclaration,
  type SlotRegistry
} from './slot-registry'
import type { StatusbarItem } from './statusbar-controls'

/**
 * 左栏底栏（`sidebar` / `bottom` 区）这一列。
 *
 * **数据源是注册表，不是常量**（用户 12-03：「本意我希望都是插件化的」）：此前这里读
 * `DEFAULT_SLOT_DECLARATION` 那份写死的常量，于是用户 `slots.removed` 关掉某一条、插件
 * 新贡献一条，屏上都不动——底栏对用户与插件都不可配，声明表只是被人抄了一遍。
 * 现在一律走 `SlotRegistry`：出厂默认 → 插件贡献 → 用户关掉，三步都在注册表里算完。
 *
 * **宿主钉死的三件**（用户 12-03：「宿主规定肯定要有设置、网关、子代理」）写在
 * `HOST_PINNED_RAIL_IDS`：它们**排在最前、顺序由宿主定**，而且**即使被
 * `slots.removed` 划掉也照旧出现**（宿主自己那一份永远在）。其余每一格——日程、定时任务、
 * 代理（出口）——都是**官方预置插件**：默认装、可以关。
 *
 * ⚠️ **它是另一种 slot 家族**（用户 11-25 22:2x：「我们侧边栏底部的图标是**另一种
 * slot**」）：`status-item`（状态栏那一件）——形状与上面那排一样（一枚小图标按钮），
 * **宿主管的东西不同**：内容来自状态栏管道、点开是整屏或一小张面板。
 *
 * **顺序判据是 `order`**（不是测试里那份写死的清单，也不是 `props.opens`）：钉死的三件
 * 之后，其余按 `order` 升序。`opens`（整屏 / 主区那一片）**只决定点开形态**，由 `route`
 * 算出来，不参与排序——这一格的注释此前把两件事写混了。
 *
 * ⚠️ 写脑待批那一枚**不在这一列**（`WP-MIND-CONSENT-EVENTS`）：入口搬进对话卡抬头
 * （`app/shell/chat-top-bar.tsx`），与票面待批并排——要点头的东西在说话那张卡上。
 *
 * 挂在 `StatusbarControls` 的 `dock + inline` 那一支上（左栏底部专用），不挂左栏调用方。
 */

/** 底栏一格从声明里拿到的全部信息（渲染层只认这一份，别再手工拼一张表）。 */
export interface RailFooterSlot {
  id: string
  order: number
  /** 宿主钉死的三件：不可关、排最前。 */
  pinned: boolean
  /** 声明里的图标名（codicon）。 */
  icon?: string
  /** 声明里的 i18n 点号路径；宿主用 `resolveSlotLabel` 翻译。 */
  labelKey?: string
  /** 声明自带的纯文本文案（插件没有宿主那套 i18n key，直接给字）。 */
  label?: string
  /** 声明里的落点（插件自己说点开去哪；内置那几格也写 route，点开形态由它算）。 */
  route?: string
  /** 点开是整屏（`overlay`）还是主区那一片（`panel`）——由 `route` 算，见 `opensForRoute`。 */
  opens?: string
  providedBy?: string
  scope?: string
  declaration: SlotDeclaration
}

function statusItemDeclarations(registry: SlotRegistry): readonly SlotDeclaration[] {
  return registry.slotsFor('sidebar', 'bottom').filter(slot => slot.kind === 'status-item')
}

function pinnedFallback(id: string): SlotDeclaration | undefined {
  // 用户整份替换声明表时可能把钉死的那三格也删了：那一份没有就退回出厂那一份，
  // 宿主自己那一格不许因为别人换了张表就消失。
  return DEFAULT_SLOT_DECLARATION.find(
    slot => slot.position === 'sidebar' && slot.kind === 'status-item' && slot.id === id
  )
}

/**
 * 点开是什么只有两种答案，**不再允许第三种写法**。
 *
 * 此前声明里在这一格写的是散名字（`'capabilities'`、`'artifacts'`、`'agent-roster'`、
 * `'pending-inbox'`、`'settings'` …），既不是枚举也不是路由，前端只把它抄进
 * `data-opens` 就再没人读——同一格"点开是整屏还是主区那一片"，跟 `route` 说的是不是
 * 一回事全靠手写自觉（用户 12-09：`opens` 落地成路由驱动）。
 */
export type RailOpens = 'overlay' | 'panel'

/**
 * 落点 ⇒ 点开形态：命中 `OVERLAY_VIEWS` 的是**整屏**，命中其它路由的是**主区那一块**。
 *
 * 只有一种情况退回声明自己说：这一格没有 `route`（网关健康、出口那两枚弹的是小面板，
 * 页面里没有对应路由）。有 `route` 就以路由为准——声明里手写的值与路由不一致时，
 * **错的是声明**，不是路由。
 */
export function opensForRoute(route?: string): RailOpens | undefined {
  const view = route ? viewForRoute(route) : undefined

  return view ? (isOverlayView(view) ? 'overlay' : 'panel') : undefined
}

function toRailSlot(slot: SlotDeclaration, pinned: boolean, content?: SlotContent): RailFooterSlot {
  // 出厂那一份与插件贡献住在两处：出厂写在 `slot.default`，插件贡献由注册表按 `contentFor`
  // 交回来（合并规则见 `createSlotRegistry`）⇒ 两处都看一眼，插件的图标与字才出得来。
  const declared = slot.default
  const route = typeof content?.route === 'string' ? content.route : declared?.route
  // 点开形态由落点算（有 route 就不看声明里那个散名字了，见 `opensForRoute`）。
  const opens = opensForRoute(route) ?? slot.props.opens
  const label = typeof content?.label === 'string' ? content.label : undefined

  return {
    id: slot.id,
    order: slot.order,
    pinned,
    icon: content?.icon ?? declared?.icon,
    labelKey: content?.labelKey ?? declared?.labelKey,
    label: label ?? (typeof declared?.label === 'string' ? declared.label : undefined),
    route,
    opens: typeof opens === 'string' ? opens : undefined,
    providedBy: content?.providedBy ?? declared?.providedBy,
    scope: slot.scope,
    declaration: slot
  }
}

/**
 * 底栏那一列（顺序 = 钉死三件在前 + 其余按 `order`）。
 *
 * 不给 `registry` 时用出厂注册表（测试与模块级常量用）；屏上一律传当前注册表，
 * 这样 `slots.removed` 与插件贡献才真的生效。
 */
export function railFooterSlots(registry: SlotRegistry = createSlotRegistry()): readonly RailFooterSlot[] {
  const declared = statusItemDeclarations(registry)

  const pinned = HOST_PINNED_RAIL_IDS.map(id => {
    const slot = declared.find(candidate => candidate.id === id) ?? pinnedFallback(id)

    return slot ? toRailSlot(slot, true, registry.contentFor('sidebar', 'bottom', slot.id)) : undefined
  }).filter((slot): slot is RailFooterSlot => Boolean(slot))

  const rest = declared
    .filter(slot => !HOST_PINNED_RAIL_IDS.includes(slot.id))
    // `contentFor` 空 ⇒ 这一格被用户关掉了（不是藏起来，是真的没有内容）。
    .filter(slot => Boolean(registry.contentFor('sidebar', 'bottom', slot.id)))
    .sort((a, b) => a.order - b.order)
    .map(slot => {
      const content = registry.contentFor('sidebar', 'bottom', slot.id)

      return toRailSlot(slot, false, content)
    })

  return [...pinned, ...rest]
}

/** 只要 id 名单时用它（顺序同上）。 */
export function railFooterIds(registry: SlotRegistry = createSlotRegistry()): readonly string[] {
  return railFooterSlots(registry).map(slot => slot.id)
}

/** id → 那一格（渲染时按 id 取声明字段：icon／labelKey／route 派生出的 opens）。 */
export function railFooterSlotMap(registry?: SlotRegistry): Map<string, RailFooterSlot> {
  return new Map(railFooterSlots(registry).map(slot => [slot.id, slot]))
}

/**
 * 出厂态的单子（钉死三件 + 官方预置插件）——**只用于常量与测试**。
 * 屏上别读它，读 `railFooterSlots(registry)`：常量是出厂那一刻的快照，读它就等于
 * 用户关不掉、插件插不进。
 */
export const RAIL_FOOTER_IDS: readonly string[] = railFooterIds()

/**
 * 状态栏项 ⇒ 它挂的那一格。
 *
 * 管道交上来的每一枚，`id` 只该当 React key 用；它落哪一格由 `railSlotId` 说。
 * 没写 `railSlotId` 的（老代码）退回 `id`——**这一条只是为了不炸存量**，
 * 不要再往新项上抄：`id` 与槽位同名时，改个名就静悄悄少一枚，报错都没有。
 */
export function railSlotKey(item: { id: string; railSlotId?: string }): string {
  return item.railSlotId ?? item.id
}

/** 按上面那张单子取，顺序以单子为准；没在这一刻存在的（hidden／还没挂上）就不占一格。 */
export function pickRailFooterItems(
  items: readonly StatusbarItem[],
  registry: SlotRegistry = createSlotRegistry()
): StatusbarItem[] {
  return railFooterIds(registry)
    .map(id => items.find(item => railSlotKey(item) === id))
    .filter((item): item is StatusbarItem => Boolean(item) && !item?.hidden)
}
