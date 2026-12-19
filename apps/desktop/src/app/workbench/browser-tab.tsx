import { useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { isTauriRuntime, tauriInvoke } from '@/lib/bridge/runtime'

export interface BrowserTabLabels {
  placeholder: string
  back: string
  forward: string
  reload: string
  go: string
  newTabTitle: string
  newTabBody: string
  loadFailed: string
  invalidUrl: string
}

export interface SearchEngineDef {
  id: string
  label: string
  shortLabel: string
  host: string
  path: string
  queryParam: string
}

export const SEARCH_ENGINES: SearchEngineDef[] = [
  {
    id: 'bing',
    label: 'Bing',
    shortLabel: 'B',
    host: 'www.bing.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'google',
    label: 'Google',
    shortLabel: 'G',
    host: 'www.google.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'baidu',
    label: '百度',
    shortLabel: '百',
    host: 'www.baidu.com',
    path: '/s',
    queryParam: 'wd'
  },
  {
    id: 'ddg',
    label: 'DuckDuckGo',
    shortLabel: 'D',
    host: 'duckduckgo.com',
    path: '/',
    queryParam: 'q'
  },
  {
    id: 'github',
    label: 'GitHub',
    shortLabel: 'GH',
    host: 'github.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'bilibili',
    label: 'Bilibili',
    shortLabel: 'B站',
    host: 'search.bilibili.com',
    path: '/all',
    queryParam: 'keyword'
  }
]

const QUICK_BOOKMARKS = [
  { label: 'Bing', target: 'www.bing.com', icon: 'search' },
  { label: 'Google', target: 'www.google.com', icon: 'globe' },
  { label: 'GitHub', target: 'github.com', icon: 'github' },
  { label: 'Bilibili', target: 'www.bilibili.com', icon: 'play-circle' },
  { label: 'Localhost 3000', target: 'localhost:3000', icon: 'server' },
  { label: 'Localhost 5173', target: 'localhost:5173', icon: 'server' }
] as const

const STORAGE_ENGINE_KEY = 'plobi.browser.searchEngine'

function buildSearchUrl(engine: SearchEngineDef, query: string): string {
  const url = new URL(`https://${engine.host}${engine.path}`)
  url.searchParams.set(engine.queryParam, query)

  return url.toString()
}

function loadPreferredEngineId(): string {
  try {
    const saved = window.localStorage.getItem(STORAGE_ENGINE_KEY)

    if (saved && SEARCH_ENGINES.some(engine => engine.id === saved)) {
      return saved
    }
  } catch {
    // ignore storage errors
  }

  return 'bing'
}

export function normalizeBrowserUrl(raw: string): string {
  const value = raw.trim()

  if (!value) {
    return ''
  }

  if (/^https?:\/\//iu.test(value)) {
    return value
  }

  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/iu.test(value)) {
    return `http://${value}`
  }

  if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) {
    return ''
  }

  return `https://${value}`
}

/**
 * Resolves address-bar input as either a direct URL or a multi-search-engine query.
 * Explicit non-http schemes (javascript:, file:, data:, etc.) return empty string.
 */
export function resolveBrowserInput(raw: string, engineId = 'bing'): string {
  const value = raw.trim()

  if (!value) {
    return ''
  }

  if (/^https?:\/\//iu.test(value)) {
    return value
  }

  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/iu.test(value)) {
    return `http://${value}`
  }

  if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) {
    return ''
  }

  const looksLikeHost = /^[^\s]+\.[a-z]{2,}(:\d+)?(\/.*)?$/iu.test(value)

  if (!looksLikeHost) {
    const engine = SEARCH_ENGINES.find(item => item.id === engineId) ?? SEARCH_ENGINES[0]

    return buildSearchUrl(engine, value)
  }

  return `https://${value}`
}

async function openInNativeWindow(targetUrl: string): Promise<{ ok: boolean; error?: string }> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<{ ok: boolean; error?: string }>('plobi_browser_open_window', {
        title: undefined,
        url: targetUrl
      })
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err), ok: false }
    }
  }

  window.open(targetUrl, '_blank', 'noopener,noreferrer')

  return { ok: true }
}

