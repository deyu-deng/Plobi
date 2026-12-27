import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { extractDisabledPluginIds, pluginIdOf } from '@/app/shell/slot-registry'
import { getPlobiPluginHub } from '@/plobi'

export type FileHandlerId = 'office' | 'pdf' | 'model-3d' | 'blender' | 'cad' | 'notebook-archive' | 'video'

export interface FileHandlerSpec {
  id: FileHandlerId
  /** Canonical manifest `name` in `plugins/<Name>/plugin.json`. */
  pluginKey: string
  /** Legacy aliases kept for backwards compatibility with older configs. */
  aliases?: readonly string[]
  /** Key under `i18n.pluginNames` for localized display name. */
  pluginNameKey:
    | 'file-handlers-office'
    | 'file-handlers-pdf'
    | 'file-handlers-model-3d'
    | 'file-handler-blender'
    | 'file-handlers-cad'
    | 'file-handlers-notebook-archive'
    | 'file-handler-video'
  /** Normalized lowercase extensions without leading dot. */
  extensions: readonly string[]
  /** Extensions that have an inline renderer inside the workbench (others fall back to metadata + system app). */
  inlineExtensions: readonly string[]
  /** Codicon name for fallback cards. */
  icon: string
}

/**
 * Host-level registry of specialized file-type handler plugins (`plugins/<id>/plugin.json`).
 *
 * Base file browsing (file tree, path refs, plain text/code/Markdown, HTML, images, audio/video)
 * lives in the host. Specialized formats are delegated to independent file-handler plugins so
 * users can toggle or extend them per format family without turning off the host file browser.
 */
export const FILE_HANDLER_SPECS: readonly FileHandlerSpec[] = [
  {
    id: 'office',
    pluginKey: 'Office',
    aliases: ['office', 'file-handler-office', 'file-handlers-office'],
    pluginNameKey: 'file-handlers-office',
    extensions: ['docx', 'xlsx', 'xls', 'pptx', 'doc', 'ppt', 'rtf', 'odt', 'odp', 'xlsm', 'csv', 'tsv'],
    inlineExtensions: ['docx', 'xlsx', 'xls', 'pptx', 'doc', 'ppt', 'rtf', 'odt', 'odp', 'xlsm', 'csv', 'tsv'],
    icon: 'file-text'
  },
  {
    id: 'pdf',
    pluginKey: 'File-Pdf',
    aliases: ['file-handler-pdf', 'file-handlers-pdf'],
    pluginNameKey: 'file-handlers-pdf',
    extensions: ['pdf'],
    inlineExtensions: ['pdf'],
    icon: 'file-pdf'
  },
  {
    id: 'model-3d',
    pluginKey: 'File-Model3d',
    aliases: ['file-handler-model-3d', 'file-handlers-model-3d'],
    pluginNameKey: 'file-handlers-model-3d',
    extensions: ['glb', 'gltf', 'obj', 'stl', 'fbx'],
    inlineExtensions: ['glb', 'gltf', 'obj', 'stl'],
    icon: 'cube'
  },
  {
    id: 'blender',
    pluginKey: 'File-Blender',
    aliases: ['file-handler-blender'],
    pluginNameKey: 'file-handler-blender',
    extensions: ['blend'],
    inlineExtensions: [],
    icon: 'cube'
  },
  {
    id: 'cad',
    pluginKey: 'File-Cad',
    aliases: ['file-handler-cad', 'file-handlers-cad'],
    pluginNameKey: 'file-handlers-cad',
    extensions: ['step', 'stp', 'iges', 'igs', 'dxf', 'dwg'],
    inlineExtensions: [],
    icon: 'compass'
  },
  {
    id: 'notebook-archive',
    pluginKey: 'File-Notebook',
    aliases: ['file-handler-notebook-archive', 'file-handlers-notebook-archive'],
    pluginNameKey: 'file-handlers-notebook-archive',
    extensions: ['ipynb', 'zip', 'tar', 'gz'],
    inlineExtensions: ['ipynb', 'zip'],
    icon: 'file-zip'
  },
  {
    id: 'video',
    pluginKey: 'File-Video',
    aliases: ['file-handler-video'],
    pluginNameKey: 'file-handler-video',
    extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'],
    inlineExtensions: ['mp4', 'webm', 'mov', 'm4v'],
    icon: 'device-camera-video'
  }
]

const EXTENSION_TO_HANDLER = new Map<string, FileHandlerSpec>()

for (const spec of FILE_HANDLER_SPECS) {
  for (const ext of spec.extensions) {
    EXTENSION_TO_HANDLER.set(ext, spec)
  }
}

export function fileExtensionOf(path: string): string {
  const clean = path.split(/[?#]/u)[0] ?? path
  const base = clean.split(/[\\/]/u).pop() ?? clean
  const dot = base.lastIndexOf('.')

  if (dot <= 0 || dot === base.length - 1) {
    return ''
  }

  return base.slice(dot + 1).toLowerCase()
}

export interface ResolvedFileHandler {
  handler: FileHandlerSpec
  extension: string
  /** True unless the plugin is explicitly disabled in the plugin hub. */
  enabled: boolean
  /** True when the handler is enabled AND supports inline preview for this specific extension. */
  inlineAvailable: boolean
}

function isPluginDisabled(spec: FileHandlerSpec, disabledPlugins: ReadonlySet<string>): boolean {
  if (disabledPlugins.size === 0) {
    return false
  }

  const normalizedDisabled = new Set([...disabledPlugins].map(id => pluginIdOf(id).toLowerCase()))
  const candidates = [
    spec.pluginKey,
    spec.id,
    `file-handlers/${spec.id}`,
    `file-handlers-${spec.id}`,
    ...(spec.aliases ?? [])
  ].map(id => pluginIdOf(id).toLowerCase())

  return candidates.some(id => id.length > 0 && normalizedDisabled.has(id))
}

/**
 * Resolves whether `path` is handled by a specialized file-handler plugin.
 * Returns `null` for host-native files (code, Markdown, plain text, images, media, HTML).
 */
export function resolveFileHandler(
  path: string,
  disabledPlugins: readonly string[] | ReadonlySet<string> = []
): ResolvedFileHandler | null {
  const extension = fileExtensionOf(path)

  if (!extension) {
    return null
  }

  const handler = EXTENSION_TO_HANDLER.get(extension)

  if (!handler) {
    return null
  }

  const disabledSet =
    disabledPlugins instanceof Set
      ? new Set([...disabledPlugins].map(pluginIdOf).filter(Boolean))
      : new Set([...disabledPlugins].map(pluginIdOf).filter(Boolean))

  const enabled = !isPluginDisabled(handler, disabledSet)
  const inlineAvailable = enabled && handler.inlineExtensions.includes(extension)

  return {
    handler,
    extension,
    enabled,
    inlineAvailable
  }
}

/**
 * Reads the live set of disabled plugin IDs from the shared `plobi-plugins-hub` React Query cache
 * (already populated by `SlotRegistryProvider` — no duplicate network requests).
 */
export function useDisabledPluginIds(): readonly string[] {
  const { data: pluginHub } = useQuery({
    queryKey: ['plobi-plugins-hub'],
    queryFn: getPlobiPluginHub,
    staleTime: 5 * 60 * 1000,
    retry: false
  })

  return useMemo(() => extractDisabledPluginIds(pluginHub?.plugins), [pluginHub])
}
