import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { openExternalLink } from '@/lib/external-link'
import { mediaExternalUrl, mediaName } from '@/lib/media'
import { cn } from '@/lib/utils'

interface OfficeSdkStatus {
  available?: boolean
  hasEditor?: boolean
  hasRuntime?: boolean
  kitVersion?: string | null
  ok?: boolean
  target?: string
}

interface OfficeSdkMessage {
  documentId?: string
  error?: string
  message?: string
  mode?: 'edit' | 'readonly'
  ok?: boolean
  saving?: boolean
  source?: string
  suite?: string
  type?: string
  unsaved?: boolean
}

const SDK_BOOT_TIMEOUT_MS = 20_000

function badgeForPath(path: string): string {
  const ext = path.split(/[?#]/u)[0]?.split('.').pop()?.toUpperCase() ?? ''

  return ext || 'OFFICE'
}

export function OfficeSdkFrame({
  openExternalLabel,
  onFallback,
  path,
  saveLabel,
  savedLabel,
  savingLabel
}: {
  onFallback: () => void
  openExternalLabel: string
  path: string
  saveLabel: string
  savedLabel: string
  savingLabel: string
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [baseUrl, setBaseUrl] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)
  const [mode, setMode] = useState<'edit' | 'readonly'>('edit')
  const [ready, setReady] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setChecking(true)
    setReady(false)
    setDirty(false)
    setSaving(false)
    setJustSaved(false)
    setSaveError(null)

    void (async () => {
      try {
        const desktop = window.plobiDesktop

        if (!desktop?.api || !desktop?.getConnection) {
          if (!cancelled) {
            onFallback()
          }

          return
        }

        const [conn, status] = await Promise.all([
          desktop.getConnection(),
          desktop.api<OfficeSdkStatus>({ path: '/api/plugins/office/service/status' })
        ])

        if (cancelled) {
          return
        }

        const resolvedBase = (conn?.baseUrl ?? '').trim().replace(/\/+$/u, '')

        if (!status?.available || !resolvedBase) {
          onFallback()

          return
        }

        setBaseUrl(resolvedBase)
        setChecking(false)
      } catch {
        if (!cancelled) {
          onFallback()
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [onFallback, path])

  const iframeSrc = useMemo(() => {
    if (!baseUrl) {
      return null
    }

    const qs = new URLSearchParams({
      lang: 'zh-CN',
      mode,
      path
    }).toString()

    return `${baseUrl}/api/plugins/office/service/host?${qs}`
  }, [baseUrl, mode, path])

  useEffect(() => {
    if (!iframeSrc || ready) {
      return
    }

    const timer = window.setTimeout(() => {
      onFallback()
    }, SDK_BOOT_TIMEOUT_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [iframeSrc, onFallback, ready])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current

      if (!frame || event.source !== frame.contentWindow) {
        return
      }

      const msg = event.data as OfficeSdkMessage | null | undefined

      if (!msg || msg.source !== 'plobi-office-sdk' || typeof msg.type !== 'string') {
        return
      }

      if (msg.type === 'ready') {
        setReady(true)
        setDirty(Boolean(msg.unsaved))
        setSaveError(null)

        return
      }

      if (msg.type === 'dirty') {
        setDirty(Boolean(msg.unsaved))

        if (msg.unsaved) {
          setJustSaved(false)
        }

        return
      }

      if (msg.type === 'saving') {
        setSaving(Boolean(msg.saving))

        return
      }

      if (msg.type === 'saved') {
        setSaving(false)

        if (msg.ok) {
          setDirty(false)
          setSaveError(null)
          setJustSaved(true)
          window.setTimeout(() => setJustSaved(false), 2200)
        } else {
          setSaveError(msg.error || '保存失败')
        }

        return
      }

      if (msg.type === 'error') {
        console.warn('[OfficeSdkFrame] OfficeSDK error:', msg.message)
        if (!ready) {
          onFallback()
        } else {
          setSaveError(msg.message || '文档同步异常')
        }
      }
    }

    window.addEventListener('message', onMessage)

    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [onFallback, ready])

  const triggerSave = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      { source: 'plobi-office-host', type: 'save' },
      '*'
    )
  }, [])

  const openExternal = useCallback(() => {
    void openExternalLink(mediaExternalUrl(path))
  }, [path])

  if (checking || !iframeSrc) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-(--ui-sidebar-surface-background) text-[0.72rem] text-muted-foreground">
        <Codicon className="mr-1.5" name="loading" size="0.9rem" spinning />
        <span>正在启动 Office 渲染引擎…</span>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-white">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-(--ui-stroke-tertiary) bg-(--ui-sidebar-surface-background) px-2">
        <span className="rounded border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[0.58rem] font-medium tracking-wide text-muted-foreground">
          {badgeForPath(path)}
        </span>
        <span className="min-w-0 flex-1 truncate text-[0.68rem] text-foreground">
          {mediaName(path) || path}
        </span>

        {dirty ? (
          <span className="shrink-0 text-[0.6rem] text-amber-600">未保存</span>
        ) : justSaved ? (
          <span className="shrink-0 text-[0.6rem] text-emerald-600">{savedLabel}</span>
        ) : null}
        {saveError ? (
          <span className="max-w-44 shrink-0 truncate text-[0.6rem] text-destructive" title={saveError}>
            {saveError}
          </span>
        ) : null}

        <div className="flex shrink-0 items-center gap-0.5 rounded border border-(--ui-stroke-tertiary) p-0.5">
          <button
            className={cn(
              'rounded px-1.5 py-0.5 text-[0.6rem] transition-colors',
              mode === 'edit'
                ? 'bg-(--ui-bg-elevated) font-medium text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => {
              if (mode !== 'edit') {
                setReady(false)
                setMode('edit')
              }
            }}
            type="button"
          >
            编辑
          </button>
          <button
            className={cn(
              'rounded px-1.5 py-0.5 text-[0.6rem] transition-colors',
              mode === 'readonly'
                ? 'bg-(--ui-bg-elevated) font-medium text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => {
              if (mode !== 'readonly') {
                setReady(false)
                setMode('readonly')
              }
            }}
            type="button"
          >
            只读
          </button>
        </div>

        {mode === 'edit' ? (
          <button
            className="inline-flex shrink-0 items-center gap-1 rounded border border-(--ui-stroke-tertiary) bg-(--ui-bg-elevated) px-1.5 py-0.5 text-[0.6rem] text-foreground transition-colors hover:bg-accent disabled:opacity-40"
            disabled={!ready || saving || !dirty}
            onClick={triggerSave}
            type="button"
          >
            <Codicon name={saving ? 'loading' : 'save'} size="0.68rem" spinning={saving} />
            <span>{saving ? savingLabel : saveLabel}</span>
          </button>
        ) : null}

        <button
          className="inline-flex shrink-0 items-center gap-1 rounded border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[0.6rem] text-foreground transition-colors hover:bg-accent"
          onClick={openExternal}
          type="button"
        >
          <Codicon name="link-external" size="0.68rem" />
          <span>{openExternalLabel}</span>
        </button>
      </div>

      <iframe
        className="min-h-0 flex-1 border-0 bg-white"
        data-office-sdk-frame="true"
        key={`${path}:${mode}`}
        onError={onFallback}
        ref={frameRef}
        src={iframeSrc}
        title={mediaName(path) || path}
      />
    </div>
  )
}
