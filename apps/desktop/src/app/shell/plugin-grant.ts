/**
 * 插件界面调用宿主能力的**授权表**（深档机制第四刀：把声明接到桥上）。
 *
 * 链路一共五段，这一格负责第 3、4 段的"数据"那一半：
 *
 * ```
 * plugin.yaml（permissions / optional_permissions）
 *   → 后端 hub 那一行（只回闭集内的名字，未知的已滤掉并记日志）
 *   → buildPluginGrantTable()（这里：按 providedBy 建表）
 *   → PluginGrantProvider（app 根部拉一次）
 *   → PluginFrame 读 context 取自己那一份 → decidePluginRequest()
 * ```
 *
 * **为什么建表而不是逐个调用点传参**：插件界面有两条入口——`views.ts` 的
 * `plugin:` 渲染器（工作区把插件当整页打开）与页签那条 `contents` 路径（插件界面
 * 嵌在页签里）。两处各传一遍参数就意味着"以后加第三条入口必漏"，而且 `views.ts`
 * 的 `viewRenderer` 是**纯函数**（不碰 hook），硬塞授权会把签名改脏。建一张表放在
 * 根部的 context 里，`PluginFrame` 自己按 `dir` 查——两条路径自动接通，第三条也自动接通。
 *
 * **表里放的是"这一份算好的配置"，不是"能不能"**：总开关拨了、用户点了某一项，
 * 换进来的新表就变，`PluginFrame` 下一帧读到的就是新结论（不用重挂 iframe）。
 *
 * **两层授权**（第四刀第 5 段）：`plugins.bridge_enabled` 只是**总闸**，打开它不再
 * 等于"所有声明了只读能力的插件一起放行"；还要 `plugins.bridge_grants` 里**这一个
 * 插件**被单独批准（缺省一律视为关）。两层都过才轮到看它声明了什么。
 *
 * **批准绑内容指纹**（第五刀第 1 条）：授权记录不再是一个裸 `true`，而是
 * `{ approved: true, fingerprint: '<sha256>' }`。指纹由**后端**算好随 hub 那一行
 * 返回（前端不读文件、不自己算——前端算等于让插件根目录的写权限重新变成授权机关的
 * 一部分）。判定时当前指纹与记录里的**不一致** ⇒ 视为未批准，拒绝码 `plugin_changed`：
 * 插件换了一版代码，用户得重新看一眼再批。
 *
 * **授权键带来源段**（第五刀第 2 条）：键是 `plugins/a/x` 这种**完整来源标识**做稳定
 * 归一化（每段小写、非字母数字折成 `-`），不再是"只取末段"。只取末段会让
 * `plugins/a/x` 与 `plugins/b/x` 共享一条批准——批了一个等于批了一串。
 */

import type { PluginBridgeConfig, PluginFingerprintState } from './plugin-bridge'
import { pluginIdOf } from './slot-registry'

/**
 * 全局开关落在**既有配置**里的哪一个键。
 *
 * 为什么走 `config`（`GET/PUT /api/config`）而不是新造一份存储：这一页（以及其他
 * 设置页）本来就通过 `usePlobiConfigRecord` / `savePlobiConfig` 读写**同一份**配置
 * 记录，用户换机、备份、导出都跟着那份走。新造一份等于多一个没人备份、也没人知道
 * 它在哪的本地文件。放在 `plugins` 段下面，与 `plugins.enabled` / `plugins.disabled`
 * 挨着——它是同一类"这一台机器上插件怎么跑"的偏好。
 */
export const PLUGIN_BRIDGE_SWITCH_PATH = 'plugins.bridge_enabled'

/**
 * 读那个开关：**只有显式 `true` 才算开**。
 *
 * `undefined`（没存过的新装机器）、`false`、`"true"`（字符串）、`1` 一律算关。
 * 默认关是这一整条链的前提：宿主能力对插件界面是"新增的攻击面"，用户没点头之前
 * 一个请求都不该被服务。
 */
export function readPluginBridgeSwitch(config: unknown): boolean {
  if (!config || typeof config !== 'object') {
    return false
  }

  const plugins = (config as Record<string, unknown>).plugins

  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) {
    return false
  }

  return (plugins as Record<string, unknown>).bridge_enabled === true
}

/**
 * 按插件授权落在**既有配置**里的哪一个键（`plugins` 段下面，跟总闸挨着）。
 *
 * 形状是**对象 map**：插件归一化键 → `{ approved, fingerprint }`。用 map 而不是数组：
 * 撤销授权要能写成显式的 `approved: false`（留一条"用户明确拒绝过"的痕迹，比删键
 * 更容易复盘），而 JSON 里没有"集合"这种东西，数组还得再定一套去重口径。
 */
