import type {
  DesktopBootProgress,
  DesktopBootstrapState,
  DesktopConnectionConfig,
  DesktopConnectionConfigInput,
  DesktopConnectionTestResult,
  DesktopReleaseInfo,
  DesktopUninstallSummary,
  DesktopUpdateStatus,
  PlobiNotification,
  PlobiPreviewTarget
} from '../../global'

import { tauriInvoke, tauriListen } from './runtime'

export function createWindowsBridge() {
  return {
    notify: (payload: PlobiNotification) =>
      tauriInvoke<boolean>('plobi_notify', {
        payload: {
          body: payload.body ?? null,
          title: payload.title ?? null
        }
      }),
    openSessionWindow: (sessionId: string, opts?: { watch?: boolean }) =>
      tauriInvoke<{ error?: string; ok: boolean }>('plobi_window_open_session', {
        opts: opts ?? null,
        sessionId
      }),
    openNewSessionWindow: () =>
      tauriInvoke<{ error?: string; ok: boolean }>('plobi_window_open_new_session'),
    petOverlay: {
      open: (request?: unknown) =>
        tauriInvoke<{ bounds?: { height: number; width: number; x: number; y: number }; ok: boolean }>(
          'plobi_pet_overlay_open',
          { request: request ?? null }
        ),
      close: () => tauriInvoke<{ ok: boolean }>('plobi_pet_overlay_close'),
      setBounds: (bounds: { height: number; width: number; x: number; y: number }) =>
        void tauriInvoke('plobi_pet_overlay_set_bounds', { bounds }),
      setIgnoreMouse: (ignore: boolean) =>
        void tauriInvoke('plobi_pet_overlay_set_ignore_mouse', { ignore }),
      setFocusable: (focusable: boolean) =>
        void tauriInvoke('plobi_pet_overlay_set_focusable', { focusable }),
      pushState: (payload: unknown) =>
        void tauriInvoke('plobi_pet_overlay_push_state', { payload }),
      control: (payload: unknown) =>
        void tauriInvoke('plobi_pet_overlay_control', { payload }),
      onState: (callback: (payload: never) => void) =>
        tauriListen('plobi:pet-overlay:state', payload => callback(payload as never)),
      onControl: (callback: (payload: never) => void) =>
        tauriListen('plobi:pet-overlay:control', payload => callback(payload as never))
    }
  }
}

