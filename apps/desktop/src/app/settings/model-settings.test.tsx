import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { $connectedDesktopApps, markConnected } from '@/store/desktop-quotas'

// Radix Select calls scrollIntoView on its items when the content opens; jsdom
// doesn't implement it (nor hasPointerCapture / releasePointerCapture), so stub
// them to let the dropdown open in tests.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

const getGlobalModelInfo = vi.fn()
const getGlobalModelOptions = vi.fn()
const getAuxiliaryModels = vi.fn()
const getMoaModels = vi.fn()
const setModelAssignment = vi.fn()
const getRecommendedDefaultModel = vi.fn()
const saveMoaModels = vi.fn()
const setEnvVar = vi.fn()
const getPlobiConfigRecord = vi.fn()
const savePlobiConfig = vi.fn()
const startManualProviderOAuth = vi.fn()

vi.mock('@/plobi', () => ({
  getGlobalModelInfo: () => getGlobalModelInfo(),
  getGlobalModelOptions: () => getGlobalModelOptions(),
  getAuxiliaryModels: () => getAuxiliaryModels(),
  getMoaModels: () => getMoaModels(),
  setModelAssignment: (body: unknown) => setModelAssignment(body),
  getRecommendedDefaultModel: (slug: string) => getRecommendedDefaultModel(slug),
  saveMoaModels: (body: unknown) => saveMoaModels(body),
  setEnvVar: (key: string, value: string) => setEnvVar(key, value),
  getPlobiConfigRecord: () => getPlobiConfigRecord(),
  savePlobiConfig: (config: unknown) => savePlobiConfig(config),
  // The panel calls this on mount/unmount to pin API requests to a profile.
  // The mock factory must export every name the module imports, or vitest
  // throws "No ... export is defined on the mock" for the whole file.
  setApiRequestProfile: () => undefined
}))

vi.mock('@/store/onboarding', () => ({
  startManualProviderOAuth: (slug: string) => startManualProviderOAuth(slug)
}))

