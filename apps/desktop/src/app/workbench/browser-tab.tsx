import { SiBaidu, SiBilibili, SiDuckduckgo, SiGithub } from '@icons-pack/react-simple-icons'
import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { isTauriRuntime, tauriInvoke, tauriListen } from '@/lib/bridge/runtime'
import { hasOccludingOverlayForRect, setNativeWebviewRect } from '@/store/native-webview-surface'
import { $notifications, notify } from '@/store/notifications'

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

interface BrowserPageTab {
  id: string
  title: string
  url: string
  history: string[]
  historyIndex: number
  loading: boolean
  error: null | string
  tick: number
  navVersion: number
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

function tabTitleFromUrl(url: string, fallbackTitle: string): string {
  if (!url) {
    return fallbackTitle
  }

  try {
    const parsed = new URL(url)

    const query =
      parsed.searchParams.get('q') ||
      parsed.searchParams.get('wd') ||
      parsed.searchParams.get('keyword')

    if (query) {
      return query
    }

    return parsed.hostname.replace(/^www\./i, '') || fallbackTitle
  } catch {
    return fallbackTitle
  }
}

let nextTabSeq = 1

function createBlankTab(defaultTitle: string): BrowserPageTab {
  return {
    id: `btab-${nextTabSeq++}`,
    title: defaultTitle,
    url: '',
    history: [],
    historyIndex: -1,
    loading: false,
    error: null,
    tick: 0,
    navVersion: 0
  }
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

async function syncChildWebview(
  tabId: string,
  url: string,
  bounds: { x: number; y: number; width: number; height: number },
  navigate: boolean
): Promise<{ ok: boolean; error?: string }> {
  try {
    return await tauriInvoke<{ ok: boolean; error?: string }>('plobi_browser_child_sync', {
      bounds,
      navigate,
      tabId,
      url
    })
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), ok: false }
  }
}

function reloadChildWebview(tabId: string): void {
  if (!isTauriRuntime()) {
    return
  }

  void tauriInvoke('plobi_browser_child_reload', { tabId }).catch(() => undefined)
}

function evalNavChildWebview(tabId: string, action: 'back' | 'forward'): void {
  if (!isTauriRuntime()) {
    return
  }

  void tauriInvoke('plobi_browser_child_eval_nav', { action, tabId }).catch(() => undefined)
}

function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//iu.test(raw.trim())
}

function fileNameFromPathOrUrl(pathOrUrl: string): string {
  const cleaned = pathOrUrl.trim()

  if (!cleaned) {
    return ''
  }

  const parts = cleaned.split(/[\\/]/u)

  return parts[parts.length - 1] || cleaned
}

function hideChildWebview(tabId: string): void {
  if (!isTauriRuntime()) {
    return
  }

  void tauriInvoke('plobi_browser_child_hide', { tabId }).catch(() => undefined)
}

function closeChildWebview(tabId: string): void {
  if (!isTauriRuntime()) {
    return
  }

  void tauriInvoke('plobi_browser_child_close', { tabId }).catch(() => undefined)
}

