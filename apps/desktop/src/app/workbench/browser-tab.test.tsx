import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setNativeWebviewRect } from '@/store/native-webview-surface'

import {
  type BrowserTabLabels,
  BrowserTabPanel,
  normalizeBrowserUrl,
  resolveBrowserInput
} from './browser-tab'

const labels: BrowserTabLabels = {
  back: 'Back',
  forward: 'Forward',
  go: 'Open',
  invalidUrl: 'Only http/https URLs are supported',
  loadFailed: 'This page could not be opened',
  newTabBody: 'Type a URL above and press Enter.',
  newTabTitle: 'New tab',
  placeholder: 'Enter a URL',
  reload: 'Reload'
}

afterEach(() => {
  cleanup()
  setNativeWebviewRect(null)
  document.body.innerHTML = ''
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
})

describe('normalizeBrowserUrl', () => {
  it('adds the right scheme for local and public hosts', () => {
    expect(new URL(normalizeBrowserUrl('localhost:3000')).origin).toBe('http' + '://localhost:3000')
    expect(new URL(normalizeBrowserUrl('127.0.0.1:5174/app')).pathname).toBe('/app')
    expect(new URL(normalizeBrowserUrl('example.com')).protocol).toBe('https:')
  })

  it('rejects non-http schemes', () => {
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBe('')
    expect(normalizeBrowserUrl('data:text/html,hi')).toBe('')
  })
})

describe('resolveBrowserInput', () => {
  it('routes plain search queries to the selected search engine', () => {
    const bingUrl = new URL(resolveBrowserInput('rust pty', 'bing'))
    expect(bingUrl.hostname).toBe('www.bing.com')
    expect(bingUrl.searchParams.get('q')).toBe('rust pty')

    const googleUrl = new URL(resolveBrowserInput('plobi', 'google'))
    expect(googleUrl.hostname).toBe('www.google.com')
    expect(googleUrl.searchParams.get('q')).toBe('plobi')

    const ghUrl = new URL(resolveBrowserInput('tauri', 'github'))
    expect(ghUrl.hostname).toBe('github.com')
    expect(ghUrl.searchParams.get('q')).toBe('tauri')

    expect(resolveBrowserInput('javascript:alert(1)', 'google')).toBe('')
  })
})

