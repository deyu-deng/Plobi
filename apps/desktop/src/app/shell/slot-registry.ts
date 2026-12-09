/**
 * 界面外壳的挂载点（slot）—— 裁定 239 / 规格 `Docs/specs/shell-slots.md`。
 *
 * **slot ＝ 宿主分配好位置与形状契约的一个挂载点；宿主管形状，插件填内容。**
 *
 * 它**不是"一个能塞任何东西的黑洞"**：每个 slot 说清——
 * id／属于哪个位置／那一块区域／哪种形状家族／位置与顺序／插件能往里放什么（props 契约）／
 * 默认挂什么。
 *
 * ## 位置 ＋ 区域 ＋ 形状家族（**分层封闭枚举**）
 *
 * 位置与区域都是**封闭枚举**（`SLOT_LAYOUT`，一个位置有哪几块区域在那里点名）——
 * 插错一个拼错的 `region` **不再静默不渲染**：类型层直接报错，运行时由
 * `normalizeSlotRegion` 兜一层旧值/别名。
 *
 * | 位置 | 区域 | 家族 | 说明 |
 * |---|---|---|---|
 * | sidebar | `top` | `entry-row` | 上面那排导航格子（图标＋文字，钉在顶上不滚动） |
 * | sidebar | `middle` | `panel` | 中间那一大块：**名单 ↔ 外包** 两页来回切（会滚动） |
 * | sidebar | `middle-global` | 任意 | 中段**全局分区**（在 `middle` 之上那一截；与 `middle-agent` 同一块的两半） |
 * | sidebar | `middle-agent` | 任意 | 中段**当前 Agent 分区**（在 `middle` 之下那一截） |
 * | sidebar | `bottom-nav` | `entry-row` | 展开态底部那排按钮（**与上面同形状、作用域是当前这个 Agent**） |
 * | sidebar | `bottom` | `status-item` | 最下面那排状态栏小图标（内容来自状态栏管道） |
 * | chat-card | `top-right` | `entry-row` | 对话卡右上角那几枚（档案／待放行／写脑待批） |
 * | workspace | `tabs` | `entry-row` | 工作区的页签条 |
 * | settings | `sections` | `section` | 设置屏那一段一段（一段＝一组配置字段） |
 * | command-center | `sections` | `section` | 命令中心那一段一段（一段＝一块屏） |
 * | composer | `controls` | `entry-row` | 输入框右下角那一排（一格＝一个控件位） |
 * | overlay | `center` / `side` / `toast` | 任意 | 盖在外壳上的弹层（**尺寸与圆角归宿主**，插件只填内容） |
 *
 * ⚠️ 外壳**仍是三个位置**（侧边栏、一张对话卡片、工作区）：`settings`／`command-center`／
 * `composer`／`overlay` 是**盖在壳上的**那几族（整屏卡／一排控件／弹层），不是第四套界面。
 *
 * ⚠️ **同一个短名可能在两块区域里各出现一次**（`agenda`：左栏下面那枚 ＋ 工作区那个
 * 页签）⇒ **slot 的身份是「位置＋区域＋短名」**，不是短名本身。
 *
 * **出厂那一份＝默认插件**（用户 11-25 12:0x 拍定）：它与用户装的插件走同一条
 * 注册表、同一个 slot、同一套开关——**用户可以把它关掉**。
 */

import {
  AGENTS_ROUTE,
  APP_ROUTES,
  ARTIFACTS_ROUTE,
  COMMAND_CENTER_ROUTE,
  CRON_ROUTE,
  MESSAGING_ROUTE,
  SETTINGS_ROUTE,
  SKILLS_ROUTE,
  STARMAP_ROUTE
} from '../routes'

import { resolveSlotLabel } from './slot-labels'

/**
 * **宿主声明过的位置 → 那个位置里的区域**（分层封闭枚举的唯一真源）。
 *
 * 规矩两条：
 * 1. **位置封闭**：`SlotPosition` 就是这张表的键 ⇒ 插件写错一个位置名，类型层直接报错；
 * 2. **区域封闭**：某个位置有哪几块区域，就是这张表里那几项 ⇒ 拼错一个 `region`
 *    不再"静默不渲染"（以前 `region` 是自由 string，插错就静默消失）。
 *
 * 规格：`Docs/specs/shell-slots.md`（本文档的唯一真源）。
 */
export const SLOT_LAYOUT = {
  sidebar: ['top', 'middle', 'middle-global', 'middle-agent', 'bottom-nav', 'bottom'],
  'chat-card': ['top-right'],
  workspace: ['tabs'],
  settings: ['sections'],
  'command-center': ['sections'],
  composer: ['controls'],
  overlay: ['center', 'side', 'toast']
} as const

/** 宿主声明过的位置。 */
export type SlotPosition = keyof typeof SLOT_LAYOUT

/** 某个位置里的区域（分层：`SlotRegionOf<'sidebar'>` 只认那六块）。 */
export type SlotRegionOf<P extends SlotPosition> = (typeof SLOT_LAYOUT)[P][number]

/** 全部位置上的全部区域（联合）。 */
export type SlotRegion = SlotRegionOf<SlotPosition>

/** 宿主声明过的位置（插件自己声明 slot 时，位置只能从这里挑）。 */
export const POSITIONS = Object.keys(SLOT_LAYOUT) as readonly SlotPosition[]

/**
 * **旧值 / 别名**——以前 `region` 是自由 string，外面可能已经写了别的叫法。
 *
 * 认得的别名**归一**到今天的正名（不报错、不静默丢）；不认得的**原样留着**
 * （前向兼容：宿主还没升级时的插件不会被一棍子打死）。
 */
export const LEGACY_SLOT_REGION_ALIASES: Readonly<Record<string, SlotRegion>> = {
  'bottom-bar': 'bottom-nav',
  'bottom-buttons': 'bottom-nav',
  'button-row': 'bottom-nav',
  'middle-global-items': 'middle-global',
  'middle-agent-items': 'middle-agent',
  'agent-section': 'middle-agent',
  'global-section': 'middle-global',
  input: 'controls',
  'composer-controls': 'controls',
  tabs: 'tabs',
  'top-right-buttons': 'top-right',
  section: 'sections',
  'overlay-side': 'side',
  'overlay-center': 'center'
}

/** 这是个宿主认得的区域吗（按位置查）。 */
export function isSlotRegion(position: SlotPosition, region: string): region is SlotRegion {
  const regions = SLOT_LAYOUT[position] as readonly string[] | undefined

  return Boolean(regions?.includes(region))
}

/**
 * 把 `region` 归一成今天的正名：正名原样返回、别名映射过去、不认得的原样返回。
 *
 * **不改 slot 的身份**（`位置/区域/短名` 拼出来的 key 会跟着变 ⇒ 只对旧别名生效，
 * 今天的正名一个都不动，所以已有的 `slots.removed` 记录照旧命中）。
 */
export function normalizeSlotRegion(position: SlotPosition, region: string): string {
  if (isSlotRegion(position, region)) {
    return region
  }

  const alias = LEGACY_SLOT_REGION_ALIASES[region]

  return alias ?? region
}

/** 位置是不是宿主声明过的那几个之一（插件自己声明 slot 时闸门）。 */
export function isSlotPosition(value: unknown): value is SlotPosition {
  return typeof value === 'string' && (POSITIONS as readonly string[]).includes(value)
}

/**
 * 形状家族——**同一族的挂载点，宿主管的规矩一样**。
 *
 * `entry-row`＝一排格子（侧边栏上面那排、对话卡那三枚、工作区页签条）；
 * `panel`＝一整块面板（侧边栏中间那一大块）；
 * `action`＝**一个独立的行动按钮**——它不是导航行里的一格，**用不同的组件渲染**
 * （DSH 那个「New Session」：透明底＋内描边的一枚整行按钮，与那些图标行一眼分得开）。
 * `status-item`＝**状态栏那一件**（用户 11-25 22:2x：「我们侧边栏底部的图标是**另一种
 * slot**」）——左栏下面那排：图标、无文字标签、**内容来自状态栏管道**（宿主自己的状态）、
 * 点开是**整屏**（`props.opens: 'overlay'`）或**一小张面板**（`'panel'`）。
 *
 * ⚠️ **形状像 ≠ 同一族**：左栏下面那排的**形状**与上面那排一样（一枚小图标按钮，
 * 用户 11-25 12:2x「上面和下面其实差不多」），但**宿主管的东西不同**——上面那排是
 * **导航**（点开去某个页面），下面那排是**状态栏那一件**（内容来自管道、反映一件状态）。
 */
export type SlotKind = 'action' | 'entry-row' | 'panel' | 'status-item' | 'section'

