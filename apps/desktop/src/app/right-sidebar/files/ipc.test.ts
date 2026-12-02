import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PlobiReadDirEntry, PlobiReadDirResult } from '@/global'

import { clearProjectDirCache, readProjectDir } from './ipc'

const readDir = vi.fn<(path: string) => Promise<PlobiReadDirResult>>()

function ok(entries: PlobiReadDirEntry[]): PlobiReadDirResult {
  return { entries }
}

function installBridge() {
  ;(window as unknown as { plobiDesktop: { readDir: typeof readDir } }).plobiDesktop = { readDir }
}

describe('readProjectDir', () => {
  beforeEach(() => {
    clearProjectDirCache()
    readDir.mockReset()
    installBridge()
  })

  afterEach(() => {
    clearProjectDirCache()
    delete (window as unknown as { plobiDesktop?: unknown }).plobiDesktop
  })

  it('returns no-bridge when the desktop bridge is unavailable', async () => {
    delete (window as unknown as { plobiDesktop?: unknown }).plobiDesktop

    await expect(readProjectDir('/repo')).resolves.toEqual({ entries: [], error: 'no-bridge' })
  })

  it('keeps every entry read from disk, including Windows-style paths and non-ASCII names', async () => {
    readDir.mockResolvedValue(
      ok([
        { name: 'debug.log', path: 'C:\\repo\\src\\debug.log', isDirectory: false },
        { name: '临时.txt', path: 'C:\\repo\\src\\临时.txt', isDirectory: false },
        { name: 'keep.ts', path: 'C:\\repo\\src\\keep.ts', isDirectory: false }
      ])
    )

    const result = await readProjectDir('C:\\repo\\src', 'C:\\repo')

    expect(result.entries.map(entry => entry.name)).toEqual(['debug.log', '临时.txt', 'keep.ts'])
    expect(readDir).toHaveBeenCalledTimes(1)
    expect(readDir).toHaveBeenCalledWith('C:\\repo\\src')
  })

  it('hides only ALWAYS_EXCLUDED noise, never .gitignore-matched entries', async () => {
    readDir.mockResolvedValue(
      ok([
        { name: 'Audio', path: '/repo/src/Audio', isDirectory: true },
        { name: 'node_modules', path: '/repo/src/node_modules', isDirectory: true },
        { name: 'dist', path: '/repo/src/dist', isDirectory: true },
        { name: '.git', path: '/repo/src/.git', isDirectory: true },
        { name: '.DS_Store', path: '/repo/src/.DS_Store', isDirectory: false },
        { name: 'render.wav', path: '/repo/src/render.wav', isDirectory: false }
      ])
    )

    const result = await readProjectDir('/repo/src', '/repo')

    expect(result.entries.map(entry => entry.name)).toEqual(['Audio', 'render.wav'])
  })

  it('does not read .gitignore contents nor probe parent directories', async () => {
    readDir.mockResolvedValue(
      ok([
        { name: '.gitignore', path: '/repo/src/.gitignore', isDirectory: false },
        { name: 'ignored.log', path: '/repo/src/ignored.log', isDirectory: false }
      ])
    )

    const result = await readProjectDir('/repo/src', '/repo')

    expect(result.entries.map(entry => entry.name)).toEqual(['.gitignore', 'ignored.log'])
    expect(readDir).toHaveBeenCalledTimes(1)
    expect(readDir).toHaveBeenCalledWith('/repo/src')
  })

  it('passes the listing error through untouched', async () => {
    readDir.mockResolvedValue({ entries: [], error: 'EACCES' })

    await expect(readProjectDir('/locked')).resolves.toEqual({ entries: [], error: 'EACCES' })
  })

  it('keeps clearProjectDirCache callable for existing callers', () => {
    expect(() => clearProjectDirCache('/repo')).not.toThrow()
    expect(() => clearProjectDirCache()).not.toThrow()
  })
})
