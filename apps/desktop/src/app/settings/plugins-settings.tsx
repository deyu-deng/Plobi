/**
 * 设置 → **插件**（「已安装」那一格）：装着的插件**有哪些、开没开、要什么能力**。
 *
 * 形状与「模型供应商」那一屏是**同一套卡片语法**（用户 12-04：插件卡片要跟模型供应商那张
 * 一模一样的壳）——每张卡都走 `./config-card` 的 `ConfigCard`：第一格图标（名字缩写
 * `monogram`）、名字、一行简介、右侧一颗**开关**、点开的 `below` 里放这个插件的能力清单
 * 与它自己的设置入口。`ListRow` 只出现在卡片**点开之后那一层**，不再当主行用。
 *
 * 五组、按此顺序渲染（判定只看 hub 那几个字段，不再有 `SECTIONS` 三分）：
 *
 * 1. **内置插件**：`source === 'bundled' && (kind ?? 'standalone') === 'standalone'`；
 * 2. **能力与集成**：`kind === 'platform'`，以及不命中系统件那份白名单的独立插件；
 * 3. **模型供应商**：`kind === 'model-provider'`（默认折叠，标题带数量，并写明与
 *    「模型供应商」设置页共用同一批接入——同一批东西的两扇门）；
 * 4. **实验性**：`experimental === true`（当前 0 个 ⇒ 整组不渲染）；
 * 5. **系统组件**：`origin === 'system'` 或 `category === 'core'`（运行时内核、
 *    示例插件、委派守卫、写文件安全提示、临时文件清理这类**界面上没有自己入口**的件）。
 *    默认折叠、排在最后、标题带数量；**只折叠不隐藏**——要关它还是得能关。
 *
 * 两套数据各管一件事，不混：
 * - `GET /api/dashboard/plugins/hub` 给「在不在、开没开、叫什么、干什么的、什么来源」；
 * - `GET /api/plugin-capabilities` 给「要哪些能力、哪些已放行」——点开一行才展开。
 *
 * **开关拨的是插件本体**（`plugins.enabled`／`plugins.disabled` 两套集合），不是能力：
 * 关掉之后它声明的设置段与底栏项一并从界面上消失（那些是插件供的 slot）。
 * 能力那一层的开关仍只在展开后的那几行里，节奏不变：必需装上即同意、可选默认关、
 * 撤销立刻收回。
 *
 * 这个文件现在只管**这一屏的编排**（取数、状态、分组、搜索排序、总闸、各组的壳）：
 * 一行数据怎么命名/分组/排序在 `./plugins-list-model`，图标在 `./plugins-icons`，
 * 一张卡长什么样在 `./plugin-card`。对外导出的名字一个没动（老引用与测试照旧）。
 */

import { useQueryClient } from '@tanstack/react-query'
import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'

import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { pluginIdOf, settingsSectionsFor } from '@/app/shell/slot-registry'
import { useSlotRegistry } from '@/app/shell/slot-registry-context'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { Search } from '@/lib/icons'
import {
  getPlobiPluginCapabilities,
  getPlobiPluginHub,
  grantPlobiPluginCapability,
  installPlobiPlugin,
  type OfficialPluginCatalogRow,
  type PluginCapabilityRow,
  type PluginHubRow,
  removePlobiPlugin,
  rescanPlobiPlugins,
  setPlobiPluginEnabled,
  updatePlobiPlugin
} from '@/plobi'
import { notify } from '@/store/notifications'

