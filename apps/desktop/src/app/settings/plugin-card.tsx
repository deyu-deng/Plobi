/**
 * 设置 → **插件** 那一屏里的**一张插件卡**：壳归 `ConfigCard`，开关拨插件本体，
 * 点开那层放「这一张卡的能力清单 + 按插件批准 + 它贡献的工作区页签 + 最近被拒 + 它自己的设置入口」。
 *
 * 拆出来只为一件事：把「一行 hub 数据 → 一张卡」的判定与文案集中在一处，
 * 屏那边只管分组、搜索、排序与总闸。判据、文案、DOM 与拆之前逐字一致。
 */

import { useState } from 'react'

import { usePluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { grantFingerprintState, grantKeyOf, isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { type IconComponent, Loader2, RefreshCw } from '@/lib/icons'
import type { PluginCapabilityRow, PluginHubRow } from '@/plobi'

import { ConfigCard } from './config-card'
import { PluginBrandAvatar } from './plugin-brand-icon'
import {
  capabilitiesOf,
  capabilityAccessOf,
  declaredCapabilitiesOf,
  descriptionOf,
  displayNameOf,
  monogramOf,
  pluginStatusOf
} from './plugins-list-model'
import { ListRow } from './primitives'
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

export interface PluginCardProps {
  row: PluginHubRow
  /** 点开着的那一张卡（同一时刻只有一张）。 */
  expanded: boolean
  /** 能力接口给出的这一行（`undefined` 表示两路数据里缺了这一路）。 */
  capabilities: PluginCapabilityRow | undefined
  /** 清单没给 `icon` 时按功能域分到的那枚图标。 */
  glyphs: Map<string, IconComponent>
  /** 正在拨这一行（防连点）。 */
  busy: boolean
  /** 这一张卡自己的失败原因（没写就是 `undefined`）。 */
  rowError: string | undefined
  /** 插件自己那段设置（`slots:` 里 `position: settings` 的那一节）。 */
  own: { id: string; label: string } | undefined
  /**
   * 卸掉这个插件（**只在 `can_remove` 的行上传下来**；官方预置与项目里带的不传 ⇒ 不画这一行）。
   *
   * 两段式：第一下只是把按钮换成「确认卸载」，第二下才真删——删的是磁盘上
   * `~/.plobi/plugins/` 那一棵树，没有回收站。
   */
  onRemove?: () => void
  /** 卡片右侧纯矢量图标更新按钮（悬浮显字，替代独立适配器更新栏）。 */
  onUpdate?: () => void
  updating?: boolean
  updateTitle?: string
  onOpenView?: (next: SettingsView) => void
  onActivate: () => void
  onToggle: (next: boolean) => void
  onToggleCapability: (capability: string, granted: boolean) => void
  /** 这一张卡上的失败（落到卡上，不在页首）。 */
  onFail: (cause: unknown) => void
  /** 直接把一句人话写成这一张卡的失败原因。 */
  onRowError: (message: string) => void
  onClearRowError: () => void
  onClearGlobalError: () => void
}

export function PluginCard({
  row,
  expanded,
  capabilities,
  glyphs,
  busy,
  rowError,
  own,
  onRemove,
  onUpdate,
  updating,
  updateTitle,
  onOpenView,
  onActivate,
  onToggle,
  onToggleCapability,
  onFail,
  onRowError,
  onClearRowError,
  onClearGlobalError
}: PluginCardProps) {
  const { locale, t } = useI18n()
  // 卸载要按第二下（第一下只是把按钮换成「确认卸载」）。
  const [arming, setArming] = useState(false)
  const grant = usePluginGrantContext()

  const name = row.key ?? row.name
  const open = expanded
  const caps = capabilities
  const on = row.runtime_status === 'enabled'
  /**
   * 状态位：**四种状态都写一句人话**，并按种类给不同的底色/描边——不靠文字单打独斗，
   * 也不塞进 hover title（那样等于只有鼠标悬停才看得见）。
   */
  const status = pluginStatusOf(row)

  const statusText =
    status === 'enabled'
      ? t.settings.plugins.statusEnabled
      : status === 'disabled'
        ? t.settings.plugins.statusDisabled
        : status === 'failed'
          ? t.settings.plugins.statusFailed
          : t.settings.plugins.statusNeverEnabled

  const statusChip =
    status === 'enabled'
      ? 'bg-emerald-500/15 text-emerald-700'
      : status === 'failed'
        ? 'bg-destructive/15 text-destructive'
        : status === 'disabled'
          ? 'bg-(--ui-bg-tertiary) text-(--ui-text-secondary)'
          : 'border border-dashed border-(--ui-stroke-secondary) text-(--ui-text-tertiary)'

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

  const grantState =
    approveKey === '' ? 'missing' : grantFingerprintState(grant.approved.get(approveKey), row.fingerprint)

  const approved = grantState === 'match'
  const needsReapproval = grantState === 'mismatch' || grantState === 'legacy'
  // 实验性由**来源**判（`isExperimentalPluginRow`），manifest 自报只能加严。
  const experimental = isExperimentalPluginRow(row)

  const displayName = displayNameOf(row, t.pluginNames, locale)

  return (
    <ConfigCard
      avatar={
        <PluginBrandAvatar
          fallbackIcon={glyphs.get(name)}
          icon={row.icon}
          id={name}
          kind={row.kind}
          name={displayName}
          testId={`plugin-card-${name}-icon`}
        />
      }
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
                      onClearGlobalError()
                      onClearRowError()
                      grant
                        .setApproved(name, next)
                        .then(saved => {
                          // 宿主没给这个插件的内容指纹 ⇒ 什么都没写。得说出来，
                          // 否则用户看到开关弹回去、却不知道是为什么。
                          if (!saved && next) {
                            onRowError(
                              t.settings.plugins.rowSaveFailed(
                                displayNameOf(row, t.pluginNames),
                                t.settings.plugins.approveUnavailable
                              )
                            )
                          }
                        })
                        .catch((cause: unknown) => onFail(cause))
                    }}
                  />
                }
                description={experimental ? t.settings.plugins.approveExperimental : t.settings.plugins.approveHint}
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
              <ListRow icon={<Codicon name="circle-slash" size="0.9rem" />} title={t.settings.plugins.approveGateOff} />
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
                        onCheckedChange={next => onToggleCapability(capabilityName, next)}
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
                    title={tab.label?.trim() || displayNameOf(row, t.pluginNames) || t.settings.plugins.untitledTab}
                  />
                ))}
              </div>
            ) : null}
            {/* 最近被拒（桥的内存 ring buffer；无记录时这一块根本不画）。 */}
            <PluginDenials plugin={name} />
            {own ? (
              <div className="py-2">
                <Button onClick={() => onOpenView?.(`config:${own.id}`)} size="sm" type="button" variant="ghost">
                  <Codicon name="settings-gear" size="0.85rem" />
                  {t.settings.plugins.openSettings}
                </Button>
              </div>
            ) : null}
            {/*
              卸载：只给装进来的行（`can_remove`）。两段式，第一下把按钮换成「确认卸载」
              ——删的是磁盘上那一棵树，没有回收站；随包预置的那些压根拿不到这枚按钮。
            */}
            {onRemove ? (
              <div className="py-2">
                {arming ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setArming(false)
                        onRemove()
                      }}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      <Codicon name="trash" size="0.85rem" />
                      {t.settings.plugins.removeConfirm}
                    </Button>
                    <Button disabled={busy} onClick={() => setArming(false)} size="sm" type="button" variant="ghost">
                      {t.settings.plugins.removeCancel}
                    </Button>
                  </div>
                ) : (
                  <Button disabled={busy} onClick={() => setArming(true)} size="sm" type="button" variant="ghost">
                    <Codicon name="trash" size="0.85rem" />
                    {t.settings.plugins.remove}
                  </Button>
                )}
                <p className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                  {t.settings.plugins.removeNote}
                </p>
              </div>
            ) : null}
          </div>
        ) : undefined
      }
      busy={busy}
      checked={on}
      configureLabel={t.settings.plugins.toggleHint}
      description={
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0">
              {descriptionOf(row, t.pluginDescriptions, locale) || (row.source ? t.settings.plugins.sourceLabels[row.source] : '')}
            </span>
            {experimental ? <Badge variant="default">{t.settings.plugins.experimentalBadge}</Badge> : null}
            {row.auth_required ? <Badge variant="muted">{t.settings.plugins.authNeeded}</Badge> : null}
          </span>
          {/* 状态位＋技术标识：状态是四种里的一种（各有底色/描边），技术标识留着给人对日志用
              ——它不再是标题，标题是清单的 `display_name`。 */}
          <span className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[length:var(--conversation-caption-font-size)] ${statusChip}`}
              data-status={status}
              data-testid={`plugin-status-${name}`}
            >
              {statusText}
            </span>
            <span className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
              {t.settings.plugins.technicalId(row.name)}
            </span>
          </span>
          {/* 这一张卡自己的失败原因：写在卡上，不在页首，也不只在 hover title 里。 */}
          {rowError ? (
            <span className="text-destructive" data-testid={`plugin-error-${name}`}>
              {rowError}
            </span>
          ) : null}
        </span>
      }
      error={Boolean(rowError)}
      errorTitle={rowError}
      expanded={open}
      hint={[row.developer || '', row.version ? `v${row.version}` : '', t.settings.plugins.technicalId(row.name)]
        .filter(part => part.length > 0)
        .join(' · ')}
      mode="toggle"
      monogram={monogramOf(row.name)}
      name={displayNameOf(row, t.pluginNames, locale)}
      onActivate={onActivate}
      onToggle={onToggle}
      testId={`plugin-card-${name}`}
      toggleLabel={`${displayNameOf(row, t.pluginNames, locale)} · ${t.settings.plugins.toggleHint}`}
      trailingAction={
        onUpdate ? (
          <button
            aria-label={updateTitle}
            className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary) disabled:opacity-40"
            data-testid={`plugin-update-${name}`}
            disabled={updating}
            onClick={event => {
              event.stopPropagation()
              onUpdate()
            }}
            title={updateTitle}
            type="button"
          >
            {updating ? (
              <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
            ) : (
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            )}
          </button>
        ) : undefined
      }
    />
  )
}