beforeEach(() => {
  // The connected-app registry is persisted; a leftover from another test would
  // turn the hub row into a software row behind this test's back.
  $connectedDesktopApps.set({})
  getGlobalModelInfo.mockResolvedValue({ provider: 'nous', model: 'hermes-4' })
  getGlobalModelOptions.mockResolvedValue({
    providers: [
      {
        name: 'Nous',
        slug: 'nous',
        models: ['hermes-4', 'hermes-4-mini'],
        authenticated: true,
        capabilities: { 'hermes-4': { reasoning: true, fast: true } }
      }
    ]
  })
  getAuxiliaryModels.mockResolvedValue({
    main: { provider: 'nous', model: 'hermes-4' },
    tasks: [{ task: 'vision', provider: 'auto', model: '', base_url: '' }]
  })
  getMoaModels.mockResolvedValue(null)
  setModelAssignment.mockResolvedValue({ provider: 'nous', model: 'hermes-4', gateway_tools: [] })
  getRecommendedDefaultModel.mockResolvedValue({ provider: 'nous', model: 'hermes-4', free_tier: null })
  setEnvVar.mockResolvedValue({ ok: true })
  getPlobiConfigRecord.mockResolvedValue({ agent: { reasoning_effort: 'medium', service_tier: 'normal' } })
  savePlobiConfig.mockResolvedValue({ ok: true })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

async function renderModelSettings() {
  const { ModelSettings } = await import('./model-settings')

  // The panel loads config/models through useQuery (react-query), so it needs a
  // client; retry:false keeps a failing query from stalling the assertions.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <ModelSettings />
    </QueryClientProvider>
  )
}

describe('ModelSettings', () => {
  it('loads the current main model and lists configured providers only', async () => {
    await renderModelSettings()

    await waitFor(() => expect(getGlobalModelInfo).toHaveBeenCalled())
    await waitFor(() => expect(getGlobalModelOptions).toHaveBeenCalled())

    // Open the provider Select — only configured providers should be listed.
    const triggers = await screen.findAllByRole('combobox')
    fireEvent.click(triggers[0])

    // "Nous" shows in both the trigger and the open list.
    expect((await screen.findAllByText('Nous')).length).toBeGreaterThan(0)
    expect(screen.queryByText(/DeepSeek/)).toBeNull()
  })

  it('writes the profile default speed (service_tier) when the fast switch is toggled', async () => {
    await renderModelSettings()
    await waitFor(() => expect(getPlobiConfigRecord).toHaveBeenCalled())

    // 页面上不止一个 switch（auto-fallback 那一个跟模型能力无关，一直在），
    // 所以按「速度开关」自己认人，别按 role 抓第一个。
    const fastSwitch = await screen.findByTestId('model-fast-toggle')
    fireEvent.click(fastSwitch)

    await waitFor(() =>
      expect(savePlobiConfig).toHaveBeenCalledWith(
        expect.objectContaining({ agent: expect.objectContaining({ service_tier: 'fast' }) })
      )
    )
  })

  it('hides the reasoning/speed defaults when the main model reports no capabilities', async () => {
    getGlobalModelOptions.mockResolvedValueOnce({
      providers: [
        {
          name: 'Nous',
          slug: 'nous',
          models: ['hermes-4'],
          authenticated: true,
          capabilities: { 'hermes-4': { reasoning: false, fast: false } }
        }
      ]
    })

    await renderModelSettings()
    await waitFor(() => expect(getPlobiConfigRecord).toHaveBeenCalled())

    // 「没有这个能力就别摆这个开关」，不是「页面上一个 switch 都没有」——
    // auto-fallback 那一个不受模型能力支配，跟这条断言无关。
    expect(screen.queryByTestId('model-fast-toggle')).toBeNull()
    expect(screen.queryByTestId('model-reasoning-effort')).toBeNull()
  })

  it('renders the auxiliary task rows', async () => {
    await renderModelSettings()

    expect(await screen.findByText('Vision')).toBeTruthy()
    expect(screen.getAllByText('auto · use main model').length).toBeGreaterThan(0)
  })

  it('assigns an auxiliary task to the main model via setModelAssignment', async () => {
    await renderModelSettings()

    // One "Set to main" button per task slot; the first is Vision.
    const setToMainButtons = await screen.findAllByRole('button', { name: 'Set to main' })
    fireEvent.click(setToMainButtons[0])

    await waitFor(() =>
      expect(setModelAssignment).toHaveBeenCalledWith({
        model: 'hermes-4',
        provider: 'nous',
        scope: 'auxiliary',
        task: 'vision'
      })
    )
  })

  it('warns when a main switch leaves auxiliary tasks pinned to another provider', async () => {
    setModelAssignment.mockResolvedValueOnce({
      provider: 'openrouter',
      model: 'anthropic/claude-opus-4.7',
      gateway_tools: [],
      stale_aux: [{ task: 'compression', provider: 'nous', model: 'hermes-4' }]
    })

    await renderModelSettings()
    await waitFor(() => expect(getGlobalModelInfo).toHaveBeenCalled())

    const applyButton = await screen.findByRole('button', { name: 'Apply' })
    fireEvent.click(applyButton)

    // The switch-time notice names the pinned provider and offers a reset.
    expect(await screen.findByText(/still run on/)).toBeTruthy()
    expect(screen.getByText('nous')).toBeTruthy()
  })

  it('shows a persistent banner when a loaded aux slot mismatches the main provider', async () => {
    getAuxiliaryModels.mockResolvedValueOnce({
      main: { provider: 'nous', model: 'hermes-4' },
      tasks: [{ task: 'curator', provider: 'openrouter', model: 'anthropic/claude-opus-4.7', base_url: '' }]
    })

    await renderModelSettings()

    // Banner present on load, no switch required.
    expect(await screen.findByText(/still run on/)).toBeTruthy()
  })

  it('saves the software name as the main provider, never the hub slug', async () => {
    // 网关那几行一行一个软件 ⇒ 存进配置的是**软件名**（`workbuddy`），不是网关的
    // 机器标识（主人 11-17 18:5x：「bezel 是内部名称……provider 下面适配的是一个
    // 一个软件名，而不是 bezel」）。这一条正是把机器标识写进用户配置的那道口子。
    markConnected({ id: 'workbuddy', models: ['hy3'], name: 'WorkBuddy' })
    getGlobalModelInfo.mockResolvedValue({ provider: 'workbuddy', model: 'workbuddy/hy3' })
    getGlobalModelOptions.mockResolvedValue({
      providers: [
        {
          name: 'WorkBuddy',
          slug: 'workbuddy',
          models: ['workbuddy/hy3'],
          authenticated: true,
          capabilities: { 'workbuddy/hy3': { reasoning: true, fast: true } }
        }
      ]
    })
    setModelAssignment.mockResolvedValue({
      provider: 'workbuddy',
      model: 'workbuddy/hy3',
      gateway_tools: []
    })

    await renderModelSettings()
    await waitFor(() => expect(getGlobalModelInfo).toHaveBeenCalled())

    const applyButton = await screen.findByRole('button', { name: 'Apply' })
    fireEvent.click(applyButton)

    await waitFor(() =>
      expect(setModelAssignment).toHaveBeenCalledWith({
        model: 'workbuddy/hy3',
        provider: 'workbuddy',
        scope: 'main'
      })
    )
    // And the hub's machine id is nowhere in what was written.
    expect(JSON.stringify(setModelAssignment.mock.calls)).not.toContain('bezel')
  })
})
