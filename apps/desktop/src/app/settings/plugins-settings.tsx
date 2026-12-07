/**
 * 设置 → **插件**（「已安装」那一格）：装着的插件**有哪些、开没开、要什么能力**。
 *
 * 形状与「模型供应商」那一屏是**同一套卡片语法**（用户 12-04：插件卡片要跟模型供应商那张
 * 一模一样的壳）——每张卡都走 `./config-card` 的 `ConfigCard`：第一格图标（名字缩写
 * `monogram`）、名字、一行简介、右侧一颗**开关**、点开的 `below` 里放这个插件的能力清单
 * 与它自己的设置入口。`ListRow` 只出现在卡片**点开之后那一层**，不再当主行用。
 *
 * 五组、按此顺序渲染（判定只看 hub 那几个字段，不再有 `SECTIONS` 三分）：
 *
 * 1. **内置插件**：`source === 'bundled' && (kind ?? 'standalone') === 'standalone'`；
 * 2. **能力与集成**：`kind === 'platform'`，以及不命中系统件那份白名单的独立插件；
 * 3. **模型供应商**：`kind === 'model-provider'`（默认折叠，标题带数量，并写明与
 *    「模型供应商」设置页共用同一批接入——同一批东西的两扇门）；
 * 4. **实验性**：`experimental === true`（当前 0 个 ⇒ 整组不渲染）；
 * 5. **系统组件**：`kind === 'backend'` 或名字命中 `SYSTEM_PLUGIN_NAMES`（运行时内核、
 *    示例插件、委派守卫、写文件安全提示、临时文件清理这类**界面上没有自己入口**的件）。
 *    默认折叠、排在最后、标题带数量；**只折叠不隐藏**——要关它还是得能关。
 *
 * 两套数据各管一件事，不混：
 * - `GET /api/dashboard/plugins/hub` 给「在不在、开没开、叫什么、干什么的、什么来源」；
 * - `GET /api/plugin-capabilities` 给「要哪些能力、哪些已放行」——点开一行才展开。
 *
 * **开关拨的是插件本体**（`plugins.enabled`／`plugins.disabled` 两套集合），不是能力：
 * 关掉之后它声明的设置段与底栏项一并从界面上消失（那些是插件供的 slot）。
 * 能力那一层的开关仍只在展开后的那几行里，节奏不变：必需装上即同意、可选默认关、
 * 撤销立刻收回。
 */

import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { PLUGIN_CAPABILITY_CLASS } from '@/app/shell/plugin-bridge'
import { usePluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { grantFingerprintState, grantKeyOf, isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { pluginIdOf, settingsSectionsFor } from '@/app/shell/slot-registry'
import { useSlotRegistry } from '@/app/shell/slot-registry-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import {
  Activity,
  Bookmark,
  Box,
  Calendar,
  Clock,
  Cpu,
  FolderOpen,
  Globe,
  Heart,
  type IconComponent,
  ImageIcon,
  KeyRound,
  Library,
  ListCheck,
  Music,
  NotebookTabs,
  Package,
  Plug,
  Puzzle,
  Search,
  Server,
  ShieldLock,
  Terminal,
  Trash2,
  Users,
  Video
} from '@/lib/icons'
import {
  getPlobiPluginCapabilities,
  getPlobiPluginHub,
  grantPlobiPluginCapability,
  installPlobiPlugin,
  type PluginCapabilityRow,
  type PluginHubRow,
  rescanPlobiPlugins,
  setPlobiPluginEnabled
} from '@/plobi'

import { ConfigCard } from './config-card'
import {
  EmptyState,
  ListRow,
  LoadingState,
  SettingsContent,
  SettingsGroup,
  SettingsPageHeader
} from './primitives'
import type { SettingsView } from './types'

/** 每项能力**一枚图标**（既有那套码字形，不新造）。 */
const CAPABILITY_ICONS: Record<string, string> = {
  'fs.read': 'file',
  'fs.write': 'edit',
  'net.fetch': 'globe',
  'config.read': 'settings-gear',
  'config.write': 'settings-gear',
  'model.invoke': 'sparkle',
  'tools.register': 'terminal',
  'ui.render': 'screen-full'
}

/**
 * 系统件白名单：界面上没有自己入口、只是运行时自身一截的那几个
 * （运行时内核、示例插件、委派守卫、写文件安全提示、临时文件清理、网关停机令牌）。
 * 判据只认名字——`kind` 靠不住：`drain` 标的是 `backend`，`plobi-core` 却标 `standalone`，
 * 而另外那二十几个 `backend` 是有真实功能的后端插件，不能跟着一起折叠。
 * hub 的 `name` 是稳定键，`display_name` 会跟着文案改。**只收进折叠组，不隐藏。**
 */
export const SYSTEM_PLUGIN_NAMES: readonly string[] = [
  'drain',
  'plobi-core',
  'plobi-hello',
  'plobi-delegation-guard',
  'security-guidance',
  'disk-cleanup'
]

/** 这一行是不是系统件：名字命中上面那份白名单。 */
export function isSystemPluginRow(row: PluginHubRow): boolean {
  return SYSTEM_PLUGIN_NAMES.includes(row.name)
}

/** 五个具名组（顺序即屏上的顺序）。 */
export const PLUGIN_GROUPS = ['builtin', 'integrations', 'providers', 'experimental', 'system'] as const
export type PluginGroupId = (typeof PLUGIN_GROUPS)[number]

/**
 * 这一行归哪一组——**只看 hub 的字段**，五组判据互斥：
 *
 * 实验性优先（判定见 `isExperimentalPluginRow`：**来源**不是官方预置的一律算实验性，
 * manifest 自己写 `experimental: false` 也翻不了案）；然后是 `kind` 那几条；
 * 系统件比「随包即内置」优先——`plobi-core` 这类随包件正是要收进折叠组的那批；
 * 再往后 `bundled` 且（缺省即 `standalone`）独立插件算内置；剩下那些官方来源但没归上
 * 前几类的，跟「能力与集成」放一起，不至于从屏上漏掉。
 */
export function pluginGroupOf(row: PluginHubRow): PluginGroupId {
  if (isExperimentalPluginRow(row)) {
    return 'experimental'
  }

  const kind = row.kind ?? 'standalone'

  if (kind === 'model-provider') {
    return 'providers'
  }

  if (isSystemPluginRow(row)) {
    return 'system'
  }

  if (kind === 'backend' || kind === 'platform') {
    // 后端插件与平台接入都是有真实功能的东西，一起归「能力与集成」。
    return 'integrations'
  }

  if (row.source === 'bundled') {
    return 'builtin'
  }

  return 'integrations'
}

/** 五组各自的名单（组内保持 hub 给的顺序）。 */
export function groupPlugins(rows: readonly PluginHubRow[]): Record<PluginGroupId, PluginHubRow[]> {
  const buckets: Record<PluginGroupId, PluginHubRow[]> = {
    builtin: [],
    integrations: [],
    providers: [],
    experimental: [],
    system: []
  }

  for (const row of rows) {
    buckets[pluginGroupOf(row)].push(row)
  }

  return buckets
}

/** 清单 `display_name` 里写的是 i18n 键时用的前缀（值形如 `pluginNames.plobi-agenda`）。 */
export const PLUGIN_NAME_KEY_PREFIX = 'pluginNames.'

/** 名字表的形状（＝ `t.pluginNames`）；给纯函数用，不把整个 `t` 传进去。 */
export type PluginNameLookup = Record<string, string> | undefined

/**
 * 屏上给人看的名字。
 *
 * 清单里写的是 i18n 键（`pluginNames.plobi-agenda`）而不是某一种语言的名字：
 * 键在的话按当前语言从字典取，取不到（老清单/第三方插件只有中文名，或字典缺这一条）
 * 就退回技术标识 `name`——**绝不把 `pluginNames.xxx` 这种键直接写上屏**。
 */
export function displayNameOf(row: PluginHubRow, names?: PluginNameLookup): string {
  const shown = (row.display_name ?? '').trim()

  if (shown.startsWith(PLUGIN_NAME_KEY_PREFIX)) {
    const translated = (names?.[shown.slice(PLUGIN_NAME_KEY_PREFIX.length)] ?? '').trim()

    return translated.length > 0 ? translated : row.name
  }

  return shown.length > 0 ? shown : row.name
}

/** 四种状态：开着、被用户关掉（在 `disabled` 集合）、从来没启用过、以及后端报加载失败。 */
export type PluginStatus = 'enabled' | 'disabled' | 'never' | 'failed'

export function pluginStatusOf(row: PluginHubRow): PluginStatus {
  switch ((row.runtime_status ?? '').toLowerCase()) {
    case 'enabled':
      return 'enabled'

    case 'disabled':
      return 'disabled'

    case 'failed':

    case 'error':

    case 'load-failed':
      return 'failed'

    default:
      return 'never'
  }
}

/** 搜索：名字（给人看的）、技术标识、简介三个字段，不区分大小写，空串即全部。 */
export function filterPlugins(
  rows: readonly PluginHubRow[],
  query: string,
  names?: PluginNameLookup
): PluginHubRow[] {
  const needle = query.trim().toLowerCase()

  if (needle === '') {
    return [...rows]
  }

  return rows.filter(row =>
    [displayNameOf(row, names), row.name, row.description ?? ''].some(field =>
      field.toLowerCase().includes(needle)
    )
  )
}

/** 两种排序：按名字（本地化次序）、按状态（已启用在前）。 */
export type PluginSort = 'name' | 'status'

const STATUS_RANK: Record<PluginStatus, number> = { enabled: 0, failed: 1, disabled: 2, never: 3 }

export function sortPlugins(
  rows: readonly PluginHubRow[],
  sort: PluginSort,
  locale: string,
  names?: PluginNameLookup
): PluginHubRow[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })

  const byName = (a: PluginHubRow, b: PluginHubRow) =>
    collator.compare(displayNameOf(a, names), displayNameOf(b, names)) || collator.compare(a.name, b.name)

  const copy = [...rows]

  if (sort === 'status') {
    return copy.sort(
      (a, b) => STATUS_RANK[pluginStatusOf(a)] - STATUS_RANK[pluginStatusOf(b)] || byName(a, b)
    )
  }

  return copy.sort(byName)
}

