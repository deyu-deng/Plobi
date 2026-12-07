// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'
import type { PluginHubRow } from '@/plobi'

import { groupPlugins, monogramOf, pluginGroupOf, PluginsSettings } from './plugins-settings'
import type { SettingsView } from './types'

/**
 * 设置屏**「插件」那一格**（`Docs/specs/settings-card-system.md`、用户 12-04 的改法）。
 *
 * 判据钉的是**关系式**：
 *
 * ① **四组具名、顺序固定、判据只看 hub 字段**（内置 / 能力与集成 / 模型供应商 / 实验性），
 *    真实清单搬过来必须是 **10 / 44 / 35 / 0**——实验性当前 0 个就整组不画；
 * ② **一张插件一张 `ConfigCard`**（跟「模型供应商」那一屏同一套壳：缩写 ＋ 名字 ＋ 一行
 *    简介 ＋ 一颗开关），`ListRow` 只在**点开之后**那一层当能力行用；
 * ③ 开关的当前态＝`runtime_status === 'enabled'`，拨动 ⇒ **落盘**（`setPlobiPluginEnabled`），
 *    并且要让全应用那册 slot 重新取数（插件供的设置段／底栏项跟着消失）；
 * ④ 插件自己那段设置不再占导航一格，入口挂在它那张卡里（`config:<段 id>`）；
 * ⑤ 模型供应商那一组**默认收起**（35 张卡摊开会把上面两组挤到看不见）。
 */

const getCapabilities = vi.hoisted(() => vi.fn())
const getHub = vi.hoisted(() => vi.fn())
const setEnabled = vi.hoisted(() => vi.fn())
const rescan = vi.hoisted(() => vi.fn())
const grantCapability = vi.hoisted(() => vi.fn())
const installPlugin = vi.hoisted(() => vi.fn())
/** 插件**贡献**的设置段（`/api/slots` 那一侧的结果）：这一屏只拿它算「打开它的设置」。 */
const contributedSections = vi.hoisted(() => vi.fn((): unknown[] => []))

vi.mock('@/plobi', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlobiPluginCapabilities: () => getCapabilities(),
  getPlobiPluginHub: () => getHub(),
  grantPlobiPluginCapability: (...args: unknown[]) => grantCapability(...args),
  installPlobiPlugin: (...args: unknown[]) => installPlugin(...args),
  rescanPlobiPlugins: () => rescan(),
  setPlobiPluginEnabled: (...args: unknown[]) => setEnabled(...args)
}))

vi.mock('@/app/shell/slot-registry', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  settingsSectionsFor: () => contributedSections()
}))

/** hub 的一行：默认随包、独立、开着（各用例只写自己要改的那几格）。 */
function hubRow(over: Partial<PluginHubRow> & { name: string }): PluginHubRow {
  return {
    description: `${over.name} 的一句话`,
    // 界面标题用的中文名（真实那一份由清单 `display_name` 给，这里跟 name 走）。
    display_name: over.name,
    runtime_status: 'enabled',
    source: 'bundled',
    version: '1.0.0',
    ...over
  }
}

/**
 * **真实清单那一份**（`plugins/` 两级 97 份 yaml，8 个 memory 插件不进 hub ⇒ 89 行）：
 * 内置 10（含 `google_meet` / `teams_pipeline` 显式 `kind: standalone` 与 8 个缺省 kind）、
 * 后端 24、平台 20（这两类合起来 44 归「能力与集成」）、模型供应商 35、实验性 0。
 */
