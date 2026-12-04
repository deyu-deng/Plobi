/**
 * 设置 → **插件**（「已安装」那一格）：装着的插件**有哪些、开没开、要什么能力**。
 *
 * 形状与「模型供应商」那一屏是**同一套卡片语法**（用户 12-04：插件卡片要跟模型供应商那张
 * 一模一样的壳）——每张卡都走 `./config-card` 的 `ConfigCard`：第一格图标（名字缩写
 * `monogram`）、名字、一行简介、右侧一颗**开关**、点开的 `below` 里放这个插件的能力清单
 * 与它自己的设置入口。`ListRow` 只出现在卡片**点开之后那一层**，不再当主行用。
 *
 * 四组、按此顺序渲染（判定只看 hub 那几个字段，不再有 `SECTIONS` 三分）：
 *
 * 1. **内置插件**：`source === 'bundled' && (kind ?? 'standalone') === 'standalone'`；
 * 2. **能力与集成**：`kind === 'backend' || kind === 'platform'`；
 * 3. **模型供应商**：`kind === 'model-provider'`（默认折叠，标题带数量，并写明与
 *    「模型供应商」设置页共用同一批接入——同一批东西的两扇门）；
 * 4. **实验性**：`experimental === true`（当前 0 个 ⇒ 整组不渲染）。
 *
 * 两套数据各管一件事，不混：
 * - `GET /api/dashboard/plugins/hub` 给「在不在、开没开、叫什么、干什么的、什么来源」；
 * - `GET /api/plugin-capabilities` 给「要哪些能力、哪些已放行」——点开一行才展开。
 *
 * **开关拨的是插件本体**（`plugins.enabled`／`plugins.disabled` 两套集合），不是能力：
 * 关掉之后它声明的设置段与底栏项一并从界面上消失（那些是插件供的 slot）。
 * 能力那一层的开关仍只在展开后的那几行里，节奏不变：必需装上即同意、可选默认关、
 * 撤销立刻收回。
 */

import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { pluginIdOf, settingsSectionsFor } from '@/app/shell/slot-registry'
import { useSlotRegistry } from '@/app/shell/slot-registry-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import {
  getPlobiPluginCapabilities,
  getPlobiPluginHub,
  grantPlobiPluginCapability,
  installPlobiPlugin,
  type PluginCapabilityRow,
  type PluginHubRow,
  rescanPlobiPlugins,
  setPlobiPluginEnabled
} from '@/plobi'

import { ConfigCard } from './config-card'
import { EmptyState, ListRow, LoadingState, SettingsContent, SettingsGroup } from './primitives'
import type { SettingsView } from './types'

/** 每项能力**一枚图标**（既有那套码字形，不新造）。 */
const CAPABILITY_ICONS: Record<string, string> = {
  'fs.read': 'file',
  'fs.write': 'edit',
  'net.fetch': 'globe',
  'config.read': 'settings-gear',
  'config.write': 'settings-gear',
  'model.invoke': 'sparkle',
  'tools.register': 'terminal',
  'ui.render': 'screen-full'
}

/** 四个具名组（顺序即屏上的顺序）。 */
export const PLUGIN_GROUPS = ['builtin', 'integrations', 'providers', 'experimental'] as const
export type PluginGroupId = (typeof PLUGIN_GROUPS)[number]

/**
 * 这一行归哪一组——**只看 hub 的字段**，四组判据互斥：
 *
 * 实验性优先（`experimental: true` 的不管是哪一类都归它）；然后是 `kind` 那三条；
 * 最后 `bundled` 且（缺省即 `standalone`）独立插件算内置；剩下的（第三方装的独立插件）
 * 没有更合适的组，跟「能力与集成」放一起，不至于从屏上漏掉。
 */
export function pluginGroupOf(row: PluginHubRow): PluginGroupId {
  if (row.experimental === true) {
    return 'experimental'
  }

  const kind = row.kind ?? 'standalone'

  if (kind === 'model-provider') {
    return 'providers'
  }

  if (kind === 'backend' || kind === 'platform') {
    return 'integrations'
  }

  if (row.source === 'bundled') {
    return 'builtin'
  }

  return 'integrations'
}

