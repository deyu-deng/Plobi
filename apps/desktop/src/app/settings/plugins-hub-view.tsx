import { type ReactNode, useMemo, useState } from 'react'

import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { SearchField } from '@/components/ui/search-field'
import { useI18n } from '@/i18n'
import {
  ChevronLeft,
  Check,
  type IconComponent,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles
} from '@/lib/icons'
import type { OfficialPluginCatalogRow, PluginHubRow } from '@/plobi'

import { ConfigCard } from './config-card'
import { PluginBrandAvatar } from './plugin-brand-icon'
import {
  collectionBucketsOf,
  displayNameOf,
  hasCollections,
  localizedDescription,
  localizedLabel,
  monogramOf,
  type PluginGroupId,
  pluginTagsOf
} from './plugins-list-model'
import { EmptyState, ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'

const GROUP_DISPLAY_ORDER: readonly PluginGroupId[] = [
  'workspace',
  'comms',
  'sources',
  'media',
  'guests',
  'providers',
  'experimental',
  'system'
]

export interface PluginsHubListViewProps {
  activeCollection?: string
  activeGroup: PluginGroupId | 'all'
  grouped: Record<PluginGroupId, PluginHubRow[]>
  totalCount: number
  shownCount: number
  glyphs: Map<string, IconComponent>
  busy: string
  updatingPlugin: string
  query: string
  onQueryChange: (next: string) => void
  onRefresh: () => void
  onSelectPlugin: (pluginId: string) => void
  onTogglePlugin: (row: PluginHubRow, next: boolean) => void
  onUpdatePlugin: (row: PluginHubRow) => void
  addOpen: boolean
  onToggleAddOpen: () => void
  identifier: string
  onIdentifierChange: (next: string) => void
  onInstall: () => void
  onCopyPrompt: () => void
  note: string
  errorText: string
  onClearError: () => void
  onSetSaveFailed: () => void
  topbarLeft?: ReactNode
}

function PluginConfigCard({
  row,
  glyph: GlyphIcon,
  busy,
  updating,
  onSelect,
  onToggle,
  onUpdate
}: {
  row: PluginHubRow
  glyph: IconComponent | undefined
  busy: boolean
  updating: boolean
  onSelect: () => void
  onToggle: (next: boolean) => void
  onUpdate?: () => void
}) {
  const { t } = useI18n()
  const name = row.key ?? row.name
  const displayName = displayNameOf(row, t.pluginNames)
  const on = row.runtime_status === 'enabled'
  const description = localizedDescription(row.description, t.pluginDescriptions) || (row.source ? t.settings.plugins.sourceLabels[row.source] : '')

  return (
    <ConfigCard
      avatar={
        <PluginBrandAvatar
          fallbackIcon={GlyphIcon}
          icon={row.icon}
          id={name}
          kind={row.kind}
          name={displayName}
        />
      }
      busy={busy}
      checked={on}
      description={description}
      hint={row.auth_required ? t.settings.plugins.authNeeded : undefined}
      mode="toggle"
      monogram={monogramOf(displayName)}
      name={displayName}
      onActivate={onSelect}
      onToggle={onToggle}
      testId={`plugin-row-${name}`}
      toggleLabel={`${displayName} · ${t.settings.plugins.toggleHint}`}
      trailingAction={
        onUpdate ? (
          <Button
            aria-label={t.shell.statusbar.update}
            className="size-7 text-(--ui-text-tertiary) hover:text-foreground"
            disabled={updating}
            onClick={onUpdate}
            size="icon"
            title={t.shell.statusbar.update}
            type="button"
            variant="ghost"
          >
            {updating ? (
              <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
            ) : (
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            )}
          </Button>
        ) : undefined
      }
    />
  )
}

export function PluginsHubListView({
  activeCollection = 'all',
  activeGroup,
  grouped,
  totalCount,
  glyphs,
  busy,
  updatingPlugin,
  query,
  onQueryChange,
  onRefresh,
  onSelectPlugin,
  onTogglePlugin,
  onUpdatePlugin,
  addOpen,
  onToggleAddOpen,
  identifier,
  onIdentifierChange,
  onInstall,
  onCopyPrompt,
  note,
  errorText,
  onClearError,
  topbarLeft
}: PluginsHubListViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [selectedTags, setSelectedTags] = useState<string[]>([])

  const toggleTag = (tag: string) => {
    setSelectedTags(prev => (prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]))
  }

  const groupMeta: Record<PluginGroupId, { title: string; description: string }> = {
    workspace: {
      description: isZh
        ? '工作台、知识库、日程、文档与效率工具插件。'
        : 'Workspace, knowledge base, agenda, and productivity plugins.',
      title: isZh ? '工作台与效率' : 'Workspace & Productivity'
    },
    comms: {
      description: isZh
        ? '邮件、微信、即时通讯与消息渠道接入插件。'
        : 'Email, messaging, and communication channel plugins.',
      title: isZh ? '沟通与渠道' : 'Communication'
    },
    sources: {
      description: isZh
        ? '外部数据源、搜索服务、API 集成与能力市场（如 Agoragentic）。'
        : 'External data sources, APIs, and capability marketplaces.',
      title: isZh ? '数据源与市场' : 'Sources & Markets'
    },
    media: {
      description: isZh
        ? '音频、图像、视频与创作工具相关插件。'
        : 'Audio, image, video, and creative media plugins.',
      title: isZh ? '媒体与创作' : 'Media & Creative'
    },
    experimental: {
      description: t.settings.plugins.experimentalSectionNote,
      title: t.settings.plugins.experimentalSection
    },
    guests: {
      description: t.settings.plugins.guestsSectionNote,
      title: t.settings.plugins.guestsSection
    },
    providers: {
      description: t.settings.plugins.providersSectionNote,
      title: t.settings.plugins.providersSection
    },
    system: {
      description: t.settings.plugins.systemSectionNote,
      title: t.settings.plugins.systemSection
    }
  }

  const pageTitle = activeGroup === 'all' ? t.settings.plugins.title : groupMeta[activeGroup].title
  const pageDescription = activeGroup === 'all' ? t.settings.plugins.description : groupMeta[activeGroup].description

  const visibleGroups: PluginGroupId[] =
    activeGroup === 'all'
      ? GROUP_DISPLAY_ORDER.filter(id => grouped[id].length > 0)
      : [activeGroup]

  const baseGroupRows = useMemo(
    () => (activeGroup === 'all' ? visibleGroups.flatMap(id => grouped[id]) : grouped[activeGroup] ?? []),
    [activeGroup, grouped, visibleGroups]
  )

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>()

    for (const row of baseGroupRows) {
      for (const tag of pluginTagsOf(row)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }

    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
  }, [baseGroupRows])

  const matchesTags = (row: PluginHubRow): boolean => {
    if (selectedTags.length === 0) {
      return true
    }

    const tags = new Set(pluginTagsOf(row))

    return selectedTags.every(tag => tags.has(tag))
  }

  const visibleCount = visibleGroups.reduce((sum, id) => sum + grouped[id].filter(matchesTags).length, 0)

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={topbarLeft}
        right={
          <>
            <button
              aria-label={t.settings.plugins.refresh}
              className="inline-flex size-7 items-center justify-center rounded-lg text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onRefresh}
              title={t.settings.plugins.refresh}
              type="button"
            >
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            </button>

            <SearchField
              aria-label={t.settings.plugins.searchPlaceholder}
              containerClassName="w-44 sm:w-52"
              onChange={onQueryChange}
              placeholder={isZh ? '搜索已安装项' : t.settings.plugins.searchPlaceholder}
              value={query}
            />

            <Button
              aria-expanded={addOpen}
              className="h-7 rounded-lg px-2.5 text-[12.5px] font-medium"
              onClick={onToggleAddOpen}
              size="sm"
              type="button"
              variant="default"
            >
              <Plus aria-hidden size={13.5} stroke={2} />
              {t.settings.plugins.addPlugin}
            </Button>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader description={pageDescription} title={pageTitle} />

        {availableTags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pb-2 pt-1">
            {availableTags.map(([tag, count]) => {
              const active = selectedTags.includes(tag)

              return (
                <button
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'border-(--ui-stroke-primary) bg-(--ui-bg-secondary) text-foreground'
                      : 'border-(--dl-card-line) bg-(--dl-card-bg) text-(--ui-text-secondary) hover:bg-(--chrome-action-hover)'
                  }`}
                  key={tag}
                  onClick={() => toggleTag(tag)}
                  type="button"
                >
                  <span>#{tag}</span>
                  <span className="text-[10.5px] tabular-nums opacity-65">{count}</span>
                </button>
              )
            })}
            {selectedTags.length > 0 ? (
              <button
                className="px-1.5 py-0.5 text-[11.5px] text-(--ui-text-tertiary) transition-colors hover:text-foreground"
                onClick={() => setSelectedTags([])}
                type="button"
              >
                {isZh ? '清空' : 'Clear'}
              </button>
            ) : null}
          </div>
        ) : null}

        {addOpen ? (
          <SettingsGroup>
            <div className="flex flex-col gap-3 py-3">
              <div className="flex items-center gap-2">
                <Input
                  className="h-8 flex-1 text-[13px]"
                  onChange={event => onIdentifierChange(event.target.value)}
                  placeholder={t.settings.plugins.installPlaceholder}
                  value={identifier}
                />
                <Button
                  disabled={busy === 'install' || identifier.trim() === ''}
                  onClick={onInstall}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {t.settings.plugins.install}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-(--ui-text-tertiary)">{t.settings.plugins.addFromThirdPartyNote}</p>
                <Button onClick={onCopyPrompt} size="sm" type="button" variant="ghost">
                  <Sparkles aria-hidden size={13} stroke={1.75} />
                  {t.settings.plugins.addFromAgent}
                </Button>
              </div>
              {note ? <p className="text-[12.5px] text-emerald-600 dark:text-emerald-400">{note}</p> : null}
            </div>
          </SettingsGroup>
        ) : null}

        {errorText ? (
          <SettingsGroup tone="danger">
            <div className="flex items-center justify-between gap-3 py-2.5 text-[13px] text-destructive">
              <span>{errorText}</span>
              <button
                aria-label={t.settings.plugins.dismissNotice}
                className="text-xs opacity-70 hover:opacity-100"
                onClick={onClearError}
                type="button"
              >
                <Codicon name="close" size="0.85rem" />
              </button>
            </div>
          </SettingsGroup>
        ) : null}

        {totalCount === 0 ? (
          <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
        ) : visibleCount === 0 ? (
          <div className="py-6">
            <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
            {query || selectedTags.length > 0 ? (
              <div className="mt-3 flex justify-center gap-2">
                {query ? (
                  <Button onClick={() => onQueryChange('')} size="sm" type="button" variant="outline">
                    {t.settings.plugins.searchClear}
                  </Button>
                ) : null}
                {selectedTags.length > 0 ? (
                  <Button onClick={() => setSelectedTags([])} size="sm" type="button" variant="outline">
                    {isZh ? '清除标签' : 'Clear tags'}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : activeGroup === 'all' ? (
          visibleGroups.map(groupId => {
            const groupRows = grouped[groupId].filter(matchesTags)

            if (groupRows.length === 0) {
              return null
            }

            return (
              <SettingsGroup key={groupId} title={`${groupMeta[groupId].title} · ${groupRows.length}`}>
                {groupRows.map(row => {
                  const id = row.key ?? row.name
                  const canUpdate = Boolean(row.updatable || row.source === 'git' || row.name === 'magpie')

                  return (
                    <PluginConfigCard
                      busy={busy === id}
                      glyph={glyphs.get(id)}
                      key={id}
                      onSelect={() => onSelectPlugin(id)}
                      onToggle={next => onTogglePlugin(row, next)}
                      onUpdate={canUpdate ? () => onUpdatePlugin(row) : undefined}
                      row={row}
                      updating={updatingPlugin === id}
                    />
                  )
                })}
              </SettingsGroup>
            )
          })
        ) : (() => {
          const groupRows = grouped[activeGroup].filter(matchesTags)

          const filteredRows =
            activeCollection === 'all'
              ? groupRows
              : activeCollection === '__loose__'
                ? groupRows.filter(row => !row.collection?.id)
                : groupRows.filter(row => row.collection?.id === activeCollection)

          if (filteredRows.length === 0) {
            return (
              <div className="py-6">
                <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
              </div>
            )
          }

          if (activeCollection === 'all' && hasCollections(filteredRows)) {
            return collectionBucketsOf(filteredRows).map(bucket => {
              const label =
                bucket.id === null
                  ? isZh
                    ? '其他'
                    : 'Other'
                  : localizedLabel(bucket.name, t.pluginNames, bucket.id)

              return (
                <SettingsGroup
                  description={bucket.description}
                  key={bucket.id ?? '__loose__'}
                  title={`${label} · ${bucket.rows.length}`}
                >
                  {bucket.rows.map(row => {
                    const id = row.key ?? row.name
                    const canUpdate = Boolean(row.updatable || row.source === 'git' || row.name === 'magpie')

                    return (
                      <PluginConfigCard
                        busy={busy === id}
                        glyph={glyphs.get(id)}
                        key={id}
                        onSelect={() => onSelectPlugin(id)}
                        onToggle={next => onTogglePlugin(row, next)}
                        onUpdate={canUpdate ? () => onUpdatePlugin(row) : undefined}
                        row={row}
                        updating={updatingPlugin === id}
                      />
                    )
                  })}
                </SettingsGroup>
              )
            })
          }

          return (
            <SettingsGroup>
              {filteredRows.map(row => {
                const id = row.key ?? row.name
                const canUpdate = Boolean(row.updatable || row.source === 'git' || row.name === 'magpie')

                return (
                  <PluginConfigCard
                    busy={busy === id}
                    glyph={glyphs.get(id)}
                    key={id}
                    onSelect={() => onSelectPlugin(id)}
                    onToggle={next => onTogglePlugin(row, next)}
                    onUpdate={canUpdate ? () => onUpdatePlugin(row) : undefined}
                    row={row}
                    updating={updatingPlugin === id}
                  />
                )
              })}
            </SettingsGroup>
          )
        })()}
      </SettingsContent>
    </div>
  )
}

export interface PluginsMarketViewProps {
  busy: boolean
  catalog: OfficialPluginCatalogRow[]
  errorText: string
  identifier: string
  installingId: string
  note: string
  onCopyPrompt: () => void
  onIdentifierChange: (next: string) => void
  onInstall: () => void
  onInstallOfficial: (entry: OfficialPluginCatalogRow) => void
  onOpenInstalled?: (entry: OfficialPluginCatalogRow) => void
  onRefresh: () => void
  topbarLeft?: ReactNode
}

export function PluginsMarketView({
  busy,
  catalog,
  errorText,
  identifier,
  installingId,
  note,
  onCopyPrompt,
  onIdentifierChange,
  onInstall,
  onInstallOfficial,
  onOpenInstalled,
  onRefresh,
  topbarLeft
}: PluginsMarketViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [query, setQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [addOpen, setAddOpen] = useState(false)
  const [detailEntryKey, setDetailEntryKey] = useState('')

  const detailEntry = useMemo(
    () => (detailEntryKey ? catalog.find(item => item.key === detailEntryKey) : undefined),
    [catalog, detailEntryKey]
  )

  const categories = useMemo(() => {
    const map = new Map<string, string>()

    for (const entry of catalog) {
      if (entry.collection?.id) {
        map.set(entry.collection.id, localizedLabel(entry.collection.name, t.pluginNames, entry.collection.id))
      } else if (entry.kind && entry.kind !== 'standalone') {
        map.set(`kind:${entry.kind}`, entry.kind)
      }
    }

    return Array.from(map.entries()).map(([id, label]) => ({ id, label }))
  }, [catalog, t.pluginNames])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()

    return catalog.filter(entry => {
      if (selectedCategory === 'uninstalled' && entry.installed) {
        return false
      }

      if (selectedCategory !== 'all' && selectedCategory !== 'uninstalled') {
        if (selectedCategory.startsWith('kind:')) {
          if (entry.kind !== selectedCategory.slice(5)) {
            return false
          }
        } else if (entry.collection?.id !== selectedCategory) {
          return false
        }
      }

      if (!q) {
        return true
      }

      const label = localizedLabel(entry.display_name, t.pluginNames, entry.name).toLowerCase()

      return (
        label.includes(q) ||
        entry.name.toLowerCase().includes(q) ||
        entry.key.toLowerCase().includes(q) ||
        localizedDescription(entry.description, t.pluginDescriptions).toLowerCase().includes(q)
      )
    })
  }, [catalog, query, selectedCategory, t.pluginDescriptions, t.pluginNames])

  const uninstalledCount = useMemo(() => catalog.filter(entry => !entry.installed).length, [catalog])

  if (detailEntry) {
    const label = localizedLabel(detailEntry.display_name, t.pluginNames, detailEntry.name)
    const desc = localizedDescription(detailEntry.description, t.pluginDescriptions)
    const isInstalling = installingId === detailEntry.key

    return (
      <div className="flex h-full min-h-0 flex-col bg-transparent">
        <OverlayTopBar
          left={
            <button
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={() => setDetailEntryKey('')}
              type="button"
            >
              <ChevronLeft aria-hidden size={14} stroke={1.75} />
              {isZh ? '返回发现插件' : 'Back to Discover'}
            </button>
          }
        />
        <SettingsContent>
          <div className="flex flex-wrap items-start justify-between gap-4 py-2">
            <div className="flex items-start gap-3.5">
              <PluginBrandAvatar
                icon={detailEntry.icon}
                id={detailEntry.key}
                kind={detailEntry.kind}
                name={label}
              />
              <div>
                <h2 className="text-[18px] font-semibold tracking-tight text-foreground">{label}</h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-(--ui-text-tertiary)">
                  <span>{detailEntry.key}</span>
                  {detailEntry.version ? <span>v{detailEntry.version}</span> : null}
                  {detailEntry.developer ? <span>@{detailEntry.developer}</span> : null}
                  {detailEntry.kind ? <span>{detailEntry.kind}</span> : null}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {detailEntry.installed ? (
                <>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-1 text-[12.5px] font-medium text-emerald-600 dark:text-emerald-400">
                    <Check aria-hidden size={14} stroke={2} />
                    {isZh ? '已安装' : 'Installed'}
                  </span>
                  {onOpenInstalled ? (
                    <Button
                      onClick={() => onOpenInstalled(detailEntry)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {isZh ? '管理与设置' : 'Manage'}
                    </Button>
                  ) : null}
                </>
              ) : (
                <Button
                  disabled={isInstalling}
                  onClick={() => onInstallOfficial(detailEntry)}
                  size="sm"
                  type="button"
                  variant="default"
                >
                  {isInstalling ? (
                    <>
                      <Loader2 aria-hidden className="animate-spin" size={14} />
                      {isZh ? '安装中…' : 'Installing…'}
                    </>
                  ) : (
                    t.settings.plugins.install
                  )}
                </Button>
              )}
            </div>
          </div>

          {note ? <p className="text-[12.5px] text-emerald-600 dark:text-emerald-400">{note}</p> : null}
          {errorText ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
              {errorText}
            </div>
          ) : null}

          <SettingsGroup>
            <div className="flex flex-col gap-2 py-3 text-[13px] leading-relaxed text-(--ui-text-secondary)">
              <div className="text-[12px] font-medium text-(--ui-text-tertiary)">
                {isZh ? '简介' : 'Description'}
              </div>
              <p>{desc || (isZh ? '暂无插件简介。' : 'No description provided.')}</p>
            </div>
          </SettingsGroup>
        </SettingsContent>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={topbarLeft}
        right={
          <>
            <button
              aria-label={t.settings.plugins.refresh}
              className="inline-flex size-7 items-center justify-center rounded-lg text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onRefresh}
              title={t.settings.plugins.refresh}
              type="button"
            >
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            </button>

            <SearchField
              aria-label={t.settings.plugins.searchPlaceholder}
              containerClassName="w-44 sm:w-52"
              onChange={setQuery}
              placeholder={isZh ? '搜索名称、说明或标签' : t.settings.plugins.searchPlaceholder}
              value={query}
            />

            <Button
              aria-expanded={addOpen}
              className="h-7 rounded-lg px-2.5 text-[12.5px] font-medium"
              onClick={() => setAddOpen(open => !open)}
              size="sm"
              type="button"
              variant="default"
            >
              <Plus aria-hidden size={13.5} stroke={2} />
              {t.settings.plugins.addPlugin}
            </Button>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          description={
            isZh
              ? '官方内置生态、客席软件接入与第三方扩展，按需启停、即装即用。'
              : 'Official integrations, guest software adapters, and community extensions.'
          }
          title={isZh ? '发现插件' : 'Discover Plugins'}
        />

        {addOpen ? (
          <SettingsGroup>
            <div className="flex flex-col gap-3 py-3">
              <div className="flex items-center gap-2">
                <Input
                  className="h-8 flex-1 text-[13px]"
                  onChange={event => onIdentifierChange(event.target.value)}
                  placeholder={t.settings.plugins.installPlaceholder}
                  value={identifier}
                />
                <Button
                  disabled={busy || identifier.trim() === ''}
                  onClick={onInstall}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {t.settings.plugins.install}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-(--ui-text-tertiary)">{t.settings.plugins.addFromAgentNote}</p>
                <Button onClick={onCopyPrompt} size="sm" type="button" variant="ghost">
                  <Sparkles aria-hidden size={13} stroke={1.75} />
                  {t.settings.plugins.addFromAgent}
                </Button>
              </div>
              {note ? <p className="text-[12.5px] text-emerald-600 dark:text-emerald-400">{note}</p> : null}
              {errorText ? <p className="text-[12.5px] text-destructive">{errorText}</p> : null}
            </div>
          </SettingsGroup>
        ) : null}

        {!addOpen && note ? (
          <p className="text-[12.5px] text-emerald-600 dark:text-emerald-400">{note}</p>
        ) : null}
        {!addOpen && errorText ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
            {errorText}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pb-1 pt-2">
          {[
            { id: 'all', label: isZh ? `全部 (${catalog.length})` : `All (${catalog.length})` },
            ...(uninstalledCount > 0
              ? [
                  {
                    id: 'uninstalled',
                    label: isZh ? `未安装 (${uninstalledCount})` : `Available (${uninstalledCount})`
                  }
                ]
              : []),
            ...categories
          ].map(pill => {
            const active = selectedCategory === pill.id

            return (
              <button
                className={`rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  active
                    ? 'border-(--ui-stroke-primary) bg-(--ui-bg-secondary) text-foreground'
                    : 'border-(--dl-card-line) bg-(--dl-card-bg) text-(--ui-text-secondary) hover:bg-(--chrome-action-hover)'
                }`}
                key={pill.id}
                onClick={() => setSelectedCategory(pill.id)}
                type="button"
              >
                {pill.label}
              </button>
            )
          })}
        </div>

        {filtered.length === 0 ? (
          <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
        ) : (
          <SettingsGroup>
            {filtered.map(entry => {
              const label = localizedLabel(entry.display_name, t.pluginNames, entry.name)
              const isInstalling = installingId === entry.key

              return (
                <ConfigCard
                  avatar={
                    <PluginBrandAvatar
                      icon={entry.icon}
                      id={entry.key}
                      kind={entry.kind}
                      name={label}
                    />
                  }
                  busy={isInstalling}
                  configureLabel={t.settings.plugins.install}
                  description={localizedDescription(entry.description, t.pluginDescriptions) || (entry.developer ? `@${entry.developer}` : '')}
                  hint={entry.developer ? `@${entry.developer}` : undefined}
                  key={entry.key}
                  mode={entry.installed ? 'none' : isInstalling ? 'pending' : 'configure'}
                  monogram={monogramOf(label)}
                  name={label}
                  onActivate={() => {
                    if (entry.installed && onOpenInstalled) {
                      onOpenInstalled(entry)
                    } else {
                      setDetailEntryKey(entry.key)
                    }
                  }}
                  onConfigure={() => onInstallOfficial(entry)}
                  trailingAction={
                    entry.installed ? (
                      <span
                        className="inline-flex size-7 items-center justify-center text-emerald-600 dark:text-emerald-400"
                        title={t.settings.plugins.installedSection}
                      >
                        <Check aria-hidden size={15} stroke={2} />
                      </span>
                    ) : undefined
                  }
                />
              )
            })}
          </SettingsGroup>
        )}
      </SettingsContent>
    </div>
  )
}

export interface PluginsManageViewProps {
  busy: boolean
  bridgeEnabled: boolean
  errorText: string
  identifier: string
  note: string
  onBridgeToggle: (next: boolean) => void
  onCopyPrompt: () => void
  onIdentifierChange: (next: string) => void
  onInstall: () => void
  onOpenSection: (sectionId: string) => void
  onRefresh: () => void
  pluginSections: Array<{ id: string; label: string; providedBy?: string }>
  topbarLeft?: ReactNode
}

export function PluginsManageView({
  bridgeEnabled,
  busy,
  errorText,
  identifier,
  note,
  onBridgeToggle,
  onCopyPrompt,
  onIdentifierChange,
  onInstall,
  onOpenSection,
  onRefresh,
  pluginSections,
  topbarLeft
}: PluginsManageViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={topbarLeft}
        right={
          <button
            aria-label={t.settings.plugins.refresh}
            className="inline-flex size-7 items-center justify-center rounded-lg text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
            onClick={onRefresh}
            title={t.settings.plugins.refresh}
            type="button"
          >
            <RefreshCw aria-hidden size={14} stroke={1.75} />
          </button>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          description={
            isZh
              ? '管理宿主桥接总闸、手动安装第三方插件或重新扫描扩展目录。'
              : 'Manage the global host bridge switch, install third-party plugins, or rescan extensions.'
          }
          title={isZh ? '扩展管理' : 'Manage Extensions'}
        />

        <SettingsGroup description={t.settings.plugins.bridgeNote} title={t.settings.plugins.bridgeTitle}>
          <ConfigCard
            checked={bridgeEnabled}
            configureLabel={t.settings.plugins.bridgeHint}
            description={bridgeEnabled ? t.settings.plugins.bridgeNote : t.settings.plugins.bridgeOffNote}
            glyph={<Codicon name="shield" size="0.95rem" />}
            mode="toggle"
            monogram="HC"
            name={t.settings.plugins.bridgeHint}
            onToggle={onBridgeToggle}
            testId="plugin-bridge-switch"
            toggleLabel={t.settings.plugins.bridgeHint}
          />
        </SettingsGroup>

        <SettingsGroup title={isZh ? '安装与更新' : 'Install & Refresh'}>
          <ListRow
            action={
              <div className="flex items-center gap-2">
                <Input
                  className="h-8 w-52 text-[13px] sm:w-64"
                  onChange={event => onIdentifierChange(event.target.value)}
                  placeholder={t.settings.plugins.installPlaceholder}
                  value={identifier}
                />
                <Button
                  disabled={busy || identifier.trim() === ''}
                  onClick={onInstall}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {t.settings.plugins.install}
                </Button>
              </div>
            }
            description={t.settings.plugins.addFromThirdPartyNote}
            title={t.settings.plugins.addFromThirdParty}
          />
          <ListRow
            action={
              <Button onClick={onCopyPrompt} size="sm" type="button" variant="outline">
                <Sparkles aria-hidden size={13.5} stroke={1.75} />
                {t.settings.plugins.addFromAgent}
              </Button>
            }
            description={t.settings.plugins.addFromAgentNote}
            title={t.settings.plugins.addFromAgent}
          />
          <ListRow
            action={
              <Button onClick={onRefresh} size="sm" type="button" variant="outline">
                <RefreshCw aria-hidden size={13.5} stroke={1.75} />
                {t.settings.plugins.refresh}
              </Button>
            }
            description={
              isZh
                ? '重新扫描本地与市场插件目录，同步最新能力与设置段。'
                : 'Rescan local and catalog plugin directories to sync slots.'
            }
            title={isZh ? '重新扫描扩展目录' : 'Rescan extensions'}
          />
          {note ? (
            <div className="py-2 text-[12.5px] text-emerald-600 dark:text-emerald-400">{note}</div>
          ) : null}
          {errorText ? <div className="py-2 text-[12.5px] text-destructive">{errorText}</div> : null}
        </SettingsGroup>
      </SettingsContent>
    </div>
  )
}
