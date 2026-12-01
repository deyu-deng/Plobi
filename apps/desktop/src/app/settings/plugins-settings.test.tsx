// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'

import { PluginsSettings } from './plugins-settings'

/**
 * 设置屏里**「插件」那一段**（深档机制第四刀 · 规格 ``Docs/specs/plugin-sandbox.md`` §2.4）。
 *
 * 判据钉的是**关系式**的：① 一行一能力（**图标 ＋ 名字 ＋ 一句说明 ＋ 一枚开关**——
 * 照设置屏那一族的形状，不另画一套）；② 开关的当前态＝**用户放行与否**；③ 拨动 ⇒
 * **落盘**（这一下就是「用户点了一下」）；④ **缺边界**的那项**不给**（开关是禁用的）。
 */
const getCapabilities = vi.fn()
const grantCapability = vi.fn()

vi.mock('@/plobi', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlobiPluginCapabilities: () => getCapabilities(),
  grantPlobiPluginCapability: (...args: unknown[]) => grantCapability(...args)
}))

const PLUGIN = {
  key: 'my-thing',
  name: '我的插件',
  version: '1.0.0',
  permissions: ['fs.read'],
  optional_permissions: ['net.fetch'],
  limits: { fs: { paths: ['/tmp/**'] }, net: { hosts: ['api.example.com'] } },
  granted: { 'fs.read': true, 'net.fetch': false },
  revoked: [],
  ungrantable: []
}

function renderScreen() {
  return render(
    <I18nProvider
      // 配置里带上语言（provider 会在配置回来后**按配置**定语言，测试要的是中文那一版）。
      configClient={{
        getConfig: async () => ({ display: { language: 'zh' } }),
        saveConfig: async () => ({ ok: true })
      }}
      initialLocale="zh"
    >
      <PluginsSettings />
    </I18nProvider>
  )
}

describe('设置屏的「插件」那一段', () => {
  afterEach(() => {
    cleanup()
    getCapabilities.mockReset()
    grantCapability.mockReset()
  })

  it('一行一能力：图标 ＋ 名字 ＋ 一句说明 ＋ 一枚开关', async () => {
    getCapabilities.mockResolvedValue({ plugins: [PLUGIN] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('我的插件')).toBeTruthy())
    expect(screen.getByText('读文件')).toBeTruthy()
    expect(screen.getByText('读放行范围内的文件')).toBeTruthy()
    // 每一项能力一枚开关（**状态用控件形状表达**）。
    expect(document.querySelectorAll('[role="switch"]').length).toBe(2)
  })

  it('开关的当前态＝**用户放行与否**（必需的那项开着，可选的那项关着）', async () => {
    getCapabilities.mockResolvedValue({ plugins: [PLUGIN] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('我的插件')).toBeTruthy())
    const switches = document.querySelectorAll('[role="switch"]')

    expect(switches[0]?.getAttribute('aria-checked')).toBe('true')
    expect(switches[1]?.getAttribute('aria-checked')).toBe('false')
  })

  it('拨动 ⇒ **落盘**（这一下就是「用户点了一下」）', async () => {
    getCapabilities.mockResolvedValue({ plugins: [PLUGIN] })
    grantCapability.mockResolvedValue({ plugin: 'my-thing', capability: 'net.fetch', granted: true })

    renderScreen()

    await waitFor(() => expect(screen.getByText('我的插件')).toBeTruthy())
    const switches = document.querySelectorAll('[role="switch"]')

    fireEvent.click(switches[1] as HTMLElement)

    await waitFor(() =>
      expect(grantCapability).toHaveBeenCalledWith('my-thing', 'net.fetch', true)
    )
  })

  it('**缺边界**的那项不给（开关是禁用的，理由写在行上）', async () => {
    getCapabilities.mockResolvedValue({
      plugins: [{ ...PLUGIN, granted: { 'fs.read': false, 'net.fetch': false }, ungrantable: ['net.fetch'] }]
    })

    renderScreen()

    await waitFor(() => expect(screen.getByText('我的插件')).toBeTruthy())
    const switches = document.querySelectorAll('[role="switch"]')

    expect(switches[1]?.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('没给边界，不能放行')).toBeTruthy()
  })

  it('一个插件都没装 ⇒ 一句人话，不是一张空卡', async () => {
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('还没有装插件')).toBeTruthy())
  })

  it('这一屏没有可打的格子 —— 所以它不需要草稿层', async () => {
    // 这一屏的交互只有开关（Radix 那颗是 `role="switch"`，不是 input）。
    // 这条是**提醒闸**，不是审美断言：将来真在这屏加一个输入框，它会先红一次，
    // 逼着当场决定那一格属不属于"草稿＋失焦提交"那一族，而不是悄悄退化成每键落库。
    getCapabilities.mockResolvedValue({ plugins: [PLUGIN] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('我的插件')).toBeTruthy())
    expect(document.querySelectorAll('input, textarea')).toHaveLength(0)
  })
})
