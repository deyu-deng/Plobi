import { type ReactNode, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { LOCALE_META, LOCALE_OPTIONS } from '@/i18n/languages'
import type { Locale } from '@/i18n/types'
import { devicePathPart, isDeviceFolderPath } from '@/lib/project-device-paths'
import { cn } from '@/lib/utils'

import { AgentIcon, filterAgentIcons, QUICK_AGENT_ICONS } from './agent-icon'
import { AGENT_COLOR_CHOICES, isValidCustomAgentId } from './create-agent'

/**
 * 顶部预览头像 + 主「名称」输入框（默认当前界面语言）+ 可折叠「多语言名称」（其余全部支持语言，每行附自动翻译按钮）
 * 与可选「高级自定义 ID」。
 */
export function AgentNameFields({
  advancedCustomIdHelp,
  advancedCustomIdLabel,
  advancedCustomIdPlaceholder,
  advancedLabel,
  autoFocus = false,
  children,
  color,
  customId,
  displayName,
  englishHelp,
  englishLabel,
  englishName,
  i18nToggleLabel,
  icon,
  idPrefix,
  localizedNames,
  nameLabel,
  namePlaceholder,
  onAutoTranslateLocale,
  onCustomIdChange,
  onDisplayNameChange,
  onEnglishNameChange,
  onLocalizedNameChange,
  onRetranslate,
  retranslateLabel,
  showCustomId = false,
  translating,
  translatingLocale
}: {
  advancedCustomIdHelp?: string
  advancedCustomIdLabel?: string
  advancedCustomIdPlaceholder?: string
  advancedLabel?: string
  autoFocus?: boolean
  children?: ReactNode
  color?: string
  customId?: string
  displayName: string
  englishHelp: string
  englishLabel: string
  englishName: string
  i18nToggleLabel?: string
  icon?: string
  idPrefix: string
  localizedNames?: Partial<Record<Locale, string>>
  nameLabel: string
  namePlaceholder?: string
  onAutoTranslateLocale?: (targetLocale: Locale) => void
  onCustomIdChange?: (value: string) => void
  onDisplayNameChange: (value: string) => void
  onEnglishNameChange: (value: string) => void
  onLocalizedNameChange?: (targetLocale: Locale, value: string) => void
  onRetranslate: () => void
  retranslateLabel: string
  showCustomId?: boolean
  translating: boolean
  translatingLocale?: Locale | null
}) {
  const { locale } = useI18n()
  const [i18nOpen, setI18nOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [localDrafts, setLocalDrafts] = useState<Partial<Record<Locale, string>>>({})

  const trimmedColor = (color || '').trim()
  const customIdInvalid = Boolean(customId && !isValidCustomAgentId(customId))
  const activeLocaleName = LOCALE_META[locale]?.name ?? locale
  const otherLocales = useMemo(
    () => LOCALE_OPTIONS.filter(option => option.id !== locale),
    [locale]
  )

  const valueForLocale = (targetLocale: Locale): string => {
    if (localizedNames && targetLocale in localizedNames) {
      return localizedNames[targetLocale] ?? ''
    }
    if (targetLocale === 'en') {
      return englishName
    }
    return localDrafts[targetLocale] ?? ''
  }

  const handleLocaleChange = (targetLocale: Locale, value: string) => {
    if (targetLocale === 'en') {
      onEnglishNameChange(value)
    }
    if (onLocalizedNameChange) {
      onLocalizedNameChange(targetLocale, value)
    } else if (targetLocale !== 'en') {
      setLocalDrafts(prev => ({ ...prev, [targetLocale]: value }))
    }
  }

  const handleAutoTranslate = (targetLocale: Locale) => {
    if (onAutoTranslateLocale) {
      onAutoTranslateLocale(targetLocale)
      return
    }
    if (targetLocale === 'en') {
      onRetranslate()
    }
  }

  const filledCount = otherLocales.filter(option => valueForLocale(option.id).trim().length > 0).length

  return (
    <div className="grid gap-3">
      {/* 顶部实时头像预览 + 当前界面语言主名称框 */}
      <div className="flex items-center gap-3">
        <div
          aria-hidden="true"
          className="flex size-12 shrink-0 items-center justify-center rounded-xl border transition-colors"
          style={
            trimmedColor
              ? {
                  backgroundColor: `color-mix(in srgb, ${trimmedColor} 14%, transparent)`,
                  borderColor: `color-mix(in srgb, ${trimmedColor} 34%, transparent)`,
                  color: trimmedColor
                }
              : {
                  backgroundColor: 'var(--ui-bg-secondary)',
                  borderColor: 'var(--ui-stroke-tertiary)',
                  color: 'var(--ui-text-secondary)'
                }
          }
        >
          <AgentIcon icon={icon || 'tabler:robot'} size={24} />
        </div>

        <div className="grid min-w-0 flex-1 gap-1.5">
          <div className="flex items-center gap-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-name`}>
              {nameLabel}
            </label>
            <span className="rounded bg-(--ui-bg-secondary) px-1.5 py-0.5 text-[0.625rem] font-medium text-(--ui-text-tertiary)">
              {activeLocaleName}
            </span>
          </div>
          <Input
            autoFocus={autoFocus}
            id={`${idPrefix}-name`}
            onChange={event => onDisplayNameChange(event.target.value)}
            placeholder={namePlaceholder}
            value={displayName}
          />
        </div>
      </div>

      {/* 可折叠：多语言名称（展示其余全部支持语言 + 自动翻译按钮） */}
      <div className="rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-secondary)/30">
        <button
          aria-expanded={i18nOpen}
          className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium text-(--ui-text-secondary) transition-colors hover:text-foreground"
          onClick={() => setI18nOpen(prev => !prev)}
          type="button"
        >
          <Codicon
            className="text-(--ui-text-tertiary)"
            name={i18nOpen ? 'chevron-down' : 'chevron-right'}
            size="0.75rem"
          />
          <span className="min-w-0 flex-1 truncate">{i18nToggleLabel ?? englishLabel}</span>
          {filledCount > 0 ? (
            <span className="rounded bg-(--ui-bg-secondary) px-1.5 py-0.5 text-[0.6875rem] font-normal text-(--ui-text-tertiary)">
              {filledCount}/{otherLocales.length}
            </span>
          ) : null}
        </button>

        {i18nOpen && (
          <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-2.5 pb-2.5 pt-2">
            {otherLocales.map(option => {
              const inputId = `${idPrefix}-locale-${option.id}`
              const val = valueForLocale(option.id)
              const isTranslating = translatingLocale === option.id || (option.id === 'en' && translating)
              const rowLabel = option.id === 'en' ? englishLabel : option.name

              return (
                <div className="grid gap-1" key={option.id}>
                  <label className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)" htmlFor={inputId}>
                    {rowLabel}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      className="h-8 text-xs"
                      id={inputId}
                      onChange={event => handleLocaleChange(option.id, event.target.value)}
                      placeholder={option.name}
                      value={val}
                    />
                    <Button
                      aria-label={`${retranslateLabel} (${option.name})`}
                      className="h-8 shrink-0 gap-1 px-2 text-[0.6875rem]"
                      disabled={isTranslating || !displayName.trim()}
                      onClick={() => handleAutoTranslate(option.id)}
                      size="sm"
                      title={`${retranslateLabel} (${option.name})`}
                      type="button"
                      variant="ghost"
                    >
                      <Codicon name="sparkle" size="0.75rem" spinning={isTranslating} />
                      <span>{retranslateLabel}</span>
                    </Button>
                  </div>
                </div>
              )
            })}
            {englishHelp ? <p className="text-[0.6875rem] text-(--ui-text-tertiary)">{englishHelp}</p> : null}
          </div>
        )}
      </div>

      {/* 可选：高级自定义 ID（仅新建时显示） */}
      {showCustomId && onCustomIdChange ? (
        <div className="rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-secondary)/20">
          <button
            aria-expanded={advancedOpen}
            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium text-(--ui-text-tertiary) transition-colors hover:text-foreground"
            onClick={() => setAdvancedOpen(prev => !prev)}
            type="button"
          >
            <Codicon
              className="text-(--ui-text-tertiary)"
              name={advancedOpen ? 'chevron-down' : 'chevron-right'}
              size="0.75rem"
            />
            <span className="min-w-0 flex-1 truncate">{advancedLabel ?? '高级'}</span>
            {customId?.trim() ? (
              <span className="max-w-[10rem] truncate font-mono text-[0.6875rem] text-(--ui-text-tertiary)">
                {customId.trim()}
              </span>
            ) : null}
          </button>

          {advancedOpen && (
            <div className="grid gap-1.5 border-t border-(--ui-stroke-tertiary) px-2.5 pb-2.5 pt-2">
              <label
                className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)"
                htmlFor={`${idPrefix}-custom-id`}
              >
                {advancedCustomIdLabel ?? '自定义 ID（可选）'}
              </label>
              <Input
                className={cn('h-8 font-mono text-xs', customIdInvalid && 'border-destructive focus-visible:ring-destructive')}
                id={`${idPrefix}-custom-id`}
                onChange={event => onCustomIdChange(event.target.value)}
                placeholder={advancedCustomIdPlaceholder ?? 'ag_...'}
                value={customId ?? ''}
              />
              {advancedCustomIdHelp ? (
                <p className={cn('text-[0.6875rem]', customIdInvalid ? 'text-destructive' : 'text-(--ui-text-tertiary)')}>
                  {advancedCustomIdHelp}
                </p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {children}
    </div>
  )
}

function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim())
}

/**
 * 图标与颜色选择器：
 * - 12 枚精选色板 + 调色盘（原生取色器 + Hex 输入）
 * - 12 枚常用图标 + 可展开、支持中英文关键词检索的 Tabler 图标库
 */
export function AgentAppearanceFields({
  clearLabel,
  color,
  customColorLabel,
  hint,
  icon,
  iconEmptyText,
  iconSearchPlaceholder,
  label,
  moreIconsLabel,
  onChangeColor,
  onChangeIcon,
  onClear,
  preview
}: {
  clearLabel: string
  color: string
  customColorLabel?: string
  hint?: string
  icon: string
  iconEmptyText?: string
  iconSearchPlaceholder?: string
  label: string
  moreIconsLabel?: string
  onChangeColor: (value: string) => void
  onChangeIcon: (value: string) => void
  onClear: () => void
  preview?: ReactNode
}) {
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [iconQuery, setIconQuery] = useState('')
  const [hexDraft, setHexDraft] = useState(isHexColor(color) ? color.toUpperCase() : '')

  const filteredIcons = useMemo(() => filterAgentIcons(iconQuery), [iconQuery])
  const trimmedColor = color.trim()
  const pickerHexValue = isHexColor(trimmedColor) ? trimmedColor : '#6366f1'
  const isCustomColor = Boolean(trimmedColor) && !AGENT_COLOR_CHOICES.some(c => c.toLowerCase() === trimmedColor.toLowerCase())

  const handleHexInput = (raw: string) => {
    const cleaned = raw.trim()

    setHexDraft(cleaned)

    if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
      onChangeColor(cleaned.toUpperCase())
    } else if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      onChangeColor(`#${cleaned.toUpperCase()}`)
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-bg-secondary)/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.6875rem] font-medium text-(--ui-text-secondary)">{label}</span>
        {(icon || color) ? (
          <Button
            aria-label={clearLabel}
            className="h-6 gap-1 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) hover:text-foreground"
            onClick={() => {
              setHexDraft('')
              onClear()
            }}
            size="sm"
            title={clearLabel}
            type="button"
            variant="ghost"
          >
            <Codicon name="close" size="0.6875rem" />
            <span>{clearLabel}</span>
          </Button>
        ) : null}
      </div>

      {/* 调色盘：精选色板 + 自定义取色器 + Hex 输入 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {AGENT_COLOR_CHOICES.map(choice => {
          const active = trimmedColor.toLowerCase() === choice.toLowerCase()

          return (
            <button
              aria-label={choice}
              aria-pressed={active}
              className={cn(
                'size-5 rounded-full ring-offset-2 transition-transform hover:scale-110',
                active
                  ? 'ring-2 ring-foreground ring-offset-background'
                  : 'ring-1 ring-black/10 hover:ring-2 hover:ring-(--ui-text-tertiary) hover:ring-offset-background'
              )}
              key={choice}
              onClick={() => {
                const next = active ? '' : choice

                onChangeColor(next)
                setHexDraft(next)
              }}
              style={{ backgroundColor: choice }}
              title={choice}
              type="button"
            />
          )
        })}

        {/* 自定义取色器（调色盘） */}
        <label
          className={cn(
            'relative flex size-5 cursor-pointer items-center justify-center rounded-full ring-offset-2 transition-transform hover:scale-110',
            isCustomColor
              ? 'ring-2 ring-foreground ring-offset-background'
              : 'ring-1 ring-black/15 hover:ring-2 hover:ring-(--ui-text-tertiary) hover:ring-offset-background'
          )}
          style={{
            background: isCustomColor
              ? trimmedColor
              : 'conic-gradient(from 0deg, #ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)'
          }}
          title={customColorLabel ?? '自定义颜色'}
        >
          <input
            aria-label={customColorLabel ?? '自定义颜色'}
            className="sr-only"
            onChange={event => {
              const next = event.target.value.toUpperCase()

              onChangeColor(next)
              setHexDraft(next)
            }}
            type="color"
            value={pickerHexValue}
          />
        </label>

        <Input
          aria-label="Hex"
          className="h-6 w-[4.75rem] px-1.5 font-mono text-[0.6875rem] uppercase"
          maxLength={7}
          onChange={event => handleHexInput(event.target.value)}
          placeholder="#6366F1"
          value={hexDraft || (isHexColor(trimmedColor) ? trimmedColor.toUpperCase() : '')}
        />
      </div>

      {/* 图标：快捷 12 枚 + 展开搜索完整图标库 */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {QUICK_AGENT_ICONS.map(entry => {
            const active = icon === entry.id

            return (
              <Button
                aria-label={entry.label}
                aria-pressed={active}
                className={cn(
                  'size-7 rounded-lg transition-colors',
                  active
                    ? 'bg-(--ui-control-active-background) text-foreground ring-1 ring-(--ui-stroke-secondary)'
                    : 'text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground'
                )}
                key={entry.id}
                onClick={() => onChangeIcon(active ? '' : entry.id)}
                size="icon"
                style={active && trimmedColor ? { color: trimmedColor } : undefined}
                title={entry.label}
                type="button"
                variant="ghost"
              >
                <AgentIcon icon={entry.id} size={15} />
              </Button>
            )
          })}

          <Button
            aria-expanded={libraryOpen}
            aria-label={moreIconsLabel ?? '更多图标'}
            className={cn(
              'h-7 gap-1 rounded-lg px-2 text-[0.6875rem]',
              libraryOpen
                ? 'bg-(--ui-control-active-background) text-foreground'
                : 'text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground'
            )}
            onClick={() => setLibraryOpen(prev => !prev)}
            size="sm"
            title={moreIconsLabel ?? '更多图标'}
            type="button"
            variant="ghost"
          >
            <Codicon name="search" size="0.75rem" />
            <span>{moreIconsLabel ?? '更多图标'}</span>
            <Codicon name={libraryOpen ? 'chevron-up' : 'chevron-down'} size="0.7rem" />
          </Button>
        </div>

        {libraryOpen && (
          <div className="grid gap-2 rounded-lg border border-(--ui-stroke-tertiary) bg-background/80 p-2">
            <div className="relative flex items-center">
              <Codicon
                className="pointer-events-none absolute left-2 text-(--ui-text-tertiary)"
                name="search"
                size="0.75rem"
              />
              <Input
                className="h-7 pl-7 text-xs"
                onChange={event => setIconQuery(event.target.value)}
                placeholder={iconSearchPlaceholder ?? '搜索图标（如：代码、音乐、物理、日程…）'}
                value={iconQuery}
              />
            </div>

            {filteredIcons.length === 0 ? (
              <p className="py-3 text-center text-xs text-(--ui-text-tertiary)">
                {iconEmptyText ?? '没有匹配的图标'}
              </p>
            ) : (
              <div className="grid max-h-40 grid-cols-8 gap-1 overflow-y-auto pr-0.5 sm:grid-cols-10">
                {filteredIcons.map(entry => {
                  const active = icon === entry.id

                  return (
                    <Button
                      aria-label={entry.label}
                      aria-pressed={active}
                      className={cn(
                        'size-7 rounded-lg transition-colors',
                        active
                          ? 'bg-(--ui-control-active-background) text-foreground ring-1 ring-(--ui-stroke-secondary)'
                          : 'text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground'
                      )}
                      key={entry.id}
                      onClick={() => onChangeIcon(active ? '' : entry.id)}
                      size="icon"
                      style={active && trimmedColor ? { color: trimmedColor } : undefined}
                      title={entry.label}
                      type="button"
                      variant="ghost"
                    >
                      <AgentIcon icon={entry.id} size={15} />
                    </Button>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {preview}
      {hint ? <p className="text-[0.6875rem] text-(--ui-text-tertiary)">{hint}</p> : null}
    </div>
  )
}

/** 工作目录清单：主文件夹在前（后端取首个驱动右栏挂载）。 */
export function AgentFolderFields({
  addLabel,
  deviceAdder,
  emptyText,
  hint,
  label,
  onAdd,
  onRemove,
  paths,
  primaryLabel,
  removeLabel
}: {
  addLabel: string
  deviceAdder?: ReactNode
  emptyText: string
  hint?: string
  label: string
  onAdd: () => void
  onRemove: (path: string) => void
  paths: string[]
  primaryLabel: string
  removeLabel: string
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{label}</span>
      {paths.length === 0 ? (
        <p className="text-[0.75rem] text-(--ui-text-tertiary)">{emptyText}</p>
      ) : (
        <ul className="grid min-w-0 gap-1">
          {paths.map((path, index) => {
            const remote = isDeviceFolderPath(path)

            return (
              <li
                className="flex min-w-0 items-center gap-1.5 rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-xs"
                key={path}
              >
                <Codicon
                  className="shrink-0 text-(--ui-text-tertiary)"
                  name={remote ? 'remote' : index === 0 ? 'folder-active' : 'folder'}
                  size="0.75rem"
                />
                <span className="min-w-0 flex-1 break-all" title={path}>
                  {remote ? devicePathPart(path) : path}
                </span>
                {index === 0 && (
                  <span className="shrink-0 text-[0.625rem] text-(--ui-text-quaternary)">{primaryLabel}</span>
                )}
                <Button
                  aria-label={removeLabel}
                  className="size-5 shrink-0 text-(--ui-text-tertiary) hover:text-foreground"
                  onClick={() => onRemove(path)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <Codicon name="close" size="0.75rem" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-start gap-1">
        <Button aria-label={addLabel} className="self-start" onClick={onAdd} size="sm" type="button" variant="ghost">
          <Codicon name="add" size="0.75rem" />
          {addLabel}
        </Button>
        {deviceAdder}
      </div>
      {hint ? <p className="text-[0.6875rem] text-(--ui-text-tertiary)">{hint}</p> : null}
    </div>
  )
}
