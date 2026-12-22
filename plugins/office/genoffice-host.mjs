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

function safeCall(fn, fallback) {
  try {
    return fn()
  } catch {
    return fallback
  }
}

function elementPreviewText(el) {
  const paras = el?.text?.paragraphs
  if (!Array.isArray(paras)) return ''
  const text = paras
    .map((p) => (p?.runs || []).map((r) => r?.text || '').join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 22 ? text.slice(0, 22) + '…' : text
}

function collectAnimTargets(engine, elements, out = []) {
  for (const el of elements || []) {
    const spid = safeCall(() => engine.elementSpid(el), null)
    if (spid != null) {
      const preview = elementPreviewText(el)
      const typeLabel =
        el.type === 'text' ? '文本框'
          : el.type === 'picture' ? '图片'
            : el.type === 'table' ? '表格'
              : el.type === 'chart' ? '图表'
                : el.type === 'group' ? '组合'
                  : '形状'
      out.push({
        spid,
        id: el.id || String(spid),
        type: el.type || 'shape',
        label: preview ? `${typeLabel}: ${preview}` : `${typeLabel} #${spid}`,
      })
    }
    if (el.type === 'group' && Array.isArray(el.children)) {
      collectAnimTargets(engine, el.children, out)
    }
  }
  return out
}

function renderPptxSession(session, basePrefix) {
  const engine = loadEngine()
  const { opened, sessionId } = session
  const mediaResolver = (ref) => {
    if (!ref) return undefined
    if (String(ref).startsWith('data:')) return ref
    return `${basePrefix}/genoffice/media/${encodeURIComponent(sessionId)}/${encodeURIComponent(ref)}`
  }
  const layouts = safeCall(
    () => (engine.listSlideLayouts(opened.archive) || []).map((l) => ({
      path: l.path,
      name: l.name || l.type || path.basename(l.path || ''),
      type: l.type || null,
    })),
    []
  )
  const slides = opened.deck.slides.map((slide, index) => {
    const render = engine.buildRenderSlide(slide, opened.deck.size, {
      fitWidthPx: 960,
      slideNo: index + 1,
      defaultEaLang: 'zh-CN',
      media: mediaResolver,
    })
    const notes = safeCall(() => engine.getSlideNotes(opened.archive, slide.path) || '', '')
    const hidden = Boolean(safeCall(() => engine.getSlideHidden(slide), false))
    const transition = safeCall(() => engine.getSlideTransition(slide), 'none') || 'none'
    const transitionOptions = safeCall(
      () => engine.getSlideTransitionOptions(slide),
      { variant: null, durationMs: null, advanceOnClick: true }
    )
    const advanceTimeMs = safeCall(() => engine.getSlideAdvanceTime(slide), null)
    const animations = safeCall(() => engine.getSlideAnimations(slide) || [], [])
    const comments = safeCall(() => engine.getSlideComments(opened.archive, slide.path) || [], [])
    const animTargets = collectAnimTargets(engine, slide.elements, [])
    return {
      index,
      partPath: slide.path,
      layoutPath: slide.layoutPath || null,
      notes,
      hidden,
      transition,
      transitionOptions,
      advanceTimeMs,
      animations,
      comments,
      animTargets,
      render,
    }
  })
  return {
    widthPx: slides[0]?.render.widthPx ?? 960,
    heightPx: slides[0]?.render.heightPx ?? 540,
    sizeEmu: opened.deck.size,
    layouts,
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

async function persistPptxSession(engine, session) {
  const outBytes = await engine.savePptx(session.opened)
  atomicWriteFile(session.filePath, outBytes)
  engine.commitSaved(session.opened)
  const stat = fs.statSync(session.filePath)
  session.mtimeMs = stat.mtimeMs
  session.size = stat.size
}

function normalizeHex(raw, fallback = '2563EB') {
  const clean = String(raw || '').replace(/^#/, '').trim()
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback
}

function decodeDataUrl(dataUrl) {
  const s = String(dataUrl || '')
  const m = s.match(/^data:([^;,]+);base64,(.+)$/)
  if (m) {
    const mime = m[1].toLowerCase()
    let ext = 'png'
    if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg'
    else if (mime.includes('gif')) ext = 'gif'
    else if (mime.includes('webp')) ext = 'webp'
    else if (mime.includes('svg')) ext = 'svg'
    return { ext, bytes: new Uint8Array(Buffer.from(m[2], 'base64')) }
  }
  return null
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

  if (method === 'POST' && subPath === '/pptx-action') {
    const body = await readBody(req)
    const parsed = body.length ? JSON.parse(body.toString('utf8')) : {}
    const session = getSession(parsed.sessionId)
    if (!session || session.kind !== 'pptx') {
      sendJson(res, 404, { ok: false, error: '文档会话已失效，请重新打开文件' })
      return true
    }
    const engine = loadEngine()
    const { opened } = session
    const action = String(parsed.action || '')
    const rawIndex = Number.isInteger(parsed.slideIndex) ? parsed.slideIndex : 0
    const slideIndex = Math.max(0, Math.min(opened.deck.slides.length - 1, rawIndex))
    const slide = opened.deck.slides[slideIndex]
    const size = opened.deck.size || { cx: 12192000, cy: 6858000 }
    let nextSlideIndex = slideIndex
    let message = '已应用'
    let extra = {}

    // Flush any pending inline text/note edits first so actions never lose them
    if (Array.isArray(parsed.textEdits)) {
      for (const edit of parsed.textEdits) {
        const s = opened.deck.slides[edit.slideIndex]
        if (!s) continue
        const found = findElementById(s.elements, edit.sourceId)
        if (found && replaceTextInElement(found.el, edit.text)) {
          if (found.parent) s.structureDirty = true
        }
      }
    }
    if (Array.isArray(parsed.noteEdits)) {
      for (const edit of parsed.noteEdits) {
        if (opened.deck.slides[edit.slideIndex]) {
          engine.setSlideNotes(opened, edit.slideIndex, String(edit.notes ?? ''))
        }
      }
    }

    switch (action) {
      case 'newSlide': {
        const resSlide = engine.insertBlankSlide(opened, slideIndex)
        if (resSlide == null) throw new Error('新建幻灯片失败')
        nextSlideIndex = Math.min(opened.deck.slides.length - 1, slideIndex + 1)
        message = '已新建空白幻灯片'
        break
      }
      case 'duplicateSlide': {
        const dup = engine.duplicateSlide(opened, slideIndex)
        if (dup == null) throw new Error('复制幻灯片失败')
        nextSlideIndex = Math.min(opened.deck.slides.length - 1, slideIndex + 1)
        message = '已复制当前幻灯片'
        break
      }
      case 'deleteSlide': {
        if (opened.deck.slides.length <= 1) {
          throw new Error('至少需要保留 1 页幻灯片')
        }
        engine.deleteSlide(opened, slideIndex)
        nextSlideIndex = Math.max(0, Math.min(opened.deck.slides.length - 1, slideIndex))
        message = '已删除幻灯片'
        break
      }
      case 'moveSlide': {
        const toIndex = Math.max(0, Math.min(opened.deck.slides.length - 1, Number(parsed.toIndex ?? slideIndex)))
        if (toIndex !== slideIndex) {
          engine.moveSlide(opened, slideIndex, toIndex)
          nextSlideIndex = toIndex
          message = '已移动幻灯片'
        }
        break
      }
      case 'addShape': {
        if (!slide) throw new Error('当前页不存在')
        const kind = String(parsed.kind || 'rect')
        const fillColor = parsed.fillColor ? normalizeHex(parsed.fillColor) : (kind === 'textbox' ? undefined : '2563EB')
        const strokeColor = parsed.strokeColor ? normalizeHex(parsed.strokeColor) : (kind === 'line' || kind === 'lineArrow' ? '1E293B' : undefined)
        const w = kind === 'textbox' ? Math.round(size.cx * 0.42) : (kind === 'line' || kind === 'lineArrow' ? Math.round(size.cx * 0.35) : Math.round(size.cx * 0.22))
        const h = kind === 'textbox' ? Math.round(size.cy * 0.16) : (kind === 'line' || kind === 'lineArrow' ? 0 : Math.round(size.cy * 0.22))
        const x = Math.round((size.cx - w) / 2)
        const y = Math.round((size.cy - Math.max(h, 120000)) / 2)
        const opts = {
          kind,
          offset: { x, y, cx: w, cy: Math.max(h, kind === 'line' || kind === 'lineArrow' ? 20000 : 120000) },
          noFill: kind === 'textbox' || kind === 'line' || kind === 'lineArrow',
          ...(fillColor && kind !== 'textbox' && kind !== 'line' && kind !== 'lineArrow' ? { fillColor } : {}),
          ...(strokeColor ? { stroke: { color: strokeColor, widthEmu: kind === 'line' || kind === 'lineArrow' ? 25400 : 12700 } } : {}),
          ...(kind === 'textbox' ? {
            paragraphs: [{ runs: [{ text: String(parsed.text || '双击编辑文本'), sizePt: 20, color: '1F2329' }] }],
          } : {}),
        }
        engine.addElement(slide, opts)
        message = kind === 'textbox' ? '已插入文本框' : '已插入形状'
        break
      }
      case 'addPicture': {
        if (!slide) throw new Error('当前页不存在')
        const decoded = decodeDataUrl(parsed.dataUrl)
        if (!decoded) throw new Error('图片数据无效')
        const w = Math.round(size.cx * 0.38)
        const h = Math.round(size.cy * 0.38)
        const added = engine.addPicture(opened, slide, {
          bytes: decoded.bytes,
          ext: decoded.ext,
          name: parsed.name || 'Picture',
          offset: { x: Math.round((size.cx - w) / 2), y: Math.round((size.cy - h) / 2), cx: w, cy: h },
        })
        if (!added) throw new Error('插入图片失败')
        message = '已插入图片'
        break
      }
      case 'addTable': {
        const rows = Math.max(1, Math.min(12, Number(parsed.rows) || 3))
        const cols = Math.max(1, Math.min(10, Number(parsed.cols) || 3))
        const w = Math.round(size.cx * 0.65)
        const h = Math.round(size.cy * Math.min(0.6, 0.1 + rows * 0.08))
        const added = engine.addTable(opened, slideIndex, {
          rows,
          cols,
          offset: { x: Math.round((size.cx - w) / 2), y: Math.round((size.cy - h) / 2), cx: w, cy: h },
        })
        if (!added) throw new Error('插入表格失败')
        message = `已插入 ${rows}×${cols} 表格`
        break
      }
      case 'setBackground': {
        if (!slide) throw new Error('当前页不存在')
        const targets = parsed.applyAll ? opened.deck.slides : [slide]
        for (const s of targets) {
          if (Array.isArray(parsed.stops) && parsed.stops.length >= 2) {
            engine.setSlideBackground(opened, s, {
              stops: parsed.stops.map((st) => ({
                pos: Number(st.pos ?? 0),
                color: normalizeHex(st.color, 'FFFFFF'),
              })),
              angle: Number(parsed.angle ?? 135),
              radial: Boolean(parsed.radial),
            })
          } else {
            engine.setSlideBackground(opened, s, normalizeHex(parsed.color, 'FFFFFF'))
          }
        }
        message = parsed.applyAll ? '已应用背景到全部页面' : '已更新当前页背景'
        break
      }
      case 'resetBackground': {
        if (!slide) throw new Error('当前页不存在')
        engine.resetSlideBackground(opened, slide)
        message = '已重置当前页背景'
        break
      }
      case 'setBgGraphicsHidden': {
        if (!slide) throw new Error('当前页不存在')
        engine.setSlideBgGraphicsHidden(opened, slide, Boolean(parsed.hidden))
        message = parsed.hidden ? '已隐藏背景图形' : '已显示背景图形'
        break
      }
      case 'setSlideSize': {
        const preset = String(parsed.preset || '16:9')
        let cx = 12192000
        let cy = 6858000
        if (preset === '4:3') {
          cx = 9144000
          cy = 6858000
        } else if (Number(parsed.cx) > 0 && Number(parsed.cy) > 0) {
          cx = Math.round(Number(parsed.cx))
          cy = Math.round(Number(parsed.cy))
        }
        engine.setSlideSize(opened, cx, cy)
        message = `已切换画布比例为 ${preset}`
        break
      }
      case 'setLayout': {
        const layoutPath = String(parsed.layoutPath || '')
        if (!layoutPath) throw new Error('请选择版式')
        engine.setSlideLayout(opened, slideIndex, layoutPath)
        message = '已应用幻灯片版式'
        break
      }
      case 'resetLayout': {
        engine.resetSlideLayout(opened, slideIndex)
        message = '已重置当前页版式'
        break
      }
      case 'setTransition': {
        if (!slide) throw new Error('当前页不存在')
        const targets = parsed.applyAll ? opened.deck.slides : [slide]
        const kind = parsed.kind ? String(parsed.kind) : null
        const optPatch = {}
        if (parsed.durationMs !== undefined && parsed.durationMs !== null && Number(parsed.durationMs) >= 0) {
          optPatch.durationMs = Math.round(Number(parsed.durationMs))
        }
        if (parsed.advanceOnClick !== undefined) {
          optPatch.advanceOnClick = Boolean(parsed.advanceOnClick)
        }
        if (parsed.variant) optPatch.variant = String(parsed.variant)
        for (const s of targets) {
          if (kind) engine.setSlideTransition(s, kind, parsed.variant || undefined)
          if (Object.keys(optPatch).length > 0) engine.setSlideTransitionOptions(s, optPatch)
        }
        message = parsed.applyAll ? '已将切换效果应用到全部页面' : '已更新切换效果'
        break
      }
      case 'setAdvanceTime': {
        if (!slide) throw new Error('当前页不存在')
        const ms = parsed.ms == null || parsed.ms === '' ? null : Math.max(0, Math.round(Number(parsed.ms)))
        const targets = parsed.applyAll ? opened.deck.slides : [slide]
        for (const s of targets) {
          engine.setSlideAdvanceTime(s, ms)
        }
        message = ms == null ? '已关闭自动换片' : `已设置自动换片 ${(ms / 1000).toFixed(1)} 秒`
        break
      }
      case 'addAnimation': {
        if (!slide) throw new Error('当前页不存在')
        const spid = Number(parsed.spid)
        const effect = String(parsed.effect || 'fade')
        if (!Number.isFinite(spid) || spid <= 0) throw new Error('请选择要添加动画的对象')
        const cur = safeCall(() => engine.getSlideAnimations(slide) || [], [])
        const next = [
          ...cur,
          {
            spid,
            effect,
            trigger: String(parsed.trigger || 'onClick'),
            durationMs: Math.max(100, Math.min(5000, Number(parsed.durationMs) || 500)),
          },
        ]
        engine.setSlideAnimations(slide, next)
        message = '已添加动画效果'
        break
      }
      case 'removeAnimation': {
        if (!slide) throw new Error('当前页不存在')
        const idx = Number(parsed.index)
        const cur = safeCall(() => engine.getSlideAnimations(slide) || [], [])
        const next = cur.filter((_, i) => i !== idx)
        engine.setSlideAnimations(slide, next)
        message = '已移除动画'
        break
      }
      case 'clearAnimations': {
        if (!slide) throw new Error('当前页不存在')
        engine.setSlideAnimations(slide, [])
        message = '已清空本页动画'
        break
      }
      case 'setHidden': {
        if (!slide) throw new Error('当前页不存在')
        engine.setSlideHidden(slide, Boolean(parsed.hidden))
        message = parsed.hidden ? '已隐藏当前幻灯片' : '已取消隐藏'
        break
      }
      case 'replaceAll': {
        const find = String(parsed.find || '')
        const replace = String(parsed.replace ?? '')
        if (!find) throw new Error('请输入要查找的文字')
        const result = engine.replaceAllInDeck(opened.deck, find, replace, {
          matchCase: Boolean(parsed.matchCase),
        })
        extra = result
        message = result.count > 0 ? `已替换 ${result.count} 处（涉及 ${result.changedSlides.length} 页）` : '未找到匹配内容'
        break
      }
      case 'addComment': {
        const text = String(parsed.text || '').trim()
        if (!text) throw new Error('请输入批注内容')
        const author = String(parsed.author || '审阅者').trim() || '审阅者'
        const created = engine.addSlideComment(opened, slideIndex, { author, text })
        if (!created) throw new Error('添加批注失败')
        message = '已添加批注'
        break
      }
      case 'deleteComment': {
        const ok = engine.deleteSlideComment(opened, slideIndex, {
          authorId: Number(parsed.authorId),
          idx: Number(parsed.idx),
        })
        if (!ok) throw new Error('删除批注失败')
        message = '已删除批注'
        break
      }
      default:
        sendJson(res, 400, { ok: false, error: `不支持的幻灯片操作: ${action}` })
        return true
    }

    await persistPptxSession(engine, session)
    const rendered = renderPptxSession(session, parsed.basePrefix || SERVICE_PREFIX)
    sendJson(res, 200, {
      ok: true,
      message,
      extra,
      nextSlideIndex,
      savedAt: Date.now(),
      ...rendered,
    })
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
    const { opened } = session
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

    await persistPptxSession(engine, session)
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
