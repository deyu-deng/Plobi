import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'
import type * as React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { putAgentToolPrefs } from '@/app/console/api'
import { $consoleAgents, $consoleL1Agent } from '@/app/console/store/agents'
import { ArchiveSkillConfirmDialog } from '@/app/learning/archive-skill-confirm-dialog'
import type { RosterAgent } from '@/app/settings/agent-model-overrides'
import { CodeEditor } from '@/components/chat/code-editor'
import { PageLoader } from '@/components/page-loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CountSkeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { isDesktopToolsetVisible } from '@/lib/desktop-toolsets'
import { compactNumber } from '@/lib/format'
import { queryClient, writeCache } from '@/lib/query-client'
import { normalize } from '@/lib/text'
import {
  editLearningNode,
  getGlobalMcpServers,
  getLearningNode,
  getSkillsForAgent,
  getSkills as getSkillsGlobal,
  getToolsetsForAgent,
  getToolsets as getToolsetsGlobal,
  getUsageAnalytics,
  type PlobiGateway,
  toggleSkillForAgent,
  toggleSkill as toggleSkillGlobal,
  toggleToolsetForAgent,
  toggleToolset as toggleToolsetGlobal
} from '@/plobi'
import { $gateway } from '@/store/gateway'
import { notify, notifyError } from '@/store/notifications'
import { $scopeAgent, normalizeProfileKey } from '@/store/scope'
import type { SkillInfo, ToolsetInfo } from '@/types/plobi'

import { useOnProfileSwitch } from '../hooks/use-on-profile-switch'
import { useRefreshHotkey } from '../hooks/use-refresh-hotkey'
import { useRouteEnumParam } from '../hooks/use-route-enum-param'
import {
  CapRow,
  DetailColumn,
  DetailPane,
  ListColumn,
  ListStrip,
  ListStripButton,
  ListStripMenu,
  type ListStripMenuToggle,
  MasterDetail,
  ToolChip
} from '../master-detail'
import { PanelEmpty, PanelPill } from '../overlays/panel'
import { PageSearchShell } from '../page-search-shell'
import { ComputerUsePanel } from '../settings/computer-use-panel'
import { asText, includesQuery, prettyName, toolNames, toolsetDisplayLabel } from '../settings/helpers'
import { ToolsetConfigPanel } from '../settings/toolset-config-panel'
import type { SetStatusbarItemGroup } from '../shell/statusbar-controls'

import { SkillsHub } from './hub'
import { McpTab } from './mcp-tab'
import { $skillsSortDesc, $toolsetsSortDesc } from './store'
import { VirtuososTab } from './virtuosos-tab'

export const SKILLS_MODES = ['skills', 'toolsets', 'mcp', 'hub', 'virtuosos'] as const
export type SkillsMode = (typeof SKILLS_MODES)[number]
/** 顶部那排 Tab 行末的两个数。嵌进设置时由宿主导航画，所以这一屏要把它们报上去。 */
export interface SkillsCounts {
  skills: number | null
  toolsets: number | null
}

// Skills + toolsets live in the RQ cache so switching tabs/pages paints the
// cached lists instantly (no reload flash) and mount only fires a deduped
// background refetch. A profile swap globally invalidates (see store/scope),
// so these plain keys refetch against the new backend automatically.
const SKILLS_QUERY_KEY = ['skills-list'] as const
const TOOLSETS_QUERY_KEY = ['toolsets-list'] as const

// Optimistic write-through: toggles/bulk/archive repaint instantly; the next
// background refetch reconciles with the backend.
const setSkills = writeCache<SkillInfo[]>(SKILLS_QUERY_KEY)
const setToolsets = writeCache<ToolsetInfo[]>(TOOLSETS_QUERY_KEY)

// Per-tool call counts come from a 365-day message scan — heavy, and purely
// cosmetic (Toolsets usage badges). Cache the result module-wide with a TTL so
// bouncing between tabs/pages doesn't re-run the scan every time. Keyed by
// profile: analytics are profile-scoped, so a switch must not show the previous
// profile's counts. `useRefreshHotkey` still forces a fresh pull.
const TOOL_CALLS_TTL_MS = 10 * 60 * 1000
const toolCallsCache = new Map<string, { at: number; value: Record<string, number> }>()

async function loadToolCalls(force = false): Promise<Record<string, number>> {
  const key = normalizeProfileKey($scopeAgent.get())
  const cached = toolCallsCache.get(key)

  if (!force && cached && Date.now() - cached.at < TOOL_CALLS_TTL_MS) {
    return cached.value
  }

  const analytics = await getUsageAnalytics(365)

  const value = Object.fromEntries((analytics.tools ?? []).map(e => [e.tool, e.count]))

  // Only cache if the active profile hasn't changed during the request — else a
  // switch mid-flight would file this result under the wrong profile's key.
  if (normalizeProfileKey($scopeAgent.get()) === key) {
    toolCallsCache.set(key, { at: Date.now(), value })
  }

  return value
}

