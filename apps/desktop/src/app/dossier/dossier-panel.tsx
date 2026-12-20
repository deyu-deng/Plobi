import { useStore } from '@nanostores/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { PanelEmpty } from '@/app/overlays/panel'
import { MonitorEmpty, MonitorIcon, MonitorRow, MonitorSection } from '@/app/shell/monitor-panel'
import { usePluginService } from '@/app/shell/plugin-services'
import { fetchVaultAgent } from '@/app/surface/api'
import type { SurfaceDocPage } from '@/app/surface/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { ErrorCard } from '@/components/ui/error-state'
import { useI18n } from '@/i18n'
import { normalizeOrLocalPreviewTarget } from '@/lib/local-preview'
import { cn } from '@/lib/utils'
import { $monitorCollapsedSections, toggleMonitorSection } from '@/store/layout'
import { requestWorkbenchFileOpen } from '@/store/workbench-tabs'

import { fetchDossierTasks, setDossierTaskDone } from './dossier-api'
import { DossierStageBar } from './dossier-stage-bar'

/**
 * 档案那一面的**内容**。
 *
 * 支持两种形态：
 * - `mode="card"`（默认）：挂在对话卡右上角 `MonitorPanel` 里的紧凑视图。
 * - `mode="board"`：挂在工作区右栏页签（`workspace/tabs/dossier`）里的**项目进度看板**，
 *   完整呈现当前状态（STATUS 同步）、目标、阶段里程碑进度条与明细、关键产物文件、
 *   每日任务清单与相关笔记。
 */

