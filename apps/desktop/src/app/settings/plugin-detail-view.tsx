import { useState } from 'react'

import { usePluginBridgeDenials } from '@/app/shell/plugin-bridge-log'
import { grantFingerprintState, grantKeyOf, isExperimentalPluginRow } from '@/app/shell/plugin-grant'
import { usePluginGrantContext } from '@/app/shell/plugin-grant-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import {
  ChevronLeft,
  ChevronRight,
  Cpu,
  type IconComponent,
  Layers3,
  LayoutGrid,
  Loader2,
  Plug,
  Puzzle,
  RefreshCw,
  Server,
  Settings,
  ShieldLock,
  Sparkles,
  Terminal,
  Trash2,
  Wrench
} from '@/lib/icons'
import type { PluginCapabilityRow, PluginHubRow } from '@/plobi'

import {
  capabilitiesOf,
  capabilityAccessOf,
  declaredCapabilitiesOf,
  displayNameOf,
  localizedLabel,
  pluginGroupOf
} from './plugins-list-model'
import type { SettingsView } from './types'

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

const ACCENT_TINTS = [
  'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
  'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20',
  'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20',
  'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20',
  'bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20'
] as const

const SHOWCASE_GRADIENTS = [
  'from-emerald-500/15 via-teal-500/8 to-sky-500/12',
  'from-sky-500/15 via-blue-500/8 to-indigo-500/12',
  'from-violet-500/15 via-purple-500/8 to-fuchsia-500/12',
  'from-amber-500/15 via-orange-500/8 to-rose-500/12',
  'from-teal-500/15 via-emerald-500/8 to-cyan-500/12'
] as const

function hashString(input: string): number {
  let hash = 0

  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0
  }

  return Math.abs(hash)
}

export function pluginTintClass(key: string): string {
  return ACCENT_TINTS[hashString(key) % ACCENT_TINTS.length]
}

function showcaseGradientClass(key: string): string {
  return SHOWCASE_GRADIENTS[hashString(key) % SHOWCASE_GRADIENTS.length]
}

export interface PluginDetailViewProps {
  row: PluginHubRow
  capabilities: PluginCapabilityRow | undefined
  glyph: IconComponent | undefined
  busy: boolean
  rowError: string | undefined
  own: { id: string; label: string } | undefined
  onBack: () => void
  onRefresh: () => void
  onToggle: (next: boolean) => void
  onToggleCapability: (capability: string, granted: boolean) => void
  onOpenView?: (next: SettingsView) => void
  onUpdate?: () => void
  updating?: boolean
  onRemove?: () => void
  onFail: (cause: unknown) => void
  onRowError: (message: string) => void
  onClearRowError: () => void
  onClearGlobalError: () => void
}

function SectionHeading({ count, title }: { count?: number; title: string }) {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <h3 className="text-[14px] font-semibold tracking-tight text-(--ui-text-primary)">{title}</h3>
      {typeof count === 'number' ? (
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-(--ui-bg-tertiary) px-1.5 text-[11px] font-medium text-(--ui-text-secondary)">
          {count}
        </span>
      ) : null}
    </div>
  )
}

