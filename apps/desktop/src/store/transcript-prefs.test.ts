import { beforeEach, describe, expect, it } from 'vitest'

import {
  $maxRetainedMessages,
  DEFAULT_INITIAL_PAGE_SIZE,
  getInitialTranscriptPageSize,
  setMaxRetainedMessages
} from '@/store/transcript-prefs'

describe('transcript-prefs', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setMaxRetainedMessages(0)
  })

  it('defaults to unlimited (0) and uses DEFAULT_INITIAL_PAGE_SIZE', () => {
    expect($maxRetainedMessages.get()).toBe(0)
    expect(getInitialTranscriptPageSize()).toBe(DEFAULT_INITIAL_PAGE_SIZE)
  })

  it('allows arbitrarily large retained message counts with no upper cap', () => {
    setMaxRetainedMessages(1_000_000)
    expect($maxRetainedMessages.get()).toBe(1_000_000)
    expect(getInitialTranscriptPageSize()).toBe(DEFAULT_INITIAL_PAGE_SIZE)
  })

  it('caps initial page size when user sets a smaller max retained count', () => {
    setMaxRetainedMessages(20)
    expect($maxRetainedMessages.get()).toBe(20)
    expect(getInitialTranscriptPageSize()).toBe(20)
  })

  it('normalizes negative values back to unlimited (0)', () => {
    setMaxRetainedMessages(-5)
    expect($maxRetainedMessages.get()).toBe(0)
  })
})
