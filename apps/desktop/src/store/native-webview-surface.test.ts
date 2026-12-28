import { afterEach, describe, expect, it } from 'vitest'

import {
  $nativeWebviewRect,
  computeToastSafeHorizontalZone,
  hasOccludingOverlayForRect,
  rectsOverlap,
  setNativeWebviewRect
} from './native-webview-surface'

afterEach(() => {
  setNativeWebviewRect(null)
  document.body.innerHTML = ''
})

describe('native-webview-surface', () => {
  it('deduplicates rounded rect updates', () => {
    let changes = 0
    const unsub = $nativeWebviewRect.subscribe(() => {
      changes += 1
    })

    setNativeWebviewRect({ height: 500, left: 600.1, top: 80.2, width: 580.4 })
    expect(changes).toBe(2)

    setNativeWebviewRect({ height: 500.2, left: 600.3, top: 79.9, width: 580.1 })
    expect(changes).toBe(2)

    setNativeWebviewRect({ height: 500, left: 610, top: 80, width: 580 })
    expect(changes).toBe(3)

    setNativeWebviewRect({ height: 0, left: 0, top: 0, width: 100 })
    expect($nativeWebviewRect.get()).toBeNull()

    unsub()
  })

  it('picks the wider horizontal safe zone for toasts', () => {
    expect(computeToastSafeHorizontalZone(null, 1280)).toBeNull()
    expect(computeToastSafeHorizontalZone({ height: 600, left: 600, top: 80, width: 660 }, 1280)).toEqual({
      left: 0,
      right: 600,
      width: 600
    })
    expect(computeToastSafeHorizontalZone({ height: 600, left: 20, top: 80, width: 580 }, 1280)).toEqual({
      left: 600,
      right: 1280,
      width: 680
    })
    expect(computeToastSafeHorizontalZone({ height: 600, left: 100, top: 80, width: 1080 }, 1280)).toBeNull()
  })

  it('detects overlapping visible overlays and ignores closed/hidden ones', () => {
    const hostRect = { height: 500, left: 600, top: 100, width: 600 }
    expect(rectsOverlap({ bottom: 200, left: 0, right: 599, top: 100 }, { bottom: 600, left: 600, right: 1200, top: 100 })).toBe(false)
    expect(rectsOverlap({ bottom: 200, left: 0, right: 650, top: 100 }, { bottom: 600, left: 600, right: 1200, top: 100 })).toBe(true)

    const closedDialog = document.createElement('div')
    closedDialog.setAttribute('data-slot', 'dialog-content')
    closedDialog.setAttribute('data-state', 'closed')
    closedDialog.getBoundingClientRect = () => new DOMRect(500, 120, 400, 300)
    document.body.appendChild(closedDialog)
    expect(hasOccludingOverlayForRect(hostRect)).toBe(false)

    const nonOverlappingToast = document.createElement('div')
    nonOverlappingToast.setAttribute('data-native-overlay-toast', 'true')
    nonOverlappingToast.getBoundingClientRect = () => new DOMRect(80, 48, 420, 96)
    document.body.appendChild(nonOverlappingToast)
    expect(hasOccludingOverlayForRect(hostRect)).toBe(false)

    const openOverlay = document.createElement('div')
    openOverlay.setAttribute('data-plobi-overlay', 'true')
    openOverlay.getBoundingClientRect = () => new DOMRect(0, 0, 1280, 800)
    document.body.appendChild(openOverlay)
    expect(hasOccludingOverlayForRect(hostRect)).toBe(true)
  })
})
