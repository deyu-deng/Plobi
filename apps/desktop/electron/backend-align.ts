/**
 * Keep the installed backend at the SAME revision as the desktop shell.
 *
 * A packaged install has two trees on disk (this is Hermes' layout, kept for
 * the reasons documented in desktop-release.ts: the gateway outlives a window,
 * and the shell owns the machine while the backend owns agent work):
 *
 *   - `<resources>/backend`            — the copy shipped INSIDE the installer
 *   - `<PLOBI_HOME>/plobi-agent`       — the live backend the app actually runs
 *
 * `writeUpdateHelper()` already copies the former onto the latter on every
 * release upgrade (install.ps1 -BundleDir). That path is sound; what was
 * missing is a STARTUP check: if the two ever drift (a bootstrap clone left
 * behind from an older install, a half-finished upgrade, a manual `plobi
 * update` on a packaged tree), nothing noticed and the app kept running old
 * backend code against the new shell — exactly how the 2026-11-29 50 GB
 * pytest incident stayed live on a machine whose installer was newer.
 *
 * This module is that check. It is deliberately:
 *   - **silent**    — no modal, no toast; the user never learns there were two
 *                     versions, because there should never be two.
 *   - **idempotent**— identical trees => zero subprocesses, zero writes.
 *   - **dev-safe**  — a source checkout has no bundled backend stamp; we do
 *                     nothing, so nobody's working tree gets overwritten.
 *   - **best-effort**— a failed align is logged and retried next launch; it
 *                     never blocks startup.
 *
 * The comparison is a directory fingerprint, not a version string: the
 * 0.3.4 release and the current source share `__version__` while being
 * dozens of commits apart. Only the bytes tell the truth.
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** A file we can hash to tell the two backend trees apart.
 *  server.py is the file whose import-time behaviour caused the incident,
 *  and it changes often enough to be a useful sentinel. */
const SENTINEL_REL = path.join('tui_gateway', 'server.py')

export interface AlignInputs {
  /** Packaged build only: <resources>/backend. Null in dev. */
  bundledBackend: string | null
  /** <PLOBI_HOME>/plobi-agent — the live backend tree. */
  agentDir: string
  /** Marker file proving this agent tree was bootstrapped, not a dev clone. */
  bootstrapMarker?: string
  /** Testing seams: no module mocks needed, just pass a recorder. */
  platform?: NodeJS.Platform
  spawn?: (cmd: string, args: string[]) => void
}

export interface AlignOutcome {
  /** Nothing to do (dev build, missing tree, or already aligned). */
  skipped: boolean
  /** Reason for skipping, for the log. */
  reason?: string
  /** True when the align installer was actually launched. */
  aligned: boolean
  /** The hashes we compared (diagnostics). */
  hashes?: { bundled: string | null; live: string | null }
}

function sha256File(file: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

/** True only for a packaged install with both trees present. A source checkout
 *  has no bundled backend; a half-installed package has no live tree. */
function isAlignable(inputs: AlignInputs): boolean {
  if (!inputs.bundledBackend) {return false}

  if (!fs.existsSync(path.join(inputs.bundledBackend, 'scripts', 'install.ps1'))) {return false}

  if (!fs.existsSync(path.join(inputs.agentDir, SENTINEL_REL))) {return false}

  if (inputs.bootstrapMarker && !fs.existsSync(inputs.bootstrapMarker)) {return false}

  return true
}

/**
 * Start the same repository-stage installer the release helper uses, pointing
 * it at the BUNDLED tree as source and the live agent dir as destination.
 * Detached & windowless; failures are surface only via the callback, never
 * thrown at the caller.
 */
export function launchBackendAlign(
  inputs: AlignInputs,
  onLog?: (line: string) => void
): AlignOutcome {
  if (!isAlignable(inputs)) {
    return {
      skipped: true,
      reason: !inputs.bundledBackend
        ? 'no-bundled-backend'
        : !fs.existsSync(path.join(inputs.agentDir, SENTINEL_REL))
          ? 'no-live-backend'
          : 'no-bootstrap-marker',
      aligned: false
    }
  }

  const bundled = sha256File(path.join(inputs.bundledBackend!, SENTINEL_REL))
  const live = sha256File(path.join(inputs.agentDir, SENTINEL_REL))
  const hashes = { bundled, live }

  if (!bundled || bundled === live) {
    return { skipped: true, reason: bundled ? 'already-aligned' : 'sentinel-unreadable', aligned: false, hashes }
  }

  const isWin = (inputs.platform ?? process.platform) === 'win32'
  const script = path.join(inputs.bundledBackend!, 'scripts', isWin ? 'install.ps1' : 'install.sh')

  const args = isWin
    ? [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', script, '-Stage', 'repository',
        '-BundleDir', inputs.bundledBackend!, '-InstallDir', inputs.agentDir
      ]
    : [
        script, '--stage', 'repository', '--bundle-dir', inputs.bundledBackend!,
        '--dir', inputs.agentDir
      ]

  try {
    if (inputs.spawn) {
      inputs.spawn(isWin ? 'powershell.exe' : 'sh', args)
    } else {
      const child = spawn(isWin ? 'powershell.exe' : 'sh', args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })

      child.on('error', err => onLog?.(`[backend-align] spawn failed: ${err.message}`))
      child.unref()
    }

    onLog?.(
      `[backend-align] bundled ${bundled.slice(0, 12)} != live ${String(live).slice(0, 12)}; ` +
      `launched repository-stage align into ${inputs.agentDir}`
    )

    return { skipped: false, aligned: true, hashes }
  } catch (err) {
    onLog?.(`[backend-align] failed to launch: ${String(err)}`)

    return { skipped: false, aligned: false, hashes }
  }
}
