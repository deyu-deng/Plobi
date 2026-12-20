import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { Check, RefreshCw } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { getProjectionStatus, syncProjections } from '@/plobi'
import type { ProjectionItemStatus, ProjectionSyncStatus } from '@/plobi'

import { ListRow, SettingsGroup } from './primitives'

function statusMeta(status: ProjectionSyncStatus, isZh: boolean): { className: string; label: string } {
  switch (status) {
    case 'in_sync':
      return {
        className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
        label: isZh ? '已同步' : 'In sync'
      }

    case 'conflict':
      return {
        className: 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400',
        label: isZh ? '冲突' : 'Conflict'
      }

    case 'missing':
      return {
        className: 'border-(--dl-card-line) bg-(--ui-bg-secondary) text-(--ui-text-secondary)',
        label: isZh ? '缺失' : 'Missing'
      }

    default:
      return {
        className: 'border-(--dl-card-line) bg-transparent text-(--ui-text-tertiary)',
        label: isZh ? '跳过' : 'Skipped'
      }
  }
}

function kindLabel(kind: ProjectionItemStatus['kind'], isZh: boolean): string {
  if (kind === 'skills') {
    return isZh ? 'Skills 技能' : 'Skills'
  }

  if (kind === 'mcp') {
    return 'MCP'
  }

  return isZh ? '指令文件' : 'Instructions'
}

/**
 * 客席统一投影与漂移检测面板（Drift Board）。
 *
 * 宿主只读取 `/api/projections/status` 返回的动态声明列表，不硬编码任何客席路径或厂商名。
 * 遇到 `conflict`（外部改过目标文件）时拒绝静默覆盖，必须显式点击「覆盖同步」才传 `force: true`。
 */
export function ProjectionDriftBoard() {
  const { locale } = useI18n()
  const isZh = locale.startsWith('zh')
  const [busyKey, setBusyKey] = useState<null | string>(null)
  const [notice, setNotice] = useState('')

  const statusQuery = useQuery({
    queryFn: getProjectionStatus,
    queryKey: ['projection-status'],
    staleTime: 10_000
  })

  const data = statusQuery.data

  const runSync = async (
    key: string,
    options?: {
      force?: boolean
      plugin?: string
      targets?: Array<'instructions' | 'mcp' | 'skills'>
    }
  ) => {
    setBusyKey(key)
    setNotice('')

    try {
      const res = await syncProjections(options)

      await statusQuery.refetch()

      if (res.conflicts > 0) {
        setNotice(
          isZh
            ? `已同步 ${res.synced} 项，跳过 ${res.conflicts} 项冲突（请确认后点击「覆盖同步」）`
            : `Synced ${res.synced}, skipped ${res.conflicts} conflict(s)`
        )
      } else {
        setNotice(isZh ? `已同步 ${res.synced} 项` : `Synced ${res.synced} item(s)`)
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey(null)
    }
  }

  const summary = data?.summary ?? { conflict: 0, in_sync: 0, missing: 0 }
  const plugins = data?.plugins ?? []

  return (
    <SettingsGroup
      title={isZh ? '客席统一投影与漂移检测' : 'Guest Projection & Drift Board'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 tabular-nums text-emerald-600 dark:text-emerald-400">
            {isZh ? `已同步 ${summary.in_sync}` : `${summary.in_sync} in sync`}
          </span>
          <span className="rounded-full border border-(--dl-card-line) bg-(--ui-bg-secondary) px-2 py-0.5 tabular-nums text-(--ui-text-secondary)">
            {isZh ? `缺失 ${summary.missing}` : `${summary.missing} missing`}
          </span>
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 tabular-nums',
              summary.conflict > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                : 'border-(--dl-card-line) bg-transparent text-(--ui-text-tertiary)'
            )}
          >
            {isZh ? `冲突 ${summary.conflict}` : `${summary.conflict} conflict`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            aria-label={isZh ? '刷新投影状态' : 'Refresh projection status'}
            disabled={statusQuery.isFetching || busyKey !== null}
            onClick={() => void statusQuery.refetch()}
            size="sm"
            type="button"
            variant="ghost"
          >
            <RefreshCw
              aria-hidden
              className={statusQuery.isFetching ? 'animate-spin' : undefined}
              size={13}
              stroke={1.75}
            />
          </Button>
          <Button
            disabled={busyKey !== null || plugins.length === 0}
            onClick={() => void runSync('all')}
            size="sm"
            type="button"
            variant="outline"
          >
            {isZh ? '全部安全同步' : 'Sync all safely'}
          </Button>
        </div>
      </div>

      {notice ? (
        <p className="px-3 pb-2 text-xs text-(--ui-text-secondary)" role="status">
          {notice}
        </p>
      ) : null}

      {statusQuery.isLoading ? (
        <p className="px-3 py-3 text-xs text-(--ui-text-tertiary)">
          {isZh ? '正在读取客席投影状态…' : 'Loading guest projection status…'}
        </p>
      ) : statusQuery.isError ? (
        <p className="px-3 py-3 text-xs text-(--ui-red)">
          {isZh ? '无法读取客席投影状态。' : 'Failed to load guest projection status.'}
        </p>
      ) : plugins.length === 0 ? (
        <p className="px-3 py-3 text-xs text-(--ui-text-tertiary)">
          {isZh
            ? '当前没有声明 projection 目标的客席插件。'
            : 'No guest plugins declare projection targets yet.'}
        </p>
      ) : (
        plugins.map(plugin =>
          plugin.items.map(item => {
            const meta = statusMeta(item.status, isZh)
            const rowKey = `${plugin.plugin}:${item.kind}`
            const tags = [item.strategy, item.format].filter(Boolean).join(' · ')

            const desc = [item.target_path, tags, item.detail === 'target_modified_externally' ? (isZh ? '目标文件已被外部修改' : 'Modified externally') : '']
              .filter(Boolean)
              .join(' · ')

            return (
              <ListRow
                action={
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium',
                        meta.className
                      )}
                    >
                      {item.status === 'in_sync' ? <Check aria-hidden size={11} stroke={2} /> : null}
                      {meta.label}
                    </span>
                    {item.status === 'missing' ? (
                      <Button
                        disabled={busyKey !== null}
                        onClick={() => void runSync(rowKey, { plugin: plugin.plugin, targets: [item.kind] })}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {isZh ? '同步' : 'Sync'}
                      </Button>
                    ) : null}
                    {item.status === 'conflict' ? (
                      <Button
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runSync(rowKey, { force: true, plugin: plugin.plugin, targets: [item.kind] })
                        }
                        size="sm"
                        title={isZh ? '用 Plobi 规范源覆盖目标文件' : 'Overwrite target with Plobi source'}
                        type="button"
                        variant="outline"
                      >
                        {isZh ? '覆盖同步' : 'Force sync'}
                      </Button>
                    ) : null}
                  </div>
                }
                description={desc}
                key={rowKey}
                title={`${plugin.plugin} · ${kindLabel(item.kind, isZh)}`}
              />
            )
          })
        )
      )}
    </SettingsGroup>
  )
}
