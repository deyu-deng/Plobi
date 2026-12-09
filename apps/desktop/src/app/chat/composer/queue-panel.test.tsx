import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { QueuedPromptEntry } from '@/store/composer-queue'

import { QueuePanel } from './queue-panel'

const entry = (id: string, text: string): QueuedPromptEntry => ({
  attachments: [],
  id,
  queuedAt: 0,
  text
})

const renderPanel = (serverDepth?: number) => {
  const props = {
    busy: true,
    editingId: null,
    entries: [entry('a', 'first local'), entry('b', 'second local')],
    onDelete: vi.fn(),
    onEdit: vi.fn(),
    onSendNow: vi.fn(),
    ...(serverDepth === undefined ? {} : { serverDepth })
  }

  const container = render(<QueuePanel {...props} />).container

  // The section starts collapsed; the rows only exist once it is opened.
  fireEvent.click(container.querySelector('button')!)

  return container
}

afterEach(cleanup)

describe('QueuePanel slots', () => {
  it('continues the base numbering instead of restarting at one', () => {
    // The base already holds three turns, so these two run fourth and fifth. A
    // local "1" here would be a promise the screen cannot keep.
    const container = renderPanel(3)

    expect(container.textContent).toContain('#4first local')
    expect(container.textContent).toContain('#5second local')
  })

  it('numbers from one when the base queue is empty', () => {
    const container = renderPanel()

    expect(container.textContent).toContain('#1first local')
    expect(container.textContent).toContain('#2second local')
  })
})
