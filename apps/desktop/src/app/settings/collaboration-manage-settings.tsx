import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { getPlobiConfigRecord, savePlobiConfig } from '@/plobi'
import { notify, notifyError } from '@/store/notifications'

import { DispatchGovernancePanel } from './dispatch-governance-panel'
import { ListRow, LoadingState, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'

type PreferTarget = 'auto' | 'virtuoso' | 'guest'

interface CollaborationPolicy {
  virtuosoGuestRatio: number
  preferTarget: PreferTarget
  autoFallback: boolean
  maxConcurrentChildren: number
  maxIterations: number
  maxSpawnDepth: number
  childTimeoutSeconds: number
}

const DEFAULT_POLICY: CollaborationPolicy = {
  virtuosoGuestRatio: 70,
  preferTarget: 'auto',
  autoFallback: true,
  maxConcurrentChildren: 3,
  maxIterations: 24,
  maxSpawnDepth: 2,
  childTimeoutSeconds: 300
}

function asNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN

  return Number.isFinite(n) ? n : fallback
}

function readPolicy(cfg: Record<string, unknown>): CollaborationPolicy {
  const delegation = (cfg.delegation && typeof cfg.delegation === 'object' ? cfg.delegation : {}) as Record<
    string,
    unknown
  >

  const rawPrefer = typeof delegation.prefer_target === 'string' ? delegation.prefer_target : 'auto'

  const preferTarget: PreferTarget =
    rawPrefer === 'virtuoso' || rawPrefer === 'guest' ? rawPrefer : 'auto'

  return {
    virtuosoGuestRatio: Math.max(0, Math.min(100, Math.round(asNumber(delegation.virtuoso_guest_ratio, 70)))),
    preferTarget,
    autoFallback: delegation.auto_fallback !== false,
    maxConcurrentChildren: Math.max(1, Math.min(16, Math.round(asNumber(delegation.max_concurrent_children, 3)))),
    maxIterations: Math.max(1, Math.min(200, Math.round(asNumber(delegation.max_iterations, 24)))),
    maxSpawnDepth: Math.max(1, Math.min(6, Math.round(asNumber(delegation.max_spawn_depth, 2)))),
    childTimeoutSeconds: Math.max(30, Math.min(3600, Math.round(asNumber(delegation.child_timeout_seconds, 300))))
  }
}

