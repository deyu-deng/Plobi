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

// 注意：isFullscreen / logs / nativeOverlayWidth / source / windowButtonPosition
// 是壳层本地状态，Rust ConnectionInfo 不返回，这里只是满足 PlobiConnection 的类型下限，
// 不代表后端真实值——需要真实数据时要另外从 shell 状态取，不要读这里的兜底。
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

      return toPlobiConnection(raw)
    },
    revalidateConnection: async () => {
      const raw = await tauriInvoke<RawConnectionInfo>('plobi_connection_revalidate')

      // ok 必须反映后端 probe 的真实结果；rebuilt 暂无 Rust 侧数据源，壳层不臆造。
      return { ok: raw?.ready === true, rebuilt: false }
    },
    touchBackend: async (profile?: null | string) => {
      const raw = await tauriInvoke<RawConnectionInfo>('plobi_connection', { profile: profile ?? null })

      return { ok: raw?.ready === true }
    },
    getGatewayWsUrl: (profile?: null | string) =>
      tauriInvoke<string>('plobi_gateway_ws_url', { profile: profile ?? null }),
    api: <T>(request: PlobiApiRequest) => tauriInvoke<T>('plobi_api', { request })
  }
}
