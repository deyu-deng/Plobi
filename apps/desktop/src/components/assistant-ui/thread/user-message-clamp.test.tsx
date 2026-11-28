// 折叠是**读**的行为，不能挂在 canEdit 上。
//
// Bug（11-28）：主窗里点气泡走 `ActionBarPrimitive.Edit`（进编辑态），动作行
// 又没有展开入口，而旧式 `clampActive = !(readOnly && expanded)` 在非旁观窗下
// 恒为 true ⇒ 长消息裁到第 5 行以外之后再也展不开，只能靠"点进去编辑"看全文。
//
// 这份测试同时钉住第二件事：**判定阈值与裁切线同源**。旧判定是
// `lineHeight * 2 + 1`，而 CSS 按 4 行裁 ⇒ 3 行消息被判为折叠却一行没少，
// 只挂上一层渐隐和 pointer 光标，点了毫无变化（假折叠）。
import { ExportedMessageRepository } from '@assistant-ui/core/internal'
import { AssistantRuntimeProvider, type ThreadMessage } from '@assistant-ui/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useIncrementalExternalStoreRuntime } from '@/lib/incremental-external-store-runtime'

import { HUMAN_CLAMP_LINES } from './user-message'

import { Thread } from '.'

const createdAt = new Date('2026-05-01T00:00:00.000Z')

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', TestResizeObserver)
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
  window.setTimeout(() => callback(performance.now()), 0)
)
vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))

Element.prototype.scrollTo = function scrollTo() {}

// `useResizeObserver` calls back with an empty entry list outside RO timing, so
// the clamp measurement falls through to `scrollHeight`. jsdom reports 0 for
// everything — drive the observed body's height from here instead.
const clampBodyHeight = { value: 160 }

Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
  configurable: true,
  get() {
    return this.getAttribute?.('data-slot') === 'aui_user-clamp-body' ? clampBodyHeight.value : 0
  }
})

// jsdom has no layout: `getComputedStyle()` yields no line-height, so
// `measureClamp` falls back to 20px. Threshold = HUMAN_CLAMP_LINES * 20 + 2.
const LINE_HEIGHT_PX = 20
const CLAMP_THRESHOLD_PX = LINE_HEIGHT_PX * HUMAN_CLAMP_LINES + 2

function longUserMessage(): ThreadMessage {
  return {
    id: 'user-1',
    role: 'user',
    content: [{ type: 'text', text: 'a long prompt\nspanning\nmany\nlines\nindeed' }],
    attachments: [],
    createdAt,
    metadata: { custom: {} }
  } as ThreadMessage
}

function assistantMessage(): ThreadMessage {
  return {
    id: 'assistant-1',
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    status: { type: 'complete', reason: 'stop' },
    createdAt,
    metadata: {
      unstable_state: null,
      unstable_annotations: [],
      unstable_data: [],
      steps: [],
      custom: {}
    }
  } as ThreadMessage
}

// Mirrors chat/index.tsx: incremental runtime + messageRepository + onEdit
// (i.e. the main window, where clicking the bubble opens the edit composer).
function MainWindowHarness() {
  const repository = ExportedMessageRepository.fromArray([longUserMessage(), assistantMessage()])

  const runtime = useIncrementalExternalStoreRuntime<ThreadMessage>({
    messageRepository: repository,
    isRunning: false,
    setMessages: () => {},
    onNew: async () => {},
    onEdit: async () => {},
    onCancel: async () => {},
    onReload: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread />
    </AssistantRuntimeProvider>
  )
}

function clampContainer(container: HTMLElement) {
  return container.querySelector<HTMLElement>('.sticky-human-clamp')
}

afterEach(cleanup)

describe('user message clamp', () => {
  it('hands the main window an expand affordance that actually unclamps', async () => {
    clampBodyHeight.value = CLAMP_THRESHOLD_PX * 3
    const view = render(<MainWindowHarness />)

    // The main window's bubble stays a click-to-edit button — that is exactly
    // why the action row has to carry the read-side toggle.
    await screen.findByRole('button', { name: 'Edit message' })

    const clamped = await waitFor(() => {
      const element = clampContainer(view.container)

      expect(element).toBeTruthy()

      return element as HTMLElement
    })

    expect(clamped.getAttribute('data-clamped')).toBe('true')
    expect(clamped.style.getPropertyValue('--human-clamp-lines')).toBe(String(HUMAN_CLAMP_LINES))

    const toggle = await screen.findByRole('button', { name: 'Expand message' })

    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)

    expect(clampContainer(view.container)).toBeNull()

    const collapse = await screen.findByRole('button', { name: 'Collapse' })

    expect(collapse.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(collapse)

    expect(clampContainer(view.container)).toBeTruthy()
  })

  // Regression for the false clamp: 3 lines is under the 4-line cut, so nothing
  // may be lost and no expand toggle may appear (the old `lineHeight * 2 + 1`
  // test claimed this message was clamped).
  it('does not call a message under the cut line clamped', async () => {
    clampBodyHeight.value = LINE_HEIGHT_PX * 3
    const view = render(<MainWindowHarness />)

    await screen.findByRole('button', { name: 'Edit message' })

    const clamped = clampContainer(view.container)

    expect(clamped).toBeTruthy()
    expect(clamped?.getAttribute('data-clamped')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull()
  })
})
