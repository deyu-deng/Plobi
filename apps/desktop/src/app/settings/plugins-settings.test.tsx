// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'
import { zh } from '@/i18n/zh'
import type { PluginHubRow } from '@/plobi'

import {
  arrangePlugins,
  assignPluginIcons,
  displayNameOf,
  filterPlugins,
  GENERIC_PLUGIN_ICONS,
  groupPlugins,
  monogramOf,
  pluginGroupOf,
  PluginsSettings,
  pluginStatusOf,
  sortPlugins
} from './plugins-settings'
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
/** 卸载那一路（`DELETE /api/dashboard/agent-plugins/<name>`）。 */
const removePluginFn = vi.hoisted(() => vi.fn())
/** 插件**贡献**的设置段（`/api/slots` 那一侧的结果）：这一屏只拿它算「打开它的设置」。 */
const contributedSections = vi.hoisted(() => vi.fn((): unknown[] => []))

vi.mock('@/plobi', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlobiPluginCapabilities: () => getCapabilities(),
  getPlobiPluginHub: () => getHub(),
  grantPlobiPluginCapability: (...args: unknown[]) => grantCapability(...args),
  installPlobiPlugin: (...args: unknown[]) => installPlugin(...args),
  removePlobiPlugin: (...args: unknown[]) => removePluginFn(...args),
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
    'observability/langfuse',
    'observability/nemo_relay',
    'cron_providers/chronos'
  ].map(name => hubRow({ key: name, name, origin: 'official', category: 'productivity' }))

  const systemRows = [
    'plobi-core',
    'plobi-delegation-guard',
    'security-guidance',
    'disk-cleanup'
  ].map(name => hubRow({ key: name, name, origin: 'system', category: 'core' }))

  const explicitStandalone = ['google_meet', 'teams_pipeline'].map(name =>
    hubRow({ key: name, kind: 'standalone', name, origin: 'official', category: 'productivity' })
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

  return [...builtin, ...systemRows, ...explicitStandalone, ...backend, ...platform, ...providers]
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
  removePluginFn.mockReset()
  contributedSections.mockReset()
  contributedSections.mockReturnValue([])
})

