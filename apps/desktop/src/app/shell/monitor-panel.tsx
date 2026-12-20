import type { ReactNode } from 'react'

import { Tip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/**
 * 对话卡右上角那一族（档案 / 待放行 / 写脑待批）的**唯一容器**。
 *
 * 用户 11-19 16:0x：「**我的重做UI不止是档案。是把对话卡右上角的东西的容器都统一用一个组件。
 * 就是我说的Qoder任务监控那样的。现在三个按钮一人一个样。关键是都很丑。**」
 *
 * **这一档把 Qoder 的「规格表」落成组件**（逐条实据与类名见
 * `Docs/tasks/qoder-monitor-spec-task.md` §2，来源是 Qoder 产物里的类名，不是印象）：
 *
 * | 部位 | Qoder 实据 | 本组件 |
 * | --- | --- | --- |
 * | 列宽 | `w-[280px]` | `MONITOR_WIDTH = 280` |
 * | 行 | `flex min-h-7 w-full items-center gap-2 rounded-md border-0 bg-transparent px-1 text-left !text-xs leading-4` ＋ hover `bg-fill-tertiary` | `MonitorRow` 逐字照抄（token 换成我们的 `--ui-row-hover-background`） |
 * | 图标 | `flex size-6 squircle-lg bg-fill-secondary text-text-secondary`，内 svg `size-3` | `MonitorIcon`：24px 方形底染 ＋ 内 svg 12px |
 * | 两栏 | label `text-text-secondary` ＋ value `text-text-tertiary`（`ml-auto` 右对齐） | `MonitorRow` 的 label / value |
 * | 分区标题 | `text-xs text-text-quaternary` | `MonitorSection` 的标题（**没有常驻折角**） |
 * | 间距 | 分区 `gap-4`、条目 `gap-1.5` | 容器 `gap-4`、段内 `gap-1.5` |
 * | 面板 | `flex max-h-[560px] min-h-0 flex-col` ＋ `scroll-fade-y` | `MONITOR_MAX_HEIGHT = 560` ＋ 上下渐隐遮罩 |
 * | 浮层 | `fixed z-[1000] w-[280px] rounded-lg border-border-tertiary bg-bg-container shadow-lg` | `MonitorPanel mode="float"` |
 * | 固定列 | `relative h-full min-h-0 shrink-0 overflow-hidden`（**aside 本体无 border**） | `MonitorPanel mode="column"`（**无描边**） |
 *
 * **为什么零描边**：Qoder 好看不是「没有边框」，是**所有零件同一把尺** ——
 * 靠三级字色 ＋ 6/16px 间距 ＋ hover 才出底色分层。描边一律不要。
 *
 * **新屏先找既成形状**：这一族以前有三套语言（档案走 `rail-kit`、待放行走 Popover、
 * 写脑待批又是个 Dialog），这一刀把它们收到这里；内容只写分区与行，壳不动。
 */

/** 列宽（对齐 Gemini 概览浮卡比例）。 */
export const MONITOR_WIDTH = 300
/** 浮层最大高。 */
export const MONITOR_MAX_HEIGHT = 600
/** 浮层与窗口的最小间距。 */
export const MONITOR_MARGIN = 16
/** 拖动时至少留这么多可见。 */
export const MONITOR_MIN_VISIBLE = 96

/**
 * 浮层壳 —— 对齐 Gemini 右侧「概览」浮卡质感：大圆角、轻盈淡边框、柔和扩散投影、干净白底。
 */
export const MONITOR_FLOAT_SHAPE = cn(
  'z-[1000] flex max-h-[600px] w-[300px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl',
  'border border-black/[0.06] bg-(--ui-bg-elevated) shadow-[0_6px_28px_rgba(0,0,0,0.08)] dark:border-white/[0.08]'
)

/** 固定列（占位兄弟列，保持清爽无厚重描边）。 */
export const MONITOR_COLUMN_SHAPE = 'relative flex h-full min-h-0 w-[300px] shrink-0 flex-col overflow-hidden'

/** 头（宽敞轻盈，对齐「概览」标题高度）。 */
const HEADER = 'flex h-11 shrink-0 items-center gap-2 px-4 pt-1'

/** 图标托：24px 圆角底染，内 svg 14px。 */
const ICON_CONTAINER =
  'flex size-6 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-secondary) text-(--ui-text-secondary) [&>svg]:size-3.5 [&>svg]:shrink-0'

/** 分区标题：清晰的主层级语义（对齐 Gemini 概览）。 */
const SECTION_TITLE = 'text-[12.5px] font-medium normal-case tracking-normal text-(--ui-text-primary)'

/** 容器体：舒朗分区间距，去掉生硬滚动遮罩。 */
const BODY = 'flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4 pt-2'

export type MonitorPanelMode = 'column' | 'float'

/**
 * 一个容器：固定列（占位兄弟列）或浮层（可拖、记位置）。
 *
 * `header` 是头的内容；`headerDragProps` 挂给**拖把手**（不是整个头）——
 * 头里还有按钮，落在按钮上不该启动拖动。
 */
export function MonitorPanel({
  bodyClassName,
  children,
  className,
  header,
  headerDragProps,
  mode = 'column',
  style,
  testId,
  topRow
}: {
  bodyClassName?: string
  children?: ReactNode
  className?: string
  header?: ReactNode
  headerDragProps?: Record<string, unknown>
  mode?: MonitorPanelMode
  style?: React.CSSProperties
  /** 根元素的 `data-testid`（拖动定位那类按名字找本体的用法要它）。 */
  testId?: string
  /** 头**上面**那一行（对话卡的顶栏那一行）。并排列用它把顶栏那道线接过去。 */
  topRow?: ReactNode
}) {
  return (
    <div
      className={cn(mode === 'float' ? MONITOR_FLOAT_SHAPE : MONITOR_COLUMN_SHAPE, className)}
      data-monitor-mode={mode}
      data-monitor-panel=""
      data-testid={testId}
      style={style}
    >
      {topRow}
      {header ? (
        <div className={HEADER} data-monitor-header="">
          {header}
        </div>
      ) : null}
      <div className={cn(BODY, bodyClassName)} data-monitor-body="">
        {children}
      </div>
    </div>
  )
}

/**
 * 顶栏那一行 —— **并排列不占它**（用户 11-19：「**这个组件的侧边栏形式，不应该占据顶栏。
 * 对话卡片的顶栏应该还是不变的。**」）。
 *
 * 这一列是对话卡的**兄弟列**，跟对话区一样从卡片顶端开始 ⇒ 顶栏那一行会被它占掉。
 * 口径是「顶栏不变」⇒ 这一列从顶栏**下一行**开始，并把顶栏那道线**接过去**
 * （同一条 `border-b`、同一色）—— 于是顶栏看着横跨整卡。
 *
 * 底色用 `--ui-chat-surface-background`：那是顶栏背后那一层的颜色 ⇒ 接缝看不出来。
 */
export function MonitorTopBarRow({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'h-(--card-header-height) shrink-0 border-b border-(--ui-stroke-tertiary)',
        'bg-(--ui-chat-surface-background)',
        className
      )}
      data-monitor-topbar-row=""
    />
  )
}

