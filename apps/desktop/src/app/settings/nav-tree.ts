/**
 * 设置屏的**章节树**——十三章的唯一真源（规格 `Docs/specs/settings-taxonomy.md`）。
 *
 * 为什么要有这张表：以前十来个入口是一个手写的大数组（`settings/index.tsx`
 * 里 180 行），加一格就要动渲染层，章序与章名散在 i18n、数组顺序、slot 声明三处。
 * 现在**这一张表就是章序**：屏上依次十三章。
 *
 * 三层，一层一个词（12-08 用户裁定，别再混用）：
 * - **章**＝左栏最外层那一条（模型 / 外观 / … / 关于），共十三章；
 * - **屏**＝左栏里的条目，也是导航的最小单位。一章有几屏就列几条；
 * - **屏内分段**＝一屏里信息确实太多时才切的分段（插件「已安装」屏就是这么切的）。
 *
 * 章级分段条已下线：章不再切 `tabs`，`已安装 / 市场`、`网关 / 设备 / 网络 / 服务端
 * 变量 / 信源` 这些都是**屏**，左栏直接列出来，不再藏在章顶上的分段里。
 * 分段只准出现在屏内部，且只在那一屏真的装不下的时候。
 *
 * 三条规矩（规格 §1／§4）：
 * 1. 章名一律单概念，**不许带「与」**；一章只装同一类主体——跨主体的事靠 §5 的别名表
 *    与节点迁移表解决，不靠给章起长名字。
 * 2. 一格跟**用它的那一段**走：工具密钥跟装技能走（`kview:tools` 在「扩展」），
 *    服务端变量跟连谁走（`kview:settings` 在「连接」）。
 * 3. 加一个设置项＝**往这张表加一行**（config 段那种连这行都不用加，声明在
 *    `app/shell/slot-registry.ts` 或插件自己的 `plugin.yaml` 就自动出现）。
 *
 * 两处特例：
 * - 「浏览器」不再是一章：浏览器已插件化，它的设置由浏览器插件自己声明（或落在
 *   那个插件的设置屏里），不该作为一个内置全局章孤悬。
 * - 「自动化」不再是一章：自动化就是客席，与名手并排放在协作下面。
 */
import {
  Archive,
  AudioLines,
  Bell,
  Box,
  Brain,
  Cloud,
  Command,
  Cpu,
  Download,
  FileText,
  Gauge,
  GitBranch,
  Hash,
  History,
  Info,
  KeyRound,
  LayoutGrid,
  ListCheck,
  Mic,
  Monitor,
  NotebookTabs,
  Package,
  Palette,
  PawPrint,
  Plug,
  Radar,
  RefreshCw,
  Route,
  Rss,
  Send,
  Server,
  Settings,
  Settings2,
  ShieldLock,
  Sitemap,
  SlidersHorizontal,
  SteeringWheel,
  Sun,
  Users,
  Versions,
  Volume2,
  Wand,
  Wifi,
  Wrench
} from '@/lib/icons'
import type { IconComponent } from '@/lib/icons'

import type { OverlayNavGroup, OverlayNavLink } from '../overlays/overlay-split-layout'

import { groupValue } from './section-groups'
import type { SettingsView } from './types'

/** 章内一格：一个视图（可带 URL 子参数）。 */
export type NavNode = {
  /** 稳定 id（深链与测试用），不是渲染字段。 */
  id: string
  view: SettingsView
  /** i18n 取值路径约定：`nav.x` → `settings.nav.x`；`skills.x` → `skills.x`；
   *  `section.x` → `settings.sections.x`（取不到则回退 slot 声明里的 label）。 */
  labelKey: string
  /** 屏上直接写的名字（插件自带的那一段用它；给了就不再查 i18n 表）。 */
  labelText?: string
  icon?: IconComponent
  /** config 段：图标与标题跟 slot 声明走（`useSettingsSections()` 那批）。 */
  sectionId?: string
  /** 子视图参数（`pview` / `cview` / `kview`）与它缺席时的默认值。 */
  sub?: {
    param: 'pview' | 'cview' | 'kview' | 'gview'
    value: string
    fallback: string
  }
  /** 行末计数取哪个（能力面那两个才用）。 */
  meta?: 'skills' | 'toolsets'
}

