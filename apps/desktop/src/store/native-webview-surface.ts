import { atom } from 'nanostores'

export interface NativeWebviewRect {
  left: number
  top: number
  width: number
  height: number
}

export interface HorizontalSafeZone {
  left: number
  right: number
  width: number
}

export interface OverlapRect {
  left: number
  top: number
  right: number
  bottom: number
}

export const $nativeWebviewRect = atom<NativeWebviewRect | null>(null)

function isSameRect(a: NativeWebviewRect | null, b: NativeWebviewRect | null): boolean {
  if (a === b) {
    return true
  }

  if (!a || !b) {
    return false
  }

  return (
    Math.round(a.left) === Math.round(b.left) &&
    Math.round(a.top) === Math.round(b.top) &&
    Math.round(a.width) === Math.round(b.width) &&
    Math.round(a.height) === Math.round(b.height)
  )
}

export function setNativeWebviewRect(rect: NativeWebviewRect | null): void {
  const normalized =
    rect && rect.width > 0 && rect.height > 0
      ? {
          height: rect.height,
          left: rect.left,
          top: rect.top,
          width: rect.width
        }
      : null

  if (!isSameRect($nativeWebviewRect.get(), normalized)) {
    $nativeWebviewRect.set(normalized)
  }
}

export function computeToastSafeHorizontalZone(
  nativeRect: NativeWebviewRect | null,
  viewportWidth: number,
  minZoneWidth = 280
): HorizontalSafeZone | null {
  if (!nativeRect || viewportWidth <= 0) {
    return null
  }

  const leftGap = Math.max(0, Math.min(viewportWidth, nativeRect.left))
  const rightStart = Math.max(0, Math.min(viewportWidth, nativeRect.left + nativeRect.width))
  const rightGap = Math.max(0, viewportWidth - rightStart)

  const chosen: HorizontalSafeZone =
    leftGap >= rightGap
      ? { left: 0, right: leftGap, width: leftGap }
      : { left: rightStart, right: viewportWidth, width: rightGap }

  if (chosen.width < minZoneWidth) {
    return null
  }

  return chosen
}

export function rectsOverlap(a: OverlapRect, b: OverlapRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

export const NATIVE_SURFACE_OCCLUDER_SELECTOR = [
  '[data-plobi-overlay="true"]',
  '[data-slot="dialog-overlay"]',
  '[data-slot="dialog-content"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[data-radix-popper-content-wrapper]',
  '[role="menu"]',
  '[data-native-overlay-toast="true"]'
].join(', ')

export function hasOccludingOverlayForRect(hostRect: NativeWebviewRect, doc: Document = document): boolean {
  const target: OverlapRect = {
    bottom: hostRect.top + hostRect.height,
    left: hostRect.left,
    right: hostRect.left + hostRect.width,
    top: hostRect.top
  }

  const candidates = doc.querySelectorAll(NATIVE_SURFACE_OCCLUDER_SELECTOR)

  for (const el of candidates) {
    if (
      el.hasAttribute('hidden') ||
      el.getAttribute('aria-hidden') === 'true' ||
      el.getAttribute('data-state') === 'closed'
    ) {
      continue
    }

    const r = el.getBoundingClientRect()

    if (r.width > 0 && r.height > 0 && rectsOverlap(r, target)) {
      return true
    }
  }

  return false
}