export function BrowserTabPanel({ labels }: { labels: BrowserTabLabels }) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const engineMenuRef = useRef<HTMLDivElement | null>(null)
  const agentState = useStore($browserAgentState)
  const notifications = useStore($notifications)
  const [tabs, setTabs] = useState<BrowserPageTab[]>(() => [createBlankTab(labels.newTabTitle)])
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.id ?? '')
  const [engineId, setEngineId] = useState<BrowserEngineId>(loadPreferredEngineId)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [nativeActive, setNativeActive] = useState(false)
  const inTauri = isTauriRuntime()
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const syncedNavVersionRef = useRef<Map<string, number>>(new Map())
  const openNewTabRef = useRef<(initialRawUrl?: string) => void>(() => {})

  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? tabs[0]

  const currentUrl =
    agentState.url || (activeTab && activeTab.historyIndex >= 0 ? (activeTab.history[activeTab.historyIndex] ?? '') : '')

  const canBack = Boolean(activeTab && activeTab.historyIndex > 0)

  const canForward = Boolean(
    activeTab && activeTab.historyIndex >= 0 && activeTab.historyIndex < activeTab.history.length - 1
  )

  const activeEngine = SEARCH_ENGINES.find(item => item.id === engineId) ?? SEARCH_ENGINES[0]

  useEffect(() => {
    if (!inTauri) {
      return
    }

    const unsubNewWindow = tauriListen('plobi:browser-child:new-window', payload => {
      const data = payload as { tabId?: string; url?: string } | null
      const targetUrl = typeof data?.url === 'string' ? data.url.trim() : ''

      if (targetUrl && isHttpUrl(targetUrl)) {
        openNewTabRef.current(targetUrl)
      }
    })

    const unsubPageLoad = tauriListen('plobi:browser-child:page-load', payload => {
      const data = payload as { event?: 'finished' | 'started'; tabId?: string; url?: string } | null
      const tabId = typeof data?.tabId === 'string' ? data.tabId : ''
      const nextUrl = typeof data?.url === 'string' ? data.url.trim() : ''

      if (!tabId) {
        return
      }

      setTabs(prev =>
        prev.map(tab => {
          if (tab.id !== tabId) {
            return tab
          }

          const loading = data?.event === 'started'

          if (!nextUrl || !isHttpUrl(nextUrl)) {
            return { ...tab, loading, error: loading ? tab.error : null }
          }

          const defaultPrevTitle = tabTitleFromUrl(tab.url, labels.newTabTitle)
          const shouldAutoTitle = !tab.title || tab.title === labels.newTabTitle || tab.title === defaultPrevTitle
          const nextTitle = shouldAutoTitle ? tabTitleFromUrl(nextUrl, labels.newTabTitle) : tab.title

          let nextHistory = tab.history
          let nextHistoryIndex = tab.historyIndex

          if (tab.history[tab.historyIndex] !== nextUrl) {
            if (tab.historyIndex > 0 && tab.history[tab.historyIndex - 1] === nextUrl) {
              nextHistoryIndex = tab.historyIndex - 1
            } else if (
              tab.historyIndex >= 0 &&
              tab.historyIndex < tab.history.length - 1 &&
              tab.history[tab.historyIndex + 1] === nextUrl
            ) {
              nextHistoryIndex = tab.historyIndex + 1
            } else {
              nextHistory = [...tab.history.slice(0, tab.historyIndex + 1), nextUrl]
              nextHistoryIndex = nextHistory.length - 1
            }
          }

          return {
            ...tab,
            error: loading ? tab.error : null,
            history: nextHistory,
            historyIndex: nextHistoryIndex,
            loading,
            title: nextTitle,
            url: nextUrl
          }
        })
      )
    })

    const unsubTitle = tauriListen('plobi:browser-child:title', payload => {
      const data = payload as { tabId?: string; title?: string } | null
      const tabId = typeof data?.tabId === 'string' ? data.tabId : ''
      const title = typeof data?.title === 'string' ? data.title.trim() : ''

      if (!tabId || !title) {
        return
      }

      setTabs(prev => prev.map(tab => (tab.id === tabId ? { ...tab, title } : tab)))
    })

    const unsubDownload = tauriListen('plobi:browser-child:download', payload => {
      const data = payload as {
        path?: string
        stage?: 'finished' | 'started'
        success?: boolean
        tabId?: string
        url?: string
      } | null

      if (!data?.stage) {
        return
      }

      const display = fileNameFromPathOrUrl(data.path || data.url || '')

      if (data.stage === 'started') {
        notify({ kind: 'info', message: display, title: '开始下载' })
      } else if (data.stage === 'finished') {
        notify({
          kind: data.success ? 'success' : 'error',
          message: data.path || data.url || display,
          title: data.success ? '下载完成' : '下载失败'
        })
      }
    })

    return () => {
      unsubNewWindow()
      unsubPageLoad()
      unsubTitle()
      unsubDownload()
    }
  }, [inTauri, labels.newTabTitle])

  useEffect(() => {
    if (!inTauri) {
      return
    }

    const host = viewportRef.current

    for (const tab of tabs) {
      if (tab.id !== activeTab.id) {
        hideChildWebview(tab.id)
      }
    }

    if (!currentUrl || !host || engineMenuOpen || agentState.active) {
      hideChildWebview(activeTab.id)
      setNativeWebviewRect(null)

      if (!currentUrl) {
        setNativeActive(false)
      }

      return
    }

    let disposed = false
    let rafId: number | null = null

    const sync = () => {
      if (disposed || !viewportRef.current) {
        return
      }

      const rect = viewportRef.current.getBoundingClientRect()

      if (rect.width < 2 || rect.height < 2) {
        hideChildWebview(activeTab.id)
        setNativeWebviewRect(null)

        return
      }

      const hostRect = {
        height: rect.height,
        left: rect.left,
        top: rect.top,
        width: rect.width
      }

      setNativeWebviewRect(hostRect)

      if (hasOccludingOverlayForRect(hostRect)) {
        hideChildWebview(activeTab.id)

        return
      }

      const prevNavVersion = syncedNavVersionRef.current.get(activeTab.id)
      const shouldNavigate = prevNavVersion !== activeTab.navVersion

      if (shouldNavigate) {
        syncedNavVersionRef.current.set(activeTab.id, activeTab.navVersion)
      }

      void syncChildWebview(
        activeTab.id,
        currentUrl,
        {
          height: rect.height,
          width: rect.width,
          x: rect.left,
          y: rect.top
        },
        shouldNavigate
      ).then(res => {
        if (disposed) {
          return
        }

        if (res.ok) {
          setNativeActive(true)
          updateTabById(activeTab.id, tab => (tab.loading ? { ...tab, loading: false, error: null } : tab))
        } else {
          if (shouldNavigate) {
            if (prevNavVersion === undefined) {
              syncedNavVersionRef.current.delete(activeTab.id)
            } else {
              syncedNavVersionRef.current.set(activeTab.id, prevNavVersion)
            }
          }

          setNativeActive(false)
        }
      })
    }

    const scheduleSync = () => {
      if (disposed || rafId !== null) {
        return
      }

      rafId = window.requestAnimationFrame(() => {
        rafId = null
        sync()
      })
    }

    sync()
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSync) : null
    resizeObserver?.observe(host)

    const mutationObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(scheduleSync) : null
    mutationObserver?.observe(document.body, {
      attributeFilter: ['class', 'style', 'hidden', 'data-state', 'aria-hidden'],
      attributes: true,
      childList: true,
      subtree: true
    })

    window.addEventListener('resize', scheduleSync)
    window.addEventListener('scroll', scheduleSync, true)

    return () => {
      disposed = true

      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
      }

      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener('resize', scheduleSync)
      window.removeEventListener('scroll', scheduleSync, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    inTauri,
    activeTab.id,
    activeTab.navVersion,
    currentUrl,
    engineMenuOpen,
    agentState.active,
    tabs.length,
    notifications.length
  ])

  useEffect(() => {
    if (!inTauri) {
      return
    }

    return () => {
      setNativeWebviewRect(null)

      for (const tab of tabsRef.current) {
        closeChildWebview(tab.id)
      }
    }
  }, [inTauri])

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

  const updateActiveTab = (updater: (tab: BrowserPageTab) => BrowserPageTab) => {
    setTabs(prev => prev.map(tab => (tab.id === activeTab.id ? updater(tab) : tab)))
  }

  const updateTabById = (id: string, updater: (tab: BrowserPageTab) => BrowserPageTab) => {
    setTabs(prev => prev.map(tab => (tab.id === id ? updater(tab) : tab)))
  }

  const selectEngine = (nextId: BrowserEngineId) => {
    setEngineId(nextId)
    setEngineMenuOpen(false)

    try {
      window.localStorage.setItem(STORAGE_ENGINE_KEY, nextId)
    } catch {
      // ignore storage errors
    }
  }

  const openNewTab = (initialRawUrl?: string) => {
    const fresh = createBlankTab(labels.newTabTitle)

    if (initialRawUrl) {
      const next = resolveBrowserInput(initialRawUrl, engineId)

      if (next) {
        fresh.url = next
        fresh.history = [next]
        fresh.historyIndex = 0
        fresh.title = tabTitleFromUrl(next, labels.newTabTitle)
        fresh.loading = true
        fresh.navVersion = 1
      }
    }

    setTabs(prev => [...prev, fresh])
    setActiveTabId(fresh.id)
  }

  openNewTabRef.current = openNewTab

  const closeTab = (id: string) => {
    syncedNavVersionRef.current.delete(id)
    closeChildWebview(id)
    setTabs(prev => {
      if (prev.length <= 1) {
        const reset = createBlankTab(labels.newTabTitle)
        setActiveTabId(reset.id)

        return [reset]
      }

      const idx = prev.findIndex(tab => tab.id === id)
      const nextTabs = prev.filter(tab => tab.id !== id)

      if (id === activeTabId) {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? nextTabs[0]

        if (fallback) {
          setActiveTabId(fallback.id)
        }
      }

      return nextTabs
    })
  }

  const navigate = (raw: string) => {
    const next = resolveBrowserInput(raw, engineId)

    if (!next) {
      updateActiveTab(tab => ({ ...tab, error: labels.invalidUrl }))

      return
    }

    updateActiveTab(tab => {
      const nextHistory = [...tab.history.slice(0, tab.historyIndex + 1), next]

      return {
        ...tab,
        error: null,
        url: next,
        title: tabTitleFromUrl(next, labels.newTabTitle),
        loading: true,
        history: nextHistory,
        historyIndex: nextHistory.length - 1,
        navVersion: tab.navVersion + 1
      }
    })
  }

  const goBack = () => {
    if (!canBack) {
      return
    }

    if (inTauri && nativeActive) {
      evalNavChildWebview(activeTab.id, 'back')
      updateActiveTab(tab => {
        const nextIndex = tab.historyIndex - 1
        const nextUrl = tab.history[nextIndex] ?? ''

        return {
          ...tab,
          historyIndex: nextIndex,
          url: nextUrl,
          title: tabTitleFromUrl(nextUrl, labels.newTabTitle),
          error: null,
          loading: true
        }
      })

      return
    }

    updateActiveTab(tab => {
      const nextIndex = tab.historyIndex - 1
      const nextUrl = tab.history[nextIndex] ?? ''

      return {
        ...tab,
        historyIndex: nextIndex,
        url: nextUrl,
        title: tabTitleFromUrl(nextUrl, labels.newTabTitle),
        error: null,
        loading: true,
        navVersion: tab.navVersion + 1
      }
    })
  }

  const goForward = () => {
    if (!canForward) {
      return
    }

    if (inTauri && nativeActive) {
      evalNavChildWebview(activeTab.id, 'forward')
      updateActiveTab(tab => {
        const nextIndex = tab.historyIndex + 1
        const nextUrl = tab.history[nextIndex] ?? ''

        return {
          ...tab,
          historyIndex: nextIndex,
          url: nextUrl,
          title: tabTitleFromUrl(nextUrl, labels.newTabTitle),
          error: null,
          loading: true
        }
      })

      return
    }

    updateActiveTab(tab => {
      const nextIndex = tab.historyIndex + 1
      const nextUrl = tab.history[nextIndex] ?? ''

      return {
        ...tab,
        historyIndex: nextIndex,
        url: nextUrl,
        title: tabTitleFromUrl(nextUrl, labels.newTabTitle),
        error: null,
        loading: true,
        navVersion: tab.navVersion + 1
      }
    })
  }

  const refresh = () => {
    if (!currentUrl) {
      return
    }

    if (inTauri && nativeActive) {
      reloadChildWebview(activeTab.id)
      updateActiveTab(tab => ({
        ...tab,
        loading: true,
        error: null
      }))

      return
    }

    updateActiveTab(tab => ({
      ...tab,
      loading: true,
      error: null,
      tick: tab.tick + 1
    }))
  }

  const handleOpenFallback = async () => {
    const target = currentUrl || resolveBrowserInput(activeTab.url, engineId)

    if (!target) {
      updateActiveTab(tab => ({ ...tab, error: labels.invalidUrl }))

      return
    }

    const result = await openInNativeWindow(target)

    if (!result.ok) {
      updateActiveTab(tab => ({ ...tab, error: result.error || labels.loadFailed }))

      return
    }

    updateActiveTab(tab => ({ ...tab, error: null }))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* In-panel multi-tab bar */}
      <div
        className="flex h-8 shrink-0 items-center gap-1 border-b border-(--ui-stroke-tertiary) bg-foreground/[0.02] px-1.5"
        data-testid="browser-tab-strip"
        role="tablist"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map(tab => {
            const isActive = tab.id === activeTab.id

            return (
              <div
                className={`group/btab flex h-6 max-w-44 min-w-20 shrink-0 items-center gap-1 rounded-md px-1.5 text-[0.68rem] transition-colors ${
                  isActive
                    ? 'bg-background text-foreground shadow-xs ring-1 ring-(--ui-stroke-secondary)'
                    : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                }`}
                data-active={isActive || undefined}
                data-testid="browser-page-tab"
                key={tab.id}
              >
                <button
                  aria-selected={isActive}
                  className="flex min-w-0 flex-1 items-center gap-1 text-left outline-none"
                  onClick={() => setActiveTabId(tab.id)}
                  role="tab"
                  title={tab.url || tab.title}
                  type="button"
                >
                  <Codicon
                    className="shrink-0 opacity-75"
                    name={tab.loading ? 'loading' : tab.url ? 'globe' : 'browser'}
                    size="0.72rem"
                    spinning={tab.loading}
                  />
                  <span className="truncate">{tab.title}</span>
                </button>
                <button
                  aria-label={`关闭 ${tab.title}`}
                  className="grid size-4 shrink-0 place-items-center rounded-sm opacity-60 transition-opacity hover:bg-muted hover:opacity-100"
                  onClick={event => {
                    event.stopPropagation()
                    closeTab(tab.id)
                  }}
                  title="关闭标签页"
                  type="button"
                >
                  <Codicon name="close" size="0.65rem" />
                </button>
              </div>
            )
          })}
        </div>
        <button
          aria-label="新建浏览器标签页"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          data-testid="browser-new-tab-btn"
          onClick={() => openNewTab()}
          title="新建标签页"
          type="button"
        >
          <Codicon name="add" size="0.8rem" />
        </button>
      </div>

      <form
        className="flex h-10 shrink-0 items-center gap-1 border-b border-(--ui-stroke-tertiary) px-2"
        data-testid="browser-form"
        onSubmit={event => {
          event.preventDefault()
          navigate(activeTab.url)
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
          <Codicon name={activeTab.loading ? 'loading' : 'refresh'} size="0.85rem" spinning={activeTab.loading} />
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
                className="absolute top-7 left-0 z-30 w-40 rounded-xl bg-[color-mix(in_srgb,var(--ui-bg-elevated)_96%,transparent)] p-1 shadow-xl ring-1 ring-(--ui-stroke-secondary) backdrop-blur-md"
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
            onChange={event => {
              const value = event.target.value
              updateActiveTab(tab => ({ ...tab, url: value }))
            }}
            placeholder={labels.placeholder}
            spellCheck={false}
            value={activeTab.url}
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
      </form>

      {activeTab.error ? (
        <div className="flex items-center justify-between gap-2 border-b border-(--ui-stroke-tertiary) px-2.5 py-1 text-[0.66rem] text-destructive">
          <span className="min-w-0 truncate">{activeTab.error}</span>
          {currentUrl ? (
            <button
              className="shrink-0 rounded px-1.5 py-0.5 text-[0.64rem] font-medium text-foreground underline underline-offset-2 hover:bg-muted"
              onClick={() => void handleOpenFallback()}
              type="button"
            >
              独立窗口打开
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-background" ref={viewportRef}>
        {tabs.map(tab => {
          const isActive = tab.id === activeTab.id

          const tabUrl =
            isActive && agentState.url
              ? agentState.url
              : tab.historyIndex >= 0
                ? (tab.history[tab.historyIndex] ?? '')
                : ''

          if (!isActive && !tabUrl) {
            return null
          }

          return (
            <div
              className="absolute inset-0 flex flex-col"
              data-testid={isActive && tabUrl ? 'browser-webview-host' : undefined}
              hidden={!isActive}
              key={tab.id}
            >
              {tabUrl ? (
                inTauri && nativeActive ? (
                  <div className="min-h-0 w-full flex-1 bg-background" data-testid="browser-native-surface" />
                ) : (
                <iframe
                  className="min-h-0 w-full flex-1 border-0 bg-background"
                  key={`${tabUrl}#${tab.tick}`}
                  onError={() => {
                    updateTabById(tab.id, current => ({
                      ...current,
                      error: labels.loadFailed,
                      loading: false
                    }))
                  }}
                  onLoad={() => {
                    updateTabById(tab.id, current => ({
                      ...current,
                      loading: false
                    }))
                  }}
                  ref={isActive ? iframeRef : undefined}
                  sandbox="allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation"
                  src={tabUrl}
                  title={tabUrl}
                />
                )
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-8 text-center">
                  <div className="flex flex-col items-center gap-2">
                    <div className="grid size-11 place-items-center rounded-2xl bg-(--dl-card-bg) shadow-xs ring-1 ring-(--ui-stroke-secondary)">
                      <SearchEngineIcon engineId={activeEngine.id} size={22} />
                    </div>
                    <p className="text-[0.9rem] font-medium text-foreground">{labels.newTabTitle}</p>
                    <p className="max-w-xs text-[0.7rem] text-(--ui-text-tertiary)">{labels.newTabBody}</p>
                  </div>
                  <div className="grid w-full max-w-sm grid-cols-3 gap-2.5">
                    {QUICK_BOOKMARKS.map(item => (
                      <button
                        className="flex flex-col items-center justify-center gap-2 rounded-xl bg-(--ui-bg-tertiary)/70 px-2 py-3 text-[0.72rem] font-medium text-foreground ring-1 ring-(--ui-stroke-secondary) transition-colors hover:bg-(--ui-control-hover-background)"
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
          )
        })}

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