/** 头里那把拖把手（Qoder：`cursor-grab active:cursor-grabbing`）。 */
export function MonitorDragHandle({
  children,
  className,
  ...rest
}: {
  children?: ReactNode
  className?: string
} & Record<string, unknown>) {
  return (
    <span
      className={cn('flex cursor-grab items-center gap-2 active:cursor-grabbing', className)}
      data-monitor-drag-handle=""
      {...rest}
    >
      {children}
    </span>
  )
}

/** 头里的标题（Qoder 的头也是 12px 一档，不放大字）。 */
export function MonitorHeaderTitle({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn('min-w-0 truncate text-[13.5px] font-medium text-(--ui-text-primary)', className)} data-monitor-title="">
      {children}
    </span>
  )
}

/**
 * 一个分区：标题 ＋ 内容。
 *
 * 标题**没有常驻折角**（Qoder 的分区标题就是一行字）—— 折叠状态用**右侧那颗状态点**表达
 * （Qoder 的 `size-1.5 rounded-full bg-info`），点标题本身才切换。
 */
export function MonitorSection({
  children,
  className,
  collapsed = false,
  count,
  onToggle,
  title,
  trailing
}: {
  children?: ReactNode
  className?: string
  collapsed?: boolean
  count?: number
  onToggle?: () => void
  title: ReactNode
  trailing?: ReactNode
}) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-1.5', className)} data-monitor-section="">
      <div className="flex min-w-0 items-center gap-1.5">
        {onToggle ? (
          <button
            aria-expanded={!collapsed}
            className="flex min-w-0 items-center gap-1.5 text-left"
            data-monitor-section-toggle=""
            onClick={onToggle}
            type="button"
          >
            <span className={SECTION_TITLE}>{title}</span>
          </button>
        ) : (
          <span className={SECTION_TITLE}>{title}</span>
        )}
        {typeof count === 'number' && count > 0 ? (
          <span className="text-xs tabular-nums text-(--ui-text-quaternary)">{count}</span>
        ) : null}
        {trailing ? <span className="ml-auto flex shrink-0 items-center gap-1">{trailing}</span> : null}
        {collapsed ? (
          <span
            aria-hidden
            className={cn('size-1.5 shrink-0 rounded-full bg-(--ui-accent)', trailing && 'ml-auto')}
            data-monitor-collapsed-dot=""
          />
        ) : null}
      </div>
      {collapsed ? null : <div className="flex min-w-0 flex-col gap-1.5">{children}</div>}
    </section>
  )
}

/** 图标托：24px 方形底染，内 svg 12px（Qoder `TASK_MONITOR_ICON_CONTAINER_CLASS`）。 */
export function MonitorIcon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn(ICON_CONTAINER, className)} data-monitor-icon="">
      {children}
    </span>
  )
}

