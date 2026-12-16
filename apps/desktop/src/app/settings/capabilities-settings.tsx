import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ArchiveSkillConfirmDialog } from '@/app/learning/archive-skill-confirm-dialog'
import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { McpTab } from '@/app/skills/mcp-tab'
import { SkillsHub } from '@/app/skills/hub'
import { $skillsSortDesc, $toolsetsSortDesc } from '@/app/skills/store'
import { VirtuososTab } from '@/app/skills/virtuosos-tab'
import type { SkillsCounts, SkillsMode } from '@/app/skills'
import { CodeEditor } from '@/components/chat/code-editor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { isDesktopToolsetVisible } from '@/lib/desktop-toolsets'
import { compactNumber } from '@/lib/format'
import { Search } from '@/lib/icons'
import { queryClient, writeCache } from '@/lib/query-client'
import { normalize } from '@/lib/text'
import {
  editLearningNode,
  getLearningNode,
  getSkills,
  getToolsets,
  getUsageAnalytics,
  type PlobiGateway,
  toggleSkill,
  toggleToolset
} from '@/plobi'
import { $gateway } from '@/store/gateway'
import { notify, notifyError } from '@/store/notifications'
import { $scopeAgent, normalizeProfileKey } from '@/store/scope'
import type { SkillInfo, ToolsetInfo } from '@/types/plobi'

import { useOnProfileSwitch } from '../hooks/use-on-profile-switch'
import { useRefreshHotkey } from '../hooks/use-refresh-hotkey'
import { ToolChip } from '../master-detail'

import { ComputerUsePanel } from './computer-use-panel'
import { ConfigCard } from './config-card'
import { asText, includesQuery, prettyName, toolNames, toolsetDisplayLabel } from './helpers'
import { EmptyState, LoadingState, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import { ToolsetConfigPanel } from './toolset-config-panel'

const SKILLS_QUERY_KEY = ['skills-list'] as const
const TOOLSETS_QUERY_KEY = ['toolsets-list'] as const
const setSkills = writeCache<SkillInfo[]>(SKILLS_QUERY_KEY)
const setToolsets = writeCache<ToolsetInfo[]>(TOOLSETS_QUERY_KEY)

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

  if (normalizeProfileKey($scopeAgent.get()) === key) {
    toolCallsCache.set(key, { at: Date.now(), value })
  }

  return value
}

const usageOf = (skill: SkillInfo): number => (typeof skill.usage === 'number' ? skill.usage : 0)
const categoryFor = (skill: SkillInfo): string => asText(skill.category) || 'general'
const toolsetCalls = (toolset: ToolsetInfo, toolCalls: Record<string, number>): number =>
  toolNames(toolset).reduce((sum, name) => sum + (toolCalls[name] ?? 0), 0)
const visibleToolsetCount = (toolsets: ToolsetInfo[]) => toolsets.filter(ts => isDesktopToolsetVisible(ts.name)).length

export interface CapabilitiesSettingsProps {
  mode: SkillsMode
  onCountsChange?: (counts: SkillsCounts) => void
  presentation?: 'settings' | 'extensions'
  topbarLeft?: ReactNode
}

/**
 * 能力（技能 / 工具集 / MCP / 浏览技能中心）。
 *
 * 在独立「扩展」浮层（`presentation="extensions"`）下使用统一窄顶栏 `OverlayTopBar`
 * （左侧 Switch + 右侧搜索与操作）；在设置页内（如名手 `virtuosos`）保持 `SettingsContent`。
 */
