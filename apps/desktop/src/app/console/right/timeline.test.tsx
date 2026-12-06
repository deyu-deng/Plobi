import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgendaEvent } from '@/types/plobi'

import { Timeline } from './timeline'
import { shouldRefreshAgendaOnBusyChange } from './use-agenda-timeline'

// Local (not UTC) YYYY-MM-DD: the rail keys days in local time, so
// `toISOString()` shifts the key back a day for UTC+8 users before 08:00
// and made the "today" fixtures land on yesterday.
function localKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${date.getFullYear()}-${month}-${day}`
}

function event(id: string, startAt: string, overrides: Partial<AgendaEvent> = {}): AgendaEvent {
  const now = '2026-08-30T00:00:00Z'

  return {
    confirm_seq: null,
    created_at: now,
    end_at: null,
    id,
    kind: 'task',
    source: 'manual',
    start_at: startAt,
    status: 'confirmed',
    title: `event-${id}`,
    updated_at: now,
    ...overrides
  }
}

function dateAt(offsetDays: number, hour: number): string {
  return dateAtTime(offsetDays, `${String(hour).padStart(2, '0')}:00`)
}

function dateAtTime(offsetDays: number, clock: string): string {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)

  const pad = (value: number) => String(value).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${clock}:00`
}

function styleOf(testId: string): string {
  return screen.getByTestId(testId).getAttribute('style') ?? ''
}

function topPxOf(testId: string): number {
  return Number((styleOf(testId).match(/top:\s*(-?\d+(?:\.\d+)?)px/) ?? [undefined, 'NaN'])[1])
}

