import type { ReactNode } from 'react'

import type { Locale } from '@/i18n/types'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

import { AgentAppearanceFields, AgentFolderFields, AgentNameFields } from './agent-form-fields'

/**
 * 「新建 Agent」与「编辑这个 Agent」共用的弹窗容器。
 *
 * 布局统一为：顶部实时图标颜色预览 + 主「名称」框 → 可折叠「多语言名称」→ 可选折叠「高级自定义 ID」→
 * 分类 / 附加区块 → 工作目录 → 调色盘与可展开搜索图标库 → 错误 → 底部操作栏。
 */
export function AgentFormDialog({
  advancedLabels,
  appearanceLabels,
  busy,
  busyLabel,
  canSubmit,
  cancelLabel,
  color,
  customId,
  description,
  deviceAdder,
  displayName,
  englishHelp,
  englishLabel,
  englishName,
  error,
  extra,
  folderLabels,
  i18nToggleLabel,
  icon,
  idPrefix,
  localizedNames,
  nameLabel,
  namePlaceholder,
  onAddFolder,
  onAutoTranslateLocale,
  onCancel,
  onChangeColor,
  onChangeCustomId,
  onChangeIcon,
  onClearAppearance,
  onDisplayNameChange,
  onEnglishNameChange,
  onLocalizedNameChange,
  onOpenChange,
  onRemoveFolder,
  onRetranslate,
  onSubmit,
  open,
  paths,
  preview,
  retranslateLabel,
  showCustomId = false,
  showFolders = true,
  submitLabel,
  title,
  translating,
  translatingLocale
}: {
  advancedLabels?: {
    customIdHelp?: string
    customIdLabel?: string
    customIdPlaceholder?: string
    toggle?: string
  }
  appearanceLabels: {
    clear: string
    customColor?: string
    hint?: string
    iconEmpty?: string
    iconSearchPlaceholder?: string
    label: string
    moreIcons?: string
  }
  busy: boolean
  busyLabel: string
  canSubmit: boolean
  cancelLabel: string
  color: string
  customId?: string
  description?: string
  deviceAdder?: ReactNode
  displayName: string
  englishHelp: string
  englishLabel: string
  englishName: string
  error?: null | string
  extra?: ReactNode
  folderLabels: { add: string; empty: string; hint?: string; label: string; primary: string; remove: string }
  i18nToggleLabel?: string
  icon: string
  idPrefix: string
  localizedNames?: Partial<Record<Locale, string>>
  nameLabel: string
  namePlaceholder?: string
  onAddFolder: () => void
  onAutoTranslateLocale?: (targetLocale: Locale) => void
  onCancel: () => void
  onChangeColor: (value: string) => void
  onChangeCustomId?: (value: string) => void
  onChangeIcon: (value: string) => void
  onClearAppearance: () => void
  onDisplayNameChange: (value: string) => void
  onEnglishNameChange: (value: string) => void
  onLocalizedNameChange?: (targetLocale: Locale, value: string) => void
  onOpenChange: (open: boolean) => void
  onRemoveFolder: (path: string) => void
  onRetranslate: () => void
  onSubmit: () => void
  open: boolean
  paths: string[]
  preview?: ReactNode
  retranslateLabel: string
  showCustomId?: boolean
  showFolders?: boolean
  submitLabel: string
  title: string
  translating: boolean
  translatingLocale?: Locale | null
}) {
  return (
    <Dialog
      onOpenChange={value => {
        if (!value && busy) {
          return
        }

        onOpenChange(value)
      }}
      open={open}
    >
      <DialogContent className="max-h-[88vh] max-w-xl overflow-y-auto" onInteractOutside={event => busy && event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <form
          className="grid gap-4"
          onSubmit={event => {
            event.preventDefault()

            if (!busy && canSubmit) {
              onSubmit()
            }
          }}
        >
          <AgentNameFields
            advancedCustomIdHelp={advancedLabels?.customIdHelp}
            advancedCustomIdLabel={advancedLabels?.customIdLabel}
            advancedCustomIdPlaceholder={advancedLabels?.customIdPlaceholder}
            advancedLabel={advancedLabels?.toggle}
            autoFocus
            color={color}
            customId={customId}
            displayName={displayName}
            englishHelp={englishHelp}
            englishLabel={englishLabel}
            englishName={englishName}
            i18nToggleLabel={i18nToggleLabel}
            icon={icon}
            idPrefix={idPrefix}
            localizedNames={localizedNames}
            nameLabel={nameLabel}
            namePlaceholder={namePlaceholder}
            onAutoTranslateLocale={onAutoTranslateLocale}
            onCustomIdChange={onChangeCustomId}
            onDisplayNameChange={onDisplayNameChange}
            onEnglishNameChange={onEnglishNameChange}
            onLocalizedNameChange={onLocalizedNameChange}
            onRetranslate={onRetranslate}
            retranslateLabel={retranslateLabel}
            showCustomId={showCustomId}
            translating={translating}
            translatingLocale={translatingLocale}
          />

          {extra}

          {showFolders && (
            <AgentFolderFields
              addLabel={folderLabels.add}
              deviceAdder={deviceAdder}
              emptyText={folderLabels.empty}
              hint={folderLabels.hint}
              label={folderLabels.label}
              onAdd={onAddFolder}
              onRemove={onRemoveFolder}
              paths={paths}
              primaryLabel={folderLabels.primary}
              removeLabel={folderLabels.remove}
            />
          )}

          <AgentAppearanceFields
            clearLabel={appearanceLabels.clear}
            color={color}
            customColorLabel={appearanceLabels.customColor}
            hint={appearanceLabels.hint}
            icon={icon}
            iconEmptyText={appearanceLabels.iconEmpty}
            iconSearchPlaceholder={appearanceLabels.iconSearchPlaceholder}
            label={appearanceLabels.label}
            moreIconsLabel={appearanceLabels.moreIcons}
            onChangeColor={onChangeColor}
            onChangeIcon={onChangeIcon}
            onClear={onClearAppearance}
            preview={preview}
          />

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button disabled={busy} onClick={onCancel} type="button" variant="ghost">
              {cancelLabel}
            </Button>
            <Button disabled={busy || !canSubmit} type="submit">
              {busy ? busyLabel : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
