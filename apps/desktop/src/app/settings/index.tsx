import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { SidebarSegment } from '@/app/chat/sidebar/sidebar-segment'
import { PluginsView } from '@/app/plugins'
import { SKILLS_MODES, type SkillsCounts, type SkillsMode } from '@/app/skills'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SearchField } from '@/components/ui/search-field'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import { Download, RefreshCw, Upload } from '@/lib/icons'
import { getPlobiConfigDefaults, getPlobiConfigRecord, savePlobiConfig } from '@/plobi'
import { notifyError } from '@/store/notifications'

import { useRouteEnumParam } from '../hooks/use-route-enum-param'
import { OverlayIconButton } from '../overlays/overlay-chrome'
import {
  OverlayMain,
  OverlayNav,
  type OverlayNavGroup,
  OverlaySplitLayout,
  OverlayTopBar,
  TopbarSwitch
} from '../overlays/overlay-split-layout'
import { OverlayView } from '../overlays/overlay-view'
import { SETTINGS_ROUTE } from '../routes'

import { AboutSettings } from './about-settings'
import { AppearanceSettings } from './appearance-settings'
import { CapabilitiesSettings } from './capabilities-settings'
import { CollaborationManageSettings } from './collaboration-manage-settings'
import { ConfigSettings } from './config-settings'
import { DevicesSettings } from './devices-settings'
import { GatewaySettings } from './gateway-settings'
import { KEYS_VIEWS, KeysSettings, type KeysView } from './keys-settings'
import { buildSettingsNav, type SettingsNavContext } from './nav-tree'
import { NetworkSettings } from './network-settings'
import { NotificationsSettings } from './notifications-settings'
import { PROVIDER_VIEWS, ProvidersSettings, type ProviderView } from './providers-settings'
import { SeatSettings } from './seat-settings'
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
  'collaboration-manage',
  'sources',
  'capabilities',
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

  // Keep legacy extension deep links inside Settings (`?mode=extensions&tab=...`).
  useEffect(() => {
    const params = new URLSearchParams(search)

    // Already inside the Extensions overlay — do not re-trigger legacy redirects.
    if (params.get('mode') === 'extensions') {
      return
    }

    const tab = params.get('tab')

    if (tab === 'mcp') {
      const server = params.get('server')
      const suffix = server ? `&server=${encodeURIComponent(server)}` : ''
      navigate(`${SETTINGS_ROUTE}?mode=extensions&tab=mcp${suffix}`, { replace: true })

      return
    }

    if (tab === 'capabilities') {
      const cview = params.get('cview')

      if (cview !== 'virtuosos') {
        const target =
          cview === 'toolsets'
            ? 'toolsets'
            : cview === 'mcp'
              ? 'mcp'
              : cview === 'hub'
                ? 'discover'
                : 'skills'

        navigate(`${SETTINGS_ROUTE}?mode=extensions&tab=${target}`, { replace: true })

        return
      }
    }

    if (tab === 'plugin-market') {
      navigate(`${SETTINGS_ROUTE}?mode=extensions&tab=discover`, { replace: true })

      return
    }

    if (tab === 'plugins' || tab === 'config:plugins' || params.get('section') === 'plugins') {
      navigate(`${SETTINGS_ROUTE}?mode=extensions`, { replace: true })
    }
  }, [navigate, search])

  // 设置屏那几段**从 slot 声明表派生**（用户 11-25 23:3x）⇒ 插件加的那一段自动出现。
  const sections = useSettingsSections()

  const settingsViews = useMemo<readonly SettingsViewId[]>(
    () => [...sections.map(s => `config:${s.id}` as SettingsViewId), ...HOST_SETTINGS_VIEWS],
    [sections]
  )

  const [activeView, setActiveView] = useRouteEnumParam('tab', settingsViews, 'config:model' as SettingsViewId)
  // Providers defaults to the flat unified 'all' view (no source-category split);
  // legacy pview values (accounts/keys/desktop) remain deep-linkable.
  const [providerView, setProviderView] = useRouteEnumParam<ProviderView>('pview', PROVIDER_VIEWS, 'all')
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

  const openProviderView = (view: ProviderView) => openSubView('providers', 'pview', view, 'all')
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
    const normalized = key.startsWith('settings.') ? key.slice('settings.'.length) : key
    const dot = normalized.indexOf('.')

    if (dot < 0) {
      return normalized
    }

    const ns = normalized.slice(0, dot)
    const name = normalized.slice(dot + 1)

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

  // 导航过滤那一格的查询词（Qoder 的设置导航顶上就有）。
  const [navQuery, setNavQuery] = useState('')
  // 恢复默认是全局性的覆盖：先问一句（系统弹窗跟这个壳不搭）。
  const [confirmingReset, setConfirmingReset] = useState(false)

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
            setConfirmingReset(true)
          }}
        >
          <RefreshCw />
        </OverlayIconButton>
      </Tip>
    </>
  )

  const { locale } = useI18n()
  const isZh = typeof locale === 'string' ? locale.startsWith('zh') : true

  const [topMode, setTopMode] = useState<'manage' | 'extensions'>(() => {
    const mode = new URLSearchParams(search).get('mode')

    return mode === 'extensions' ? 'extensions' : 'manage'
  })

  useEffect(() => {
    const mode = new URLSearchParams(search).get('mode')

    setTopMode(mode === 'extensions' ? 'extensions' : 'manage')
  }, [search])

  const [deviceView, setDeviceView] = useState<'all' | 'handsets' | 'peers'>('all')
  const [providerQuery, setProviderQuery] = useState('')

  const handleTopModeChange = (next: 'manage' | 'extensions') => {
    setTopMode(next)
    const params = new URLSearchParams(search)

    if (next === 'extensions') {
      params.set('mode', 'extensions')
    } else {
      params.delete('mode')
    }

    const qs = params.toString()
    navigate({ hash, pathname, search: qs ? `?${qs}` : '' }, { replace: true })
  }

  const settingsModeSwitch = useMemo(
    () => (
      <SidebarSegment<'manage' | 'extensions'>
        items={[
          { icon: 'settings-gear', id: 'manage', label: isZh ? '管理' : 'Manage' },
          { icon: 'extensions', id: 'extensions', label: isZh ? '扩展' : 'Extensions' }
        ]}
        onChange={handleTopModeChange}
        value={topMode}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hash, isZh, pathname, search, topMode]
  )

  const settingsTopbarLeft = useMemo(() => {
    if (activeView === 'devices') {
      return (
        <TopbarSwitch<'all' | 'handsets' | 'peers'>
          items={[
            { id: 'all', label: isZh ? '全部' : 'All' },
            { id: 'handsets', label: isZh ? '随身设备' : 'Companion devices' },
            { id: 'peers', label: isZh ? '对端机器' : 'Peer devices' }
          ]}
          onChange={setDeviceView}
          value={deviceView}
        />
      )
    }

    const activeTitle =
      activeView === 'providers'
        ? providerView === 'all'
          ? t.settings.nav.providers
          : providerView === 'accounts'
            ? t.settings.nav.providerAccounts
            : providerView === 'keys'
              ? t.settings.nav.providerApiKeys
              : t.settings.nav.providerSubscriptions
        : activeView === 'keys'
          ? keysView === 'tools'
            ? t.settings.nav.keysTools
            : t.settings.nav.keysSettings
          : activeView.startsWith('config:')
            ? activeSectionGroups.length > 1
              ? labelFor(
                  activeSectionGroups.find(group => groupValue(group.titleKey) === groupView)?.titleKey ??
                    activeSectionGroups[0].titleKey
                )
              : labelFor(`section.${activeView.slice('config:'.length)}`)
            : activeView === 'about'
              ? t.settings.nav.about
              : activeView === 'gateway'
                ? t.settings.nav.gateway
                : activeView === 'network'
                  ? t.settings.nav.network
                  : activeView === 'notifications'
                    ? t.settings.nav.notifications
                    : activeView === 'sources'
                      ? t.settings.nav.sources
                      : activeView === 'offload'
                        ? t.settings.nav.guestSeat
                        : activeView === 'collaboration-manage'
                          ? t.settings.nav.collaborationManage
                          : activeView === 'capabilities'
                            ? t.skills.tabVirtuosos
                            : t.settings.nav.archivedChats

    return <span className="truncate text-[13px] font-medium text-foreground">{activeTitle}</span>
  }, [
    activeSectionGroups,
    activeView,
    deviceView,
    groupView,
    isZh,
    keysView,
    labelFor,
    providerView,
    t
  ])

  return (
    <OverlayView closeLabel={t.settings.closeSettings} onClose={onClose}>
      <ConfirmDialog
        destructive
        onClose={() => setConfirmingReset(false)}
        onConfirm={resetConfig}
        open={confirmingReset}
        title={t.settings.resetConfirm}
      />
      {topMode === 'extensions' ? (
        <PluginsView
          embedded
          navHeader={settingsModeSwitch}
          onClose={onClose}
          onConfigSaved={onConfigSaved}
          onMainModelChanged={onMainModelChanged}
        />
      ) : (
        <OverlaySplitLayout>
          <OverlayNav
            footer={navFooter}
            groups={filterNavGroups(navGroups, navQuery)}
            header={settingsModeSwitch}
          />

          <OverlayMain className="px-0 pb-0">
          <OverlayTopBar
            left={settingsTopbarLeft}
            right={
              activeView === 'providers' ? (
                <SearchField
                  aria-label={t.settings.providers.searchKeys}
                  containerClassName="w-44 sm:w-52"
                  onChange={setProviderQuery}
                  placeholder={t.settings.providers.searchKeys}
                  value={providerQuery}
                />
              ) : (
                <SearchField
                  aria-label={t.titlebar.search}
                  containerClassName="w-44 sm:w-52"
                  onChange={setNavQuery}
                  placeholder={t.titlebar.search}
                  value={navQuery}
                />
              )
            }
          />
          {activeView === 'config:appearance' ? (
            <AppearanceSettings />
          ) : activeView === 'about' ? (
            <AboutSettings />
          ) : activeView === 'gateway' ? (
            <GatewaySettings />
          ) : activeView === 'devices' ? (
            <DevicesSettings view={deviceView} />
          ) : activeView === 'network' ? (
            <NetworkSettings />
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
              onSearchQueryChange={setProviderQuery}
              onViewChange={setProviderView}
              searchQuery={providerQuery}
              view={providerView}
            />
          ) : activeView === 'keys' ? (
            <KeysSettings view={keysView} />
          ) : activeView === 'notifications' ? (
            <NotificationsSettings />
          ) : activeView === 'sources' ? (
            <SourcesSettings onOpenPlugin={id => navigate(`${SETTINGS_ROUTE}?mode=extensions&plugin=${encodeURIComponent(id)}`)} />
          ) : activeView === 'offload' ? (
            // 协作 › 客席：一屏一段（派活），见 `seat-settings.tsx`。
            // 委派底盘 12-09 起是隔壁那屏（`config:delegation`，协作 › 子代理）。
            <SeatSettings />
          ) : activeView === 'collaboration-manage' ? (
            <CollaborationManageSettings onConfigSaved={onConfigSaved} />
          ) : activeView === 'capabilities' ? (
            <CapabilitiesSettings mode={capabilitiesView} onCountsChange={setCapabilityCounts} />
          ) : (
            <SessionsSettings />
          )}
        </OverlayMain>
      </OverlaySplitLayout>
      )}
    </OverlayView>
  )
}

export { SettingsView as SettingsPage }
