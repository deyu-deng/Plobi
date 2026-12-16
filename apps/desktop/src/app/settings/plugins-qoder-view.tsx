import { type ReactNode, useMemo, useState } from 'react'

import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'

import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import {
  Check,
  CheckCircle2,
  type IconComponent,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldLock,
  Sparkles
} from '@/lib/icons'
import type { OfficialPluginCatalogRow, PluginHubRow } from '@/plobi'

import { pluginTintClass } from './plugin-detail-view'
import {
  collectionBucketsOf,
  displayNameOf,
  hasCollections,
  localizedLabel,
  PLUGIN_GROUPS,
  type PluginGroupId
} from './plugins-list-model'
import { EmptyState } from './primitives'

const GROUP_DISPLAY_ORDER: readonly PluginGroupId[] = [
  'builtin',
  'integrations',
  'guests',
  'providers',
  'experimental',
  'system'
]

export interface QoderPluginsListViewProps {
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

function QoderPluginRow({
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
  const description = row.description || (row.source ? t.settings.plugins.sourceLabels[row.source] : '')

  return (
    <div
      className="group flex cursor-pointer items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-(--ui-control-hover-background)/50"
      data-testid={`plugin-row-${name}`}
      onClick={onSelect}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div
        className={`flex size-9 shrink-0 items-center justify-center rounded-lg border ${pluginTintClass(name)}`}
      >
        {row.icon ? (
          <Codicon name={row.icon} size="1rem" />
        ) : GlyphIcon ? (
          <GlyphIcon aria-hidden size={17} stroke={1.75} />
        ) : (
          <Puzzle aria-hidden size={17} stroke={1.75} />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[14px] font-medium text-(--ui-text-primary)">{displayName}</span>
          {row.auth_required ? (
            <span className="shrink-0 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              {t.settings.plugins.authNeeded}
            </span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-0.5 truncate text-[12.5px] text-(--ui-text-tertiary)">{description}</p>
        ) : null}
      </div>

      <div
        className="flex shrink-0 items-center gap-2"
        onClick={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}
      >
        {onUpdate ? (
          <button
            aria-label={t.shell.statusbar.update}
            className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-tertiary) opacity-0 transition-all hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary) group-hover:opacity-100 focus:opacity-100 disabled:opacity-40"
            disabled={updating}
            onClick={onUpdate}
            title={t.shell.statusbar.update}
            type="button"
          >
            {updating ? (
              <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
            ) : (
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            )}
          </button>
        ) : null}
        <Switch
          aria-label={`${displayName} · ${t.settings.plugins.toggleHint}`}
          checked={on}
          disabled={busy}
          onCheckedChange={onToggle}
        />
      </div>
    </div>
  )
}

function QoderGroupedBucket({
  title,
  count,
  rows,
  glyphs,
  busy,
  updatingPlugin,
  onSelectPlugin,
  onTogglePlugin,
  onUpdatePlugin
}: {
  title: string
  count: number
  rows: readonly PluginHubRow[]
  glyphs: Map<string, IconComponent>
  busy: string
  updatingPlugin: string
  onSelectPlugin: (pluginId: string) => void
  onTogglePlugin: (row: PluginHubRow, next: boolean) => void
  onUpdatePlugin: (row: PluginHubRow) => void
}) {
  if (rows.length === 0) {
    return null
  }

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-baseline gap-2 px-0.5">
        <h2 className="text-[13.5px] font-semibold tracking-tight text-(--ui-text-primary)">{title}</h2>
        <span className="text-[12.5px] font-medium text-(--ui-text-tertiary)">{count}</span>
      </div>
      <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--dl-card-line) bg-(--dl-card-bg)">
        {rows.map(row => {
          const id = row.key ?? row.name
          const canUpdate = Boolean(row.updatable || row.source === 'git' || row.name === 'magpie')

          return (
            <QoderPluginRow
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
      </div>
    </section>
  )
}

export function QoderPluginsListView({
  activeGroup,
  grouped,
  totalCount,
  shownCount,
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
  onSetSaveFailed,
  topbarLeft
}: QoderPluginsListViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const grant = usePluginGrantContext()

  const groupMeta: Record<PluginGroupId, { title: string; description: string }> = {
    builtin: {
      description: t.settings.plugins.installedSectionNote,
      title: t.settings.plugins.installedSection
    },
    experimental: {
      description: t.settings.plugins.experimentalSectionNote,
      title: t.settings.plugins.experimentalSection
    },
    guests: {
      description: t.settings.plugins.guestsSectionNote,
      title: t.settings.plugins.guestsSection
    },
    integrations: {
      description: t.settings.plugins.integrationsSectionNote,
      title: t.settings.plugins.integrationsSection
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

  const visibleCount = visibleGroups.reduce((sum, id) => sum + grouped[id].length, 0)

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      {/* 统一窄顶栏：左侧分组 Switch + 右侧刷新 / 搜索框 / 添加插件 */}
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

            <div className="relative w-48 sm:w-56">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                size={13.5}
                stroke={1.75}
              />
              <Input
                aria-label={t.settings.plugins.searchPlaceholder}
                className="h-7 rounded-lg pl-8 text-[12.5px]"
                onChange={event => onQueryChange(event.target.value)}
                placeholder={isZh ? '搜索已安装项' : t.settings.plugins.searchPlaceholder}
                value={query}
              />
            </div>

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

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6 px-7 py-6">
          {/* 标题区 */}
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">{pageTitle}</h1>
            <p className="mt-1 text-[13px] text-(--ui-text-tertiary)">{pageDescription}</p>
          </div>

          {/* 展开的添加插件面板 */}
          {addOpen ? (
            <div className="flex flex-col gap-3 rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-secondary)/40 p-4">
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
          ) : null}

          {errorText ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/8 px-4 py-2.5 text-[13px] text-destructive">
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
          ) : null}

          {/* 空态 */}
          {totalCount === 0 ? (
            <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
          ) : visibleCount === 0 ? (
            <div className="py-6">
              <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
              {query ? (
                <div className="mt-3 flex justify-center">
                  <Button onClick={() => onQueryChange('')} size="sm" type="button" variant="outline">
                    {t.settings.plugins.searchClear}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              {visibleGroups.map(groupId => {
                const groupRows = grouped[groupId]

                if (groupRows.length === 0) {
                  return null
                }

                // 在单个分组视图中，若该分组内存在插件集（collection），按插件集拆分成干净的白底块
                if (activeGroup !== 'all' && hasCollections(groupRows)) {
                  const buckets = collectionBucketsOf(groupRows)

                  return (
                    <div className="flex flex-col gap-5" key={groupId}>
                      {buckets.map(bucket => (
                        <QoderGroupedBucket
                          busy={busy}
                          count={bucket.rows.length}
                          glyphs={glyphs}
                          key={bucket.id ?? `${groupId}:other`}
                          onSelectPlugin={onSelectPlugin}
                          onTogglePlugin={onTogglePlugin}
                          onUpdatePlugin={onUpdatePlugin}
                          rows={bucket.rows}
                          title={
                            bucket.id
                              ? localizedLabel(bucket.name, t.pluginNames, bucket.id)
                              : isZh
                                ? '其他'
                                : 'Other'
                          }
                          updatingPlugin={updatingPlugin}
                        />
                      ))}
                    </div>
                  )
                }

                return (
                  <QoderGroupedBucket
                    busy={busy}
                    count={groupRows.length}
                    glyphs={glyphs}
                    key={groupId}
                    onSelectPlugin={onSelectPlugin}
                    onTogglePlugin={onTogglePlugin}
                    onUpdatePlugin={onUpdatePlugin}
                    rows={groupRows}
                    title={groupMeta[groupId].title}
                    updatingPlugin={updatingPlugin}
                  />
                )
              })}
            </div>
          )}

          {/* 宿主桥接全局总闸：轻量收在底部（仅全部/系统组件页可见，不抢主视觉） */}
          {(activeGroup === 'all' || activeGroup === 'system') && totalCount > 0 ? (
            <section className="pt-2">
              <div className="flex items-center justify-between gap-4 rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-secondary)/40 px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-primary) text-(--ui-text-secondary) border border-(--ui-stroke-subtle)">
                    <ShieldLock aria-hidden size={15} stroke={1.75} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-(--ui-text-primary)">{t.settings.plugins.bridgeHint}</p>
                    <p className="truncate text-[12px] text-(--ui-text-tertiary)">
                      {grant.enabled ? t.settings.plugins.bridgeNote : t.settings.plugins.bridgeOffNote}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t.settings.plugins.bridgeHint}
                  checked={grant.enabled}
                  data-testid="plugin-bridge-switch"
                  onCheckedChange={next => {
                    onClearError()
                    grant.setEnabled(next).catch(() => onSetSaveFailed())
                  }}
                />
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export interface QoderMarketViewProps {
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
  onRefresh: () => void
  topbarLeft?: ReactNode
}

export function QoderMarketView({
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
  onRefresh,
  topbarLeft
}: QoderMarketViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [query, setQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [addOpen, setAddOpen] = useState(false)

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
        (entry.description || '').toLowerCase().includes(q)
      )
    })
  }, [catalog, query, selectedCategory, t.pluginNames])

  const uninstalledCount = useMemo(() => catalog.filter(entry => !entry.installed).length, [catalog])

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      {/* 统一窄顶栏：左侧发现分类 Switch + 右侧搜索与手动安装 */}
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

            <div className="relative w-48 sm:w-56">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                size={13.5}
                stroke={1.75}
              />
              <Input
                aria-label={t.settings.plugins.searchPlaceholder}
                className="h-7 rounded-lg pl-8 text-[12.5px]"
                onChange={event => setQuery(event.target.value)}
                placeholder={isZh ? '搜索名称、说明或标签' : t.settings.plugins.searchPlaceholder}
                value={query}
              />
            </div>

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

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-6 px-7 py-7">
          {/* Hero 标题（对标 Qoder 发现页） */}
          <div>
            <div className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-(--ui-text-primary)">
              <span>{isZh ? '发现' : 'Discover'}</span>
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                <Puzzle aria-hidden size={16} stroke={1.9} />
              </span>
              <span>{isZh ? 'Plobi 插件' : 'Plobi Plugins'}</span>
            </div>
            <p className="mt-1.5 text-[14px] text-(--ui-text-secondary)">
              {isZh
                ? '官方内置生态、客席软件接入与第三方扩展，按需启停、即装即用'
                : 'Official integrations, guest software adapters, and community extensions.'}
            </p>
          </div>

          {/* 展开的第三方 Git / 本地安装条 */}
          {addOpen ? (
            <div className="flex flex-col gap-3 rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-secondary)/40 p-4">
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
          ) : null}

          {/* 分类胶囊筛选条 */}
          <div className="flex flex-wrap items-center gap-2">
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
                  className={`rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                    active
                      ? 'border-(--ui-stroke-primary) bg-(--ui-bg-secondary) text-(--ui-text-primary)'
                      : 'border-(--ui-stroke-subtle) bg-(--ui-bg-primary) text-(--ui-text-secondary) hover:bg-(--ui-control-hover-background)'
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

          {/* 2 列清爽网格（对标 Qoder 发现页） */}
          {filtered.length === 0 ? (
            <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
          ) : (
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
              {filtered.map(entry => {
                const label = localizedLabel(entry.display_name, t.pluginNames, entry.name)
                const isInstalling = installingId === entry.key

                return (
                  <div
                    className="flex items-center gap-3.5 rounded-xl border border-transparent px-2.5 py-2.5 transition-colors hover:border-(--ui-stroke-subtle) hover:bg-(--ui-bg-secondary)/35"
                    key={entry.key}
                  >
                    <div
                      className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${pluginTintClass(entry.key)}`}
                    >
                      {entry.icon ? (
                        <Codicon name={entry.icon} size="1.05rem" />
                      ) : (
                        <Puzzle aria-hidden size={18} stroke={1.75} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[14px] font-medium text-(--ui-text-primary)">{label}</span>
                        <CheckCircle2
                          aria-hidden
                          className="shrink-0 text-emerald-600 dark:text-emerald-400"
                          size={14}
                          stroke={2}
                        />
                      </div>
                      <p className="mt-0.5 truncate text-[12.5px] text-(--ui-text-tertiary)">
                        {entry.description || (entry.developer ? `@${entry.developer}` : '')}
                      </p>
                    </div>

                    <div className="shrink-0">
                      {entry.installed ? (
                        <span
                          className="inline-flex size-8 items-center justify-center text-emerald-600 dark:text-emerald-400"
                          title={t.settings.plugins.installedSection}
                        >
                          <Check aria-hidden size={16} stroke={2} />
                        </span>
                      ) : (
                        <button
                          aria-label={`${t.settings.plugins.install} ${label}`}
                          className="inline-flex size-8 items-center justify-center rounded-lg border border-(--ui-stroke-subtle) bg-(--ui-bg-primary) text-(--ui-text-primary) transition-colors hover:bg-(--ui-control-hover-background) disabled:opacity-40"
                          disabled={isInstalling}
                          onClick={() => onInstallOfficial(entry)}
                          title={t.settings.plugins.install}
                          type="button"
                        >
                          {isInstalling ? (
                            <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
                          ) : (
                            <Plus aria-hidden size={15} stroke={2} />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
