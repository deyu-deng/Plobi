// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'

import { parsePluginView, PLUGIN_VIEW_PREFIX, viewRenderer } from '@/app/views'

import type { PluginBridgeConfig } from './plugin-bridge'
import {
  pluginBridgeDenials,
  pluginBridgeSuppressedCount,
  resetPluginBridgeDenials,
  resetPluginBridgeRateLimit
} from './plugin-bridge-log'
import { parsePluginMessage, PluginFrame, pluginFrameSrc } from './plugin-frame'
import { PluginGrantProvider, usePluginBridgeConfig } from './plugin-grant-context'
import { MAX_RESIDENT_PLUGIN_FRAMES, resetPluginFrameResidency } from './plugin-lifecycle'

/**
 * 插件的界面跑在**独立 origin** 的 iframe 里（深档机制第三刀 · 规格
 * ``Docs/specs/plugin-sandbox.md`` §2.3）。
 *
 * 判据钉的是**关系**：那个 iframe **没有同源特权**、**只认自己那个窗口**发来的消息、
 * **认不出的消息形状当场丢掉**；而 ``view: plugin:<目录名>`` ⇒ 宿主把那个插件的界面
 * 装进这一格。
 *
 * 能力桥那一组还钉着第四条攻击面：``PluginFrame`` **入参里没有 bridge**——授权只有
 * ``PluginGrantProvider`` 一条来源，测试也必须走那条真实链路（真实配置 + 真实 hub 行
 * ＋ 真实指纹比对），不许从入参硬写一份"批过了"的配置。
 */

/** 假的那三份输入：配置、插件一览、能力清单（真实形状，只是内容由用例给）。 */
const hoisted = vi.hoisted(() => ({
  capabilities: { plugins: [] as unknown[] },
  config: {} as Record<string, unknown>,
  hub: { plugins: [] as unknown[] }
}))

vi.mock('@/plobi', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlobiPluginCapabilities: vi.fn(async () => JSON.parse(JSON.stringify(hoisted.capabilities))),
  getPlobiPluginHub: vi.fn(async () => JSON.parse(JSON.stringify(hoisted.hub))),
  savePlobiConfig: vi.fn(async () => ({ ok: true })),
  setPlobiConfigCache: vi.fn()
}))

vi.mock('@/app/hooks/use-config-record', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePlobiConfigRecord: () => ({ data: hoisted.config })
}))

const FP = 'fp-1'

interface Scenario {
  /** 这个插件批过没有（第二层）。 */
  approved?: boolean
  /** 总闸（第一层）。 */
  enabled?: boolean
  /** 配置里记的指纹（与 hub 给的那份不一致 ⇒ 插件变过）。 */
  grantedFingerprint?: string
  /** hub 给的当前指纹。 */
  fingerprint?: string
  optional?: string[]
  permissions?: string[]
  /** 官方预置来源才算稳定版；默认 false ⇒ 实验性（拿不到写类）。 */
  official?: boolean
}

/**
 * 摆一份输入：总闸、按插件批准（含指纹）、hub 行、能力行。
 *
 * 默认是"**官方来源、总闸关、没批**"——也就是最保守的那一档。
 */
function setScenario(options: Scenario = {}) {
  const {
    approved = false,
    enabled = false,
    fingerprint = FP,
    grantedFingerprint = FP,
    official = true,
    optional = [],
    permissions = []
  } = options

  hoisted.config = enabled
    ? {
        plugins: {
          bridge_enabled: true,
          bridge_grants: approved ? { 'my-thing': { approved: true, fingerprint: grantedFingerprint } } : {}
        }
      }
    : {}

  hoisted.hub = {
    plugins: [
      {
        experimental: false,
        fingerprint,
        key: 'my-thing',
        name: 'my-thing',
        official,
        optional_permissions: optional,
        permissions
      }
    ]
  }

  hoisted.capabilities = {
    plugins: [{ granted: {}, key: 'my-thing', name: 'my-thing', optional_permissions: optional, permissions }]
  }
}

beforeEach(() => {
  setScenario()
})

afterEach(() => {
  cleanup()
  resetPluginBridgeDenials()
  resetPluginBridgeRateLimit()
  resetPluginFrameResidency()
  vi.useRealTimers()
})

/** 桥查到的配置里，指纹那一格的状态（match / mismatch / legacy / unknown / missing）。 */
function fingerprintOf(grant: PluginBridgeConfig | undefined) {
  return grant?.fingerprint
}

