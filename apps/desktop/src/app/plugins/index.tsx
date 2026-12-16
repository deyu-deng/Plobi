import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useRouteEnumParam } from '@/app/hooks/use-route-enum-param'
import { OverlayMain, OverlayNav, type OverlayNavGroup, OverlaySplitLayout } from '@/app/overlays/overlay-split-layout'
import { OverlayView } from '@/app/overlays/overlay-view'
import { SETTINGS_ROUTE } from '@/app/routes'
import { ConfigSettings } from '@/app/settings/config-settings'
import { groupPlugins, type PluginGroupId, PluginsSettings } from '@/app/settings/plugins-settings'
import type { SettingsView as SettingsViewId } from '@/app/settings/types'
import { useSettingsSections } from '@/app/settings/use-settings-sections'
import { useI18n } from '@/i18n'
import { Box, Cpu, Plug, Puzzle, SlidersHorizontal, Sparkles, Users } from '@/lib/icons'
import { getPlobiPluginHub } from '@/plobi'

export interface PluginsViewProps {
  onClose: () => void
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
}

type PluginsTabId =
  | 'installed'
  | 'market'
  | `group:${PluginGroupId}`
  | `config:${string}`

/**
 * 独立插件中心弹层（侧边栏底栏紧挨「设置」图标）。
 *
 * 采用对标 Qoder 的分栏结构：左侧「发现」＋「按分组统计数量的已安装分类」，
 * 右侧展示分组白底列表卡片与全屏详情页。
 */
export function PluginsView({ onClose, onConfigSaved, onMainModelChanged }: PluginsViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const navigate = useNavigate()
  const sections = useSettingsSections()
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedPluginId, setSelectedPluginId] = useState('')

  const hubQuery = useQuery({
    queryFn: getPlobiPluginHub,
    queryKey: ['plobi-plugins-hub'],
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

  const validTabs = useMemo<readonly PluginsTabId[]>(
    () => [
      'installed',
      'market',
      'group:builtin',
      'group:integrations',
      'group:guests',
      'group:providers',
      'group:experimental',
      'group:system',
      ...sections.map(section => `config:${section.id}` as PluginsTabId)
    ],
    [sections]
  )

  const [activeTab, setActiveTab] = useRouteEnumParam<PluginsTabId>('tab', validTabs, 'installed')

  const selectTab = (next: PluginsTabId) => {
    setSelectedPluginId('')
    setActiveTab(next)
  }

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
      selectTab(next as PluginsTabId)

      return
    }

    if (next === 'plugin-market') {
      selectTab('market')

      return
    }

    if (next === 'plugins') {
      selectTab('installed')

      return
    }

    navigate(`${SETTINGS_ROUTE}?tab=${encodeURIComponent(next)}`)
  }

  const navGroups = useMemo<OverlayNavGroup[]>(() => {
    const groups: OverlayNavGroup[] = [
      {
        active: activeTab === 'market',
        icon: Sparkles,
        id: 'market',
        label: isZh ? '发现' : 'Discover',
        onSelect: () => selectTab('market')
      },
      {
        active: activeTab === 'installed',
        gapBefore: true,
        icon: Puzzle,
        id: 'installed',
        label: isZh ? '全部插件' : 'All Plugins',
        meta: groupedCounts.all > 0 ? groupedCounts.all : null,
        onSelect: () => selectTab('installed')
      },
      {
        active: activeTab === 'group:builtin',
        icon: Box,
        id: 'group:builtin',
        label: t.settings.plugins.installedSection,
        meta: groupedCounts.builtin > 0 ? groupedCounts.builtin : null,
        onSelect: () => selectTab('group:builtin')
      },
      {
        active: activeTab === 'group:integrations',
        icon: Plug,
        id: 'group:integrations',
        label: t.settings.plugins.integrationsSection,
        meta: groupedCounts.integrations > 0 ? groupedCounts.integrations : null,
        onSelect: () => selectTab('group:integrations')
      },
      {
        active: activeTab === 'group:guests',
        icon: Users,
        id: 'group:guests',
        label: t.settings.plugins.guestsSection,
        meta: groupedCounts.guests > 0 ? groupedCounts.guests : null,
        onSelect: () => selectTab('group:guests')
      },
      {
        active: activeTab === 'group:providers',
        icon: Cpu,
        id: 'group:providers',
        label: t.settings.plugins.providersSection,
        meta: groupedCounts.providers > 0 ? groupedCounts.providers : null,
        onSelect: () => selectTab('group:providers')
      },
      {
        active: activeTab === 'group:system',
        icon: SlidersHorizontal,
        id: 'group:system',
        label: t.settings.plugins.systemSection,
        meta: groupedCounts.system > 0 ? groupedCounts.system : null,
        onSelect: () => selectTab('group:system')
      }
    ]

    if (groupedCounts.experimental > 0) {
      groups.push({
        active: activeTab === 'group:experimental',
        icon: Sparkles,
        id: 'group:experimental',
        label: t.settings.plugins.experimentalSection,
        meta: groupedCounts.experimental,
        onSelect: () => selectTab('group:experimental')
      })
    }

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
  }, [activeConfigSection, activeConfigSectionId, activeTab, groupedCounts, isZh, t])

  return (
    <OverlayView closeLabel={t.common.close} onClose={onClose}>
      <OverlaySplitLayout>
        <OverlayNav groups={navGroups} />
        <OverlayMain className="px-0 pb-0">
          {activeTab === 'market' ? (
            <PluginsSettings mode="market" onOpenView={handleOpenView} presentation="qoder" />
          ) : activeConfigSectionId ? (
            <ConfigSettings
              activeSectionId={activeConfigSectionId}
              importInputRef={importInputRef}
              onConfigSaved={onConfigSaved}
              onMainModelChanged={onMainModelChanged}
            />
          ) : (
            <PluginsSettings
              activeGroup={activeGroup}
              mode="installed"
              onOpenView={handleOpenView}
              onSelectPlugin={setSelectedPluginId}
              presentation="qoder"
              selectedPluginId={selectedPluginId}
            />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
    </OverlayView>
  )
}