/** 先筛、再分组、组内排序（搜索词空、排序默认时结果与 hub 顺序无关，按名字走）。 */
export function arrangePlugins(
  rows: readonly PluginHubRow[],
  query: string,
  sort: PluginSort,
  locale: string,
  names?: PluginNameLookup
): Record<PluginGroupId, PluginHubRow[]> {
  const buckets = groupPlugins(filterPlugins(rows, query, names))

  for (const id of PLUGIN_GROUPS) {
    buckets[id] = sortPlugins(buckets[id], sort, locale, names)
  }

  return buckets
}

/** 卡片第一格的退路：名字首段 + 第二段的首字母（`plobi-agenda` ⇒ `PA`，`deepseek` ⇒ `D`）。 */
export function monogramOf(name: string): string {
  const words = name
    .split(/[\s._/-]+/)
    .map(word => word.trim())
    .filter(word => word.length > 0)

  if (words.length === 0) {
    return name.slice(0, 1).toUpperCase()
  }

  if (words.length === 1) {
    return words[0].slice(0, 1).toUpperCase()
  }

  return (words[0].slice(0, 1) + words[1].slice(0, 1)).toUpperCase()
}

/**
 * 功能域 → 图标（**清单没给 `icon`** 时才走这里）。顺序就是判据的优先级：
 * 「日程」排在「文件」前面，「搜索」排在「浏览」前面——不然「搜网页」的插件会被浏览器那枚
 * 抢走，「日记」「笔记」也会被更宽泛的词吃掉。用的都是 `@/lib/icons` 里既有那一套。
 */
