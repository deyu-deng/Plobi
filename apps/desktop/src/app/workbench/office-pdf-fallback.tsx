import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'

if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
}

export function OfficePdfFallback({
  onError,
  pdfUrl
}: {
  onError?: (message: string) => void
  pdfUrl: string
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [pageCount, setPageCount] = useState(0)
  const [scale, setScale] = useState(1.25)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let pdf: pdfjsLib.PDFDocumentProxy | null = null

    setLoading(true)
    setError(null)
    setPageCount(0)

    void (async () => {
      try {
        const resp = await fetch(pdfUrl)

        if (!resp.ok) {
          const text = await resp.text().catch(() => '')
          let message = `保版式预览生成失败 (HTTP ${resp.status})`

          try {
            const parsed = JSON.parse(text) as { error?: string }

            if (parsed?.error) {
              message = parsed.error
            }
          } catch {
            if (text.trim()) {
              message = text.trim().slice(0, 200)
            }
          }

          throw new Error(message)
        }

        const bytes = new Uint8Array(await resp.arrayBuffer())

        if (cancelled) {
          return
        }

        pdf = await pdfjsLib.getDocument({ data: bytes }).promise

        if (cancelled) {
          return
        }

        setPageCount(pdf.numPages)
        const host = hostRef.current

        if (!host) {
          return
        }

        host.replaceChildren()
        const dpr = Math.min(window.devicePixelRatio || 1, 2)

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          if (cancelled) {
            break
          }

          const page = await pdf.getPage(pageNumber)
          const viewport = page.getViewport({ scale })
          const card = document.createElement('div')
          card.className = 'mx-auto mb-4 overflow-hidden rounded border border-black/10 bg-white shadow-sm'
          card.style.width = `${Math.floor(viewport.width)}px`
          card.style.maxWidth = '100%'

          const canvas = document.createElement('canvas')
          canvas.width = Math.floor(viewport.width * dpr)
          canvas.height = Math.floor(viewport.height * dpr)
          canvas.style.width = '100%'
          canvas.style.height = 'auto'
          canvas.style.display = 'block'

          const ctx = canvas.getContext('2d')

          if (ctx) {
            ctx.scale(dpr, dpr)
            await page.render({ canvasContext: ctx, viewport }).promise
          }

          card.append(canvas)
          host.append(card)
        }

        if (!cancelled) {
          setLoading(false)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)

        if (!cancelled) {
          setError(message)
          setLoading(false)
          onError?.(message)
        }
      }
    })()

    return () => {
      cancelled = true
      void pdf?.destroy()
    }
  }, [onError, pdfUrl, scale])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-[#eef1f5]">
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-black/10 bg-white/90 px-2.5 text-[0.64rem] text-muted-foreground">
        <span>{pageCount > 0 ? `共 ${pageCount} 页 · 保版式只读预览` : '正在渲染保版式预览…'}</span>
        <div className="flex items-center gap-1">
          <button
            className="rounded px-1.5 py-0.5 hover:bg-black/5 disabled:opacity-40"
            disabled={scale <= 0.75}
            onClick={() => setScale(s => Math.max(0.75, Math.round((s - 0.25) * 100) / 100))}
            type="button"
          >
            −
          </button>
          <span className="min-w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
          <button
            className="rounded px-1.5 py-0.5 hover:bg-black/5 disabled:opacity-40"
            disabled={scale >= 2.5}
            onClick={() => setScale(s => Math.min(2.5, Math.round((s + 0.25) * 100) / 100))}
            type="button"
          >
            +
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        <div ref={hostRef} />
        {loading && !error ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-[0.72rem] text-muted-foreground">
            <Codicon name="loading" size="1.1rem" spinning />
            <span>正在通过 LibreOffice 生成保版式预览…</span>
          </div>
        ) : null}
        {error ? (
          <div className="mx-auto max-w-md rounded-md border border-destructive/30 bg-white p-4 text-center text-[0.72rem] text-destructive">
            {error}
          </div>
        ) : null}
      </div>
    </div>
  )
}
