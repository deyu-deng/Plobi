/**
 * 五枚官方预置插件**声明的那几格**（测试用样本）。
 *
 * 12-03 定的那一刀：日程／知识库／日记／档案／Mind 从宿主硬编码下沉成官方插件，
 * 界面上的页签与卡片改由 `plugin.yaml` 的 `slots:` 说了算。所以宿主的出厂声明里
 * **不再有**这五格——屏上还看得见它们，靠的就是这份贡献往下走。
 *
 * 这份样本照 `plugins` 下那五份 `plugin.yaml` 抄，字段与后端
 * `get_plugin_slot_contributions()` 发出来的那一份对齐（后端那一侧由 pytest 钉住，
 * 见 `tests/plobi_cli/test_plugin_slot_contributions.py`）。前端测试用它，才能问出
 * 一句话：**插件声明之后，宿主是不是真的把那一格渲染出来、关掉之后是不是真的收起。**
 */

import { createSlotRegistry, type RawSlotContribution, type SlotRegistryOptions } from './slot-registry'

/**
 * 装好五枚官方预置插件之后的注册表。
 *
 * 屏上的样子 = 宿主出厂声明 **＋** 插件贡献。五格下沉之后，问「那一格在不在／是谁供的／
 * 关掉插件之后收不收」，都必须拿这一份问；只问出厂声明就等于把它们当宿主的了。
 */
export const registryWithOfficialPlugins = (options: SlotRegistryOptions = {}) =>
  createSlotRegistry({
    ...options,
    // 调用方自带的贡献是"在这五格之外再加一格"（例如某条用例自己开一个页签），
    // 所以是**追加**，不是覆盖。
    contributions: [...OFFICIAL_PLUGIN_SLOT_CONTRIBUTIONS, ...(options.contributions ?? [])]
  })

