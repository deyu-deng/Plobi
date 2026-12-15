/**
 * slot 声明表与注册口（裁定 239 第一刀 · `WP-SHELL-SLOT-REGISTRY`）。
 *
 * 这些断言钉的是**关系**，不是今天的样子：
 *
 * 1. 声明表覆盖宿主留下的三个位置，每条 slot 的必填字段齐；
 * 2. **今天在屏上的那几段清单一条都不许漏**——声明表漏一条，就是那一格凭空消失；
 * 3. **左栏下面那排是另一种 slot 家族**（用户 11-25 22:2x：「我们侧边栏底部的图标是
 *    另一种slot」——12:2x 那句「上面和下面其实差不多」说的是**形状**，不是同一族）；
 *    中间那一大块又是另一族；
 * 4. **声明表可以被用户整份替换**（裁定 238 补记 1 的"整份 override"在界面上的落点）；
 * 5. **默认插件可以被用户关掉**，关掉后那一格**真的没有内容**（不是藏起来）；
 * 6. 插件填进来的东西按 slot 覆盖出厂那一份，且同样受用户那句"关掉"约束。
 */
import { describe, expect, it } from 'vitest'

// 日程／知识库／日记／档案／Mind 12-03 起不再住在宿主的出厂声明里：它们由
// `plugins` 下那几份 `plugin.yaml` 的 `slots:` 声明，经后端
// `get_plugin_slot_contributions()` 收上来。屏上的样子＝声明 ＋ 插件贡献，所以
// 这个文件里问「那一格在不在／是谁供的／关掉之后收不收」，一律用这一份注册表问。
import { registryWithOfficialPlugins as withOfficialPlugins } from './official-plugin-slots.fixture'
import {
  createSlotRegistry,
  DEFAULT_SLOT_DECLARATION,
  pluginIdOf,
  settingsSectionsFor,
  type SlotContribution,
  type SlotDeclaration,
  type SlotPosition,
  type SlotRegion,
  workspaceTabDefsFor
} from './slot-registry'

/** 今天屏上那几段清单（这是契约，不是快照：少一条就是少一格）。 */
const SCREEN_SIDEBAR_TOP = ['skills', 'messaging', 'artifacts', 'knowledge', 'diary']
const SCREEN_SIDEBAR_BOTTOM = ['agents', 'gateway-health', 'egress']
const SCREEN_CHAT_CARD = ['dossier', 'pending', 'mind-pending']
const SCREEN_WORKSPACE = ['agenda', 'browser', 'files', 'notes', 'review', 'terminal']
/**
 * 宿主**自己**出的那几枚工作区页签。
 *
 * 12-07 起是**空的**：文件／终端／浏览器最后一刀也下沉给了官方插件
 * （`plugins/plobi-files` / `plobi-terminal` / `plobi-browser`），宿主的出厂表里
 * 一格工作区页签都不声明了。这一条不是"少了几行"，是"关闭插件必须真的没有那格"
 * 的前提——宿主再藏一枚兜底，关掉插件就只是换成了宿主那一枚。
 */
const HOST_WORKSPACE: readonly string[] = ['files']

/** 设置屏那八段（用户 11-25 23:3x：设置屏＝第四个位置，一段＝一组配置字段）。 */
const SCREEN_SETTINGS_SECTIONS = [
  'model',
  'chat',
  'appearance',
  'workspace',
  'safety',
  'memory',
  'voice',
  'advanced'
]