function realHubRows(): PluginHubRow[] {
  const builtin = [
    'plobi-agenda',
    'plobi-core',
    'plobi-delegation-guard',
    'security-guidance',
    'disk-cleanup',
    'observability/langfuse',
    'observability/nemo_relay',
    'cron_providers/chronos'
  ].map(name => hubRow({ key: name, name }))

  const explicitStandalone = ['google_meet', 'teams_pipeline'].map(name =>
    hubRow({ key: name, kind: 'standalone', name })
  )

  const backend = Array.from({ length: 24 }, (_, index) =>
    hubRow({ key: `backend/b${index}`, kind: 'backend', name: `backend_b${index}` })
  )

  const platform = Array.from({ length: 20 }, (_, index) =>
    hubRow({ key: `platform/p${index}`, kind: 'platform', name: `platform_p${index}` })
  )

  const providers = Array.from({ length: 35 }, (_, index) =>
    hubRow({ key: `model-providers/m${index}`, kind: 'model-provider', name: `provider_m${index}` })
  )

  return [...builtin, ...explicitStandalone, ...backend, ...platform, ...providers]
}

const CAPABILITY = {
  key: 'plobi-agenda',
  name: 'plobi-agenda',
  version: '1.0.0',
  permissions: ['fs.read'],
  optional_permissions: ['net.fetch'],
  limits: { fs: { paths: ['/tmp/**'] }, net: { hosts: ['api.example.com'] } },
  granted: { 'fs.read': true, 'net.fetch': false },
  revoked: [],
  ungrantable: []
}

function renderScreen(props: { mode?: 'installed' | 'market'; onOpenView?: (next: SettingsView) => void } = {}) {
  // 启停那一拨要让全应用那册 slot 重新取数（`['plobi-slots']`）⇒ 这一屏得挂在
  // QueryClientProvider 下面，跟应用根部（`bootstrap-app.tsx`）同一个前提。
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider
        // 配置里带上语言（provider 会在配置回来后**按配置**定语言，测试要的是中文那一版）。
        configClient={{
          getConfig: async () => ({ display: { language: 'zh' } }),
          saveConfig: async () => ({ ok: true })
        }}
        initialLocale="zh"
      >
        <PluginsSettings mode={props.mode} onOpenView={props.onOpenView} />
      </I18nProvider>
    </QueryClientProvider>
  )
}

/** 卡片那颗开关的可达名字（`名字 · 打开或关闭这个插件`）。 */
function cardSwitch(name: string) {
  return screen.getByLabelText(`${name} · 打开或关闭这个插件`)
}

afterEach(() => {
  cleanup()
  getHub.mockReset()
  getCapabilities.mockReset()
  setEnabled.mockReset()
  rescan.mockReset()
  grantCapability.mockReset()
  installPlugin.mockReset()
  contributedSections.mockReset()
  contributedSections.mockReturnValue([])
})

describe('插件那一格的**四组**（判据只看 hub 字段）', () => {
  it('真实清单搬过来是 10 / 44 / 35 / 0，实验性 0 个就整组不画', () => {
    const grouped = groupPlugins(realHubRows())

    expect(grouped.builtin).toHaveLength(10)
    expect(grouped.integrations).toHaveLength(44)
    expect(grouped.providers).toHaveLength(35)
    expect(grouped.experimental).toHaveLength(0)
  })

  it('四组判据互斥：实验性优先、缺省 kind 算独立、非随包的独立插件不落到内置', () => {
    expect(pluginGroupOf(hubRow({ name: 'a' }))).toBe('builtin')
    expect(pluginGroupOf(hubRow({ name: 'b', kind: 'standalone' }))).toBe('builtin')
    expect(pluginGroupOf(hubRow({ name: 'c', kind: 'backend' }))).toBe('integrations')
    expect(pluginGroupOf(hubRow({ name: 'd', kind: 'platform' }))).toBe('integrations')
    expect(pluginGroupOf(hubRow({ name: 'e', kind: 'model-provider' }))).toBe('providers')
    // 装进来的独立插件（`source: user`）按来源判就是实验性的，不再混进「能力与集成」。
    expect(pluginGroupOf(hubRow({ name: 'f', kind: 'standalone', source: 'user' }))).toBe('experimental')
    // 实验性优先：哪怕是模型供应商，挂了 `experimental: true` 也归实验性。
    expect(pluginGroupOf(hubRow({ experimental: true, kind: 'model-provider', name: 'g' }))).toBe('experimental')
  })

  it('屏上的组标题带数量，顺序是内置 → 能力与集成 → 模型供应商，实验性 0 个不出现', async () => {
    getHub.mockResolvedValue({ plugins: realHubRows() })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('内置插件（10）')).toBeTruthy())
    expect(screen.getByText('能力与集成（44）')).toBeTruthy()
    expect(screen.getByText('模型供应商（35）')).toBeTruthy()
    // 实验性那一组不出现（按**组标题**判，不按"实验性插件"这四个字——总开关的说明里
    // 本来就有一句"且不是实验性插件"，那是规则说明不是分组）。
    expect(screen.queryByText(/^实验性插件（/)).toBeNull()
    // 「与『模型供应商』设置页共用同一批接入」这句必须写在组说明里（同一批东西的两扇门）。
    expect(screen.getByText('与「模型供应商」设置页共用同一批接入——同一批接入，这里也能改。')).toBeTruthy()

    // 卡片数＝内置 10 ＋ 能力与集成 44（模型供应商默认收起，一张卡都还没摊开）。
    // 54 张插件卡 ＋ 顶上那颗**全局开关**（宿主能力授权，默认关）。
    expect(document.querySelectorAll('[data-slot="settings-row"]')).toHaveLength(55)
  })
})

