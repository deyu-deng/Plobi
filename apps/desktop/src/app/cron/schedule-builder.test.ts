import { describe, expect, it } from 'vitest'

import { buildScheduleFromDraft, defaultScheduleDraft, parseScheduleToDraft } from './schedule-builder'

describe('schedule-builder', () => {
  it('round-trips daily schedule', () => {
    const draft = parseScheduleToDraft('30 8 * * *')
    expect(draft.mode).toBe('daily')
    expect(draft.time).toBe('08:30')
    expect(buildScheduleFromDraft(draft)).toBe('30 8 * * *')
  })

  it('round-trips weekly weekdays and custom days', () => {
    const wk = parseScheduleToDraft('0 9 * * 1-5')
    expect(wk.mode).toBe('weekly')
    expect(wk.weekdays).toEqual([1, 2, 3, 4, 5])
    expect(buildScheduleFromDraft(wk)).toBe('0 9 * * 1-5')

    const custom = parseScheduleToDraft('15 20 * * 0,2,4')
    expect(custom.mode).toBe('weekly')
    expect(custom.weekdays).toEqual([2, 4, 7])
    expect(buildScheduleFromDraft(custom)).toBe('15 20 * * 2,4,0')
  })

  it('round-trips monthly schedule', () => {
    const draft = parseScheduleToDraft('0 10 15 * *')
    expect(draft.mode).toBe('monthly')
    expect(draft.monthDay).toBe(15)
    expect(draft.time).toBe('10:00')
    expect(buildScheduleFromDraft(draft)).toBe('0 10 15 * *')
  })

  it('parses interval cron and natural every-N strings', () => {
    const m = parseScheduleToDraft('*/15 * * * *')
    expect(m.mode).toBe('interval')
    expect(m.intervalValue).toBe(15)
    expect(m.intervalUnit).toBe('m')
    expect(buildScheduleFromDraft(m)).toBe('every 15m')

    const h = parseScheduleToDraft('every 2h')
    expect(h.mode).toBe('interval')
    expect(h.intervalValue).toBe(2)
    expect(h.intervalUnit).toBe('h')
    expect(buildScheduleFromDraft(h)).toBe('every 2h')
  })

  it('round-trips one-shot ISO timestamp', () => {
    const once = parseScheduleToDraft('2026-12-20T14:30')
    expect(once.mode).toBe('once')
    expect(once.date).toBe('2026-12-20')
    expect(once.time).toBe('14:30')
    expect(buildScheduleFromDraft(once)).toBe('2026-12-20T14:30')
  })

  it('falls back to raw mode for complex cron expressions', () => {
    const raw = parseScheduleToDraft('0 9-17/2 * * 1-5')
    expect(raw.mode).toBe('raw')
    expect(raw.raw).toBe('0 9-17/2 * * 1-5')
    expect(buildScheduleFromDraft(raw)).toBe('0 9-17/2 * * 1-5')
  })

  it('builds valid default draft', () => {
    const def = defaultScheduleDraft(new Date('2026-12-15T10:00:00'))
    expect(buildScheduleFromDraft(def)).toBe('0 9 * * *')
  })
})
