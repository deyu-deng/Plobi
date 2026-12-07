// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recordPluginBridgeDenial, resetPluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { I18nProvider } from '@/i18n/context'
import type { PluginHubRow } from '@/plobi'

import { PluginsSettings } from './plugins-settings'

/**
 * 设置页上**跟授权接线有关的三样东西**（P2 第四刀第 4 段）：
 *
 * ① 顶上那颗**全局开关**（`允许插件界面调用宿主能力`）——读的是授权表那一层的
 *    `enabled`，拨一下调 `setEnabled`；开／关两种状态底下那句说明是**两句不同的话**
 *    （关着写"一律拒，只读也一样"，不能让人以为只拦写类）；
 * ② 每张卡点开之后「它声明的能力」——名单取自**hub 那一行**的 `permissions` ＋
 *    `optional_permissions`（不是 `/api/plugin-capabilities` 那份运行时清单），
 *    每项前面标「只读」或「写」，一项写类都没声明时补一句"写类未声明，不开"；
 * ③ 同一张卡里的「最近被拒」——取桥那边的内存 ring buffer，**没记录整块不画**，
 *    最多三行，多出来的折成一句"另有 N 条"。
 *
 * 这一格刻意 **mock 掉 `plugin-grant-context`**：Provider 自己要用 react-query 拉
 * hub 与 config，那些在 `plugin-grant.test.ts` / `plugin-grant-context.tsx` 那一层
 * 已经钉过；这里只关心"设置页拿到 `enabled` 与 `setEnabled` 之后怎么画怎么拨"。
 */

const getCapabilities = vi.hoisted(() => vi.fn())
const getHub = vi.hoisted(() => vi.fn())
const setPluginEnabled = vi.hoisted(() => vi.fn())
const rescan = vi.hoisted(() => vi.fn())
const grantCapability = vi.hoisted(() => vi.fn())
const installPlugin = vi.hoisted(() => vi.fn())
const contributedSections = vi.hoisted(() => vi.fn((): unknown[] => []))

/** 授权表那一层给出去的那份（用例里改 `enabled`，`setEnabled` 是 spy）。 */
/** 后端算好的内容指纹（批准记录要跟它比对过才算数）。 */
const FP = 'fp-1'

const grant = vi.hoisted(() => ({
  approved: new Map<string, { approved: boolean; fingerprint: string }>(),
  enabled: false,
  fingerprints: new Map<string, string>(),
  input: { enabled: false },
  setApproved: vi.fn(async (_dir: string, _next: boolean) => true),
  setEnabled: vi.fn(async () => {}),
  table: new Map()
}))

vi.mock('@/app/shell/plugin-grant-context', () => ({
  usePluginGrantContext: () => grant
}))

vi.mock('@/plobi', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlobiPluginCapabilities: () => getCapabilities(),
  getPlobiPluginHub: () => getHub(),
  grantPlobiPluginCapability: (...args: unknown[]) => grantCapability(...args),
  installPlobiPlugin: (...args: unknown[]) => installPlugin(...args),
  rescanPlobiPlugins: () => rescan(),
  setPlobiPluginEnabled: (...args: unknown[]) => setPluginEnabled(...args)
}))

vi.mock('@/app/shell/slot-registry', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  settingsSectionsFor: () => contributedSections()
}))

function hubRow(over: Partial<PluginHubRow> & { name: string }): PluginHubRow {
  return {
    description: `${over.name} 的一句话`,
    // 界面标题用的中文名（真实那一份由清单 `display_name` 给，这里跟 name 走）。
    display_name: over.name,
    // 后端算好的内容指纹：批准记录要跟它比对过才算数（缺了就等于没批）。
    fingerprint: FP,
    runtime_status: 'enabled',
    source: 'bundled',
    version: '1.0.0',
    ...over
  }
}

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider
        configClient={{
          getConfig: async () => ({ display: { language: 'zh' } }),
          saveConfig: async () => ({ ok: true })
        }}
        initialLocale="zh"
      >
        <PluginsSettings />
      </I18nProvider>
    </QueryClientProvider>
  )
}

/** 卡片那颗开关（`名字 · 打开或关闭这个插件`）与全局那颗（`宿主能力授权 · …`）。 */
function cardSwitch(name: string) {
  return screen.getByLabelText(`${name} · 打开或关闭这个插件`)
}

