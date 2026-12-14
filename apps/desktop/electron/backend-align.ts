/**
 * 启动期「两棵后端树对齐」检查。
 *
 * 一个产品一个版本：打包安装把后端源码放在 <resources>/backend，真正跑的是
 * <PLOBI_HOME>/plobi-agent。两者必须逐字节一致，否则桌面端跑的是旧源码，
 * 而版本号照样显示 0.3.6 —— 0.3.6 安装版卡在 CONNECTING 就是这么来的。
 *
 * 2026-12-11 三处修正（现场：安装版连接卡死 + 后端源码没换新）：
 *
 * 1. **不再 fire-and-forget**。原来 launchBackendAlign 一 spawn 就返回
 *    `aligned: true`，调用方也没 await，于是 ensureRuntime 立刻起后端、把
 *    plobi-agent 下的 python.exe / 源码句柄锁住，同时 installer 正在删同一个
 *    目录 —— 删除失败 + 复制进旧目录 = 嵌套污染。现在等待 installer 退出，
 *    并按 sentinel 哈希复核真实结果。
 * 2. **marker 缺失不再跳过对齐**。marker 只是「这个目录跑完过 bootstrap」的
 *    凭证；`-Stage repository` 这条路径本来就不写它（finalize 阶段才写），
 *    于是 isAlignable() 永远返回 false，纠偏机制形同不存在。现在 marker 缺失
 *    只记一行日志，照常对齐。
 * 3. **报告真实结局**。aligned 只在「复核后 live 与 bundled 哈希一致」时为
 *    true，不再把「spawn 出去了」当成功。
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** A file we can hash to tell the two backend trees apart.
 *  server.py is the file whose import-time behaviour caused the incident,
 *  and it changes often enough to be a useful sentinel. */
const SENTINEL_REL = path.join('tui_gateway', 'server.py')

/** 复制 2400+ 个文件的实测耗时在个位数秒；给到 10 分钟是防僵尸进程把启动吊死。 */
const DEFAULT_ALIGN_TIMEOUT_MS = 10 * 60 * 1000

export interface AlignInputs {
  /** Packaged build only: <resources>/backend. Null in dev. */
  bundledBackend: string | null
  /** <PLOBI_HOME>/plobi-agent — the live backend tree. */
  agentDir: string
  /** Marker file proving this agent tree was bootstrapped. Diagnostics only —
   *  its absence no longer disables the align pass (the repository stage never
   *  wrote it, which is exactly why the 0.3.6 machine never self-corrected). */
  bootstrapMarker?: string
  /** Testing seams: no module mocks needed, just pass a recorder. */
  platform?: NodeJS.Platform
  spawn?: (cmd: string, args: string[]) => Promise<number | null> | number | null | void
  timeoutMs?: number
}

export interface AlignOutcome {
  /** Nothing to do (dev build, missing tree, or already aligned). */
  skipped: boolean
  /** Reason for skipping, for the log. */
  reason?: string
  /** True only when the live sentinel hash matches the bundled one afterwards. */
  aligned: boolean
  /** True when the align installer was actually started. */
  launched?: boolean
  /** The hashes we compared (diagnostics). */
  hashes?: { bundled: string | null; live: string | null }
  /** Post-run live hash, so a failure is visible in the log without a second read. */
  liveAfter?: string | null
  /** Exit code of the align installer (null = unknown / killed / stubbed). */
  exitCode?: number | null
  /** Tail of the installer output, for the log. */
  output?: string
}