export function PluginDetailView({
  row,
  capabilities,
  glyph: GlyphIcon,
  busy,
  rowError,
  own,
  onBack,
  onRefresh,
  onToggle,
  onToggleCapability,
  onOpenView,
  onUpdate,
  updating,
  onRemove,
  onFail,
  onRowError,
  onClearRowError,
  onClearGlobalError
}: PluginDetailViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const grant = usePluginGrantContext()
  const [arming, setArming] = useState(false)

  const name = row.key ?? row.name
  const displayName = displayNameOf(row, t.pluginNames)
  const on = row.runtime_status === 'enabled'
  const experimental = isExperimentalPluginRow(row)
  const denials = usePluginBridgeDenials(name)

  const groupId = pluginGroupOf(row)
  const groupLabel =
    groupId === 'builtin'
      ? t.settings.plugins.installedSection
      : groupId === 'integrations'
        ? t.settings.plugins.integrationsSection
        : groupId === 'providers'
          ? t.settings.plugins.providersSection
          : groupId === 'guests'
            ? t.settings.plugins.guestsSection
            : groupId === 'experimental'
              ? t.settings.plugins.experimentalSection
              : t.settings.plugins.systemSection

  const collectionLabel = row.collection
    ? localizedLabel(row.collection.name, t.pluginNames, row.collection.id)
    : ''

  const developerLabel = row.developer?.trim()
    ? row.developer.startsWith('@')
      ? row.developer
      : `@${row.developer}`
    : row.official
      ? '@Plobi'
      : '—'

  const sourceLabel = row.source ? (t.settings.plugins.sourceLabels[row.source] ?? row.source) : '—'

  const skills = row.skills ?? []
  const toolsets = row.toolsets ?? []
  const providesTools = row.provides_tools ?? []
  const mcpServers = row.mcp_servers ?? []
  const guestLegs = row.guest_legs ?? []
  const workspaceTabs = row.workspace_tabs ?? []

  const declaredNames = declaredCapabilitiesOf(row)
  const capabilitiesList = capabilities ? capabilitiesOf(capabilities) : []
  const shownCapNames = declaredNames.length > 0 ? declaredNames : capabilitiesList.map(item => item.name)
  const capRows = new Map(capabilitiesList.map(item => [item.name, item]))

  const approveKey = grantKeyOf(name)
  const grantState =
    approveKey === '' ? 'missing' : grantFingerprintState(grant.approved.get(approveKey), row.fingerprint)
  const approved = grantState === 'match'
  const needsReapproval = grantState === 'mismatch' || grantState === 'legacy'

  // Build concise highlight items for the tinted showcase card (derived purely from real metadata).
  const highlights: Array<{ badge: string; label: string }> = []

  if (skills.length > 0) {
    highlights.push({
      badge: isZh ? '技能' : 'Skills',
      label: isZh
        ? `提供 ${skills.length} 项专属技能：${skills.slice(0, 3).join('、')}${skills.length > 3 ? ' 等' : ''}`
        : `Provides ${skills.length} skill(s): ${skills.slice(0, 3).join(', ')}`
    })
  }

  if (toolsets.length > 0 || providesTools.length > 0) {
    const names = [...toolsets, ...providesTools]
    highlights.push({
      badge: isZh ? '工具' : 'Tools',
      label: isZh
        ? `注册 ${names.length} 项工具能力：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}`
        : `Registers ${names.length} tool(s): ${names.slice(0, 3).join(', ')}`
    })
  }

  if (mcpServers.length > 0) {
    highlights.push({
      badge: 'MCP',
      label: isZh
        ? `集成 ${mcpServers.length} 个 MCP 服务：${mcpServers.join('、')}`
        : `Integrates ${mcpServers.length} MCP server(s): ${mcpServers.join(', ')}`
    })
  }

  if (guestLegs.length > 0) {
    const legLabels = guestLegs
      .map(leg => String(leg.protocol ?? leg.mode ?? leg.kind ?? leg.id ?? '').toUpperCase())
      .filter(Boolean)
    highlights.push({
      badge: isZh ? '客席协议' : 'Guest',
      label: isZh
        ? `支持多路接入：${legLabels.length > 0 ? legLabels.join(' / ') : `${guestLegs.length} 路`}`
        : `Multi-leg transport: ${legLabels.length > 0 ? legLabels.join(' / ') : `${guestLegs.length} leg(s)`}`
    })
  }

  if (workspaceTabs.length > 0) {
    const tabLabels = workspaceTabs.map(tab => tab.label?.trim() || tab.id || '').filter(Boolean)
    highlights.push({
      badge: isZh ? '工作区' : 'Workspace',
      label: isZh
        ? `提供工作区视图：${tabLabels.join('、')}`
        : `Workspace tab(s): ${tabLabels.join(', ')}`
    })
  }

  if (highlights.length === 0) {
    highlights.push({
      badge: groupLabel,
      label: row.description || (isZh ? '随启用状态实时生效或停用' : 'Active immediately when enabled')
    })
  }

  const connectorsCount = toolsets.length + providesTools.length + mcpServers.length

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--ui-bg-primary)">
      {/* 顶栏面包屑与启停开关（对标 Qoder 详情页顶栏） */}
      <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-(--ui-stroke-subtle) bg-(--ui-bg-primary)/90 px-6 py-3 backdrop-blur-md">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <button
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
            onClick={onBack}
            type="button"
          >
            <ChevronLeft aria-hidden size={15} stroke={1.75} />
            <span>{t.settings.plugins.title}</span>
          </button>
          <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
          <span className="truncate font-medium text-(--ui-text-primary)">{displayName}</span>
        </nav>

        <div className="flex shrink-0 items-center gap-3">
          <button
            aria-label={t.settings.plugins.refresh}
            className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
            onClick={onRefresh}
            title={t.settings.plugins.refresh}
            type="button"
          >
            <RefreshCw aria-hidden size={14} stroke={1.75} />
          </button>
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] text-(--ui-text-secondary)">
              {on ? t.settings.plugins.statusEnabled : t.settings.plugins.statusDisabled}
            </span>
            <Switch
              aria-label={`${displayName} · ${t.settings.plugins.toggleHint}`}
              checked={on}
              disabled={busy}
              onCheckedChange={onToggle}
            />
          </div>
        </div>
      </header>

      {/* 正文整屏滚动区 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6 px-7 py-7">
          {/* Hero 区：大图标 + 名称 + 快捷操作 */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <div
                className={`flex size-11 shrink-0 items-center justify-center rounded-xl border ${pluginTintClass(name)}`}
              >
                {row.icon ? (
                  <Codicon name={row.icon} size="1.2rem" />
                ) : GlyphIcon ? (
                  <GlyphIcon aria-hidden size={20} stroke={1.75} />
                ) : (
                  <Puzzle aria-hidden size={20} stroke={1.75} />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-[21px] font-semibold tracking-tight text-(--ui-text-primary)">
                    {displayName}
                  </h1>
                  {experimental ? <Badge variant="default">{t.settings.plugins.experimentalBadge}</Badge> : null}
                  {row.auth_required ? <Badge variant="muted">{t.settings.plugins.authNeeded}</Badge> : null}
                </div>
                {collectionLabel ? (
                  <p className="mt-0.5 text-[12.5px] text-(--ui-text-tertiary)">{collectionLabel}</p>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {own ? (
                <Button onClick={() => onOpenView?.(`config:${own.id}`)} size="sm" type="button" variant="outline">
                  <Settings aria-hidden size={14} stroke={1.75} />
                  {t.settings.plugins.openSettings}
                </Button>
              ) : null}
              {onUpdate ? (
                <Button disabled={updating} onClick={onUpdate} size="sm" type="button" variant="outline">
                  {updating ? (
                    <Loader2 aria-hidden className="animate-spin" size={14} stroke={1.75} />
                  ) : (
                    <RefreshCw aria-hidden size={14} stroke={1.75} />
                  )}
                  {t.shell.statusbar.update}
                </Button>
              ) : null}
              {onRemove ? (
                arming ? (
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
                      <Trash2 aria-hidden size={14} stroke={1.75} />
                      {t.settings.plugins.removeConfirm}
                    </Button>
                    <Button disabled={busy} onClick={() => setArming(false)} size="sm" type="button" variant="ghost">
                      {t.settings.plugins.removeCancel}
                    </Button>
                  </div>
                ) : (
                  <Button disabled={busy} onClick={() => setArming(true)} size="sm" type="button" variant="ghost">
                    <Trash2 aria-hidden size={14} stroke={1.75} />
                    {t.settings.plugins.remove}
                  </Button>
                )
              ) : null}
            </div>
          </div>

          {/* 错误条（如果有） */}
          {rowError ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/8 px-4 py-3 text-[13px] text-destructive">
              {rowError}
            </div>
          ) : null}

          {/* 简介正文 */}
          {row.description ? (
            <p className="text-[14px] leading-relaxed text-(--ui-text-secondary)">{row.description}</p>
          ) : null}

          {/* 双栏概览：左侧柔和渐变能力预览卡 + 右侧轻量元数据卡 */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div
              className={`flex flex-col justify-center gap-2.5 rounded-2xl border border-(--ui-stroke-subtle) bg-gradient-to-br p-5 md:col-span-7 ${showcaseGradientClass(name)}`}
            >
              {highlights.slice(0, 3).map((item, idx) => (
                <div
                  className="flex items-center gap-2.5 rounded-xl bg-(--ui-bg-primary)/85 px-3.5 py-2.5 shadow-2xs backdrop-blur-xs"
                  key={`${item.badge}-${idx}`}
                >
                  <span className="inline-flex shrink-0 items-center rounded-md bg-(--ui-bg-secondary) px-2 py-0.5 text-[11px] font-medium text-(--ui-text-secondary)">
                    {item.badge}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-(--ui-text-primary)">{item.label}</span>
                </div>
              ))}
            </div>

            <div className="flex flex-col justify-center gap-2.5 rounded-2xl border border-(--ui-stroke-subtle) bg-(--ui-bg-secondary)/60 p-5 text-[13px] md:col-span-5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-(--ui-text-tertiary)">{isZh ? '开发者' : 'Developer'}</span>
                <span className="truncate font-medium text-(--ui-text-primary)">{developerLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-(--ui-text-tertiary)">{isZh ? '版本' : 'Version'}</span>
                <span className="font-mono text-[12.5px] text-(--ui-text-primary)">
                  {row.version ? `v${row.version}` : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-(--ui-text-tertiary)">{isZh ? '分类' : 'Category'}</span>
                <span className="truncate text-(--ui-text-primary)">{groupLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-(--ui-text-tertiary)">{isZh ? '来源' : 'Source'}</span>
                <span className="truncate text-(--ui-text-primary)">{sourceLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-(--ui-text-tertiary)">{isZh ? '标识' : 'ID'}</span>
                <span className="truncate font-mono text-[12px] text-(--ui-text-secondary)" title={row.name}>
                  {row.name}
                </span>
              </div>
            </div>
          </div>

          {/* 技能列表 */}
          {skills.length > 0 ? (
            <section>
              <SectionHeading count={skills.length} title={isZh ? '技能' : 'Skills'} />
              <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-primary)">
                {skills.map(skillName => (
                  <div className="flex items-center gap-3 px-4 py-3" key={skillName}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      <Sparkles aria-hidden size={15} stroke={1.75} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-(--ui-text-primary)">{skillName}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* 工具与连接器 */}
          {connectorsCount > 0 ? (
            <section>
              <SectionHeading count={connectorsCount} title={isZh ? '工具与连接器' : 'Tools & Connectors'} />
              <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-primary)">
                {toolsets.map(ts => (
                  <div className="flex items-center gap-3 px-4 py-3" key={`ts:${ts}`}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      <Layers3 aria-hidden size={15} stroke={1.75} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium text-(--ui-text-primary)">{ts}</span>
                        <span
                          className={`inline-flex items-center gap-1 text-[11.5px] ${on ? 'text-emerald-600 dark:text-emerald-400' : 'text-(--ui-text-tertiary)'}`}
                        >
                          <span className={`size-1.5 rounded-full ${on ? 'bg-emerald-500' : 'bg-(--ui-text-tertiary)'}`} />
                          {on ? (isZh ? '可用' : 'Active') : (isZh ? '已停用' : 'Disabled')}
                        </span>
                      </div>
                      <p className="text-[12px] text-(--ui-text-tertiary)">{isZh ? '工具集' : 'Toolset'}</p>
                    </div>
                  </div>
                ))}
                {providesTools.map(toolName => (
                  <div className="flex items-center gap-3 px-4 py-3" key={`tool:${toolName}`}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      <Wrench aria-hidden size={15} stroke={1.75} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-[13px] font-medium text-(--ui-text-primary)">
                          {toolName}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-[11.5px] ${on ? 'text-emerald-600 dark:text-emerald-400' : 'text-(--ui-text-tertiary)'}`}
                        >
                          <span className={`size-1.5 rounded-full ${on ? 'bg-emerald-500' : 'bg-(--ui-text-tertiary)'}`} />
                          {on ? (isZh ? '可用' : 'Active') : (isZh ? '已停用' : 'Disabled')}
                        </span>
                      </div>
                      <p className="text-[12px] text-(--ui-text-tertiary)">{isZh ? '工具函数' : 'Tool'}</p>
                    </div>
                  </div>
                ))}
                {mcpServers.map(serverName => (
                  <div className="flex items-center gap-3 px-4 py-3" key={`mcp:${serverName}`}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      <Server aria-hidden size={15} stroke={1.75} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="truncate text-[13.5px] font-medium text-(--ui-text-primary)">{serverName}</span>
                      <p className="text-[12px] text-(--ui-text-tertiary)">MCP Server</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* 客席接入方式 */}
          {guestLegs.length > 0 ? (
            <section>
              <SectionHeading count={guestLegs.length} title={isZh ? '客席接入方式' : 'Guest Transports'} />
              <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-primary)">
                {guestLegs.map((leg, idx) => {
                  const protocol = String(leg.protocol ?? leg.mode ?? leg.kind ?? leg.id ?? `leg-${idx + 1}`)
                  const desc = String(leg.description ?? leg.command ?? leg.transport ?? '')

                  return (
                    <div className="flex items-center gap-3 px-4 py-3" key={`${protocol}-${idx}`}>
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                        {protocol.toLowerCase().includes('cli') || protocol.toLowerCase().includes('acp') ? (
                          <Terminal aria-hidden size={15} stroke={1.75} />
                        ) : (
                          <Cpu aria-hidden size={15} stroke={1.75} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13.5px] font-medium uppercase text-(--ui-text-primary)">{protocol}</p>
                        {desc ? <p className="truncate text-[12px] text-(--ui-text-tertiary)">{desc}</p> : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ) : null}

          {/* 工作区页签 */}
          {workspaceTabs.length > 0 ? (
            <section>
              <SectionHeading count={workspaceTabs.length} title={t.settings.plugins.workspaceTabs} />
              <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-primary)">
                {workspaceTabs.map(tab => (
                  <div className="flex items-center gap-3 px-4 py-3" key={tab.slot_id ?? tab.id ?? tab.label}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      {tab.icon ? (
                        <Codicon name={tab.icon} size="0.95rem" />
                      ) : (
                        <LayoutGrid aria-hidden size={15} stroke={1.75} />
                      )}
                    </div>
                    <p className="truncate text-[13.5px] font-medium text-(--ui-text-primary)">
                      {tab.label?.trim() || displayName || t.settings.plugins.untitledTab}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* 权限与宿主桥接 */}
          <section>
            <SectionHeading
              count={shownCapNames.length > 0 ? shownCapNames.length : undefined}
              title={isZh ? '权限与安全边界' : 'Permissions & Security'}
            />
            <div className="divide-y divide-(--ui-stroke-subtle) overflow-hidden rounded-xl border border-(--ui-stroke-subtle) bg-(--ui-bg-primary)">
              {approveKey ? (
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                      <Plug aria-hidden size={15} stroke={1.75} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium text-(--ui-text-primary)">
                        {t.settings.plugins.approveTitle}
                      </p>
                      <p className="text-[12px] text-(--ui-text-tertiary)">
                        {experimental ? t.settings.plugins.approveExperimental : t.settings.plugins.approveHint}
                      </p>
                      {needsReapproval ? (
                        <p className="mt-0.5 text-[12px] text-amber-600 dark:text-amber-400">
                          {grantState === 'mismatch'
                            ? t.settings.plugins.reapproveChangedHint
                            : t.settings.plugins.reapproveLegacyHint}
                        </p>
                      ) : null}
                      {!grant.enabled ? (
                        <p className="mt-0.5 text-[12px] text-(--ui-text-tertiary)">
                          {t.settings.plugins.approveGateOff}
                        </p>
                      ) : null}
                    </div>
                  </div>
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
                          if (!saved && next) {
                            onRowError(
                              t.settings.plugins.rowSaveFailed(displayName, t.settings.plugins.approveUnavailable)
                            )
                          }
                        })
                        .catch((cause: unknown) => onFail(cause))
                    }}
                  />
                </div>
              ) : null}

              {shownCapNames.length === 0 ? (
                <div className="flex items-center gap-3 px-4 py-3 text-[13px] text-(--ui-text-tertiary)">
                  <ShieldLock aria-hidden size={15} stroke={1.75} />
                  <span>{t.settings.plugins.declaredNone}</span>
                </div>
              ) : (
                shownCapNames.map(capabilityName => {
                  const capabilityRow = capRows.get(capabilityName)
                  const granted = capabilities?.granted[capabilityName] === true
                  const blocked = capabilities?.ungrantable.includes(capabilityName) === true
                  const access = capabilityAccessOf(capabilityName)
                  const accessLabel =
                    access === 'write'
                      ? t.settings.plugins.accessWrite
                      : access === 'read'
                        ? t.settings.plugins.accessRead
                        : ''

                  return (
                    <div className="flex items-center justify-between gap-4 px-4 py-3" key={capabilityName}>
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary)">
                          <Codicon name={CAPABILITY_ICONS[capabilityName] ?? 'symbol-misc'} size="0.9rem" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-medium text-(--ui-text-primary)">
                            {t.settings.plugins.capabilityNames[capabilityName] ?? capabilityName}
                          </p>
                          <p className="text-[12px] text-(--ui-text-tertiary)">
                            {[
                              accessLabel,
                              blocked
                                ? t.settings.plugins.unbounded
                                : capabilityRow
                                  ? t.settings.plugins.capabilityDescriptions[capabilityName]
                                  : ''
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                      </div>
                      {capabilityRow ? (
                        <Switch
                          checked={granted}
                          disabled={blocked || !on}
                          onCheckedChange={next => onToggleCapability(capabilityName, next)}
                        />
                      ) : null}
                    </div>
                  )
                })
              )}

              {denials.length > 0 ? (
                <div className="bg-(--ui-bg-secondary)/40 px-4 py-3">
                  <p className="mb-1.5 text-[12px] font-medium text-(--ui-text-secondary)">
                    {t.settings.plugins.denialsTitle}
                  </p>
                  <div className="flex flex-col gap-1">
                    {denials
                      .slice(-3)
                      .reverse()
                      .map((entry, idx) => (
                        <p className="text-[12px] text-(--ui-text-tertiary)" key={`${entry.at}-${idx}`}>
                          {t.settings.plugins.denialLine(entry.request, entry.code)} ·{' '}
                          {new Date(entry.at).toLocaleTimeString()}
                        </p>
                      ))}
                  </div>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
