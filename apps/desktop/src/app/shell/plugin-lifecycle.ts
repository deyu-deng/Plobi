/**
 * 插件界面的**生命周期策略**（P2 · 深档机制第四刀 · 规格
 * ``Docs/specs/plugin-sandbox.md`` §2.3）。
 *
 * 两件事，都是"纯算术＋一张注册表"，不碰 React、不碰 DOM，所以能单测：
 *
 * 1. **ready 超时的退避重试**：一枚插件界面从挂上到 `plobi:ready` 最多等
 *    ``PLUGIN_READY_TIMEOUT_MS``（10000ms，沿用 `plugin-frame.tsx` 的既有口径，不改）；
 *    超时／加载失败按 ``PLUGIN_READY_RETRY_DELAYS_MS`` 退避重挂；用尽后进"降级态"
 *    （文案＋手动重新载入入口）。
 * 2. **常驻上限**：同时活着的插件 iframe 有**硬上限** ``MAX_RESIDENT_PLUGIN_FRAMES``，
 *    超出按最久未使用（LRU）卸载。
 */

/**
 * 一枚插件界面失败后**再试几次、间隔多久**（毫秒）。
 *
 * 三次尝试总共最多多花 4 秒（1s＋3s）——够覆盖"本地协议读一个 html 偶尔慢一下"和
 * "iframe 冷启动撞上渲染进程忙"，又不会把人晾在那儿等。指数退避（1s→3s）而不是固定
 * 间隔：真失败的时候别拿重试去撞同一个死结（比如文件根本不存在，重试再快也没用）。
 */
export const PLUGIN_READY_RETRY_DELAYS_MS = Object.freeze([1_000, 3_000])

/**
 * 一枚插件界面从挂上到 `load` 最多等多久：**10000ms**。
 *
 * 数值沿用 P1 定下的口径（`plugin-frame.tsx` 原来的 `DEFAULT_TIMEOUT_MS`），这次只是把它
 * 挪到策略文件里当唯一真值，**不改数**：本地协议读一个 html 是毫秒级的事，10 秒还空着
 * 基本只剩"文件不在 / 请求被挡"，再等只是让人多盯一会儿白屏。
 */
export const PLUGIN_READY_TIMEOUT_MS = 10_000

/** 总共允许尝试几次（首次＋重试）。 */
export const PLUGIN_READY_MAX_ATTEMPTS = PLUGIN_READY_RETRY_DELAYS_MS.length + 1

/**
 * 第 N 次重试前等多久（`retryIndex` 从 0 数）。
 *
 * 返回 `null` ⇒ **重试已用尽**，调用点应当进降级态（给按钮，不再自动重挂）。
 */
export function pluginReadyRetryDelayMs(retryIndex: number): number | null {
  if (!Number.isInteger(retryIndex) || retryIndex < 0) {
    return null
  }

  return PLUGIN_READY_RETRY_DELAYS_MS[retryIndex] ?? null
}

/**
 * **同时常驻的插件 iframe 上限：2 枚。**
 *
 * 为什么是 2（不是"可配置"，也不是更大）：
 *
 * - 宿主只有两条腿（`l1`／`l2`），一屏上同时**看得见**的插件页签最多各一枚 ⇒ 2 枚正好
 *   装下"两条腿都在看插件"这个正常态，不会误杀正在看的那一枚；
 * - 第 3 枚只可能出现在切换的交叠窗口（旧页签还没卸、新页签已经挂），逐出它不伤任何
 *   正在看的界面——上限的作用是**兜住交叠**，不是限制用户能开几个页签（页签随便开，
 *   只是不一定同时活着）；
 * - 每枚插件界面都是**一个独立渲染进程**（跨源 iframe）：常驻 2 枚＝最坏两份额外进程
 *   内存；再往上，代价是线性的，收益只有"切回来快一点"，而 `plobi-plugin://` 读本地
 *   协议是毫秒级，不值得。
 *
 * 要改这个数：改这里＋在文档 `docs/plugin-platform.md` 的 P2 一节里同步改理由。
 */
export const MAX_RESIDENT_PLUGIN_FRAMES = 2

/**
 * 给定 LRU 顺序（**最久未用的在前，刚挂的在末尾**），算出该逐出谁。
 *
 * 只逐出"超出上限的那几枚"，永远从最久未用的那头开始；**末尾那枚（刚挂的）不会被逐出**
 * ——否则新开的界面会自己把自己关掉。
 */
export function selectFramesToEvict(
  order: readonly string[],
  limit = MAX_RESIDENT_PLUGIN_FRAMES
): string[] {
  const overflow = order.length - Math.max(0, limit)

  if (overflow <= 0) {
    return []
  }

  return order.slice(0, Math.min(overflow, Math.max(0, order.length - 1)))
}

/** 常驻表的内部状态：LRU 顺序，末尾最新。 */
const residentKeys: string[] = []

/** 逐出通知（被逐出的那枚自己去卸载 iframe）。 */
type EvictionListener = (key: string) => void

const evictionListeners = new Set<EvictionListener>()

let frameKeySeed = 0

/** 给一枚 iframe 领一个**本次运行内唯一**的 key（同一插件开两处也不会撞）。 */
export function nextPluginFrameKey(prefix = 'plugin-frame'): string {
  frameKeySeed += 1

  return `${prefix}#${frameKeySeed}`
}

/** 认领一个常驻位。返回**因为这次认领而被逐出**的 key（可能为空）。 */
export function claimPluginFrame(key: string): string[] {
  const existing = residentKeys.indexOf(key)

  if (existing >= 0) {
    residentKeys.splice(existing, 1)
  }

  residentKeys.push(key)

  const evicted = selectFramesToEvict(residentKeys)

  for (const victim of evicted) {
    const at = residentKeys.indexOf(victim)

    if (at >= 0) {
      residentKeys.splice(at, 1)
    }
  }

  for (const victim of evicted) {
    for (const listener of evictionListeners) {
      listener(victim)
    }
  }

  return evicted
}

/** 交还常驻位（卸载、或自己被逐出后不再占位）。 */
export function releasePluginFrame(key: string): void {
  const at = residentKeys.indexOf(key)

  if (at >= 0) {
    residentKeys.splice(at, 1)
  }
}

/** 当前常驻的 key（LRU 顺序）。 */
export function residentPluginFrameKeys(): readonly string[] {
  return [...residentKeys]
}

/** 订阅逐出通知。 */
export function subscribePluginFrameEviction(listener: EvictionListener): () => void {
  evictionListeners.add(listener)

  return () => {
    evictionListeners.delete(listener)
  }
}

/** 清空（**只给测试用**：一个进程里两个用例不该互相看见对方挂的 iframe）。 */
export function resetPluginFrameResidency(): void {
  residentKeys.length = 0
  evictionListeners.clear()
}