function approveSwitch(name: string) {
  return screen.getByLabelText(`${name} · 允许此插件调用宿主能力`) as HTMLElement
}

function bridgeSwitch() {
  // 全局开关是屏上**第一颗**开关（它自己那一组在最上面），`testId` 只落在图标上，
  // 所以按行取（`settings-row`）再往下找那颗开关。
  const row = screen.getAllByText('宿主能力授权')[0].closest('[data-slot="settings-row"]')

  return (row ?? document.body).querySelector('[role="switch"]') as HTMLElement
}

beforeEach(() => {
  resetPluginBridgeDenials()
  grant.approved = new Map()
  grant.enabled = false
  grant.setApproved = vi.fn(async (_dir: string, _next: boolean) => true)
  grant.setEnabled = vi.fn(async () => {})
})

afterEach(() => {
  cleanup()
  getHub.mockReset()
  getCapabilities.mockReset()
  setPluginEnabled.mockReset()
  rescan.mockReset()
  grantCapability.mockReset()
  installPlugin.mockReset()
  contributedSections.mockReset()
  contributedSections.mockReturnValue([])
  resetPluginBridgeDenials()
})

describe('全局开关（默认关）', () => {
  it('默认关：开关画成关，说明写的是"一律拒，只读也一样"（不是只拦写类）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(bridgeSwitch()).toBeTruthy())
    expect(bridgeSwitch().getAttribute('aria-checked')).toBe('false')
    // 关着：卡片那一行说的是"一律拒，只读也一样"；组说明只有那一段（讲规则，不随状态变）。
    expect(screen.getByText('总闸关着：所有插件一律拒，只读也一样。')).toBeTruthy()
    expect(screen.getAllByText(/这是总闸，默认关闭/).length).toBeGreaterThan(0)
  })

  it('打开之后：开关画成开，说明换成逐条判定的那句', async () => {
    grant.enabled = true
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(bridgeSwitch()).toBeTruthy())
    expect(bridgeSwitch().getAttribute('aria-checked')).toBe('true')
    // 组说明写着"这是总闸"，且不再出现"总闸关着"那一句。
    expect(screen.getAllByText(/这是总闸，默认关闭/).length).toBeGreaterThan(0)
    expect(screen.queryByText('总闸关着：所有插件一律拒，只读也一样。')).toBeNull()
  })

  it('拨一下只调授权表那层的 setEnabled（持久化不在这张屏里做）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(bridgeSwitch()).toBeTruthy())
    fireEvent.click(bridgeSwitch())

    await waitFor(() => expect(grant.setEnabled).toHaveBeenCalledWith(true))
    // 插件本体那颗开关没被顺手拨（两件事不混）。
    expect(setPluginEnabled).not.toHaveBeenCalled()
  })
})

describe('卡片里的「它声明的能力」', () => {
  it('名单来自 hub 的 permissions ＋ optional_permissions，读写分别标注', async () => {
    getHub.mockResolvedValue({
      plugins: [
        hubRow({
          key: 'plobi-agenda',
          name: 'plobi-agenda',
          optional_permissions: ['net.fetch'],
          permissions: ['fs.read', 'fs.write']
        })
      ]
    })
    // 运行时那份清单跟 hub 不一致：名单**必须**以 hub 为准（这里给一份故意不同的）。
    getCapabilities.mockResolvedValue({
      plugins: [
        {
          granted: { 'fs.read': true },
          key: 'plobi-agenda',
          limits: {},
          name: 'plobi-agenda',
          optional_permissions: [],
          permissions: ['config.read'],
          revoked: [],
          ungrantable: [],
          version: '1.0.0'
        }
      ]
    })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('读文件')).toBeTruthy())
    // 标注跟在能力名那一行：只读一项、写类两项（运行时清单里没有它们的说明 ⇒ 只标"写"）。
    expect(screen.getAllByText('只读')).toHaveLength(1)
    expect(screen.getAllByText('写')).toHaveLength(2)
    expect(screen.getByText('写文件')).toBeTruthy()
    expect(screen.getByText('联网')).toBeTruthy()
    // hub 没声明的那个只读能力不画（`config.read` 只在运行时清单里）。
    expect(screen.queryByText('读配置')).toBeNull()
    // 声明了写类 ⇒ 不补"写类未声明"那句。
    expect(screen.queryByText('写类未声明，不开')).toBeNull()
  })

  it('只声明了只读能力时，补一句「写类未声明，不开」', async () => {
    getHub.mockResolvedValue({
      plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda', permissions: ['fs.read'] })]
    })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('写类未声明，不开')).toBeTruthy())
    expect(screen.getByText('读文件')).toBeTruthy()
    expect(screen.getAllByText('只读')).toHaveLength(1)
    expect(screen.queryByText('写')).toBeNull()
  })
})

