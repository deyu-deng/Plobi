/**
 * GenOffice pure-TS engine HTTP handler owned by `plugins/office`.
 *
 * Mounted under `/api/plugins/office/service/genoffice/*` by `office-host.mjs`.
 * Zero Office-specific logic lives in `crates/gateway`.
 * Zero Electron binary required — renders `RenderTree` directly in the browser iframe.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const PPTX_EXTS = new Set(['.pptx', '.potx', '.ppsx'])
const DOCX_EXTS = new Set(['.docx', '.docm'])
const XLSX_EXTS = new Set(['.xlsx', '.xlsm', '.xls'])
const SERVICE_PREFIX = '/api/plugins/office/service'

let cachedEngine = null
let cachedEngineError = null

function resolveEnginePath() {
  const candidates = [
    path.join(__dirname, '.genoffice', 'dist', 'engine.cjs'),
  ]
  if (process.env.PLOBI_PLUGIN_DIR?.trim()) {
    candidates.push(path.join(process.env.PLOBI_PLUGIN_DIR.trim(), '.genoffice', 'dist', 'engine.cjs'))
  }
  if (process.env.PLOBI_HOME?.trim()) {
    candidates.push(path.join(process.env.PLOBI_HOME.trim(), 'plugins', 'office', '.genoffice', 'dist', 'engine.cjs'))
  }
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function resolveCliPath() {
  const candidates = [
    path.join(__dirname, '.genoffice', 'src', 'packages', 'cli', 'dist', 'genoffice.cjs'),
  ]
  if (process.env.PLOBI_PLUGIN_DIR?.trim()) {
    candidates.push(path.join(process.env.PLOBI_PLUGIN_DIR.trim(), '.genoffice', 'src', 'packages', 'cli', 'dist', 'genoffice.cjs'))
  }
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function loadEngine() {
  if (cachedEngine) return cachedEngine
  const enginePath = resolveEnginePath()
  if (!enginePath) {
    cachedEngineError = 'GenOffice 引擎尚未构建（缺少 .genoffice/dist/engine.cjs）'
    throw new Error(cachedEngineError)
  }
  cachedEngine = require(enginePath)
  cachedEngineError = null
  return cachedEngine
}

export function resolveGenOfficeStatus() {
  const enginePath = resolveEnginePath()
  const cliPath = resolveCliPath()
  return {
    hasGenOffice: Boolean(enginePath),
    hasGenOfficeCli: Boolean(cliPath),
    enginePath: enginePath ? path.relative(__dirname, enginePath) : null,
    error: cachedEngineError,
  }
}

function mimeForMediaRef(ref) {
  const ext = path.extname(String(ref || '')).toLowerCase()
  switch (ext) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    case '.svg': return 'image/svg+xml'
    case '.bmp': return 'image/bmp'
    case '.tif':
    case '.tiff': return 'image/tiff'
    case '.emf': return 'image/x-emf'
    case '.wmf': return 'image/x-wmf'
    case '.mp4': return 'video/mp4'
    case '.mp3': return 'audio/mpeg'
    case '.wav': return 'audio/wav'
    default: return 'application/octet-stream'
  }
}

function atomicWriteFile(filePath, bytes) {
  const dir = path.dirname(filePath)
  const tmp = path.join(dir, `.plobi-tmp-${crypto.randomUUID()}${path.extname(filePath)}`)
  fs.writeFileSync(tmp, bytes)
  try {
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch {}
    throw err
  }
}

// Active document sessions kept in memory (capped cleanly to avoid leaks)
const sessions = new Map()
const MAX_SESSIONS = 12

function registerSession(entry) {
  const sessionId = crypto.randomUUID()
  entry.lastAccess = Date.now()
  sessions.set(sessionId, entry)
  if (sessions.size > MAX_SESSIONS) {
    let oldestKey = null
    let oldestTime = Infinity
    for (const [k, v] of sessions) {
      if (v.lastAccess < oldestTime) {
        oldestTime = v.lastAccess
        oldestKey = k
      }
    }
    if (oldestKey) sessions.delete(oldestKey)
  }
  return sessionId
}

function getSession(sessionId) {
  const s = sessions.get(sessionId)
  if (!s) return null
  s.lastAccess = Date.now()
  return s
}

function renderPptxSession(session, basePrefix) {
  const engine = loadEngine()
  const { opened, sessionId } = session
  const mediaResolver = (ref) => {
    if (!ref) return undefined
    if (String(ref).startsWith('data:')) return ref
    return `${basePrefix}/genoffice/media/${encodeURIComponent(sessionId)}/${encodeURIComponent(ref)}`
  }
  const slides = opened.deck.slides.map((slide, index) => {
    const render = engine.buildRenderSlide(slide, opened.deck.size, {
      fitWidthPx: 960,
      slideNo: index + 1,
      defaultEaLang: 'zh-CN',
      media: mediaResolver,
    })
    const notes = engine.getSlideNotes(opened.archive, slide.path) || ''
    return {
      index,
      partPath: slide.path,
      notes,
      render,
    }
  })
  return {
    widthPx: slides[0]?.render.widthPx ?? 960,
    heightPx: slides[0]?.render.heightPx ?? 540,
    sizeEmu: opened.deck.size,
    slides,
  }
}

function findElementById(elements, targetId) {
  for (const el of elements || []) {
    if (el.id === targetId) return { el, parent: null }
    if (el.type === 'group' && Array.isArray(el.children)) {
      const inner = findElementById(el.children, targetId)
      if (inner) return { el: inner.el, parent: el }
    }
  }
  return null
}

function replaceTextInElement(el, newText) {
  if (!el || (el.type !== 'text' && el.type !== 'shape')) return false
  if (!el.text) {
    el.text = { paragraphs: [{ runs: [{ text: '' }] }] }
  }
  const lines = String(newText ?? '').split(/\r?\n/)
  const prevParas = Array.isArray(el.text.paragraphs) ? el.text.paragraphs : []
  el.text.paragraphs = lines.map((line, i) => {
    const prev = prevParas[i] || prevParas[0]
    const firstRun = prev?.runs?.[0] || {}
    const { field: _f, rawXml: _r, ...keepRunProps } = firstRun
    return {
      ...(prev ? { ...prev } : {}),
      runs: [{ ...keepRunProps, text: line }],
    }
  })
  el.dirty = true
  return true
}

function serializeDocxBlock(block, idx) {
  const base = {
    index: idx,
    id: block.id || `b_${idx}`,
    type: block.type,
    docxIndex: block.docxIndex ?? null,
  }
  if (block.type === 'paragraph' || block.type === 'heading' || block.type === 'listItem') {
    return {
      ...base,
      level: block.level ?? 0,
      styleId: block.styleId ?? null,
      list: block.list ?? null,
      format: block.format ? {
        align: block.format.align,
        lineSpacing: block.format.lineSpacing,
        spaceBefore: block.format.spaceBefore,
        spaceAfter: block.format.spaceAfter,
        indentLeft: block.format.indentLeft,
        indentFirstLine: block.format.indentFirstLine,
        shadingFill: block.format.shadingFill,
        borders: block.format.borders,
      } : null,
      runs: (block.runs || []).map((r) => ({
        text: r.text || '',
        bold: Boolean(r.bold || r.effective?.bold),
        italic: Boolean(r.italic || r.effective?.italic),
        underline: Boolean(r.underline || r.effective?.underline),
        strike: Boolean(r.strike || r.effective?.strike),
        color: r.color || r.effective?.color || null,
        sizeHalfPoints: r.sizeHalfPoints || r.effective?.sizeHalfPoints || null,
        font: r.font || r.fontAscii || r.effective?.eastAsiaFont || r.effective?.font || null,
        highlight: r.highlight || null,
        vertAlign: r.vertAlign || null,
        link: r.link?.href || null,
        image: r.image?.dataUrl ? {
          dataUrl: r.image.dataUrl,
          widthPx: r.image.widthPx || null,
          heightPx: r.image.heightPx || null,
        } : null,
      })),
    }
  }
  if (block.type === 'table' && block.table) {
    return {
      ...base,
      table: {
        colWidthsPct: block.table.colWidthsPct || null,
        colWidthsTwips: block.table.colWidthsTwips || null,
        borders: block.table.borders || null,
        rows: (block.table.rows || []).map((row) =>
          (row || []).map((cell) => ({
            paras: cell.paras || [],
            colSpan: cell.colSpan || 1,
            vMerge: cell.vMerge || null,
            fill: cell.fill || cell.styleFill || null,
            align: cell.align || null,
            vAlign: cell.vAlign || null,
            bold: Boolean(cell.bold || cell.styleBold),
            color: cell.color || cell.styleColor || null,
            borders: cell.borders || cell.styleBorders || null,
          }))
        ),
      },
    }
  }
  if (block.type === 'image') {
    return {
      ...base,
      imageDataUrl: block.imageDataUrl || null,
      imageWidthPx: block.imageWidthPx || null,
      imageHeightPx: block.imageHeightPx || null,
      imageAlign: block.imageAlign || 'left',
      imageAlt: block.imageAlt || '',
    }
  }
  return {
    ...base,
    label: block.label || null,
    previewText: block.previewText || null,
  }
}

function readXlsxWithCli(filePath) {
  const cliPath = resolveCliPath()
  if (!cliPath) {
    return Promise.reject(new Error('GenOffice CLI 不可用，无法解析表格'))
  }
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cliPath, 'sheet', 'read', filePath, '--json'],
      { maxBuffer: 24 * 1024 * 1024, timeout: 30_000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message))
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          resolve({ raw: stdout })
        }
      }
    )
  })
}

export async function handleGenOfficeRoute(req, res, url, pathname, method, helpers) {
  const { sendJson, readBody } = helpers
  const subPath = pathname.slice('/genoffice'.length)

  if (method === 'GET' && subPath === '/status') {
    sendJson(res, 200, { ok: true, ...resolveGenOfficeStatus() })
    return true
  }

  if (method === 'GET' && subPath === '/host') {
    const htmlPath = path.join(__dirname, 'genoffice-viewer.html')
    if (!fs.existsSync(htmlPath)) {
      sendJson(res, 500, { ok: false, error: 'genoffice-viewer.html missing' })
      return true
    }
    const html = fs.readFileSync(htmlPath, 'utf8')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    })
    res.end(html)
    return true
  }

  if (method === 'GET' && subPath.startsWith('/media/')) {
    const rest = subPath.slice('/media/'.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) {
      sendJson(res, 400, { ok: false, error: 'invalid media url' })
      return true
    }
    const sessionId = decodeURIComponent(rest.slice(0, slash))
    const ref = decodeURIComponent(rest.slice(slash + 1))
    const session = getSession(sessionId)
    if (!session || session.kind !== 'pptx') {
      sendJson(res, 404, { ok: false, error: 'session not found' })
      return true
    }
    const bytes = session.opened.archive.readBytes(ref)
    if (!bytes) {
      sendJson(res, 404, { ok: false, error: `media not found: ${ref}` })
      return true
    }
    res.writeHead(200, {
      'content-type': mimeForMediaRef(ref),
      'cache-control': 'private, max-age=300',
      'access-control-allow-origin': '*',
    })
    res.end(Buffer.from(bytes))
    return true
  }

  if (method === 'POST' && subPath === '/open') {
    const body = await readBody(req)
    const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
    const filePath = String(parsed.path || '').trim()
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      sendJson(res, 404, { ok: false, error: `文件不存在: ${filePath}` })
      return true
    }
    const ext = path.extname(filePath).toLowerCase()
    const stat = fs.statSync(filePath)
    const basePrefix = parsed.basePrefix || SERVICE_PREFIX

    if (PPTX_EXTS.has(ext)) {
      const engine = loadEngine()
      const bytes = new Uint8Array(fs.readFileSync(filePath))
      const opened = await engine.openPptx(bytes)
      const session = {
        kind: 'pptx',
        filePath,
        opened,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      }
      const sessionId = registerSession(session)
      session.sessionId = sessionId
      const rendered = renderPptxSession(session, basePrefix)
      sendJson(res, 200, {
        ok: true,
        kind: 'pptx',
        sessionId,
        fileName: path.basename(filePath),
        filePath,
        ...rendered,
      })
      return true
    }

    if (DOCX_EXTS.has(ext)) {
      const engine = loadEngine()
      const bytes = new Uint8Array(fs.readFileSync(filePath))
      const doc = await engine.parseDocx(bytes)
      const session = {
        kind: 'docx',
        filePath,
        doc,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      }
      const sessionId = registerSession(session)
      session.sessionId = sessionId
      const visibleBlocks = doc.blocks
        .filter((b) => !b.hidden && !b.invisibleMarker)
        .map((b, i) => serializeDocxBlock(b, i))
      sendJson(res, 200, {
        ok: true,
        kind: 'docx',
        sessionId,
        fileName: path.basename(filePath),
        filePath,
        blocks: visibleBlocks,
        comments: (doc.comments || []).map((c) => ({
          id: c.id,
          author: c.author,
          date: c.date || null,
          text: c.text || '',
          done: Boolean(c.done),
        })),
        watermarkText: doc.watermarkText || null,
      })
      return true
    }

    if (XLSX_EXTS.has(ext)) {
      const data = await readXlsxWithCli(filePath)
      sendJson(res, 200, {
        ok: true,
        kind: 'xlsx',
        fileName: path.basename(filePath),
        filePath,
        sheetData: data,
      })
      return true
    }

    sendJson(res, 400, { ok: false, error: `GenOffice 暂不支持此格式: ${ext}` })
    return true
  }

  if (method === 'POST' && subPath === '/save-pptx') {
    const body = await readBody(req)
    const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
    const session = getSession(parsed.sessionId)
    if (!session || session.kind !== 'pptx') {
      sendJson(res, 404, { ok: false, error: '文档会话已失效，请重新打开文件' })
      return true
    }
    const engine = loadEngine()
    const { opened, filePath } = session
    const textEdits = Array.isArray(parsed.textEdits) ? parsed.textEdits : []
    const noteEdits = Array.isArray(parsed.noteEdits) ? parsed.noteEdits : []
    let applied = 0

    for (const edit of textEdits) {
      const slide = opened.deck.slides[edit.slideIndex]
      if (!slide) continue
      const found = findElementById(slide.elements, edit.sourceId)
      if (found && replaceTextInElement(found.el, edit.text)) {
        if (found.parent) slide.structureDirty = true
        applied += 1
      }
    }
    for (const edit of noteEdits) {
      const slide = opened.deck.slides[edit.slideIndex]
      if (!slide) continue
      engine.setSlideNotes(opened, edit.slideIndex, String(edit.notes ?? ''))
      applied += 1
    }

    const outBytes = await engine.savePptx(opened)
    atomicWriteFile(filePath, outBytes)
    engine.commitSaved(opened)

    const stat = fs.statSync(filePath)
    session.mtimeMs = stat.mtimeMs
    session.size = stat.size

    const rendered = renderPptxSession(session, parsed.basePrefix || SERVICE_PREFIX)
    sendJson(res, 200, {
      ok: true,
      applied,
      savedAt: Date.now(),
      ...rendered,
    })
    return true
  }

  if (method === 'POST' && subPath === '/save-docx') {
    const body = await readBody(req)
    const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
    const session = getSession(parsed.sessionId)
    if (!session || session.kind !== 'docx') {
      sendJson(res, 404, { ok: false, error: '文档会话已失效，请重新打开文件' })
      return true
    }
    const engine = loadEngine()
    const { doc, filePath } = session
    const editsById = new Map()
    for (const edit of Array.isArray(parsed.edits) ? parsed.edits : []) {
      if (edit && typeof edit.id === 'string') editsById.set(edit.id, edit)
    }

    const finalBlocks = doc.blocks.map((block) => {
      const edit = editsById.get(block.id)
      if (edit && (block.type === 'paragraph' || block.type === 'heading' || block.type === 'listItem')) {
        const firstRun = block.runs?.[0] || {}
        const updatedRuns = [{ ...firstRun, text: String(edit.text ?? '') }]
        return {
          source: 'generated',
          block: {
            type: block.type,
            level: block.level,
            outlineOnly: block.outlineOnly,
            styleId: block.styleId,
            list: block.list,
            format: block.format,
            rawPPr: block.rawPPr,
            bookmarks: block.bookmarks,
            hiddenBookmarks: block.hiddenBookmarks,
            commentStarts: block.commentStarts,
            commentEnds: block.commentEnds,
            sdtShell: block.sdtShell,
            runs: updatedRuns,
          },
        }
      }
      if (block.docxIndex != null) {
        return { source: 'original', docxIndex: block.docxIndex }
      }
      return {
        source: 'generated',
        block: {
          type: block.type === 'heading' || block.type === 'listItem' ? block.type : 'paragraph',
          level: block.level,
          styleId: block.styleId,
          list: block.list,
          format: block.format,
          rawPPr: block.rawPPr,
          runs: block.runs || [{ text: '' }],
        },
      }
    })

    const outBytes = await engine.saveDocx(doc, finalBlocks)
    atomicWriteFile(filePath, outBytes)

    // Re-parse to refresh internal byte anchors
    const freshDoc = await engine.parseDocx(new Uint8Array(outBytes))
    session.doc = freshDoc
    const stat = fs.statSync(filePath)
    session.mtimeMs = stat.mtimeMs
    session.size = stat.size

    sendJson(res, 200, {
      ok: true,
      savedAt: Date.now(),
    })
    return true
  }

  if (method === 'POST' && subPath === '/close') {
    const body = await readBody(req)
    const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
    if (parsed.sessionId) sessions.delete(parsed.sessionId)
    sendJson(res, 200, { ok: true })
    return true
  }

  sendJson(res, 404, { ok: false, error: `genoffice route not found: ${pathname}` })
  return true
}