function isToday(date: string): boolean {
  const now = new Date()

  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`

  return date === today
}

async function openDocInFileTab(doc: SurfaceDocPage): Promise<void> {
  if (!doc.fsPath) {
    return
  }

  const target = await normalizeOrLocalPreviewTarget(doc.fsPath, null)

  if (!target) {
    return
  }

  requestWorkbenchFileOpen(target, doc.label || doc.filename)
}

export function DossierFace({ agentId, mode = 'card' }: { agentId: string; mode?: 'card' | 'board' }) {
  const { t } = useI18n()
  const v = t.surface
  const queryClient = useQueryClient()
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const collapsedSections = useStore($monitorCollapsedSections)
  const AgentNotesList = usePluginService('knowledge.agent-notes')

  // **钩子必须在任何提前 return 之前调用**——agentId 一变就换钩子数 ⇒ React 崩。
  const page = useQuery({
    enabled: Boolean(agentId),
    queryFn: () => fetchVaultAgent(agentId),
    queryKey: ['surface-agent', agentId],
    staleTime: 5 * 60 * 1000
  })

  const tasks = useQuery({
    enabled: Boolean(agentId),
    queryFn: () => fetchDossierTasks(agentId),
    queryKey: ['dossier-tasks', agentId],
    staleTime: 30 * 1000
  })

  const toggle = useMutation({
    mutationFn: ({ date, done, id }: { date: string; done: boolean; id: string }) =>
      setDossierTaskDone(agentId, date, id, done),
    onSuccess: data => {
      queryClient.setQueryData(['dossier-tasks', agentId], data)
    }
  })

  // 日期倒序（新的在前）；没选就落在第一天。
  const days = useMemo(() => [...(tasks.data?.days ?? [])].sort((a, b) => (a.date < b.date ? 1 : -1)), [tasks.data])
  const activeDate = selectedDate && days.some(d => d.date === selectedDate) ? selectedDate : days[0]?.date
  const activeDay = days.find(d => d.date === activeDate)
  const activeItems = activeDay?.items ?? []

  if (!agentId) {
    return (
      <div className="flex flex-col items-center justify-center">
        <PanelEmpty className="w-full" description={v.noAgentSelected} icon="notebook" size="compact" />
      </div>
    )
  }

  if (page.isError) {
    const detail = page.error instanceof Error ? page.error.message : String(page.error)

    return (
      <div className="p-4">
        <ErrorCard
          action={{ label: t.common.retry, onClick: () => void page.refetch() }}
          detail={detail}
          title={v.agentLoadFailed}
        />
      </div>
    )
  }

  if (!page.data) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Codicon className="animate-spin text-(--ui-text-tertiary)" name="loading" size="1rem" />
      </div>
    )
  }

  const agent = page.data
  const stages = agent.stages ?? []
  const doneStages = stages.filter(stage => stage.done).length
  const totalStages = stages.length
  const stagePct = totalStages > 0 ? Math.round((doneStages / totalStages) * 100) : 0
  const existingDocs = (agent.docs ?? []).filter(doc => doc.exists && doc.fsPath)
  const doneTasksCount = activeItems.filter(item => item.done).length

  if (mode === 'board') {
    const taskPct = activeItems.length > 0 ? Math.round((doneTasksCount / activeItems.length) * 100) : 0

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background" data-testid="dossier-board">
        {/* 控制台顶栏 */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-card/30 px-3">
          <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-emerald-500/12 text-emerald-600">
            <Codicon name="dashboard" size="0.82rem" />
          </div>
          <span className="min-w-0 truncate text-xs font-semibold text-foreground">{agent.displayName}</span>
          {agent.status ? (
            <Badge className="h-4.5 px-1.5 text-[0.62rem] font-normal" variant="outline">
              {agent.status}
            </Badge>
          ) : null}
          <span className="ml-auto shrink-0 text-[0.66rem] tabular-nums text-(--ui-text-tertiary)">
            {agent.updated ? v.dossierUpdatedAt(agent.updated) : v.dossierUpdatedAtUnknown}
          </span>
          <Button
            aria-label="刷新档案看板"
            className="size-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => {
              void page.refetch()
              void tasks.refetch()
            }}
            size="icon-xs"
            title="刷新档案看板"
            type="button"
            variant="ghost"
          >
            <Codicon name="refresh" size="0.78rem" spinning={page.isFetching || tasks.isFetching} />
          </Button>
        </div>

        {/* 控制台主体 */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 [scrollbar-gutter:stable]">
          {/* KPI 概览条 */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-card/50 px-2.5 py-2 ring-1 ring-(--ui-stroke-secondary)">
              <div className="flex items-center gap-1 text-[0.65rem] text-(--ui-text-tertiary)">
                <Codicon className="text-emerald-500" name="milestone" size="0.72rem" />
                <span className="truncate">{v.dossierStagesSection}</span>
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-sm font-semibold tabular-nums text-foreground">{stagePct}%</span>
                <span className="text-[0.64rem] tabular-nums text-(--ui-text-tertiary)">
                  {doneStages}/{totalStages}
                </span>
              </div>
            </div>
            <div className="rounded-lg bg-card/50 px-2.5 py-2 ring-1 ring-(--ui-stroke-secondary)">
              <div className="flex items-center gap-1 text-[0.65rem] text-(--ui-text-tertiary)">
                <Codicon className="text-sky-500" name="checklist" size="0.72rem" />
                <span className="truncate">{v.dossierProgressSection}</span>
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-sm font-semibold tabular-nums text-foreground">
                  {activeItems.length > 0 ? `${taskPct}%` : '—'}
                </span>
                <span className="text-[0.64rem] tabular-nums text-(--ui-text-tertiary)">
                  {doneTasksCount}/{activeItems.length}
                </span>
              </div>
            </div>
            <div className="rounded-lg bg-card/50 px-2.5 py-2 ring-1 ring-(--ui-stroke-secondary)">
              <div className="flex items-center gap-1 text-[0.65rem] text-(--ui-text-tertiary)">
                <Codicon className="text-violet-500" name="files" size="0.72rem" />
                <span className="truncate">关键产物</span>
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-sm font-semibold tabular-nums text-foreground">{existingDocs.length}</span>
                <span className="text-[0.64rem] text-(--ui-text-tertiary)">份</span>
              </div>
            </div>
          </div>

          {/* ① 当前状态（STATUS 同步）+ 目标 */}
          <section className="rounded-xl bg-(--ui-control-hover-background)/30 p-3 ring-1 ring-(--ui-stroke-secondary)">
            <div className="flex items-center gap-1.5 text-[0.7rem] font-medium text-(--ui-text-tertiary)">
              <Codicon className="text-emerald-500/80" name="pulse" size="0.8rem" />
              <span>当前进展</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-foreground/90" data-testid="dossier-summary">
              {agent.profileError ? v.dossierProfileLoadFailed : agent.summary || v.dossierStatusEmpty}
            </p>
            {agent.goal ? (
              <div className="mt-2.5 flex items-start gap-1.5 rounded-lg bg-background/70 px-2.5 py-2 text-[0.72rem] text-(--ui-text-secondary) ring-1 ring-(--ui-stroke-tertiary)">
                <Codicon className="mt-0.5 shrink-0 text-amber-500/85" name="target" size="0.8rem" />
                <span className="leading-relaxed">{agent.goal}</span>
              </div>
            ) : null}
          </section>

          {/* ② 阶段里程碑 */}
          <section className="rounded-xl bg-card/40 p-3 ring-1 ring-(--ui-stroke-secondary)">
            <div className="mb-2 flex items-center gap-2">
              <Codicon className="text-(--ui-text-tertiary)" name="milestone" size="0.8rem" />
              <h3 className="text-xs font-medium text-foreground">{v.dossierStagesSection}</h3>
              {totalStages > 0 ? (
                <span className="ml-auto text-[0.68rem] tabular-nums text-(--ui-text-tertiary)">
                  {doneStages}/{totalStages}
                </span>
              ) : null}
            </div>
            {totalStages > 0 ? (
              <div className="mb-2.5 h-1.5 w-full overflow-hidden rounded-full bg-(--ui-control-hover-background)">
                <div
                  className="h-full rounded-full bg-emerald-500/80 transition-all duration-300"
                  style={{ width: `${stagePct}%` }}
                />
              </div>
            ) : null}
            <DossierStageBar goal={agent.goal} stages={stages} />
            {stages.length > 0 ? (
              <ul className="mt-2.5 space-y-1.5 border-t border-border/40 pt-2.5">
                {stages.map(stage => (
                  <li
                    className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs"
                    key={stage.id}
                  >
                    <Codicon
                      className={cn(
                        'mt-0.5 shrink-0',
                        stage.done ? 'text-emerald-500' : 'text-(--ui-text-tertiary)'
                      )}
                      name={stage.done ? 'pass-filled' : 'circle-outline'}
                      size="0.82rem"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'font-medium',
                            stage.done ? 'text-(--ui-text-tertiary) line-through' : 'text-foreground'
                          )}
                        >
                          {stage.title}
                        </span>
                        {stage.due ? (
                          <span className="rounded bg-(--ui-control-hover-background) px-1 py-0.5 text-[0.62rem] tabular-nums text-(--ui-text-tertiary)">
                            {stage.due}
                          </span>
                        ) : null}
                      </div>
                      {stage.detail ? (
                        <p className="mt-0.5 text-[0.7rem] leading-relaxed text-(--ui-text-tertiary)">
                          {stage.detail}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {/* ③ 关键产物 / 档案文件（若有） */}
          {existingDocs.length > 0 ? (
            <section className="rounded-xl bg-card/40 p-3 ring-1 ring-(--ui-stroke-secondary)">
              <div className="mb-2 flex items-center gap-2">
                <Codicon className="text-(--ui-text-tertiary)" name="files" size="0.8rem" />
                <h3 className="text-xs font-medium text-foreground">关键产物</h3>
                <span className="ml-auto text-[0.68rem] tabular-nums text-(--ui-text-tertiary)">
                  {existingDocs.length}
                </span>
              </div>
              <ul className="space-y-1">
                {existingDocs.map(doc => (
                  <li key={doc.key}>
                    <button
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground"
                      onClick={() => void openDocInFileTab(doc)}
                      title={doc.fsPath}
                      type="button"
                    >
                      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="file-text" size="0.8rem" />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
                        {doc.label || doc.filename}
                      </span>
                      {doc.updated ? (
                        <span className="shrink-0 text-[0.66rem] tabular-nums text-(--ui-text-tertiary)">
                          {doc.updated}
                        </span>
                      ) : null}
                      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="chevron-right" size="0.75rem" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* ④ 每日任务清单 */}
          <section className="rounded-xl bg-card/40 p-3 ring-1 ring-(--ui-stroke-secondary)">
            <div className="mb-2 flex items-center gap-2">
              <Codicon className="text-(--ui-text-tertiary)" name="checklist" size="0.8rem" />
              <h3 className="text-xs font-medium text-foreground">{v.dossierProgressSection}</h3>
              {activeItems.length > 0 ? (
                <span className="ml-auto text-[0.68rem] tabular-nums text-(--ui-text-tertiary)">
                  {doneTasksCount}/{activeItems.length}
                </span>
              ) : null}
            </div>

            {tasks.isError ? (
              <ErrorCard
                action={{ label: t.common.retry, onClick: () => void tasks.refetch() }}
                detail={tasks.error instanceof Error ? tasks.error.message : String(tasks.error)}
                title={v.dossierTasksLoadFailed}
              />
            ) : tasks.data?.error ? (
              <ErrorCard
                action={{ label: t.common.retry, onClick: () => void tasks.refetch() }}
                detail={tasks.data.error}
                title={v.dossierTasksLoadFailed}
              />
            ) : days.length === 0 ? (
              <p className="text-xs leading-relaxed text-(--ui-text-tertiary)">{v.dossierTasksEmptyDesc}</p>
            ) : (
              <>
                <div className="mb-2 flex flex-wrap gap-1.5" data-testid="dossier-days">
                  {days.map(day => {
                    const active = day.date === activeDate

                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          'shrink-0 rounded-md px-2 py-0.5 text-xs transition-colors hover:bg-(--ui-row-hover-background)',
                          active
                            ? 'bg-(--ui-control-hover-background) font-medium text-foreground'
                            : 'text-(--ui-text-secondary)'
                        )}
                        data-testid={`dossier-day-${day.date}`}
                        key={day.date}
                        onClick={() => setSelectedDate(day.date)}
                        type="button"
                      >
                        {isToday(day.date) ? v.dossierToday : day.date.slice(5)}
                      </button>
                    )
                  })}
                </div>

                {activeItems.length === 0 ? (
                  <MonitorEmpty />
                ) : (
                  <ul className="flex flex-col gap-1" data-testid="dossier-tasks">
                    {activeItems.map(item => (
                      <li key={item.id}>
                        <MonitorRow
                          ariaPressed={item.done}
                          disabled={toggle.isPending}
                          icon={
                            <Codicon
                              className={cn(item.done ? 'text-emerald-500' : 'text-(--ui-text-tertiary)')}
                              name={item.done ? 'pass' : 'circle-outline'}
                            />
                          }
                          label={
                            <span
                              className={cn(item.done && 'text-(--ui-text-tertiary) line-through')}
                              data-testid={`dossier-task-${item.id}`}
                            >
                              {item.title}
                            </span>
                          }
                          onClick={() =>
                            toggle.mutate({ date: activeDate ?? '', done: !item.done, id: item.id })
                          }
                          value={
                            item.done && item.doneBy
                              ? item.doneBy === 'user'
                                ? v.dossierDoneByUser
                                : v.dossierDoneByAgent
                              : undefined
                          }
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          {/* ⑤ 相关笔记（通过宿主能力注册表与笔记插件联动，停用时优雅隐藏） */}
          {AgentNotesList ? (
            <section className="rounded-xl bg-card/40 p-3 ring-1 ring-(--ui-stroke-secondary)">
              <div className="mb-2 flex items-center gap-2">
                <Codicon className="text-(--ui-text-tertiary)" name="notebook" size="0.8rem" />
                <h3 className="text-xs font-medium text-foreground">{v.dossierNotesSection}</h3>
              </div>
              <AgentNotesList agentId={agentId} variant="item" />
            </section>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <>
      {/* ① 项目当前状况：一段话（与喂给指挥的那份摘要是同一份数据） */}
      <div className="rounded-lg bg-(--ui-control-hover-background)/45 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-xs text-(--ui-text-tertiary)">
          <MonitorIcon>
            <Codicon className="text-emerald-600/80" name="git-branch" />
          </MonitorIcon>
          {/* 谁的档案：卡头那一行现在写的是「档案」这一面本身（统一件的），名字落在这里。 */}
          <span className="truncate text-(--ui-text-secondary)">{agent.displayName}</span>
          <span>·</span>
          <span>{agent.updated ? v.dossierUpdatedAt(agent.updated) : v.dossierUpdatedAtUnknown}</span>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-(--ui-text-secondary)" data-testid="dossier-summary">
          {/* 坏文件与「还没写」是两件事：读不到就说读不到，不许糊成「什么都没有」。 */}
          {agent.profileError ? v.dossierProfileLoadFailed : agent.summary || v.dossierStatusEmpty}
        </p>
      </div>

      {/* ②③ 目标（进度条右上角那枚图标）＋ 阶段进度条 */}
      <MonitorSection
        collapsed={collapsedSections.stages === true}
        count={stages.length}
        onToggle={() => toggleMonitorSection('stages')}
        title={v.dossierStagesSection}
      >
        <DossierStageBar goal={agent.goal} stages={stages} />
      </MonitorSection>

      {/* ④ 进度（按日清单） */}
      <MonitorSection
        collapsed={collapsedSections.progress === true}
        count={activeItems.length}
        onToggle={() => toggleMonitorSection('progress')}
        title={v.dossierProgressSection}
      >
        {tasks.isError ? (
          <ErrorCard
            action={{ label: t.common.retry, onClick: () => void tasks.refetch() }}
            detail={tasks.error instanceof Error ? tasks.error.message : String(tasks.error)}
            title={v.dossierTasksLoadFailed}
          />
        ) : tasks.data?.error ? (
          // **文件在，但读不出**——这是「读不到」，不是「一个都没有」。
          // 空表会骗人：看上去像今天没活干，其实是文件坏了。
          <ErrorCard
            action={{ label: t.common.retry, onClick: () => void tasks.refetch() }}
            detail={tasks.data.error}
            title={v.dossierTasksLoadFailed}
          />
        ) : days.length === 0 ? (
          <p className="text-xs leading-relaxed text-(--ui-text-tertiary)">{v.dossierTasksEmptyDesc}</p>
        ) : (
          <>
            {/* 按日切换：一排小按钮（零描边，hover 才出底色）。 */}
            <div className="flex flex-wrap gap-1.5" data-testid="dossier-days">
              {days.map(day => {
                const active = day.date === activeDate

                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      'shrink-0 rounded-md px-1.5 py-0.5 text-xs transition-colors hover:bg-(--ui-row-hover-background)',
                      active ? 'bg-(--ui-bg-secondary) font-medium text-foreground' : 'text-(--ui-text-secondary)'
                    )}
                    data-testid={`dossier-day-${day.date}`}
                    key={day.date}
                    onClick={() => setSelectedDate(day.date)}
                    type="button"
                  >
                    {isToday(day.date) ? v.dossierToday : day.date.slice(5)}
                  </button>
                )
              })}
            </div>

            {activeItems.length === 0 ? (
              /* 空的那块就空着（屏上纪律：不写「暂无…」这类安慰话）。 */
              <MonitorEmpty />
            ) : (
              <ul className="flex flex-col gap-1.5" data-testid="dossier-tasks">
                {activeItems.map(item => (
                  <li key={item.id}>
                    <MonitorRow
                      ariaPressed={item.done}
                      disabled={toggle.isPending}
                      icon={
                        <Codicon
                          className={cn(item.done ? 'text-emerald-500' : 'text-(--ui-text-tertiary)')}
                          name={item.done ? 'pass' : 'circle-outline'}
                        />
                      }
                      label={
                        <span
                          className={cn(item.done && 'text-(--ui-text-tertiary) line-through')}
                          data-testid={`dossier-task-${item.id}`}
                        >
                          {item.title}
                        </span>
                      }
                      onClick={() =>
                        toggle.mutate({ date: activeDate ?? '', done: !item.done, id: item.id })
                      }
                      value={
                        item.done && item.doneBy
                          ? item.doneBy === 'user'
                            ? v.dossierDoneByUser
                            : v.dossierDoneByAgent
                          : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </MonitorSection>

      {/* ⑤ 相关笔记（点一条 ⇒ 右栏开一个页签；通过宿主能力注册表与笔记插件联动） */}
      {AgentNotesList ? (
        <MonitorSection
          collapsed={collapsedSections.notes === true}
          onToggle={() => toggleMonitorSection('notes')}
          title={v.dossierNotesSection}
        >
          <AgentNotesList agentId={agentId} variant="item" />
        </MonitorSection>
      ) : null}
    </>
  )
}
