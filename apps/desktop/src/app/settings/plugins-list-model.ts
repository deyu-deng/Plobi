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
 * 这一行是不是系统件——**完全由插件 manifest 声明驱动**，零名字白名单：
 * `origin === 'system'` 或 `category === 'core'`。
 */
export function isSystemPluginRow(row: PluginHubRow): boolean {
  return row.origin === 'system' || row.category === 'core'
}

/** 八个具名组（顺序即屏上的顺序）。 */
export const PLUGIN_GROUPS = [
  'workspace',
  'comms',
  'sources',
  'media',
  'guests',
  'providers',
  'experimental',
  'system'
] as const
export type PluginGroupId = (typeof PLUGIN_GROUPS)[number]

/**
 * 散件桶与「没写 order 的集」共用的排序位：`order` 缺省一律排在显式 order 之后，
 * 又不能和散件桶打平（打平就要靠集名排序，散件桶没名字）。
 */
const LOOSE_COLLECTION_ORDER = 1000

/**
 * 这一行归哪一组——**完全由三轴正交枚举 (`origin` / `category` / `runtime`) 驱动**，
 * 零名字白名单、不搞特殊插件（`kind` 仅作老数据兜底）。
 */
export function pluginGroupOf(row: PluginHubRow): PluginGroupId {
  if (isExperimentalPluginRow(row)) {
    return 'experimental'
  }

  const kind = row.kind ?? 'standalone'

  if (row.category === 'models' || row.runtime === 'provider' || kind === 'model-provider') {
    return 'providers'
  }

  if (row.runtime === 'acp-guest' || kind === 'guest-surface') {
    // 客席插件是「一家外部软件一张声明书」，单开一组，和模型供应商对称。
    return 'guests'
  }

  if (isSystemPluginRow(row)) {
    return 'system'
  }

  if (row.category === 'comms') {
    return 'comms'
  }

  if (row.category === 'sources' || kind === 'backend' || kind === 'platform') {
    return 'sources'
  }

  if (row.category === 'media') {
    return 'media'
  }

  return 'workspace'
}

/**
 * 一个插件的可筛选标签：优先使用 manifest 显式声明的 `tags`，
 * 并补充来自 `category` / `runtime` 的规范化标签，便于未逐一补齐标签的存量插件也能即刻筛选。
 */
export function pluginTagsOf(row: PluginHubRow): string[] {
  const result: string[] = []

  const push = (raw?: string | null) => {
    const clean = (raw ?? '').trim().toLowerCase()

    if (clean && !result.includes(clean)) {
      result.push(clean)
    }
  }

  for (const tag of row.tags ?? []) {
    push(tag)
  }

  if (row.category) {
    push(row.category)
  }

  if (row.runtime && row.runtime !== 'ui-only') {
    push(row.runtime)
  }

  return result
}

/** 八组各自的名单（组内保持 hub 给的顺序）。 */
export function groupPlugins(rows: readonly PluginHubRow[]): Record<PluginGroupId, PluginHubRow[]> {
  const buckets: Record<PluginGroupId, PluginHubRow[]> = {
    workspace: [],
    comms: [],
    sources: [],
    media: [],
    guests: [],
    providers: [],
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

/** 清单 `description` 里写的是 i18n 键时用的前缀（值形如 `pluginDescriptions.agenda`）。 */
export const PLUGIN_DESCRIPTION_KEY_PREFIX = 'pluginDescriptions.'

/** 名字表的形状（＝ `t.pluginNames`）；给纯函数用，不把整个 `t` 传进去。 */
export type PluginNameLookup = Record<string, string> | undefined

/** 插件自声明的多语言词条（`plugin.json` 的 `i18n` 字段）。 */
export interface PluginI18nMap {
  [locale: string]: {
    display_name?: string
    description?: string
  }
}

function normalizeLocaleKeys(locale?: string): string[] {
  const raw = (locale ?? '').trim().toLowerCase()
  if (raw === 'zh-hant' || raw === 'zh-tw' || raw === 'zh-hk') {
    return ['zh-Hant', 'zh-hant', 'zh', 'en']
  }
  if (raw.startsWith('zh')) {
    return ['zh', 'zh-Hans', 'en']
  }
  if (raw.startsWith('ja')) {
    return ['ja', 'en', 'zh']
  }
  if (raw.startsWith('en')) {
    return ['en', 'zh']
  }
  return ['zh', 'en', 'ja', 'zh-Hant']
}

/** 从插件自声明 `i18n` 字典里按当前语言解析指定字段。 */
export function resolvePluginI18nField(
  i18n: PluginI18nMap | undefined,
  field: 'display_name' | 'description',
  locale?: string
): string | undefined {
  if (!i18n || typeof i18n !== 'object') {
    return undefined
  }
  for (const key of normalizeLocaleKeys(locale)) {
    const val = i18n[key]?.[field]?.trim()
    if (val) {
      return val
    }
  }
  return undefined
}

/** 从插件集自声明 `collection.i18n` 解析集名，未声明则退回 `localizedLabel`。 */
export function collectionLabelOf(
  collection: { id: string; name?: string; i18n?: Record<string, string> } | undefined,
  names?: PluginNameLookup,
  locale?: string
): string {
  if (!collection) {
    return ''
  }
  if (collection.i18n && typeof collection.i18n === 'object') {
    for (const key of normalizeLocaleKeys(locale)) {
      const val = collection.i18n[key]?.trim()
      if (val) {
        return val
      }
    }
  }
  return localizedLabel(collection.name, names, collection.id)
}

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

/**
 * 清单里的 `description` 既支持 `pluginDescriptions.<键>`，也兼容第三方明文简介。
 * 解不开键时退回 `fallback`，绝不把生键印上屏。
 */
export function localizedDescription(
  raw: string | null | undefined,
  descriptions: PluginNameLookup | undefined,
  fallback = ''
): string {
  const shown = (raw ?? '').trim()

  if (shown.startsWith(PLUGIN_DESCRIPTION_KEY_PREFIX)) {
    const translated = (descriptions?.[shown.slice(PLUGIN_DESCRIPTION_KEY_PREFIX.length)] ?? '').trim()

    return translated.length > 0 ? translated : fallback
  }

  return shown.length > 0 ? shown : fallback
}

export function displayNameOf(
  row: Pick<PluginHubRow, 'name' | 'display_name' | 'i18n'>,
  names?: PluginNameLookup,
  locale?: string
): string {
  const selfI18n = resolvePluginI18nField(row.i18n, 'display_name', locale)
  if (selfI18n) {
    return selfI18n
  }
  return localizedLabel(row.display_name, names, row.name)
}

export function descriptionOf(
  row: Pick<PluginHubRow, 'description' | 'i18n'>,
  descriptions?: PluginNameLookup,
  locale?: string,
  fallback = ''
): string {
  const selfI18n = resolvePluginI18nField(row.i18n, 'description', locale)
  if (selfI18n) {
    return selfI18n
  }
  return localizedDescription(row.description, descriptions, fallback)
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
  names?: PluginNameLookup,
  descriptions?: PluginNameLookup
): PluginHubRow[] {
  const needle = query.trim().toLowerCase()

  if (needle === '') {
    return [...rows]
  }

  return rows.filter(row =>
    [displayNameOf(row, names), row.name, localizedDescription(row.description, descriptions)].some(field =>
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
    return copy.sort((a, b) => STATUS_RANK[pluginStatusOf(a)] - STATUS_RANK[pluginStatusOf(b)] || byName(a, b))
  }

  return copy.sort(byName)
}

/** 先筛、再分组、组内排序（默认按名字的本地化次序）。 */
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
