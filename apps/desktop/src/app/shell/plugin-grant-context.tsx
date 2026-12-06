/**
 * 授权表的**那一个 Provider**（app 根部挂一次，见 `bootstrap-app.tsx`）。
 *
 * 为什么在根部：插件界面有两条入口——`views.ts` 的 `plugin:` 渲染器（整页打开）与
 * 页签那条 `contents` 路径（嵌在页签里），将来还会有第三条。逐条入口传参的结局是
 * "加第三条必漏"，而且 `views.ts` 的 `viewRenderer` 是**纯函数**（不碰 hook），
 * 硬塞授权会把签名改脏。把表放在根部 context 里，`PluginFrame` 自己按 `dir` 查，
 * 三条路径自动接通，`viewRenderer` 一个字都不用改。
 *
 * 四份输入：
 * ① 插件一览（`GET /api/dashboard/plugins/hub`）——每行带 `permissions` /
 *    `optional_permissions` / `experimental`（后端已把闭集外的名字滤掉）；
 * ② 全局开关（配置 `plugins.bridge_enabled`，**默认关**）——**总闸**；
 * ③ 按插件批准（配置 `plugins.bridge_grants`，对象 map，**缺省一个都不批**）；
 * ④ 用户对**可选**能力的点头（`GET /api/plugin-capabilities` 的 `granted`）。
 *
 * ②③是两层：②管"这台机器上插件能不能碰宿主"，③管"这一个插件能不能"，两层都过
 * 才轮到看它声明了什么。写进去的键一律是 `grantKeyOf` 归一化后的**规范键**。
 *
 * 写在这层的只有"算表"，判定本身仍在桥那边（`decidePluginRequest`）——
 * 两处各判一遍迟早判得不一样。
 */

import { useQuery } from '@tanstack/react-query'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef } from 'react'

import { setPlobiConfigCache, usePlobiConfigRecord } from '@/app/hooks/use-config-record'
import { setNested } from '@/app/settings/helpers'
import { getPlobiPluginCapabilities, getPlobiPluginHub, savePlobiConfig } from '@/plobi'

import type { PluginBridgeConfig } from './plugin-bridge'
import { recordPluginBridgeDenial } from './plugin-bridge-log'
import {
  auditPluginGrants,
  buildPluginGrantTable,
  EMPTY_PLUGIN_GRANT_TABLE,
  grantKeyOf,
  PLUGIN_BRIDGE_GRANTS_PATH,
  PLUGIN_BRIDGE_SWITCH_PATH,
  type PluginBridgeGrantMap,
  pluginFingerprintIndex,
  pluginGrantFor,
  type PluginGrantInput,
  type PluginGrantRow,
  type PluginGrantTable,
  readPluginBridgeGrants,
  readPluginBridgeSwitch
} from './plugin-grant'

/** 插件一览的查询键（与 `slot-registry-context.tsx` 共用同一份缓存，别拉两遍）。 */
export const PLUGIN_HUB_QUERY_KEY = ['plobi-plugins-hub'] as const

/** 能力清单的查询键（设置页点头之后会失效它，让表跟着变）。 */
export const PLUGIN_CAPABILITIES_QUERY_KEY = ['plobi-plugin-capabilities'] as const

/** 这一层给出去的东西。 */
export interface PluginGrantContextValue {
  /** 按 providedBy 查的授权表。 */
  table: PluginGrantTable
  /** 全局开关（`plugins.bridge_enabled`）——总闸。 */
  enabled: boolean
  /** 按插件批准的那一份（`plugins.bridge_grants`，归一化键 → `{approved, fingerprint}`）。 */
  approved: PluginBridgeGrantMap
  /** hub 给的那份**当前**指纹（授权键 → sha256）：设置页点头时写进记录、判定时比对。 */
  fingerprints: ReadonlyMap<string, string>
  /** 拨总闸（乐观写 + 失败回滚，与本页其他设置同一个写法）。 */
  setEnabled: (next: boolean) => Promise<void>
  /**
   * 拨**这一个插件**的批准（写 `plugins.bridge_grants.<规范键>`）。
   *
   * 批准时**连带写入当下那一版内容指纹**（`{approved: true, fingerprint}`）；撤销时写
   * `{approved: false}`（fingerprint 清空）。当前指纹取不到（hub 没给这个插件、或后端
   * 还没算）⇒ **不写**，返回 `false`：宁可不给口子，也不要写一条"批了但没法比对"的记录。
   *
   * 返回值：真的落盘了没有（设置页据此提示，别让开关"拨了没反应"却不说原因）。
   */
  setApproved: (dir: string, next: boolean) => Promise<boolean>
  /** 建表用的原始输入（设置页展示"声明了哪些、用户点了哪些"时要用）。 */
  input: PluginGrantInput
}