describe('插件那一格的**四组**（判据只看 hub 字段）', () => {
  it('真实清单搬过来是 6 / 44 / 35 / 0 / 4，实验性 0 个就整组不画', () => {
    const grouped = groupPlugins(realHubRows())

    // 纯系统件（plobi-core / plobi-delegation-guard / security-guidance / disk-cleanup）
    // 从「内置」挪进了「系统组件」，所以内置只剩 6 行（4 个真插件 ＋ 2 个显式 standalone）。
    // 24 个 `backend` 是有真实功能的后端插件，仍算「能力与集成」（平台 20 ＋ 后端 24 = 44）。
    expect(grouped.builtin).toHaveLength(6)
    expect(grouped.integrations).toHaveLength(44)
    expect(grouped.providers).toHaveLength(35)
    expect(grouped.experimental).toHaveLength(0)
    expect(grouped.system).toHaveLength(4)
    // 一个都不能丢：五组加起来等于总行数（系统件只是收进折叠组，不是藏起来）。
    const all = Object.values(grouped).flat()
    expect(all).toHaveLength(realHubRows().length)
  })

  it('四组判据互斥：实验性优先、缺省 kind 算独立、非随包的独立插件不落到内置', () => {
    expect(pluginGroupOf(hubRow({ name: 'a' }))).toBe('builtin')
    expect(pluginGroupOf(hubRow({ name: 'b', kind: 'standalone' }))).toBe('builtin')
    // `kind: backend` 不等于系统件：这些是有真实功能的后端插件，留在「能力与集成」。
    expect(pluginGroupOf(hubRow({ name: 'c', kind: 'backend' }))).toBe('integrations')
    expect(pluginGroupOf(hubRow({ name: 'd', kind: 'platform' }))).toBe('integrations')
    expect(pluginGroupOf(hubRow({ name: 'e', kind: 'model-provider' }))).toBe('providers')
    // 装进来的独立插件（`source: user`）按来源判就是实验性的，不再混进「能力与集成」。
    expect(pluginGroupOf(hubRow({ name: 'f', kind: 'standalone', source: 'user' }))).toBe('experimental')
    // 实验性优先：哪怕是模型供应商，挂了 `experimental: true` 也归实验性。
    expect(pluginGroupOf(hubRow({ experimental: true, kind: 'model-provider', name: 'g' }))).toBe('experimental')

    // 系统件完全由 manifest 声明的 origin/category 驱动，零名字白名单。
    expect(pluginGroupOf(hubRow({ name: 'any-sys', origin: 'system' }))).toBe('system')
    expect(pluginGroupOf(hubRow({ name: 'any-core', category: 'core' }))).toBe('system')
    expect(pluginGroupOf(hubRow({ name: 'plobi-core' }))).toBe('builtin')
  })

  it('屏上的组标题带数量，顺序是内置 → 能力与集成 → 模型供应商，实验性 0 个不出现', async () => {
    getHub.mockResolvedValue({ plugins: realHubRows() })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('内置插件（6）')).toBeTruthy())
    expect(screen.getByText('能力与集成（44）')).toBeTruthy()
    expect(screen.getByText('模型供应商（35）')).toBeTruthy()
    // 系统组件排最后、默认收起，但条数照标——用户仍能点开去关。
    expect(screen.getByText('系统组件（4）')).toBeTruthy()
    expect(screen.getByText('默认收起，免得这些系统件把你要找的插件挤下去。')).toBeTruthy()
    // 实验性那一组不出现（按**组标题**判，不按"实验性插件"这四个字——总开关的说明里
    // 本来就有一句"且不是实验性插件"，那是规则说明不是分组）。
    expect(screen.queryByText(/^实验性插件（/)).toBeNull()
    // 「与『模型供应商』设置页共用同一批接入」这句必须写在组说明里（同一批东西的两扇门）。
    expect(screen.getByText('与「模型供应商」设置页共用同一批接入——同一批接入，这里也能改。')).toBeTruthy()

    // 卡片数＝内置 6 ＋ 能力与集成 44（模型供应商与系统组件都默认收起，一张卡都还没摊开）。
    // 50 张插件卡 ＋ 顶上那颗**全局开关**（宿主能力授权，默认关）。
    expect(document.querySelectorAll('[data-slot="settings-row"]')).toHaveLength(51)
  })
})

describe('一张插件一张卡（跟「模型供应商」那一屏同一套壳）', () => {
  it('缩写 ＋ 名字 ＋ 简介 ＋ 一颗开关；开关当前态＝runtime_status', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ description: '日程与待办', key: 'plobi-agenda', name: 'plobi-agenda' }),
        hubRow({ key: 'plobi-diary', name: 'plobi-diary', runtime_status: 'disabled' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    expect(screen.getByText('日程与待办')).toBeTruthy()
    // 第一格不再是首字母方块：清单没给 icon 时按功能域落到 lucide 语义图标
    // （plobi-agenda 命中「日程」⇒ 日历、plobi-diary 命中「日记」⇒ Heart）。
    const agendaIcon = screen.getByTestId('plugin-card-plobi-agenda-icon')
    expect(agendaIcon.querySelector('svg')).toBeTruthy()
    expect(agendaIcon.textContent).not.toContain('PA')
    expect(screen.getByTestId('plugin-card-plobi-diary-icon').querySelector('svg')).toBeTruthy()
    // 状态位写在卡片里（不是 hover title）：已启用 vs 用户在 disabled 集合里关掉的已关闭。
    expect(screen.getByTestId('plugin-status-plobi-agenda').textContent).toContain('已启用')
    expect(screen.getByTestId('plugin-status-plobi-diary').textContent).toContain('已关闭')

    // 全局开关那颗 ＋ 每张卡一颗（能力那一层还没点开）。
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(3)
    expect(cardSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('true')
    expect(cardSwitch('plobi-diary').getAttribute('aria-checked')).toBe('false')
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
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-diary', name: 'plobi-diary' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-diary')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-diary' }))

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

    // 错误挂到**出错那张卡**（带插件名与原因），并告诉用户能重试。
    await waitFor(() =>
      expect(screen.getByTestId('plugin-error-plobi-agenda').textContent).toContain('plobi-agenda 的开关没保存成功：nope')
    )
    expect(screen.getByTestId('plugin-error-plobi-agenda').textContent).toContain('再拨一次重试')
    expect(cardSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('true')
  })
})

