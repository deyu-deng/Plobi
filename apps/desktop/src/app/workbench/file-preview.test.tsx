import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LocalFilePreview, MarkdownPreview } from './file-preview'

// 用户 11-03 在 `大物小测-公式卡.md` 的预览里看到一整页裸 LaTeX（`$\mathbf{F}=\dfrac…`）。
// 成因是文件预览的 Streamdown 没挂 math 插件——聊天那边挂了，预览这边漏了。
// 这条用例盯的就是「预览与聊天同一个渲染能力」：`$…$` 必须变成 KaTeX，而不是当文字输出。
describe('MarkdownPreview math', () => {
  afterEach(cleanup)

  it('renders inline $…$ through KaTeX instead of printing the source', () => {
    const { container } = render(
      <MarkdownPreview text={'场强定义：$\\mathbf{E}=\\dfrac{1}{4\\pi\\varepsilon_0}\\dfrac{q}{r^2}$'} />
    )

    expect(container.querySelector('.katex')).not.toBeNull()
    // 定界符必须被吃掉。KaTeX 的 MathML 注解里会留一份原始 TeX（屏幕阅读器用），
    // 那是不可见的，所以只断言 `$` 不再出现在正文里。
    expect(container.textContent ?? '').not.toContain('$')
  })

  it('leaves dollar-free markdown alone', () => {
    const { container } = render(<MarkdownPreview text={'静电场一节：库仑力与场强定义'} />)

    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent ?? '').toContain('库仑力')
  })
})

describe('LocalFilePreview fallbacks', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders URL targets in a sandboxed iframe instead of an Electron webview tag', () => {
    const { container } = render(
      <LocalFilePreview
        reloadKey={0}
        target={{
          kind: 'url',
          label: 'Docs',
          source: 'file-browser',
          url: 'https://example.com/docs'
        }}
      />
    )

    const iframe = container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('src')).toBe('https://example.com/docs')
    expect(iframe?.getAttribute('sandbox')).toContain('allow-scripts')
    expect(container.querySelector('webview')).toBeNull()
  })

  it('falls back to plobi-media:// streaming when readFileDataUrl fails for a large local image', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })

    vi.stubGlobal('plobiDesktop', {
      readFileDataUrl: vi.fn(async () => {
        throw new Error('File exceeds maximum readable size')
      })
    })

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <LocalFilePreview
          reloadKey={0}
          target={{
            kind: 'file',
            label: 'poster.png',
            path: '/tmp/poster.png',
            previewKind: 'image',
            source: 'file-browser',
            url: '/tmp/poster.png'
          }}
        />
      </QueryClientProvider>
    )

    await waitFor(() => {
      const img = container.querySelector('img')
      expect(img).not.toBeNull()
      expect(img?.getAttribute('src')).toBe('plobi-media://stream/%2Ftmp%2Fposter.png')
    })
  })
})