const PLUGIN_DOMAIN_ICONS: readonly { icon: IconComponent; keywords: readonly string[] }[] = [
  { icon: Calendar, keywords: ['agenda', 'calendar', 'schedule', '日程', '日历', '会议', '待办'] },
  { icon: FolderOpen, keywords: ['file', 'folder', '文件', '文件夹', '工作区', '目录'] },
  { icon: Terminal, keywords: ['terminal', 'shell', 'command', '终端', '命令'] },
  { icon: Search, keywords: ['search', 'query', '搜索', '检索', '查询'] },
  { icon: Globe, keywords: ['browser', 'web', 'crawl', '浏览器', '浏览', '网页', '抓取'] },
  { icon: NotebookTabs, keywords: ['note', '笔记', '便签', '随记'] },
  { icon: Library, keywords: ['knowledge', '知识库', '资料库', '文献'] },
  { icon: Heart, keywords: ['diary', 'journal', '日记', '心情'] },
  { icon: ListCheck, keywords: ['mind', 'review', 'approve', '待批', '审阅', '审批', '核对'] },
  { icon: Bookmark, keywords: ['dossier', 'archive', '档案', '资料卡', '收藏'] },
  { icon: KeyRound, keywords: ['login', 'auth', 'account', '登录', '账号', '密码', '凭据'] },
  { icon: ShieldLock, keywords: ['token', 'guard', 'security', 'safety', '令牌', '安全', '守卫', '停机'] },
  { icon: Activity, keywords: ['langfuse', 'observability', 'telemetry', 'trace', '观测', '遥测', '指标'] },
  { icon: Trash2, keywords: ['cleanup', 'clean', 'purge', '清理', '清空', '回收'] },
  { icon: Users, keywords: ['delegat', 'offload', 'team', '派活', '委派', '协作', '外包'] },
  { icon: Clock, keywords: ['cron', 'timer', 'pending', '定时', '调度', '计时', '待机'] },
  { icon: ImageIcon, keywords: ['image', 'picture', 'photo', 'draw', '图片', '出图', '绘图', '画图'] },
  { icon: Video, keywords: ['video', 'clip', '视频', '片段'] },
  { icon: Music, keywords: ['music', 'audio', 'spotify', '音乐', '音频'] },
  { icon: Package, keywords: ['hello', 'example', 'sample', '示例', '样例', '演示'] },
  { icon: Server, keywords: ['core', 'runtime', 'self_hosted', 'self-hosted', 'gateway', '运行时', '核心', '自建', '网关'] },
  { icon: Cpu, keywords: ['model', 'provider', '模型', '供应商', '推理'] }
]

/** 名字就是身份的那几个系统件，给它一枚说得通的图标（比按功能域猜准）。 */
const SYSTEM_PLUGIN_ICONS: Record<string, IconComponent> = {
  'disk-cleanup': Trash2,
  'plobi-core': Server,
  'plobi-delegation-guard': Users,
  'plobi-hello': Package,
  'security-guidance': ShieldLock
}

/** 兜底那一套（清单没图标、功能域也判不出来时轮着用，免得一排全是同一个方块）。 */
export const GENERIC_PLUGIN_ICONS: readonly IconComponent[] = [Puzzle, Plug, Box]

/**
 * 这一行的图标：清单 `icon` 有值就走清单（`{@link assignPluginIcons} 不覆盖它）；
 * 否则按 {@link PLUGIN_DOMAIN_ICONS} 的功能域判，判不出来给 `Puzzle`。
 */
export function pluginIconOf(row: PluginHubRow, names?: PluginNameLookup): IconComponent {
  const pinned = SYSTEM_PLUGIN_ICONS[row.name]

  if (pinned) {
    return pinned
  }

  if ((row.kind ?? 'standalone') === 'model-provider') {
    return Cpu
  }

  const haystack = `${row.name} ${displayNameOf(row, names)} ${row.description ?? ''}`.toLowerCase()

  for (const domain of PLUGIN_DOMAIN_ICONS) {
    if (domain.keywords.some(keyword => haystack.includes(keyword))) {
      return domain.icon
    }
  }

  return Puzzle
}

/**
 * 给**清单没给 `icon`** 的那些行分图标（`key ?? name` → 图标）。两条硬规矩：
 *
 * 1. 同一分组内**连续相同的兜底图标不超过 3 个**，第 4 个换一枚兜底打断它；
 * 2. 清单给了 `icon` 的行不进这张表（它走 `Codicon`），并顺手把连续计数打断——
 *    中间夹着一张自带图标的卡，本来也算断开了。
 */
export function assignPluginIcons(
  rows: readonly PluginHubRow[],
  names?: PluginNameLookup
): Map<string, IconComponent> {
  const icons = new Map<string, IconComponent>()
  let previous: IconComponent | undefined
  let group: PluginGroupId | undefined
  let run = 0

  for (const row of rows) {
    const id = row.key ?? row.name
    const nextGroup = pluginGroupOf(row)

    if (nextGroup !== group) {
      group = nextGroup
      previous = undefined
      run = 0
    }

    if (row.icon) {
      previous = undefined
      run = 0

      continue
    }

    let icon = pluginIconOf(row, names)
    run = icon === previous ? run + 1 : 1

    if (GENERIC_PLUGIN_ICONS.includes(icon) && run > 3) {
      icon = GENERIC_PLUGIN_ICONS.find(candidate => candidate !== previous) ?? Puzzle
      run = 1
    }

    previous = icon
    icons.set(id, icon)
  }

  return icons
}

/** 这一行是「必需（装上即同意）」还是「可选（要点头）」。 */
type CapabilityKind = 'required' | 'optional'

function capabilitiesOf(plugin: PluginCapabilityRow): { name: string; kind: CapabilityKind }[] {
  return [
    ...plugin.permissions.map(name => ({ name, kind: 'required' as const })),
    ...plugin.optional_permissions.map(name => ({ name, kind: 'optional' as const }))
  ]
}

/** 一项能力是只读还是写（闭集里没有的名字返回 `undefined`，按"不算写类"处理）。 */
function capabilityAccessOf(name: string): 'read' | 'write' | undefined {
  return (PLUGIN_CAPABILITY_CLASS as Record<string, 'read' | 'write'>)[name]
}

/** 卡片里「它声明了哪些能力」的名单：hub 的 `permissions` + `optional_permissions`，去重保序。 */
export function declaredCapabilitiesOf(row: PluginHubRow): string[] {
  const declared = [...(row.permissions ?? []), ...(row.optional_permissions ?? [])]

  return declared.filter((name, index) => declared.indexOf(name) === index)
}

/** 卡片里最多摆几条「最近被拒」（再多就只留一句"另有 N 条"，免得一张卡比整页还长）。 */
const DENIAL_ROWS_SHOWN = 3

/**
 * 卡片里「最近被拒」那一块（无记录整块不画）。
 *
 * 数据来自桥那边的内存 ring buffer（`plugin-bridge-log.ts`），只读、不落盘；
 * 这里**不展示**插件界面的任何内容，只有插件名、请求名、拒绝码与时刻。
 */
