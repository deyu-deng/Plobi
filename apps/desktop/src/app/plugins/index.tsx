import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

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
import { groupPlugins, type PluginGroupId, PluginsSettings } from '@/app/settings/plugins-settings'
import type { SettingsView as SettingsViewId } from '@/app/settings/types'
import { useSettingsSections } from '@/app/settings/use-settings-sections'
import type { SkillsCounts } from '@/app/skills'
import { useI18n } from '@/i18n'
import { Puzzle, Server, SlidersHorizontal, Sparkles, Wand, Wrench } from '@/lib/icons'
import { getPlobiPluginHub, getSkills, getToolsets } from '@/plobi'
import { isDesktopToolsetVisible } from '@/lib/desktop-toolsets'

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

/**
 * 统一「扩展」浮层（底栏紧挨「设置」图标）。
 *
 * 合并原「插件」与设置中的「能力（技能 / 工具集 / MCP / 浏览技能中心）」：
 * - 左侧边栏：发现、插件、技能、工具集、MCP；
 * - 顶栏左侧 Switch：发现页切「插件 | 技能 | MCP」；插件页切「全部 | 内置 | 集成 | 客席 | 供应商 | 系统」；
 * - 顶栏右侧：刷新 / 搜索 / 主操作按钮（统一 40px 窄顶栏 `OverlayTopBar`）。
 */
export function PluginsView({ onClose, onConfigSaved, onMainModelChanged }: PluginsViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const navigate = useNavigate()
  const sections = useSettingsSections()
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedPluginId, setSelectedPluginId] = useState('')
  const [discoverKind, setDiscoverKind] = useState<DiscoverKind>('plugins')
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

  const groupedCounts = useMemo(() => {
    const plugins = hubQuery.data?.plugins ?? []
    const grouped = groupPlugins(plugins)

    return {
      all: plugins.length,
      builtin: grouped.builtin.length,
      experimental: grouped.experimental.length,
      guests: grouped.guests.length,
      integrations: grouped.integrations.length,
      providers: grouped.providers.length,
      system: grouped.system.length
    }
  }, [hubQuery.data])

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

  const [activeTab, setActiveTab] = useRouteEnumParam<ExtensionsTabId>('tab', validTabs, 'plugins')

  const selectTab = (next: ExtensionsTabId) => {
    setSelectedPluginId('')
    setActiveTab(next)
  }

  const isDiscoverTab = activeTab === 'discover' || activeTab === 'market'
  const isPluginsTab = activeTab === 'plugins' || activeTab === 'installed' || activeTab.startsWith('group:')
  const activeConfigSectionId = activeTab.startsWith('config:') ? activeTab.slice('config:'.length) : null
  const activeGroup: PluginGroupId | 'all' = activeTab.startsWith('group:')
    ? (activeTab.slice('group:'.length) as PluginGroupId)
    : 'all'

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
      selectTab('plugins')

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

  const pluginGroupSwitch = useMemo(() => {
    const items: Array<{ count?: number; id: PluginGroupId | 'all'; label: string }> = [
      { count: groupedCounts.all, id: 'all', label: isZh ? '全部' : 'All' },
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

    return (
      <TopbarSwitch<PluginGroupId | 'all'>
        items={items}
        onChange={group => {
          selectTab(group === 'all' ? 'plugins' : `group:${group}`)
        }}
        value={activeGroup}
      />
    )
  }, [activeGroup, groupedCounts, isZh, t.settings.plugins])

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
        gapBefore: true,
        icon: Puzzle,
        id: 'plugins',
        label: t.settings.plugins.title,
        meta: groupedCounts.all > 0 ? groupedCounts.all : null,
        onSelect: () => selectTab('plugins')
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
                presentation="qoder"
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
              presentation="qoder"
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
              activeGroup={activeGroup}
              mode="installed"
              onOpenView={handleOpenView}
              onSelectPlugin={setSelectedPluginId}
              presentation="qoder"
              selectedPluginId={selectedPluginId}
              topbarLeft={pluginGroupSwitch}
            />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
    </OverlayView>
  )
}
