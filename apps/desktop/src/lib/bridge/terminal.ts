import type { PlobiTerminalExit, PlobiTerminalSession } from '../../global'

import { tauriInvoke, tauriListen } from './runtime'

export function createTerminalBridge() {
  return {
    terminal: {
      start: async (options?: { cols?: number; cwd?: string; rows?: number }): Promise<PlobiTerminalSession> => {
        const id = await tauriInvoke<string>('plobi_terminal_start', { options: options ?? null })

        return {
          cwd: options?.cwd ?? '',
          id,
          shell: ''
        }
      },
      write: async (id: string, data: string) => {
        await tauriInvoke<void>('plobi_terminal_write', { data, id })

        return true
      },
      resize: async (id: string, size: { cols: number; rows: number }) => {
        await tauriInvoke<void>('plobi_terminal_resize', { id, size })

        return true
      },
      dispose: async (id: string) => {
        await tauriInvoke<void>('plobi_terminal_dispose', { id })

        return true
      },
      onData: (id: string, callback: (payload: string) => void) =>
        tauriListen(`plobi:terminal:${id}:data`, payload => callback(String(payload ?? ''))),
      onExit: (id: string, callback: (payload: PlobiTerminalExit) => void) =>
        tauriListen(`plobi:terminal:${id}:exit`, payload => {
          if (payload && typeof payload === 'object' && 'code' in payload) {
            callback(payload as PlobiTerminalExit)

            return
          }

          callback({
            code: typeof payload === 'number' ? payload : null,
            signal: null
          })
        })
    }
  }
}
