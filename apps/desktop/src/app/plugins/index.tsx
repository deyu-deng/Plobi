import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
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
import { Box, Cpu, Package, Plug, Puzzle, Server, SlidersHorizontal, Sparkles, Terminal, Users, Wand, Wrench } from '@/lib/icons'
import { getPlobiPluginHub, getSkills, getToolsets } from '@/plobi'

export interface PluginsViewProps {
  onClose: () => void
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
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

type DiscoverKind = 'plugins' | 'skills' | 'mcp'

const LOOSE_COLLECTION_ID = '__loose__'

/**
 * 统一「扩展」浮层（底栏紧挨「设置」图标）。
 *
 * - 左侧边栏：发现、插件（子项为具体分类，不含「全部」）、技能、工具集、MCP、管理；
 * - 顶栏左侧 Switch：发现页切「插件 | 技能 | MCP」；插件子分类内存在更小分组（`collection`）时，
 *   显示「全部 | 具体分组...」，没有更小分组时只显示标题；
 * - 顶栏右侧：刷新 / 统一搜索框 `SearchField` / 主操作按钮。
 */
export function PluginsView({ onClose, onConfigSaved, onMainModelChanged }: PluginsViewProps) {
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
      builtin: groupedPlugins.builtin.length,
      experimental: groupedPlugins.experimental.length,
      guests: groupedPlugins.guests.length,
      integrations: groupedPlugins.integrations.length,
      providers: groupedPlugins.providers.length,
      system: groupedPlugins.system.length
    }),
    [groupedPlugins, hubQuery.data]
  )

  const skillsMeta = capabilityCounts.skills ?? skillsQuery.data?.length ?? null

  const toolsetsMeta =
    capabilityCounts.toolsets ??
    (toolsetsQuery.data ? toolsetsQuery.data.filter(ts => isDesktopToolsetVisible(ts.name)).length : null)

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
      'group:builtin',
      'group:integrations',
      'group:guests',
      'group:providers',
      'group:experimental',
      'group:system',
      ...sections.map(section => `config:${section.id}` as ExtensionsTabId)
    ],
    [sections]
  )

  const [activeTab, setActiveTab] = useRouteEnumParam<ExtensionsTabId>('tab', validTabs, 'group:builtin')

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
    : 'builtin'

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
      selectTab('group:builtin')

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
          { id: 'mcp', label: t.skills.tabMcp }
        ]}
        onChange={setDiscoverKind}
        value={discoverKind}
      />
    ),
    [discoverKind, t.settings.plugins.title, t.skills.tabMcp, t.skills.tabSkills]
  )

  const pluginGroupChildren = useMemo(() => {
    const groupIcons: Record<PluginGroupId, typeof Puzzle> = {
      builtin: Package,
      experimental: Box,
      guests: Users,
      integrations: Plug,
      providers: Cpu,
      system: Terminal
    }

    const items: Array<{ count: number; id: PluginGroupId; label: string }> = [
      { count: groupedCounts.builtin, id: 'builtin', label: t.settings.plugins.installedSection },
      { count: groupedCounts.integrations, id: 'integrations', label: t.settings.plugins.integrationsSection },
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
  }, [activeGroup, groupedCounts, isPluginsTab, t.settings.plugins])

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
        onSelect: () => selectTab('group:builtin')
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

  return (
    <OverlayView closeLabel={t.common.close} onClose={onClose}>
      <OverlaySplitLayout>
        <OverlayNav groups={navGroups} />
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
            ) : (
              <CapabilitiesSettings
                mode="mcp"
                onCountsChange={setCapabilityCounts}
                presentation="extensions"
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
    </OverlayView>
  )
}
