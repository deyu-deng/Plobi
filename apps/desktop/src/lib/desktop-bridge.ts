/**
 * Runtime-agnostic desktop bridge adapter for incremental Electron -> Tauri v2 migration.
 *
 * Domain adapters live under `./bridge/*`. On Electron, `window.plobiDesktop` is already
 * injected by `electron/preload.ts` and this module is a zero-overhead pass-through.
 * On Tauri v2, `installTauriDesktopBridge()` composes the domain adapters onto
 * `window.plobiDesktop` before renderer bootstrap, strictly checked against
 * `Window['plobiDesktop']`.
 */

import { createBackendBridge } from './bridge/backend'
import { createFsBridge } from './bridge/fs'
import { createGitBridge } from './bridge/git'
import { type DesktopRuntime, detectDesktopRuntime, type HostWindow, isTauriRuntime, tauriListen } from './bridge/runtime'
import { createTerminalBridge } from './bridge/terminal'
import { createCompatBridge, createWindowsBridge } from './bridge/windows'

export type { DesktopRuntime }
export { detectDesktopRuntime, isTauriRuntime }

function listenBridge<T>(event: string) {
  return (callback: (payload: T) => void) =>
    tauriListen(event, payload => callback(payload as T))
}

export function installTauriDesktopBridge(): boolean {
  if (typeof window === 'undefined') {
    return false
  }

  const host = window as unknown as HostWindow

  if (host.plobiDesktop || !host.__TAURI_INTERNALS__) {
    return false
  }

  const bridge: Window['plobiDesktop'] = {
    ...createCompatBridge(),
    ...createFsBridge(),
    ...createBackendBridge(),
    ...createTerminalBridge(),
    ...createGitBridge(),
    ...createWindowsBridge(),

    onBackendExit: listenBridge('plobi:backend-exit'),
    onBootProgress: listenBridge('plobi:boot-progress'),
    onBootstrapEvent: listenBridge('plobi:bootstrap'),
    onClosePreviewRequested: listenBridge('plobi:close-preview'),
    onConnectionApplied: listenBridge('plobi:connection-applied'),
    onDeepLink: listenBridge('plobi:deep-link'),
    onFocusSession: listenBridge('plobi:focus-session'),
    onMagpieUpdateProgress: listenBridge('plobi:magpie-update'),
    onNotificationAction: listenBridge('plobi:notification-action'),
    onOpenUpdatesRequested: listenBridge('plobi:open-updates'),
    onPowerResume: listenBridge('plobi:power-resume'),
    onQuotaApps: listenBridge('plobi:quota-apps'),
    onWindowStateChanged: listenBridge('plobi:window-state'),
    setNativeTheme: () => {},
    setPreviewShortcutActive: () => {},
    setTitleBarTheme: () => {},
    setTranslucency: () => {},
    signalDeepLinkReady: () => Promise.resolve({ ok: true })
  }

  host.plobiDesktop = bridge as unknown as Record<string, unknown>

  return true
}