describe('slot 声明表', () => {
  it('覆盖宿主留下的三个位置 ＋ 设置屏、命令中心、输入框那一排那几块（**外壳仍是三个**）', () => {
    const positions = new Set(DEFAULT_SLOT_DECLARATION.map(slot => slot.position))

    // 工作区页签与对话卡右上角（档案／待放行／待批改动）均已全部下沉为官方插件，
    // 宿主出厂表不再硬编码这两个位置的格子；位置定义仍在 `SLOT_LAYOUT` 中。
    expect([...positions].sort()).toEqual([
      'command-center',
      'composer',
      'settings',
      'sidebar',
      'workspace'
    ])
  })

  it('每条 slot 的必填字段齐', () => {
    for (const slot of DEFAULT_SLOT_DECLARATION) {
      expect(slot.id, 'slot 缺 id').toBeTruthy()
      expect(slot.position, `${slot.id} 缺 position`).toBeTruthy()
      expect(slot.region, `${slot.id} 缺 region`).toBeTruthy()
      expect(['action', 'entry-row', 'panel', 'status-item', 'section'], `${slot.id} 的 kind 不认识`).toContain(
        slot.kind
      )
      expect(Number.isFinite(slot.order), `${slot.id} 缺 order`).toBe(true)
      expect(slot.shape, `${slot.id} 缺 shape`).toBeTruthy()
      expect(typeof slot.shape.icon, `${slot.id} 的 shape 缺 icon`).toBe('boolean')
      expect(typeof slot.shape.label, `${slot.id} 的 shape 缺 label`).toBe('boolean')
      expect(slot.props, `${slot.id} 缺 props 契约`).toBeTruthy()
    }
  })

  it('今天屏上那几段清单一条都不许漏', () => {
    const registry = withOfficialPlugins()

    const idsOf = (position: SlotPosition, region: SlotRegion) =>
      registry.slotsFor(position, region).map(slot => slot.id)

    expect(idsOf('sidebar', 'top')).toEqual(expect.arrayContaining(SCREEN_SIDEBAR_TOP))
    expect(idsOf('sidebar', 'bottom')).toEqual(expect.arrayContaining(SCREEN_SIDEBAR_BOTTOM))
    expect(idsOf('chat-card', 'top-right')).toEqual(expect.arrayContaining(SCREEN_CHAT_CARD))
    expect(idsOf('workspace', 'tabs')).toEqual(expect.arrayContaining(SCREEN_WORKSPACE))
    expect(idsOf('settings', 'sections')).toEqual(expect.arrayContaining(SCREEN_SETTINGS_SECTIONS))
  })

  it('左栏**下面那排是另一种 slot 家族**，中间那一大块又是另一族（用户 11-25 22:2x）', () => {
    // 11-25 12:2x 说「上面和下面其实差不多」——那说的是**形状**（都是一枚小图标按钮）。
    // 11-25 22:2x 纠正：**「我们侧边栏底部的图标是另一种slot」**——宿主管的东西不同
    // （上面是导航，下面是状态栏那一件）。
    const kindOf = (region: string) =>
      DEFAULT_SLOT_DECLARATION.find(slot => slot.position === 'sidebar' && slot.region === region)?.kind

    expect(kindOf('top')).toBe('entry-row')
    expect(kindOf('bottom')).toBe('status-item')
    expect(kindOf('middle')).toBe('panel')
  })

  it('侧栏顶区只剩导航格子一族——「新建 Agent」的死声明已清掉', () => {
    // 用户 11-25 19:4x：「新建 Agent 可以像 DSH 一样用不同的组件区分开来」——当时补了
    // 一条 `new-agent` 的 `action` 声明。但那条声明**一直没有消费点**：侧栏按 kind 过滤
    // 只认 `entry-row`，命令面板走 `jumpTargetsFor` 而它没有 route，那一枚按钮的渲染
    // 始终是 `index.tsx` 里的硬编码。12-03 清理旧 UI 遗留时把它从声明表删掉，这一条
    // 钉死「顶区不许再长出 action 家族的孤儿声明」。
    const topActions = DEFAULT_SLOT_DECLARATION.filter(
      slot => slot.position === 'sidebar' && slot.region === 'top' && slot.kind === 'action'
    )

    expect(topActions).toHaveLength(0)
    expect(DEFAULT_SLOT_DECLARATION.find(slot => slot.id === 'new-agent')).toBeUndefined()
  })

  it('每个区域的 slot 按 order 排', () => {
    const registry = createSlotRegistry()

    for (const position of ['sidebar', 'chat-card', 'workspace'] as const) {
      const orders = registry.slotsFor(position).map(slot => slot.order)
      expect(orders, `${position} 的顺序不是递增的`).toEqual([...orders].sort((a, b) => a - b))
    }
  })
})

describe('声明表可以被用户整份替换', () => {
  it('换一份声明，宿主渲染的就是那一份', () => {
    const mine: SlotDeclaration[] = [
      {
        id: 'my-thing',
        position: 'sidebar',
        region: 'top',
        kind: 'entry-row',
        order: 10,
        shape: { icon: true, label: true },
        props: {},
        default: { id: 'my-thing', icon: 'star', label: '我的那一格', providedBy: 'builtin' }
      }
    ]

    const registry = createSlotRegistry({ declaration: mine })

    expect(registry.slotsFor('sidebar', 'top').map(slot => slot.id)).toEqual(['my-thing'])
    expect(registry.contentFor('sidebar', 'top', 'my-thing')?.label).toBe('我的那一格')
    // 出厂那几格不在这一份声明里 ⇒ 那一格真的不在了
    expect(registry.contentFor('sidebar', 'top', 'diary')).toBeUndefined()
  })
})

