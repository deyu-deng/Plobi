import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { pluginFrameSrc } from '@/app/shell/plugin-frame'
import { convertDesktopLegacyOffice, writeDesktopFileBufferAtomic } from '@/lib/desktop-fs'
import { openExternalLink } from '@/lib/external-link'
import { mediaExternalUrl } from '@/lib/media'

import { useFileBytes } from './file-bytes'
import {
  type OfficeDocxBlock,
  type OfficePptxSlide,
  type OfficeSheetData,
  parseOfficePayload,
  serializeOfficePayload
} from './office-ooxml-bridge'
import { useFileRevision } from './use-file-revision'

interface OfficePluginMessage {
  payload?: {
    data?: {
      blocks?: OfficeDocxBlock[]
      rows?: string[][]
      sheets?: OfficeSheetData[]
      slides?: OfficePptxSlide[]
    }
    dirty?: boolean
    path?: string
  }
  type?: string
}

const FRAME_LOAD_TIMEOUT_MS = 6000

export function OfficePluginFrame({
  onFallback,
  onOpenFile,
  path
}: {
  /** Called if the plugin iframe fails to load/ready so the host can fall back to built-in read-only preview. */
  onFallback?: () => void
  onOpenFile?: (target: { kind: 'file'; label: string; path: string; source: 'file-browser'; url: string }) => void
  path: string
}) {
  const { change } = useFileRevision(path)
  const { bytes, error, loading } = useFileBytes(path, change)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const latestBytesRef = useRef<Uint8Array | null>(null)
  const [pluginReady, setPluginReady] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    latestBytesRef.current = bytes
  }, [bytes])

  const payload = useMemo(() => {
    if (!bytes) {
      return null
    }

    try {
      return parseOfficePayload(path, bytes)
    } catch {
      return null
    }
  }, [bytes, path])

  const kind = payload?.kind ?? 'office'
  const payloadRef = useRef(payload)

  useEffect(() => {
    payloadRef.current = payload
  }, [payload])

  // Keep iframe src stable across payload parse completion so changing `kind`
  // from `'office'` to `'pptx'|'docx'|'sheet'` never reloads the iframe after
  // `plobi:ready` has already fired (which previously left the editor blank).
  const src = useMemo(() => {
    const query = new URLSearchParams({ path }).toString()

    return `${pluginFrameSrc('office', 'index.html')}?${query}`
  }, [path])

  const postDocument = useCallback(() => {
    const win = frameRef.current?.contentWindow
    const current = payloadRef.current

    if (!win || !current) {
      return
    }

    win.postMessage({ payload: current, type: 'plobi:document' }, '*')
  }, [])

  // Send updated document whenever both plugin and parsed payload are ready.
  useEffect(() => {
    if (pluginReady && payload) {
      postDocument()
    }
  }, [payload, pluginReady, postDocument])

  // Timeout safeguard: never leave the user staring at a blank frame.
  useEffect(() => {
    if (pluginReady || loadFailed) {
      return
    }

    const timer = window.setTimeout(() => {
      setLoadFailed(true)
      onFallback?.()
    }, FRAME_LOAD_TIMEOUT_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [loadFailed, onFallback, pluginReady])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current

      if (!frame || event.source !== frame.contentWindow) {
        return
      }

      const msg = event.data as OfficePluginMessage | null | undefined

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        return
      }

      if (msg.type === 'plobi:ready') {
        setPluginReady(true)
        postDocument()

        return
      }

      if (msg.type === 'plobi:open-external') {
        const target = typeof msg.payload?.path === 'string' && msg.payload.path.trim() ? msg.payload.path.trim() : path

        if (target) {
          void openExternalLink(mediaExternalUrl(target))
        }

        return
      }

      if (msg.type === 'plobi:convert-pdf') {
        void (async () => {
          const result = await convertDesktopLegacyOffice(path)

          if (result.ok && result.path) {
            onOpenFile?.({
              kind: 'file',
              label: result.path.split(/[\\/]/u).pop() ?? result.path,
              path: result.path,
              source: 'file-browser',
              url: result.path
            })
          } else {
            void openExternalLink(mediaExternalUrl(path))
          }
        })()

        return
      }

      if (msg.type === 'plobi:save') {
        const data = msg.payload?.data

        if (!data || typeof data !== 'object') {
          frame.contentWindow?.postMessage(
            { payload: { error: 'Invalid save payload', ok: false }, type: 'plobi:saved' },
            '*'
          )

          return
        }
        void (async () => {
          try {
            const nextBytes = serializeOfficePayload(path, latestBytesRef.current, data)
            await writeDesktopFileBufferAtomic(path, nextBytes)
            latestBytesRef.current = nextBytes
            frame.contentWindow?.postMessage({ payload: { ok: true }, type: 'plobi:saved' }, '*')
          } catch (saveErr) {
            frame.contentWindow?.postMessage(
              {
                payload: {
                  error: saveErr instanceof Error ? saveErr.message : String(saveErr),
                  ok: false
                },
                type: 'plobi:saved'
              },
              '*'
            )
          }
        })()
      }
    }

    window.addEventListener('message', onMessage)

    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [onOpenFile, path])

  if (error || loadFailed) {
    return null
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {loading || !pluginReady ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-(--ui-sidebar-surface-background)/80 text-[0.72rem] text-muted-foreground">
          正在加载 Office 编辑器…
        </div>
      ) : null}
      <iframe
        className="size-full border-0 bg-white"
        data-office-plugin-frame="true"
        onError={() => {
          setLoadFailed(true)
          onFallback?.()
        }}
        ref={frameRef}
        sandbox="allow-scripts allow-downloads"
        src={src}
        title={payload?.name ?? path}
      />
    </div>
  )
}
