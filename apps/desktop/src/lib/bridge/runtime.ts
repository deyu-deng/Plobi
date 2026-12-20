export type DesktopRuntime = 'electron' | 'tauri' | 'web'

export interface TauriEvent {
  payload: unknown
}

export interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
  transformCallback?: (callback: (response: unknown) => void, once?: boolean) => number
  unregisterCallback?: (id: number) => void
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
  const internals = (window as unknown as HostWindow).__TAURI_INTERNALS__

  if (!internals?.invoke || !internals.transformCallback) {
    return () => {}
  }

  let active = true
  let eventId: number | null = null

  const callbackId = internals.transformCallback((evt: unknown) => {
    if (!active) {
      return
    }

    const payload = evt && typeof evt === 'object' && 'payload' in evt ? (evt as TauriEvent).payload : evt
    callback(payload)
  }, false)

  void internals
    .invoke<number>('plugin:event|listen', {
      event,
      target: { kind: 'Any' },
      handler: callbackId
    })
    .then(id => {
      if (!active) {
        void internals.invoke('plugin:event|unlisten', { event, eventId: id })
        internals.unregisterCallback?.(callbackId)

        return
      }

      eventId = id
    })
    .catch(() => {
      internals.unregisterCallback?.(callbackId)
    })

  return () => {
    active = false

    if (eventId !== null) {
      void internals.invoke('plugin:event|unlisten', { event, eventId })
      eventId = null
    }

    internals.unregisterCallback?.(callbackId)
  }
}

export const noopUnsubscribe = () => () => {}

export function toByteArray(data: ArrayBuffer | Uint8Array): number[] {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data)

  return Array.from(view)
}
