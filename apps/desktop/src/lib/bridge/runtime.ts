export type DesktopRuntime = 'electron' | 'tauri' | 'web'

export interface TauriEvent {
  payload: unknown
}

export interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
}

export interface HostWindow {
  __TAURI_INTERNALS__?: TauriInternals
  plobiDesktop?: Record<string, unknown>
}

export function detectDesktopRuntime(): DesktopRuntime {
  if (typeof window === 'undefined') {
    return 'web'
  }

  const host = window as unknown as HostWindow

  if (host.plobiDesktop && !host.__TAURI_INTERNALS__) {
    return 'electron'
  }

  if (host.__TAURI_INTERNALS__) {
    return 'tauri'
  }

  return 'web'
}

export function isTauriRuntime(): boolean {
  return detectDesktopRuntime() === 'tauri'
}

export function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = (window as unknown as HostWindow).__TAURI_INTERNALS__

  if (!internals?.invoke) {
    return Promise.reject(new Error(`Tauri IPC unavailable for command: ${cmd}`))
  }

  return internals.invoke<T>(cmd, args)
}

export function tauriListen(event: string, callback: (payload: unknown) => void): () => void {
  let active = true
  let unlisten: (() => void) | null = null

  void tauriInvoke<number>('plugin:event|listen', {
    event,
    target: { kind: 'Any' },
    handler: (evt: TauriEvent) => {
      if (active) {
        callback(evt.payload)
      }
    }
  })
    .then(eventId => {
      if (!active) {
        void tauriInvoke('plugin:event|unlisten', { event, eventId })

        return
      }

      unlisten = () => {
        void tauriInvoke('plugin:event|unlisten', { event, eventId })
      }
    })
    .catch(() => {})

  return () => {
    active = false
    unlisten?.()
  }
}

export const noopUnsubscribe = () => () => {}

export function toByteArray(data: ArrayBuffer | Uint8Array): number[] {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data)

  return Array.from(view)
}