export function BrowserTabPanel({ labels }: { labels: BrowserTabLabels }) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const engineMenuRef = useRef<HTMLDivElement | null>(null)
  const [url, setUrl] = useState('')
  const [engineId, setEngineId] = useState<string>(loadPreferredEngineId)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const [notice, setNotice] = useState<null | string>(null)
  const [iframeTick, setIframeTick] = useState(0)

  const currentUrl = historyIndex >= 0 ? (history[historyIndex] ?? '') : ''
  const canBack = historyIndex > 0
  const canForward = historyIndex >= 0 && historyIndex < history.length - 1
  const activeEngine = SEARCH_ENGINES.find(item => item.id === engineId) ?? SEARCH_ENGINES[0]

  useEffect(() => {
    if (!engineMenuOpen) {
      return
    }

    const onDown = (event: MouseEvent) => {
      if (engineMenuRef.current && !engineMenuRef.current.contains(event.target as Node)) {
        setEngineMenuOpen(false)
      }
    }

    window.addEventListener('mousedown', onDown)

    return () => window.removeEventListener('mousedown', onDown)
  }, [engineMenuOpen])

  const selectEngine = (nextId: string) => {
    setEngineId(nextId)
    setEngineMenuOpen(false)

    try {
      window.localStorage.setItem(STORAGE_ENGINE_KEY, nextId)
    } catch {
      // ignore storage errors
    }
  }

  const navigate = (raw: string) => {
    const next = resolveBrowserInput(raw, engineId)

    if (!next) {
      setError(labels.invalidUrl)

      return
    }

    setError(null)
    setNotice(null)
    setUrl(next)
    setLoading(true)
    setHistory(prev => [...prev.slice(0, historyIndex + 1), next])
    setHistoryIndex(prev => prev + 1)
  }

  const goBack = () => {
    if (!canBack) {
      return
    }

    const nextIndex = historyIndex - 1
    setHistoryIndex(nextIndex)
    setUrl(history[nextIndex] ?? '')
    setError(null)
    setLoading(true)
  }

  const goForward = () => {
    if (!canForward) {
      return
    }

    const nextIndex = historyIndex + 1
    setHistoryIndex(nextIndex)
    setUrl(history[nextIndex] ?? '')
    setError(null)
    setLoading(true)
  }

  const refresh = () => {
    if (!currentUrl) {
      return
    }

    setLoading(true)
    setError(null)
    setIframeTick(tick => tick + 1)
  }

  const handleOpenNative = async (target = currentUrl || resolveBrowserInput(url, engineId)) => {
    if (!target) {
      setError(labels.invalidUrl)

      return
    }

    const result = await openInNativeWindow(target)

    if (!result.ok) {
      setError(result.error || labels.loadFailed)

      return
    }

    setError(null)
    setNotice('已在原生浏览器窗口打开（支持系统 Cookie、钥匙串自动填充与完整网页兼容性）。')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        className="flex h-10 shrink-0 items-center gap-1 border-b border-(--ui-stroke-tertiary) px-2"
        data-testid="browser-form"
        onSubmit={event => {
          event.preventDefault()
          navigate(url)
        }}
      >
        <button
          aria-label={labels.back}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-35"
          disabled={!canBack}
          onClick={goBack}
          title={labels.back}
          type="button"
        >
          <Codicon name="arrow-left" size="0.85rem" />
        </button>
        <button
          aria-label={labels.forward}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-35"
          disabled={!canForward}
          onClick={goForward}
          title={labels.forward}
          type="button"
        >
          <Codicon name="arrow-right" size="0.85rem" />
        </button>
        <button
          aria-label={labels.reload}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-35"
          disabled={!currentUrl}
          onClick={refresh}
          title={labels.reload}
          type="button"
        >
          <Codicon name={loading ? 'loading' : 'refresh'} size="0.85rem" spinning={loading} />
        </button>

        <div className="relative flex h-7 min-w-0 flex-1 items-center rounded-full border border-(--ui-stroke-secondary) bg-foreground/[0.03] px-1.5 transition-colors focus-within:border-(--ui-accent) focus-within:bg-background">
          <div className="relative shrink-0" ref={engineMenuRef}>
            <button
              aria-expanded={engineMenuOpen}
              aria-haspopup="menu"
              aria-label={`搜索引擎：${activeEngine.label}`}
              className="flex h-5 items-center gap-0.5 rounded-full px-1.5 text-[0.65rem] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              data-testid="browser-engine-trigger"
              onClick={() => setEngineMenuOpen(open => !open)}
              title={`切换搜索引擎（当前：${activeEngine.label}）`}
              type="button"
            >
              <span>{activeEngine.shortLabel}</span>
              <Codicon name="chevron-down" size="0.65rem" />
            </button>
            {engineMenuOpen ? (
              <div
                className="absolute top-7 left-0 z-30 w-36 rounded-lg border border-border bg-popover p-1 shadow-xl"
                role="menu"
              >
                {SEARCH_ENGINES.map(engine => (
                  <button
                    className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[0.7rem] text-foreground hover:bg-accent"
                    data-active={engine.id === activeEngine.id || undefined}
                    key={engine.id}
                    onClick={() => selectEngine(engine.id)}
                    role="menuitem"
                    type="button"
                  >
                    <span>{engine.label}</span>
                    {engine.id === activeEngine.id ? <Codicon name="check" size="0.72rem" /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <input
            aria-label={labels.placeholder}
            className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-[0.72rem] text-foreground outline-none placeholder:text-(--ui-text-tertiary)"
            onChange={event => setUrl(event.target.value)}
            placeholder={labels.placeholder}
            spellCheck={false}
            value={url}
          />
          <button
            aria-label={labels.go}
            className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            title={labels.go}
            type="submit"
          >
            <Codicon name="arrow-right" size="0.75rem" />
          </button>
        </div>

        <button
          aria-label="在原生窗口打开"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-35"
          disabled={!currentUrl && !url.trim()}
          onClick={() => void handleOpenNative()}
          title="原生窗口打开（共享系统 Cookie / 钥匙串自动填充）"
          type="button"
        >
          <Codicon name="link-external" size="0.82rem" />
        </button>
      </form>

      {error ? (
        <p className="border-b border-(--ui-stroke-tertiary) px-2.5 py-1 text-[0.66rem] text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="border-b border-(--ui-stroke-tertiary) px-2.5 py-1 text-[0.66rem] text-muted-foreground">
          {notice}
        </p>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-background">
        {currentUrl ? (
          <div className="absolute inset-0 flex flex-col" data-testid="browser-webview-host">
            <div className="flex items-center justify-between gap-2 border-b border-(--ui-stroke-tertiary) bg-muted/30 px-2.5 py-1 text-[0.65rem] text-muted-foreground">
              <span className="min-w-0 truncate">
                内嵌预览：部分站点禁止 iframe（如 Google / GitHub）。若空白请点右侧原生窗口打开。
              </span>
              <button
                className="shrink-0 rounded-full border border-(--ui-stroke-secondary) bg-background px-2 py-0.5 text-[0.64rem] font-medium text-foreground hover:bg-muted"
                onClick={() => void handleOpenNative(currentUrl)}
                type="button"
              >
                原生窗口打开
              </button>
            </div>
            <iframe
              className="min-h-0 w-full flex-1 border-0 bg-background"
              key={`${currentUrl}#${iframeTick}`}
              onError={() => {
                setError(labels.loadFailed)
                setLoading(false)
              }}
              onLoad={() => setLoading(false)}
              ref={iframeRef}
              sandbox="allow-forms allow-modals allow-popups allow-same-origin allow-scripts"
              src={currentUrl}
              title={currentUrl}
            />
          </div>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-8 text-center">
            <div className="flex flex-col items-center gap-1.5">
              <Codicon name="globe" size="1.5rem" />
              <p className="text-[0.86rem] font-medium text-foreground">{labels.newTabTitle}</p>
              <p className="max-w-xs text-[0.7rem] text-(--ui-text-tertiary)">{labels.newTabBody}</p>
            </div>
            <div className="grid w-full max-w-sm grid-cols-3 gap-2">
              {QUICK_BOOKMARKS.map(item => (
                <button
                  className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-(--ui-stroke-tertiary) bg-muted/25 px-2 py-2.5 text-[0.7rem] text-foreground transition-colors hover:bg-muted/60"
                  key={item.target}
                  onClick={() => navigate(item.target)}
                  type="button"
                >
                  <Codicon name={item.icon} size="0.95rem" />
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
