// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { parsePluginView, PLUGIN_VIEW_PREFIX, viewRenderer } from '@/app/views'

import { parsePluginMessage, PluginFrame, pluginFrameSrc } from './plugin-frame'
import { MAX_RESIDENT_PLUGIN_FRAMES, resetPluginFrameResidency } from './plugin-lifecycle'

/**
 * 插件的界面跑在**独立 origin** 的 iframe 里（深档机制第三刀 · 规格
 * ``Docs/specs/plugin-sandbox.md`` §2.3）。
 *
 * 判据钉的是**关系**：那个 iframe **没有同源特权**、**只认自己那个窗口**发来的消息、
 * **认不出的消息形状当场丢掉**；而 ``view: plugin:<目录名>`` ⇒ 宿主把那个插件的界面
 * 装进这一格。
 */
afterEach(() => {
  cleanup()
  resetPluginFrameResidency()
  vi.useRealTimers()
})

/** 挂一枚插件界面，并把它那个 iframe 的 ``contentWindow`` 换成能记账的假窗口。 */
function mountFrame(props: Partial<ComponentProps<typeof PluginFrame>> & { dir: string }) {
  const onRequest = vi.fn()
  const onMessage = vi.fn()

  render(<PluginFrame {...props} onMessage={onMessage} onRequest={onRequest} />)

  const frame = document.querySelector('iframe') as HTMLIFrameElement
  const postMessage = vi.fn()

  // jsdom 不给真的跨源窗口；只要"发消息的窗口"与"我们记着的那个"是同一个对象，
  // 来源校验就能按真实规则判。
  Object.defineProperty(frame, 'contentWindow', {
    configurable: true,
    value: { postMessage }
  })

  const send = (payload: unknown, source?: Window) => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'plobi:request', id: 'req-1', payload },
        source: source ?? (frame.contentWindow as unknown as Window)
      })
    )
  }

  return { frame, onMessage, onRequest, postMessage, send }
}

describe('插件界面的那个 iframe', () => {
  it('**没有同源特权**（sandbox 只给 allow-scripts，不给 allow-same-origin）', () => {
    render(<PluginFrame dir="my-thing" />)

    const frame = document.querySelector('iframe') as HTMLIFrameElement

    expect(frame).toBeTruthy()
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    // 独立 origin：不是 file://，也不是宿主那个 origin。
    expect(frame.getAttribute('src')).toBe('plobi-plugin://my-thing/index.html')
  })

  it('入口可以换（`pluginFrameSrc`）', () => {
    expect(pluginFrameSrc('my-thing')).toBe('plobi-plugin://my-thing/index.html')
    expect(pluginFrameSrc('my-thing', 'panel.html')).toBe('plobi-plugin://my-thing/panel.html')
  })

  it('**只认自己那个 iframe 窗口**发来的消息（别的窗口发的一律不理）', () => {
    const onMessage = vi.fn()
    render(<PluginFrame dir="my-thing" onMessage={onMessage} />)

    // 别的窗口（不是我们那个 iframe）⇒ 不理
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'plobi:ready' }, source: window as unknown as Window })
    )
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('认得的形状才收（认不出的当场丢掉）', () => {
    expect(parsePluginMessage({ type: 'plobi:ready' })).toEqual({ type: 'plobi:ready' })
    expect(parsePluginMessage({ type: 'plobi:request', id: 'a', payload: { x: 1 } })).toEqual({
      type: 'plobi:request',
      id: 'a',
      payload: { x: 1 }
    })
    // 认不出的类型／不是对象／空 ⇒ 丢掉
    expect(parsePluginMessage({ type: 'something.else' })).toBeNull()
    expect(parsePluginMessage({})).toBeNull()
    expect(parsePluginMessage(null)).toBeNull()
    expect(parsePluginMessage('ready')).toBeNull()
    expect(parsePluginMessage([{ type: 'plobi:ready' }])).toBeNull()
  })
})