const EMPTY_APPROVALS: PluginBridgeGrantMap = new Map()
const EMPTY_FINGERPRINTS: ReadonlyMap<string, string> = new Map()

const DEFAULT_VALUE: PluginGrantContextValue = {
  approved: EMPTY_APPROVALS,
  enabled: false,
  fingerprints: EMPTY_FINGERPRINTS,
  input: { enabled: false },
  setApproved: async () => false,
  setEnabled: async () => {},
  table: EMPTY_PLUGIN_GRANT_TABLE
}

const PluginGrantContext = createContext<PluginGrantContextValue>(DEFAULT_VALUE)

/**
 * 把自检发现落成"被拒记录"（ring buffer ＋ console）。
 *
 * 为什么不是只在判定时记：判定要等插件真的发一条请求。一个被手改过配置的插件可能
 * 一直不发请求，那就永远没有痕迹——而"有人动过这份配置"恰恰是最该留痕的时刻。
 * 返回写了几条，方便单测与调用点判断（0 条＝配置干净）。
 */
export function recordPluginGrantAudit(
  findings: readonly ReturnType<typeof auditPluginGrants>[number][]
): number {
  for (const finding of findings) {
    console.warn(
      `[plugin-grant] plugin=${finding.plugin} approval=${finding.code} (${finding.detail}); treated as not approved`
    )
    recordPluginBridgeDenial({
      at: Date.now(),
      code: finding.code,
      detail: finding.detail,
      plugin: finding.plugin,
      request: ''
    })
  }

  return findings.length
}

