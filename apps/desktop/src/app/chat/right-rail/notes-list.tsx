import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { getAgentNotes } from '@/app/console/api'
import type { AgentNote, AgentNotesView } from '@/app/console/types'
import { fetchNote, saveNote } from '@/app/knowledge/api'
import { NoteMarkdown } from '@/app/knowledge/note-markdown'
import { noteBaseDir } from '@/app/knowledge/note-media'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'
import { ExternalLink } from '@/lib/icons'
import { normalizeOrLocalPreviewTarget } from '@/lib/local-preview'
import { cn } from '@/lib/utils'
import { requestWorkbenchFileOpen } from '@/store/workbench-tabs'

type State =
  | { kind: 'error'; message: string }
  | { kind: 'loading' }
  | { kind: 'ready'; view: AgentNotesView }

const NOTE_ROW =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.75rem] text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground'

// 紧凑行形态（variant="item"）：图标 + 标题 + 箭头，一行一条。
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

async function openNoteInFileTab(note: AgentNote): Promise<void> {
  const target = await normalizeOrLocalPreviewTarget(note.fsPath, null)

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
  const [activeNote, setActiveNote] = useState<AgentNote | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteFsPath, setNoteFsPath] = useState('')
  const [noteLoading, setNoteLoading] = useState(false)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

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
  }, [agentId])

  useEffect(() => {
    let alive = true
    setActiveNote(null)
    setEditing(false)
    setFilter('')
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

    return () => {
      alive = false
    }
  }, [agentId])

  const openInlineNote = useCallback((note: AgentNote) => {
    setActiveNote(note)
    setEditing(false)
    setSaveError(null)
    setNoteError(null)
    setNoteLoading(true)
    fetchNote(note.path)
      .then(data => {
        setNoteText(data.text)
        setDraft(data.text)
        setNoteFsPath(data.fsPath || note.fsPath)
      })
      .catch(err => {
        setNoteError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => setNoteLoading(false))
  }, [])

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
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [activeNote, draft, noteText, saving])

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

  const notes = state.kind === 'ready' ? state.view.notes : []

  const filteredNotes = useMemo(() => {
    const q = filter.trim().toLowerCase()

    if (!q) {
      return notes
    }

    return notes.filter(note => note.title.toLowerCase().includes(q) || note.path.toLowerCase().includes(q))
  }, [filter, notes])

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

  // 工作区右栏笔记页签：内联阅读与轻量编辑态
  if (activeNote) {
    const dirty = editing && draft !== noteText

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="agent-note-reader">
        <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2">
          <Button
            aria-label="返回笔记列表"
            className="size-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => {
              setActiveNote(null)
              setEditing(false)
              setSaveError(null)
            }}
            size="icon-xs"
            title="返回笔记列表"
            type="button"
            variant="ghost"
          >
            <Codicon name="arrow-left" size="0.8125rem" />
          </Button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={activeNote.path}>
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
            <Button
              aria-label="编辑笔记"
              className="size-6 p-0 text-muted-foreground hover:text-foreground"
              disabled={noteLoading || Boolean(noteError)}
              onClick={() => {
                setDraft(noteText)
                setEditing(true)
              }}
              size="icon-xs"
              title="轻量编辑"
              type="button"
              variant="ghost"
            >
              <Codicon name="edit" size="0.8125rem" />
            </Button>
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

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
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
            <textarea
              aria-label="编辑笔记内容"
              autoFocus
              className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-xs leading-relaxed text-foreground outline-none"
              onChange={event => setDraft(event.target.value)}
              spellCheck={false}
              value={draft}
            />
          ) : (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 text-xs"
              onDoubleClick={event => {
                if ((event.target as HTMLElement).closest('a,button')) {
                  return
                }

                setDraft(noteText)
                setEditing(true)
              }}
              title="双击进入轻量编辑"
            >
              <NoteMarkdown baseDir={noteBaseDir(noteFsPath)} text={noteText} />
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2">
        <input
          aria-label="筛选笔记"
          className="h-6 min-w-0 flex-1 rounded bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none"
          onChange={event => setFilter(event.target.value)}
          placeholder="筛选当前 Agent 笔记…"
          type="text"
          value={filter}
        />
        <span className="shrink-0 text-[0.68rem] tabular-nums text-muted-foreground/70">{view.notes.length}</span>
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
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {view.notes.length === 0 ? (
          <div className="flex flex-col gap-1.5 p-1" data-testid="agent-notes-empty">
            <div className={RAIL_CARD}>
              <Codicon className="mt-0.5 shrink-0 text-(--ui-text-tertiary)" name="tag" size="0.8125rem" />
              <div className="min-w-0">
                <p className={RAIL_CARD_TITLE}>{t.console.notes.emptyTitle}</p>
                <p className={RAIL_CARD_BODY}>{t.console.notes.emptyHowToBody(view.agent)}</p>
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
        ) : filteredNotes.length === 0 ? (
          <p className={cn(RAIL_CARD_BODY, 'px-2 py-3 text-center')}>没有匹配的笔记</p>
        ) : (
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
                  <span className="shrink-0 tabular-nums text-[0.68rem] text-(--ui-text-tertiary)">{note.chars}</span>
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
        )}
      </div>
    </div>
  )
}