describe('默认插件可以被用户关掉', () => {
  it('关掉之后那一格真的没有内容', () => {
    const registry = withOfficialPlugins({ removed: ['sidebar/top/diary'] })

    expect(registry.contentFor('sidebar', 'top', 'diary')).toBeUndefined()
    // 别的格子不受影响
    expect(registry.contentFor('sidebar', 'top', 'skills')).toBeTruthy()
    // 关掉的是"那一格"，不是"那一个位置"
    expect(registry.slotsFor('sidebar', 'top').map(slot => slot.id)).toContain('diary')
  })

  it('**关掉一处不影响另一处**：同一个短名在两块区域里各有一个（用户 11-25 22:2x：「两边都留着…允许插件往多个地方插入内容」）', () => {
    const registry = withOfficialPlugins({ removed: ['workspace/tabs/agenda'] })

    // 关掉的是**工作区那个日程页签**
    expect(registry.contentFor('workspace', 'tabs', 'agenda')).toBeUndefined()
    // 底栏那一枚日程**还在**（它是另一份 slot，身份不同；12-03 起它住在底栏）
    expect(registry.contentFor('sidebar', 'bottom', 'agenda')).toBeTruthy()
  })

  it('插件贡献的内容同样受用户那句"关掉"约束', () => {
    const registry = createSlotRegistry({
      contributions: [{ slotId: 'skills', id: 'skills', icon: 'star', label: '插件换的那一格' }],
      removed: ['sidebar/top/skills']
    })

    expect(registry.contentFor('sidebar', 'top', 'skills')).toBeUndefined()
  })
})