describe('装进来的插件卸得掉（`can_remove`）', () => {
  it('展开层给一枚卸载：第一下只换成「确认卸载」，第二下才真删，并让 slot 那册重新取数', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ can_remove: true, key: 'third-party', name: 'third-party' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })
    removePluginFn.mockResolvedValue({ ok: true })

    renderScreen()

    await waitFor(() => expect(cardSwitch('third-party')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'third-party' }))

    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: '卸载这个插件' })))
    // 两段式：第一下只换文案，接口一次都不许调（删的是磁盘上那一棵树）。
    expect(removePluginFn).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '确认卸载' }))

    await waitFor(() => expect(removePluginFn).toHaveBeenCalledWith('third-party'))
    // 删完重新读清单：那一行（连同它供的底栏项／页签）自己就没了。
    await waitFor(() => expect(getHub).toHaveBeenCalledTimes(2))
  })

  it('`can_remove` 没给（随包预置 / 项目里带的）⇒ 展开层里根本不画卸载', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('什么都没声明')).toBeTruthy())
    expect(screen.queryByRole('button', { name: '卸载这个插件' })).toBeNull()
  })
})

describe('模型供应商那一组默认收起、实验性那一组看有没有', () => {
  it('35 张卡不摊开：给一句说明，点「展开」才出卡', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ key: 'plobi-diary', name: 'plobi-diary' }), hubRow({ key: 'anthropic', kind: 'model-provider', name: 'anthropic' })]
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
          key: 'plobi-diary',
          display_name: '工作区日记',
          name: 'plobi-diary',
          workspace_tabs: [
            { id: 'hello', label: '你好插件', order: 70, slot_id: 'workspace/tabs/hello', view: 'plugin:plobi-hello' },
            { id: 'board', order: 10, slot_id: 'workspace/tabs/board', view: 'plugin:plobi-hello' }
          ]
        })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('工作区日记')).toBeTruthy())
    // 这一层只在点开之后画（跟能力那几行同一条规矩）。
    expect(screen.queryByText('工作区页签')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '工作区日记' }))

    await waitFor(() => expect(screen.getByText('工作区页签')).toBeTruthy())
    expect(screen.getByText('你好插件')).toBeTruthy()
    // 缺 `label` ⇒ 回落到插件 display_name（不再裸出内部 id / slot_id）。
    expect(screen.queryByText('board')).toBeNull()
    expect(screen.queryByText('workspace/tabs/board')).toBeNull()
    // 卡片标题 ＋ 页签名各一处。
    expect(screen.getAllByText('工作区日记')).toHaveLength(2)
  })

  it('没有 `workspace_tabs` 的插件**不画空壳**（连那一行小标题都不出现）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-diary', name: 'plobi-diary' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-diary')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-diary' }))

    await waitFor(() => expect(screen.getByText('什么都没声明')).toBeTruthy())
    expect(screen.queryByText('工作区页签')).toBeNull()
  })
})

describe('卡片标题用 `display_name`，技术标识退到副标题', () => {
  it('标题＝清单 display_name；`name` 只留在卡上作技术标识，不再当标题', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ display_name: '日程', key: 'plobi-agenda', name: 'plobi-agenda' })]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    // 开关的可达名字跟着标题走（标题是给人看的那个名字）。
    await waitFor(() => expect(cardSwitch('日程')).toBeTruthy())
    expect(screen.getByText('技术标识 plobi-agenda')).toBeTruthy()
    // 技术标识不再是标题：`plobi-agenda` 只出现在「技术标识 …」那一句里。
    expect(screen.queryByText('plobi-agenda')).toBeNull()
  })
})