describe('一张插件一张卡（跟「模型供应商」那一屏同一套壳）', () => {
  it('缩写 ＋ 名字 ＋ 简介 ＋ 一颗开关；开关当前态＝runtime_status', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ description: '日程与待办', key: 'plobi-agenda', name: 'plobi-agenda' }),
        hubRow({ key: 'disk-cleanup', name: 'disk-cleanup', runtime_status: 'disabled' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    expect(screen.getByText('日程与待办')).toBeTruthy()
    // 第一格退路：名字首段 ＋ 第二段首字母（plobi-agenda ⇒ PA、disk-cleanup ⇒ DC）。
    expect(screen.getByTestId('plugin-card-plobi-agenda-icon').textContent).toContain('PA')
    expect(screen.getByTestId('plugin-card-disk-cleanup-icon').textContent).toContain('DC')

    // 全局开关那颗 ＋ 每张卡一颗（能力那一层还没点开）。
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(3)
    expect(cardSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('true')
    expect(cardSwitch('disk-cleanup').getAttribute('aria-checked')).toBe('false')
  })

  it('点开那一层才放能力清单（`ListRow` 只活在这一层）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [CAPABILITY] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    // 点开之前：能力那一格一个字都不在屏上。
    expect(screen.queryByText('读文件')).toBeNull()
    // 全局开关＋卡片那颗。
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('读文件')).toBeTruthy())
    // 能力行前面挂"只读／写"的标注，后面才是它自己的说明。
    expect(screen.getByText(/只读 · 读放行范围内的文件/)).toBeTruthy()
    expect(screen.getByText('联网')).toBeTruthy()
    // 全局那颗 ＋ 卡片那颗 ＋ 单插件授权那颗 ＋ 能力那两颗。
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(5)
  })

  it('没有能力声明的插件，点开说一句「什么都没声明」', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'disk-cleanup', name: 'disk-cleanup' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('disk-cleanup')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'disk-cleanup' }))

    await waitFor(() => expect(screen.getByText('什么都没声明')).toBeTruthy())
  })

  it('插件自己那段设置的入口挂在它那张卡里，点了换到 `config:<段 id>`', async () => {
    contributedSections.mockReturnValue([
      { id: 'plobi-agenda', label: '日程', order: 60, providedBy: 'plobi-agenda' }
    ])
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })
    const onOpenView = vi.fn()

    renderScreen({ onOpenView })

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('打开它的设置')).toBeTruthy())
    fireEvent.click(screen.getByText('打开它的设置'))

    expect(onOpenView).toHaveBeenCalledWith('config:plobi-agenda')
  })
})

