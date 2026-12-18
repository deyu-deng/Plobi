import { atom } from 'nanostores'

const STORAGE_KEY = 'plobi:transcript:max-retained-messages'

/** Default number of latest messages fetched on cold session open. */
export const DEFAULT_INITIAL_PAGE_SIZE = 50

/**
 * Max number of messages retained in the visible transcript window.
 * `0` means unlimited (no upper cap is enforced).
 */
function readInitialMaxRetained(): number {
  if (typeof window === 'undefined') {return 0}

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)

    if (!raw) {return 0}
    const parsed = Number.parseInt(raw, 10)

    if (!Number.isFinite(parsed) || parsed < 0) {return 0}

    return parsed
  } catch {
    return 0
  }
}

export const $maxRetainedMessages = atom<number>(readInitialMaxRetained())

export function setMaxRetainedMessages(value: number): void {
  const normalized = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  $maxRetainedMessages.set(normalized)

  if (typeof window === 'undefined') {return}

  try {
    if (normalized === 0) {
      window.localStorage.removeItem(STORAGE_KEY)
    } else {
      window.localStorage.setItem(STORAGE_KEY, String(normalized))
    }
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function getInitialTranscriptPageSize(): number {
  const max = $maxRetainedMessages.get()

  if (max > 0 && max < DEFAULT_INITIAL_PAGE_SIZE) {return max}

  return DEFAULT_INITIAL_PAGE_SIZE
}