describe('清单写 i18n 键，名字按当前语言取', () => {
  it('`display_name` 是 `pluginNames.<键>` 时按字典取名字，屏上不出现生键', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ display_name: 'pluginNames.plobi-agenda', key: 'plobi-agenda', name: 'plobi-agenda' })]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('日程')).toBeTruthy())
    expect(screen.queryByText(/pluginNames\./)).toBeNull()
    expect(screen.getByText('技术标识 plobi-agenda')).toBeTruthy()
  })

  it('字典里没有这一条 ⇒ 退回技术标识 `name`，绝不把键写上屏', () => {
    const row = hubRow({ display_name: 'pluginNames.不存在的那一条', name: 'mystery' })

    expect(displayNameOf(row, zh.pluginNames)).toBe('mystery')
    // 连名字表都没给（老后端只透传明文）也照样退回 name。
    expect(displayNameOf(row)).toBe('mystery')
  })

  it('老清单的明文 `display_name`（第三方插件自带中文名）原样用，不经字典', () => {
    const row = hubRow({ display_name: '某个第三方插件', name: 'third-party' })

    expect(displayNameOf(row, zh.pluginNames)).toBe('某个第三方插件')
  })

  it('搜索也吃解析后的名字：按中文名能搜到写键的那一行', () => {
    const rows = [
      hubRow({ display_name: 'pluginNames.plobi-agenda', name: 'plobi-agenda' }),
      hubRow({ display_name: 'pluginNames.plobi-files', name: 'plobi-files' })
    ]

    expect(filterPlugins(rows, '日程', zh.pluginNames).map(row => row.name)).toEqual(['plobi-agenda'])
    // 键的原文不参与匹配（否则搜「pluginNames」会把整页捞出来）。
    expect(filterPlugins(rows, 'pluginNames', zh.pluginNames)).toHaveLength(0)
  })
})

describe('状态位：四种状态各一句人话，且不靠 hover', () => {
  it('hub 字段 → 四种状态（枚举本身）', () => {
    expect(pluginStatusOf(hubRow({ name: 'a', runtime_status: 'enabled' }))).toBe('enabled')
    expect(pluginStatusOf(hubRow({ name: 'b', runtime_status: 'disabled' }))).toBe('disabled')
    expect(pluginStatusOf(hubRow({ name: 'c', runtime_status: 'inactive' }))).toBe('never')
    expect(pluginStatusOf(hubRow({ name: 'd', runtime_status: 'failed' }))).toBe('failed')
    // 后端给 error 类字面量也归加载失败那一支（不出第五种）。
    expect(pluginStatusOf(hubRow({ name: 'e', runtime_status: 'error' }))).toBe('failed')
  })

  it('屏上四种状态都写出来，且按状态换成不同底色（不只靠文字）', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ key: 'p-enabled', name: 'p-enabled', runtime_status: 'enabled' }),
        hubRow({ key: 'p-disabled', name: 'p-disabled', runtime_status: 'disabled' }),
        hubRow({ key: 'p-never', name: 'p-never', runtime_status: 'inactive' }),
        hubRow({ key: 'p-failed', name: 'p-failed', runtime_status: 'failed' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByTestId('plugin-status-p-enabled')).toBeTruthy())
    expect(screen.getByTestId('plugin-status-p-enabled').textContent).toBe('已启用')
    expect(screen.getByTestId('plugin-status-p-disabled').textContent).toBe('已关闭')
    expect(screen.getByTestId('plugin-status-p-never').textContent).toBe('从未启用')
    expect(screen.getByTestId('plugin-status-p-failed').textContent).toBe('加载失败')

    // 四态各有自己的标记（`data-status` 是底色样式的锚点）。
    const marks = ['enabled', 'disabled', 'never', 'failed'].map(status =>
      screen.getByTestId(`plugin-status-p-${status}`).getAttribute('data-status')
    )

    expect(marks).toEqual(['enabled', 'disabled', 'never', 'failed'])

    const classes = ['p-enabled', 'p-disabled', 'p-never', 'p-failed'].map(id =>
      screen.getByTestId(`plugin-status-${id}`).className
    )

    expect(new Set(classes).size).toBe(4)
  })
})