/** 一格的形状约束——**宿主定，插件不能越界**。 */
export interface SlotShape {
  /** 画不画图标。 */
  icon: boolean
  /** 写不写标题。 */
  label: boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// 尺寸与圆角：**一律归宿主**（插件只能在档位里挑，不许给 px）
// ─────────────────────────────────────────────────────────────────────────────

/** 尺寸档（宿主把它翻成具体的高度／图标大小／间距与 class）。 */
export type SlotSize = 'xs' | 'sm' | 'md' | 'lg'

/** 圆角档（宿主把它翻成具体的圆角像素与 class）。 */
export type SlotRadius = 'none' | 'sm' | 'md' | 'lg' | 'full'

/**
 * 一格的尺寸与圆角。
 *
 * 用户 11-27 拍的口径：**「底栏一排按钮统一尺寸圆角由宿主定义的 overlay」**——
 * 也就是说**尺寸与圆角是宿主的契约，不是插件的自由**：插件只能挑档位，
 * 真值由 `SLOT_SIZE_TOKENS` / `SLOT_RADIUS_TOKENS` 那张表说了算（改一处全改）。
 */
export interface SlotFrame {
  /** 尺寸档；不给 ⇒ 按「形状家族 → 位置」的默认档。 */
  size?: SlotSize
  /** 圆角档；不给 ⇒ 同上。 */
  radius?: SlotRadius
  /** 宽度：按内容（`auto`）还是撑满那一块（`fill`）。 */
  width?: 'auto' | 'fill'
}

/**
 * 作用域——**显式字段，不再靠「区域＋约定」猜**。
 *
 * 用户 11-25 22:4x：「上面的消息平台和知识库一般是全局的，下面的一般是控制目前显示的
 * 这个 Agent 的组件」⇒ 同一族形状、两样作用域。闸门就一个字段：`scope`。
 */
export type SlotScope = 'global' | 'agent'

/**
 * 渲染通道：**浅的那一步只有落点，深的那一步插件自带渲染**。
 *
 * - `navigate`：靠 `route` / `view` 让宿主去渲染（今天的出厂那几格全是这一条）；
 * - `render`：`render.name` 指向一张**登记表**里的名字——**名字而不是函数**
 *   （声明是数据，序列化得过去；沙箱落地前不许在界面上跑插件代码）。
 */
export type SlotChannel = 'navigate' | 'render'

/** 插件自带渲染时给的那一样：登记名 ＋ 只读数据。 */
export interface SlotRenderRef {
  /** 登记名（宿主那张渲染登记表里的键；插件装上时登记、卸下时撤）。 */
  name: string
  /** 传给那个渲染者的只读数据（**只有数据**，没有函数）。 */
  props?: Record<string, unknown>
}

/** 尺寸档 → 真值（高度／图标／间距／class）。**唯一的真源**。 */
export const SLOT_SIZE_TOKENS: Readonly<
  Record<SlotSize, { height: number; iconSize: number; gap: number; className: string }>
> = {
  xs: { height: 24, iconSize: 14, gap: 4, className: 'h-6 text-[11px]' },
  sm: { height: 28, iconSize: 16, gap: 6, className: 'h-7 text-xs' },
  md: { height: 32, iconSize: 16, gap: 8, className: 'h-8 text-sm' },
  lg: { height: 40, iconSize: 20, gap: 10, className: 'h-10 text-sm' }
}

/**
 * 圆角档 → 真值。
 *
 * `sm`＝6px（`rounded-md` 的真值）：`Docs/specs/desktop-design-system.md` 那条「只有图标
 * 按钮带共享的 4px 圆角」在 Tailwind v4 下落在 `rounded-md`＝6px 上——**改这里就是改全站
 * 图标按钮的圆角**。此前这里写 4 而 class 是 `rounded-md`（6px），值与类对不上；12-03 底栏
 * 并轨时按类对齐成 6。
 */
export const SLOT_RADIUS_TOKENS: Readonly<Record<SlotRadius, { radius: number; className: string }>> = {
  none: { radius: 0, className: 'rounded-none' },
  sm: { radius: 6, className: 'rounded-md' },
  md: { radius: 8, className: 'rounded-lg' },
  lg: { radius: 12, className: 'rounded-xl' },
  full: { radius: 9999, className: 'rounded-full' }
}

/**
 * 底栏那一格的真值（用户 12-03：「底栏一排按钮统一尺寸圆角由宿主定义」）。
 *
 * **唯一真源在这里**：`styles.css` 不再写死 24×22／4px，只通过 CSS 变量取值——变量由
 * `statusbar-controls.tsx` 从这一份注入（TS → CSS 变量 → CSS）。收起条那一枚按钮
 * （`sidebar-strip.tsx` 的 `StripButton`）也照这一份，所以两态同尺寸同圆角，
 * 不再靠「逐行对齐」手工抵消两套数值。
 */
export const RAIL_STATUS_ITEM_FRAME = {
  size: SLOT_SIZE_TOKENS.sm.height,
  iconSize: SLOT_SIZE_TOKENS.sm.iconSize,
  radius: SLOT_RADIUS_TOKENS.sm.radius
} as const

/**
 * 宿主钉死的三件（用户 12-03：「宿主规定肯定要有设置、网关、子代理」）。
 *
 * 顺序也由宿主定（设置最左）。用户 `slots.removed` 与插件贡献都**动不了**这三格；
 * 其余每一格（日程／定时任务／代理……）都是**官方预置插件**，默认装、可以关。
 */
export const HOST_PINNED_RAIL_IDS: readonly string[] = ['system:settings', 'gateway-health', 'agents']

/** 形状家族给的默认档（比位置更近，优先级高于位置默认）。 */
const KIND_FRAME_DEFAULTS: Readonly<Record<SlotKind, SlotFrame>> = {
  action: { size: 'lg', radius: 'md', width: 'fill' },
  'entry-row': { size: 'md', radius: 'sm', width: 'auto' },
  panel: { size: 'md', radius: 'md', width: 'fill' },
  'status-item': { size: 'sm', radius: 'sm', width: 'auto' },
  section: { size: 'md', radius: 'md', width: 'fill' }
}

/** 每个位置的默认档（最远那一层）＋ 那句说明 ＋ 默认作用域。 */
export interface SlotPositionMeta {
  /** 哪个位置。 */
  position: SlotPosition
  /** 那个位置里的区域。 */
  regions: readonly SlotRegion[]
  /** 那个位置默认的尺寸／圆角／宽度。 */
  frame: Readonly<Required<SlotFrame>>
  /** 那个位置默认的作用域（`region` 归不了类时用这一条）。 */
  scope: SlotScope
  /** 那一块是干什么的（规格里那句说明）。 */
  summary: string
}

/** 位置那一层的元信息（**规格与实现共用这一份**，别再各写一份清单）。 */
export const SLOT_POSITION_META: Readonly<Record<SlotPosition, SlotPositionMeta>> = {
  sidebar: {
    position: 'sidebar',
    regions: SLOT_LAYOUT.sidebar,
    frame: { size: 'md', radius: 'sm', width: 'auto' },
    scope: 'global',
    summary: '侧边栏：顶区导航／中区（全局分区＋当前 Agent 分区）／底栏按钮排／最下面状态栏'
  },
  'chat-card': {
    position: 'chat-card',
    regions: SLOT_LAYOUT['chat-card'],
    frame: { size: 'sm', radius: 'sm', width: 'auto' },
    scope: 'global',
    summary: '对话卡顶栏右上角：卡片操作与插件带来的那几枚'
  },
  workspace: {
    position: 'workspace',
    regions: SLOT_LAYOUT.workspace,
    frame: { size: 'sm', radius: 'sm', width: 'auto' },
    scope: 'global',
    summary: '工作区页签（官方预装与第三方插件同一条通道）'
  },
  settings: {
    position: 'settings',
    regions: SLOT_LAYOUT.settings,
    frame: { size: 'md', radius: 'md', width: 'fill' },
    scope: 'global',
    summary: '设置屏的分区（一段＝一组配置字段）'
  },
  'command-center': {
    position: 'command-center',
    regions: SLOT_LAYOUT['command-center'],
    frame: { size: 'md', radius: 'md', width: 'fill' },
    scope: 'global',
    summary: '命令中心的分区（一段＝一块屏）'
  },
  composer: {
    position: 'composer',
    regions: SLOT_LAYOUT.composer,
    frame: { size: 'sm', radius: 'sm', width: 'auto' },
    scope: 'global',
    summary: '输入区右下角那一排控件位'
  },
  overlay: {
    position: 'overlay',
    regions: SLOT_LAYOUT.overlay,
    frame: { size: 'md', radius: 'lg', width: 'fill' },
    scope: 'global',
    summary: '盖在外壳上的弹层（尺寸圆角归宿主，插件只填内容）'
  }
}

/** 一块区域在宿主眼里是「当前这个 Agent 的」还是「全局／整机的」。 */
const AGENT_SCOPED_REGIONS: readonly string[] = ['bottom-nav', 'middle-agent']

/**
 * 这一格的作用域：**显式声明 > 区域默认 > 全局**。
 *
 * 老声明只给了 `region`（没给 `scope`）⇒ 这里按用户 11-25 22:4x 的口径补出来
 * （底栏那排＝当前 Agent 的、中段 agent 分区＝当前 Agent 的、其余＝全局）。
 */
export function slotScopeOf(slot: { region?: string; scope?: SlotScope }): SlotScope {
  if (slot.scope) {
    return slot.scope
  }

  const region = slot.region ? (LEGACY_SLOT_REGION_ALIASES[slot.region] ?? slot.region) : ''

  return AGENT_SCOPED_REGIONS.includes(region) ? 'agent' : 'global'
}

/**
 * 把**作用域**落到内容上：内容自己写了听内容的，否则听声明，再否则按区域补。
 *
 * 为什么要落到内容上：渲染那一层（侧栏、页签、卡片顶栏……）手里只有 `content`，
 * 它得知道这一格是全局的还是当前 Agent 的——不该再各自猜一遍。
 */
function withSlotScope(slot: SlotDeclaration | undefined, content: SlotContent): SlotContent {
  if (content.scope) {
    return content
  }

  const scope = slot ? (slot.scope ?? slotScopeOf(slot)) : 'global'

  return { ...content, scope }
}

/** 一格的尺寸／圆角，已经翻成真值（宿主渲染时要的就是这一份）。 */
export interface ResolvedSlotFrame {
  size: SlotSize
  radius: SlotRadius
  width: 'auto' | 'fill'
  /** 高度（px）。 */
  height: number
  /** 图标大小（px）。 */
  iconSize: number
  /** 格内间距（px）。 */
  gap: number
  /** 圆角（px）。 */
  radiusPx: number
  /** 宿主给的那串 class（**唯一来源**：不许插件自己写尺寸/圆角 class）。 */
  className: string
}

/**
 * 把「插件想怎样」翻成「宿主给什么」：`content.size/radius` > `声明.frame` > 家族默认 > 位置默认。
 *
 * 这条链路就是「**尺寸圆角归宿主**」的落点：插件表达意图（档位），宿主给真值。
 */
export function resolveSlotFrame(input: {
  position: SlotPosition
  kind: SlotKind
  frame?: SlotFrame
  size?: SlotSize
  radius?: SlotRadius
  width?: 'auto' | 'fill'
}): ResolvedSlotFrame {
  const meta = SLOT_POSITION_META[input.position] ?? SLOT_POSITION_META.sidebar
  const kindDefault = KIND_FRAME_DEFAULTS[input.kind] ?? {}
  const size = input.size ?? input.frame?.size ?? kindDefault.size ?? meta.frame.size
  const radius = input.radius ?? input.frame?.radius ?? kindDefault.radius ?? meta.frame.radius
  const width = input.width ?? input.frame?.width ?? kindDefault.width ?? meta.frame.width
  const sizeToken = SLOT_SIZE_TOKENS[size] ?? SLOT_SIZE_TOKENS.md
  const radiusToken = SLOT_RADIUS_TOKENS[radius] ?? SLOT_RADIUS_TOKENS.sm

  return {
    size,
    radius,
    width,
    height: sizeToken.height,
    iconSize: sizeToken.iconSize,
    gap: sizeToken.gap,
    radiusPx: radiusToken.radius,
    className: [sizeToken.className, radiusToken.className, width === 'fill' ? 'w-full' : ''].filter(Boolean).join(' ')
  }
}

/** 某个 slot 的尺寸圆角（声明 ＋ 它自己那份内容一起看）。 */
export function slotFrameFor(
  slot: Pick<SlotDeclaration, 'position' | 'region' | 'kind' | 'frame'>,
  content?: SlotContent | null
): ResolvedSlotFrame {
  return resolveSlotFrame({
    position: slot.position,
    kind: slot.kind,
    frame: slot.frame,
    size: content?.size,
    radius: content?.radius,
    width: content?.width
  })
}

/**
 * 这一格走哪个通道：有 `render` ⇒ 插件自带渲染；有 `route`/`view` ⇒ 宿主按落点渲染；
 * 两样都没有 ⇒ **没有通道**（那一格画不出来，调用方应当跳过——不留死按钮）。
 */
export function slotChannelOf(content: Pick<SlotContent, 'route' | 'view' | 'render' | 'channel'>): SlotChannel | undefined {
  if (content.channel === 'render' && content.render?.name) {
    return 'render'
  }

  if (content.render?.name) {
    return 'render'
  }

  if (content.route || content.view) {
    return 'navigate'
  }

  return undefined
}


/**
 * 一格里的东西。
 *
 * 全是**数据**——没有组件、没有函数：浅的那一步（声明式 slot）不许插件在界面上
 * 执行代码（那要打包链＋沙箱＋权限模型，是"深"的那一步）。
 */
export interface SlotContent {
  /** 屏上/路由那一侧用的短名（出厂那几格就是它自己的名字）。 */
  id: string
  /** 图标名（codicon）。 */
  icon?: string
  /** 屏上写的名字——插件来的格子用这个（出厂那几格走 i18n 的键）。 */
  label?: string
  /** i18n 的键（出厂那几格的标题走它）。 */
  labelKey?: string
  /** 点开去哪儿。 */
  route?: string
  /**
   * 这一格显示应用的哪一页（`AppView` 的 id）。
   *
   * **插件的页签靠它拿到真内容**：浅的那一步插件不能在界面上执行代码，所以那一格
   * 由**宿主**按这个 view 找到应用里的那一页并渲染（不是一个占位）——见 `app/views.ts`。
   */
  view?: string
  /**
   * 这一格显示**哪几个配置字段**（设置屏那一族：一段＝一组配置字段）。
   *
   * 字段本身来自后端 schema ⇒ 通用表单渲染；插件自己声明的那几个字段由后端并进
   * schema（键在 `plugins.entries.<plugin_id>.*`）⇒ 插件自己读得到。
   */
  keys?: string[]
  /**
   * **搜索词**（命令面板那一列用）：打这几个词能跳到这一格。
   *
   * 插件也能声明自己那几个词 ⇒ **插件加的那一格在命令面板里搜得到**
   * （不写这一项就只能靠名字本身搜）。
   */
  keywords?: string[]
  /**
   * 这一格对应哪个**快捷键**（`lib/keybinds/actions.ts` 里的 action id）。
   *
   * 宿主那几个页用它自己那几个 action id ⇒ 命令面板那一行**自己带出快捷键提示**；
   * 插件可以填自己注册过的 action id（没注册过就当没有——不报错）。
   */
  action?: string
  /**
   * **尺寸档**（宿主翻成真值）。不给 ⇒ 按「形状家族 → 位置」的默认档。
   *
   * 用户 11-27：「底栏一排按钮**统一尺寸圆角由宿主定义的** overlay」⇒ 插件只能挑档，
   * 真值在 `SLOT_SIZE_TOKENS`。
   */
  size?: SlotSize
  /** **圆角档**（同上：归宿主）。不给 ⇒ 按家族/位置默认。 */
  radius?: SlotRadius
  /** 宽度：按内容还是撑满（`panel`/`section` 那一族默认撑满）。 */
  width?: 'auto' | 'fill'
  /**
   * **自带渲染**（深的那一步）：插件给自己的渲染者一个**登记名**。
   *
   * 有它 ⇒ 这一格走 `render` 通道（宿主按名字去那张登记表里取渲染者）；
   * 没有 ⇒ 只能靠 `route`/`view` 让落户的那一页渲染。
   * **注意：`name` 是名字不是函数**——声明是数据，得序列化得过去。
   */
  render?: SlotRenderRef
  /** 通道（一般不用填：有 `render` 就是 `render`，有 `route`/`view` 就是 `navigate`）。 */
  channel?: SlotChannel
  /**
   * **作用域**：这一格是全局的，还是**当前这个 Agent 的**。
   *
   * 声明（`SlotDeclaration.scope`）不给时，宿主按区域补：`bottom-nav`／`middle-agent`
   * ⇒ `agent`，其余 ⇒ `global`（见 `slotScopeOf`）。
   */
  scope?: SlotScope
  /** 谁提供的（出厂那一份是 `builtin`）。 */
  providedBy?: string
}

/** 插件填进来的一格：填哪个 slot ＋ 填什么。 */
export interface SlotContribution extends SlotContent {
  /** 填哪个 slot（`位置/区域/短名`，如 `workspace/tabs/my-tab`）。 */
  slotId: string
  /**
   * 插件**自己声明**一个新 slot 时给的那几样（位置／区域／顺序／形状）。
   *
   * 没有它们时，这一格只能**填**宿主声明过的 slot；有了它们，插件就能**新增**一个
   * slot（比如工作区多一个页签）——但位置仍得是宿主声明过的那几个。
   */
  position?: SlotPosition
  /** 那块区域（**封闭枚举**：那个位置有哪几块由 `SLOT_LAYOUT` 说了算）。 */
  region?: SlotRegion
  kind?: SlotKind
  order?: number
  shape?: SlotShape
  /** 这一格的尺寸／圆角意图（宿主翻成真值；不给就按默认档）。 */
  frame?: SlotFrame
  /** 在哪些壳里出现（`l1`／`l2`）；不给就是两个壳都有。 */
  shells?: string[]
  /**
   * 设置屏那一族：一段＝一组配置字段（用户 11-25 23:3x）⇒ 这里是那几个字段的
   * **完整配置键**（如 `plugins.entries.my-plugin.api_key`）。
   */
  keys?: string[]
  /** 点开是什么（`props.opens`）——插件声明在顶层，落地上归 `props`。 */
  opens?: string
  /** 角标挂哪一摊（`props.badge`）。 */
  badge?: string
  /** 走哪条状态栏管道（`props.pipeline`）。 */
  pipeline?: string
  /** 页签／设置段下面那行说明（`props.descriptionKey`）。 */
  descriptionKey?: string
  /**
   * 这一段不自己占屏，折进另一段的某一组（`props.attachTo` ＋ `props.group`）。
   * 12-09 起给「外部服务里的官方插件」用：插件声明 `attachTo: memory` ＋
   * `group: external`，就在「记忆 › 外部服务」里长成一张分组卡。
   */
  attachTo?: string
  /** 折进目标段的哪一组（组名末段，如 `external`；不给就每组都挂）。 */
  group?: string
}

/**
 * 后端下发的贡献（`/api/slots` 的那一条）——**位置／区域是自由字符串**。
 *
 * 后端认合写（`position: workspace/tabs`，方案文档 §4.2 的示例就是这种），前端这张
 * 位置表却是**分层封闭枚举**（`SLOT_LAYOUT`）⇒ 中间必须有一道 `normalizeContribution`
 * 收窄，不能把字符串硬塞进 `SlotPosition`。
 */
export interface RawSlotContribution {
  slotId: string
  id?: string
  icon?: string
  label?: string
  route?: string
  view?: string
  position?: string
  region?: string
  kind?: string
  order?: number
  action?: string
  shape?: Record<string, unknown> | SlotShape
  shells?: string[]
  keywords?: string[]
  keys?: string[]
  providedBy?: string
  /**
   * 宿主侧那几样（协议不一定发，测试与内部调用会直接写）——原样透传，
   * `normalizeContribution` 只负责位置／区域／view，其余不碰。
   */
  labelKey?: string
  frame?: SlotFrame
  size?: SlotSize
  radius?: SlotRadius
  width?: 'auto' | 'fill'
  render?: SlotRenderRef
  channel?: SlotChannel
  scope?: SlotScope
  /**
   * 这一格自己的说明（不是内容）：点开是什么／角标挂哪一摊／走哪条状态栏管道／
   * 页签下面那行说明。出厂声明写在 `props` 里，插件在 `plugin.yaml` 写成顶层
   * 字段，`createSlotRegistry` 负责归位（见 `contributionPropsOf`）。
   */
  opens?: string
  badge?: string
  pipeline?: string
  descriptionKey?: string
  /** 折进另一段的某一组（`props.attachTo` ＋ `props.group`，见 `SectionDef`）。 */
  attachTo?: string
  group?: string
}

/**
 * 插件声明里那几样「这一格自己的说明」（不是内容）。
 *
 * 出厂声明把它们写在 `props` 里；插件从 `plugin.yaml` 下来时是**顶层字段**
 * （manifest 好写、也好读），所以这里归位——否则下沉之后"点开是什么"和角标
 * 会悄无声息地丢，界面上点那一格没反应、角标不亮。
 */
function contributionPropsOf(raw: RawSlotContribution): Record<string, unknown> {
  const props: Record<string, unknown> = {}

  for (const field of ['opens', 'badge', 'pipeline', 'descriptionKey', 'attachTo', 'group'] as const) {
    const value = raw[field]

    if (typeof value === 'string' && value.length > 0) {
      props[field] = value
    }
  }

  return props
}

/** 工作区页签那一格的位置与区域（插件声明里可以合写成 `workspace/tabs`）。 */
const WORKSPACE_TABS_POSITION = 'workspace'
const WORKSPACE_TABS_REGION = 'tabs'

/**
 * 把后端那一条**收窄**成注册表认的形状（认不出就丢掉，不硬塞）。
 *
 * 三件事：
 * 1. **合写拆开**：`position: workspace/tabs` ⇒ `position: workspace` ＋ `region: tabs`；
 *    `slotId` 也能兜（`workspace/tabs/hello` ⇒ 同上）；
 * 2. **位置必须是宿主声明过的**（`POSITIONS`），区域归一（旧别名 → 正名）；
 * 3. **工作区页签必须有 view**（没有 view 的页签打开是一片白；后端已经挡了一层，
 *    这里是第二道——两条路都坏掉才可能漏下去）。
 */
export function normalizeContribution(raw: RawSlotContribution): SlotContribution | null {
  const slotId = typeof raw?.slotId === 'string' ? raw.slotId.trim() : ''

  if (!slotId) {
    return null
  }

  let position = typeof raw.position === 'string' ? raw.position.trim() : ''
  let region = typeof raw.region === 'string' ? raw.region.trim() : ''

  if (position.includes('/')) {
    // 合写：`workspace/tabs`（后面还可能跟着区域细分，兜着取）。
    const [head, ...rest] = position.split('/')

    position = head.trim()

    if (!region) {
      region = rest.join('/').trim()
    }
  }

  if (!position || !region) {
    const parts = slotId.split('/').filter(part => part.length > 0)

    if (!position && parts.length >= 2) {
      position = parts[0]
    }

    if (!region && parts.length >= 2) {
      region = parts[1]
    }
  }

  if (position && !isSlotPosition(position)) {
    // 宿主没声明过的位置名 ⇒ 这一格没处放（以前会静默消失，现在这里就丢掉）。
    return null
  }

  const isWorkspaceTab = position === WORKSPACE_TABS_POSITION && region === WORKSPACE_TABS_REGION
  const view = typeof raw.view === 'string' ? raw.view.trim() : ''

  if (isWorkspaceTab && (!view || view.includes('..') || view.includes('\\') || view.startsWith('/'))) {
    return null
  }

  // `view` 单独收拾（空串不往下传）；`action` 是别的位置用的，这一格不收。
  // `keywords` **要收**：插件自己声明的搜索词决定「它那一格在命令面板里搜不搜得到」
  // （`command-palette-slots.test.ts` 钉着这条），只把不是字符串的那几样滤掉。
  const {
    position: _position,
    region: _region,
    kind,
    shape,
    view: _view,
    action: _action,
    keywords: _keywords,
    ...rest
  } = raw

  return {
    ...rest,
    slotId,
    ...(Array.isArray(raw.keywords) ? { keywords: raw.keywords.filter(word => typeof word === 'string') } : {}),
    id: (typeof raw.id === 'string' && raw.id.trim()) || slotId.split('/').pop() || slotId,
    ...(view ? { view } : {}),
    ...(position ? { position: position as SlotPosition } : {}),
    ...(region && position ? { region: normalizeSlotRegion(position as SlotPosition, region) as SlotRegion } : {}),
    ...(kind ? { kind: kind as SlotKind } : {}),
    ...(shape ? { shape: shape as unknown as SlotShape } : {})
  }
}

/** 一个挂载点的声明。 */
export interface SlotDeclaration {
  /** 稳定标识（在「位置＋区域」内唯一）。 */
  id: string
  /** 属于哪个位置。 */
  position: SlotPosition
  /**
   * 那一块区域（一个位置里可以有几块：侧边栏＝上面／中间／下面…）。
   *
   * **封闭枚举**：某个位置有哪几块区域由 `SLOT_LAYOUT` 说了算 ⇒ 拼错一个名字
   * 类型层就报错（以前是自由 string，插错只会静默不渲染）。
   */
  region: SlotRegion
  /** 哪种形状家族。 */
  kind: SlotKind
  /**
   * **作用域**：这一格反映的是**当前这个 Agent** 的状态，还是**全局／整机**的。
   *
   * 用户 11-25 22:4x 定的：「**上面的消息平台和知识库是一般是全局的**」、
   * 「**下面的**一般是**控制目前显示的这个 Agent 的组件**」——
   * **同一族形状、两样作用域**（左栏上面那排与展开态底部那两枚就是这一对）。
   *
   * 不给时由 `slotScopeOf` 按区域补（`bottom-nav`／`middle-agent` ⇒ `agent`，
   * 其余 ⇒ `global`）——显式写了就以写的为准。
   */
  scope?: SlotScope
  /** 在那块区域里的顺序。 */
  order: number
  /** 形状约束。 */
  shape: SlotShape
  /**
   * 这一格的尺寸／圆角（**归宿主**：插件只能在这几个档位里挑）。
   *
   * 真值由 `resolveSlotFrame` 按「内容 > 本字段 > 形状家族默认 > 位置默认」翻出来。
   */
  frame?: SlotFrame
  /** 插件能往里放什么的契约。 */
  props: Record<string, unknown>
  /** 出厂默认挂什么（默认插件——用户可移除）。 */
  default?: SlotContent
}

/**
 * 出厂那一份声明（**用户可以整份替换**——裁定 238 补记 1 的"整份 override"在界面
 * 上的落点）。
 *
 * 这三段就是今天写死在那三处的清单：侧边栏五项、工作区六型、对话卡那三枚，
 * 外加左栏下面那排状态栏格子。它们**不是产品常量，是出厂预装的那一批插件**
 * （用户 11-25 12:0x：「内置的表也算插件」）。
 */
export const DEFAULT_SLOT_DECLARATION: readonly SlotDeclaration[] = [
  // ── 侧边栏 · 上面那排（与下面那排同一族：一排格子）────────────────────────
  {
    id: 'skills',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 10,
    shape: { icon: true, label: true },
    props: { opens: 'capabilities' },
    default: {
      id: 'skills',
      icon: 'symbol-misc',
      labelKey: 'sidebar.nav.skills',
      providedBy: 'builtin',
      route: SKILLS_ROUTE,
      action: 'nav.skills',
      keywords: ['skills', 'tools', 'toolsets', 'mcp', 'capabilities']
    }
  },
  {
    id: 'messaging',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: true },
    props: { opens: 'messaging' },
    default: {
      id: 'messaging',
      icon: 'comment',
      labelKey: 'sidebar.nav.messaging',
      providedBy: 'builtin',
      route: MESSAGING_ROUTE,
      action: 'nav.messaging'
    }
  },
  {
    id: 'artifacts',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 30,
    shape: { icon: true, label: true },
    props: { opens: 'artifacts' },
    default: {
      id: 'artifacts',
      icon: 'files',
      labelKey: 'sidebar.nav.artifacts',
      providedBy: 'builtin',
      route: ARTIFACTS_ROUTE,
      action: 'nav.artifacts'
    }
  },
  // ── 官方预置插件：定时任务／代理 ─────────────────────────────────────────
  // 用户 12-03 拍：「本意我希望都是插件化的，但宿主规定肯定要有设置、网关、子代理；
  // 其余都插件化，但我们要预置官方插件『日程』『定时任务』『代理』」。
  // ⇒ 这三条**不再是 builtin**：`providedBy` 写它们的插件名，**默认装、可以关**
  // （`slots.removed` 里关掉就没有内容，不是藏起来）。它们落在底栏（status-item），
  // 点开是整屏还是面板照旧写在 `props.opens`。
  {
    id: 'cron',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 50,
    shape: { icon: true, label: false },
    props: { pipeline: 'statusbar', opens: 'overlay' },
    default: {
      id: 'cron',
      icon: 'clock',
      labelKey: 'sidebar.nav.cron',
      providedBy: 'plobi.official.cron',
      route: CRON_ROUTE
    }
  },
  {
    id: 'command-center',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 80,
    shape: { icon: true, label: true },
    props: { opens: 'command-center' },
    default: {
      id: 'command-center',
      icon: 'terminal',
      labelKey: 'sidebar.nav.command-center',
      providedBy: 'builtin',
      route: COMMAND_CENTER_ROUTE
    }
  },
  // 设置那一格**在底栏最左边**（用户 12-03：「我们本来就是底栏最左边应该有一个设置
  // 按钮」）。此前它声明在 `top`／`entry-row`（旧 UI 那一排的排法），而侧栏顶区只渲染
  // knowledge／messaging／diary 三条 ⇒ 声明在那儿等于**看不见**。现在它是底栏的
  // `status-item`：`id` 带 `system:` 前缀，与 `system-tools.tsx` 交给状态栏管道的那一格
  // 同名（写裸 `settings` 不报错，只会让这一格静悄悄少一枚），order 5 排最左。
  {
    id: 'system:settings',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 5,
    shape: { icon: true, label: false },
    props: { pipeline: 'statusbar', opens: 'settings' },
    default: {
      id: 'system:settings',
      icon: 'gear',
      labelKey: 'sidebar.nav.settings',
      providedBy: 'builtin',
      route: SETTINGS_ROUTE,
      action: 'nav.settings'
    }
  },
  // 记忆图谱（用户 11-27 22:5x 拍板：「**给一格，放左栏上面那排**」）——
  // 那一排＝**全局的页**，它是其中一页 ⇒ 与知识库／日记／消息平台同族。
  // ⚠️ 它今天**只在命令面板与快捷键里**，没有常驻入口；这一格补上。
  {
    id: 'starmap',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 100,
    shape: { icon: true, label: true },
    props: { opens: 'starmap' },
    default: {
      id: 'starmap',
      icon: 'star-full',
      labelKey: 'sidebar.nav.starmap',
      providedBy: 'builtin',
      route: STARMAP_ROUTE,
      keywords: ['star map', 'memory', 'memories', 'graph', 'learning', 'constellation']
    }
  },

