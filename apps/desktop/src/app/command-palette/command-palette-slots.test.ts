/**
 * 命令面板第一组「跳到某一处」：**从 slot 声明表派生**（用户 11-27 22:5x）。
 *
 * 这一列**以前是一份手写清单**（11 条，还漏了日程）⇒ 声明表加一格，命令面板不会知道。
 * 判据是**关系式**的：不写死有几条，而是问「这一列由谁说了算」。
 *
 * 规矩三条（与 `jumpTargetsFor` 同一份口径）：
 * 1. **顺序＝声明顺序**；
 * 2. **落点去重**（同一个落点只留一条）；
 * 3. **没有落点的不要**（工作区那几页签、对话卡那三枚是**面板**，不是页）。
 */
import { describe, expect, it } from 'vitest'

import { zh } from '@/i18n/zh'

import { registryWithOfficialPlugins } from '../shell/official-plugin-slots.fixture'
import { resolveSlotLabel } from '../shell/slot-labels'
import {
  jumpTargetsFor,
  type SlotContribution,
  workspaceTabJumpTargetsFor
} from '../shell/slot-registry'

/** 插件往左栏上面那排加的一格（声明式：插件**不在界面上执行代码**）。 */
const PLUGIN_TARGET: SlotContribution = {
  slotId: 'sidebar/top/my-thing',
  position: 'sidebar',
  region: 'top',
  kind: 'entry-row',
  id: 'my-thing',
  icon: 'star',
  label: '我的一格',
  route: '/my-thing',
  keywords: ['my thing', 'my-words']
}

function targets(contributions: SlotContribution[] = [], removed: string[] = []) {
  return jumpTargetsFor(registryWithOfficialPlugins({ contributions, removed }))
}

describe('命令面板「跳到某一处」：清单由声明表说了算', () => {
  it('出厂那几页都在，顺序照声明', () => {
    // 知识库／日记／日程这三枚已经**搬进官方插件**（12-03），落点按 `order` 在各自的块里就位；
    // 块与块之间沿用声明的书写次序 ⇒ 日程那两枚（底栏块）夹在「作品」与「知识库」之间。
    expect(targets().map(item => item.id)).toEqual([
      'skills',
      'messaging',
      'artifacts',
      'agenda',
      'cron',
      'knowledge',
      'diary',
      'command-center',
      // 宿主固定件改用 `system:` 前缀，避开与插件 id 撞名。
      'system:settings',
      'starmap',
      'agents'
    ])
  })

  it('**落点去重**：同一个落点只留一条（左栏底部那两枚指向的页，上面那排已经有了）', () => {
    const ids = targets().map(item => item.id)

    // 「当前这个 Agent 的技能与工具」→ /skills；上面那排的「技能与工具」也是 /skills。
    expect(ids).not.toContain('capabilities')
    expect(ids).not.toContain('agent-artifacts')
    // 每一项的落点都不一样。
    const routes = targets().map(item => item.route)

    expect(new Set(routes).size).toBe(routes.length)
  })

  it('**插件加的那一格自动出现在这一列里**（带自己的名字与搜索词）', () => {
    const items = targets([PLUGIN_TARGET])

    expect(items.map(item => item.id)).toContain('my-thing')
    const mine = items.find(item => item.id === 'my-thing')
    expect(mine?.label).toBe('我的一格')
    expect(mine?.route).toBe('/my-thing')
    // 搜索词是**声明说了算**（插件自己声明它那几个词 ⇒ 它那一格搜得到）。
    expect(mine?.keywords).toEqual(['my thing', 'my-words'])
  })

  it('用户关掉的那一格**不在这一列里**', () => {
    const ids = targets([], ['sidebar/top/knowledge']).map(item => item.id)

    expect(ids).not.toContain('knowledge')
    expect(ids).toContain('diary')
  })

  it('**没有落点的那几格不在这一列**（工作区那几页签、对话卡那三枚是面板，不是页）', () => {
    const ids = targets().map(item => item.id)

    expect(ids).not.toContain('dossier')
    expect(ids).not.toContain('pending')
    expect(ids).not.toContain('files')
    expect(ids).not.toContain('notes')
  })

  it('**记忆图谱**：左栏上面那排有它（用户 11-27 22:5x 拍板），这一列里也有它', () => {
    const registry = registryWithOfficialPlugins()
    const starmap = registry.contentFor('sidebar', 'top', 'starmap')

    expect(starmap, '记忆图谱不在左栏上面那排').toBeTruthy()
    expect(starmap?.route).toBe('/starmap')
    // 名字走 i18n 的**点号路径**（四语各有自己那句）。
    expect(resolveSlotLabel(zh, starmap?.labelKey)).toBe('记忆图谱')
    expect(targets().map(item => item.id)).toContain('starmap')
  })

  it('快捷键与搜索词**跟着内容走**（不是另一份写死的清单）', () => {
    const skills = targets().find(item => item.id === 'skills')

    expect(skills?.action).toBe('nav.skills')
    expect(skills?.keywords).toContain('mcp')
  })
})

