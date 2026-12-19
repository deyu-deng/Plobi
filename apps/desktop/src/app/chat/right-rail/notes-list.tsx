import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { requestComposerFocus, requestComposerInsert, requestComposerSubmit } from '@/app/chat/composer/focus'
import { getAgentNotes } from '@/app/console/api'
import type { AgentNote, AgentNotesView } from '@/app/console/types'
import {
  deleteNote,
  fetchNote,
  fetchNoteLinks,
  fetchNotes,
  fetchTrashNotes,
  type NoteLinkGraph,
  type NoteMeta,
  purgeTrashNote,
  restoreTrashNote,
  saveNote,
  searchNotes,
  type TrashNoteItem
} from '@/app/knowledge/api'
import { NoteMarkdown } from '@/app/knowledge/note-markdown'
import { noteBaseDir } from '@/app/knowledge/note-media'
import { SelectionToolbar, type SelectionToolbarAction } from '@/components/selection-toolbar/selection-toolbar'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { writeClipboardText } from '@/components/ui/copy-button'
import { useI18n } from '@/i18n'
import { Copy, ExternalLink, MessageSquareText, Sparkles, Trash2 } from '@/lib/icons'
import { normalizeOrLocalPreviewTarget } from '@/lib/local-preview'
import { cn } from '@/lib/utils'
import { requestWorkbenchFileOpen } from '@/store/workbench-tabs'

type State =
  | { kind: 'error'; message: string }
  | { kind: 'loading' }
  | { kind: 'ready'; view: AgentNotesView }

interface ActiveNoteRef {
  fsPath?: string
  path: string
  title: string
}

const NOTE_ROW =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.75rem] text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground'

const NOTE_ROW_ITEM =
  'flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-[0.72rem] text-(--ui-text-secondary) hover:bg-(--ui-control-hover-background)/60 hover:text-foreground'

export const RAIL_CARD =
  'flex items-start gap-2 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-control-hover-background)/40 px-2.5 py-2'

export const RAIL_CARD_TITLE = 'text-[0.75rem] font-medium text-foreground'

export const RAIL_CARD_BODY = 'pt-0.5 text-[0.6875rem] leading-relaxed text-(--ui-text-tertiary)'

export interface AgentNotesListProps {
  agentId: string
  variant?: 'rail' | 'item'
}

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')

  return `${y}-${m}-${d}`
}

function buildNoteTemplate(title: string, agentId: string, extraTags: string[] = []): string {
  const date = todayIso()
  const tagLine = extraTags.length > 0 ? `[${extraTags.join(', ')}]` : '[]'

  return `---\ntitle: ${title}\ntags: ${tagLine}\nbelongs: [${agentId}]\nupdated: ${date}\n---\n\n# ${title}\n\n`
}

function findWikilinkTrigger(text: string, cursor: number): { query: string; start: number } | null {
  const before = text.slice(0, cursor)
  const idx = before.lastIndexOf('[[')

  if (idx === -1) {
    return null
  }

  const between = before.slice(idx + 2)

  if (between.includes(']]') || between.includes('\n')) {
    return null
  }

  return { query: between, start: idx }
}

async function openNoteInFileTab(note: ActiveNoteRef): Promise<void> {
  const target = await normalizeOrLocalPreviewTarget(note.fsPath ?? '', null)

  if (!target) {
    return
  }

  requestWorkbenchFileOpen(target, note.title)
}

