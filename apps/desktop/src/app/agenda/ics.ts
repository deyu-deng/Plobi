import type { AgendaEvent } from '@/types/plobi'

function formatIcsDateTime(raw: string): string {
  const cleaned = raw.trim().replace(/[-:]/g, '')
  const match = /^(\d{8})T(\d{4})(\d{2})?/.exec(cleaned)

  if (match) {
    return `${match[1]}T${match[2]}${match[3] ?? '00'}`
  }

  return cleaned.slice(0, 8)
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

export type AgendaRecurrence = 'daily' | 'monthly' | 'none' | 'weekly'

export function buildAgendaIcs(
  events: readonly (AgendaEvent & { recurrence?: null | string; recurrence_until?: null | string })[]
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plobi//Agenda//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ]

  for (const event of events) {
    if (!event.start_at) {
      continue
    }

    const start = formatIcsDateTime(event.start_at)
    const end = event.end_at ? formatIcsDateTime(event.end_at) : start
    const freq = (event.recurrence ?? '').trim().toUpperCase()

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${event.id}@plobi.desktop`)
    lines.push(`DTSTART:${start}`)
    lines.push(`DTEND:${end}`)
    lines.push(`SUMMARY:${escapeIcsText(event.title)}`)

    if (event.location?.trim()) {
      lines.push(`LOCATION:${escapeIcsText(event.location.trim())}`)
    }

    if (event.notes?.trim()) {
      lines.push(`DESCRIPTION:${escapeIcsText(event.notes.trim())}`)
    }

    if (freq === 'DAILY' || freq === 'WEEKLY' || freq === 'MONTHLY') {
      const untilPart = event.recurrence_until?.trim()
        ? `;UNTIL=${formatIcsDateTime(event.recurrence_until)}`
        : ''

      lines.push(`RRULE:FREQ=${freq}${untilPart}`)
    }

    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')

  return `${lines.join('\r\n')}\r\n`
}

export function downloadAgendaIcs(
  events: readonly (AgendaEvent & { recurrence?: null | string; recurrence_until?: null | string })[],
  filename = 'plobi-agenda.ics'
): void {
  const content = buildAgendaIcs(events)
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
