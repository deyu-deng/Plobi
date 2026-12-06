/**
 * 插件桥被拒的**最近若干条**（内存 ring buffer，不落盘）。
 *
 * 为什么要有：桥默认是关的，插件界面发请求被拒时只有一行 `console` 日志——
 * 用户在设置屏上看得见"开关是关的"，却看不见"我刚才那个插件到底试过什么、被哪一条
 * 规则拦了"。这一格把那几行日志留在内存里，插件卡片上直接摆出来。
 *
 * **为什么只在内存里**：
 * ① 这是**宿主内部**的拒绝记录，不是插件贡献的数据，写进磁盘等于凭空多一份要备份、
 *    要迁移、要清理的文件，而它的价值只有"这一会儿排查"那么长；
 * ② 落盘就得考虑写盘失败、文件损坏、多进程并发写——为一个调试面板背这些不值得；
 * ③ 重启即清空，正好对上"这次会话里它试过什么"这个语义。
 *
 * **容量取 32 的理由**：一座栈桥上的拒绝是**爆发式**的（插件一个 `useEffect` 里连发
 * 五六个请求，全是同一个 `bridge_disabled`），真正有信息量的是"最近几种不同的拒绝"，
 * 不是"第 137 条也是同一条"。32 条 = 大约 6 个插件 × 5 种请求，够看清"是谁、试了
 * 什么、被哪条规则拦的"，又小到可以整份塞进一张卡片、每次渲染全量比对都不心疼。
 * 再大就只是把同一句话抄更多遍。
 *
 * **不记插件界面里的内容**：`request` 只存**请求名**（`fs.write` 这类映射表里的键），
 * 不存 payload——payload 里可能有用户正在编辑的正文、路径、token。这一格是"谁试了
 * 哪种能力"，不是"试的时候带了什么"。
 */

import { useMemo, useSyncExternalStore } from 'react'

import type { PluginBridgeErrorCode } from './plugin-bridge'
import { pluginIdOf } from './slot-registry'

/** 最近被拒的条数上限（理由见文件头）。 */
export const PLUGIN_BRIDGE_LOG_CAPACITY = 32

/**
 * 记录里出现的码：桥的细分拒绝码，外加两条**不属于"拒绝码"但必须留痕**的：
 *
 * - `rate_limited`：同一个插件刷得太密，这条回话被限速吞了（见 `allowPluginBridgeReply`）；
 * - 没有：被插件内容指纹变化拦下的那次，用的是 `plugin_changed`（它就是细分拒绝码）。
 */
export type PluginBridgeLogCode = PluginBridgeErrorCode | 'rate_limited'

/**
 * 每插件被拒回话的**限速窗口**（毫秒）与窗口内上限。
 *
 * 为什么需要：ring buffer 只有 32 格。一个坏掉（或者故意搞事）的插件在 `useEffect`
 * 里连发一千个请求，就能把别人的诊断记录全挤掉——"谁在什么时候被哪条规则拦了"这条
 * 信息被一个插件独占，用户就再也看不到真正的故障原因。限速之后，一个插件一次爆发最多
 * 占 5 格，剩下的只计数（`pluginBridgeSuppressedCount` 读得到）。
 *
 * 为什么是 5 条 / 1 秒：正常插件一次挂载时连发的请求不会超过这个数（几乎都是一个
 * 请求一个 `useEffect`）；超过就是循环里发或者刷屏，没有"正常使用"会被误限速。
 */
export const PLUGIN_BRIDGE_REPLY_WINDOW_MS = 1000

/** 同一插件在一个窗口内最多回几条（超出不再 `postMessage`，只计数）。 */
export const PLUGIN_BRIDGE_REPLIES_PER_WINDOW = 5

/** 一条被拒记录。 */
export interface PluginBridgeLogEntry {
  /** 拒绝码（`bridge_disabled` / `capability_not_declared` / `plugin_changed` / `rate_limited` …）。 */
  code: PluginBridgeLogCode
  /**
   * 细分原因（宿主侧的一句话，如"approval has no content fingerprint…"）。
   *
   * 这一格是**回话里被抹掉的那部分**：插件只收到模糊码，用户在这儿能看到到底为什么。
   * 老记录没有这一格（可选），设置页不依赖它的存在。
   */
  detail?: string
  /** 插件目录名（桥拿到的 `dir`，与 `plugin:plobi-x` 一致）。 */
  plugin: string
  /** 请求名（映射表里的键，如 `fs.write`）；拿不到请求名时是空串。 */
  request: string
  /** 发生时刻（`Date.now()`，只用于排序与"刚刚"这类显示，不做持久化）。 */
  at: number
}

const entries: PluginBridgeLogEntry[] = []
const listeners = new Set<() => void>()
/** 每次变更换一个新数组：`useSyncExternalStore` 靠引用比较决定要不要重画。 */
let snapshot: readonly PluginBridgeLogEntry[] = Object.freeze([])