export const PLUGIN_BRIDGE_GRANTS_PATH = 'plugins.bridge_grants'

/** 官方预置插件的清单键命名空间（只有它和 `source: 'bundled'` 算官方来源）。 */
export const OFFICIAL_PLUGIN_KEY_PREFIX = 'plobi.official.'

/** 授权记录里的一条（磁盘上 `plugins.bridge_grants.<键>` 的值）。 */
export interface PluginGrantEntry {
  /** 记录里的批准意图；`true` 才有资格往下看指纹。 */
  approved: boolean
  /** 批准时那一版插件内容的指纹（后端算的 sha256）。旧版裸 `true` 记成空串。 */
  fingerprint: string
}

/** 按插件授权的那一份：**归一化键** → 记录。 */
export type PluginBridgeGrantMap = ReadonlyMap<string, PluginGrantEntry>

/** 指纹统一小写、去空白再比（大小写不同不算"换了插件"）。 */
function normalizeFingerprint(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

/** 授权键的**一段**：小写、非字母数字折成 `-`、去掉首尾的 `-`。 */
function grantKeySegment(segment: string): string {
  return segment
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
}

/**
 * 一个名字的**授权键**——判定、设置页开关的读写、配置里的键，**同一个函数产出**。
 *
 * 口径是"完整来源标识做稳定归一化"：`plugins/a/x` ⇒ `plugins/a/x`，
 * `plugins/b/x` ⇒ `plugins/b/x`（两条不同的批准），`plobi.official.agenda` ⇒
 * `plobi-official-agenda`（与第三方那个 `agenda` 也不共享）。反斜杠当分隔符处理、
 * 空段丢掉、`./` 前缀自然被丢。
 *
 * 为什么不复用 `pluginIdOf`：那一册的口径是**只取末段并滤掉 `plobi` / `official`**
 * （页签归属要的就是"同一个插件"这种宽口径），拿来当授权键会让不同来源的同名插件
 * 撞成一条——正是要修的第 2 条攻击面。
 *
 * 归一化不出东西（非字符串、或者整段都是标点）⇒ 返回空串，调用方按"不可批准"处理。
 */
export function grantKeyOf(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }

  const segments = raw
    .replace(/\\/g, '/')
    .split('/')
    .map(grantKeySegment)
    .filter(Boolean)

  return segments.join('/')
}

/** 一条记录按磁盘上的形状读出来（形状不认识 ⇒ 未批准 + 无指纹）。 */
function readGrantEntry(value: unknown): PluginGrantEntry {
  if (value === true) {
    // 旧版写法：只有布尔、没有指纹。**认成"缺指纹"**而不是"已批准"——fail-closed，
    // 用户重新批一次就补上指纹，不重新批就一直是关的（详见迁移说明）。
    return { approved: true, fingerprint: '' }
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { approved: false, fingerprint: '' }
  }

  const record = value as Record<string, unknown>

  return {
    approved: record.approved === true,
    fingerprint: normalizeFingerprint(record.fingerprint)
  }
}

/**
 * 读按插件授权那一份。
 *
 * 缺省（没这个键、`plugins` 不是对象、`bridge_grants` 是数组或字符串）⇒ 空表，
 * 即"一个插件都没被批准"。值只认 `{ approved: true, fingerprint: '<非空>' }`；
 * 裸 `true` 读成"批准了但缺指纹"，判定侧一律 fail-closed。
 */
export function readPluginBridgeGrants(config: unknown): PluginBridgeGrantMap {
  const records = new Map<string, PluginGrantEntry>()

  if (!config || typeof config !== 'object') {
    return records
  }

  const plugins = (config as Record<string, unknown>).plugins

  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) {
    return records
  }

  const grants = (plugins as Record<string, unknown>).bridge_grants

  // 数组是"有人把 map 写成了列表"，不当成 `['a','b']` 去宽松解释——形状不对就是没批准。
  if (!grants || typeof grants !== 'object' || Array.isArray(grants)) {
    return records
  }

  for (const [raw, value] of Object.entries(grants)) {
    const key = grantKeyOf(raw)

    if (!key) {
      continue
    }

    records.set(key, readGrantEntry(value))
  }

  return records
}

