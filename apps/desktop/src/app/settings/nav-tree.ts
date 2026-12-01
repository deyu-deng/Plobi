/**
 * 设置屏的**章节树**——十章的唯一真源（裁定 241，规格 `Docs/specs/settings-taxonomy.md` v1.0）。
 *
 * 为什么要有这张表：以前十来个入口是一个手写的大数组（`settings/index.tsx`
 * 里 180 行），加一格就要动渲染层，章序与章名散在 i18n、数组顺序、slot 声明三处。
 * 现在**这一张表就是章序**：屏上依次 10 章，`about` 常驻页脚。
 *
 * 三条规矩（规格 §1／§4）：
 * 1. 章名一律单概念，**不许带「与」**；凭证那一章的 id 是 `providers`、中文界面叫「提供方」——
 *    既不叫「密钥」，中文界面里也不留 `Provider` 原词（规格 §2）。
 * 2. 工具密钥不进提供方章，**归「扩展」**（判据：这个 key 是给谁用的）。
 * 3. 加一个设置项＝**往这张表加一行**（config 段那种连这行都不用加，声明在
 *    `app/shell/slot-registry.ts` 就自动出现）。
 */
import {
  Archive,
  Bell,
  Box,
  Gauge,
  Globe,
  KeyRound,
  Layers3,
  LayoutGrid,
  Package,
  Radar,
  Send,
  Server,
  Settings2,
  Users,
  Wand,
  Wrench,
  Zap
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
   * 原地展开成几格，其余格原地不动（高级章：网关／代理／安全／密钥 都在，只有
   * 「高级」那一格拆）。
   */
  splitByGroups?: readonly string[]
  /** 章前留白（视觉分组用，慎用：十章本身已经是分组）。 */
  gapBefore?: boolean
}

const CHAPTERS: readonly NavChapter[] = [
  {
    id: 'appearance',
    labelKey: 'nav.chapterAppearance',
    nodes: [{ id: 'config:appearance', labelKey: 'section.appearance', sectionId: 'appearance', view: 'config:appearance' as SettingsView }]
  },
  {
    id: 'notifications',
    labelKey: 'nav.chapterNotifications',
    icon: Bell,
    nodes: [{ id: 'notifications', icon: Bell, labelKey: 'nav.notifications', view: 'notifications' }]
  },
  {
    id: 'conversation',
    labelKey: 'nav.chapterConversation',
    nodes: [{ id: 'config:chat', labelKey: 'section.chat', view: 'config:chat' as SettingsView }]
  },
  {
    id: 'providers',
    labelKey: 'nav.chapterProvider',
    icon: Zap,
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
    ]
  },
  {
    id: 'memory',
    labelKey: 'nav.chapterMemory',
    // 19 个字段一屏滚不完（B9）：按声明里那四组拆成一个父节点 + 四格子屏。
    nodes: [],
    splitByGroups: ['memory']
  },
  {
    id: 'dispatch',
    labelKey: 'nav.chapterDispatch',
    icon: Package,
    nodes: [{ id: 'offload', icon: Package, labelKey: 'nav.offload', view: 'offload' }]
  },
  {
    id: 'extensions',
    labelKey: 'nav.chapterExtensions',
    icon: LayoutGrid,
    nodes: [
      { icon: Wand, id: 'cview:skills', labelKey: 'skills.tabSkills', meta: 'skills', sub: { fallback: 'skills', param: 'cview', value: 'skills' }, view: 'capabilities' },
      { icon: Wrench, id: 'cview:toolsets', labelKey: 'skills.tabToolsets', meta: 'toolsets', sub: { fallback: 'skills', param: 'cview', value: 'toolsets' }, view: 'capabilities' },
      { icon: Server, id: 'cview:mcp', labelKey: 'skills.tabMcp', sub: { fallback: 'skills', param: 'cview', value: 'mcp' }, view: 'capabilities' },
      { icon: Radar, id: 'cview:hub', labelKey: 'skills.tabHub', sub: { fallback: 'skills', param: 'cview', value: 'hub' }, view: 'capabilities' },
      { icon: Users, id: 'cview:virtuosos', labelKey: 'skills.tabVirtuosos', sub: { fallback: 'skills', param: 'cview', value: 'virtuosos' }, view: 'capabilities' },
      { icon: Box, id: 'plugins', labelKey: 'nav.plugins', view: 'plugins' },
      { icon: Layers3, id: 'sources', labelKey: 'nav.sources', view: 'sources' },
      // 工具密钥归扩展（裁定 241 第 3 条）：装技能时顺手填 key，不用跨章找。
      { icon: KeyRound, id: 'kview:tools', labelKey: 'nav.keysTools', sub: { fallback: 'tools', param: 'kview', value: 'tools' }, view: 'keys' }
    ]
  },
  {
    id: 'voice',
    labelKey: 'nav.chapterVoice',
    // 34 个字段（B9）：按声明里那两组拆成两格子屏。
    nodes: [],
    splitByGroups: ['voice']
  },
  {
    id: 'data',
    labelKey: 'nav.chapterData',
    icon: Archive,
    nodes: [
      { id: 'config:workspace', labelKey: 'section.workspace', view: 'config:workspace' as SettingsView },
      { icon: Archive, id: 'sessions', labelKey: 'nav.archivedChats', view: 'sessions' }
    ]
  },
  {
    id: 'advanced',
    labelKey: 'nav.chapterAdvanced',
    icon: Settings2,
    nodes: [
      { icon: Send, id: 'gateway', labelKey: 'nav.gateway', view: 'gateway' },
      { icon: Globe, id: 'network', labelKey: 'nav.network', view: 'network' },
      { id: 'config:safety', labelKey: 'section.safety', sectionId: 'safety', view: 'config:safety' as SettingsView },
      { icon: Settings2, id: 'kview:settings', labelKey: 'nav.keysSettings', sub: { fallback: 'tools', param: 'kview', value: 'settings' }, view: 'keys' },
      { id: 'config:advanced', labelKey: 'section.advanced', sectionId: 'advanced', view: 'config:advanced' as SettingsView }
    ],
    // 22 个字段（B9）：只有「高级」那一格按三组展开，本章其余四格不动。
    splitByGroups: ['advanced']
  }
]