/**
 * 第二列「切到某一格**页签**」（用户 12-04）：同样从声明表派生。
 *
 * 与上一列的分工：那边是「跳到某一**页**」（得带 `route`），这边是「切到某一**格页签**」
 * ——工作区那几枚是**面板**、没有 route，靠 `view` 落到插件自己的界面。命令面板把它翻成
 * `tab-<target.id>` 一条动作，所以这里钉的就是那半截 id 的**唯一性**。
 */
function pluginTab(plugin: string, over: Partial<SlotContribution> = {}): SlotContribution {
  return {
    slotId: `workspace/tabs/${over.id ?? 'board'}`,
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    id: 'board',
    icon: 'plug',
    label: `${plugin} 的板`,
    view: `plugin:${plugin}`,
    providedBy: plugin,
    ...over
  }
}

function tabTargets(contributions: SlotContribution[] = [], disabledPlugins: string[] = []) {
  return workspaceTabJumpTargetsFor(registryWithOfficialPlugins({ contributions, disabledPlugins }))
}

describe('命令面板「切到某一格页签」：清单同样由声明表说了算', () => {
  it('每一枚页签一条；顺序＝声明顺序；插件带来的那一枚自动出现', () => {
    const targets = tabTargets([pluginTab('plobi-hello')])

    // 宿主那六枚照旧（页签是面板、没有 route，所以**不在**「跳到某一处」那一列里）。
    expect(targets.map(target => target.tabId)).toEqual([
      'files',
      'agenda',
      'review',
      'browser',
      'terminal',
      'notes',
      'board'
    ])
    // 宿主那几枚 id 就是页签 id（`builtin` 不加后缀）。12-07 起文件／终端／浏览器
    // 也归官方插件声明了，所以它们的命令 id 照插件那条规矩带 `@<providedBy>`；
    // 只剩真正宿主的格子（今天没有）才是不带后缀的那个裸 id。
    expect(targets[0]?.id).toBe('files@plobi.official.files')
    const mine = targets.find(target => target.tabId === 'board')

    expect(mine?.id).toBe('board@plobi-hello')
    expect(mine?.label).toBe('plobi-hello 的板')
    // 搜索词是声明说了算：插件那一格搜得到自己那几样。
    expect(mine?.keywords).toEqual(expect.arrayContaining(['tab', 'workspace', 'board', 'plobi-hello']))
  })

  it('**两个插件放同名页签时 id 不撞**（命令 id 靠 `@<providedBy>` 分开，不用硬编码插件名）', () => {
    const targets = tabTargets([
      pluginTab('plobi-hello', { slotId: 'workspace/tabs/hello-board' }),
      pluginTab('disk-cleanup', { slotId: 'workspace/tabs/cleanup-board' })
    ])

    const mine = targets.filter(target => target.tabId === 'board')

    // 两格页签**同名**（都叫 `board`，命令上看起来一模一样）——所以只能靠 `providedBy` 区分，
    // 不能拿插件名去拼、也不能指望页签 id 自己错开。
    expect(mine).toHaveLength(2)
    expect(mine.map(target => target.providedBy)).toEqual(['plobi-hello', 'disk-cleanup'])
    expect(mine.map(target => target.id)).toEqual(['board@plobi-hello', 'board@disk-cleanup'])
    // 命令 id 是 `tab-<id>` ⇒ 一整列里没有重复的那一条。
    const ids = targets.map(target => `tab-${target.id}`)

    expect(new Set(ids).size).toBe(ids.length)
  })

  it('**关掉的插件那一格不在这一列里**（沿用 `disabledPlugins` 那一口径）', () => {
    const targets = tabTargets([pluginTab('plobi-hello')], ['plobi-hello'])

    expect(targets.map(target => target.tabId)).not.toContain('board')
    // 宿主那六枚一个不少。
    expect(targets.map(target => target.tabId)).toContain('files')
  })
})