/** 挂一枚插件界面（走真实的 Provider 链路），并把它那个 iframe 的 ``contentWindow`` 换成能记账的假窗口。 */
function mountFrame(options: { dir?: string; props?: Partial<ComponentProps<typeof PluginFrame>> } = {}) {
  const dir = options.dir ?? 'my-thing'
  const onMessage = vi.fn()
  const onRequest = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let grant: PluginBridgeConfig | undefined

  // 把"桥查到的配置"抄出来，用例就能断言 Provider 真的建出了这一行。
  function Probe() {
    grant = usePluginBridgeConfig(dir)

    return null
  }

  render(
    <QueryClientProvider client={client}>
      <PluginGrantProvider>
        <PluginFrame {...options.props} dir={dir} onMessage={onMessage} onRequest={onRequest} />
        <Probe />
      </PluginGrantProvider>
    </QueryClientProvider>
  )

  const frame = document.querySelector('iframe') as HTMLIFrameElement
  const postMessage = vi.fn()

  // jsdom 不给真的跨源窗口；只要"发消息的窗口"与"我们记着的那个"是同一个对象，
  // 来源校验就能按真实规则判。
  Object.defineProperty(frame, 'contentWindow', {
    configurable: true,
    value: { postMessage }
  })

  /** 等授权表建好（hub 那行进来了），否则请求会撞上"空表全拒"的中间态。 */
  const settle = async () => {
    await waitFor(() => expect(grant?.grantKey).toBe('my-thing'))
  }

  const send = (payload: unknown, source?: Window) => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'plobi:request', id: 'req-1', payload },
        source: source ?? (frame.contentWindow as unknown as Window)
      })
    )
  }

  return { frame, grant: () => grant as PluginBridgeConfig | undefined, onMessage, onRequest, postMessage, send, settle }
}

describe('插件界面的那个 iframe', () => {
  it('**没有同源特权**（sandbox 只给 allow-scripts，不给 allow-same-origin）', () => {
    render(<PluginFrame dir="my-thing" />)

    const frame = document.querySelector('iframe') as HTMLIFrameElement

    expect(frame).toBeTruthy()
    expect(frame.getAttribute('src')).toBe('plobi-plugin://my-thing/index.html')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
  })

  it('src 走独立 origin 的 scheme（``plobi-plugin:``）', () => {
    expect(pluginFrameSrc('my-thing')).toMatch(/^plobi-plugin:\/\//)
  })

  it('只认自己那个窗口发来的消息（别的窗口发的听不见）', () => {
    const { onMessage } = mountFrame()

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'plobi:ready', source: window },
        source: window
      })
    )

    expect(onMessage).not.toHaveBeenCalled()
  })

  it('认不出的消息形状当场丢掉（不抛、也不当成请求）', () => {
    const { onRequest, postMessage } = mountFrame()

    expect(parsePluginMessage(null)).toBeNull()
    expect(parsePluginMessage({})).toBeNull()
    // 有一条请求、但没带请求名：解析得出来，判定那层再按 unknown_request 拒。
    expect(parsePluginMessage({ type: 'plobi:request' })).toEqual({ type: 'plobi:request' })
    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('解析出 plobi:ready 与 plobi:request 两种消息', () => {
    expect(parsePluginMessage({ type: 'plobi:ready' })).toEqual({ type: 'plobi:ready' })
    expect(parsePluginMessage({ id: 'a', payload: { x: 1 }, type: 'plobi:request' })).toEqual({
      id: 'a',
      payload: { x: 1 },
      type: 'plobi:request'
    })
    expect(parsePluginMessage('plobi:ready')).toBeNull()
    expect(parsePluginMessage({ type: 'plobi:other' })).toBeNull()
  })
})

describe('view 渲染器：``plugin:<目录名>`` 装进这一格', () => {
  it('渲染出一枚指向插件界面的 iframe', () => {
    render(<PluginFrame dir="my-thing" />)

    const frame = document.querySelector('iframe') as HTMLIFrameElement

    expect(frame.getAttribute('src')).toBe('plobi-plugin://my-thing/index.html')
  })

  it('view 前缀认 plugin:（触发器那边发的就是这一串）', () => {
    expect(PLUGIN_VIEW_PREFIX).toBe('plugin:')
  })

  it('parsePluginView 回到 { dir, entry }', () => {
    expect(parsePluginView('plugin:a/b')).toEqual({ dir: 'a', entry: 'b' })
  })

  it('渲染器按 view 走（不在这一层塞授权）', () => {
    const renderer = viewRenderer('plugin:a/b')

    expect(renderer).toBeTruthy()
  })

  it('形状不对的 view 一律不认（穿过目录边界的一律拒绝）', () => {
    for (const view of ['plugin:', 'plugin:a/..', 'plugin:../..', 'plugin:a\\b', 'plugin:a/#x', 'plugin:a b']) {
      expect(viewRenderer(view), view).toBeUndefined()
    }
  })

  it('不是 plugin: 的 view 不归这里管', () => {
    expect(viewRenderer('not-a-view')).toBeUndefined()
  })
})

