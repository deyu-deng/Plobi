import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { promisify } from 'node:util'

import { shell } from 'electron'

import { resolveDirectoryForIpc } from './hardening'
import { detectedApplications, listWorkspaceApplications } from './workspace-apps'

export { listWorkspaceApplications }

const execFileAsync = promisify(execFile)

export interface FileApplication {
  id: string
  isDefault: boolean
  name: string
  path: string
}

const FILE_APPS_CACHE_TTL_MS = 60_000
const fileAppsCache = new Map<string, { apps: FileApplication[]; expiresAt: number }>()

const SWIFT_LIST_APPS_SCRIPT = `
import AppKit
import Foundation
guard CommandLine.arguments.count > 1 else {
  print("[]")
  exit(0)
}
let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
let ws = NSWorkspace.shared
let defUrl = ws.urlForApplication(toOpen: url)
let urls = ws.urlsForApplications(toOpen: url)
var seen = Set<String>()
var out: [[String: Any]] = []
for u in urls {
  let appPath = u.path
  if seen.contains(appPath) { continue }
  seen.insert(appPath)
  let rawName = FileManager.default.displayName(atPath: appPath)
  let name = rawName.hasSuffix(".app") ? String(rawName.dropLast(4)) : rawName
  out.append([
    "id": appPath,
    "name": name,
    "path": appPath,
    "isDefault": (defUrl?.path == appPath)
  ])
}
out.sort { a, b in
  let ad = (a["isDefault"] as? Bool) ?? false
  let bd = (b["isDefault"] as? Bool) ?? false
  if ad != bd { return ad }
  let an = (a["name"] as? String) ?? ""
  let bn = (b["name"] as? String) ?? ""
  return an.localizedCaseInsensitiveCompare(bn) == .orderedAscending
}
if let data = try? JSONSerialization.data(withJSONObject: out, options: []),
   let text = String(data: data, encoding: .utf8) {
  print(text)
} else {
  print("[]")
}
`

function fallbackEditorApplications(): FileApplication[] {
  return detectedApplications()
    .filter(item => item.group === 'editor')
    .map((item, idx) => ({
      id: `workspace-app:${item.id}`,
      isDefault: idx === 0,
      name: item.name,
      path: `workspace-app:${item.id}`
    }))
}

export async function listFileApplications(filePath: string): Promise<FileApplication[]> {
  const raw = String(filePath || '').trim()

  if (!raw) {
    return []
  }

  const resolvedPath = resolve(raw)
  const ext = extname(resolvedPath).toLowerCase() || '__noext__'
  const now = Date.now()
  const cached = fileAppsCache.get(ext)

  if (cached && cached.expiresAt > now) {
    return cached.apps
  }

  let apps: FileApplication[] = []

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('swift', ['-e', SWIFT_LIST_APPS_SCRIPT, resolvedPath], {
        maxBuffer: 1024 * 1024,
        timeout: 6000
      })

      const parsed = JSON.parse(stdout.trim() || '[]') as unknown

      if (Array.isArray(parsed)) {
        apps = parsed
          .filter(
            (item): item is FileApplication =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as FileApplication).name === 'string' &&
              typeof (item as FileApplication).path === 'string'
          )
          .map(item => ({
            id: item.path,
            isDefault: Boolean(item.isDefault),
            name: item.name,
            path: item.path
          }))
      }
    } catch {
      apps = []
    }
  }

  if (apps.length === 0) {
    apps = fallbackEditorApplications()
  }

  fileAppsCache.set(ext, { apps, expiresAt: now + FILE_APPS_CACHE_TTL_MS })

  return apps
}

export async function openFileWithApplication(
  filePath: string,
  appPath?: string
): Promise<{ error?: string; ok: boolean }> {
  const raw = String(filePath || '').trim()

  if (!raw) {
    return { error: 'missing-path', ok: false }
  }

  const resolvedPath = resolve(raw)

  try {
    await stat(resolvedPath)
  } catch {
    return { error: 'not-found', ok: false }
  }

  const targetApp = String(appPath || '').trim()

  if (!targetApp || targetApp === 'system-default') {
    const error = await shell.openPath(resolvedPath)

    return error ? { error, ok: false } : { ok: true }
  }

  if (targetApp.startsWith('workspace-app:')) {
    const id = targetApp.slice('workspace-app:'.length)
    const application = detectedApplications().find(item => item.id === id)

    if (!application) {
      return { error: 'no-application', ok: false }
    }

    try {
      const child = spawn(application.command, [resolvedPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      })

      child.unref()

      return { ok: true }
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'launch-failed', ok: false }
    }
  }

  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', ['-a', targetApp, resolvedPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      })

      child.unref()

      return { ok: true }
    }

    const child = spawn(targetApp, [resolvedPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })

    child.unref()

    return { ok: true }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'launch-failed', ok: false }
  }
}

export async function openWorkspaceWithApplication(root: string, appId: string) {
  const { resolvedPath } = await resolveDirectoryForIpc(root, { purpose: 'Open workspace' })
  const application = detectedApplications().find(item => item.id === appId) ?? detectedApplications()[0]

  if (!application) {
    return { error: 'no-application', ok: false }
  }

  if (application.id === 'file-manager') {
    const error = await shell.openPath(resolvedPath)

    return error ? { error, ok: false } : { ok: true }
  }

  try {
    const args = application.id === 'terminal' ? [...application.args, resolvedPath] : [resolvedPath]

    const child = spawn(application.command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })

    child.unref()

    return { ok: true }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'launch-failed', ok: false }
  }
}