/** 一章。`nodes` 只有一格时，这章在导航上直接就是那一格（点一下就进去）。 */
export type NavChapter = {
  id: string
  labelKey: string
  icon?: IconComponent
  /** config 段的章：图标与标题都跟着 slot 声明走（`section.icon` / `section.label`）。 */
  sectionId?: string
  nodes: readonly NavNode[]
  /**
   * 按这些段**自己的分组声明**展开成多格（`slot-registry` 的 `props.groups`，规格 §7 B9）。
   * 写段 id 就够：组名从声明里读，不在这张表里抄一遍。
   *
   * `nodes` 为空＝整章内容都由这些段铺开（记忆章）；`nodes` 非空＝章里对应那一格
   * 原地展开成几格，其余格原地不动（运行环境章：只有「高级」那一格拆）。
   */
  splitByGroups?: readonly string[]
  /** 章内子 tab（规格 §3）：能开的少于两格就当没声明。 */
  /**
   * 章前留白（视觉分组用，慎用：十三章本身已经是分组）。
   *
   * `true` ＝ 一档细缝（`h-2`，8px）；`'large'` ＝ 一档大缝（`h-6`，24px）。
   * 大缝只给"这一章不是配置项、而是这一屏的收尾"那种位置用（现在只有「关于」）。
   */
  gapBefore?: boolean | 'large'
}

/**
 * 十三章（规格 §1）。顺序＝屏上顺序，也是 `SETTINGS_CHAPTER_IDS` 的顺序。
 *
 * 每章条目数按规格契约（括号内是规格里的目标数，屏上先摆真有的节点：
 * 508 个后端字段目前只有 90 键上屏，其余等 slot 声明补，不是这张表的事）。
 */
