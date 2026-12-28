import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { setNativeWebviewRect } from '@/store/native-webview-surface'
import { clearNotifications, notify } from '@/store/notifications'

import { NotificationStack } from './notifications'

afterEach(() => {
  cleanup()
  clearNotifications()
  setNativeWebviewRect(null)
})

describe('NotificationStack', () => {
  it('repositions top-center and bottom-right stacks into the safe zone beside a native webview', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    setNativeWebviewRect({ height: 700, left: 600, top: 68, width: 664 })

    notify({ id: 'err-1', kind: 'error', message: 'WorkBuddy 401', title: 'Plobi error' })
    notify({ id: 'ok-1', kind: 'success', message: 'Saved' })

    render(<NotificationStack />)

    const regions = screen.getAllByRole('region')
    const topCenter = regions.find(el => el.getAttribute('style')?.includes('left:'))
    const bottomRight = regions.find(el => el.getAttribute('style')?.includes('right:'))

    expect(topCenter).toBeTruthy()
    expect(topCenter?.getAttribute('data-native-overlay-toast')).toBe('true')
    expect(topCenter?.style.left).toBe('300px')

    expect(bottomRight).toBeTruthy()
    expect(bottomRight?.getAttribute('data-native-overlay-toast')).toBe('true')
    expect(bottomRight?.style.right).toBe('696px')
  })

  it('keeps default centered placement when no native webview is active', () => {
    notify({ id: 'err-2', kind: 'error', message: 'Oops', title: 'Error' })

    render(<NotificationStack />)

    const region = screen.getByRole('region')
    expect(region.getAttribute('data-native-overlay-toast')).toBe('true')
    expect(region.style.left).toBe('')
  })
})
