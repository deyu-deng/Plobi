import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { AgentAppearanceFields } from '@/app/chat/sidebar/agent-form-fields'
import { AgentIcon } from '@/app/chat/sidebar/agent-icon'
import {
  createVirtuosoRole,
  deleteVirtuosoRole,
  getVirtuosoRoles,
  setVirtuosoRoleCapabilities,
  setVirtuosoRoleDisabledCapabilities,
  setVirtuosoRoleModel,
  updateVirtuosoRoleProfile,
  type VirtuosoCapability,
  type VirtuosoGlobalCapability,
  type VirtuosoRoleInfo,
  type VirtuosoRolesResponse
} from '@/app/chat/sidebar/virtuoso-runs'
import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { EntityAvatar } from '@/app/settings/entity-avatar'
import {
  EmptyState,
  ListRow,
  LoadingState,
  SettingsContent,
  SettingsGroup,
  SettingsPageHeader
} from '@/app/settings/primitives'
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
import {
  ChevronLeft,
  ChevronRight,
  Layers3,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2
} from '@/lib/icons'
import { displayModelName, modelDisplayParts, qualifyModelId } from '@/lib/model-status-label'
import { writeCache } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import { getGlobalModelOptions } from '@/plobi'
import { notify, notifyError } from '@/store/notifications'
import type { ModelOptionProvider } from '@/types/plobi'

const VIRTUOSOS_ROLES_KEY = ['virtuosos-roles'] as const
const APPEARANCE_STORAGE_KEY = 'plobi:virtuoso-appearances'

type VirtuosoAppearance = { color?: string; icon?: string }

const BUILTIN_VIRTUOSO_DEFAULTS: Record<
  string,
  { color: string; dutyEn: string; icon: string; labelEn: string }
> = {
  file: {
    color: '#3B82F6',
    icon: 'tabler:file-text',
    labelEn: 'Files',
    dutyEn:
      'File & document specialist: read, organize, convert, and archive local files. No shell commands or web access; return output paths and a concise summary.'
  },
  browser: {
    color: '#0EA5E9',
    icon: 'tabler:globe',
    labelEn: 'Browser',
    dutyEn:
      'Web browser specialist: open pages, interact, and extract verified facts with source URLs and timestamps. No local file edits or shell commands.'
  },
  software: {
    color: '#10B981',
    icon: 'tabler:code',
    labelEn: 'Software',
    dutyEn:
      'Software & scripting specialist: install, run, and debug local tools and scripts, returning exact commands, exit codes, and raw output.'
  },
  computer: {
    color: '#8B5CF6',
    icon: 'tabler:desktop',
    labelEn: 'Computer',
    dutyEn:
      'Desktop operations specialist: manage system settings, processes, and windows; announce actions beforehand and always confirm destructive steps.'
  }
}

function readStoredAppearances(): Record<string, VirtuosoAppearance> {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY)

    if (!raw) {
      return {}
    }

    const parsed = JSON.parse(raw)

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, VirtuosoAppearance>) : {}
  } catch {
    return {}
  }
}

function saveStoredAppearance(roleKey: string, appearance: VirtuosoAppearance): void {
  try {
    const all = readStoredAppearances()

    if (!appearance.icon && !appearance.color) {
      delete all[roleKey]
    } else {
      all[roleKey] = appearance
    }

    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(all))
  } catch {
    // ignore storage quota errors
  }
}

function localizedRoleLabel(role: VirtuosoRoleInfo, isZh: boolean): string {
  if (!isZh && !role.custom) {
    const builtin = BUILTIN_VIRTUOSO_DEFAULTS[role.key]

    if (builtin) {
      return builtin.labelEn
    }
  }

  return role.label
}

function localizedRoleDuty(role: VirtuosoRoleInfo, isZh: boolean): string {
  if (!isZh && !role.custom) {
    const builtin = BUILTIN_VIRTUOSO_DEFAULTS[role.key]

    if (builtin) {
      return builtin.dutyEn
    }
  }

  return role.duty
}

