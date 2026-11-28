import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { SKILLS_MODES, type SkillsCounts, type SkillsMode, SkillsView } from '@/app/skills'
import { SearchField } from '@/components/ui/search-field'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import {
  Archive,
  Bell,
  Box,
  Download,
  Gauge,
  Globe,
  Info,
  KeyRound,
  Layers3,
  LayoutGrid,
  Package,
  Radar,
  RefreshCw,
  Send,
  Server,
  Settings2,
  Upload,
  Users,
  Wand,
  Wrench,
  Zap
} from '@/lib/icons'
import { getPlobiConfigDefaults, getPlobiConfigRecord, savePlobiConfig } from '@/plobi'
import { notifyError } from '@/store/notifications'

import { useRouteEnumParam } from '../hooks/use-route-enum-param'
import { OverlayIconButton } from '../overlays/overlay-chrome'
import { OverlayMain, OverlayNav, type OverlayNavGroup, OverlaySplitLayout } from '../overlays/overlay-split-layout'
import { OverlayView } from '../overlays/overlay-view'
import { SKILLS_ROUTE } from '../routes'

import { AboutSettings } from './about-settings'
import { AppearanceSettings } from './appearance-settings'
import { ConfigSettings } from './config-settings'
import { GatewaySettings } from './gateway-settings'
import { KEYS_VIEWS, KeysSettings, type KeysView } from './keys-settings'
import { NetworkSettings } from './network-settings'
import { NotificationsSettings } from './notifications-settings'
import { OffloadSettings } from './offload-settings'
import { PluginsSettings } from './plugins-settings'
import { PROVIDER_VIEWS, ProvidersSettings, type ProviderView } from './providers-settings'
import { SessionsSettings } from './sessions-settings'
import { SourcesSettings } from './sources-settings'
import type { SettingsPageProps, SettingsView as SettingsViewId } from './types'
import { useSettingsSections } from './use-settings-sections'

/**
 * 设置屏那一堆**页签**（寻址用 `tab=`）。
 *
 * `config:<id>` 那一族是**从 slot 声明表派生**的（设置屏＝第四个位置，一段＝一组
 * 配置字段）⇒ 插件加的那一段**自动出现**（用户关掉的那一段**真的不在**）。
 */
const HOST_SETTINGS_VIEWS: readonly SettingsViewId[] = [
  'providers',
  'gateway',
  'network',
  'keys',
  'notifications',
  'sessions',
  'offload',
  'sources',
  'capabilities',
  'plugins',
  'about'
]

/**
 * 设置导航的过滤（Qoder 那一屏顶上就有这一格）。两条判据：
 * ① 命中组名 ⇒ 整组上，不带子项（否则展开态会突然多出一堆缩进行）；
 * ② 只命中子项 ⇒ 把那条**提到顶层**——它本来藏在"要点开那一组才看得见"的位置，
 *    搜到了却点不到，等于没搜。
 */
export function filterNavGroups(groups: readonly OverlayNavGroup[], query: string): OverlayNavGroup[] {
  const needle = query.trim().toLowerCase()

  if (!needle) {
    return [...groups]
  }

  const hits = (label: string) => label.toLowerCase().includes(needle)

  return groups.flatMap(group =>
    hits(group.label)
      ? [{ ...group, children: undefined }]
      : (group.children ?? []).filter(child => hits(child.label)).map(child => ({ ...child }))
  )
}

