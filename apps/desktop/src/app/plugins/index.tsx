import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useRouteEnumParam } from '@/app/hooks/use-route-enum-param'
import {
  OverlayMain,
  OverlayNav,
  type OverlayNavGroup,
  OverlaySplitLayout,
  OverlayTopBar,
  TopbarSwitch
} from '@/app/overlays/overlay-split-layout'
import { OverlayView } from '@/app/overlays/overlay-view'
import { SETTINGS_ROUTE } from '@/app/routes'
import { CapabilitiesSettings } from '@/app/settings/capabilities-settings'
import { ConfigSettings } from '@/app/settings/config-settings'
import { McpDiscoverView } from '@/app/settings/mcp-discover-view'
import { ToolsetsDiscoverView } from '@/app/settings/toolsets-discover-view'
import {
  collectionBucketsOf,
  localizedLabel
} from '@/app/settings/plugins-list-model'
import { groupPlugins, type PluginGroupId, PluginsSettings } from '@/app/settings/plugins-settings'
import type { SettingsView as SettingsViewId } from '@/app/settings/types'
import { useSettingsSections } from '@/app/settings/use-settings-sections'
import type { SkillsCounts } from '@/app/skills'
import { useI18n } from '@/i18n'
import { isDesktopToolsetVisible } from '@/lib/desktop-toolsets'
import {
  Box,
  Cpu,
  Layers3,
  Mail,
  Package,
  Palette,
  Puzzle,
  Server,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Users,
  Wand,
  Wrench
} from '@/lib/icons'
import { getPlobiPluginHub, getSkills, getToolsets } from '@/plobi'

export interface PluginsViewProps {
  onClose: () => void
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
  /** When embedded inside the unified Settings overlay, omit outer OverlayView wrapper. */
  embedded?: boolean
  /** Shared top-of-sidebar mode switcher (e.g. 管理 / 扩展). */
  navHeader?: ReactNode
}

type ExtensionsTabId =
  | 'discover'
  | 'plugins'
  | 'installed'
  | 'market'
  | 'skills'
  | 'toolsets'
  | 'mcp'
  | 'manage'
  | `group:${PluginGroupId}`
  | `config:${string}`

type DiscoverKind = 'plugins' | 'skills' | 'toolsets' | 'mcp'

const LOOSE_COLLECTION_ID = '__loose__'

/**
 * 统一「扩展」浮层（底栏紧挨「设置」图标）。
 */
