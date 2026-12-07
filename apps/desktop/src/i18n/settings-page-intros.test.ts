import { describe, expect, it } from 'vitest'

import { en } from './en'
import { ja } from './ja'
import { zh } from './zh'
import { zhHant } from './zh-hant'

/**
 * 设置页抬头文案的 i18n 门。
 *
 * 用户 12-07：设置里有的那一格点进去有组头标题和一句说明，有的什么都没有。统一之后
 * 每一屏顶部那句话都来自 `settings.pageIntros.<段 id>`，屏名来自 `settings.nav.<屏 id>`
 * ——与左导航那一格同一个词，不再另取花名。
 *
 * 这两条都用门的形状钉住，因为「加一个新 tab 忘了写说明」是极容易漏的：
 * ① 四份字典的 pageIntros 键集必须一致，且都是非空的一句人话；
 * ② 配置章里每个 `config:<段>` 都要有对应说明，否则那一屏抬头只剩标题。
 */

const LOCALES = [
  { id: 'zh', intros: zh.settings.pageIntros },
  { id: 'en', intros: en.settings.pageIntros },
  { id: 'ja', intros: ja.settings.pageIntros },
  { id: 'zh-hant', intros: zhHant.settings.pageIntros }
] as const

/** 配置章里会以 `config:<id>` 出现的段 id（与 nav-tree 的写法一致）。 */
const CONFIG_SECTIONS = ['advanced', 'appearance', 'browser', 'chat', 'delegation', 'memory', 'model', 'safety', 'workspace'] as const

describe('settings.pageIntros', () => {
  it('四份字典的键集完全一致', () => {
    const base = Object.keys(zh.settings.pageIntros).sort()

    expect(base.length).toBeGreaterThan(0)

    for (const locale of LOCALES) {
      expect(Object.keys(locale.intros).sort(), `${locale.id} 的 pageIntros 键集与 zh 不一致`).toEqual(base)
    }
  })

  it('每条都是非空的一句人话，不是占位也不是键名', () => {
    for (const locale of LOCALES) {
      for (const [key, value] of Object.entries(locale.intros)) {
        expect(value.trim(), `${locale.id}.${key} 为空`).not.toBe('')
        expect(value.trim(), `${locale.id}.${key} 还是键名`).not.toBe(key)
        // 一句话：字数给个上限，免得写成小作文把抬头撑开。
        expect(value.length, `${locale.id}.${key} 太长`).toBeLessThanOrEqual(200)
      }
    }
  })

  it('配置章每个段都有说明', () => {
    for (const section of CONFIG_SECTIONS) {
      for (const locale of LOCALES) {
        const intro = (locale.intros as Record<string, string>)[section]

        expect(intro, `${locale.id} 缺 settings.pageIntros.${section}`).toBeTruthy()
      }
    }
  })

  it('说明与段名不重复，也不带「请在此配置」这类空话', () => {
    for (const locale of LOCALES) {
      for (const value of Object.values(locale.intros)) {
        expect(value).not.toMatch(/请在此配置|please configure|ここで設定してください|請在此設定/i)
      }
    }
  })
})