export function PluginGrantProvider({ children }: { children: ReactNode }) {
  const { data: config } = usePlobiConfigRecord()

  const { data: hub } = useQuery({
    queryKey: PLUGIN_HUB_QUERY_KEY,
    queryFn: getPlobiPluginHub,
    staleTime: 5 * 60 * 1000,
    // 取不到就照常渲染：桥那边默认全拒，插件界面照样能看（只是调用不通）。
    retry: false
  })

  const { data: capabilities } = useQuery({
    queryKey: PLUGIN_CAPABILITIES_QUERY_KEY,
    queryFn: getPlobiPluginCapabilities,
    staleTime: 60 * 1000,
    retry: false
  })

  const enabled = readPluginBridgeSwitch(config)

  // 按插件批准那一份：每次配置变都重读（读的是磁盘上那份 JSON，脏值一律按没批）。
  const approved = useMemo(() => readPluginBridgeGrants(config), [config])

  const input = useMemo<PluginGrantInput>(() => {
    const granted: Record<string, Record<string, boolean>> = {}

    for (const row of capabilities?.plugins ?? []) {
      granted[row.key ?? row.name] = row.granted ?? {}
    }

    return { approved, enabled, granted }
  }, [approved, capabilities, enabled])

  const table = useMemo(() => buildPluginGrantTable(hub?.plugins, input), [hub, input])

  /**
   * 每个授权键**当前**对应的内容指纹（判定与授权写的是同一份口径：`grantKeyOf`）。
   * 后端算好随 hub 行下发，前端只读这一格，**不自己读文件算**。
   */
  const fingerprints = useMemo(() => pluginFingerprintIndex(hub?.plugins), [hub])

  /**
   * 运行时自检（第五刀第 5 条）：记录里缺指纹、或指纹与当前不符的插件，判定侧本来就是
   * 拒绝的——这里额外留一条痕迹，让"有人手改过授权配置"能被看见。
   *
   * 去重键带上 `plugin + code + 指纹`：hub 每 5 分钟刷一次、配置每次改动都会重算，
   * 不去重的话同一件事会被记进 ring buffer 几十遍，把别的诊断记录挤光（那是这一条
   * 想防的另一种形式）。指纹变了则算新事件，会再记一条。
   */
  const auditedKeys = useRef(new Set<string>())

  useEffect(() => {
    const findings = auditPluginGrants(hub?.plugins as readonly PluginGrantRow[] | undefined, approved)

    const fresh = findings.filter(finding => {
      const key = `${finding.plugin}\u0000${finding.code}`

      if (auditedKeys.current.has(key)) {
        return false
      }

      auditedKeys.current.add(key)

      return true
    })

    if (fresh.length > 0) {
      recordPluginGrantAudit(fresh)
    }
  }, [approved, hub])

  const setEnabled = useCallback(
    async (next: boolean) => {
      if (!config) {
        return
      }

      const prev = config
      const updated = setNested(config, PLUGIN_BRIDGE_SWITCH_PATH, next)

      // 乐观写：拨下去立刻生效（`PluginFrame` 下一帧就按新表判），失败再回滚。
      setPlobiConfigCache(updated)

      try {
        await savePlobiConfig(updated)
      } catch (err) {
        setPlobiConfigCache(prev)
        throw err
      }
    },
    [config]
  )

  /**
   * 拨**某一个插件**的批准。写什么：
   *
   * - 批准（`next === true`）⇒ `{ approved: true, fingerprint: <当前指纹> }`——批准绑在
   *   **这一版内容**上，插件升级换代码之后指纹对不上，判定侧会按 `plugin_changed` 拒，
   *   用户得再点一次。当前指纹取不到 ⇒ **不写**（返回 `false`），否则会落一条
   *   "批了但没法比对"的记录，跟没批一样，还让人以为批准过。
   * - 撤销（`next === false`）⇒ `{ approved: false, fingerprint: '' }`：留一条"用户明确
   *   拒绝过"的痕迹（比删键好复盘），指纹清掉免得被当成"批过、只是内容变了"。
   *
   * 键写的是 `grantKeyOf(dir)` 那个**规范键**——设置页那边显示的是 `key ?? name`
   * （可能是 `model-providers/x` 这种路径键），桥上查的是目录名，两边都归一到同一个
   * 键（同一个函数），表里才查得到。同一末段、不同来源的插件是两个键，各自批各自的。
   *
   * 归一化不出东西（整段都是标点）⇒ 直接不写：宁可不给这个插件开口子，也不要往配置里
   * 塞一个查不到的空键。
   */
  const setApproved = useCallback(
    async (dir: string, next: boolean): Promise<boolean> => {
      if (!config) {
        return false
      }

      const key = grantKeyOf(dir)

      if (!key) {
        return false
      }

      const fingerprint = next ? (fingerprints.get(key) ?? '') : ''

      if (next && !fingerprint) {
        return false
      }

      const prev = config

      const updated = setNested(config, `${PLUGIN_BRIDGE_GRANTS_PATH}.${key}`, {
        approved: next,
        fingerprint
      })

      setPlobiConfigCache(updated)

      try {
        await savePlobiConfig(updated)
      } catch (err) {
        setPlobiConfigCache(prev)
        throw err
      }

      return true
    },
    [config, fingerprints]
  )

  const value = useMemo<PluginGrantContextValue>(
    () => ({ approved, enabled, fingerprints, input, setApproved, setEnabled, table }),
    [approved, enabled, fingerprints, input, setApproved, setEnabled, table]
  )

  return <PluginGrantContext.Provider value={value}>{children}</PluginGrantContext.Provider>
}

/** 这一层；没有 Provider 时是"全拒"的那一份（插件界面照样渲染，只是调用不通）。 */
export function usePluginGrantContext(): PluginGrantContextValue {
  return useContext(PluginGrantContext)
}

/**
 * `PluginFrame` 用这个：拿到**这一个插件**的桥配置。
 *
 * 两层都在表里算好了：`enabled` 是总闸（`plugins.bridge_enabled`），`approved` 是
 * 这个插件自己的批准（`plugins.bridge_grants`）。只打开总闸、没单独批这个插件 ⇒
 * `approved: false`，桥那边回 `plugin_not_approved`。
 *
 * 认不出这个插件（hub 拉失败／刚装上还没刷新）⇒ `enabled: false` 且 `approved: false`
 * 的拒绝配置，不是 `undefined`：桥那边少给一个字段就会退到"开关关着"，结果一样，但这里
 * 显式写出来，日志里能看出"是没查到"而不是"开关被拨回去了"。
 */
export function usePluginBridgeConfig(dir: string): PluginBridgeConfig {
  const { table } = usePluginGrantContext()

  return useMemo(() => pluginGrantFor(table, dir), [dir, table])
}
