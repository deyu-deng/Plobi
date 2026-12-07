import { describe, expect, it, vi } from 'vitest'

import { zh } from '@/i18n/zh'

import { SECTION_ICONS } from './constants'
import { buildSettingsNav, CHAPTERS, type SettingsNavContext } from './nav-tree'
import type { SettingsView } from './types'

/**
 * 规格 `settings-taxonomy.md` v2.1 §2：设置导航里**每个图标位各用一个图标**，
 * 且父章名与子格名不许同名、不许互相包含。这条测试把两条规矩钉死在树上：
 * 谁再往 `nav-tree.ts` / `SECTION_ICONS` 里塞重复图标或父子同名，这里立刻红。
 */

const MEMORY_GROUPS = [
  { titleKey: 'settings.groups.memory.working', keys: ['a'] },
  { titleKey: 'settings.groups.memory.longTerm', keys: ['b'] },
  { titleKey: 'settings.groups.memory.mind', keys: ['c'] },
  { titleKey: 'settings.groups.memory.external', keys: ['d'] }
]

const VOICE_GROUPS = [
  { titleKey: 'settings.groups.voice.stt', keys: ['stt.enabled'] },
  { titleKey: 'settings.groups.voice.tts', keys: ['tts.provider'] }
]

const ADVANCED_GROUPS = [
  { titleKey: 'settings.groups.advanced.runtime', keys: ['toolsets'] },
  { titleKey: 'settings.groups.advanced.agent', keys: ['agent.max_turns'] },
  { titleKey: 'settings.groups.advanced.output', keys: ['tool_output.max_bytes'] }
]

const DECLARED = new Map<string, readonly { titleKey: string; keys: string[] }[]>([
  ['memory', MEMORY_GROUPS],
  ['voice', VOICE_GROUPS],
  ['advanced', ADVANCED_GROUPS]
])

/** 屏上可能出现的全部视图（逐个试一遍，把所有 tab 里的格子都逼出来）。 */
const VIEWS = [
  'config:model',
  'config:appearance',
  'config:display',
  'config:sound',
  'config:runtime',
  'config:workspace',
  'config:advanced',
  'config:browser',
  'config:safety',
  'config:delegation',
  'config:memory',
  'config:voice',
  'config:chat',
  'plugins',
  'sources',
  'offload',
  'gateway',
  'network',
  'notifications',
  'sessions',
  'about'
] as unknown as SettingsView[]

const SUB_VALUES = {
  cview: ['skills', 'toolsets', 'mcp', 'hub', 'virtuosos'],
  gview: ['stt', 'tts', 'working', 'longTerm', 'mind', 'external', 'runtime', 'agent', 'output'],
  kview: ['tools', 'settings'],
  pview: ['accounts', 'keys', 'desktop']
}

const copy = zh as unknown as Record<string, unknown>

function label(key: string) {
  const path = key.split('.')

  let node: unknown = copy

  for (const part of path) {
    node = (node as Record<string, unknown> | undefined)?.[part]
  }

  return typeof node === 'string' ? node : key
}

function makeContext(view: SettingsView, subs: Record<string, string>): SettingsNavContext {
  return {
    activeView: view,
    counts: { skills: null, toolsets: null },
    hasSection: () => true,
    label,
    openSubView: vi.fn(),
    sectionGroups: (sectionId: string) => DECLARED.get(sectionId) ?? [],
    sectionIcon: (sectionId: string) => SECTION_ICONS[sectionId],
    setView: vi.fn(),
    subs
  } as unknown as SettingsNavContext
}

type Slot = { icon: string; label: string; where: string }

type Iconish = { displayName?: string } | undefined

function iconName(icon: Iconish) {
  return icon?.displayName
}

/** 章图标：与 `buildSettingsNav` 的回落顺序一致（显式 → 段图标）。 */
function chapterIconOf(chapter: (typeof CHAPTERS)[number]) {
  return iconName(chapter.icon) ?? (chapter.sectionId ? iconName(SECTION_ICONS[chapter.sectionId]) : undefined)
}

/** 静态格图标：与 `nav-tree.ts` 的 `node.icon ?? sectionIcon(sectionId) ?? 章图标` 一致。 */
function nodeIconOf(node: { icon?: Iconish; sectionId?: string }, chapter: (typeof CHAPTERS)[number]) {
  return (
    iconName(node.icon) ??
    (node.sectionId ? iconName(SECTION_ICONS[node.sectionId]) : undefined) ??
    chapterIconOf(chapter)
  )
}

