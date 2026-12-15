import { useStore } from '@nanostores/react'
import type * as React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { $consoleAgents, refreshConsoleAgents } from '@/app/console/store/agents'
import { PageLoader } from '@/components/page-loader'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ErrorCard } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { type Translations, useI18n } from '@/i18n'
import { AlarmClock, AlertTriangle, Calendar, Clock, SlidersHorizontal, Sparkles, Terminal } from '@/lib/icons'
import { asText } from '@/lib/text'
import { cn } from '@/lib/utils'
import {
  createCronJob,
  type CronJob,
  deleteCronJob,
  getCronJobOutput,
  getCronJobRuns,
  getCronJobs,
  getCronScripts,
  pauseCronJob,
  resumeCronJob,
  type SessionInfo,
  stopCronJob,
  triggerCronJob,
  updateCronJob
} from '@/plobi'
import { $cronFocusJobId, $cronJobs, setCronFocusJobId, setCronJobs, updateCronJobs } from '@/store/cron'
import { notify, notifyError } from '@/store/notifications'

import { useRefreshHotkey } from '../hooks/use-refresh-hotkey'
import {
  Panel,
  PanelAction,
  PanelAddButton,
  PanelBlock,
  PanelBody,
  PanelDetail,
  PanelEmpty,
  PanelHeader,
  PanelList,
  PanelListRow,
  PanelMeta,
  PanelPill,
  type PanelPillTone,
  PanelRowMenu,
  PanelSectionLabel
} from '../overlays/panel'
import type { SetStatusbarItemGroup } from '../shell/statusbar-controls'

import { jobState, jobTitle, STATE_DOT } from './job-state'
import { cronOutputView } from './output-status'
import { RECIPIENT_NONE, recipientInitialValue, recipientOptions, recipientToPayload } from './recipient-options'
import {
  buildScheduleFromDraft,
  defaultScheduleDraft,
  type IntervalUnit,
  parseScheduleToDraft,
  type ScheduleDraft,
  type ScheduleMode
} from './schedule-builder'

const DEFAULT_DELIVER = 'local'

const STATE_TONE: Record<string, PanelPillTone> = {
  enabled: 'good',
  scheduled: 'good',
  running: 'good',
  paused: 'warn',
  disabled: 'muted',
  error: 'bad',
  completed: 'muted'
}

const truncate = (value: string, max = 80): string => (value.length > max ? `${value.slice(0, max)}…` : value)

function jobName(job: CronJob): string {
  return asText(job.name).trim()
}

function jobPrompt(job: CronJob): string {
  return asText(job.prompt)
}

function jobScheduleDisplay(job: CronJob): string {
  return asText(job.schedule_display) || asText(job.schedule?.display) || asText(job.schedule?.expr) || '—'
}

function jobScheduleExpr(job: CronJob): string {
  return asText(job.schedule?.expr) || asText(job.schedule_display) || ''
}

function jobDeliver(job: CronJob): string {
  return asText(job.deliver) || DEFAULT_DELIVER
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 7] as const

function formatTime(iso?: null | string): string {
  if (!iso) {
    return '—'
  }

  const date = new Date(iso)

  if (Number.isNaN(date.valueOf())) {
    return iso
  }

  return date.toLocaleString()
}

function matchesQuery(job: CronJob, q: string): boolean {
  if (!q) {
    return true
  }

  const needle = q.toLowerCase()

  return [jobTitle(job), jobPrompt(job), asText(job.script), jobScheduleDisplay(job), jobScheduleExpr(job), jobDeliver(job)].some(value =>
    value.toLowerCase().includes(needle)
  )
}

interface CronViewProps extends React.ComponentProps<'section'> {
  onClose: () => void
  onOpenSession?: (sessionId: string) => void
  setStatusbarItemGroup?: SetStatusbarItemGroup
}

