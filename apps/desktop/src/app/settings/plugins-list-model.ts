/**
 * 设置 → **插件** 那一屏的**清单模型**：一行 hub 数据怎么命名、归哪一组、要哪些能力、
 * 搜索怎么命中、排序怎么排、第一格的缩写怎么切。
 *
 * 这里**只有纯函数与常量**（不碰 React、不碰 DOM、不认识 i18n 的 `t`——名字表按
 * `PluginNameLookup` 这个窄形状传进来）。屏上的渲染在 `./plugins-settings`，
 * 卡片本体在 `./plugin-card`，图标判定在 `./plugins-icons`。
 */

import { PLUGIN_CAPABILITY_CLASS } from '@/app/shell/plugin-bridge'
import { isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import type { PluginCapabilityRow, PluginHubRow } from '@/plobi'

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

/** 六个具名组（顺序即屏上的顺序）。 */
export const PLUGIN_GROUPS = ['builtin', 'integrations', 'providers', 'guests', 'experimental', 'system'] as const
export type PluginGroupId = (typeof PLUGIN_GROUPS)[number]

/**
 * 散件桶与「没写 order 的集」共用的排序位：`order` 缺省一律排在显式 order 之后，
 * 又不能和散件桶打平（打平就要靠集名排序，散件桶没名字）。
 */
const LOOSE_COLLECTION_ORDER = 1000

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

  if (kind === 'guest-surface') {
    // 客席插件是「一家外部软件一张声明书」，五十家一起上来会把内置与集成挤爆，
    // 单开一组，和额度插件那一组对称。
    return 'guests'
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
    guests: [],
    experimental: [],
    system: []
  }

  for (const row of rows) {
    buckets[pluginGroupOf(row)].push(row)
  }

  return buckets
}

/** 屏上的一格：一个插件集，或"没归集"的那堆散件（`id: null`）。 */
export interface PluginCollectionBucket {
  /** 集的 id；散件桶是 `null`。 */
  id: string | null
  /** 集名；散件桶是 `null`（由界面自己出文案）。 */
  name: string | null
  description?: string
  order: number
  rows: PluginHubRow[]
}

/**
 * 把一个组里的插件再按**插件集**切一刀——屏上于是是"组 → 集 → 插件"三层。
 *
 * 没声明 `collection` 的散件不进任何集，单独成桶排在所有集之后：散件是多数，
 * 把它们塞进某个集里就是藏。集内保持组内原顺序；集之间按 `order` 升序、
 * 同 order 按集名排，保证每次开屏顺序一致。
 */
export function collectionBucketsOf(rows: readonly PluginHubRow[]): PluginCollectionBucket[] {
  const buckets = new Map<string, PluginCollectionBucket>()
  const loose: PluginHubRow[] = []

  for (const row of rows) {
    const collection = row.collection

    if (!collection?.id) {
      loose.push(row)

      continue
    }

    const bucket = buckets.get(collection.id)

    if (bucket) {
      bucket.rows.push(row)

      continue
    }

    buckets.set(collection.id, {
      id: collection.id,
      name: collection.name || collection.id,
      description: collection.description,
      order: typeof collection.order === 'number' ? collection.order : LOOSE_COLLECTION_ORDER,
      rows: [row]
    })
  }

  const ordered = [...buckets.values()].sort(
    (left, right) =>
      left.order - right.order || (left.name ?? '').localeCompare(right.name ?? '')
  )

  if (loose.length > 0) {
    ordered.push({ id: null, name: null, order: LOOSE_COLLECTION_ORDER, rows: loose })
  }

  return ordered
}

/** 这组里有没有人声明插件集——没人声明就别渲染集头那一层。 */
export function hasCollections(rows: readonly PluginHubRow[]): boolean {
  return rows.some((row) => Boolean(row.collection?.id))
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
/**
 * 清单里写的展示名可以是 i18n 键（`pluginNames.` 前缀）。插件卡与**插件集块**共用这一条
 * 解析规则：键解得开就用译文，解不开（or 没写）退回 `fallback`。
 */
export function localizedLabel(
  raw: string | null | undefined,
  names: PluginNameLookup | undefined,
  fallback: string
): string {
  const shown = (raw ?? '').trim()

  if (shown.startsWith(PLUGIN_NAME_KEY_PREFIX)) {
    const translated = (names?.[shown.slice(PLUGIN_NAME_KEY_PREFIX.length)] ?? '').trim()

    return translated.length > 0 ? translated : fallback
  }

  return shown.length > 0 ? shown : fallback
}

export function displayNameOf(row: PluginHubRow, names?: PluginNameLookup): string {
  return localizedLabel(row.display_name, names, row.name)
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
export function filterPlugins(rows: readonly PluginHubRow[], query: string, names?: PluginNameLookup): PluginHubRow[] {
  const needle = query.trim().toLowerCase()

  if (needle === '') {
    return [...rows]
  }

  return rows.filter(row =>
    [displayNameOf(row, names), row.name, row.description ?? ''].some(field => field.toLowerCase().includes(needle))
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
    return copy.sort((a, b) => STATUS_RANK[pluginStatusOf(a)] - STATUS_RANK[pluginStatusOf(b)] || byName(a, b))
  }

  return copy.sort(byName)
}

/** 这一行是不是由 Magpie 管理的软件适配插件（应在 Magpie 详情页内管理，不在外层平铺）。 */
export function isMagpieManagedAdapter(row: PluginHubRow): boolean {
  if (row.managed_by === 'magpie') {
    return true
  }

  return row.name !== 'magpie' && row.collection?.id === 'provider-subscriptions'
}

/** 先筛、再分组、组内排序（搜索词空、排序默认时结果与 hub 顺序无关，按名字走）；Magpie 托管的软件适配器不平铺在外层。 */
export function arrangePlugins(
  rows: readonly PluginHubRow[],
  query: string,
  sort: PluginSort,
  locale: string,
  names?: PluginNameLookup
): Record<PluginGroupId, PluginHubRow[]> {
  const topLevel = rows.filter(row => !isMagpieManagedAdapter(row))
  const buckets = groupPlugins(filterPlugins(topLevel, query, names))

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

/** 这一行是「必需（装上即同意）」还是「可选（要点头）」。 */
export type CapabilityKind = 'required' | 'optional'

/** 能力接口那一路给出的 `{name, kind}` 名单（展示用；授权判定只认 hub 那一行）。 */
export function capabilitiesOf(plugin: PluginCapabilityRow): { name: string; kind: CapabilityKind }[] {
  return [
    ...plugin.permissions.map(name => ({ name, kind: 'required' as const })),
    ...plugin.optional_permissions.map(name => ({ name, kind: 'optional' as const }))
  ]
}

/** 一项能力是只读还是写（闭集里没有的名字返回 `undefined`，按"不算写类"处理）。 */
export function capabilityAccessOf(name: string): 'read' | 'write' | undefined {
  return (PLUGIN_CAPABILITY_CLASS as Record<string, 'read' | 'write'>)[name]
}

/** 卡片里「它声明了哪些能力」的名单：hub 的 `permissions` + `optional_permissions`，去重保序。 */
export function declaredCapabilitiesOf(row: PluginHubRow): string[] {
  const declared = [...(row.permissions ?? []), ...(row.optional_permissions ?? [])]

  return declared.filter((name, index) => declared.indexOf(name) === index)
}
