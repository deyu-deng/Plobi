import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DevicesSettings } from './devices-settings'

// 设备面板只认 `devices.*` 那四只 RPC 手；socket 不在这里开，面板拿到的请求函数由用例喂。
const request = vi.fn()

vi.mock('@/store/gateway', () => ({
  activeGateway: () => ({ connectionState: 'open', request }),
  ensureActiveGatewayOpen: () => Promise.resolve(null)
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      common: {
        loading: 'Loading…',
        copy: 'Copy',
        copied: 'Copied',
        copyFailed: 'Copy failed',
        failed: 'Failed'
      },
      settings: {
        // 12-07：屏名对齐左导航那一格（真字典里是 settings.nav.devices），mock 补上。
        nav: { devices: 'Connected devices' },
        devices: {
          title: 'Connected devices',
          description: 'Paired devices can mirror config.',
          empty: 'No devices yet',
          emptyHint: 'A device shows up here once it is paired.',
          pair: 'Pair',
          pairing: 'Pairing…',
          paired: 'Paired',
          unpaired: 'Not paired',
          tokenTitle: 'Pairing token',
          tokenHint: 'Enter this token on the other device.',
          tokenInput: 'Token from the other device',
          tokenInputPlaceholder: 'Leave empty to mint one here',
          tokenInputHint: 'Paste the token the other device minted, or leave it empty.',
          sync: 'Sync now',
          syncing: 'Syncing…',
          synced: 'Synced: both sides agree on the same config entries.',
          scopesTitle: 'Allowed to sync',
          scopesHint: 'Whatever is off never leaves this machine.',
          scopeAgentConfig: 'Agent config',
          scopeChatHistory: 'Chat history',
          scopeMemorySummary: 'Memory summary',
          lastSeen: (when: string) => `Last seen ${when}`,
          neverSeen: 'Never connected',
          loadFailed: 'Could not read the device list',
          actionFailed: 'That step did not go through',
          retry: 'Retry'
        }
      }
    }
  })
}))

const device = (over: Partial<Record<string, unknown>> = {}) => ({
  device_id: 'dev-a',
  name: 'Studio',
  platform: 'darwin',
  host: '10.0.0.9',
  port: 22,
  user: 'ciel',
  app_version: '0.3.6',
  schema: 4,
  paired_at: 1_760_000_000,
  last_seen_at: 1_760_000_500,
  token_fingerprint: '',
  scopes: { agent_config: false, chat_history: false, memory_summary: false },
  paired: false,
  ...over
})

const listWith = (devices: unknown[], scopes: string[] = ['agent_config', 'chat_history', 'memory_summary']) =>
  Promise.resolve({ devices, scopes })

