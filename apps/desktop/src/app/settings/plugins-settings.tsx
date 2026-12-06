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

import { PLUGIN_CAPABILITY_CLASS } from '@/app/shell/plugin-bridge'
import { usePluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { grantFingerprintState, grantKeyOf, isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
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
 * 实验性优先（判定见 `isExperimentalPluginRow`：**来源**不是官方预置的一律算实验性，
 * manifest 自己写 `experimental: false` 也翻不了案）；然后是 `kind` 那三条；
 * 最后 `bundled` 且（缺省即 `standalone`）独立插件算内置；剩下那些官方来源但没归上
 * 前两类的，跟「能力与集成」放一起，不至于从屏上漏掉。
 */
export function pluginGroupOf(row: PluginHubRow): PluginGroupId {
  if (isExperimentalPluginRow(row)) {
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

/** 一项能力是只读还是写（闭集里没有的名字返回 `undefined`，按"不算写类"处理）。 */
function capabilityAccessOf(name: string): 'read' | 'write' | undefined {
  return (PLUGIN_CAPABILITY_CLASS as Record<string, 'read' | 'write'>)[name]
}

/** 卡片里「它声明了哪些能力」的名单：hub 的 `permissions` + `optional_permissions`，去重保序。 */
export function declaredCapabilitiesOf(row: PluginHubRow): string[] {
  const declared = [...(row.permissions ?? []), ...(row.optional_permissions ?? [])]

  return declared.filter((name, index) => declared.indexOf(name) === index)
}

/** 卡片里最多摆几条「最近被拒」（再多就只留一句"另有 N 条"，免得一张卡比整页还长）。 */
const DENIAL_ROWS_SHOWN = 3

/**
 * 卡片里「最近被拒」那一块（无记录整块不画）。
 *
 * 数据来自桥那边的内存 ring buffer（`plugin-bridge-log.ts`），只读、不落盘；
 * 这里**不展示**插件界面的任何内容，只有插件名、请求名、拒绝码与时刻。
 */
function PluginDenials({ plugin }: { plugin: string }) {
  const { t } = useI18n()
  const denials = usePluginBridgeDenials(plugin)

  if (denials.length === 0) {
    return null
  }

  const recent = [...denials].slice(-DENIAL_ROWS_SHOWN).reverse()
  const rest = denials.length - recent.length

  return (
    <div className="pt-1">
      <p className="px-2 pt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary) leading-[var(--dl-leading-row-desc)]">
        {t.settings.plugins.denialsTitle}
      </p>
      {recent.map((entry, index) => (
        <ListRow
          description={new Date(entry.at).toLocaleTimeString()}
          icon={<Codicon name="circle-slash" size="0.9rem" />}
          key={`${entry.at}-${entry.code}-${index}`}
          title={t.settings.plugins.denialLine(entry.request, entry.code)}
        />
      ))}
      {rest > 0 ? <ListRow title={t.settings.plugins.denialMore(rest)} /> : null}
    </div>
  )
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
  /** 全局开关与授权表（根部那一个 Provider；这里只读它的 `enabled` 与 `setEnabled`）。 */
  const grant = usePluginGrantContext()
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
        : error === 'approve-unavailable'
          ? t.settings.plugins.approveUnavailable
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
    /**
     * 这一张卡摆哪些能力：以 **hub 那一行**为准（`permissions` + `optional_permissions`，
     * 后端已滤掉闭集外的名字）——那是授权判定的同一份输入，屏上不能比判定宽。
     * hub 这一行没带（老后端）才回落到能力接口那份，只当展示用。
     */
    const declaredNames = declaredCapabilitiesOf(row)
    const capabilitiesList = caps ? capabilitiesOf(caps) : []
    const shownNames = declaredNames.length > 0 ? declaredNames : capabilitiesList.map(item => item.name)
    const capRows = new Map(capabilitiesList.map(item => [item.name, item]))
    /** 声明里有没有写类：一条都没有要明说"不开"，别让人以为只是没展开。 */
    const declaresWrite = shownNames.some(item => capabilityAccessOf(item) === 'write')
    const own = ownSections.get(pluginIdOf(name))
    // 这个插件贡献的工作区页签（hub 那一行带的；缺就空数组，下面按长度决定画不画）。
    const tabs = row.workspace_tabs ?? []
    /**
     * 按插件批准（`plugins.bridge_grants`）——**第二层**。键取 `grantKeyOf(name)`
     * 那个规范键：卡片身份可能是 `model-providers/x` 这种路径键，授权表里存的是
     * `x`，不归一化就"拨了开关但判定读不到"，还不报错。**写（`setApproved`）与读
     * （`grantFingerprintState`）是同一个函数产出的同一个键**，不许两套。
     * 归一化不出键（整段都是标点）⇒ 不画这颗开关：无从批准，按拒处理。
     *
     * 批准**绑在内容指纹上**（第三件要防的事）：`match` 才算批过；`mismatch`（插件换
     * 过代码）与 `legacy`（老配置里那条裸 `true`）都按**未批准**处理，并在下面明写
     * 一句"需要重新授权"——不许静默继承。`unknown`（hub 没给指纹）时开关置灰：
     * 取不到当前指纹就没法写一条能比对的记录。
     */
    const approveKey = grantKeyOf(name)
    const grantState = approveKey === '' ? 'missing' : grantFingerprintState(grant.approved.get(approveKey), row.fingerprint)
    const approved = grantState === 'match'
    const needsReapproval = grantState === 'mismatch' || grantState === 'legacy'
    // 实验性由**来源**判（`isExperimentalPluginRow`），manifest 自报只能加严。
    const experimental = isExperimentalPluginRow(row)

    return (
      <ConfigCard
        below={
          open ? (
            <div>
              {/* **第二层**：只批这一个插件。实验性插件这颗开关置灰——批了也放不出
                  写类能力（桥那边见到实验性直接拒），置灰比"拨开却照样被拒"诚实。
                  指纹取不到（`unknown`）时也置灰：写不出能比对的记录，拨了等于没拨。
                  总闸关着时**照样可拨**（保留用户的操作意图），但下面明写一行"授权
                  不生效"，不静默禁用让人以为坏了。 */}
              {approveKey ? (
                <ListRow
                  action={
                    <Switch
                      aria-label={`${row.name} · ${t.settings.plugins.approveTitle}`}
                      checked={approved}
                      disabled={experimental || grantState === 'unknown'}
                      onCheckedChange={next => {
                        setError('')
                        grant
                          .setApproved(name, next)
                          .then(saved => {
                            // 宿主没给这个插件的内容指纹 ⇒ 什么都没写。得说出来，
                            // 否则用户看到开关弹回去、却不知道是为什么。
                            if (!saved) {
                              setError(next ? 'approve-unavailable' : '')
                            }
                          })
                          .catch(() => setError('save-failed'))
                      }}
                    />
                  }
                  description={
                    experimental ? t.settings.plugins.approveExperimental : t.settings.plugins.approveHint
                  }
                  icon={<Codicon name="plug" size="0.9rem" />}
                  title={t.settings.plugins.approveTitle}
                />
              ) : null}
              {/* 批准绑在内容指纹上：换了代码 / 老配置里那条裸 `true`，都得重新点一次，
                  不许静默继承。这两行的措辞分开写——"插件改过了"和"升级前批过"是两件事，
                  用户要知道自己面对的是哪一种。 */}
              {needsReapproval ? (
                <ListRow
                  description={
                    grantState === 'mismatch'
                      ? t.settings.plugins.reapproveChangedHint
                      : t.settings.plugins.reapproveLegacyHint
                  }
                  icon={<Codicon name="warning" size="0.9rem" />}
                  title={t.settings.plugins.reapproveTitle}
                />
              ) : null}
              {!grant.enabled ? (
                <ListRow
                  icon={<Codicon name="circle-slash" size="0.9rem" />}
                  title={t.settings.plugins.approveGateOff}
                />
              ) : null}
              {shownNames.length === 0 ? <ListRow title={t.settings.plugins.declaredNone} /> : null}
              {shownNames.map(capabilityName => {
                // `granted` / `ungrantable` 挂在**这个插件的**能力记录上（`caps`），
                // 不在单条 `{name, kind}` 上；列出来只用于决定那颗小开关画不画、能不能拨。
                const capabilityRow = capRows.get(capabilityName)
                const granted = caps?.granted[capabilityName] === true
                const blocked = caps?.ungrantable.includes(capabilityName) === true
                const access = capabilityAccessOf(capabilityName)

                const accessLabel =
                  access === 'write'
                    ? t.settings.plugins.accessWrite
                    : access === 'read'
                      ? t.settings.plugins.accessRead
                      : ''

                return (
                  <ListRow
                    action={
                      capabilityRow ? (
                        <Switch
                          checked={granted}
                          disabled={blocked || !on}
                          onCheckedChange={next => toggleCapability(name, capabilityName, next)}
                        />
                      ) : undefined
                    }
                    description={[
                      accessLabel,
                      blocked
                        ? t.settings.plugins.unbounded
                        : capabilityRow
                          ? t.settings.plugins.capabilityDescriptions[capabilityName]
                          : ''
                    ]
                      .filter(part => Boolean(part))
                      .join(' · ')}
                    icon={<Codicon name={CAPABILITY_ICONS[capabilityName] ?? 'symbol-misc'} size="0.9rem" />}
                    key={capabilityName}
                    title={t.settings.plugins.capabilityNames[capabilityName] ?? capabilityName}
                  />
                )
              })}
              {shownNames.length > 0 && !declaresWrite ? (
                <ListRow
                  description={t.settings.plugins.writeNotDeclaredHint}
                  icon={<Codicon name="circle-slash" size="0.9rem" />}
                  title={t.settings.plugins.writeNotDeclared}
                />
              ) : null}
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
              {/* 最近被拒（桥的内存 ring buffer；无记录时这一块根本不画）。 */}
              <PluginDenials plugin={name} />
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
            {experimental ? (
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

      {/* **第一层·总闸**（`plugins.bridge_enabled`，默认关）：关着一律拒，只读也不放，
          且**优先于**任何单插件批准——某个插件批过也白搭。打开之后还要在各张插件卡里
          单独批准（`plugins.bridge_grants`），两层的读写都在根部那个 Provider 里。 */}
      <SettingsGroup description={t.settings.plugins.bridgeNote} title={t.settings.plugins.bridgeTitle}>
        <ConfigCard
          checked={grant.enabled}
          configureLabel={t.settings.plugins.bridgeHint}
          description={grant.enabled ? t.settings.plugins.bridgeNote : t.settings.plugins.bridgeOffNote}
          glyph={<Codicon name="shield" size="0.9rem" />}
          mode="toggle"
          monogram="HC"
          name={t.settings.plugins.bridgeHint}
          onToggle={next => {
            setError('')
            grant.setEnabled(next).catch(() => setError('save-failed'))
          }}
          testId="plugin-bridge-switch"
          toggleLabel={t.settings.plugins.bridgeHint}
        />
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