export const CHAPTERS: readonly NavChapter[] = [
  // 1 模型（36 项 / 4 子 tab）：账号、密钥、订阅额度、模型参数——都围着「让哪个模型干活」。
  {
    id: 'model',
    labelKey: 'nav.chapterModel',
    icon: Cpu,
    nodes: [
      {
        icon: Users,
        id: 'pview:accounts',
        labelKey: 'nav.providerAccounts',
        sub: { fallback: 'accounts', param: 'pview', value: 'accounts' },
        view: 'providers'
      },
      {
        icon: KeyRound,
        id: 'pview:keys',
        labelKey: 'nav.providerApiKeys',
        sub: { fallback: 'accounts', param: 'pview', value: 'keys' },
        view: 'providers'
      },
      {
        icon: Gauge,
        id: 'pview:desktop',
        labelKey: 'nav.providerSubscriptions',
        sub: { fallback: 'accounts', param: 'pview', value: 'desktop' },
        view: 'providers'
      },
      {
        id: 'config:model',
        labelKey: 'section.model',
        sectionId: 'model',
        view: 'config:model' as SettingsView
      }
    ],
  },
  // 2 外观（23 项 / 3 子 tab）：主题、宠物、回声动画——改的是「看着像什么」。
  {
    id: 'appearance',
    labelKey: 'nav.chapterAppearance',
    icon: Palette,
    nodes: [
      {
        icon: Sun,
        id: 'config:appearance',
        labelKey: 'section.appearance',
        sectionId: 'appearance',
        view: 'config:appearance' as SettingsView
      }
    ],
  },
  // 3 显示（29 项 / 4 子 tab）：推理、工具、消息怎么摆（原「通知」与「对话」两章合一）。
  {
    id: 'display',
    labelKey: 'nav.chapterDisplay',
    icon: Monitor,
    nodes: [
      { icon: Bell, id: 'notifications', labelKey: 'nav.notifications', view: 'notifications' },
      { id: 'config:chat', labelKey: 'section.chat', sectionId: 'chat', view: 'config:chat' as SettingsView }
    ],
  },
  // 4 声音（11 项 / 平铺）：识别与合成，按声明自带的两组铺开。
  {
    id: 'sound',
    labelKey: 'nav.chapterSound',
    icon: Volume2,
    nodes: [],
    splitByGroups: ['voice']
  },
  // 5 高级（19 项 / 四屏）：工作区、执行后端、智能体运行、读取与输出上限。
  // 章名只说「平时不用改」，屏名才说清每一屏是什么；章内早就不止终端，图标也一并换掉。
  {
    id: 'runtime',
    labelKey: 'nav.chapterRuntime',
    icon: Settings,
    nodes: [
      {
        id: 'config:workspace',
        labelKey: 'section.workspace',
        sectionId: 'workspace',
        view: 'config:workspace' as SettingsView
      },
      {
        id: 'config:advanced',
        labelKey: 'section.advanced',
        sectionId: 'advanced',
        view: 'config:advanced' as SettingsView
      }
    ],
    // 15 个字段（B9）：只有「高级」那一格按三组展开，工作区那格不动。
    splitByGroups: ['advanced'],
  },

  // 7 权限（33 项 / 4 子 tab）：审批、围栏、安全策略、工具输出预算——都是「准不准」。
  {
    id: 'permission',
    labelKey: 'nav.chapterPermission',
    icon: ShieldLock,
    nodes: [
      {
        icon: SlidersHorizontal,
        id: 'config:safety',
        labelKey: 'section.safety',
        sectionId: 'safety',
        view: 'config:safety' as SettingsView
      }
    ],
  },
  // 8 协作（**三屏**）：名手 / 子代理 / 客席。原先「自动化」自成一章是理解错——
  // 自动化就是客席，跟名手并排，同属协作。
  //
  // 12-08 曾把这章收成两屏，把委派底盘（`delegation` 那 14 项子智能体参数）当客席屏的
  // 屏内第二段；12-09 用户拍回三屏（A 方案）：「协作不是还有一屏应该是子代理的吗？」
  // ——委派底盘说的是**被派出去的那一支怎么跑**（派几层、同时几个、每个多久、换不换模型），
  // 它既不是「谁能接活」，也不是名手，**自己就是一屏**，屏名就叫「子代理」。
  // 客席那一屏因此回到单段：只说派活。
  {
    id: 'agents',
    labelKey: 'nav.chapterAgents',
    icon: GitBranch,
    nodes: [
      // 名手＝这台机器自带的那几位（原在扩展章里借住）。
      // 用户 12-08：「名手和客席都放到协作下面的两个屏里面」——两个屏，不是两格。
      {
        icon: PawPrint,
        id: 'cview:virtuosos',
        labelKey: 'skills.tabVirtuosos',
        sub: { fallback: 'skills', param: 'cview', value: 'virtuosos' },
        view: 'capabilities'
      },
      // 子代理＝委派底盘本身（`delegation` 那 14 项）：派出去以后那一支怎么跑。
      // 屏名与这一段的名字同一个词（`settings.sections.delegation`），左栏与抬头不打架。
      { icon: Sitemap, id: 'delegation', labelKey: 'section.delegation', view: 'config:delegation' },
      // 客席＝派出去的那一套（定时、外包）；一屏一段，只回答「谁可以接活」。
      { icon: ListCheck, id: 'offload', labelKey: 'nav.guestSeat', view: 'offload' }
    ]
  },
  // 9 记忆（三组三格）：组声明就是导航格，不再套 tab。
  //
  // 12-09 改判：原来的「外脑」不再由宿主写死成第四组——外脑降级成官方插件
  // （`plugins/plobi-mind`），它的那几项挂在「外部服务」这一组下面，导航上不再单独占一格。
  {
    id: 'memory',
    labelKey: 'nav.chapterMemory',
    icon: Brain,
    nodes: [],
    splitByGroups: ['memory']
  },
  // 10 扩展（20 项 / 3 子 tab）：技能、工具集、MCP、技能中心，加上工具密钥。
  {
    id: 'extensions',
    labelKey: 'nav.chapterExtensions',
    icon: LayoutGrid,
    nodes: [
      {
        icon: Wand,
        id: 'cview:skills',
        labelKey: 'skills.tabSkills',
        meta: 'skills',
        sub: { fallback: 'skills', param: 'cview', value: 'skills' },
        view: 'capabilities'
      },
      {
        icon: Wrench,
        id: 'cview:toolsets',
        labelKey: 'skills.tabToolsets',
        meta: 'toolsets',
        sub: { fallback: 'skills', param: 'cview', value: 'toolsets' },
        view: 'capabilities'
      },
      {
        icon: Server,
        id: 'cview:mcp',
        labelKey: 'skills.tabMcp',
        sub: { fallback: 'skills', param: 'cview', value: 'mcp' },
        view: 'capabilities'
      },
      {
        icon: Radar,
        id: 'cview:hub',
        labelKey: 'skills.tabHub',
        sub: { fallback: 'skills', param: 'cview', value: 'hub' },
        view: 'capabilities'
      },
      // 工具密钥跟装技能走：填 key 时不用跨章找。
      {
        icon: Hash,
        id: 'kview:tools',
        labelKey: 'nav.keysTools',
        sub: { fallback: 'tools', param: 'kview', value: 'tools' },
        view: 'keys'
      }
    ],
  },

  // 12 连接（41 项 / 4 子 tab）：网关、设备、代理、服务端变量、信源——对外既是出向通道，也是入向信源。
  {
    id: 'connections',
    labelKey: 'nav.chapterConnections',
    icon: Route,
    nodes: [
      { icon: Send, id: 'gateway', labelKey: 'nav.gateway', view: 'gateway' },
      // 「设备」是这一章唯一**对着另一台机器**的一格（用户 12-07：「连接下面加设备，用来
      // 配对、统一管理连接的设备」）：它不讲本机怎么出去，讲谁跟这台机器配了对。
      // 设备那格用 Plug 而不是 Monitor：Monitor 在图标库里就是 DeviceDesktop 的别名，
      // 显示章已占着它，两个格子摆同一个图标会让人以为点错。
      { icon: Plug, id: 'devices', labelKey: 'nav.devices', view: 'devices' },
      { icon: Wifi, id: 'network', labelKey: 'nav.network', view: 'network' },
      {
        icon: Settings2,
        id: 'kview:settings',
        labelKey: 'nav.keysSettings',
        sub: { fallback: 'tools', param: 'kview', value: 'settings' },
        view: 'keys'
      },
      { icon: Rss, id: 'sources', labelKey: 'nav.sources', view: 'sources' }
    ],
  },
  // 13 数据（13 项 / 平铺）：存档、导入导出、维护。
  {
    id: 'data',
    labelKey: 'nav.chapterData',
    icon: Archive,
    nodes: [{ icon: History, id: 'sessions', labelKey: 'nav.archivedChats', view: 'sessions' }]
  },
  // 14 插件（2 子 tab）：**已安装**（本机这批，按四组平铺卡片）与**市场**（补齐装进来的那条路）。
  // 日程那一节不再作为插件章下的导航格出现：它自己那张卡片上就能点开配置屏
  // （用户 12-03：「日程从导航章撤出」）。
  // **位置＝倒数第二个**（用户 12-07：「插件章放到倒数第二个，也就是数据之后、关于之前」）：
  // 插件是"往里装东西"的一章，跟着数据一起落在设置流尾部，不再夹在扩展与自动化中间。
  {
    id: 'plugins',
    labelKey: 'nav.chapterPlugins',
    icon: Package,
    // 这一格挂着宿主自己的「插件」段（声明表 `settings/sections/plugins`）：段归声明、
    // 内容由 `view: 'plugins'` 指到 `PluginsSettings` —— 静态节点只剩入口这一点职责。
    nodes: [
      { icon: Box, id: 'plugins', labelKey: 'nav.plugins', sectionId: 'plugins', view: 'plugins' },
      { icon: Download, id: 'plugin-market', labelKey: 'nav.pluginMarket', view: 'plugin-market' }
    ],
  },
  // 15 关于（10 项 / 平铺）：从页脚升成章（规格 §1：页脚不再常驻）。
  // **`gapBefore: 'large'`**：关于不是"配置项"，是这一屏的收尾（用户 12-07：「关于和上面
  // 各组之间要留更大间距单独区分」）⇒ 章前留白用大的一档，与其它章之间那条细缝区分开。
  {
    id: 'about',
    labelKey: 'nav.chapterAbout',
    icon: Info,
    gapBefore: 'large',
    nodes: [{ icon: Versions, id: 'about', labelKey: 'nav.about', view: 'about' }]
  }
]

