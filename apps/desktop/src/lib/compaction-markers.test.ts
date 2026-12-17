import { describe, expect, it } from 'vitest'

import { toChatMessages } from '@/lib/chat-messages'
import { COMPACTION_DONE_TOKEN, isCompactionSummaryText } from '@/lib/compaction-markers'

describe('compaction-markers', () => {
  it('detects all internal compaction handoff markers', () => {
    expect(isCompactionSummaryText('[PRIOR CONTEXT — for reference only; not a new message] foo')).toBe(true)
    expect(isCompactionSummaryText('[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]')).toBe(true)
    expect(isCompactionSummaryText('[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns...')).toBe(true)
    expect(isCompactionSummaryText('## Historical Task Snapshot\nActive Task: test')).toBe(true)
    expect(isCompactionSummaryText('Normal user message about exams')).toBe(false)
    expect(isCompactionSummaryText('')).toBe(false)
  })

  it('replaces leaked compaction reasoning with a deduplicated system notice', () => {
    const messages = toChatMessages([
      {
        role: 'assistant',
        reasoning:
          '[PRIOR CONTEXT — for reference only; not a new message] summary\n' +
          '[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]\n' +
          '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted.',
        content: '这是正式回复'
      },
      {
        role: 'assistant',
        reasoning: '## Historical Task Snapshot\nActive Task: duplicate',
        content: '第二条回复'
      }
    ])

    const systemNotices = messages.filter(m => m.role === 'system')
    expect(systemNotices.length).toBeGreaterThanOrEqual(1)
    expect(systemNotices[0]?.parts).toEqual([{ type: 'text', text: COMPACTION_DONE_TOKEN }])

    const serialized = JSON.stringify(messages)
    expect(serialized).not.toContain('PRIOR CONTEXT')
    expect(serialized).not.toContain('COMPACTION SUMMARY BELOW')
    expect(serialized).not.toContain('Historical Task Snapshot')
    expect(serialized).toContain('这是正式回复')
    expect(serialized).toContain('第二条回复')
  })
})
