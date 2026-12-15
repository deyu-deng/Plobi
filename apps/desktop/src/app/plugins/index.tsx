import { useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'

import { useRouteEnumParam } from '@/app/hooks/use-route-enum-param'
import { OverlayMain, OverlayNav, type OverlayNavGroup, OverlaySplitLayout } from '@/app/overlays/overlay-split-layout'
import { OverlayView } from '@/app/overlays/overlay-view'
import { SETTINGS_ROUTE } from '@/app/routes'
import { ConfigSettings } from '@/app/settings/config-settings'
import { PluginsSettings } from '@/app/settings/plugins-settings'
import type { SettingsView as SettingsViewId } from '@/app/settings/types'
import { useSettingsSections } from '@/app/settings/use-settings-sections'
import { useI18n } from '@/i18n'
import { Box, Download, SlidersHorizontal } from '@/lib/icons'

export interface PluginsViewProps {
  onClose: () => void
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
}

type PluginsTabId = 'installed' | 'market' | `config:${string}`

/**
 * 独立插件中心弹层（侧边栏底栏紧挨「设置」图标）。
 *
 * 与设置屏完全复用同一套弹层骨架（`OverlayView` / `OverlaySplitLayout` / `OverlayNav` / `OverlayMain`）
 * 与同一套内容组件（`PluginsSettings` / `ConfigSettings`），不另写外壳。
 */
export function PluginsView({ onClose, onConfigSaved, onMainModelChanged }: PluginsViewProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const sections = useSettingsSections()
  const importInputRef = useRef<HTMLInputElement | null>(null)

  const validTabs = useMemo<readonly PluginsTabId[]>(
    () => ['installed', 'market', ...sections.map(section => `config:${section.id}` as PluginsTabId)],
    [sections]
  )

  const [activeTab, setActiveTab] = useRouteEnumParam<PluginsTabId>('tab', validTabs, 'installed')

  const activeConfigSectionId = activeTab.startsWith('config:') ? activeTab.slice('config:'.length) : null

  const activeConfigSection = useMemo(
    () => (activeConfigSectionId ? sections.find(section => section.id === activeConfigSectionId) : undefined),
    [activeConfigSectionId, sections]
  )

  const handleOpenView = (next: SettingsViewId) => {
    if (next.startsWith('config:')) {
      setActiveTab(next as PluginsTabId)

      return
    }

    if (next === 'plugin-market') {
      setActiveTab('market')

      return
    }

    if (next === 'plugins') {
      setActiveTab('installed')

      return
    }

    navigate(`${SETTINGS_ROUTE}?tab=${encodeURIComponent(next)}`)
  }

  const navGroups = useMemo<OverlayNavGroup[]>(() => {
    const groups: OverlayNavGroup[] = [
      {
        active: activeTab === 'installed',
        icon: Box,
        id: 'installed',
        label: t.settings.nav.plugins,
        onSelect: () => setActiveTab('installed')
      },
      {
        active: activeTab === 'market',
        icon: Download,
        id: 'market',
        label: t.settings.nav.pluginMarket,
        onSelect: () => setActiveTab('market')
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
        onSelect: () => setActiveTab(`config:${activeConfigSectionId}`)
      })
    }

    return groups
  }, [activeConfigSection, activeConfigSectionId, activeTab, setActiveTab, t])

  return (
    <OverlayView closeLabel={t.common.close} onClose={onClose}>
      <OverlaySplitLayout>
        <OverlayNav groups={navGroups} />
        <OverlayMain className="px-0 pb-0">
          {activeTab === 'market' ? (
            <PluginsSettings mode="market" onOpenView={handleOpenView} />
          ) : activeConfigSectionId ? (
            <ConfigSettings
              activeSectionId={activeConfigSectionId}
              importInputRef={importInputRef}
              onConfigSaved={onConfigSaved}
              onMainModelChanged={onMainModelChanged}
            />
          ) : (
            <PluginsSettings mode="installed" onOpenView={handleOpenView} />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
    </OverlayView>
  )
}