/**
 * 旧章 id → 新章 id（规格 §5）。
 *
 * 旧 id **一个都不删**：老书签、老深链、老的单测只能被**重定向**，不能被判成野值。
 * 同名的三条也登记，是为了让「一律过这张表」这条规矩没有例外。
 */
export const LEGACY_CHAPTER_ALIASES: Readonly<Record<string, string>> = {
  advanced: 'connections',
  appearance: 'appearance',
  // 自动化那一章已并入协作（12-08：「自动化是客席」），旧深链落到客席所在的那一章。
  automation: 'agents',
  // 浏览器设置改由浏览器插件自己声明（12-08），旧深链落到插件章。
  browser: 'plugins',
  conversation: 'display',
  data: 'data',
  // 委派底盘 12-09 起自己就是一屏（协作 › 子代理），旧 `config:delegation` 深链落到那一章。
  delegation: 'agents',
  dispatch: 'agents',
  extensions: 'extensions',
  memory: 'memory',
  notifications: 'display',
  providers: 'model',
  voice: 'sound'
}

/** 旧 id 进新 id（`normalizeChapterId('providers') === 'model'`）。 */
export function normalizeChapterId(id: string): string {
  return LEGACY_CHAPTER_ALIASES[id] ?? id
}

export type SettingsNavContext = {
  activeView: SettingsView
  /** 当前四个子视图参数值（缺席时传各自的默认值）。`gview` 是段内分组（B9）。 */
  subs: { cview: string; gview: string; kview: string; pview: string }
  counts: { skills: number | string | null; toolsets: number | string | null }
  /** i18n 解析：传 `nav.x` / `skills.x` / `section.x`，拿回人话。 */
  label: (key: string) => string
  /** config 段的图标（`useSettingsSections()` 那批；用户关掉的段查不到）。 */
  sectionIcon: (id: string) => IconComponent | undefined
  /** config 段里的分组声明（B9 拆子屏用；段没有分组就返回空数组）。 */
  sectionGroups: (id: string) => readonly { titleKey: string; keys: string[] }[]
  /** 这一段在不在（不在就整格不出现）。 */
  hasSection: (id: string) => boolean
  openSubView: (tab: SettingsView, param: string, value: string, fallback: string) => void
  setView: (view: SettingsView) => void
}

