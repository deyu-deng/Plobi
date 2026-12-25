import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OfficeSdkFrame } from './office-sdk-frame'

vi.mock('./office-pdf-fallback', () => ({
  OfficePdfFallback: ({ pdfUrl }: { pdfUrl: string }) => (
    <div data-pdf-fallback-url={pdfUrl} data-testid="office-pdf-fallback">
      保版式 PDF 预览
    </div>
  )
}))

const desktopWindow = window as unknown as { plobiDesktop?: Window['plobiDesktop'] }
const originalPlobiDesktop = desktopWindow.plobiDesktop

afterEach(() => {
  cleanup()
  if (originalPlobiDesktop) {
    desktopWindow.plobiDesktop = originalPlobiDesktop
  } else {
    delete desktopWindow.plobiDesktop
  }
  vi.restoreAllMocks()
})

describe('OfficeSdkFrame', () => {
  it('mounts gateway OfficeSDK host iframe when status is available', async () => {
    const onFallback = vi.fn()
    const baseUrl = window.location.origin
    desktopWindow.plobiDesktop = {
      api: vi.fn().mockResolvedValue({ available: true, hasEditor: true, hasLibreOffice: true, hasRuntime: true, ok: true }),
      getConnection: vi.fn().mockResolvedValue({ baseUrl }),
      openExternal: vi.fn().mockResolvedValue({ ok: true })
    } as unknown as Window['plobiDesktop']

    render(
      <OfficeSdkFrame
        onFallback={onFallback}
        openExternalLabel="用系统应用打开"
        path="/tmp/report.docx"
        savedLabel="已保存"
        saveLabel="保存"
        savingLabel="保存中"
      />
    )

    const iframe = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('iframe[data-office-sdk-frame="true"]')

      if (!el) {
        throw new Error('iframe not mounted yet')
      }

      return el
    })

    expect(iframe.src).toContain(`${baseUrl}/api/plugins/office/service/host?`)
    expect(iframe.src).toContain('path=%2Ftmp%2Freport.docx')
    expect(iframe.src).toContain('mode=edit')
    expect(onFallback).not.toHaveBeenCalled()

    // Switch to readonly mode and verify iframe URL updates
    fireEvent.click(screen.getByRole('button', { name: '只读' }))
    await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('iframe[data-office-sdk-frame="true"]')
      expect(el?.src).toContain('mode=readonly')
    })
  })

  it('switches to high-fidelity PDF preview instead of silent plain-text fallback on convert-failed', async () => {
    const onFallback = vi.fn()
    const baseUrl = window.location.origin
    desktopWindow.plobiDesktop = {
      api: vi.fn().mockResolvedValue({ available: true, hasEditor: true, hasLibreOffice: true, hasRuntime: true, ok: true }),
      getConnection: vi.fn().mockResolvedValue({ baseUrl }),
      openExternal: vi.fn().mockResolvedValue({ ok: true })
    } as unknown as Window['plobiDesktop']

    render(
      <OfficeSdkFrame
        onFallback={onFallback}
        openExternalLabel="用系统应用打开"
        path="/tmp/deck.pptx"
        savedLabel="已保存"
        saveLabel="保存"
        savingLabel="保存中"
      />
    )

    const iframe = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('iframe[data-office-sdk-frame="true"]')
      if (!el) {
        throw new Error('iframe not mounted yet')
      }
      return el
    })

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: {
            source: 'plobi-office-sdk',
            type: 'error',
            code: 'convert-failed',
            message: 'convert failed'
          }
        })
      )
    })

    const pdfFallback = await screen.findByTestId('office-pdf-fallback')
    expect(pdfFallback.getAttribute('data-pdf-fallback-url')).toContain(
      `${baseUrl}/api/plugins/office/service/preview-pdf?path=%2Ftmp%2Fdeck.pptx`
    )
    expect(screen.getByText(/convert-failed/u)).toBeTruthy()
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('calls onFallback when OfficeSDK runtime and LibreOffice are unavailable', async () => {
    const onFallback = vi.fn()
    desktopWindow.plobiDesktop = {
      api: vi.fn().mockResolvedValue({ available: false, hasLibreOffice: false, ok: true }),
      getConnection: vi.fn().mockResolvedValue({ baseUrl: window.location.origin })
    } as unknown as Window['plobiDesktop']

    render(
      <OfficeSdkFrame
        onFallback={onFallback}
        openExternalLabel="用系统应用打开"
        path="/tmp/report.docx"
        savedLabel="已保存"
        saveLabel="保存"
        savingLabel="保存中"
      />
    )

    await waitFor(() => {
      expect(onFallback).toHaveBeenCalledTimes(1)
    })
  })

  it('routes status and host URLs through custom pluginId', async () => {
    const onFallback = vi.fn()
    const baseUrl = window.location.origin
    const apiMock = vi.fn().mockResolvedValue({ available: true, hasEditor: true, hasLibreOffice: false, ok: true })
    desktopWindow.plobiDesktop = {
      api: apiMock,
      getConnection: vi.fn().mockResolvedValue({ baseUrl }),
      openExternal: vi.fn().mockResolvedValue({ ok: true })
    } as unknown as Window['plobiDesktop']

    render(
      <OfficeSdkFrame
        onFallback={onFallback}
        openExternalLabel="用系统应用打开"
        path="/tmp/spec.docx"
        pluginId="doc-suite"
        savedLabel="已保存"
        saveLabel="保存"
        savingLabel="保存中"
      />
    )

    const iframe = await waitFor(() => {
      const el = document.querySelector<HTMLIFrameElement>('iframe[data-office-sdk-frame="true"]')
      if (!el) {
        throw new Error('iframe not mounted yet')
      }
      return el
    })

    expect(apiMock).toHaveBeenCalledWith({ path: '/api/plugins/doc-suite/service/status' })
    expect(iframe.src).toContain(`${baseUrl}/api/plugins/doc-suite/service/host?`)
  })
})
