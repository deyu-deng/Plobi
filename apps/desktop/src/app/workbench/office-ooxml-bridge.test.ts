import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { isEditableOfficeExtension, parseOfficePayload, serializeOfficePayload } from './office-ooxml-bridge'

describe('office-ooxml-bridge', () => {
  it('detects editable Office extensions', () => {
    expect(isEditableOfficeExtension('/tmp/report.docx')).toBe(true)
    expect(isEditableOfficeExtension('/tmp/deck.pptx')).toBe(true)
    expect(isEditableOfficeExtension('/tmp/book.xlsx')).toBe(true)
    expect(isEditableOfficeExtension('/tmp/data.csv')).toBe(true)
    expect(isEditableOfficeExtension('/tmp/data.tsv')).toBe(true)
    expect(isEditableOfficeExtension('/tmp/legacy.doc')).toBe(false)
    expect(isEditableOfficeExtension('/tmp/file.pdf')).toBe(false)
  })

  it('round-trips CSV with quoting and edits', () => {
    const initial = strToU8('name,note\nAlice,"hello, world"\n')
    const parsed = parseOfficePayload('/tmp/test.csv', initial)
    expect(parsed?.kind).toBe('sheet')
    expect(parsed?.sheets?.[0]?.rows).toEqual([
      ['name', 'note'],
      ['Alice', 'hello, world']
    ])

    const updated = serializeOfficePayload('/tmp/test.csv', initial, {
      sheets: [{ name: 'test', rows: [['name', 'note'], ['Bob', 'updated, ok']] }]
    })

    expect(strFromU8(updated)).toBe('name,note\nBob,"updated, ok"')
  })

  it('round-trips DOCX and preserves extra OOXML parts', () => {
    const initial = zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'custom/keep.txt': strToU8('keep-me'),
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Old Title</w:t></w:r></w:p>' +
          '</w:body></w:document>'
      )
    })

    const saved = serializeOfficePayload('/tmp/report.docx', initial, {
      blocks: [
        { heading: 1, kind: 'paragraph', text: 'New Title' },
        { heading: 0, kind: 'paragraph', text: 'Body paragraph' },
        { kind: 'table', rows: [['K', 'V'], ['Speed', '100']] }
      ]
    })

    const repacked = unzipSync(saved)
    expect(strFromU8(repacked['custom/keep.txt']!)).toBe('keep-me')

    const reparsed = parseOfficePayload('/tmp/report.docx', saved)
    expect(reparsed?.kind).toBe('docx')
    expect(reparsed?.blocks).toEqual([
      { heading: 1, kind: 'paragraph', text: 'New Title' },
      { heading: 0, kind: 'paragraph', text: 'Body paragraph' },
      { kind: 'table', rows: [['K', 'V'], ['Speed', '100']] }
    ])
  })

  it('round-trips PPTX slides and notes', () => {
    const saved = serializeOfficePayload('/tmp/deck.pptx', null, {
      slides: [
        { body: 'Line 1\nLine 2', index: 1, notes: 'My note', title: 'Intro' },
        { body: 'Closing', index: 2, notes: '', title: 'End' }
      ]
    })

    const reparsed = parseOfficePayload('/tmp/deck.pptx', saved)
    expect(reparsed?.kind).toBe('pptx')
    expect(reparsed?.slides).toEqual([
      { body: 'Line 1\nLine 2', index: 1, notes: 'My note', title: 'Intro' },
      { body: 'Closing', index: 2, notes: '', title: 'End' }
    ])
  })

  it('round-trips XLSX multi-sheet with sharedStrings and numbers', () => {
    const saved = serializeOfficePayload('/tmp/book.xlsx', null, {
      sheets: [
        { name: 'Sales', rows: [['Item', 'Price'], ['Widget', '42']] },
        { name: 'Meta', rows: [['Owner'], ['Ciel']] }
      ]
    })

    const reparsed = parseOfficePayload('/tmp/book.xlsx', saved)
    expect(reparsed?.kind).toBe('sheet')
    expect(reparsed?.sheets).toEqual([
      { name: 'Sales', rows: [['Item', 'Price'], ['Widget', '42']] },
      { name: 'Meta', rows: [['Owner'], ['Ciel']] }
    ])
  })
})
