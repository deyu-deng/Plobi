import { useCallback, useEffect, useRef, useState } from 'react'

import { useI18n } from '@/i18n'

import {
  decidePluginRequest,
  PLUGIN_BRIDGE_MESSAGE_TYPES,
  type PluginBridgeAllow,
  type PluginBridgeConfig,
  pluginBridgeDenial,
  pluginRequestName
} from './plugin-bridge'
import {
  claimPluginFrame,
  nextPluginFrameKey,
  PLUGIN_READY_TIMEOUT_MS,
  pluginReadyRetryDelayMs,
  releasePluginFrame,
  subscribePluginFrameEviction
} from './plugin-lifecycle'

/**
 * 插件的界面跑在独立 origin 的 iframe 里（深档机制第三刀 · 规格
 * ``Docs/specs/plugin-sandbox.md`` §2.3）：``plobi-plugin://<插件目录名>/<入口>``。
 *
 * 三条规矩（都落在这一个组件里）：
 *
 * 1. **``sandbox="allow-scripts"``** ⇒ iframe 里没有同源特权（**不与宿主共享 DOM**），
 *    也没有 ``allow-same-origin``（拿不到宿主那个 origin）；
 * 2. **唯一的通道是 postMessage** ⇒ 宿主只认**自己那个 iframe 窗口**发来的消息
 *    （``event.source`` 对得上），别的窗口发的一律不理；
 * 3. 消息**带 schema**（``type`` 字段）⇒ 认不出的形状当场丢掉。
 *
 * 第 1 条那个 ``allow-same-origin`` 的反面，也是**兜底提示**的由来：宿主读不到 iframe
 * 里的文档（跨源），所以"白屏 / 文件缺失 / 被沙箱挡住"这三种坏法，宿主没法靠读 DOM
 * 分辨——只能认两个硬信号（``error`` 事件、迟迟不来的 ``load``）＋一句统一的人话，
 * 让用户看到的是"打不开，可以重试"，不是一片白。
 *
 * P2 之后这一个组件多担了三件事（判定本身不在这个文件里，见同目录
 * `plugin-bridge.ts` 与 `plugin-lifecycle.ts`）：
 *
 * - ``plobi:request`` 不再只是"转给上层"，先过 `decidePluginRequest`：**没映射到
 *   ``PLUGIN_CAPABILITIES`` 的能力名就回结构化 error**，越权的不往外递；
 * - 超时／加载失败**自动退避重试**（1s、3s，共 3 次尝试），用尽进降级态并留手动重载；
 * - 同时活着（常驻）的插件 iframe 有硬上限，超出按最久未使用卸载（自己被逐出就渲染
 *   "已卸载"的降级块，点一下重新载入）。
 */

export const PLUGIN_PROTOCOL = 'plobi-plugin'

/** 载入状态的三种取值（宿主自己用，不进 iframe）。 */
export type PluginFrameStatus = 'loading' | 'ready' | 'failed'

/**
 * 多久还没 `load` 就当打不开（10 秒；数值与理由见 `plugin-lifecycle.ts` 的
 * `PLUGIN_READY_TIMEOUT_MS`，这里只留一个本组件的缺省值）。
 */
const DEFAULT_TIMEOUT_MS = PLUGIN_READY_TIMEOUT_MS

/** 插件界面发来的消息的形状（宿主只认这一种）。 */
export interface PluginMessage {
  /** 消息的种类（宿主自己那套协议；插件发别的形状⇒ 不认）。 */
  type: string
  /** 一次请求的编号（宿主回话时原样带回）。 */
  id?: string
  /** 载荷（宿主自己解析；组件只保证它是 JSON 形状）。 */
  payload?: unknown
}

// 白名单只有一份真值（`plugin-bridge.ts`），这里不再另抄一遍字符串。
const KNOWN_MESSAGE_TYPES = new Set<string>(PLUGIN_BRIDGE_MESSAGE_TYPES)

/**
 * 校验一条消息的形状（**认不出就丢掉**，不猜、不放行）。
 *
 * `event.origin` 在 ``sandbox`` 且没有 ``allow-same-origin`` 时是 ``"null"``
 * ⇒ **来源只能靠 ``event.source`` 对窗口**（那才是硬的）。
 */
export function parsePluginMessage(data: unknown): PluginMessage | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null
  }

  const candidate = data as Record<string, unknown>
  const type = candidate.type

  if (typeof type !== 'string' || !KNOWN_MESSAGE_TYPES.has(type)) {
    return null
  }

  const message: PluginMessage = { type }

  if (typeof candidate.id === 'string') {
    message.id = candidate.id
  }

  if ('payload' in candidate) {
    message.payload = candidate.payload
  }

  return message
}

