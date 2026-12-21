/**
 * OfficeSDK Local Runtime client (Protocol 5).
 *
 * Implements 4-byte big-endian length-prefixed UTF-8 JSON framing over stdio
 * pipes for `offline-kit-runtime serve --work <dir>`.
 * Zero external dependencies.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

export const SUPPORTED_PROTOCOL_VERSION = '5'
export const DEFAULT_OFFICESDK_VERSION = '0.3.0-rc.33'

export function currentTargetTriple(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin'
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin'
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc'
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc'
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu'
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu'
  return `${arch}-${platform}`
}

export function runtimeBinaryName(platform = process.platform) {
  return platform === 'win32' ? 'offline-kit-runtime.exe' : 'offline-kit-runtime'
}

export function resolveInstalledOfficeSdk(baseDir) {
  const sdkRoot = path.resolve(baseDir)
  const target = currentTargetTriple()
  const binName = runtimeBinaryName()
  const runtimePath = path.join(sdkRoot, 'vendor', 'kit', target, binName)
  const editorPkgPath = path.join(
    sdkRoot,
    'node_modules',
    '@officesdk',
    'officesdk-core-editor',
    'package.json'
  )
  const hasRuntime = existsSync(runtimePath)
  const hasEditor = existsSync(editorPkgPath)
  return {
    available: hasRuntime && hasEditor,
    hasRuntime,
    hasEditor,
    sdkRoot,
    target,
    runtimePath: hasRuntime ? runtimePath : null,
    editorPkgPath: hasEditor ? editorPkgPath : null
  }
}

export function encodeFrame(payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8')
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(json.length, 0)
  return Buffer.concat([header, json])
}

export class FrameDecoder {
  constructor(onFrame) {
    this.onFrame = onFrame
    this.buffer = Buffer.alloc(0)
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0)
      if (this.buffer.length < 4 + length) break
      const slice = this.buffer.subarray(4, 4 + length)
      this.buffer = this.buffer.subarray(4 + length)
      const msg = JSON.parse(slice.toString('utf8'))
      this.onFrame(msg)
    }
  }
}

export class OfficeSdkRuntimeClient {
  constructor({ runtimePath, workDir, commandArgs, spawnFn = spawn, timeoutMs = 30000 }) {
    this.runtimePath = runtimePath
    this.workDir = workDir
    this.commandArgs = commandArgs ?? ['serve', '--work', workDir]
    this.spawnFn = spawnFn
    this.timeoutMs = timeoutMs
    this.proc = null
    this.nextId = 1
    this.pending = new Map()
    this.ready = false
    this.readyInfo = null
    this.stderrChunks = []
  }

  async start() {
    if (this.proc) return this.readyInfo
    mkdirSync(this.workDir, { recursive: true })

    // Protocol 5: POSIX uses 4 pipes (stdin/stdout/stderr/fd3 bidirectional);
    // Windows uses 5 pipes (fd3 write, fd4 read).
    const stdio = process.platform === 'win32'
      ? ['pipe', 'pipe', 'pipe', 'pipe', 'pipe']
      : ['pipe', 'pipe', 'pipe', 'pipe']

    const proc = this.spawnFn(this.runtimePath, this.commandArgs, { stdio })
    this.proc = proc

    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          this.dispose()
          reject(new Error(`OfficeSDK runtime ready handshake timed out (${this.timeoutMs}ms)`))
        }
      }, this.timeoutMs)

      const decoder = new FrameDecoder(msg => {
        if (!this.ready && msg && msg.ready === true) {
          if (String(msg.protocolVersion) !== SUPPORTED_PROTOCOL_VERSION) {
            clearTimeout(timer)
            settled = true
            this.dispose()
            reject(
              new Error(
                `Unsupported OfficeSDK protocolVersion: ${msg.protocolVersion} (expected ${SUPPORTED_PROTOCOL_VERSION})`
              )
            )
            return
          }
          this.ready = true
          this.readyInfo = msg
          clearTimeout(timer)
          settled = true
          resolve(msg)
          return
        }

        if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)
          this.pending.delete(msg.id)
          clearTimeout(entry.timer)
          entry.resolve(msg)
        }
      })

      proc.stdout.on('data', chunk => {
        try {
          decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        } catch (err) {
          if (!settled) {
            clearTimeout(timer)
            settled = true
            reject(err)
          }
        }
      })

      proc.stderr.on('data', chunk => {
        this.stderrChunks.push(chunk.toString('utf8'))
        if (this.stderrChunks.length > 20) this.stderrChunks.shift()
      })

      proc.on('error', err => {
        if (!settled) {
          clearTimeout(timer)
          settled = true
          reject(err)
        }
        this._rejectAll(err)
      })

      proc.on('exit', (code, signal) => {
        const err = new Error(
          `OfficeSDK runtime exited (code=${code}, signal=${signal})${
            this.stderrChunks.length ? `: ${this.stderrChunks.join('').trim()}` : ''
          }`
        )
        if (!settled) {
          clearTimeout(timer)
          settled = true
          reject(err)
        }
        this._rejectAll(err)
        this.proc = null
        this.ready = false
      })
    })
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    this.pending.clear()
  }

  async request(payload, timeoutMs = this.timeoutMs) {
    if (!this.proc || !this.ready) {
      throw new Error('OfficeSDK runtime is not started or not ready')
    }
    const id = String(this.nextId++)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`OfficeSDK request timed out: ${payload.op || 'unknown'} (id=${id})`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.proc.stdin.write(encodeFrame({ ...payload, id }))
    })
  }

  open(filePath) {
    return this.request({ op: 'open', path: path.resolve(filePath) })
  }

  newDocument(suite) {
    return this.request({ op: 'new', suite })
  }

  save(documentId, targetPath) {
    return this.request({
      op: 'save',
      documentId,
      ...(targetPath ? { path: path.resolve(targetPath) } : {})
    })
  }

  close(documentId) {
    return this.request({ op: 'close', documentId })
  }

  dispose() {
    if (!this.proc) return
    const p = this.proc
    this.proc = null
    this.ready = false
    this._rejectAll(new Error('OfficeSDK runtime disposed'))
    try {
      p.stdin.end()
      p.kill()
    } catch {
      // ignore already exited
    }
  }
}