function PluginDenials({ plugin }: { plugin: string }) {
  const { t } = useI18n()
  const denials = usePluginBridgeDenials(plugin)

  if (denials.length === 0) {
    return null
  }

  const recent = [...denials].slice(-DENIAL_ROWS_SHOWN).reverse()
  const rest = denials.length - recent.length

  return (
    <div className="pt-1">
      <p className="px-2 pt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary) leading-[var(--dl-leading-row-desc)]">
        {t.settings.plugins.denialsTitle}
      </p>
      {recent.map((entry, index) => (
        <ListRow
          description={new Date(entry.at).toLocaleTimeString()}
          icon={<Codicon name="circle-slash" size="0.9rem" />}
          key={`${entry.at}-${entry.code}-${index}`}
          title={t.settings.plugins.denialLine(entry.request, entry.code)}
        />
      ))}
      {rest > 0 ? <ListRow title={t.settings.plugins.denialMore(rest)} /> : null}
    </div>
  )
}

export interface PluginsSettingsProps {
  /** 章内两格：`installed` 是这一页的正文，`market` 只做「按 identifier 装插件」。 */
  mode?: 'installed' | 'market'
  /** 卡片里的「打开它的设置」要换到 `config:<插件自己那一段>`。 */
  onOpenView?: (next: SettingsView) => void
}