/** 插件界面的落点（`dir`＝插件目录名；`entry`＝那一格里相对入口）。 */
export function pluginFrameSrc(dir: string, entry = 'index.html'): string {
  return `${PLUGIN_PROTOCOL}://${dir}/${entry.replace(/^\/+/, '')}`
}

export function PluginFrame({
  bridge,
  dir,
  entry = 'index.html',
  onMessage,
  onRequest,
  onStatusChange,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  title
}: {
  /**
   * 这座桥的授权口径（`permissions`／`optional_permissions`／`experimental`／总开关）。
   *
   * **缺省＝全拒**：不传 `bridge` 时总开关按 `PLUGIN_BRIDGE_DEFAULT_ENABLED`（关）算，
   * 界面照常渲染，任何 `plobi:request` 都回 `bridge_disabled`。
   */
  bridge?: PluginBridgeConfig
  dir: string
  entry?: string
  /** 插件发来一条**认得的**消息时（已经过了来源与形状两道）。 */
  onMessage?: (message: PluginMessage) => void
  /** 插件发来一条**被桥放行**的请求时（越权的不往这里递，就地回 error）。 */
  onRequest?: (message: PluginMessage, decision: PluginBridgeAllow) => void
  /** 载入状态变化（`loading` → `ready`／`failed`）；给上层做遥测或文案用。 */
  onStatusChange?: (status: PluginFrameStatus) => void
  /** 兜底计时（毫秒）：这么久还没 `load` ⇒ 判 `failed`。 */
  timeoutMs?: number
  title?: string
}) {
  const { t } = useI18n()
  const labels = t.workbench.pluginFrame
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [status, setStatus] = useState<PluginFrameStatus>('loading')
  // 重试＝**换一个 key 重挂 iframe**（同一个 src 再挂一次，Chromium 走缓存、不重新请求；
  // 换 key 才是真的重来）。
  const [attempt, setAttempt] = useState(0)
  // 连续失败了几次（手动重载会清零）——退避间隔按它取。
  const [failures, setFailures] = useState(0)
  // 常驻名额：同一个插件开两处也不会撞（`nextPluginFrameKey` 带自增序号）。
  const [frameKey] = useState(() => nextPluginFrameKey(dir))
  // 被"常驻上限"逐出：iframe 卸掉，留一个可点的降级块（不是错误，所以不复用 failed 文案）。
  const [evicted, setEvicted] = useState(false)

  const updateStatus = useCallback(
    (next: PluginFrameStatus) => {
      setStatus(current => {
        if (current === next) {
          return current
        }

        onStatusChange?.(next)

        return next
      })
    },
    [onStatusChange]
  )

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      // 来源核对：**只认自己那个 iframe 窗口**（origin 在 sandbox 下是 "null"，靠不住）。
      const frame = frameRef.current

      if (!frame || event.source !== frame.contentWindow) {
        return
      }

      const message = parsePluginMessage(event.data)

      if (!message) {
        return
      }

      if (message.type === 'plobi:request') {
        const decision = decidePluginRequest(
          // 请求名从 payload 里取；取不到（或不是字符串）⇒ 按"映射不到"拒。
          pluginRequestName(message.payload),
          {
            enabled: bridge?.enabled === true,
            experimental: bridge?.experimental,
            grantedOptional: bridge?.grantedOptional,
            optionalPermissions: bridge?.optionalPermissions,
            permissions: bridge?.permissions,
            plugin: dir
          }
        )

        if (!decision.ok) {
          // 拒也要**回话**（插件得知道自己被拒以及为什么），并落一行带插件名与请求名的日志。
          console.warn(decision.log)
          // 目标 origin 只能是 `'*'`：`sandbox` 没有 `allow-same-origin` ⇒ 对面是 opaque
          // origin（`"null"`），写死任何 origin 都投不进去。**不要**为了好看去加
          // `allow-same-origin`——那等于把宿主 origin 交给插件页面。
          frame.contentWindow?.postMessage(pluginBridgeDenial(message.id, decision), '*')

          return
        }

        onRequest?.(message, decision)

        return
      }

      onMessage?.(message)
    },
    [
      bridge?.enabled,
      bridge?.experimental,
      bridge?.grantedOptional,
      bridge?.optionalPermissions,
      bridge?.permissions,
      dir,
      onMessage,
      onRequest
    ]
  )

  useEffect(() => {
    window.addEventListener('message', handleMessage)

    return () => {
      window.removeEventListener('message', handleMessage)
    }
  }, [handleMessage])

  const markFailed = useCallback(() => {
    updateStatus('failed')
    setFailures(current => current + 1)
  }, [updateStatus])

  // 兜底计时：等到 `load` 就撤表；一直等不到 ⇒ 判打不开（文件不在／请求被挡）。
  useEffect(() => {
    if (status !== 'loading') {
      return
    }

    const timer = window.setTimeout(() => {
      markFailed()
    }, timeoutMs)

    return () => {
      window.clearTimeout(timer)
    }
  }, [attempt, markFailed, status, timeoutMs])

  // 退避重挂：失败还没到上限 ⇒ 等够间隔自动再来一次（1s、3s）；上限用尽 ⇒ 什么都不做，
  // 由下面的降级块把"手动重新载入"交给用户。
  useEffect(() => {
    if (status !== 'failed') {
      return
    }

    const delay = pluginReadyRetryDelayMs(failures - 1)

    if (delay === null) {
      return
    }

    const timer = window.setTimeout(() => {
      updateStatus('loading')
      setAttempt(current => current + 1)
    }, delay)

    return () => {
      window.clearTimeout(timer)
    }
  }, [failures, status, updateStatus])

  // 常驻名额：先订阅（别人挂上来可能把我挤掉），再认领自己那一格。
  useEffect(
    () =>
      subscribePluginFrameEviction(key => {
        if (key === frameKey) {
          setEvicted(true)
        }
      }),
    [frameKey]
  )

  useEffect(() => {
    if (evicted) {
      return
    }

    claimPluginFrame(frameKey)

    return () => {
      releasePluginFrame(frameKey)
    }
  }, [evicted, frameKey])

  const handleLoad = useCallback(() => {
    setFailures(0)
    updateStatus('ready')
  }, [updateStatus])

  const handleError = useCallback(() => {
    markFailed()
  }, [markFailed])

  const retry = useCallback(() => {
    setFailures(0)
    updateStatus('loading')
    setAttempt(current => current + 1)
  }, [updateStatus])

  // 被逐出过 ⇒ 重新认领名额（`evicted` 一变，上面那个认领 effect 会重跑）。
  const resume = useCallback(() => {
    setFailures(0)
    setEvicted(false)
    updateStatus('loading')
    setAttempt(current => current + 1)
  }, [updateStatus])

  // 还没到上限的失败＝正在退避，界面按"还在载入"呈现（别闪一下错误文案再自己好）。
  const backingOff = status === 'failed' && pluginReadyRetryDelayMs(failures - 1) !== null
  const exhausted = status === 'failed' && !backingOff

  return (
    <div className="relative size-full" data-plugin-frame-root={dir}>
      {evicted ? (
        <div
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center"
          data-plugin-frame-status="suspended"
        >
          <p className="max-w-[26rem] text-[0.68rem] text-(--ui-text-tertiary)">{labels.suspendedBody}</p>
          <button
            className="mt-1 rounded-md border border-(--ui-stroke-tertiary) px-2.5 py-1 text-[0.7rem] text-foreground transition-colors hover:bg-muted"
            onClick={resume}
            type="button"
          >
            {labels.retry}
          </button>
        </div>
      ) : null}

      {status === 'loading' || backingOff ? (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center bg-background/60"
          data-plugin-frame-status="loading"
        >
          <p className="text-[0.72rem] text-(--ui-text-tertiary)">{labels.loading}</p>
        </div>
      ) : null}

      {exhausted && !evicted ? (
        <div
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center"
          data-plugin-frame-status="failed"
        >
          <p className="text-[0.78rem] font-medium text-foreground">{labels.failedTitle}</p>
          <p className="max-w-[26rem] text-[0.68rem] text-(--ui-text-tertiary)">
            {labels.retryExhaustedBody}
          </p>
          <button
            className="mt-1 rounded-md border border-(--ui-stroke-tertiary) px-2.5 py-1 text-[0.7rem] text-foreground transition-colors hover:bg-muted"
            onClick={retry}
            type="button"
          >
            {labels.retry}
          </button>
        </div>
      ) : null}

      {/* 判了打不开、或名额被收回，就不再把 iframe 挂着（别让一个坏掉的页面继续吃内存）。 */}
      {status === 'failed' || evicted ? null : (
        <iframe
          className="size-full border-0 bg-transparent"
          data-plugin-frame={dir}
          key={`${dir}:${entry}:${attempt}`}
          onError={handleError}
          onLoad={handleLoad}
          ref={frameRef}
          // `allow-scripts` 而**没有** `allow-same-origin` ⇒ iframe 里没有同源特权。
          sandbox="allow-scripts"
          src={pluginFrameSrc(dir, entry)}
          title={title ?? dir}
        />
      )}
    </div>
  )
}