export function SettingsView({ onClose, onConfigSaved, onMainModelChanged }: SettingsPageProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { hash, pathname, search } = useLocation()

  // MCP moved out of Settings into Capabilities (/skills?tab=mcp). Keep old
  // `/settings?tab=mcp` deep links working — `useRouteEnumParam` would silently
  // coerce the unknown tab to the default view otherwise. Preserve `server=` so
  // an old bookmark still lands on (and highlights) the selected server.
  useEffect(() => {
    const params = new URLSearchParams(search)

    if (params.get('tab') === 'mcp') {
      const server = params.get('server')
      const suffix = server ? `&server=${encodeURIComponent(server)}` : ''
      navigate(`${SKILLS_ROUTE}?tab=mcp${suffix}`, { replace: true })
    }
  }, [navigate, search])

  // 设置屏那几段**从 slot 声明表派生**（用户 11-25 23:3x）⇒ 插件加的那一段自动出现。
  const sections = useSettingsSections()
  const settingsViews = useMemo<readonly SettingsViewId[]>(
    () => [...sections.map(s => `config:${s.id}` as SettingsViewId), ...HOST_SETTINGS_VIEWS],
    [sections]
  )

  const [activeView, setActiveView] = useRouteEnumParam('tab', settingsViews, 'config:model' as SettingsViewId)
  // Providers subnav (Accounts vs API keys) lives in its own param so each
  // sub-view is deep-linkable and survives a refresh.
  const [providerView, setProviderView] = useRouteEnumParam<ProviderView>('pview', PROVIDER_VIEWS, 'accounts')
  const [keysView] = useRouteEnumParam<KeysView>('kview', KEYS_VIEWS, 'tools')
  // Capabilities 那四张表（技能 / 工具集 / MCP / 浏览技能中心）挪进左导航，与 Providers
  // 下面那三枚子项同一形状（用户 11-05：「可以把几个 tab 变成像 Provider 里面下面的三个
  // 子 tab 一样」；计数保留）。同一把尺：子项活在 URL 参数里，刷新与深链都落得回来。
  const [capabilitiesView] = useRouteEnumParam<SkillsMode>('cview', SKILLS_MODES, 'skills')
  const [capabilityCounts, setCapabilityCounts] = useState<SkillsCounts>({ skills: null, toolsets: null })

  // Jump to a section + its sub-view in one navigate. Two sequential setters
  // would each read the same stale `search` and the second would clobber the
  // first's `tab` — so the sub-view never opened on narrow screens.
  const openSubView = (tab: SettingsViewId, param: string, value: string, fallback: string) => {
    const params = new URLSearchParams(search)
    params.set('tab', tab)

    if (value === fallback) {
      params.delete(param)
    } else {
      params.set(param, value)
    }

    const qs = params.toString()
    navigate({ hash, pathname, search: qs ? `?${qs}` : '' }, { replace: true })
  }

  const openProviderView = (view: ProviderView) => openSubView('providers', 'pview', view, 'accounts')
  const openKeysView = (view: KeysView) => openSubView('keys', 'kview', view, 'tools')
  const openCapabilitiesView = (view: SkillsMode) => openSubView('capabilities', 'cview', view, 'skills')

  const importInputRef = useRef<HTMLInputElement | null>(null)

  const exportConfig = async () => {
    try {
      const cfg = await getPlobiConfigRecord()
      const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'plobi-config.json'
      a.click()
      URL.revokeObjectURL(url)
      triggerHaptic('success')
    } catch (err) {
      notifyError(err, t.settings.exportFailed)
    }
  }

  const resetConfig = async () => {
    if (!window.confirm(t.settings.resetConfirm)) {
      return
    }

    try {
      await savePlobiConfig(await getPlobiConfigDefaults())
      triggerHaptic('success')
      onConfigSaved?.()
    } catch (err) {
      notifyError(err, t.settings.resetFailed)
    }
  }

  const navGroups: OverlayNavGroup[] = [
    ...sections.map(s => {
      const view = `config:${s.id}` as SettingsViewId

      return {
        active: activeView === view,
        icon: s.icon,
        id: view,
        label: t.settings.sections[s.id] ?? s.label,
        onSelect: () => setActiveView(view)
      }
    }),
    {
      active: activeView === 'notifications',
      icon: Bell,
      id: 'notifications',
      label: t.settings.nav.notifications,
      onSelect: () => setActiveView('notifications')
    },
    {
      // 全局清单只住这一处（2026-10-20 用户裁定）：技能 / 工具集 / MCP / Hub
      // 四张**全局**表。它是全局真源本身，不是某个 Agent 的减法视图——所以渲染
      // 在设置 overlay 里，而不是跳出去、也不进任何 Agent 的界面。
      children: [
        {
          active: activeView === 'capabilities' && capabilitiesView === 'skills',
          icon: Wand,
          id: 'cview:skills',
          label: t.skills.tabSkills,
          meta: capabilityCounts.skills,
          onSelect: () => openCapabilitiesView('skills')
        },
        {
          active: activeView === 'capabilities' && capabilitiesView === 'toolsets',
          icon: Wrench,
          id: 'cview:toolsets',
          label: t.skills.tabToolsets,
          meta: capabilityCounts.toolsets,
          onSelect: () => openCapabilitiesView('toolsets')
        },
        {
          active: activeView === 'capabilities' && capabilitiesView === 'mcp',
          icon: Server,
          id: 'cview:mcp',
          label: t.skills.tabMcp,
          onSelect: () => openCapabilitiesView('mcp')
        },
        {
          active: activeView === 'capabilities' && capabilitiesView === 'hub',
          icon: Radar,
          id: 'cview:hub',
          label: t.skills.tabHub,
          onSelect: () => openCapabilitiesView('hub')
        },
        {
          // 名手（专家）那一格（WP-EXPERT-CAPABILITIES-UI，11-16）：四类名手的能力
          // 开关与默认模型。放在**能力**这一族里（它本来就是能力面），
          // 不另开一屏 ⇒ 导航与主界面那一屏同一套。
          active: activeView === 'capabilities' && capabilitiesView === 'virtuosos',
          icon: Users,
          id: 'cview:virtuosos',
          label: t.skills.tabVirtuosos,
          onSelect: () => openCapabilitiesView('virtuosos')
        }
      ],
      active: activeView === 'capabilities',
      // 语义跟着主界面那一格走（四格扩展），家族跟着这一屏走（用户 11-04：「颜色深浅
      // 和样式还是不统一」——这一列原来混了两家：13 枚 Tabler 描边 + 2 枚 codicon 字体，
      // 字号与笔画粗细不是一个量级）。同一列里只许一家。
      icon: LayoutGrid,
      id: 'capabilities',
      label: t.settings.nav.capabilities,
      onSelect: () => setActiveView('capabilities' as SettingsViewId)
    },
    {
      active: activeView === 'providers',
      children: [
        {
          active: activeView === 'providers' && providerView === 'accounts',
          icon: Users,
          id: 'pview:accounts',
          label: t.settings.nav.providerAccounts,
          onSelect: () => openProviderView('accounts')
        },
        {
          active: activeView === 'providers' && providerView === 'keys',
          icon: KeyRound,
          id: 'pview:keys',
          label: t.settings.nav.providerApiKeys,
          onSelect: () => openProviderView('keys')
        },
        {
          // Gauge, not Globe: Globe already stands for the Network view, and the two
          // siblings sat next to each other with the same icon (user 2026-11-07).
          active: activeView === 'providers' && providerView === 'desktop',
          icon: Gauge,
          id: 'pview:desktop',
          label: t.settings.nav.providerSubscriptions,
          onSelect: () => openProviderView('desktop')
        }
      ],
      gapBefore: true,
      icon: Zap,
      id: 'providers',
      label: t.settings.nav.providers,
      onSelect: () => setActiveView('providers')
    },
    {
      active: activeView === 'offload',
      icon: Package,
      id: 'offload',
      label: t.settings.nav.offload,
      onSelect: () => setActiveView('offload')
    },
    {
      active: activeView === 'sources',
      icon: Layers3,
      id: 'sources',
      label: t.settings.nav.sources,
      onSelect: () => setActiveView('sources')
    },
    {
      // 插件那一格（深档机制第四刀）：已装插件**要什么能力**、用户逐项放行／撤销。
      active: activeView === 'plugins',
      icon: Box,
      id: 'plugins',
      label: t.settings.nav.plugins,
      onSelect: () => setActiveView('plugins')
    },
    {
      active: activeView === 'gateway',
      icon: Send,
      id: 'gateway',
      label: t.settings.nav.gateway,
      onSelect: () => setActiveView('gateway')
    },
    {
      active: activeView === 'network',
      icon: Globe,
      id: 'network',
      label: t.settings.nav.network,
      onSelect: () => setActiveView('network')
    },
    {
      active: activeView === 'keys',
      children: [
        {
          active: activeView === 'keys' && keysView === 'tools',
          icon: Wrench,
          id: 'kview:tools',
          label: t.settings.nav.keysTools,
          onSelect: () => openKeysView('tools')
        },
        {
          active: activeView === 'keys' && keysView === 'settings',
          icon: Settings2,
          id: 'kview:settings',
          label: t.settings.nav.keysSettings,
          onSelect: () => openKeysView('settings')
        }
      ],
      icon: KeyRound,
      id: 'keys',
      label: t.settings.nav.apiKeys,
      onSelect: () => setActiveView('keys')
    },
    {
      active: activeView === 'sessions',
      icon: Archive,
      id: 'sessions',
      label: t.settings.nav.archivedChats,
      onSelect: () => setActiveView('sessions')
    },
    {
      active: activeView === 'about',
      gapBefore: true,
      icon: Info,
      id: 'about',
      label: t.settings.nav.about,
      onSelect: () => setActiveView('about')
    }
  ]

  // 导航过滤那一格的查询词（Qoder 的设置导航顶上就有）。
  const [navQuery, setNavQuery] = useState('')

  const navFooter = (
    <>
      <Tip label={t.settings.exportConfig}>
        <OverlayIconButton onClick={() => void exportConfig()}>
          <Download />
        </OverlayIconButton>
      </Tip>
      <Tip label={t.settings.importConfig}>
        <OverlayIconButton
          onClick={() => {
            triggerHaptic('open')
            importInputRef.current?.click()
          }}
        >
          <Upload />
        </OverlayIconButton>
      </Tip>
      <Tip label={t.settings.resetToDefaults}>
        <OverlayIconButton
          className="hover:text-destructive"
          onClick={() => {
            triggerHaptic('warning')
            void resetConfig()
          }}
        >
          <RefreshCw />
        </OverlayIconButton>
      </Tip>
    </>
  )

  return (
    <OverlayView closeLabel={t.settings.closeSettings} onClose={onClose}>
      <OverlaySplitLayout>
        <OverlayNav
          footer={navFooter}
          groups={filterNavGroups(navGroups, navQuery)}
          search={
            <SearchField
              aria-label={t.titlebar.search}
              onChange={setNavQuery}
              placeholder={t.titlebar.search}
              value={navQuery}
            />
          }
        />

        <OverlayMain className="px-0 pb-0">
          {activeView === 'config:appearance' ? (
            <AppearanceSettings />
          ) : activeView === 'about' ? (
            <AboutSettings />
          ) : activeView === 'gateway' ? (
            <GatewaySettings />
          ) : activeView === 'network' ? (
            <NetworkSettings />
          ) : activeView.startsWith('config:') ? (
            <ConfigSettings
              activeSectionId={activeView.slice('config:'.length)}
              importInputRef={importInputRef}
              onConfigSaved={onConfigSaved}
              onMainModelChanged={onMainModelChanged}
            />
          ) : activeView === 'providers' ? (
            <ProvidersSettings
            onClose={onClose}
            onOpenSettingsView={setActiveView}
            onViewChange={setProviderView}
            view={providerView}
          />
          ) : activeView === 'keys' ? (
            <KeysSettings view={keysView} />
          ) : activeView === 'notifications' ? (
            <NotificationsSettings />
          ) : activeView === 'sources' ? (
            <SourcesSettings />
          ) : activeView === 'offload' ? (
            <OffloadSettings />
          ) : activeView === 'plugins' ? (
            <PluginsSettings />
          ) : activeView === 'capabilities' ? (
            <SkillsView embedded mode={capabilitiesView} onCountsChange={setCapabilityCounts} />
          ) : (
            <SessionsSettings />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
    </OverlayView>
  )
}

export { SettingsView as SettingsPage }
