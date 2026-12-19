import { SiBaidu, SiBilibili, SiDuckduckgo, SiGithub } from '@icons-pack/react-simple-icons'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { isTauriRuntime, tauriInvoke } from '@/lib/bridge/runtime'
import { cn } from '@/lib/utils'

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
export type BrowserMode = 'cdp' | 'preview'

export interface SearchEngineDef {
  id: BrowserEngineId
  label: string
  host: string
  path: string
  queryParam: string
}

export interface CdpTarget {
  id: string
  title: string
  url: string
  type: string
}

export interface CdpStatus {
  connected: boolean
  port: number
  browser?: string
  wsUrl?: string
  profileDir: string
  targets: CdpTarget[]
  error?: string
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
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState<BrowserMode>('preview')
  const [engineId, setEngineId] = useState<BrowserEngineId>(loadPreferredEngineId)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const [notice, setNotice] = useState<null | string>(null)
  const [iframeTick, setIframeTick] = useState(0)

  // CDP Agent Browser track
  const [cdpStatus, setCdpStatus] = useState<CdpStatus | null>(null)
  const [cdpBusy, setCdpBusy] = useState(false)

  const currentUrl = historyIndex >= 0 ? (history[historyIndex] ?? '') : ''
  const canBack = historyIndex > 0
  const canForward = historyIndex >= 0 && historyIndex < history.length - 1
  const activeEngine = SEARCH_ENGINES.find(item => item.id === engineId) ?? SEARCH_ENGINES[0]

  const refreshCdpStatus = useCallback(async () => {
    if (!isTauriRuntime()) {
      setCdpStatus({
        connected: false,
        error: '仅在桌面端运行时可探测本地受控 Chromium/CDP 会话。',
        port: 9222,
        profileDir: '',
        targets: []
      })

      return
    }

    try {
      const next = await tauriInvoke<CdpStatus>('plobi_browser_cdp_status', { port: 9222 })
      setCdpStatus(next)
    } catch (err) {
      setCdpStatus({
        connected: false,
        error: err instanceof Error ? err.message : String(err),
        port: 9222,
        profileDir: '',
        targets: []
      })
    }
  }, [])

  useEffect(() => {
    if (mode === 'cdp') {
      void refreshCdpStatus()
    }
  }, [mode, refreshCdpStatus])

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
    setNotice(null)
    setUrl(next)

    if (mode === 'cdp' && cdpStatus?.connected && isTauriRuntime()) {
      void tauriInvoke('plobi_browser_cdp_open_tab', { port: cdpStatus.port, url: next })
        .then(() => {
          setNotice('已在受控 Chromium (CDP) 新页签打开。')

          return refreshCdpStatus()
        })
        .catch(err => setError(err instanceof Error ? err.message : String(err)))

      return
    }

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
    if (mode === 'cdp') {
      void refreshCdpStatus()

      return
    }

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

