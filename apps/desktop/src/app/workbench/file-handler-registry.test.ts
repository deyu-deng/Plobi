import { describe, expect, it } from 'vitest'

import { extractDisabledPluginIds } from '@/app/shell/slot-registry'

import { fileExtensionOf, resolveFileHandler } from './file-handler-registry'

describe('file-handler-registry', () => {
  it('extracts lowercase extensions while ignoring query/hash and dotfiles', () => {
    expect(fileExtensionOf('/tmp/report.DOCX?v=1')).toBe('docx')
    expect(fileExtensionOf('/tmp/model.step#part1')).toBe('step')
    expect(fileExtensionOf('/tmp/.gitignore')).toBe('')
    expect(fileExtensionOf('/tmp/README')).toBe('')
  })

  it('returns null for host-native files (code, markdown, images, audio)', () => {
    for (const file of ['notes.md', 'main.ts', 'photo.png', 'audio.mp3', 'index.html', 'README']) {
      expect(resolveFileHandler(file), file).toBeNull()
    }
  })

  it('routes specialized formats to the 7 file-handler plugins', () => {
    expect(resolveFileHandler('clip.mp4')?.handler.id).toBe('video')
    expect(resolveFileHandler('budget.xlsx')?.handler.id).toBe('office')
    expect(resolveFileHandler('data.csv')?.handler.id).toBe('office')
    expect(resolveFileHandler('paper.pdf')?.handler.id).toBe('pdf')
    expect(resolveFileHandler('chassis.glb')?.handler.id).toBe('model-3d')
    expect(resolveFileHandler('scene.blend')?.handler.id).toBe('blender')
    expect(resolveFileHandler('bracket.step')?.handler.id).toBe('cad')
    expect(resolveFileHandler('drawing.dwg')?.handler.id).toBe('cad')
    expect(resolveFileHandler('analysis.ipynb')?.handler.id).toBe('notebook-archive')
    expect(resolveFileHandler('bundle.zip')?.handler.id).toBe('notebook-archive')
  })

  it('distinguishes inline-capable extensions from external-launcher extensions', () => {
    expect(resolveFileHandler('chassis.glb')?.inlineAvailable).toBe(true)
    expect(resolveFileHandler('scene.blend')?.inlineAvailable).toBe(false)
    expect(resolveFileHandler('bracket.step')?.inlineAvailable).toBe(false)
    expect(resolveFileHandler('bundle.zip')?.inlineAvailable).toBe(true)
    expect(resolveFileHandler('bundle.tar')?.inlineAvailable).toBe(false)
  })

  it('genuinely disables specialized preview when the corresponding plugin is disabled', () => {
    const pdfOff = resolveFileHandler('paper.pdf', ['File-Pdf'])
    expect(pdfOff?.enabled).toBe(false)
    expect(pdfOff?.inlineAvailable).toBe(false)

    // Matches legacy plugin id alias as well
    const pdfLegacyOff = resolveFileHandler('paper.pdf', ['file-handler-pdf'])
    expect(pdfLegacyOff?.enabled).toBe(false)

    // Matches directory-style key as well
    const officeOff = resolveFileHandler('slides.pptx', ['file-handlers/office'])
    expect(officeOff?.enabled).toBe(false)
    expect(officeOff?.inlineAvailable).toBe(false)

    // Unrelated handler stays enabled
    const threeOn = resolveFileHandler('mesh.stl', ['file-handler-pdf'])
    expect(threeOn?.enabled).toBe(true)
    expect(threeOn?.inlineAvailable).toBe(true)
  })

  it('extracts disabled plugin ids from both legacy runtime_status and Rust enabled flags', () => {
    const disabled = extractDisabledPluginIds([
      { key: 'office', name: 'office', enabled: false, runtime_status: 'disabled' },
      { name: 'file-handler-pdf', runtime_status: 'disabled' },
      { name: 'terminal', enabled: false },
      { name: 'knowledge', enabled: true, runtime_status: 'enabled' }
    ])

    expect(disabled).toEqual(['office', 'file-handler-pdf', 'terminal'])
    expect(resolveFileHandler('report.docx', disabled)?.enabled).toBe(false)
    expect(resolveFileHandler('sheet.xlsx', disabled)?.inlineAvailable).toBe(false)
  })
})