/**
 * 这条记录**按当前内容**算不算批准——判定侧与设置页共用这一个函数。
 *
 * 五种结论：
 * - `match`：批过，且记录里的指纹与当前一致 ⇒ 放行；
 * - `mismatch`：批过，但指纹变了 ⇒ 拒（`plugin_changed`），设置页提示重新授权；
 * - `legacy`：批过，但记录里没有指纹（旧版裸 `true`）⇒ 拒，fail-closed；
 * - `missing`：没批过／明确拒绝过 ⇒ 拒；
 * - `unknown`：**当前**这一版算不出指纹（hub 没给）⇒ 无从比对，拒。
 */
export function grantFingerprintState(
  record: PluginGrantEntry | undefined,
  current: unknown
): PluginFingerprintState {
  const fingerprint = normalizeFingerprint(current)

  if (!fingerprint) {
    return 'unknown'
  }

  if (!record || record.approved !== true) {
    return 'missing'
  }

  if (!record.fingerprint) {
    return 'legacy'
  }

  return record.fingerprint === fingerprint ? 'match' : 'mismatch'
}

/** 这一个名字按当前指纹算不算批准（两边都按授权键比）。 */
export function isPluginApproved(
  approved: PluginBridgeGrantMap | undefined,
  name: string,
  current?: unknown
): boolean {
  const key = grantKeyOf(name)

  if (!key) {
    return false
  }

  return grantFingerprintState(approved?.get(key), current) === 'match'
}

/** 授权表里的一行（就是 hub 那一行里参与判定的那几格）。 */
export interface PluginGrantRow {
  /** 清单键（分类目录下的带路径，如 `model-providers/anthropic`）。 */
  key?: string
  /** manifest 名。 */
  name?: string
  /** 插件目录的绝对路径（只用来多登记一个"末段=目录名"的别名）。 */
  path?: string
  /** 后端算好的内容指纹（插件 key 文件 + 入口内容）。前端只比对，不算。 */
  fingerprint?: string
  /** 宿主判定的"官方预置来源"（后端给；manifest 自报没有这个字段）。 */
  official?: boolean
  /** 来源：`bundled` / `user` / `project` / `entrypoint` 等。 */
  source?: string
  /** `plugin.yaml` 的 `permissions`。 */
  permissions?: string[]
  /** `plugin.yaml` 的 `optional_permissions`。 */
  optional_permissions?: string[]
  /**
   * manifest 自报的 `experimental`。**只能加严不能放宽**：它写 `true` 一定算实验性，
   * 但它写 `false`（或不写）也救不回"来源不官方"。
   */
  experimental?: boolean
}

/** 按"插件身份"查的一座表（键是别名，见 `grantAliases`）。 */
export type PluginGrantTable = ReadonlyMap<string, PluginBridgeConfig>

/** 空表：查不到 = 全拒（与 `PLUGIN_BRIDGE_DEFAULT_ENABLED` 同一个口径）。 */
export const EMPTY_PLUGIN_GRANT_TABLE: PluginGrantTable = new Map()

/**
 * 这个插件是不是**官方预置来源**——只有官方来源才可能是稳定版。
 *
 * 三个信号，任一成立即官方：hub 那一行的 `official`（后端判的）、`source === 'bundled'`
 * （随应用一起装的那批）、清单键／名字落在 `plobi.official.*` 命名空间里。
 * **manifest 自报不参与这个判定**：插件自己写 `source: bundled` 没有意义（hub 的
 * `source` 是后端根据它装在哪个目录给的），所以这条攻击面在宿主侧闭合。
 */
export function isOfficialPluginSource(row: {
  key?: string
  name?: string
  official?: boolean
  source?: string
}): boolean {
  if (row.official === true) {
    return true
  }

  if (row.source === 'bundled') {
    return true
  }

  return [row.key, row.name].some(
    value => typeof value === 'string' && value.trim().toLowerCase().startsWith(OFFICIAL_PLUGIN_KEY_PREFIX)
  )
}

/**
 * 这个插件是不是**实验性**——由**来源**决定，不看 manifest 想不想。
 *
 * 只有官方预置来源视为稳定版；其余（`user` 装的、`project` 里的、`entrypoint`
 * 注册的）一律按实验性对待。manifest 写 `experimental: true` **只能加严**：官方
 * 插件自报实验性也算实验性（否则"官方"两个字就能当免死金牌用）。
 *
 * 为什么要这么改：`experimental` 原来是纯自报字段，插件把它写成 `false` 就等于
 * 自己给自己发了"稳定版"通行证，而实验性这道闸的本意恰好是"来源不明的代码别给写权限"。
 */