  const handleLaunchCdp = async () => {
    if (!isTauriRuntime()) {
      return
    }

    setCdpBusy(true)
    setError(null)

    try {
      const next = await tauriInvoke<CdpStatus>('plobi_browser_cdp_launch', { port: 9222 })
      setCdpStatus(next)

      if (next.connected) {
        setNotice('受控 Chromium 已启动并挂载持久 Profile，Cookie 与登录状态会自动保存。')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCdpBusy(false)
    }
  }

  const handleActivateCdpTab = async (targetId: string) => {
    try {
      await tauriInvoke('plobi_browser_cdp_activate_tab', { port: cdpStatus?.port ?? 9222, targetId })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCloseCdpTab = async (targetId: string) => {
    try {
      await tauriInvoke('plobi_browser_cdp_close_tab', { port: cdpStatus?.port ?? 9222, targetId })
      await refreshCdpStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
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
          disabled={!canBack || mode === 'cdp'}
          onClick={goBack}
          title={labels.back}
          type="button"
        >
          <Codicon name="arrow-left" size="0.85rem" />
        </button>
        <button
          aria-label={labels.forward}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-35"
          disabled={!canForward || mode === 'cdp'}
          onClick={goForward}
          title={labels.forward}
          type="button"
        >
          <Codicon name="arrow-right" size="0.85rem" />
        </button>
        <button
          aria-label={labels.reload}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-35"
          disabled={mode === 'preview' && !currentUrl}
          onClick={refresh}
          title={labels.reload}
          type="button"
        >
          <Codicon name={loading || cdpBusy ? 'loading' : 'refresh'} size="0.85rem" spinning={loading || cdpBusy} />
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

        {/* Dual-track switcher */}
        <div className="flex h-7 shrink-0 items-center rounded-full border border-(--ui-stroke-tertiary) bg-foreground/[0.03] p-0.5 text-[0.64rem]">
          <button
            className={cn(
              'rounded-full px-2 py-0.5 transition-all',
              mode === 'preview'
                ? 'bg-(--dl-card-bg) font-medium text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => setMode('preview')}
            type="button"
          >
            预览
          </button>
          <button
            className={cn(
              'flex items-center gap-1 rounded-full px-2 py-0.5 transition-all',
              mode === 'cdp'
                ? 'bg-(--dl-card-bg) font-medium text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-testid="browser-mode-cdp"
            onClick={() => setMode('cdp')}
            type="button"
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                cdpStatus?.connected ? 'bg-emerald-500' : 'bg-muted-foreground/40'
              )}
            />
            Agent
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
        {mode === 'cdp' ? (
          <div className="flex h-full flex-col gap-3 overflow-y-auto p-4" data-testid="browser-cdp-panel">
            <div className="dl-card flex items-center justify-between gap-3 p-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      cdpStatus?.connected ? 'bg-emerald-500' : 'bg-amber-500'
                    )}
                  />
                  <span className="truncate text-[0.8rem] font-medium text-foreground">
                    {cdpStatus?.connected ? '受控 Chromium (CDP) 已连接' : '受控 Chromium (CDP) 未启动'}
                  </span>
                </div>
                <p className="mt-1 truncate text-[0.66rem] text-muted-foreground">
                  {cdpStatus?.connected
                    ? `${cdpStatus.browser ?? 'Chromium'} · 端口 ${cdpStatus.port}`
                    : '启动后会使用独立的持久 Profile，自动保存 Cookie、登录态与密码，并供 Agent 通过 CDP 丝滑操控。'}
                </p>
              </div>
              {!cdpStatus?.connected ? (
                <button
                  className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-[0.7rem] font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90 disabled:opacity-50"
                  disabled={cdpBusy}
                  onClick={() => void handleLaunchCdp()}
                  type="button"
                >
                  {cdpBusy ? '启动中…' : '启动受控浏览器'}
                </button>
              ) : (
                <button
                  className="shrink-0 rounded-full border border-(--ui-stroke-secondary) bg-background px-2.5 py-1 text-[0.68rem] font-medium text-foreground hover:bg-muted"
                  onClick={() => void refreshCdpStatus()}
                  type="button"
                >
                  刷新页签
                </button>
              )}
            </div>

            {cdpStatus?.connected ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[0.7rem] font-medium text-muted-foreground">
                    已打开页签（{cdpStatus.targets.length}）
                  </span>
                  {currentUrl ? (
                    <button
                      className="text-[0.68rem] text-primary hover:underline"
                      onClick={() => navigate(currentUrl)}
                      type="button"
                    >
                      在 CDP 中打开当前网址
                    </button>
                  ) : null}
                </div>
                {cdpStatus.targets.length ? (
                  <div className="flex flex-col gap-1.5">
                    {cdpStatus.targets.map(target => (
                      <div
                        className="dl-card flex items-center gap-2.5 px-3 py-2"
                        key={target.id}
                      >
                        <Codicon name="globe" size="0.85rem" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[0.74rem] font-medium text-foreground">
                            {target.title || '新标签页'}
                          </p>
                          <p className="truncate text-[0.64rem] text-muted-foreground">{target.url}</p>
                        </div>
                        <button
                          className="shrink-0 rounded-md border border-(--ui-stroke-tertiary) px-2 py-0.5 text-[0.64rem] text-foreground hover:bg-muted"
                          onClick={() => void handleActivateCdpTab(target.id)}
                          type="button"
                        >
                          切到前台
                        </button>
                        <button
                          aria-label="关闭页签"
                          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => void handleCloseCdpTab(target.id)}
                          type="button"
                        >
                          <Codicon name="close" size="0.72rem" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-(--ui-stroke-secondary) py-8 text-center text-[0.7rem] text-muted-foreground">
                    暂无打开的网页，在上方地址栏输入网址或搜索词即可新建 CDP 页签。
                  </div>
                )}
              </div>
            ) : null}

            {cdpStatus?.profileDir ? (
              <p className="px-0.5 text-[0.64rem] text-(--ui-text-tertiary)">
                持久数据目录：<code>{cdpStatus.profileDir}</code>
              </p>
            ) : null}
          </div>
        ) : currentUrl ? (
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
      </div>
    </div>
  )
}
