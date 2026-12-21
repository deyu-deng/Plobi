/**
 * Agenda timeline (U3, spec §3.3) — the conductor right rail's day view (R-009 / R-020 / R-031.1).
 *
 * Rendered as a **vertical day axis**: hour ticks from 08:00 to 23:00 (widened
 * when the day holds anything outside that window). Each block sits between
 * its `start_at` and `end_at`; side-by-side overlaps (裁定 31.1 / 36.2, "苹果
 * 那种") get their own column — across ALL lanes, not per lane — so two
 * colliding events sit next to each other instead of stacking as two
 * translucent layers. Open-ended blocks stay
 * honest — a full-width line at that instant, never a fabricated hour.
 * Today's axis also draws a "now" line at the local clock.
 *
 * Layout math lives in `./timeline-layout` (pure, unit-tested); this file only
 * renders.
 */

import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react'

import { PanelSectionLabel } from '@/app/overlays/panel'
import { currentI18nLocale, useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { setAgendaEventCompleted } from '@/plobi'
import { upsertAgendaEvent } from '@/store/agenda'
import type { AgendaAvoidWindow, AgendaEvent } from '@/types/plobi'

import { NowLine, nowMinutesOfDay } from '../../agenda/timeline/now-line'
import {
  detailRowsForHeight,
  detailRowsOf,
  emptyDay,
  HOUR_HEIGHT,
  LABEL_GUTTER_FRACTION,
  LANE_INSET_PX,
  layoutDay,
  type TimelineAvoidBand,
  type TimelineBlock,
  type TimelineDay
} from '../../agenda/timeline/timeline-layout'

import {
  type RailDay,
  shiftDateKey,
  useAgendaRailDay,
  useAgendaRailWeekCounts,
  weekKeysOf
} from './use-agenda-timeline'

function localDateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function padHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/**
 * 抬头上那串「几号 · 星期几」。Apple 日历那一族的抬头不只有"今天"——光看
 * 「今天／明天」分不清这一轴是几号，跨零点尤其看不出来。跟着界面语言走，
 * 不自己写死四种语言的星期名。
 */
function dateHeadingOf(dayKey: string): string {
  const date = new Date(`${dayKey}T00:00:00`)

  if (Number.isNaN(date.getTime())) {
    return dayKey
  }

  return new Intl.DateTimeFormat(currentI18nLocale(), {
    day: '2-digit',
    month: '2-digit',
    weekday: 'short'
  }).format(date)
}

/**
 * Skin for one block: solid border, tinted by status / overlap. Only existing
 * UI vars, no new design language.
 */
function blockBorderClass(block: TimelineBlock): string {
  if (block.overlaps) {
    return 'border-amber-500/70 bg-amber-500/10'
  }

  if (block.status === 'pending') {
    return 'border-amber-500/50 bg-amber-500/10'
  }

  if (block.status === 'cancelled') {
    return 'border-border/60 bg-muted/40 opacity-70'
  }

  return 'border-emerald-600/40 bg-emerald-500/5'
}

/**
 * 「现在」那一根线（裁定 40 的 accent 条 ＋ 前头那颗点）。
 *
 * 形状在 `./now-line` 里（全屏日历那一张也用它），这一份只管**钟**：
 * 自带秒针，每秒把当下换算成带小数的分钟，位置也跟着换成小数像素——
 * 于是它连续爬，而不是每分钟跳一格、或者干脆停在某次重渲染那一刻。
 */
function TodayNowLine({ day }: { day: TimelineDay }) {
  const [nowMinutes, setNowMinutes] = useState(() => nowMinutesOfDay(new Date()))

  useEffect(() => {
    const id = window.setInterval(() => setNowMinutes(nowMinutesOfDay(new Date())), 1000)

    return () => window.clearInterval(id)
  }, [])

  const topPx = ((nowMinutes - day.spanStartMinutes) / 60) * HOUR_HEIGHT
  const onAxis = nowMinutes >= day.spanStartMinutes && nowMinutes <= day.spanEndMinutes

  if (!onAxis) {
    return null
  }

  return <NowLine testId="timeline-now" topPx={topPx} />
}

function DayAxis({
  avoidBands,
  containerRef,
  day,
  isToday,
  label,
  onSelectEvent,
  pendingLabel
}: {
  avoidBands: TimelineAvoidBand[]
  /** Forwarded so the scroll-into-view effect can target a single axis. */
  containerRef?: (node: HTMLDivElement | null) => void
  day: TimelineDay
  /** 今天这一轴才画「现在」那一根线（裁定 36.2）。 */
  isToday?: boolean
  label: string
  /** 点块＝在右栏换成这条日程的详情页（用户 10-31）。给的是整条事件，不是一个
   *  id：别的日子那根轴上的行不在共享 store 里，按 id 回头找会找不到。 */
  onSelectEvent?: (event: AgendaEvent) => void
  pendingLabel: string
}) {
  const axisLeftFraction = LABEL_GUTTER_FRACTION

  return (
    <div
      className="flex flex-col gap-1"
      data-testid={`timeline-day-${day.key}`}
      ref={containerRef}
    >
      <div className="flex items-baseline justify-between gap-2">
        <PanelSectionLabel>{label}</PanelSectionLabel>
        <span
          className="shrink-0 tabular-nums text-[0.62rem] text-(--ui-text-tertiary)"
          data-testid={`timeline-date-${day.key}`}
        >
          {dateHeadingOf(day.key)}
        </span>
      </div>
      <div className="relative" style={{ height: day.totalHeightPx }}>
        {day.hours.map(hour => (
          // 这一行的高度是 0：它只是个「整点」的锚。发丝线与刻度字都挂在它的原点上
          // （`items-center` 一次居中），于是发丝线落在**整点那一刻**的像素上，
          // 与日程块、"现在"那一根线同一套映射——整点时三者压成一条线。
          <div
            className="pointer-events-none absolute inset-x-0 flex h-0 items-center gap-1.5"
            data-testid={`timeline-tick-${hour}`}
            key={hour}
            style={{ top: ((hour * 60 - day.spanStartMinutes) / 60) * HOUR_HEIGHT }}
          >
            <span className="w-9 shrink-0 tabular-nums text-[0.62rem] text-(--ui-text-tertiary)">
              {padHour(hour)}
            </span>
            <span className="h-px flex-1 bg-border/60" />
          </div>
        ))}

        {isToday ? <TodayNowLine day={day} /> : null}

        {avoidBands.map((band, index) => (
          // Faint full-width bands behind blocks; no title, no interaction.
          // Same top/height pipeline as the blocks, no column math.
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 z-0 h-2 rounded-sm bg-(--ui-accent)/8"
            data-testid={`timeline-avoid-${index}`}
            key={`avoid-${index}-${band.topPx}`}
            style={{ top: band.topPx, height: band.heightPx }}
          />
        ))}

        {day.blocks.map((block, index) => {
          // Side-by-side: each block takes `widthFraction` (always `1 / N`
          // where N is the columnCount for this block's lane) of the axis
          // content area. The left edge sits at the column boundary, never
          // an arbitrary pixel offset.
          const axisLeftPct = axisLeftFraction * 100
          const widthPct = day.axisContentFraction * block.widthFraction * 100
          const leftPct = axisLeftPct + block.column * widthPct
          const widthPx = `calc(${widthPct}% - ${LANE_INSET_PX}px)`
          const leftPx = `calc(${leftPct}% + ${LANE_INSET_PX}px)`
          // 只有带事件源的行才点得开（作息带之类没有行可开）。
          const selectable = Boolean(onSelectEvent && block.source)

          const openDetail = () => {
            if (block.source) {
              onSelectEvent?.(block.source)
            }
          }

          const onKeyDownDetail = (keyEvent: ReactKeyboardEvent) => {
            if (keyEvent.key === 'Enter' || keyEvent.key === ' ') {
              keyEvent.preventDefault()
              openDetail()
            }
          }

          if (block.openEnded) {
            const isDone = block.status === 'done'
            const eventSource = block.source

            const handleToggleDone = (clickEvent: ReactMouseEvent) => {
              clickEvent.stopPropagation()

              if (!eventSource?.id) {
                return
              }

              void setAgendaEventCompleted(eventSource.id, !isDone)
                .then(updated => upsertAgendaEvent(updated))
                .catch(() => {})
            }

            // 没有结束时间＝那一刻，不是一段。画成**横贯当天的一条 DDL 线**：
            // 左端圆形端点可点击，点击标记完成，由红变绿且不消失。
            return (
              <div
                className={cn(
                  'absolute inset-x-0 z-20 flex -translate-y-1/2 items-center gap-1.5',
                  selectable && 'cursor-pointer rounded-sm hover:bg-(--ui-accent)/8'
                )}
                data-done={isDone ? 'true' : 'false'}
                data-open-ended="true"
                data-testid={`timeline-block-${block.id ?? `deadline-${index}`}`}
                key={block.id ?? `deadline-${index}-${block.startMinutes}`}
                onClick={selectable ? openDetail : undefined}
                onKeyDown={selectable ? onKeyDownDetail : undefined}
                role={selectable ? 'button' : undefined}
                style={{ top: block.topPx }}
                tabIndex={selectable ? 0 : undefined}
              >
                <span
                  className={cn(
                    'w-9 shrink-0 tabular-nums text-[0.62rem] transition-colors',
                    isDone ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                  )}
                >
                  {clockOf(block.source && 'start_at' in block.source ? block.source.start_at : '')}
                </span>
                <button
                  aria-label={isDone ? `取消完成 ${block.title}` : `标记完成 ${block.title}`}
                  aria-pressed={isDone}
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                    isDone
                      ? 'border-emerald-500 bg-emerald-500 text-white hover:bg-emerald-600'
                      : 'border-red-500 bg-background hover:bg-red-500/15'
                  )}
                  data-testid={`timeline-ddl-toggle-${block.id ?? `deadline-${index}`}`}
                  onClick={handleToggleDone}
                  title={isDone ? '点击恢复未完成' : '点击标记完成'}
                  type="button"
                >
                  {isDone ? (
                    <svg aria-hidden="true" className="size-2.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} viewBox="0 0 12 12">
                      <path d="M2 6.5 4.7 9 10 3.5" />
                    </svg>
                  ) : null}
                </button>
                <span
                  className={cn(
                    'min-w-0 max-w-[42%] truncate text-[0.72rem] font-medium transition-colors',
                    isDone ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'
                  )}
                >
                  {block.title}
                </span>
                {block.status === 'pending' ? (
                  <span className="shrink-0 text-[0.62rem] text-amber-600/90">{pendingLabel}</span>
                ) : null}
                <span
                  className={cn(
                    'h-[1.5px] min-w-0 flex-1 transition-colors',
                    isDone ? 'bg-emerald-500/75' : 'bg-red-500/75'
                  )}
                />
              </div>
            )
          }

          const extraRows = detailRowsOf(block, detailRowsForHeight(block.heightPx))

          return (
            <div
              className={cn(
                'absolute z-10 overflow-hidden rounded-md border px-1.5 py-0.5',
                blockBorderClass(block),
                selectable && 'cursor-pointer hover:border-(--ui-accent)/60'
              )}
              data-clipped-end={block.clippedEnd ? 'true' : undefined}
              data-clipped-start={block.clippedStart ? 'true' : undefined}
              data-overlap={block.overlaps ? 'true' : undefined}
              data-testid={`timeline-block-${block.id ?? `block-${index}`}`}
              key={block.id ?? `block-${index}-${block.startMinutes}`}
              onClick={selectable ? openDetail : undefined}
              onKeyDown={selectable ? onKeyDownDetail : undefined}
              role={selectable ? 'button' : undefined}
              style={{
                // `top: auto` (the default for an absolutely positioned box)
                // pins every block to the container top — the "everything
                // stacked at 06:00" bug. Always place by the computed offset.
                top: block.topPx,
                // 该多长就多长：短会就是窄的一条，不为了塞字放大它。
                height: block.heightPx,
                left: leftPx,
                width: widthPx
              }}
              tabIndex={selectable ? 0 : undefined}
            >
              <div className="flex min-w-0 items-center gap-1">
                <span className="shrink-0 tabular-nums text-[0.62rem] text-(--ui-text-tertiary)">
                  {clockOf(block.source && 'start_at' in block.source ? block.source.start_at : '')}
                  {block.endClock ? `–${block.endClock}` : ''}
                </span>
                {block.status === 'pending' ? (
                  <span className="shrink-0 text-[0.62rem] text-amber-600/90">{pendingLabel}</span>
                ) : null}
                <span className="min-w-0 truncate text-[0.72rem] text-foreground/90">{block.title}</span>
              </div>
              {extraRows.map((row, rowIndex) => (
                <span
                  className="flex min-w-0 items-center gap-1 leading-4 text-[0.6rem] text-(--ui-text-tertiary)"
                  key={`${row.kind}-${rowIndex}`}
                >
                  {row.kind === 'detail' ? (
                    <span className="size-1.5 shrink-0 rounded-[1px] border border-current opacity-70" />
                  ) : null}
                  <span className="min-w-0 truncate">{row.text}</span>
                </span>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Timeline({
  avoidWindows,
  events,
  onSelectEvent
}: {
  /** Confirmed avoid windows keyed by day (rendered as faint bands). */
  avoidWindows?: AgendaAvoidWindow[]
  events: AgendaEvent[]
  /**
   * 点块 → 右栏换成这条日程的详情页（用户 10-31）。不给就是只读轴。
   * 传整条事件：选中别的日子时那一行不在共享 store 里，按 id 回头找会落空。
   */
  onSelectEvent?: (event: AgendaEvent) => void
}) {
  const { t } = useI18n()
  const todayKey = localDateKey(new Date())
  const tomorrowDate = new Date()
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrowKey = localDateKey(tomorrowDate)
  const todayAxisRef = useRef<HTMLDivElement | null>(null)

  // 裁定 40: scroll today into view when the rail first mounts (or when the
  // user lands on a date that is NOT today), so the "now" line lands in the
  // visible band of the right rail. Avoids the previous behaviour where
  // overflow-y-auto on a tall axis left the rail anchored at the top and
  // the now line off-screen below noon.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }

    const axis = todayAxisRef.current

    if (!axis) {
      return
    }

    const scroller = closestScrollableAncestor(axis)

    if (!scroller) {
      // No scrollable parent → caller is showing the whole axis inline,
      // nothing to do.
      return
    }

    const axisRect = axis.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()

    if (axisRect.top >= scrollerRect.top && axisRect.bottom <= scrollerRect.bottom) {
      return
    }

    const offsetWithinScroller = axisRect.top - scrollerRect.top + scroller.scrollTop
    // Centre the axis vertically inside the scroller; the rail is narrow
    // enough that "top of axis at scrollTop" works equally well.
    scroller.scrollTop = Math.max(0, offsetWithinScroller - 16)
  }, [todayKey])

  // Defensive dedupe: any upstream layer that appends the same event twice
  // (e.g. a day window overlapping the all-events window) would otherwise make
  // `layoutDay` greedy-split the duplicate into its own column, so the same
  // class would render at half-width on the right of its real column
  // (WP-AXIS-INSIGHT). We dedupe by id when present, and by
  // `(start_at, title)` for id-less rows (avoid windows).
  // The first occurrence wins; ordering is preserved.
  function dedupe<T extends { id?: null | string; start_at: string; title?: string }>(rows: T[]): T[] {
    const seenIds = new Set<string>()
    const seenStart = new Set<string>()
    const out: T[] = []

    for (const row of rows) {
      if (row.id) {
        if (seenIds.has(row.id)) {
          continue
        }

        seenIds.add(row.id)
      } else {
        const key = `${row.start_at}|${row.title ?? ''}`

        if (seenStart.has(key)) {
          continue
        }

        seenStart.add(key)
      }

      out.push(row)
    }

    return out
  }

  // 一屏只画一天（WP-AGENDA-RAIL-APPLE）：抬头那一周就是换天的入口，
  // 左右箭头换的是**同一星期几的上一周／下一周**。
  const [selected, setSelected] = useState(todayKey)

  const seed: RailDay = useMemo(
    () => ({
      avoidWindows: dedupe(avoidWindows ?? []),
      events: dedupe(events)
    }),
    [events, avoidWindows]
  )

  const rail = useAgendaRailDay(selected, seed, [todayKey, tomorrowKey])
  const weekCounts = useAgendaRailWeekCounts(selected, rail.events)
  const week = weekKeysOf(selected)

  const day = useMemo(
    () => layoutDay(rail.events, selected, rail.avoidWindows) ?? emptyDay(selected),
    [rail, selected]
  )

  return (
    <div className="flex flex-col gap-3 px-1">
      <WeekStrip
        onSelect={setSelected}
        onShiftWeek={delta => setSelected(current => shiftDateKey(current, delta))}
        selected={selected}
        todayKey={todayKey}
        week={week}
        weekCounts={weekCounts}
      />

      {day.blocks.length === 0 ? (
        <p className="px-2 py-1 text-[0.72rem] text-(--ui-text-tertiary)" data-testid="timeline-empty">
          {t.console.timeline.emptyDesc}
        </p>
      ) : null}

      <DayAxis
        avoidBands={day.avoidBands ?? []}
        containerRef={node => {
          todayAxisRef.current = node
        }}
        day={day}
        isToday={selected === todayKey}
        label={
          selected === todayKey
            ? t.console.timeline.today
            : selected === tomorrowKey
              ? t.console.timeline.tomorrow
              : selected
        }
        onSelectEvent={onSelectEvent}
        pendingLabel={t.console.timeline.pending}
      />
    </div>
  )
}

const WEEKDAY_NARROW = ['日', '一', '二', '三', '四', '五', '六']

function weekdayNarrow(index: number): string {
  try {
    // 2024-01-07 是周日，按 index 推到对应那天；跟着界面语言走，不写死四语。
    return new Intl.DateTimeFormat(currentI18nLocale(), { weekday: 'narrow' }).format(
      new Date(2024, 0, 7 + index)
    )
  } catch {
    return WEEKDAY_NARROW[index]
  }
}

function ChevronButton({
  direction,
  label,
  onClick
}: {
  direction: 'left' | 'right'
  label: string
  onClick: () => void
}) {
  return (
    <button
      aria-label={label}
      className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-(--ui-text-secondary) hover:bg-(--ui-accent)/10"
      data-testid={`timeline-week-${direction}`}
      onClick={onClick}
      title={label}
      type="button"
    >
      <svg aria-hidden="true" className="size-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} viewBox="0 0 16 16">
        {direction === 'left' ? <path d="M10 3 5 8l5 5" /> : <path d="M6 3l5 5-5 5" />}
      </svg>
    </button>
  )
}

/**
 * 抬头那一周：号码就是日期，下面那几点就是"那天有没有事"。
 * 选中的那天填 accent 圆底，今天没被选中时留一圈描边——不写「今天」两个字也认得出。
 */
function WeekStrip({
  onShiftWeek,
  onSelect,
  selected,
  todayKey,
  week,
  weekCounts
}: {
  onShiftWeek: (deltaDays: number) => void
  onSelect: (dateKey: string) => void
  selected: string
  todayKey: string
  week: string[]
  weekCounts: Record<string, number>
}) {
  const todayIndex = new Date(`${todayKey}T00:00:00`).getDay()

  return (
    <div className="flex items-center gap-1 overflow-hidden">
      <ChevronButton direction="left" label={shiftDateKey(selected, -7)} onClick={() => onShiftWeek(-7)} />

      <div className="grid min-w-0 flex-1 grid-cols-7 items-start">
        {week.map((key, index) => {
          const active = key === selected
          const isToday = key === todayKey
          const count = weekCounts[key] ?? 0

          return (
            <button
              className="flex w-full min-w-0 flex-col items-center gap-1 rounded-md py-0.5 hover:bg-(--ui-accent)/8"
              data-testid={`timeline-day-cell-${key}`}
              key={key}
              onClick={() => onSelect(key)}
              title={key}
              type="button"
            >
              <span
                className={cn(
                  'text-[0.6rem] leading-none',
                  index === todayIndex ? 'text-foreground/90' : 'text-(--ui-text-tertiary)'
                )}
              >
                {weekdayNarrow(index)}
              </span>
              <span
                className={cn(
                  'flex size-6 max-w-full items-center justify-center rounded-full text-[0.78rem] tabular-nums',
                  active
                    ? 'bg-(--ui-accent) font-semibold text-white'
                    : count === 0
                      ? 'text-(--ui-text-quaternary)'
                      : 'text-foreground/90',
                  isToday && !active && 'ring-1 ring-(--ui-accent)'
                )}
              >
                {Number(key.slice(8, 10))}
              </span>
              <span className="flex h-1 items-center gap-0.5">
                {Array.from({ length: Math.min(count, 3) }, (_, dot) => (
                  <span
                    className={cn('size-[3px] rounded-full', active ? 'bg-white/80' : 'bg-(--ui-accent)')}
                    key={dot}
                  />
                ))}
              </span>
            </button>
          )
        })}
      </div>

      <ChevronButton direction="right" label={shiftDateKey(selected, 7)} onClick={() => onShiftWeek(7)} />
    </div>
  )
}

function clockOf(iso: string): string {
  return iso && iso.length >= 16 ? iso.slice(11, 16) : iso
}

/**
 * Walk up to the nearest ancestor whose computed `overflow-y` is auto / scroll
 * / overlay. The right rail sits inside multiple nested Pane shells; querying
 * the inline container alone would miss the parent scroller that actually
 * moves when the user scrolls.
 */
function closestScrollableAncestor(node: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = node.parentElement

  while (current && current !== document.body) {
    const overflow = window.getComputedStyle(current).overflowY

    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') {
      return current
    }

    current = current.parentElement
  }

  return null
}