export function AgentNotesList({ agentId, variant = 'rail' }: AgentNotesListProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [filter, setFilter] = useState('')
  const [searchHits, setSearchHits] = useState<NoteMeta[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [viewMode, setViewMode] = useState<'list' | 'trash'>('list')
  const [trashItems, setTrashItems] = useState<TrashNoteItem[]>([])
  const [trashLoading, setTrashLoading] = useState(false)
  const [trashError, setTrashError] = useState<string | null>(null)

  const [activeNote, setActiveNote] = useState<ActiveNoteRef | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteFsPath, setNoteFsPath] = useState('')
  const [noteLoading, setNoteLoading] = useState(false)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const [allNotes, setAllNotes] = useState<NoteMeta[]>([])
  const [linkGraph, setLinkGraph] = useState<NoteLinkGraph | null>(null)
  const [wikiTrigger, setWikiTrigger] = useState<{ query: string; start: number; cursor: number } | null>(null)
  const [wikiIndex, setWikiIndex] = useState(0)

  const readerRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)

  const reloadList = useCallback(() => {
    setState({ kind: 'loading' })
    getAgentNotes(agentId).then(
      view => setState({ kind: 'ready', view }),
      error =>
        setState({
          kind: 'error',
          message: String((error as Error)?.message ?? error)
        })
    )
    fetchNotes()
      .then(lib => setAllNotes(lib.notes))
      .catch(() => {
        // Best-effort index for wikilink autocomplete
      })
    fetchNoteLinks()
      .then(graph => setLinkGraph(graph))
      .catch(() => {
        // Best-effort link graph
      })
  }, [agentId])

  const loadTrash = useCallback(async () => {
    setTrashLoading(true)
    setTrashError(null)

    try {
      const items = await fetchTrashNotes()
      setTrashItems(items)
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : String(err))
    } finally {
      setTrashLoading(false)
    }
  }, [])

  useEffect(() => {
    let alive = true
    setActiveNote(null)
    setEditing(false)
    setFilter('')
    setSearchHits(null)
    setViewMode('list')
    setState({ kind: 'loading' })

    getAgentNotes(agentId).then(
      view => {
        if (alive) {
          setState({ kind: 'ready', view })
        }
      },
      error => {
        if (alive) {
          setState({
            kind: 'error',
            message: String((error as Error)?.message ?? error)
          })
        }
      }
    )

    fetchNotes()
      .then(lib => {
        if (alive) {
          setAllNotes(lib.notes)
        }
      })
      .catch(() => {})

    fetchNoteLinks()
      .then(graph => {
        if (alive) {
          setLinkGraph(graph)
        }
      })
      .catch(() => {})

    return () => {
      alive = false
    }
  }, [agentId])

  // Full-text vault search (debounced) when typing in the filter bar
  useEffect(() => {
    const q = filter.trim()

    if (!q || variant !== 'rail') {
      setSearchHits(null)
      setSearching(false)

      return
    }

    let alive = true
    setSearching(true)
    const timer = window.setTimeout(() => {
      searchNotes(q)
        .then(lib => {
          if (alive) {
            setSearchHits(lib.notes)
          }
        })
        .catch(() => {
          if (alive) {
            setSearchHits(null)
          }
        })
        .finally(() => {
          if (alive) {
            setSearching(false)
          }
        })
    }, 220)

    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [filter, variant])

  const openInlineNote = useCallback((note: ActiveNoteRef, startEditing = false) => {
    setActiveNote(note)
    setEditing(startEditing)
    setSaveError(null)
    setNoteError(null)
    setWikiTrigger(null)
    setNoteLoading(true)
    fetchNote(note.path)
      .then(data => {
        setNoteText(data.text)
        setDraft(data.text)
        setNoteFsPath(data.fsPath || note.fsPath || '')
      })
      .catch(err => {
        setNoteError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => setNoteLoading(false))
  }, [])

  const handleCreateNote = useCallback(async () => {
    const stamp = todayIso()
    const suffix = String(Date.now()).slice(-4)
    const title = `随记 ${stamp}`
    const path = `Notes/${stamp}-${suffix}.md`
    const template = buildNoteTemplate(title, agentId)

    setSaveError(null)

    try {
      const saved = await saveNote(path, template, { create: true })
      const ref: ActiveNoteRef = { fsPath: saved.fsPath, path: saved.path, title }
      setActiveNote(ref)
      setNoteText(template)
      setDraft(template)
      setNoteFsPath(saved.fsPath)
      setNoteError(null)
      setNoteLoading(false)
      setEditing(true)
      setViewMode('list')
      reloadList()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    }
  }, [agentId, reloadList])

  const handleOpenDailyNote = useCallback(async () => {
    const date = todayIso()
    const path = `Notes/Daily/${date}.md`
    const title = `今日随记 ${date}`

    setSaveError(null)
    setViewMode('list')

    try {
      const existing = await fetchNote(path)
      setActiveNote({ fsPath: existing.fsPath, path: existing.path, title })
      setNoteText(existing.text)
      setDraft(existing.text)
      setNoteFsPath(existing.fsPath)
      setNoteError(null)
      setNoteLoading(false)
      setEditing(false)
    } catch {
      const template = buildNoteTemplate(title, agentId, ['daily'])
      const saved = await saveNote(path, template, { create: true })
      setActiveNote({ fsPath: saved.fsPath, path: saved.path, title })
      setNoteText(template)
      setDraft(template)
      setNoteFsPath(saved.fsPath)
      setNoteError(null)
      setNoteLoading(false)
      setEditing(true)
      reloadList()
    }
  }, [agentId, reloadList])

  const handleDeleteCurrentNote = useCallback(async () => {
    if (!activeNote) {
      return
    }

    try {
      await deleteNote(activeNote.path)
      setActiveNote(null)
      setEditing(false)
      setSaveError(null)
      reloadList()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    }
  }, [activeNote, reloadList])

  const handleRestoreTrash = useCallback(
    async (id: string) => {
      try {
        await restoreTrashNote(id)
        await loadTrash()
        reloadList()
      } catch (err) {
        setTrashError(err instanceof Error ? err.message : String(err))
      }
    },
    [loadTrash, reloadList]
  )

  const handlePurgeTrash = useCallback(
    async (id: string) => {
      try {
        await purgeTrashNote(id)
        await loadTrash()
      } catch (err) {
        setTrashError(err instanceof Error ? err.message : String(err))
      }
    },
    [loadTrash]
  )

  const handleSave = useCallback(async () => {
    if (!activeNote || saving) {
      return
    }

    setSaving(true)
    setSaveError(null)

    try {
      await saveNote(activeNote.path, draft, { base: noteText })
      setNoteText(draft)
      setEditing(false)
      setWikiTrigger(null)
      fetchNoteLinks()
        .then(graph => setLinkGraph(graph))
        .catch(() => {})
      reloadList()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [activeNote, draft, noteText, reloadList, saving])

  useEffect(() => {
    if (!editing) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void handleSave()
      }
    }

    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editing, handleSave])

  const openFullScreen = useCallback(
    (notePath?: string) => {
      if (notePath) {
        navigate(`/knowledge?note=${encodeURIComponent(notePath)}`)
      } else {
        navigate('/knowledge')
      }
    },
    [navigate]
  )

  // Wikilink autocomplete suggestions
  const wikiSuggestions = useMemo(() => {
    if (!wikiTrigger) {
      return []
    }

    const q = wikiTrigger.query.trim().toLowerCase()
    const pool = allNotes.length > 0 ? allNotes : state.kind === 'ready' ? state.view.notes : []

    return pool
      .filter(n => !q || n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q))
      .slice(0, 6)
  }, [allNotes, state, wikiTrigger])

  const insertWikilink = useCallback(
    (title: string) => {
      if (!wikiTrigger) {
        return
      }

      const before = draft.slice(0, wikiTrigger.start)
      const after = draft.slice(wikiTrigger.cursor)
      const inserted = `[[${title}]]`
      const next = `${before}${inserted}${after}`
      const nextCursor = before.length + inserted.length

      setDraft(next)
      setWikiTrigger(null)
      setWikiIndex(0)

      window.requestAnimationFrame(() => {
        const el = editorRef.current

        if (el) {
          el.focus()
          el.setSelectionRange(nextCursor, nextCursor)
        }
      })
    },
    [draft, wikiTrigger]
  )

  // Reuse global SelectionToolbar inside the inline note reader
  const selectionActions = useMemo<SelectionToolbarAction[]>(() => {
    if (!activeNote) {
      return []
    }

    return [
      {
        id: 'copy',
        icon: <Copy className="size-3" />,
        label: t.selectionToolbar.copy,
        onSelect: ({ text }) => {
          void writeClipboardText(text)
        }
      },
      {
        id: 'quote',
        icon: <MessageSquareText className="size-3" />,
        label: t.selectionToolbar.quote,
        onSelect: ({ text }) => {
          const quoted = text
            .split('\n')
            .map(line => `> ${line}`)
            .join('\n')
          requestComposerInsert(`来自笔记《${activeNote.title}》：\n${quoted}\n`)
          requestComposerFocus('main')
        }
      },
      {
        id: 'ask-agent',
        icon: <Sparkles className="size-3" />,
        label: '问 Agent',
        onSelect: ({ text }) => {
          requestComposerSubmit(`请结合我的笔记《${activeNote.title}》（${activeNote.path}）分析下面这段内容：\n\n> ${text.replace(/\n/g, '\n> ')}`)
        }
      }
    ]
  }, [activeNote, t.selectionToolbar.copy, t.selectionToolbar.quote])

  const notes = state.kind === 'ready' ? state.view.notes : []

  const filteredNotes = useMemo(() => {
    const q = filter.trim().toLowerCase()

    if (!q) {
      return notes
    }

    return notes.filter(
      note =>
        note.title.toLowerCase().includes(q) ||
        note.path.toLowerCase().includes(q)
    )
  }, [filter, notes])

  // Extra full-text hits from the whole vault that aren't already in filteredNotes
  const extraSearchHits = useMemo(() => {
    if (!searchHits) {
      return []
    }

    const shown = new Set(filteredNotes.map(n => n.path))

    return searchHits.filter(n => !shown.has(n.path))
  }, [filteredNotes, searchHits])

  const activeOutlinks = useMemo(() => {
    if (!activeNote || !linkGraph) {
      return []
    }

    return linkGraph.links[activeNote.path] ?? []
  }, [activeNote, linkGraph])

  const activeBacklinks = useMemo(() => {
    if (!activeNote || !linkGraph) {
      return []
    }

    return linkGraph.backlinks[activeNote.path] ?? []
  }, [activeNote, linkGraph])

  if (state.kind === 'loading') {
    return (
      <p className={cn(RAIL_CARD_BODY, 'px-2 py-2')} data-testid="agent-notes-loading">
        {t.console.notes.loading}
      </p>
    )
  }

  if (state.kind === 'error') {
    return (
      <div className="flex flex-col gap-1.5 p-1" data-testid="agent-notes-error">
        <div className={RAIL_CARD}>
          <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="warning" size="0.8125rem" />
          <div className="min-w-0">
            <p className={RAIL_CARD_TITLE}>{t.console.notes.brainUnreachable}</p>
            <p className={RAIL_CARD_BODY}>{state.message}</p>
          </div>
        </div>
      </div>
    )
  }

  const { view } = state

  if (variant === 'item') {
    if (view.notes.length === 0) {
      return (
        <div className="flex flex-col gap-1.5 p-1" data-testid="agent-notes-empty">
          <div className={RAIL_CARD}>
            <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="tag" size="0.8125rem" />
            <div className="min-w-0">
              <p className={RAIL_CARD_TITLE}>{t.console.notes.emptyTitle}</p>
              <p className={RAIL_CARD_BODY}>{t.console.notes.emptyHowToBody(view.agent)}</p>
            </div>
          </div>
        </div>
      )
    }

    return (
      <ul className="flex flex-col gap-px" data-testid="agent-notes-list">
        {view.notes.map(note => (
          <li key={note.path}>
            <button
              className={NOTE_ROW_ITEM}
              data-testid={`agent-note-${note.path}`}
              onClick={() => void openNoteInFileTab(note)}
              title={note.path}
              type="button"
            >
              <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="note" size="0.8125rem" />
              <span className="min-w-0 flex-1 truncate">{note.title}</span>
              <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="chevron-right" size="0.8125rem" />
            </button>
          </li>
        ))}
      </ul>
    )
  }

  // Inline note reader & editor
  if (activeNote) {
    const dirty = editing && draft !== noteText
    const hasLinks = activeOutlinks.length > 0 || activeBacklinks.length > 0

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="agent-note-reader">
        <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border/60 px-1.5">
          <Button
            aria-label="返回笔记列表"
            className="size-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => {
              setActiveNote(null)
              setEditing(false)
              setSaveError(null)
              setWikiTrigger(null)
            }}
            size="icon-xs"
            title="返回笔记列表"
            type="button"
            variant="ghost"
          >
            <Codicon name="arrow-left" size="0.8125rem" />
          </Button>
          <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-foreground" title={activeNote.path}>
            {activeNote.title}
          </span>
          {dirty ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="有未保存修改" /> : null}
          {editing ? (
            <>
              <Button
                aria-label="保存笔记"
                className="size-6 p-0 text-foreground"
                disabled={saving}
                onClick={() => void handleSave()}
                size="icon-xs"
                title="保存 (⌘S)"
                type="button"
                variant="ghost"
              >
                <Codicon name="check" size="0.8125rem" />
              </Button>
              <Button
                aria-label="取消编辑"
                className="size-6 p-0 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setDraft(noteText)
                  setEditing(false)
                  setSaveError(null)
                  setWikiTrigger(null)
                }}
                size="icon-xs"
                title="取消编辑"
                type="button"
                variant="ghost"
              >
                <Codicon name="close" size="0.8125rem" />
              </Button>
            </>
          ) : (
            <>
              <Button
                aria-label="编辑笔记"
                className="size-6 p-0 text-muted-foreground hover:text-foreground"
                disabled={noteLoading || Boolean(noteError)}
                onClick={() => {
                  setDraft(noteText)
                  setEditing(true)
                }}
                size="icon-xs"
                title="轻量编辑（双击正文也可编辑）"
                type="button"
                variant="ghost"
              >
                <Codicon name="edit" size="0.8125rem" />
              </Button>
              <Button
                aria-label="移入回收站"
                className="size-6 p-0 text-muted-foreground hover:text-destructive"
                disabled={noteLoading}
                onClick={() => void handleDeleteCurrentNote()}
                size="icon-xs"
                title="移入回收站"
                type="button"
                variant="ghost"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
          <Button
            aria-label="在文件页签中打开"
            className="size-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => void openNoteInFileTab(activeNote)}
            size="icon-xs"
            title="在文件页签中打开"
            type="button"
            variant="ghost"
          >
            <Codicon name="file" size="0.8125rem" />
          </Button>
          <Button
            aria-label="在全屏笔记中打开"
            className="size-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => openFullScreen(activeNote.path)}
            size="icon-xs"
            title="在全屏笔记中打开"
            type="button"
            variant="ghost"
          >
            <ExternalLink className="size-3.5" />
          </Button>
        </div>

        {saveError ? (
          <div className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-2.5 py-1 text-[0.7rem] text-destructive">
            {saveError}
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {noteLoading ? (
            <p className={cn(RAIL_CARD_BODY, 'px-3 py-3')}>{t.console.notes.loading}</p>
          ) : noteError ? (
            <div className="p-2">
              <div className={RAIL_CARD}>
                <Codicon className="mt-0.5 shrink-0 text-destructive" name="warning" size="0.8125rem" />
                <p className={RAIL_CARD_BODY}>{noteError}</p>
              </div>
            </div>
          ) : editing ? (
            <>
              <textarea
                aria-label="编辑笔记内容"
                autoFocus
                className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-xs leading-relaxed text-foreground outline-none"
                onChange={event => {
                  const val = event.target.value
                  const cursor = event.target.selectionStart ?? val.length
                  setDraft(val)
                  const trig = findWikilinkTrigger(val, cursor)
                  setWikiTrigger(trig ? { ...trig, cursor } : null)
                  setWikiIndex(0)
                }}
                onKeyDown={event => {
                  if (!wikiTrigger || wikiSuggestions.length === 0) {
                    return
                  }

                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setWikiIndex(i => (i + 1) % wikiSuggestions.length)
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setWikiIndex(i => (i - 1 + wikiSuggestions.length) % wikiSuggestions.length)
                  } else if (event.key === 'Enter' || event.key === 'Tab') {
                    event.preventDefault()
                    const target = wikiSuggestions[wikiIndex] ?? wikiSuggestions[0]

                    if (target) {
                      insertWikilink(target.title)
                    }
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setWikiTrigger(null)
                  }
                }}
                placeholder="输入 [[ 可补全双链笔记…"
                ref={editorRef}
                spellCheck={false}
                value={draft}
              />
              {wikiTrigger && wikiSuggestions.length > 0 ? (
                <div
                  className="absolute inset-x-2 bottom-2 z-20 rounded-lg border border-border bg-popover p-1 shadow-lg"
                  data-testid="note-wikilink-menu"
                  role="listbox"
                >
                  <div className="px-2 py-0.5 text-[0.65rem] text-muted-foreground">插入双链 [[…]]</div>
                  {wikiSuggestions.map((item, idx) => (
                    <button
                      aria-selected={idx === wikiIndex}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors',
                        idx === wikiIndex ? 'bg-accent text-foreground' : 'text-foreground/80 hover:bg-accent/60'
                      )}
                      key={item.path}
                      onMouseDown={event => {
                        event.preventDefault()
                        insertWikilink(item.title)
                      }}
                      role="option"
                      type="button"
                    >
                      <Codicon className="shrink-0 text-muted-foreground" name="link" size="0.75rem" />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 text-xs"
              data-selectable-text="true"
              onDoubleClick={event => {
                if ((event.target as HTMLElement).closest('a,button')) {
                  return
                }

                setDraft(noteText)
                setEditing(true)
              }}
              ref={readerRef}
              title="划词可复制 / 引用 / 问 Agent；双击进入轻量编辑"
            >
              <NoteMarkdown baseDir={noteBaseDir(noteFsPath)} text={noteText} />

              {hasLinks ? (
                <div
                  className="mt-4 space-y-2 border-t border-border/50 pt-2.5 text-[0.6875rem]"
                  data-testid="note-links-panel"
                >
                  {activeBacklinks.length > 0 ? (
                    <div>
                      <div className="mb-1 font-medium text-muted-foreground">反向链接 ({activeBacklinks.length})</div>
                      <div className="flex flex-wrap gap-1">
                        {activeBacklinks.map(target => (
                          <button
                            className="rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                            key={`in-${target}`}
                            onClick={() =>
                              openInlineNote({
                                fsPath: '',
                                path: target,
                                title: linkGraph?.titles[target] ?? target.replace(/^Notes\//, '')
                              })
                            }
                            type="button"
                          >
                            {linkGraph?.titles[target] ?? target.replace(/^Notes\//, '')}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {activeOutlinks.length > 0 ? (
                    <div>
                      <div className="mb-1 font-medium text-muted-foreground">出链 ({activeOutlinks.length})</div>
                      <div className="flex flex-wrap gap-1">
                        {activeOutlinks.map(target => {
                          const exists = Boolean(linkGraph?.titles[target])

                          return (
                            <button
                              className={cn(
                                'rounded-md border px-1.5 py-0.5 transition-colors',
                                exists
                                  ? 'border-border/70 bg-muted/40 text-foreground/85 hover:bg-accent hover:text-foreground'
                                  : 'border-dashed border-border/60 text-muted-foreground hover:text-foreground'
                              )}
                              key={`out-${target}`}
                              onClick={() => {
                                if (exists) {
                                  openInlineNote({
                                    fsPath: '',
                                    path: target,
                                    title: linkGraph?.titles[target] ?? target
                                  })
                                }
                              }}
                              title={exists ? target : '未创建的笔记'}
                              type="button"
                            >
                              {linkGraph?.titles[target] ?? target.replace(/^Notes\//, '')}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <SelectionToolbar
                actions={selectionActions}
                containerRef={readerRef}
                testId="notes-selection-toolbar"
              />
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border/60 px-1.5">
        {viewMode === 'trash' ? (
          <>
            <Button
              aria-label="返回笔记列表"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => setViewMode('list')}
              size="icon-xs"
              title="返回笔记列表"
              type="button"
              variant="ghost"
            >
              <Codicon name="arrow-left" size="0.8125rem" />
            </Button>
            <span className="min-w-0 flex-1 px-1 text-xs font-medium text-foreground">回收站</span>
            <Button
              aria-label="刷新回收站"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => void loadTrash()}
              size="icon-xs"
              title="刷新回收站"
              type="button"
              variant="ghost"
            >
              <Codicon name="refresh" size="0.78rem" />
            </Button>
          </>
        ) : (
          <>
            <input
              aria-label="筛选或全文搜索笔记"
              className="h-6 min-w-0 flex-1 rounded bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none"
              onChange={event => setFilter(event.target.value)}
              placeholder="搜索标题、正文或标签…"
              type="text"
              value={filter}
            />
            <span className="shrink-0 px-0.5 text-[0.68rem] tabular-nums text-muted-foreground/70">
              {searching ? '…' : view.notes.length}
            </span>
            <Button
              aria-label="新建笔记"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => void handleCreateNote()}
              size="icon-xs"
              title="新建笔记（自动关联当前 Agent）"
              type="button"
              variant="ghost"
            >
              <Codicon name="add" size="0.8125rem" />
            </Button>
            <Button
              aria-label="今日随记"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => void handleOpenDailyNote()}
              size="icon-xs"
              title="今日随记"
              type="button"
              variant="ghost"
            >
              <Codicon name="calendar" size="0.78rem" />
            </Button>
            <Button
              aria-label="回收站"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => {
                setViewMode('trash')
                void loadTrash()
              }}
              size="icon-xs"
              title="回收站"
              type="button"
              variant="ghost"
            >
              <Trash2 className="size-3.5" />
            </Button>
            <Button
              aria-label="刷新笔记列表"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={reloadList}
              size="icon-xs"
              title="刷新笔记列表"
              type="button"
              variant="ghost"
            >
              <Codicon name="refresh" size="0.78rem" />
            </Button>
            <Button
              aria-label="在全屏笔记中打开"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              onClick={() => openFullScreen()}
              size="icon-xs"
              title="在全屏笔记中打开"
              type="button"
              variant="ghost"
            >
              <ExternalLink className="size-3.5" />
            </Button>
          </>
        )}
      </div>

      {saveError ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-2.5 py-1 text-[0.7rem] text-destructive">
          {saveError}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {viewMode === 'trash' ? (
          trashLoading ? (
            <p className={cn(RAIL_CARD_BODY, 'px-2 py-3 text-center')}>正在读取回收站…</p>
          ) : trashError ? (
            <div className={RAIL_CARD}>
              <Codicon className="mt-0.5 shrink-0 text-destructive" name="warning" size="0.8125rem" />
              <p className={RAIL_CARD_BODY}>{trashError}</p>
            </div>
          ) : trashItems.length === 0 ? (
            <p className={cn(RAIL_CARD_BODY, 'px-2 py-4 text-center')}>回收站是空的</p>
          ) : (
            <ul className="flex flex-col gap-1" data-testid="agent-notes-trash-list">
              {trashItems.map(item => (
                <li
                  className="flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/25 px-2 py-1.5 text-xs"
                  key={item.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground/90">{item.name}</div>
                    <div className="text-[0.65rem] text-muted-foreground">
                      {item.deletedAt} · {item.chars} 字
                    </div>
                  </div>
                  <Button
                    aria-label="还原"
                    className="size-6 p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => void handleRestoreTrash(item.id)}
                    size="icon-xs"
                    title="还原"
                    type="button"
                    variant="ghost"
                  >
                    <Codicon name="discard" size="0.8125rem" />
                  </Button>
                  <Button
                    aria-label="彻底删除"
                    className="size-6 p-0 text-muted-foreground hover:text-destructive"
                    onClick={() => void handlePurgeTrash(item.id)}
                    size="icon-xs"
                    title="彻底删除"
                    type="button"
                    variant="ghost"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )
        ) : view.notes.length === 0 && !filter.trim() ? (
          <div className="flex flex-col gap-1.5 p-1" data-testid="agent-notes-empty">
            <div className={RAIL_CARD}>
              <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="tag" size="0.8125rem" />
              <div className="min-w-0 flex-1">
                <p className={RAIL_CARD_TITLE}>{t.console.notes.emptyTitle}</p>
                <p className={RAIL_CARD_BODY}>{t.console.notes.emptyHowToBody(view.agent)}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    className="h-6 gap-1 px-2 text-[0.7rem]"
                    onClick={() => void handleCreateNote()}
                    size="xs"
                    type="button"
                    variant="default"
                  >
                    <Codicon name="add" size="0.72rem" />
                    新建笔记
                  </Button>
                  <Button
                    className="h-6 gap-1 px-2 text-[0.7rem]"
                    onClick={() => void handleOpenDailyNote()}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <Codicon name="calendar" size="0.72rem" />
                    今日随记
                  </Button>
                </div>
              </div>
            </div>
            <div className={RAIL_CARD}>
              <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="note" size="0.8125rem" />
              <div className="min-w-0">
                <p className={RAIL_CARD_TITLE}>{t.console.notes.scanned(view.totals.scanned)}</p>
                <p className={RAIL_CARD_BODY}>
                  {view.totals.with_frontmatter} · {view.note_roots.join(', ')}
                </p>
              </div>
            </div>
            {view.unknown_belongs.length > 0 && (
              <div className={RAIL_CARD} data-testid="agent-notes-unknown">
                <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="warning" size="0.8125rem" />
                <div className="min-w-0">
                  <p className={RAIL_CARD_BODY}>
                    {t.console.notes.unknownBelongs(view.unknown_belongs.join('、'))}
                  </p>
                </div>
              </div>
            )}
          </div>
        ) : filteredNotes.length === 0 && extraSearchHits.length === 0 ? (
          <p className={cn(RAIL_CARD_BODY, 'px-2 py-3 text-center')}>
            {searching ? '正在全文搜索…' : '没有匹配的笔记'}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {filteredNotes.length > 0 ? (
              <ul className="flex flex-col gap-0.5" data-testid="agent-notes-list">
                {filteredNotes.map(note => (
                  <li key={note.path}>
                    <button
                      className={NOTE_ROW}
                      data-testid={`agent-note-${note.path}`}
                      onClick={() => openInlineNote(note)}
                      title={note.path}
                      type="button"
                    >
                      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="note" size="0.8125rem" />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">{note.title}</span>
                      <span className="shrink-0 tabular-nums text-[0.68rem] text-(--ui-text-tertiary)">
                        {note.chars}
                      </span>
                    </button>
                  </li>
                ))}
                {view.budget.truncated && (
                  <li className={cn(RAIL_CARD_BODY, 'px-2 pt-1')} data-testid="agent-notes-truncated">
                    {t.console.notes.truncated(view.notes.length)}
                  </li>
                )}
                {view.unknown_belongs.length > 0 && (
                  <li className={cn(RAIL_CARD_BODY, 'px-2 pt-1')} data-testid="agent-notes-unknown">
                    {t.console.notes.unknownBelongs(view.unknown_belongs.join('、'))}
                  </li>
                )}
              </ul>
            ) : null}

            {extraSearchHits.length > 0 ? (
              <div className="flex flex-col gap-0.5 border-t border-border/50 pt-1.5">
                <div className="px-2 text-[0.65rem] font-medium text-muted-foreground">
                  笔记库全文匹配 ({extraSearchHits.length})
                </div>
                {extraSearchHits.map(note => (
                  <button
                    className={cn(NOTE_ROW, 'flex-col items-start gap-0.5 py-1.5')}
                    key={`hit-${note.path}`}
                    onClick={() => openInlineNote(note)}
                    title={note.path}
                    type="button"
                  >
                    <div className="flex w-full items-center gap-1.5">
                      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="search" size="0.72rem" />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">{note.title}</span>
                    </div>
                    {note.excerpt ? (
                      <span className="line-clamp-1 w-full text-[0.66rem] text-muted-foreground">{note.excerpt}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
