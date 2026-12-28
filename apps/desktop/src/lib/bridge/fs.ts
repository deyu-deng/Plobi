import type {
  DesktopVersionInfo,
  PlobiReadDirResult,
  PlobiReadFileTextResult,
  PlobiSelectPathsOptions,
  PlobiWorkspaceFileSearchResult
} from '../../global'

import { tauriInvoke, tauriListen, toByteArray } from './runtime'

export function createFsBridge() {
  return {
    getVersion: async (): Promise<DesktopVersionInfo> => {
      const appVersion = await tauriInvoke<string>('plobi_version')

      return {
        appVersion,
        backendVersion: null,
        electronVersion: 'tauri-v2',
        nodeVersion: '',
        platform: typeof navigator !== 'undefined' ? navigator.platform : 'unknown',
        plobiRoot: ''
      }
    },
    getRecentLogs: async () => {
      const lines = await tauriInvoke<string[]>('plobi_logs_recent')

      return { path: '', lines }
    },
    writeClipboard: async (text: string) => {
      await tauriInvoke<void>('plobi_write_clipboard', { text })

      return true
    },
    openExternal: (url: string) => tauriInvoke<void>('plobi_open_external', { url }),
    sanitizeWorkspaceCwd: async (cwd?: null | string) => {
      const resolved = await tauriInvoke<string | null>('plobi_workspace_sanitize', { cwd: cwd ?? null })

      return {
        cwd: resolved ?? cwd ?? '',
        sanitized: Boolean(cwd && resolved && resolved !== cwd)
      }
    },
    readDir: (dirPath: string) => tauriInvoke<PlobiReadDirResult>('plobi_fs_read_dir', { dirPath }),
    statFile: (filePath: string) =>
      tauriInvoke<{ error?: string; mtimeMs: number; size: number }>('plobi_fs_stat', { filePath }),
    readFileText: async (filePath: string): Promise<PlobiReadFileTextResult> => {
      const res = await tauriInvoke<{ content?: string; error?: string; path: string }>('plobi_fs_read_text', {
        filePath
      })

      return {
        path: res.path,
        text: res.content ?? ''
      }
    },
    writeTextFile: (filePath: string, content: string) =>
      tauriInvoke<{ path: string }>('plobi_fs_write_text', { content, filePath }),
    writeFileBuffer: (filePath: string, data: ArrayBuffer | Uint8Array) =>
      tauriInvoke<{ path: string }>('plobi_fs_write_buffer', { data: toByteArray(data), filePath }),
    writeFileBufferAtomic: (filePath: string, data: ArrayBuffer | Uint8Array) =>
      tauriInvoke<{ path: string }>('plobi_fs_write_buffer_atomic', { data: toByteArray(data), filePath }),
    trashPath: (targetPath: string) => tauriInvoke<boolean>('plobi_fs_trash', { targetPath }),
    selectPaths: (options?: PlobiSelectPathsOptions) =>
      tauriInvoke<string[]>('plobi_select_paths', { options: options ?? null }),
    renamePath: (targetPath: string, newName: string) =>
      tauriInvoke<{ path: string }>('plobi_fs_rename', { newName, targetPath }),
    revealPath: async (targetPath: string) => {
      await tauriInvoke<void>('plobi_fs_reveal', { targetPath })

      return true
    },
    gitRoot: (startPath: string) => tauriInvoke<string | null>('plobi_fs_git_root', { startPath }),
    watchPreviewFile: (url: string) =>
      tauriInvoke<{ id: string; path: string }>('plobi_preview_watch', { url }),
    stopPreviewFileWatch: (id: string) =>
      tauriInvoke<boolean>('plobi_preview_stop_watch', { id }),
    onPreviewFileChanged: (callback: (payload: { id: string; path: string; url: string }) => void) =>
      tauriListen('plobi:preview-file-changed', payload =>
        callback(payload as { id: string; path: string; url: string })
      ),
    readFileBytes: async (filePath: string) => {
      const raw = await tauriInvoke<ArrayBuffer | number[] | Uint8Array>('plobi_fs_read_bytes', { filePath })

      if (raw instanceof ArrayBuffer) {
        return raw
      }

      if (raw instanceof Uint8Array) {
        return raw.slice().buffer
      }

      return new Uint8Array(raw).buffer
    },
    readFileRange: async (filePath: string, offset: number, length: number) => {
      const raw = await tauriInvoke<ArrayBuffer | number[] | Uint8Array>('plobi_fs_read_range', {
        filePath,
        length,
        offset
      })

      if (raw instanceof ArrayBuffer) {
        return raw
      }

      if (raw instanceof Uint8Array) {
        return raw.slice().buffer
      }

      return new Uint8Array(raw).buffer
    },
    readFileDataUrl: (filePath: string) =>
      tauriInvoke<string>('plobi_fs_read_data_url', { filePath }),
    saveImageBuffer: (buffer: ArrayBuffer | Uint8Array, ext?: string) =>
      tauriInvoke<string>('plobi_composer_save_image', {
        bytes: toByteArray(buffer),
        ext: ext ?? null
      }),
    searchWorkspaceFiles: (root: string, query: string, _refresh?: boolean) =>
      tauriInvoke<PlobiWorkspaceFileSearchResult>('plobi_workspace_search', {
        limit: null,
        query,
        root
      }),
    settings: {
      getDefaultProjectDir: () =>
        tauriInvoke<{ defaultLabel: string; dir: null | string; resolvedCwd: string }>(
          'plobi_settings_get_default_project_dir'
        ),
      pickDefaultProjectDir: () =>
        tauriInvoke<{ canceled: boolean; dir: null | string }>(
          'plobi_settings_pick_default_project_dir'
        ),
      setDefaultProjectDir: (dir: null | string) =>
        tauriInvoke<{ dir: null | string }>('plobi_settings_set_default_project_dir', { dir })
    },
    revealLogs: () =>
      tauriInvoke<{ error?: string; ok: boolean; path: string }>('plobi_reveal_logs'),
    setOpenFilesSnapshot: (snapshot: unknown) =>
      tauriInvoke<boolean>('plobi_set_open_files_snapshot', { snapshot }),
    zoom: {
      get: () => tauriInvoke<{ level: number; percent: number }>('plobi_zoom_get'),
      setPercent: (percent: number) => void tauriInvoke('plobi_zoom_set_percent', { percent }),
      onChanged: (callback: (payload: { level: number; percent: number }) => void) =>
        tauriListen('plobi:zoom-changed', payload =>
          callback(payload as { level: number; percent: number })
        )
    }
  }
}