export function CapabilitiesSettings({
  mode,
  onCountsChange,
  presentation = 'settings',
  topbarLeft
}: CapabilitiesSettingsProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const gateway = useStore($gateway) as PlobiGateway | null
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const skillsSortDesc = useStore($skillsSortDesc)
  const toolsetsSortDesc = useStore($toolsetsSortDesc)

  const [toolCalls, setToolCalls] = useState<Record<string, number> | null>(null)
  const toolCallsEpoch = useRef(0)

  const [skillEditor, setSkillEditor] = useState<null | { content: string; name: string }>(null)
  const [skillDraft, setSkillDraft] = useState('')
  const [skillSaving, setSkillSaving] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<null | string>(null)
  const skillEditorEpoch = useRef(0)

  const {
    data: skills,
    isError: skillsFailed,
    error: skillsError
  } = useQuery({
    queryFn: getSkills,
    queryKey: SKILLS_QUERY_KEY,
    staleTime: 0
  })

  const { data: toolsets, isError: toolsetsFailed } = useQuery({
    queryFn: getToolsets,
    queryKey: TOOLSETS_QUERY_KEY,
    staleTime: 0
  })

  const skillsCount = skills?.length ?? null
  const toolsetCount = toolsets ? visibleToolsetCount(toolsets) : null

  useEffect(() => {
    onCountsChange?.({ skills: skillsCount, toolsets: toolsetCount })
  }, [onCountsChange, skillsCount, toolsetCount])

  // 切换子视图时清空搜索词和展开行，避免串状态。
  useEffect(() => {
    setQuery('')
    setExpandedId('')
  }, [mode])

  const refreshCapabilities = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SKILLS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: TOOLSETS_QUERY_KEY })
    ])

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

  useEffect(() => {
    if (mode !== 'toolsets' || toolCalls !== null) {
      return
    }

    let cancelled = false
    const epoch = toolCallsEpoch.current
    const live = () => !cancelled && toolCallsEpoch.current === epoch

    loadToolCalls()
      .then(value => live() && setToolCalls(value))
      .catch(() => live() && setToolCalls({}))

    return () => {
      cancelled = true
    }
  }, [mode, toolCalls])

  useOnProfileSwitch(() => {
    toolCallsEpoch.current += 1
    skillEditorEpoch.current += 1
    setToolCalls(null)
    setSkillEditor(null)
    setSkillDraft('')
    setArchiveTarget(null)
  })

  const visibleSkills = useMemo(() => {
    const q = normalize(query)
    const sign = skillsSortDesc ? 1 : -1

    return (skills ?? [])
      .filter(
        skill =>
          !q || includesQuery(skill.name, q) || includesQuery(skill.description, q) || includesQuery(skill.category, q)
      )
      .sort((a, b) => sign * (usageOf(b) - usageOf(a)) || asText(a.name).localeCompare(asText(b.name)))
  }, [query, skills, skillsSortDesc])

  const visibleToolsets = useMemo(() => {
    const q = normalize(query)
    const sign = toolsetsSortDesc ? 1 : -1
    const calls = toolCalls ?? {}

    return (toolsets ?? [])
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
          sign * (toolsetCalls(b, calls) - toolsetCalls(a, calls)) ||
          toolsetDisplayLabel(a).localeCompare(toolsetDisplayLabel(b))
      )
  }, [query, toolCalls, toolsets, toolsetsSortDesc])

  const handleToggleSkill = async (skill: SkillInfo, enabled: boolean) => {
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

  const handleToggleToolset = async (toolset: ToolsetInfo, enabled: boolean) => {
    setToolsets(current => current?.map(row => (row.name === toolset.name ? { ...row, enabled } : row)) ?? current)

    try {
      await toggleToolset(toolset.name, enabled)
    } catch (err) {
      setToolsets(
        current => current?.map(row => (row.name === toolset.name ? { ...row, enabled: !enabled } : row)) ?? current
      )
      notifyError(err, t.skills.failedToUpdate(toolsetDisplayLabel(toolset)))
    }
  }

  const bulkApplySkills = async (targets: SkillInfo[], enabled: boolean) => {
    if (bulkBusy || targets.length === 0) {
      return
    }

    setBulkBusy(true)
    let done = 0

    try {
      for (const row of targets) {
        await toggleSkill(row.name, enabled)
        setSkills(cur => cur?.map(r => (r.name === row.name ? { ...r, enabled } : r)) ?? cur)
        done += 1
      }

      notify({ kind: 'success', message: '', title: t.skills.bulkUpdated(done) })
    } catch (err) {
      notifyError(err, t.skills.failedToUpdate(t.skills.tabSkills))
    } finally {
      setBulkBusy(false)
    }
  }

  const bulkApplyToolsets = async (targets: ToolsetInfo[], enabled: boolean) => {
    if (bulkBusy || targets.length === 0) {
      return
    }

    setBulkBusy(true)
    let done = 0

    try {
      for (const row of targets) {
        await toggleToolset(row.name, enabled)
        setToolsets(cur => cur?.map(r => (r.name === row.name ? { ...r, enabled } : r)) ?? cur)
        done += 1
      }

      notify({ kind: 'success', message: '', title: t.skills.bulkUpdated(done) })
    } catch (err) {
      notifyError(err, t.skills.failedToUpdate(t.skills.tabToolsets))
    } finally {
      setBulkBusy(false)
    }
  }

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
        message: t.skills.appliesToNewSessions(skillEditor.name),
        title: t.skills.skillUpdated
      })
      setSkillEditor(null)
      void refreshCapabilities()
    } catch (err) {
      notifyError(err, skillEditor.name)
    } finally {
      setSkillSaving(false)
    }
  }

  // ── MCP 视图 ──
  if (mode === 'mcp') {
    if (presentation === 'extensions') {
      return (
        <div className="flex h-full min-h-0 flex-col bg-transparent">
          <OverlayTopBar left={topbarLeft} />
          <div className="mx-auto w-full max-w-[820px] shrink-0 px-7 pb-3 pt-6">
            <h1 className="text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">{t.skills.tabMcp}</h1>
            <p className="mt-1 text-[13px] text-(--ui-text-tertiary)">
              {isZh
                ? '管理全局 MCP 服务连接、工具白名单与 mcp.json 配置。'
                : 'Manage global MCP servers, tool filters, and mcp.json.'}
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden border-t border-(--dl-card-line)/60">
            <McpTab gateway={gateway} />
          </div>
        </div>
      )
    }

    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <div className="mx-auto w-full max-w-[var(--dl-measure-page)] shrink-0 px-6 pb-3 pt-1">
          <SettingsPageHeader
            description={isZh ? '管理全局 MCP 服务连接、工具白名单与 mcp.json 配置。' : 'Manage global MCP servers, tool filters, and mcp.json.'}
            title={t.skills.tabMcp}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden border-t border-(--ui-stroke-quaternary)">
          <McpTab gateway={gateway} />
        </div>
      </div>
    )
  }

  // ── 浏览技能中心 ──
  if (mode === 'hub') {
    if (presentation === 'extensions') {
      return (
        <div className="flex h-full min-h-0 flex-col bg-transparent">
          <OverlayTopBar
            left={topbarLeft}
            right={
              <div className="relative w-48 sm:w-56">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                  size={13.5}
                  stroke={1.75}
                />
                <Input
                  aria-label={t.skills.hub.searchPlaceholder}
                  className="h-7 rounded-lg pl-8 text-[12.5px]"
                  onChange={event => setQuery(event.target.value)}
                  placeholder={t.skills.hub.searchPlaceholder}
                  value={query}
                />
              </div>
            }
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-7 py-6">
              <div>
                <h1 className="text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">{t.skills.tabHub}</h1>
                <p className="mt-1 text-[13px] text-(--ui-text-tertiary)">
                  {isZh
                    ? '从已连接的技能源搜索、预览安全扫描结果并安装技能。'
                    : 'Search, scan, and install skills from connected hubs.'}
                </p>
              </div>
              <SkillsHub query={query} />
            </div>
          </div>
        </div>
      )
    }

    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <div className="mx-auto flex w-full max-w-[var(--dl-measure-page)] shrink-0 flex-col gap-3 px-6 pb-2 pt-1">
          <SettingsPageHeader
            action={
              <div className="relative w-56">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                  size={14}
                  stroke={1.75}
                />
                <Input
                  aria-label={t.skills.hub.searchPlaceholder}
                  className="h-8 pl-8 text-[13px]"
                  onChange={event => setQuery(event.target.value)}
                  placeholder={t.skills.hub.searchPlaceholder}
                  value={query}
                />
              </div>
            }
            description={isZh ? '从已连接的技能源搜索、预览安全扫描结果并安装技能。' : 'Search, scan, and install skills from connected hubs.'}
            title={t.skills.tabHub}
          />
        </div>
        <div className="mx-auto min-h-0 w-full max-w-[var(--dl-measure-page)] flex-1 overflow-hidden px-2">
          <SkillsHub query={query} />
        </div>
      </div>
    )
  }

  // ── 名手 ──
  if (mode === 'virtuosos') {
    return (
      <SettingsContent>
        <SettingsPageHeader title={t.skills.tabVirtuosos} />
        <div className="pt-2">
          <VirtuososTab />
        </div>
      </SettingsContent>
    )
  }

  // ── 技能 / 工具集加载与错误态 ──
  if ((skillsFailed || toolsetsFailed) && (!skills || !toolsets)) {
    return (
      <SettingsContent>
        <SettingsPageHeader title={mode === 'skills' ? t.skills.tabSkills : t.skills.tabToolsets} />
        <EmptyState
          description={skillsError instanceof Error ? skillsError.message : undefined}
          title={t.skills.skillsLoadFailed}
        />
        <div className="mt-3 flex justify-center">
          <Button onClick={() => void refreshCapabilities()} size="sm" variant="outline">
            {t.skills.refresh}
          </Button>
        </div>
      </SettingsContent>
    )
  }

  if (!skills || !toolsets) {
    return (
      <SettingsContent>
        <LoadingState label={t.skills.loading} />
      </SettingsContent>
    )
  }

  // ── 技能 ──
  if (mode === 'skills') {
    const allEnabled = skills.length > 0 && skills.every(s => s.enabled)
    const unusedEnabledCount = skills.filter(s => s.enabled && usageOf(s) === 0).length

    const skillsControls = (
      <div className="flex items-center gap-1.5">
        <Button
          onClick={() => $skillsSortDesc.set(!$skillsSortDesc.get())}
          size="sm"
          type="button"
          variant="ghost"
        >
          {skillsSortDesc ? t.skills.sortMostUsedDesc : t.skills.sortLeastUsedAsc}
        </Button>
        {unusedEnabledCount > 0 ? (
          <Button
            disabled={bulkBusy}
            onClick={() =>
              void bulkApplySkills(
                skills.filter(s => s.enabled && usageOf(s) === 0),
                false
              )
            }
            size="sm"
            type="button"
            variant="ghost"
          >
            {t.skills.disableUnused}
          </Button>
        ) : null}
        <Button
          disabled={bulkBusy}
          onClick={() =>
            void bulkApplySkills(
              skills.filter(s => s.enabled === allEnabled),
              !allEnabled
            )
          }
          size="sm"
          type="button"
          variant="outline"
        >
          {allEnabled
            ? isZh
              ? '全部关闭'
              : 'Disable all'
            : isZh
              ? '全部开启'
              : 'Enable all'}
        </Button>
      </div>
    )

    const skillsList =
      visibleSkills.length === 0 ? (
        <EmptyState
          description={query.trim() ? t.skills.emptyNothingMatches(query.trim()) : t.skills.emptyNoneAvailable('skills')}
          title={t.skills.emptyNoneFound('skills')}
        />
      ) : (
        <SettingsGroup>
          {visibleSkills.map(skill => {
            const open = expandedId === skill.name
            const usage = usageOf(skill)
            const category = prettyName(categoryFor(skill))
            const editable = skill.provenance === 'agent'

            return (
              <ConfigCard
                below={
                  open ? (
                    <div className="flex flex-col gap-2.5 py-2.5">
                      <p className="text-[length:var(--conversation-caption-font-size)] leading-relaxed text-(--ui-text-secondary)">
                        {asText(skill.description) || t.skills.noDescription}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="muted">{category}</Badge>
                        {skill.provenance && skill.provenance !== 'bundled' ? (
                          <Badge variant={skill.provenance === 'agent' ? 'default' : 'muted'}>
                            {t.skills.provenance[skill.provenance]}
                          </Badge>
                        ) : null}
                      </div>
                      {editable ? (
                        <div className="flex items-center gap-2 pt-0.5">
                          <Button onClick={() => void openSkillEditor(skill.name)} size="sm" type="button" variant="outline">
                            {t.skills.edit}
                          </Button>
                          <Button
                            className="text-destructive hover:text-destructive"
                            onClick={() => setArchiveTarget(skill.name)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            {t.skills.archive}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : undefined
                }
                busy={bulkBusy}
                checked={skill.enabled}
                configureLabel={skill.name}
                description={asText(skill.description) || category}
                expanded={open}
                glyph={<Codicon name="wand" size="0.9rem" />}
                hint={[category, usage > 0 ? `×${compactNumber(usage)}` : ''].filter(Boolean).join(' · ')}
                key={skill.name}
                mode="toggle"
                monogram={skill.name.slice(0, 2).toUpperCase()}
                name={skill.name}
                onActivate={() => setExpandedId(current => (current === skill.name ? '' : skill.name))}
                onToggle={enabled => void handleToggleSkill(skill, enabled)}
                toggleLabel={skill.name}
              />
            )
          })}
        </SettingsGroup>
      )

    const skillDialogs = (
      <>
        <Dialog onOpenChange={open => !open && setSkillEditor(null)} open={skillEditor !== null}>
          <DialogContent className="flex max-h-[82vh] max-w-3xl flex-col overflow-hidden">
            <DialogHeader>
              <DialogTitle className="font-mono text-sm">
                {skillEditor ? `${skillEditor.name}/SKILL.md` : ''}
              </DialogTitle>
            </DialogHeader>
            <div className="min-h-[320px] flex-1 overflow-hidden rounded-lg border border-(--ui-stroke-tertiary)">
              {skillEditor ? (
                <CodeEditor
                  filePath="SKILL.md"
                  initialValue={skillEditor.content}
                  key={skillEditor.name}
                  onCancel={() => setSkillEditor(null)}
                  onChange={setSkillDraft}
                  onSave={() => void saveSkillEdit()}
                />
              ) : null}
            </div>
            <DialogFooter>
              <Button onClick={() => setSkillEditor(null)} size="sm" type="button" variant="ghost">
                {t.common.cancel}
              </Button>
              <Button disabled={skillSaving} onClick={() => void saveSkillEdit()} size="sm" type="button">
                {skillSaving ? t.common.saving : t.common.save}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {archiveTarget ? (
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
        ) : null}
      </>
    )

    if (presentation === 'extensions') {
      return (
        <div className="flex h-full min-h-0 flex-col bg-transparent">
          <OverlayTopBar
            left={topbarLeft}
            right={
              <>
                {skillsControls}
                <div className="relative w-44 sm:w-52">
                  <Search
                    aria-hidden
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                    size={13.5}
                    stroke={1.75}
                  />
                  <Input
                    aria-label={t.skills.searchSkills}
                    className="h-7 rounded-lg pl-8 text-[12.5px]"
                    onChange={event => setQuery(event.target.value)}
                    placeholder={t.skills.searchSkills}
                    value={query}
                  />
                </div>
              </>
            }
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5 px-7 py-6">
              <div>
                <h1 className="text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">
                  {t.skills.tabSkills}
                </h1>
                <p className="mt-1 text-[13px] text-(--ui-text-tertiary)">{t.skills.changesApplyNewSessions}</p>
              </div>
              {skillsList}
            </div>
          </div>
          {skillDialogs}
        </div>
      )
    }

    return (
      <SettingsContent>
        <SettingsPageHeader
          action={skillsControls}
          description={t.skills.changesApplyNewSessions}
          title={t.skills.tabSkills}
        />

        <div className="py-2">
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
              size={14}
              stroke={1.75}
            />
            <Input
              aria-label={t.skills.searchSkills}
              className="pl-8"
              onChange={event => setQuery(event.target.value)}
              placeholder={t.skills.searchSkills}
              value={query}
            />
          </div>
        </div>

        {skillsList}
        {skillDialogs}
      </SettingsContent>
    )
  }

  // ── 工具集 ──
  const bulkToolsets = toolsets.filter(ts => isDesktopToolsetVisible(ts.name))
  const allToolsetsEnabled = bulkToolsets.length > 0 && bulkToolsets.every(ts => ts.enabled)

  const toolsetsControls = (
    <div className="flex items-center gap-1.5">
      <Button
        onClick={() => $toolsetsSortDesc.set(!$toolsetsSortDesc.get())}
        size="sm"
        type="button"
        variant="ghost"
      >
        {toolsetsSortDesc ? t.skills.sortMostUsedDesc : t.skills.sortLeastUsedAsc}
      </Button>
      <Button
        disabled={bulkBusy}
        onClick={() =>
          void bulkApplyToolsets(
            bulkToolsets.filter(ts => ts.enabled === allToolsetsEnabled),
            !allToolsetsEnabled
          )
        }
        size="sm"
        type="button"
        variant="outline"
      >
        {allToolsetsEnabled
          ? isZh
            ? '全部关闭'
            : 'Disable all'
          : isZh
            ? '全部开启'
            : 'Enable all'}
      </Button>
    </div>
  )

  const toolsetsList =
    visibleToolsets.length === 0 ? (
      <EmptyState
        description={query.trim() ? t.skills.emptyNothingMatches(query.trim()) : t.skills.emptyNoneAvailable('tools')}
        title={t.skills.emptyNoneFound('tools')}
      />
    ) : (
      <SettingsGroup>
        {visibleToolsets.map(toolset => {
          const label = toolsetDisplayLabel(toolset)
          const open = expandedId === toolset.name
          const tools = toolNames(toolset)
          const calls = toolCalls ? toolsetCalls(toolset, toolCalls) : null

          return (
            <ConfigCard
              below={
                open ? (
                  <div className="flex flex-col gap-3 py-2.5">
                    {tools.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {tools.map(toolName => (
                          <ToolChip key={toolName}>
                            {toolName}
                            {(toolCalls?.[toolName] ?? 0) > 0 ? (
                              <span className="ml-1 text-(--ui-text-quaternary)">
                                ×{compactNumber(toolCalls![toolName])}
                              </span>
                            ) : null}
                          </ToolChip>
                        ))}
                      </div>
                    ) : null}
                    {toolset.name === 'computer_use' ? (
                      <ComputerUsePanel onConfiguredChange={refreshToolsets} />
                    ) : null}
                    <ToolsetConfigPanel
                      key={toolset.name}
                      onConfiguredChange={refreshToolsets}
                      toolset={toolset.name}
                    />
                  </div>
                ) : undefined
              }
              busy={bulkBusy}
              checked={toolset.enabled}
              configureLabel={t.skills.toggleToolset(label)}
              description={asText(toolset.description) || t.skills.noDescription}
              expanded={open}
              glyph={<Codicon name="tools" size="0.9rem" />}
              hint={[
                calls !== null && calls > 0 ? `×${compactNumber(calls)}` : `${tools.length} tools`,
                !toolset.configured ? t.skills.needsKeys : ''
              ]
                .filter(Boolean)
                .join(' · ')}
              key={toolset.name}
              mode="toggle"
              monogram={label.slice(0, 2).toUpperCase()}
              name={label}
              onActivate={() => setExpandedId(current => (current === toolset.name ? '' : toolset.name))}
              onToggle={enabled => void handleToggleToolset(toolset, enabled)}
              toggleLabel={t.skills.toggleToolset(label)}
            />
          )
        })}
      </SettingsGroup>
    )

  if (presentation === 'extensions') {
    return (
      <div className="flex h-full min-h-0 flex-col bg-transparent">
        <OverlayTopBar
          left={topbarLeft}
          right={
            <>
              {toolsetsControls}
              <div className="relative w-44 sm:w-52">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                  size={13.5}
                  stroke={1.75}
                />
                <Input
                  aria-label={t.skills.searchToolsets}
                  className="h-7 rounded-lg pl-8 text-[12.5px]"
                  onChange={event => setQuery(event.target.value)}
                  placeholder={t.skills.searchToolsets}
                  value={query}
                />
              </div>
            </>
          }
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5 px-7 py-6">
            <div>
              <h1 className="text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">
                {t.skills.tabToolsets}
              </h1>
              <p className="mt-1 text-[13px] text-(--ui-text-tertiary)">{t.skills.changesApplyNewSessions}</p>
            </div>
            {toolsetsList}
          </div>
        </div>
      </div>
    )
  }

  return (
    <SettingsContent>
      <SettingsPageHeader
        action={toolsetsControls}
        description={t.skills.changesApplyNewSessions}
        title={t.skills.tabToolsets}
      />

      <div className="py-2">
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
            size={14}
            stroke={1.75}
          />
          <Input
            aria-label={t.skills.searchToolsets}
            className="pl-8"
            onChange={event => setQuery(event.target.value)}
            placeholder={t.skills.searchToolsets}
            value={query}
          />
        </div>
      </div>

      {toolsetsList}
    </SettingsContent>
  )
}