describe('插件填进来的东西', () => {
  it('按 slot 覆盖出厂那一份', () => {
    const registry = createSlotRegistry({
      contributions: [{ slotId: 'skills', id: 'skills', icon: 'star', label: '插件换的那一格', providedBy: 'some-plugin' }]
    })

    expect(registry.contentFor('sidebar', 'top', 'skills')?.label).toBe('插件换的那一格')
    expect(registry.contentFor('sidebar', 'top', 'skills')?.providedBy).toBe('some-plugin')
  })

  it('填到一个没有声明的 slot 上不算数（宿主不认没声明过的位置）', () => {
    const registry = createSlotRegistry({
      contributions: [{ slotId: 'not-declared', id: 'not-declared', icon: 'star', label: '没声明过的那一格' }]
    })

    expect(registry.contentFor('sidebar', 'top', 'not-declared')).toBeUndefined()
  })

  it('设置屏那一族：插件加的一段**自动出现**，里面是它声明的那几个字段', () => {
    // 用户 11-25 23:3x：设置屏＝第四个位置，一段＝一组配置字段。
    const contribution: SlotContribution = {
      slotId: 'settings/sections/my-section',
      position: 'settings',
      region: 'sections',
      kind: 'section',
      id: 'my-section',
      label: '我的一段',
      keys: ['plugins.entries.my-thing.api_key']
    }

    const registry = createSlotRegistry({ contributions: [contribution] })

    const sections = settingsSectionsFor(registry)

    expect(sections.map(section => section.id)).toContain('my-section')
    const mine = sections.find(section => section.id === 'my-section')
    expect(mine?.label).toBe('我的一段')
    expect(mine?.keys).toEqual(['plugins.entries.my-thing.api_key'])
  })

  it('日程插件自己那一段：声明的两个配置项经贡献一路到表单，关掉插件就整段不在', () => {
    // `plugins/plobi-agenda/plugin.yaml` 里 `slots:` 第一条（position: settings /
    // region: sections / kind: section / order: 60），`config:` 两个字段由后端
    // `_plugin_config_keys` 拼成 `plugins.entries.<key>.<field>` 放进 `keys`。
    const agenda: SlotContribution = {
      slotId: 'plobi-agenda',
      position: 'settings',
      region: 'sections',
      kind: 'section',
      id: 'plobi-agenda',
      icon: 'calendar',
      label: '日程',
      order: 60,
      keys: ['plugins.entries.plobi-agenda.inline_replies', 'plugins.entries.plobi-agenda.usage_hint'],
      providedBy: 'plobi-agenda'
    }

    const sections = settingsSectionsFor(createSlotRegistry({ contributions: [agenda] }))
    const mine = sections.find(section => section.id === 'plobi-agenda')

    expect(mine?.label).toBe('日程')
    expect(mine?.order).toBe(60)
    expect(mine?.providedBy).toBe('plobi-agenda')
    // 不是空表单：两个字段都在，且是插件自己那一片配置。
    expect(mine?.keys).toEqual([
      'plugins.entries.plobi-agenda.inline_replies',
      'plugins.entries.plobi-agenda.usage_hint'
    ])
    // 它排在出厂段之后（order 60 < 90 只在同一 region 内比较，位置由 order 决定）。
    expect(sections.at(-1)?.id).toBe('plugins')

    // 插件被关掉 ⇒ 后端 `get_plugin_slot_contributions()` 直接跳过它（enabled=False），
    // 前端收到的贡献清单里没有这一条 ⇒ 这一段不在（导航项跟着消失，见 nav-tree 测试）。
    expect(settingsSectionsFor(createSlotRegistry()).map(section => section.id)).not.toContain('plobi-agenda')
  })

  it('设置屏那一族：出厂那些段**由声明表说了算**（顺序、名字、字段清单）', () => {
    const sections = settingsSectionsFor(createSlotRegistry())

    // 2026-12-02：十五章契约把浏览器与子智能体各拆成独立一段（规格 §4），
    // 段落本身仍是「一组配置字段」，章的聚合在 `nav-tree.ts` 里做。
    // 12-03：末尾那一段是宿主自己的「插件」页（`props.view: 'plugins'`）——
    // 它 `providedBy: 'builtin'`，所以导航树不会把它当成插件供的段再长一格。
    // 12-08：浏览器已插件化 ⇒ 那一段从出厂表里撤走，改由
    // `plugins/plobi-browser/plugin.yaml` 声明（见下一条用例），所以这里没有它。
    expect(sections.map(section => section.id)).toEqual([
      'model',
      'chat',
      'appearance',
      'workspace',
      'safety',
      'memory',
      'voice',
      'advanced',
      'plugins'
    ])
    expect(sections.find(section => section.id === 'plugins')?.providedBy).toBe('builtin')
    // 一段＝一组配置字段（记忆那一段带三组分组；外脑 12-09 起是插件，不是第四组）。
    const memory = sections.find(section => section.id === 'memory')
    expect(memory?.keys).toContain('memory.provider')
    expect(memory?.groups?.map(group => group.titleKey)).toEqual([
      'settings.groups.memory.working',
      'settings.groups.memory.longTerm',
      'settings.groups.memory.external'
    ])
  })

  it('外脑那块由插件声明挂进「外部服务」，宿主段与导航都不多一格', () => {
    // 用户 12-09：「外脑降级成一个官方插件。而不是直接写死在代码里的。」「Mind 也是
    // 外部服务的一个插件而已。」⇒ 插件只说 `attachTo: memory` ＋ `group: external`，
    // 宿主把它折成那一组里的一张卡。
    const sections = settingsSectionsFor(withOfficialPlugins())
    const memory = sections.find(section => section.id === 'memory')
    const external = memory?.groups?.find(group => group.titleKey === 'settings.groups.memory.external')

    // ① 它不自己占一段：段名单里没有 mind。
    expect(sections.map(section => section.id)).not.toContain('mind')

    // ② 它长在「外部服务」那一组里，抬头取插件声明的键。
    expect(external?.blocks?.map(block => block.id)).toEqual(['mind'])
    expect(external?.blocks?.[0]?.labelKey).toBe('settings.pluginBlocks.mind')
    expect(external?.blocks?.[0]?.keys).toEqual([
      'memory.mind_enabled',
      'memory.mind_write_approval',
      'memory.mind_write_auto_approve'
    ])

    // ③ 那一组自己那一个字段还是宿主的 `memory.provider`，没被并进块里。
    expect(external?.keys).toEqual(['memory.provider'])

    // ④ 那三个字段仍在这一段的字段清单里（渲染器按清单取行），但没有背包成第四组。
    expect(memory?.keys).toEqual(
      expect.arrayContaining(['memory.mind_enabled', 'memory.mind_write_approval', 'memory.mind_write_auto_approve'])
    )
  })

  it('浏览器那一段 12-08 起由浏览器插件自己声明，宿主出厂表里不再有它', () => {
    // 用户 12-08：「浏览器不是插件化了吗？这个设置项要么是由浏览器插件声明的，要么就
    // 放到对应『浏览器』的插件设置里面。」⇒ 出厂段里查不到；插件贡献进来之后那一段
    // 才出现，字段就是 yaml 里列的那 14 个 `browser.*`。
    expect(settingsSectionsFor(createSlotRegistry()).map(section => section.id)).not.toContain('browser')

    const fromPlugin = settingsSectionsFor(
      createSlotRegistry({
        contributions: [
          {
            slotId: 'settings/sections/browser',
            id: 'browser',
            position: 'settings',
            region: 'sections',
            kind: 'section',
            order: 45,
            icon: 'globe',
            label: '浏览器',
            keys: ['browser.engine', 'browser.cdp_url'],
            providedBy: 'plobi-browser'
          }
        ]
      })
    ).find(section => section.id === 'browser')

    expect(fromPlugin?.providedBy).toBe('plobi-browser')
    expect(fromPlugin?.label).toBe('浏览器')
    expect(fromPlugin?.order).toBe(45)
    expect(fromPlugin?.keys).toEqual(['browser.engine', 'browser.cdp_url'])
  })

  it('设置屏那一族：用户关掉的那一段**真的不在**', () => {
    const sections = settingsSectionsFor(createSlotRegistry({ removed: ['settings/sections/voice'] }))

    expect(sections.map(section => section.id)).not.toContain('voice')
    expect(sections.map(section => section.id)).toContain('model')
  })
})

