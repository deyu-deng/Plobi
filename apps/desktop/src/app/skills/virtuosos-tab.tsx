import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import {
  getVirtuosoRoles,
  setVirtuosoRoleCapabilities,
  setVirtuosoRoleDisabledCapabilities,
  setVirtuosoRoleModel,
  type VirtuosoCapability,
  type VirtuosoGlobalCapability,
  type VirtuosoRoleInfo,
  type VirtuosoRolesResponse
} from '@/app/chat/sidebar/virtuoso-runs'
import { ConfigCard } from '@/app/settings/config-card'
import { PageLoader } from '@/components/page-loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { Search } from '@/lib/icons'
import { displayModelName, modelDisplayParts, qualifyModelId } from '@/lib/model-status-label'
import { writeCache } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import { getGlobalModelOptions } from '@/plobi'
import { notify, notifyError } from '@/store/notifications'
import type { ModelOptionProvider } from '@/types/plobi'

import { DetailColumn, ListColumn, ListStrip, ListStripMenu, MasterDetail } from '../master-detail'
import { PanelEmpty } from '../overlays/panel'

/**
 * 「名手」那一格（Capabilities 屏的第五个子 tab）。
 *
 * 名手是**一类角色**（文件／浏览器／软件／电脑），能力池直接来自全局 Capability 真源
 * （全局 Toolsets + MCP + Skills）：保留每个角色的默认能力，同时支持关闭默认项或从全局
 * 能力池自由增配。左栏复用紧凑版 `ConfigCard`，右栏展示当前名手的能力配置与模型选择。
 */

const VIRTUOSOS_ROLES_KEY = ['virtuosos-roles'] as const

const setRoles = writeCache<VirtuosoRolesResponse>(VIRTUOSOS_ROLES_KEY)

function backendErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const match = raw.match(/"error"\s*:\s*"([^"]+)"/)

  return match?.[1] ?? raw
}

function defaultCapabilities(role: VirtuosoRoleInfo, pool: VirtuosoCapability[]): VirtuosoCapability[] {
  const keyOf = new Map(pool.map(item => [item.label, item.key]))

  return role.capabilities
    .map(label => {
      const key = keyOf.get(label)

      return key ? { key, label } : null
    })
    .filter((item): item is VirtuosoCapability => item !== null)
}

function roleDefaultKeys(role: VirtuosoRoleInfo): Set<string> {
  if (role.default_capability_keys && role.default_capability_keys.length > 0) {
    return new Set(role.default_capability_keys.map(k => k.toLowerCase()))
  }

  return new Set((role.toolsets ?? []).map(ts => `toolset:${ts.toLowerCase()}`))
}

function isGlobalCapabilityActive(role: VirtuosoRoleInfo, cap: VirtuosoGlobalCapability): boolean {
  if (!cap.global_enabled) {
    return false
  }

  const key = cap.key.toLowerCase()
  const disabled = new Set((role.disabled_capabilities ?? []).map(k => k.toLowerCase()))
  const enabled = new Set((role.enabled_capabilities ?? []).map(k => k.toLowerCase()))
  const defaults = roleDefaultKeys(role)

  if (defaults.has(key)) {
    return !disabled.has(key)
  }

  return enabled.has(key) && !disabled.has(key)
}