describe('`view: plugin:<目录名>` ⇒ 宿主把那个插件的界面装进这一格', () => {
  it('认得插件那个前缀', () => {
    const Renderer = viewRenderer(`${PLUGIN_VIEW_PREFIX}my-thing`)

    expect(Renderer).toBeTruthy()

    if (!Renderer) {
      return
    }

    render(<Renderer />)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('plobi-plugin://my-thing/index.html')
  })

  it('目录名后面那截是入口（`a/b` ⇒ dir=a、entry=b），真值表认它', () => {
    expect(parsePluginView(`${PLUGIN_VIEW_PREFIX}a/b`)).toEqual({ dir: 'a', entry: 'b' })

    const Renderer = viewRenderer(`${PLUGIN_VIEW_PREFIX}a/b`)

    expect(Renderer).toBeTruthy()

    if (!Renderer) {
      return
    }

    const asFunction = Renderer as unknown as (props: Record<string, unknown>) => {
      props: Record<string, unknown>
    }

    const props = asFunction({}).props
    expect(props.dir).toBe('a')
    expect(props.entry).toBe('b')

    const { container } = render(<Renderer />)
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('plobi-plugin://a/b')
  })

  it('真该拒的那几种 ⇒ 没有渲染器，也不回落到宿主表', () => {
    for (const view of [
      'plugin:',
      'plugin:a/..',
      'plugin:../..',
      'plugin:a\\b',
      'plugin:a/#x',
      'plugin:a b'
    ]) {
      expect(viewRenderer(view), view).toBeUndefined()
    }
  })

  it('不认识的那个 view 照旧不渲染', () => {
    expect(viewRenderer('not-a-view')).toBeUndefined()
  })
})

describe('能力桥：总开关、只读放行、越权就拒', () => {
  it('总开关默认关 ⇒ iframe 照常渲染，但 request 回 bridge_disabled', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { onRequest, postMessage, send } = mountFrame({ dir: 'my-thing' })

    // 界面照旧挂着（关的是桥，不是渲染）。
    expect(document.querySelector('iframe')).toBeTruthy()

    send({ request: 'fs.read' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledTimes(1)

    const [event, targetOrigin] = postMessage.mock.calls[0]
    expect(event.type).toBe('plobi:event')
    expect(event.id).toBe('req-1')
    expect(event.payload.ok).toBe(false)
    expect(event.payload.error.code).toBe('bridge_disabled')
    // sandbox 下对面是 opaque origin ⇒ 目标 origin 只能是 '*'
    expect(targetOrigin).toBe('*')

    warn.mockRestore()
  })

  it('只读能力 ⇒ 放行给上层（不再自己判边界）', () => {
    const { onRequest, postMessage, send } = mountFrame({
      bridge: { enabled: true, permissions: [], plugin: 'my-thing' },
      dir: 'my-thing'
    })

    send({ request: 'fs.read' })

    expect(onRequest).toHaveBeenCalledTimes(1)

    const [, decision] = onRequest.mock.calls[0]
    expect(decision.capability).toBe('fs.read')
    expect(decision.access).toBe('read')
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('写能力没在 permissions 里声明 ⇒ 拒，并回 capability_not_declared', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { onRequest, postMessage, send } = mountFrame({
      bridge: { enabled: true, permissions: ['fs.read'], plugin: 'my-thing' },
      dir: 'my-thing'
    })

    send({ request: 'fs.write' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('capability_not_declared')

    warn.mockRestore()
  })

  it('写能力声明过 ⇒ 放行；experimental 插件照样不给', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const allowed = mountFrame({
      bridge: { enabled: true, permissions: ['fs.write'], plugin: 'my-thing' },
      dir: 'my-thing'
    })

    allowed.send({ request: 'fs.write' })
    expect(allowed.onRequest).toHaveBeenCalledTimes(1)
    expect(allowed.postMessage).not.toHaveBeenCalled()

    cleanup()

    const blocked = mountFrame({
      bridge: { experimental: true, enabled: true, permissions: ['fs.write'], plugin: 'my-thing' },
      dir: 'my-thing'
    })

    blocked.send({ request: 'fs.write' })
    expect(blocked.onRequest).not.toHaveBeenCalled()
    expect(blocked.postMessage.mock.calls[0][0].payload.error.code).toBe('experimental_plugin')

    warn.mockRestore()
  })

  it('映射不到的能力名 ⇒ 拒（unknown_request），日志带插件名与请求名', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { onRequest, postMessage, send } = mountFrame({
      bridge: { enabled: true, permissions: ['fs.read'], plugin: 'my-thing' },
      dir: 'my-thing'
    })

    send({ request: 'fs.delete' })

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('unknown_request')
    expect(String(warn.mock.calls[0][0])).toContain('my-thing')
    expect(String(warn.mock.calls[0][0])).toContain('fs.delete')

    warn.mockRestore()
  })

  it('来源不是自己那个 iframe ⇒ 不理（连拒都不回）', () => {
    const { onRequest, postMessage, send } = mountFrame({
      bridge: { enabled: true, plugin: 'my-thing' },
      dir: 'my-thing'
    })

    send({ request: 'fs.read' }, window as unknown as Window)

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('payload 里没有请求名 ⇒ unknown_request（不猜插件想干什么）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { onRequest, postMessage, send } = mountFrame({
      bridge: { enabled: true, plugin: 'my-thing' },
      dir: 'my-thing'
    })

    send({})

    expect(onRequest).not.toHaveBeenCalled()
    expect(postMessage.mock.calls[0][0].payload.error.code).toBe('unknown_request')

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
