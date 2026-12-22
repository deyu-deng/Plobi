import { type FC, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** 一张气泡最宽多少——所有消息同一把尺。 */
export const MESSAGE_MAX_WIDTH = 'max-w-[min(86%,44rem)]'

/** 统一气泡表面：圆角 / 描边 / 内边距 / 字号行高。底色按发送方决定。 */
export const MESSAGE_SURFACE =
  'rounded-xl border border-border/65 px-3 py-2 text-left text-[length:var(--conversation-text-font-size)] leading-(--dt-line-height) text-foreground/95'

/** 主人自己的消息（右、强调色）。 */
export const OWNER_BUBBLE = cn(MESSAGE_SURFACE, 'bg-(--dt-user-bubble)')

/** 外部发来的消息（右、中性色）。 */
export const EXTERNAL_BUBBLE = cn(MESSAGE_SURFACE, 'bg-(--ui-chat-surface-background)')

/** 当前 Agent 的回复（左、中性气泡，与外部消息镜像）。 */
export const ASSISTANT_BUBBLE = cn(
  MESSAGE_SURFACE,
  'w-full wrap-anywhere min-w-0 max-w-full overflow-hidden text-pretty bg-(--ui-chat-surface-background) text-foreground'
)

/** 抬头头像样式，两侧共用。 */
export const MESSAGE_AVATAR =
  'grid size-5 shrink-0 place-items-center rounded-full border border-(--ui-stroke-tertiary) bg-(--ui-chat-surface-background) text-[10px] font-medium text-(--ui-text-secondary)'

/** 抬头名称样式，两侧共用。 */
export const MESSAGE_BYLINE = 'px-0.5 text-[11px] leading-none text-(--ui-text-tertiary)'

export interface MessageRowProps {
  /** `start` = 当前 Agent 回复（左）；`end` = 外部发来或用户消息（右，镜像）。 */
  side: 'start' | 'end'
  /** 抬头中的头像元素（与 `byline` 处于同一行，位于气泡上方）。 */
  avatar?: ReactNode
  /** 抬头中的名字/来源标签（与 `avatar` 处于同一行，位于气泡上方）。 */
  byline?: ReactNode
  /** 气泡本体。 */
  bubble: ReactNode
  /** 气泡下方的动作行。 */
  actions?: ReactNode
  /** 气泡容器下方的附属内容（如分支选择器）。 */
  below?: ReactNode
  /** 外层抬头行的 `data-slot`。 */
  headerSlot?: string
  className?: string
  innerClassName?: string
}

/**
 * 外部消息、主人消息与当前 Agent 回复共用的镜像消息组件。
 *
 * 布局约定：
 * - `side="start"`：`[头像] [名字]` 左对齐 → 气泡左对齐 → 动作行左对齐；
 * - `side="end"`：`[名字] [头像]` 右对齐（镜像） → 气泡右对齐 → 动作行右对齐。
 */
export const MessageRow: FC<MessageRowProps> = ({
  side,
  avatar,
  byline,
  bubble,
  actions,
  below,
  headerSlot,
  className,
  innerClassName
}) => {
  const isEnd = side === 'end'
  const hasHeader = Boolean(avatar || byline)

  return (
    <div
      className={cn(
        'flex w-full min-w-0 flex-col',
        isEnd ? 'items-end' : 'items-start',
        className
      )}
    >
      <div
        className={cn(
          'flex min-w-0 flex-col gap-0',
          MESSAGE_MAX_WIDTH,
          isEnd ? 'items-end' : 'items-start',
          innerClassName
        )}
      >
        {hasHeader ? (
          <div
            className={cn(
              'flex w-full items-center gap-1.5 pb-1',
              isEnd ? 'justify-end' : 'justify-start'
            )}
            data-slot={headerSlot}
          >
            {isEnd ? (
              <>
                {byline}
                {avatar}
              </>
            ) : (
              <>
                {avatar}
                {byline}
              </>
            )}
          </div>
        ) : null}
        {bubble}
        {actions}
        {below}
      </div>
    </div>
  )
}