describe('开关拨的是插件本体', () => {
  it('拨一下：屏上先变、落盘、再把 slot 那册重新取数', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })
    setEnabled.mockResolvedValue({ ok: true })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(cardSwitch('plobi-agenda'))

    // 乐观：不等网络回来就画成"关"。
    expect(cardSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('false')

    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith('plobi-agenda', false))
    // 落盘之后重新读一遍清单（插件供的设置段／底栏项跟着走）。
    await waitFor(() => expect(getHub).toHaveBeenCalledTimes(2))
  })

  it('没存住 ⇒ 拉回真值并说一句', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })
    setEnabled.mockRejectedValue(new Error('nope'))

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(cardSwitch('plobi-agenda'))

    await waitFor(() => expect(screen.getByText('这一下没存住')).toBeTruthy())
    expect(cardSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('true')
  })
})

describe('模型供应商那一组默认收起、实验性那一组看有没有', () => {
  it('35 张卡不摊开：给一句说明，点「展开」才出卡', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ key: 'plobi-core', name: 'plobi-core' }), hubRow({ key: 'anthropic', kind: 'model-provider', name: 'anthropic' })]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('模型供应商（1）')).toBeTruthy())
    expect(screen.getByText('默认收起，免得一地卡片把上面两组挤到看不见。')).toBeTruthy()
    expect(screen.queryByLabelText('anthropic · 打开或关闭这个插件')).toBeNull()

    fireEvent.click(screen.getByText('展开'))

    await waitFor(() => expect(screen.getByLabelText('anthropic · 打开或关闭这个插件')).toBeTruthy())
  })

  it('有 experimental 的行才画实验性那一组，并给它一枚「实验」徽章', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ experimental: true, key: 'rough', name: 'rough-edge' })]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('实验性插件（1）')).toBeTruthy())
    expect(screen.getByText('实验')).toBeTruthy()
    expect(screen.queryByText(/内置插件/)).toBeNull()
  })
})

describe('一个插件都没装', () => {
  it('一句人话，不是一张空卡', async () => {
    getHub.mockResolvedValue({ plugins: [] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('还没有装插件')).toBeTruthy())
    // 一张插件卡都没有 ⇒ 屏上只剩顶上那颗全局开关。
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(1)
  })
})

describe('缩写退路', () => {
  it('单段名字取首字母，多段取前两段首字母', () => {
    expect(monogramOf('deepseek')).toBe('D')
    expect(monogramOf('plobi-agenda')).toBe('PA')
    expect(monogramOf('observability/nemo_relay')).toBe('ON')
  })
})

describe('每张卡能看见它往工作区页签里放的那几格（hub 的 `workspace_tabs`）', () => {
  it('点开那一层列出页签名字；缺 `label` 的回落到 `id`', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({
          key: 'plobi-hello',
          name: 'plobi-hello',
          workspace_tabs: [
            { id: 'hello', label: '你好插件', order: 70, slot_id: 'workspace/tabs/hello', view: 'plugin:plobi-hello' },
            { id: 'board', order: 10, slot_id: 'workspace/tabs/board', view: 'plugin:plobi-hello' }
          ]
        })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-hello')).toBeTruthy())
    // 这一层只在点开之后画（跟能力那几行同一条规矩）。
    expect(screen.queryByText('工作区页签')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'plobi-hello' }))

    await waitFor(() => expect(screen.getByText('工作区页签')).toBeTruthy())
    expect(screen.getByText('你好插件')).toBeTruthy()
    // 缺 `label` ⇒ 回落到 `id`（不让用户看见一行空白）。
    expect(screen.getByText('board')).toBeTruthy()
  })

  it('没有 `workspace_tabs` 的插件**不画空壳**（连那一行小标题都不出现）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'disk-cleanup', name: 'disk-cleanup' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('disk-cleanup')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'disk-cleanup' }))

    await waitFor(() => expect(screen.getByText('什么都没声明')).toBeTruthy())
    expect(screen.queryByText('工作区页签')).toBeNull()
  })
})
