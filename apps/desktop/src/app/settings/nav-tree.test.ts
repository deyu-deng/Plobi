import { describe, expect, it, vi } from 'vitest'

import { buildSettingsNav, SETTINGS_CHAPTER_IDS, SETTINGS_FOOTER_ID, type SettingsNavContext } from './nav-tree'
import type { SettingsView } from './types'

const MEMORY_GROUPS = [
  { titleKey: 'settings.groups.memory.working', keys: ['a'] },
  { titleKey: 'settings.groups.memory.longTerm', keys: ['b'] },
  { titleKey: 'settings.groups.memory.mind', keys: ['c'] },
  { titleKey: 'settings.groups.memory.external', keys: ['d'] }
]

function makeContext(overrides: Partial<SettingsNavContext> = {}): SettingsNavContext {
  return {
    activeView: 'config:memory' as SettingsView,
    counts: { skills: null, toolsets: null },
    hasSection: () => true,
    label: key => key,
    openSubView: vi.fn(),
    sectionGroups: id => (id === 'memory' ? MEMORY_GROUPS : []),
    sectionIcon: () => undefined,
    setView: vi.fn(),
    subs: { cview: 'skills', gview: 'working', kview: 'tools', pview: 'accounts' },
    ...overrides
  }
}

describe('settings nav tree', () => {
  it('keeps the ten chapters plus the footer', () => {
    expect(SETTINGS_CHAPTER_IDS).toHaveLength(10)
    expect(SETTINGS_FOOTER_ID).toBe('footer:about')
  })

  /**
   * B9：记忆那一段 19 个字段装不下一屏 ⇒ 按它自己的分组声明拆成四格。
   * 拆出来的是「父节点 + 四个子项」，组名与顺序全部来自声明，表里没抄。
   */
  it('splits the memory chapter into one node per declared group', () => {
    const nav = buildSettingsNav(makeContext())
    const memory = nav.find(group => group.id === 'memory')

    expect(memory?.children?.map(child => child.id)).toEqual([
      'gview:memory:working',
      'gview:memory:longTerm',
      'gview:memory:mind',
      'gview:memory:external'
    ])
    expect(memory?.children?.map(child => child.label)).toEqual([
      'groups.memory.working',
      'groups.memory.longTerm',
      'groups.memory.mind',
      'groups.memory.external'
    ])
  })

  /** 没声明分组（或只有一组）的段不拆：多一层展开只是让人多点一下。 */
  it('leaves a section without group declarations as a single node', () => {
    const nav = buildSettingsNav(makeContext({ activeView: 'config:voice' as SettingsView }))
    // 单格章在导航上直接就是那一格（id 落在节点上，章自己不再占一层）。
    const voice = nav.find(group => group.id === 'config:voice')

    expect(voice?.children).toBeUndefined()
    expect(voice?.label).toBe('nav.chapterVoice')
  })

  /** 子项点下去要落回同一段、并带上这一组的路由值（深链与刷新都靠它）。 */
  it('opens the picked group as a sub view of the same section', () => {
    const ctx = makeContext()
    const nav = buildSettingsNav(ctx)
    const external = nav.find(group => group.id === 'memory')?.children?.find(child => child.id === 'gview:memory:external')

    external?.onSelect()

    expect(ctx.openSubView).toHaveBeenCalledWith('config:memory', 'gview', 'external', 'working')
  })

  /** 缺席时（`?tab=config:memory`）第一组算当前组，别整章都不亮。 */
  it('marks the first group active when the param is absent', () => {
    const nav = buildSettingsNav(makeContext({ subs: { cview: 'skills', gview: '', kview: 'tools', pview: 'accounts' } }))
    const memory = nav.find(group => group.id === 'memory')

    expect(memory?.children?.[0].active).toBe(true)
    expect(memory?.children?.[3].active).toBe(false)
  })
})
