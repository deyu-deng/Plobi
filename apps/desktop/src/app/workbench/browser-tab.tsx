import { useStore } from '@nanostores/react'
import { SiBaidu, SiBilibili, SiDuckduckgo, SiGithub } from '@icons-pack/react-simple-icons'
import { useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { isTauriRuntime, tauriInvoke } from '@/lib/bridge/runtime'

import { $browserAgentState, stopBrowserAgent } from './browser-agent-state'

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

export type BrowserEngineId = 'baidu' | 'bilibili' | 'bing' | 'ddg' | 'github' | 'google'

export interface SearchEngineDef {
  id: BrowserEngineId
  label: string
  host: string
  path: string
  queryParam: string
}

export const SEARCH_ENGINES: SearchEngineDef[] = [
  {
    id: 'bing',
    label: 'Bing',
    host: 'www.bing.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'google',
    label: 'Google',
    host: 'www.google.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'baidu',
    label: '百度',
    host: 'www.baidu.com',
    path: '/s',
    queryParam: 'wd'
  },
  {
    id: 'ddg',
    label: 'DuckDuckGo',
    host: 'duckduckgo.com',
    path: '/',
    queryParam: 'q'
  },
  {
    id: 'github',
    label: 'GitHub',
    host: 'github.com',
    path: '/search',
    queryParam: 'q'
  },
  {
    id: 'bilibili',
    label: 'Bilibili',
    host: 'search.bilibili.com',
    path: '/all',
    queryParam: 'keyword'
  }
]

const QUICK_BOOKMARKS: Array<{ engineId?: BrowserEngineId; icon?: string; label: string; target: string }> = [
  { engineId: 'bing', label: 'Bing', target: 'www.bing.com' },
  { engineId: 'google', label: 'Google', target: 'www.google.com' },
  { engineId: 'github', label: 'GitHub', target: 'github.com' },
  { engineId: 'bilibili', label: 'Bilibili', target: 'www.bilibili.com' },
  { engineId: 'baidu', label: '百度', target: 'www.baidu.com' },
  { icon: 'server', label: 'Localhost 5173', target: 'localhost:5173' }
]

const STORAGE_ENGINE_KEY = 'plobi.browser.searchEngine'

/** Authentic multi-color Google "G" mark. */
function GoogleBrandIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" height={size} viewBox="0 0 24 24" width={size}>
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  )
}

/** Authentic colored Microsoft Bing ribbon mark. */
function BingBrandIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" height={size} viewBox="0 0 24 24" width={size}>
      <defs>
        <linearGradient id="plobi-bing-g" x1="0%" x2="100%" y1="0%" y2="100%">
          <stop offset="0%" stopColor="#1BA1E2" />
          <stop offset="100%" stopColor="#008373" />
        </linearGradient>
      </defs>
      <path
        d="M5 3v15.4l4.8 2.6 9.2-5.3v-4.2l-6.4-2.3 1.4 3.4 2.1 1-4.3 2.5-2.9-1.6V5L5 3z"
        fill="url(#plobi-bing-g)"
      />
    </svg>
  )
}

function SearchEngineIcon({ engineId, size = 14 }: { engineId: BrowserEngineId; size?: number }) {
  switch (engineId) {
    case 'google':
      return <GoogleBrandIcon size={size} />
    case 'bing':
      return <BingBrandIcon size={size} />
    case 'baidu':
      return <SiBaidu color="#2932E1" size={size} />
    case 'ddg':
      return <SiDuckduckgo color="#DE5833" size={size} />
    case 'github':
      return <SiGithub className="text-[#181717] dark:text-[#F0F6FC]" color="currentColor" size={size} />
    case 'bilibili':
      return <SiBilibili color="#FB7299" size={size} />
  }
}