/**
 * **那一张卡的头**（用户 11-19 17:0x：这一族只留一张卡，头也是一份）。
 *
 * 头的四件东西：图标托 ＋ 标题 ＋ 角标那个数 ＋ 尾部动作（那一枚图钉）。
 *
 * **拖把手只裹住「图标 ＋ 标题」** —— 尾部的按钮自己要点得动，不该启动拖动
 * （Qoder 的浮层头 `h-9 cursor-grab`，图钉那一枚是另一个按钮）。
 *
 * **卡头里那枚矢量图标不再给了**（用户 11-19 22:0x：「**卡片里就不要显示哪个对应的
 * 矢量图标了，显示"档案"两个字就行了**」）⇒ `icon` 现在没人传；留着这个位是给
 * 别的用法留的（行里的图标托走的是 `MonitorIcon`，不是它）。
 */
export function MonitorCardHeader({
  count,
  dragProps,
  icon,
  title,
  trailing
}: {
  count?: number
  dragProps?: Record<string, unknown>
  icon?: ReactNode
  title: ReactNode
  trailing?: ReactNode
}) {
  const identity = (
    <>
      {icon ? <MonitorIcon>{icon}</MonitorIcon> : null}
      <MonitorHeaderTitle>{title}</MonitorHeaderTitle>
    </>
  )

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2" data-monitor-card-header="">
      {dragProps ? (
        <MonitorDragHandle className="min-w-0 flex-1" {...dragProps}>
          {identity}
        </MonitorDragHandle>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2">{identity}</span>
      )}
      {typeof count === 'number' && count > 0 ? (
        <span className="shrink-0 text-xs tabular-nums text-(--ui-text-tertiary)">{count}</span>
      ) : null}
      {trailing ? <span className="ml-auto flex shrink-0 items-center gap-1">{trailing}</span> : null}
    </div>
  )
}

/**
 * 一行：Qoder 的行是真身 —— 28px 高、6px 间距、圆角、**零描边**、hover 才出底色。
 *
 * `dense`（固定列那种窄形态）：Qoder 在固定形态下只留图标 ＋ 值，label 收进 tooltip
 * （`displayMode === "fixed"`）—— 这里用 `title` 兜住那个 tooltip。
 */
export function MonitorRow({
  actions,
  ariaPressed,
  children,
  className,
  dense = false,
  disabled = false,
  icon,
  label,
  onClick,
  title,
  value
}: {
  actions?: ReactNode
  /** 可点那一行的按下态（档案里的任务行「勾没勾」就靠它说）。 */
  ariaPressed?: boolean
  children?: ReactNode
  className?: string
  dense?: boolean
  /** 动作在飞的时候别让人再点一次（旧 `RailRow` 就有这一条，不能丢）。 */
  disabled?: boolean
  icon?: ReactNode
  label?: ReactNode
  onClick?: () => void
  /** 整行的悬浮说明（固定列那种窄形态的 label 收在这里）。 */
  title?: string
  value?: ReactNode
}) {
  const content = (
    <>
      {icon ? <MonitorIcon>{icon}</MonitorIcon> : null}
      {label !== undefined && label !== null ? (
        <Tip label={typeof label === 'string' ? label : ''} side="bottom">
          <span
            className={cn('min-w-0 truncate text-xs leading-4 text-(--ui-text-secondary)', dense && 'sr-only')}
          >
            {label}
          </span>
        </Tip>
      ) : null}
      {value !== undefined && value !== null ? (
        <span className="ml-auto min-w-0 truncate text-xs leading-4 text-(--ui-text-tertiary)">{value}</span>
      ) : null}
      {children}
      {actions ? <span className="ml-auto flex shrink-0 items-center gap-0.5">{actions}</span> : null}
    </>
  )

  const rowClass = cn(
    'flex min-h-7 w-full items-center gap-2 rounded-md border-0 bg-transparent px-1 text-left text-xs leading-4',
    'hover:bg-(--ui-row-hover-background)',
    disabled && 'opacity-50',
    className
  )

  if (onClick) {
    return (
      <Tip label={title ?? ''} side="bottom">
        <button
          aria-label={title}
          aria-pressed={ariaPressed}
          className={rowClass}
          data-monitor-row=""
          disabled={disabled}
          onClick={onClick}
          type="button"
        >
          {content}
        </button>
      </Tip>
    )
  }

  return (
    <Tip label={title ?? ''} side="bottom">
      <div className={rowClass} data-monitor-row="">
        {content}
      </div>
    </Tip>
  )
}

/** 空态 —— **一行破折号**（屏上纪律：空的那块就空着，不写「暂无…」）。 */
export function MonitorEmpty({ className }: { className?: string }) {
  return (
    <span className={cn('px-1 text-xs text-(--ui-text-quaternary)', className)} data-monitor-empty="">
      —
    </span>
  )
}
