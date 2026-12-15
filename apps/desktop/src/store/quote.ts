import { atom } from 'nanostores'

/**
 * 被引的那些条（裁定 196 ④「引用条」；11-19 起引用可以有多条、且长成正文里的 chip）。
 *
 * 持久化到 `sessionStorage`（上限 120 条），避免刷新/重绘后引用正文退化成 id 或占位符。
 */
export type QuoteTarget = { id: string; text: string }

export const CLIP_QUOTE_PREFIX = 'clip:'

const STORAGE_KEY = 'plobi:quote-targets'
const MAX_QUOTE_TARGETS = 120

export function isClipQuoteId(id: string): boolean {
  return id.startsWith(CLIP_QUOTE_PREFIX)
}

function loadInitialQuoteTargets(): QuoteTarget[] {
  if (typeof window === 'undefined') {
    return []
  }

  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)

    if (!raw) {
      return []
    }

    const parsed = JSON.parse(raw)

    if (!Array.isArray(parsed)) {
      return []
    }

    return parsed.filter(
      (item): item is QuoteTarget =>
        Boolean(item) && typeof item.id === 'string' && typeof item.text === 'string' && Boolean(item.id)
    )
  } catch {
    return []
  }
}

function persistQuoteTargets(targets: readonly QuoteTarget[]): void {
  if (typeof window === 'undefined') {
    return
  }

  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(targets.slice(-MAX_QUOTE_TARGETS)))
  } catch {
    // sessionStorage quota / privacy mode — keep working in memory.
  }
}

export const $quoteTargets = atom<QuoteTarget[]>(loadInitialQuoteTargets())

/** 记下一条被引的原文（同一条 id 覆盖）。 */
export function setQuoteTarget(target: QuoteTarget): void {
  const current = $quoteTargets.get()
  const index = current.findIndex(quote => quote.id === target.id)

  const next = (
    index >= 0 ? current.map((quote, i) => (i === index ? target : quote)) : [...current, target]
  ).slice(-MAX_QUOTE_TARGETS)

  $quoteTargets.set(next)
  persistQuoteTargets(next)
}

/** 忘掉那几条（发出去之后清聊天消息缓存；`clip:` 片段引用保留供已发消息就地渲染）。 */
export function removeQuoteTargets(ids: readonly string[]): void {
  if (!ids.length) {
    return
  }

  const drop = new Set(ids.filter(id => !isClipQuoteId(id)))

  if (drop.size === 0) {
    return
  }

  const current = $quoteTargets.get()
  const next = current.filter(quote => !drop.has(quote.id))

  if (next.length !== current.length) {
    $quoteTargets.set(next)
    persistQuoteTargets(next)
  }
}

/** 某枚引用 chip 该显示的那段原文（取不到就是取不到——调用方自己兜底）。 */
export function quoteTextFor(id: string): string | undefined {
  return $quoteTargets.get().find(quote => quote.id === id)?.text
}
