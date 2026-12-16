import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { ConfigFieldSchema, PlobiConfigRecord } from '@/types/plobi'

import { FIELD_OVERRIDES, fieldOverrideFor, sectionOverrideFor, visibleFieldsForSection } from './field-overrides'
import { SETTINGS_CHAPTER_IDS } from './nav-tree'

/**
 * 裁定 241 第 5、6 条的门禁：**加一格设置不该碰渲染层**。
 *
 * 具体钉三件事：
 *   ① 通用渲染器 `config-settings.tsx` 里不许再出现键名/段名特判
 *      （`key === '…'`、`activeSectionId === '…'`）——那正是「每加一格就复制一段」的来源；
 *   ② 特殊行为只在 `field-overrides.ts` 那张表里声明；
 *   ③ 十章 id 与章节树的章数一致，凭证章叫 Provider 而不是「密钥」。
 */
const configSettings = readFileSync(resolve(import.meta.dirname ?? '', 'config-settings.tsx'), 'utf-8')

describe('settings field overrides', () => {
  it('keeps the generic renderer free of per-key branches', () => {
    expect(configSettings).not.toMatch(/\bkey === '/)
    expect(configSettings).not.toMatch(/activeSectionId === '/)
  })

  it('declares the memory mementos and the voice catalog in the table only', () => {
    expect(fieldOverrideFor('memory.provider')?.below).toBe('memory-provider-panel')
    expect(fieldOverrideFor('memory.memory_enabled')?.descriptionExtra).toBe('memory-ledgers')
    expect(fieldOverrideFor('memory.mind_write_auto_approve')?.descriptionExtra).toBe('memory-boundary')
    expect(fieldOverrideFor('tts.elevenlabs.voice_id')?.optionSource).toBe('elevenlabs-voices')

    // 普通键在表里没有条目，渲染层也不该为它们多写一行。
    expect(fieldOverrideFor('appearance.theme')).toBeUndefined()
    expect(Object.keys(FIELD_OVERRIDES).length).toBeLessThan(10)
  })

  it('hides the other providers’ voice fields behind the section filter', () => {
    const config = { tts: { provider: 'edge' }, stt: { enabled: false } } as unknown as PlobiConfigRecord

    const fields: Array<[string, ConfigFieldSchema]> = [
      ['tts.provider', {} as ConfigFieldSchema],
      ['tts.edge.voice', {} as ConfigFieldSchema],
      ['tts.openai.voice', {} as ConfigFieldSchema]
    ]

    expect(visibleFieldsForSection('voice', fields, config).map(([key]) => key)).toEqual(['tts.provider', 'tts.edge.voice'])
    // 别的段一律原样通过，没有过滤。
    expect(visibleFieldsForSection('appearance', fields, config)).toHaveLength(3)
  })

  it('keeps the model pane’s banner and skeleton in the section table', () => {
    expect(sectionOverrideFor('model')?.banner).toBe('model-settings')
    expect(sectionOverrideFor('model')?.skeleton).toBe('model-settings')
    expect(sectionOverrideFor('appearance')).toBeUndefined()
  })

  it('keeps eleven chapter ids in the nav tree', () => {
    expect(SETTINGS_CHAPTER_IDS).toHaveLength(11)
    // 凭证不再独占一章：账号与密钥都进「模型」章（规格 §7）；插件与能力已合并迁出为「扩展」独立侧栏覆盖层。
    expect(SETTINGS_CHAPTER_IDS).toContain('model')
    expect(SETTINGS_CHAPTER_IDS).not.toContain('providers')
    expect(SETTINGS_CHAPTER_IDS).not.toContain('keys')
    expect(SETTINGS_CHAPTER_IDS).not.toContain('plugins')
    expect(SETTINGS_CHAPTER_IDS).not.toContain('extensions')
  })
})