  // ── 侧边栏 · 中间那一大块（另一族：一整块面板；名单 ↔ 外包 两页）────────────
  // ⚠️ 这两格的内容是**宿主自己的面板**（名单要名册的数据、外包要这个首席）⇒ 它们
  // **没有 view**：屏上按 slot 的 id 给出自己那一块面板。插件带来的那一格**带 view**
  // ⇒ 宿主按它把应用里那一页真的渲染出来。
  {
    id: 'agents',
    position: 'sidebar',
    region: 'middle',
    kind: 'panel',
    order: 10,
    shape: { icon: true, label: true },
    props: { opens: 'agent-roster' },
    default: {
      id: 'agents',
      icon: 'organization',
      labelKey: 'console.tabAgents',
      providedBy: 'builtin'
    }
  },
  {
    id: 'outsourced',
    position: 'sidebar',
    region: 'middle',
    kind: 'panel',
    order: 20,
    shape: { icon: true, label: true },
    props: { opens: 'agent-roster' },
    default: {
      id: 'outsourced',
      icon: 'send',
      labelKey: 'console.tabOutsourced',
      providedBy: 'builtin'
    }
  },

  // ── 侧边栏 · 展开态底部那两枚（**与上面那排同形状**，但作用域＝当前这个 Agent）────
  // 用户 11-25 22:4x：「**下面的**一般是**控制目前显示的这个 Agent 的组件**」——
  // 所以它们与上面那排**同一种形状**（一格图标＋文字），**差别在作用域**（这一族＝
  // 当前这一摊，那一排＝全局的页）。
  {
    id: 'capabilities',
    position: 'sidebar',
    region: 'bottom-nav',
    kind: 'entry-row',
    order: 10,
    shape: { icon: true, label: true },
    scope: 'agent',
    props: { opens: 'capabilities' },
    default: {
      id: 'capabilities',
      icon: 'extensions',
      labelKey: 'sidebar.nav.skills',
      providedBy: 'builtin',
      route: SKILLS_ROUTE
    }
  },
  {
    id: 'agent-artifacts',
    position: 'sidebar',
    region: 'bottom-nav',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: true },
    scope: 'agent',
    props: { opens: 'artifacts' },
    default: {
      id: 'agent-artifacts',
      icon: 'archive',
      labelKey: 'sidebar.nav.artifacts',
      providedBy: 'builtin',
      route: ARTIFACTS_ROUTE
    }
  },

  // ── 侧边栏 · 最下面那排小图标（**另一种 slot 家族**：状态栏那一件）────────────
  // 内容来自**状态栏管道**（宿主自己的状态，`use-statusbar-items.tsx`）⇒ 插件在
  // 「浅」的那一步带不了自己的一枚（它得带前端组件才画得出状态），但**可以替换
  // 某一枚的图标与名字**。`props.opens` 说清点开是**整屏**还是**一小张面板**
  // （用户 11-03 拍的顺序规矩：整屏的排前面，小面板的排后面）。
  //
  // ⚠️ 用户 11-27 13:0x 拍的分法：这一排＝**这一摊的 ＋ 整机的**（代理是这一摊的，
  // 网关／出口是这台机器的）⇒ 整机的两条**不挪走**（窗口那条状态栏在卡片布局里
  // 根本不渲染，挪过去就够不着了）；全局的那几条（设置·命令中心·排程·日程）
  // **上到上面那排**了。
  {
    id: 'agents',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 10,
    shape: { icon: true, label: false },
    scope: 'agent',
    props: { pipeline: 'statusbar', opens: 'overlay' },
    default: {
      id: 'agents',
      icon: 'organization',
      labelKey: 'agents.title',
      providedBy: 'builtin',
      route: AGENTS_ROUTE,
      action: 'nav.agents'
    }
  },
  {
    id: 'gateway-health',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 20,
    shape: { icon: true, label: false },
    props: { pipeline: 'statusbar', opens: 'panel' },
    default: { id: 'gateway-health', icon: 'pulse', providedBy: 'builtin' }
  },
  {
    id: 'egress',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 45,
    shape: { icon: true, label: false },
    props: { pipeline: 'statusbar', opens: 'panel' },
    // 官方预置插件「代理」（用户 12-03）：默认装、可以关。
    default: { id: 'egress', icon: 'globe', providedBy: 'plobi.official.proxy' }
  },

  // ── 对话卡右上角那三枚 ──────────────────────────────────────────────────
  // 每一枚说清三件事：**显示应用的哪一页**（view）、**角标那个数从哪儿来**（badge）、
  // **在哪些壳里出现**（shells）——档案那一枚只在首席（指挥没有档案，用户 11-19 22:3x）。
  {
    id: 'pending',
    position: 'chat-card',
    region: 'top-right',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: false },
    props: { opens: 'pending-inbox', badge: 'pending-inbox' },
    default: {
      id: 'pending',
      icon: 'inbox',
      labelKey: 'surface.pendingTickets',
      view: 'pending',
      providedBy: 'builtin'
    }
  },

  // ── 工作区页签 ────────────────────────────────────────────────────────────
  // ⚠️ **一枚出厂声明都不留了**（用户 12-06：「文件、终端、浏览器做成可自由开关的
  // 真插件」，加上此前的「review、notes 也要插件化」）——工作区那六格分别归六份
  // 官方插件：`plobi-agenda`（agenda）、`plobi-files`（files）、`plobi-review`
  // （review）、`plobi-browser`（browser）、`plobi-terminal`（terminal）、
  // `plobi-knowledge`（notes）。插件关掉 ⇒ 那一格随之消失；宿主这侧只留**渲染入口**
  // （`views.ts` 的 `VIEW_RENDERERS`）——六格的内容都必须内建渲染，它们读的是
  // `window.plobiDesktop`（readDir / git / terminal / webviewTag）那套 preload 桥，
  // 独立 origin 的 `plugin:` iframe 摸不到。
  //
  // 顺序（10/20/30/40/50/60）仍写在各插件的 `plugin.yaml` 里，注册表按 order 排。
  // 笔记（`notes`）**不再出厂声明**：它与侧栏那枚「知识库」入口同属官方插件
  // `plugins/plobi-knowledge`（用户 12-06「知识库与 notes 页签都由一个『笔记』插件负责」），
  // 那一份 `plugin.yaml` 同时声明 `sidebar/top/knowledge` 与 `workspace/tabs/notes`。
  // 插件关掉 ⇒ 两个入口一起消失；宿主只留渲染入口（`views.ts` 的 `VIEW_RENDERERS.notes`）。

  // ── 设置屏 · 那一段一段（**第四个位置**，用户 11-25 23:3x 拍定）────────────
  // 设置屏是**盖在外壳上的整屏卡**（`OVERLAY_VIEWS` 里有 `settings`）⇒ 它自己一族：
  // **一段＝一组配置字段**（`default.keys`）—— 字段本身来自后端 schema，通用表单渲染。
  //
  // ⚠️ **图标仍归宿主**：那八段的图标是 **Lucide 组件**（声明里只有数据、没有组件）
  // ⇒ 宿主留一张「段 id → 图标」的表（`app/settings/constants.ts`）；插件那一段没有
  // 宿主图标 ⇒ 用它自己声明的 codicon 名字。
  {
    id: 'model',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 10,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'model',
      label: 'Model',
      keys: ['model_context_length', 'fallback_providers'],
      providedBy: 'builtin'
    }
  },
  {
    id: 'chat',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 20,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'chat',
      label: 'Chat',
      keys: ['display.personality', 'timezone', 'display.show_reasoning', 'agent.image_input_mode'],
      providedBy: 'builtin'
    }
  },
  {
    id: 'appearance',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 30,
    shape: { icon: true, label: true },
    props: {},
    default: { id: 'appearance', label: 'Appearance', keys: [], providedBy: 'builtin' }
  },
  {
    id: 'workspace',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 40,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'workspace',
      label: 'Workspace',
      keys: [
        'terminal.cwd',
        'code_execution.mode',
        'terminal.persistent_shell',
        'terminal.env_passthrough',
        'file_read_max_chars'
      ],
      providedBy: 'builtin'
    }
  },
  // 浏览器那一段**不在这里**：浏览器已插件化，它的设置由 `plugins/plobi-browser/plugin.yaml`
  // 自己声明（`slots:` 里那条 `position: settings`），跟着插件开关走。宿主不再把它当内置
  // 全局段——用户 12-08：「浏览器不是插件化了吗？这个设置项要么是由浏览器插件声明的，
  // 要么就放到对应『浏览器』的插件设置里面。」字段清单原样搬进了那份 yaml。
  {
    id: 'safety',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 50,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'safety',
      label: 'Safety',
      keys: [
        'approvals.mode',
        'approvals.timeout',
        'approvals.mcp_reload_confirm',
        'command_allowlist',
        'security.redact_secrets',
        'security.allow_private_urls',
        'browser.allow_private_urls',
        'browser.auto_local_for_private_urls',
        'checkpoints.enabled'
      ],
      providedBy: 'builtin'
    }
  },
  {
    // 子智能体：那 14 个参数原来借住在「高级」章的「代理」分组里，与 `agent.*` 挤在一起
    // ⇒ 用户找不到「派活给谁、能派几层」。搬出来独立成段，与 `advanced` 互不重叠。
    id: 'delegation',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 55,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'delegation',
      label: 'Delegation',
      keys: [
        'delegation.model',
        'delegation.provider',
        'delegation.base_url',
        'delegation.api_key',
        'delegation.api_mode',
        'delegation.inherit_mcp_toolsets',
        'delegation.max_iterations',
        'delegation.max_summary_chars',
        'delegation.child_timeout_seconds',
        'delegation.reasoning_effort',
        'delegation.max_concurrent_children',
        'delegation.max_spawn_depth',
        'delegation.orchestrator_enabled',
        'delegation.subagent_auto_approve'
      ],
      providedBy: 'builtin'
    }
  },
  {
    id: 'memory',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 60,
    shape: { icon: true, label: true },
    // 记忆那一段带**分组**（短期上下文／长期档案／外部服务三组）——分组是**宿主的
    // 形状契约**（这一段怎么分块由宿主说了算），字段清单在 `default.keys`。
    //
    // 12-09 改判：原来的第四组「外脑」不再由宿主写死。外脑降级成官方插件
    // （`plugins/plobi-mind`），那三项字段由插件自己声明，并靠 `attachTo: memory` ＋
    // `group: external` 挂到「外部服务」这一组的下面——所以这里既没有 `mind` 组，
    // `default.keys` 里也不再有那三项（它们跟着插件那一段进来，见 `foldAttachedSections`）。
    props: {
      groups: [
        {
          titleKey: 'settings.groups.memory.working',
          keys: [
            'context.engine',
            'compression.enabled',
            'compression.threshold',
            'compression.target_ratio',
            'compression.protect_last_n'
          ]
        },
        {
          titleKey: 'settings.groups.memory.longTerm',
          keys: [
            'memory.memory_enabled',
            'memory.user_profile_enabled',
            'memory.write_approval',
            'memory.global_char_limit',
            'memory.agent_char_limit',
            'memory.user_char_limit',
            'memory.status_char_limit',
            'memory.conductor_status_char_limit',
            'memory.squeeze_pressure',
            'memory.nudge_interval'
          ]
        },
        {
          titleKey: 'settings.groups.memory.external',
          keys: ['memory.provider']
        }
      ]
    },
    default: {
      id: 'memory',
      label: 'Memory & Context',
      keys: [
        'context.engine',
        'compression.enabled',
        'compression.threshold',
        'compression.target_ratio',
        'compression.protect_last_n',
        'memory.memory_enabled',
        'memory.user_profile_enabled',
        'memory.write_approval',
        'memory.global_char_limit',
        'memory.agent_char_limit',
        'memory.user_char_limit',
        'memory.status_char_limit',
        'memory.conductor_status_char_limit',
        'memory.squeeze_pressure',
        'memory.nudge_interval',
        'memory.provider'
      ],
      providedBy: 'builtin'
    }
  },
  {
    id: 'voice',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 70,
    shape: { icon: true, label: true },
    // 34 个字段一屏滚不完（B9）：按「识别 / 合成」两组拆成两格子屏。
    props: {
      groups: [
        {
          titleKey: 'settings.groups.voice.stt',
          keys: [
            'stt.enabled',
            'stt.echo_transcripts',
            'stt.provider',
            'stt.local.model',
            'stt.local.language',
            'stt.openai.model',
            'stt.groq.model',
            'stt.mistral.model',
            'stt.elevenlabs.model_id',
            'stt.elevenlabs.language_code',
            'stt.elevenlabs.tag_audio_events',
            'stt.elevenlabs.diarize',
            'voice.record_key',
            'voice.max_recording_seconds'
          ]
        },
        {
          titleKey: 'settings.groups.voice.tts',
          keys: [
            'tts.provider',
            'voice.auto_tts',
            'tts.edge.voice',
            'tts.openai.model',
            'tts.openai.voice',
            'tts.elevenlabs.voice_id',
            'tts.elevenlabs.model_id',
            'tts.xai.voice_id',
            'tts.xai.language',
            'tts.minimax.model',
            'tts.minimax.voice_id',
            'tts.mistral.model',
            'tts.mistral.voice_id',
            'tts.gemini.model',
            'tts.gemini.voice',
            'tts.neutts.model',
            'tts.neutts.device',
            'tts.kittentts.model',
            'tts.kittentts.voice',
            'tts.piper.voice'
          ]
        }
      ]
    },
    default: {
      id: 'voice',
      label: 'Voice',
      keys: [
        'tts.provider',
        'stt.enabled',
        'stt.echo_transcripts',
        'stt.provider',
        'voice.auto_tts',
        'tts.edge.voice',
        'tts.openai.model',
        'tts.openai.voice',
        'tts.elevenlabs.voice_id',
        'tts.elevenlabs.model_id',
        'tts.xai.voice_id',
        'tts.xai.language',
        'tts.minimax.model',
        'tts.minimax.voice_id',
        'tts.mistral.model',
        'tts.mistral.voice_id',
        'tts.gemini.model',
        'tts.gemini.voice',
        'tts.neutts.model',
        'tts.neutts.device',
        'tts.kittentts.model',
        'tts.kittentts.voice',
        'tts.piper.voice',
        'stt.local.model',
        'stt.local.language',
        'stt.openai.model',
        'stt.groq.model',
        'stt.mistral.model',
        'stt.elevenlabs.model_id',
        'stt.elevenlabs.language_code',
        'stt.elevenlabs.tag_audio_events',
        'stt.elevenlabs.diarize',
        'voice.record_key',
        'voice.max_recording_seconds'
      ],
      providedBy: 'builtin'
    }
  },
  {
    id: 'advanced',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 80,
    shape: { icon: true, label: true },
    // 22 个字段一屏滚不完（B9）：按「执行环境 / 并发控制 / 输出快照」三组拆子屏。
    props: {
      groups: [
        {
          titleKey: 'settings.groups.advanced.runtime',
          keys: [
            'toolsets',
            'terminal.backend',
            'terminal.timeout',
            'terminal.docker_image',
            'terminal.singularity_image',
            'terminal.modal_image',
            'terminal.daytona_image'
          ]
        },
        {
          titleKey: 'settings.groups.advanced.agent',
          keys: ['agent.max_turns', 'agent.api_max_retries', 'agent.service_tier', 'agent.tool_use_enforcement']
        },
        {
          titleKey: 'settings.groups.advanced.output',
          keys: ['tool_output.max_bytes', 'tool_output.max_lines', 'tool_output.max_line_length', 'checkpoints.max_snapshots', 'updates.non_interactive_local_changes']
        }
      ]
    },
    default: {
      id: 'advanced',
      label: 'Advanced',
      keys: [
        'toolsets',
        'terminal.backend',
        'terminal.timeout',
        'terminal.docker_image',
        'terminal.singularity_image',
        'terminal.modal_image',
        'terminal.daytona_image',
        'tool_output.max_bytes',
        'tool_output.max_lines',
        'tool_output.max_line_length',
        'checkpoints.max_snapshots',
        'agent.max_turns',
        'agent.api_max_retries',
        'agent.service_tier',
        'agent.tool_use_enforcement',
        'updates.non_interactive_local_changes'
      ],
      providedBy: 'builtin'
    }
  },
  {
    // 「插件」这一页此前是 `nav-tree.ts` 里一枚静态节点，游离在段声明外：导航有它、
    // 声明表没它，插件作者照着声明表学不到这一页怎么来的。现在段在这里登记。
    //
    // 它**不归 `ConfigSettings`**（这一页是一张插件清单，不是键值表单）⇒ 内容由
    // `view: 'plugins'` 指到宿主自己那一页（`settings/index.tsx` 特判）。
    id: 'plugins',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 90,
    shape: { icon: true, label: true },
    props: { view: 'plugins' },
    default: {
      id: 'plugins',
      label: 'Plugins',
      labelKey: 'section.plugins',
      keys: [],
      providedBy: 'builtin'
    }
  },

  // ── 命令中心 · 那四段（**同一种形状**：一枚导航项＋一块内容）──────────────
  // 用户 11-27 12:5x 点的下一块 ⇒ 与设置屏那一段**同一族**（`section`），
  // **不为这一屏另立家族**。出厂那四段的内容是**宿主自己的面板**（会话列表／
  // 用量／系统／维护）⇒ 它们**没有 view**；插件加的那一段带 `view`
  // ⇒ 宿主把应用里那一页真的渲染出来。
  {
    id: 'sessions',
    position: 'command-center',
    region: 'sections',
    kind: 'section',
    order: 10,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'sessions',
      labelKey: 'commandCenter.sections.sessions',
      providedBy: 'builtin'
    }
  },
  {
    id: 'system',
    position: 'command-center',
    region: 'sections',
    kind: 'section',
    order: 20,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'system',
      labelKey: 'commandCenter.sections.system',
      providedBy: 'builtin'
    }
  },
  {
    id: 'usage',
    position: 'command-center',
    region: 'sections',
    kind: 'section',
    order: 30,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'usage',
      labelKey: 'commandCenter.sections.usage',
      providedBy: 'builtin'
    }
  },
  {
    id: 'maintenance',
    position: 'command-center',
    region: 'sections',
    kind: 'section',
    order: 40,
    shape: { icon: true, label: true },
    props: {},
    default: {
      id: 'maintenance',
      labelKey: 'commandCenter.sections.maintenance',
      providedBy: 'builtin'
    }
  },

  // ── 输入框 · 右下角那一排（**一格＝一个控件位**）────────────────────────
  // 用户 11-27 22:0x 问「UI 上的表现是什么」时点名的第②块。出厂那几格各带一个
  // `props.control`（宿主自己的控件 id）——**声明里只有数据、没有组件**；宿主按 id
  // 渲染那一格，那几枚的**悬停文案照旧跟着状态变**（那是控件自己的事，不进声明）。
  //
  // 插件加的那一格 = **图标＋名字＋去哪**（`route`）⇒ 点它跳过去 ⇒ 与左栏那排
  // **同一种形状**（`entry-row`）。它自己的动作（要能执行自己的代码）是「深」的那一步。
  {
    id: 'model',
    position: 'composer',
    region: 'controls',
    kind: 'entry-row',
    order: 10,
    shape: { icon: true, label: true },
    props: { control: 'model-pill' },
    default: { id: 'model', providedBy: 'builtin' }
  },
  {
    id: 'dictation',
    position: 'composer',
    region: 'controls',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: false },
    props: { control: 'dictation' },
    default: { id: 'dictation', providedBy: 'builtin' }
  },
  {
    id: 'auto-speak',
    position: 'composer',
    region: 'controls',
    kind: 'entry-row',
    order: 30,
    shape: { icon: true, label: false },
    props: { control: 'auto-speak' },
    default: { id: 'auto-speak', providedBy: 'builtin' }
  },
  {
    // 主按钮排最后（它是「发送」那一枚）⇒ 插件加的那几格落在它**前面**。
    id: 'primary',
    position: 'composer',
    region: 'controls',
    kind: 'entry-row',
    order: 100,
    shape: { icon: true, label: false },
    props: { control: 'primary' },
    default: { id: 'primary', providedBy: 'builtin' }
  }
]