function collect() {
  const chapters = new Map<string, Slot>()
  const nodes = new Map<string, Slot>()
  const staticLabels = new Set<string>()

  for (const chapter of CHAPTERS) {
    const chapterIcon = chapterIconOf(chapter)

    chapters.set(chapter.id, { icon: chapterIcon ?? '', label: label(chapter.labelKey), where: `章 ${chapter.id}` })

    const splitSections = new Set(chapter.splitByGroups ?? [])

    for (const node of chapter.nodes ?? []) {
      // 被 splitByGroups 展开的段没有自己的格，它的格由分组标题生成
      if (node.sectionId && splitSections.has(node.sectionId)) {
        continue
      }

      const nodeLabel = label(node.labelKey)

      staticLabels.add(nodeLabel)
      nodes.set(`${chapter.id}/${node.id}`, {
        icon: nodeIconOf(node, chapter) ?? '',
        label: nodeLabel,
        where: `格 ${chapter.id}/${nodeLabel}`
      })
    }
  }

  // 渲染层补的分组格（记忆四格、声音两格、高级三格）不走 CHAPTERS.nodes
  for (const view of VIEWS) {
    for (const pview of SUB_VALUES.pview) {
      for (const cview of SUB_VALUES.cview) {
        for (const kview of SUB_VALUES.kview) {
          for (const gview of SUB_VALUES.gview) {
            const groups = buildSettingsNav(makeContext(view, { cview, gview, kview, pview }))

            for (const group of groups) {
              for (const child of group.children ?? []) {
                const childIcon = iconName(child.icon as Iconish)

                if (!childIcon || staticLabels.has(child.label)) {
                  continue
                }

                nodes.set(`${group.label}/${child.label}`, {
                  icon: childIcon,
                  label: child.label,
                  where: `格 ${group.label}/${child.label}`
                })
              }
            }
          }
        }
      }
    }
  }

  return { chapters, nodes }
}

describe('设置导航的图标与命名', () => {
  const { chapters, nodes } = collect()

  it('十五章全部进表', () => {
    expect([...chapters.keys()].sort()).toEqual(CHAPTERS.map(chapter => chapter.id).sort())
  })

  it('每个图标位各用一个图标，全树不重复', () => {
    const slots: Slot[] = [...chapters.values(), ...nodes.values()]

    const duplicated = slots
      .map(slot => slot.icon)
      .filter((icon, index, all) => all.indexOf(icon) !== index)
      .map(icon => `${icon} → ${slots.filter(slot => slot.icon === icon).map(slot => slot.where).join(' / ')}`)

    console.log(`\n图标位 ${slots.length} 个：\n${slots.map(slot => `${slot.label} = ${slot.icon}`).join('\n')}`)

    expect([...new Set(duplicated)]).toEqual([])
  })

  it('父章名与子格名不同名、不互相包含', () => {
    const offenders: string[] = []

    for (const [chapterId, chapter] of chapters) {
      for (const node of [...nodes.values()].filter(slot => slot.where.startsWith(`格 ${chapterId}/`))) {
        if (node.label === chapter.label) {
          offenders.push(`${chapter.label} = ${node.label}`)

          continue
        }

        if (node.label.includes(chapter.label) || chapter.label.includes(node.label)) {
          offenders.push(`${chapter.label} ⊂ ${node.label}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })

  /**
   * 规格 v2.3 §2：信源是「入向采集」，与网关/代理/服务端变量同属「和外面连什么」，
   * 所以它在连接章里；12-07 又在网关后面插了「设备」（配对与已连设备管理），
   * 于是信源排到第 5 格；插件章自 v2.4 起分成「已安装 / 市场」两格（两个子 tab），
   * 每个图标位各占一个图标。
   */
  it('把信源并进连接章当第 5 格，插件章分成已安装与市场两格', () => {
    const connections = CHAPTERS.find(chapter => chapter.id === 'connections')!
    const plugins = CHAPTERS.find(chapter => chapter.id === 'plugins')!

    expect((connections.nodes ?? []).map(node => node.id)).toEqual(['gateway', 'devices', 'network', 'kview:settings', 'sources'])
    expect((connections.nodes ?? []).map(node => nodeIconOf(node, connections))).toEqual([
      'Send',
      'Plug',
      'Wifi',
      'Settings2',
      'Rss'
    ])
    expect(new Set([chapterIconOf(connections) ?? 'Route', ...(connections.nodes ?? []).map(node => nodeIconOf(node, connections) ?? '')]).size).toBe(6)

    expect((plugins.nodes ?? []).map(node => node.id)).toEqual(['plugins', 'plugin-market'])
    expect((plugins.nodes ?? []).map(node => nodeIconOf(node, plugins))).toEqual(['Box', 'Download'])
    expect(plugins.tabs?.map(tab => tab.id)).toEqual(['installed', 'market'])
    expect(chapterIconOf(plugins)).toBe('Package')

    const installed = buildSettingsNav(makeContext('plugins' as SettingsView, {
      cview: 'skills',
      gview: 'working',
      kview: 'tools',
      pview: 'accounts'
    })).find(group => group.id === 'plugins')!

    // 两格 ⇒ 章是父节点，展开层只列当前那一格（已安装），标签仍用章名。
    expect(installed.children?.map(child => child.id)).toEqual(['plugins'])
    expect(installed.label).toBe('nav.chapterPlugins')
    expect(installed.label).not.toBe('nav.plugins')

    const market = buildSettingsNav(makeContext('plugin-market' as SettingsView, {
      cview: 'skills',
      gview: 'working',
      kview: 'tools',
      pview: 'accounts'
    })).find(group => group.id === 'plugins')!

    expect(market.children?.map(child => child.id)).toEqual(['plugin-market'])
  })
})
