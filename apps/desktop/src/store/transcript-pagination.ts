import { atom } from 'nanostores'

export interface SessionTranscriptPagination {
  total: number | null
  loadedCount: number
  hasMore: boolean
  loadingEarlier: boolean
  /** Offset from the tail of the session message list (number of newest messages already loaded). */
  tailOffset: number
}

export const $transcriptPagination = atom<Record<string, SessionTranscriptPagination>>({})

export function getSessionPagination(sessionId: string): SessionTranscriptPagination | undefined {
  return $transcriptPagination.get()[sessionId]
}

export function setSessionPagination(sessionId: string, next: SessionTranscriptPagination): void {
  if (!sessionId) {return}
  $transcriptPagination.set({
    ...$transcriptPagination.get(),
    [sessionId]: next,
  })
}

export function setSessionLoadingEarlier(sessionId: string, loading: boolean): void {
  if (!sessionId) {return}
  const current = $transcriptPagination.get()[sessionId]

  if (!current) {return}
  $transcriptPagination.set({
    ...$transcriptPagination.get(),
    [sessionId]: { ...current, loadingEarlier: loading },
  })
}

export function clearSessionPagination(sessionId: string): void {
  if (!sessionId) {return}
  const prev = $transcriptPagination.get()

  if (!(sessionId in prev)) {return}
  const next = { ...prev }
  delete next[sessionId]
  $transcriptPagination.set(next)
}