function nodeActive(node: NavNode, ctx: SettingsNavContext): boolean {
  if (ctx.activeView !== node.view) {
    return false
  }

  if (!node.sub) {
    return true
  }

  const current = ctx.subs[node.sub.param]

  return (current || node.sub.fallback) === node.sub.value
}

/** 点一格：带子参数的写子参数，不带的直接换视图。 */
function selectNode(node: NavNode, ctx: SettingsNavContext): void {
  if (node.sub) {
    ctx.openSubView(node.view, node.sub.param, node.sub.value, node.sub.fallback)
  } else {
    ctx.setView(node.view)
  }
}

function nodeLink(node: NavNode, fallbackIcon: IconComponent, ctx: SettingsNavContext): OverlayNavLink {
  const icon = node.icon ?? (node.sectionId ? ctx.sectionIcon(node.sectionId) : undefined) ?? fallbackIcon

  return {
    active: nodeActive(node, ctx),
    icon,
    id: node.id,
    label: node.labelText ?? ctx.label(node.labelKey),
    meta: node.meta ? ctx.counts[node.meta] : undefined,
    onSelect: () => selectNode(node, ctx)
  }
}

/**
 * 一段 → 它的几格子屏（B9）。
 *
 * 分组少于两组时**不拆**：拆出来只有一格，多一层展开只是让人多点一下
 * （字段再多也不拆——那种情况该给组起名，而不是给一格起名）。
 */
/**
 * 分组格的图标（规格 §1：**导航树内一个图标只用一次**）。
 *
 * 分组格是按 `props.groups` 现切的（`gview:<段>:<组>`），段级的 `SECTION_ICONS`
 * 只够给「整段一格」那种情形用；记忆四格、声音两格、高级三格要各自有自己的图标，
 * 所以这里按「段.组」再挂一张表。取不到就退回段图标（插件自带分组时走这条）。
 */
const GROUP_ICONS: Record<string, IconComponent> = {
  'advanced.agent': SteeringWheel,
  'advanced.output': FileText,
  'advanced.runtime': Command,
  'memory.external': Cloud,
  'memory.longTerm': NotebookTabs,
  'memory.working': RefreshCw,
  'voice.stt': Mic,
  'voice.tts': AudioLines
}