function roleAppearance(
  role: VirtuosoRoleInfo,
  appearances: Record<string, VirtuosoAppearance>
): { color: string; icon: string } {
  const custom = appearances[role.key]
  const builtin = BUILTIN_VIRTUOSO_DEFAULTS[role.key]

  return {
    color: custom?.color || builtin?.color || '',
    icon: custom?.icon || builtin?.icon || 'tabler:sparkles'
  }
}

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
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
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

  // 新建 / 编辑自定义名手弹窗状态
  const [appearances, setAppearances] = useState<Record<string, VirtuosoAppearance>>(() => readStoredAppearances())
  const [createOpen, setCreateOpen] = useState(false)
  const [editingCustom, setEditingCustom] = useState<VirtuosoRoleInfo | null>(null)
  const [draftLabel, setDraftLabel] = useState('')
  const [draftMark, setDraftMark] = useState('')
  const [draftDuty, setDraftDuty] = useState('')
  const [draftIcon, setDraftIcon] = useState('tabler:sparkles')
  const [draftColor, setDraftColor] = useState('')
  const [draftSaving, setDraftSaving] = useState(false)
  const [armingDelete, setArmingDelete] = useState(false)

  const activeRole = useMemo(
    () => (selectedRoleKey ? roles.find(r => r.key === selectedRoleKey) ?? null : null),
    [roles, selectedRoleKey]
  )

  useEffect(() => {
    setCapQuery('')
    setArmingDelete(false)
  }, [selectedRoleKey])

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

  const openCreateDialog = () => {
    setEditingCustom(null)
    setDraftLabel('')
    setDraftMark('')
    setDraftDuty('')
    setDraftIcon('tabler:sparkles')
    setDraftColor('#6366F1')
    setCreateOpen(true)
  }

  const openEditDialog = (role: VirtuosoRoleInfo) => {
    const currentAppearance = roleAppearance(role, appearances)
    setEditingCustom(role)
    setDraftLabel(role.label)
    setDraftMark(role.mark)
    setDraftDuty(role.duty)
    setDraftIcon(currentAppearance.icon)
    setDraftColor(currentAppearance.color)
    setCreateOpen(true)
  }

  const handleSaveCustom = async () => {
    const label = draftLabel.trim()

    if (!label || draftSaving) {
      return
    }

    setDraftSaving(true)

    try {
      const nextAppearance: VirtuosoAppearance = {
        color: draftColor.trim() || undefined,
        icon: draftIcon.trim() || undefined
      }

      if (editingCustom) {
        await updateVirtuosoRoleProfile(editingCustom.key, {
          duty: draftDuty.trim(),
          label,
          mark: draftMark.trim() || label.slice(0, 1)
        })
        saveStoredAppearance(editingCustom.key, nextAppearance)
        setAppearances(readStoredAppearances())
        await refetch()
        notify({ kind: 'success', message: '', title: isZh ? '名手已更新' : 'Virtuoso updated' })
      } else {
        const res = await createVirtuosoRole({
          duty: draftDuty.trim(),
          label,
          mark: draftMark.trim() || label.slice(0, 1)
        })

        const createdKey = res?.data?.role?.key

        if (createdKey) {
          saveStoredAppearance(createdKey, nextAppearance)
          setAppearances(readStoredAppearances())
          setSelectedRoleKey(createdKey)
        }

        await refetch()
        notify({ kind: 'success', message: '', title: isZh ? '已创建自定义名手' : 'Custom virtuoso created' })
      }

      setCreateOpen(false)
    } catch (err) {
      notifyError(new Error(backendErrorText(err)), label)
    } finally {
      setDraftSaving(false)
    }
  }

  const handleDeleteCustom = async (role: VirtuosoRoleInfo) => {
    if (busy || !role.custom) {
      return
    }

    setBusy(true)

    try {
      await deleteVirtuosoRole(role.key)
      setSelectedRoleKey('')
      await refetch()
      notify({ kind: 'success', message: '', title: isZh ? `已删除「${role.label}」` : `Deleted ${role.label}` })
    } catch (err) {
      notifyError(new Error(backendErrorText(err)), role.label)
    } finally {
      setBusy(false)
      setArmingDelete(false)
    }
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

      notify({ kind: 'success', message: '', title: e.bulkUpdated(done) })
    } catch (err) {
      notifyError(new Error(backendErrorText(err)), t.skills.failedToUpdate(t.skills.tabVirtuosos))
    } finally {
      setBusy(false)
    }
  }

  const customDialog = (
    <Dialog onOpenChange={open => !draftSaving && setCreateOpen(open)} open={createOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editingCustom
              ? isZh
                ? '编辑自定义名手'
                : 'Edit Custom Virtuoso'
              : isZh
                ? '新建自定义名手'
                : 'New Custom Virtuoso'}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="flex size-11 shrink-0 items-center justify-center rounded-xl border transition-colors"
              style={
                draftColor.trim()
                  ? {
                      backgroundColor: `color-mix(in srgb, ${draftColor.trim()} 14%, transparent)`,
                      borderColor: `color-mix(in srgb, ${draftColor.trim()} 34%, transparent)`,
                      color: draftColor.trim()
                    }
                  : {
                      backgroundColor: 'var(--ui-bg-secondary)',
                      borderColor: 'var(--ui-stroke-tertiary)',
                      color: 'var(--ui-text-secondary)'
                    }
              }
            >
              <AgentIcon icon={draftIcon || 'tabler:sparkles'} size={22} />
            </div>
            <div className="grid min-w-0 flex-1 grid-cols-[1fr_5.5rem] gap-2.5">
              <div className="space-y-1">
                <label className="text-xs text-(--ui-text-secondary)">
                  {isZh ? '名称' : 'Name'}
                </label>
                <Input
                  onChange={ev => setDraftLabel(ev.target.value)}
                  placeholder={isZh ? '例如：论文审稿' : 'e.g. Code Reviewer'}
                  value={draftLabel}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-(--ui-text-secondary)">
                  {isZh ? '字标' : 'Mark'}
                </label>
                <Input
                  maxLength={2}
                  onChange={ev => setDraftMark(ev.target.value)}
                  placeholder={draftLabel.slice(0, 1) || (isZh ? '审' : 'CR')}
                  value={draftMark}
                />
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-(--ui-text-secondary)">
              {isZh ? '职责提示词' : 'Duty & Boundaries'}
            </label>
            <textarea
              className="min-h-20 w-full rounded-md border border-(--ui-stroke-secondary) bg-transparent px-3 py-2 text-[13px] leading-relaxed text-foreground outline-none placeholder:text-(--ui-text-tertiary) focus:border-primary"
              onChange={ev => setDraftDuty(ev.target.value)}
              placeholder={
                isZh
                  ? '描述这位名手的专长、输出要求和边界约束；创建后可在详情页为它配置模型与工具集。'
                  : 'Describe this specialist role, expected output, and boundaries. Configure model & tools after creating.'
              }
              value={draftDuty}
            />
          </div>
          <AgentAppearanceFields
            clearLabel={isZh ? '恢复默认' : 'Reset'}
            color={draftColor}
            customColorLabel={isZh ? '自定义颜色' : 'Custom color'}
            icon={draftIcon}
            iconEmptyText={isZh ? '没有匹配的图标' : 'No matching icons'}
            iconSearchPlaceholder={isZh ? '搜索图标（如：代码、音乐、物理、日程…）' : 'Search icons (code, music, science...)'}
            label={isZh ? '图标与颜色' : 'Icon & Color'}
            moreIconsLabel={isZh ? '更多图标' : 'More icons'}
            onChangeColor={setDraftColor}
            onChangeIcon={setDraftIcon}
            onClear={() => {
              setDraftColor('')
              setDraftIcon('tabler:sparkles')
            }}
          />
        </div>
        <DialogFooter>
          <Button disabled={draftSaving} onClick={() => setCreateOpen(false)} size="sm" type="button" variant="ghost">
            {t.common.cancel}
          </Button>
          <Button
            disabled={draftSaving || !draftLabel.trim()}
            onClick={() => void handleSaveCustom()}
            size="sm"
            type="button"
          >
            {draftSaving ? t.common.saving : t.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )

  if (isError) {
    return (
      <SettingsContent>
        <SettingsPageHeader title={t.skills.tabVirtuosos} />
        <EmptyState description={error instanceof Error ? error.message : undefined} title={e.loadFailed} />
        <div className="mt-3 flex justify-center">
          <Button onClick={() => void refetch()} size="sm" variant="outline">
            {t.common.refresh}
          </Button>
        </div>
      </SettingsContent>
    )
  }

  if (isLoading) {
    return (
      <SettingsContent>
        <SettingsPageHeader title={t.skills.tabVirtuosos} />
        <LoadingState label={t.skills.loading} />
      </SettingsContent>
    )
  }

  // ── 详情页（点击名手卡片进入，与 PluginDetailView 同构） ──
  if (activeRole) {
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

    const groups: Array<{ items: VirtuosoGlobalCapability[]; kind: 'mcp' | 'skill' | 'toolset'; title: string }> = [
      { kind: 'toolset' as const, title: t.skills.tabToolsets, items: filteredPool.filter(i => i.kind === 'toolset') },
      { kind: 'mcp' as const, title: t.skills.tabMcp, items: filteredPool.filter(i => i.kind === 'mcp') },
      { kind: 'skill' as const, title: t.skills.tabSkills, items: filteredPool.filter(i => i.kind === 'skill') }
    ].filter(g => g.items.length > 0)

    const defaults = roleDefaultKeys(activeRole)
    const legacyCaps = defaultCapabilities(activeRole, pool)
    const legacyDisabled = new Set(activeRole.disabled_capabilities)
    const activeLabel = localizedRoleLabel(activeRole, isZh)
    const activeDuty = localizedRoleDuty(activeRole, isZh)
    const activeAppearance = roleAppearance(activeRole, appearances)

    return (
      <div className="flex h-full min-h-0 flex-col bg-transparent">
        <OverlayTopBar
          left={
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
              <button
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
                onClick={() => setSelectedRoleKey('')}
                type="button"
              >
                <ChevronLeft aria-hidden size={15} stroke={1.75} />
                <span>{t.skills.tabVirtuosos}</span>
              </button>
              <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
              <span className="truncate font-medium text-(--ui-text-primary)">{activeLabel}</span>
            </nav>
          }
          right={
            <div className="flex items-center gap-1.5">
              <RoleModelPicker model={activeRole.model} onPick={value => pickModel(activeRole, value)} />
              {activeRole.custom ? (
                <>
                  <button
                    aria-label={isZh ? '编辑名手' : 'Edit virtuoso'}
                    className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
                    onClick={() => openEditDialog(activeRole)}
                    title={isZh ? '编辑名称与职责' : 'Edit name & duty'}
                    type="button"
                  >
                    <Codicon name="edit" size="0.85rem" />
                  </button>
                  {armingDelete ? (
                    <div className="flex items-center gap-1">
                      <Button
                        disabled={busy}
                        onClick={() => void handleDeleteCustom(activeRole)}
                        size="sm"
                        type="button"
                        variant="secondary"
                      >
                        <Trash2 aria-hidden size={13} stroke={1.75} />
                        {t.settings.plugins.removeConfirm}
                      </Button>
                      <Button onClick={() => setArmingDelete(false)} size="sm" type="button" variant="ghost">
                        {t.settings.plugins.removeCancel}
                      </Button>
                    </div>
                  ) : (
                    <button
                      aria-label={isZh ? '删除名手' : 'Delete virtuoso'}
                      className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-destructive"
                      onClick={() => setArmingDelete(true)}
                      title={isZh ? '删除自定义名手' : 'Delete custom virtuoso'}
                      type="button"
                    >
                      <Trash2 aria-hidden size={14} stroke={1.75} />
                    </button>
                  )}
                </>
              ) : null}
            </div>
          }
        />

        <SettingsContent>
          <SettingsPageHeader
            description={activeDuty || undefined}
            title={
              <span className="flex items-center gap-2.5">
                <div
                  aria-hidden="true"
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg border"
                  style={
                    activeAppearance.color
                      ? {
                          backgroundColor: `color-mix(in srgb, ${activeAppearance.color} 14%, transparent)`,
                          borderColor: `color-mix(in srgb, ${activeAppearance.color} 32%, transparent)`,
                          color: activeAppearance.color
                        }
                      : {
                          backgroundColor: 'var(--ui-bg-secondary)',
                          borderColor: 'var(--ui-stroke-tertiary)',
                          color: 'var(--ui-text-secondary)'
                        }
                  }
                >
                  <AgentIcon icon={activeAppearance.icon} size={18} />
                </div>
                <span className="truncate">{activeLabel}</span>
                {activeRole.custom ? (
                  <span
                    className="inline-flex size-6 items-center justify-center rounded-full border border-(--ui-stroke-secondary) bg-(--ui-control-background) text-(--ui-text-secondary)"
                    title={isZh ? '自定义名手' : 'Custom Virtuoso'}
                  >
                    <Codicon name="sparkle" size="0.8rem" />
                  </span>
                ) : null}
              </span>
            }
          />

          {globalPool.length > 0 ? (
            <>
              <div className="py-2">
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
              </div>

              {groups.map(group => (
                <SettingsGroup key={group.kind} title={`${group.title} · ${group.items.length}`}>
                  {group.items.map(cap => {
                    const enabled = isGlobalCapabilityActive(activeRole, cap)
                    const isDefault = defaults.has(cap.key.toLowerCase())
                    const label = e.toggleCapability(activeRole.label, cap.label)

                    return (
                      <ListRow
                        action={
                          <div className="flex items-center gap-2">
                            {isDefault ? (
                              <span
                                className="inline-flex size-5 items-center justify-center rounded-full text-(--ui-text-tertiary)"
                                title={isZh ? '该名手默认携带' : 'Default capability'}
                              >
                                <Codicon name="pin" size="0.75rem" />
                              </span>
                            ) : null}
                            <Switch
                              aria-label={label}
                              checked={enabled}
                              disabled={busy || !cap.global_enabled}
                              onCheckedChange={next => void toggleGlobalCapability(activeRole, cap, next)}
                            />
                          </div>
                        }
                        description={cap.description || undefined}
                        icon={
                          <EntityAvatar
                            glyph={
                              group.kind === 'mcp' ? (
                                <Server aria-hidden size={15} stroke={1.75} />
                              ) : group.kind === 'skill' ? (
                                <Sparkles aria-hidden size={15} stroke={1.75} />
                              ) : (
                                <Layers3 aria-hidden size={15} stroke={1.75} />
                              )
                            }
                            monogram={cap.label.slice(0, 2).toUpperCase()}
                          />
                        }
                        key={cap.key}
                        title={cap.label}
                      />
                    )
                  })}
                </SettingsGroup>
              ))}
            </>
          ) : (
            <SettingsGroup title={isZh ? '能力范围' : 'Capabilities'}>
              {legacyCaps.map(cap => {
                const enabled = !legacyDisabled.has(cap.key)
                const label = e.toggleCapability(activeRole.label, cap.label)

                return (
                  <ListRow
                    action={
                      <Switch
                        aria-label={label}
                        checked={enabled}
                        disabled={busy}
                        onCheckedChange={next => void toggleLegacyCapability(activeRole, cap, next)}
                      />
                    }
                    key={cap.key}
                    title={cap.label}
                  />
                )
              })}
            </SettingsGroup>
          )}
        </SettingsContent>
        {customDialog}
      </div>
    )
  }

  // ── 列表页（统一 SettingsGroup + ListRow 卡片） ──
  const allOn = roles.length > 0 && roles.every(role => role.disabled_capabilities.length === 0)

  return (
    <SettingsContent>
      <SettingsPageHeader
        action={
          <div className="flex items-center gap-1.5">
            <Button
              aria-label={isZh ? '新建名手' : 'New Virtuoso'}
              onClick={openCreateDialog}
              size="icon-sm"
              title={isZh ? '新建自定义名手' : 'New Custom Virtuoso'}
              type="button"
              variant="outline"
            >
              <Plus aria-hidden size={15} stroke={1.75} />
            </Button>
            {roles.length > 0 ? (
              <Button
                aria-label={allOn ? (isZh ? '全部重置为关闭' : 'Disable all defaults') : (isZh ? '恢复全部默认能力' : 'Enable all defaults')}
                disabled={busy}
                onClick={() => void bulkToggle(!allOn)}
                size="icon-sm"
                title={allOn ? (isZh ? '关闭全部默认能力' : 'Disable all defaults') : (isZh ? '恢复全部默认能力' : 'Restore all defaults')}
                type="button"
                variant="ghost"
              >
                <RefreshCw aria-hidden className={busy ? 'animate-spin' : undefined} size={14} stroke={1.75} />
              </Button>
            ) : null}
          </div>
        }
        title={t.skills.tabVirtuosos}
      />

      {roles.length === 0 ? (
        <EmptyState title={e.emptyTitle} />
      ) : (
        <SettingsGroup title={`${t.skills.tabVirtuosos} · ${roles.length}`}>
          {roles.map(role => {
            const activeCount =
              globalPool.length > 0
                ? globalPool.filter(cap => isGlobalCapabilityActive(role, cap)).length
                : defaultCapabilities(role, pool).filter(cap => !role.disabled_capabilities.includes(cap.key)).length

            const totalCount = globalPool.length > 0 ? globalPool.length : defaultCapabilities(role, pool).length
            const modelText = role.model ? displayModelName(role.model) : t.console.virtuosoModelFollow
            const roleLabel = localizedRoleLabel(role, isZh)
            const roleDuty = localizedRoleDuty(role, isZh)
            const appearance = roleAppearance(role, appearances)

            return (
              <ListRow
                action={
                  <div className="flex items-center gap-2">
                    <span
                      className="hidden max-w-36 truncate text-[12px] text-(--ui-text-tertiary) sm:inline"
                      title={modelText}
                    >
                      {modelText}
                    </span>
                    <Badge variant="muted">
                      {activeCount}/{totalCount}
                    </Badge>
                    <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={15} stroke={1.75} />
                  </div>
                }
                description={roleDuty ? <span className="line-clamp-1">{roleDuty}</span> : undefined}
                icon={
                  <div
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border"
                    style={
                      appearance.color
                        ? {
                            backgroundColor: `color-mix(in srgb, ${appearance.color} 14%, transparent)`,
                            borderColor: `color-mix(in srgb, ${appearance.color} 32%, transparent)`,
                            color: appearance.color
                          }
                        : {
                            backgroundColor: 'var(--ui-bg-secondary)',
                            borderColor: 'var(--ui-stroke-tertiary)',
                            color: 'var(--ui-text-secondary)'
                          }
                    }
                  >
                    <AgentIcon icon={appearance.icon} size={16} />
                  </div>
                }
                key={role.key}
                onActivate={() => setSelectedRoleKey(role.key)}
                title={
                  <span className="flex items-center gap-1.5">
                    <span className="truncate">{roleLabel}</span>
                    {role.custom ? (
                      <span
                        className="inline-flex size-4 items-center justify-center text-(--ui-text-tertiary)"
                        title={isZh ? '自定义名手' : 'Custom Virtuoso'}
                      >
                        <Codicon name="sparkle" size="0.72rem" />
                      </span>
                    ) : null}
                  </span>
                }
              />
            )
          })}
        </SettingsGroup>
      )}
      {customDialog}
    </SettingsContent>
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
