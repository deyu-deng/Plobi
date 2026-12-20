import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentNotesView } from '@/app/console/types'
import { $workbenchFileOpenRequest } from '@/store/workbench-tabs'

const getAgentNotes = vi.hoisted(() => vi.fn())
const fetchNote = vi.hoisted(() => vi.fn())
const saveNote = vi.hoisted(() => vi.fn())
const normalizeOrLocalPreviewTarget = vi.hoisted(() => vi.fn())

vi.mock('@/app/console/api', () => ({
  getAgentNotes: (...args: unknown[]) => getAgentNotes(...args)
}))

vi.mock('@/app/knowledge/api', () => ({
  deleteNote: vi.fn(),
  fetchNote: (...args: unknown[]) => fetchNote(...args),
  fetchNoteLinks: vi.fn().mockResolvedValue({ backlinks: {}, links: {}, titles: {} }),
  fetchNotes: vi.fn().mockResolvedValue({ notes: [] }),
  fetchTrashNotes: vi.fn().mockResolvedValue([]),
  purgeTrashNote: vi.fn(),
  restoreTrashNote: vi.fn(),
  saveNote: (...args: unknown[]) => saveNote(...args),
  searchNotes: vi.fn().mockResolvedValue({ notes: [] })
}))

vi.mock('@/app/knowledge/note-markdown', () => ({
  NoteMarkdown: ({ text }: { text: string }) => <div data-testid="note-markdown">{text}</div>
}))

vi.mock('@/lib/local-preview', () => ({
  normalizeOrLocalPreviewTarget: (...args: unknown[]) => normalizeOrLocalPreviewTarget(...args)
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      console: {
        notes: {
          brainUnreachable: '脑读不到',
          emptyHowToBody: (agent: string) => `在笔记的 frontmatter 里写 belongs: [${agent}]`,
          emptyHowToTitle: '给笔记打标签',
          emptyTitle: '这条分身还没有挂笔记',
          loading: '读脑中…',
          scanned: (n: number) => `脑里已扫 ${n} 篇`,
          truncated: (n: number) => `只列前 ${n} 条`,
          unknownBelongs: (names: string) => `对不上名字：${names}`
        }
      },
      selectionToolbar: {
        copy: '复制',
        quote: '引用'
      }
    }
  })
}))

import { AgentNotesList } from './notes-list'

function renderNotes(props: { agentId: string; variant?: 'rail' | 'item' }) {
  return render(
    <MemoryRouter>
      <AgentNotesList {...props} />
    </MemoryRouter>
  )
}

function view(overrides: Partial<AgentNotesView> = {}): AgentNotesView {
  return {
    agent: 'SRTP',
    budget: { max_entries: 200, max_payload_bytes: 65_536, truncated: false, used_bytes: 120 },
    category: 'projects',
    note_roots: ['Notes'],
    notes: [
      { belongs: ['SRTP'], chars: 1_204, fsPath: 'M:/notes/Rust.md', path: 'Notes/数学 Math/Rust 所有权.md', title: 'Rust 所有权' }
    ],
    totals: { matched: 1, scanned: 79, skipped: 11, with_frontmatter: 68 },
    unknown_belongs: [],
    ...overrides
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  $workbenchFileOpenRequest.set(null)
})

describe('AgentNotesList', () => {
  it('renders the notes that declare they belong to this agent', async () => {
    getAgentNotes.mockResolvedValue(view())

    renderNotes({ agentId: 'SRTP' })

    expect(await screen.findByTestId('agent-notes-list')).toBeTruthy()
    expect(screen.getByText('Rust 所有权')).toBeTruthy()
    expect(screen.getByText('1204')).toBeTruthy()
    expect(getAgentNotes).toHaveBeenCalledWith('SRTP')
  })

  it('shows brain counts when nothing is tagged yet, so empty is not silence', async () => {
    getAgentNotes.mockResolvedValue(view({ notes: [], totals: { matched: 0, scanned: 79, skipped: 11, with_frontmatter: 68 } }))

    renderNotes({ agentId: 'SRTP' })

    const hint = await screen.findByTestId('agent-notes-empty')

    expect(hint.textContent).toContain('79')
    expect(hint.textContent).toContain('belongs: [SRTP]')
  })

  it('surfaces an unreachable brain as an error, never as "no notes"', async () => {
    getAgentNotes.mockRejectedValue(new Error('mind not configured: MIND_ROOT is not set'))

    renderNotes({ agentId: 'SRTP' })

    const error = await screen.findByTestId('agent-notes-error')

    expect(error.textContent).toContain('mind not configured')
    expect(screen.queryByTestId('agent-notes-empty')).toBeNull()
  })

  it('reports the cap and the labels that name nothing registered', async () => {
    getAgentNotes.mockResolvedValue(view({
      budget: { max_entries: 200, max_payload_bytes: 65_536, truncated: true, used_bytes: 65_536 },
      unknown_belongs: ['Ghost']
    }))

    renderNotes({ agentId: 'SRTP' })

    expect(await screen.findByTestId('agent-notes-truncated')).toBeTruthy()
    expect(screen.getByTestId('agent-notes-unknown').textContent).toContain('Ghost')
  })

  it('opens an inline reader in rail mode and can also open the note as a workbench file tab', async () => {
    const target = {
      kind: 'file' as const,
      label: 'Rust 所有权',
      path: 'M:/notes/Rust.md',
      source: 'M:/notes/Rust.md',
      url: 'file:///M:/notes/Rust.md'
    }

    normalizeOrLocalPreviewTarget.mockResolvedValue(target)
    getAgentNotes.mockResolvedValue(view())
    fetchNote.mockResolvedValue({
      path: 'Notes/数学 Math/Rust 所有权.md',
      fsPath: 'M:/notes/Rust.md',
      text: '# Rust 所有权\n\n所有权规则。',
      chars: 20
    })

    renderNotes({ agentId: 'SRTP' })

    fireEvent.click(await screen.findByTestId('agent-note-Notes/数学 Math/Rust 所有权.md'))

    expect(await screen.findByTestId('agent-note-reader')).toBeTruthy()
    expect(await screen.findByTestId('note-markdown')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('在文件页签中打开'))

    await waitFor(() => {
      expect($workbenchFileOpenRequest.get()).toEqual({ target, title: 'Rust 所有权' })
    })
  })

  it('opens a note directly as a workbench file tab in item mode', async () => {
    const target = {
      kind: 'file' as const,
      label: 'Rust 所有权',
      path: 'M:/notes/Rust.md',
      source: 'M:/notes/Rust.md',
      url: 'file:///M:/notes/Rust.md'
    }

    normalizeOrLocalPreviewTarget.mockResolvedValue(target)
    getAgentNotes.mockResolvedValue(view())

    renderNotes({ agentId: 'SRTP', variant: 'item' })

    fireEvent.click(await screen.findByTestId('agent-note-Notes/数学 Math/Rust 所有权.md'))

    await waitFor(() => {
      expect($workbenchFileOpenRequest.get()).toEqual({ target, title: 'Rust 所有权' })
    })
  })
})