const usageOf = (skill: SkillInfo): number => (typeof skill.usage === 'number' ? skill.usage : 0)

const categoryFor = (skill: SkillInfo): string => asText(skill.category) || 'general'

// Row subtitle: category, with non-default origins badged.
function skillSubtitle(skill: SkillInfo): React.ReactNode {
  const category = prettyName(categoryFor(skill))
  const provenance = skill.provenance

  return (
    <>
      <span className="truncate">{category}</span>
      {provenance === 'agent' && (
        <Badge className="shrink-0 normal-case" variant="default">
          learned
        </Badge>
      )}
      {provenance === 'hub' && (
        <Badge className="shrink-0 normal-case" variant="muted">
          hub
        </Badge>
      )}
    </>
  )
}

function filteredSkills(skills: SkillInfo[], query: string, desc: boolean): SkillInfo[] {
  const q = normalize(query)
  const sign = desc ? 1 : -1

  return skills
    .filter(
      skill =>
        !q || includesQuery(skill.name, q) || includesQuery(skill.description, q) || includesQuery(skill.category, q)
    )
    .sort((a, b) => sign * (usageOf(b) - usageOf(a)) || asText(a.name).localeCompare(asText(b.name)))
}

const toolsetCalls = (toolset: ToolsetInfo, toolCalls: Record<string, number>): number =>
  toolNames(toolset).reduce((sum, name) => sum + (toolCalls[name] ?? 0), 0)

function filteredToolsets(
  toolsets: ToolsetInfo[],
  query: string,
  toolCalls: Record<string, number>,
  desc: boolean
): ToolsetInfo[] {
  const q = normalize(query)
  const sign = desc ? 1 : -1

  return toolsets
    .filter(toolset => {
      if (!isDesktopToolsetVisible(toolset.name)) {
        return false
      }

      if (!q) {
        return true
      }

      return (
        includesQuery(toolset.name, q) ||
        includesQuery(toolsetDisplayLabel(toolset), q) ||
        includesQuery(toolset.description, q) ||
        toolNames(toolset).some(name => includesQuery(name, q))
      )
    })
    .sort(
      (a, b) =>
        sign * (toolsetCalls(b, toolCalls) - toolsetCalls(a, toolCalls)) ||
        toolsetDisplayLabel(a).localeCompare(toolsetDisplayLabel(b))
    )
}

const visibleToolsetCount = (toolsets: ToolsetInfo[]) => toolsets.filter(ts => isDesktopToolsetVisible(ts.name)).length

interface SkillsViewProps extends React.ComponentProps<'section'> {
  setStatusbarItemGroup?: SetStatusbarItemGroup
  /**
   * Embedded mode (rendered inside Settings → Capabilities, URL is
   * `/settings?tab=capabilities`). The Skills page drives its own
   * Skills/Tools/MCP/Hub tabs off the same `tab` URL param as Settings'
   * active view; switching tabs in embedded mode would write `tab=toolsets`
   * into the Settings URL, which Settings' enum rejects and coerces back to
   * `config:model` — landing the user in the Model pane. In embedded mode we
   * keep the mode in local state and never touch the URL.
   */
  embedded?: boolean
  /**
   * 嵌在设置里时，这四张表由**宿主的左导航**选（与 Providers 下面那三枚子项同一形状），
   * 所以这一屏不再自己画顶部那排大 Tab。宿主给 mode 就以宿主为准；不给（例如直接开
   * `/skills`）就还是它自己的那一套。
   */
  mode?: SkillsMode
  onCountsChange?: (counts: SkillsCounts) => void
  onModeChange?: (mode: SkillsMode) => void
}

