import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

export type OfficeDocKind = 'docx' | 'pptx' | 'sheet'

export type OfficeDocxBlock =
  | { heading: number; kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] }

export interface OfficePptxSlide {
  body: string
  index: number
  notes: string
  title: string
}

export interface OfficeSheetData {
  name: string
  rows: string[][]
}

export interface OfficeDocumentPayload {
  blocks?: OfficeDocxBlock[]
  kind: OfficeDocKind
  name: string
  path: string
  sheets?: OfficeSheetData[]
  slides?: OfficePptxSlide[]
}

function fileExt(filePath: string): string {
  const clean = filePath.split(/[?#]/u)[0] ?? filePath
  const base = clean.split(/[\\/]/u).pop() ?? clean
  const dot = base.lastIndexOf('.')

  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function fileNameOf(filePath: string): string {
  const clean = filePath.split(/[?#]/u)[0] ?? filePath

  return clean.split(/[\\/]/u).pop() || clean || 'document'
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function parseXml(xml: string): Document | null {
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(xml, 'application/xml')

    return doc.querySelector('parsererror') ? null : doc
  } catch {
    return null
  }
}

function collectTextByTag(root: Element, localTag: string): string {
  const nodes = root.getElementsByTagName('*')
  let out = ''

  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i]

    if (el && el.localName === localTag && el.textContent) {
      out += el.textContent
    }
  }

  return out
}

function columnLetter(index: number): string {
  let n = index + 1
  let out = ''

  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }

  return out
}

function columnIndexFromRef(ref: string): number {
  const match = /^([A-Z]+)/iu.exec(ref)

  if (!match) {
    return -1
  }

  let idx = 0

  for (const ch of match[1]!.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64)
  }

  return idx - 1
}

function parseDelimitedLine(line: string, sep: string): string[] {
  const cells: string[] = []
  let cur = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!

    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === sep) {
      cells.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }

  cells.push(cur)

  return cells
}

function formatDelimitedRows(rows: string[][], sep: string): string {
  return rows
    .map(row =>
      (Array.isArray(row) ? row : [String(row ?? '')])
        .map(cell => {
          const text = String(cell ?? '')

          return text.includes(sep) || text.includes('"') || text.includes('\n') || text.includes('\r')
            ? `"${text.replaceAll('"', '""')}"`
            : text
        })
        .join(sep)
    )
    .join('\n')
}

function readSharedStrings(entries: Record<string, Uint8Array>): string[] {
  const bytes = entries['xl/sharedStrings.xml']

  if (!bytes) {
    return []
  }

  const doc = parseXml(strFromU8(bytes))

  if (!doc) {
    return []
  }

  const out: string[] = []
  const all = doc.getElementsByTagName('*')

  for (let i = 0; i < all.length; i += 1) {
    const el = all[i]

    if (el?.localName === 'si') {
      out.push(collectTextByTag(el, 't'))
    }
  }

  return out
}

function readSheetNames(entries: Record<string, Uint8Array>): Map<number, string> {
  const map = new Map<number, string>()
  const bytes = entries['xl/workbook.xml']

  if (!bytes) {
    return map
  }

  const doc = parseXml(strFromU8(bytes))

  if (!doc) {
    return map
  }

  const all = doc.getElementsByTagName('*')
  let idx = 1

  for (let i = 0; i < all.length; i += 1) {
    const el = all[i]

    if (el?.localName === 'sheet') {
      map.set(idx, el.getAttribute('name') || `Sheet${idx}`)
      idx += 1
    }
  }

  return map
}