/** 四组各自的名单（组内保持 hub 给的顺序）。 */
export function groupPlugins(rows: readonly PluginHubRow[]): Record<PluginGroupId, PluginHubRow[]> {
  const buckets: Record<PluginGroupId, PluginHubRow[]> = {
    builtin: [],
    integrations: [],
    providers: [],
    experimental: []
  }

  for (const row of rows) {
    buckets[pluginGroupOf(row)].push(row)
  }

  return buckets
}

/** 卡片第一格的退路：名字首段 + 第二段的首字母（`plobi-agenda` ⇒ `PA`，`deepseek` ⇒ `D`）。 */
export function monogramOf(name: string): string {
  const words = name
    .split(/[\s._/-]+/)
    .map(word => word.trim())
    .filter(word => word.length > 0)

  if (words.length === 0) {
    return name.slice(0, 1).toUpperCase()
  }

  if (words.length === 1) {
    return words[0].slice(0, 1).toUpperCase()
  }

  return (words[0].slice(0, 1) + words[1].slice(0, 1)).toUpperCase()
}

/** 这一行是「必需（装上即同意）」还是「可选（要点头）」。 */
type CapabilityKind = 'required' | 'optional'

function capabilitiesOf(plugin: PluginCapabilityRow): { name: string; kind: CapabilityKind }[] {
  return [
    ...plugin.permissions.map(name => ({ name, kind: 'required' as const })),
    ...plugin.optional_permissions.map(name => ({ name, kind: 'optional' as const }))
  ]
}

export interface PluginsSettingsProps {
  /** 章内两格：`installed` 是这一页的正文，`market` 只做「按 identifier 装插件」。 */
  mode?: 'installed' | 'market'
  /** 卡片里的「打开它的设置」要换到 `config:<插件自己那一段>`。 */
  onOpenView?: (next: SettingsView) => void
}