/** 页脚：常驻，不占十章的位置（规格 §1）。 */
const FOOTER: NavNode = {
  icon: Settings2,
  id: 'about',
  labelKey: 'nav.about',
  view: 'about'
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

function nodeLink(node: NavNode, fallbackIcon: IconComponent, ctx: SettingsNavContext): OverlayNavLink {
  const icon = node.icon ?? (node.sectionId ? ctx.sectionIcon(node.sectionId) : undefined) ?? fallbackIcon

  return {
    active: nodeActive(node, ctx),
    icon,
    id: node.id,
    label: ctx.label(node.labelKey),
    meta: node.meta ? ctx.counts[node.meta] : undefined,
    onSelect: () => {
      if (node.sub) {
        ctx.openSubView(node.view, node.sub.param, node.sub.value, node.sub.fallback)
      } else {
        ctx.setView(node.view)
      }
    }
  }
}

/**
 * 十章 → 导航组。**这是设置导航唯一的生产者**：`index.tsx` 不再手写数组。
 *
 * 一章只有一格时，这章直接就是那一格（点一下就进去，不多一层展开）；
 * 多格时章是父节点，点父节点落在第一格上。
 */

/**
 * 一段 → 它的几格子屏（B9）。
 *
 * 分组少于两组时**不拆**：拆出来只有一格，多一层展开只是让人多点一下
 * （字段再多也不拆——那种情况该给组起名，而不是给一格起名）。
 */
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

export function buildSettingsNav(ctx: SettingsNavContext): OverlayNavGroup[] {
  const groups: OverlayNavGroup[] = []

  for (const chapter of CHAPTERS) {
    const chapterNodes = chapterNodesOf(chapter, ctx)

    const visible = chapterNodes.filter(node => {
      const sectionId = nodeSectionId(node)

      return sectionId ? ctx.hasSection(sectionId) : true
    })

    if (visible.length === 0) {
      continue
    }

    const chapterIcon =
      chapter.icon ?? (chapter.sectionId ? ctx.sectionIcon(chapter.sectionId) : undefined) ?? visible[0].icon ?? Settings2

    if (visible.length === 1) {
      const only = nodeLink(visible[0], chapterIcon, ctx)

      groups.push({
        ...only,
        // 单格章：显示章名（十章是用户看到的章序），点进那一格。
        label: ctx.label(chapter.labelKey),
        gapBefore: chapter.gapBefore
      })

      continue
    }

    const links = visible.map(node => nodeLink(node, chapterIcon, ctx))

    groups.push({
      active: links.some(link => link.active),
      children: links,
      gapBefore: chapter.gapBefore,
      icon: chapterIcon,
      id: chapter.id,
      label: ctx.label(chapter.labelKey),
      onSelect: () => links[0].onSelect()
    })
  }

  groups.push({ ...nodeLink(FOOTER, Settings2, ctx), gapBefore: true })

  return groups
}

/** 十章 id（顺序即导航顺序，也是深链校验用）；页脚的「关于」不算章。 */
export const SETTINGS_CHAPTER_IDS = CHAPTERS.map(chapter => chapter.id) as readonly string[]

/** 页脚常驻那一格。 */
export const SETTINGS_FOOTER_ID = 'footer:about'
