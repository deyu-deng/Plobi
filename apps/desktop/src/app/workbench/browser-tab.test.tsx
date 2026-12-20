import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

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

afterEach(cleanup)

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
})
