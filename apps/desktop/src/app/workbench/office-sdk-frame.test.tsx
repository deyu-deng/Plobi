import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OfficeSdkFrame } from './office-sdk-frame'

const desktopWindow = window as unknown as { plobiDesktop?: Window['plobiDesktop'] }
const originalPlobiDesktop = desktopWindow.plobiDesktop

afterEach(() => {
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
      api: vi.fn().mockResolvedValue({ available: true, hasEditor: true, hasRuntime: true, ok: true }),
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

  it('calls onFallback when OfficeSDK runtime is unavailable', async () => {
    const onFallback = vi.fn()
    desktopWindow.plobiDesktop = {
      api: vi.fn().mockResolvedValue({ available: false, ok: true }),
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
})