function readDocxBlocksFromEntries(entries: Record<string, Uint8Array>): OfficeDocxBlock[] {
  const docBytes = entries['word/document.xml']

  if (!docBytes) {
    return []
  }

  const doc = parseXml(strFromU8(docBytes))

  if (!doc) {
    return []
  }

  const all = doc.getElementsByTagName('*')
  let body: Element | null = null

  for (let i = 0; i < all.length; i += 1) {
    if (all[i]?.localName === 'body') {
      body = all[i] ?? null

      break
    }
  }

  if (!body) {
    return []
  }

  const blocks: OfficeDocxBlock[] = []

  for (let i = 0; i < body.children.length; i += 1) {
    const child = body.children[i]

    if (!child) {
      continue
    }

    if (child.localName === 'p') {
      const text = collectTextByTag(child, 't').trim()

      if (!text) {
        continue
      }

      let heading = 0
      const descendants = child.getElementsByTagName('*')

      for (let j = 0; j < descendants.length; j += 1) {
        const el = descendants[j]

        if (el?.localName === 'pStyle') {
          const val = el.getAttribute('w:val') ?? el.getAttribute('val') ?? ''
          const match = /^Heading(\d)$/iu.exec(val)

          if (match) {
            heading = Math.min(3, Number(match[1]))
          }

          break
        }
      }

      blocks.push({ heading, kind: 'paragraph', text })
    } else if (child.localName === 'tbl') {
      const rows: string[][] = []

      for (let r = 0; r < child.children.length; r += 1) {
        const tr = child.children[r]

        if (tr?.localName !== 'tr') {
          continue
        }

        const cells: string[] = []

        for (let c = 0; c < tr.children.length; c += 1) {
          const tc = tr.children[c]

          if (tc?.localName !== 'tc') {
            continue
          }

          cells.push(collectTextByTag(tc, 't').trim())
        }

        if (cells.length > 0) {
          rows.push(cells)
        }
      }

      if (rows.length > 0) {
        blocks.push({ kind: 'table', rows })
      }
    }
  }

  return blocks
}

function extractXmlParagraphLines(xml: string): string[] {
  const doc = parseXml(xml)

  if (!doc) {
    return []
  }

  const lines: string[] = []
  const all = doc.getElementsByTagName('*')

  for (let i = 0; i < all.length; i += 1) {
    const el = all[i]

    if (el?.localName === 'p') {
      const line = collectTextByTag(el, 't').trim()

      if (line) {
        lines.push(line)
      }
    }
  }

  return lines
}

function readPptxSlidesFromEntries(entries: Record<string, Uint8Array>): OfficePptxSlide[] {
  const slideKeys = Object.keys(entries)
    .map(key => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/iu.exec(key)

      return match ? { index: Number(match[1]), key } : null
    })
    .filter((item): item is { index: number; key: string } => item !== null)
    .sort((a, b) => a.index - b.index)

  return slideKeys.map(({ index, key }) => {
    const paras = extractXmlParagraphLines(strFromU8(entries[key]!))
    const notesKey = `ppt/notesSlides/notesSlide${index}.xml`
    const notesLines = entries[notesKey] ? extractXmlParagraphLines(strFromU8(entries[notesKey]!)) : []

    return {
      body: paras.slice(1).join('\n'),
      index,
      notes: notesLines.join('\n'),
      title: paras[0] ?? ''
    }
  })
}

function readXlsxSheetsFromEntries(entries: Record<string, Uint8Array>): OfficeSheetData[] {
  const shared = readSharedStrings(entries)
  const names = readSheetNames(entries)

  const sheetKeys = Object.keys(entries)
    .map(key => {
      const match = /^xl\/worksheets\/sheet(\d+)\.xml$/iu.exec(key)

      return match ? { index: Number(match[1]), key } : null
    })
    .filter((item): item is { index: number; key: string } => item !== null)
    .sort((a, b) => a.index - b.index)

  return sheetKeys.map(({ index, key }) => {
    const doc = parseXml(strFromU8(entries[key]!))
    const rows: string[][] = []

    if (doc) {
      const all = doc.getElementsByTagName('*')

      for (let i = 0; i < all.length && rows.length < 500; i += 1) {
        const rowEl = all[i]

        if (rowEl?.localName !== 'row') {
          continue
        }

        const cells: string[] = []

        for (let c = 0; c < rowEl.children.length; c += 1) {
          const cellEl = rowEl.children[c]

          if (cellEl?.localName !== 'c') {
            continue
          }

          const ref = cellEl.getAttribute('r') ?? ''
          const colIdx = columnIndexFromRef(ref)
          const targetIdx = colIdx >= 0 ? colIdx : cells.length

          if (targetIdx >= 100) {
            continue
          }

          while (cells.length < targetIdx) {
            cells.push('')
          }

          const ctype = cellEl.getAttribute('t') ?? ''
          let value = ''

          if (ctype === 's') {
            const rawIdx = collectTextByTag(cellEl, 'v').trim()
            const parsedIdx = Number(rawIdx)
            value = Number.isInteger(parsedIdx) && parsedIdx >= 0 && parsedIdx < shared.length
              ? shared[parsedIdx]!
              : rawIdx
          } else if (ctype === 'inlineStr') {
            value = collectTextByTag(cellEl, 't')
          } else {
            value = collectTextByTag(cellEl, 'v')
          }

          cells[targetIdx] = value
        }

        rows.push(cells)
      }
    }

    return {
      name: names.get(index) ?? `Sheet${index}`,
      rows
    }
  })
}