export function VirtuososTab() {
  const { t } = useI18n()
  const e = t.skills.virtuosos

  const { data, error, isError, isLoading, refetch } = useQuery({
    queryKey: VIRTUOSOS_ROLES_KEY,
    queryFn: getVirtuosoRoles,
    staleTime: 0
  })

  const roles = useMemo(() => data?.data?.roles ?? [], [data])
  const pool = useMemo(() => data?.data?.capabilities ?? [], [data])
  const globalPool = useMemo(() => data?.data?.global_capabilities ?? [], [data])
  const [busy, setBusy] = useState(false)
  const [selectedRoleKey, setSelectedRoleKey] = useState('')
  const [capQuery, setCapQuery] = useState('')

  const activeRole = useMemo(
    () => roles.find(r => r.key === selectedRoleKey) ?? roles[0] ?? null,
    [roles, selectedRoleKey]
  )

  const patchRole = (roleKey: string, patch: Partial<VirtuosoRoleInfo>) => {
    setRoles(current => {
      if (!current) {
        return current
      }

      return {
        ...current,
        data: {
          ...current.data,
          roles: (current.data?.roles ?? []).map(row => (row.key === roleKey ? { ...row, ...patch } : row))
        }
      }
    })
  }

  const toggleLegacyCapability = async (role: VirtuosoRoleInfo, capability: VirtuosoCapability, enabled: boolean) => {
    if (busy) {
      return
    }

    const next = new Set(role.disabled_capabilities)

    if (enabled) {
      next.delete(capability.key)
    } else {
      next.add(capability.key)
    }

    const disabled = [...next]
    const before = role.disabled_capabilities

    patchRole(role.key, { disabled_capabilities: disabled })
    setBusy(true)

    try {
      await setVirtuosoRoleDisabledCapabilities(role.key, disabled)
    } catch (err) {
      patchRole(role.key, { disabled_capabilities: before })
      notifyError(new Error(backendErrorText(err)), t.skills.failedToUpdate(role.label))
    } finally {
      setBusy(false)
    }
  }

  const toggleGlobalCapability = async (
    role: VirtuosoRoleInfo,
    capability: VirtuosoGlobalCapability,
    nextOn: boolean
  ) => {
    if (busy || !capability.global_enabled) {
      return
    }

    const key = capability.key.toLowerCase()
    const defaults = roleDefaultKeys(role)
    const nextDisabled = new Set((role.disabled_capabilities ?? []).map(k => k.toLowerCase()))
    const nextEnabled = new Set((role.enabled_capabilities ?? []).map(k => k.toLowerCase()))

    if (defaults.has(key)) {
      if (nextOn) {
        nextDisabled.delete(key)
      } else {
        nextDisabled.add(key)
      }
    } else {
      nextDisabled.delete(key)

      if (nextOn) {
        nextEnabled.add(key)
      } else {
        nextEnabled.delete(key)
      }
    }

    const disabled = [...nextDisabled].sort()
    const enabled = [...nextEnabled].sort()
    const beforeDisabled = role.disabled_capabilities
    const beforeEnabled = role.enabled_capabilities ?? []

    patchRole(role.key, { disabled_capabilities: disabled, enabled_capabilities: enabled })
    setBusy(true)

    try {
      await setVirtuosoRoleCapabilities(role.key, {
        disabled_capabilities: disabled,
        enabled_capabilities: enabled
      })
    } catch (err) {
      patchRole(role.key, { disabled_capabilities: beforeDisabled, enabled_capabilities: beforeEnabled })
      notifyError(new Error(backendErrorText(err)), t.skills.failedToUpdate(role.label))
    } finally {
      setBusy(false)
    }
  }

  const pickModel = async (role: VirtuosoRoleInfo, value: string) => {
    if (busy) {
      return false
    }

    const before = role.model
    const next = value.trim() ? value : null

    patchRole(role.key, { model: next })
    setBusy(true)

    try {
      await setVirtuosoRoleModel(role.key, value)

      return true
    } catch (err) {
      patchRole(role.key, { model: before })
      notifyError(new Error(backendErrorText(err)), t.skills.failedToUpdate(role.label))

      return false
    } finally {
      setBusy(false)
    }
  }

  const bulkToggle = async (enabled: boolean) => {
    if (busy || roles.length === 0) {
      return
    }

    setBusy(true)
    let done = 0

    try {
      for (const role of roles) {
        const disabled = enabled
          ? []
          : globalPool.length > 0
            ? [...roleDefaultKeys(role)]
            : defaultCapabilities(role, pool).map(capability => capability.key)

        await setVirtuosoRoleCapabilities(role.key, {
          disabled_capabilities: disabled,
          ...(enabled ? {} : { enabled_capabilities: [] })
        })
        patchRole(role.key, {
          disabled_capabilities: disabled,
          ...(enabled ? {} : { enabled_capabilities: [] })
        })
        done += 1
      }

      notify({ kind: 'success', title: e.bulkUpdated(done), message: '' })
    } catch (err) {
      notifyError(new Error(backendErrorText(err)), t.skills.failedToUpdate(t.skills.tabVirtuosos))
    } finally {
      setBusy(false)
    }
  }

  const allOn = roles.length > 0 && roles.every(role => role.disabled_capabilities.length === 0)

  if (isError) {
    return (
      <PanelEmpty
        action={
          <Button onClick={() => void refetch()} size="sm">
            {t.common.refresh}
          </Button>
        }
        description={error instanceof Error ? error.message : undefined}
        icon="error"
        title={e.loadFailed}
      />
    )
  }

  if (isLoading) {
    return <PageLoader label={t.skills.loading} />
  }

  if (roles.length === 0) {
    return <PanelEmpty icon="info" title={e.emptyTitle} />
  }

  // 当后端返回全局能力池（Toolset + MCP + Skill）时，采用与 Skills/Toolsets/MCP 一致的
  // MasterDetail + 紧凑版 ConfigCard 布局；旧后端无此字段时自动回退到精简行视图。
  if (globalPool.length > 0 && activeRole) {
    const q = capQuery.trim().toLowerCase()

    const filteredPool = globalPool.filter(item => {
      if (!q) {
        return true
      }

      return (
        item.label.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.description || '').toLowerCase().includes(q)
      )
    })

    const groups: Array<{ items: VirtuosoGlobalCapability[]; kind: 'mcp' | 'skill' | 'toolset'; title: string }> = ([
      { kind: 'toolset' as const, title: t.skills.tabToolsets, items: filteredPool.filter(i => i.kind === 'toolset') },
      { kind: 'mcp' as const, title: t.skills.tabMcp, items: filteredPool.filter(i => i.kind === 'mcp') },
      { kind: 'skill' as const, title: t.skills.tabSkills, items: filteredPool.filter(i => i.kind === 'skill') }
    ]).filter(g => g.items.length > 0)

    const defaults = roleDefaultKeys(activeRole)

    return (
      <MasterDetail split="wide">
        <ListColumn
          header={
            <ListStrip
              right={
                <ListStripMenu
                  label={t.skills.tabVirtuosos}
                  toggle={{
                    checked: allOn,
                    disabled: busy,
                    label: t.skills.all,
                    onToggle: checked => void bulkToggle(checked)
                  }}
                />
              }
            />
          }
        >
          {roles.map(role => {
            const activeCount = globalPool.filter(cap => isGlobalCapabilityActive(role, cap)).length

            return (
              <ConfigCard
                compact
                description={role.model ? displayModelName(role.model) : t.console.virtuosoModelFollow}
                key={role.key}
                meta={`${activeCount}/${globalPool.length}`}
                mode="none"
                name={`${role.mark} · ${role.label}`}
                onSelect={() => setSelectedRoleKey(role.key)}
                selected={activeRole.key === role.key}
              />
            )
          })}
        </ListColumn>
        <DetailColumn>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <Badge className="size-6 justify-center p-0" variant="muted">
                  {activeRole.mark}
                </Badge>
                <h2 className="text-sm font-medium text-foreground">{activeRole.label}</h2>
              </div>
              {activeRole.duty ? (
                <p className="mt-1.5 text-xs leading-relaxed text-(--ui-text-tertiary)">{activeRole.duty}</p>
              ) : null}
            </div>
            <RoleModelPicker model={activeRole.model} onPick={value => pickModel(activeRole, value)} />
          </div>

          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
              size={14}
              stroke={1.75}
            />
            <Input
              aria-label={t.settings.plugins.searchPlaceholder}
              className="pl-8"
              onChange={event => setCapQuery(event.target.value)}
              placeholder={t.settings.plugins.searchPlaceholder}
              value={capQuery}
            />
          </div>

          {groups.map(group => (
            <section className="space-y-1.5" key={group.kind}>
              <header className="flex items-center justify-between px-1">
                <h3 className="text-[length:var(--conversation-caption-font-size)] font-medium text-(--ui-text-tertiary)">
                  {group.title}
                </h3>
                <span className="text-[0.65rem] tabular-nums text-(--ui-text-tertiary)">{group.items.length}</span>
              </header>
              <div className="space-y-1.5">
                {group.items.map(cap => {
                  const enabled = isGlobalCapabilityActive(activeRole, cap)
                  const isDefault = defaults.has(cap.key.toLowerCase())
                  const label = e.toggleCapability(activeRole.label, cap.label)

                  return (
                    <ConfigCard
                      busy={busy}
                      checked={enabled}
                      compact
                      description={cap.description || undefined}
                      disabled={!cap.global_enabled}
                      key={cap.key}
                      meta={isDefault ? 'default' : undefined}
                      mode="toggle"
                      name={cap.label}
                      onToggle={next => void toggleGlobalCapability(activeRole, cap, next)}
                      toggleLabel={label}
                    />
                  )
                })}
              </div>
            </section>
          ))}
        </DetailColumn>
      </MasterDetail>
    )
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain px-2 py-2">
      <div className="mx-auto flex max-w-3xl flex-col">
        <ListStrip
          right={
            <ListStripMenu
              label={t.skills.tabVirtuosos}
              toggle={{
                checked: allOn,
                disabled: busy,
                label: t.skills.all,
                onToggle: checked => void bulkToggle(checked)
              }}
            />
          }
        />
        {roles.map(role => (
          <VirtuosoRow
            busy={busy}
            key={role.key}
            onModel={value => pickModel(role, value)}
            onToggle={(capability, enabled) => void toggleLegacyCapability(role, capability, enabled)}
            pool={pool}
            role={role}
          />
        ))}
      </div>
    </div>
  )
}

