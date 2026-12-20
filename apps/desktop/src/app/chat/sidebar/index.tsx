import { useStore } from '@nanostores/react'
import type * as React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { StatusbarControls, type StatusbarItem } from '@/app/shell/statusbar-controls'
import { viewRenderer } from '@/app/views'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sidebar, SidebarContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import {
  $agentGroupAssignments,
  $agentTags,
  $allAgentTags,
  $customAgentGroups,
  $pinnedAgentIds,
  sortAgentsWithPins
} from '@/store/agent-groups-store'
import { $panesFlipped, $sidebarOpen, pinSession } from '@/store/layout'
import { pickProjectFolder } from '@/store/projects'
import { $selectedStoredSessionId, $sessions, $workingSessionIds, sessionPinId } from '@/store/session'

import { createAgent, suggestAgentName } from '../../console/api'
import {
  $consoleAgents,
  $consoleAgentsError,
  $consoleAgentsLoading,
  $consoleL1Agent,
  refreshConsoleAgents
} from '../../console/store/agents'
import type { Agent } from '../../console/types'
import {
  agentRoute,
  type AppView,
  ARTIFACTS_ROUTE,
  HOME_ROUTE,
  type ShellLevel,
  SKILLS_ROUTE
} from '../../routes'
import { resolveSlotLabel } from '../../shell/slot-labels'
import { createSlotRegistry, sidebarMiddleItems, type SlotRegistry } from '../../shell/slot-registry'
import { useSlotRegistry } from '../../shell/slot-registry-context'
import type { SidebarNavItem } from '../../types'

import { AgentCategoryGroup, AgentRowItem } from './agent-category-group'
import { AgentFormDialog } from './agent-form'
import {
  agentNameSet,
  bucketSessionsByAgent,
  groupAgentsByCategory
} from './agent-groups'
import { GuestsPanel, VirtuososPanel } from './agent-offload-panel'
import {
  type AgentCategory,
  buildCreateAgentBody,
  categoryNeedsProjectPath,
  creatableCategoryOptions,
  createAgentErrorMessage,
  DEFAULT_AGENT_CATEGORY,
  isCreateAgentSubmitDisabled,
  isValidCustomAgentId
} from './create-agent'
import { DeviceFolderAdder } from './device-folder-adder'
import { GroupManagerDialog } from './group-manager-dialog'
import { sidebarNavForLevel } from './nav-level'
import { ProjectDialog } from './project-dialog'
import { SidebarSegment, type SidebarSegmentItem } from './sidebar-segment'
import { SidebarStrip, type StripGroupItem } from './sidebar-strip'

/**
 * 左栏**上面那排**（全局的页）：**从 slot 声明表派生**（裁定 239）。
 *
 * 它们**不是产品常量，是出厂预装的那一批插件**（用户 11-25 12:0x：「内置的表也算插件」）：
 * 用户关掉哪一格（`slots.removed`），那一格就真的不在——不是藏起来。
 */
export function sidebarNavItems(registry: SlotRegistry): SidebarNavItem[] {
  return registry
    .slotsFor('sidebar', 'top')
    .filter(slot => slot.kind === 'entry-row')
    .flatMap(slot => {
      const content = registry.contentFor('sidebar', 'top', slot.id)

      if (!content) {
        return []
      }

      return [
        {
          id: content.id,
          label: content.label ?? '',
          labelKey: content.labelKey,
          icon: content.icon ?? 'symbol-misc',
          route: content.route
        }
      ]
    })
}

/**
 * 左栏**展开态底部那两枚**（技能与工具／产物）：**从 slot 声明表派生**。
 *
 * 用户 11-25 22:4x：「**下面的**一般是**控制目前显示的这个 Agent 的组件**」——
 * 它们与上面那排**同一种形状**（一格图标＋文字），**差别在作用域**（这一族＝当前
 * 这一摊，那一排＝全局的页）⇒ 声明里给每一格标了 `scope`。
 */
export function sidebarBottomNavItems(registry: SlotRegistry): SidebarNavItem[] {
  return registry
    .slotsFor('sidebar', 'bottom-nav')
    .filter(slot => slot.kind === 'entry-row')
    .flatMap(slot => {
      const content = registry.contentFor('sidebar', 'bottom-nav', slot.id)

      if (!content) {
        return []
      }

      return [
        {
          id: content.id,
          label: content.label ?? '',
          labelKey: content.labelKey,
          icon: content.icon ?? 'symbol-misc',
          route: content.route
        }
      ]
    })
}

/** 出厂那一份声明下的左栏格子（没有用户配置时的样子）。 */
export const SIDEBAR_NAV: SidebarNavItem[] = sidebarNavItems(createSlotRegistry())