function sha256File(file: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

function tail(text: string, limit = 1200): string {
  const trimmed = text.trim()

  return trimmed.length > limit ? `…${trimmed.slice(-limit)}` : trimmed
}

function runChild(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise(resolve => {
    const chunks: string[] = []

    let settled = false

    const finish = (code: number | null, extra?: string) => {
      if (settled) {return}

      settled = true
      clearTimeout(timer)
      resolve({ code, output: chunks.join('') + (extra ?? '') })
    }

    let child: ReturnType<typeof spawn>

    try {
      child = spawn(cmd, args, { detached: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      resolve({ code: null, output: `spawn error: ${String(err)}` })

      return
    }

    const timer = setTimeout(() => {
      try {child.kill()} catch {
        // 进程可能已经退出（close 已 fires），kill 抛错无所谓，结果照旧回报。
      }

      finish(null, `\n[backend-align] timed out after ${timeoutMs}ms`)
    }, timeoutMs)

    child.stdout?.on('data', d => chunks.push(String(d)))
    child.stderr?.on('data', d => chunks.push(String(d)))
    child.on('error', err => finish(null, `\n[backend-align] spawn error: ${err.message}`))
    child.on('close', code => finish(code))
  })
}

/**
 * Start the same repository-stage installer the release helper uses, pointing it
 * at the BUNDLED tree as source and the live agent dir as destination, then
 * verify the result by hashing the sentinel again.
 *
 * Never throws: failures come back as `aligned: false` plus a log line, because
 * a failed align must not stop the desktop from booting — it must only be loud.
 */
export async function launchBackendAlign(
  inputs: AlignInputs,
  onLog?: (line: string) => void
): Promise<AlignOutcome> {
  if (!inputs.bundledBackend) {
    return { skipped: true, reason: 'no-bundled-backend', aligned: false }
  }

  const isWin = (inputs.platform ?? process.platform) === 'win32'
  const scriptName = isWin ? 'install.ps1' : 'install.sh'

  if (!fs.existsSync(path.join(inputs.bundledBackend, 'scripts', scriptName))) {
    return { skipped: true, reason: 'no-bundled-installer', aligned: false }
  }

  if (!fs.existsSync(path.join(inputs.agentDir, SENTINEL_REL))) {
    return { skipped: true, reason: 'no-live-backend', aligned: false }
  }

  const bundled = sha256File(path.join(inputs.bundledBackend, SENTINEL_REL))
  const live = sha256File(path.join(inputs.agentDir, SENTINEL_REL))
  const hashes = { bundled, live }

  if (!bundled) {
    return { skipped: true, reason: 'sentinel-unreadable', aligned: false, hashes }
  }

  if (bundled === live) {
    return { skipped: true, reason: 'already-aligned', aligned: false, hashes }
  }

  if (inputs.bootstrapMarker && !fs.existsSync(inputs.bootstrapMarker)) {
    onLog?.(
      `[backend-align] bootstrap marker missing at ${inputs.bootstrapMarker}; ` +
      'aligning anyway (the repository stage never writes it)'
    )
  }

  const script = path.join(inputs.bundledBackend, 'scripts', scriptName)

  const args = isWin
    ? [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', script, '-Stage', 'repository',
        '-BundleDir', inputs.bundledBackend, '-InstallDir', inputs.agentDir
      ]
    : [
        script, '--stage', 'repository', '--bundle-dir', inputs.bundledBackend,
        '--dir', inputs.agentDir
      ]

  const cmd = isWin ? 'powershell.exe' : 'sh'

  let exitCode: number | null = null
  let output = ''

  try {
    if (inputs.spawn) {
      // Test seam: the caller owns the side effects, so there is nothing
      // meaningful to verify here.
      const res = await inputs.spawn(cmd, args)

      exitCode = typeof res === 'number' ? res : null

      onLog?.(
        `[backend-align] bundled ${String(bundled).slice(0, 12)} != live ${String(live).slice(0, 12)}; ` +
        `launched repository-stage align into ${inputs.agentDir} (stubbed spawn)`
      )

      return { skipped: false, aligned: true, launched: true, hashes, exitCode }
    }

    const result = await runChild(cmd, args, inputs.timeoutMs ?? DEFAULT_ALIGN_TIMEOUT_MS)

    exitCode = result.code
    output = tail(result.output)

    onLog?.(
      `[backend-align] bundled ${String(bundled).slice(0, 12)} != live ${String(live).slice(0, 12)}; ` +
      `repository-stage align finished with exit code ${String(exitCode)}`
    )
  } catch (err) {
    onLog?.(`[backend-align] failed to launch: ${String(err)}`)

    return { skipped: false, aligned: false, launched: false, hashes }
  }

  const liveAfter = sha256File(path.join(inputs.agentDir, SENTINEL_REL))
  const aligned = liveAfter === bundled

  if (aligned) {
    onLog?.(`[backend-align] live backend now matches the bundled tree (${String(liveAfter).slice(0, 12)})`)
  } else {
    onLog?.(
      `[backend-align] align did NOT take effect: bundled ${String(bundled).slice(0, 12)} vs live ` +
      `${String(liveAfter).slice(0, 12)} (exit ${String(exitCode)}). ` +
      `The installer refuses to copy into a locked tree — close Plobi and any backend python.exe, then relaunch.${output ? `\n${output}` : ''}`
    )
  }

  return { skipped: false, aligned, launched: true, hashes, liveAfter, exitCode, output }
}