describe('搜索与排序都在卡片区，且跟「装新插件」的输入框分开', () => {
  it('三字段不区分大小写，空串即全部', () => {
    const rows = [
      hubRow({ display_name: '日程', key: 'plobi-agenda', description: '日程与待办', name: 'plobi-agenda' }),
      hubRow({ display_name: '工作区文件', key: 'plobi-files', description: '文件树', name: 'plobi-files' })
    ]

    expect(filterPlugins(rows, '')).toHaveLength(2)
    expect(filterPlugins(rows, ' AGENDA ').map(row => row.name)).toEqual(['plobi-agenda'])
    expect(filterPlugins(rows, '日程').map(row => row.name)).toEqual(['plobi-agenda'])
    expect(filterPlugins(rows, '文件树').map(row => row.name)).toEqual(['plobi-files'])
    expect(filterPlugins(rows, '不存在')).toHaveLength(0)
  })

  it('排序：默认按 display_name 本地化次序；按状态时已启用在前', () => {
    const rows = [
      hubRow({ display_name: 'bravo', key: 'b', name: 'b', runtime_status: 'inactive' }),
      hubRow({ display_name: 'alpha', key: 'a', name: 'a', runtime_status: 'disabled' }),
      hubRow({ display_name: 'charlie', key: 'c', name: 'c', runtime_status: 'enabled' })
    ]

    expect(sortPlugins(rows, 'name', 'zh').map(row => row.name)).toEqual(['a', 'b', 'c'])
    expect(sortPlugins(rows, 'status', 'zh').map(row => row.name)).toEqual(['c', 'a', 'b'])
    // 先筛再分组、组内排序：搜索词把别的组筛空就只剩命中的那一组。
    const arranged = arrangePlugins(rows, 'char', 'name', 'zh')
    expect(arranged.builtin.map(row => row.name)).toEqual(['c'])
    expect(arranged.providers).toHaveLength(0)
  })

  it('搜索框即时生效，没结果给空态和「清除」，清了就回来', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ display_name: '日程', key: 'plobi-agenda', name: 'plobi-agenda' }),
        hubRow({ display_name: '工作区文件', key: 'plobi-files', name: 'plobi-files' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('日程')).toBeTruthy())
    const box = screen.getByPlaceholderText('搜索插件：名字或说明')
    // 搜索框在卡片区那条独立的过滤条里（不是「装新插件」的地址/路径框）。
    expect(box.closest('[data-testid="plugin-filter-bar"]')).toBeTruthy()

    fireEvent.change(box, { target: { value: '文件' } })
    await waitFor(() => expect(screen.queryByText('日程')).toBeNull())
    expect(screen.getByText('工作区文件')).toBeTruthy()

    fireEvent.change(box, { target: { value: 'zzz' } })
    await waitFor(() => expect(screen.getByText('没有匹配的插件')).toBeTruthy())
    expect(screen.getByText('试试别的关键词，换个说法再搜一次。')).toBeTruthy()

    fireEvent.click(screen.getByText('清除'))
    await waitFor(() => expect(screen.getByText('日程')).toBeTruthy())
    expect(screen.getByText('工作区文件')).toBeTruthy()
  })

  it('点「按状态」，屏上的卡片顺序跟着变（会话内保持）', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ display_name: 'alpha', key: 'a', name: 'a', runtime_status: 'disabled' }),
        hubRow({ display_name: 'bravo', key: 'b', name: 'b', runtime_status: 'inactive' }),
        hubRow({ display_name: 'charlie', key: 'c', name: 'c', runtime_status: 'enabled' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    const order = () =>
      screen
        .getAllByLabelText(/· 打开或关闭这个插件/)
        .map(node => (node.getAttribute('aria-label') ?? '').split(' · ')[0])

    await waitFor(() => expect(order()).toEqual(['alpha', 'bravo', 'charlie']))
    fireEvent.click(screen.getByText('按状态'))
    await waitFor(() => expect(order()).toEqual(['charlie', 'alpha', 'bravo']))
    // 切回按名字，顺序回来（排序状态在本次会话里记着）。
    fireEvent.click(screen.getByText('按名称'))
    await waitFor(() => expect(order()).toEqual(['alpha', 'bravo', 'charlie']))
  })
})