export function PluginsSettings({ mode = 'installed', onOpenView }: PluginsSettingsProps) {
  const { locale, t } = useI18n()
  const queryClient = useQueryClient()
  const registry = useSlotRegistry()
  /** 全局开关与授权表（根部那一个 Provider；这里只读它的 `enabled` 与 `setEnabled`）。 */
  const grant = usePluginGrantContext()
  const [rows, setRows] = useState<PluginHubRow[] | null>(null)
  const [capabilities, setCapabilities] = useState<Record<string, PluginCapabilityRow>>({})
  const [error, setError] = useState('')
  /** 正在拨的那一行（防连点；拨完清空）。 */
  const [busy, setBusy] = useState('')
  /** 点开着的那一张卡（展开才显示它的能力清单与设置入口）。 */
  const [expanded, setExpanded] = useState('')
  /** 模型供应商那一组默认折叠（35 张卡摊开会把上面两组挤到看不见）。 */
  const [providersOpen, setProvidersOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [installOpen, setInstallOpen] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [note, setNote] = useState('')
  /** 搜索词：名字、技术标识、简介三个字段都搜，输入即生效。 */
  const [query, setQuery] = useState('')
  /** 排序：默认按名字的本地化次序；「按状态」把已启用的排前面。会话内保持，不落配置。 */
  const [sort, setSort] = useState<PluginSort>('name')
  /** 系统组件那一组默认折叠（它们界面上没有自己的入口，摊开会把要找的插件挤下去）。 */
  const [systemOpen, setSystemOpen] = useState(false)
  /** 出错那**一张卡**上的话（`key ?? name` → 一句人话，带名字与原因）。 */
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  /** 页首那条全局错误也能关掉（只剩读清单/装插件这类没有具体行的事走它）。 */
  const [errorDismissed, setErrorDismissed] = useState(false)

  const load = useCallback(() => {
    // 两路并行：一览决定行，能力只用于展开后那几格；缺一路也照样画出另一路。
    return Promise.all([
      getPlobiPluginHub().catch(() => null),
      getPlobiPluginCapabilities().catch(() => null)
    ]).then(([hub, caps]) => {
      setRows(hub?.plugins ?? [])
      setCapabilities(Object.fromEntries((caps?.plugins ?? []).map(row => [row.key, row])))

      if (!hub) {
        setError('load-failed')
      }
    })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * 失败落到**出错那一张卡**上：文案带插件名（给人看的那个）与失败原因，并说明可以再试。
   * 页首那条只留给「读清单失败」「装插件失败」这类没有具体行的事。
   */
  const failRow = useCallback(
    (row: PluginHubRow, cause: unknown) => {
      const id = row.key ?? row.name
      const reason = cause instanceof Error && cause.message ? cause.message : t.settings.plugins.saveFailed

      setRowErrors(current => ({ ...current, [id]: t.settings.plugins.rowSaveFailed(displayNameOf(row, t.pluginNames), reason) }))
    },
    [t]
  )

  const clearRowError = useCallback((id: string) => {
    setRowErrors(current => {
      if (!(id in current)) {
        return current
      }

      const next = { ...current }
      delete next[id]

      return next
    })
  }, [])

  /** 开关拨动 ⇒ 插件本体启停（这一下就是「用户点了一下」）。 */
  const toggleEnabled = useCallback(
    (row: PluginHubRow, next: boolean) => {
      const name = row.key ?? row.name
      setBusy(name)
      setError('')
      clearRowError(name)
      // 先改屏上（不等网络回来），失败再拉回真值。
      setRows(current =>
        (current ?? []).map(item =>
          (item.key ?? item.name) === name
            ? { ...item, runtime_status: next ? 'enabled' : 'disabled' }
            : item
        )
      )

      // 启停会改变「插件供的设置段／底栏项」：这两样不在这一页的数据里，而在
      // 全应用那一册 slot（`GET /api/slots`，`staleTime` 5 分钟）⇒ 必须显式作废，
      // 否则关掉插件后设置导航里它那段还在，得等过期或重开才消失。
      //
      // `plobi-plugins-hub` 也一起作废：那一册注册表的「关掉的插件」是从 hub 的
      // `runtime_status` 算的（`slot-registry-context.tsx`），不作废 ⇒ 关了插件，
      // 它那枚工作区页签与命令面板里的那条还挂着，要等 5 分钟过期。
      const resync = () => {
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      }

      setPlobiPluginEnabled(name, next)
        .then(() => {
          setBusy('')
          resync()
        })
        .catch((cause: unknown) => {
          setBusy('')
          // 挂到**这一张卡**上：说清是哪个插件、为什么、还能不能重试。
          failRow(row, cause)
          resync()
        })
    },
    [clearRowError, failRow, load, queryClient]
  )

  /** 能力开关（展开后那一层，节奏与之前一致）。 */
  const toggleCapability = useCallback(
    (plugin: string, capability: string, granted: boolean) => {
      setCapabilities(current => {
        const row = current[plugin]

        return row ? { ...current, [plugin]: { ...row, granted: { ...row.granted, [capability]: granted } } } : current
      })

      grantPlobiPluginCapability(plugin, capability, granted).catch((cause: unknown) => {
        const row = (rows ?? []).find(item => (item.key ?? item.name) === plugin)

        if (row) {
          failRow(row, cause)
        } else {
          setError('save-failed')
        }

        void load()
      })
    },
    [failRow, load, rows]
  )

  const refresh = useCallback(() => {
    setNote('')
    void rescanPlobiPlugins()
      .catch(() => null)
      .then(() => {
        // 重扫多半是因为刚装了插件：新插件声明的设置段（以及它的工作区页签）得立刻进得来。
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      })
  }, [load, queryClient])

  const install = useCallback(() => {
    const value = identifier.trim()

    if (!value) {
      return
    }

    setBusy('install')
    setError('')
    installPlobiPlugin(value)
      .then(() => {
        setBusy('')
        setIdentifier('')
        setInstallOpen(false)
        setNote(t.settings.plugins.installDone)
        void load()
      })
      .catch(() => {
        setBusy('')
        setError('install-failed')
      })
  }, [identifier, load, t])

  /** 「让 Agent 创建」：把一句可改的提示词放进剪贴板，剩下的在对话里说。 */
  const copyPrompt = useCallback(() => {
    const prompt = t.settings.plugins.createPrompt
    void navigator.clipboard
      ?.writeText(prompt)
      .then(() => setNote(t.settings.plugins.copied))
      .catch(() => setNote(''))
  }, [t])

  /**
   * 插件自己那段设置（`plugin.yaml` 的 `slots:` 里 `position: settings`）现在**不再占**导航
   * 章里的一格——入口就挂在它自己那张卡里。这里按 `providedBy` 折成同一个 id
   * （`pluginIdOf` 是通用折法：目录名、`plobi-` 前缀、分类层级都归到同一个名字）。
   */
  const ownSections = useMemo(() => {
    const byPlugin = new Map<string, { id: string; label: string }>()

    for (const section of settingsSectionsFor(registry)) {
      if (!section.providedBy) {
        continue
      }

      const id = pluginIdOf(section.providedBy)

      if (id && !byPlugin.has(id)) {
        byPlugin.set(id, { id: section.id, label: section.label })
      }
    }

    return byPlugin
  }, [registry])

  /** 先筛、再分组、组内排序（默认按名字的本地化次序）。 */
  const grouped = useMemo(
    () => arrangePlugins(rows ?? [], query, sort, locale, t.pluginNames),
    [locale, query, rows, sort, t.pluginNames]
  )

  /** 搜索后还剩几张卡（空态与「命中几项」都看这一个数）。 */
  const shownCount = useMemo(
    () => PLUGIN_GROUPS.reduce((sum, id) => sum + grouped[id].length, 0),
    [grouped]
  )

  /**
   * 卡片第一格的图标：清单给了 `icon` 走清单（`Codicon`），没给才按功能域分一枚——
   * 顺序取屏上的顺序（内置→集成→供应商→实验性→系统组件）。
   */
  const glyphs = useMemo(
    () => assignPluginIcons(PLUGIN_GROUPS.flatMap(id => grouped[id]), t.pluginNames),
    [grouped, t.pluginNames]
  )

  const errorText =
    error === 'install-failed'
      ? t.settings.plugins.installFailed
      : error === 'save-failed'
        ? t.settings.plugins.saveFailed
        : error === 'approve-unavailable'
          ? t.settings.plugins.approveUnavailable
          : error
            ? t.settings.plugins.failed
            : ''

  if (rows === null) {
    return (
      <SettingsContent>
        <LoadingState label={t.settings.plugins.loading} />
      </SettingsContent>
    )
  }

  /** 市场那一格：只做一件既有的事——按 identifier（git 地址或本地包路径）装。 */
  if (mode === 'market') {
    return (
      <SettingsContent>
        {/* 12-07：屏名与那句说明搬到统一抬头，卡上只剩能操作的那一行。 */}
        <SettingsPageHeader
          description={t.settings.plugins.marketNote}
          title={t.settings.plugins.marketTitle}
        />
        <SettingsGroup>
          <div className="flex flex-col gap-2 py-3">
            <div className="flex items-center gap-1.5">
              <Input
                onChange={event => setIdentifier(event.target.value)}
                placeholder={t.settings.plugins.installPlaceholder}
                value={identifier}
              />
              <Button
                disabled={busy === 'install' || identifier.trim() === ''}
                onClick={install}
                size="sm"
                type="button"
                variant="secondary"
              >
                {t.settings.plugins.install}
              </Button>
            </div>
            <Button
              className="justify-start"
              onClick={copyPrompt}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name="sparkle" size="0.85rem" />
              {t.settings.plugins.addFromAgent}
            </Button>
            <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
              {t.settings.plugins.addFromAgentNote}
            </p>
            {note ? <p className="text-[length:var(--conversation-caption-font-size)]">{note}</p> : null}
            {errorText ? (
              <p className="text-[length:var(--conversation-caption-font-size)] text-destructive">{errorText}</p>
            ) : null}
          </div>
        </SettingsGroup>
      </SettingsContent>
    )
  }

  const actions = (
    <div className="flex items-center gap-1.5">
      <Button onClick={refresh} size="sm" type="button" variant="ghost">
        <Codicon name="refresh" size="0.85rem" />
        {t.settings.plugins.refresh}
      </Button>
      <Button
        aria-expanded={addOpen}
        onClick={() => setAddOpen(open => !open)}
        size="sm"
        type="button"
        variant="outline"
      >
        <Codicon name="add" size="0.85rem" />
        {t.settings.plugins.addPlugin}
      </Button>
    </div>
  )

  /** 添加插件那一层：两颗按钮，不是插件行（所以不占 `ListRow`）。 */
  const addPanel = addOpen ? (
    <div className="flex flex-col gap-2 py-3">
      <div>
        <Button
          aria-expanded={installOpen}
          onClick={() => {
            setInstallOpen(open => !open)
            setNote('')
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <Codicon name="cloud-download" size="0.85rem" />
          {t.settings.plugins.addFromThirdParty}
        </Button>
        <p className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
          {t.settings.plugins.addFromThirdPartyNote}
        </p>
        {installOpen ? (
          <div className="mt-2 flex items-center gap-1.5">
            <Input
              onChange={event => setIdentifier(event.target.value)}
              placeholder={t.settings.plugins.installPlaceholder}
              value={identifier}
            />
            <Button
              disabled={busy === 'install' || identifier.trim() === ''}
              onClick={install}
              size="sm"
              type="button"
              variant="secondary"
            >
              {t.settings.plugins.install}
            </Button>
          </div>
        ) : null}
      </div>
      <div>
        <Button onClick={copyPrompt} size="sm" type="button" variant="outline">
          <Codicon name="sparkle" size="0.85rem" />
          {t.settings.plugins.addFromAgent}
        </Button>
        <p className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
          {t.settings.plugins.addFromAgentNote}
        </p>
      </div>
      {note ? (
        <p className="text-[length:var(--conversation-caption-font-size)]">{note}</p>
      ) : null}
    </div>
  ) : null

  const total = (rows ?? []).length

  /** 一张插件卡：壳归 `ConfigCard`，开关拨插件本体，点开那层放能力清单与它自己的设置入口。 */
  const cardFor = (row: PluginHubRow) => {
    const name = row.key ?? row.name
    const open = expanded === name
    const caps = capabilities[name]
    const on = row.runtime_status === 'enabled'
    /**
     * 状态位：**四种状态都写一句人话**，并按种类给不同的底色/描边——不靠文字单打独斗，
     * 也不塞进 hover title（那样等于只有鼠标悬停才看得见）。
     */
    const status = pluginStatusOf(row)

    const statusText =
      status === 'enabled'
        ? t.settings.plugins.statusEnabled
        : status === 'disabled'
          ? t.settings.plugins.statusDisabled
          : status === 'failed'
            ? t.settings.plugins.statusFailed
            : t.settings.plugins.statusNeverEnabled

    const statusChip =
      status === 'enabled'
        ? 'bg-emerald-500/15 text-emerald-700'
        : status === 'failed'
          ? 'bg-destructive/15 text-destructive'
          : status === 'disabled'
            ? 'bg-(--ui-bg-tertiary) text-(--ui-text-secondary)'
            : 'border border-dashed border-(--ui-stroke-secondary) text-(--ui-text-tertiary)'

    /**
     * 这一张卡摆哪些能力：以 **hub 那一行**为准（`permissions` + `optional_permissions`，
     * 后端已滤掉闭集外的名字）——那是授权判定的同一份输入，屏上不能比判定宽。
     * hub 这一行没带（老后端）才回落到能力接口那份，只当展示用。
     */
    const declaredNames = declaredCapabilitiesOf(row)
    const capabilitiesList = caps ? capabilitiesOf(caps) : []
    const shownNames = declaredNames.length > 0 ? declaredNames : capabilitiesList.map(item => item.name)
    const capRows = new Map(capabilitiesList.map(item => [item.name, item]))
    /** 声明里有没有写类：一条都没有要明说"不开"，别让人以为只是没展开。 */
    const declaresWrite = shownNames.some(item => capabilityAccessOf(item) === 'write')
    const own = ownSections.get(pluginIdOf(name))
    // 这个插件贡献的工作区页签（hub 那一行带的；缺就空数组，下面按长度决定画不画）。
    const tabs = row.workspace_tabs ?? []
    /**
     * 按插件批准（`plugins.bridge_grants`）——**第二层**。键取 `grantKeyOf(name)`
     * 那个规范键：卡片身份可能是 `model-providers/x` 这种路径键，授权表里存的是
     * `x`，不归一化就"拨了开关但判定读不到"，还不报错。**写（`setApproved`）与读
     * （`grantFingerprintState`）是同一个函数产出的同一个键**，不许两套。
     * 归一化不出键（整段都是标点）⇒ 不画这颗开关：无从批准，按拒处理。
     *
     * 批准**绑在内容指纹上**（第三件要防的事）：`match` 才算批过；`mismatch`（插件换
     * 过代码）与 `legacy`（老配置里那条裸 `true`）都按**未批准**处理，并在下面明写
     * 一句"需要重新授权"——不许静默继承。`unknown`（hub 没给指纹）时开关置灰：
     * 取不到当前指纹就没法写一条能比对的记录。
     */
    const approveKey = grantKeyOf(name)
    const grantState = approveKey === '' ? 'missing' : grantFingerprintState(grant.approved.get(approveKey), row.fingerprint)
    const approved = grantState === 'match'
    const needsReapproval = grantState === 'mismatch' || grantState === 'legacy'
    // 实验性由**来源**判（`isExperimentalPluginRow`），manifest 自报只能加严。
    const experimental = isExperimentalPluginRow(row)

    return (
      <ConfigCard
        below={
          open ? (
            <div>
              {/* **第二层**：只批这一个插件。实验性插件这颗开关置灰——批了也放不出
                  写类能力（桥那边见到实验性直接拒），置灰比"拨开却照样被拒"诚实。
                  指纹取不到（`unknown`）时也置灰：写不出能比对的记录，拨了等于没拨。
                  总闸关着时**照样可拨**（保留用户的操作意图），但下面明写一行"授权
                  不生效"，不静默禁用让人以为坏了。 */}
              {approveKey ? (
                <ListRow
                  action={
                    <Switch
                      aria-label={`${row.name} · ${t.settings.plugins.approveTitle}`}
                      checked={approved}
                      disabled={experimental || grantState === 'unknown'}
                      onCheckedChange={next => {
                        setError('')
                        clearRowError(name)
                        grant
                          .setApproved(name, next)
                          .then(saved => {
                            // 宿主没给这个插件的内容指纹 ⇒ 什么都没写。得说出来，
                            // 否则用户看到开关弹回去、却不知道是为什么。
                            if (!saved && next) {
                              setRowErrors(current => ({
                                ...current,
                                [name]: t.settings.plugins.rowSaveFailed(
                                  displayNameOf(row, t.pluginNames),
                                  t.settings.plugins.approveUnavailable
                                )
                              }))
                            }
                          })
                          .catch((cause: unknown) => failRow(row, cause))
                      }}
                    />
                  }
                  description={
                    experimental ? t.settings.plugins.approveExperimental : t.settings.plugins.approveHint
                  }
                  icon={<Codicon name="plug" size="0.9rem" />}
                  title={t.settings.plugins.approveTitle}
                />
              ) : null}
              {/* 批准绑在内容指纹上：换了代码 / 老配置里那条裸 `true`，都得重新点一次，
                  不许静默继承。这两行的措辞分开写——"插件改过了"和"升级前批过"是两件事，
                  用户要知道自己面对的是哪一种。 */}
              {needsReapproval ? (
                <ListRow
                  description={
                    grantState === 'mismatch'
                      ? t.settings.plugins.reapproveChangedHint
                      : t.settings.plugins.reapproveLegacyHint
                  }
                  icon={<Codicon name="warning" size="0.9rem" />}
                  title={t.settings.plugins.reapproveTitle}
                />
              ) : null}
              {!grant.enabled ? (
                <ListRow
                  icon={<Codicon name="circle-slash" size="0.9rem" />}
                  title={t.settings.plugins.approveGateOff}
                />
              ) : null}
              {shownNames.length === 0 ? <ListRow title={t.settings.plugins.declaredNone} /> : null}
              {shownNames.map(capabilityName => {
                // `granted` / `ungrantable` 挂在**这个插件的**能力记录上（`caps`），
                // 不在单条 `{name, kind}` 上；列出来只用于决定那颗小开关画不画、能不能拨。
                const capabilityRow = capRows.get(capabilityName)
                const granted = caps?.granted[capabilityName] === true
                const blocked = caps?.ungrantable.includes(capabilityName) === true
                const access = capabilityAccessOf(capabilityName)

                const accessLabel =
                  access === 'write'
                    ? t.settings.plugins.accessWrite
                    : access === 'read'
                      ? t.settings.plugins.accessRead
                      : ''

                return (
                  <ListRow
                    action={
                      capabilityRow ? (
                        <Switch
                          checked={granted}
                          disabled={blocked || !on}
                          onCheckedChange={next => toggleCapability(name, capabilityName, next)}
                        />
                      ) : undefined
                    }
                    description={[
                      accessLabel,
                      blocked
                        ? t.settings.plugins.unbounded
                        : capabilityRow
                          ? t.settings.plugins.capabilityDescriptions[capabilityName]
                          : ''
                    ]
                      .filter(part => Boolean(part))
                      .join(' · ')}
                    icon={<Codicon name={CAPABILITY_ICONS[capabilityName] ?? 'symbol-misc'} size="0.9rem" />}
                    key={capabilityName}
                    title={t.settings.plugins.capabilityNames[capabilityName] ?? capabilityName}
                  />
                )
              })}
              {shownNames.length > 0 && !declaresWrite ? (
                <ListRow
                  description={t.settings.plugins.writeNotDeclaredHint}
                  icon={<Codicon name="circle-slash" size="0.9rem" />}
                  title={t.settings.plugins.writeNotDeclared}
                />
              ) : null}
              {/* 这个插件往**工作区页签**里放的那几格（hub 每行带的 `workspace_tabs`）。
                  一条都没有就整块不画——不摆空标题、不占一行。名字缺 `label` 时回落到
                  `id`；行仍用 `ListRow`，与本卡其余几行同一套语法。 */}
              {tabs.length > 0 ? (
                <div className="pt-1">
                  <p className="px-2 pt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary) leading-[var(--dl-leading-row-desc)]">
                    {t.settings.plugins.workspaceTabs}
                  </p>
                  {tabs.map(tab => (
                    <ListRow
                      icon={<Codicon name={tab.icon ?? 'symbol-misc'} size="0.9rem" />}
                      key={tab.slot_id ?? tab.id ?? tab.label}
                      title={
                        tab.label?.trim() ||
                        displayNameOf(row, t.pluginNames) ||
                        t.settings.plugins.untitledTab
                      }
                    />
                  ))}
                </div>
              ) : null}
              {/* 最近被拒（桥的内存 ring buffer；无记录时这一块根本不画）。 */}
              <PluginDenials plugin={name} />
              {own ? (
                <div className="py-2">
                  <Button
                    onClick={() => onOpenView?.(`config:${own.id}`)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Codicon name="settings-gear" size="0.85rem" />
                    {t.settings.plugins.openSettings}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : undefined
        }
        busy={busy === name}
        checked={on}
        configureLabel={t.settings.plugins.toggleHint}
        description={
          <span className="flex flex-col gap-1">
            <span className="flex items-center gap-1.5">
              <span className="min-w-0">
                {row.description || (row.source ? t.settings.plugins.sourceLabels[row.source] : '')}
              </span>
              {experimental ? (
                <Badge variant="default">{t.settings.plugins.experimentalBadge}</Badge>
              ) : null}
              {row.auth_required ? <Badge variant="muted">{t.settings.plugins.authNeeded}</Badge> : null}
            </span>
            {/* 状态位＋技术标识：状态是四种里的一种（各有底色/描边），技术标识留着给人对日志用
                ——它不再是标题，标题是清单的 `display_name`。 */}
            <span className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[length:var(--conversation-caption-font-size)] ${statusChip}`}
                data-status={status}
                data-testid={`plugin-status-${name}`}
              >
                {statusText}
              </span>
              <span className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                {t.settings.plugins.technicalId(row.name)}
              </span>
            </span>
            {/* 这一张卡自己的失败原因：写在卡上，不在页首，也不只在 hover title 里。 */}
            {rowErrors[name] ? (
              <span className="text-destructive" data-testid={`plugin-error-${name}`}>
                {rowErrors[name]}
              </span>
            ) : null}
          </span>
        }
        error={Boolean(rowErrors[name])}
        errorTitle={rowErrors[name]}
        expanded={open}
        glyph={
          row.icon ? (
            <Codicon name={row.icon} size="0.9rem" />
          ) : (
            (() => {
              const Icon = glyphs.get(name)

              return Icon ? <Icon aria-hidden size={16} stroke={1.75} /> : undefined
            })()
          )
        }
        hint={[row.version ? `v${row.version}` : '', t.settings.plugins.technicalId(row.name)]
          .filter(part => part.length > 0)
          .join(' · ')}
        key={name}
        mode="toggle"
        monogram={monogramOf(row.name)}
        name={displayNameOf(row, t.pluginNames)}
        onActivate={() => setExpanded(current => (current === name ? '' : name))}
        onToggle={next => toggleEnabled(row, next)}
        testId={`plugin-card-${name}`}
        toggleLabel={`${displayNameOf(row, t.pluginNames)} · ${t.settings.plugins.toggleHint}`}
      />
    )
  }

  const groupTitle = (label: string, count: number) => `${label}${t.settings.plugins.groupCount(count)}`

  return (
    <SettingsContent>
      {/* 12-07：屏名、那句说明与右侧那排按钮（安装／导入／刷新）同住一条抬头，
          卡里只留清单本体；原来「组名 + 说明」写在卡上方，和别的屏长得不一样。 */}
      <SettingsPageHeader
        action={actions}
        description={t.settings.plugins.description}
        title={t.settings.plugins.title}
      />
      <SettingsGroup>
        {total === 0 ? (
          <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
        ) : null}
        {addPanel}
        {/* 页首这条只留给「没有具体某一行」的失败（读清单、装插件…）；能关掉，
            免得它一直挂在那儿挡着下面。有具体行的失败已经写到那张卡上了。 */}
        {errorText && !errorDismissed ? (
          <div className="flex items-center gap-2 py-2">
            <p className="min-w-0 flex-1 text-[length:var(--conversation-caption-font-size)] text-destructive">
              {errorText}
            </p>
            <Button
              aria-label={t.settings.plugins.dismissNotice}
              onClick={() => setErrorDismissed(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name="close" size="0.85rem" />
            </Button>
          </div>
        ) : null}
      </SettingsGroup>

      {/* **第一层·总闸**（`plugins.bridge_enabled`，默认关）：关着一律拒，只读也不放，
          且**优先于**任何单插件批准——某个插件批过也白搭。打开之后还要在各张插件卡里
          单独批准（`plugins.bridge_grants`），两层的读写都在根部那个 Provider 里。 */}
      <SettingsGroup description={t.settings.plugins.bridgeNote} title={t.settings.plugins.bridgeTitle}>
        <ConfigCard
          checked={grant.enabled}
          configureLabel={t.settings.plugins.bridgeHint}
          description={grant.enabled ? t.settings.plugins.bridgeNote : t.settings.plugins.bridgeOffNote}
          glyph={<Codicon name="shield" size="0.9rem" />}
          mode="toggle"
          monogram="HC"
          name={t.settings.plugins.bridgeHint}
          onToggle={next => {
            setError('')
            grant.setEnabled(next).catch(() => setError('save-failed'))
          }}
          testId="plugin-bridge-switch"
          toggleLabel={t.settings.plugins.bridgeHint}
        />
      </SettingsGroup>

      {/* **找已有插件**那一行：搜索框＋排序。故意和「装新插件」里那两格地址/路径框分开——
          这里没有边框胶囊、没有粘贴提示，还带一颗放大镜，免得被当成填地址的地方。 */}
      <div
        className="flex flex-wrap items-center gap-2 py-1"
        data-testid="plugin-filter-bar"
      >
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
            size={14}
            stroke={1.75}
          />
          <Input
            aria-label={t.settings.plugins.searchPlaceholder}
            className="pl-7"
            onChange={event => setQuery(event.target.value)}
            placeholder={t.settings.plugins.searchPlaceholder}
            value={query}
          />
        </div>
        <div aria-label={t.settings.plugins.sortLabel} className="flex items-center gap-1" role="group">
          <Button
            aria-pressed={sort === 'name'}
            onClick={() => setSort('name')}
            size="sm"
            type="button"
            variant={sort === 'name' ? 'secondary' : 'ghost'}
          >
            {t.settings.plugins.sortByName}
          </Button>
          <Button
            aria-pressed={sort === 'status'}
            onClick={() => setSort('status')}
            size="sm"
            type="button"
            variant={sort === 'status' ? 'secondary' : 'ghost'}
          >
            {t.settings.plugins.sortByStatus}
          </Button>
        </div>
      </div>

      {/* 搜了但没有一张卡命中：说清楚是"搜不到"，并给一颗能一键回到全部的按钮。 */}
      {total > 0 && shownCount === 0 ? (
        <div className="py-3">
          <EmptyState
            description={t.settings.plugins.searchEmpty}
            title={t.settings.plugins.searchEmptyTitle}
          />
          <div className="flex justify-center pt-2">
            <Button onClick={() => setQuery('')} size="sm" type="button" variant="outline">
              <Codicon name="close" size="0.85rem" />
              {t.settings.plugins.searchClear}
            </Button>
          </div>
        </div>
      ) : null}

      {grouped.builtin.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.installedSectionNote}
          title={groupTitle(t.settings.plugins.installedSection, grouped.builtin.length)}
        >
          {grouped.builtin.map(cardFor)}
        </SettingsGroup>
      ) : null}

      {grouped.integrations.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.integrationsSectionNote}
          title={groupTitle(t.settings.plugins.integrationsSection, grouped.integrations.length)}
        >
          {grouped.integrations.map(cardFor)}
        </SettingsGroup>
      ) : null}

      {grouped.providers.length > 0 ? (
        <SettingsGroup
          action={
            <Button
              aria-expanded={providersOpen}
              onClick={() => setProvidersOpen(open => !open)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name={providersOpen ? 'chevron-up' : 'chevron-down'} size="0.85rem" />
              {providersOpen ? t.settings.plugins.collapseGroup : t.settings.plugins.expandGroup}
            </Button>
          }
          description={t.settings.plugins.providersSectionNote}
          title={groupTitle(t.settings.plugins.providersSection, grouped.providers.length)}
        >
          {providersOpen ? (
            grouped.providers.map(cardFor)
          ) : (
            <div className="py-[var(--dl-row-pad-y)]">
              <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                {t.settings.plugins.providersCollapsed}
              </p>
            </div>
          )}
        </SettingsGroup>
      ) : null}

      {grouped.experimental.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.experimentalSectionNote}
          title={groupTitle(t.settings.plugins.experimentalSection, grouped.experimental.length)}
        >
          {grouped.experimental.map(cardFor)}
        </SettingsGroup>
      ) : null}

      {/* **系统组件**：运行时自己的那几截（网关、内核、示例插件、委派守卫、安全提示、
          临时文件清理）——只收进折叠组，**不隐藏**，点开照样能拨开关。 */}
      {grouped.system.length > 0 ? (
        <SettingsGroup
          action={
            <Button
              aria-expanded={systemOpen}
              onClick={() => setSystemOpen(open => !open)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name={systemOpen ? 'chevron-up' : 'chevron-down'} size="0.85rem" />
              {systemOpen ? t.settings.plugins.collapseGroup : t.settings.plugins.expandGroup}
            </Button>
          }
          description={t.settings.plugins.systemSectionNote}
          title={groupTitle(t.settings.plugins.systemSection, grouped.system.length)}
        >
          {systemOpen ? (
            grouped.system.map(cardFor)
          ) : (
            <div className="py-[var(--dl-row-pad-y)]">
              <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                {t.settings.plugins.systemCollapsed}
              </p>
            </div>
          )}
        </SettingsGroup>
      ) : null}
    </SettingsContent>
  )
}
