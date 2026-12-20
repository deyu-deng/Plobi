import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { compactNumber } from '@/lib/format'
import { ChevronLeft, ChevronRight, RefreshCw, Sparkles, Wrench } from '@/lib/icons'
import type { PluginHubRow } from '@/plobi'
import type { SkillInfo, ToolsetInfo } from '@/types/plobi'

import { ToolChip } from '../master-detail'

import { ComputerUsePanel } from './computer-use-panel'
import { asText, prettyName, toolNames, toolsetDisplayLabel } from './helpers'
import { PluginBrandAvatar } from './plugin-brand-icon'
import { displayNameOf, type PluginGroupId, pluginGroupOf } from './plugins-list-model'
import { ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import { ToolsetConfigPanel } from './toolset-config-panel'

const PLUGIN_SOURCE_PREFIX = 'plugin:'

function parsePluginSource(raw: string): string | null {
  const trimmed = raw.trim()

  if (!trimmed.startsWith(PLUGIN_SOURCE_PREFIX)) {
    return null
  }

  const name = trimmed.slice(PLUGIN_SOURCE_PREFIX.length).trim()

  return name || null
}

function PluginSourceButton({
  onOpenPlugin,
  plugin,
  pluginName,
  variant
}: {
  onOpenPlugin?: (pluginId: string, group?: PluginGroupId) => void
  plugin?: PluginHubRow
  pluginName: string
  variant: 'badge' | 'row'
}) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const pluginKey = plugin?.key ?? plugin?.name ?? pluginName
  const label = plugin ? displayNameOf(plugin, t.pluginNames) : pluginName
  const group = plugin ? pluginGroupOf(plugin) : undefined
  const title = isZh ? `打开插件：${label}` : `Open plugin: ${label}`

  const icon = (
    <PluginBrandAvatar
      className="size-4 shrink-0 rounded-[4px] border-0 [&_svg]:size-3 [&_span]:text-[0.7rem]"
      icon={plugin?.icon}
      id={pluginKey}
      kind={plugin?.kind}
      name={label}
    />
  )

  if (variant === 'badge') {
    return (
      <button
        className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border border-(--dl-card-line) bg-(--ui-bg-tertiary) pl-1 pr-1.5 text-[11.5px] font-medium text-(--ui-text-secondary) transition-colors hover:border-(--ui-stroke-secondary) hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
        onClick={() => onOpenPlugin?.(pluginKey, group)}
        title={title}
        type="button"
      >
        {icon}
        <span className="max-w-[160px] truncate">{label}</span>
        <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={11} stroke={1.75} />
      </button>
    )
  }

  return (
    <button
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[13px] font-medium text-foreground transition-colors hover:bg-(--ui-control-hover-background)"
      onClick={() => onOpenPlugin?.(pluginKey, group)}
      title={title}
      type="button"
    >
      {icon}
      <span className="truncate">{label}</span>
      <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
    </button>
  )
}

export interface SkillDetailViewProps {
  skill: SkillInfo
  busy: boolean
  pluginsById?: ReadonlyMap<string, PluginHubRow>
  onOpenPlugin?: (pluginId: string, group?: PluginGroupId) => void
  onBack: () => void
  onRefresh: () => void
  onToggle: (enabled: boolean) => void
  onEdit?: () => void
  onArchive?: () => void
}

