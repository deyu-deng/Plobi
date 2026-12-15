import type { FC } from 'react'

import { quoteIntoComposer } from '@/app/chat/composer/composer-chips'
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button'
import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'

/**
 * 气泡上的「引用」入口（裁定 196 ④）：把这条消息**插成正文里的一枚 chip**，发送时
 * 带上 `reply_to`。图标按钮、无文案——同一把锤子挂在用户气泡/外部气泡/助手回复三处，
 * 复用 `TooltipIconButton` 以保证尺寸、悬浮态和提示气泡与其余操作键完全一致。
 */
export const QuoteButton: FC<{ id?: string; text: string; className?: string }> = ({
  id,
  text,
  className
}) => {
  const { t } = useI18n()

  if (!id || !text.trim()) {
    return null
  }

  const quoteSelectedText = () => {
    const selected = window.getSelection()?.toString().trim() ?? ''

    return selected && text.includes(selected) ? selected : text
  }

  return (
    <TooltipIconButton
      className={className}
      onClick={() => quoteIntoComposer(id, quoteSelectedText())}
      onPointerDown={event => {
        if (event.button === 0) {
          event.preventDefault()
        }
      }}
      tooltip={t.selectionToolbar.quote}
    >
      <Codicon name="comment" size="0.875rem" />
    </TooltipIconButton>
  )
}