function VirtuosoRow({
  busy,
  onModel,
  onToggle,
  pool,
  role
}: {
  busy: boolean
  onModel: (value: string) => Promise<boolean>
  onToggle: (capability: VirtuosoCapability, enabled: boolean) => void
  pool: VirtuosoCapability[]
  role: VirtuosoRoleInfo
}) {
  const { t } = useI18n()
  const e = t.skills.virtuosos
  const capabilities = useMemo(() => defaultCapabilities(role, pool), [pool, role])
  const disabled = useMemo(() => new Set(role.disabled_capabilities), [role.disabled_capabilities])
  const on = capabilities.filter(capability => !disabled.has(capability.key)).length

  return (
    <div className="group/row row-hover flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 hover:text-foreground">
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <Badge className="size-5 justify-center p-0" variant="muted">
          {role.mark}
        </Badge>
        <span className="truncate text-[0.78rem] font-medium text-foreground/85">{role.label}</span>
        <span className="shrink-0 rounded bg-(--ui-bg-quinary) px-1 py-px text-[0.6rem] tabular-nums leading-3.5 text-(--ui-text-tertiary)">
          {on}/{capabilities.length}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        {capabilities.map(capability => {
          const enabled = !disabled.has(capability.key)
          const label = e.toggleCapability(role.label, capability.label)

          return (
            <span className="flex items-center gap-1.5" key={capability.key}>
              <span
                className={cn(
                  'text-[0.68rem]',
                  enabled ? 'text-(--ui-text-secondary)' : 'text-muted-foreground/50 line-through'
                )}
              >
                {capability.label}
              </span>
              <Switch
                aria-label={label}
                checked={enabled}
                disabled={busy}
                onCheckedChange={next => onToggle(capability, next)}
                size="xs"
                title={label}
              />
            </span>
          )
        })}
      </div>
      <RoleModelPicker model={role.model} onPick={onModel} />
    </div>
  )
}

