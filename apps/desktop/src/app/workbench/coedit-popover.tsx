import * as React from 'react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { desktopFsProfile } from '@/lib/desktop-fs'
import {
  AlertCircle,
  Check,
  History,
  Layers3,
  Loader2,
  RefreshCw,
  Sparkles,
} from '@/lib/icons'
import { cn } from '@/lib/utils'

interface CoEditSnapshot {
  id?: string
  snapshot_id?: string
  timestamp?: string
  created_at?: string
  message?: string
  summary?: string
}

interface CoEditStatus {
  available: boolean
  supported: boolean
  initialized: boolean
  provider: { name: string; label: string } | null
  path: string
  spec_path: string | null
  pending_human_edits: boolean
  last_diff: string
  history: CoEditSnapshot[]
}

interface CoEditPopoverProps {
  filePath: string
  onDidMutate?: () => void
}

async function callCoEditApi<T>(
  path: string,
  options?: { method?: 'GET' | 'POST'; body?: Record<string, unknown> },
): Promise<T | null> {
  const desktop = window.plobiDesktop

  if (!desktop?.api) {return null}

  return desktop.api<T>({
    path,
    method: options?.method ?? 'GET',
    body: options?.body,
    profile: desktopFsProfile(),
  })
}

export function CoEditPopover({ filePath, onDidMutate }: CoEditPopoverProps) {
  const [status, setStatus] = React.useState<CoEditStatus | null>(null)
  const [open, setOpen] = React.useState(false)
  const [busyAction, setBusyAction] = React.useState<string | null>(null)

  const [feedback, setFeedback] = React.useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)

  const refreshStatus = React.useCallback(async () => {
    if (!filePath) {
      setStatus(null)

      return
    }

    try {
      const encoded = encodeURIComponent(filePath)

      const data = await callCoEditApi<CoEditStatus>(
        `/api/files/coedit/status?path=${encoded}`,
      )

      setStatus(data)
    } catch {
      setStatus(null)
    }
  }, [filePath])

  React.useEffect(() => {
    setFeedback(null)
    void refreshStatus()
  }, [refreshStatus])

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      setOpen(next)

      if (next) {
        void refreshStatus()
      }
    },
    [refreshStatus],
  )

  const runAction = React.useCallback(
    async (
      actionKey: 'init' | 'extract' | 'compile' | 'rollback',
      endpoint: string,
      body: Record<string, unknown>,
      successLabel: string,
    ) => {
      setBusyAction(actionKey)
      setFeedback(null)

      try {
        await callCoEditApi(endpoint, { method: 'POST', body })
        await refreshStatus()
        setFeedback({ kind: 'ok', text: successLabel })
        onDidMutate?.()
      } catch (err) {
        const message =
          err instanceof Error ? err.message : '操作失败，请稍后重试'

        setFeedback({ kind: 'error', text: message })
      } finally {
        setBusyAction(null)
      }
    },
    [onDidMutate, refreshStatus],
  )

  if (!status?.available) {
    return null
  }

  const providerLabel = status.provider?.label || '人机协同'

  const recentSnapshots = Array.isArray(status.history)
    ? status.history.slice(0, 5)
    : []

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={
            status.pending_human_edits
              ? `${providerLabel}：检测到外部修改`
              : `${providerLabel}：${status.initialized ? '已追踪' : '未初始化'}`
          }
          className={cn(
            'relative size-6 rounded-md p-0 text-muted-foreground hover:text-foreground',
            status.pending_human_edits && 'text-amber-600 dark:text-amber-400',
          )}
          size="icon-xs"
          title={
            status.pending_human_edits
              ? `${providerLabel}：检测到外部修改`
              : `${providerLabel}：${status.initialized ? '已追踪' : '未初始化'}`
          }
          type="button"
          variant="ghost"
        >
          <Layers3 className="size-3.5" />
          {status.pending_human_edits ? (
            <span
              aria-label="pending human edits"
              className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-500"
            />
          ) : status.initialized ? (
            <span
              aria-label="co-edit active"
              className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500"
            />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Layers3 className="h-3.5 w-3.5 text-primary" />
              <span className="truncate">{providerLabel}</span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {status.initialized
                ? status.pending_human_edits
                  ? '检测到外部人工修改，建议先提取再交由 Agent 继续编辑'
                  : '已开启协同追踪，可安全在外部软件与 Agent 间往返编辑'
                : '尚未开启协同追踪，开启后将自动保存语义快照与人工修改保护'}
            </p>
          </div>
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
              status.pending_human_edits
                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                : status.initialized
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            {status.pending_human_edits
              ? '待提取'
              : status.initialized
                ? '已追踪'
                : '未初始化'}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {!status.initialized ? (
            <Button
              className="h-7 flex-1 gap-1.5 text-xs"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'init',
                  '/api/files/coedit/init',
                  { path: filePath },
                  '已开启协同追踪',
                )
              }
              size="sm"
              type="button"
            >
              {busyAction === 'init' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              开启协同
            </Button>
          ) : (
            <>
              <Button
                className="h-7 flex-1 gap-1.5 text-xs"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'extract',
                    '/api/files/coedit/extract',
                    { path: filePath },
                    '已提取人工修改',
                  )
                }
                size="sm"
                type="button"
                variant={status.pending_human_edits ? 'default' : 'secondary'}
              >
                {busyAction === 'extract' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                提取人工修改
              </Button>
              <Button
                className="h-7 flex-1 gap-1.5 text-xs"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'compile',
                    '/api/files/coedit/compile',
                    { path: filePath },
                    '已编译回写文档',
                  )
                }
                size="sm"
                type="button"
                variant="outline"
              >
                {busyAction === 'compile' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                编译回写
              </Button>
            </>
          )}
        </div>

        {feedback ? (
          <div
            className={cn(
              'mt-2.5 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px]',
              feedback.kind === 'ok'
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'bg-destructive/10 text-destructive',
            )}
          >
            {feedback.kind === 'ok' ? (
              <Check className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">{feedback.text}</span>
          </div>
        ) : null}

        {status.last_diff ? (
          <div className="mt-3">
            <div className="text-[11px] font-medium text-muted-foreground">
              最近语义 Diff
            </div>
            <pre className="mt-1 max-h-28 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[10px] leading-relaxed text-foreground whitespace-pre-wrap break-all">
              {status.last_diff}
            </pre>
          </div>
        ) : null}

        {recentSnapshots.length > 0 ? (
          <div className="mt-3">
            <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <History className="h-3 w-3" />
              <span>最近快照</span>
            </div>
            <div className="mt-1.5 space-y-1">
              {recentSnapshots.map((snap, idx) => {
                const snapId = snap.id || snap.snapshot_id || String(idx)

                const label =
                  snap.message || snap.summary || snap.timestamp || snap.created_at || snapId

                return (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/60 px-2 py-1 text-[11px]"
                    key={snapId}
                  >
                    <span className="min-w-0 truncate text-foreground" title={label}>
                      {label}
                    </span>
                    <Button
                      className="h-5 shrink-0 gap-1 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(
                          'rollback',
                          '/api/files/coedit/rollback',
                          { path: filePath, snapshot_id: snap.id || snap.snapshot_id },
                          '已回滚到选定快照',
                        )
                      }
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <History className="h-3 w-3" />
                      回滚
                    </Button>
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