/** 一个 slot 的身份＝位置＋区域＋短名。 */
export function slotKey(position: SlotPosition, region: string, id: string): string {
  return `${position}/${region}/${id}`
}

/**
 * 插件名的**可比较形态**——同一个人在三个地方有三种写法，比对前先折成一种。
 *
 * 用户 12-03：「开关要**真的**增删，不是藏起来」⇒ 注册表必须认得「这一格是谁供的」
 * 与「哪个插件被关了」是**同一个插件**。可这三处写法并不统一：
 *
 * - 出厂声明里是 `plobi.official.agenda`（点分、带宿主前缀）；
 * - hub（`/api/dashboard/plugins/hub`）里是 `plobi-agenda`（连字符）；
 * - 插件目录里是 `plugins/plobi-agenda`、`observability/langfuse`（带分类那段）。
 *
 * 折法：取最后一段 → 小写 → `_`/`.`/`-` 切词 → 丢掉 `plobi`／`official` 这类宿主
 * 前后缀 → 连字符连回去。于是上面三种都归到 `agenda`／`langfuse`。
 *
 * ⚠️ 这是**通用**规则，不是给某一个插件写的特判：任何插件只要名字形态不同，
 * 都靠它对齐。
 */
export function pluginIdOf(name: string | null | undefined): string {
  if (!name) {
    return ''
  }

  const last = name.split('/').pop() ?? name

  return last
    .toLowerCase()
    .split(/[._-]/)
    .filter(part => part.length > 0 && part !== 'plobi' && part !== 'official')
    .join('-')
}