describe('左栏分层（用户 12-03 起的口径）', () => {
  it('顶区那排＝全局的页（命令中心还在那儿；设置已经下到底栏最左）', () => {
    const ids = withOfficialPlugins()
      .slotsFor('sidebar', 'top')
      .filter(slot => slot.kind === 'entry-row')
      .map(slot => slot.id)

    expect(ids).toEqual(expect.arrayContaining(['knowledge', 'command-center', 'starmap']))
    expect(ids).not.toContain('system:settings')
    expect(ids).not.toContain('agenda')
  })

  it('**展开态底部那两枚＝同形状、作用域是当前这个 Agent**', () => {
    const bottomNav = DEFAULT_SLOT_DECLARATION.filter(
      slot => slot.position === 'sidebar' && slot.region === 'bottom-nav'
    )

    expect(bottomNav.map(slot => slot.id)).toEqual(['capabilities', 'agent-artifacts'])

    for (const slot of bottomNav) {
      expect(slot.kind, `${slot.id} 该与上面那排同一种形状`).toBe('entry-row')
      expect(slot.scope, `${slot.id} 该标着「当前这个 Agent 的」`).toBe('agent')
    }
  })

  it('底栏＝钉死两件 ＋ 官方预置插件（设置／网关 ＋ 子代理／日程／代理／定时任务）', () => {
    const registry = withOfficialPlugins()
    const strip = registry.slotsFor('sidebar', 'bottom')

    const ids = strip.map(slot => slot.id)

    expect(ids).toHaveLength(6)
    expect(ids).toEqual(expect.arrayContaining(['system:settings', 'agents', 'gateway-health', 'egress', 'agenda', 'cron']))

    // 一排全是同一种形状（宿主给容器与尺寸，内容各自给）。
    for (const slot of strip) {
      expect(slot.kind, `${slot.id} 该是底栏那一族`).toBe('status-item')
    }

    // 设置在最左：order 5 是这一排最小的那个。
    expect(strip.find(slot => slot.id === 'system:settings')?.order).toBe(5)
    expect(Math.min(...strip.map(slot => slot.order))).toBe(5)
    // 宿主自己那两格＝builtin；子代理／日程／代理／定时任务＝官方预置插件（默认装、可以关）。
    expect(
      strip
        .filter(slot => registry.contentFor('sidebar', 'bottom', slot.id)?.providedBy === 'builtin')
        .map(slot => slot.id)
        .sort()
    ).toEqual(['gateway-health', 'system:settings'])
    expect(registry.contentFor('sidebar', 'bottom', 'agents')?.providedBy).toBe('plobi.official.agents')
    expect(registry.contentFor('sidebar', 'bottom', 'agenda')?.providedBy).toBe('plobi.official.agenda')
    expect(strip.find(slot => slot.id === 'cron')?.default?.providedBy).toBe('plobi.official.cron')
    expect(strip.find(slot => slot.id === 'egress')?.default?.providedBy).toBe('plobi.official.proxy')
    expect(strip.find(slot => slot.id === 'agents')?.scope).toBe('agent')
  })
})

