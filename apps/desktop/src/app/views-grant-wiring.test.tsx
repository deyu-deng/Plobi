import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { pluginBridgeDenials, resetPluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { PluginGrantProvider } from '@/app/shell/plugin-grant-context'

import { viewRenderer } from './views'

/**
 * **两条路径共用同一份授权表**：`views.ts` 的 `view: plugin:<dir>` 渲染器只写
 * `{ dir, entry, title }`（纯函数，不改签名），bridge 由 `PluginFrame` 自己从
 * `PluginGrantProvider` 那层取——所以工作区页签（`contents` 走同一个渲染器）
 * 与设置页预览都不用各自接线。
 *
 * 这里不 mock `PluginFrame`，从 `viewRenderer()` 真正拿到组件挂上去，再按插件
 * iframe 的口径投一条 `plobi:request`，只判"到底接通了没有"：
 * ① 开关关着 ⇒ `bridge_disabled`（不是"不认识这个插件"）；
 * ② 开关开着且 manifest 声明了写类 ⇒ 放行（不留拒绝记录）；
 * ③ experimental 且声明了写类 ⇒ `experimental_plugin`。
 */

/** 后端算好的内容指纹（批准记录要跟它比对）。 */
const FP = 'fp-agenda'

const hoisted = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  hub: { plugins: [] as unknown[] },
  capabilities: { plugins: [] as unknown[] }
}))

vi.mock('@/plobi', () => ({
  getPlobiPluginHub: vi.fn(async () => JSON.parse(JSON.stringify(hoisted.hub))),
  getPlobiPluginCapabilities: vi.fn(async () => JSON.parse(JSON.stringify(hoisted.capabilities))),
  savePlobiConfig: vi.fn(async () => ({ ok: true })),
  setPlobiConfigCache: vi.fn()
}))

vi.mock('@/app/hooks/use-config-record', () => ({
  usePlobiConfigRecord: () => ({ data: hoisted.config })
}))

/** 一行 hub（后端那一份的形状：能力名已经在后端过滤过闭集）。 */
function hubRow(overrides: Record<string, unknown> = {}) {
  return {
    key: 'plobi-agenda',
    name: 'plobi-agenda',
    providedBy: 'plobi-agenda',
    experimental: false,
    fingerprint: FP,
    // 官方来源（后端那行的 source 是 bundled）⇒ 不算实验性。
    source: 'bundled',
    optional_permissions: [],
    permissions: ['fs.write'],
    ...overrides
  }
}

beforeEach(() => {
  resetPluginBridgeDenials()
  hoisted.config = {}
  hoisted.hub = { plugins: [hubRow()] }
  hoisted.capabilities = { plugins: [] }
})

afterEach(() => {
  cleanup()
})

/** 把 `view: plugin:plobi-agenda` 真正渲染出来，并拿到那个 iframe 的假窗口。 */
async function mountPluginView(): Promise<{ postMessage: ReturnType<typeof vi.fn>; request: (name: string) => void }> {
  const View = viewRenderer('plugin:plobi-agenda') as () => ReactElement

  expect(View).toBeTruthy()

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={client}>
      <PluginGrantProvider>
        <View />
      </PluginGrantProvider>
    </QueryClientProvider>
  )

  const frame = document.querySelector('iframe') as HTMLIFrameElement

  expect(frame).toBeTruthy()
  expect(frame.getAttribute('src')).toBe('plobi-plugin://plobi-agenda/index.html')

  // 授权表来自 `useQuery`，等它落定再投消息（否则测的是"表还没来"那一刻）。
  await waitFor(() => expect(frame.contentWindow).toBeTruthy())

  const postMessage = vi.fn()

  Object.defineProperty(frame, 'contentWindow', {
    configurable: true,
    value: { postMessage }
  })

  // 让 Provider 的那两个 `useQuery` 先落定（React 18 下等一轮宏任务足够）。
  await waitFor(() => expect(pluginBridgeDenials).toBeTypeOf('function'))

  const request = (name: string) => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'plobi:request', id: 'req-1', payload: { request: name } },
        source: frame.contentWindow as unknown as Window
      })
    )
  }

  return { postMessage, request }
}

describe('views.ts 的插件渲染器（bridge 由 Provider 补）', () => {
  it('总闸关着：写类请求被拒，理由是 bridge_disabled（不是"不认识这个插件"）', async () => {
    const { request } = await mountPluginView()

    request('fs.write')

    await waitFor(() => expect(pluginBridgeDenials()).toHaveLength(1))

    const [entry] = pluginBridgeDenials()

    expect(entry.code).toBe('bridge_disabled')
    expect(entry.plugin).toBe('plobi-agenda')
    expect(entry.request).toBe('fs.write')
  })

  it('总闸开着、但这个插件没批：拒 plugin_not_approved（只读也一样拦）', async () => {
    hoisted.config = { plugins: { bridge_enabled: true } }

    const { request } = await mountPluginView()

    request('fs.read')

    await waitFor(() => expect(pluginBridgeDenials()).toHaveLength(1))

    const [entry] = pluginBridgeDenials()

    expect(entry.code).toBe('plugin_not_approved')
    expect(entry.plugin).toBe('plobi-agenda')
  })

  it('总闸关着、这个插件批过：仍是 bridge_disabled（总闸优先，不会被单插件授权绕过）', async () => {
    hoisted.config = { plugins: { bridge_enabled: false, bridge_grants: { 'plobi-agenda': { approved: true, fingerprint: FP } } } }

    const { request } = await mountPluginView()

    request('fs.read')

    await waitFor(() => expect(pluginBridgeDenials()).toHaveLength(1))
    expect(pluginBridgeDenials()[0].code).toBe('bridge_disabled')
  })

  it('两层都过 + manifest 声明了写类：放行，不留拒绝记录', async () => {
    hoisted.config = { plugins: { bridge_enabled: true, bridge_grants: { 'plobi-agenda': { approved: true, fingerprint: FP } } } }

    const { request } = await mountPluginView()

    request('fs.write')

    // 放行为空（没有拒绝记录就说明判定过了 §capabilityDeclared 那一关）。
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(pluginBridgeDenials()).toEqual([])
  })

  it('experimental 就算声明了写类也拒（experimental_plugin）', async () => {
    hoisted.config = { plugins: { bridge_enabled: true, bridge_grants: { 'plobi-agenda': { approved: true, fingerprint: FP } } } }
    hoisted.hub = { plugins: [hubRow({ experimental: true })] }

    const { request } = await mountPluginView()

    request('fs.write')

    await waitFor(() => expect(pluginBridgeDenials()).toHaveLength(1))
    expect(pluginBridgeDenials()[0].code).toBe('experimental_plugin')
  })

  it('manifest 里没声明的写类：capability_not_declared（hub 那行只声明了只读时）', async () => {
    hoisted.config = { plugins: { bridge_enabled: true, bridge_grants: { 'plobi-agenda': { approved: true, fingerprint: FP } } } }
    hoisted.hub = { plugins: [hubRow({ permissions: ['fs.read'] })] }

    const { request } = await mountPluginView()

    request('fs.write')

    await waitFor(() => expect(pluginBridgeDenials()).toHaveLength(1))
    expect(pluginBridgeDenials()[0].code).toBe('capability_not_declared')
  })
})