export function isEditableOfficeExtension(filePath: string): boolean {
  const ext = fileExt(filePath)

  return ext === 'docx' || ext === 'pptx' || ext === 'xlsx' || ext === 'xlsm' || ext === 'csv' || ext === 'tsv'
}

export function parseOfficePayload(filePath: string, bytes: Uint8Array): OfficeDocumentPayload | null {
  const ext = fileExt(filePath)
  const name = fileNameOf(filePath)

  if (ext === 'csv' || ext === 'tsv') {
    const sep = ext === 'tsv' ? '\t' : ','
    const text = strFromU8(bytes).replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
    const rawLines = text.split('\n')
    const lines = rawLines.filter((line, idx) => idx < rawLines.length - 1 || line.length > 0)
    const rows = lines.slice(0, 500).map(line => parseDelimitedLine(line, sep))

    return {
      kind: 'sheet',
      name,
      path: filePath,
      sheets: [{ name: name.replace(/\.[^.]+$/u, '') || 'Sheet1', rows: rows.length > 0 ? rows : [['']] }]
    }
  }

  if (ext === 'docx') {
    const entries = unzipSync(bytes)

    return {
      blocks: readDocxBlocksFromEntries(entries),
      kind: 'docx',
      name,
      path: filePath
    }
  }

  if (ext === 'pptx') {
    const entries = unzipSync(bytes)

    return {
      kind: 'pptx',
      name,
      path: filePath,
      slides: readPptxSlidesFromEntries(entries)
    }
  }

  if (ext === 'xlsx' || ext === 'xlsm') {
    const entries = unzipSync(bytes)

    return {
      kind: 'sheet',
      name,
      path: filePath,
      sheets: readXlsxSheetsFromEntries(entries)
    }
  }

  return null
}

function buildDocxXml(blocks: OfficeDocxBlock[]): Uint8Array {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  ]

  for (const block of blocks) {
    if (block.kind === 'table') {
      parts.push('<w:tbl>')

      for (const row of block.rows ?? []) {
        parts.push('<w:tr>')

        for (const cell of row) {
          parts.push(`<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(String(cell ?? ''))}</w:t></w:r></w:p></w:tc>`)
        }

        parts.push('</w:tr>')
      }

      parts.push('</w:tbl>')
    } else {
      const heading = Math.min(3, Math.max(0, Number(block.heading || 0)))
      const pPr = heading > 0 ? `<w:pPr><w:pStyle w:val="Heading${heading}"/></w:pPr>` : ''
      parts.push(`<w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXml(String(block.text ?? ''))}</w:t></w:r></w:p>`)
    }
  }

  parts.push('<w:sectPr/></w:body></w:document>')

  return strToU8(parts.join(''))
}

function buildSlideXml(slide: OfficePptxSlide): Uint8Array {
  const lines: string[] = []

  if (slide.title) {
    lines.push(String(slide.title))
  }

  for (const line of String(slide.body ?? '').split(/\r?\n/u)) {
    lines.push(line)
  }

  const pXml = (lines.length > 0 ? lines : [''])
    .map(line => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('')

  return strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<p:cSld><p:spTree>' +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr/>' +
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Content"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
      `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${pXml}</p:txBody></p:sp>` +
      '</p:spTree></p:cSld></p:sld>'
  )
}

function buildNotesXml(notes: string): Uint8Array {
  const lines = String(notes ?? '').split(/\r?\n/u)

  const pXml = (lines.length > 0 ? lines : [''])
    .map(line => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('')

  return strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<p:cSld><p:spTree>' +
      `<p:sp><p:txBody><a:bodyPr/><a:lstStyle/>${pXml}</p:txBody></p:sp>` +
      '</p:spTree></p:cSld></p:notes>'
  )
}