describe('DevicesSettings', () => {
  beforeEach(() => {
    request.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    delete (window as { plobiDesktop?: unknown }).plobiDesktop
  })

  it('shows a pairing button for an unpaired device and surfaces the token exactly once', async () => {
    request.mockImplementationOnce(() => listWith([device()]))
    request.mockImplementationOnce(() =>
      Promise.resolve({
        device: device({ paired: true, token_fingerprint: 'fp:abcd' }),
        pairing_token: 'tok-once'
      })
    )
    request.mockImplementationOnce(() => listWith([device({ paired: true, token_fingerprint: 'fp:abcd' })]))

    render(<DevicesSettings />)

    await waitFor(() => expect(screen.getByText('Studio')).toBeTruthy())
    expect(request).toHaveBeenNthCalledWith(1, 'devices.list', undefined)

    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))

    await waitFor(() => expect(screen.getByText('tok-once')).toBeTruthy())
    expect(request).toHaveBeenNthCalledWith(2, 'devices.pair', {
      device_id: 'dev-a',
      host: '10.0.0.9',
      name: 'Studio',
      platform: 'darwin',
      port: 22,
      user: 'ciel'
    })
    // 配对完要在同一屏上变成「已配对」，否则用户会以为没成功。
    await waitFor(() => expect(screen.getAllByText('Paired').length).toBeGreaterThan(0))
  })

  it('toggles one scope through devices.set_scopes and says what an empty list means', async () => {
    request.mockImplementationOnce(() =>
      listWith([device({ paired: true, token_fingerprint: 'fp:abcd' })])
    )
    request.mockImplementationOnce(() =>
      Promise.resolve({
        device: device({ paired: true, token_fingerprint: 'fp:abcd', scopes: { agent_config: true } }),
        scopes: ['agent_config', 'chat_history', 'memory_summary']
      })
    )
    request.mockImplementationOnce(() =>
      listWith([device({ paired: true, token_fingerprint: 'fp:abcd', scopes: { agent_config: true } })])
    )

    const { unmount } = render(<DevicesSettings />)

    await waitFor(() => expect(screen.getByText('Allowed to sync')).toBeTruthy())
    // 三个授权范围各自一颗开关：一个都没少（后端报了名字的那几只都得画出来）。
    expect(screen.getAllByRole('switch')).toHaveLength(3)
    expect(screen.getByText('Agent config')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('switch')[0]!)

    await waitFor(() =>
      expect(request).toHaveBeenNthCalledWith(2, 'devices.set_scopes', {
        device_id: 'dev-a',
        scopes: { agent_config: true }
      })
    )

    unmount()

    request.mockImplementationOnce(() => listWith([]))

    render(<DevicesSettings />)
    await waitFor(() => expect(screen.getByText('No devices yet')).toBeTruthy())
  })

  it('claims a token the other device minted instead of always minting one here', async () => {
    request.mockImplementationOnce(() => listWith([device()]))
    request.mockImplementationOnce(() =>
      Promise.resolve({ device: device({ paired: true, token_fingerprint: 'fp:abcd' }) })
    )
    request.mockImplementationOnce(() => listWith([device({ paired: true, token_fingerprint: 'fp:abcd' })]))

    render(<DevicesSettings />)

    await waitFor(() => expect(screen.getByText('Studio')).toBeTruthy())

    // 12-08：配对是双向的。对端先铸好令牌时，这边得有个地方填它，而不是只能反过来铸一枚。
    fireEvent.change(screen.getByPlaceholderText('Leave empty to mint one here'), {
      target: { value: '  tok-from-peer  ' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))

    await waitFor(() =>
      expect(request).toHaveBeenNthCalledWith(2, 'devices.pair', {
        device_id: 'dev-a',
        host: '10.0.0.9',
        name: 'Studio',
        platform: 'darwin',
        port: 22,
        user: 'ciel',
        token: 'tok-from-peer'
      })
    )
    // 认领走的是别人的令牌，后端不会回铸，所以屏上不该冒出新的明文令牌。
    await waitFor(() => expect(screen.getAllByText('Paired').length).toBeGreaterThan(0))
    expect(screen.queryByText('Pairing token')).toBeNull()
  })

  it('syncs a paired device in one round trip and says so', async () => {
    request.mockImplementationOnce(() => listWith([device({ paired: true, token_fingerprint: 'fp:abcd' })]))
    request.mockImplementationOnce(() => Promise.resolve({ _ok: true, peer: device(), scopes: [] }))
    request.mockImplementationOnce(() => listWith([device({ paired: true, token_fingerprint: 'fp:abcd' })]))

    render(<DevicesSettings />)

    await waitFor(() => expect(screen.getByText('Sync now')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))

    await waitFor(() =>
      expect(request).toHaveBeenNthCalledWith(2, 'devices.sync', { device_id: 'dev-a' })
    )
    await waitFor(() =>
      expect(screen.getByText('Synced: both sides agree on the same config entries.')).toBeTruthy()
    )
  })

  it('reports a failed read instead of pretending the machine has no devices', async () => {
    request.mockImplementationOnce(() => Promise.reject(new Error('gateway is not connected')))

    render(<DevicesSettings />)

    await waitFor(() => expect(screen.getByText('Could not read the device list')).toBeTruthy())
  })

  it('connects a companion handset via 6-digit code and revokes paired handsets', async () => {
    const apiMock = vi.fn(async (req: { path: string; method?: string; body?: unknown }) => {
      if (req.path === '/api/pairing/devices') {
        return {
          devices: [{ deviceId: 'matepad-1', name: 'MatePad Pro', pairedAt: 1_760_000_000, lastSeenAt: 1_760_000_500 }],
          codeExpiresAt: 0,
          pairingLockedUntil: 0
        }
      }

      if (req.path === '/api/pairing/device/start') {
        return { code: '482913', expiresAt: 1_760_001_000, ttlSeconds: 300 }
      }

      if (req.path === '/api/pairing/device/revoke') {
        return { ok: true }
      }

      return {}
    })

    ;(window as { plobiDesktop?: unknown }).plobiDesktop = { api: apiMock }
    request.mockImplementationOnce(() => listWith([]))

    render(<DevicesSettings view="handsets" />)

    await waitFor(() => expect(screen.getByText('MatePad Pro')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Connect device' }))

    await waitFor(() => expect(screen.getByTestId('handset-pair-code').textContent).toBe('482913'))
    expect(apiMock).toHaveBeenCalledWith({ path: '/api/pairing/device/start', method: 'POST', body: {} })

    fireEvent.click(screen.getByRole('button', { name: 'Revoke MatePad Pro' }))

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith({
        path: '/api/pairing/device/revoke',
        method: 'POST',
        body: { deviceId: 'matepad-1' }
      })
    )
  })

  it('adds and pairs a peer device manually even when the peer list starts empty', async () => {
    request.mockImplementationOnce(() => listWith([]))
    request.mockImplementationOnce(() =>
      Promise.resolve({
        device: device({ device_id: 'studio', name: 'Studio', paired: true, token_fingerprint: 'fp:new' }),
        pairing_token: 'tok-manual'
      })
    )
    request.mockImplementationOnce(() =>
      listWith([device({ device_id: 'studio', name: 'Studio', paired: true, token_fingerprint: 'fp:new' })])
    )

    render(<DevicesSettings view="peers" />)

    await waitFor(() => expect(screen.getByText('No devices yet')).toBeTruthy())

    fireEvent.click(screen.getAllByRole('button', { name: 'Connect device' })[0]!)
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Studio' } })
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: '10.0.0.9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))

    await waitFor(() =>
      expect(request).toHaveBeenNthCalledWith(2, 'devices.pair', {
        device_id: 'studio',
        host: '10.0.0.9',
        name: 'Studio',
        port: 22,
        user: ''
      })
    )
    await waitFor(() => expect(screen.getByText('tok-manual')).toBeTruthy())
  })
})