const PILL = cn(
  'h-(--composer-control-size) max-w-48 shrink-0 gap-1 rounded-md px-2 text-xs font-normal',
  'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
)

function RoleModelPicker({
  model,
  onPick
}: {
  model: null | string
  onPick: (value: string) => Promise<boolean>
}) {
  const { t } = useI18n()
  const c = t.console
  const [providers, setProviders] = useState<ModelOptionProvider[]>([])
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    getGlobalModelOptions()
      .then(body => setProviders(body?.providers ?? []))
      .catch(() => setProviders([]))
  }, [])

  const rows = useMemo(() => providers.filter(provider => (provider.models ?? []).length > 0), [providers])

  const pick = async (value: string) => {
    if (saving) {
      return
    }

    setSaving(true)

    try {
      if (await onPick(value)) {
        setOpen(false)
      }
    } finally {
      setSaving(false)
    }
  }

  const label = model ? displayModelName(model) : c.virtuosoModelFollow
  const title = model ? `${c.virtuosoModelHint} · ${displayModelName(model)}` : c.virtuosoModelHint

  if (rows.length === 0) {
    return (
      <Button className={PILL} disabled title={c.virtuosoModelEmpty} type="button" variant="ghost">
        <span className="truncate">{label}</span>
      </Button>
    )
  }

  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger asChild>
        <Button aria-label={title} className={PILL} disabled={saving} title={title} type="button" variant="ghost">
          <span className="truncate">{label}</span>
          <Codicon className="opacity-50" name="chevron-down" size="0.625rem" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto p-1" side="top" sideOffset={8}>
        <DropdownMenuItem className="text-xs" onSelect={() => void pick('')}>
          <span className="flex-1 truncate">{c.virtuosoModelFollow}</span>
          {model ? null : <Codicon name="check" size="0.75rem" />}
        </DropdownMenuItem>
        {rows.map(provider => {
          const selected = model ? qualifyModelId(provider.slug, model) : ''

          return (
            <DropdownMenuGroup key={provider.ui_key || provider.slug || provider.name}>
              <DropdownMenuLabel className="text-[0.6875rem] font-normal text-(--ui-text-tertiary)">
                {provider.name || provider.slug}
              </DropdownMenuLabel>
              {(provider.models ?? []).map(raw => {
                const qualified = qualifyModelId(provider.slug, raw)
                const parts = modelDisplayParts(qualified)

                return (
                  <DropdownMenuItem className="text-xs" key={qualified} onSelect={() => void pick(qualified)}>
                    <span className="flex-1 truncate">{parts.name}</span>
                    {parts.tag ? (
                      <span className="shrink-0 text-[0.625rem] text-(--ui-text-tertiary)">{parts.tag}</span>
                    ) : null}
                    {selected === qualified ? <Codicon name="check" size="0.75rem" /> : null}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
