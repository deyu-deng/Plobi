import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { VIRTUOSO_TRADES } from './virtuoso-trades'

/**
 * 名手（领域专家）的分类真源在官方插件 `plugins/virtuosos/plugin.json`，
 * 前端镜像 `VIRTUOSO_TRADES` 与侧栏渲染表必须与其保持键与顺序一致。
 */
const here = import.meta.dirname ?? ''
const repoRoot = resolve(here, '../../../..')
const pluginManifestCandidates = [
  process.env.PLOBI_PLUGINS_DIR ? resolve(process.env.PLOBI_PLUGINS_DIR, 'Virtuosos/plugin.json') : '',
  process.env.PLOBI_PLUGINS_DIR ? resolve(process.env.PLOBI_PLUGINS_DIR, 'virtuosos/plugin.json') : '',
  resolve(repoRoot, 'plugins/Virtuosos/plugin.json'),
  resolve(repoRoot, 'plugins/virtuosos/plugin.json'),
  resolve(repoRoot, 'build/bundled-plugins/Virtuosos/plugin.json'),
  resolve(repoRoot, 'build/bundled-plugins/virtuosos/plugin.json'),
  resolve(repoRoot, '../Plobi-Plugins/plugins/Virtuosos/plugin.json'),
  resolve(repoRoot, '../Plobi-Plugins/plugins/virtuosos/plugin.json')
].filter(Boolean)
const pluginManifestPath =
  pluginManifestCandidates.find(p => existsSync(p)) ?? resolve(repoRoot, '../Plobi-Plugins/plugins/Virtuosos/plugin.json')
const sidebarPath = resolve(here, '../app/chat/sidebar/virtuoso-roles.ts')

interface VirtuosoRoleEntry {
  key: string
  label: string
  mark: string
  duty: string
  default_capabilities: string[]
  default_toolsets: string[]
}

const manifest = JSON.parse(readFileSync(pluginManifestPath, 'utf-8')) as {
  name: string
  virtuosos: VirtuosoRoleEntry[]
}

const sidebar = readFileSync(sidebarPath, 'utf-8')

describe('名手分类表：插件真源与前端是同一套词', () => {
  const backend = manifest.virtuosos.map(role => role.key)

  it('Virtuosos/plugin.json 非空且顺序稳定', () => {
    expect(manifest.name.toLowerCase()).toBe('virtuosos')
    expect(backend.length).toBeGreaterThanOrEqual(4)
    expect(backend).toEqual(['file', 'browser', 'software', 'computer'])
  })

  it('前端 VIRTUOSO_TRADES 与插件声明的键与顺序逐字相同', () => {
    expect([...VIRTUOSO_TRADES]).toEqual(backend)
  })

  it('每类名手都完整声明 label / mark / duty / capabilities / toolsets', () => {
    for (const role of manifest.virtuosos) {
      expect(role.label.trim(), `${role.key} 缺 label`).not.toBe('')
      expect(role.mark.trim(), `${role.key} 缺 mark`).not.toBe('')
      expect(role.duty.trim(), `${role.key} 缺 duty`).not.toBe('')
      expect(role.default_capabilities.length, `${role.key} 缺 default_capabilities`).toBeGreaterThan(0)
      expect(role.default_toolsets.length, `${role.key} 缺 default_toolsets`).toBeGreaterThan(0)
    }
  })

  it('前端渲染表与分类键同序，且每一类都有图标与 i18n 名', () => {
    const look = [...sidebar.matchAll(/^\s{2}([a-z]+): \{ icon: '([^']+)', labelKey: '([^']+)' \},?$/gm)]
    expect(look.map(m => m[1])).toEqual(backend)

    for (const [, key, icon, labelKey] of look) {
      expect(icon, `${key} 缺图标`).not.toBe('')
      const zh = readFileSync(resolve(here, '../i18n/zh.ts'), 'utf-8')
      const en = readFileSync(resolve(here, '../i18n/en.ts'), 'utf-8')
      expect(zh, `zh 缺 ${labelKey}`).toContain(`${labelKey}:`)
      expect(en, `en 缺 ${labelKey}`).toContain(`${labelKey}:`)
    }
  })

  it('前端不再自持第二份键字面量联合（那是第三个真源）', () => {
    expect(sidebar).not.toMatch(/export type VirtuosoRoleKey = '/)
    expect(sidebar).toContain("from '@/shared/virtuoso-trades'")
  })
})