describe('「系统组件」那一组：排最后、默认收起、但不隐藏', () => {
  it('系统件都进去，且只有点开才摊卡片', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({ key: 'plobi-core', name: 'plobi-core', origin: 'system', category: 'core' }),
        hubRow({ key: 'disk-cleanup', name: 'disk-cleanup', origin: 'system', category: 'core' }),
        hubRow({ key: 'plobi-diary', name: 'plobi-diary', origin: 'official', category: 'productivity' })
      ]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByText('系统组件（2）')).toBeTruthy())
    // 默认收起：系统件一张卡都不在屏上，但普通插件照常。
    expect(screen.queryByLabelText('plobi-core · 打开或关闭这个插件')).toBeNull()
    expect(cardSwitch('plobi-diary')).toBeTruthy()

    fireEvent.click(screen.getByText('展开'))

    // 点开就能关——不是藏起来不给操作。
    await waitFor(() => expect(screen.getByLabelText('plobi-core · 打开或关闭这个插件')).toBeTruthy())
    expect(screen.getByLabelText('disk-cleanup · 打开或关闭这个插件')).toBeTruthy()
  })
})

describe('图标兜底：清单 icon → 功能域 → Puzzle，同组不出现超过 3 个连号兜底', () => {
  it('同组里 10 个无 icon 无功能域的行，连号兜底不超过 3 个', () => {
    const rows = Array.from({ length: 10 }, (_, index) => hubRow({ key: `x${index}`, name: `x${index}` }))
    const icons = assignPluginIcons(rows)
    // 每行都必须分到图标，缺一个会让下面的连号统计失真。
    expect(icons.size).toBe(rows.length)
    const sequence = rows.map(row => icons.get(row.key ?? row.name)!)

    let run = 0
    let longest = 0
    let previous: (typeof sequence)[number] | undefined

    for (const icon of sequence) {
      run = icon === previous ? run + 1 : 1
      previous = icon
      longest = Math.max(longest, run)
    }

    expect(longest).toBeLessThanOrEqual(3)
    // 全都还是兜底图标（这些名字没有功能域可判），只是错开成不同形状。
    expect(sequence.every(icon => GENERIC_PLUGIN_ICONS.includes(icon))).toBe(true)
    expect(new Set(sequence).size).toBeGreaterThan(1)
  })

  it('功能域能判出来的不落到兜底（日程 / 文件 / 终端 各一个）', () => {
    const rows = [
      hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' }),
      hubRow({ key: 'plobi-files', name: 'plobi-files' }),
      hubRow({ key: 'plobi-terminal', name: 'plobi-terminal' })
    ]

    const icons = assignPluginIcons(rows)

    expect(icons.has('plobi-agenda')).toBe(true)
    expect(GENERIC_PLUGIN_ICONS.includes(icons.get('plobi-agenda')!)).toBe(false)
    expect(GENERIC_PLUGIN_ICONS.includes(icons.get('plobi-files')!)).toBe(false)
    expect(GENERIC_PLUGIN_ICONS.includes(icons.get('plobi-terminal')!)).toBe(false)
  })
})