/** Minimal vector pointer shown while the Agent is actively driving the browser. */
function AgentCursorOverlay({ actionLabel, x, y }: { actionLabel: string; x: number; y: number }) {
  return (
    <div
      className="pointer-events-none absolute z-30 transition-all duration-500 ease-out"
      data-testid="browser-agent-cursor"
      style={{ left: `${Math.min(92, Math.max(4, x))}%`, top: `${Math.min(88, Math.max(6, y))}%` }}
    >
      <div className="relative -translate-x-1 -translate-y-1">
        <span className="absolute -inset-2 animate-ping rounded-full bg-primary/25" />
        <svg
          aria-hidden="true"
          className="relative drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]"
          height={20}
          viewBox="0 0 24 24"
          width={20}
        >
          <path
            d="M4 3l7.2 17 2.4-6.4L20 11.2 4 3z"
            fill="#111827"
            stroke="#ffffff"
            strokeLinejoin="round"
            strokeWidth={1.7}
          />
        </svg>
        {actionLabel ? (
          <div className="mt-1 ml-4 max-w-64 truncate rounded-full bg-neutral-900/92 px-3 py-1 text-[0.68rem] font-medium text-white shadow-lg backdrop-blur-md">
            {actionLabel}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function buildSearchUrl(engine: SearchEngineDef, query: string): string {
  const url = new URL(`https://${engine.host}${engine.path}`)
  url.searchParams.set(engine.queryParam, query)

  return url.toString()
}

function loadPreferredEngineId(): BrowserEngineId {
  try {
    const saved = window.localStorage.getItem(STORAGE_ENGINE_KEY) as BrowserEngineId | null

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
  const agentState = useStore($browserAgentState)
  const [url, setUrl] = useState('')
  const [engineId, setEngineId] = useState<BrowserEngineId>(loadPreferredEngineId)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const [iframeTick, setIframeTick] = useState(0)

  const currentUrl = agentState.url || (historyIndex >= 0 ? (history[historyIndex] ?? '') : '')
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

  const selectEngine = (nextId: BrowserEngineId) => {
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
              className="flex h-5 items-center gap-1 rounded-full px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              data-testid="browser-engine-trigger"
              onClick={() => setEngineMenuOpen(open => !open)}
              title={`切换搜索引擎（当前：${activeEngine.label}）`}
              type="button"
            >
              <SearchEngineIcon engineId={activeEngine.id} size={13} />
              <Codicon name="chevron-down" size="0.62rem" />
            </button>
            {engineMenuOpen ? (
              <div
                className="absolute top-7 left-0 z-30 w-40 rounded-xl border border-border bg-popover p-1 shadow-xl"
                role="menu"
              >
                {SEARCH_ENGINES.map(engine => (
                  <button
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.72rem] text-foreground hover:bg-accent"
                    data-active={engine.id === activeEngine.id || undefined}
                    key={engine.id}
                    onClick={() => selectEngine(engine.id)}
                    role="menuitem"
                    type="button"
                  >
                    <SearchEngineIcon engineId={engine.id} size={14} />
                    <span className="flex-1 truncate">{engine.label}</span>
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
          title="在原生窗口打开（共享系统 Cookie / 钥匙串自动填充）"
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

      <div className="relative min-h-0 flex-1 bg-background">
        {currentUrl ? (
          <div className="absolute inset-0 flex flex-col" data-testid="browser-webview-host">
            <iframe
              className="min-h-0 w-full flex-1 border-0 bg-background"
              key={`${currentUrl}#${iframeTick}`}
              onError={() => {
                setError(labels.loadFailed)
                setLoading(false)
              }}
              onLoad={() => setLoading(false)}
              ref={iframeRef}
              sandbox="allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation"
              src={currentUrl}
              title={currentUrl}
            />
          </div>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-8 text-center">
            <div className="flex flex-col items-center gap-2">
              <div className="grid size-11 place-items-center rounded-2xl border border-(--ui-stroke-secondary) bg-(--dl-card-bg) shadow-xs">
                <SearchEngineIcon engineId={activeEngine.id} size={22} />
              </div>
              <p className="text-[0.9rem] font-medium text-foreground">{labels.newTabTitle}</p>
              <p className="max-w-xs text-[0.7rem] text-(--ui-text-tertiary)">{labels.newTabBody}</p>
            </div>
            <div className="grid w-full max-w-sm grid-cols-3 gap-2.5">
              {QUICK_BOOKMARKS.map(item => (
                <button
                  className="dl-card dl-card-interactive flex flex-col items-center justify-center gap-2 px-2 py-3 text-[0.72rem] font-medium text-foreground"
                  key={item.target}
                  onClick={() => navigate(item.target)}
                  type="button"
                >
                  {item.engineId ? (
                    <SearchEngineIcon engineId={item.engineId} size={18} />
                  ) : (
                    <Codicon name={item.icon ?? 'globe'} size="1.05rem" />
                  )}
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Antigravity-style seamless Agent takeover overlay */}
        {agentState.active ? (
          <>
            <AgentCursorOverlay
              actionLabel={agentState.actionLabel}
              x={agentState.cursorX}
              y={agentState.cursorY}
            />
            <button
              className="absolute bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-rose-500 px-4 py-1.5 text-[0.74rem] font-medium text-white shadow-lg transition-transform hover:scale-105 hover:bg-rose-600 active:scale-95"
              data-testid="browser-agent-stop"
              onClick={stopBrowserAgent}
              type="button"
            >
              <span className="size-2.5 rounded-[2px] bg-white" />
              Stop
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