export function CronView({ onClose, onOpenSession, setStatusbarItemGroup: _setStatusbarItemGroup }: CronViewProps) {
  const { t } = useI18n()
  const c = t.cron
  // Source of truth is the shared atom (also fed by the controller poll), so the
  // sidebar and this overlay never drift — a delete here clears the sidebar row
  // immediately. `loading` only gates the first paint before the atom is filled.
  const jobs = useStore($cronJobs)
  const [loading, setLoading] = useState(jobs.length === 0)
  const [query, setQuery] = useState('')
  const [busyJobId, setBusyJobId] = useState<null | string>(null)
  // Master/detail: the job whose schedule + run history fill the right pane.
  const [selectedJobId, setSelectedJobId] = useState<null | string>(null)
  // Set when a job is opened from the sidebar so we scroll it into view once the
  // row exists. Cleared after the scroll fires.
  const pendingScrollRef = useRef<null | string>(null)
  const focusJobId = useStore($cronFocusJobId)

  const [editor, setEditor] = useState<EditorState>({ mode: 'closed' })
  const [pendingDelete, setPendingDelete] = useState<CronJob | null>(null)
  const [deleting, setDeleting] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setCronJobs(await getCronJobs())
    } catch (err) {
      notifyError(err, c.failedLoad)
    } finally {
      setLoading(false)
    }
  }, [c])

  useRefreshHotkey(refresh)

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Sidebar → "open this job": resolve the focus id (or name) to a job, select
  // it, queue a scroll, then clear the one-shot focus so re-opening cron
  // normally doesn't re-trigger it.
  useEffect(() => {
    if (!focusJobId) {
      return
    }

    const match = jobs.find(job => job.id === focusJobId || jobName(job) === focusJobId)

    if (match) {
      setSelectedJobId(match.id)
      pendingScrollRef.current = match.id
    }

    setCronFocusJobId(null)
  }, [focusJobId, jobs])

  const visibleJobs = useMemo(
    () => jobs.filter(job => matchesQuery(job, query.trim())).sort((a, b) => jobTitle(a).localeCompare(jobTitle(b))),
    [jobs, query]
  )

  // Detail always reflects a concrete job: the explicitly selected one, else the
  // first visible row, so the right pane is never empty while jobs exist.
  const selectedJob = useMemo(
    () => visibleJobs.find(job => job.id === selectedJobId) ?? visibleJobs[0] ?? null,
    [visibleJobs, selectedJobId]
  )

  // Scroll a sidebar-opened job into view once its list row is mounted.
  useEffect(() => {
    const target = pendingScrollRef.current

    if (!target || selectedJob?.id !== target) {
      return
    }

    pendingScrollRef.current = null
    requestAnimationFrame(() => {
      document.querySelector(`[data-panel-row="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'nearest' })
    })
  }, [selectedJob])

  const totalCount = jobs.length

  async function handlePauseResume(job: CronJob) {
    setBusyJobId(job.id)

    try {
      const isPaused = jobState(job) === 'paused'
      const updated = isPaused ? await resumeCronJob(job.id) : await pauseCronJob(job.id)
      updateCronJobs(rows => rows.map(row => (row.id === job.id ? updated : row)))
      notify({
        kind: 'success',
        title: isPaused ? c.resumed : c.paused,
        message: truncate(jobTitle(job), 60)
      })
    } catch (err) {
      notifyError(err, c.failedUpdate)
    } finally {
      setBusyJobId(null)
    }
  }

  async function handleTrigger(job: CronJob) {
    setBusyJobId(job.id)

    try {
      const updated = await triggerCronJob(job.id)
      updateCronJobs(rows => rows.map(row => (row.id === job.id ? updated : row)))
      notify({ kind: 'success', title: c.triggered, message: truncate(jobTitle(job), 60) })
    } catch (err) {
      notifyError(err, c.failedTrigger)
    } finally {
      setBusyJobId(null)
    }
  }

  async function handleStop(job: CronJob) {
    setBusyJobId(job.id)

    try {
      const updated = await stopCronJob(job.id)
      updateCronJobs(rows => rows.map(row => (row.id === job.id ? updated : row)))
      notify({ kind: 'success', title: c.stopRequested, message: truncate(jobTitle(job), 60) })
    } catch (err) {
      notifyError(err, c.failedStop)
    } finally {
      setBusyJobId(null)
    }
  }

  async function handleConfirmDelete() {
    if (!pendingDelete) {
      return
    }

    setDeleting(true)

    try {
      await deleteCronJob(pendingDelete.id)
      updateCronJobs(rows => rows.filter(row => row.id !== pendingDelete.id))
      notify({ kind: 'success', title: c.deleted, message: truncate(jobTitle(pendingDelete), 60) })
      setPendingDelete(null)
    } catch (err) {
      notifyError(err, c.failedDelete)
    } finally {
      setDeleting(false)
    }
  }

  async function handleEditorSave(values: EditorValues) {
    const recipient = values.noAgent ? undefined : recipientToPayload(values.recipient)

    if (editor.mode === 'create') {
      const created = await createCronJob({
        no_agent: values.noAgent,
        prompt: values.noAgent ? '' : values.prompt,
        script: values.noAgent ? values.script : undefined,
        script_content: values.noAgent ? values.scriptContent : undefined,
        schedule: values.schedule,
        name: values.name || undefined,
        recipient,
        deliver: values.deliver || DEFAULT_DELIVER,
        catch_up: values.catchUp,
        grace_minutes: values.graceMinutes.trim() === '' ? null : Number(values.graceMinutes)
      })

      updateCronJobs(rows => [...rows, created])
      notify({ kind: 'success', title: c.created, message: truncate(jobTitle(created), 60) })
    } else if (editor.mode === 'edit') {
      const updated = await updateCronJob(editor.job.id, {
        no_agent: values.noAgent,
        prompt: values.noAgent ? '' : values.prompt,
        script: values.noAgent ? values.script : null,
        script_content: values.noAgent ? values.scriptContent : undefined,
        schedule: values.schedule,
        name: values.name,
        // 编辑时"从有到无"是一个动作，不是"没改"——所以这里送 null 而不是省略。
        recipient: recipient ?? null,
        deliver: values.deliver,
        catch_up: values.catchUp,
        grace_minutes: values.graceMinutes.trim() === '' ? null : Number(values.graceMinutes)
      })

      updateCronJobs(rows => rows.map(row => (row.id === updated.id ? updated : row)))
      notify({ kind: 'success', title: c.updated, message: truncate(jobTitle(updated), 60) })
    }

    setEditor({ mode: 'closed' })
  }

  return (
    <Panel closeLabel={c.close} onClose={onClose}>
      {loading && jobs.length === 0 ? (
        <PageLoader label={c.loading} />
      ) : totalCount === 0 ? (
        <PanelEmpty
          action={
            <Button onClick={() => setEditor({ mode: 'create' })} size="sm">
              {c.newCron}
            </Button>
          }
          description={c.emptyDescNew}
          icon="watch"
          title={c.emptyTitleNew}
        />
      ) : (
        <>
          <PanelHeader subtitle={c.count(totalCount)} title={c.title} />
          <PanelBody>
            <PanelList
              onSearchChange={setQuery}
              searchHints={jobs
                .map(jobTitle)
                .filter(Boolean)
                .slice(0, 5)
                .map(title => t.common.tryHint(title))}
              searchLabel={c.search}
              searchPlaceholder={c.search}
              searchValue={query}
            >
              {visibleJobs.map(job => (
                <CronJobListRow
                  active={selectedJob?.id === job.id}
                  job={job}
                  key={job.id}
                  menu={
                    <PanelRowMenu
                      items={[
                        { icon: 'edit', label: c.edit, onSelect: () => setEditor({ mode: 'edit', job }) },
                        { icon: 'trash', label: t.common.delete, onSelect: () => setPendingDelete(job), tone: 'danger' }
                      ]}
                    />
                  }
                  onSelect={() => setSelectedJobId(job.id)}
                />
              ))}
              {visibleJobs.length === 0 && (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">{c.emptyTitleSearch}</p>
              )}
              <PanelAddButton label={c.newCron} onClick={() => setEditor({ mode: 'create' })} />
            </PanelList>

            {selectedJob ? (
              <CronJobDetail
                busy={busyJobId === selectedJob.id}
                c={c}
                job={selectedJob}
                onOpenSession={onOpenSession}
                onPauseResume={() => void handlePauseResume(selectedJob)}
                onStop={() => void handleStop(selectedJob)}
                onTrigger={() => void handleTrigger(selectedJob)}
              />
            ) : (
              <PanelEmpty description={c.emptyDescSearch} icon="search" />
            )}
          </PanelBody>
        </>
      )}

      <CronEditorDialog editor={editor} onClose={() => setEditor({ mode: 'closed' })} onSave={handleEditorSave} />

      <Dialog onOpenChange={open => !open && !deleting && setPendingDelete(null)} open={pendingDelete !== null}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{c.deleteTitle}</DialogTitle>
            <DialogDescription>
              {pendingDelete ? (
                <>
                  {c.deleteDescPrefix}
                  <span className="font-medium text-foreground">{truncate(jobTitle(pendingDelete), 60)}</span>
                  {c.deleteDescSuffix}
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button disabled={deleting} onClick={() => setPendingDelete(null)} variant="outline">
              {t.common.cancel}
            </Button>
            <Button disabled={deleting} onClick={() => void handleConfirmDelete()} variant="destructive">
              {deleting ? c.deleting : t.common.delete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  )
}

function CronJobListRow({
  active,
  job,
  menu,
  onSelect
}: {
  active: boolean
  job: CronJob
  menu?: React.ReactNode
  onSelect: () => void
}) {
  const state = jobState(job)

  return (
    <PanelListRow
      active={active}
      dotClassName={STATE_DOT[state] ?? 'bg-muted-foreground'}
      menu={menu}
      onSelect={onSelect}
      rowKey={job.id}
      title={jobTitle(job)}
    />
  )
}

function CronJobDetail({
  busy,
  c,
  job,
  onOpenSession,
  onPauseResume,
  onStop,
  onTrigger
}: {
  busy: boolean
  c: Translations['cron']
  job: CronJob
  onOpenSession?: (sessionId: string) => void
  onPauseResume: () => void
  onStop: () => void
  onTrigger: () => void
}) {
  const state = jobState(job)
  const isPaused = state === 'paused'
  const prompt = jobPrompt(job)
  // 后端没写这一格时是 undefined/null；只认「to 是个字符串」那一种形状，别把半截记录渲染成 `undefined · `。
  const delivery = job.last_delivery && typeof job.last_delivery.to === 'string' ? job.last_delivery : null

  return (
    <PanelDetail>
      <header className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-[0.95rem] font-semibold tracking-tight text-foreground">{jobTitle(job)}</h3>
            <PanelPill tone={STATE_TONE[state] ?? 'muted'}>{c.states[state] ?? state}</PanelPill>
            {job.no_agent ? <PanelPill tone="muted">{c.scriptBadge}</PanelPill> : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <PanelAction disabled={busy} icon={isPaused ? 'play' : 'debug-pause'} onClick={onPauseResume}>
              {isPaused ? c.resumeTitle : c.pauseTitle}
            </PanelAction>
            <PanelAction disabled={busy} icon="zap" onClick={onTrigger}>
              {c.triggerNow}
            </PanelAction>
            {job.running ? (
              <PanelAction disabled={busy || Boolean(job.cancel_requested)} icon="debug-stop" onClick={onStop}>
                {c.stopRun}
              </PanelAction>
            ) : null}
          </div>
        </div>

        <PanelMeta
          rows={[
            { label: c.frequencyLabel, value: jobScheduleDisplay(job) },
            ...(job.no_agent && asText(job.script)
              ? [{ label: c.scriptLabel, value: asText(job.script) }]
              : [{ label: c.recipientRowLabel, value: asText(job.recipient) || c.recipientRowUnset }]),
            { label: c.last.replace(/:$/, ''), value: formatTime(job.last_run_at) },
            { label: c.next.replace(/:$/, ''), value: formatTime(job.next_run_at) },
            {
              label: c.missedPolicyLabel,
              value:
                job.catch_up === false
                  ? `${c.missedSkip}${job.missed_runs ? ` · ${job.missed_runs}` : ''}`
                  : c.missedCatchUp
            },
            ...(delivery
              ? [{ label: c.deliveredRowLabel, value: `${delivery.to} · ${formatTime(delivery.at)}` }]
              : [])
          ]}
        />

        {job.last_error ? (
          <ErrorCard
            action={{ label: c.triggerNow, onClick: onTrigger }}
            detail={job.last_error}
            severity="error"
            title={c.lastErrorTitle}
          />
        ) : null}

        <CronJobOutputLine jobId={job.id} />
      </header>

      {prompt ? (
        <section className="space-y-1.5">
          <PanelSectionLabel>{c.promptLabel}</PanelSectionLabel>
          <PanelBlock>{prompt}</PanelBlock>
        </section>
      ) : null}

      <CronJobRuns c={c} jobId={job.id} onOpenSession={onOpenSession} />
    </PanelDetail>
  )
}

function formatRunTime(seconds?: null | number): string {
  if (!seconds) {
    return '—'
  }

  const date = new Date(seconds * 1000)

  return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString()
}

// Runs are produced by the background scheduler tick (no UI signal), so poll
// while the panel is open + on tab re-focus so a fired run shows up within a few
// seconds instead of waiting for a reload.
const RUNS_POLL_INTERVAL_MS = 8000

/**
 * 最近一次运行「说了什么」— 不是一句「跑过了」（WP-CRON-OUTPUT-VISIBLE）。
 *
 * 20:00 那条晚报真的跑了、真的没发出去，而那一句错只存在于 `cron/output/*.md` 里，
 * 桌面上只看得见一个时间戳（裁定 94：只在日志里＝还没被看见）。判读不在这里做：
 * 状态由 `cron/jobs.py` 从调度器自己写的标记派生，这一档只翻成颜色。
 */
function CronJobOutputLine({ jobId }: { jobId: string }) {
  const { locale } = useI18n()
  const [entry, setEntry] = useState<null | Parameters<typeof cronOutputView>[0]>(null)
  const language = String(locale).toLowerCase().startsWith('zh') ? 'zh' : 'en'

  useEffect(() => {
    let cancelled = false

    getCronJobOutput(jobId, 1)
      .then(result => {
        if (!cancelled) {
          setEntry(result[0] ?? null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEntry(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [jobId])

  const view = cronOutputView(entry, language)

  const toneClass = {
    bad: 'text-destructive',
    good: 'text-muted-foreground',
    muted: 'text-muted-foreground',
    warn: 'text-amber-600'
  }[view.tone]

  if (!entry) {
    return null
  }

  return (
    <div className="space-y-1 rounded bg-muted/40 p-2 text-[0.7rem]">
      <span className={toneClass} data-testid="cron-output-status" data-tone={view.tone}>
        {view.label}
        {view.file ? ` · ${view.file}` : ''}
      </span>
      {view.body ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-muted-foreground">
            {view.truncated ? `${view.charsTotal} chars ·` : ''}
            {view.body.split('\n').find(Boolean)?.slice(0, 72) ?? ''}
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[0.68rem]">{view.body}</pre>
        </details>
      ) : null}
    </div>
  )
}

function CronJobRuns({
  c,
  jobId,
  onOpenSession
}: {
  c: Translations['cron']
  jobId: string
  onOpenSession?: (sessionId: string) => void
}) {
  const [runs, setRuns] = useState<null | SessionInfo[]>(null)

  useEffect(() => {
    let cancelled = false

    const load = () =>
      getCronJobRuns(jobId)
        .then(result => {
          if (!cancelled) {
            setRuns(result)
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRuns(prev => prev ?? [])
          }
        })

    void load()

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load()
      }
    }, RUNS_POLL_INTERVAL_MS)

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void load()
      }
    }

    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [jobId])

  return (
    <div>
      <PanelSectionLabel className="mb-1.5">
        {c.runHistory}
        {runs && runs.length > 0 ? ` · ${runs.length}` : ''}
      </PanelSectionLabel>
      {runs === null ? (
        <div className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
          <Codicon name="loading" size="0.75rem" spinning />
        </div>
      ) : runs.length === 0 ? (
        <div className="py-1 text-xs text-muted-foreground">{c.noRuns}</div>
      ) : (
        <div className="flex flex-col gap-px">
          {runs.map(run => (
            <button
              className="row-hover flex items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              key={run.id}
              onClick={() => onOpenSession?.(run.id)}
              type="button"
            >
              <span className="truncate text-foreground/85">{run.title?.trim() || run.preview?.trim() || run.id}</span>
              <span className="shrink-0 text-[0.62rem] text-muted-foreground/55 tabular-nums">
                {formatRunTime(run.last_active || run.started_at)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function CronEditorDialog({
  editor,
  onClose,
  onSave
}: {
  editor: EditorState
  onClose: () => void
  onSave: (values: EditorValues) => Promise<void>
}) {
  const { locale, t } = useI18n()
  const c = t.cron
  const isZh = String(locale).toLowerCase().startsWith('zh')
  const open = editor.mode !== 'closed'
  const isEdit = editor.mode === 'edit'
  const initial = isEdit ? editor.job : null

  const [name, setName] = useState('')
  const [noAgent, setNoAgent] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [scriptName, setScriptName] = useState('')
  const [scriptContent, setScriptContent] = useState('')
  const [availableScripts, setAvailableScripts] = useState<string[]>([])
  const [draft, setDraft] = useState<ScheduleDraft>(() => defaultScheduleDraft())
  const [recipient, setRecipient] = useState(RECIPIENT_NONE)
  const [catchUp, setCatchUp] = useState(true)
  const [graceMinutes, setGraceMinutes] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const rosterAgents = useStore($consoleAgents)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<null | string>(null)

  const defaultAgentId = useMemo(() => {
    const options = recipientOptions(rosterAgents)

    return options[0]?.id ?? RECIPIENT_NONE
  }, [rosterAgents])

  useEffect(() => {
    if (!open) {
      return
    }

    const initScript = initial ? asText(initial.script).trim() : ''
    const initNoAgent = Boolean(initial && (initial.no_agent || (initScript && !jobPrompt(initial))))
    setName(initial ? jobName(initial) : '')
    setNoAgent(initNoAgent)
    setPrompt(initial ? jobPrompt(initial) : '')
    setScriptName(initScript)
    setScriptContent('')
    setDraft(initial ? parseScheduleToDraft(jobScheduleExpr(initial)) : defaultScheduleDraft())

    void getCronScripts(initNoAgent && initScript ? initScript : undefined)
      .then(res => {
        setAvailableScripts(res.scripts ?? [])

        if (typeof res.content === 'string') {
          setScriptContent(res.content)
        }
      })
      .catch(() => {
        setAvailableScripts([])
      })
    const initRecipient = initial ? recipientInitialValue(initial.recipient) : defaultAgentId
    setRecipient(initRecipient)
    setCatchUp(initial ? initial.catch_up !== false : true)
    setGraceMinutes(initial && initial.grace_minutes != null ? String(initial.grace_minutes) : '')
    setShowAdvanced(Boolean(initial && (initial.catch_up === false || initial.grace_minutes != null)))
    setError(null)
    setSaving(false)

    if ($consoleAgents.get().length === 0) {
      void refreshConsoleAgents()
    }
  }, [defaultAgentId, initial, open])

  // Auto-select the first available Agent (conductor) once the roster finishes loading on create.
  useEffect(() => {
    if (open && !isEdit && !recipient && defaultAgentId) {
      setRecipient(defaultAgentId)
    }
  }, [defaultAgentId, isEdit, open, recipient])

  const recipientChoices = useMemo(() => {
    const options = recipientOptions(rosterAgents)

    if (recipient && !options.some(option => option.id === recipient)) {
      return [{ id: recipient, name: `${recipient} · ${c.recipientNotInRoster}` }, ...options]
    }

    return options
  }, [c.recipientNotInRoster, recipient, rosterAgents])

  const computedSchedule = useMemo(() => buildScheduleFromDraft(draft), [draft])

  const modeButtons: Array<{ mode: Exclude<ScheduleMode, 'raw'>; label: string }> = useMemo(
    () => [
      { mode: 'once', label: isZh ? '单次' : 'Once' },
      { mode: 'daily', label: c.scheduleLabels.daily ?? (isZh ? '每天' : 'Daily') },
      { mode: 'weekly', label: c.scheduleLabels.weekly ?? (isZh ? '每周' : 'Weekly') },
      { mode: 'monthly', label: c.scheduleLabels.monthly ?? (isZh ? '每月' : 'Monthly') },
      { mode: 'interval', label: isZh ? '间隔' : 'Interval' }
    ],
    [c.scheduleLabels.daily, c.scheduleLabels.monthly, c.scheduleLabels.weekly, isZh]
  )

  function setMode(nextMode: ScheduleMode) {
    setError(null)
    setDraft(prev => ({
      ...prev,
      mode: nextMode,
      raw: nextMode === 'raw' ? buildScheduleFromDraft(prev) : prev.raw
    }))
  }

  function toggleWeekday(day: number) {
    setDraft(prev => {
      const has = prev.weekdays.includes(day)
      const next = has ? prev.weekdays.filter(d => d !== day) : [...prev.weekdays, day]

      return { ...prev, weekdays: next.length > 0 ? next : [day] }
    })
  }

  function handlePickExistingScript(picked: string) {
    setScriptName(picked)
    void getCronScripts(picked)
      .then(res => {
        if (typeof res.content === 'string') {
          setScriptContent(res.content)
        }
      })
      .catch(() => {})
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const trimmedPrompt = prompt.trim()
    const trimmedScript = scriptName.trim()
    const trimmedSchedule = computedSchedule.trim()

    if (noAgent) {
      if (!trimmedScript || !scriptContent.trim() || !trimmedSchedule) {
        setError(c.scriptRequired)

        return
      }
    } else if (!trimmedPrompt || !trimmedSchedule) {
      setError(c.promptScheduleRequired)

      return
    }

    setSaving(true)
    setError(null)

    try {
      await onSave({
        catchUp,
        deliver: DEFAULT_DELIVER,
        graceMinutes,
        name: name.trim(),
        noAgent,
        prompt: trimmedPrompt,
        recipient,
        schedule: trimmedSchedule,
        script: trimmedScript,
        scriptContent
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : c.failedSave)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog onOpenChange={value => !value && !saving && onClose()} open={open}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlarmClock aria-hidden className="size-4 text-muted-foreground" />
            <span>{isEdit ? c.editTitle : c.createTitle}</span>
          </DialogTitle>
        </DialogHeader>

        <form className="grid gap-3.5" onSubmit={handleSubmit}>
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg bg-(--ui-bg-quinary)/70 p-0.5">
              <button
                aria-pressed={!noAgent}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  !noAgent
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => {
                  setNoAgent(false)
                  setError(null)
                }}
                title={c.modeAgent}
                type="button"
              >
                <Sparkles className="size-3.5" />
                <span>{c.modeAgent}</span>
              </button>
              <button
                aria-pressed={noAgent}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  noAgent
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => {
                  setNoAgent(true)
                  setError(null)
                }}
                title={c.modeScript}
                type="button"
              >
                <Terminal className="size-3.5" />
                <span>{c.modeScript}</span>
              </button>
            </div>
          </div>

          <div className={cn('grid items-end gap-2.5', noAgent ? 'grid-cols-1' : 'grid-cols-[1fr_auto]')}>
            <Field htmlFor="cron-name" label={c.nameLabel} optional optionalLabel={c.optional}>
              <Input
                autoFocus
                id="cron-name"
                onChange={event => setName(event.target.value)}
                placeholder={c.namePlaceholder}
                value={name}
              />
            </Field>

            {!noAgent ? (
              <Field htmlFor="cron-recipient" label={c.recipientRowLabel}>
                <Select onValueChange={setRecipient} value={recipient}>
                  <SelectTrigger
                    className="h-9 min-w-36 rounded-md"
                    id="cron-recipient"
                    title={c.recipientLabel}
                  >
                    <SelectValue placeholder={c.recipientRowUnset} />
                  </SelectTrigger>
                  <SelectContent>
                    {recipientChoices.map(option => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </div>

          {noAgent ? (
            <div className="grid gap-2.5">
              <div className={cn('grid items-end gap-2', availableScripts.length > 0 ? 'grid-cols-[1fr_auto]' : 'grid-cols-1')}>
                <Field htmlFor="cron-script-name" label={c.scriptLabel}>
                  <Input
                    className="font-mono text-xs"
                    id="cron-script-name"
                    onChange={event => setScriptName(event.target.value)}
                    placeholder={c.scriptPlaceholder}
                    value={scriptName}
                  />
                </Field>
                {availableScripts.length > 0 ? (
                  <Select onValueChange={handlePickExistingScript} value="">
                    <SelectTrigger className="h-9 w-36 text-xs" title={c.scriptExistingPlaceholder}>
                      <SelectValue placeholder={c.scriptExistingPlaceholder} />
                    </SelectTrigger>
                    <SelectContent>
                      {availableScripts.map(item => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </div>
              <Field htmlFor="cron-script-content" label={c.scriptContentLabel}>
                <Textarea
                  className="min-h-24 resize-y font-mono text-xs"
                  id="cron-script-content"
                  onChange={event => setScriptContent(event.target.value)}
                  placeholder={c.scriptContentPlaceholder}
                  value={scriptContent}
                />
              </Field>
            </div>
          ) : (
            <Field htmlFor="cron-prompt" label={c.promptLabel}>
              <Textarea
                className="min-h-20 resize-y"
                id="cron-prompt"
                onChange={event => setPrompt(event.target.value)}
                placeholder={c.promptPlaceholder}
                value={prompt}
              />
            </Field>
          )}

          {/* 2-DOF Schedule Builder: (1) Frequency pills + (2) Time picker */}
          <div className="grid gap-2.5 rounded-lg bg-(--ui-bg-quinary)/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center gap-1">
                {modeButtons.map(btn => (
                  <button
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      draft.mode === btn.mode
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                    key={btn.mode}
                    onClick={() => setMode(btn.mode)}
                    type="button"
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  aria-pressed={draft.mode === 'raw'}
                  className={cn(
                    'grid size-7 place-items-center rounded-md transition-colors',
                    draft.mode === 'raw'
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  onClick={() => setMode(draft.mode === 'raw' ? 'daily' : 'raw')}
                  title={c.customScheduleLabel}
                  type="button"
                >
                  <Terminal className="size-3.5" />
                </button>
                <button
                  aria-expanded={showAdvanced}
                  className={cn(
                    'grid size-7 place-items-center rounded-md transition-colors',
                    showAdvanced
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  onClick={() => setShowAdvanced(v => !v)}
                  title={`${c.catchUpLabel} · ${c.graceLabel}`}
                  type="button"
                >
                  <SlidersHorizontal className="size-3.5" />
                </button>
              </div>
            </div>

            {draft.mode === 'raw' ? (
              <Input
                className="h-8 font-mono text-xs"
                id="cron-schedule"
                onChange={event => setDraft(prev => ({ ...prev, raw: event.target.value }))}
                placeholder={c.customPlaceholder}
                title={c.customHint}
                value={draft.raw}
              />
            ) : draft.mode === 'interval' ? (
              <div className="flex items-center gap-2">
                <Clock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <Input
                  className="h-8 w-20 text-center font-mono text-xs"
                  inputMode="numeric"
                  min={1}
                  onChange={event => {
                    const n = Number(event.target.value.replace(/[^0-9]/g, ''))
                    setDraft(prev => ({ ...prev, intervalValue: n || 1 }))
                  }}
                  type="number"
                  value={draft.intervalValue}
                />
                <Select
                  onValueChange={val => setDraft(prev => ({ ...prev, intervalUnit: val as IntervalUnit }))}
                  value={draft.intervalUnit}
                >
                  <SelectTrigger className="h-8 w-24 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="m">{isZh ? '分钟' : 'min'}</SelectItem>
                    <SelectItem value="h">{isZh ? '小时' : 'hr'}</SelectItem>
                  </SelectContent>
                </Select>
                <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">{computedSchedule}</span>
              </div>
            ) : (
              <div className="grid gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {draft.mode === 'once' && (
                    <div className="flex items-center gap-1.5">
                      <Calendar aria-hidden className="size-3.5 text-muted-foreground" />
                      <Input
                        className="h-8 w-36 font-mono text-xs"
                        onChange={event => setDraft(prev => ({ ...prev, date: event.target.value }))}
                        type="date"
                        value={draft.date}
                      />
                    </div>
                  )}
                  {draft.mode === 'monthly' && (
                    <div className="flex items-center gap-1.5">
                      <Calendar aria-hidden className="size-3.5 text-muted-foreground" />
                      <Input
                        className="h-8 w-16 text-center font-mono text-xs"
                        max={31}
                        min={1}
                        onChange={event => {
                          const n = Math.min(31, Math.max(1, Number(event.target.value) || 1))
                          setDraft(prev => ({ ...prev, monthDay: n }))
                        }}
                        title={isZh ? '每月几号 (1-31)' : 'Day of month (1-31)'}
                        type="number"
                        value={draft.monthDay}
                      />
                      <span className="text-xs text-muted-foreground">{isZh ? '日' : ''}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <Clock aria-hidden className="size-3.5 text-muted-foreground" />
                    <Input
                      className="h-8 w-28 font-mono text-xs"
                      onChange={event => setDraft(prev => ({ ...prev, time: event.target.value }))}
                      type="time"
                      value={draft.time}
                    />
                  </div>
                  <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground">{computedSchedule}</span>
                </div>

                {draft.mode === 'weekly' && (
                  <div className="flex items-center gap-1">
                    {WEEKDAY_ORDER.map(day => {
                      const active = draft.weekdays.includes(day)
                      const key = day === 7 ? '0' : String(day)
                      const label = (c.days[key] ?? String(day)).replace(/^周/, '')

                      return (
                        <button
                          aria-pressed={active}
                          className={cn(
                            'grid size-7 place-items-center rounded-md text-xs font-medium transition-colors',
                            active
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground'
                          )}
                          key={day}
                          onClick={() => toggleWeekday(day)}
                          title={c.days[key]}
                          type="button"
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {showAdvanced && (
              <div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-2.5">
                <div className="flex items-center justify-between gap-2" title={c.catchUpHint}>
                  <label className="text-xs text-muted-foreground" htmlFor="cron-catch-up">
                    {c.catchUpLabel}
                  </label>
                  <Switch checked={catchUp} id="cron-catch-up" onCheckedChange={setCatchUp} />
                </div>
                <div className="flex items-center gap-2" title={c.graceHint}>
                  <label className="shrink-0 text-xs text-muted-foreground" htmlFor="cron-grace">
                    {c.graceLabel}
                  </label>
                  <Input
                    className="h-7 font-mono text-xs"
                    id="cron-grace"
                    inputMode="numeric"
                    onChange={event => setGraceMinutes(event.target.value.replace(/[^0-9]/g, ''))}
                    placeholder={c.gracePlaceholder}
                    value={graceMinutes}
                  />
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <DialogFooter>
            <Button disabled={saving} onClick={onClose} type="button" variant="outline">
              {t.common.cancel}
            </Button>
            <Button disabled={saving} type="submit">
              {saving ? t.common.saving : isEdit ? c.saveChanges : c.createAction}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({
  children,
  htmlFor,
  label,
  optional,
  optionalLabel
}: {
  children: React.ReactNode
  htmlFor: string
  label: string
  optional?: boolean
  optionalLabel?: string
}) {
  return (
    <div className="grid gap-1.5">
      <label className="flex items-baseline gap-2 text-xs font-medium text-foreground" htmlFor={htmlFor}>
        {label}
        {optional && <span className="text-[0.65rem] font-normal text-muted-foreground">{optionalLabel}</span>}
      </label>
      {children}
    </div>
  )
}

type EditorState = { mode: 'closed' } | { mode: 'create' } | { job: CronJob; mode: 'edit' }

interface EditorValues {
  deliver: string
  name: string
  noAgent: boolean
  prompt: string
  script: string
  scriptContent: string
  catchUp: boolean
  graceMinutes: string
  recipient: string
  schedule: string
}
