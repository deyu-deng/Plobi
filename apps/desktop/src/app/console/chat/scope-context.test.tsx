import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $gateway } from '@/store/gateway'
import { $activeSessionId, setGatewayState } from '@/store/session'

vi.mock('@/components/assistant-ui/thread', () => ({ Thread: () => <div data-testid="thread" /> }))

import { type ChatContextValue, useChatContext } from '../../chat/context'

import { ChatSurface } from './chat-surface'
import { L1_SCOPE } from './scope'
import { ScopeChatContext, type ScopeComposerActions } from './scope-context'

/**
 * Guards the conductor/principal attach surface. The composer's "+" button is gated only on
 * `state.tools.enabled` (`chat/composer/context-menu.tsx:54`), which the console
 * hardcodes true — but EVERY item inside it is gated on its own callback
 * (`:67-82`), and a pasted image is only attached when `onAttachImageBlob` is
 * supplied (`chat/composer/index.tsx:324-370`). So when the console context
 * stopped short of those keys, the user saw a normal-looking "+" whose contents
 * were all grey and a paste that silently did nothing.
 */
const ATTACH_KEYS = [
  'onAddContextRef',
  'onAttachDroppedItems',
  'onAttachImageBlob',
  'onPasteClipboardImage',
  'onPickFiles',
  'onPickFolders',
  'onPickImages'
] as const

/** The controller's `useComposerActions` return, sliced down to what the composer attaches with. */
function makeComposerActions(): ScopeComposerActions {
  return {
    addContextRefAttachment: vi.fn(),
    attachDroppedItems: vi.fn().mockResolvedValue(true),
    attachImageBlob: vi.fn().mockResolvedValue(true),
    pasteClipboardImage: vi.fn().mockResolvedValue(true),
    pickContextPaths: vi.fn().mockResolvedValue(undefined),
    pickImages: vi.fn().mockResolvedValue(undefined)
  }
}

/** Surfaces the context value the provider built, without rendering the composer. */
function Probe({ onValue }: { onValue: (value: ChatContextValue) => void }) {
  const value = useChatContext()

  useEffect(() => {
    onValue(value)
  })

  return null
}

describe('ScopeChatContext — composer attach surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setGatewayState('open')
  })

  afterEach(() => {
    cleanup()
    setGatewayState('idle')
  })

  it('wires every attachment callback once the shell injects its composer actions', () => {
    let value: ChatContextValue | undefined

    render(
      <ScopeChatContext composer={makeComposerActions()}>
        <Probe onValue={next => (value = next)} />
      </ScopeChatContext>
    )

    expect(value).toBeTruthy()
    // The button was always visible — that is what made the gap look like a
    // working feature rather than a missing one.
    expect(value!.state.tools.enabled).toBe(true)
    expect(value!.cwd).toBeDefined()

    for (const key of ATTACH_KEYS) {
      expect(typeof value![key], `${key} must be a function`).toBe('function')
    }
  })

  it('leaves the attachment callbacks undefined without the injected actions', () => {
    let value: ChatContextValue | undefined

    render(
      <ScopeChatContext>
        <Probe onValue={next => (value = next)} />
      </ScopeChatContext>
    )

    for (const key of ATTACH_KEYS) {
      expect(value![key]).toBeUndefined()
    }
  })

  it('binds the kind into onPickFiles / onPickFolders instead of handing pickContextPaths the menu event', async () => {
    const composer = makeComposerActions()
    let value: ChatContextValue | undefined

    render(
      <ScopeChatContext composer={composer}>
        <Probe onValue={next => (value = next)} />
      </ScopeChatContext>
    )

    value!.onPickFiles?.()
    value!.onPickFolders?.()
    value!.onPickImages?.()

    expect(composer.pickContextPaths).toHaveBeenCalledWith('file')
    expect(composer.pickContextPaths).toHaveBeenCalledWith('folder')
    expect(composer.pickImages).toHaveBeenCalled()
  })

  it('wires the steer path (Ctrl+Enter rides the live run, not a new turn)', async () => {
    // The console used to hand the composer NO `onSteer` ⇒ `canSteer` was
    // always false ⇒ Ctrl+Enter was swallowed by the key handler: nothing sent,
    // nothing queued, no feedback at all (user 11-13: 「怎么这个功能给你整没了」).
    const submit = vi.fn(async (_text: string, _options?: { steer?: boolean }) => true)
    let value: ChatContextValue | undefined

    render(
      <ScopeChatContext submit={submit}>
        <Probe onValue={next => (value = next)} />
      </ScopeChatContext>
    )

    expect(typeof value!.onSteer).toBe('function')

    const accepted = await value!.onSteer!('nudge the run')

    expect(accepted).toBe(true)
    // Same channel as a send, but tagged ⇒ the base steers instead of starting
    // a new turn.
    expect(submit).toHaveBeenCalledWith('nudge the run', { steer: true })
  })

  it('threads the actions through ChatSurface into the real ChatBar: pasting an image attaches it', async () => {
    const composer = makeComposerActions()

    render(
      <MemoryRouter>
        <ChatSurface composer={composer} scope={L1_SCOPE} submit={vi.fn().mockResolvedValue(true)} />
      </MemoryRouter>
    )

    const blob = new Blob(['not-a-real-png'], { type: 'image/png' })
    const editor = screen.getByRole('textbox', { name: 'Message' })

    fireEvent.paste(editor, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => blob }],
        files: [],
        getData: () => ''
      }
    })

    await waitFor(() => expect(composer.attachImageBlob).toHaveBeenCalledWith(blob))
  })

  it('keeps the words a screenshot paste carries (one clipboard, image AND text)', async () => {
    // A clipboard payload can hold a picture and a line of text at once (screenshot
    // tools annotate; a copied web fragment is mixed). The image branch used to
    // `return` right after attaching, so the text was dropped without a trace: the
    // picture appeared, the sentence vanished.
    const composer = makeComposerActions()

    render(
      <MemoryRouter>
        <ChatSurface composer={composer} scope={L1_SCOPE} submit={vi.fn().mockResolvedValue(true)} />
      </MemoryRouter>
    )

    const blob = new Blob(['not-a-real-png'], { type: 'image/png' })
    const editor = screen.getByRole('textbox', { name: 'Message' })

    fireEvent.paste(editor, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => blob }],
        files: [],
        getData: (type: string) => (type === 'text/plain' ? '这是截图里那句话' : '')
      }
    })

    // The picture still attaches...
    await waitFor(() => expect(composer.attachImageBlob).toHaveBeenCalledWith(blob))
    // ...and the text survives into the composer, where the user can see it.
    await waitFor(() => expect(editor.textContent).toContain('这是截图里那句话'))
  })

  it('wires gateway and active sessionId into ChatContext so / and @ completions can run', () => {
    const fakeGateway = { request: vi.fn() } as unknown as NonNullable<ReturnType<typeof $gateway.get>>
    let value: ChatContextValue | undefined

    $gateway.set(fakeGateway)
    $activeSessionId.set('sess-test-123')

    try {
      render(
        <ScopeChatContext>
          <Probe onValue={next => (value = next)} />
        </ScopeChatContext>
      )

      expect(value!.gateway).toBe(fakeGateway)
      expect(value!.sessionId).toBe('sess-test-123')
    } finally {
      $gateway.set(null)
      $activeSessionId.set(null)
    }
  })
})