export function PluginsSettings({ mode = 'installed', onOpenView }: PluginsSettingsProps) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const registry = useSlotRegistry()
  const [rows, setRows] = useState<PluginHubRow[] | null>(null)
  const [capabilities, setCapabilities] = useState<Record<string, PluginCapabilityRow>>({})
  const [error, setError] = useState('')
  /** 正在拨的那一行（防连点；拨完清空）。 */
  const [busy, setBusy] = useState('')
  /** 点开着的那一张卡（展开才显示它的能力清单与设置入口）。 */
  const [expanded, setExpanded] = useState('')
  /** 模型供应商那一组默认折叠（35 张卡摊开会把上面两组挤到看不见）。 */
  const [providersOpen, setProvidersOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [installOpen, setInstallOpen] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [note, setNote] = useState('')

  const load = useCallback(() => {
    // 两路并行：一览决定行，能力只用于展开后那几格；缺一路也照样画出另一路。
    return Promise.all([
      getPlobiPluginHub().catch(() => null),
      getPlobiPluginCapabilities().catch(() => null)
    ]).then(([hub, caps]) => {
      setRows(hub?.plugins ?? [])
      setCapabilities(Object.fromEntries((caps?.plugins ?? []).map(row => [row.key, row])))

      if (!hub) {
        setError('load-failed')
      }
    })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /** 开关拨动 ⇒ 插件本体启停（这一下就是「用户点了一下」）。 */
  const toggleEnabled = useCallback(
    (row: PluginHubRow, next: boolean) => {
      const name = row.key ?? row.name
      setBusy(name)
      setError('')
      // 先改屏上（不等网络回来），失败再拉回真值。
      setRows(current =>
        (current ?? []).map(item =>
          (item.key ?? item.name) === name
            ? { ...item, runtime_status: next ? 'enabled' : 'disabled' }
            : item
        )
      )

      // 启停会改变「插件供的设置段／底栏项」：这两样不在这一页的数据里，而在
      // 全应用那一册 slot（`GET /api/slots`，`staleTime` 5 分钟）⇒ 必须显式作废，
      // 否则关掉插件后设置导航里它那段还在，得等过期或重开才消失。
      //
      // `plobi-plugins-hub` 也一起作废：那一册注册表的「关掉的插件」是从 hub 的
      // `runtime_status` 算的（`slot-registry-context.tsx`），不作废 ⇒ 关了插件，
      // 它那枚工作区页签与命令面板里的那条还挂着，要等 5 分钟过期。
      const resync = () => {
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      }

      setPlobiPluginEnabled(name, next)
        .then(() => {
          setBusy('')
          resync()
        })
        .catch(() => {
          setBusy('')
          setError('save-failed')
          resync()
        })
    },
    [load, queryClient]
  )

  /** 能力开关（展开后那一层，节奏与之前一致）。 */
  const toggleCapability = useCallback(
    (plugin: string, capability: string, granted: boolean) => {
      setCapabilities(current => {
        const row = current[plugin]

        return row ? { ...current, [plugin]: { ...row, granted: { ...row.granted, [capability]: granted } } } : current
      })

      grantPlobiPluginCapability(plugin, capability, granted).catch(() => {
        setError('save-failed')
        void load()
      })
    },
    [load]
  )

  const refresh = useCallback(() => {
    setNote('')
    void rescanPlobiPlugins()
      .catch(() => null)
      .then(() => {
        // 重扫多半是因为刚装了插件：新插件声明的设置段（以及它的工作区页签）得立刻进得来。
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      })
  }, [load, queryClient])

  const install = useCallback(() => {
    const value = identifier.trim()

    if (!value) {
      return
    }

    setBusy('install')
    setError('')
    installPlobiPlugin(value)
      .then(() => {
        setBusy('')
        setIdentifier('')
        setInstallOpen(false)
        setNote(t.settings.plugins.installDone)
        void load()
      })
      .catch(() => {
        setBusy('')
        setError('install-failed')
      })
  }, [identifier, load, t])

  /** 「让 Agent 创建」：把一句可改的提示词放进剪贴板，剩下的在对话里说。 */
  const copyPrompt = useCallback(() => {
    const prompt = t.settings.plugins.createPrompt
    void navigator.clipboard
      ?.writeText(prompt)
      .then(() => setNote(t.settings.plugins.copied))
      .catch(() => setNote(''))
  }, [t])

  /**
   * 插件自己那段设置（`plugin.yaml` 的 `slots:` 里 `position: settings`）现在**不再占**导航
   * 章里的一格——入口就挂在它自己那张卡里。这里按 `providedBy` 折成同一个 id
   * （`pluginIdOf` 是通用折法：目录名、`plobi-` 前缀、分类层级都归到同一个名字）。
   */
  const ownSections = useMemo(() => {
    const byPlugin = new Map<string, { id: string; label: string }>()

    for (const section of settingsSectionsFor(registry)) {
      if (!section.providedBy) {
        continue
      }

      const id = pluginIdOf(section.providedBy)

      if (id && !byPlugin.has(id)) {
        byPlugin.set(id, { id: section.id, label: section.label })
      }
    }

    return byPlugin
  }, [registry])

  const grouped = useMemo(() => groupPlugins(rows ?? []), [rows])

  const errorText =
    error === 'install-failed'
      ? t.settings.plugins.installFailed
      : error === 'save-failed'
        ? t.settings.plugins.saveFailed
        : error
          ? t.settings.plugins.failed
          : ''

  if (rows === null) {
    return (
      <SettingsContent>
        <LoadingState label={t.settings.plugins.loading} />
      </SettingsContent>
    )
  }

  /** 市场那一格：只做一件既有的事——按 identifier（git 地址或本地包路径）装。 */
  if (mode === 'market') {
    return (
      <SettingsContent>
        <SettingsGroup description={t.settings.plugins.marketNote} title={t.settings.plugins.marketTitle}>
          <div className="flex flex-col gap-2 py-3">
            <div className="flex items-center gap-1.5">
              <Input
                onChange={event => setIdentifier(event.target.value)}
                placeholder={t.settings.plugins.installPlaceholder}
                value={identifier}
              />
              <Button
                disabled={busy === 'install' || identifier.trim() === ''}
                onClick={install}
                size="sm"
                type="button"
                variant="secondary"
              >
                {t.settings.plugins.install}
              </Button>
            </div>
            <Button
              className="justify-start"
              onClick={copyPrompt}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name="sparkle" size="0.85rem" />
              {t.settings.plugins.addFromAgent}
            </Button>
            <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
              {t.settings.plugins.addFromAgentNote}
            </p>
            {note ? <p className="text-[length:var(--conversation-caption-font-size)]">{note}</p> : null}
            {errorText ? (
              <p className="text-[length:var(--conversation-caption-font-size)] text-destructive">{errorText}</p>
            ) : null}
          </div>
        </SettingsGroup>
      </SettingsContent>
    )
  }

  const actions = (
    <div className="flex items-center gap-1.5">
      <Button onClick={refresh} size="sm" type="button" variant="ghost">
        <Codicon name="refresh" size="0.85rem" />
        {t.settings.plugins.refresh}
      </Button>
      <Button
        aria-expanded={addOpen}
        onClick={() => setAddOpen(open => !open)}
        size="sm"
        type="button"
        variant="outline"
      >
        <Codicon name="add" size="0.85rem" />
        {t.settings.plugins.addPlugin}
      </Button>
    </div>
  )

  /** 添加插件那一层：两颗按钮，不是插件行（所以不占 `ListRow`）。 */
  const addPanel = addOpen ? (
    <div className="flex flex-col gap-2 py-3">
      <div>
        <Button
          aria-expanded={installOpen}
          onClick={() => {
            setInstallOpen(open => !open)
            setNote('')
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <Codicon name="cloud-download" size="0.85rem" />
          {t.settings.plugins.addFromThirdParty}
        </Button>
        <p className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
          {t.settings.plugins.addFromThirdPartyNote}
        </p>
        {installOpen ? (
          <div className="mt-2 flex items-center gap-1.5">
            <Input
              onChange={event => setIdentifier(event.target.value)}
              placeholder={t.settings.plugins.installPlaceholder}
              value={identifier}
            />
            <Button
              disabled={busy === 'install' || identifier.trim() === ''}
              onClick={install}
              size="sm"
              type="button"
              variant="secondary"
            >
              {t.settings.plugins.install}
            </Button>
          </div>
        ) : null}
      </div>
      <div>
        <Button onClick={copyPrompt} size="sm" type="button" variant="outline">
          <Codicon name="sparkle" size="0.85rem" />
          {t.settings.plugins.addFromAgent}
        </Button>
        <p className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
          {t.settings.plugins.addFromAgentNote}
        </p>
      </div>
      {note ? (
        <p className="text-[length:var(--conversation-caption-font-size)]">{note}</p>
      ) : null}
    </div>
  ) : null

  const total = (rows ?? []).length

  /** 一张插件卡：壳归 `ConfigCard`，开关拨插件本体，点开那层放能力清单与它自己的设置入口。 */
  const cardFor = (row: PluginHubRow) => {
    const name = row.key ?? row.name
    const open = expanded === name
    const caps = capabilities[name]
    const on = row.runtime_status === 'enabled'
    const capabilitiesList = caps ? capabilitiesOf(caps) : []
    const own = ownSections.get(pluginIdOf(name))
    // 这个插件贡献的工作区页签（hub 那一行带的；缺就空数组，下面按长度决定画不画）。
    const tabs = row.workspace_tabs ?? []

    return (
      <ConfigCard
        below={
          open ? (
            <div>
              {capabilitiesList.length === 0 ? (
                <ListRow title={t.settings.plugins.noCapabilities} />
              ) : null}
              {capabilitiesList.map(capability => {
                const granted = caps?.granted[capability.name] === true
                const blocked = caps?.ungrantable.includes(capability.name) === true

                return (
                  <ListRow
                    action={
                      <Switch
                        checked={granted}
                        disabled={blocked || !on}
                        onCheckedChange={next => toggleCapability(name, capability.name, next)}
                      />
                    }
                    description={
                      blocked ? t.settings.plugins.unbounded : t.settings.plugins.capabilityDescriptions[capability.name]
                    }
                    icon={<Codicon name={CAPABILITY_ICONS[capability.name] ?? 'symbol-misc'} size="0.9rem" />}
                    key={capability.name}
                    title={t.settings.plugins.capabilityNames[capability.name] ?? capability.name}
                  />
                )
              })}
              {/* 这个插件往**工作区页签**里放的那几格（hub 每行带的 `workspace_tabs`）。
                  一条都没有就整块不画——不摆空标题、不占一行。名字缺 `label` 时回落到
                  `id`；行仍用 `ListRow`，与本卡其余几行同一套语法。 */}
              {tabs.length > 0 ? (
                <div className="pt-1">
                  <p className="px-2 pt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary) leading-[var(--dl-leading-row-desc)]">
                    {t.settings.plugins.workspaceTabs}
                  </p>
                  {tabs.map(tab => (
                    <ListRow
                      icon={<Codicon name={tab.icon ?? 'symbol-misc'} size="0.9rem" />}
                      key={tab.slot_id ?? tab.id ?? tab.label}
                      title={tab.label?.trim() || tab.id || tab.slot_id || ''}
                    />
                  ))}
                </div>
              ) : null}
              {own ? (
                <div className="py-2">
                  <Button
                    onClick={() => onOpenView?.(`config:${own.id}`)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Codicon name="settings-gear" size="0.85rem" />
                    {t.settings.plugins.openSettings}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : undefined
        }
        busy={busy === name}
        checked={on}
        configureLabel={t.settings.plugins.toggleHint}
        description={
          <span className="flex items-center gap-1.5">
            <span className="min-w-0">
              {row.description || (row.source ? t.settings.plugins.sourceLabels[row.source] : '')}
            </span>
            {row.experimental === true ? (
              <Badge variant="default">{t.settings.plugins.experimentalBadge}</Badge>
            ) : null}
            {row.auth_required ? <Badge variant="muted">{t.settings.plugins.authNeeded}</Badge> : null}
          </span>
        }
        expanded={open}
        glyph={row.icon ? <Codicon name={row.icon} size="0.9rem" /> : undefined}
        hint={row.version ? `v${row.version}` : undefined}
        key={name}
        mode="toggle"
        monogram={monogramOf(row.name)}
        name={row.name}
        onActivate={() => setExpanded(current => (current === name ? '' : name))}
        onToggle={next => toggleEnabled(row, next)}
        testId={`plugin-card-${name}`}
        toggleLabel={`${row.name} · ${t.settings.plugins.toggleHint}`}
      />
    )
  }

  const groupTitle = (label: string, count: number) => `${label}${t.settings.plugins.groupCount(count)}`

  return (
    <SettingsContent>
      <SettingsGroup action={actions} description={t.settings.plugins.description} title={t.settings.plugins.title}>
        {total === 0 ? (
          <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
        ) : null}
        {addPanel}
        {errorText ? (
          <p className="py-2 text-[length:var(--conversation-caption-font-size)] text-destructive">{errorText}</p>
        ) : null}
      </SettingsGroup>

      {grouped.builtin.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.installedSectionNote}
          title={groupTitle(t.settings.plugins.installedSection, grouped.builtin.length)}
        >
          {grouped.builtin.map(cardFor)}
        </SettingsGroup>
      ) : null}

      {grouped.integrations.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.integrationsSectionNote}
          title={groupTitle(t.settings.plugins.integrationsSection, grouped.integrations.length)}
        >
          {grouped.integrations.map(cardFor)}
        </SettingsGroup>
      ) : null}

      {grouped.providers.length > 0 ? (
        <SettingsGroup
          action={
            <Button
              aria-expanded={providersOpen}
              onClick={() => setProvidersOpen(open => !open)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name={providersOpen ? 'chevron-up' : 'chevron-down'} size="0.85rem" />
              {providersOpen ? t.settings.plugins.collapseGroup : t.settings.plugins.expandGroup}
            </Button>
          }
          description={t.settings.plugins.providersSectionNote}
          title={groupTitle(t.settings.plugins.providersSection, grouped.providers.length)}
        >
          {providersOpen ? (
            grouped.providers.map(cardFor)
          ) : (
            <div className="py-[var(--dl-row-pad-y)]">
              <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                {t.settings.plugins.providersCollapsed}
              </p>
            </div>
          )}
        </SettingsGroup>
      ) : null}

      {grouped.experimental.length > 0 ? (
        <SettingsGroup
          description={t.settings.plugins.experimentalSectionNote}
          title={groupTitle(t.settings.plugins.experimentalSection, grouped.experimental.length)}
        >
          {grouped.experimental.map(cardFor)}
        </SettingsGroup>
      ) : null}
    </SettingsContent>
  )
}
