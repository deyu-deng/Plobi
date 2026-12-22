#!/usr/bin/env node
/**
 * Self-contained OfficeSDK Protocol 5 HTTP host service owned by `plugins/office`.
 *
 * Mounted by the Plobi host generically at `/api/plugins/office/service/*`.
 * Zero OfficeSDK-specific logic lives in `crates/gateway`.
 *
 * Announces `PLOBI_PLUGIN_SERVICE_READY port=<N>` on stdout once listening.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { handleGenOfficeRoute, resolveGenOfficeStatus } from './genoffice-host.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAX_COMMAND_FRAME_BYTES = 64 * 1024 * 1024
const SUPPORTED_PROTOCOL_VERSION = '5'
const SERVICE_PREFIX = '/api/plugins/office/service'

function currentTargetTriple() {
  const { arch, platform } = process
  if (arch === 'arm64' && platform === 'darwin') return 'aarch64-apple-darwin'
  if (arch === 'x64' && platform === 'darwin') return 'x86_64-apple-darwin'
  if (arch === 'x64' && platform === 'win32') return 'x86_64-pc-windows-msvc'
  if (arch === 'x64' && platform === 'linux') return 'x86_64-unknown-linux-gnu'
  if (arch === 'arm64' && platform === 'linux') return 'aarch64-unknown-linux-gnu'
  return `${arch}-${platform}`
}

function runtimeBinaryName() {
  return process.platform === 'win32' ? 'offline-kit-runtime.exe' : 'offline-kit-runtime'
}

function resolveSdkInstallation() {
  const candidates = []
  if (process.env.PLOBI_OFFICESDK_ROOT?.trim()) {
    candidates.push(process.env.PLOBI_OFFICESDK_ROOT.trim())
  }
  candidates.push(path.join(__dirname, '.officesdk'))
  if (process.env.PLOBI_PLUGIN_DIR?.trim()) {
    candidates.push(path.join(process.env.PLOBI_PLUGIN_DIR.trim(), '.officesdk'))
  }
  if (process.env.PLOBI_HOME?.trim()) {
    candidates.push(path.join(process.env.PLOBI_HOME.trim(), 'plugins', 'office', '.officesdk'))
  }
  const target = currentTargetTriple()
  let fallback = null
  for (const sdkRoot of candidates) {
    const runtimePath = path.join(sdkRoot, 'vendor', 'kit', target, runtimeBinaryName())
    const editorDistDir = path.join(sdkRoot, 'node_modules', '@officesdk', 'officesdk-core-editor', 'dist')
    const hasRuntime = fs.existsSync(runtimePath) && fs.statSync(runtimePath).isFile()
    const hasEditor =
      fs.existsSync(path.join(editorDistDir, 'bundle', 'offline-editor.js')) &&
      fs.existsSync(path.join(editorDistDir, 'resources', 'catalog.json'))
    const info = { sdkRoot, target, runtimePath, editorDistDir, hasRuntime, hasEditor, available: hasRuntime && hasEditor }
    if (info.available) return info
    if (!fallback && (hasRuntime || hasEditor)) fallback = info
  }
  const sdkRoot = path.join(__dirname, '.officesdk')
  return fallback || {
    sdkRoot,
    target,
    runtimePath: path.join(sdkRoot, 'vendor', 'kit', target, runtimeBinaryName()),
    editorDistDir: path.join(sdkRoot, 'node_modules', '@officesdk', 'officesdk-core-editor', 'dist'),
    hasRuntime: false,
    hasEditor: false,
    available: false
  }
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case '.js':
    case '.mjs': return 'application/javascript; charset=utf-8'
    case '.css': return 'text/css; charset=utf-8'
    case '.json': return 'application/json; charset=utf-8'
    case '.html':
    case '.htm': return 'text/html; charset=utf-8'
    case '.wasm': return 'application/wasm'
    case '.svg': return 'image/svg+xml'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    case '.woff2': return 'font/woff2'
    case '.woff': return 'font/woff'
    case '.ttf': return 'font/ttf'
    case '.otf': return 'font/otf'
    case '.ico': return 'image/x-icon'
    case '.txt':
    case '.map': return 'text/plain; charset=utf-8'
    default: return 'application/octet-stream'
  }
}

function parseByteRange(header) {
  if (!header || typeof header !== 'string') return null
  const m = /^bytes=(\d+)-(\d*)$/i.exec(header.trim().split(',')[0].trim())
  if (!m) return null
  const start = Number(m[1])
  const end = m[2] ? Number(m[2]) : undefined
  return Number.isFinite(start) ? { start, end } : null
}

function kitErrorStatus(resp) {
  switch (resp?.code) {
    case 'not-found':
    case 'file-not-found':
    case 'document-not-found':
    case 'resource-not-found':
      return 404
    case 'bad-request':
    case 'invalid-argument':
    case 'password-required':
    case 'invalid-password':
      return 400
    case 'conflict':
    case 'already-open':
      return 409
    default:
      return 500
  }
}

// ---------------------------------------------------------------------------
// Protocol 5 subprocess manager
// ---------------------------------------------------------------------------

class KitClient {
  constructor(child) {
    this.child = child
    this.nextId = 1
    this.pending = new Map()
    this.sideReady = new Map()
    this.sideWaiters = new Map()
    this.closedError = null
    this.readyInfo = null
    this.cmdBuf = Buffer.alloc(0)
    this.sideBuf = Buffer.alloc(0)

    this.sideStream = child.stdio[3]
    child.stderr.resume()

    child.stdout.on('data', chunk => this._onCmdData(chunk))
    child.stdout.on('end', () => this._failAll('office-kit stdout closed'))
    child.stdout.on('error', err => this._failAll(`office-kit stdout error: ${err.message}`))

    if (this.sideStream) {
      this.sideStream.on('data', chunk => this._onSideData(chunk))
      this.sideStream.on('end', () => this._failAll('office-kit side-stream closed'))
      this.sideStream.on('error', err => this._failAll(`office-kit side-stream error: ${err.message}`))
    }

    child.on('exit', (code, signal) => {
      this._failAll(`office-kit exited (code=${code}, signal=${signal})`)
    })

    this._readyPromise = new Promise((resolve, reject) => {
      this._resolveReady = resolve
      this._rejectReady = reject
    })
  }

  _failAll(reason) {
    if (this.closedError) return
    this.closedError = reason
    if (!this.readyInfo && this._rejectReady) {
      this._rejectReady(new Error(reason))
    }
    for (const [, waiter] of this.pending) waiter.reject(new Error(reason))
    this.pending.clear()
    for (const [, waiter] of this.sideWaiters) waiter.reject(new Error(reason))
    this.sideWaiters.clear()
  }

  _onCmdData(chunk) {
    this.cmdBuf = Buffer.concat([this.cmdBuf, chunk])
    while (this.cmdBuf.length >= 4) {
      const len = this.cmdBuf.readUInt32BE(0)
      if (len === 0 || len > MAX_COMMAND_FRAME_BYTES) {
        this._failAll(`invalid command frame length: ${len}`)
        return
      }
      if (this.cmdBuf.length < 4 + len) return
      const payload = this.cmdBuf.subarray(4, 4 + len)
      this.cmdBuf = this.cmdBuf.subarray(4 + len)
      let frame
      try {
        frame = JSON.parse(payload.toString('utf8'))
      } catch (err) {
        this._failAll(`invalid command frame JSON: ${err.message}`)
        return
      }
      if (!this.readyInfo) {
        if (frame?.ready !== true) {
          this._failAll(`unexpected kit initial frame: ${JSON.stringify(frame)}`)
          return
        }
        if (String(frame.protocolVersion || '') !== SUPPORTED_PROTOCOL_VERSION) {
          this._failAll(`unsupported kit protocolVersion '${frame.protocolVersion}'`)
          return
        }
        this.readyInfo = frame
        this._resolveReady(frame)
        continue
      }
      const id = frame?.id !== undefined ? String(frame.id) : null
      if (id && this.pending.has(id)) {
        const w = this.pending.get(id)
        this.pending.delete(id)
        w.resolve(frame)
      }
    }
  }

  _onSideData(chunk) {
    this.sideBuf = Buffer.concat([this.sideBuf, chunk])
    while (this.sideBuf.length >= 16) {
      const streamId = this.sideBuf.readBigUInt64BE(0)
      const byteLen = Number(this.sideBuf.readBigUInt64BE(8))
      if (this.sideBuf.length < 16 + byteLen) return
      const data = Buffer.from(this.sideBuf.subarray(16, 16 + byteLen))
      this.sideBuf = this.sideBuf.subarray(16 + byteLen)
      const key = streamId.toString()
      if (this.sideWaiters.has(key)) {
        const w = this.sideWaiters.get(key)
        this.sideWaiters.delete(key)
        w.resolve(data)
      } else {
        this.sideReady.set(key, data)
      }
    }
  }

  isAlive() {
    return !this.closedError && this.child.exitCode === null
  }

  async waitReady() {
    return this._readyPromise
  }

  request(payload) {
    if (this.closedError) return Promise.reject(new Error(this.closedError))
    const id = String(this.nextId++)
    const frame = Buffer.from(JSON.stringify({ ...payload, id }), 'utf8')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(frame.length, 0)
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(Buffer.concat([header, frame]), err => {
        if (err) {
          this.pending.delete(id)
          reject(err)
        }
      })
    })
  }

  readSideStream(streamId) {
    const key = BigInt(streamId).toString()
    if (this.sideReady.has(key)) {
      const data = this.sideReady.get(key)
      this.sideReady.delete(key)
      return Promise.resolve(data)
    }
    if (this.closedError) return Promise.reject(new Error(this.closedError))
    return new Promise((resolve, reject) => {
      this.sideWaiters.set(key, { resolve, reject })
    })
  }

  writeSideStream(streamId, buf) {
    if (!this.sideStream) throw new Error('side-stream fd 3 unavailable')
    const header = Buffer.alloc(16)
    header.writeBigUInt64BE(BigInt(streamId), 0)
    header.writeBigUInt64BE(BigInt(buf.length), 8)
    this.sideStream.write(header)
    if (buf.length > 0) this.sideStream.write(buf)
  }

  kill() {
    try {
      this.child.kill()
    } catch {}
  }
}

let activeKit = null
let startingKit = null

async function getOrSpawnKit() {
  if (activeKit && activeKit.isAlive()) return activeKit
  if (startingKit) return startingKit
  const info = resolveSdkInstallation()
  if (!info.hasRuntime) {
    throw new Error(`offline-kit-runtime not found at ${info.runtimePath}`)
  }
  const workDir = path.join(
    process.env.PLOBI_HOME?.trim() || path.join(__dirname, '.work'),
    'office-work'
  )
  fs.mkdirSync(workDir, { recursive: true })
  startingKit = (async () => {
    const child = spawn(info.runtimePath, ['serve', '--work', workDir], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe']
    })
    const client = new KitClient(child)
    await client.waitReady()
    activeKit = client
    return client
  })()
  try {
    return await startingKit
  } finally {
    startingKit = null
  }
}

process.on('exit', () => activeKit?.kill())
process.on('SIGTERM', () => { activeKit?.kill(); process.exit(0) })
process.on('SIGINT', () => { activeKit?.kill(); process.exit(0) })

// ---------------------------------------------------------------------------
// High-fidelity LibreOffice PDF preview fallback (`/preview-pdf`)
// ---------------------------------------------------------------------------

const ALLOWED_PREVIEW_EXTS = new Set([
  '.docx', '.doc', '.xlsx', '.xls', '.xlsm', '.pptx', '.ppt', '.rtf', '.odt', '.odp', '.csv', '.tsv'
])

function resolveLibreOfficeBinary() {
  const candidates = []
  if (process.env.SOFFICE_PATH?.trim()) candidates.push(process.env.SOFFICE_PATH.trim())
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    candidates.push(path.join(dir, process.platform === 'win32' ? 'soffice.exe' : 'soffice'))
  }
  candidates.push(
    '/opt/homebrew/bin/soffice',
    '/usr/local/bin/soffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/bin/soffice'
  )
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {}
  }
  return null
}

const pdfConversions = new Map()

function officeWorkDir() {
  return path.join(
    process.env.PLOBI_HOME?.trim() || path.join(__dirname, '.work'),
    'office-work'
  )
}

const CJK_FONT_SUBSTITUTIONS = [
  ['msyh', '微软雅黑', 'Hiragino Sans GB'],
  ['msyh_en', 'Microsoft YaHei', 'Hiragino Sans GB'],
  ['dengxian', '等线', 'Hiragino Sans GB'],
  ['dengxian_en', 'DengXian', 'Hiragino Sans GB'],
  ['simsun', '宋体', 'Songti SC'],
  ['simsun_en', 'SimSun', 'Songti SC'],
  ['simhei', '黑体', 'Heiti SC'],
  ['simhei_en', 'SimHei', 'Heiti SC']
]

function ensureLibreOfficeFontProfile(profileDir) {
  const userDir = path.join(profileDir, 'user')
  fs.mkdirSync(userDir, { recursive: true })
  const xcuPath = path.join(userDir, 'registrymodifications.xcu')
  const nodes = CJK_FONT_SUBSTITUTIONS.map(([id, from, to]) => `
    <node oor:name="${id}" oor:op="replace">
      <prop oor:name="ReplaceFont" oor:type="xs:string"><value>${from}</value></prop>
      <prop oor:name="SubstituteFont" oor:type="xs:string"><value>${to}</value></prop>
      <prop oor:name="Always" oor:type="xs:boolean"><value>true</value></prop>
      <prop oor:name="OnScreenOnly" oor:type="xs:boolean"><value>false</value></prop>
    </node>`).join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <item oor:path="/org.openoffice.Office.Common/Font/Substitution/FontPairs">${nodes}
  </item>
</oor:items>
`
  fs.writeFileSync(xcuPath, xml, 'utf8')
}

async function convertOfficeToPdf(srcPath) {
  const resolved = path.resolve(srcPath)
  const ext = path.extname(resolved).toLowerCase()
  if (!ALLOWED_PREVIEW_EXTS.has(ext)) {
    throw new Error(`不支持的 Office 文件格式: ${ext || '(无扩展名)'}`)
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`文件不存在: ${resolved}`)
  }
  const soffice = resolveLibreOfficeBinary()
  if (!soffice) {
    throw new Error('未检测到 LibreOffice (soffice)，无法生成保版式预览')
  }

  const stat = fs.statSync(resolved)
  const key = crypto
    .createHash('sha256')
    .update(`v2|${resolved}|${stat.mtimeMs}|${stat.size}`)
    .digest('hex')
    .slice(0, 24)

  const cacheDir = path.join(officeWorkDir(), 'preview-cache')
  const jobDir = path.join(cacheDir, key)
  const profileDir = path.join(cacheDir, 'lo-profile-v2')
  fs.mkdirSync(jobDir, { recursive: true })
  ensureLibreOfficeFontProfile(profileDir)

  const baseName = path.basename(resolved, ext)
  const cachedPdf = path.join(jobDir, `${baseName}.pdf`)
  if (fs.existsSync(cachedPdf) && fs.statSync(cachedPdf).size > 0) {
    return cachedPdf
  }

  if (pdfConversions.has(key)) {
    return pdfConversions.get(key)
  }

  const task = new Promise((resolve, reject) => {
    const profileUrl = pathToFileURL(profileDir).href
    const child = spawn(
      soffice,
      [
        `-env:UserInstallation=${profileUrl}`,
        '--headless',
        '--nologo',
        '--norestore',
        '--convert-to',
        'pdf',
        '--outdir',
        jobDir,
        resolved
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    let stderr = ''
    child.stderr.on('data', chunk => {
      if (stderr.length < 2048) stderr += chunk.toString('utf8')
    })
    child.stdout.resume()
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error('LibreOffice 转换超时（60s）'))
    }, 60_000)
    child.on('error', err => {
      clearTimeout(timer)
      reject(new Error(`启动 LibreOffice 失败: ${err.message}`))
    })
    child.on('exit', code => {
      clearTimeout(timer)
      if (fs.existsSync(cachedPdf) && fs.statSync(cachedPdf).size > 0) {
        resolve(cachedPdf)
        return
      }
      const fallbackPdf = fs.readdirSync(jobDir).find(name => name.toLowerCase().endsWith('.pdf'))
      if (fallbackPdf) {
        const full = path.join(jobDir, fallbackPdf)
        if (fs.statSync(full).size > 0) {
          resolve(full)
          return
        }
      }
      reject(new Error(`LibreOffice 转换失败 (exit=${code})${stderr.trim() ? `: ${stderr.trim()}` : ''}`))
    })
  })

  pdfConversions.set(key, task)
  try {
    return await task
  } finally {
    pdfConversions.delete(key)
  }
}

// ---------------------------------------------------------------------------
// Host HTML page (`/host`)
// ---------------------------------------------------------------------------

const OFFICE_HOST_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:;" />
  <title>Plobi Office</title>
  <style>
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
      background: #f5f6f8;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    #editor-root { width: 100%; height: 100%; position: relative; overflow: hidden; }
    #status-overlay {
      position: fixed; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 10px;
      background: rgba(255, 255, 255, 0.94); color: #475569; font-size: 13px; z-index: 9999;
    }
    #status-overlay.hidden { display: none; }
    .spinner {
      width: 22px; height: 22px; border: 2px solid #cbd5e1;
      border-top-color: #0f172a; border-radius: 50%; animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div id="editor-root"></div>
  <div id="status-overlay">
    <div class="spinner"></div>
    <div id="status-text">正在加载 Office 引擎...</div>
  </div>
  <script type="module">
    const BASE = window.location.pathname.endsWith('/host')
      ? window.location.pathname.slice(0, -'/host'.length)
      : '${SERVICE_PREFIX}';
    const {
      createOfflineEditor,
      parseResourceCatalog,
      EDITOR_CAPABILITIES
    } = await import(\`\${BASE}/sdk/bundle/offline-editor.js\`);

    const params = new URLSearchParams(window.location.search);
    const filePath = params.get('path') || '';
    const requestedMode = params.get('mode') === 'readonly' ? 'readonly' : 'edit';
    const requestedLang = params.get('lang') || 'zh-CN';
    const container = document.getElementById('editor-root');
    const overlay = document.getElementById('status-overlay');
    const statusText = document.getElementById('status-text');

    let editor = null;
    let documentId = null;
    let dirty = false;
    let changeChain = Promise.resolve();
    let saving = false;

    function notifyParent(type, payload = {}) {
      try {
        window.parent?.postMessage({ source: 'plobi-office-sdk', type, ...payload }, '*');
      } catch {}
    }

    function showError(message, extra = {}) {
      statusText.textContent = message;
      overlay.classList.remove('hidden');
      const sp = overlay.querySelector('.spinner');
      if (sp) sp.style.display = 'none';
      notifyParent('error', { message, ...extra });
    }

    window.addEventListener('error', (ev) => {
      if (!documentId) showError(ev?.message || 'Office 引擎脚本错误');
    });
    window.addEventListener('unhandledrejection', (ev) => {
      if (!documentId) {
        const reason = ev?.reason;
        showError(String(reason?.message || reason || 'Office 引擎初始化异常'), {
          code: reason?.code,
          detail: reason?.detail
        });
      }
    });

    async function apiJson(url, opts = {}) {
      const resp = await fetch(url, {
        ...opts,
        headers: { 'content-type': 'application/json', ...(opts.headers || {}) }
      });
      const data = await resp.json().catch(() => ({ ok: false, error: \`HTTP \${resp.status}\` }));
      if (!resp.ok || data.ok === false) {
        const err = new Error(data.hint || data.message || data.error || data.code || \`HTTP \${resp.status}\`);
        if (data.code) err.code = data.code;
        if (data.detail) err.detail = data.detail;
        throw err;
      }
      return data;
    }

    function enqueueChange(changeBody) {
      dirty = true;
      notifyParent('dirty', { unsaved: true });
      changeChain = changeChain
        .then(() => apiJson(\`\${BASE}/change\`, {
          method: 'POST',
          body: JSON.stringify({ documentId, body: changeBody })
        }))
        .catch((err) => notifyParent('change-error', { message: String(err?.message || err) }));
    }

    async function saveDocument() {
      if (!editor || !documentId || saving) return;
      saving = true;
      notifyParent('saving', { saving: true });
      try {
        await editor.prepare();
        await changeChain;
        const res = await apiJson(\`\${BASE}/save\`, {
          method: 'POST',
          body: JSON.stringify({ documentId })
        });
        dirty = false;
        notifyParent('dirty', { unsaved: false });
        notifyParent('saved', { ok: true, rebound: res.rebound || null });
      } catch (err) {
        notifyParent('saved', { ok: false, error: String(err?.message || err) });
      } finally {
        saving = false;
        notifyParent('saving', { saving: false });
      }
    }

    function closeBeacon() {
      if (!documentId) return;
      const id = documentId;
      documentId = null;
      try { editor?.destroy(); editor = null; } catch {}
      try {
        navigator.sendBeacon(\`\${BASE}/close\`, new Blob([JSON.stringify({ documentId: id })], { type: 'application/json' }));
      } catch {}
    }

    window.addEventListener('pagehide', closeBeacon);
    window.addEventListener('beforeunload', closeBeacon);
    window.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        if (requestedMode === 'edit') void saveDocument();
      }
    });
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || msg.source !== 'plobi-office-host') return;
      if (msg.type === 'save') void saveDocument();
      else if (msg.type === 'undo' && editor?.undo) void editor.undo();
      else if (msg.type === 'redo' && editor?.redo) void editor.redo();
    });

    async function boot() {
      if (!filePath) { showError('缺少文件路径参数'); return; }
      statusText.textContent = '正在加载资源清单...';
      const catalogResp = await fetch(\`\${BASE}/sdk/resources/catalog.json\`);
      if (!catalogResp.ok) throw new Error(\`资源清单加载失败 (\${catalogResp.status})\`);
      const catalog = parseResourceCatalog(await catalogResp.json());

      statusText.textContent = '正在解析文档...';
      const opened = await apiJson(\`\${BASE}/open\`, {
        method: 'POST',
        body: JSON.stringify({ path: filePath })
      });

      documentId = opened.documentId;
      const suite = opened.suite;
      const fileName = filePath.split(/[\\\\/]/).pop() || filePath;
      const mode = suite === 'pdf' ? 'readonly' : requestedMode;
      const language = suite === 'sheet' ? 'zh-CN' : requestedLang;

      const fontProvider = {
        async getSystemCatalog() {
          const fc = await apiJson(\`\${BASE}/fonts/catalog\`, { method: 'GET' });
          return {
            status: 'available',
            pending: Boolean(fc.pending),
            catalog: {
              schemaVersion: fc.schemaVersion || 'font-catalog-v1',
              catalogVersion: fc.catalogVersion || 'font-resource-cache-v1',
              fonts: Array.isArray(fc.fonts) ? fc.fonts : []
            }
          };
        },
        async readResource(resourceId) {
          const r = await fetch(\`\${BASE}/fonts/resource/\${encodeURIComponent(resourceId)}\`);
          if (!r.ok) throw new Error(\`font read failed: \${r.status}\`);
          return new Uint8Array(await r.arrayBuffer());
        }
      };

      const assets = {
        baseUrl: \`\${BASE}/media/\${encodeURIComponent(documentId)}/\`,
        resolveReadUrl(resourceRef, info) {
          const purpose = info?.purpose === 'download' ? 'download' : 'display';
          return \`\${BASE}/media/\${encodeURIComponent(documentId)}/\${encodeURIComponent(resourceRef)}?purpose=\${purpose}\`;
        }
      };

      const fileInfo = { id: documentId, name: fileName };
      if ((suite === 'document' || suite === 'sheet') && opened.file && EDITOR_CAPABILITIES?.fileMetadata) {
        if (Number.isInteger(opened.file.createdAt) && opened.file.createdAt > 0) fileInfo.createdAt = opened.file.createdAt;
        if (Number.isInteger(opened.file.updatedAt) && opened.file.updatedAt > 0) fileInfo.updatedAt = opened.file.updatedAt;
        if (Number.isInteger(opened.file.size) && opened.file.size >= 0) fileInfo.size = opened.file.size;
      }

      const opts = {
        container, suite, content: opened.content, mode, language, direction: 'ltr',
        resources: { baseUrl: \`\${BASE}/sdk/resources/\`, catalog },
        fontProvider, assets, file: fileInfo
      };

      if (mode === 'edit') {
        if (suite === 'document' || suite === 'presentation') {
          opts.nextChangeSetRevision = typeof opened.nextChangeSetRevision === 'number' ? opened.nextChangeSetRevision : 0;
        }
        if (suite === 'sheet' || suite === 'document' || (suite === 'presentation' && EDITOR_CAPABILITIES?.presentationComment)) {
          opts.user = { uid: 'plobi-local', name: 'Plobi' };
        }
        opts.attachment = {
          store: {
            async store(input) {
              const ext = input?.extension || 'png';
              const qs = new URLSearchParams({ extension: ext });
              if (input?.kind) qs.set('kind', input.kind);
              const rawBytes = input?.bytes instanceof Uint8Array
                ? input.bytes
                : input?.file ? new Uint8Array(await input.file.arrayBuffer()) : new Uint8Array();
              const resp = await fetch(\`\${BASE}/media/\${encodeURIComponent(documentId)}?\${qs.toString()}\`, {
                method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: rawBytes
              });
              const data = await resp.json();
              if (!resp.ok || !data.ok) throw new Error(data.error || \`media upload failed (\${resp.status})\`);
              return data.reference;
            },
            async cancel(resourceRef) {
              await fetch(\`\${BASE}/media/\${encodeURIComponent(documentId)}/cancel\`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ reference: resourceRef })
              }).catch(() => {});
            }
          }
        };
      }

      statusText.textContent = '正在渲染文档...';
      editor = createOfflineEditor(opts);
      editor.on('change', (ev) => enqueueChange(ev.body));
      editor.on('saveIntent', () => { if (mode === 'edit') void saveDocument(); });
      editor.on('stateChange', (st) => {
        if (st?.phase === 'ready') {
          overlay.classList.add('hidden');
          notifyParent('ready', { suite, documentId, mode, unsaved: Boolean(opened.unsaved) });
        } else if (st?.phase === 'failed') {
          showError(st?.error?.message || '编辑器初始化失败');
        }
      });
      editor.on('transferFault', (fault) => {
        notifyParent('error', { message: fault?.message || '文档同步异常' });
      });

      await editor.start();
      overlay.classList.add('hidden');
      notifyParent('ready', { suite, documentId, mode, unsaved: Boolean(opened.unsaved) });
    }

    boot().catch((err) => showError(String(err?.message || err), {
      code: err?.code,
      detail: err?.detail
    }));
  </script>
</body>
</html>`

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

function sendJson(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*'
  })
  res.end(status === 204 ? undefined : JSON.stringify(data))
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > limit) {
        reject(new Error('request body exceeds size limit'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname
    const method = req.method || 'GET'

    if (method === 'OPTIONS') {
      sendJson(res, 204, null)
      return
    }

    if (pathname.startsWith('/genoffice/')) {
      await handleGenOfficeRoute(req, res, url, pathname, method, { sendJson, readBody })
      return
    }

    if (method === 'GET' && pathname === '/status') {
      const info = resolveSdkInstallation()
      const genOffice = resolveGenOfficeStatus()
      const ready = activeKit?.isAlive() ? activeKit.readyInfo : null
      sendJson(res, 200, {
        ok: true,
        available: info.available,
        hasRuntime: info.hasRuntime,
        hasEditor: info.hasEditor,
        hasGenOffice: genOffice.hasGenOffice,
        hasGenOfficeCli: genOffice.hasGenOfficeCli,
        hasLibreOffice: Boolean(resolveLibreOfficeBinary()),
        target: info.target,
        running: Boolean(ready),
        kitVersion: ready?.kitVersion ?? null,
        protocolVersion: ready?.protocolVersion ?? null,
        capabilities: ready?.capabilities ?? null
      })
      return
    }

    if (method === 'GET' && pathname === '/preview-pdf') {
      const targetPath = url.searchParams.get('path') || ''
      if (!targetPath) {
        sendJson(res, 400, { ok: false, error: 'missing path parameter' })
        return
      }
      const pdfPath = await convertOfficeToPdf(targetPath)
      const data = fs.readFileSync(pdfPath)
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'cache-control': 'private, max-age=300',
        'access-control-allow-origin': '*'
      })
      res.end(data)
      return
    }

    if (method === 'GET' && pathname === '/host') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*'
      })
      res.end(OFFICE_HOST_HTML)
      return
    }

    if (method === 'GET' && pathname.startsWith('/sdk/')) {
      const info = resolveSdkInstallation()
      if (!info.hasEditor) {
        sendJson(res, 503, { error: 'officesdk-core-editor dist not installed' })
        return
      }
      const rel = decodeURIComponent(pathname.slice('/sdk/'.length))
      const resolved = path.resolve(info.editorDistDir, rel)
      if (!resolved.startsWith(path.resolve(info.editorDistDir) + path.sep)) {
        sendJson(res, 400, { error: 'invalid sdk path' })
        return
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        sendJson(res, 404, { error: 'sdk asset not found' })
        return
      }
      const data = fs.readFileSync(resolved)
      res.writeHead(200, {
        'content-type': mimeForPath(resolved),
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*'
      })
      res.end(data)
      return
    }

    if (method === 'GET' && pathname === '/fonts/catalog') {
      const kit = await getOrSpawnKit()
      const resp = await kit.request({ op: 'font-catalog' })
      sendJson(res, 200, resp)
      return
    }

    if (method === 'GET' && pathname.startsWith('/fonts/resource/')) {
      const resourceId = decodeURIComponent(pathname.slice('/fonts/resource/'.length))
      const kit = await getOrSpawnKit()
      const resp = await kit.request({ op: 'font-read', resourceId })
      if (!resp.ok) {
        sendJson(res, kitErrorStatus(resp), resp)
        return
      }
      const data = await kit.readSideStream(resp.stream)
      res.writeHead(200, {
        'content-type': resp.contentType || 'application/octet-stream',
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*'
      })
      res.end(data)
      return
    }

    if (method === 'GET' && pathname.startsWith('/media/')) {
      const rest = pathname.slice('/media/'.length)
      const slash = rest.indexOf('/')
      if (slash > 0) {
        const documentId = decodeURIComponent(rest.slice(0, slash))
        const reference = decodeURIComponent(rest.slice(slash + 1))
        const purpose = url.searchParams.get('purpose') === 'download' ? 'download' : 'display'
        const range = parseByteRange(req.headers.range)
        const payload = { op: 'open-media-read', documentId, reference, purpose }
        if (range) payload.range = range
        const kit = await getOrSpawnKit()
        const resp = await kit.request(payload)
        if (!resp.ok) {
          sendJson(res, kitErrorStatus(resp), resp)
          return
        }
        const data = await kit.readSideStream(resp.stream)
        res.writeHead(range ? 206 : 200, {
          'content-type': resp.contentType || 'application/octet-stream',
          'cache-control': 'private, max-age=300',
          'access-control-allow-origin': '*'
        })
        res.end(data)
        return
      }
    }

    if (method === 'POST') {
      const body = await readBody(req)
      if (['/open', '/change', '/save', '/close', '/discard'].includes(pathname)) {
        const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
        const kit = await getOrSpawnKit()
        const resp = await kit.request({ ...parsed, op: pathname.slice(1) })
        sendJson(res, resp.ok ? 200 : kitErrorStatus(resp), resp)
        return
      }
      if (pathname.startsWith('/media/')) {
        const rest = pathname.slice('/media/'.length)
        if (rest.endsWith('/cancel')) {
          const documentId = decodeURIComponent(rest.slice(0, -'/cancel'.length))
          const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
          if (parsed.reference) {
            const kit = await getOrSpawnKit()
            await kit.request({ op: 'cancel-media-write', documentId, reference: parsed.reference })
          }
          sendJson(res, 200, { ok: true })
          return
        }
        const documentId = decodeURIComponent(rest)
        const extension = (url.searchParams.get('extension') || 'png').replace(/^\./, '')
        const kind = url.searchParams.get('kind') || ''
        const begin = { op: 'begin-media-write', documentId, extension }
        if (kind) begin.kind = kind
        const kit = await getOrSpawnKit()
        const beginResp = await kit.request(begin)
        if (!beginResp.ok) {
          sendJson(res, kitErrorStatus(beginResp), beginResp)
          return
        }
        kit.writeSideStream(beginResp.stream, body)
        const finishResp = await kit.request({
          op: 'finish-media-write',
          documentId,
          stream: beginResp.stream
        })
        sendJson(res, finishResp.ok ? 200 : kitErrorStatus(finishResp), finishResp)
        return
      }
    }

    sendJson(res, 404, { error: 'office service route not found' })
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
})

const host = process.env.PLOBI_SERVICE_HOST || '127.0.0.1'
const port = Number(process.env.PLOBI_SERVICE_PORT || '0')
server.listen(port, host, () => {
  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port
  process.stdout.write(`PLOBI_PLUGIN_SERVICE_READY port=${actualPort}\n`)
})