export function PluginsView({ embedded = false, navHeader, onClose, onConfigSaved, onMainModelChanged }: PluginsViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const navigate = useNavigate()
  const { search } = useLocation()
  const sections = useSettingsSections()
  const importInputRef = useRef<HTMLInputElement | null>(null)

  const [selectedPluginId, setSelectedPluginId] = useState(() => {
    const param = new URLSearchParams(search).get('plugin')

    return param ? param.trim() : ''
  })

  useEffect(() => {
    const param = new URLSearchParams(search).get('plugin')

    if (param && param.trim()) {
      setSelectedPluginId(param.trim())
    }
  }, [search])
  const [discoverKind, setDiscoverKind] = useState<DiscoverKind>('plugins')
  const [activeCollection, setActiveCollection] = useState<string>('all')
  const [capabilityCounts, setCapabilityCounts] = useState<SkillsCounts>({ skills: null, toolsets: null })

  const hubQuery = useQuery({
    queryFn: getPlobiPluginHub,
    queryKey: ['plobi-plugins-hub'],
    staleTime: 30_000
  })

  const skillsQuery = useQuery({
    queryFn: getSkills,
    queryKey: ['skills-list'],
    staleTime: 30_000
  })

  const toolsetsQuery = useQuery({
    queryFn: getToolsets,
    queryKey: ['toolsets-list'],
    staleTime: 30_000
  })

  const groupedPlugins = useMemo(() => groupPlugins(hubQuery.data?.plugins ?? []), [hubQuery.data])

  const groupedCounts = useMemo(
    () => ({
      all: (hubQuery.data?.plugins ?? []).length,
      comms: groupedPlugins.comms.length,
      experimental: groupedPlugins.experimental.length,
      guests: groupedPlugins.guests.length,
      media: groupedPlugins.media.length,
      providers: groupedPlugins.providers.length,
      sources: groupedPlugins.sources.length,
      system: groupedPlugins.system.length,
      workspace: groupedPlugins.workspace.length
    }),
    [groupedPlugins, hubQuery.data]
  )

  const skillsMeta = capabilityCounts.skills ?? skillsQuery.data?.length ?? null

  const toolsetsMeta =
    capabilityCounts.toolsets ??
    (toolsetsQuery.data ? toolsetsQuery.data.filter(ts => isDesktopToolsetVisible(ts.name)).length : null)

  const pluginSections = useMemo(
    () => sections.filter(section => Boolean(section.providedBy)),
    [sections]
  )

  const validTabs = useMemo<readonly ExtensionsTabId[]>(
    () => [
      'discover',
      'plugins',
      'installed',
      'market',
      'skills',
      'toolsets',
      'mcp',
      'manage',
      'group:workspace',
      'group:comms',
      'group:sources',
      'group:media',
      'group:guests',
      'group:providers',
      'group:experimental',
      'group:system',
      ...pluginSections.map(section => `config:${section.id}` as ExtensionsTabId)
    ],
    [pluginSections]
  )

  const [activeTab, setActiveTab] = useRouteEnumParam<ExtensionsTabId>('tab', validTabs, 'group:workspace')

  const selectTab = (next: ExtensionsTabId) => {
    setSelectedPluginId('')
    setActiveCollection('all')
    setActiveTab(next)
  }

  const isDiscoverTab = activeTab === 'discover' || activeTab === 'market'
  const isPluginsTab = activeTab === 'plugins' || activeTab === 'installed' || activeTab.startsWith('group:')
  const activeConfigSectionId = activeTab.startsWith('config:') ? activeTab.slice('config:'.length) : null

  const activeGroup: PluginGroupId = activeTab.startsWith('group:')
    ? (activeTab.slice('group:'.length) as PluginGroupId)
    : 'workspace'

  const activeConfigSection = useMemo(
    () => (activeConfigSectionId ? sections.find(section => section.id === activeConfigSectionId) : undefined),
    [activeConfigSectionId, sections]
  )

  const handleOpenView = (next: SettingsViewId) => {
    if (next.startsWith('config:')) {
      selectTab(next as ExtensionsTabId)

      return
    }

    if (next === 'plugin-market') {
      setDiscoverKind('plugins')
      selectTab('discover')

      return
    }

    if (next === 'plugins') {
      selectTab('group:workspace')

      return
    }

    navigate(`${SETTINGS_ROUTE}?tab=${encodeURIComponent(next)}`)
  }

  const discoverSwitch = useMemo(
    () => (
      <TopbarSwitch<DiscoverKind>
        items={[
          { id: 'plugins', label: t.settings.plugins.title },
          { id: 'skills', label: t.skills.tabSkills },
          { id: 'toolsets', label: t.skills.tabToolsets },
          { id: 'mcp', label: t.skills.tabMcp }
        ]}
        onChange={setDiscoverKind}
        value={discoverKind}
      />
    ),
    [discoverKind, t.settings.plugins.title, t.skills.tabMcp, t.skills.tabSkills, t.skills.tabToolsets]
  )

  const pluginGroupChildren = useMemo(() => {
    const groupIcons: Record<PluginGroupId, typeof Puzzle> = {
      comms: Mail,
      experimental: Box,
      guests: Users,
      media: Palette,
      providers: Cpu,
      sources: Layers3,
      system: Terminal,
      workspace: Package
    }

    const items: Array<{ count: number; id: PluginGroupId; label: string }> = [
      { count: groupedCounts.workspace, id: 'workspace', label: isZh ? '工作台与效率' : 'Workspace' },
      { count: groupedCounts.comms, id: 'comms', label: isZh ? '沟通与渠道' : 'Communication' },
      { count: groupedCounts.sources, id: 'sources', label: isZh ? '数据源与市场' : 'Sources' },
      { count: groupedCounts.media, id: 'media', label: isZh ? '媒体与创作' : 'Media' },
      { count: groupedCounts.guests, id: 'guests', label: t.settings.plugins.guestsSection },
      { count: groupedCounts.providers, id: 'providers', label: t.settings.plugins.providersSection },
      { count: groupedCounts.system, id: 'system', label: t.settings.plugins.systemSection }
    ]

    if (groupedCounts.experimental > 0) {
      items.push({
        count: groupedCounts.experimental,
        id: 'experimental',
        label: t.settings.plugins.experimentalSection
      })
    }

    return items.map(item => ({
      active: activeGroup === item.id && isPluginsTab,
      icon: groupIcons[item.id] ?? Package,
      id: `group:${item.id}`,
      label: item.label,
      meta: item.count > 0 ? item.count : null,
      onSelect: () => selectTab(`group:${item.id}`)
    }))
  }, [activeGroup, groupedCounts, isPluginsTab, isZh, t.settings.plugins])

  const activePluginGroupLabel = useMemo(
    () => pluginGroupChildren.find(item => item.id === `group:${activeGroup}`)?.label ?? t.settings.plugins.title,
    [activeGroup, pluginGroupChildren, t.settings.plugins.title]
  )

  const activeGroupRows = groupedPlugins[activeGroup] ?? []
  const activeCollectionBuckets = useMemo(() => collectionBucketsOf(activeGroupRows), [activeGroupRows])

  const namedCollections = useMemo(
    () => activeCollectionBuckets.filter(bucket => bucket.id !== null),
    [activeCollectionBuckets]
  )

  const effectiveCollection = useMemo(() => {
    if (namedCollections.length === 0 || activeCollection === 'all') {
      return 'all'
    }

    if (activeCollection === LOOSE_COLLECTION_ID) {
      return activeCollectionBuckets.some(bucket => bucket.id === null) ? LOOSE_COLLECTION_ID : 'all'
    }

    return namedCollections.some(bucket => bucket.id === activeCollection) ? activeCollection : 'all'
  }, [activeCollection, activeCollectionBuckets, namedCollections])

  const pluginsTopbarLeft = useMemo(() => {
    if (namedCollections.length === 0) {
      return <span className="text-[13px] font-medium text-foreground">{activePluginGroupLabel}</span>
    }

    const switchItems: Array<{ count: number; id: string; label: string }> = [
      { count: activeGroupRows.length, id: 'all', label: isZh ? '全部' : 'All' },
      ...namedCollections.map(bucket => ({
        count: bucket.rows.length,
        id: bucket.id!,
        label: localizedLabel(bucket.name, t.pluginNames, bucket.id!)
      }))
    ]

    const looseBucket = activeCollectionBuckets.find(bucket => bucket.id === null)

    if (looseBucket) {
      switchItems.push({
        count: looseBucket.rows.length,
        id: LOOSE_COLLECTION_ID,
        label: isZh ? '其他' : 'Other'
      })
    }

    return (
      <TopbarSwitch<string>
        items={switchItems}
        onChange={setActiveCollection}
        value={effectiveCollection}
      />
    )
  }, [
    activeCollectionBuckets,
    activeGroupRows.length,
    activePluginGroupLabel,
    effectiveCollection,
    isZh,
    namedCollections,
    t.pluginNames
  ])

  const navGroups = useMemo<OverlayNavGroup[]>(() => {
    const groups: OverlayNavGroup[] = [
      {
        active: isDiscoverTab,
        icon: Sparkles,
        id: 'discover',
        label: isZh ? '发现' : 'Discover',
        onSelect: () => selectTab('discover')
      },
      {
        active: isPluginsTab,
        children: pluginGroupChildren,
        gapBefore: true,
        icon: Puzzle,
        id: 'plugins',
        label: t.settings.plugins.title,
        meta: groupedCounts.all > 0 ? groupedCounts.all : null,
        onSelect: () => selectTab('group:workspace')
      },
      {
        active: activeTab === 'skills',
        icon: Wand,
        id: 'skills',
        label: t.skills.tabSkills,
        meta: skillsMeta,
        onSelect: () => selectTab('skills')
      },
      {
        active: activeTab === 'toolsets',
        icon: Wrench,
        id: 'toolsets',
        label: t.skills.tabToolsets,
        meta: toolsetsMeta,
        onSelect: () => selectTab('toolsets')
      },
      {
        active: activeTab === 'mcp',
        icon: Server,
        id: 'mcp',
        label: t.skills.tabMcp,
        onSelect: () => selectTab('mcp')
      },
      {
        active: activeTab === 'manage',
        gapBefore: true,
        icon: SlidersHorizontal,
        id: 'manage',
        label: isZh ? '管理' : 'Manage',
        onSelect: () => selectTab('manage')
      }
    ]

    if (activeConfigSectionId) {
      const sectionLabel =
        (t.settings.sections as unknown as Record<string, string | undefined>)[activeConfigSectionId] ??
        activeConfigSection?.label ??
        activeConfigSectionId

      groups.push({
        active: true,
        gapBefore: true,
        icon: activeConfigSection?.icon ?? SlidersHorizontal,
        id: `config:${activeConfigSectionId}`,
        label: sectionLabel,
        onSelect: () => selectTab(`config:${activeConfigSectionId}`)
      })
    }

    return groups
  }, [
    activeConfigSection,
    activeConfigSectionId,
    activeTab,
    groupedCounts.all,
    isDiscoverTab,
    isPluginsTab,
    isZh,
    pluginGroupChildren,
    skillsMeta,
    t,
    toolsetsMeta
  ])

  const body = (
    <OverlaySplitLayout>
      <OverlayNav groups={navGroups} header={navHeader} />
      <OverlayMain className="px-0 pb-0">
          {isDiscoverTab ? (
            discoverKind === 'plugins' ? (
              <PluginsSettings
                mode="market"
                onOpenView={handleOpenView}
                presentation="hub"
                topbarLeft={discoverSwitch}
              />
            ) : discoverKind === 'skills' ? (
              <CapabilitiesSettings
                mode="hub"
                onCountsChange={setCapabilityCounts}
                presentation="extensions"
                topbarLeft={discoverSwitch}
              />
            ) : discoverKind === 'toolsets' ? (
              <ToolsetsDiscoverView
                onOpenManage={() => selectTab('toolsets')}
                topbarLeft={discoverSwitch}
              />
            ) : (
              <McpDiscoverView
                onOpenManage={() => selectTab('mcp')}
                topbarLeft={discoverSwitch}
              />
            )
          ) : activeTab === 'skills' ? (
            <CapabilitiesSettings
              mode="skills"
              onCountsChange={setCapabilityCounts}
              presentation="extensions"
              topbarLeft={
                <span className="text-[13px] font-medium text-foreground">{t.skills.tabSkills}</span>
              }
            />
          ) : activeTab === 'toolsets' ? (
            <CapabilitiesSettings
              mode="toolsets"
              onCountsChange={setCapabilityCounts}
              presentation="extensions"
              topbarLeft={
                <span className="text-[13px] font-medium text-foreground">{t.skills.tabToolsets}</span>
              }
            />
          ) : activeTab === 'mcp' ? (
            <CapabilitiesSettings
              mode="mcp"
              onCountsChange={setCapabilityCounts}
              presentation="extensions"
              topbarLeft={<span className="text-[13px] font-medium text-foreground">{t.skills.tabMcp}</span>}
            />
          ) : activeTab === 'manage' ? (
            <PluginsSettings
              mode="manage"
              onOpenView={handleOpenView}
              presentation="hub"
              topbarLeft={<span className="text-[13px] font-medium text-foreground">{isZh ? '管理' : 'Manage'}</span>}
            />
          ) : activeConfigSectionId ? (
            <div className="flex h-full min-h-0 flex-col bg-transparent">
              <OverlayTopBar
                left={
                  <span className="truncate text-[13px] font-medium text-foreground">
                    {(t.settings.sections as unknown as Record<string, string | undefined>)[activeConfigSectionId] ??
                      activeConfigSection?.label ??
                      activeConfigSectionId}
                  </span>
                }
              />
              <ConfigSettings
                activeSectionId={activeConfigSectionId}
                importInputRef={importInputRef}
                onConfigSaved={onConfigSaved}
                onMainModelChanged={onMainModelChanged}
              />
            </div>
          ) : (
            <PluginsSettings
              activeCollection={effectiveCollection}
              activeGroup={activeGroup}
              mode="installed"
              onOpenView={handleOpenView}
              onSelectPlugin={setSelectedPluginId}
              presentation="hub"
              selectedPluginId={selectedPluginId}
              topbarLeft={pluginsTopbarLeft}
            />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
  )

  return embedded ? (
    body
  ) : (
    <OverlayView closeLabel={t.common.close} onClose={onClose}>
      {body}
    </OverlayView>
  )
}
