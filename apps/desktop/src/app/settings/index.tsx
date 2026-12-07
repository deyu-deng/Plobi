import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { SKILLS_MODES, type SkillsCounts, type SkillsMode, SkillsView } from '@/app/skills'
import { SearchField } from '@/components/ui/search-field'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import { Download, RefreshCw, Upload } from '@/lib/icons'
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
import { DevicesSettings } from './devices-settings'
import { GatewaySettings } from './gateway-settings'
import { KEYS_VIEWS, KeysSettings, type KeysView } from './keys-settings'
import { buildSettingsNav, type SettingsNavContext, settingsNavTabs } from './nav-tree'
import { NetworkSettings } from './network-settings'
import { NotificationsSettings } from './notifications-settings'
import { OffloadSettings } from './offload-settings'
import { PluginsSettings } from './plugins-settings'
import { PROVIDER_VIEWS, ProvidersSettings, type ProviderView } from './providers-settings'
import { groupValue } from './section-groups'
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
  'devices',
  'network',
  'keys',
  'notifications',
  'sessions',
  'offload',
  'plugin-market',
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

  // 段内分组（B9 拆子屏）：值取决于**当前这一段**声明了哪几组，所以不能是常量枚举；
  // 当前段没分组时它就是空串，渲染层也不会去过滤。
  const activeSectionGroups = useMemo(
    () =>
      activeView.startsWith('config:')
        ? (sections.find(section => section.id === activeView.slice('config:'.length))?.groups ?? [])
        : [],
    [activeView, sections]
  )

  const groupValues = useMemo(() => activeSectionGroups.map(group => groupValue(group.titleKey)), [activeSectionGroups])
  const [groupView] = useRouteEnumParam('gview', groupValues, groupValues[0] ?? '')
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

  // 十章从章节树派生（裁定 241）：加一格只改 nav-tree.ts，渲染层不动。
  const labelFor = (key: string): string => {
    const dot = key.indexOf('.')

    if (dot < 0) {
      return key
    }

    const ns = key.slice(0, dot)
    const name = key.slice(dot + 1)

    if (ns === 'section') {
      const section = sections.find(item => item.id === name)

      return (t.settings.sections as unknown as Record<string, string | undefined>)[name] ?? section?.label ?? name
    }

    if (ns === 'skills') {
      return (t.skills as unknown as Record<string, string>)[name] ?? name
    }

    // 段内分组的组名（B9）：`groups.memory.working` → `settings.groups.memory.working`。
    if (ns === 'groups') {
      const [sectionName, groupName] = name.split('.')
      const bag = (t.settings.groups as unknown as Record<string, Record<string, string> | undefined>)[sectionName]

      return bag?.[groupName] ?? name
    }

    return (t.settings.nav as unknown as Record<string, string>)[name] ?? name
  }

  // 导航树与 tab 条共用同一份上下文：两边都从「当前视图」推，形状永远一致。
  const navContext: SettingsNavContext = {
    activeView,
    counts: capabilityCounts,
    hasSection: id => sections.some(section => section.id === id),
    label: labelFor,
    openSubView,
    sectionGroups: id => sections.find(section => section.id === id)?.groups ?? [],
    sectionIcon: id => sections.find(section => section.id === id)?.icon,
    setView: setActiveView,
    subs: { cview: capabilitiesView, gview: groupView, kview: keysView, pview: providerView }
  }

  const navGroups: OverlayNavGroup[] = buildSettingsNav(navContext)

  // 章内子 tab（规格 §3）：只有当前这一章真的能开两格以上时才画；
  // 落哪一格由**当前视图**推出来（`settingsNavTabs`），不另存状态。
  const navTabStrip = settingsNavTabs(navContext)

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
          {navTabStrip ? (
            <div className="shrink-0 px-5 pb-3">
              <SegmentedControl
                onChange={id => navTabStrip.select(id)}
                options={navTabStrip.tabs.map(tab => ({ id: tab.id, label: tab.label }))}
                value={navTabStrip.activeId}
              />
            </div>
          ) : null}
          {activeView === 'config:appearance' ? (
            <AppearanceSettings />
          ) : activeView === 'about' ? (
            <AboutSettings />
          ) : activeView === 'gateway' ? (
            <GatewaySettings />
          ) : activeView === 'devices' ? (
            <DevicesSettings />
          ) : activeView === 'network' ? (
            <NetworkSettings />
          ) : activeView === 'config:plugins' ? (
            // 「插件」这一段的内容不是键值表单（那是一张插件清单）⇒ 同一条 `config:` 通道
            // 里按段 id 分给 `PluginsSettings`，导航与命令面板两条入口都落在同一页。
            <PluginsSettings mode="installed" onOpenView={setActiveView} />
          ) : activeView === 'plugin-market' ? (
            // 「插件」章的第二格：市场页只做一件既有的事——按 identifier 装插件。
            <PluginsSettings mode="market" onOpenView={setActiveView} />
          ) : activeView.startsWith('config:') ? (
            <ConfigSettings
              activeGroup={groupView}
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
            <PluginsSettings mode="installed" onOpenView={setActiveView} />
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