describe('卡片里的「最近被拒」', () => {
  it('没记录就整块不画（连标题都不出现）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('什么都没声明')).toBeTruthy())
    expect(screen.queryByText('最近被拒')).toBeNull()
  })

  it('有记录时只摆这个插件的，最近的在上；多的折成「另有 N 条」', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    for (let index = 0; index < 5; index += 1) {
      recordPluginBridgeDenial({
        at: 1_700_000_000_000 + index,
        code: 'capability_not_declared',
        plugin: 'plobi-agenda',
        request: `fs.write#${index}`
      })
    }

    recordPluginBridgeDenial({
      at: 1_700_000_000_100,
      code: 'bridge_disabled',
      plugin: 'plobi-core',
      request: 'net.fetch'
    })

    renderScreen()

    await waitFor(() => expect(cardSwitch('plobi-agenda')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(screen.getByText('最近被拒')).toBeTruthy())
    // 最近三条（#4 最新，倒序摆）＋ 剩下两条折成一句。
    expect(
      screen.getByText('fs.write#4 · capability_not_declared')
    ).toBeTruthy()
    expect(screen.getByText('fs.write#3 · capability_not_declared')).toBeTruthy()
    expect(screen.getByText('fs.write#2 · capability_not_declared')).toBeTruthy()
    expect(screen.queryByText('fs.write#1 · capability_not_declared')).toBeNull()
    expect(screen.getByText('另有 2 条')).toBeTruthy()
    // 别的插件的记录不混进来。
    expect(screen.queryByText('net.fetch · bridge_disabled')).toBeNull()
  })
})

describe('单插件授权开关（第二层）', () => {
  it('默认关：画成关；拨一下调 setApproved(name, true)', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByRole('button', { name: 'plobi-agenda' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(approveSwitch('plobi-agenda')).toBeTruthy())
    expect(approveSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('false')

    fireEvent.click(approveSwitch('plobi-agenda'))

    await waitFor(() => expect(grant.setApproved).toHaveBeenCalledWith('plobi-agenda', true))
  })

  it('已批准：画成开（授权表里的键是 `grantKeyOf` 的规范键，指纹与 hub 那行一致）', async () => {
    grant.approved = new Map([['plobi-agenda', { approved: true, fingerprint: FP }]])
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByRole('button', { name: 'plobi-agenda' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(approveSwitch('plobi-agenda').getAttribute('aria-checked')).toBe('true'))
  })

  it('实验性插件：开关置灰，并说明即使批准也不放行写类', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ experimental: true, key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByRole('button', { name: 'plobi-agenda' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(approveSwitch('plobi-agenda')).toBeTruthy())
    expect((approveSwitch('plobi-agenda') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('实验性由来源判定：非官方预置的插件即使批准，也不放行写类能力。')).toBeTruthy()
  })

  it('总闸关着：插件开关仍可操作，但明说授权不生效（不静默禁用）', async () => {
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByRole('button', { name: 'plobi-agenda' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(approveSwitch('plobi-agenda')).toBeTruthy())
    expect((approveSwitch('plobi-agenda') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getAllByText('当前总闸关闭，这条授权暂不生效。').length).toBeGreaterThan(0)
  })

  it('总闸开着：不再挂那句总闸提示', async () => {
    grant.enabled = true
    getHub.mockResolvedValue({ plugins: [hubRow({ key: 'plobi-agenda', name: 'plobi-agenda' })] })
    getCapabilities.mockResolvedValue({ plugins: [] })

    renderScreen()

    await waitFor(() => expect(screen.getByRole('button', { name: 'plobi-agenda' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'plobi-agenda' }))

    await waitFor(() => expect(approveSwitch('plobi-agenda')).toBeTruthy())
    expect(screen.queryByText('当前总闸关闭，这条授权暂不生效。')).toBeNull()
  })
})
