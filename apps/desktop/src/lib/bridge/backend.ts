import type { PlobiApiRequest, PlobiConnection } from '../../global'

import { tauriInvoke } from './runtime'

interface RawConnectionInfo {
  authMode?: 'oauth' | 'token'
  baseUrl?: string | null
  error?: string
  mode?: 'local' | 'remote'
  profile?: string | null
  ready?: boolean
  token?: string | null
}

function toPlobiConnection(raw: RawConnectionInfo | null | undefined, wsUrl = ''): PlobiConnection {
  return {
    authMode: raw?.authMode ?? 'token',
    baseUrl: raw?.baseUrl ?? '',
    isFullscreen: false,
    logs: [],
    mode: raw?.mode ?? 'local',
    nativeOverlayWidth: 0,
    profile: raw?.profile ?? undefined,
    source: 'local',
    token: raw?.token ?? '',
    windowButtonPosition: { x: 24, y: 10 },
    wsUrl
  }
}

export function createBackendBridge() {
  return {
    getConnection: async (profile?: null | string): Promise<PlobiConnection> => {
      const raw = await tauriInvoke<RawConnectionInfo>('plobi_connection', { profile: profile ?? null })
      let wsUrl = ''

      if (raw?.baseUrl) {
        try {
          wsUrl = await tauriInvoke<string>('plobi_gateway_ws_url', { profile: profile ?? null })
        } catch {
          wsUrl = ''
        }
      }

      return toPlobiConnection(raw, wsUrl)
    },
    revalidateConnection: async () => {
      await tauriInvoke<RawConnectionInfo>('plobi_connection_revalidate')

      return { ok: true, rebuilt: false }
    },
    touchBackend: async (profile?: null | string) => {
      await tauriInvoke<RawConnectionInfo>('plobi_connection', { profile: profile ?? null })

      return { ok: true }
    },
    getGatewayWsUrl: (profile?: null | string) =>
      tauriInvoke<string>('plobi_gateway_ws_url', { profile: profile ?? null }),
    api: <T>(request: PlobiApiRequest) => tauriInvoke<T>('plobi_api', { request })
  }
}
