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
import { type DesktopRuntime, detectDesktopRuntime, type HostWindow, isTauriRuntime, noopUnsubscribe } from './bridge/runtime'
import { createTerminalBridge } from './bridge/terminal'
import { createCompatBridge, createWindowsBridge } from './bridge/windows'

export type { DesktopRuntime }
export { detectDesktopRuntime, isTauriRuntime }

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

    // Event subscription stubs for channels not yet emitting from Rust
    onBackendExit: noopUnsubscribe,
    onBootProgress: noopUnsubscribe,
    onBootstrapEvent: noopUnsubscribe,
    onClosePreviewRequested: noopUnsubscribe,
    onConnectionApplied: noopUnsubscribe,
    onDeepLink: noopUnsubscribe,
    onFocusSession: noopUnsubscribe,
    onMagpieUpdateProgress: noopUnsubscribe,
    onNotificationAction: noopUnsubscribe,
    onOpenUpdatesRequested: noopUnsubscribe,
    onPowerResume: noopUnsubscribe,
    onQuotaApps: noopUnsubscribe,
    onWindowStateChanged: noopUnsubscribe,
    setNativeTheme: () => {},
    setPreviewShortcutActive: () => {},
    setTitleBarTheme: () => {},
    setTranslucency: () => {},
    signalDeepLinkReady: () => Promise.resolve({ ok: true })
  }

  host.plobiDesktop = bridge as unknown as Record<string, unknown>

  return true
}