/**
 * 用户 12-03 的「乙方案」：插件那个开关不是只管设置页那一段，而要**真的**增删
 * 侧栏底栏那几格、工作区页签、状态栏项。做法是**一条通用机制**——被停用的插件
 * 供的那几格当作「没有内容」，与用户手写 `slots.removed` 同一条路；
 * 名字对齐靠 `pluginIdOf` 折（`plobi.official.agenda` / `plobi-agenda` /
 * `plugins/plobi-agenda` 都是同一个 `agenda`），没有任何针对某个插件的特判。
 */
describe('插件开关真的增删格子（乙方案）', () => {
  it('名字对齐是**通用折法**：宿主写法、hub 写法、目录写法折成同一个 id', () => {
    expect(pluginIdOf('plobi.official.agenda')).toBe('agenda')
    expect(pluginIdOf('plobi-agenda')).toBe('agenda')
    expect(pluginIdOf('plugins/plobi-agenda')).toBe('agenda')
    expect(pluginIdOf('observability/nemo_relay')).toBe('nemo-relay')
    expect(pluginIdOf('nemo_relay')).toBe('nemo-relay')
    // 换一个跟日程毫无关系的插件，同一条规则照样成立（不是给 agenda 写死的）。
    expect(pluginIdOf('official.some_thing')).toBe('some-thing')
  })

  it('停用 plobi-agenda ⇒ 左栏底栏那枚（状态栏项）与工作区那个页签都没有内容', () => {
    const on = withOfficialPlugins()

    expect(on.contentFor('sidebar', 'bottom', 'agenda')).toBeTruthy()
    expect(on.contentFor('workspace', 'tabs', 'agenda')).toBeTruthy()

    const off = withOfficialPlugins({ disabledPlugins: ['plobi-agenda'] })

    expect(off.contentFor('sidebar', 'bottom', 'agenda')).toBeUndefined()
    expect(off.contentFor('workspace', 'tabs', 'agenda')).toBeUndefined()
    // 声明还在（格子不删），只是没有内容 ⇒ 界面按 `contentFor` 判「这一格在不在」。
    expect(off.slotsFor('sidebar', 'bottom').map(slot => slot.id)).toContain('agenda')
    // 同一条底栏上的别人不受牵连。
    expect(off.contentFor('sidebar', 'bottom', 'cron')).toBeTruthy()
    expect(off.contentFor('sidebar', 'bottom', 'system:settings')).toBeTruthy()
  })

  it('hub 里那一份名字（连字符／带目录）也认，效果一样', () => {
    for (const name of ['plobi-agenda', 'plugins/plobi-agenda', 'Plobi-Agenda']) {
      expect(
        withOfficialPlugins({ disabledPlugins: [name] }).contentFor('sidebar', 'bottom', 'agenda')
      ).toBeUndefined()
    }
  })

  it('插件自己贡献的那几格同样受开关约束（工作区页签是贡献来的也算）', () => {
    // 工作区页签按 P0 协议必须带 `view`（没有 view 的页签打开是一片白，注册表会丢掉它），
    // 所以这里给一个自带界面入口，测的才是"开关"这件事本身。
    const contributions: SlotContribution[] = [
      {
        slotId: 'workspace/tabs/agenda',
        id: 'workspace/tabs/agenda',
        // 工作区页签那条声明走后端 `_is_workspace_tab_declaration`，会把这两项补齐；
        // 出厂声明里已经没有 agenda 了，所以这里必须按真实形状给全。
        position: 'workspace',
        region: 'tabs',
        icon: 'calendar',
        label: '日程',
        providedBy: 'plobi.official.agenda',
        view: 'plugin:plobi-agenda/index.html'
      }
    ]

    expect(createSlotRegistry({ contributions }).contentFor('workspace', 'tabs', 'agenda')?.label).toBe('日程')
    expect(
      createSlotRegistry({ contributions, disabledPlugins: ['plobi-agenda'] }).contentFor(
        'workspace',
        'tabs',
        'agenda'
      )
    ).toBeUndefined()
  })

  it('停用插件 ⇒ 它那段设置也不在（`settingsSectionsFor` 走同一条路）', () => {
    expect(settingsSectionsFor(createSlotRegistry()).map(section => section.id)).not.toContain('plobi-agenda')
  })

  it('停用 plobi-agents ⇒ 底栏子代理与设置屏 delegation 段一起收起', () => {
    const on = withOfficialPlugins()
    expect(on.contentFor('sidebar', 'bottom', 'agents')).toBeTruthy()
    expect(settingsSectionsFor(on).map(section => section.id)).toContain('delegation')

    const off = withOfficialPlugins({ disabledPlugins: ['plobi-agents'] })
    expect(off.contentFor('sidebar', 'bottom', 'agents')).toBeUndefined()
    expect(settingsSectionsFor(off).map(section => section.id)).not.toContain('delegation')
  })

  it('停用 plobi-pending ⇒ 对话卡右上角待放行入口收起', () => {
    const on = withOfficialPlugins()
    expect(on.contentFor('chat-card', 'top-right', 'pending')).toBeTruthy()

    const off = withOfficialPlugins({ disabledPlugins: ['plobi-pending'] })
    expect(off.contentFor('chat-card', 'top-right', 'pending')).toBeUndefined()
  })
})