/** 宿主侧的一册 slot：声明 ＋ 谁填了什么 ＋ 用户关掉了哪些。 */
export interface SlotRegistry {
  /** 某个位置上（某块区域里）的 slot，按顺序。 */
  slotsFor(position: SlotPosition, region?: string): SlotDeclaration[]
  /**
   * **全部的 slot**，按**声明顺序**（插件自己声明的那几个在后面）。
   *
   * 为什么要有这一条：`slotsFor(position)` 按 order 排 ⇒ **跨位置时会把不同区域的
   * 混在一起**（左栏 top 的 order 10 与 bottom 的 order 10 挨着）。而「按声明的
   * 顺序」这件事只有**整份声明**说得清（声明表里谁写在前面，谁就排在前面）。
   */
  allSlots(): SlotDeclaration[]
  /** 某一格现在有什么（没有就是没有——被关掉了，或还没有人填）。 */
  contentFor(position: SlotPosition, region: string, id: string): SlotContent | undefined
}

export interface SlotRegistryOptions {
  /** 声明表——不给就用出厂那一份；**给了就是用户整份替换过的那一份**。 */
  declaration?: readonly SlotDeclaration[]
  /**
   * 插件填进来的东西（浅的那一步：纯数据）。
   *
   * 收的是**后端那一条的原样形状**（`RawSlotContribution`，`position`／`region` 都是
   * 自由字符串，还可能是合写的 `workspace/tabs`），下面统一过 `normalizeContribution`。
   * 直接收 `SlotContribution` 在这里会卡住：协议那一侧的 `position` 是 `string`，
   * 而注册表这一侧是封闭枚举，硬对齐只会逼调用方到处 cast。
   */
  contributions?: readonly RawSlotContribution[]
  /** 用户关掉的那些（出厂的默认插件与插件贡献都算）。 */
  removed?: readonly string[]
  /**
   * **被停用的插件**（hub 里的 `name`／`key`，形态不必与 `providedBy` 一致）。
   *
   * 用户 12-03 拍定的「乙方案」：插件开关不是只管设置页那一段，而要**真的**增删
   * 侧栏底栏格子、工作区页签、状态栏项。做法就一句——**插件被关掉时，它供的那几格
   * 当作「没有内容」**（与用户手写 `slots.removed` 同一条路），界面照旧按
   * `contentFor` 是不是空来判「这一格在不在」。
   */
  disabledPlugins?: readonly string[]
}

