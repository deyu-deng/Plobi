import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = path.join(__dirname, 'server.mjs')
const UI_INDEX_PATH = path.join(__dirname, 'ui', 'index.html')
const UI_JS_PATH = path.join(__dirname, 'ui', 'office.js')

function findExecutable(candidates) {
  for (const bin of candidates) {
    if (bin.includes(path.sep)) {
      if (existsSync(bin)) return bin
      continue
    }
    try {
      const resolved = execFileSync('which', [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (resolved) return resolved
    } catch {
      // ignore
    }
  }
  return null
}

function createMcpClient() {
  const proc = spawn(process.execPath, [SERVER_PATH], {
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let nextId = 1
  let buf = ''
  const pending = new Map()

  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id)
        pending.delete(msg.id)
        resolve(msg)
      }
    }
  })

  function request(method, params) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Timeout waiting for ${method}`))
      }, 30000)
      pending.set(id, {
        resolve: msg => {
          clearTimeout(timer)
          resolve(msg)
        }
      })
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  function close() {
    proc.stdin.end()
    proc.kill()
  }

  return { request, close }
}

test('office MCP server handles initialize, tools/list, info, read_text, structured round-trips, and errors', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'plobi-office-test-'))
  const client = createMcpClient()

  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result.serverInfo.name, 'plobi-office-cli')
    assert.equal(init.result.serverInfo.version, '0.4.0')

    const list = await client.request('tools/list')
    const toolNames = list.result.tools.map(t => t.name)
    assert.deepEqual(toolNames, [
      'office_engine_status',
      'office_info',
      'office_read_text',
      'office_read_structured',
      'office_save_structured',
      'office_convert_pdf'
    ])

    const statusRes = await client.request('tools/call', {
      name: 'office_engine_status',
      arguments: {}
    })
    const statusJson = JSON.parse(statusRes.result.content[0].text)
    assert.equal(statusJson.builtin.available, true)
    assert.equal(typeof statusJson.officesdk.available, 'boolean')
    assert.equal(typeof statusJson.libreoffice.available, 'boolean')

    // CSV round-trip
    const csvPath = path.join(tmpDir, 'sample.csv')
    const csvSave = await client.request('tools/call', {
      name: 'office_save_structured',
      arguments: {
        path: csvPath,
        data: { rows: [['name', 'score'], ['Alice', '95'], ['Bob', '88']] }
      }
    })
    assert.equal(JSON.parse(csvSave.result.content[0].text).ok, true)

    const csvInfo = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: csvPath }
    })
    assert.equal(JSON.parse(csvInfo.result.content[0].text).rows, 3)

    const csvStruct = await client.request('tools/call', {
      name: 'office_read_structured',
      arguments: { path: csvPath }
    })
    assert.deepEqual(JSON.parse(csvStruct.result.content[0].text).sheets[0].rows[1], ['Alice', '95'])

    // DOCX round-trip (headings + paragraphs + table)
    const docxPath = path.join(tmpDir, 'report.docx')
    const docxSave = await client.request('tools/call', {
      name: 'office_save_structured',
      arguments: {
        path: docxPath,
        data: {
          blocks: [
            { kind: 'paragraph', heading: 1, text: 'Plobi Report' },
            { kind: 'paragraph', heading: 0, text: 'Body paragraph content.' },
            { kind: 'table', rows: [['Metric', 'Value'], ['Latency', '12ms']] }
          ]
        }
      }
    })
    assert.equal(JSON.parse(docxSave.result.content[0].text).ok, true)

    const docxText = await client.request('tools/call', {
      name: 'office_read_text',
      arguments: { path: docxPath }
    })
    assert.match(docxText.result.content[0].text, /Plobi Report/)
    assert.match(docxText.result.content[0].text, /Body paragraph content\./)

    const docxStruct = JSON.parse(
      (
        await client.request('tools/call', {
          name: 'office_read_structured',
          arguments: { path: docxPath }
        })
      ).result.content[0].text
    )
    assert.equal(docxStruct.blocks.length, 3)
    assert.equal(docxStruct.blocks[0].heading, 1)
    assert.equal(docxStruct.blocks[2].kind, 'table')
    assert.deepEqual(docxStruct.blocks[2].rows[1], ['Latency', '12ms'])

    // PPTX round-trip (slides + notes)
    const pptxPath = path.join(tmpDir, 'deck.pptx')
    const pptxSave = await client.request('tools/call', {
      name: 'office_save_structured',
      arguments: {
        path: pptxPath,
        data: {
          slides: [
            { title: 'Slide One', body: 'Point A\nPoint B', notes: 'Speaker note 1' },
            { title: 'Slide Two', body: 'Summary', notes: '' }
          ]
        }
      }
    })
    assert.equal(JSON.parse(pptxSave.result.content[0].text).slides, 2)

    const pptxStruct = JSON.parse(
      (
        await client.request('tools/call', {
          name: 'office_read_structured',
          arguments: { path: pptxPath }
        })
      ).result.content[0].text
    )
    assert.equal(pptxStruct.slides.length, 2)
    assert.equal(pptxStruct.slides[0].title, 'Slide One')
    assert.equal(pptxStruct.slides[0].body, 'Point A\nPoint B')
    assert.equal(pptxStruct.slides[0].notes, 'Speaker note 1')

    // XLSX round-trip (multi-sheet + sharedStrings + numbers)
    const xlsxPath = path.join(tmpDir, 'book.xlsx')
    const xlsxSave = await client.request('tools/call', {
      name: 'office_save_structured',
      arguments: {
        path: xlsxPath,
        data: {
          sheets: [
            { name: 'Sales', rows: [['Product', 'Price'], ['Widget', 42]] },
            { name: 'Notes', rows: [['Owner'], ['Ciel']] }
          ]
        }
      }
    })
    assert.equal(JSON.parse(xlsxSave.result.content[0].text).sheets, 2)

    const xlsxStruct = JSON.parse(
      (
        await client.request('tools/call', {
          name: 'office_read_structured',
          arguments: { path: xlsxPath }
        })
      ).result.content[0].text
    )
    assert.equal(xlsxStruct.sheets.length, 2)
    assert.equal(xlsxStruct.sheets[0].name, 'Sales')
    assert.deepEqual(xlsxStruct.sheets[0].rows[0], ['Product', 'Price'])
    assert.deepEqual(xlsxStruct.sheets[0].rows[1], ['Widget', '42'])
    assert.equal(xlsxStruct.sheets[1].name, 'Notes')
    assert.deepEqual(xlsxStruct.sheets[1].rows[1], ['Ciel'])

    // Error paths
    const missing = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: path.join(tmpDir, 'nope.docx') }
    })
    assert.equal(missing.result.isError, true)

    const unknownTool = await client.request('tools/call', {
      name: 'unknown_tool',
      arguments: { path: csvPath }
    })
    assert.equal(unknownTool.result.isError, true)

    const unknownMethod = await client.request('nope/method')
    assert.equal(unknownMethod.error.code, -32601)
  } finally {
    client.close()
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('office_convert_pdf converts CSV to PDF when LibreOffice (soffice) is installed', async t => {
  const soffice = findExecutable(['soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', 'libreoffice'])
  if (!soffice) {
    t.skip('soffice not installed')
    return
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'plobi-office-pdf-'))
  const outDir = path.join(tmpDir, 'out')
  const client = createMcpClient()

  try {
    const csvPath = path.join(tmpDir, 'report.csv')
    writeFileSync(csvPath, 'item,qty\nApple,3\nOrange,5\n', 'utf8')

    const res = await client.request('tools/call', {
      name: 'office_convert_pdf',
      arguments: { path: csvPath, out_dir: outDir }
    })
    const text = res.result.content[0].text
    if (res.result.isError && /Operation not permitted|EPERM/i.test(text)) {
      t.skip('soffice execution blocked by sandbox')
      return
    }
    assert.equal(Boolean(res.result.isError), false, text)
    const payload = JSON.parse(text)
    assert.equal(payload.ok, true)
    assert.equal(existsSync(payload.pdf_path), true)
  } finally {
    client.close()
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('office plugin UI satisfies plobi-plugin:// CSP and syntax constraints', () => {
  const html = readFileSync(UI_INDEX_PATH, 'utf8')
  const js = readFileSync(UI_JS_PATH, 'utf8')

  // No inline script bodies or external URLs
  assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>/i)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(js, /\beval\s*\(|new\s+Function\s*\(/i)
  assert.doesNotMatch(js, /https?:\/\//i)

  // Verify JS syntax via node --check
  execFileSync(process.execPath, ['--check', UI_JS_PATH], { stdio: 'pipe' })
})