export function isExperimentalPluginRow(row: PluginGrantRow): boolean {
  return row.experimental === true || !isOfficialPluginSource(row)
}

/**
 * 一个插件会被**几种名字**指到。
 *
 * 桥上拿到的 `dir` 是插件**目录名**（`plugin:<dir>` 的 `dir` 那一段），而 hub 那一行
 * 有 `name`、`key`（分类目录下是 `model-providers/x` 这种路径键）与 `path`（绝对路径，
 * 末段就是目录名）；设置页的卡片用 `key ?? name` 当身份。几套写法指同一个插件 ⇒
 * 全部登记成别名，查表时才不会"明明批准了却没接上"（那是**静默失效**，比报错难查）。
 *
 * 别名里既放了带来源段的授权键（`plugins/a/x`），也放了宽口径的 `pluginIdOf` 结果
 * （`x`）：前者是**批准与判定**的口径，后者只用来让"拿目录名查"这一路能接上。
 */
export function grantAliases(row: { key?: string; name?: string; path?: string }): string[] {
  const aliases = new Set<string>()

  const push = (value: string | undefined): void => {
    if (!value || !value.trim()) {
      return
    }

    aliases.add(value)
    aliases.add(value.trim())

    const last = value.replace(/\\/g, '/').split('/').filter(Boolean).pop()

    if (last) {
      aliases.add(last)

      const lastKey = grantKeyOf(last)

      if (lastKey) {
        aliases.add(lastKey)
      }
    }

    const full = grantKeyOf(value)

    if (full) {
      aliases.add(full)
    }

    const legacy = pluginIdOf(value)

    if (legacy) {
      aliases.add(legacy)
    }
  }

  push(row.key)
  push(row.name)
  push(row.path)

  return [...aliases]
}

/**
 * hub 那几行里的**当前指纹**索引：授权键 → 指纹。
 *
 * 设置页点"允许"时要写进记录里的就是这一格的值，所以它必须与判定侧看到的是同一份。
 * 一个插件登记两个键（`key ?? name` 与 `name`），两边都指向同一个指纹。
 */
export function pluginFingerprintIndex(rows: readonly PluginGrantRow[] | undefined): ReadonlyMap<string, string> {
  const index = new Map<string, string>()

  for (const row of rows ?? []) {
    const fingerprint = normalizeFingerprint(row.fingerprint)

    if (!fingerprint) {
      continue
    }

    for (const raw of [row.key ?? row.name, row.name]) {
      const key = grantKeyOf(raw)

      if (key && !index.has(key)) {
        index.set(key, fingerprint)
      }
    }
  }

  return index
}

/**
 * 授权记录的**运行时自检**：把"缺指纹"与"指纹对不上"的记录单独挑出来。
 *
 * 这一条补的是"配置文件可写即绕过"（第五刀第 5 条）的**可观测**那一半：判定侧本来就
 * fail-closed（`grantFingerprintState` 给 `legacy` / `mismatch`，表里就是
 * `approved: false`），但"静默拒绝"和"从来没人批过"在现象上分不开——用户手改配置
 * 把某个插件的记录改成 `true`，结果只是那个插件静默不工作，谁也不知道发生过什么。
 *
 * 所以每次建表前扫一遍，把这类记录**变成一条留在 ring buffer 里的拒绝记录**（设置页
 * 「最近被拒」能看到，console 也有一行）。`code` 用的是判定侧会给的那两个码，与
 * "这个插件真的发了请求才发现"时得到的结论一致。
 */
export interface PluginGrantAuditFinding {
  /** 判定侧会用的拒绝码：缺指纹 ⇒ `plugin_not_approved`，指纹不符 ⇒ `plugin_changed`。 */
  code: 'plugin_changed' | 'plugin_not_approved'
  /** 给人看的一句原因（进 ring buffer 的 `detail`）。 */
  detail: string
  /** 插件身份（`key ?? name`，与 `buildPluginGrantTable` 里 `plugin` 那一格同口径）。 */
  plugin: string
}

export function auditPluginGrants(
  rows: readonly PluginGrantRow[] | undefined,
  approved: PluginBridgeGrantMap | undefined
): PluginGrantAuditFinding[] {
  const findings: PluginGrantAuditFinding[] = []
  const seen = new Set<string>()

  for (const row of rows ?? []) {
    const owner = row.key ?? row.name

    if (!owner) {
      continue
    }

    const identity = grantKeyOf(owner)

    if (!identity || seen.has(identity)) {
      continue
    }

    const state = grantFingerprintState(approved?.get(identity), row.fingerprint)

    if (state === 'legacy') {
      seen.add(identity)
      findings.push({
        code: 'plugin_not_approved',
        detail: 'approval record has no content fingerprint (edited by hand or written by an older version)',
        plugin: owner
      })

      continue
    }

    if (state === 'mismatch') {
      seen.add(identity)
      findings.push({
        code: 'plugin_changed',
        detail: 'approved fingerprint does not match the plugin content on disk',
        plugin: owner
      })
    }
  }

  return findings
}

