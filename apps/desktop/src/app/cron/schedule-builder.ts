/**
 * Two-degree-of-freedom schedule builder for the Cron editor dialog:
 *   1. Frequency mode: once | daily | weekly | monthly | interval (plus raw cron toggle)
 *   2. Time of day: native HH:MM (or date+time for once, value+unit for interval)
 *
 * Bidirectional conversion between UI draft state and backend `parse_schedule()` strings
 * (`YYYY-MM-DDTHH:MM`, `every Nm`, `every Nh`, and 5-field cron expressions).
 */

export type ScheduleMode = 'once' | 'daily' | 'weekly' | 'monthly' | 'interval' | 'raw'
export type IntervalUnit = 'm' | 'h'

export interface ScheduleDraft {
  mode: ScheduleMode
  /** HH:MM (24-hour) used by once / daily / weekly / monthly. */
  time: string
  /** YYYY-MM-DD used by once. */
  date: string
  /** Weekday numbers 1 (Mon) .. 7 (Sun, emitted as 0 for cron) used by weekly. */
  weekdays: number[]
  /** Day of month 1..31 used by monthly. */
  monthDay: number
  /** Interval amount (positive integer) used by interval. */
  intervalValue: number
  /** Interval unit ('m' | 'h') used by interval. */
  intervalUnit: IntervalUnit
  /** Raw cron or natural-language expression used when mode === 'raw'. */
  raw: string
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0')
}

function todayIsoDate(now = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

export function defaultScheduleDraft(now = new Date()): ScheduleDraft {
  return {
    mode: 'daily',
    time: '09:00',
    date: todayIsoDate(now),
    weekdays: [1, 2, 3, 4, 5],
    monthDay: 1,
    intervalValue: 30,
    intervalUnit: 'm',
    raw: '0 9 * * *'
  }
}

function parseTime(time: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())

  if (!match) {
    return [9, 0]
  }

  const hour = Math.min(23, Math.max(0, Number(match[1])))
  const minute = Math.min(59, Math.max(0, Number(match[2])))

  return [hour, minute]
}

function normalizeWeekdays(days: readonly number[]): number[] {
  const unique = Array.from(new Set(days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7)))
  unique.sort((a, b) => a - b)

  return unique.length > 0 ? unique : [1]
}

function encodeCronWeekdays(days: readonly number[]): string {
  const sorted = normalizeWeekdays(days)

  if (sorted.length === 5 && sorted[0] === 1 && sorted[4] === 5) {
    return '1-5'
  }

  if (sorted.length === 7) {
    return '*'
  }

  // Map Sunday (7) -> 0 for standard cron compatibility
  return sorted.map(d => (d === 7 ? 0 : d)).join(',')
}

function decodeCronWeekdays(token: string): number[] | null {
  const cleaned = token.trim()

  if (!cleaned || cleaned === '*') {
    return null
  }

  const out: number[] = []

  for (const part of cleaned.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part.trim())

    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])

      if (start < 0 || end > 7 || start > end) {
        return null
      }

      for (let d = start; d <= end; d += 1) {
        out.push(d === 0 ? 7 : d)
      }

      continue
    }

    if (/^\d$/.test(part.trim())) {
      const d = Number(part.trim())

      if (d < 0 || d > 7) {
        return null
      }

      out.push(d === 0 ? 7 : d)

      continue
    }

    return null
  }

  return out.length > 0 ? normalizeWeekdays(out) : null
}

/** Convert UI draft into backend schedule expression. */
export function buildScheduleFromDraft(draft: ScheduleDraft): string {
  const [hour, minute] = parseTime(draft.time)

  switch (draft.mode) {
    case 'once': {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(draft.date.trim()) ? draft.date.trim() : todayIsoDate()

      return `${date}T${pad2(hour)}:${pad2(minute)}`
    }

    case 'daily':
      return `${minute} ${hour} * * *`
    case 'weekly': {
      const dow = encodeCronWeekdays(draft.weekdays)

      return `${minute} ${hour} * * ${dow}`
    }

    case 'monthly': {
      const dom = Math.min(31, Math.max(1, Math.floor(draft.monthDay || 1)))

      return `${minute} ${hour} ${dom} * *`
    }

    case 'interval': {
      const n = Math.max(1, Math.floor(draft.intervalValue || 15))

      return `every ${n}${draft.intervalUnit}`
    }

    case 'raw':
      return draft.raw.trim()
  }
}

/** Parse an existing backend schedule expression into a 2-DOF UI draft. */
export function parseScheduleToDraft(expr: string, now = new Date()): ScheduleDraft {
  const base = defaultScheduleDraft(now)
  const normalized = (expr || '').trim().replace(/\s+/g, ' ')

  if (!normalized) {
    return base
  }

  // ISO one-shot: YYYY-MM-DDTHH:MM(:SS)?
  const isoMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?/.exec(normalized)

  if (isoMatch) {
    return {
      ...base,
      mode: 'once',
      date: isoMatch[1],
      time: `${isoMatch[2]}:${isoMatch[3]}`,
      raw: normalized
    }
  }

  // Interval: "every 30m" / "every 2h"
  const everyMatch = /^every\s+(\d+)\s*([mh]|min|mins|minutes?|hr|hrs|hours?)$/i.exec(normalized)

  if (everyMatch) {
    const val = Math.max(1, Number(everyMatch[1]))
    const unit: IntervalUnit = everyMatch[2].toLowerCase().startsWith('h') ? 'h' : 'm'

    return {
      ...base,
      mode: 'interval',
      intervalValue: val,
      intervalUnit: unit,
      raw: normalized
    }
  }

  // 5-field cron
  const parts = normalized.split(' ')

  if (parts.length === 5) {
    const [min, hr, dom, mon, dow] = parts

    // */N * * * *  -> interval minutes
    const stepMin = /^\*\/(\d+)$/.exec(min)

    if (stepMin && hr === '*' && dom === '*' && mon === '*' && dow === '*') {
      return {
        ...base,
        mode: 'interval',
        intervalValue: Math.max(1, Number(stepMin[1])),
        intervalUnit: 'm',
        raw: normalized
      }
    }

    // 0 */N * * * or 0 * * * * -> interval hours
    if (min === '0' && dom === '*' && mon === '*' && dow === '*') {
      if (hr === '*') {
        return { ...base, mode: 'interval', intervalValue: 1, intervalUnit: 'h', raw: normalized }
      }

      const stepHr = /^\*\/(\d+)$/.exec(hr)

      if (stepHr) {
        return {
          ...base,
          mode: 'interval',
          intervalValue: Math.max(1, Number(stepHr[1])),
          intervalUnit: 'h',
          raw: normalized
        }
      }
    }

    if (/^\d+$/.test(min) && /^\d+$/.test(hr) && mon === '*') {
      const time = `${pad2(Number(hr))}:${pad2(Number(min))}`

      if (dom === '*' && dow === '*') {
        return { ...base, mode: 'daily', time, raw: normalized }
      }

      if (dom === '*' && dow !== '*') {
        const weekdays = decodeCronWeekdays(dow)

        if (weekdays) {
          return { ...base, mode: 'weekly', time, weekdays, raw: normalized }
        }
      }

      if (/^\d+$/.test(dom) && dow === '*') {
        return {
          ...base,
          mode: 'monthly',
          time,
          monthDay: Math.min(31, Math.max(1, Number(dom))),
          raw: normalized
        }
      }
    }
  }

  return {
    ...base,
    mode: 'raw',
    raw: normalized
  }
}
