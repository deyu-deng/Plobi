import { confirmAgendaEvent, dismissAgendaEvent, getAgenda } from '@/plobi'
import { removeAgendaEvent, upsertAgendaEvent } from '@/store/agenda'
import type { AgendaEvent } from '@/types/plobi'

/** Naive local ISO, matching the shape the agenda backend already speaks. */
function localIso(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00`
}

function dayWindow(day: 'today' | 'tomorrow'): { from: string; to: string } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)

  if (day === 'tomorrow') {
    start.setDate(start.getDate() + 1)
  }

  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  end.setMilliseconds(-1)

  return { from: localIso(start), to: localIso(end) }
}

/**
 * Day-scoped agenda fetch (`today` | `tomorrow`) backed by `@/plobi`.
 */
export async function fetchAgendaEvents(day: 'today' | 'tomorrow'): Promise<AgendaEvent[]> {
  const { from, to } = dayWindow(day)

  return getAgenda(from, to)
}

/**
 * Full agenda fetch shared by the right-rail timeline and the Agenda board.
 */
export async function fetchAllAgendaEvents(): Promise<AgendaEvent[]> {
  return getAgenda()
}

function isDeletedReply(value: unknown): value is { deleted: true; id: string } {
  return typeof value === 'object' && value !== null && 'deleted' in value
}

/**
 * Confirm or dismiss a pending agenda event and write the result back to
 * `$agendaEvents` so the timeline and board update immediately.
 */
export async function confirmAgendaEventAction(
  eventId: string,
  action: 'confirm' | 'dismiss'
): Promise<{ ok: true }> {
  if (action === 'confirm') {
    const updated = await confirmAgendaEvent(eventId)

    upsertAgendaEvent(updated)

    return { ok: true }
  }

  const result = await dismissAgendaEvent(eventId)

  if (isDeletedReply(result)) {
    removeAgendaEvent(eventId)
  } else {
    upsertAgendaEvent(result)
  }

  return { ok: true }
}