// NAV row chrome (the top icon rail): height/typography live here so the
// secretary-specific rows (new-agent / back-to-secretary) match the base rows
// exactly instead of re-deriving them inline. `[-webkit-app-region:no-drag]`:
// these rows sit directly under the titlebar's drag strips (app-shell.tsx) with
// only 6px clearance — drag regions win hit-testing over DOM, so the carve-out
// keeps the top rows clickable (same idiom as USER_BUBBLE_BASE_CLASS).
// `items-center`: same latent bug as AGENT_ROW — without it the fixed-size
// nav icon stretch-aligns to the top of the 28px row.
const NAV_BUTTON =
  'flex h-7 w-full items-center justify-start gap-2 rounded-md border border-transparent px-2 text-left text-[0.8125rem] font-medium text-(--ui-text-secondary) transition-colors duration-100 ease-out [-webkit-app-region:no-drag] hover:bg-(--ui-control-hover-background) hover:text-foreground hover:transition-none'

const NAV_BUTTON_ACTIVE =
  'border-(--ui-stroke-tertiary) bg-(--ui-control-active-background) text-foreground shadow-none hover:border-(--ui-stroke-tertiary)!'

const NAV_BUTTON_DISABLED = 'cursor-default hover:border-transparent hover:bg-transparent hover:text-inherit'
// `leading-none`: Codicon renders an icon-FONT <i>, whose glyph sits on the
// font baseline inside a ~1.5em line box — in a 28px row that reads as
// "icon a pixel or two high" (the conductor 「New agent」 + was visibly off-centre).
// Same idiom the rest of the shell already uses: `chrome.tsx` applies
// `[&_.codicon]:leading-none` and `codiconIcon()` bakes `leading-none` in.
const NAV_ICON = 'size-4 shrink-0 leading-none text-[color-mix(in_srgb,currentColor_72%,transparent)]'

/**
 * 左栏中段的内容（用户 11-01）：**身份是开放的**（插件可以往这一族里加一格）。
 *
 * 出厂那两格是 `roster`（名单）与 `outsourced`（外包）——**来自 slot 声明表**，
 * 不是这里写死的两个字符串。
 */
type MiddleView = string

interface ChatSidebarProps extends React.ComponentProps<typeof Sidebar> {
  /** 底部收敛区那一排（系统工具 + 状态图标）：10-31 起住在左栏底部。 */
  footerItems: readonly StatusbarItem[]
  currentView: AppView
  level: ShellLevel | null
  onNavigate: (item: SidebarNavItem) => void
  onResumeSession: (sessionId: string) => void
  onDeleteSession: (sessionId: string) => void
  onArchiveSession: (sessionId: string) => void
}