function publish(): void {
  snapshot = Object.freeze([...entries])

  for (const listener of listeners) {
    listener()
  }
}

/**
 * 记一条（新的在最后）。超容量时**从最旧的挤出去**——这是 ring buffer 的定义，
 * 也是"只看最近"这个语义的实现（不是攒满就清空，那会让用户正好错过刚发生的那条）。
 */
export function recordPluginBridgeDenial(entry: PluginBridgeLogEntry): void {
  entries.push(entry)

  while (entries.length > PLUGIN_BRIDGE_LOG_CAPACITY) {
    entries.shift()
  }

  publish()
}

/** 当前全部记录（从旧到新）。 */
export function pluginBridgeDenials(): readonly PluginBridgeLogEntry[] {
  return snapshot
}

/** 某一条记录是不是这个插件（`dir` 与卡片身份三套写法都认，口径同 `grantAliases`）。 */
export function pluginBridgeDenialBelongsTo(entry: PluginBridgeLogEntry, plugin: string): boolean {
  if (!plugin) {
    return false
  }

  if (entry.plugin === plugin) {
    return true
  }

  const wanted = pluginIdOf(plugin)

  return Boolean(wanted) && pluginIdOf(entry.plugin) === wanted
}

/** 某个插件的记录（从旧到新；设置页只摆最近的几条）。 */
export function pluginBridgeDenialsFor(plugin: string): readonly PluginBridgeLogEntry[] {
  return snapshot.filter(entry => pluginBridgeDenialBelongsTo(entry, plugin))
}

/** 订阅变更（返回退订）。 */
export function subscribePluginBridgeDenials(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** 测试用：清空（`beforeEach` 里调，别让上一条用例的记录漏到下一条）。 */
export function resetPluginBridgeDenials(): void {
  entries.length = 0
  publish()
}

/** 每个插件最近这一窗口内已经回了几条的时间戳（插件键 → 时间戳，旧的在前）。 */
const replyTimes = new Map<string, number[]>()
/** 被限速吞掉的条数（不再回话的那部分；`pluginBridgeSuppressedCount` 读它）。 */
const suppressed = new Map<string, number>()

function replyKeyOf(plugin: string): string {
  return pluginIdOf(plugin) || plugin || 'unknown-plugin'
}

/**
 * 这个插件现在还能不能回一条拒绝消息（**每次准备 `postMessage` 之前**调一次）。
 *
 * 返回 `false` 表示"这条别再回了"：调用点应当**只记一条 `rate_limited` 日志并计数**，
 * 不发 `postMessage`。计数放进 `suppressed`，是为了让"到底有多少条被吞了"可查——
 * 只丢不回又不可数，等于把证据也一起丢了。
 *
 * `at` 可注入（缺省 `Date.now()`），单测才好钉"同一毫秒连发 6 条"。
 */
export function allowPluginBridgeReply(plugin: string, at: number = Date.now()): boolean {
  const key = replyKeyOf(plugin)
  const windowStart = at - PLUGIN_BRIDGE_REPLY_WINDOW_MS
  const times = (replyTimes.get(key) ?? []).filter(stamp => stamp > windowStart)

  if (times.length >= PLUGIN_BRIDGE_REPLIES_PER_WINDOW) {
    replyTimes.set(key, times)
    suppressed.set(key, (suppressed.get(key) ?? 0) + 1)

    return false
  }

  times.push(at)
  replyTimes.set(key, times)
  suppressed.set(key, suppressed.get(key) ?? 0)

  return true
}

/** 这个插件被限速吞掉了多少条（没被吞过就是 0）。 */
export function pluginBridgeSuppressedCount(plugin: string): number {
  return suppressed.get(replyKeyOf(plugin)) ?? 0
}

/** 测试用：清空限速状态（时间戳与计数一起清）。 */
export function resetPluginBridgeRateLimit(): void {
  replyTimes.clear()
  suppressed.clear()
}

/**
 * 设置页读它：某个插件最近被拒了哪几条。
 *
 * `useSyncExternalStore`（而不是 `useState` + `useEffect`）的理由：记录是在**桥那边**
 * 追加的，跟设置页没有父子关系；订阅式读法让"插件刚好在后台被拒了"也能立刻画出来。
 * 快照取的是那份**已经冻结的整份**（`publish()` 每次换引用），筛某个插件这一步放在
 * `useMemo` 里——`getSnapshot` 每次返回新数组会让 React 认为状态一直在变。
 */
export function usePluginBridgeDenials(plugin: string): readonly PluginBridgeLogEntry[] {
  const all = useSyncExternalStore(subscribePluginBridgeDenials, pluginBridgeDenials, pluginBridgeDenials)

  return useMemo(() => (plugin ? all.filter(entry => pluginBridgeDenialBelongsTo(entry, plugin)) : all), [all, plugin])
}