export function SkillsView({
  embedded = false,
  mode: controlledMode,
  onCountsChange,
  onModeChange,
  setStatusbarItemGroup: _setStatusbarItemGroup,
  ...props
}: SkillsViewProps) {
  const { t } = useI18n()
  const gateway = useStore($gateway) as PlobiGateway | null
  const [routeMode, setRouteMode] = useRouteEnumParam('tab', SKILLS_MODES, 'skills')
  const [localMode, setLocalMode] = useState<SkillsMode>('skills')
  const mode = controlledMode ?? (embedded ? localMode : routeMode)

  const setMode = useCallback(
    (next: SkillsMode) => {
      if (onModeChange) {
        onModeChange(next)
      } else if (embedded) {
        setLocalMode(next)
      } else {
        setRouteMode(next)
      }
    },
    [embedded, onModeChange, setRouteMode]
  )

  // ─── Agent 作用域（2026-10-20 用户裁定 C；10-31 换键） ───────────────────
  // 带 `?agent=<名册 id>` 进来，这一页就是**这个 Agent 自己的**能力页：四张表
  // 照旧摆着，但读的是它名册行的生效值、写的是它自己的三份黑名单；不带就是
  // 全局真源（只在「设置 → Capabilities」里用）。
  //
  // 键是**名册 id**，不是 profile 家名——profile 是裁 42 / ADR-0013 要拆掉的
  // 概念，产品面上不该再出现（用户 10-31：「不要让 profile 的概念回归」）。
  const { search } = useLocation()

  const scopedAgentId = useMemo(() => {
    const value = new URLSearchParams(search).get('agent')?.trim()

    return value ? value : null
  }, [search])

  const consoleAgents = useStore($consoleAgents)
  // 指挥那一行不在左栏名单里（用户 11-05：名册分开标、地位平等），能力页要按 id
  // 把它的名字认出来，所以单独取一份。
  const l1Agent = useStore($consoleL1Agent)

  const scopedAgent = useMemo(() => {
    if (!scopedAgentId) {
      return undefined
    }

    const exact = consoleAgents.find(agent => agent.id === scopedAgentId)

    if (exact) {
      return exact
    }

    if (l1Agent && l1Agent.id.toLowerCase() === scopedAgentId.toLowerCase()) {
      return l1Agent
    }

    const lower = scopedAgentId.toLowerCase()

    return consoleAgents.find(agent => agent.id.toLowerCase() === lower)
  }, [consoleAgents, l1Agent, scopedAgentId])

  // Agent 页要能区分两种「关」：全局关掉的（锁住，开不了）与本 Agent 关掉的（可点开）。
  // 全局那一份只在 Agent 模式才查——全局页本身就是它，不必再查一遍。
  const { data: globalSkillsForScope } = useQuery({
    queryKey: ['capabilities-global-skills'],
    queryFn: getSkillsGlobal,
    enabled: Boolean(scopedAgentId),
    staleTime: 0
  })

  const { data: globalToolsetsForScope } = useQuery({
    queryKey: ['capabilities-global-toolsets'],
    queryFn: getToolsetsGlobal,
    enabled: Boolean(scopedAgentId),
    staleTime: 0
  })

  const globallyOffSkills = useMemo(
    () => new Set((globalSkillsForScope ?? []).filter(row => !row.enabled).map(row => row.name)),
    [globalSkillsForScope]
  )

  const globallyOffToolsets = useMemo(
    () => new Set((globalToolsetsForScope ?? []).filter(row => !row.enabled).map(row => row.name)),
    [globalToolsetsForScope]
  )

  // 名字不变，实现按作用域分叉——下面 500 行调用点一行都不用改。
  const getSkills = useCallback(
    () => (scopedAgentId ? getSkillsForAgent(scopedAgentId) : getSkillsGlobal()),
    [scopedAgentId]
  )

  const getToolsets = useCallback(
    () => (scopedAgentId ? getToolsetsForAgent(scopedAgentId) : getToolsetsGlobal()),
    [scopedAgentId]
  )

  const toggleSkill = useCallback(
    (name: string, enabled: boolean) =>
      scopedAgentId ? toggleSkillForAgent(scopedAgentId, name, enabled) : toggleSkillGlobal(name, enabled),
    [scopedAgentId]
  )

  const toggleToolset = useCallback(
    (name: string, enabled: boolean) =>
      scopedAgentId ? toggleToolsetForAgent(scopedAgentId, name, enabled) : toggleToolsetGlobal(name, enabled),
    [scopedAgentId]
  )

  const [query, setQuery] = useState('')

  const {
    data: skills,
    isError: skillsFailed,
    error: skillsError
  } = useQuery({
    queryKey: SKILLS_QUERY_KEY,
    queryFn: getSkills,
    staleTime: 0
  })

  const { data: toolsets, isError: toolsetsFailed } = useQuery({
    queryKey: TOOLSETS_QUERY_KEY,
    queryFn: getToolsets,
    staleTime: 0
  })

  // 缓存键仍是全局那一把（模块级的 setSkills/setToolsets 绑在它上面，换键会把
  // 乐观写入写到另一格去）。所以作用域一换就显式重取一次：全局页与某个 Agent 的
  // 页不会同时存在，这一取就是对的读数。
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: SKILLS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: TOOLSETS_QUERY_KEY })
  }, [scopedAgentId])

  // tool name -> call count over the analytics window. null = still loading
  // (badges show skeletons); {} = loaded empty / unavailable backend.
  const [toolCalls, setToolCalls] = useState<Record<string, number> | null>(null)
  // Bumped on profile switch so a slow analytics load from profile A can't set
  // toolCalls after the user moved to B.
  const toolCallsEpoch = useRef(0)
  const skillsSortDesc = useStore($skillsSortDesc)
  const toolsetsSortDesc = useStore($toolsetsSortDesc)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null)
  const [selectedToolset, setSelectedToolset] = useState<string | null>(null)

  const refreshCapabilities = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SKILLS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: TOOLSETS_QUERY_KEY })
    ])

    // An explicit refresh is the one time we bypass the analytics TTL — but
    // only if the badges are already on screen; otherwise let the lazy load
    // pick it up when Toolsets is first shown. Guard the async set against a
    // profile switch landing before it resolves.
    if (toolCallsCache.size > 0) {
      const epoch = toolCallsEpoch.current

      loadToolCalls(true)
        .then(value => toolCallsEpoch.current === epoch && setToolCalls(value))
        .catch(() => toolCallsEpoch.current === epoch && setToolCalls({}))
    }
  }, [])

  const refreshToolsets = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: TOOLSETS_QUERY_KEY })
  }, [])

  useRefreshHotkey(refreshCapabilities)

  // Per-tool call counts feed ONLY the Toolsets tab's usage badges/sort, and
  // the query behind them is a 365-day message scan — heavy. Fetch it lazily
  // the first time Toolsets is shown, never on Skills or MCP, so it can't
  // starve the MCP tab's config load. Absent → toolsets sort A–Z until it lands.
  useEffect(() => {
    if (mode !== 'toolsets' || toolCalls !== null) {
      return
    }

    let cancelled = false
    // Guard the setter by epoch too: when toolCalls is already null at switch
    // time, setToolCalls(null) is a no-op so this effect never re-runs to flip
    // `cancelled` — the epoch check catches that gap.
    const epoch = toolCallsEpoch.current
    const live = () => !cancelled && toolCallsEpoch.current === epoch

    loadToolCalls()
      .then(value => live() && setToolCalls(value))
      .catch(() => live() && setToolCalls({}))

    return () => void (cancelled = true)
  }, [mode, toolCalls])

  // On a profile switch the analytics cache is profile-keyed, but our local
  // toolCalls state isn't — leaving it non-null would keep the lazy effect from
  // ever re-running, so badges/sort would show the previous profile's counts.
  // Reset to null so the next Toolsets view reloads for the active profile.
  useOnProfileSwitch(() => {
    toolCallsEpoch.current += 1
    setToolCalls(null)
  })

  const visibleSkills = useMemo(
    () => (skills ? filteredSkills(skills, query, skillsSortDesc) : []),
    [query, skills, skillsSortDesc]
  )

  const visibleToolsets = useMemo(
    () => (toolsets ? filteredToolsets(toolsets, query, toolCalls ?? {}, toolsetsSortDesc) : []),
    [query, toolCalls, toolsets, toolsetsSortDesc]
  )

  // Bulk actions ("All" master switch, "Disable unused") and the master-switch
  // state target the WHOLE tab, never the search-filtered view — a tab-wide
  // control that silently scoped to the current query would be a lie.
  const bulkSkills = skills ?? []
  const bulkToolsets = useMemo(() => (toolsets ?? []).filter(ts => isDesktopToolsetVisible(ts.name)), [toolsets])

  // Rotating placeholder nudges from the user's own data — teach that search
  // understands categories and tool names, not just titles.
  const searchHints = useMemo(() => {
    if (mode === 'skills' && skills?.length) {
      const counts = new Map<string, number>()

      for (const skill of skills) {
        const key = categoryFor(skill)
        counts.set(key, (counts.get(key) || 0) + 1)
      }

      return [...counts.entries()]
        .sort(([, a], [, b]) => b - a)
        .slice(0, 5)
        .map(([category]) => t.common.tryHint(category.toLowerCase()))
    }

    if (mode === 'toolsets' && toolsets?.length) {
      return toolsets
        .filter(ts => isDesktopToolsetVisible(ts.name) && toolNames(ts).length > 0)
        .slice(0, 5)
        .map(ts => t.common.tryHint(toolNames(ts)[0]))
    }

    return undefined
  }, [mode, skills, toolsets, t])

  // Keep a valid selection: fall back to the first visible row when the
  // current selection is filtered out (or nothing is selected yet).
  const activeSkill = useMemo(
    () => visibleSkills.find(s => s.name === selectedSkill) ?? visibleSkills[0] ?? null,
    [selectedSkill, visibleSkills]
  )

  const activeToolset = useMemo(
    () => visibleToolsets.find(ts => ts.name === selectedToolset) ?? visibleToolsets[0] ?? null,
    [selectedToolset, visibleToolsets]
  )

  // Single toggles are optimistic and silent on success (the row repaints
  // immediately — a toast per flip would spam rapid customization). Errors
  // revert and notify.
  async function handleToggleSkill(skill: SkillInfo, enabled: boolean) {
    setSkills(current => current?.map(row => (row.name === skill.name ? { ...row, enabled } : row)) ?? current)

    try {
      await toggleSkill(skill.name, enabled)
    } catch (err) {
      setSkills(
        current => current?.map(row => (row.name === skill.name ? { ...row, enabled: !enabled } : row)) ?? current
      )
      notifyError(err, t.skills.failedToUpdate(skill.name))
    }
  }

  async function handleToggleToolset(toolset: ToolsetInfo, enabled: boolean) {
    // Only `enabled` is optimistic here. `available` is the backend's own
    // answer to "do these tools really reach the model" — mirroring the
    // switch into it would put the lie back (11-10 实测).
    setToolsets(
      current => current?.map(row => (row.name === toolset.name ? { ...row, enabled } : row)) ?? current
    )

    try {
      await toggleToolset(toolset.name, enabled)
    } catch (err) {
      setToolsets(
        current => current?.map(row => (row.name === toolset.name ? { ...row, enabled: !enabled } : row)) ?? current
      )
      notifyError(err, t.skills.failedToUpdate(toolsetDisplayLabel(toolset)))
    }
  }

  // Sequential on purpose: each toggle is a config read-modify-write on the
  // backend; parallel calls would race the disabled-list save.
  async function bulkApply(skillTargets: SkillInfo[], toolsetTargets: ToolsetInfo[], enabled: boolean) {
    if (bulkBusy || skillTargets.length + toolsetTargets.length === 0) {
      return
    }

    setBulkBusy(true)

    let done = 0

    try {
      for (const row of skillTargets) {
        await toggleSkill(row.name, enabled)
        setSkills(cur => cur?.map(r => (r.name === row.name ? { ...r, enabled } : r)) ?? cur)
        done += 1
      }

      for (const row of toolsetTargets) {
        await toggleToolset(row.name, enabled)
        setToolsets(cur => cur?.map(r => (r.name === row.name ? { ...r, enabled } : r)) ?? cur)
        done += 1
      }

      notify({ kind: 'success', title: t.skills.bulkUpdated(done), message: '' })
    } catch (err) {
      notifyError(err, t.skills.failedToUpdate(mode === 'skills' ? t.skills.tabSkills : t.skills.tabToolsets))
    } finally {
      setBulkBusy(false)
    }
  }

  const bulkToggle = (enabled: boolean) =>
    mode === 'skills'
      ? bulkApply(
          bulkSkills.filter(row => row.enabled !== enabled),
          [],
          enabled
        )
      : bulkApply(
          [],
          bulkToolsets.filter(row => row.enabled !== enabled),
          enabled
        )

  // "Never used" = zero recorded activity. The pruning move for a 100+ skill
  // install: keep the workhorses, shed the noise.
  const disableUnused = () =>
    bulkApply(
      bulkSkills.filter(skill => skill.enabled && usageOf(skill) === 0),
      [],
      false
    )

  // One switch line covering enable-all/disable-all.
  const bulkSwitch = (allEnabled: boolean): ListStripMenuToggle => ({
    checked: allEnabled,
    disabled: bulkBusy,
    label: t.skills.all,
    onToggle: checked => void bulkToggle(checked)
  })

  const allSkillsEnabled = bulkSkills.length > 0 && bulkSkills.every(s => s.enabled)
  const allToolsetsEnabled = bulkToolsets.length > 0 && bulkToolsets.every(ts => ts.enabled)

  const sortButton = (desc: boolean, flip: () => void) => (
    <ListStripButton onClick={flip}>{desc ? t.skills.sortMostUsedDesc : t.skills.sortLeastUsedAsc}</ListStripButton>
  )

  // Full-bleed empty state, matching the MCP tab (spans both columns, not a
  // cramped note in the left rail). Query-aware, and says "tools" not the
  // internal "toolsets".
  const capabilityEmpty = (noun: string) => {
    const q = query.trim()

    return (
      <div className="flex h-full min-h-0 flex-1">
        <PanelEmpty
          description={q ? t.skills.emptyNothingMatches(q) : t.skills.emptyNoneAvailable(noun)}
          icon="search"
          title={t.skills.emptyNoneFound(noun)}
        />
      </div>
    )
  }

  // Learned/local skills are editable + archivable, mirroring the memory
  // graph (same /api/learning/node endpoints — delete archives, restorable
  // via `plobi curator restore`).
  const [skillEditor, setSkillEditor] = useState<null | { content: string; name: string }>(null)
  const [skillDraft, setSkillDraft] = useState('')
  const [skillSaving, setSkillSaving] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<null | string>(null)
  // Bumped on profile switch so an in-flight openSkillEditor fetch from profile
  // A can't reopen the editor with A's content after switching to B.
  const skillEditorEpoch = useRef(0)

  // A profile switch swaps the backend under the open editor/archive dialog —
  // their targets belong to profile A, so a save/archive would hit B. Drop them
  // so nothing edits or archives against the newly active profile.
  useOnProfileSwitch(() => {
    skillEditorEpoch.current += 1
    setSkillEditor(null)
    setSkillDraft('')
    setArchiveTarget(null)
  })

  const openSkillEditor = async (name: string) => {
    const epoch = skillEditorEpoch.current

    try {
      const node = await getLearningNode(name)

      if (skillEditorEpoch.current !== epoch) {
        return
      }

      setSkillEditor({ content: node.content, name })
      setSkillDraft(node.content)
    } catch (err) {
      notifyError(err, name)
    }
  }

  const saveSkillEdit = async () => {
    if (!skillEditor) {
      return
    }

    setSkillSaving(true)

    try {
      await editLearningNode(skillEditor.name, skillDraft)
      notify({
        kind: 'success',
        title: t.skills.skillUpdated,
        message: t.skills.appliesToNewSessions(skillEditor.name)
      })
      setSkillEditor(null)
      void refreshCapabilities()
    } catch (err) {
      notifyError(err, skillEditor.name)
    } finally {
      setSkillSaving(false)
    }
  }

  const skillEditorPane = skillEditor && (
    <DetailPane
      actions={
        <Button disabled={skillSaving} onClick={() => void saveSkillEdit()} size="xs">
          {skillSaving ? t.common.saving : t.common.save}
        </Button>
      }
      id="skill-editor"
      onClose={() => setSkillEditor(null)}
      title={<span className="text-[0.68rem] font-normal text-muted-foreground/60">{skillEditor.name}/SKILL.md</span>}
    >
      <CodeEditor
        filePath="SKILL.md"
        initialValue={skillEditor.content}
        key={skillEditor.name}
        onCancel={() => setSkillEditor(null)}
        onChange={setSkillDraft}
        onSave={() => void saveSkillEdit()}
      />
    </DetailPane>
  )

  // 计数报给宿主（嵌在设置里时，那排 Tab 不画了，数还得让人看见）。两个数是派生值，
  // 只在真的变了才往外报一次，避免每次渲染都推一遍让设置重排。
  const skillsCount = skills?.length ?? null
  const toolsetCount = toolsets ? visibleToolsetCount(toolsets) : null

  useEffect(() => {
    onCountsChange?.({ skills: skillsCount, toolsets: toolsetCount })
  }, [onCountsChange, skillsCount, toolsetCount])

  return (
    <PageSearchShell
      {...props}
      activeTab={mode}
      onSearchChange={setQuery}
      onTabChange={id => setMode(id as (typeof SKILLS_MODES)[number])}
      // 表头只写 Agent 名（用户 11-05）。设置里嵌进去的那一份是全局真源，不出现 Agent 名；
      // 但 12-07 起设置各 tab 统一成「屏名 + 一句说明」，所以那一份写屏名（与左导航同一格
      // 同一个词）加 `pageIntros.capabilities` 那句，别让这一格成了唯一没抬头的屏。
      pageDescription={embedded ? t.settings.pageIntros.capabilities : undefined}
      pageTitle={embedded ? t.settings.nav.capabilities : scopedAgent?.name}
      // MCP manages a handful of entries with the editor right there —
      // searching it is noise. 名手那一格只有四行，搜它也是噪声。
      searchHidden={mode === 'mcp' || mode === 'virtuosos'}
      searchHints={searchHints}
      searchPlaceholder={
        mode === 'skills'
          ? t.skills.searchSkills
          : mode === 'hub'
            ? t.skills.hub.searchPlaceholder
            : t.skills.searchToolsets
      }
      searchValue={query}
      showBack={!embedded}
      // 嵌在设置里时这一排整个不画：四张表改由左导航那四枚子项选（与 Providers
      // 下面那三枚同一形状），顶部只留同款那一栏搜索。
      tabs={
        embedded
          ? undefined
          : [
              { id: 'skills', label: t.skills.tabSkills, meta: skillsCount },
              { id: 'toolsets', label: t.skills.tabToolsets, meta: toolsetCount },
              { id: 'mcp', label: t.skills.tabMcp },
              { id: 'hub', label: t.skills.tabHub },
              { id: 'virtuosos', label: t.skills.tabVirtuosos }
            ]
      }
    >
      {mode === 'hub' ? (
        <SkillsHub query={query} />
      ) : mode === 'mcp' ? (
        scopedAgent ? (
          <AgentMcpTab agent={scopedAgent} />
        ) : (
          <McpTab gateway={gateway} />
        )
      ) : mode === 'virtuosos' ? (
        // 名手是**角色级**的设置（不跟 scope 走），所以这一格自己读后端那一份。
        <VirtuososTab />
      ) : (skillsFailed || toolsetsFailed) && (!skills || !toolsets) ? (
        <PanelEmpty
          action={
            <Button onClick={() => void refreshCapabilities()} size="sm">
              {t.skills.refresh}
            </Button>
          }
          description={skillsError instanceof Error ? skillsError.message : undefined}
          icon="error"
          title={t.skills.skillsLoadFailed}
        />
      ) : !skills || !toolsets ? (
        <PageLoader label={t.skills.loading} />
      ) : mode === 'skills' ? (
        visibleSkills.length === 0 ? (
          capabilityEmpty('skills')
        ) : (
          <MasterDetail pane={skillEditorPane} split="wide">
            <ListColumn
              header={
                <ListStrip
                  left={sortButton(skillsSortDesc, () => $skillsSortDesc.set(!$skillsSortDesc.get()))}
                  right={
                    <ListStripMenu
                      items={[
                        { disabled: bulkBusy, label: t.skills.disableUnused, onSelect: () => void disableUnused() }
                      ]}
                      label={t.skills.tabSkills}
                      toggle={bulkSwitch(allSkillsEnabled)}
                    />
                  }
                />
              }
            >
              {visibleSkills.map(skill => (
                <CapRow
                  active={activeSkill?.name === skill.name}
                  busy={bulkBusy}
                  enabled={skill.enabled}
                  key={skill.name}
                  locked={Boolean(scopedAgentId) && globallyOffSkills.has(skill.name)}
                  meta={usageOf(skill) > 0 ? `×${compactNumber(usageOf(skill))}` : undefined}
                  onSelect={() => setSelectedSkill(skill.name)}
                  onToggle={enabled => void handleToggleSkill(skill, enabled)}
                  subtitle={skillSubtitle(skill)}
                  title={skill.name}
                  toggleLabel={skill.name}
                />
              ))}
            </ListColumn>
            <DetailColumn footer={t.skills.changesApplyNewSessions}>
              {activeSkill && (
                <SkillDetail
                  onArchive={() => setArchiveTarget(activeSkill.name)}
                  onEdit={() => void openSkillEditor(activeSkill.name)}
                  skill={activeSkill}
                />
              )}
            </DetailColumn>
          </MasterDetail>
        )
      ) : visibleToolsets.length === 0 ? (
        capabilityEmpty('tools')
      ) : (
        <MasterDetail split="wide">
          <ListColumn
            header={
              <ListStrip
                left={sortButton(toolsetsSortDesc, () => $toolsetsSortDesc.set(!$toolsetsSortDesc.get()))}
                right={<ListStripMenu label={t.skills.tabToolsets} toggle={bulkSwitch(allToolsetsEnabled)} />}
              />
            }
          >
            {visibleToolsets.map(toolset => {
              const label = toolsetDisplayLabel(toolset)
              const calls = toolCalls ? toolsetCalls(toolset, toolCalls) : null

              return (
                <CapRow
                  active={activeToolset?.name === toolset.name}
                  busy={bulkBusy}
                  enabled={toolset.enabled}
                  key={toolset.name}
                  locked={Boolean(scopedAgentId) && globallyOffToolsets.has(toolset.name)}
                  meta={
                    calls === null ? (
                      <CountSkeleton />
                    ) : calls > 0 ? (
                      `×${compactNumber(calls)}`
                    ) : (
                      `${toolNames(toolset).length} tools`
                    )
                  }
                  onSelect={() => setSelectedToolset(toolset.name)}
                  onToggle={checked => void handleToggleToolset(toolset, checked)}
                  subtitle={asText(toolset.description)}
                  title={label}
                  toggleLabel={t.skills.toggleToolset(label)}
                />
              )
            })}
          </ListColumn>
          <DetailColumn footer={t.skills.changesApplyNewSessions}>
            {activeToolset && (
              <ToolsetDetail onConfiguredChange={refreshToolsets} toolCalls={toolCalls ?? {}} toolset={activeToolset} />
            )}
          </DetailColumn>
        </MasterDetail>
      )}
      {archiveTarget && (
        <ArchiveSkillConfirmDialog
          onApply={() => {
            const name = archiveTarget
            const snapshot = skills

            setSkills(current => current?.filter(skill => skill.name !== name) ?? current)

            if (skillEditor?.name === name) {
              setSkillEditor(null)
            }

            return () => setSkills(snapshot)
          }}
          onClose={() => setArchiveTarget(null)}
          onFailure={(err, name) => notifyError(err, name)}
          open
          skillId={archiveTarget}
          skillName={archiveTarget}
        />
      )}
    </PageSearchShell>
  )
}