export function ChatSidebar({
  footerItems,
  currentView,
  level,
  onNavigate,
  onResumeSession,
  onDeleteSession,
  onArchiveSession
}: ChatSidebarProps) {
  const { t } = useI18n()
  const s = t.sidebar
  const c = t.console
  const navigate = useNavigate()

  // WP-B: the sidebar's left rail branches on the route's secretary identity
  // (ARCH-UI-MASTER §4.3). Only the rail CONTENT differs — the shell and center
  // column don't. `level` is a pure function of the pathname (resolved by the
  // controller) so the sidebar never owns routing state beyond this prop.
  const l1 = level === 'l1'
  const l2Id = level && typeof level === 'object' ? level.l2 : null

  // The Agents list (every shell: 指挥 / 首席 / overlay pages). Reads the shared
  // `console/store/agents` cache — a render cache whose truth is the backend
  // `GET /api/agents` (WP-BE-1).
  const secretaryAgents = useStore($consoleAgents)
  // 左栏中段有两种内容（用户 11-01）：智能体名单 / 这一摊的外包。
  // 10-31 之前「外包」是整页替换（要从底部那颗 send 点进来、再点返回），
  // 现在它是中段分段控件的一格——上面的导航行始终在，两页来回切。
  const [middleView, setMiddleView] = useState<MiddleView>('agents')
  // 换一个 Agent 就回到名单：外包是「这一个首席的」，不是全局开关。
  useEffect(() => {
    setMiddleView('agents')
  }, [l2Id])
  const secretaryAgentsLoading = useStore($consoleAgentsLoading)
  // 读失败与「名册真的空」必须长成两张脸：前者要留着上一栏并给一句人话＋重试，
  // 后者才是空态。2026-10-26 那次整栏消失就是因为这两件事在界面上无法区分。
  const secretaryAgentsError = useStore($consoleAgentsError)

  // 左栏现在只有 Agents 一张列表（裁定 38/39 终态：会话/profile 不再是产品
  // 概念），overlay 页也常驻 → 名册在挂载时拉一次。
  useEffect(() => {
    void refreshConsoleAgents()
  }, [])

  // 左栏那颗 Capabilities 指向**当前 Agent 自己的**那一页（2026-10-20 用户裁定 C）。
  // 首席 → 它名册行的 id；指挥也是 Agent，用当前生效 profile 反查它那一行。
  // 解析不到就退回不带参数的 /skills（那是全局真源，只在「设置 → Capabilities」里用）。
  //
  // 10-31：键换成**名册 id**——profile 是裁 42 / ADR-0013 要拆掉的概念，
  // 不许再从产品面的 URL 上回来（用户：「不要让 profile 的概念回归」）。
  // 指挥那一行（用户 11-05）：名册里现在有它，role 标 conductor。指挥形态下直接
  // 用这一行——名册行才是作用域键。原先还有一条「拿 liveProfile 反查名册行」的兜底，
  // 那是 profile 概念的回魂路，随用户 11-05 的追问一起拆了：认不出就是认不出，
  // 宁可退回全局页，也不再从 profile 绕回来。
  const l1Agent = useStore($consoleL1Agent)
  // 左栏那几格从 **slot 声明表**派生（裁定 239）：**全应用一册**（`slot-registry-context.tsx`
  // 拉那一次 `/api/slots` ＋ 配置里的 `slots.removed`）——用户关掉哪一格，那一格就不在。
  const slotRegistry = useSlotRegistry()

  const navItems = useMemo(() => {
    // 左栏那几格来自 slot 声明表；用户关掉哪一格（`slots.removed`），那一格就不在。
    const base = sidebarNavForLevel(sidebarNavItems(slotRegistry), { l1, l2Id })

    const scopedAgent =
      (l2Id ? secretaryAgents.find(agent => agent.id === l2Id) : null) ?? (l1 ? l1Agent : null) ?? null

    return base.map(item =>
      item.id === 'skills' && scopedAgent
        ? { ...item, route: `${SKILLS_ROUTE}?agent=${encodeURIComponent(scopedAgent.id)}` }
        : item
    )
  }, [l1, l1Agent, l2Id, secretaryAgents, slotRegistry])

  const sidebarOpen = useStore($sidebarOpen)
  // 收起态不再归零：同一个栏换成 40px 图标条（用户 10-31）。
  const contentVisible = sidebarOpen
  const panesFlipped = useStore($panesFlipped)
  const selectedSessionId = useStore($selectedStoredSessionId)
  const sessions = useStore($sessions)
  const workingSessionIds = useStore($workingSessionIds)

  const workingSessionIdSet = useMemo(() => new Set(workingSessionIds), [workingSessionIds])

  const [createAgentOpen, setCreateAgentOpen] = useState(false)
  const [groupManagerOpen, setGroupManagerOpen] = useState(false)
  const [selectedTag, setSelectedTag] = useState<null | string>(null)
  const [openFlatAgentId, setOpenFlatAgentId] = useState<null | string>(null)
  const customGroups = useStore($customAgentGroups)
  const groupAssignments = useStore($agentGroupAssignments)
  const pinnedAgentIds = useStore($pinnedAgentIds)
  const agentTagsMap = useStore($agentTags)
  const allAgentTags = useStore($allAgentTags)
  const [createAgentName, setCreateAgentName] = useState('')
  const [createAgentEnglish, setCreateAgentEnglish] = useState('')
  const [createAgentCustomId, setCreateAgentCustomId] = useState('')
  // 英文名框有没有被用户亲手改过。改过之后中文名再怎么变都不许机器抢回去——
  // 用户改的是他的决定，自动翻译只负责给一个起点。
  const [createAgentEnglishTouched, setCreateAgentEnglishTouched] = useState(false)
  const [createAgentTranslating, setCreateAgentTranslating] = useState(false)
  const [createAgentBusy, setCreateAgentBusy] = useState(false)
  const [createAgentError, setCreateAgentError] = useState<null | string>(null)
  const [createAgentCategory, setCreateAgentCategory] = useState<AgentCategory>(DEFAULT_AGENT_CATEGORY)
  const [createAgentPaths, setCreateAgentPaths] = useState<string[]>([])
  const [createAgentIcon, setCreateAgentIcon] = useState('')
  const [createAgentColor, setCreateAgentColor] = useState('')

  const activeSidebarSessionId =
    currentView === 'chat' || currentView === 'console' || currentView === 'agent' ? selectedSessionId : null

  // R-012: bucket agents into the four sidebar categories (missing/unknown
  // category folds into butler) and index agent-owned sessions by profile so
  // each agent row can reveal its own thread list inline.
  const agentCategoryGroups = useMemo(
    () => groupAgentsByCategory(secretaryAgents),
    [secretaryAgents]
  )

  // 建册对话框能选哪些品类：声明的顺序 + 名册里已经有的那些。只列前者的话，后端新加一类
  // 就得有人记得来这里补一行——课程那类当初就是这么「选不中」的。
  const createAgentCategoryOptions = useMemo(
    () => creatableCategoryOptions(agentCategoryGroups.map(group => group.category)),
    [agentCategoryGroups]
  )

  // 归属键是 `sessions.agent_id`（名册 name）。指挥（空串）与"名册里没有这一行"
  // 的孤儿行都不进桶——抽屉只认名册真有的 Agent。
  // 孤儿行（归属非空、名册查不到：名册删过行或旧库被拷进来）落「未归属」，
  // **不许折进 `default`**——那一格是指挥的桶，折进去等于把别人的对话记在
  // 指挥头上，指挥的计数与清单都会多出一票。
  const agentNames = useMemo(() => agentNameSet(secretaryAgents), [secretaryAgents])

  const sessionsByAgentProfile = useMemo(
    () => bucketSessionsByAgent(sessions, agentNames).byAgent,
    [agentNames, sessions]
  )

  const openCreateAgent = useCallback(() => {
    setCreateAgentName('')
    setCreateAgentEnglish('')
    setCreateAgentCustomId('')
    setCreateAgentEnglishTouched(false)
    setCreateAgentError(null)
    setCreateAgentBusy(false)
    setCreateAgentCategory(DEFAULT_AGENT_CATEGORY)
    setCreateAgentPaths([])
    setCreateAgentIcon('')
    setCreateAgentColor('')
    setCreateAgentOpen(true)
  }, [])

  // Reuses the existing remote-aware folder picker (and its dialog) — no second
  // folder UI. Cancelling the picker leaves the list exactly as it was, which
  // also means cancelling never submits anything.
  // 中文名一改就把英文名重翻一遍，但**只在这个框还没被用户动过的时候**。
  //
  // 三条边界，都是踩过的：
  // 1. 用户手改过英文名 ⇒ 完全不管（`touched`），否则边打边被改回去；
  // 2. 350ms 防抖：中文名是逐字敲的，不能一个字一次请求；
  // 3. 翻译不通 ⇒ 留空，绝不塞回中文名。中文名进英文名框，门牌就废了。
  useEffect(() => {
    if (!createAgentOpen || createAgentEnglishTouched) {
      return
    }

    const trimmed = createAgentName.trim()

    if (!trimmed) {
      setCreateAgentEnglish('')

      return
    }

    let cancelled = false

    const timer = setTimeout(() => {
      void suggestAgentName(trimmed)
        .then(result => {
          if (!cancelled) {
            setCreateAgentEnglish(result.englishName)
          }
        })
        .catch(() => {
          // 翻不出来不是错误：这个框交给用户填。
        })
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [createAgentEnglishTouched, createAgentName, createAgentOpen])

  // WP-AGENT-CREATE-UPGRADE：追加进清单（去重），不再覆盖单值。
  const pickCreateAgentFolder = useCallback(async () => {
    const dir = await pickProjectFolder()

    if (dir && !createAgentPaths.includes(dir)) {
      setCreateAgentPaths([...createAgentPaths, dir])
    }
  }, [createAgentPaths])

  // 那个刷新按钮：用户嫌翻得不对就点一次，重新走一遍翻译引擎（用户 2026-11-22）。
  const retranslateCreateAgentEnglish = useCallback(async () => {
    const trimmed = createAgentName.trim()

    if (!trimmed || createAgentTranslating) {
      return
    }

    setCreateAgentTranslating(true)

    try {
      const result = await suggestAgentName(trimmed, { refresh: true })

      // 重新翻译就是要覆盖：用户点这个按钮的意图是「换一个」。
      setCreateAgentEnglish(result.englishName)
      setCreateAgentEnglishTouched(true)
    } catch {
      // 翻不出来不是错误：框里原来的值留着，让用户自己改。
    } finally {
      setCreateAgentTranslating(false)
    }
  }, [createAgentName, createAgentTranslating])

  const submitCreateAgent = useCallback(async () => {
    const trimmed = createAgentName.trim()
    const english = createAgentEnglish.trim()
    const customId = createAgentCustomId.trim()

    if (!trimmed || !isValidCustomAgentId(customId) || createAgentBusy) {
      return
    }

    const needsPath = categoryNeedsProjectPath(createAgentCategory)
    const paths = createAgentPaths.map(path => path.trim()).filter(Boolean)

    if (needsPath && paths.length === 0) {
      return
    }

    const body = buildCreateAgentBody(
      trimmed,
      english,
      createAgentCategory,
      paths,
      {
        color: createAgentColor,
        icon: createAgentIcon
      },
      customId
    )

    setCreateAgentBusy(true)
    setCreateAgentError(null)

    try {
      const created = await createAgent(body)
      await refreshConsoleAgents()
      setCreateAgentOpen(false)
      setCreateAgentName('')
      setCreateAgentEnglish('')
      setCreateAgentCustomId('')
      setCreateAgentPaths([])
      setCreateAgentIcon('')
      setCreateAgentColor('')
      navigate(agentRoute(created.id || body.id || ''))
    } catch (cause) {
      setCreateAgentError(createAgentErrorMessage(cause))
    } finally {
      setCreateAgentBusy(false)
    }
  }, [
    createAgentBusy,
    createAgentCategory,
    createAgentColor,
    createAgentCustomId,
    createAgentEnglish,
    createAgentIcon,
    createAgentName,
    createAgentPaths,
    navigate
  ])

  const expanded = contentVisible

  const filteredAgents = useMemo(() => {
    const list = selectedTag
      ? secretaryAgents.filter(agent =>
          (agentTagsMap[agent.id] ?? []).some(tag => tag.toLowerCase() === selectedTag.toLowerCase())
        )
      : secretaryAgents

    return sortAgentsWithPins(list, pinnedAgentIds)
  }, [agentTagsMap, pinnedAgentIds, secretaryAgents, selectedTag])

  const customGroupSections = useMemo<StripGroupItem[]>(() => {
    if (customGroups.length === 0) {
      return []
    }

    const validIds = new Set(customGroups.map(group => group.id))
    const buckets = new Map<string, Agent[]>()
    const ungrouped: Agent[] = []

    for (const agent of filteredAgents) {
      const assigned = groupAssignments[agent.id]

      if (assigned && validIds.has(assigned)) {
        const list = buckets.get(assigned) ?? []
        list.push(agent)
        buckets.set(assigned, list)
      } else {
        ungrouped.push(agent)
      }
    }

    const sections: StripGroupItem[] = customGroups.map(group => ({
      agents: buckets.get(group.id) ?? [],
      category: group.id,
      icon: group.icon,
      label: group.name
    }))

    if (ungrouped.length > 0) {
      sections.push({
        agents: ungrouped,
        category: '__ungrouped__',
        icon: 'inbox',
        label: '未分组'
      })
    }

    return sections
  }, [customGroups, filteredAgents, groupAssignments])

  // 收起条：有自定义分组时显示对应分组图标；无分组时退回扁平 Agent 图标列表。
  const stripGroups = useMemo<StripGroupItem[]>(() => customGroupSections, [customGroupSections])

  const sharedItems = useMemo(
    () => navItems.filter(item => item.id === 'knowledge' || item.id === 'messaging' || item.id === 'diary'),
    [navItems]
  )

  const capabilitiesHref = navItems.find(item => item.id === 'skills')?.route ?? SKILLS_ROUTE

  // 中段三段切换：首席 / 名手 / 客席（加上插件通过 slot 注册的其他条目）。
  const middleItems = useMemo(() => sidebarMiddleItems(slotRegistry, t), [slotRegistry, t])

  const middleTabs = useMemo<SidebarSegmentItem<MiddleView>[]>(() => {
    const base: SidebarSegmentItem<MiddleView>[] = [
      { icon: 'organization', id: 'agents', label: c.tabAgents || '首席' },
      { icon: 'tools', id: 'virtuosos', label: '名手' },
      { icon: 'plug', id: 'guests', label: '客席' }
    ]

    const extras = middleItems
      .filter(item => item.id !== 'agents' && item.id !== 'outsourced' && item.id !== 'virtuosos' && item.id !== 'guests')
      .map(item => ({ icon: item.icon, id: item.id, label: item.label }))

    return [...base, ...extras]
  }, [c.tabAgents, middleItems])

  // 中段那一格的内容：出厂三格走宿主面板；插件带来的那一格按其声明的 view 渲染。
  const middleSlot = middleItems.find(item => item.id === middleView)
  const MiddlePanel = middleSlot?.view ? viewRenderer(middleSlot.view) : undefined

  const middleIsHostPanel =
    middleView === 'agents' ||
    middleView === 'virtuosos' ||
    middleView === 'guests' ||
    middleView === 'outsourced'

  // 展开态底部这两枚是「本 Agent 的」入口，**和上面那排同一种形状**（一格图标＋文字）——
  // 差别在**作用域**（这一族＝当前这一摊，那一排＝全局的页）⇒ 清单来自 slot 声明表。
  //
  // 这里曾经还有第三枚「外包」（send）——11-01 把外包做进中段那枚分段控件之后
  // 它就只剩一个重复的入口，用户点名去掉（「这下面这个外包图标可以去掉了」）。
  const bottomNavItems = useMemo(() => sidebarBottomNavItems(slotRegistry), [slotRegistry])

  const agentActions = useMemo(
    () =>
      bottomNavItems.map(item => ({
        icon: item.icon,
        id: item.id,
        label: resolveSlotLabel(t, item.labelKey) ?? item.label ?? item.id,
        onClick: () => navigate(item.id === 'capabilities' ? capabilitiesHref : (item.route ?? ARTIFACTS_ROUTE))
      })),
    [bottomNavItems, capabilitiesHref, navigate, t]
  )

  const sharedActive = (id: string) =>
    (id === 'knowledge' && currentView === 'knowledge') ||
    (id === 'messaging' && currentView === 'messaging') ||
    (id === 'diary' && currentView === 'diary')

  return (
    <Sidebar
      className={cn(
        'relative h-full min-w-0 overflow-hidden border-t-0 border-b-0 text-foreground transition-none',
        panesFlipped ? 'border-l border-r-0' : 'border-r border-l-0',
        expanded
          ? 'border-(--sidebar-edge-border) bg-(--ui-sidebar-surface-background)'
          : 'border-transparent bg-transparent'
      )}
      collapsible="none"
    >
      {expanded ? (
        <SidebarContent className="min-h-0 gap-0 bg-transparent px-2.5">
          {/* 顶上这几行是导航，不参与滚动（用户 11-03：侧栏应该只有中间 Agent 那一段能上下滑）。 */}
          <div className="shrink-0">
            {/* 「新建 Agent」**不是导航行里的一格**——它是一个独立的行动按钮
                （裁定 239 的 `action` 家族）：**用不同的组件区分开来**（DSH 那个
                「New Session」：透明底＋内描边的一枚整行按钮，与那些图标行一眼分得开）。 */}
            <Button
              aria-label={c.newAgent}
              className="mb-1 w-full justify-start gap-2 px-2.5"
              onClick={openCreateAgent}
              type="button"
              variant="outline"
            >
              <Codicon className={NAV_ICON} name="add" />
              <span className="min-w-0 flex-1 truncate text-left">{c.newAgentLabel}</span>
            </Button>

            <SidebarMenu className="gap-px pt-2">
              {l2Id && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    className={NAV_BUTTON}
                    onClick={() => navigate(HOME_ROUTE)}
                    tooltip={c.backToSecretary}
                    type="button"
                  >
                    <Codicon className={NAV_ICON} name="arrow-left" />
                    <span className="min-w-0 flex-1 truncate">{c.backToSecretary}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}

              {sharedItems.map(item => (
                <SidebarMenuItem key={item.id}>
                  <SidebarMenuButton
                    className={cn(NAV_BUTTON, sharedActive(item.id) && NAV_BUTTON_ACTIVE)}
                    onClick={() => onNavigate(item)}
                    tooltip={resolveSlotLabel(t, item.labelKey) ?? s.nav[item.id] ?? item.label}
                    type="button"
                  >
                    <Codicon className={NAV_ICON} name={item.icon} />
                    <span className="min-w-0 flex-1 truncate">
                      {resolveSlotLabel(t, item.labelKey) ?? s.nav[item.id] ?? item.label}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>

            <div aria-hidden="true" className="my-2 h-px bg-(--ui-stroke-tertiary)" />

            {/* 中段：名单 ↔ 外包 来回切（用户 11-01）。只有打开了某个首席才有外包这一页。 */}
            {l2Id && (
              <div className="pb-1.5">
                <SidebarSegment items={middleTabs} onChange={setMiddleView} value={middleView} />
              </div>
            )}
          </div>

          {/* 只有中段（首席／名手／客席）滚：导航那几行钉在顶上不动（用户 11-03）。 */}
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {!middleIsHostPanel ? (
              MiddlePanel ? (
                <MiddlePanel />
              ) : null
            ) : middleView === 'virtuosos' && l2Id ? (
              <VirtuososPanel agentId={l2Id} />
            ) : (middleView === 'guests' || middleView === 'outsourced') && l2Id ? (
              <GuestsPanel agentId={l2Id} />
            ) : (
              <div className="flex min-h-full flex-col">
                {secretaryAgents.length > 0 ? (
                  <div className="mb-1 flex flex-col gap-1 px-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[0.6875rem] text-(--ui-text-quaternary)">
                        {customGroups.length > 0 ? '分组' : '全部'}
                      </span>
                      <button
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.6875rem] text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground"
                        onClick={() => setGroupManagerOpen(true)}
                        title="管理自定义分组"
                        type="button"
                      >
                        <Codicon name="folder-library" size="0.75rem" />
                        <span>分组</span>
                      </button>
                    </div>
                    {allAgentTags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        <button
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[0.65rem] transition-colors',
                            selectedTag === null
                              ? 'border-(--ui-accent) bg-(--ui-bg-secondary) text-foreground'
                              : 'border-(--ui-stroke-tertiary) text-(--ui-text-tertiary) hover:text-foreground'
                          )}
                          onClick={() => setSelectedTag(null)}
                          type="button"
                        >
                          全部
                        </button>
                        {allAgentTags.map(tag => (
                          <button
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[0.65rem] transition-colors',
                              selectedTag === tag
                                ? 'border-(--ui-accent) bg-(--ui-bg-secondary) text-foreground'
                                : 'border-(--ui-stroke-tertiary) text-(--ui-text-tertiary) hover:text-foreground'
                            )}
                            key={tag}
                            onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                            type="button"
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {secretaryAgentsError ? (
                  <div className="mb-1 flex shrink-0 items-start gap-2 px-2 pb-1 text-[0.75rem] leading-snug text-(--ui-text-secondary)">
                    <span className="min-w-0 flex-1" title={secretaryAgentsError}>
                      {c.agentsLoadFailed}
                    </span>
                    <Button onClick={() => void refreshConsoleAgents()} size="sm" type="button" variant="ghost">
                      {t.common.retry}
                    </Button>
                  </div>
                ) : secretaryAgents.length === 0 ? (
                  secretaryAgentsLoading ? (
                    <div className="shrink-0 px-2 pb-1 text-[0.75rem] leading-snug text-(--ui-text-tertiary)">
                      {c.agentsLoading}
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center px-2 py-6">
                      <BrandMark className="size-12 bg-transparent opacity-30" />
                    </div>
                  )
                ) : customGroups.length === 0 ? (
                  <SidebarMenu className="shrink-0 gap-px">
                    {filteredAgents.map(agent => (
                      <AgentRowItem
                        activeAgentId={l2Id}
                        activeSessionId={activeSidebarSessionId}
                        agent={agent}
                        agentSessions={[]}
                        hideSessions
                        key={agent.id}
                        onArchiveSession={onArchiveSession}
                        onDeleteSession={onDeleteSession}
                        onNavigateAgent={id => navigate(agentRoute(id))}
                        onResumeSession={onResumeSession}
                        onTogglePin={session => pinSession(sessionPinId(session))}
                        openAgentId={openFlatAgentId}
                        setOpenAgentId={setOpenFlatAgentId}
                        workingSessionIdSet={workingSessionIdSet}
                      />
                    ))}
                  </SidebarMenu>
                ) : (
                  <SidebarMenu className="shrink-0 gap-px">
                    {customGroupSections.map(group => (
                      <AgentCategoryGroup
                        activeAgentId={l2Id}
                        activeSessionId={activeSidebarSessionId}
                        agents={group.agents}
                        category={group.category}
                        hideSessions
                        icon={<Codicon name={group.icon || 'folder'} size="0.875rem" />}
                        key={group.category}
                        label={group.label ?? group.category}
                        onArchiveSession={onArchiveSession}
                        onDeleteSession={onDeleteSession}
                        onNavigateAgent={id => navigate(agentRoute(id))}
                        onResumeSession={onResumeSession}
                        onTogglePin={session => pinSession(sessionPinId(session))}
                        sessionsByProfile={sessionsByAgentProfile}
                        workingSessionIdSet={workingSessionIdSet}
                      />
                    ))}
                  </SidebarMenu>
                )}
              </div>
            )}
          </div>

          {/*
            底栏＝**一个容器**（用户 12-03：底栏要统一）。此前这里是两块 div：本 Agent 那两个
            入口一块、状态那几枚一块，各画一条 `border-t`、各用一套内边距（px-1 vs px-1.5），
            于是侧栏底下出现两条线、两段高度。现在只有这一块：**一条线、一套内边距**，
            内容两段（有哪个画哪个）都在它里面。
          */}
          {agentActions.length > 0 || footerItems.length > 0 ? (
            <div className="shrink-0 border-t border-(--ui-stroke-tertiary) px-1.5 py-1">
              {agentActions.length > 0 ? (
              <SidebarMenu className="gap-px">
                {agentActions.map(action => (
                  <SidebarMenuItem key={action.id}>
                    <SidebarMenuButton
                      className={NAV_BUTTON}
                      onClick={action.onClick}
                      tooltip={action.label}
                      type="button"
                    >
                      <Codicon className={NAV_ICON} name={action.icon} />
                      <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
              ) : null}
              <StatusbarControls dock inline items={footerItems} />
            </div>
          ) : null}
        </SidebarContent>
      ) : (
        <SidebarStrip
          activeAgentId={l2Id}
          agentActions={agentActions}
          flatAgents={filteredAgents}
          footerItems={footerItems}
          groups={stripGroups}
          middleView={middleView}
          onBackToSecretary={l2Id ? () => navigate(HOME_ROUTE) : undefined}
          onChangeMiddleView={setMiddleView}
          onCreateAgent={openCreateAgent}
          onNavigate={onNavigate}
          onNavigateAgent={id => navigate(agentRoute(id))}
          sharedItems={sharedItems}
        />
      )}

      <GroupManagerDialog onOpenChange={setGroupManagerOpen} open={groupManagerOpen} />
      <ProjectDialog />
      <AgentFormDialog
        advancedLabels={{
          customIdHelp: c.newAgentCustomIdHelp,
          customIdLabel: c.newAgentCustomIdLabel,
          customIdPlaceholder: c.newAgentCustomIdPlaceholder,
          toggle: c.newAgentAdvancedLabel
        }}
        appearanceLabels={{
          clear: c.newAgentAppearanceClear,
          customColor: c.newAgentCustomColorLabel,
          hint: c.newAgentAppearanceHint,
          iconEmpty: c.newAgentIconEmpty,
          iconSearchPlaceholder: c.newAgentIconSearchPlaceholder,
          label: c.newAgentAppearanceLabel,
          moreIcons: c.newAgentMoreIconsLabel
        }}
        busy={createAgentBusy}
        busyLabel={c.newAgentLabel}
        cancelLabel={t.common.cancel}
        canSubmit={
          !isCreateAgentSubmitDisabled(
            createAgentName,
            createAgentEnglish,
            createAgentCategory,
            createAgentPaths,
            createAgentCustomId
          )
        }
        color={createAgentColor}
        customId={createAgentCustomId}
        description={c.newAgentDesc}
        deviceAdder={
          <DeviceFolderAdder
            disabled={createAgentBusy}
            onAdd={folderPath => {
              setCreateAgentPaths(prev => (prev.includes(folderPath) ? prev : [...prev, folderPath]))
            }}
          />
        }
        displayName={createAgentName}
        englishHelp={c.newAgentEnglishHelp}
        englishLabel={c.newAgentEnglishLabel}
        englishName={createAgentEnglish}
        error={createAgentError}
        extra={
          <div className="grid gap-1.5">
            <label className="text-xs font-medium" htmlFor="new-agent-category">
              {c.newAgentCategoryLabel}
            </label>
            <Select onValueChange={value => setCreateAgentCategory(value as AgentCategory)} value={createAgentCategory}>
              <SelectTrigger aria-label={c.newAgentCategoryLabel} id="new-agent-category">
                <SelectValue placeholder={c.newAgentCategoryLabel} />
              </SelectTrigger>
              <SelectContent>
                {createAgentCategoryOptions.map(cat => (
                  <SelectItem key={cat} value={cat}>
                    {c.agentCategories[cat] ?? cat}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[0.6875rem] text-(--ui-text-tertiary)">
              {c.newAgentCategoryHelp?.[createAgentCategory] ?? ''}
            </p>
          </div>
        }
        folderLabels={{
          add: c.newAgentFolderAdd,
          empty: c.newAgentFolderPlaceholder,
          hint: c.newAgentFolderPrimaryHint,
          label: c.newAgentFoldersLabel,
          primary: c.agentEditPathPrimary,
          remove: c.agentEditPathRemove
        }}
        i18nToggleLabel={c.newAgentI18nToggleLabel}
        icon={createAgentIcon}
        idPrefix="new-agent"
        nameLabel={t.agents.nameLabel}
        onAddFolder={() => {
          void pickCreateAgentFolder()
        }}
        onCancel={() => setCreateAgentOpen(false)}
        onChangeColor={setCreateAgentColor}
        onChangeCustomId={setCreateAgentCustomId}
        onChangeIcon={setCreateAgentIcon}
        onClearAppearance={() => {
          setCreateAgentIcon('')
          setCreateAgentColor('')
        }}
        onDisplayNameChange={setCreateAgentName}
        onEnglishNameChange={value => {
          setCreateAgentEnglishTouched(true)
          setCreateAgentEnglish(value)
        }}
        onOpenChange={setCreateAgentOpen}
        onRemoveFolder={path => setCreateAgentPaths(createAgentPaths.filter(item => item !== path))}
        onRetranslate={() => {
          void retranslateCreateAgentEnglish()
        }}
        onSubmit={() => {
          void submitCreateAgent()
        }}
        open={createAgentOpen}
        paths={createAgentPaths}
        retranslateLabel={c.retranslateLabel}
        showCustomId
        showFolders
        submitLabel={c.newAgentLabel}
        title={c.newAgentLabel}
        translating={createAgentTranslating}
      />
    </Sidebar>
  )
}
