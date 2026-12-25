import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { openExternalLink } from '@/lib/external-link'
import { mediaExternalUrl, mediaName } from '@/lib/media'
import { cn } from '@/lib/utils'

import { OfficePdfFallback } from './office-pdf-fallback'

interface OfficeSdkStatus {
  available?: boolean
  hasEditor?: boolean
  hasGenOffice?: boolean
  hasGenOfficeCli?: boolean
  hasLibreOffice?: boolean
  hasRuntime?: boolean
  kitVersion?: string | null
  ok?: boolean
  target?: string
}

interface OfficeSdkMessage {
  code?: string
  detail?: string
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

interface SdkFailure {
  code?: string
  message: string
}

export type OfficePreferredEngine = 'auto' | 'genoffice' | 'officesdk' | 'libreoffice'
type ActiveOfficeEngine = 'genoffice' | 'officesdk' | 'libreoffice'

const SDK_BOOT_TIMEOUT_MS = 20_000

function badgeForPath(path: string): string {
  const ext = path.split(/[?#]/u)[0]?.split('.').pop()?.toUpperCase() ?? ''

  return ext || 'OFFICE'
}

export function OfficeSdkFrame({
  openExternalLabel,
  onFallback,
  path,
  pluginId = 'office',
  preferredEngine = 'auto',
  saveLabel,
  savedLabel,
  savingLabel
}: {
  onFallback: () => void
  openExternalLabel: string
  path: string
  pluginId?: string
  preferredEngine?: OfficePreferredEngine
  saveLabel: string
  savedLabel: string
  savingLabel: string
}) {
  const serviceBase = `/api/plugins/${encodeURIComponent(pluginId)}/service`
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [baseUrl, setBaseUrl] = useState<string | null>(null)
  const [activeEngine, setActiveEngine] = useState<ActiveOfficeEngine>('genoffice')
  const [hasLibreOffice, setHasLibreOffice] = useState(false)
  const [hasOfficeSdk, setHasOfficeSdk] = useState(false)
  const [checking, setChecking] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState<'edit' | 'readonly'>('edit')
  const [ready, setReady] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [sdkFailure, setSdkFailure] = useState<SdkFailure | null>(null)
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setChecking(true)
    setReady(false)
    setDirty(false)
    setSaving(false)
    setJustSaved(false)
    setSaveError(null)
    setSdkFailure(null)
    setPdfPreviewError(null)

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
          desktop.api<OfficeSdkStatus>({ path: `${serviceBase}/status` })
        ])

        if (cancelled) {
          return
        }

        const resolvedBase = (conn?.baseUrl ?? '').trim().replace(/\/+$/u, '')

        if (!resolvedBase) {
          onFallback()

          return
        }

        const libreOk = Boolean(status?.hasLibreOffice)
        const genOfficeOk = Boolean(status?.hasGenOffice)
        const officeSdkOk = Boolean(status?.available)

        setHasLibreOffice(libreOk)
        setHasOfficeSdk(officeSdkOk)
        setBaseUrl(resolvedBase)

        if (preferredEngine === 'libreoffice') {
          if (libreOk) {
            setActiveEngine('libreoffice')
            setSdkFailure({ code: 'preferred-libreoffice', message: '' })
            setChecking(false)
            return
          }
          onFallback()
          return
        }

        if (preferredEngine === 'genoffice') {
          if (genOfficeOk) {
            setActiveEngine('genoffice')
            setChecking(false)
            return
          }
          if (libreOk) {
            setActiveEngine('libreoffice')
            setSdkFailure({
              code: 'genoffice-unavailable',
              message: 'GenOffice 引擎尚未构建，已切换为 LibreOffice 保版式只读预览'
            })
            setChecking(false)
            return
          }
          onFallback()
          return
        }

        if (preferredEngine === 'officesdk') {
          if (officeSdkOk) {
            setActiveEngine('officesdk')
            setChecking(false)
            return
          }
          if (libreOk) {
            setActiveEngine('libreoffice')
            setSdkFailure({
              code: 'sdk-unavailable',
              message: 'OfficeSDK 编辑器未安装，已切换为保版式只读预览'
            })
            setChecking(false)
            return
          }
          onFallback()
          return
        }

        // auto: GenOffice first -> OfficeSDK -> LibreOffice PDF -> builtin fallback
        if (genOfficeOk) {
          setActiveEngine('genoffice')
          setChecking(false)
          return
        }

        if (officeSdkOk) {
          setActiveEngine('officesdk')
          setChecking(false)
          return
        }

        if (libreOk) {
          setActiveEngine('libreoffice')
          setSdkFailure({
            code: 'sdk-unavailable',
            message: '未检测到 GenOffice 或 OfficeSDK 引擎，已切换为保版式只读预览'
          })
          setChecking(false)
          return
        }

        onFallback()
      } catch {
        if (!cancelled) {
          onFallback()
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [attempt, onFallback, path, preferredEngine, serviceBase])

  const iframeSrc = useMemo(() => {
    if (!baseUrl || activeEngine === 'libreoffice') {
      return null
    }

    const qs = new URLSearchParams({
      lang: 'zh-CN',
      mode,
      path
    }).toString()

    if (activeEngine === 'genoffice') {
      return `${baseUrl}${serviceBase}/genoffice/host?${qs}`
    }

    return `${baseUrl}${serviceBase}/host?${qs}`
  }, [activeEngine, baseUrl, mode, path, serviceBase])

  const previewPdfUrl = useMemo(() => {
    if (!baseUrl) {
      return null
    }

    const qs = new URLSearchParams({ path }).toString()

    return `${baseUrl}${serviceBase}/preview-pdf?${qs}`
  }, [baseUrl, path, serviceBase])

  useEffect(() => {
    if (!iframeSrc || ready || sdkFailure) {
      return
    }

    const timer = window.setTimeout(() => {
      setSdkFailure({
        code: 'timeout',
        message: `${activeEngine === 'genoffice' ? 'GenOffice' : 'OfficeSDK'} 启动超时`
      })
    }, SDK_BOOT_TIMEOUT_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [activeEngine, iframeSrc, ready, sdkFailure])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current

      if (!frame || event.source !== frame.contentWindow) {
        return
      }

      const msg = event.data as OfficeSdkMessage | null | undefined

      const allowedSources = new Set([
        'plobi-office-sdk',
        'plobi-genoffice',
        `plobi-${pluginId}`,
        `plobi-plugin-${pluginId}`
      ])

      if (!msg || !msg.source || !allowedSources.has(msg.source) || typeof msg.type !== 'string') {
        return
      }

      if (msg.type === 'ready') {
        setReady(true)
        setDirty(Boolean(msg.unsaved))
        setSaveError(null)
        setSdkFailure(null)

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
        console.warn(`[OfficeSdkFrame] ${activeEngine} error:`, msg.code, msg.message, msg.detail)
        if (!ready) {
          // In auto mode, gracefully fall back from GenOffice to OfficeSDK if available
          if (preferredEngine === 'auto' && activeEngine === 'genoffice' && hasOfficeSdk) {
            setReady(false)
            setActiveEngine('officesdk')
            setSdkFailure(null)
            return
          }
          setSdkFailure({
            code: msg.code,
            message: msg.message || `${activeEngine === 'genoffice' ? 'GenOffice' : 'OfficeSDK'} 解析失败`
          })
        } else {
          setSaveError(msg.message || '文档同步异常')
        }
      }
    }

    window.addEventListener('message', onMessage)

    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [activeEngine, hasOfficeSdk, pluginId, preferredEngine, ready])

  const triggerSave = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      { source: `plobi-${pluginId}-host`, type: 'save' },
      '*'
    )
  }, [pluginId])

  const openExternal = useCallback(() => {
    void openExternalLink(mediaExternalUrl(path))
  }, [path])

  const retrySdk = useCallback(() => {
    setAttempt(v => v + 1)
  }, [])

  const engineBadge = activeEngine === 'genoffice' ? 'GenOffice' : activeEngine === 'officesdk' ? 'OfficeSDK' : 'LibreOffice'

  if (checking || !baseUrl) {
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

        {!sdkFailure ? (
          <span className="shrink-0 rounded bg-(--ui-bg-elevated) px-1.5 py-0.5 text-[0.56rem] text-muted-foreground">
            {engineBadge}
          </span>
        ) : null}

        {!sdkFailure && dirty ? (
          <span className="shrink-0 text-[0.6rem] text-amber-600">未保存</span>
        ) : !sdkFailure && justSaved ? (
          <span className="shrink-0 text-[0.6rem] text-emerald-600">{savedLabel}</span>
        ) : null}
        {!sdkFailure && saveError ? (
          <span className="max-w-44 shrink-0 truncate text-[0.6rem] text-destructive" title={saveError}>
            {saveError}
          </span>
        ) : null}

        {!sdkFailure ? (
          <>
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
          </>
        ) : (
          <>
            <button
              className="inline-flex shrink-0 items-center gap-1 rounded border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[0.6rem] text-foreground transition-colors hover:bg-accent"
              onClick={retrySdk}
              type="button"
            >
              <Codicon name="refresh" size="0.68rem" />
              <span>重试编辑</span>
            </button>
            <button
              className="inline-flex shrink-0 items-center gap-1 rounded border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[0.6rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={onFallback}
              type="button"
            >
              <span>纯文本</span>
            </button>
          </>
        )}

        <button
          className="inline-flex shrink-0 items-center gap-1 rounded border border-(--ui-stroke-tertiary) px-1.5 py-0.5 text-[0.6rem] text-foreground transition-colors hover:bg-accent"
          onClick={openExternal}
          type="button"
        >
          <Codicon name="link-external" size="0.68rem" />
          <span>{openExternalLabel}</span>
        </button>
      </div>

      {sdkFailure ? (
        <>
          {sdkFailure.code !== 'preferred-libreoffice' ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[0.66rem] text-amber-900">
              <Codicon className="shrink-0 text-amber-600" name="warning" size="0.8rem" />
              <span className="min-w-0 flex-1 truncate">
                {engineBadge} 引擎暂未解析此文件
                {sdkFailure.code ? `（${sdkFailure.code}）` : ''}
                {hasLibreOffice && !pdfPreviewError
                  ? '，已自动切换为 LibreOffice 保版式只读预览。'
                  : `：${pdfPreviewError || sdkFailure.message}`}
              </span>
            </div>
          ) : null}
          {hasLibreOffice && previewPdfUrl && !pdfPreviewError ? (
            <OfficePdfFallback onError={setPdfPreviewError} pdfUrl={previewPdfUrl} />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-(--ui-sidebar-surface-background) px-6 text-center">
              <Codicon className="text-muted-foreground" name="warning" size="1.4rem" />
              <div className="max-w-md space-y-1">
                <p className="text-[0.8rem] font-medium text-foreground">无法直接渲染此文档</p>
                <p className="text-[0.68rem] leading-relaxed text-muted-foreground">
                  {pdfPreviewError || sdkFailure.message}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  className="rounded border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) px-3 py-1 text-[0.68rem] text-foreground hover:bg-accent"
                  onClick={openExternal}
                  type="button"
                >
                  {openExternalLabel}
                </button>
                <button
                  className="rounded border border-(--ui-stroke-tertiary) px-3 py-1 text-[0.68rem] text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={onFallback}
                  type="button"
                >
                  查看纯文本内容
                </button>
              </div>
            </div>
          )}
        </>
      ) : iframeSrc ? (
        <iframe
          className="min-h-0 flex-1 border-0 bg-white"
          data-office-sdk-frame="true"
          key={`${activeEngine}:${path}:${mode}:${attempt}`}
          onError={() =>
            setSdkFailure({
              code: 'iframe-error',
              message: 'Office 编辑器页面加载失败'
            })
          }
          ref={frameRef}
          src={iframeSrc}
          title={mediaName(path) || path}
        />
      ) : null}
    </div>
  )
}