// Shared inspector header — mirrors Messaging's PlatformDetail so Skills and
// Tools share one title/description block and tab switches don't jump.
/**
 * 某个 Agent 的 MCP 一栏（2026-10-20 用户裁定 C）。
 *
 * 全局名单是唯一真源（`mcp_servers`），这里只画**这个 Agent 关掉了哪些**：
 * 读全局名单 + 名册行的 `disabledMcpServers`，写走 `PUT /api/agents/:id/tool-prefs`
 * （整份回写，端点是 PUT 语义）。全局关掉的照旧置灰并标出来——这个 Agent 只能再关
 * 自己那份，不能替全局开。
 */
function AgentMcpTab({ agent }: { agent: RosterAgent }) {
  const { t } = useI18n()
  const m = t.settings.mcp
  const { data: servers } = useQuery({ queryKey: ['agent-capabilities', 'mcp-servers'], queryFn: getGlobalMcpServers, staleTime: 0 })
  const [busy, setBusy] = useState<string | null>(null)
  const off = new Set((agent.disabledMcpServers ?? []).map(name => name.toLowerCase()))
  const names = Object.keys(servers ?? {})

  const toggle = async (name: string, enabled: boolean) => {
    const next = new Set(agent.disabledMcpServers ?? [])
    const matched = [...next].find(key => key.toLowerCase() === name.toLowerCase())

    if (enabled) {
      if (matched) {
        next.delete(matched)
      }
    } else {
      next.add(matched ?? name)
    }

    setBusy(name)

    try {
      await putAgentToolPrefs(agent.id, { disabledMcpServers: [...next] })
    } catch (err) {
      notifyError(err, t.rightSidebar.capabilitiesToggleFailed)
    } finally {
      setBusy(null)
    }
  }

  if (names.length === 0) {
    return <PanelEmpty description={m.emptyDesc} icon="info" title={m.emptyTitle} />
  }

  return (
    <div className="px-1.5 py-1">
      {names.map(name => {
        const globalOff = servers?.[name]?.enabled === false
        const checked = !globalOff && !off.has(name.toLowerCase())

        return (
          <div
            className="flex h-8 items-center justify-between gap-2 rounded-md px-2 text-[0.78rem] text-(--ui-text-secondary) hover:bg-(--ui-control-hover-background)"
            key={name}
          >
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <Switch
              checked={checked}
              disabled={busy === name || globalOff}
              onCheckedChange={next => void toggle(name, next)}
            />
          </div>
        )
      })}
    </div>
  )
}