describe('能力桥：授权只有 Provider 一条来源，判定按真实链路走', () => {
  it('入参里没有 bridge（不留第二条授权来源）', () => {
    expectTypeOf<ComponentProps<typeof PluginFrame>>().not.toHaveProperty('bridge')
  })

  it('没挂 Provider ⇒ 默认值全拒（走到哪儿都拿不到口子）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    render(<PluginFrame dir="my-thing" />)

    const frame = document.querySelector('iframe') as HTMLIFrameElement
    const postMessage = vi.fn()

    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage } })
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'req-1', payload: { request: 'fs.read' }, type: 'plobi:request' },
        source: frame.contentWindow as unknown as Window
      })
    )

    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('bridge_disabled')

    warn.mockRestore()
  })

  it('总开关默认关 ⇒ iframe 照常渲染，但 request 回 request_rejected（真实原因只在宿主侧）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    // 界面照旧挂着（关的是桥，不是渲染）。
    expect(document.querySelector('iframe')).toBeTruthy()

    send({ request: 'fs.read' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledTimes(1)

    const [event, targetOrigin] = postMessage.mock.calls[0]

    expect(event.type).toBe('plobi:event')
    expect(event.id).toBe('req-1')
    expect(event.payload.ok).toBe(false)
    // 回给插件的只有模糊码：细分原因不外泄。
    expect(event.payload.error.code).toBe('request_rejected')
    // sandbox 下对面是 opaque origin ⇒ 目标 origin 只能是 '*'
    expect(targetOrigin).toBe('*')
    expect(pluginBridgeDenials()[0].code).toBe('bridge_disabled')

    warn.mockRestore()
  })

  it('只读能力 ⇒ 放行给上层（不再自己判边界）', async () => {
    setScenario({ approved: true, enabled: true })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.read' })

    expect(onRequest).toHaveBeenCalledTimes(1)

    const [, decision] = onRequest.mock.calls[0]

    expect(decision.capability).toBe('fs.read')
    expect(decision.access).toBe('read')
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('写能力没在 permissions 里声明 ⇒ 拒，宿主侧记 capability_not_declared', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ approved: true, enabled: true, permissions: ['fs.read'] })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.write' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('capability_not_declared')

    warn.mockRestore()
  })

  it('写能力声明过 ⇒ 放行；非官方来源（experimental）照样不给', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ approved: true, enabled: true, permissions: ['fs.write'] })

    const allowed = mountFrame()

    await allowed.settle()

    allowed.send({ request: 'fs.write' })
    expect(allowed.onRequest).toHaveBeenCalledTimes(1)
    expect(allowed.postMessage).not.toHaveBeenCalled()

    cleanup()
    resetPluginBridgeDenials()

    // 同样的批准、同样的声明，只把来源换成非官方 ⇒ 实验性 ⇒ 写类不给。
    setScenario({ approved: true, enabled: true, official: false, permissions: ['fs.write'] })

    const blocked = mountFrame()

    await blocked.settle()

    expect(blocked.grant()?.experimental).toBe(true)
    blocked.send({ request: 'fs.write' })
    expect(blocked.onRequest).not.toHaveBeenCalled()
    expect(blocked.postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('experimental_plugin')

    warn.mockRestore()
  })

  it('没被批准（第二层没打开）⇒ 拒，宿主侧记 plugin_not_approved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ enabled: true })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.read' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')

    const denial = pluginBridgeDenials()[0]

    expect(denial.code).toBe('plugin_not_approved')
    expect(denial.plugin).toBe('my-thing')

    warn.mockRestore()
  })

  it('插件内容变了（指纹不一致）⇒ 连只读都拒，宿主侧记 plugin_changed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ approved: true, enabled: true, fingerprint: 'fp-2' })

    const { grant, onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    // 配置里记的是 fp-1，hub 现在给的是 fp-2 ⇒ 插件变过。
    expect(fingerprintOf(grant())).toBe('mismatch')
    expect(grant()?.approved).toBe(false)

    send({ request: 'fs.read' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('plugin_changed')

    warn.mockRestore()
  })

  it('旧版裸 true 的批准记录（缺指纹）⇒ 判未批准，宿主侧记 plugin_not_approved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ enabled: true })

    hoisted.config = { plugins: { bridge_enabled: true, bridge_grants: { 'my-thing': true } } }

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.read' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('plugin_not_approved')

    warn.mockRestore()
  })

  it('映射不到的能力名 ⇒ 拒，日志带插件名与请求名', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ approved: true, enabled: true, permissions: ['fs.read'] })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.delete' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('unknown_request')
    expect(String(warn.mock.calls[0][0])).toContain('my-thing')
    expect(String(warn.mock.calls[0][0])).toContain('fs.delete')

    warn.mockRestore()
  })

  it('来源不是自己那个 iframe ⇒ 不理（连拒都不回）', async () => {
    setScenario({ approved: true, enabled: true })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({ request: 'fs.read' }, window as unknown as Window)

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('payload 里没有请求名 ⇒ 拒（不猜插件想干什么）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ approved: true, enabled: true })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    send({})

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('request_rejected')
    expect(pluginBridgeDenials()[0].code).toBe('unknown_request')

    warn.mockRestore()
  })

  it('被拒限速：同一插件 1 秒内最多回 5 条，超出的只计数不回话', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setScenario({ enabled: true })

    const { onRequest, postMessage, send, settle } = mountFrame()

    await settle()

    for (let index = 0; index < 7; index += 1) {
      send({ request: 'fs.read' })
    }

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledTimes(5)
    expect(pluginBridgeSuppressedCount('my-thing')).toBe(2)

    warn.mockRestore()
  })
})
describe('生命周期：超时退避与常驻上限', () => {
  it('ready 超时 ⇒ 1s、3s 退避重挂，用尽进降级态并留手动重新载入', () => {
    vi.useFakeTimers()

    render(<PluginFrame dir="slow-plugin" timeoutMs={1_000} />)

    expect(document.querySelectorAll('iframe')).toHaveLength(1)

    // 第一次超时 ⇒ 失败、但在退避窗口里，界面按"还在载入"呈现（不闪错误文案）。
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(document.querySelector('[data-plugin-frame-status="loading"]')).toBeTruthy()
    expect(document.querySelectorAll('iframe')).toHaveLength(0)

    // 等够 1s ⇒ 自动重挂。
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(document.querySelectorAll('iframe')).toHaveLength(1)

    // 再超时 ⇒ 退避 3s。
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(document.querySelectorAll('iframe')).toHaveLength(1)

    // 第三次也超时 ⇒ 用尽：降级态（带按钮），不再自动重挂。
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    const failed = document.querySelector('[data-plugin-frame-status="failed"]')

    expect(failed).toBeTruthy()
    expect(document.querySelectorAll('iframe')).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(document.querySelectorAll('iframe')).toHaveLength(0)

    // 手动重新载入 ⇒ 再来一轮。
    const button = failed?.querySelector('button') as HTMLButtonElement

    act(() => {
      button.click()
    })
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
  })

  it(`常驻上限 ${MAX_RESIDENT_PLUGIN_FRAMES} 枚 ⇒ 第 ${MAX_RESIDENT_PLUGIN_FRAMES + 1} 枚挂上来，最久未用的那枚被卸载`, () => {
    render(
      <>
        <PluginFrame dir="first" />
        <PluginFrame dir="second" />
        <PluginFrame dir="third" />
      </>
    )

    expect(MAX_RESIDENT_PLUGIN_FRAMES).toBe(2)
    expect(document.querySelectorAll('iframe')).toHaveLength(2)

    const suspended = document.querySelectorAll('[data-plugin-frame-status="suspended"]')

    expect(suspended).toHaveLength(1)
    expect(
      suspended[0].closest('[data-plugin-frame-root]')?.getAttribute('data-plugin-frame-root')
    ).toBe('first')
  })

  it('被逐出的那枚点一下就能重新载入（名额换回来）', () => {
    render(
      <>
        <PluginFrame dir="first" />
        <PluginFrame dir="second" />
        <PluginFrame dir="third" />
      </>
    )

    const suspended = document.querySelector('[data-plugin-frame-status="suspended"]')
    const button = suspended?.querySelector('button') as HTMLButtonElement

    act(() => {
      button.click()
    })

    // 重新认领名额 ⇒ 挤掉的是当前最久未用的那枚（此时是 second），自己回来了。
    expect(document.querySelectorAll('iframe')).toHaveLength(2)
    expect(document.querySelectorAll('[data-plugin-frame-status="suspended"]')).toHaveLength(1)
    expect(
      document
        .querySelector('[data-plugin-frame-status="suspended"]')
        ?.closest('[data-plugin-frame-root]')
        ?.getAttribute('data-plugin-frame-root')
    ).toBe('second')
  })
})