export function CollaborationManageSettings({ onConfigSaved }: { onConfigSaved?: () => void }) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [policy, setPolicy] = useState<CollaborationPolicy | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false

    getPlobiConfigRecord()
      .then(cfg => {
        if (!cancelled) {
          setPolicy(readPolicy((cfg ?? {}) as Record<string, unknown>))
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPolicy(DEFAULT_POLICY)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const persist = useCallback(
    async (next: CollaborationPolicy) => {
      setPolicy(next)
      setSaving(true)

      try {
        const current = (await getPlobiConfigRecord()) as Record<string, unknown>

        const prevDelegation = (
          current?.delegation && typeof current.delegation === 'object' ? current.delegation : {}
        ) as Record<string, unknown>

        await savePlobiConfig({
          ...current,
          delegation: {
            ...prevDelegation,
            virtuoso_guest_ratio: next.virtuosoGuestRatio,
            prefer_target: next.preferTarget,
            auto_fallback: next.autoFallback,
            max_concurrent_children: next.maxConcurrentChildren,
            max_iterations: next.maxIterations,
            max_spawn_depth: next.maxSpawnDepth,
            child_timeout_seconds: next.childTimeoutSeconds
          }
        })
        onConfigSaved?.()
      } catch (err) {
        notifyError(err, isZh ? '保存协作策略失败' : 'Failed to save collaboration settings')
      } finally {
        setSaving(false)
      }
    },
    [isZh, onConfigSaved]
  )

  if (!policy) {
    return (
      <SettingsContent>
        <LoadingState label={t.common.loading} />
      </SettingsContent>
    )
  }

  const guestRatio = 100 - policy.virtuosoGuestRatio

  return (
    <SettingsContent>
      <SettingsPageHeader
        action={
          <Button
            disabled={saving}
            onClick={() => {
              void persist(DEFAULT_POLICY).then(() =>
                notify({
                  kind: 'success',
                  message: '',
                  title: isZh ? '已恢复默认协作策略' : 'Restored default collaboration settings'
                })
              )
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {isZh ? '恢复默认' : 'Reset defaults'}
          </Button>
        }
        description={
          isZh
            ? '统一控制名手与客席的调度比例、回退策略和子代理并发上限。'
            : 'Control routing balance between Virtuosos and Guest seats, fallback rules, and concurrency limits.'
        }
        title={isZh ? '管理' : 'Manage'}
      />

      <SettingsGroup title={isZh ? '名手与客席调度比例' : 'Virtuoso / Guest balance'}>
        <div className="space-y-3 py-3">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-medium text-foreground">
              {isZh ? `名手 ${policy.virtuosoGuestRatio}%` : `Virtuosos ${policy.virtuosoGuestRatio}%`}
            </span>
            <span className="text-(--ui-text-secondary)">
              {isZh ? `客席 ${guestRatio}%` : `Guests ${guestRatio}%`}
            </span>
          </div>
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-(--ui-control-hover-background)">
            <div
              className="h-full bg-emerald-500/80 transition-all duration-150"
              style={{ width: `${policy.virtuosoGuestRatio}%` }}
            />
            <div
              className="h-full bg-sky-500/70 transition-all duration-150"
              style={{ width: `${guestRatio}%` }}
            />
          </div>
          <input
            aria-label={isZh ? '名手与客席调用比例' : 'Virtuoso vs Guest invocation ratio'}
            className="w-full accent-primary"
            max={100}
            min={0}
            onChange={event => setPolicy({ ...policy, virtuosoGuestRatio: Number(event.target.value) })}
            onPointerUp={() => void persist(policy)}
            onTouchEnd={() => void persist(policy)}
            step={5}
            type="range"
            value={policy.virtuosoGuestRatio}
          />
          <p className="text-[12px] text-(--ui-text-tertiary)">
            {isZh
              ? '调度器在可由双方共同承接的任务上，按此权重分配给内置名手或外部客席。'
              : 'Guides how tasks eligible for both built-in Virtuosos and external Guest seats are weighted.'}
          </p>
        </div>

        <ListRow
          action={
            <select
              aria-label={isZh ? '默认优先派发' : 'Default routing preference'}
              className="h-8 rounded-md border border-(--ui-stroke-secondary) bg-(--ui-control-background) px-2.5 text-[13px] text-foreground outline-none focus:border-primary"
              disabled={saving}
              onChange={event => void persist({ ...policy, preferTarget: event.target.value as PreferTarget })}
              value={policy.preferTarget}
            >
              <option value="auto">{isZh ? '自动平衡' : 'Auto balance'}</option>
              <option value="virtuoso">{isZh ? '优先名手' : 'Prefer Virtuosos'}</option>
              <option value="guest">{isZh ? '优先客席' : 'Prefer Guests'}</option>
            </select>
          }
          description={
            isZh ? '在没有显式指定目标时默认倾向哪一侧。' : 'Which pool to favor when no explicit target is requested.'
          }
          title={isZh ? '默认优先派发' : 'Default routing'}
        />

        <ListRow
          action={
            <Switch
              aria-label={isZh ? '自动回退' : 'Auto fallback'}
              checked={policy.autoFallback}
              disabled={saving}
              onCheckedChange={checked => void persist({ ...policy, autoFallback: checked })}
            />
          }
          description={
            isZh
              ? '目标客席不可用或超时时自动降级到名手执行。'
              : 'Automatically fall back to a Virtuoso when a Guest seat is unavailable or times out.'
          }
          title={isZh ? '不可用时自动回退' : 'Auto fallback'}
        />
      </SettingsGroup>

      <SettingsGroup title={isZh ? '并发与运行上限' : 'Concurrency & limits'}>
        <ListRow
          action={
            <input
              aria-label={isZh ? '最大并发子代理数' : 'Max concurrent sub-agents'}
              className="h-8 w-20 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 text-right font-mono text-[13px] text-foreground outline-none focus:border-primary"
              disabled={saving}
              max={16}
              min={1}
              onBlur={() => void persist(policy)}
              onChange={event =>
                setPolicy({
                  ...policy,
                  maxConcurrentChildren: Math.max(1, Math.min(16, Number(event.target.value) || 1))
                })
              }
              type="number"
              value={policy.maxConcurrentChildren}
            />
          }
          description={isZh ? '同时允许运行的子代理/名手数量。' : 'Maximum parallel child agents running at once.'}
          title={isZh ? '最大并发数' : 'Max concurrent'}
        />

        <ListRow
          action={
            <input
              aria-label={isZh ? '单任务最大迭代次数' : 'Max iterations per run'}
              className="h-8 w-20 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 text-right font-mono text-[13px] text-foreground outline-none focus:border-primary"
              disabled={saving}
              max={200}
              min={1}
              onBlur={() => void persist(policy)}
              onChange={event =>
                setPolicy({
                  ...policy,
                  maxIterations: Math.max(1, Math.min(200, Number(event.target.value) || 1))
                })
              }
              type="number"
              value={policy.maxIterations}
            />
          }
          description={isZh ? '单个子代理任务最多执行的工具回合数。' : 'Maximum tool-calling turns per delegated run.'}
          title={isZh ? '单任务最大迭代' : 'Max iterations'}
        />

        <ListRow
          action={
            <input
              aria-label={isZh ? '最大嵌套层级' : 'Max spawn depth'}
              className="h-8 w-20 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 text-right font-mono text-[13px] text-foreground outline-none focus:border-primary"
              disabled={saving}
              max={6}
              min={1}
              onBlur={() => void persist(policy)}
              onChange={event =>
                setPolicy({
                  ...policy,
                  maxSpawnDepth: Math.max(1, Math.min(6, Number(event.target.value) || 1))
                })
              }
              type="number"
              value={policy.maxSpawnDepth}
            />
          }
          description={isZh ? '允许子代理继续派发下一层级的深度。' : 'How deeply sub-agents can delegate recursively.'}
          title={isZh ? '最大嵌套深度' : 'Max spawn depth'}
        />

        <ListRow
          action={
            <input
              aria-label={isZh ? '单任务超时（秒）' : 'Child timeout (seconds)'}
              className="h-8 w-24 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 text-right font-mono text-[13px] text-foreground outline-none focus:border-primary"
              disabled={saving}
              max={3600}
              min={30}
              onBlur={() => void persist(policy)}
              onChange={event =>
                setPolicy({
                  ...policy,
                  childTimeoutSeconds: Math.max(30, Math.min(3600, Number(event.target.value) || 30))
                })
              }
              type="number"
              value={policy.childTimeoutSeconds}
            />
          }
          description={isZh ? '超时后终止并按回退策略处理。' : 'Seconds before a delegated run times out.'}
          title={isZh ? '单任务超时（秒）' : 'Timeout (s)'}
        />
      </SettingsGroup>

      <DispatchGovernancePanel />
    </SettingsContent>
  )
}
