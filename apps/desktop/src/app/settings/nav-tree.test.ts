import { describe, expect, it, vi } from 'vitest'

import {
  buildSettingsNav,
  CHAPTERS,
  normalizeChapterId,
  SETTINGS_CHAPTER_IDS,
  type SettingsNavContext
} from './nav-tree'
import type { SettingsView } from './types'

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

function makeContext(overrides: Partial<SettingsNavContext> = {}): SettingsNavContext {
  return {
    activeView: 'config:memory' as SettingsView,
    counts: { skills: null, toolsets: null },
    hasSection: () => true,
    label: key => key,
    openSubView: vi.fn(),
    sectionGroups: id => DECLARED.get(id) ?? [],
    sectionIcon: () => undefined,
    setView: vi.fn(),
    subs: { cview: 'skills', gview: 'working', kview: 'tools', pview: 'accounts' },
    ...overrides
  }
}

describe('settings nav tree', () => {
  /**
   * 用户 12-08 的两条裁定带来这一版章表：
   * ①「章不再切段，屏才是最小导航单位」——章级 tabs 整个机制下线；
   * ②「自动化是客席，名手和客席都放到协作下面的两个屏里」——自动化章并进协作，
   *   浏览器设置交给浏览器插件声明，浏览器章也随之消失。十五减二＝十三。
   */
  it('keeps the thirteen chapters in spec order', () => {
    expect(SETTINGS_CHAPTER_IDS).toEqual([
      'model',
      'appearance',
      'display',
      'sound',
      'runtime',
      'permission',
      'agents',
      'memory',
      'extensions',
      'connections',
      'data',
      'plugins',
      'about'
    ])
  })

  /**
   * 用户 12-07：「插件章放到倒数第二个（数据之后、关于之前）」＋「关于和上面各组之间
   * 要留更大间距单独区分」。两条都断言在表上：位置（首尾夹住）与间距档位（`'large'`）。
   */
  it('puts plugins second to last and separates about with the large gap', () => {
    const plugins = SETTINGS_CHAPTER_IDS.indexOf('plugins')
    const data = SETTINGS_CHAPTER_IDS.indexOf('data')
    const about = SETTINGS_CHAPTER_IDS.indexOf('about')

    expect(plugins).toBe(data + 1)
    expect(plugins).toBe(SETTINGS_CHAPTER_IDS.length - 2)
    expect(about).toBe(SETTINGS_CHAPTER_IDS.length - 1)
    expect(CHAPTERS.find(chapter => chapter.id === 'about')?.gapBefore).toBe('large')
    // 别章不吃这条大缝：只有「关于」那一章有 gapBefore。
    expect(CHAPTERS.filter(chapter => chapter.gapBefore).map(chapter => chapter.id)).toEqual(['about'])
  })

  /** 规格 §5：旧章 id 一个都不删，只重定向（老书签、老深链、老单测都靠这张表活）。 */
  it('redirects the legacy chapter ids instead of dropping them', () => {
    expect(normalizeChapterId('providers')).toBe('model')
    expect(normalizeChapterId('notifications')).toBe('display')
    expect(normalizeChapterId('conversation')).toBe('display')
    expect(normalizeChapterId('dispatch')).toBe('agents')
    expect(normalizeChapterId('voice')).toBe('sound')
    expect(normalizeChapterId('advanced')).toBe('connections')
    // 12-08 撤掉的两章也登记：老深链落到它们现在住的那一章。
    expect(normalizeChapterId('automation')).toBe('agents')
    expect(normalizeChapterId('browser')).toBe('plugins')
    // 没登记的一律原样带出（新 id 与将来的 id 都不用回这张表报到）。
    expect(normalizeChapterId('packages')).toBe('packages')
  })

  /**
   * 记忆章没有自己的节点：内容全部由 `memory` 段的分组声明铺开（四格）。
   * 组名与顺序都从声明里读，表里没抄。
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

  /** 声音章同一种用法（原「语音」章，id 过别名表变 `sound`）。 */
  it('splits the sound chapter into recognition and synthesis', () => {
    const nav = buildSettingsNav(makeContext({ activeView: 'config:voice' as SettingsView }))
    const sound = nav.find(group => group.id === 'sound')

    expect(sound?.children?.map(child => child.id)).toEqual(['gview:voice:stt', 'gview:voice:tts'])
    expect(sound?.children?.map(child => child.label)).toEqual(['groups.voice.stt', 'groups.voice.tts'])
  })

  /** 没声明分组（或只有一组）的段不拆：多一层展开只是让人多点一下。 */
  it('leaves a section without group declarations as a single node', () => {
    const nav = buildSettingsNav(
      makeContext({ activeView: 'config:voice' as SettingsView, sectionGroups: () => [] })
    )

    const sound = nav.find(group => group.id === 'config:voice')

    expect(sound?.children).toBeUndefined()
    expect(sound?.label).toBe('nav.chapterSound')
  })

  /** 运行环境章：只有「高级」那一格原地展开成三格，终端那格不动。 */
  it('splits only the advanced pane in place and keeps the chapter siblings', () => {
    const nav = buildSettingsNav(makeContext({ activeView: 'config:advanced' as SettingsView }))
    const runtime = nav.find(group => group.id === 'runtime')

    expect(runtime?.children?.map(child => child.id)).toEqual([
      'config:workspace',
      'gview:advanced:runtime',
      'gview:advanced:agent',
      'gview:advanced:output'
    ])
  })

  /**
   * 信源是「入向采集」而不是插件：规格 §5 把它从插件章迁进连接章。
   * 12-08 之后连接章不再用分段条收拢——网关 / 设备 / 网络 / 服务端变量 / 信源
   * 就是左栏里的五屏，点哪屏进哪屏。
   */
  it('lists all five panes of the connections chapter', () => {
    const connections = CHAPTERS.find(chapter => chapter.id === 'connections')

    expect(connections?.nodes?.map(node => node.id)).toEqual([
      'gateway',
      'devices',
      'network',
      'kview:settings',
      'sources'
    ])

    const nav = buildSettingsNav(makeContext({ activeView: 'sources' as SettingsView }))
    const group = nav.find(item => item.id === 'connections')

    // 五屏 ⇒ 章是父节点，孩子列**五屏全在**，不随当前视图缩成一张。
    expect(group?.children?.map(child => child.id)).toEqual([
      'gateway',
      'devices',
      'network',
      'kview:settings',
      'sources'
    ])
  })

  /**
   * 用户 12-08：「已安装 / 市场不是第三层，本来应该是第二层——屏。」
   * 所以它们是插件章下的两屏，左栏两条并列，而不是章顶上的一条分段。
   */
  it('splits the plugins chapter into installed and market panes', () => {
    const plugins = CHAPTERS.find(chapter => chapter.id === 'plugins')

    expect(plugins?.nodes?.map(node => node.id)).toEqual(['plugins', 'plugin-market'])

    const group = buildSettingsNav(makeContext({ activeView: 'plugins' as SettingsView })).find(
      item => item.id === 'plugins'
    )

    expect(group?.children?.map(child => child.id)).toEqual(['plugins', 'plugin-market'])
    // 两屏各自带自己的名字：已安装那屏叫「插件」，市场那屏叫「插件市场」。
    expect(group?.children?.map(child => child.label)).toEqual(['nav.plugins', 'nav.pluginMarket'])
    expect(group?.label).toBe('nav.chapterPlugins')
  })

  /**
   * 插件自己供的设置段（`plugin.yaml` 的 `slots:` 里 `position: settings`）**不再**占
   * 导航一格（用户 12-03：日程从插件章撤出）——它挂在「已安装」页那张卡片上，点开卡片
   * 就是 `config:<段 id>`。所以哪怕后端仍在供这一段，导航树里也找不到它。
   */
  it('keeps plugin-declared sections out of the nav tree', () => {
    const nav = buildSettingsNav(makeContext({ activeView: 'plugins' as SettingsView }))
    const childIds = nav.flatMap(group => (group.children ?? []).map(child => child.id))
    const allIds = [...nav.map(group => group.id), ...childIds]

    expect(allIds.some(id => id.startsWith('plugin-section:'))).toBe(false)
    expect(allIds).not.toContain('config:plobi-agenda')
    // 章名单不动：仍是那 13 章、顺序即屏上顺序。
    expect(nav.map(group => group.id)).not.toContain('plugin-section:plobi-agenda')
    expect(SETTINGS_CHAPTER_IDS).toHaveLength(13)
  })


  /** 只有一格的老章（关于）在导航上直接就是那一格：章自己不再占一层。 */
  it('collapses a one-node chapter into the node itself', () => {
    const nav = buildSettingsNav(makeContext({ activeView: 'about' as SettingsView }))
    const about = nav.find(group => group.id === 'about')

    expect(about?.children).toBeUndefined()
    expect(about?.label).toBe('nav.chapterAbout')
  })

  /** 开了 tab 条的章，孩子列是**当前那一格**里的条目（切 tab 就是换这一组）。 */
  it('lists only the active tab’s nodes', () => {
    const model = buildSettingsNav(makeContext({ activeView: 'config:model' as SettingsView })).find(
      group => group.id === 'model'
    )

    const display = buildSettingsNav(makeContext({ activeView: 'notifications' as SettingsView })).find(
      group => group.id === 'display'
    )

    expect(model?.children?.map(child => child.id)).toEqual([
      'pview:accounts',
      'pview:keys',
      'pview:desktop',
      'config:model'
    ])
    // 通知页归「显示」章的消息那一格（规格 §7 例外登记）。
    expect(display?.children?.map(child => child.id)).toEqual(['notifications', 'config:chat'])
  })

  /** 条不画时，这一章的全部格子照旧列出来，不许因为声明了 tab 就丢格。 */
  it('keeps every declared node even when its tab has no pane yet', () => {
    const model = buildSettingsNav(makeContext({ activeView: 'config:model' as SettingsView })).find(
      group => group.id === 'model'
    )

    expect(model?.children).toHaveLength(4)
  })

  it('opens the picked group as a sub view of the same section', () => {
    const ctx = makeContext()
    const nav = buildSettingsNav(ctx)

    const external = nav
      .find(group => group.id === 'memory')
      ?.children?.find(child => child.id === 'gview:memory:external')

    external?.onSelect()

    expect(ctx.openSubView).toHaveBeenCalledWith('config:memory', 'gview', 'external', 'working')
  })

  /** 缺席时（`?tab=config:memory`）第一组算当前组，别整章都不亮。 */
  it('marks the first group active when the param is absent', () => {
    const nav = buildSettingsNav(
      makeContext({ subs: { cview: 'skills', gview: '', kview: 'tools', pview: 'accounts' } })
    )

    const memory = nav.find(group => group.id === 'memory')

    expect(memory?.children?.[0].active).toBe(true)
    expect(memory?.children?.[3].active).toBe(false)
  })

  /**
   * 用户关掉的段不出现（`hasSection` 是 slot 声明那一路的真值）。
   * 协作章现在还有名手 / 客席两屏，所以整章不会消失，消失的只是委派那一屏。
   */
  it('drops the pane of a section that is not declared', () => {
    const nav = buildSettingsNav(makeContext({ hasSection: id => id !== 'delegation' }))
    const agents = nav.find(group => group.id === 'agents')

    expect(agents?.children?.map(child => child.id)).toEqual(['cview:virtuosos', 'offload'])
  })

  /**
   * 用户 12-07：「连接下面加设备，用来配对、统一管理连接的设备」。
   * 格子在表里、tab 认领得到、视图名对得上 `SettingsView`——三样缺一，点开就是空屏。
   */
  it('claims a devices pane of its own inside the connections chapter', () => {
    const connections = CHAPTERS.find(chapter => chapter.id === 'connections')
    const devices = connections?.nodes?.find(node => node.id === 'devices')

    expect(devices).toBeDefined()
    expect(devices?.view).toBe('devices')
    expect(devices?.labelKey).toBe('nav.devices')
    // 设备是一屏，不是某条分段里的一格：标签自己带 icon，左栏点得进去。
    expect(devices?.icon).toBeDefined()

    const group = buildSettingsNav(makeContext({ activeView: 'devices' as SettingsView })).find(
      item => item.id === 'connections'
    )
    const child = group?.children?.find(item => item.id === 'devices')

    expect(child?.active).toBe(true)
    expect(child?.onSelect).toBeTypeOf('function')
  })
})