describe('工作区页签的 view 承载（P1 承载层）', () => {
  it('宿主**自己**那几枚页签的 view 一直是空——它们走默认内容／render，P1 一根毫毛都没动', () => {
    // 这条是「宿主那几枚页签不受影响」在数据层的证据：`workspaceTabDefsFor` 对它们
    // 产出的 `view` 恒为 `undefined` ⇒ `desktop-controller` 那条 `view ? viewRenderer(view) : 空`
    // 的判定对它们永远走空分支，插件那套 `PluginFrame` 与它们无关。
    const defs = workspaceTabDefsFor(createSlotRegistry(), 'l2', {})

    // 日程那格 12-03 起、评审 12-06 起、笔记 12-07 起、文件／终端／浏览器 12-07 起，
    // 全由官方插件声明 ⇒ 宿主的出厂表里**一格都不剩**。这条同时是阶段四的红线：
    // 宿主留了任何一枚兜底页签，关掉插件就只是换个名字，用户看不到"真的收起了"。
    expect(defs.map(def => def.id)).toEqual([...HOST_WORKSPACE])
    expect(defs).toHaveLength(HOST_WORKSPACE.length)
    expect(defs.map(def => def.id)).toContain('files')
    expect(defs.map(def => def.id)).not.toContain('agenda')
    expect(defs.map(def => def.id)).not.toContain('review')
    expect(defs.map(def => def.id)).not.toContain('notes')
    expect(defs.map(def => def.id)).not.toContain('terminal')
    expect(defs.map(def => def.id)).not.toContain('browser')

    expect(defs.find(def => def.id === 'files')?.view).toBe('files')
    expect(defs.find(def => def.id === 'files')?.providedBy).toBe('builtin')
  })

  it('日程页签由官方插件声明，`view` 落在宿主内建的 `agenda` 上（内建组件渲染，不走 iframe）', () => {
    // 用户 12-03 定的那条：日程**不**走 `plugin:` 那条 iframe 路，仍由宿主那套组件画，
    // 插件只负责"这一格归我"。所以 `view` 必须是 `VIEW_RENDERERS` 里那个名字。
    const defs = workspaceTabDefsFor(withOfficialPlugins(), 'l2', {})
    const agenda = defs.find(def => def.id === 'agenda')

    expect(agenda?.view).toBe('agenda')
    expect(agenda?.view?.startsWith('plugin:')).toBe(false)
    expect(agenda?.providedBy).toBe('plobi.official.agenda')
  })

  it('插件贡献的页签：icon／label／order 全来自声明，view 原样带到 WorkspaceTabDef 上', () => {
    // 新开一格**要自己说放哪儿**（`position` ＋ `region`）——这也是后端真实下发的形状：
    // `plobi_cli/plugins.py` 对工作区页签那条声明会把这两项补齐。只给 `slotId` 的贡献
    // 只用于「填进已声明那一格」，不替插件开新格（见 `declaresOwnPlacement`）。
    const contributions: SlotContribution[] = [
      {
        slotId: 'workspace/tabs/hello',
        id: 'hello',
        position: 'workspace',
        region: 'tabs',
        icon: 'plug',
        label: 'Hello',
        order: 15,
        providedBy: 'plobi-hello',
        view: 'plugin:plobi-hello'
      }
    ]

    const defs = workspaceTabDefsFor(withOfficialPlugins({ contributions }), 'l2', {})
    const ids = defs.map(def => def.id)

    expect(ids).toContain('hello')
    // `order: 15` 排在 `files`(10) 与 `agenda`(20) 之间 ⇒ 顺序由声明说话，不是硬编码塞在末尾。
    // 12-07 起 `files` 也是插件声明的那一格子（`plugins/plobi-files`），排在它后面这件事
    // 因此同时证明了"官方插件与第三方插件走同一条通道、按同一个 order 排"。
    expect(ids.indexOf('hello')).toBe(ids.indexOf('files') + 1)

    const hello = defs.find(def => def.id === 'hello')!

    expect(hello.icon).toBe('plug')
    expect(hello.title).toBe('Hello')
    expect(hello.view).toBe('plugin:plobi-hello')
    expect(hello.providedBy).toBe('plobi-hello')
    // 自带界面的页签**没有宿主渲染器**（`render` 空、`channel` 走 view）——
    // 这正是它必须交给 `plugin:` 那条路去加载 iframe 的原因。
    expect(hello.render).toBeUndefined()
  })

  it('评审页签由官方插件 plobi-review 声明，view 落在宿主内建的 review 上（内建组件渲染，不走 iframe）', () => {
    const defs = workspaceTabDefsFor(withOfficialPlugins(), 'l2', {})
    const review = defs.find(def => def.id === 'review')

    expect(review?.view).toBe('review')
    expect(review?.view?.startsWith('plugin:')).toBe(false)
    expect(review?.providedBy).toBe('plobi.official.review')
  })

  it('笔记页签由**同一个**「笔记」插件（`plobi-knowledge`）声明，与侧栏那枚同源同开关', () => {
    // 用户 12-07：「知识库和笔记页签应该都以笔记一个插件负责的」。两条入口读的是同一份
    // `Notes/`、同一套后端，拆成两个插件就等于把 toolset `note` 声明两遍、并长出两条
    // 数据路径 ⇒ 这里钉的是"**同一个 providedBy**"，不是两个长得像的 id。
    const defs = workspaceTabDefsFor(withOfficialPlugins(), 'l2', {})
    const notes = defs.find(def => def.id === 'notes')

    expect(notes?.view).toBe('notes')
    expect(notes?.view?.startsWith('plugin:')).toBe(false)
    expect(notes?.providedBy).toBe('plobi.official.knowledge')

    const sidebarKnowledge = withOfficialPlugins().contentFor('sidebar', 'top', 'knowledge')
    expect(sidebarKnowledge?.providedBy).toBe(notes?.providedBy)
  })

  it('关掉「笔记」插件 ⇒ 它的两格一起收起，别人那几格不动', () => {
    // 一条 `slots:` 里写着两格（侧栏那枚 + 工作区那格），开关只有一颗。关下去必须是
    // **两处一起走**：只收一处会留下一个点开是空白（`contentFor` 空 ⇒ 渲染空态）的死入口。
    const off = withOfficialPlugins({ disabledPlugins: ['plobi.official.knowledge'] })

    expect(off.contentFor('sidebar', 'top', 'knowledge')).toBeUndefined()
    expect(off.contentFor('workspace', 'tabs', 'notes')).toBeUndefined()
    expect(workspaceTabDefsFor(off, 'l2', {}).map(def => def.id)).not.toContain('notes')

    // 声明还在（格子不删），只是没有内容；同栏的别人不受牵连。
    expect(off.slotsFor('workspace', 'tabs').map(slot => slot.id)).toContain('notes')
    expect(off.contentFor('workspace', 'tabs', 'files')).toBeTruthy()
    expect(off.contentFor('sidebar', 'top', 'diary')).toBeTruthy()
  })

  it('插件关掉 ⇒ 那枚页签从名单里整个消失（不只是一个空壳留在栏上）', () => {
    const contributions: SlotContribution[] = [
      {
        slotId: 'workspace/tabs/hello',
        id: 'hello',
        position: 'workspace',
        region: 'tabs',
        label: 'Hello',
        providedBy: 'plobi-hello',
        view: 'plugin:plobi-hello'
      }
    ]

    const defs = workspaceTabDefsFor(
      createSlotRegistry({ contributions, disabledPlugins: ['plobi-hello'] }),
      'l2',
      {}
    )

    expect(defs.map(def => def.id)).not.toContain('hello')
  })
})