import { ConfigCard } from './config-card'
import { PluginCard } from './plugin-card'
import { PluginDetailView } from './plugin-detail-view'
import { PluginsHubListView, PluginsManageView, PluginsMarketView } from './plugins-hub-view'
import { assignPluginIcons } from './plugins-icons'
import {
  arrangePlugins,
  collectionBucketsOf,
  displayNameOf,
  hasCollections,
  localizedDescription,
  localizedLabel,
  PLUGIN_GROUPS,
  type PluginGroupId,
  type PluginNameLookup,
  type PluginSort
} from './plugins-list-model'
import { EmptyState, LoadingState, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import type { SettingsView } from './types'

/** 图标那半边（清单没给 `icon` 时才用得上）。 */
export { assignPluginIcons, GENERIC_PLUGIN_ICONS, pluginIconOf } from './plugins-icons'

/** 清单模型那半边（一行 hub 数据怎么命名、归哪组、怎么筛怎么排）照旧从本模块导出。 */
export {
  arrangePlugins,
  declaredCapabilitiesOf,
  displayNameOf,
  filterPlugins,
  groupPlugins,
  isSystemPluginRow,
  monogramOf,
  PLUGIN_GROUPS,
  PLUGIN_NAME_KEY_PREFIX,
  pluginGroupOf,
  pluginStatusOf,
  sortPlugins
} from './plugins-list-model'
export type { PluginGroupId, PluginNameLookup, PluginSort, PluginStatus } from './plugins-list-model'

export interface PluginsSettingsProps {
  /** 章内三格：`installed` 是这一页的正文，`market` 只做「按 identifier 装插件」，`manage` 是统一管理页。 */
  mode?: 'installed' | 'market' | 'manage'
  /** 展示形态：默认 `settings`（兼容设置页与既有测试）；`hub` 为独立插件中心风格。 */
  presentation?: 'settings' | 'hub'
  /** 在 `hub` 模式下由左侧导航指定的当前分组。 */
  activeGroup?: PluginGroupId | 'all'
  /** 在 `hub` 模式下由顶栏 Switch 指定的当前插件集（`all` | `collection.id` | `__loose__`）。 */
  activeCollection?: string
  /** 在 `hub` 模式下当前打开全屏详情的插件键。 */
  selectedPluginId?: string
  /** 切换全屏详情插件时的回调。 */
  onSelectPlugin?: (pluginId: string) => void
  /** 卡片里的「打开它的设置」要换到 `config:<插件自己那一段>`。 */
  onOpenView?: (next: SettingsView) => void
  /** 扩展浮层传入的顶栏左侧 Switch / 控件。 */
  topbarLeft?: ReactNode
}

/**
 * 一组插件卡（普通组）：组名带数量、一句说明，卡按传入的顺序摆。
 * 没有卡就整组不渲染——不摆空标题。
 */
/**
 * 组里的卡：先按**插件集**切块——集名 + 一句说明当块抬头，块内才是卡片；没声明集的
 * 散件直接铺在后面，不塞进任何集（散件是多数，塞进集里就是藏）。整组没人声明集时，
 * 返回的就是原来那一串卡，屏上不多任何东西。
 */
function renderGroupCards(
  rows: readonly PluginHubRow[],
  renderCard: (row: PluginHubRow) => ReactElement,
  names?: PluginNameLookup
): ReactElement[] {
  if (!hasCollections(rows)) {
    return rows.map(renderCard)
  }

  return collectionBucketsOf(rows).flatMap(bucket => {
    if (bucket.id === null) {
      return bucket.rows.map(renderCard)
    }

    return [
      <div className="flex flex-col gap-1 pt-2" key={`collection:${bucket.id}`}>
        <div className="flex items-baseline gap-2">
          <span className="text-[length:var(--conversation-caption-font-size)] font-medium text-(--ui-text-secondary)">
            {localizedLabel(bucket.name, names, bucket.id ?? '')}
          </span>
          <span className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
            {bucket.rows.length}
          </span>
        </div>
        {bucket.description ? (
          <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
            {bucket.description}
          </p>
        ) : null}
      </div>,
      ...bucket.rows.map(renderCard)
    ]
  })
}

function PluginGroupSection({
  description,
  renderCard,
  rows,
  title
}: {
  description: string
  renderCard: (row: PluginHubRow) => ReactElement
  rows: readonly PluginHubRow[]
  title: string
}) {
  const { t } = useI18n()

  if (rows.length === 0) {
    return null
  }

  return (
    <SettingsGroup description={description} title={title}>
      {renderGroupCards(rows, renderCard, t.pluginNames)}
    </SettingsGroup>
  )
}

/**
 * 一组可折起的插件卡（模型供应商、系统组件那两组）：抬头右侧一颗展开/收起，
 * 折着的时候卡不画，只留一句「为什么折着」的说明——**不隐藏**，点开照样能拨。
 */
function CollapsiblePluginGroup({
  collapsedNote,
  description,
  onToggle,
  open,
  renderCard,
  rows,
  title
}: {
  collapsedNote: string
  description: string
  onToggle: () => void
  open: boolean
  renderCard: (row: PluginHubRow) => ReactElement
  rows: readonly PluginHubRow[]
  title: string
}) {
  const { t } = useI18n()

  if (rows.length === 0) {
    return null
  }

  return (
    <SettingsGroup
      action={
        <Button aria-expanded={open} onClick={onToggle} size="sm" type="button" variant="ghost">
          <Codicon name={open ? 'chevron-up' : 'chevron-down'} size="0.85rem" />
          {open ? t.settings.plugins.collapseGroup : t.settings.plugins.expandGroup}
        </Button>
      }
      description={description}
      title={title}
    >
      {open ? (
        renderGroupCards(rows, renderCard, t.pluginNames)
      ) : (
        <div className="py-[var(--dl-row-pad-y)]">
          <p className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
            {collapsedNote}
          </p>
        </div>
      )}
    </SettingsGroup>
  )
}

/** 市场那一格：官方插件索引（支持重装已卸载的官方插件）＋ 第三方 Git/本地路径安装。 */
function MarketPanel({
  busy,
  catalog,
  errorText,
  identifier,
  installingId,
  note,
  onCopyPrompt,
  onIdentifierChange,
  onInstall,
  onInstallOfficial
}: {
  busy: boolean
  catalog: OfficialPluginCatalogRow[]
  errorText: string
  identifier: string
  installingId: string
  note: string
  onCopyPrompt: () => void
  onIdentifierChange: (next: string) => void
  onInstall: () => void
  onInstallOfficial: (entry: OfficialPluginCatalogRow) => void
}) {
  const { t } = useI18n()
  const [catalogQuery, setCatalogQuery] = useState('')
  const [onlyUninstalled, setOnlyUninstalled] = useState(false)

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase()

    return catalog.filter(entry => {
      if (onlyUninstalled && entry.installed) {
        return false
      }

      if (!q) {
        return true
      }

      const label = localizedLabel(entry.display_name, t.pluginNames, entry.name).toLowerCase()

      return (
        label.includes(q) ||
        entry.name.toLowerCase().includes(q) ||
        entry.key.toLowerCase().includes(q) ||
        localizedDescription(entry.description, t.pluginDescriptions).toLowerCase().includes(q)
      )
    })
  }, [catalog, catalogQuery, onlyUninstalled, t.pluginDescriptions, t.pluginNames])

  const uninstalledCount = useMemo(() => catalog.filter(entry => !entry.installed).length, [catalog])

  return (
    <SettingsContent>
      {/* 12-07：屏名与那句说明搬到统一抬头，卡上只剩能操作的那一行。 */}
      <SettingsPageHeader description={t.settings.plugins.marketNote} title={t.settings.plugins.marketTitle} />
      <SettingsGroup>
        <div className="flex flex-col gap-2 py-3">
          <div className="flex items-center gap-1.5">
            <Input
              onChange={event => onIdentifierChange(event.target.value)}
              placeholder={t.settings.plugins.installPlaceholder}
              value={identifier}
            />
            <Button
              disabled={busy || identifier.trim() === ''}
              onClick={onInstall}
              size="sm"
              type="button"
              variant="secondary"
            >
              {t.settings.plugins.install}
            </Button>
          </div>
          <Button className="justify-start" onClick={onCopyPrompt} size="sm" type="button" variant="ghost">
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

      {catalog.length > 0 ? (
        <SettingsGroup
          action={
            <div className="flex items-center gap-1.5">
              <Button
                aria-pressed={!onlyUninstalled}
                onClick={() => setOnlyUninstalled(false)}
                size="sm"
                type="button"
                variant={!onlyUninstalled ? 'secondary' : 'ghost'}
              >
                {catalog.length}
              </Button>
              <Button
                aria-pressed={onlyUninstalled}
                onClick={() => setOnlyUninstalled(true)}
                size="sm"
                title={t.settings.plugins.install}
                type="button"
                variant={onlyUninstalled ? 'secondary' : 'ghost'}
              >
                <Codicon name="cloud-download" size="0.8rem" />
                {uninstalledCount}
              </Button>
            </div>
          }
          title={`${t.settings.plugins.installedSection} (${catalog.length})`}
        >
          <div className="py-2">
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
                size={14}
                stroke={1.75}
              />
              <Input
                aria-label={t.settings.plugins.searchPlaceholder}
                className="pl-7"
                onChange={event => setCatalogQuery(event.target.value)}
                placeholder={t.settings.plugins.searchPlaceholder}
                value={catalogQuery}
              />
            </div>
          </div>
          {filteredCatalog.length === 0 ? (
            <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
          ) : (
            filteredCatalog.map(entry => {
              const label = localizedLabel(entry.display_name, t.pluginNames, entry.name)
              const isInstalling = installingId === entry.key

              return (
                <ConfigCard
                  busy={isInstalling}
                  configureLabel={t.settings.plugins.install}
                  description={localizedDescription(entry.description, t.pluginDescriptions)}
                  glyph={entry.icon ? <Codicon name={entry.icon} size="0.9rem" /> : undefined}
                  hint={entry.developer ? `${entry.developer}${entry.version ? ` · v${entry.version}` : ''}` : entry.version ? `v${entry.version}` : undefined}
                  key={entry.key}
                  mode={entry.installed ? 'none' : isInstalling ? 'pending' : 'configure'}
                  monogram={label.slice(0, 2).toUpperCase()}
                  name={label}
                  onConfigure={() => onInstallOfficial(entry)}
                  toggleLabel={label}
                  trailingAction={
                    entry.installed ? (
                      <span
                        className="inline-flex size-7 items-center justify-center text-primary"
                        title={t.settings.plugins.installedSection}
                      >
                        <Codicon name="check" size="0.9rem" />
                      </span>
                    ) : undefined
                  }
                />
              )
            })
          )}
        </SettingsGroup>
      ) : null}
    </SettingsContent>
  )
}