function buildXlsxEntries(
  sheets: OfficeSheetData[],
  existing: Record<string, Uint8Array>
): Record<string, Uint8Array> {
  const next: Record<string, Uint8Array> = {}

  for (const [key, value] of Object.entries(existing)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/iu.test(key)) {
      next[key] = value
    }
  }

  const sharedList: string[] = []
  const sharedMap = new Map<string, number>()

  sheets.forEach((sheet, idx) => {
    const rowXml: string[] = []
    const rows = Array.isArray(sheet.rows) ? sheet.rows : []

    rows.forEach((row, rIdx) => {
      const cellXml: string[] = []
      const cells = Array.isArray(row) ? row : [row]

      cells.forEach((rawVal, cIdx) => {
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          return
        }

        const ref = `${columnLetter(cIdx)}${rIdx + 1}`
        const text = String(rawVal)

        if (/^-?\d+(?:\.\d+)?$/u.test(text)) {
          cellXml.push(`<c r="${ref}"><v>${text}</v></c>`)
        } else {
          let sIdx = sharedMap.get(text)

          if (sIdx === undefined) {
            sIdx = sharedList.length
            sharedMap.set(text, sIdx)
            sharedList.push(text)
          }

          cellXml.push(`<c r="${ref}" t="s"><v>${sIdx}</v></c>`)
        }
      })

      rowXml.push(`<row r="${rIdx + 1}">${cellXml.join('')}</row>`)
    })

    next[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml.join('')}</sheetData></worksheet>`
    )
  })

  const sstItems = sharedList.map(s => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('')
  next['xl/sharedStrings.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedList.length}" uniqueCount="${sharedList.length}">${sstItems}</sst>`
  )

  if (!next['xl/workbook.xml']) {
    const sheetTags = sheets
      .map(
        (s, idx) =>
          `<sheet name="${escapeXml(s.name || `Sheet${idx + 1}`)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
      )
      .join('')

    next['xl/workbook.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetTags}</sheets></workbook>`
    )
  }

  return next
}

export function serializeOfficePayload(
  filePath: string,
  existingBytes: Uint8Array | null,
  data: { blocks?: OfficeDocxBlock[]; rows?: string[][]; sheets?: OfficeSheetData[]; slides?: OfficePptxSlide[] }
): Uint8Array {
  const ext = fileExt(filePath)

  if (ext === 'csv' || ext === 'tsv') {
    const sep = ext === 'tsv' ? '\t' : ','
    const rows = data.rows ?? data.sheets?.[0]?.rows ?? []

    return strToU8(formatDelimitedRows(rows, sep))
  }

  const existing = existingBytes ? unzipSync(existingBytes) : {}

  if (ext === 'docx') {
    const next: Record<string, Uint8Array> = { ...existing }
    next['word/document.xml'] = buildDocxXml(data.blocks ?? [])

    if (!next['[Content_Types].xml']) {
      next['[Content_Types].xml'] = strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>'
      )
    }

    if (!next['_rels/.rels']) {
      next['_rels/.rels'] = strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          '</Relationships>'
      )
    }

    return zipSync(next)
  }

  if (ext === 'pptx') {
    const next: Record<string, Uint8Array> = {}

    for (const [key, value] of Object.entries(existing)) {
      if (!/^ppt\/slides\/slide\d+\.xml$/iu.test(key) && !/^ppt\/notesSlides\/notesSlide\d+\.xml$/iu.test(key)) {
        next[key] = value
      }
    }

    const slides = data.slides ?? []
    slides.forEach((slide, idx) => {
      next[`ppt/slides/slide${idx + 1}.xml`] = buildSlideXml(slide)

      if (slide.notes && slide.notes.trim()) {
        next[`ppt/notesSlides/notesSlide${idx + 1}.xml`] = buildNotesXml(slide.notes)
      }
    })

    return zipSync(next)
  }

  if (ext === 'xlsx' || ext === 'xlsm') {
    const sheets = data.sheets ?? (data.rows ? [{ name: 'Sheet1', rows: data.rows }] : [{ name: 'Sheet1', rows: [] }])

    return zipSync(buildXlsxEntries(sheets, existing))
  }

  throw new Error(`Unsupported Office format for save: .${ext}`)
}
