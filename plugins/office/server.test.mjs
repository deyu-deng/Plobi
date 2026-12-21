import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = path.join(__dirname, 'server.mjs')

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

function createFixtures(tmpDir) {
  const csvPath = path.join(tmpDir, 'sample.csv')
  writeFileSync(csvPath, 'name,score\nAlice,95\nBob,88\n', 'utf8')

  const tsvPath = path.join(tmpDir, 'sample.tsv')
  writeFileSync(tsvPath, 'col1\tcol2\nfoo\tbar\n', 'utf8')

  const py = findExecutable(['python3', 'python'])
  assert.ok(py, 'python3 must be available to generate OOXML fixtures')

  const docxPath = path.join(tmpDir, 'sample.docx')
  const pptxPath = path.join(tmpDir, 'sample.pptx')
  const xlsxPath = path.join(tmpDir, 'sample.xlsx')

  execFileSync(
    py,
    [
      '-c',
      `
import sys, zipfile
docx_p, pptx_p, xlsx_p = sys.argv[1:4]

with zipfile.ZipFile(docx_p, 'w') as z:
    z.writestr('word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:body>'
        '<w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>Plobi DOCX</w:t></w:r></w:p>'
        '<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>'
        '</w:body></w:document>')

with zipfile.ZipFile(pptx_p, 'w') as z:
    z.writestr('ppt/slides/slide1.xml',
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide One Title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>'
        '</p:sld>')
    z.writestr('ppt/slides/slide2.xml',
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide Two Content</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>'
        '</p:sld>')

with zipfile.ZipFile(xlsx_p, 'w') as z:
    z.writestr('xl/sharedStrings.xml',
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<si><t>Product</t></si>'
        '<si><t>Price</t></si>'
        '<si><t>Widget</t></si>'
        '</sst>')
    z.writestr('xl/worksheets/sheet1.xml',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetData>'
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row>'
        '</sheetData></worksheet>')
`,
      docxPath,
      pptxPath,
      xlsxPath
    ],
    { encoding: 'utf8' }
  )

  return { csvPath, tsvPath, docxPath, pptxPath, xlsxPath }
}

test('office MCP server handles initialize, tools/list, info, read_text, and errors', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'plobi-office-test-'))
  const client = createMcpClient()

  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result.serverInfo.name, 'plobi-office-cli')
    assert.equal(init.result.serverInfo.version, '0.3.0')

    const list = await client.request('tools/list')
    const toolNames = list.result.tools.map(t => t.name)
    assert.deepEqual(toolNames, ['office_info', 'office_read_text', 'office_convert_pdf'])

    const fixtures = createFixtures(tmpDir)

    const csvInfo = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: fixtures.csvPath }
    })
    assert.equal(JSON.parse(csvInfo.result.content[0].text).rows, 3)

    const csvText = await client.request('tools/call', {
      name: 'office_read_text',
      arguments: { path: fixtures.csvPath }
    })
    assert.match(csvText.result.content[0].text, /Alice,95/)

    const docxInfo = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: fixtures.docxPath }
    })
    assert.equal(JSON.parse(docxInfo.result.content[0].text).paragraphs, 2)

    const docxText = await client.request('tools/call', {
      name: 'office_read_text',
      arguments: { path: fixtures.docxPath }
    })
    assert.match(docxText.result.content[0].text, /Hello Plobi DOCX/)
    assert.match(docxText.result.content[0].text, /Second paragraph/)

    const pptxInfo = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: fixtures.pptxPath }
    })
    assert.equal(JSON.parse(pptxInfo.result.content[0].text).slides, 2)

    const pptxText = await client.request('tools/call', {
      name: 'office_read_text',
      arguments: { path: fixtures.pptxPath }
    })
    assert.match(pptxText.result.content[0].text, /## Slide 1\nSlide One Title/)
    assert.match(pptxText.result.content[0].text, /## Slide 2\nSlide Two Content/)

    const xlsxInfo = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: fixtures.xlsxPath }
    })
    assert.equal(JSON.parse(xlsxInfo.result.content[0].text).sheets, 1)

    const xlsxText = await client.request('tools/call', {
      name: 'office_read_text',
      arguments: { path: fixtures.xlsxPath }
    })
    assert.match(xlsxText.result.content[0].text, /Product \| Price \| Widget \| 42/)

    const missing = await client.request('tools/call', {
      name: 'office_info',
      arguments: { path: path.join(tmpDir, 'nope.docx') }
    })
    assert.equal(missing.result.isError, true)

    const unknownTool = await client.request('tools/call', {
      name: 'unknown_tool',
      arguments: { path: fixtures.csvPath }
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
