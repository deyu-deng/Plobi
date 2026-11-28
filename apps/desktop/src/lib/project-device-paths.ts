// Helpers for naming a project folder that lives on a mounted device.
//
// A remote folder is stored as `<device>://<path on that device>` (the same
// encoding plobi_cli/projects_db.py parses), so the picker only has to resolve
// "which device" + "which directory under its mount root". Pure functions,
// no React: the joining rules are what the tests pin down.

// Sentinel for "this machine" in the location select — never a real device id.
export const LOCAL_DEVICE = '__local__'

const ABSOLUTE_ON_DEVICE = /^[A-Za-z]:[\\/]/
const DRIVE_ROOT = /^[A-Za-z]:[\\/]?$/

// Resolve the directory a user wants under a device's mount root.
//
// `root` is the mount's remote_root (`D:/` or `/home/me/work`); `typed` is what
// the user left in the path field. An empty field means the root itself, an
// absolute path (POSIX or drive-letter) wins outright, and a bare segment is
// appended to the root so "Courses" under "D:/" becomes "D:/Courses".
//
// On a drive root a leading slash is read as "top of this drive" rather than a
// POSIX absolute path: "/Courses" under "D:/" is "D:/Courses", because there is
// no other sensible reading of that on Windows.
export function remotePathUnder(root: string, typed: string): string {
  const trimmedRoot = root.trim()
  const sub = typed.trim()

  if (!sub) {
    return trimmedRoot
  }

  const slashRelative = sub.startsWith('/') && DRIVE_ROOT.test(trimmedRoot)

  if (!slashRelative && (sub.startsWith('/') || ABSOLUTE_ON_DEVICE.test(sub))) {
    return sub
  }

  const base = trimmedRoot.replace(/[\\/]+$/, '')

  return base ? `${base}/${sub.replace(/^[\\/]+/, '')}` : sub
}

// `<device>://` prefix: is this folder on another machine? Anything keyed on the
// local filesystem (the native picker, `fs` writes, existence checks) has to ask.
const DEVICE_PREFIX = /^[A-Za-z0-9_.-]+:\/\//

export function isDeviceFolderPath(path: string): boolean {
  return DEVICE_PREFIX.test(path.trim())
}

// The part after `//` — what the user recognises as "the path on that machine".
export function devicePathPart(path: string): string {
  return path.trim().replace(DEVICE_PREFIX, '')
}

// `<device>://<path>` — what project_folders.path holds for a remote folder.
export function deviceFolderPath(deviceId: string, remotePath: string): string {
  return `${deviceId}://${remotePath.trim()}`
}

// One-line provenance for the picker: user@host:root.
export function deviceTargetLabel(device: { host: string; remote_root: string; user: string }): string {
  return `${device.user}@${device.host}:${device.remote_root}`
}