export function PluginsSettings({
  activeCollection = 'all',
  activeGroup = 'all',
  mode = 'installed',
  onOpenView,
  onSelectPlugin,
  presentation = 'settings',
  selectedPluginId,
  topbarLeft
}: PluginsSettingsProps) {
  const [internalSelectedPluginId, setInternalSelectedPluginId] = useState('')
  const activePluginId = selectedPluginId ?? internalSelectedPluginId

  const selectPlugin = useCallback(
    (id: string) => {
      if (onSelectPlugin) {
        onSelectPlugin(id)
      } else {
        setInternalSelectedPluginId(id)
      }
    },
    [onSelectPlugin]
  )

  const { locale, t } = useI18n()
  const queryClient = useQueryClient()
  const registry = useSlotRegistry()
  /** 全局开关与授权表（根部那一个 Provider；这里只读它的 `enabled` 与 `setEnabled`）。 */
  const grant = usePluginGrantContext()
  const [rows, setRows] = useState<PluginHubRow[] | null>(null)
  const [officialCatalog, setOfficialCatalog] = useState<OfficialPluginCatalogRow[]>([])
  const [capabilities, setCapabilities] = useState<Record<string, PluginCapabilityRow>>({})
  const [error, setError] = useState('')
  /** 正在拨的那一行（防连点；拨完清空）。 */
  const [busy, setBusy] = useState('')
  /** 正在执行独立更新的插件（防连点；更新完清空）。 */
  const [updatingPlugin, setUpdatingPlugin] = useState('')
  /** 正在从官方索引重装的插件键。 */
  const [installingOfficial, setInstallingOfficial] = useState('')
  /** 点开着的那一张卡（展开才显示它的能力清单与设置入口）。 */
  const [expanded, setExpanded] = useState('')
  /** 模型供应商那一组默认折叠（35 张卡摊开会把上面两组挤到看不见）。 */
  const [providersOpen, setProvidersOpen] = useState(false)
  /** 客席软件那一组默认折叠（一家外部软件一张声明书，五十张摊开同样挤）。 */
  const [guestsOpen, setGuestsOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [installOpen, setInstallOpen] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [note, setNote] = useState('')
  /** 搜索词：名字、技术标识、简介三个字段都搜，输入即生效。 */
  const [query, setQuery] = useState('')
  /** 排序：默认按名字的本地化次序；「按状态」把已启用的排前面。会话内保持，不落配置。 */
  const [sort, setSort] = useState<PluginSort>('name')
  /** 系统组件那一组默认折叠（它们界面上没有自己的入口，摊开会把要找的插件挤下去）。 */
  const [systemOpen, setSystemOpen] = useState(false)
  /** 出错那**一张卡**上的话（`key ?? name` → 一句人话，带名字与原因）。 */
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  /** 页首那条全局错误也能关掉（只剩读清单/装插件这类没有具体行的事走它）。 */
  const [errorDismissed, setErrorDismissed] = useState(false)

  const load = useCallback(() => {
    // 两路并行：一览决定行，能力只用于展开后那几格；缺一路也照样画出另一路。
    return Promise.all([getPlobiPluginHub().catch(() => null), getPlobiPluginCapabilities().catch(() => null)]).then(
      ([hub, caps]) => {
        setRows(hub?.plugins ?? [])
        setOfficialCatalog(hub?.official_catalog ?? [])
        setCapabilities(Object.fromEntries((caps?.plugins ?? []).map(row => [row.key, row])))

        if (!hub) {
          setError('load-failed')
        }
      }
    )
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * 失败落到**出错那一张卡**上：文案带插件名（给人看的那个）与失败原因，并说明可以再试。
   * 页首那条只留给「读清单失败」「装插件失败」这类没有具体行的事。
   */
  const failRow = useCallback(
    (row: PluginHubRow, cause: unknown) => {
      const id = row.key ?? row.name
      const reason = cause instanceof Error && cause.message ? cause.message : t.settings.plugins.saveFailed

      setRowErrors(current => ({
        ...current,
        [id]: t.settings.plugins.rowSaveFailed(displayNameOf(row, t.pluginNames), reason)
      }))
    },
    [t]
  )

  const clearRowError = useCallback((id: string) => {
    setRowErrors(current => {
      if (!(id in current)) {
        return current
      }

      const next = { ...current }
      delete next[id]

      return next
    })
  }, [])

  /**
   * 把装进来的那个插件从磁盘上删掉（`DELETE /api/dashboard/agent-plugins/<name>`）。
   *
   * 界面上这条一直是缺的：`can_remove` 后端算了、hub 也给了，前端一次都没调过 ⇒
   * 「装上来的插件卸不掉」。这里不做乐观删行——真删成功之后 `load()` 拉回来的清单里
   * 它自己就没了，比先抹屏再回滚干净。
   */
  const removePlugin = useCallback(
    (row: PluginHubRow) => {
      const name = row.key ?? row.name
      setBusy(name)
      setError('')
      clearRowError(name)

      // 磁盘上少了一棵树 ⇒ slots 那册（底栏项／设置段／页签）必须显式作废，和启停同一条理由。
      const resync = () => {
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      }

      removePlobiPlugin(name)
        .then(() => {
          setBusy('')
          resync()
        })
        .catch((cause: unknown) => {
          setBusy('')
          failRow(row, cause)
          resync()
        })
    },
    [clearRowError, failRow, load, queryClient]
  )

  /** 开关拨动 ⇒ 插件本体启停（这一下就是「用户点了一下」）。 */
  const toggleEnabled = useCallback(
    (row: PluginHubRow, next: boolean) => {
      const name = row.key ?? row.name
      setBusy(name)
      setError('')
      clearRowError(name)
      // 先改屏上（不等网络回来），失败再拉回真值。
      setRows(current =>
        (current ?? []).map(item =>
          (item.key ?? item.name) === name ? { ...item, runtime_status: next ? 'enabled' : 'disabled' } : item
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
        .catch((cause: unknown) => {
          setBusy('')
          // 挂到**这一张卡**上：说清是哪个插件、为什么、还能不能重试。
          failRow(row, cause)
          resync()
        })
    },
    [clearRowError, failRow, load, queryClient]
  )

  /** 能力开关（展开后那一层，节奏与之前一致）。 */
  const toggleCapability = useCallback(
    (plugin: string, capability: string, granted: boolean) => {
      setCapabilities(current => {
        const row = current[plugin]

        return row ? { ...current, [plugin]: { ...row, granted: { ...row.granted, [capability]: granted } } } : current
      })

      grantPlobiPluginCapability(plugin, capability, granted).catch((cause: unknown) => {
        const row = (rows ?? []).find(item => (item.key ?? item.name) === plugin)

        if (row) {
          failRow(row, cause)
        } else {
          setError('save-failed')
        }

        void load()
      })
    },
    [failRow, load, rows]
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
        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void load()
      })
      .catch(() => {
        setBusy('')
        setError('install-failed')
      })
  }, [identifier, load, queryClient, t])

  const installOfficial = useCallback(
    (entry: OfficialPluginCatalogRow) => {
      setInstallingOfficial(entry.key)
      setError('')
      installPlobiPlugin(`official:${entry.key}`)
        .then(() => {
          setInstallingOfficial('')
          setNote(t.settings.plugins.installDone)
          void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
          void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
          void load()
        })
        .catch(err => {
          setInstallingOfficial('')
          const msg = err instanceof Error ? err.message : String(err ?? '')
          setError(msg || 'install-failed')
        })
    },
    [load, queryClient, t]
  )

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

  /** 先筛、再分组、组内排序（默认按名字的本地化次序）。 */
  const grouped = useMemo(
    () => arrangePlugins(rows ?? [], query, sort, locale, t.pluginNames),
    [locale, query, rows, sort, t.pluginNames]
  )

  /** 搜索后还剩几张卡（空态与「命中几项」都看这一个数）。 */
  const shownCount = useMemo(() => PLUGIN_GROUPS.reduce((sum, id) => sum + grouped[id].length, 0), [grouped])

  /**
   * 卡片第一格的图标：清单给了 `icon` 走清单（`Codicon`），没给才按功能域分一枚——
   * 顺序取屏上的顺序（内置→集成→供应商→实验性→系统组件）。
   */
  const glyphs = useMemo(
    () =>
      assignPluginIcons(
        PLUGIN_GROUPS.flatMap(id => grouped[id]),
        t.pluginNames
      ),
    [grouped, t.pluginNames]
  )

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

  /** 统一单插件更新：Magpie 走独立适配器更新 IPC，其余插件走单插件校验/同步接口。 */
  const updatePlugin = useCallback(
    async (row: PluginHubRow) => {
      const name = row.key ?? row.name
      const displayName = displayNameOf(row, t.pluginNames)
      setUpdatingPlugin(name)
      clearRowError(name)

      try {
        if (row.name === 'magpie' && typeof window !== 'undefined' && window.plobiDesktop?.checkMagpieUpdate) {
          const check = await window.plobiDesktop.checkMagpieUpdate()

          if (check.ok && check.updateAvailable && window.plobiDesktop.applyMagpieUpdate) {
            const applied = await window.plobiDesktop.applyMagpieUpdate()

            if (!applied.ok && applied.reason) {
              setRowErrors(current => ({ ...current, [name]: applied.reason! }))
            }
          } else if (!check.ok && check.reason) {
            setRowErrors(current => ({ ...current, [name]: check.reason! }))
          }
        } else {
          const res = await updatePlobiPlugin(name)
          notify({
            kind: res.updated ? 'success' : 'info',
            title: displayName,
            message: res.message || `${displayName} (v${res.version})`
          })
        }

        void queryClient.invalidateQueries({ queryKey: ['plobi-slots'] })
        void queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        void queryClient.invalidateQueries({ queryKey: ['mcp-servers-runtime'] })
        await load()
      } catch (cause) {
        failRow(row, cause)
      } finally {
        setUpdatingPlugin('')
      }
    },
    [clearRowError, failRow, load, queryClient, t.pluginNames]
  )

  if (rows === null) {
    return (
      <SettingsContent>
        <LoadingState label={t.settings.plugins.loading} />
      </SettingsContent>
    )
  }

  if (mode === 'manage') {
    const pluginSections = settingsSectionsFor(registry)
      .filter(section => Boolean(section.providedBy))
      .map(section => ({ id: section.id, label: section.label, providedBy: section.providedBy }))

    return (
      <PluginsManageView
        bridgeEnabled={grant.enabled}
        busy={busy === 'install'}
        errorText={errorText}
        identifier={identifier}
        note={note}
        onBridgeToggle={next => {
          setError('')
          void grant.setEnabled(next).catch(() => setError('save-failed'))
        }}
        onCopyPrompt={copyPrompt}
        onIdentifierChange={setIdentifier}
        onInstall={install}
        onOpenSection={sectionId => onOpenView?.(`config:${sectionId}` as SettingsView)}
        onRefresh={refresh}
        pluginSections={pluginSections}
        topbarLeft={topbarLeft}
      />
    )
  }

  if (mode === 'market') {
    if (presentation === 'hub') {
      return (
        <PluginsMarketView
          busy={busy === 'install'}
          catalog={officialCatalog}
          errorText={errorText}
          identifier={identifier}
          installingId={installingOfficial}
          note={note}
          onCopyPrompt={copyPrompt}
          onIdentifierChange={setIdentifier}
          onInstall={install}
          onInstallOfficial={installOfficial}
          onOpenInstalled={entry => {
            onOpenView?.('plugins')
            selectPlugin(entry.key || entry.name)
          }}
          onRefresh={refresh}
          topbarLeft={topbarLeft}
        />
      )
    }

    return (
      <MarketPanel
        busy={busy === 'install'}
        catalog={officialCatalog}
        errorText={errorText}
        identifier={identifier}
        installingId={installingOfficial}
        note={note}
        onCopyPrompt={copyPrompt}
        onIdentifierChange={setIdentifier}
        onInstall={install}
        onInstallOfficial={installOfficial}
      />
    )
  }

  if (presentation === 'hub') {
    const selectedRow = activePluginId
      ? (rows ?? []).find(item => (item.key ?? item.name) === activePluginId)
      : undefined

    if (selectedRow) {
      const name = selectedRow.key ?? selectedRow.name

      return (
        <PluginDetailView
          busy={busy === name}
          capabilities={capabilities[name]}
          glyph={glyphs.get(name)}
          onBack={() => selectPlugin('')}
          onClearGlobalError={() => setError('')}
          onClearRowError={() => clearRowError(name)}
          onFail={cause => failRow(selectedRow, cause)}
          onOpenView={onOpenView}
          onRefresh={refresh}
          onRemove={
            selectedRow.can_remove
              ? () => {
                  removePlugin(selectedRow)
                  selectPlugin('')
                }
              : undefined
          }
          onRowError={message => setRowErrors(current => ({ ...current, [name]: message }))}
          onToggle={next => toggleEnabled(selectedRow, next)}
          onToggleCapability={(capability, granted) => toggleCapability(name, capability, granted)}
          onUpdate={() => void updatePlugin(selectedRow)}
          own={ownSections.get(pluginIdOf(name))}
          row={selectedRow}
          rowError={rowErrors[name]}
          updating={updatingPlugin === name}
        />
      )
    }

    return (
      <PluginsHubListView
        activeCollection={activeCollection}
        activeGroup={activeGroup}
        addOpen={addOpen}
        busy={busy}
        errorText={errorText && !errorDismissed ? errorText : ''}
        glyphs={glyphs}
        grouped={grouped}
        identifier={identifier}
        note={note}
        onClearError={() => {
          setError('')
          setErrorDismissed(true)
        }}
        onCopyPrompt={copyPrompt}
        onIdentifierChange={setIdentifier}
        onInstall={install}
        onQueryChange={setQuery}
        onRefresh={refresh}
        onSelectPlugin={selectPlugin}
        onSetSaveFailed={() => setError('save-failed')}
        onToggleAddOpen={() => setAddOpen(open => !open)}
        onTogglePlugin={toggleEnabled}
        onUpdatePlugin={row => void updatePlugin(row)}
        query={query}
        shownCount={shownCount}
        topbarLeft={topbarLeft}
        totalCount={(rows ?? []).length}
        updatingPlugin={updatingPlugin}
      />
    )
  }

  /** 一张插件卡：状态都在这边取好，判定与文案交给 `PluginCard`。 */
  const cardFor = (row: PluginHubRow): ReactElement => {
    const name = row.key ?? row.name

    return (
      <PluginCard
        busy={busy === name}
        capabilities={capabilities[name]}
        expanded={expanded === name}
        glyphs={glyphs}
        key={name}
        onActivate={() => setExpanded(current => (current === name ? '' : name))}
        onClearGlobalError={() => setError('')}
        onClearRowError={() => clearRowError(name)}
        onFail={cause => failRow(row, cause)}
        onOpenView={onOpenView}
        // 只有装进来的那批删得动（`can_remove`）；官方预置与项目里带的不传 ⇒ 卡片上不画卸载。
        onRemove={row.can_remove ? () => removePlugin(row) : undefined}
        onRowError={message => setRowErrors(current => ({ ...current, [name]: message }))}
        onToggle={next => toggleEnabled(row, next)}
        onToggleCapability={(capability, granted) => toggleCapability(name, capability, granted)}
        onUpdate={() => void updatePlugin(row)}
        own={ownSections.get(pluginIdOf(name))}
        row={row}
        rowError={rowErrors[name]}
        updateTitle={t.shell.statusbar.update}
        updating={updatingPlugin === name}
      />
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
      {note ? <p className="text-[length:var(--conversation-caption-font-size)]">{note}</p> : null}
    </div>
  ) : null

  const total = (rows ?? []).length

  const groupTitle = (label: string, count: number) => `${label}${t.settings.plugins.groupCount(count)}`

  return (
    <SettingsContent>
      {/* 12-07：屏名、那句说明与右侧那排按钮（安装／导入／刷新）同住一条抬头，
          卡里只留清单本体；原来「组名 + 说明」写在卡上方，和别的屏长得不一样。 */}
      <SettingsPageHeader
        action={actions}
        description={t.settings.plugins.description}
        title={t.settings.plugins.title}
      />
      <SettingsGroup>
        {total === 0 ? (
          <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
        ) : null}
        {addPanel}
        {/* 页首这条只留给「没有具体某一行」的失败（读清单、装插件…）；能关掉，
            免得它一直挂在那儿挡着下面。有具体行的失败已经写到那张卡上了。 */}
        {errorText && !errorDismissed ? (
          <div className="flex items-center gap-2 py-2">
            <p className="min-w-0 flex-1 text-[length:var(--conversation-caption-font-size)] text-destructive">
              {errorText}
            </p>
            <Button
              aria-label={t.settings.plugins.dismissNotice}
              onClick={() => setErrorDismissed(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Codicon name="close" size="0.85rem" />
            </Button>
          </div>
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

      {/* **找已有插件**那一行：搜索框＋排序。故意和「装新插件」里那两格地址/路径框分开——
          这里没有边框胶囊、没有粘贴提示，还带一颗放大镜，免得被当成填地址的地方。 */}
      <div className="flex flex-wrap items-center gap-2 py-1" data-testid="plugin-filter-bar">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-(--ui-text-tertiary)"
            size={14}
            stroke={1.75}
          />
          <Input
            aria-label={t.settings.plugins.searchPlaceholder}
            className="pl-7"
            onChange={event => setQuery(event.target.value)}
            placeholder={t.settings.plugins.searchPlaceholder}
            value={query}
          />
        </div>
        <div aria-label={t.settings.plugins.sortLabel} className="flex items-center gap-1" role="group">
          <Button
            aria-pressed={sort === 'name'}
            onClick={() => setSort('name')}
            size="sm"
            type="button"
            variant={sort === 'name' ? 'secondary' : 'ghost'}
          >
            {t.settings.plugins.sortByName}
          </Button>
          <Button
            aria-pressed={sort === 'status'}
            onClick={() => setSort('status')}
            size="sm"
            type="button"
            variant={sort === 'status' ? 'secondary' : 'ghost'}
          >
            {t.settings.plugins.sortByStatus}
          </Button>
        </div>
      </div>

      {/* 搜了但没有一张卡命中：说清楚是"搜不到"，并给一颗能一键回到全部的按钮。 */}
      {total > 0 && shownCount === 0 ? (
        <div className="py-3">
          <EmptyState description={t.settings.plugins.searchEmpty} title={t.settings.plugins.searchEmptyTitle} />
          <div className="flex justify-center pt-2">
            <Button onClick={() => setQuery('')} size="sm" type="button" variant="outline">
              <Codicon name="close" size="0.85rem" />
              {t.settings.plugins.searchClear}
            </Button>
          </div>
        </div>
      ) : null}

      <PluginGroupSection
        description={
          locale.startsWith('zh')
            ? '工作台、知识库、日程、文档与效率工具插件。'
            : 'Workspace, knowledge base, agenda, and productivity plugins.'
        }
        renderCard={cardFor}
        rows={grouped.workspace}
        title={groupTitle(locale.startsWith('zh') ? '工作台与效率' : 'Workspace & Productivity', grouped.workspace.length)}
      />

      <PluginGroupSection
        description={
          locale.startsWith('zh')
            ? '邮件、微信、即时通讯与消息渠道接入插件。'
            : 'Email, messaging, and communication channel plugins.'
        }
        renderCard={cardFor}
        rows={grouped.comms}
        title={groupTitle(locale.startsWith('zh') ? '沟通与渠道' : 'Communication', grouped.comms.length)}
      />

      <PluginGroupSection
        description={
          locale.startsWith('zh')
            ? '外部数据源、搜索服务、API 集成与能力市场。'
            : 'External data sources, APIs, and capability marketplaces.'
        }
        renderCard={cardFor}
        rows={grouped.sources}
        title={groupTitle(locale.startsWith('zh') ? '数据源与市场' : 'Sources & Markets', grouped.sources.length)}
      />

      <PluginGroupSection
        description={
          locale.startsWith('zh')
            ? '音频、图像、视频与创作工具相关插件。'
            : 'Audio, image, video, and creative media plugins.'
        }
        renderCard={cardFor}
        rows={grouped.media}
        title={groupTitle(locale.startsWith('zh') ? '媒体与创作' : 'Media & Creative', grouped.media.length)}
      />

      <CollapsiblePluginGroup
        collapsedNote={t.settings.plugins.providersCollapsed}
        description={t.settings.plugins.providersSectionNote}
        onToggle={() => setProvidersOpen(open => !open)}
        open={providersOpen}
        renderCard={cardFor}
        rows={grouped.providers}
        title={groupTitle(t.settings.plugins.providersSection, grouped.providers.length)}
      />

      <CollapsiblePluginGroup
        collapsedNote={t.settings.plugins.guestsCollapsed}
        description={t.settings.plugins.guestsSectionNote}
        onToggle={() => setGuestsOpen(open => !open)}
        open={guestsOpen}
        renderCard={cardFor}
        rows={grouped.guests}
        title={groupTitle(t.settings.plugins.guestsSection, grouped.guests.length)}
      />

      <PluginGroupSection
        description={t.settings.plugins.experimentalSectionNote}
        renderCard={cardFor}
        rows={grouped.experimental}
        title={groupTitle(t.settings.plugins.experimentalSection, grouped.experimental.length)}
      />

      {/* **系统组件**：运行时自己的那几截（网关、内核、示例插件、委派守卫、安全提示、
          临时文件清理）——只收进折叠组，**不隐藏**，点开照样能拨开关。 */}
      <CollapsiblePluginGroup
        collapsedNote={t.settings.plugins.systemCollapsed}
        description={t.settings.plugins.systemSectionNote}
        onToggle={() => setSystemOpen(open => !open)}
        open={systemOpen}
        renderCard={cardFor}
        rows={grouped.system}
        title={groupTitle(t.settings.plugins.systemSection, grouped.system.length)}
      />
    </SettingsContent>
  )
}
