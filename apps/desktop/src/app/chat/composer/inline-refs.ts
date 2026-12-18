import { formatRefValue } from '@/components/assistant-ui/directive-text'
import { contextPath } from '@/lib/chat-runtime'

import type { DroppedFile } from '../hooks/use-composer-actions'

import { composerPlainText, normalizeComposerEditorDom, placeCaretEnd, refChipElement } from './rich-editor'

/** A chip to insert: a raw `@kind:value` string, or a typed value + display label. */
export type InlineRefInput = string | { kind: string; label?: string; value: string }

/** MIME for an in-app session drag (sidebar row → composer). */
export const PLOBI_SESSION_MIME = 'application/x-plobi-session'

export interface SessionDragPayload {
  id: string
  profile: string
  title: string
}

export function writeSessionDrag(transfer: DataTransfer, payload: SessionDragPayload) {
  transfer.setData(PLOBI_SESSION_MIME, JSON.stringify(payload))
  transfer.effectAllowed = 'copy'
}

export function dragHasSession(transfer: DataTransfer | null) {
  return Boolean(transfer) && Array.from(transfer!.types || []).includes(PLOBI_SESSION_MIME)
}

export function readSessionDrag(transfer: DataTransfer | null): null | SessionDragPayload {
  const raw = transfer?.getData(PLOBI_SESSION_MIME)

  if (!raw) {
    return null
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SessionDragPayload>

    return parsed.id ? { id: parsed.id, profile: parsed.profile || 'default', title: parsed.title || '' } : null
  } catch {
    return null
  }
}

/** Build a `@session:<profile>/<id>` chip. Value carries the metadata the agent
 * needs to resolve the link (session_search); label shows the friendly title. */
export function sessionInlineRef({ id, profile, title }: SessionDragPayload): InlineRefInput {
  return { kind: 'session', label: title || `chat ${id.slice(0, 8)}`, value: `${profile || 'default'}/${id}` }
}

export function dragHasAttachments(transfer: DataTransfer | null, pathsMime: string) {
  if (!transfer) {
    return false
  }

  if (Array.from(transfer.types || []).includes(pathsMime)) {
    return true
  }

  if (Array.from(transfer.types || []).includes('Files')) {
    return true
  }

  return Array.from(transfer.items || []).some(item => item.kind === 'file')
}

export function droppedFileInlineRef(candidate: DroppedFile, cwd: string | null | undefined) {
  if (!candidate.path) {
    return null
  }

  const rel = contextPath(candidate.path, cwd || '')

  if (candidate.line) {
    const { line, lineEnd } = candidate
    const range = lineEnd && lineEnd > line ? `${line}-${lineEnd}` : `${line}`

    return `@line:${formatRefValue(`${rel}:${range}`)}`
  }

  const kind = candidate.isDirectory ? 'folder' : 'file'

  return `@${kind}:${formatRefValue(rel)}`
}

/**
 * 文档定位引用（WP-OFFICE-SELECTION-TOOLBAR）：`@page:`（PDF 页码）／`@section:`
 * （Word/PPT 章节或块号）。与 `@line:` 一样是纯文本 chip，交给模型自己理解，
 * 后端不解析（见 `agent/context_references.py` 的 `REFERENCE_PATTERN` 只认 file 族）。
 */
export function documentLocationRef(kind: 'page' | 'section', path: string, cwd: string | null | undefined, location: string | number) {
  const rel = contextPath(path, cwd || '')

  return `@${kind}:${formatRefValue(`${rel}:${location}`)}`
}

/** Resolve a batch of drops to their inline `@file:`/`@line:`/`@folder:` refs,
 * dropping any that carry no path. */
export function droppedFileInlineRefs(candidates: DroppedFile[], cwd: string | null | undefined): string[] {
  return candidates.map(candidate => droppedFileInlineRef(candidate, cwd)).filter((ref): ref is string => Boolean(ref))
}

function parseInlineRef(ref: InlineRefInput): { kind: string; label?: string; rawValue: string } | null {
  if (typeof ref !== 'string') {
    return { kind: ref.kind, label: ref.label, rawValue: ref.value }
  }

  const match = ref.match(/^@([^:]+):(.+)$/)

  if (!match) {
    return null
  }

  return { kind: match[1] || 'file', rawValue: match[2] || '' }
}

function plainTextInRange(editor: HTMLDivElement, range: Range, edge: 'after' | 'before') {
  const slice = range.cloneRange()
  slice.selectNodeContents(editor)

  if (edge === 'before') {
    slice.setEnd(range.startContainer, range.startOffset)
  } else {
    slice.setStart(range.endContainer, range.endOffset)
  }

  const container = document.createElement('div')
  container.appendChild(slice.cloneContents())

  return composerPlainText(container)
}

function buildRefFragment(
  refs: readonly { kind: string; label?: string; rawValue: string }[],
  { needsBeforeSpace, needsAfterSpace }: { needsAfterSpace: boolean; needsBeforeSpace: boolean }
) {
  const fragment = document.createDocumentFragment()

  if (needsBeforeSpace) {
    fragment.append(document.createTextNode(' '))
  }

  refs.forEach((ref, index) => {
    if (index > 0) {
      fragment.append(document.createTextNode(' '))
    }

    fragment.append(refChipElement(ref.kind, ref.rawValue, ref.label))
  })

  if (needsAfterSpace) {
    fragment.append(document.createTextNode(' '))
  }

  return fragment
}

export function insertInlineRefsIntoEditor(
  editor: HTMLDivElement,
  refs: readonly InlineRefInput[],
  savedRange?: Range | null
) {
  const parsed = refs.map(parseInlineRef).filter((ref): ref is NonNullable<typeof ref> => ref !== null)

  if (!parsed.length) {
    return null
  }

  // IMPORTANT: Check live selection / savedRange BEFORE calling editor.focus().
  // Calling editor.focus() while unfocused makes Chromium reset the caret to
  // offset 0, which previously caused every quote/attachment chip to prepend
  // to the very beginning of the message instead of inserting in order!
  const selection = window.getSelection()

  const liveRange =
    selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.getRangeAt(0)
      : null

  const targetRange =
    liveRange ??
    (savedRange && savedRange.commonAncestorContainer.isConnected && editor.contains(savedRange.commonAncestorContainer)
      ? savedRange.cloneRange()
      : null)

  editor.focus({ preventScroll: true })

  if (targetRange && selection) {
    if (!targetRange.collapsed) {
      targetRange.deleteContents()
    }

    const beforeText = plainTextInRange(editor, targetRange, 'before')
    const afterText = plainTextInRange(editor, targetRange, 'after')

    const fragment = buildRefFragment(parsed, {
      needsAfterSpace: afterText.length === 0 || !/^\s/.test(afterText),
      needsBeforeSpace: beforeText.length > 0 && !/\s$/.test(beforeText)
    })

    const tail = fragment.lastChild

    targetRange.insertNode(fragment)

    const caret = document.createRange()

    if (tail && tail.isConnected) {
      caret.setStartAfter(tail)
    } else {
      caret.selectNodeContents(editor)
      caret.collapse(false)
    }

    caret.collapse(true)
    selection.removeAllRanges()
    selection.addRange(caret)
  } else {
    const current = composerPlainText(editor)

    editor.append(
      buildRefFragment(parsed, {
        needsAfterSpace: true,
        needsBeforeSpace: current.length > 0 && !/\s$/.test(current)
      })
    )
    placeCaretEnd(editor)
  }

  normalizeComposerEditorDom(editor)

  return composerPlainText(editor)
}