function DetailHeader({
  description,
  pills,
  title
}: {
  description: React.ReactNode
  pills?: React.ReactNode
  title: string
}) {
  return (
    <header>
      <div className="flex min-h-6 flex-wrap items-center gap-2">
        <h3 className="min-w-0 truncate text-[0.9375rem] font-semibold tracking-tight">{title}</h3>
        {pills}
      </div>
      <p className="mt-1 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
        {description}
      </p>
    </header>
  )
}

function SkillDetail({ onArchive, onEdit, skill }: { onArchive: () => void; onEdit: () => void; skill: SkillInfo }) {
  const { t } = useI18n()
  // Only learned/local skills are the user's to rewrite or archive — bundled
  // and hub skills are managed by their sources.
  const editable = skill.provenance === 'agent'

  return (
    <>
      <DetailHeader
        description={asText(skill.description) || t.skills.noDescription}
        pills={
          <>
            <PanelPill>{prettyName(categoryFor(skill))}</PanelPill>
            {skill.provenance && skill.provenance !== 'bundled' && (
              <PanelPill tone={skill.provenance === 'agent' ? 'good' : 'muted'}>
                {t.skills.provenance[skill.provenance]}
              </PanelPill>
            )}
          </>
        }
        title={skill.name}
      />
      {editable && (
        <div className="flex items-center gap-2">
          <Button onClick={onEdit} size="xs" variant="text">
            {t.skills.edit}
          </Button>
          <Button className="text-destructive hover:text-destructive" onClick={onArchive} size="xs" variant="text">
            {t.skills.archive}
          </Button>
        </div>
      )}
    </>
  )
}

function ToolsetDetail({
  toolset,
  toolCalls,
  onConfiguredChange
}: {
  toolset: ToolsetInfo
  toolCalls: Record<string, number>
  onConfiguredChange: () => void
}) {
  const { t } = useI18n()
  const tools = toolNames(toolset)
  const label = toolsetDisplayLabel(toolset)

  return (
    <>
      {/* "Configured" as a resting state is noise — only the warn state earns a pill. */}
      <DetailHeader
        description={asText(toolset.description) || t.skills.noDescription}
        pills={!toolset.configured && <PanelPill tone="warn">{t.skills.needsKeys}</PanelPill>}
        title={label}
      />
      {tools.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {tools.map(name => (
            <ToolChip key={name}>
              {name}
              {(toolCalls[name] ?? 0) > 0 && (
                <span className="ml-1 text-(--ui-text-quaternary)">×{compactNumber(toolCalls[name])}</span>
              )}
            </ToolChip>
          ))}
        </div>
      )}
      {toolset.name === 'computer_use' && <ComputerUsePanel onConfiguredChange={onConfiguredChange} />}
      <ToolsetConfigPanel key={toolset.name} onConfiguredChange={onConfiguredChange} toolset={toolset.name} />
    </>
  )
}