describe('BrowserTabPanel', () => {
  it('starts on the new-tab surface and opens a normalized URL in an iframe', () => {
    render(<BrowserTabPanel labels={labels} />)

    expect(screen.getByText(labels.newTabBody)).toBeTruthy()

    const input = screen.getByLabelText(labels.placeholder)
    fireEvent.change(input, { target: { value: 'localhost:3000' } })
    fireEvent.submit(screen.getByTestId('browser-form'))

    expect(new URL((input as HTMLInputElement).value).hostname).toBe('localhost')
    expect(screen.queryByText(labels.newTabBody)).toBeNull()
    expect(screen.getByTestId('browser-webview-host')).toBeTruthy()
    expect(document.querySelector('iframe')?.getAttribute('src')).toContain('localhost:3000')
    expect(document.querySelector('iframe')?.getAttribute('sandbox')).toContain(
      'allow-popups-to-escape-sandbox'
    )
    expect(document.querySelector('iframe')?.getAttribute('sandbox')).toContain(
      'allow-top-navigation-by-user-activation'
    )
    expect(document.querySelector('webview')).toBeNull()
  })

  it('reports a non-http scheme instead of loading it', () => {
    render(<BrowserTabPanel labels={labels} />)

    fireEvent.change(screen.getByLabelText(labels.placeholder), { target: { value: 'javascript:alert(1)' } })
    fireEvent.submit(screen.getByTestId('browser-form'))

    expect(screen.getByText(labels.invalidUrl)).toBeTruthy()
    expect(screen.getByText(labels.newTabBody)).toBeTruthy()
    expect(screen.queryByTestId('browser-webview-host')).toBeNull()
  })

  it('allows switching search engines from the address bar', () => {
    render(<BrowserTabPanel labels={labels} />)

    fireEvent.click(screen.getByTestId('browser-engine-trigger'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }))
    fireEvent.change(screen.getByLabelText(labels.placeholder), { target: { value: 'plobi agent' } })
    fireEvent.submit(screen.getByTestId('browser-form'))

    const src = new URL(document.querySelector('iframe')?.getAttribute('src') ?? '')
    expect(src.hostname).toBe('www.google.com')
    expect(src.searchParams.get('q')).toBe('plobi agent')
  })

  it('shows the animated agent cursor and stop button during takeover', async () => {
    const { setBrowserAgentState, stopBrowserAgent } = await import('./browser-agent-state')
    setBrowserAgentState({ actionLabel: '正在点击搜索按钮', active: true, cursorX: 40, cursorY: 35 })

    render(<BrowserTabPanel labels={labels} />)
    expect(screen.getByTestId('browser-agent-cursor')).toBeTruthy()
    expect(screen.getByText('正在点击搜索按钮')).toBeTruthy()

    fireEvent.click(screen.getByTestId('browser-agent-stop'))
    expect(screen.queryByTestId('browser-agent-cursor')).toBeNull()
    stopBrowserAgent()
  })

  it('supports opening, switching, and closing multiple browser tabs independently', () => {
    render(<BrowserTabPanel labels={labels} />)

    const input = screen.getByLabelText(labels.placeholder) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'localhost:3000' } })
    fireEvent.submit(screen.getByTestId('browser-form'))
    expect(screen.getAllByTestId('browser-page-tab')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('browser-new-tab-btn'))
    expect(screen.getAllByTestId('browser-page-tab')).toHaveLength(2)
    expect(input.value).toBe('')

    fireEvent.change(input, { target: { value: 'example.com' } })
    fireEvent.submit(screen.getByTestId('browser-form'))
    expect(input.value).toBe('https://example.com')

    const tabButtons = screen.getAllByRole('tab')
    fireEvent.click(tabButtons[0]!)
    expect(input.value).toBe('http://localhost:3000')

    fireEvent.click(screen.getByLabelText('关闭 example.com'))
    expect(screen.getAllByTestId('browser-page-tab')).toHaveLength(1)
    expect(input.value).toBe('http://localhost:3000')
  })

  it('wires native Tauri events, occlusion hiding, reload/history controls, and multi-tab unmount cleanup', async () => {
    const listeners = new Map<string, (evt: { payload: unknown }) => void>()
    const invokeCalls: Array<{ args?: Record<string, unknown>; cmd: string }> = []
    let nextCbId = 1
    const callbacks = new Map<number, (evt: unknown) => void>()

    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      invokeCalls.push({ args, cmd })

      if (cmd === 'plugin:event|listen') {
        const eventName = String(args?.event ?? '')
        const handlerId = Number(args?.handler)
        const cb = callbacks.get(handlerId)

        if (cb) {
          listeners.set(eventName, evt => cb(evt))
        }

        return handlerId
      }

      if (cmd === 'plugin:event|unlisten') {
        return null
      }

      return { ok: true }
    })

    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke,
      transformCallback: (cb: (response: unknown) => void) => {
        const id = nextCbId++
        callbacks.set(id, cb)

        return id
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id)
      }
    }

    const originalGetRect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute('data-slot') && this.getAttribute('data-slot') === 'dialog-content') {
        return new DOMRect(500, 120, 400, 300)
      }

      return new DOMRect(600, 80, 620, 680)
    }

    try {
      const { unmount } = render(<BrowserTabPanel labels={labels} />)
      const input = screen.getByLabelText(labels.placeholder) as HTMLInputElement

      fireEvent.change(input, { target: { value: 'https://www.bing.com/search?q=mubu' } })
      fireEvent.submit(screen.getByTestId('browser-form'))

      await waitFor(() => {
        expect(invokeCalls.some(call => call.cmd === 'plobi_browser_child_sync' && call.args?.navigate === true)).toBe(
          true
        )
      })

      const firstSync = invokeCalls.find(call => call.cmd === 'plobi_browser_child_sync')
      const firstTabId = String(firstSync?.args?.tabId ?? '')
      invokeCalls.length = 0

      // In-page navigation reported by native webview updates history without issuing navigate: true
      act(() => {
        listeners.get('plobi:browser-child:page-load')?.({
          payload: { event: 'finished', tabId: firstTabId, url: 'https://mubu.com/apps' }
        })
      })

      await waitFor(() => {
        expect(input.value).toBe('https://mubu.com/apps')
      })

      const postPageLoadSyncs = invokeCalls.filter(call => call.cmd === 'plobi_browser_child_sync')
      expect(postPageLoadSyncs.every(call => call.args?.navigate === false)).toBe(true)

      // Back & reload drive native commands directly
      fireEvent.click(screen.getByLabelText(labels.reload))
      expect(invokeCalls.some(call => call.cmd === 'plobi_browser_child_reload' && call.args?.tabId === firstTabId)).toBe(
        true
      )

      fireEvent.click(screen.getByLabelText(labels.back))
      expect(
        invokeCalls.some(
          call =>
            call.cmd === 'plobi_browser_child_eval_nav' &&
            call.args?.action === 'back' &&
            call.args?.tabId === firstTabId
        )
      ).toBe(true)

      // target="_blank" new-window event opens a second in-panel tab
      act(() => {
        listeners.get('plobi:browser-child:new-window')?.({
          payload: { tabId: firstTabId, url: 'https://mubu.com/download' }
        })
      })

      await waitFor(() => {
        expect(screen.getAllByTestId('browser-page-tab')).toHaveLength(2)
      })

      const secondSync = invokeCalls.find(
        call => call.cmd === 'plobi_browser_child_sync' && call.args?.tabId !== firstTabId
      )
      const secondTabId = String(secondSync?.args?.tabId ?? '')

      // Overlapping dialog hides native child webview while keeping browser-native-surface mounted
      invokeCalls.length = 0
      const dialog = document.createElement('div')
      dialog.setAttribute('data-slot', 'dialog-content')
      document.body.appendChild(dialog)

      await waitFor(() => {
        expect(invokeCalls.some(call => call.cmd === 'plobi_browser_child_hide' && call.args?.tabId === secondTabId)).toBe(
          true
        )
      })

      expect(
        screen.getByTestId('browser-webview-host').querySelector('[data-testid="browser-native-surface"]')
      ).toBeTruthy()

      // Unmount closes ALL opened tabs, not just the initial tab
      invokeCalls.length = 0
      unmount()

      expect(invokeCalls.some(call => call.cmd === 'plobi_browser_child_close' && call.args?.tabId === firstTabId)).toBe(
        true
      )
      expect(
        invokeCalls.some(call => call.cmd === 'plobi_browser_child_close' && call.args?.tabId === secondTabId)
      ).toBe(true)
    } finally {
      Element.prototype.getBoundingClientRect = originalGetRect
    }
  })
})