export const OFFICIAL_PLUGIN_SLOT_CONTRIBUTIONS: readonly RawSlotContribution[] = [
  // 知识库：侧栏顶区那一枚（原先住在宿主的出厂声明里）
  {
    slotId: 'sidebar/top/knowledge',
    id: 'knowledge',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 40,
    shape: { icon: true, label: true },
    icon: 'book',
    labelKey: 'sidebar.nav.knowledge',
    route: '/knowledge',
    action: 'nav.knowledge',
    providedBy: 'plobi.official.knowledge'
  },
  // 知识库：工作区那一个**笔记**页签（用户 12-07：「知识库和笔记页签应该都以笔记一个
  // 插件负责的」）。它跟上面那枚侧栏项**同属 `plobi-knowledge`**，所以 `providedBy`
  // 一样；`view: notes` 落在宿主的 `VIEW_RENDERERS` 上（内建组件渲染，不走 iframe）。
  {
    slotId: 'workspace/tabs/notes',
    id: 'notes',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 60,
    shape: { icon: true, label: true },
    icon: 'notebook',
    labelKey: 'workbench.tabs.notes',
    // 页签的落点只写 `view`：`opens` 是底栏/状态栏那一族的语义（点开是整屏还是面板），
    // 页签声明里写了也没人读——2026-12-09 统一去掉，别让声明撒谎。
    view: 'notes',
    shells: ['l2'],
    descriptionKey: 'workbench.actions.notes',
    providedBy: 'plobi.official.knowledge'
  },
  // 日记：侧栏顶区那一枚
  {
    slotId: 'sidebar/top/diary',
    id: 'diary',
    position: 'sidebar',
    region: 'top',
    kind: 'entry-row',
    order: 50,
    shape: { icon: true, label: true },
    icon: 'edit',
    labelKey: 'sidebar.nav.diary',
    route: '/diary',
    action: 'nav.diary',
    providedBy: 'plobi.official.diary'
  },
  // 日程：底栏那一枚状态卡
  {
    slotId: 'sidebar/bottom/agenda',
    id: 'agenda',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 40,
    shape: { icon: true, label: false },
    icon: 'calendar',
    labelKey: 'sidebar.nav.agenda',
    route: '/agenda',
    pipeline: 'statusbar',
    providedBy: 'plobi.official.agenda'
  },
  // 日程：工作区那一个页签（`view: agenda` 落在宿主的 VIEW_RENDERERS 上，内建组件渲染）
  {
    slotId: 'workspace/tabs/agenda',
    id: 'agenda',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: true },
    icon: 'calendar',
    labelKey: 'workbench.tabs.agenda',
    view: 'agenda',
    shells: ['l1', 'l2'],
    descriptionKey: 'workbench.actions.agenda',
    providedBy: 'plobi.official.agenda'
  },
  // 评审：工作区那一格（用户 12-06「review 也要插件化」）。宿主出厂声明里已经没有
  // 它了——`view: review` 落在 `VIEW_RENDERERS` 上（内建组件渲染，不走 iframe）。
  {
    slotId: 'workspace/tabs/review',
    id: 'review',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 30,
    shape: { icon: true, label: true },
    icon: 'git-pull-request',
    labelKey: 'workbench.tabs.review',
    view: 'review',
    shells: ['l2'],
    descriptionKey: 'workbench.actions.review',
    providedBy: 'plobi.official.review'
  },
  // 档案：对话卡右上角那一枚（只在首席的壳里）
  {
    slotId: 'chat-card/top-right/dossier',
    id: 'dossier',
    position: 'chat-card',
    region: 'top-right',
    kind: 'entry-row',
    order: 10,
    shape: { icon: true, label: false },
    icon: 'book',
    labelKey: 'surface.agentDossier',
    view: 'dossier',
    shells: ['l2'],
    providedBy: 'plobi.official.dossier'
  },
  // Mind：待批那一枚（角标＝还批得动的条数）
  {
    slotId: 'chat-card/top-right/mind-pending',
    id: 'mind-pending',
    position: 'chat-card',
    region: 'top-right',
    kind: 'entry-row',
    order: 30,
    shape: { icon: true, label: false },
    icon: 'checklist',
    labelKey: 'mindPending.title',
    view: 'mind-pending',
    badge: 'mind-pending',
    providedBy: 'plobi.official.mind'
  },
  // Mind：设置屏那一块——12-09 起外脑不再是宿主的第四组，而是「记忆 › 外部服务」里
  // 的一张官方插件卡。插件只声明 `attachTo: memory` ＋ `group: external`，宿主据此把它
  // 折进目标那一段的目标那一组，**不自己占一屏、不进导航**（`plugins/plobi-mind/plugin.yaml`
  // 同款；后端那一侧由 pytest 钉住）。
  {
    slotId: 'settings/sections/mind',
    id: 'mind',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 61,
    attachTo: 'memory',
    group: 'external',
    label: 'Mind',
    labelKey: 'settings.pluginBlocks.mind',
    icon: 'checklist',
    keys: ['memory.mind_enabled', 'memory.mind_write_approval', 'memory.mind_write_auto_approve'],
    providedBy: 'plobi.official.mind'
  },
  // 文件／终端／浏览器：工作区那三格（用户 12-06「文件、终端、浏览器做成可自由开关的
  // 真插件」）。宿主出厂声明里已经没有它们——`view: files|terminal|browser` 落在
  // `VIEW_RENDERERS` 上（内建组件渲染，因为三者都要摸 `window.plobiDesktop`）。
  {
    slotId: 'workspace/tabs/files',
    id: 'files',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 10,
    shape: { icon: true, label: true },
    icon: 'folder-opened',
    labelKey: 'workbench.tabs.files',
    view: 'files',
    shells: ['l2'],
    descriptionKey: 'workbench.actions.files',
    providedBy: 'plobi.official.files'
  },
  {
    slotId: 'workspace/tabs/browser',
    id: 'browser',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 40,
    shape: { icon: true, label: true },
    icon: 'globe',
    labelKey: 'workbench.tabs.browser',
    view: 'browser',
    shells: ['l1', 'l2'],
    descriptionKey: 'workbench.actions.browser',
    providedBy: 'plobi.official.browser'
  },
  {
    slotId: 'workspace/tabs/terminal',
    id: 'terminal',
    position: 'workspace',
    region: 'tabs',
    kind: 'entry-row',
    order: 50,
    shape: { icon: true, label: true },
    icon: 'terminal',
    labelKey: 'workbench.tabs.terminal',
    view: 'terminal',
    shells: ['l1', 'l2'],
    descriptionKey: 'workbench.actions.terminal',
    providedBy: 'plobi.official.terminal'
  },
  // 待放行：对话卡右上角那一枚（已下沉成官方插件 `plugins/plobi-pending`）
  {
    slotId: 'chat-card/top-right/pending',
    id: 'pending',
    position: 'chat-card',
    region: 'top-right',
    kind: 'entry-row',
    order: 20,
    shape: { icon: true, label: false },
    icon: 'inbox',
    labelKey: 'surface.pendingTickets',
    view: 'pending',
    badge: 'pending-inbox',
    providedBy: 'plobi.official.pending'
  },
  // 子代理：底栏状态项 + 委派设置段（已下沉成官方插件 `plugins/plobi-agents`）
  {
    slotId: 'sidebar/bottom/agents',
    id: 'agents',
    position: 'sidebar',
    region: 'bottom',
    kind: 'status-item',
    order: 10,
    shape: { icon: true, label: false },
    scope: 'agent',
    icon: 'organization',
    labelKey: 'agents.title',
    route: '/agents',
    action: 'nav.agents',
    pipeline: 'statusbar',
    providedBy: 'plobi.official.agents'
  },
  {
    slotId: 'settings/sections/delegation',
    id: 'delegation',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    order: 55,
    shape: { icon: true, label: true },
    label: 'Delegation',
    keys: [
      'delegation.model',
      'delegation.provider',
      'delegation.base_url',
      'delegation.api_key',
      'delegation.api_mode',
      'delegation.inherit_mcp_toolsets',
      'delegation.max_iterations',
      'delegation.max_summary_chars',
      'delegation.child_timeout_seconds',
      'delegation.reasoning_effort',
      'delegation.max_concurrent_children',
      'delegation.max_spawn_depth',
      'delegation.orchestrator_enabled',
      'delegation.subagent_auto_approve'
    ],
    providedBy: 'plobi.official.agents'
  }
]