function leftPctOf(testId: string): number {
  return Number((styleOf(testId).match(/left:\s*calc\((\d+(?:\.\d+)?)%/) ?? [undefined, 'NaN'])[1])
}

describe('Timeline (day axis)', () => {
  afterEach(() => {
    cleanup()
  })

  it('moves the arrows a whole week, to the same weekday', () => {
    render(<Timeline events={[event('a', dateAt(0, 9))]} />)

    const nextWeek = dateAt(7, 9).slice(0, 10)
    const today = dateAt(0, 9).slice(0, 10)

    fireEvent.click(screen.getByTestId('timeline-week-right'))

    // 轴换到「下一周的同一天」，抬头那一周也跟着换成那一周。
    expect(screen.getByTestId(`timeline-day-${nextWeek}`)).toBeTruthy()
    expect(screen.getByTestId(`timeline-day-cell-${nextWeek}`)).toBeTruthy()

    fireEvent.click(screen.getByTestId('timeline-week-left'))

    expect(screen.getByTestId(`timeline-day-${today}`)).toBeTruthy()
  })

  it('keeps the whole-day axis and says the day is empty when it has nothing', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 9, 0, 0))
      render(<Timeline events={[]} />)

      // 一屏只画选中的那一天：没安排也照旧给 00:00–24:00 的刻度 + 一句空提示。
      expect(screen.getByTestId('timeline-day-2026-09-16')).toBeTruthy()
      expect(screen.getByTestId('timeline-empty')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('paints only the selected day, and the week strip switches which one', () => {
    // 把钟钉在周三：周条只画一周，「明天」得落在同一周里才有那一格可点。
    // 钉在周六时明天就是下周周日——周条上没有它，这条判据与产品行为无关，
    // 却会随日期变红（日期一变就红的测试不算判据，Code/AGENTS.md §0.3）。
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 10, 0, 0))
      render(<Timeline events={[event('a', dateAt(0, 9)), event('b', dateAt(1, 14))]} />)

      const tomorrow = dateAt(1, 14).slice(0, 10)

      // 明天那条不再堆在同一屏里。
      expect(screen.getByText('event-a')).toBeTruthy()
      expect(screen.queryByText('event-b')).toBeNull()

      fireEvent.click(screen.getByTestId(`timeline-day-cell-${tomorrow}`))

      expect(screen.getByText('event-b')).toBeTruthy()
      expect(screen.queryByText('event-a')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('draws the whole-day 00:00–23:00 hour axis on each day', () => {
    render(<Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)

    // Today + tomorrow both render an axis, so tick labels repeat per day.
    expect(screen.getAllByText('00:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('23:00').length).toBeGreaterThan(0)
  })

  it('puts the date and the weekday next to the 今天／明天 label', () => {
    const todayKey = dateAtTime(0, '00:00').slice(0, 10)

    render(<Timeline events={[event('h', dateAt(0, 9), { end_at: dateAt(0, 10) })]} />)

    // 光「今天／明天」分不清这一轴是几号，跨零点尤其看不出来（Apple 日历的抬头带着日期）。
    const heading = screen.getByTestId(`timeline-date-${todayKey}`)

    expect(heading.textContent).toMatch(/\d/)
    expect(heading.textContent).not.toBe(todayKey)
  })

  it('prints the start–end span on the block', () => {
    render(<Timeline events={[event('s', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)

    expect(screen.getByText('09:00–11:00')).toBeTruthy()
  })

  it('draws an entry with no end as one line across the day, not a block', () => {
    render(<Timeline events={[event('o', dateAt(0, 9))]} />)

    const line = screen.getByTestId('timeline-block-o')

    // 用户 2026-10-21：deadline 应该就是一条线。它不再是那块压着别人的 22px 矩形。
    expect(line.getAttribute('data-open-ended')).toBe('true')
    expect(line.textContent).toContain('event-o')
    expect(line.textContent).not.toContain('no end time')
  })

  it('keeps the pending tag on pending entries', () => {
    render(<Timeline events={[event('p', dateAt(0, 10), { status: 'pending' })]} />)

    expect(screen.getByText('pending')).toBeTruthy()
    expect(screen.getByText('event-p')).toBeTruthy()
  })

  it('renders side-by-side overlaps as different columns with a warning border', () => {
    render(
      <Timeline
        events={[
          event('left', dateAt(0, 14), { end_at: dateAt(0, 16) }),
          event('right', dateAt(0, 15), { end_at: dateAt(0, 17) })
        ]}
      />
    )

    const blocks = screen.getAllByTestId(/^timeline-block-/)
    const leftStyle = blocks.find(node => node.getAttribute('data-testid') === 'timeline-block-left')?.getAttribute('style') ?? ''
    const rightStyle = blocks.find(node => node.getAttribute('data-testid') === 'timeline-block-right')?.getAttribute('style') ?? ''

    // 裁定 31.1: each block must take only half of the axis content area so
    // the two collisions never overlap each other (the previous 10px nudge
    // hid the second block under the first).
    expect(leftStyle).toMatch(/width:\s*calc\(41%/)
    expect(rightStyle).toMatch(/width:\s*calc\(41%/)
    const leftLeft = Number((leftStyle.match(/left:\s*calc\((\d+(?:\.\d+)?)%/) ?? [undefined, '0'])[1])
    const rightLeft = Number((rightStyle.match(/left:\s*calc\((\d+(?:\.\d+)?)%/) ?? [undefined, '0'])[1])

    expect(rightLeft).toBeGreaterThan(leftLeft)
    expect(screen.getAllByTestId('timeline-block-left')[0].getAttribute('data-overlap')).toBe('true')
    expect(screen.getAllByTestId('timeline-block-right')[0].getAttribute('data-overlap')).toBe('true')
  })

  it('places a block on its own clock tick, not at the axis top (裁定 32.1)', () => {
    render(<Timeline events={[event('evening', dateAtTime(0, '18:30'), { end_at: dateAtTime(0, '22:30') })]} />)

    // 轴从 00:00 起：18:30 = 第 18.5 格 × 44px。
    const top = topPxOf('timeline-block-evening')

    expect(top).toBe(814)
    expect(top).toBeGreaterThan(0)
    expect(styleOf('timeline-block-evening')).toMatch(/top:\s*814px/)
  })

  it('keeps a morning block above an evening block instead of stacking both at the top', () => {
    render(
      <Timeline
        events={[
          event('morning', dateAtTime(0, '09:00'), { end_at: dateAtTime(0, '10:00') }),
          event('evening', dateAtTime(0, '18:30'), { end_at: dateAtTime(0, '22:30') })
        ]}
      />
    )

    expect(topPxOf('timeline-block-morning')).toBe(396)
    expect(topPxOf('timeline-block-evening')).toBe(814)
  })

  it('marks only the colliding events as overlapping', () => {
    render(
      <Timeline
        events={[
          event('morning', dateAt(0, 9), { end_at: dateAt(0, 10) }),
          event('left', dateAt(0, 14), { end_at: dateAt(0, 16) }),
          event('right', dateAt(0, 15), { end_at: dateAt(0, 17) })
        ]}
      />
    )

    expect(screen.getByTestId('timeline-block-morning').getAttribute('data-overlap')).toBeNull()
    expect(screen.getByTestId('timeline-block-left').getAttribute('data-overlap')).toBe('true')
    expect(screen.getByTestId('timeline-block-right').getAttribute('data-overlap')).toBe('true')
  })

  it('draws the "now" line on today only, exactly on the current clock mark (裁定 36.2)', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 10, 0, 0))

      const { unmount } = render(
        <Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />
      )

      // 10:00 = 零点轴往下第 10 格 × 44px。
      const nowEl = screen.getByTestId('timeline-now')
      expect(topPxOf('timeline-now')).toBe(440)
      // 裁定 40: the line uses --ui-accent, NOT the secondary stroke colour,
      // otherwise it disappears against the hour grid (regression). The
      // accent lives on the inner bar (a child span); the wrapper itself
      // only carries the layout flex / pointer-events classes.
      const innerBar = nowEl.querySelector('span:not(:first-child)') as HTMLElement
      expect(innerBar?.className).toContain('bg-(--ui-accent)')
      const dot = nowEl.querySelector('span:first-child') as HTMLElement
      expect(dot?.className).toContain('bg-(--ui-accent)')
      expect(nowEl.className).not.toContain('bg-(--ui-stroke-secondary)')
      // ...identical to TODAY's 10:00 tick, not tomorrow's.
      const today = localKey(new Date())

      const todayTicks = screen
        .getAllByTestId('timeline-tick-10')
        .filter(node => node.closest(`[data-testid="timeline-day-${today}"]`))

      expect(todayTicks).toHaveLength(1)
      expect((todayTicks[0] as HTMLElement).getAttribute('style')).toBe(
        nowEl.getAttribute('style')
      )
      // 整点那一行是**零高度的锚**：发丝线与刻度字都挂在它的原点上，
      // 于是发丝线落在整点那一刻的像素上（早先它被排在刻度字那一格里，
      // 整整低半行，「现在」线与它对不齐）。
      expect((todayTicks[0] as HTMLElement).className).toContain('h-0')
      unmount()

      // 换到明天那一格之后，now 线不再出现——它只属于今天那一轴（裁定 36.2 / 39）。
      render(<Timeline events={[event('b', dateAt(1, 9), { end_at: dateAt(1, 11) })]} />)
      const tomorrow = dateAt(1, 9).slice(0, 10)

      fireEvent.click(screen.getByTestId(`timeline-day-cell-${tomorrow}`))

      expect(screen.getByTestId(`timeline-day-${tomorrow}`)).toBeTruthy()
      expect(screen.queryByTestId('timeline-now')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('always renders today first even when it has no rows (裁定 37.2 / 39)', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 9, 0, 0))
      // Only tomorrow has events. Today's axis must still appear above it
      // so the user can see "now" against an empty schedule.
      const today = localKey(new Date())
      const tomorrowDate = new Date()
      tomorrowDate.setDate(tomorrowDate.getDate() + 1)

      render(
        <Timeline
          events={[event('only-tomorrow', dateAt(1, 10), { end_at: dateAt(1, 12) })]}
        />
      )

      // 只有一根轴，就是今天那根；明天不在这屏里堆着。
      const axes = screen.getAllByTestId(/^timeline-day-\d{4}/).map(node => node.getAttribute('data-testid'))

      expect(axes).toEqual([`timeline-day-${today}`])
      // 抬头那一周就是换天的入口，两根箭头都在。
      expect(screen.getByTestId('timeline-week-left')).toBeTruthy()
      expect(screen.getByTestId('timeline-week-right')).toBeTruthy()
      expect(screen.getByTestId(`timeline-day-cell-${localKey(tomorrowDate)}`)).toBeTruthy()
      // No events → no blocks; the avoid-band slot exists but stays empty.
      expect(screen.queryByTestId(/^timeline-avoid-/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still renders the now line on an empty today axis (裁定 39)', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 10, 0, 0))
      render(<Timeline events={[event('b', dateAt(1, 14), { end_at: dateAt(1, 15) })]} />)
      // 10:00 → 零点轴起第 10 格 = 440px。
      expect(topPxOf('timeline-now')).toBe(440)
    } finally {
      vi.useRealTimers()
    }
  })

  it('点与线同心：点不再自带半格位移（用户 11-07 截图那颗点比线高）', () => {
    render(<Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)

    const nowEl = screen.getByTestId('timeline-now')
    const dot = nowEl.querySelector('span:first-child') as HTMLElement
    const bar = nowEl.querySelector('span:not(:first-child)') as HTMLElement

    // 只搬一次：整行搬（`-translate-y-1/2` 搬的是行自己），点与线都由
    // `items-center` 落在同一个心上。早先那颗点自带 `-translate-y-1/2`，
    // 在已经居中的行里又多抬了 3px——点与线的中心于是永远错开。
    expect(nowEl.className).toContain('items-center')
    expect(nowEl.className).toContain('-translate-y-1/2')
    // 两个元素各自都没有自己的位移：它们挂在同一个锚上。
    expect(dot.className).not.toContain('-translate-y')
    expect(bar.className).not.toContain('-translate-y')
    expect(dot.getAttribute('style')).toBeNull()
    expect(bar.getAttribute('style')).toBeNull()
  })

  it('「现在」线随钟点连续走位：算到秒，不等下一次重渲染', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 10, 0, 0))
      render(<Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)

      expect(topPxOf('timeline-now')).toBe(440)

      // 过 30 秒：位置跟着走 30/60 分钟 × 44px/小时（约 0.37px）——
      // 不是等下一次重渲染才跳一格。
      act(() => {
        vi.advanceTimersByTime(30_000)
      })
      expect(topPxOf('timeline-now')).toBeCloseTo(440 + (30 / 60) * (44 / 60), 2)

      // 再过一分钟：整整 1/60 小时。
      act(() => {
        vi.advanceTimersByTime(60_000)
      })
      expect(topPxOf('timeline-now')).toBeCloseTo(440 + (90 / 60) * (44 / 60), 2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders confirmed avoid windows as faint full-width untitled bands', () => {
    render(
      <Timeline
        avoidWindows={[
          { end_at: dateAtTime(0, '13:00'), start_at: dateAtTime(0, '12:00') },
          { end_at: dateAtTime(0, '15:30'), start_at: dateAtTime(0, '14:30') }
        ]}
        events={[event('lecture', dateAt(0, 9), { end_at: dateAt(0, 11) })]}
      />
    )

    const bands = screen.getAllByTestId(/^timeline-avoid-/)
    expect(bands).toHaveLength(2)
    // 轴从 00:00 起：12:00 → 528px；14:30 → 638px。
    expect(bands[0].getAttribute('style')).toMatch(/top:\s*528px/)
    expect(bands[1].getAttribute('style')).toMatch(/top:\s*638px/)
    // Untitled + non-interactive (the testid holds no children text).
    expect(bands[0].textContent).toBe('')
    expect(bands[0].className).toContain('pointer-events-none')
  })

  it('does not render avoid bands when the prop is omitted (old fixtures stay green)', () => {
    render(<Timeline events={[event('lecture', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)
    expect(screen.queryByTestId(/^timeline-avoid-/)).toBeNull()
  })

it('scrolls today into view inside a scrollable ancestor (裁定 40)', () => {
    vi.useFakeTimers()

    try {
      vi.setSystemTime(new Date(2026, 8, 16, 10, 0, 0))

      // jsdom returns zeros for getBoundingClientRect, so stub the rail /
      // today rects with plausible values: the rail's top is at 0, the today
      // axis sits at y=600. Without the effect, scrollTop stays at 0 and the
      // now line would be invisible. With the effect, the rail scrolls down.
      const fakeRailRect = { top: 0, bottom: 240, left: 0, right: 0, width: 0, height: 240, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      const fakeTodayRect = { top: 600, bottom: 1304, left: 0, right: 0, width: 0, height: 704, x: 0, y: 600, toJSON: () => ({}) } as DOMRect
      const zeroRect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect

      const original = Element.prototype.getBoundingClientRect

      Element.prototype.getBoundingClientRect = function patched() {
        const testId = (this as Element).getAttribute?.('data-testid')

        if (testId === 'fake-rail') {
          return fakeRailRect
        }

        if (testId === 'timeline-day-2026-09-16') {
          return fakeTodayRect
        }

        return zeroRect
      }

      render(
        <div data-testid="fake-rail" style={{ height: 240, overflowY: 'auto' }}>
          <Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />
        </div>
      )

      // The effect runs synchronously after mount.
      expect(screen.getByTestId('fake-rail').scrollTop).toBeGreaterThan(0)

      Element.prototype.getBoundingClientRect = original
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a duplicate event id from the rail so the same class never renders twice (WP-AXIS-INSIGHT)', () => {
    // Repro of the user's screenshot: the events prop carries the same id
    // twice (today's payload mirrored on top of the all-events window). The
    // dedupe step in <Timeline> must keep only the first occurrence so the
    // layout never greedy-splits it into a 50%-wide second column.
    const today = localKey(new Date())
    const real = event('lecture', `${today}T18:30:00`, { end_at: `${today}T22:30:00` })
    const duped = [real, { ...real, title: 'lecture (mirrored from /api/agenda/day)' }]

    render(<Timeline events={duped} />)

    // Only one DOM node per id should survive.
    const matched = screen.getAllByTestId('timeline-block-lecture')
    expect(matched).toHaveLength(1)
  })

  it('点块把 id 交给右栏（用户 10-31：点开就地看详情）', () => {
    const onSelect = vi.fn()

    render(
      <Timeline
        events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]}
        onSelectEvent={onSelect}
      />
    )

    fireEvent.click(screen.getByTestId('timeline-block-a'))

    // 传的是整条事件，不是 id——别的日子那根轴上的行不在共享 store 里。
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })

  it('没有 onSelectEvent 时块不可点（只读轴）', () => {
    render(<Timeline events={[event('a', dateAt(0, 9), { end_at: dateAt(0, 11) })]} />)

    expect(screen.getByTestId('timeline-block-a').getAttribute('role')).toBeNull()
  })

  it('块够高才写清单：三小时写地点和未勾项，半小时只写标题', () => {
    render(
      <Timeline
        events={[
          event('long', dateAt(0, 9), {
            details: [{ done: false, id: 'd1', text: '数据整理' }],
            end_at: dateAt(0, 12),
            location: '教三-201'
          }),
          event('short', dateAtTime(0, '13:00'), {
            end_at: dateAtTime(0, '13:30'),
            location: '教三-201'
          })
        ]}
      />
    )

    const long = screen.getByTestId('timeline-block-long')

    expect(long.textContent).toContain('教三-201')
    expect(long.textContent).toContain('数据整理')
    // 半小时的块只有 22px，塞不下第二行——不硬挤。
    expect(screen.getByTestId('timeline-block-short').textContent).not.toContain('教三-201')
  })

})

describe('shouldRefreshAgendaOnBusyChange (WP-G2)', () => {
  it('fires only on the busy → idle falling edge', () => {
    expect(shouldRefreshAgendaOnBusyChange(true, false)).toBe(true)
    expect(shouldRefreshAgendaOnBusyChange(false, false)).toBe(false)
    expect(shouldRefreshAgendaOnBusyChange(false, true)).toBe(false)
    expect(shouldRefreshAgendaOnBusyChange(true, true)).toBe(false)
  })
})
