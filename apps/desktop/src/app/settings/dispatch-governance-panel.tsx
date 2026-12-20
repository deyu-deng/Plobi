import { useCallback, useEffect, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { relativeTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { notify, notifyError } from '@/store/notifications'

import { ListRow, SettingsGroup } from './primitives'

type AcceptMode = 'off' | 'observe' | 'auto'
type ConsoleTab = 'tickets' | 'decisions' | 'lessons'

interface DispatchPolicy {
  accept_mode: AcceptMode
  policy_version: string
  reserve_human_slot: boolean
  max_concurrent_workers: number
  updated_at: number
}

interface DispatchTicketRow {
  id: string
  goal: string
  leg: string
  router_role?: string
  worker_role?: string
  worker_id?: string
  parent_agent: string
  policy_version: string
  revoke_reason: string
  status: string
  triggered_by: string
  subscriptions: string[]
  latest_report?: {
    state: string
    note: string
    who: string
    at_ms: number
  } | null
  created_at: number
  updated_at: number
}

interface DecisionRow {
  id: string
  ticket_id: string
  kind: string
  comment: string
  actor: string
  at_ms: number
}

interface LessonRow {
  id: string
  status: string
  scope: string
  rule: string
  question: string
  user_words: string
  evidence: string
  updated_at: number
}

interface DispatchHierarchyCounts {
  conductor_to_principal: number
  principal_to_virtuoso: number
  principal_to_guest: number
}

interface DispatchOverview {
  policy: DispatchPolicy
  counts: {
    total_tickets: number
    escalations: number
    decisions: number
    proposed_lessons: number
    approved_lessons: number
    by_status: Record<string, number>
    hierarchy?: DispatchHierarchyCounts
  }
  tickets: DispatchTicketRow[]
  decisions: DecisionRow[]
  lessons: LessonRow[]
}

const EMPTY_OVERVIEW: DispatchOverview = {
  policy: {
    accept_mode: 'observe',
    policy_version: 'v1',
    reserve_human_slot: true,
    max_concurrent_workers: 3,
    updated_at: 0
  },
  counts: {
    total_tickets: 0,
    escalations: 0,
    decisions: 0,
    proposed_lessons: 0,
    approved_lessons: 0,
    by_status: {},
    hierarchy: {
      conductor_to_principal: 0,
      principal_to_virtuoso: 0,
      principal_to_guest: 0
    }
  },
  tickets: [],
  decisions: [],
  lessons: []
}

type LayerFilter = 'all' | 'conductor->principal' | 'principal->virtuoso' | 'principal->guest'

function roleLabel(role: string | undefined, isZh: boolean): string {
  switch (role) {
    case 'conductor':
      return isZh ? '指挥' : 'Conductor'

    case 'principal':
      return isZh ? '首席' : 'Principal'

    case 'virtuoso':
      return isZh ? '名手' : 'Virtuoso'

    case 'guest':
      return isZh ? '客席' : 'Guest'

    default:
      return role || (isZh ? '未知' : 'unknown')
  }
}

function ticketLayerKey(ticket: DispatchTicketRow): string {
  const r = ticket.router_role || 'conductor'
  const w = ticket.worker_role || (r === 'principal' ? 'virtuoso' : 'principal')

  return `${r}->${w}`
}

function statusBadgeVariant(status: string): 'default' | 'muted' | 'warn' | 'outline' | 'destructive' {
  switch (status) {
    case 'active':

    case 'approved':
      return 'default'

    case 'failed':

    case 'revoked':

    case 'rejected':
      return 'destructive'

    case 'observed':

    case 'proposed':

    case 'waiting':

    case 'blocked':
      return 'warn'

    default:
      return 'outline'
  }
}

export function DispatchGovernancePanel() {
  const { locale } = useI18n()
  const isZh = locale.startsWith('zh')
  const [data, setData] = useState<DispatchOverview>(EMPTY_OVERVIEW)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<ConsoleTab>('tickets')
  const [layerFilter, setLayerFilter] = useState<LayerFilter>('all')
  const [newRuleScope, setNewRuleScope] = useState('')
  const [newRuleText, setNewRuleText] = useState('')
  const [addingRule, setAddingRule] = useState(false)

  const load = useCallback(async () => {
    try {
      const resp = await window.plobiDesktop.api<{
        data?: DispatchOverview
        error?: string
        ok: boolean
      }>({ path: '/api/dispatch/overview' })

      if (resp?.ok && resp.data) {
        setData(resp.data)
      }
    } catch {
      // Keep previous snapshot silently; user can retry via refresh button.
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()

    const timer = setInterval(() => {
      void load()
    }, 5000)

    return () => clearInterval(timer)
  }, [load])

  const updatePolicy = async (patch: Partial<Pick<DispatchPolicy, 'accept_mode' | 'reserve_human_slot' | 'max_concurrent_workers'>>) => {
    setBusy(true)

    try {
      const resp = await window.plobiDesktop.api<{ ok: boolean; error?: string }>({
        method: 'PUT',
        path: '/api/dispatch/policy',
        body: patch
      })

      if (!resp?.ok) {
        throw new Error(resp?.error || 'failed')
      }

      await load()
    } catch (err) {
      notifyError(err, isZh ? '更新调度策略失败' : 'Failed to update dispatch policy')
    } finally {
      setBusy(false)
    }
  }

  const decideTicket = async (id: string, kind: 'accept' | 'reject' | 'revoke') => {
    setBusy(true)

    try {
      const path =
        kind === 'revoke'
          ? `/api/tickets/${encodeURIComponent(id)}/revoke`
          : `/api/tickets/${encodeURIComponent(id)}/decision`

      const body = kind === 'revoke' ? { reason: 'revoked from governance console' } : { kind, comment: '' }

      const resp = await window.plobiDesktop.api<{ ok: boolean; error?: string }>({
        method: 'POST',
        path,
        body
      })

      if (!resp?.ok) {
        throw new Error(resp?.error || 'failed')
      }

      await load()
    } catch (err) {
      notifyError(err, isZh ? '工单操作失败' : 'Ticket action failed')
    } finally {
      setBusy(false)
    }
  }

  const decideLesson = async (id: string, action: 'approve' | 'reject' | 'revoke') => {
    setBusy(true)

    try {
      const resp = await window.plobiDesktop.api<{ ok: boolean; error?: string }>({
        method: 'POST',
        path: `/api/lessons/${encodeURIComponent(id)}/${action}`
      })

      if (!resp?.ok) {
        throw new Error(resp?.error || 'failed')
      }

      await load()
    } catch (err) {
      notifyError(err, isZh ? '规则操作失败' : 'Rule action failed')
    } finally {
      setBusy(false)
    }
  }

  const createLesson = async () => {
    if (!newRuleText.trim()) {
      return
    }

    setBusy(true)

    try {
      const resp = await window.plobiDesktop.api<{ ok: boolean; error?: string }>({
        method: 'POST',
        path: '/api/lessons',
        body: {
          scope: newRuleScope.trim() || 'global',
          rule: newRuleText.trim()
        }
      })

      if (!resp?.ok) {
        throw new Error(resp?.error || 'failed')
      }

      setNewRuleScope('')
      setNewRuleText('')
      setAddingRule(false)
      await load()
      notify({
        kind: 'success',
        message: '',
        title: isZh ? '已新增待审规则' : 'Proposed new rule'
      })
    } catch (err) {
      notifyError(err, isZh ? '创建规则失败' : 'Failed to create rule')
    } finally {
      setBusy(false)
    }
  }

  const policy = data.policy

  return (
    <SettingsGroup
      title={isZh ? 'SuperAgent 调度与裁决台' : 'SuperAgent dispatch & governance'}
    >
      <ListRow
        action={
          <div className="flex items-center gap-2">
            <Badge className="font-mono text-[11px]" variant="outline">
              {policy.policy_version}
            </Badge>
            <select
              aria-label={isZh ? '推断事件接单模式' : 'Accept mode for inferred triggers'}
              className="h-8 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2.5 text-[13px] text-foreground outline-none focus:border-primary"
              disabled={busy}
              onChange={event => void updatePolicy({ accept_mode: event.target.value as AcceptMode })}
              value={policy.accept_mode}
            >
              <option value="off">{isZh ? '关闭 (off)' : 'Off'}</option>
              <option value="observe">{isZh ? '仅观察 (observe)' : 'Observe (recommended)'}</option>
              <option value="auto">{isZh ? '自动接单 (auto)' : 'Auto (matched rules)'}</option>
            </select>
          </div>
        }
        description={
          isZh
            ? '显式请求始终接单；推断事件（Webhook/CI/群消息）按此策略决定是否建单执行。'
            : 'Explicit requests always run; inferred triggers follow this policy (DeepSeek SuperAgent accept mode).'
        }
        title={isZh ? '推断事件接单模式' : 'Accept mode'}
      />

      <ListRow
        action={
          <Switch
            aria-label={isZh ? '为人类消息预留独立槽位' : 'Reserve extra slot for human messages'}
            checked={policy.reserve_human_slot}
            disabled={busy}
            onCheckedChange={checked => void updatePolicy({ reserve_human_slot: checked })}
          />
        }
        description={
          isZh
            ? '即使后台队列跑满，仍保留 1 个专属槽位保证你的审批和消息不被阻塞。'
            : 'Keep 1 dedicated slot open so human replies and approvals never stall behind background queues.'
        }
        title={isZh ? '预留人类专属槽位' : 'Reserved human slot'}
      />

      {/* 两层嵌套层级映射 (Router → Worker) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/40 py-2.5 text-[11px]">
        <span className="text-(--ui-text-tertiary)">
          {isZh ? '调度层级' : 'Hierarchy'}
        </span>
        <button
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition-colors',
            layerFilter === 'all'
              ? 'border-border bg-(--ui-control-hover-background) text-foreground'
              : 'border-border/50 text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
          )}
          onClick={() => setLayerFilter('all')}
          type="button"
        >
          <span>{isZh ? '全部' : 'All'}</span>
          <span className="tabular-nums text-(--ui-text-tertiary)">{data.counts.total_tickets}</span>
        </button>
        <button
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition-colors',
            layerFilter === 'conductor->principal'
              ? 'border-border bg-(--ui-control-hover-background) text-foreground'
              : 'border-border/50 text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
          )}
          onClick={() => setLayerFilter('conductor->principal')}
          type="button"
        >
          <span>{isZh ? '指挥 → 首席' : 'Conductor → Principal'}</span>
          <span className="tabular-nums text-(--ui-text-tertiary)">
            {data.counts.hierarchy?.conductor_to_principal ?? 0}
          </span>
        </button>
        <button
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition-colors',
            layerFilter === 'principal->virtuoso'
              ? 'border-border bg-(--ui-control-hover-background) text-foreground'
              : 'border-border/50 text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
          )}
          onClick={() => setLayerFilter('principal->virtuoso')}
          type="button"
        >
          <span>{isZh ? '首席 → 名手' : 'Principal → Virtuoso'}</span>
          <span className="tabular-nums text-(--ui-text-tertiary)">
            {data.counts.hierarchy?.principal_to_virtuoso ?? 0}
          </span>
        </button>
        <button
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition-colors',
            layerFilter === 'principal->guest'
              ? 'border-border bg-(--ui-control-hover-background) text-foreground'
              : 'border-border/50 text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
          )}
          onClick={() => setLayerFilter('principal->guest')}
          type="button"
        >
          <span>{isZh ? '首席 → 客席' : 'Principal → Guest'}</span>
          <span className="tabular-nums text-(--ui-text-tertiary)">
            {data.counts.hierarchy?.principal_to_guest ?? 0}
          </span>
        </button>
      </div>

      {/* 统计与 Tab 切换 */}
      <div className="space-y-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              tab === 'tickets'
                ? 'bg-(--ui-control-hover-background) text-foreground'
                : 'text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
            )}
            onClick={() => setTab('tickets')}
            type="button"
          >
            <Codicon name="tasklist" size="0.8rem" />
            <span>{isZh ? '工单与升级' : 'Tickets'}</span>
            <span className="tabular-nums text-(--ui-text-tertiary)">{data.counts.total_tickets}</span>
          </button>

          <button
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              tab === 'decisions'
                ? 'bg-(--ui-control-hover-background) text-foreground'
                : 'text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
            )}
            onClick={() => setTab('decisions')}
            type="button"
          >
            <Codicon name="history" size="0.8rem" />
            <span>{isZh ? '裁决账本' : 'Decisions'}</span>
            <span className="tabular-nums text-(--ui-text-tertiary)">{data.counts.decisions}</span>
          </button>

          <button
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              tab === 'lessons'
                ? 'bg-(--ui-control-hover-background) text-foreground'
                : 'text-(--ui-text-secondary) hover:bg-(--ui-row-hover-background)'
            )}
            onClick={() => setTab('lessons')}
            type="button"
          >
            <Codicon name="shield" size="0.8rem" />
            <span>{isZh ? '规则沉淀' : 'Lessons'}</span>
            <span className="tabular-nums text-(--ui-text-tertiary)">
              {data.counts.approved_lessons}/{data.lessons.length}
            </span>
          </button>

          <div className="ml-auto flex items-center gap-1">
            {tab === 'lessons' ? (
              <Button
                disabled={busy}
                onClick={() => setAddingRule(prev => !prev)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Codicon name="add" size="0.78rem" />
                <span>{isZh ? '新增规则' : 'Add rule'}</span>
              </Button>
            ) : null}
            <Button
              aria-label={isZh ? '刷新调度台' : 'Refresh governance console'}
              className="size-7 p-0"
              disabled={busy}
              onClick={() => void load()}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <Codicon name="refresh" size="0.8rem" spinning={loading} />
            </Button>
          </div>
        </div>

        {/* Tickets 视图 */}
        {tab === 'tickets' ? (() => {
          const filteredTickets =
            layerFilter === 'all'
              ? data.tickets
              : data.tickets.filter(t => ticketLayerKey(t) === layerFilter)

          return filteredTickets.length === 0 ? (
            <div className="rounded-lg border border-dashed border-(--ui-stroke-tertiary) px-3 py-5 text-center text-xs text-(--ui-text-tertiary)">
              {isZh
                ? '当前没有委派工单。外部触发事件或 Agent 上报升级后会在这里统一流转。'
                : 'No dispatch tickets yet. External triggers and escalations appear here.'}
            </div>
          ) : (
            <div className="divide-y divide-border/50 rounded-lg border border-border/60">
              {filteredTickets.map(ticket => {
                const canDecide = !['done', 'revoked'].includes(ticket.status)
                const rRole = ticket.router_role || 'conductor'
                const wRole = ticket.worker_role || (rRole === 'principal' ? 'virtuoso' : 'principal')

                return (
                  <div className="flex flex-col gap-1.5 px-3 py-2.5 text-xs" key={ticket.id}>
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{ticket.goal}</span>
                          <Badge className="text-[10px]" variant={statusBadgeVariant(ticket.status)}>
                            {ticket.status}
                          </Badge>
                          <Badge className="text-[10px] font-normal" variant="muted">
                            {roleLabel(rRole, isZh)} → {roleLabel(wRole, isZh)}
                            {ticket.worker_id ? ` (${ticket.worker_id})` : ''}
                          </Badge>
                          <span className="font-mono text-[10px] text-(--ui-text-tertiary)">
                            {ticket.triggered_by} · {ticket.policy_version || 'v1'}
                          </span>
                        </div>
                        {ticket.latest_report?.note ? (
                          <p className="mt-1 text-[11px] text-(--ui-text-secondary)">
                            [{ticket.latest_report.state}] {ticket.latest_report.note}
                          </p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-(--ui-text-tertiary)">
                          <span className="font-mono">{ticket.id}</span>
                          {ticket.parent_agent ? <span>@{ticket.parent_agent}</span> : null}
                          {ticket.subscriptions.length > 0 ? (
                            <span>
                              {isZh ? '订阅' : 'sub'}: {ticket.subscriptions.join(', ')}
                            </span>
                          ) : null}
                          {ticket.updated_at ? <span>{relativeTime(ticket.updated_at * 1000)}</span> : null}
                        </div>
                      </div>
                      {canDecide ? (
                        <div className="flex shrink-0 items-center gap-1">
                          {ticket.status === 'observed' || ticket.status === 'queued' ? (
                            <Button
                              disabled={busy}
                              onClick={() => void decideTicket(ticket.id, 'accept')}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              {isZh ? '接单' : 'Accept'}
                            </Button>
                          ) : null}
                          <Button
                            disabled={busy}
                            onClick={() => void decideTicket(ticket.id, 'revoke')}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            {isZh ? '撤销' : 'Revoke'}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })() : null}

        {/* Decisions 账本视图 */}
        {tab === 'decisions' ? (
          data.decisions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-(--ui-stroke-tertiary) px-3 py-5 text-center text-xs text-(--ui-text-tertiary)">
              {isZh ? '暂无人工裁决记录。' : 'No human decisions recorded yet.'}
            </div>
          ) : (
            <div className="divide-y divide-border/50 rounded-lg border border-border/60">
              {data.decisions.map(dec => (
                <div className="flex items-center gap-2 px-3 py-2 text-xs" key={dec.id}>
                  <Badge className="shrink-0 text-[10px]" variant="outline">
                    {dec.kind}
                  </Badge>
                  <span className="font-mono text-[11px] text-(--ui-text-secondary)">{dec.ticket_id}</span>
                  {dec.comment ? <span className="min-w-0 flex-1 truncate text-foreground">{dec.comment}</span> : <span className="flex-1" />}
                  <span className="shrink-0 text-[10px] text-(--ui-text-tertiary)">
                    {dec.actor} · {dec.at_ms ? relativeTime(dec.at_ms) : ''}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : null}

        {/* Lessons 规则沉淀视图 */}
        {tab === 'lessons' ? (
          <div className="space-y-2">
            {addingRule ? (
              <div className="flex flex-col gap-2 rounded-lg bg-(--ui-control-hover-background)/40 p-2.5 ring-1 ring-(--ui-stroke-secondary)">
                <input
                  className="h-8 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2.5 text-xs text-foreground outline-none focus:border-primary"
                  onChange={event => setNewRuleScope(event.target.value)}
                  placeholder={isZh ? '作用域，例如 github:ci 或 global' : 'Scope, e.g. github:ci or global'}
                  type="text"
                  value={newRuleScope}
                />
                <div className="flex items-center gap-2">
                  <input
                    className="h-8 min-w-0 flex-1 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2.5 text-xs text-foreground outline-none focus:border-primary"
                    onChange={event => setNewRuleText(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        void createLesson()
                      }
                    }}
                    placeholder={isZh ? '规则内容，例如：单测失败自动建立诊断工单' : 'Rule statement'}
                    type="text"
                    value={newRuleText}
                  />
                  <Button disabled={busy || !newRuleText.trim()} onClick={() => void createLesson()} size="sm" type="button">
                    {isZh ? '提交' : 'Save'}
                  </Button>
                </div>
              </div>
            ) : null}

            {data.lessons.length === 0 ? (
              <div className="rounded-lg border border-dashed border-(--ui-stroke-tertiary) px-3 py-5 text-center text-xs text-(--ui-text-tertiary)">
                {isZh
                  ? '暂无授权规则。批准后的规则会在 auto 模式下自动接单匹配事件。'
                  : 'No lessons yet. Approved rules enable automatic acceptance in auto mode.'}
              </div>
            ) : (
              <div className="divide-y divide-border/50 rounded-lg border border-border/60">
                {data.lessons.map(lesson => {
                  const isProposed = lesson.status === 'proposed'
                  const isApproved = lesson.status === 'approved'

                  return (
                    <div className="flex items-center gap-2 px-3 py-2 text-xs" key={lesson.id}>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{lesson.rule || lesson.question}</span>
                          <Badge className="text-[10px]" variant={statusBadgeVariant(lesson.status)}>
                            {lesson.status}
                          </Badge>
                          {lesson.scope ? (
                            <span className="font-mono text-[10px] text-(--ui-text-tertiary)">{lesson.scope}</span>
                          ) : null}
                        </div>
                        {lesson.user_words || lesson.evidence ? (
                          <p className="mt-0.5 truncate text-[11px] text-(--ui-text-tertiary)">
                            {lesson.user_words || lesson.evidence}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {isProposed ? (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => void decideLesson(lesson.id, 'approve')}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              {isZh ? '批准' : 'Approve'}
                            </Button>
                            <Button
                              disabled={busy}
                              onClick={() => void decideLesson(lesson.id, 'reject')}
                              size="sm"
                              type="button"
                              variant="ghost"
                            >
                              {isZh ? '拒绝' : 'Reject'}
                            </Button>
                          </>
                        ) : null}
                        {isApproved ? (
                          <Button
                            disabled={busy}
                            onClick={() => void decideLesson(lesson.id, 'revoke')}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            {isZh ? '撤销' : 'Revoke'}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </SettingsGroup>
  )
}
