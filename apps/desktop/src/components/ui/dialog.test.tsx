import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { Dialog, DialogContent, DialogTitle } from './dialog'

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(cleanup)

function renderContent(props: { className?: string; fitContent?: boolean } = {}) {
  render(
    <Dialog open>
      <DialogContent {...props}>
        <DialogTitle>t</DialogTitle>
      </DialogContent>
    </Dialog>
  )

  const content = document.querySelector('[data-slot="dialog-content"]')

  if (!(content instanceof HTMLElement)) {
    throw new Error('dialog content not rendered')
  }

  return content
}

describe('DialogContent width', () => {
  // 默认宽度是弹窗体系的公共约定：`max-w-xl`（576px）。谁改这里都会同时挪动十几个
  // 没写 className 的弹窗，所以钉一条断言，避免又被当成“顺手调一下”。
  it('defaults to the shared max-w-xl width', () => {
    expect(renderContent().className).toContain('max-w-xl')
  })

  it('lets a caller pin a narrower width that wins over the default', () => {
    const className = renderContent({ className: 'max-w-lg' }).className

    expect(className).toContain('max-w-lg')
    expect(className).not.toContain('max-w-xl')
  })

  it('keeps fitContent on its own auto width, unaffected by the default', () => {
    const className = renderContent({ fitContent: true }).className

    expect(className).toContain('max-w-[92vw]')
    expect(className).not.toContain('max-w-xl')
  })
})
