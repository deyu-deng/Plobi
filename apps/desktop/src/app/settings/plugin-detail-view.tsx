import { useEffect, useState } from 'react'

import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { usePluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { grantFingerprintState, grantKeyOf, isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  type IconComponent,
  Layers3,
  LayoutGrid,
  Loader2,
  Plug,
  RefreshCw,
  Server,
  Settings,
  ShieldLock,
  Sparkles,
  Terminal,
  Trash2,
  Wrench
} from '@/lib/icons'
import {
  getPluginCatalog,
  getPluginSettings,
  type PluginCapabilityRow,
  type PluginCatalogEntry,
  type PluginHubRow,
  type PluginManifestListItem,
  type PluginSettingField,
  savePluginSettings,
  togglePluginCatalogEntry
} from '@/plobi'

import { EntityAvatar } from './entity-avatar'
import { PluginBrandAvatar } from './plugin-brand-icon'
import {
  capabilitiesOf,
  capabilityAccessOf,
  declaredCapabilitiesOf,
  displayNameOf,
  localizedDescription,
  localizedLabel,
  pluginGroupOf
} from './plugins-list-model'
import { ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import { ConversationList } from './sources/conversation-list'
import type { SettingsView } from './types'

const CAPABILITY_ICONS: Record<string, string> = {
  'fs.read': 'file',
  'fs.write': 'edit',
  'net.fetch': 'globe',
  'config.read': 'settings-gear',
  'config.write': 'settings-gear',
  'model.invoke': 'sparkle',
  'tools.register': 'terminal',
  'ui.render': 'screen-full'
}

const ORIGIN_META: Record<string, { icon: string; zh: string; en: string }> = {
  system: { icon: 'shield', zh: '系统核心', en: 'System' },
  official: { icon: 'verified-filled', zh: '官方内置', en: 'Official' },
  community: { icon: 'globe', zh: '社区扩展', en: 'Community' },
  'local-created': { icon: 'sparkle', zh: '本地创作', en: 'Local Created' }
}

const CATEGORY_META: Record<string, { icon: string; zh: string; en: string }> = {
  core: { icon: 'settings-gear', zh: '系统核心', en: 'Core' },
  productivity: { icon: 'calendar', zh: '效率日程', en: 'Productivity' },
  workspace: { icon: 'window', zh: '工作区', en: 'Workspace' },
  knowledge: { icon: 'book', zh: '知识与笔记', en: 'Knowledge' },
  comms: { icon: 'comment-discussion', zh: '通讯渠道', en: 'Comms' },
  models: { icon: 'sparkle', zh: '模型服务', en: 'Models' },
  agents: { icon: 'hubot', zh: '智能体', en: 'Agents' },
  media: { icon: 'file-media', zh: '媒体处理', en: 'Media' },
  sources: { icon: 'database', zh: '数据源', en: 'Sources' }
}

const RUNTIME_META: Record<string, { icon: string; zh: string; en: string }> = {
  'mcp-stdio': { icon: 'terminal', zh: 'MCP (stdio)', en: 'MCP (stdio)' },
  'mcp-http': { icon: 'globe', zh: 'MCP (HTTP)', en: 'MCP (HTTP)' },
  'acp-guest': { icon: 'plug', zh: 'ACP 客席', en: 'ACP Guest' },
  provider: { icon: 'cloud', zh: '模型提供方', en: 'Provider' },
  'host-enhanced': { icon: 'layers', zh: '宿主增强', en: 'Host Enhanced' },
  'skill-only': { icon: 'book', zh: '纯技能', en: 'Skill Only' },
  'ui-only': { icon: 'layout', zh: '纯界面', en: 'UI Only' }
}

const ACCENT_TINTS = [
  'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
  'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20',
  'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20',
  'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20',
  'bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20'
] as const

function hashString(input: string): number {
  let hash = 0

  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0
  }

  return Math.abs(hash)
}

export function pluginTintClass(key: string): string {
  return ACCENT_TINTS[hashString(key) % ACCENT_TINTS.length]
}

interface NormalizedManifestEntry {
  key: string
  title: string
  description?: string
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()

    return trimmed.length > 0 ? trimmed : undefined
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  return undefined
}

function normalizeManifestEntry(
  entry: PluginManifestListItem,
  fallbackPrefix: string,
  index: number
): NormalizedManifestEntry | null {
  if (typeof entry === 'string') {
    const text = entry.trim()

    if (!text) {return null}

    return { key: `${fallbackPrefix}:${text}:${index}`, title: text }
  }

  if (entry && typeof entry === 'object') {
    const record = entry as Record<string, unknown>
    const label = asNonEmptyString(record.label)
    const name = asNonEmptyString(record.name)
    const key = asNonEmptyString(record.key)
    const id = asNonEmptyString(record.id)
    const title = label ?? name ?? key ?? id ?? `${fallbackPrefix}-${index + 1}`
    const description = asNonEmptyString(record.description) ?? asNonEmptyString(record.path)

    return {
      key: `${fallbackPrefix}:${key ?? id ?? name ?? label ?? index}:${index}`,
      title,
      description
    }
  }

  return null
}

function normalizeManifestList(
  items: PluginManifestListItem[] | undefined,
  fallbackPrefix: string
): NormalizedManifestEntry[] {
  if (!Array.isArray(items)) {return []}

  return items
    .map((item, idx) => normalizeManifestEntry(item, fallbackPrefix, idx))
    .filter((item): item is NormalizedManifestEntry => item !== null)
}

export interface PluginDetailViewProps {
  row: PluginHubRow
  capabilities: PluginCapabilityRow | undefined
  glyph: IconComponent | undefined
  busy: boolean
  rowError: string | undefined
  own: { id: string; label: string } | undefined
  onBack: () => void
  onRefresh: () => void
  onToggle: (next: boolean) => void
  onToggleCapability: (capability: string, granted: boolean) => void
  onOpenView?: (next: SettingsView) => void
  onUpdate?: () => void
  updating?: boolean
  onRemove?: () => void
  onFail: (cause: unknown) => void
  onRowError: (message: string) => void
  onClearRowError: () => void
  onClearGlobalError: () => void
}

export function PluginDetailView({
  row,
  capabilities,
  glyph: GlyphIcon,
  busy,
  rowError,
  own,
  onBack,
  onRefresh,
  onToggle,
  onToggleCapability,
  onOpenView,
  onUpdate,
  updating,
  onRemove,
  onFail,
  onRowError,
  onClearRowError,
  onClearGlobalError
}: PluginDetailViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const grant = usePluginGrantContext()
  const [arming, setArming] = useState(false)
  const hasCatalog = Boolean(row.has_catalog)
  const [registryEntries, setRegistryEntries] = useState<PluginCatalogEntry[]>([])
  const [registryLoading, setRegistryLoading] = useState(false)
  const [registryUnavailable, setRegistryUnavailable] = useState(false)
  const [registryQuery, setRegistryQuery] = useState('')
  const [togglingAdapter, setTogglingAdapter] = useState('')

  const loadPluginCatalog = (refresh = false) => {
    setRegistryLoading(true)
    setRegistryUnavailable(false)

    void getPluginCatalog(row.name, refresh)
      .then(res => {
        setRegistryEntries(res.entries ?? [])
        setRegistryUnavailable(!res.ok)
      })
      .catch(() => {
        setRegistryEntries([])
        setRegistryUnavailable(true)
      })
      .finally(() => setRegistryLoading(false))
  }

  useEffect(() => {
    if (!hasCatalog) {
      return
    }

    loadPluginCatalog(false)
  }, [hasCatalog, row.name])

  const summaryOf = (entry: PluginCatalogEntry): string | undefined => {
    if (entry.summary) {
      if (typeof entry.summary === 'string') {
        const text = entry.summary.trim()

        if (text) {
          return text
        }
      } else if (isZh && entry.summary.zh?.trim()) {
        return entry.summary.zh.trim()
      } else if (entry.summary.en?.trim() || entry.summary.zh?.trim()) {
        return entry.summary.en?.trim() || entry.summary.zh?.trim()
      }
    }

    return entry.description?.trim() || undefined
  }

  const handleToggleAdapter = (adapter: PluginCatalogEntry, next: boolean) => {
    setTogglingAdapter(adapter.id)
    onClearRowError()

    void togglePluginCatalogEntry(
      row.name,
      {
        id: adapter.id,
        name: adapter.name,
        icon: adapter.icon,
        description: adapter.description,
        summary: adapter.summary,
        package: adapter.package,
        providers: adapter.providers,
        version: adapter.version
      },
      next
    )
      .then(() => {
        setRegistryEntries(prev =>
          prev.map(item => (item.id === adapter.id ? { ...item, enabled: next } : item))
        )
        onRefresh()
      })
      .catch((cause: unknown) => onFail(cause))
      .finally(() => setTogglingAdapter(''))
  }

  const filteredRegistry = registryEntries.filter(entry => {
    const q = registryQuery.trim().toLowerCase()

    if (!q) {
      return true
    }

    return (
      entry.name.toLowerCase().includes(q) ||
      entry.id.toLowerCase().includes(q) ||
      (entry.package ?? '').toLowerCase().includes(q) ||
      (entry.providers ?? []).some(p => p.toLowerCase().includes(q)) ||
      (summaryOf(entry) ?? '').toLowerCase().includes(q)
    )
  })

  const name = row.key ?? row.name
  const displayName = displayNameOf(row, t.pluginNames)
  const on = row.runtime_status === 'enabled'
  const experimental = isExperimentalPluginRow(row)
  const denials = usePluginBridgeDenials(name)

  const groupId = pluginGroupOf(row)

  const groupLabel =
    groupId === 'workspace'
      ? isZh
        ? '工作台与效率'
        : 'Workspace & Productivity'
      : groupId === 'comms'
        ? isZh
          ? '沟通与渠道'
          : 'Communication'
        : groupId === 'sources'
          ? isZh
            ? '数据源与市场'
            : 'Sources & Markets'
          : groupId === 'media'
            ? isZh
              ? '媒体与创作'
              : 'Media & Creative'
            : groupId === 'providers'
              ? t.settings.plugins.providersSection
              : groupId === 'guests'
                ? t.settings.plugins.guestsSection
                : groupId === 'experimental'
                  ? t.settings.plugins.experimentalSection
                  : t.settings.plugins.systemSection

  const collectionLabel = row.collection
    ? localizedLabel(row.collection.name, t.pluginNames, row.collection.id)
    : ''

  const developerLabel = row.developer?.trim()
    ? row.developer.startsWith('@')
      ? row.developer
      : `@${row.developer}`
    : row.official
      ? '@Plobi'
      : '—'

  const sourceLabel = row.source ? (t.settings.plugins.sourceLabels[row.source] ?? row.source) : '—'

  const skills = normalizeManifestList(row.skills, 'skill')
  const toolsets = normalizeManifestList(row.toolsets, 'toolset')
  const providesTools = normalizeManifestList(row.provides_tools, 'tool')
  const mcpServers = normalizeManifestList(row.mcp_servers, 'mcp')
  const guestLegs = Array.isArray(row.guest_legs) ? row.guest_legs : []
  const workspaceTabs = Array.isArray(row.workspace_tabs) ? row.workspace_tabs : []

  const declaredNames = declaredCapabilitiesOf(row)
  const capabilitiesList = capabilities ? capabilitiesOf(capabilities) : []
  const shownCapNames = declaredNames.length > 0 ? declaredNames : capabilitiesList.map(item => item.name)
  const capRows = new Map(capabilitiesList.map(item => [item.name, item]))

  const approveKey = grantKeyOf(name)

  const grantState =
    approveKey === '' ? 'missing' : grantFingerprintState(grant.approved.get(approveKey), row.fingerprint)

  const approved = grantState === 'match'
  const needsReapproval = grantState === 'mismatch' || grantState === 'legacy'

  const connectorsCount = toolsets.length + providesTools.length + mcpServers.length

  const originKey = row.origin ?? (row.official ? 'official' : 'community')
  const categoryKey = row.category ?? ''
  const runtimeKey = row.runtime ?? ''
  const originMeta = ORIGIN_META[originKey]
  const categoryMeta = categoryKey ? CATEGORY_META[categoryKey] : undefined
  const runtimeMeta = runtimeKey ? RUNTIME_META[runtimeKey] : undefined

  const manifestWarnings = Array.isArray(row.manifest_warnings) ? row.manifest_warnings : []
  const contextInjections = Array.isArray(row.context) ? row.context : []
  const dataDirs = Array.isArray(row.data_dirs) ? row.data_dirs : []
  const settingsSchema: PluginSettingField[] = Array.isArray(row.settings_schema) ? row.settings_schema : []
  const mcpBackend = row.mcp && typeof row.mcp === 'object' ? row.mcp : null
  const acpBackend = row.acp && typeof row.acp === 'object' ? row.acp : null

  const hasContractSection =
    manifestWarnings.length > 0 ||
    Boolean(mcpBackend) ||
    Boolean(acpBackend) ||
    contextInjections.length > 0 ||
    dataDirs.length > 0

  const contractCount =
    manifestWarnings.length +
    (mcpBackend ? 1 : 0) +
    (acpBackend ? 1 : 0) +
    contextInjections.length +
    dataDirs.length

  const [pluginSettingValues, setPluginSettingValues] = useState<Record<string, unknown>>({})
  const [savingSettingKey, setSavingSettingKey] = useState('')
  const [savedSettingKey, setSavedSettingKey] = useState('')

  useEffect(() => {
    if (settingsSchema.length === 0) {
      setPluginSettingValues({})

      return
    }

    let cancelled = false

    void getPluginSettings(row.name)
      .then(res => {
        if (!cancelled && res.values && typeof res.values === 'object') {
          setPluginSettingValues(res.values)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPluginSettingValues({})
        }
      })

    return () => {
      cancelled = true
    }
  }, [row.name, settingsSchema.length])

  const commitPluginSetting = (key: string, nextValue: unknown) => {
    setSavingSettingKey(key)
    onClearRowError()

    void savePluginSettings(row.name, { [key]: nextValue })
      .then(res => {
        if (res.values && typeof res.values === 'object') {
          setPluginSettingValues(res.values)
        } else {
          setPluginSettingValues(prev => ({ ...prev, [key]: nextValue }))
        }

        setSavedSettingKey(key)
        window.setTimeout(() => {
          setSavedSettingKey(current => (current === key ? '' : current))
        }, 1400)
      })
      .catch((cause: unknown) => onFail(cause))
      .finally(() => setSavingSettingKey(current => (current === key ? '' : current)))
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <button
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onBack}
              type="button"
            >
              <ChevronLeft aria-hidden size={15} stroke={1.75} />
              <span>{t.settings.plugins.title}</span>
            </button>
            <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
            <span className="truncate font-medium text-(--ui-text-primary)">{displayName}</span>
          </nav>
        }
        right={
          <>
            <button
              aria-label={t.settings.plugins.refresh}
              className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onRefresh}
              title={t.settings.plugins.refresh}
              type="button"
            >
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            </button>
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] text-(--ui-text-secondary)">
                {on ? t.settings.plugins.statusEnabled : t.settings.plugins.statusDisabled}
              </span>
              <Switch
                aria-label={`${displayName} · ${t.settings.plugins.toggleHint}`}
                checked={on}
                disabled={busy}
                onCheckedChange={onToggle}
              />
            </div>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          action={
            <div className="flex shrink-0 items-center gap-2">
              {own ? (
                <Button onClick={() => onOpenView?.(`config:${own.id}`)} size="sm" type="button" variant="outline">
                  <Settings aria-hidden size={14} stroke={1.75} />
                  {t.settings.plugins.openSettings}
                </Button>
              ) : null}
              {onUpdate ? (
                <Button disabled={updating} onClick={onUpdate} size="sm" type="button" variant="outline">
                  {updating ? (
                    <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
                  ) : (
                    <RefreshCw aria-hidden size={14} stroke={1.75} />
                  )}
                  {row.updatable || row.source === 'git' || row.name === 'magpie'
                    ? t.shell.statusbar.update
                    : isZh
                      ? '检查更新'
                      : 'Check update'}
                </Button>
              ) : null}
              {onRemove ? (
                arming ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setArming(false)
                        onRemove()
                      }}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      <Trash2 aria-hidden size={14} stroke={1.75} />
                      {t.settings.plugins.removeConfirm}
                    </Button>
                    <Button disabled={busy} onClick={() => setArming(false)} size="sm" type="button" variant="ghost">
                      {t.settings.plugins.removeCancel}
                    </Button>
                  </div>
                ) : (
                  <Button disabled={busy} onClick={() => setArming(true)} size="sm" type="button" variant="ghost">
                    <Trash2 aria-hidden size={14} stroke={1.75} />
                    {t.settings.plugins.remove}
                  </Button>
                )
              ) : null}
            </div>
          }
          description={localizedDescription(row.description, t.pluginDescriptions) || undefined}
          title={
            <span className="flex items-center gap-2.5">
              <PluginBrandAvatar
                fallbackIcon={GlyphIcon}
                icon={row.icon}
                id={name}
                kind={row.kind}
                name={displayName}
              />
              <span className="truncate">{displayName}</span>
              <span className="inline-flex items-center gap-1">
                {originMeta ? (
                  <span
                    aria-label={`${isZh ? '来源' : 'Origin'}: ${isZh ? originMeta.zh : originMeta.en}`}
                    className="inline-flex size-6 items-center justify-center rounded-full border border-(--ui-stroke-secondary) bg-(--ui-bg-secondary) text-(--ui-text-secondary)"
                    title={`${isZh ? '来源' : 'Origin'} · ${isZh ? originMeta.zh : originMeta.en}`}
                  >
                    <Codicon name={originMeta.icon} size="0.8rem" />
                  </span>
                ) : null}
                {categoryMeta ? (
                  <span
                    aria-label={`${isZh ? '分类' : 'Category'}: ${isZh ? categoryMeta.zh : categoryMeta.en}`}
                    className="inline-flex size-6 items-center justify-center rounded-full border border-(--ui-stroke-secondary) bg-(--ui-bg-secondary) text-(--ui-text-secondary)"
                    title={`${isZh ? '分类' : 'Category'} · ${isZh ? categoryMeta.zh : categoryMeta.en}`}
                  >
                    <Codicon name={categoryMeta.icon} size="0.8rem" />
                  </span>
                ) : null}
                {runtimeMeta ? (
                  <span
                    aria-label={`${isZh ? '运行形态' : 'Runtime'}: ${isZh ? runtimeMeta.zh : runtimeMeta.en}`}
                    className="inline-flex size-6 items-center justify-center rounded-full border border-(--ui-stroke-secondary) bg-(--ui-bg-secondary) text-(--ui-text-secondary)"
                    title={`${isZh ? '运行形态' : 'Runtime'} · ${isZh ? runtimeMeta.zh : runtimeMeta.en}`}
                  >
                    <Codicon name={runtimeMeta.icon} size="0.8rem" />
                  </span>
                ) : null}
                {manifestWarnings.length > 0 ? (
                  <span
                    aria-label={`${isZh ? '契约校验告警' : 'Manifest warnings'}: ${manifestWarnings.length}`}
                    className="inline-flex size-6 items-center justify-center rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                    title={`${isZh ? '契约校验告警' : 'Manifest warnings'} (${manifestWarnings.length}): ${manifestWarnings.join('; ')}`}
                  >
                    <Codicon name="warning" size="0.8rem" />
                  </span>
                ) : null}
              </span>
              {experimental ? <Badge variant="default">{t.settings.plugins.experimentalBadge}</Badge> : null}
              {row.auth_required ? <Badge variant="muted">{t.settings.plugins.authNeeded}</Badge> : null}
            </span>
          }
        />

        {rowError ? (
          <SettingsGroup tone="danger">
            <p className="py-2.5 text-[13px] text-destructive">{rowError}</p>
          </SettingsGroup>
        ) : null}

        {/* 基本信息（统一 SettingsGroup + ListRow） */}
        <SettingsGroup title={isZh ? '基本信息' : 'Details'}>
          <ListRow
            action={<span className="text-[13px] font-medium text-foreground">{developerLabel}</span>}
            title={isZh ? '开发者' : 'Developer'}
          />
          <ListRow
            action={<span className="font-mono text-[12.5px] text-foreground">{row.version ? `v${row.version}` : '—'}</span>}
            title={isZh ? '版本' : 'Version'}
          />
          <ListRow
            action={
              <span className="text-[13px] text-foreground">
                {collectionLabel ? `${groupLabel} · ${collectionLabel}` : groupLabel}
              </span>
            }
            title={isZh ? '分类' : 'Category'}
          />
          <ListRow
            action={<span className="text-[13px] text-foreground">{sourceLabel}</span>}
            title={isZh ? '来源' : 'Source'}
          />
          <ListRow
            action={<span className="font-mono text-[12px] text-(--ui-text-secondary)">{row.name}</span>}
            title={isZh ? '标识' : 'ID'}
          />
        </SettingsGroup>

        {/* 插件私有设置（由 plugin.json settings_schema 驱动，混合保存：开关/下拉即时保存，文本/密钥失焦或点图标保存） */}
        {settingsSchema.length > 0 ? (
          <SettingsGroup
            title={`${isZh ? '插件设置' : 'Plugin Settings'} · ${settingsSchema.length}`}
          >
            {settingsSchema.map(field => {
              const rawVal = pluginSettingValues[field.key] ?? field.default
              const fieldLabel = field.label?.trim() || field.key
              const isSaving = savingSettingKey === field.key
              const isSaved = savedSettingKey === field.key

              if (field.type === 'boolean') {
                return (
                  <ListRow
                    action={
                      <Switch
                        aria-label={fieldLabel}
                        checked={Boolean(rawVal)}
                        disabled={isSaving}
                        onCheckedChange={next => commitPluginSetting(field.key, next)}
                      />
                    }
                    description={field.description || undefined}
                    key={field.key}
                    title={fieldLabel}
                  />
                )
              }

              if (field.type === 'select') {
                const options = Array.isArray(field.options) ? field.options : []

                return (
                  <ListRow
                    action={
                      <div className="flex items-center gap-1.5">
                        {isSaved ? (
                          <Check
                            aria-label={isZh ? '已保存' : 'Saved'}
                            className="text-emerald-600 dark:text-emerald-400"
                            size={14}
                            stroke={2}
                          />
                        ) : null}
                        <select
                          aria-label={fieldLabel}
                          className="h-8 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 text-[13px] text-(--ui-text-primary) outline-none focus:border-primary"
                          disabled={isSaving}
                          onChange={event => commitPluginSetting(field.key, event.target.value)}
                          value={typeof rawVal === 'string' ? rawVal : String(rawVal ?? '')}
                        >
                          {options.map(opt => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label?.trim() || opt.value}
                            </option>
                          ))}
                        </select>
                      </div>
                    }
                    description={field.description || undefined}
                    key={field.key}
                    title={fieldLabel}
                  />
                )
              }

              if (field.type === 'conversations') {
                return (
                  <div className="py-2.5" key={field.key}>
                    <div className="mb-2 min-w-0">
                      <p className="text-[13px] font-medium text-(--ui-text-primary)">{fieldLabel}</p>
                      {field.description ? (
                        <p className="mt-0.5 text-[12px] text-(--ui-text-tertiary)">{field.description}</p>
                      ) : null}
                    </div>
                    <div className="rounded-lg bg-(--ui-bg-secondary) p-3" data-testid={`plugin-conversations-${row.name}`}>
                      <ConversationList labels={t.settings.sources} source={row.name} />
                    </div>
                  </div>
                )
              }

              const inputValue =
                field.type === 'list'
                  ? Array.isArray(rawVal)
                    ? rawVal.join(', ')
                    : String(rawVal ?? '')
                  : String(rawVal ?? '')

              const parseDraft = (draft: string): unknown => {
                if (field.type === 'number') {
                  const trimmed = draft.trim()

                  return trimmed === '' ? null : Number(trimmed)
                }

                if (field.type === 'list') {
                  return draft
                    .split(',')
                    .map(s => s.trim())
                    .filter(Boolean)
                }

                return draft
              }

              return (
                <ListRow
                  action={
                    <div className="flex items-center gap-1.5">
                      <input
                        aria-label={fieldLabel}
                        className="h-8 w-44 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2.5 text-[13px] text-(--ui-text-primary) outline-none placeholder:text-(--ui-text-tertiary) focus:border-primary sm:w-56"
                        disabled={isSaving}
                        onBlur={() => commitPluginSetting(field.key, parseDraft(inputValue))}
                        onChange={event =>
                          setPluginSettingValues(prev => ({
                            ...prev,
                            [field.key]: parseDraft(event.target.value)
                          }))
                        }
                        placeholder={field.type === 'list' ? (isZh ? '逗号分隔' : 'Comma-separated') : undefined}
                        type={
                          field.type === 'password'
                            ? 'password'
                            : field.type === 'number'
                              ? 'number'
                              : 'text'
                        }
                        value={inputValue}
                      />
                      <button
                        aria-label={isZh ? `保存 ${fieldLabel}` : `Save ${fieldLabel}`}
                        className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
                        disabled={isSaving}
                        onClick={() => commitPluginSetting(field.key, parseDraft(inputValue))}
                        title={isZh ? '保存' : 'Save'}
                        type="button"
                      >
                        {isSaving ? (
                          <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
                        ) : (
                          <Check
                            aria-hidden
                            className={isSaved ? 'text-emerald-600 dark:text-emerald-400' : undefined}
                            size={14}
                            stroke={1.75}
                          />
                        )}
                      </button>
                    </div>
                  }
                  description={field.description || undefined}
                  key={field.key}
                  title={fieldLabel}
                />
              )
            })}
          </SettingsGroup>
        ) : null}

        {/* 契约与宣言（仅图标优先 + 悬浮提示） */}
        {hasContractSection ? (
          <SettingsGroup title={`${isZh ? '契约与宣言' : 'Contract & Declarations'} · ${contractCount}`}>
            {manifestWarnings.map((warning, idx) => (
              <ListRow
                icon={
                  <EntityAvatar
                    glyph={<Codicon className="text-amber-600 dark:text-amber-400" name="warning" size="0.9rem" />}
                    monogram="!"
                  />
                }
                key={`warn-${idx}`}
                title={
                  <span
                    className="block truncate text-[13px] text-amber-700 dark:text-amber-300"
                    title={warning}
                  >
                    {warning}
                  </span>
                }
              />
            ))}
            {mcpBackend ? (
              <ListRow
                action={
                  <span
                    className="inline-flex size-6 items-center justify-center rounded-md text-(--ui-text-tertiary)"
                    title={String(mcpBackend.transport ?? mcpBackend.url ?? mcpBackend.command ?? 'MCP')}
                  >
                    <Codicon name={String(mcpBackend.transport ?? '').includes('http') ? 'globe' : 'terminal'} size="0.85rem" />
                  </span>
                }
                icon={
                  <EntityAvatar
                    glyph={<Codicon name="server-process" size="0.9rem" />}
                    monogram="MC"
                  />
                }
                title={
                  <span
                    className="font-mono text-[13px]"
                    title={JSON.stringify(mcpBackend)}
                  >
                    {asNonEmptyString(mcpBackend.command) ?? asNonEmptyString(mcpBackend.url) ?? 'MCP'}
                  </span>
                }
              />
            ) : null}
            {acpBackend ? (
              <ListRow
                action={
                  <span
                    className="inline-flex size-6 items-center justify-center rounded-md text-(--ui-text-tertiary)"
                    title={String(acpBackend.command ?? 'ACP')}
                  >
                    <Codicon name="plug" size="0.85rem" />
                  </span>
                }
                icon={
                  <EntityAvatar
                    glyph={<Codicon name="plug" size="0.9rem" />}
                    monogram="AC"
                  />
                }
                title={
                  <span
                    className="font-mono text-[13px]"
                    title={JSON.stringify(acpBackend)}
                  >
                    {asNonEmptyString(acpBackend.command) ?? 'ACP'}
                  </span>
                }
              />
            ) : null}
            {contextInjections.map((ctx, idx) => {
              const ctxTitle =
                asNonEmptyString(ctx.id) ??
                asNonEmptyString(ctx.file) ??
                asNonEmptyString(ctx.path) ??
                `context-${idx + 1}`

              const ctxHint = [
                asNonEmptyString(ctx.file) ?? asNonEmptyString(ctx.path),
                asNonEmptyString(ctx.position),
                typeof ctx.priority === 'number' ? `p${ctx.priority}` : undefined,
                typeof ctx.max_chars === 'number' ? `${ctx.max_chars} chars` : undefined,
                asNonEmptyString(ctx.description)
              ]
                .filter(Boolean)
                .join(' · ')

              return (
                <ListRow
                  action={
                    ctxHint ? (
                      <span
                        className="inline-flex size-6 items-center justify-center rounded-md text-(--ui-text-tertiary)"
                        title={ctxHint}
                      >
                        <Codicon name="info" size="0.85rem" />
                      </span>
                    ) : undefined
                  }
                  icon={
                    <EntityAvatar
                      glyph={<Codicon name="zap" size="0.9rem" />}
                      monogram="CT"
                    />
                  }
                  key={`ctx-${ctxTitle}-${idx}`}
                  title={
                    <span className="font-mono text-[13px]" title={ctxHint || ctxTitle}>
                      {ctxTitle}
                    </span>
                  }
                />
              )
            })}
            {dataDirs.map((dir, idx) => (
              <ListRow
                icon={
                  <EntityAvatar
                    glyph={<Codicon name="folder" size="0.9rem" />}
                    monogram="DR"
                  />
                }
                key={`dir-${dir}-${idx}`}
                title={
                  <span className="font-mono text-[13px]" title={dir}>
                    {dir}
                  </span>
                }
              />
            ))}
          </SettingsGroup>
        ) : null}

        {/* 通用插件目录（由插件自包含的 catalog 命令返回图标、名称与描述） */}
        {hasCatalog ? (
          <SettingsGroup
            action={
              <Button
                disabled={registryLoading}
                onClick={() => loadPluginCatalog(true)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <RefreshCw aria-hidden className={registryLoading ? 'animate-spin' : undefined} size={13} stroke={1.75} />
                {t.settings.plugins.refresh}
              </Button>
            }
            description={t.settings.plugins.registryNote}
            title={`${t.settings.plugins.registryTitle}${registryEntries.length > 0 ? ` · ${registryEntries.length}` : ''}`}
          >
            {registryEntries.length > 0 ? (
              <div className="px-3 py-2">
                <input
                  aria-label={t.settings.plugins.registrySearchPlaceholder}
                  className="w-full rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2.5 py-1.5 text-[13px] outline-none placeholder:text-(--ui-text-tertiary) focus:border-primary"
                  onChange={e => setRegistryQuery(e.target.value)}
                  placeholder={t.settings.plugins.registrySearchPlaceholder}
                  type="search"
                  value={registryQuery}
                />
              </div>
            ) : null}
            {registryLoading && registryEntries.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-(--ui-text-tertiary)">{t.settings.plugins.registryLoading}</p>
            ) : registryUnavailable && registryEntries.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-(--ui-text-tertiary)">{t.settings.plugins.registryError}</p>
            ) : filteredRegistry.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-(--ui-text-tertiary)">{t.settings.plugins.registryEmpty}</p>
            ) : (
              filteredRegistry.map(adapter => {
                const toggling = togglingAdapter === adapter.id
                const desc = summaryOf(adapter)
                const iconUrl = adapter.icon?.trim()

                return (
                  <ListRow
                    action={
                      <Switch
                        aria-label={adapter.name}
                        checked={adapter.enabled}
                        disabled={toggling}
                        onCheckedChange={next => handleToggleAdapter(adapter, next)}
                      />
                    }
                    description={desc}
                    icon={
                      iconUrl && /^(https?:|data:image\/)/.test(iconUrl) ? (
                        <img
                          alt={adapter.name}
                          className="size-7 rounded-md object-contain"
                          src={iconUrl}
                        />
                      ) : (
                        <EntityAvatar
                          glyph={<Plug aria-hidden size={15} stroke={1.75} />}
                          monogram={adapter.name.slice(0, 2).toUpperCase()}
                        />
                      )
                    }
                    key={adapter.id}
                    title={adapter.name}
                  />
                )
              })
            )}
          </SettingsGroup>
        ) : null}

        {/* 技能列表 */}
        {skills.length > 0 ? (
          <SettingsGroup title={`${isZh ? '技能' : 'Skills'} · ${skills.length}`}>
            {skills.map(skill => (
              <ListRow
                description={skill.description}
                icon={<EntityAvatar glyph={<Sparkles aria-hidden size={15} stroke={1.75} />} monogram="SK" />}
                key={skill.key}
                title={skill.title}
              />
            ))}
          </SettingsGroup>
        ) : null}

        {/* 工具与连接器 */}
        {connectorsCount > 0 ? (
          <SettingsGroup title={`${isZh ? '工具与连接器' : 'Tools & Connectors'} · ${connectorsCount}`}>
            {toolsets.map(ts => (
              <ListRow
                action={
                  <span className={`text-[12px] ${on ? 'text-emerald-600 dark:text-emerald-400' : 'text-(--ui-text-tertiary)'}`}>
                    {on ? (isZh ? '可用' : 'Active') : (isZh ? '已停用' : 'Disabled')}
                  </span>
                }
                description={ts.description ?? (isZh ? '工具集' : 'Toolset')}
                icon={<EntityAvatar glyph={<Layers3 aria-hidden size={15} stroke={1.75} />} monogram="TS" />}
                key={ts.key}
                title={ts.title}
              />
            ))}
            {providesTools.map(tool => (
              <ListRow
                action={
                  <span className={`text-[12px] ${on ? 'text-emerald-600 dark:text-emerald-400' : 'text-(--ui-text-tertiary)'}`}>
                    {on ? (isZh ? '可用' : 'Active') : (isZh ? '已停用' : 'Disabled')}
                  </span>
                }
                description={tool.description ?? (isZh ? '工具函数' : 'Tool')}
                icon={<EntityAvatar glyph={<Wrench aria-hidden size={15} stroke={1.75} />} monogram="TL" />}
                key={tool.key}
                title={<span className="font-mono text-[13px]">{tool.title}</span>}
              />
            ))}
            {mcpServers.map(server => (
              <ListRow
                description={server.description ?? 'MCP Server'}
                icon={<EntityAvatar glyph={<Server aria-hidden size={15} stroke={1.75} />} monogram="MC" />}
                key={server.key}
                title={server.title}
              />
            ))}
          </SettingsGroup>
        ) : null}

        {/* 客席接入方式 */}
        {guestLegs.length > 0 ? (
          <SettingsGroup title={`${isZh ? '客席接入方式' : 'Guest Transports'} · ${guestLegs.length}`}>
            {guestLegs.map((leg, idx) => {
              const protocol = String(leg.protocol ?? leg.mode ?? leg.kind ?? leg.id ?? `leg-${idx + 1}`)
              const desc = String(leg.description ?? leg.command ?? leg.transport ?? '')

              return (
                <ListRow
                  description={desc || undefined}
                  icon={
                    <EntityAvatar
                      glyph={
                        protocol.toLowerCase().includes('cli') || protocol.toLowerCase().includes('acp') ? (
                          <Terminal aria-hidden size={15} stroke={1.75} />
                        ) : (
                          <Cpu aria-hidden size={15} stroke={1.75} />
                        )
                      }
                      monogram={protocol.slice(0, 2).toUpperCase()}
                    />
                  }
                  key={`${protocol}-${idx}`}
                  title={<span className="uppercase">{protocol}</span>}
                />
              )
            })}
          </SettingsGroup>
        ) : null}

        {/* 工作区页签 */}
        {workspaceTabs.length > 0 ? (
          <SettingsGroup title={`${t.settings.plugins.workspaceTabs} · ${workspaceTabs.length}`}>
            {workspaceTabs.map(tab => (
              <ListRow
                icon={
                  <EntityAvatar
                    glyph={
                      tab.icon ? (
                        <Codicon name={tab.icon} size="0.9rem" />
                      ) : (
                        <LayoutGrid aria-hidden size={15} stroke={1.75} />
                      )
                    }
                    monogram="TB"
                  />
                }
                key={tab.slot_id ?? tab.id ?? tab.label}
                title={tab.label?.trim() || displayName || t.settings.plugins.untitledTab}
              />
            ))}
          </SettingsGroup>
        ) : null}

        {/* 权限与安全边界 */}
        <SettingsGroup
          title={
            shownCapNames.length > 0
              ? `${isZh ? '权限与安全边界' : 'Permissions & Security'} · ${shownCapNames.length}`
              : isZh
                ? '权限与安全边界'
                : 'Permissions & Security'
          }
        >
          {approveKey ? (
            <ListRow
              action={
                <Switch
                  aria-label={`${row.name} · ${t.settings.plugins.approveTitle}`}
                  checked={approved}
                  disabled={experimental || grantState === 'unknown'}
                  onCheckedChange={next => {
                    onClearGlobalError()
                    onClearRowError()
                    grant
                      .setApproved(name, next)
                      .then(saved => {
                        if (!saved && next) {
                          onRowError(
                            t.settings.plugins.rowSaveFailed(displayName, t.settings.plugins.approveUnavailable)
                          )
                        }
                      })
                      .catch((cause: unknown) => onFail(cause))
                  }}
                />
              }
              below={
                needsReapproval || !grant.enabled ? (
                  <p className="mt-1 text-[12px] text-amber-600 dark:text-amber-400">
                    {needsReapproval
                      ? grantState === 'mismatch'
                        ? t.settings.plugins.reapproveChangedHint
                        : t.settings.plugins.reapproveLegacyHint
                      : t.settings.plugins.approveGateOff}
                  </p>
                ) : undefined
              }
              description={experimental ? t.settings.plugins.approveExperimental : t.settings.plugins.approveHint}
              icon={<EntityAvatar glyph={<Plug aria-hidden size={15} stroke={1.75} />} monogram="BR" />}
              title={t.settings.plugins.approveTitle}
            />
          ) : null}

          {shownCapNames.length === 0 ? (
            <ListRow
              icon={<EntityAvatar glyph={<ShieldLock aria-hidden size={15} stroke={1.75} />} monogram="OK" />}
              title={t.settings.plugins.declaredNone}
            />
          ) : (
            shownCapNames.map(capabilityName => {
              const capabilityRow = capRows.get(capabilityName)
              const granted = capabilities?.granted[capabilityName] === true
              const blocked = capabilities?.ungrantable.includes(capabilityName) === true
              const access = capabilityAccessOf(capabilityName)

              const accessLabel =
                access === 'write'
                  ? t.settings.plugins.accessWrite
                  : access === 'read'
                    ? t.settings.plugins.accessRead
                    : ''

              return (
                <ListRow
                  action={
                    capabilityRow ? (
                      <Switch
                        checked={granted}
                        disabled={blocked || !on}
                        onCheckedChange={next => onToggleCapability(capabilityName, next)}
                      />
                    ) : undefined
                  }
                  description={
                    [
                      accessLabel,
                      blocked
                        ? t.settings.plugins.unbounded
                        : capabilityRow
                          ? t.settings.plugins.capabilityDescriptions[capabilityName]
                          : ''
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined
                  }
                  icon={
                    <EntityAvatar
                      glyph={<Codicon name={CAPABILITY_ICONS[capabilityName] ?? 'symbol-misc'} size="0.9rem" />}
                      monogram={capabilityName.slice(0, 2).toUpperCase()}
                    />
                  }
                  key={capabilityName}
                  title={t.settings.plugins.capabilityNames[capabilityName] ?? capabilityName}
                />
              )
            })
          )}

          {denials.length > 0 ? (
            <div className="py-3">
              <p className="mb-1.5 text-[12px] font-medium text-(--ui-text-secondary)">
                {t.settings.plugins.denialsTitle}
              </p>
              <div className="flex flex-col gap-1">
                {denials
                  .slice(-3)
                  .reverse()
                  .map((entry, idx) => (
                    <p className="text-[12px] text-(--ui-text-tertiary)" key={`${entry.at}-${idx}`}>
                      {t.settings.plugins.denialLine(entry.request, entry.code)} ·{' '}
                      {new Date(entry.at).toLocaleTimeString()}
                    </p>
                  ))}
              </div>
            </div>
          ) : null}
        </SettingsGroup>
      </SettingsContent>
    </div>
  )
}