/**
 * 这一条贡献**自己**说了它要放在哪儿吗（`position` ＋ `region`，或 `workspace/tabs` 这种合写）？
 *
 * 只给 `slotId` 的不算：三段式 `位置/区域/短名` 里的前两段是给「填进已声明那一格」用的，
 * 不能反过来当插件开新格子的许可（见 `createSlotRegistry` 里那一支）。
 */
function declaresOwnPlacement(raw: RawSlotContribution): boolean {
  const position = typeof raw?.position === 'string' ? raw.position.trim() : ''
  const region = typeof raw?.region === 'string' ? raw.region.trim() : ''

  if (position.includes('/')) {
    // 合写：`workspace/tabs` 自己就把区域说全了。
    return position.split('/').filter(part => part.trim().length > 0).length >= 2
  }

  return position.length > 0 && region.length > 0
}

/**
 * 造一册 slot。
 *
 * 规则只有三条：
 * 1. **声明**决定有哪些位置、区域、顺序与形状——**用户整份替换过就用用户那份**；
 * 2. **填**：出厂默认先填，插件贡献按 slot 覆盖它（插件位＝插件说话）；
 * 3. **关**：用户关掉的那些**真的没有内容**（不是藏起来——屏上那一格消失）。
 *
 * ⚠️ **「关掉」按 slot 的身份记**（位置＋区域＋短名，如 `workspace/tabs/notes`），
 * **不是按短名**——用户 11-25 22:2x：「**我们允许插件可以往多个地方插入内容**」⇒
 * 同一个短名可以在几个 slot 里各有一个（`agenda`：工作区那个页签 ＋ 左栏下面那枚）⇒
 * 关掉**一处**不许把**另一处**一起带走。
 */
export function createSlotRegistry(options: SlotRegistryOptions = {}): SlotRegistry {
  // 区域**归一**（旧别名 → 今天的正名；正名原样）——今天的出厂声明一个都不动，
  // 所以已有的 `slots.removed` 记录照旧命中。
  const declaration: readonly SlotDeclaration[] = (options.declaration ?? DEFAULT_SLOT_DECLARATION).map(slot => {
    const region = normalizeSlotRegion(slot.position, slot.region) as SlotRegion

    return region === slot.region ? slot : { ...slot, region }
  })

  const removed = new Set(options.removed ?? [])

  // 插件被关掉＝它供的那几格没有内容（与 `removed` 走同一条路，界面不必多认一套规则）。
  const disabledPlugins = new Set(
    (options.disabledPlugins ?? []).map(pluginIdOf).filter(id => id.length > 0)
  )

  const pluginSwitchedOff = (providedBy: string | undefined): boolean => {
    const id = pluginIdOf(providedBy)

    return id.length > 0 && disabledPlugins.has(id)
  }

  const contentBySlot = new Map<string, SlotContent>()

  for (const slot of declaration) {
    const key = slotKey(slot.position, slot.region, slot.id)

    if (slot.default && !removed.has(key) && !pluginSwitchedOff(slot.default.providedBy)) {
      contentBySlot.set(key, withSlotScope(slot, { ...slot.default }))
    }
  }

  const declaredKeys = new Set(declaration.map(slot => slotKey(slot.position, slot.region, slot.id)))
  const slots = [...declaration]

  // 进来的那些先过一道收窄（合写拆开、位置校验、工作区页签必须有 view）——
  // 认不出的当场丢掉，不让它进到下面"填一格"的逻辑里。
  const contributions = (options.contributions ?? [])
    .map(raw => ({
      contribution: normalizeContribution(raw),
      declaresPlacement: declaresOwnPlacement(raw),
      declaredProps: contributionPropsOf(raw)
    }))
    .filter(
      (
        entry
      ): entry is {
        contribution: SlotContribution
        declaresPlacement: boolean
        declaredProps: Record<string, unknown>
      } => entry.contribution !== null
    )

  for (const { contribution, declaresPlacement, declaredProps } of contributions) {
    if (!contribution?.slotId) {
      continue
    }

    // 填到一个**没有声明**的 slot 上不算数：宿主只认自己声明过的位置。
    let key = declaredKeys.has(contribution.slotId)
      ? contribution.slotId
      : [...declaredKeys].find(k => k.endsWith(`/${contribution.slotId}`))

    if (!key && declaresPlacement && contribution.position && contribution.region) {
      // 插件**自己声明**一个新 slot（"我要在工作区多一个页签"）：宿主收下它的形状与顺序，
      // 但位置仍得是宿主声明过的那几个。
      //
      // 「自己声明」＝这条贡献**自己说了放哪儿**（`position` ＋ `region`，或 `workspace/tabs`
      // 那种合写）。只给了 `slotId` 的不算：`normalizeContribution` 会从 `slotId` 的三段里
      // 把前两段兜成 position／region，那是为了认「填进已声明那一格」，不是替插件开新格——
      // 不然随手写错一个短名的 `chat-card/top-right/nope` 就会自己长成一枚面。
      if (!POSITIONS.includes(contribution.position)) {
        continue
      }

      const shortId = contribution.slotId.split('/').pop() ?? contribution.slotId
      const region = normalizeSlotRegion(contribution.position, contribution.region) as SlotRegion
      key = slotKey(contribution.position, region, shortId)

      if (!declaredKeys.has(key)) {
        const created: SlotDeclaration = {
          id: shortId,
          position: contribution.position,
          region,
          kind: contribution.kind ?? 'entry-row',
          order: contribution.order ?? 1000,
          shape: contribution.shape ?? { icon: true, label: true },
          ...(contribution.frame ? { frame: contribution.frame } : {}),
          scope: contribution.scope,
          props: { ...declaredProps, shells: contribution.shells ?? ['l1', 'l2'] }
        }

        // 插件新插的那一格的落点：**块内按 `order` 就位**，不是一律甩到队尾。
        // 同一块（同一个位置＋区域）里的次序由 `order` 说了算——知识库那一枚
        // `order: 40` 就该排在「作品」（30）之后、「日记」（50）之前；直接 push
        // 会让它掉到别的块后面去（12-03 下沉之后命令面板那一列就乱了）。
        const siblings = slots.filter(slot => slot.position === created.position && slot.region === created.region)
        const next = siblings.findIndex(slot => slot.order > created.order)

        if (next >= 0) {
          slots.splice(slots.indexOf(siblings[next]), 0, created)
        } else if (siblings.length > 0) {
          slots.splice(slots.indexOf(siblings[siblings.length - 1]) + 1, 0, created)
        } else {
          slots.push(created)
        }

        declaredKeys.add(key)
      }
    }

    if (!key || removed.has(key) || pluginSwitchedOff(contribution.providedBy)) {
      continue
    }

    const {
      slotId: _slotId,
      position: _p,
      region: _r,
      kind: _k,
      order: _o,
      shape: _s,
      shells: _sh,
      frame: _f,
      ...content
    } = contribution

    const found = slots.find(slot => slotKey(slot.position, slot.region, slot.id) === key)

    // 插件这一条如果带了「自己的说明」，那一格的 props 也跟着换。换的时候**不许就地
    // 改**：出厂声明是模块级常量，就地写会把别的注册表实例一起带脏。
    const declaredSlot =
      found && Object.keys(declaredProps).length > 0
        ? { ...found, props: { ...found.props, ...declaredProps } }
        : found

    if (found && declaredSlot) {
      const at = slots.findIndex(slot => slot === found)

      if (at >= 0) {
        slots[at] = declaredSlot
      }
    }

    contentBySlot.set(key, withSlotScope(declaredSlot, { ...content }))
  }

  return {
    slotsFor(position: SlotPosition, region?: string): SlotDeclaration[] {
      const wanted = region === undefined ? undefined : normalizeSlotRegion(position, region)

      return slots
        .filter(slot => slot.position === position && (wanted === undefined || slot.region === wanted))
        .sort((a, b) => a.order - b.order)
    },
    allSlots(): SlotDeclaration[] {
      return [...slots]
    },
    contentFor(position: SlotPosition, region: string, id: string): SlotContent | undefined {
      return contentBySlot.get(slotKey(position, normalizeSlotRegion(position, region), id))
    }
  }
}

