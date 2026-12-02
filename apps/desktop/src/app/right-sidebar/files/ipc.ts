import type { PlobiReadDirEntry, PlobiReadDirResult } from '@/global'
import { readDesktopDir } from '@/lib/desktop-fs'
import { ALWAYS_EXCLUDED } from '@/lib/excluded-paths'

export type ProjectTreeEntry = PlobiReadDirEntry

/**
 * The tree mirrors the search index: only hard noise (VCS internals, dependency
 * and build output dirs, OS droppings — see {@link ALWAYS_EXCLUDED}) is hidden.
 * A repo's .gitignore is deliberately NOT applied, so ignored-but-present
 * folders such as Audio/Render/Picture stay browsable.
 */
export async function readProjectDir(dirPath: string, _rootPath = dirPath): Promise<PlobiReadDirResult> {
  if (!window.plobiDesktop) {
    return { entries: [], error: 'no-bridge' }
  }

  const result = await readDesktopDir(dirPath)
  const entries = (result?.entries ?? []).filter(entry => !ALWAYS_EXCLUDED.has(entry.name))

  return { ...result, entries }
}

/**
 * Kept for existing callers (tree refresh paths). Nothing is cached anymore, so
 * this is intentionally a no-op; the signature must stay backwards compatible.
 */
export function clearProjectDirCache(_rootPath?: string) {}
