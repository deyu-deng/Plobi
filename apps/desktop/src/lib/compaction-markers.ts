export const COMPACTION_DONE_TOKEN = 'compaction:done'

const COMPACTION_MARKERS = [
  '[PRIOR CONTEXT — for reference only',
  '[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]',
  '[CONTEXT COMPACTION — REFERENCE ONLY]',
]

const HISTORICAL_HEADING_RE =
  /(?:^|\n)\s{0,3}#{0,6}\s*Historical (?:Task Snapshot|In-Progress State|Pending User Asks|Remaining Work)\b/i

/**
 * Returns true when a message or reasoning chunk contains internal context
 * compaction handoff/summary prose that must never be shown verbatim to users.
 */
export function isCompactionSummaryText(text: string | null | undefined): boolean {
  if (!text) {return false}

  for (const marker of COMPACTION_MARKERS) {
    if (text.includes(marker)) {return true}
  }

  return HISTORICAL_HEADING_RE.test(text)
}