/** 出厂那一份声明里，属于某个位置（某块区域）的那些（便捷出口）。 */
export function defaultSlotsFor(position: SlotPosition, region?: string): SlotDeclaration[] {
  return DEFAULT_SLOT_DECLARATION.filter(
    slot => slot.position === position && (region === undefined || slot.region === region)
  ).sort((a, b) => a.order - b.order)
}


// ─────────────────────────────────────────────────────────────────────────────
// 侧边栏中间那一大块：从声明派生
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 左栏中段那一块（**名单 ↔ 外包** 两页来回切）该有哪些页。
 *
 * 与左栏上面那排、工作区那几页签、对话卡那几枚**同一套口径**：清单、顺序、图标、
 * 名字都来自声明表；插件往这一族里加一格 ⇒ **它自动出现**（用户 11-25 22:2x：
 * 「我们允许插件可以往多个地方插入内容」）。
 */
export interface SidebarMiddleItem {
  /** 这一页的身份（开放的：插件带来的 id 宿主不预先知道）。 */
  id: string
  icon: string
  /** 屏上写的名字。 */
  label: string
  /** 这一页显示应用的哪一页（`view`）——宿主按它把那一页真的渲染出来。 */
  view?: string
  /** 全局的一页还是当前 Agent 的一页（`global`／`agent`）。 */
  scope?: SlotScope
  /** 尺寸／圆角（**宿主给的真值**，插件只挑档）。 */
  frame?: ResolvedSlotFrame
  /** 自带渲染的登记名（插件带来的那一页；宿主按名字取渲染者）。 */
  render?: SlotRenderRef
}

/** 中段那一块该有哪些页（按声明的顺序）。 */
export function sidebarMiddleItems(registry: SlotRegistry, t: unknown): SidebarMiddleItem[] {
  return registry
    .slotsFor('sidebar', 'middle')
    .filter(slot => slot.kind === 'panel')
    .flatMap(slot => {
      const content = registry.contentFor('sidebar', 'middle', slot.id)

      if (!content) {
        return []
      }

      return [
        {
          id: content.id,
          icon: content.icon ?? 'symbol-misc',
          label: resolveSlotLabel(t, content.labelKey) ?? content.label ?? content.id,
          view: content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined),
          scope: content.scope ?? slotScopeOf(slot),
          frame: slotFrameFor(slot, content),
          render: content.render
        }
      ]
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// 设置屏那几段：从声明派生
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 组里挂着的一条**插件条目**（12-09：外脑从「宿主写死的一组」降级成
 * 「外部服务里的一条官方插件」）。
 *
 * 形状是宿主给的：标题（谁挂的）、正文（它自己声明的那几项字段）——和宿主那些
 * 组内卡片同一副样子，所以屏上看起来是一张普通的分组，而不是另立一族。
 */
export interface SectionGroupBlock {
  /** 插件那一段的 id（`settings/sections/mind` 的 `mind`）。 */
  id: string
  /** 块标题：插件自己声明在 `label` 里的名字。 */
  title: string
  /** 插件声明的本地化键（完整 i18n 路径）；渲染层照它取四语，取不到退回 `title`。 */
  labelKey?: string
  /** 这块显示哪几项（插件 `keys` 声明的那几项）。 */
  keys: string[]
}

/** 一段（一枚导航项＋一块内容）的声明解析结果。 */
export interface SectionDef {
  /** 这一段的 id（`config:<id>`／`?section=<id>` 那个寻址用它）。 */
  id: string
  /** 屏上写的名字。 */
  label: string
  /** 那个名字的 i18n **点号路径**（声明里的 `labelKey`）——插件来的那一段没有 ⇒ 用它自己的 `label`。 */
  labelKey?: string
  /** 这一段显示哪几个配置字段（设置屏那一族）。 */
  keys?: string[]
  /** 这一段显示应用的哪一页（命令中心那一族；插件加的那一段也走它）。 */
  view?: string
  /** 这一段的分组（宿主的形状契约：这一段怎么分块）。 */
  groups?: { titleKey: string; keys: string[]; blocks?: SectionGroupBlock[] }[]
  /**
   * 插件声明「我不单占一屏，我挂在某一段的某一组下面」（`plugin.yaml` 的
   * `attachTo` ＋ `group`）。
   *
   * 12-09：外脑不再是宿主写死的一组——它的三项字段归插件声明，宿主把这一段
   * **折进**目标组里当一条插件条目（标题取插件自己的 `label`）。挂着的段不再
   * 单独出现在 `settingsSectionsFor` 里，所以导航上也没有它一格。
   */
  attachTo?: string
  /** 挂到哪一组（组名的末段，与 `groupValue` 同一套取值）。不写＝挂到这一段整体。 */
  group?: string
  /** 这一段排第几（声明里的 `order`；插件新供的那一段靠它插进导航的既有次序里）。 */
  order?: number
  /** 这一段是谁供的（`builtin` ＝ 宿主自己那 14 段；其余＝插件装进来的）。 */
  providedBy?: string
  /** 全局的一段还是当前 Agent 的一段。 */
  scope?: SlotScope
  /** 这一段占的那块地方该多大／多圆（**宿主给的真值**）。 */
  frame?: ResolvedSlotFrame
  /** 插件自带渲染时的登记名（宿主按名字取渲染者，而不是只认自己的 view 表）。 */
  render?: SlotRenderRef
}

/**
 * 某一屏的**那几段**（按声明的顺序；插件加的那段自动出现）。
 *
 * 「一段」是一族（`section`）：**一枚导航项＋一块内容**——设置屏那一族与命令中心
 * 那一族**同一种形状**（用户 11-27 12:5x：不为每一段另立家族）。
 */
export function sectionsFor(registry: SlotRegistry, position: SlotPosition, region = 'sections'): SectionDef[] {
  const declared = registry
    .slotsFor(position, region)
    .filter(slot => slot.kind === 'section')
    .flatMap(slot => {
      const content = registry.contentFor(position, region, slot.id)

      if (!content) {
        return []
      }

      const groups = Array.isArray(slot.props.groups)
        ? (slot.props.groups as { titleKey: string; keys: string[]; blocks?: SectionGroupBlock[] }[])
        : undefined

      const attachTo = typeof slot.props.attachTo === 'string' ? slot.props.attachTo.trim() : ''
      const group = typeof slot.props.group === 'string' ? slot.props.group.trim() : ''

      return [
        {
          id: content.id,
          label: content.label ?? content.id,
          labelKey: content.labelKey,
          keys: Array.isArray(content.keys) ? content.keys : undefined,
          view: content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined),
          groups,
          ...(attachTo ? { attachTo } : {}),
          ...(group ? { group } : {}),
          order: slot.order,
          providedBy: content.providedBy,
          scope: content.scope ?? slotScopeOf(slot),
          frame: slotFrameFor(slot, content),
          render: content.render
        }
      ]
    })

  return foldAttachedSections(declared)
}

/**
 * 把「声明了 `attachTo` 的段」折进目标段的那一组，并从段名单里摘掉它自己。
 *
 * 为什么要有这一步：外脑原来是宿主在记忆段里写死的第四组（`settings.groups.memory.mind`），
 * 12-09 用户改判——「外脑降级成一个官方插件，而不是直接写死在代码里的」「Mind 也是
 * 外部服务的一个插件而已」。插件能声明自己那几项字段（`keys`），但**它不该因此长成
 * 独立一屏**：那条声明带 `attachTo: memory` ＋ `group: external`，就落到「外部服务」
 * 这一组的下面。
 *
 * 字段清单同样并进目标段的 `keys`——渲染器按段取行，不并进去那些行就不会出现。
 */
function foldAttachedSections(defs: SectionDef[]): SectionDef[] {
  const attached = defs.filter(def => def.attachTo)

  if (attached.length === 0) {
    return defs
  }

  return defs
    .filter(def => !def.attachTo)
    .map(def => {
      const mine = attached.filter(item => item.attachTo === def.id)

      if (mine.length === 0) {
        return def
      }

      const groups = (def.groups ?? []).map(group => {
        const blocks = mine
          .filter(item => !item.group || lastSegment(group.titleKey) === item.group)
          .map(item => ({ id: item.id, title: item.label, labelKey: item.labelKey, keys: item.keys ?? [] }))

        return blocks.length === 0 ? group : { ...group, blocks: [...(group.blocks ?? []), ...blocks] }
      })

      const extraKeys = mine.flatMap(item => item.keys ?? [])

      return {
        ...def,
        ...(def.groups ? { groups } : {}),
        ...(extraKeys.length === 0 ? {} : { keys: [...(def.keys ?? []), ...extraKeys] })
      }
    })
}

/** 组名的末段（`settings.groups.memory.external` ⇒ `external`）——与 `groupValue` 同一套取值。 */
function lastSegment(titleKey: string): string {
  const parts = titleKey.split('.')

  return parts[parts.length - 1] ?? titleKey
}

/** 设置屏那几段（用户 11-25 23:3x：一段＝一组配置字段）。 */
export function settingsSectionsFor(registry: SlotRegistry): SectionDef[] {
  return sectionsFor(registry, 'settings')
}

// ─────────────────────────────────────────────────────────────────────────────
// 输入框右下角那一排：从声明派生
// ─────────────────────────────────────────────────────────────────────────────

/** 输入框右下角**那一格**（一格＝一个控件位）。 */
export interface ComposerControlDef {
  /** 这一格的 id。 */
  id: string
  /** 宿主自己的控件 id（`model-pill`／`dictation`／`auto-speak`／`primary`）；插件那一格没有。 */
  control?: string
  /** 图标名（codicon）——插件那一格用它。 */
  icon?: string
  /** 屏上写的名字（插件那一格用它；宿主那几枚的悬停文案跟着状态变 ⇒ 不进声明）。 */
  label?: string
  /** 点它去哪儿（插件那一格直接给路）。 */
  route?: string
  /** 点它打开**应用里那一页**（插件那一格给页名）——与工作区页签、对话卡那几枚同一个词。 */
  view?: string
  /** 这一格该多大／多圆（**宿主给的真值**：输入区那一排统一尺寸圆角）。 */
  frame?: ResolvedSlotFrame
  /** 插件自带渲染时的登记名。 */
  render?: SlotRenderRef
  /** 通道：去某一页（`navigate`）还是插件自己画（`render`）。 */
  channel?: SlotChannel
}

/** 输入框右下角该有哪些格（按声明的顺序；插件加的那几格自动出现）。 */
export function composerControlsFor(registry: SlotRegistry): ComposerControlDef[] {
  return registry
    .slotsFor('composer', 'controls')
    .filter(slot => slot.kind === 'entry-row')
    .flatMap(slot => {
      const content = registry.contentFor('composer', 'controls', slot.id)

      if (!content) {
        return []
      }

      const control = typeof slot.props.control === 'string' ? slot.props.control : undefined

      return [
        {
          id: content.id,
          control,
          icon: content.icon,
          label: content.label,
          route: content.route,
          view: content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined),
          frame: slotFrameFor(slot, content),
          render: content.render,
          channel: slotChannelOf(content)
        }
      ]
    })
}

/**
 * 那一格点开去哪儿（插件那一格）：
 * - 给了 `route` 就走它（**左栏那排也是这条路**）；
 * - 给了 `view` ⇒ 走**应用里那一页**（页名 → 那页的路，应用自己那份路由表说了算）；
 * - 两样都没有 ⇒ **没有落点** ⇒ 那一格不画（不留一个点了没反应的死按钮）。
 */