export function createCompatBridge() {
  const defaultBootstrapState: DesktopBootstrapState = {
    active: false,
    completedAt: Date.now(),
    error: null,
    log: [],
    manifest: null,
    stages: {},
    startedAt: null,
    unsupportedPlatform: null
  }

  return {
    getBootProgress: () => tauriInvoke<DesktopBootProgress>('plobi_get_boot_progress'),
    getConnectionConfig: (profile?: null | string) =>
      tauriInvoke<DesktopConnectionConfig>('plobi_get_connection_config', { profile: profile ?? null }),
    saveConnectionConfig: (payload: DesktopConnectionConfigInput) =>
      tauriInvoke<DesktopConnectionConfig>('plobi_save_connection_config', { payload }),
    applyConnectionConfig: (payload: DesktopConnectionConfigInput) =>
      tauriInvoke<DesktopConnectionConfig>('plobi_apply_connection_config', { payload }),
    testConnectionConfig: (payload: DesktopConnectionConfigInput) =>
      tauriInvoke<DesktopConnectionTestResult>('plobi_test_connection_config', { payload }),
    probeConnectionConfig: (remoteUrl: string) =>
      tauriInvoke<{
        authMode: 'oauth' | 'token' | 'unknown'
        baseUrl: string
        error: null | string
        providers: Array<{ displayName: string; name: string; supportsPassword?: boolean }>
        reachable: boolean
        version: null | string
      }>('plobi_probe_connection_config', { remoteUrl }),
    oauthLoginConnectionConfig: (remoteUrl: string) =>
      tauriInvoke<{ baseUrl: string; connected: boolean; ok: boolean }>(
        'plobi_oauth_login_connection_config',
        { remoteUrl }
      ),
    oauthLogoutConnectionConfig: () =>
      tauriInvoke<{ connected: boolean; ok: boolean }>('plobi_oauth_logout_connection_config'),
    // Deprecated: Plobi has no hosted cloud or account system (accounts belong to
    // model providers). Kept as no-op stubs only for legacy caller compatibility.
    cloud: {
      agentSignIn: (dashboardUrl: string) => Promise.resolve({ baseUrl: dashboardUrl, connected: false }),
      discover: () => Promise.resolve({ agents: [], needsOrgSelection: false as const }),
      login: () => Promise.resolve({ ok: false, portalBaseUrl: '', signedIn: false }),
      logout: () => Promise.resolve({ ok: true, portalBaseUrl: '', signedIn: false }),
      status: () => Promise.resolve({ portalBaseUrl: '', signedIn: false })
    },
    profile: {
      get: () => tauriInvoke<{ profile: null | string }>('plobi_profile_get'),
      set: (name: null | string) => tauriInvoke<{ profile: null | string }>('plobi_profile_set', { name: name ?? null })
    },
    // Plugin-owned (plugins/magpie): Magpie lifecycle & update controls belong to
    // the Magpie plugin, not the Tauri host.
    restartMagpie: () => Promise.resolve({ port: null, reason: 'owned-by-magpie-plugin', started: false }),
    checkMagpieUpdate: () =>
      Promise.resolve({
        bytes: 0,
        latest: null,
        ok: false,
        reason: 'owned-by-magpie-plugin',
        running: null,
        updateAvailable: false
      }),
    applyMagpieUpdate: () =>
      Promise.resolve({
        ok: false,
        port: null,
        reason: 'owned-by-magpie-plugin',
        started: false,
        version: null
      }),
    requestMicrophoneAccess: () => Promise.resolve(true),
    saveImageFromUrl: (url: string) => tauriInvoke<boolean>('plobi_save_image_from_url', { url }),
    saveClipboardImage: () => tauriInvoke<string>('plobi_save_clipboard_image'),
    getPathForFile: () => '',
    normalizePreviewTarget: (target: string, baseDir?: string) =>
      tauriInvoke<PlobiPreviewTarget | null>('plobi_normalize_preview_target', {
        baseDir: baseDir ?? null,
        target
      }),
    openPreviewInBrowser: (url: string) => tauriInvoke<void>('plobi_open_external', { url }),
    fetchLinkTitle: (url: string) => tauriInvoke<string>('plobi_fetch_link_title', { url }),
    // Legacy Office conversion belongs to the Office plugin, not the Rust host.
    convertLegacyOffice: () => Promise.resolve({ error: 'office-plugin-required', ok: false }),
    invalidateWorkspaceIndex: (root?: string) =>
      tauriInvoke<boolean>('plobi_invalidate_workspace_index', { root: root ?? null }),
    listWorkspaceApplications: () =>
      tauriInvoke<Array<{ group: 'editor' | 'location' | 'terminal'; id: string; name: string }>>(
        'plobi_list_workspace_applications'
      ),
    openWorkspaceWithApplication: (root: string, appId: string) =>
      tauriInvoke<{ error?: string; ok: boolean }>('plobi_open_workspace_with_application', { appId, root }),
    listFileApplications: (filePath: string) =>
      tauriInvoke<Array<{ id: string; isDefault: boolean; name: string; path: string }>>(
        'plobi_list_file_applications',
        { filePath }
      ),
    openFileWithApplication: (filePath: string, appPath?: string) =>
      tauriInvoke<{ error?: string; ok: boolean }>('plobi_open_file_with_application', {
        appPath: appPath ?? null,
        filePath
      }),
    genofficePreloadUrl: () => Promise.resolve(''),
    genofficeRequestClose: () => Promise.resolve(true),
    genofficeQueryDirty: () => Promise.resolve(false),
    requestQuotaApps: () => Promise.resolve(false),
    authCatalog: () => Promise.resolve([]),
    getBootstrapState: () => Promise.resolve({ ...defaultBootstrapState }),
    resetBootstrap: () => Promise.resolve({ ok: true }),
    repairBootstrap: () => Promise.resolve({ ok: true }),
    cancelBootstrap: () => Promise.resolve({ cancelled: false, ok: true }),
    getRemoteDisplayReason: () => Promise.resolve(null),
    uninstall: {
      run: () => tauriInvoke<{ error?: string; message?: string; ok: boolean }>('plobi_uninstall_run'),
      summary: () => tauriInvoke<DesktopUninstallSummary>('plobi_uninstall_summary')
    },
    updates: {
      apply: () =>
        tauriInvoke<{ command?: string; manual?: boolean; message?: string; ok: boolean }>('plobi_updates_apply'),
      check: () => tauriInvoke<DesktopUpdateStatus>('plobi_updates_check'),
      getBranch: () => tauriInvoke<{ branch: string }>('plobi_updates_get_branch'),
      onProgress: () => () => {},
      releaseCheck: () => tauriInvoke<DesktopReleaseInfo>('plobi_updates_check_release'),
      releaseInstall: (url?: string) =>
        tauriInvoke<{ message?: string; ok: boolean; reason?: string }>('plobi_updates_release_install', {
          url: url ?? null
        }),
      setBranch: (name: string) => tauriInvoke<{ branch: string }>('plobi_updates_set_branch', { name })
    },
    themes: {
      fetchMarketplace: (id: string) =>
        tauriInvoke<{
          displayName: string
          extensionId: string
          themes: Array<{ contents: string; label: string; uiTheme?: string }>
        }>('plobi_themes_fetch_marketplace', { id }),
      searchMarketplace: (query: string) =>
        tauriInvoke<
          Array<{
            description: string
            displayName: string
            extensionId: string
            installs: number
            publisher: string
          }>
        >('plobi_themes_search_marketplace', { query: query ?? '' })
    },
    // Plugin-owned (plugins/magpie): gateway lifecycle and auth catalog belong to
    // the Magpie plugin rather than the Tauri host shell.
    plobiGateway: {
      auth: () => Promise.resolve({ error: 'owned-by-magpie-plugin', ok: false }),
      configPath: () => Promise.resolve({ configPath: null, hubFound: false }),
      install: () => Promise.resolve({ code: 'owned-by-magpie-plugin', ok: false }),
      start: () => Promise.resolve({ error: 'owned-by-magpie-plugin', ok: false, running: false }),
      status: () => Promise.resolve({ baseUrl: '', pid: null, port: 0, running: false }),
      stop: () => Promise.resolve({ ok: true, running: false })
    }
  }
}