function groupingNodes(sectionId: string, ctx: SettingsNavContext): NavNode[] {
  const decls = ctx.sectionGroups(sectionId)

  const single: NavNode = {
    id: `config:${sectionId}`,
    labelKey: `section.${sectionId}`,
    sectionId,
    view: `config:${sectionId}` as SettingsView
  }

  if (decls.length < 2) {
    return [single]
  }

  const values = decls.map(decl => groupValue(decl.titleKey))

  return decls.map((decl, index) => ({
    id: `gview:${sectionId}:${values[index]}`,
    // 组名写在左栏这一格上，卡上不再重复一遍（扁平，不套盒）。
    labelKey: `groups.${sectionId}.${values[index]}`,
    icon: GROUP_ICONS[`${sectionId}.${values[index]}`],
    sectionId,
    sub: { fallback: values[0], param: 'gview' as const, value: values[index] },
    view: `config:${sectionId}` as SettingsView
  }))
}

/** 一格属于哪个 config 段（不是 config 段就返回 null）。 */
function nodeSectionId(node: NavNode): string | null {
  return node.sectionId ?? (node.view.startsWith('config:') ? node.view.slice('config:'.length) : null)
}

/** 章内容：声明的段就地换成它那几格子屏，其余格不动（`splitByGroups` 两种用法合一）。 */
function chapterNodesOf(chapter: NavChapter, ctx: SettingsNavContext): readonly NavNode[] {
  const split = chapter.splitByGroups ?? []

  if (split.length === 0) {
    return chapter.nodes
  }

  if (chapter.nodes.length === 0) {
    return split.flatMap(sectionId => groupingNodes(sectionId, ctx))
  }

  return chapter.nodes.flatMap(node => {
    const sectionId = nodeSectionId(node)

    return sectionId && split.includes(sectionId) ? groupingNodes(sectionId, ctx) : [node]
  })
}

function resolveChapter(chapter: NavChapter, ctx: SettingsNavContext): {
  chapter: NavChapter
  visible: readonly NavNode[]
} {
  const visible = chapterNodesOf(chapter, ctx).filter(node => {
    const sectionId = nodeSectionId(node)

    return sectionId ? ctx.hasSection(sectionId) : true
  })

  return { chapter, visible }
}

/**
 * 十三章 → 导航组。**这是设置导航唯一的生产者**：`index.tsx` 不再手写数组。
 *
 * 一章只有一格时，这章直接就是那一格（点一下就进去，不多一层展开）；
 * 多格时章是父节点，孩子列**本章所有屏**——章级分段条已取消（12-08 用户裁定：
 * 章不再切段，屏才是最小导航单位；一屏里信息确实太多时由屏内自己分段）。
 */
export function buildSettingsNav(ctx: SettingsNavContext): OverlayNavGroup[] {
  const groups: OverlayNavGroup[] = []

  for (const chapter of CHAPTERS) {
    const resolved = resolveChapter(chapter, ctx)
    // 插件自己供的设置段**不再**拼进导航（用户 12-03：日程从插件章撤出）——
    // 它们在「已安装」页里挂在各自那张卡片上，点开就是那一段（`config:<id>`）。
    const visible = resolved.visible

    if (visible.length === 0) {
      continue
    }

    const chapterIcon =
      chapter.icon ??
      (chapter.sectionId ? ctx.sectionIcon(chapter.sectionId) : undefined) ??
      visible[0].icon ??
      Settings2

    const listed = visible

    if (listed.length === 1) {
      const only = nodeLink(listed[0], chapterIcon, ctx)
      groups.push({ ...only, gapBefore: chapter.gapBefore, label: ctx.label(chapter.labelKey) })

      continue
    }

    const links = listed.map(node => nodeLink(node, chapterIcon, ctx))

    groups.push({
      active: links.some(link => link.active),
      children: links,
      gapBefore: chapter.gapBefore,
      icon: chapterIcon,
      id: normalizeChapterId(chapter.id),
      label: ctx.label(chapter.labelKey),
      onSelect: () => links[0].onSelect()
    })
  }

  return groups
}

/** 十三章 id（顺序即导航顺序，也是深链校验用）。 */
export const SETTINGS_CHAPTER_IDS = CHAPTERS.map(chapter => chapter.id) as readonly string[]