export function composerControlTarget(control: ComposerControlDef): string | undefined {
  if (control.route) {
    return control.route
  }

  if (!control.view) {
    return undefined
  }

  return APP_ROUTES.find(route => route.view === control.view)?.path
}

// ─────────────────────────────────────────────────────────────────────────────
// 「跳到某一处」：命令面板那一列的来源
// ─────────────────────────────────────────────────────────────────────────────

/** 「跳到某一处」那一列里的一项。 */
export interface JumpTarget {
  /** 这一格的 id。 */
  id: string
  /** 屏上写的名字（插件那一格用它自己声明的）。 */
  label?: string
  /** 那个名字的 i18n **点号路径**（宿主那几格用它）。 */
  labelKey?: string
  /** 图标名（codicon；命令面板那一列的图标另由宿主给，见 `command-palette/nav-extras.ts`）。 */
  icon?: string
  /** 去哪儿（这一列的每一项都得有一个落点）。 */
  route: string
  /** 这一格对应哪个快捷键（命令面板那一行自己带出提示）。 */
  action?: string
  /** 搜索词（打这几个词能跳到这一格）。 */
  keywords?: string[]
}

/**
 * 「跳到某一处」那份清单：**声明表里带落点的那几格**。
 *
 * 规矩三条：
 * 1. **顺序＝声明顺序**（不是代码里另排一份）；
 * 2. **落点去重**：同一个落点只留一条（技能与工具那一格与「当前这个 Agent 的技能」那一格
 *    指向同一页 ⇒ 只留前一条）；
 * 3. **没有落点的不要**：工作区那几页签、对话卡那三枚（它们是**面板**，不是页）不在这一列里。
 *
 * ⇒ **插件加的那一格（带 `route` 或 `view`）自动出现在这一列里**，命令面板不再是一份
 * 手写的清单。
 */
export function jumpTargetsFor(registry: SlotRegistry): JumpTarget[] {
  const seen = new Set<string>()
  const out: JumpTarget[] = []

  for (const slot of registry.allSlots()) {
    const content = registry.contentFor(slot.position, slot.region, slot.id)

    if (!content) {
      continue
    }

    const route =
      content.route ?? (content.view ? APP_ROUTES.find(entry => entry.view === content.view)?.path : undefined)

    if (!route || seen.has(route)) {
      continue
    }

    seen.add(route)

    out.push({
      id: content.id,
      label: content.label,
      labelKey: content.labelKey,
      icon: content.icon,
      route,
      action: content.action,
      keywords: content.keywords
    })
  }

  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// 工作区页签：从声明派生
// ─────────────────────────────────────────────────────────────────────────────

/** 一个壳（l1／l2）。 */
export type ShellLevel = 'l1' | 'l2'

export interface WorkspaceTabDef {
  /** 页签身份——**开放的**：插件带来的页签 id 宿主不预先知道。 */
  id: string
  icon: string
  title: string
  description?: string
  /** 这一枚页签该多大／多圆（**宿主给的真值**：页签那一排统一尺寸圆角）。 */
  frame?: ResolvedSlotFrame
  /**
   * 这一页签显示应用的哪一页（`view`）。
   *
   * 插件页签那条路（方案文档 `Docs/plugin-platform.md` §4.3 承载层）就走这一个
   * 字段：声明里的 `view` 原样带出来，由 `views.ts` 那张「view → 组件」表去解析
   * ——`plugin:<插件目录名>[/<入口>]` 落到 `PluginFrame`（独立 origin 的 iframe），
   * 宿主自己的那几页（`notes`／`diary`／`knowledge`…）照旧走原路。
   * **宿主那 6 枚页签的 `view` 一直是空**（它们走 `render`／默认内容），所以这条
   * 字段加进来对它们一个字节的影响都没有。
   */
  view?: string
  /** 插件自带渲染时的登记名（有它 ⇒ 这一页的内容由插件画，不必落户到宿主某一页）。 */
  render?: SlotRenderRef
  /** 通道：落户到宿主某一页（`navigate`）还是插件自己画（`render`）。 */
  channel?: SlotChannel
  /** 谁提供的（`builtin`＝官方预装；有值且不是它 ⇒ 第三方插件）。 */
  providedBy?: string
}

/**
 * 「切到某一格工作区页签」那份清单：**与工作区页签同一册声明表**派生。
 *
 * 与 `jumpTargetsFor` 的分工：那边是「跳到某一**页**」（得带 `route`），这边是「切到某一
 * **格页签**」——工作区那几枚是**面板**，没有 route，但有 `view`／`render`。
 *
 * 两条规矩与那边一致：**顺序＝声明顺序**；**关掉的插件那一格不在这里**——`contentFor`
 * 对 disabled 的插件返回空（`pluginSwitchedOff`，与 `disabledPlugins` 同一口径），
 * 所以命令面板不必自己再滤一遍。
 *
 * `id` 带上 `providedBy`：两个插件各放一枚**同名**页签（都叫 `board`）时命令 id 仍分得开
 * （`board@hello` 与 `board@other`），不用靠插件名硬编码去拼。
 */
export interface WorkspaceTabJumpTarget {
  /** 命令条目 id 的后半段（插件那一格带 `@<providedBy>`）。 */
  id: string
  /** 切过去用的页签 id（＝右栏那条 `RightRailTabId`）。 */
  tabId: string
  /** 谁供的这一格（宿主那几格是 `builtin`）。 */
  providedBy: string
  icon?: string
  label?: string
  labelKey?: string
  keywords: string[]
}

export function workspaceTabJumpTargetsFor(registry: SlotRegistry): WorkspaceTabJumpTarget[] {
  const out: WorkspaceTabJumpTarget[] = []

  for (const slot of registry.slotsFor('workspace', 'tabs')) {
    const content = registry.contentFor('workspace', 'tabs', slot.id)

    if (!content) {
      continue
    }

    const providedBy = content.providedBy ?? 'builtin'

    out.push({
      id: providedBy === 'builtin' ? content.id : `${content.id}@${providedBy}`,
      tabId: content.id,
      providedBy,
      icon: content.icon,
      label: content.label,
      labelKey: content.labelKey,
      keywords: [
        'tab',
        'workspace',
        content.id,
        providedBy,
        ...(content.label ? [content.label] : []),
        ...(content.keywords ?? [])
      ]
    })
  }

  return out
}

/**
 * 某个壳里工作区该有哪些页签（按声明的顺序）。
 *
 * **一张顺序 ＋ 按壳过滤**：指挥那一排是首席的子序列（今天就是如此），所以不必
 * 给每个壳各写一份清单——那份清单才是"产品替用户枚举"。
 *
 * 插件的页签**自动出现**（用户 11-25 19:5x 拍定，与 DSH 的做法一致）：插件启用，
 * 它的页签就在工作区里；用户可以按 `slots.removed` 关掉。
 *
 * `t` 是宿主那棵 i18n 树——声明里的 `labelKey` 是**点号路径**（`workbench.tabs.files`），
 * 由 `resolveSlotLabel` 走（**一处机制**：对话卡那几枚也走它）。
 */
export function workspaceTabDefsFor(registry: SlotRegistry, shell: ShellLevel, t: unknown): WorkspaceTabDef[] {
  return registry
    .slotsFor('workspace', 'tabs')
    .filter(slot => {
      const shells = slot.props.shells

      return Array.isArray(shells) && shells.includes(shell)
    })
    .flatMap(slot => {
      const content = registry.contentFor('workspace', 'tabs', slot.id)

      if (!content) {
        return []
      }

      const descriptionKey = slot.props.descriptionKey

      return [
        {
          id: content.id,
          icon: content.icon ?? 'symbol-misc',
          title: resolveSlotLabel(t, content.labelKey) ?? content.label ?? content.id,
          description:
            (typeof descriptionKey === 'string' ? resolveSlotLabel(t, descriptionKey) : undefined) ?? content.label,
          frame: slotFrameFor(slot, content),
          // 插件页签那条路（`view`）：声明里写了就带出来，`views.ts` 那张表去解析。
          view: content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined),
          render: content.render,
          channel: slotChannelOf(content),
          providedBy: content.providedBy
        }
      ]
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// 对话卡右上角那几枚：从声明派生
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 对话卡右上角那一列的**一枚**（档案／待放行／写脑待批／插件带来的那些）。
 *
 * 与工作区那几页签同族：清单来自声明表，插件能替换其中一枚、也能自己加一枚。
 */
export interface ChatCardFaceDef {
  /** 这一枚的身份（开放的：插件带来的 id 宿主不预先知道）。 */
  id: string
  icon: string
  /** 屏上写的名字。 */
  title: string
  /** 这一枚显示应用的哪一页（`view`）——宿主按它把那一页真的渲染出来。 */
  view?: string
  /** 角标那个数来自哪个来源（宿主给数、也让它一直准）。 */
  badge?: string
  /** 在哪些壳里出现（`l1`／`l2`）；不给就是两个壳都有。 */
  shells: string[]
  /** 这一枚该多大／多圆（**宿主给的真值**：卡片顶栏右上角那一排统一）。 */
  frame?: ResolvedSlotFrame
  /**
   * 插件带来的**通用按钮**（不是"换卡面"）时要画什么：登记名。
   *
   * 有它 ⇒ 这一枚是插件自己画的一枚按钮（点了干插件自己的事），不再走
   * `toggleMonitorFace`——这正是「对话卡顶栏右上角除卡片操作外可插件化挂按钮」的落点。
   */
  render?: SlotRenderRef
  /** 通道：换卡面（`navigate`，靠 `view`）还是插件自己画（`render`）。 */
  channel?: SlotChannel
  /** 谁提供的（`builtin`＝官方预装）。 */
  providedBy?: string
}

/**
 * 对话卡那一列该有哪些枚（按声明的顺序）。
 *
 * **不按壳过滤**（工作区那几页签才滤）：这一列的「在不在」由**抬头**那层决定
 * （指挥那屏没有档案那一枚——用户 11-19 22:3x），那一层知道自己是哪个壳。
 */
export function chatCardFaceDefsFor(registry: SlotRegistry, t: unknown): ChatCardFaceDef[] {
  return registry
    .slotsFor('chat-card', 'top-right')
    .filter(slot => slot.kind === 'entry-row')
    .flatMap(slot => {
      const content = registry.contentFor('chat-card', 'top-right', slot.id)

      if (!content) {
        return []
      }

      const declared = slot.props.shells

      const shells = Array.isArray(declared)
        ? declared.filter((shell): shell is string => typeof shell === 'string')
        : []

      return [
        {
          id: content.id,
          icon: content.icon ?? 'symbol-misc',
          title: resolveSlotLabel(t, content.labelKey) ?? content.label ?? content.id,
          view: content.view ?? (typeof slot.props.view === 'string' ? slot.props.view : undefined),
          badge: typeof slot.props.badge === 'string' ? slot.props.badge : undefined,
          shells: shells.length > 0 ? shells : ['l1', 'l2'],
          frame: slotFrameFor(slot, content),
          render: content.render,
          channel: slotChannelOf(content),
          providedBy: content.providedBy
        }
      ]
    })
}

/**
 * 用户关掉了哪些 slot（配置 `slots.removed`）——出厂的默认插件与插件贡献都算。
 *
 * **记的是 slot 的身份**（位置＋区域＋短名，如 `workspace/tabs/notes`／
 * `sidebar/bottom/agenda`），**不是短名**——用户 11-25 22:2x：「**我们允许插件可以
 * 往多个地方插入内容**」⇒ 同一个短名可以在几个 slot 里各有一个 ⇒ 关掉一处不许把
 * 另一处一起带走。
 */
export function readRemovedSlots(config: unknown): string[] {
  if (!config || typeof config !== 'object') {
    return []
  }

  const slots = (config as Record<string, unknown>).slots
  const removed = slots && typeof slots === 'object' ? (slots as Record<string, unknown>).removed : null

  return Array.isArray(removed) ? removed.filter((id): id is string => typeof id === 'string') : []
}
