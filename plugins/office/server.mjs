#!/usr/bin/env node
/**
 * Self-contained stdio MCP server for the official `office` plugin.
 * Zero third-party npm dependencies: uses Node builtins + optional local
 * `python3` (zipfile/xml) and `soffice` (LibreOffice) when available.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const PROTOCOL_VERSION = '2024-11-05'

const TOOLS = [
  {
    name: 'office_info',
    description: 'Inspect an Office file (.docx, .xlsx, .pptx, .doc, .xls, .ppt, .csv, .tsv) and return size, format, and structural counts (slides, sheets, paragraphs, or rows).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the Office file.' }
      },
      required: ['path']
    }
  },
  {
    name: 'office_read_text',
    description: 'Extract readable text or table preview from an Office document (.docx, .pptx, .xlsx, .csv, .tsv).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the Office file.' },
        max_chars: { type: 'number', description: 'Maximum characters to return (default 20000).' }
      },
      required: ['path']
    }
  },
  {
    name: 'office_convert_pdf',
    description: 'Convert an Office file (.docx, .xlsx, .pptx, .doc, .xls, .ppt, .rtf, .odt, .odp) to PDF using local LibreOffice (soffice) for faithful visual preview or printing.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source Office file.' },
        out_dir: { type: 'string', description: 'Optional output directory for the generated PDF.' }
      },
      required: ['path']
    }
  }
]

function findExecutable(candidates) {
  for (const bin of candidates) {
    if (bin.includes(path.sep)) {
      if (existsSync(bin)) return bin
      continue
    }
    try {
      const resolved = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (resolved) return resolved
    } catch {
      // ignore
    }
  }
  return null
}

function inspectWithPython(filePath, mode, maxChars = 20000) {
  const py = findExecutable(['python3', 'python'])
  if (!py) {
    throw new Error('python3 is required to inspect OOXML archive files')
  }
  const script = `
import json, pathlib, re, sys, xml.etree.ElementTree as ET, zipfile

p = pathlib.Path(sys.argv[1])
mode = sys.argv[2]
max_chars = int(sys.argv[3])
ext = p.suffix.lower()

def strip_ns(tag):
    return tag.split('}', 1)[-1] if '}' in tag else tag

def collect_text(xml_bytes, tag_names):
    root = ET.fromstring(xml_bytes)
    parts = []
    for elem in root.iter():
        if strip_ns(elem.tag) in tag_names and elem.text:
            t = elem.text.strip()
            if t:
                parts.append(t)
    return parts

result = {"path": str(p), "ext": ext, "size_bytes": p.stat().st_size}

if ext in ('.csv', '.tsv'):
    sep = '\\t' if ext == '.tsv' else ','
    lines = p.read_text(encoding='utf-8', errors='replace').splitlines()
    result["rows"] = len(lines)
    if mode == 'text':
        text = '\\n'.join(lines[:200])
        result["text"] = text[:max_chars]
elif ext in ('.docx', '.pptx', '.xlsx', '.xlsm') and zipfile.is_zipfile(p):
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        if ext == '.pptx':
            slides = sorted(
                [n for n in names if re.match(r'^ppt/slides/slide\\d+\\.xml$', n)],
                key=lambda s: int(re.findall(r'\\d+', s)[-1])
            )
            result["slides"] = len(slides)
            if mode == 'text':
                chunks = []
                for idx, s in enumerate(slides, 1):
                    texts = collect_text(z.read(s), {'t'})
                    chunks.append(f"## Slide {idx}\\n" + ' '.join(texts))
                result["text"] = '\\n\\n'.join(chunks)[:max_chars]
        elif ext == '.docx':
            doc_xml = 'word/document.xml'
            if doc_xml in names:
                root = ET.fromstring(z.read(doc_xml))
                paras = []
                for para in root.iter():
                    if strip_ns(para.tag) == 'p':
                        runs = [e.text for e in para.iter() if strip_ns(e.tag) == 't' and e.text]
                        line = ''.join(runs).strip()
                        if line:
                            paras.append(line)
                result["paragraphs"] = len(paras)
                if mode == 'text':
                    result["text"] = '\\n\\n'.join(paras)[:max_chars]
        elif ext in ('.xlsx', '.xlsm'):
            sheets = sorted([n for n in names if re.match(r'^xl/worksheets/sheet\\d+\\.xml$', n)])
            result["sheets"] = len(sheets)
            if mode == 'text':
                shared = []
                if 'xl/sharedStrings.xml' in names:
                    sroot = ET.fromstring(z.read('xl/sharedStrings.xml'))
                    for si in sroot.iter():
                        if strip_ns(si.tag) == 'si':
                            parts = [e.text for e in si.iter() if strip_ns(e.tag) == 't' and e.text]
                            shared.append(''.join(parts))
                out = []
                for idx, s in enumerate(sheets, 1):
                    sxml = ET.fromstring(z.read(s))
                    vals = []
                    for c in sxml.iter():
                        if strip_ns(c.tag) != 'c':
                            continue
                        ctype = c.attrib.get('t', '')
                        val = ''
                        if ctype == 's':
                            for child in c:
                                if strip_ns(child.tag) == 'v' and child.text:
                                    try:
                                        val = shared[int(child.text)]
                                    except (ValueError, IndexError):
                                        val = child.text
                        elif ctype == 'inlineStr':
                            val = ''.join(e.text for e in c.iter() if strip_ns(e.tag) == 't' and e.text)
                        else:
                            for child in c:
                                if strip_ns(child.tag) == 'v' and child.text:
                                    val = child.text
                        if val.strip():
                            vals.append(val.strip())
                    out.append(f"## Sheet {idx}\\n" + ' | '.join(vals[:200]))
                result["text"] = '\\n\\n'.join(out)[:max_chars]
else:
    result["note"] = "Legacy binary or unsupported format; use office_convert_pdf for rendering."

print(json.dumps(result, ensure_ascii=False))
`
  const out = execFileSync(py, ['-c', script, filePath, mode, String(maxChars)], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  })
  return JSON.parse(out)
}

function handleToolCall(name, args = {}) {
  const filePath = typeof args.path === 'string' ? path.resolve(args.path) : ''
  if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
    return {
      isError: true,
      content: [{ type: 'text', text: `File not found: ${args.path ?? ''}` }]
    }
  }

  try {
    if (name === 'office_info') {
      const info = inspectWithPython(filePath, 'info')
      return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] }
    }
    if (name === 'office_read_text') {
      const maxChars = Number.isFinite(args.max_chars) ? Math.max(100, Math.min(200000, args.max_chars)) : 20000
      const data = inspectWithPython(filePath, 'text', maxChars)
      const text = typeof data.text === 'string' ? data.text : JSON.stringify(data, null, 2)
      return { content: [{ type: 'text', text }] }
    }
    if (name === 'office_convert_pdf') {
      const soffice = findExecutable(['soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', 'libreoffice'])
      if (!soffice) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'LibreOffice (soffice) is not installed on this machine.' }]
        }
      }
      const outDir = typeof args.out_dir === 'string' && args.out_dir.trim()
        ? path.resolve(args.out_dir.trim())
        : path.dirname(filePath)
      mkdirSync(outDir, { recursive: true })
      execFileSync(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, filePath], {
        encoding: 'utf8',
        timeout: 120000
      })
      const base = path.basename(filePath, path.extname(filePath))
      const pdfPath = path.join(outDir, `${base}.pdf`)
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: existsSync(pdfPath), pdf_path: pdfPath }, null, 2) }]
      }
    }
    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }]
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }]
    }
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let req
  try {
    req = JSON.parse(trimmed)
  } catch {
    return
  }
  const { id, method, params } = req
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'plobi-office-cli', version: '0.3.0' }
      }
    })
    return
  }
  if (method === 'notifications/initialized') {
    return
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    return
  }
  if (method === 'tools/call') {
    const res = handleToolCall(params?.name, params?.arguments)
    send({ jsonrpc: '2.0', id, result: res })
    return
  }
  if (id !== undefined) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    })
  }
})