export function SkillDetailView({
  skill,
  busy,
  pluginsById,
  onOpenPlugin,
  onBack,
  onRefresh,
  onToggle,
  onEdit,
  onArchive
}: SkillDetailViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const category = prettyName(asText(skill.category) || 'general')
  const usage = typeof skill.usage === 'number' ? skill.usage : 0
  const skillMeta = skill as SkillInfo & { path?: string; source?: string }
  const rawSource = asText(skillMeta.source) || asText(skill.provenance)
  const sourcePluginName = parsePluginSource(rawSource)
  const sourcePlugin = sourcePluginName ? pluginsById?.get(sourcePluginName) : undefined

  const provenanceLabel = skill.provenance
    ? (t.skills.provenance[skill.provenance] ?? skill.provenance)
    : asText(skillMeta.source) || '—'

  const pathText = asText(skillMeta.path)

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <button
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onBack}
              type="button"
            >
              <ChevronLeft aria-hidden size={15} stroke={1.75} />
              <span>{t.skills.tabSkills}</span>
            </button>
            <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
            <span className="truncate font-medium text-(--ui-text-primary)">{skill.name}</span>
          </nav>
        }
        right={
          <>
            <button
              aria-label={t.skills.refresh}
              className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onRefresh}
              title={t.skills.refresh}
              type="button"
            >
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            </button>
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] text-(--ui-text-secondary)">
                {skill.enabled ? t.settings.plugins.statusEnabled : t.settings.plugins.statusDisabled}
              </span>
              <Switch
                aria-label={skill.name}
                checked={skill.enabled}
                disabled={busy}
                onCheckedChange={onToggle}
              />
            </div>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          action={
            onEdit || onArchive ? (
              <div className="flex shrink-0 items-center gap-2">
                {onEdit ? (
                  <Button onClick={onEdit} size="sm" type="button" variant="outline">
                    {t.skills.edit}
                  </Button>
                ) : null}
                {onArchive ? (
                  <Button
                    className="text-destructive hover:text-destructive"
                    onClick={onArchive}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t.skills.archive}
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
          description={asText(skill.description) || t.skills.noDescription}
          title={
            <span className="flex items-center gap-2.5">
              <PluginBrandAvatar fallbackIcon={Sparkles} id={skill.name} kind="skill" name={skill.name} />
              <span className="truncate">{skill.name}</span>
              <Badge variant="muted">{category}</Badge>
              {sourcePluginName ? (
                <PluginSourceButton
                  onOpenPlugin={onOpenPlugin}
                  plugin={sourcePlugin}
                  pluginName={sourcePluginName}
                  variant="badge"
                />
              ) : skill.provenance && skill.provenance !== 'bundled' ? (
                <Badge variant={skill.provenance === 'agent' ? 'default' : 'muted'}>{provenanceLabel}</Badge>
              ) : null}
            </span>
          }
        />

        <SettingsGroup title={isZh ? '基本信息' : 'Details'}>
          <ListRow
            action={<span className="text-[13px] text-foreground">{category}</span>}
            title={isZh ? '分类' : 'Category'}
          />
          <ListRow
            action={
              sourcePluginName ? (
                <PluginSourceButton
                  onOpenPlugin={onOpenPlugin}
                  plugin={sourcePlugin}
                  pluginName={sourcePluginName}
                  variant="row"
                />
              ) : (
                <span className="text-[13px] text-foreground">{provenanceLabel}</span>
              )
            }
            title={isZh ? '来源' : 'Source'}
          />
          <ListRow
            action={
              <span className="font-mono text-[12.5px] text-foreground">
                {usage > 0 ? `×${compactNumber(usage)}` : '0'}
              </span>
            }
            title={isZh ? '调用次数' : 'Usage'}
          />
          {pathText ? (
            <ListRow
              action={
                <span className="max-w-[360px] truncate font-mono text-[12px] text-(--ui-text-secondary)" title={pathText}>
                  {pathText}
                </span>
              }
              title={isZh ? '路径' : 'Path'}
            />
          ) : null}
        </SettingsGroup>
      </SettingsContent>
    </div>
  )
}

export interface ToolsetDetailViewProps {
  toolset: ToolsetInfo
  toolCalls: Record<string, number> | null
  busy: boolean
  pluginsById?: ReadonlyMap<string, PluginHubRow>
  onOpenPlugin?: (pluginId: string, group?: PluginGroupId) => void
  onBack: () => void
  onRefresh: () => void
  onToggle: (enabled: boolean) => void
  onConfiguredChange: () => void
}

export function ToolsetDetailView({
  toolset,
  toolCalls,
  busy,
  pluginsById,
  onOpenPlugin,
  onBack,
  onRefresh,
  onToggle,
  onConfiguredChange
}: ToolsetDetailViewProps) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const label = toolsetDisplayLabel(toolset)
  const tools = toolNames(toolset)
  const totalCalls = toolCalls ? tools.reduce((sum, name) => sum + (toolCalls[name] ?? 0), 0) : null
  const sourceLabel = asText((toolset as { source?: unknown }).source) || 'builtin'
  const sourcePluginName = parsePluginSource(sourceLabel)
  const sourcePlugin = sourcePluginName ? pluginsById?.get(sourcePluginName) : undefined

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <button
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onBack}
              type="button"
            >
              <ChevronLeft aria-hidden size={15} stroke={1.75} />
              <span>{t.skills.tabToolsets}</span>
            </button>
            <ChevronRight aria-hidden className="text-(--ui-text-tertiary)" size={13} stroke={1.75} />
            <span className="truncate font-medium text-(--ui-text-primary)">{label}</span>
          </nav>
        }
        right={
          <>
            <button
              aria-label={t.skills.refresh}
              className="inline-flex size-7 items-center justify-center rounded-md text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={onRefresh}
              title={t.skills.refresh}
              type="button"
            >
              <RefreshCw aria-hidden size={14} stroke={1.75} />
            </button>
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] text-(--ui-text-secondary)">
                {toolset.enabled ? t.settings.plugins.statusEnabled : t.settings.plugins.statusDisabled}
              </span>
              <Switch
                aria-label={t.skills.toggleToolset(label)}
                checked={toolset.enabled}
                disabled={busy}
                onCheckedChange={onToggle}
              />
            </div>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          description={asText(toolset.description) || t.skills.noDescription}
          title={
            <span className="flex items-center gap-2.5">
              <PluginBrandAvatar fallbackIcon={Wrench} id={toolset.name} kind="toolset" name={label} />
              <span className="truncate">{label}</span>
              {sourcePluginName ? (
                <PluginSourceButton
                  onOpenPlugin={onOpenPlugin}
                  plugin={sourcePlugin}
                  pluginName={sourcePluginName}
                  variant="badge"
                />
              ) : (
                <Badge variant="muted">{sourceLabel}</Badge>
              )}
              {toolset.configured === false ? <Badge variant="default">{t.skills.needsKeys}</Badge> : null}
            </span>
          }
        />

        <SettingsGroup title={isZh ? '基本信息' : 'Details'}>
          <ListRow
            action={<span className="font-mono text-[12px] text-(--ui-text-secondary)">{toolset.name}</span>}
            title={isZh ? '标识' : 'ID'}
          />
          <ListRow
            action={
              sourcePluginName ? (
                <PluginSourceButton
                  onOpenPlugin={onOpenPlugin}
                  plugin={sourcePlugin}
                  pluginName={sourcePluginName}
                  variant="row"
                />
              ) : (
                <span className="text-[13px] text-foreground">{sourceLabel}</span>
              )
            }
            title={isZh ? '来源' : 'Source'}
          />
          <ListRow
            action={<span className="font-mono text-[12.5px] text-foreground">{tools.length}</span>}
            title={isZh ? '包含工具' : 'Tools'}
          />
          {totalCalls !== null ? (
            <ListRow
              action={
                <span className="font-mono text-[12.5px] text-foreground">
                  {totalCalls > 0 ? `×${compactNumber(totalCalls)}` : '0'}
                </span>
              }
              title={isZh ? '调用次数' : 'Calls'}
            />
          ) : null}
        </SettingsGroup>

        {tools.length > 0 ? (
          <SettingsGroup title={`${isZh ? '工具列表' : 'Tools'} · ${tools.length}`}>
            <div className="flex flex-wrap gap-1.5 py-3">
              {tools.map(toolName => (
                <ToolChip key={toolName}>
                  {toolName}
                  {(toolCalls?.[toolName] ?? 0) > 0 ? (
                    <span className="ml-1 text-(--ui-text-quaternary)">×{compactNumber(toolCalls![toolName])}</span>
                  ) : null}
                </ToolChip>
              ))}
            </div>
          </SettingsGroup>
        ) : null}

        {toolset.name === 'computer_use' ? <ComputerUsePanel onConfiguredChange={onConfiguredChange} /> : null}
        <ToolsetConfigPanel key={toolset.name} onConfiguredChange={onConfiguredChange} toolset={toolset.name} />
      </SettingsContent>
    </div>
  )
}