/** 查表（查不到就返回"全拒"那一份常量，别每次现造对象）。 */
export function pluginGrantFor(table: PluginGrantTable | undefined, dir: string): PluginBridgeConfig {
  const denied: PluginBridgeConfig = { approved: false, enabled: false, fingerprint: 'unknown', plugin: dir }

  if (!table || !dir) {
    return denied
  }

  const hit = table.get(dir) ?? table.get(pluginIdOf(dir)) ?? table.get(grantKeyOf(dir))

  return hit ?? denied
}

/** 建表用的那几份输入。 */
export interface PluginGrantInput {
  /** 全局开关（`plugins.bridge_enabled`）——**总闸**。 */
  enabled: boolean
  /** `/api/plugin-capabilities` 里每个插件的 `granted`（用户对可选能力点头过没有）。 */
  granted?: Readonly<Record<string, Readonly<Record<string, boolean>>>>
  /** 按插件批准的那一份（`plugins.bridge_grants`，键为授权键；缺省＝一个都没批）。 */
  approved?: PluginBridgeGrantMap
}

/**
 * 把 hub 的行 + 全局开关 + 用户点过的可选项，压成一座**按 providedBy 查**的表。
 *
 * 五个条件在这里合并成一份 `PluginBridgeConfig`（判定的最后一步仍在
 * `decidePluginRequest`，这里不重复判）：
 * ① 全局开关 → `enabled`（总闸）；
 * ② 这个插件被批准过、且**指纹对得上**没有 → `approved` / `fingerprint`；
 * ③ 来源是不是官方 → `experimental`（不是官方就是实验性）；
 * ④ manifest 声明 → `permissions` / `optionalPermissions`；
 * ⑤ 用户点头过的可选项 → `grantedOptional`（没点头 ⇒ 不在这个集合里）。
 *
 * 一个插件都没声明能力时也照常登记一行：`PluginFrame` 查得到"这个插件存在、但什么
 * 都没声明"，与"压根不认识这个插件"在日志里能分得开（都拒，但原因不同）。
 */
export function buildPluginGrantTable(
  rows: readonly PluginGrantRow[] | undefined,
  input: PluginGrantInput
): PluginGrantTable {
  const table = new Map<string, PluginBridgeConfig>()
  // 进来的键再过一遍归一化：调用方（Provider / 单测）可能直接塞配置里那份原样的 map。
  const approved = new Map<string, PluginGrantEntry>()

  for (const [key, record] of input.approved ?? []) {
    const normalized = grantKeyOf(key)

    if (normalized) {
      approved.set(normalized, record)
    }
  }

  /**
   * 被两个不同身份抢的别名。`plugins/a/x` 与 `plugins/b/x` 会共同产生别名 `x`——
   * 拿 `x` 查就分不清是哪一个，只能作废这条别名（fail-closed），谁也别想靠它蒙过。
   */
  const disputed = new Set<string>()

  for (const row of rows ?? []) {
    const owner = row.key ?? row.name

    if (!owner) {
      continue
    }

    const identity = grantKeyOf(owner)
    const fingerprint = normalizeFingerprint(row.fingerprint)
    const state = grantFingerprintState(approved.get(identity), fingerprint)
    const granted = input.granted?.[owner] ?? input.granted?.[row.name ?? ''] ?? {}
    const grantedOptional = (row.optional_permissions ?? []).filter(name => granted[name] === true)

    const config: PluginBridgeConfig = {
      approved: state === 'match',
      enabled: input.enabled,
      experimental: isExperimentalPluginRow(row),
      fingerprint: state,
      grantKey: identity,
      grantedOptional,
      optionalPermissions: row.optional_permissions ?? [],
      permissions: row.permissions ?? [],
      plugin: owner
    }

    for (const alias of grantAliases(row)) {
      if (disputed.has(alias)) {
        continue
      }

      const existing = table.get(alias)

      if (!existing) {
        table.set(alias, config)

        continue
      }

      if (existing.grantKey === identity) {
        continue
      }

      disputed.add(alias)
      table.delete(alias)
    }
  }

  return table
}
