#!/usr/bin/env node
/**
 * Self-contained stdio MCP server for the official `office` plugin.
 * Zero third-party npm dependencies: uses Node builtins + local `python3`
 * (stdlib zipfile/xml/csv) and optional `soffice` (LibreOffice) for PDF export.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { resolveInstalledOfficeSdk } from './officesdk/runtime-client.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROTOCOL_VERSION = '2024-11-05'

const TOOLS = [
  {
    name: 'office_engine_status',
    description:
      'Report which Office backends are available locally: builtin (zero-dep OOXML/CSV), libreoffice (soffice PDF export), and officesdk (optional local OfficeSDK runtime).',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'office_info',
    description:
      'Inspect an Office file (.docx, .xlsx, .xlsm, .pptx, .doc, .xls, .ppt, .csv, .tsv) and return size, format, and structural counts.',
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
    description:
      'Extract readable text or table preview from an Office document (.docx, .pptx, .xlsx, .xlsm, .csv, .tsv).',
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
    name: 'office_read_structured',
    description:
      'Read an Office file (.docx, .pptx, .xlsx, .xlsm, .csv, .tsv) into structured JSON blocks, slides, or sheets suitable for editing in the Office plugin UI.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the Office file.' }
      },
      required: ['path']
    }
  },
  {
    name: 'office_save_structured',
    description:
      'Atomically save edited structured content back to an Office file (.docx, .pptx, .xlsx, .csv, .tsv). Preserves non-content OOXML parts when updating an existing file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the target Office file.' },
        data: {
          type: 'object',
          description:
            'Structured payload: { blocks: [{ heading, text }] } for .docx, { slides: [{ title, body, notes }] } for .pptx, { sheets: [{ name, rows }] } for .xlsx, or { rows: [[...]] } for .csv/.tsv.'
        }
      },
      required: ['path', 'data']
    }
  },
  {
    name: 'office_convert_pdf',
    description:
      'Convert an Office file (.docx, .xlsx, .pptx, .doc, .xls, .ppt, .rtf, .odt, .odp, .csv) to PDF using local LibreOffice (soffice).',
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

const PY_INSPECT_SCRIPT = `
import csv, json, pathlib, re, sys, xml.etree.ElementTree as ET, zipfile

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

def read_shared_strings(z, names):
    shared = []
    if 'xl/sharedStrings.xml' in names:
        sroot = ET.fromstring(z.read('xl/sharedStrings.xml'))
        for si in sroot.iter():
            if strip_ns(si.tag) == 'si':
                parts = [e.text for e in si.iter() if strip_ns(e.tag) == 't' and e.text]
                shared.append(''.join(parts))
    return shared

def read_sheet_rows(z, sheet_xml_name, shared, max_rows=500, max_cols=100):
    sxml = ET.fromstring(z.read(sheet_xml_name))
    rows = []
    for row_el in sxml.iter():
        if strip_ns(row_el.tag) != 'row':
            continue
        if len(rows) >= max_rows:
            break
        cells = []
        for c in row_el:
            if strip_ns(c.tag) != 'c':
                continue
            ref = c.attrib.get('r', '')
            col_letters = re.match(r'^([A-Z]+)', ref)
            col_idx = 0
            if col_letters:
                for ch in col_letters.group(1):
                    col_idx = col_idx * 26 + (ord(ch) - ord('A') + 1)
                col_idx -= 1
            else:
                col_idx = len(cells)
            if col_idx >= max_cols:
                continue
            while len(cells) < col_idx:
                cells.append('')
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
            cells.append(val)
        rows.append(cells)
    return rows

def read_sheet_names(z, names):
    if 'xl/workbook.xml' not in names:
        return {}
    wb = ET.fromstring(z.read('xl/workbook.xml'))
    out = {}
    idx = 1
    for el in wb.iter():
        if strip_ns(el.tag) == 'sheet':
            out[idx] = el.attrib.get('name', f'Sheet{idx}')
            idx += 1
    return out

result = {"path": str(p), "name": p.name, "ext": ext, "size_bytes": p.stat().st_size}

if ext in ('.csv', '.tsv'):
    sep = '\\t' if ext == '.tsv' else ','
    with p.open('r', encoding='utf-8', errors='replace', newline='') as f:
        reader = csv.reader(f, delimiter=sep)
        rows = [row for row in reader]
    result["kind"] = "sheet"
    result["rows"] = len(rows) if mode != 'structured' else rows
    if mode == 'text':
        text = '\\n'.join(sep.join(r) for r in rows[:200])
        result["text"] = text[:max_chars]
    elif mode == 'structured':
        result["sheets"] = [{"name": p.stem, "rows": rows[:500]}]
elif ext in ('.docx', '.pptx', '.xlsx', '.xlsm') and zipfile.is_zipfile(p):
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        if ext == '.pptx':
            slides = sorted(
                [n for n in names if re.match(r'^ppt/slides/slide\\d+\\.xml$', n)],
                key=lambda s: int(re.findall(r'\\d+', s)[-1])
            )
            result["kind"] = "pptx"
            result["slides"] = len(slides)
            if mode == 'text':
                chunks = []
                for idx, s in enumerate(slides, 1):
                    texts = collect_text(z.read(s), {'t'})
                    chunks.append(f"## Slide {idx}\\n" + ' '.join(texts))
                result["text"] = '\\n\\n'.join(chunks)[:max_chars]
            elif mode == 'structured':
                items = []
                for idx, s in enumerate(slides, 1):
                    root = ET.fromstring(z.read(s))
                    paras = []
                    for para in root.iter():
                        if strip_ns(para.tag) == 'p':
                            line = ''.join(e.text for e in para.iter() if strip_ns(e.tag) == 't' and e.text).strip()
                            if line:
                                paras.append(line)
                    notes_name = f'ppt/notesSlides/notesSlide{idx}.xml'
                    notes_lines = []
                    if notes_name in names:
                        nroot = ET.fromstring(z.read(notes_name))
                        for para in nroot.iter():
                            if strip_ns(para.tag) == 'p':
                                line = ''.join(e.text for e in para.iter() if strip_ns(e.tag) == 't' and e.text).strip()
                                if line:
                                    notes_lines.append(line)
                    title = paras[0] if paras else ''
                    body = '\\n'.join(paras[1:]) if len(paras) > 1 else ''
                    items.append({"index": idx, "title": title, "body": body, "notes": '\\n'.join(notes_lines)})
                result["slides"] = items
        elif ext == '.docx':
            result["kind"] = "docx"
            doc_xml = 'word/document.xml'
            blocks = []
            paras = []
            if doc_xml in names:
                root = ET.fromstring(z.read(doc_xml))
                body = None
                for el in root.iter():
                    if strip_ns(el.tag) == 'body':
                        body = el
                        break
                if body is not None:
                    for child in body:
                        tag = strip_ns(child.tag)
                        if tag == 'p':
                            runs = [e.text for e in child.iter() if strip_ns(e.tag) == 't' and e.text]
                            line = ''.join(runs).strip()
                            if not line:
                                continue
                            heading = 0
                            for d in child.iter():
                                if strip_ns(d.tag) == 'pStyle':
                                    val = ''
                                    for k, v in d.attrib.items():
                                        if k == 'val' or k.endswith('}val'):
                                            val = v
                                            break
                                    m = re.match(r'^Heading(\\d)$', val, re.IGNORECASE)
                                    if m:
                                        heading = min(3, int(m.group(1)))
                                    break
                            paras.append(line)
                            blocks.append({"kind": "paragraph", "heading": heading, "text": line})
                        elif tag == 'tbl':
                            trows = []
                            for tr in child:
                                if strip_ns(tr.tag) != 'tr':
                                    continue
                                row_cells = []
                                for tc in tr:
                                    if strip_ns(tc.tag) != 'tc':
                                        continue
                                    cell_text = ''.join(e.text for e in tc.iter() if strip_ns(e.tag) == 't' and e.text).strip()
                                    row_cells.append(cell_text)
                                if row_cells:
                                    trows.append(row_cells)
                            if trows:
                                blocks.append({"kind": "table", "rows": trows})
            result["paragraphs"] = len(paras)
            if mode == 'text':
                result["text"] = '\\n\\n'.join(paras)[:max_chars]
            elif mode == 'structured':
                result["blocks"] = blocks
        elif ext in ('.xlsx', '.xlsm'):
            result["kind"] = "sheet"
            sheets = sorted(
                [n for n in names if re.match(r'^xl/worksheets/sheet\\d+\\.xml$', n)],
                key=lambda s: int(re.findall(r'\\d+', s)[-1])
            )
            result["sheets"] = len(sheets)
            shared = read_shared_strings(z, names)
            name_map = read_sheet_names(z, names)
            if mode == 'text':
                out = []
                for idx, s in enumerate(sheets, 1):
                    rows = read_sheet_rows(z, s, shared, max_rows=200, max_cols=50)
                    flat = [' | '.join(r) for r in rows if any(c.strip() for c in r)]
                    out.append(f"## Sheet {idx}\\n" + ' | '.join(c for r in rows for c in r if c.strip())[:2000])
                result["text"] = '\\n\\n'.join(out)[:max_chars]
            elif mode == 'structured':
                items = []
                for idx, s in enumerate(sheets, 1):
                    rows = read_sheet_rows(z, s, shared, max_rows=500, max_cols=100)
                    items.append({"name": name_map.get(idx, f"Sheet{idx}"), "rows": rows})
                result["sheets"] = items
else:
    result["note"] = "Legacy binary or unsupported format; use office_convert_pdf for rendering."

print(json.dumps(result, ensure_ascii=False))
`

const PY_SAVE_SCRIPT = `
import csv, json, os, pathlib, re, sys, tempfile, zipfile
from xml.sax.saxutils import escape

p = pathlib.Path(sys.argv[1])
payload = json.loads(sys.argv[2])
ext = p.suffix.lower()
p.parent.mkdir(parents=True, exist_ok=True)

def atomic_write_bytes(target, data_bytes):
    fd, tmp_name = tempfile.mkstemp(prefix='.plobi-office-', dir=str(target.parent))
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data_bytes)
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise

def col_letter(idx):
    name = ''
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        name = chr(65 + rem) + name
    return name

def build_docx_document_xml(blocks):
    parts = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    ]
    for b in blocks:
        kind = b.get('kind', 'paragraph')
        if kind == 'table':
            parts.append('<w:tbl>')
            for row in b.get('rows', []):
                parts.append('<w:tr>')
                for cell in row:
                    txt = escape(str(cell if cell is not None else ''))
                    parts.append(f'<w:tc><w:p><w:r><w:t xml:space="preserve">{txt}</w:t></w:r></w:p></w:tc>')
                parts.append('</w:tr>')
            parts.append('</w:tbl>')
        else:
            heading = int(b.get('heading', 0) or 0)
            txt = escape(str(b.get('text', '') or ''))
            ppr = f'<w:pPr><w:pStyle w:val="Heading{heading}"/></w:pPr>' if 1 <= heading <= 3 else ''
            parts.append(f'<w:p>{ppr}<w:r><w:t xml:space="preserve">{txt}</w:t></w:r></w:p>')
    parts.append('<w:sectPr/></w:body></w:document>')
    return ''.join(parts).encode('utf-8')

def build_slide_xml(title, body):
    paras = []
    if title:
        paras.append(title)
    for line in str(body or '').splitlines():
        paras.append(line)
    p_xml = ''.join(
        f'<a:p><a:r><a:t>{escape(str(line))}</a:t></a:r></a:p>'
        for line in (paras if paras else [''])
    )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<p:cSld><p:spTree>'
        '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr/>'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Content"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
        '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>'
        + p_xml +
        '</p:txBody></p:sp>'
        '</p:spTree></p:cSld></p:sld>'
    ).encode('utf-8')

def build_notes_xml(notes):
    lines = str(notes or '').splitlines() or ['']
    p_xml = ''.join(f'<a:p><a:r><a:t>{escape(str(line))}</a:t></a:r></a:p>' for line in lines)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:cSld><p:spTree>'
        '<p:sp><p:txBody><a:bodyPr/><a:lstStyle/>' + p_xml + '</p:txBody></p:sp>'
        '</p:spTree></p:cSld></p:notes>'
    ).encode('utf-8')

def build_xlsx_sheet_and_strings(rows, shared_list, shared_index):
    row_xml = []
    for r_idx, row in enumerate(rows, 1):
        cell_xml = []
        for c_idx, val in enumerate(row):
            ref = f'{col_letter(c_idx)}{r_idx}'
            if val is None or val == '':
                continue
            sval = str(val)
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                cell_xml.append(f'<c r="{ref}"><v>{val}</v></c>')
            elif re.match(r'^-?\\d+(?:\\.\\d+)?$', sval):
                cell_xml.append(f'<c r="{ref}"><v>{sval}</v></c>')
            else:
                if sval not in shared_index:
                    shared_index[sval] = len(shared_list)
                    shared_list.append(sval)
                cell_xml.append(f'<c r="{ref}" t="s"><v>{shared_index[sval]}</v></c>')
        row_xml.append(f'<row r="{r_idx}">' + ''.join(cell_xml) + '</row>')
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetData>' + ''.join(row_xml) + '</sheetData></worksheet>'
    ).encode('utf-8')
    return xml

def build_shared_strings_xml(shared_list):
    items = ''.join(f'<si><t xml:space="preserve">{escape(s)}</t></si>' for s in shared_list)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{len(shared_list)}" uniqueCount="{len(shared_list)}">'
        + items + '</sst>'
    ).encode('utf-8')

if ext in ('.csv', '.tsv'):
    sep = '\\t' if ext == '.tsv' else ','
    rows = payload.get('rows')
    if rows is None and payload.get('sheets'):
        rows = payload['sheets'][0].get('rows', [])
    rows = rows or []
    fd, tmp_name = tempfile.mkstemp(prefix='.plobi-office-', dir=str(p.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
            writer = csv.writer(f, delimiter=sep)
            for row in rows:
                writer.writerow(row if isinstance(row, list) else [row])
        os.replace(tmp_name, p)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print(json.dumps({"ok": True, "path": str(p), "rows": len(rows)}, ensure_ascii=False))
    sys.exit(0)

if ext == '.docx':
    blocks = payload.get('blocks', [])
    doc_bytes = build_docx_document_xml(blocks)
    existing = {}
    if p.exists() and zipfile.is_zipfile(p):
        with zipfile.ZipFile(p, 'r') as z:
            for info in z.infolist():
                existing[info.filename] = z.read(info.filename)
    existing['word/document.xml'] = doc_bytes
    if '[Content_Types].xml' not in existing:
        existing['[Content_Types].xml'] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '</Types>'
        ).encode('utf-8')
    if '_rels/.rels' not in existing:
        existing['_rels/.rels'] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '</Relationships>'
        ).encode('utf-8')
    fd, tmp_name = tempfile.mkstemp(prefix='.plobi-office-', dir=str(p.parent))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp_name, 'w', compression=zipfile.ZIP_DEFLATED) as z:
            for k, v in existing.items():
                z.writestr(k, v)
        os.replace(tmp_name, p)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print(json.dumps({"ok": True, "path": str(p), "blocks": len(blocks)}, ensure_ascii=False))
    sys.exit(0)

if ext == '.pptx':
    slides = payload.get('slides', [])
    existing = {}
    if p.exists() and zipfile.is_zipfile(p):
        with zipfile.ZipFile(p, 'r') as z:
            for info in z.infolist():
                if re.match(r'^ppt/slides/slide\\d+\\.xml$', info.filename):
                    continue
                if re.match(r'^ppt/notesSlides/notesSlide\\d+\\.xml$', info.filename):
                    continue
                existing[info.filename] = z.read(info.filename)
    for idx, slide in enumerate(slides, 1):
        existing[f'ppt/slides/slide{idx}.xml'] = build_slide_xml(slide.get('title', ''), slide.get('body', ''))
        if slide.get('notes'):
            existing[f'ppt/notesSlides/notesSlide{idx}.xml'] = build_notes_xml(slide.get('notes', ''))
    fd, tmp_name = tempfile.mkstemp(prefix='.plobi-office-', dir=str(p.parent))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp_name, 'w', compression=zipfile.ZIP_DEFLATED) as z:
            for k, v in existing.items():
                z.writestr(k, v)
        os.replace(tmp_name, p)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print(json.dumps({"ok": True, "path": str(p), "slides": len(slides)}, ensure_ascii=False))
    sys.exit(0)

if ext in ('.xlsx', '.xlsm'):
    sheets = payload.get('sheets')
    if sheets is None and payload.get('rows') is not None:
        sheets = [{"name": "Sheet1", "rows": payload['rows']}]
    sheets = sheets or [{"name": "Sheet1", "rows": []}]
    existing = {}
    if p.exists() and zipfile.is_zipfile(p):
        with zipfile.ZipFile(p, 'r') as z:
            for info in z.infolist():
                if re.match(r'^xl/worksheets/sheet\\d+\\.xml$', info.filename):
                    continue
                existing[info.filename] = z.read(info.filename)
    shared_list = []
    shared_index = {}
    for idx, s in enumerate(sheets, 1):
        existing[f'xl/worksheets/sheet{idx}.xml'] = build_xlsx_sheet_and_strings(
            s.get('rows', []), shared_list, shared_index
        )
    existing['xl/sharedStrings.xml'] = build_shared_strings_xml(shared_list)
    if 'xl/workbook.xml' not in existing:
        s_tags = ''.join(
            f'<sheet name="{escape(str(s.get("name", f"Sheet{idx}")))}" sheetId="{idx}" r:id="rId{idx}"/>'
            for idx, s in enumerate(sheets, 1)
        )
        existing['xl/workbook.xml'] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<sheets>{s_tags}</sheets></workbook>'
        ).encode('utf-8')
    fd, tmp_name = tempfile.mkstemp(prefix='.plobi-office-', dir=str(p.parent))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp_name, 'w', compression=zipfile.ZIP_DEFLATED) as z:
            for k, v in existing.items():
                z.writestr(k, v)
        os.replace(tmp_name, p)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    print(json.dumps({"ok": True, "path": str(p), "sheets": len(sheets)}, ensure_ascii=False))
    sys.exit(0)

raise ValueError(f'Unsupported format for save: {ext}')
`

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

function runPython(script, args) {
  const py = findExecutable(['python3', 'python'])
  if (!py) {
    throw new Error('python3 is required to process Office files')
  }
  const out = execFileSync(py, ['-c', script, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  })
  return JSON.parse(out)
}

function handleToolCall(name, args = {}) {
  if (name === 'office_engine_status') {
    const soffice = findExecutable(['soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', 'libreoffice'])
    const py = findExecutable(['python3', 'python'])
    const officesdk = resolveInstalledOfficeSdk(path.join(__dirname, '.officesdk'))
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              builtin: { available: Boolean(py), python: py },
              libreoffice: { available: Boolean(soffice), soffice },
              officesdk
            },
            null,
            2
          )
        }
      ]
    }
  }

  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  const filePath = rawPath ? path.resolve(rawPath) : ''

  if (name === 'office_save_structured') {
    if (!filePath || !args.data || typeof args.data !== 'object') {
      return {
        isError: true,
        content: [{ type: 'text', text: 'office_save_structured requires path and data object.' }]
      }
    }
    try {
      const res = runPython(PY_SAVE_SCRIPT, [filePath, JSON.stringify(args.data)])
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] }
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }]
      }
    }
  }

  if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
    return {
      isError: true,
      content: [{ type: 'text', text: `File not found: ${args.path ?? ''}` }]
    }
  }

  try {
    if (name === 'office_info') {
      const info = runPython(PY_INSPECT_SCRIPT, [filePath, 'info', '20000'])
      return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }] }
    }
    if (name === 'office_read_text') {
      const maxChars = Number.isFinite(args.max_chars) ? Math.max(100, Math.min(200000, args.max_chars)) : 20000
      const data = runPython(PY_INSPECT_SCRIPT, [filePath, 'text', String(maxChars)])
      const text = typeof data.text === 'string' ? data.text : JSON.stringify(data, null, 2)
      return { content: [{ type: 'text', text }] }
    }
    if (name === 'office_read_structured') {
      const data = runPython(PY_INSPECT_SCRIPT, [filePath, 'structured', '200000'])
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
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
        serverInfo: { name: 'plobi-office-cli', version: '0.4.0' }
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
