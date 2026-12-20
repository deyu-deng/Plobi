// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ApiModule from './api'
import type * as NoteMarkdownModule from './note-markdown'
import type * as OutlineModule from './outline'

// cmdk（快速切换器的底层）要量尺寸、要把选中项滚进视野，jsdom 都没有。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = window.ResizeObserver ?? (ResizeObserverStub as unknown as typeof ResizeObserver)
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? vi.fn()

import type { NoteMeta, NotesLibrary } from './api'

const fetchNotes = vi.fn()
const fetchNote = vi.fn()
const fetchNoteLinks = vi.fn()
const saveNote = vi.fn()
const renameNote = vi.fn()
const deleteNote = vi.fn()

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof ApiModule>('./api')

  return {
    ...actual,
    deleteNote: (...args: unknown[]) => deleteNote(...args),
    fetchNotes: () => fetchNotes(),
    fetchNote: (path: string) => fetchNote(path),
    fetchNoteLinks: () => fetchNoteLinks(),
    renameNote: (...args: unknown[]) => renameNote(...args),
    saveNote: (...args: unknown[]) => saveNote(...args)
  }
})

vi.mock('./note-markdown', async () => {
  const actual = await vi.importActual<typeof NoteMarkdownModule>('./note-markdown')
  const { stripFrontmatter } = await vi.importActual<typeof OutlineModule>('./outline')

  return {
    ...actual,
    // 只把渲染换掉，解析与跳转的接线（makeLinkIndex / jumpToAnchor）留真的——
    // 它们不碰 DOM，mock 掉反而测不到 wikilink 能不能解析。
    NoteMarkdown: ({ text }: { text: string }) => <div data-testid="markdown">{stripFrontmatter(text)}</div>
  }
})

import { noteEditorView } from './editor'

import { KnowledgeView } from './index'

/**
 * 编辑器是 CodeMirror（不是 textarea）⇒ 改正文要走编辑器实例。
 * jsdom 里没有真键盘，测的是**改动 → onChange → 保存**这条链路。
 */
async function findEditor() {
  const host = await screen.findByTestId('note-editor')
  const view = noteEditorView(host)

  if (!view) {throw new Error('编辑器还没挂上')}

  return view
}

const CHAPTERS =
  '---\ntitle: 微积分笔记\n---\n\n## 第1章 极限\n\n极限与连续。\n\n### 1.1 数列极限\n\n定义。\n\n## 第2章 导数\n\n变化率。\n\n```md\n# 这是代码块里的示例，不该进目录\n```\n'

const NOTE: NoteMeta = {
  path: 'Notes/数学/微积分.md',
  title: '微积分笔记',
  topic: '数学',
  tags: ['math'],
  belongs: [],
  updated: '2026-09-20',
  chars: 120,
  excerpt: '极限与连续。'
}

const DRAWING: NoteMeta = {
  path: 'Notes/工具/Design/工程图学.md',
  title: '工程图学',
  topic: '工具',
  tags: [],
  belongs: [],
  updated: '2026-09-18',
  chars: 40,
  excerpt: '投影法。'
}

const LIBRARY: NotesLibrary = {
  root: 'X:/surface/notes',
  notes: [NOTE, DRAWING],
  topics: [
    { name: '数学', count: 1 },
    { name: '工具', count: 1 }
  ],
  tags: ['math'],
  totals: { scanned: 2, listed: 2, skipped: 0 }
}

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/knowledge']}>
        <KnowledgeView />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  fetchNotes.mockReset()
  fetchNote.mockReset()
  fetchNoteLinks.mockReset()
  saveNote.mockReset()
  renameNote.mockReset()
  deleteNote.mockReset()
  fetchNotes.mockResolvedValue(LIBRARY)
  fetchNoteLinks.mockResolvedValue({ backlinks: {}, links: {}, titles: {}, totals: { links: 0, notes: 0 } })
  renameNote.mockResolvedValue({ path: NOTE.path, new_path: 'Notes/数学/线性代数.md', changed: true })
  deleteNote.mockResolvedValue({ path: NOTE.path, trash: 'X:/trash/微积分.md' })
  saveNote.mockResolvedValue({
    path: NOTE.path,
    fsPath: 'X:/notes/数学/微积分.md',
    bytes: 120,
    created: false,
    committed: false,
    commit: '',
    detail: 'test'
  })
  fetchNote.mockImplementation((path: string) => {
    const note = [NOTE, DRAWING].find(row => row.path === path) as NoteMeta

    return Promise.resolve({
      path,
      fsPath: `X:/${path}`,
      text: path === NOTE.path ? CHAPTERS : `---\ntitle: ${note.title}\n---\n\n${note.excerpt}`,
      chars: note.chars
    })
  })
})

afterEach(cleanup)

describe('KnowledgeView', () => {
  it('shows a folder tree with the second level, not a flat topic tab', async () => {
    renderView()
    const tree = await screen.findByTestId('note-tree')
    await waitFor(() => expect(within(tree).getByText('数学')).toBeTruthy())
    expect(within(tree).getByText('工具')).toBeTruthy()
    expect(within(tree).getByText('Design')).toBeTruthy()
    expect(within(tree).getAllByText('微积分笔记').length).toBeGreaterThan(0)
  })

  it('opens the first note with frontmatter stripped', async () => {
    renderView()
    const markdown = await screen.findByTestId('markdown')
    expect(markdown.textContent).toContain('极限与连续。')
    expect(markdown.textContent).not.toContain('title:')
  })

  it('builds the outline from headings and ignores fenced code blocks', async () => {
    renderView()
    await waitFor(() => expect(screen.getByText('第1章 极限')).toBeTruthy())
    expect(screen.getByText('1.1 数列极限')).toBeTruthy()
    expect(screen.getByText('第2章 导数')).toBeTruthy()
    expect(within(screen.getByTestId('note-outline')).queryByText(/这是代码块里的示例/)).toBeNull()
  })

  it('never puts the logical path on screen', async () => {
    renderView()
    await screen.findByTestId('markdown')
    expect(screen.queryByText(/Notes\//)).toBeNull()
    expect(screen.queryByText(/surface 档案/)).toBeNull()
  })

  it('switches notes without refetching the library', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getByText('工程图学'))
    await waitFor(() => expect(fetchNote).toHaveBeenCalledWith('Notes/工具/Design/工程图学.md'))
    expect(fetchNotes).toHaveBeenCalledTimes(1)
  })

  it('filters by search across title, excerpt and tags', async () => {
    renderView()
    const tree = await screen.findByTestId('note-tree')
    await waitFor(() => expect(within(tree).getByText('微积分笔记')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('Search notes…'), { target: { value: '投影' } })
    // 树里被过滤掉了；标签栏仍保留已开的那篇（Obsidian 同款行为：开过的不消失）。
    await waitFor(() => expect(within(tree).queryByText('微积分笔记')).toBeNull())
    expect(within(tree).getAllByText('工程图学').length).toBeGreaterThan(0)
  })

  it('reports a failed read instead of an empty library', async () => {
    fetchNotes.mockRejectedValue(new Error('notes root missing'))
    renderView()
    expect(await screen.findByText('Could not read notes')).toBeTruthy()
    expect(screen.getByText('notes root missing')).toBeTruthy()
  })

  it('edits the raw markdown source and saves the whole text', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    const view = await findEditor()
    expect(view.state.doc.toString()).toContain('## 第1章 极限')
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${CHAPTERS}\n新写的一段。` } })
    })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() =>
      expect(saveNote).toHaveBeenCalledWith(
        NOTE.path,
        expect.stringContaining('新写的一段。'),
        { base: CHAPTERS, create: false }
      )
    )
  })

  it('offers a preview of the draft while editing', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const view = await findEditor()
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '## 新章节\n\n预览内容' } })
    })
    fireEvent.click(screen.getByText('Preview'))
    expect((await screen.findByTestId('markdown')).textContent).toContain('预览内容')
  })

  it('creates a note under the chosen folder', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getAllByTitle('New note')[0])
    const nameInput = screen.getByPlaceholderText('New note')
    fireEvent.change(nameInput, { target: { value: '线性代数' } })
    fireEvent.click(screen.getByText('Create'))

    const view = await findEditor()
    expect(view.state.doc.toString()).toContain('belongs: []')
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() =>
      expect(saveNote).toHaveBeenCalledWith(
        expect.stringContaining('线性代数.md'),
        expect.any(String),
        expect.objectContaining({ create: true })
      )
    )
  })

  it('opens a tab per note and keeps both when switching', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getByText('工程图学'))
    await waitFor(() => expect(fetchNote).toHaveBeenCalledWith('Notes/工具/Design/工程图学.md'))

    const tabs = await screen.findByTestId('note-tabs')
    expect(within(tabs).getAllByRole('tab').length).toBe(2)
  })

  it('closes a tab and falls back to another one', async () => {
    renderView()
    await screen.findByTestId('markdown')
    fireEvent.click(screen.getByText('工程图学'))
    const tabs = await screen.findByTestId('note-tabs')
    await waitFor(() => expect(within(tabs).getAllByRole('tab').length).toBe(2))

    const closeButtons = within(tabs).getAllByLabelText('Close')
    fireEvent.click(closeButtons[closeButtons.length - 1])
    await waitFor(() => expect(within(screen.getByTestId('note-tabs')).getAllByRole('tab').length).toBe(1))
  })

  it('opens the quick switcher with the keyboard and jumps to a note', async () => {
    renderView()
    await screen.findByTestId('markdown')

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    const switcher = await screen.findByTestId('note-switcher')
    const input = within(switcher).getByPlaceholderText('Jump to a note')
    fireEvent.change(input, { target: { value: '工程' } })

    // 树里也有同名笔记，断言限定到切换器内部。
    await waitFor(() => expect(within(switcher).getByText('工程图学')).toBeTruthy())
    fireEvent.click(within(switcher).getByText('工程图学'))
    await waitFor(() => expect(fetchNote).toHaveBeenCalledWith('Notes/工具/Design/工程图学.md'))
  })

  it('shows a hover preview with the note excerpt', async () => {
    renderView()
    await screen.findByTestId('markdown')

    // React 的 onMouseEnter 从 mouseover 派生，直接派发 mouseenter 不触发。
    fireEvent.mouseOver(screen.getByText('工程图学'))
    // 预览有 220ms 的悬停意图门——指针划过不弹，停住才弹。
    const preview = await waitFor(() => screen.getByTestId('note-hover-preview'), { timeout: 4000 })
    expect(preview.textContent).toContain('工程图学')
  })

  it('closes the hover preview once the pointer leaves the row', async () => {
    renderView()
    await screen.findByTestId('markdown')

    // 树里那一行（预览卡片上也是这个标题，所以限定在树里找）。
    const row = within(screen.getByTestId('note-tree')).getByText('工程图学')
    fireEvent.mouseOver(row)
    await waitFor(() => expect(screen.getByTestId('note-hover-preview')).toBeTruthy(), { timeout: 4000 })

    // 指针移开：它得自己收起来，不许赖在屏上。
    fireEvent.mouseOut(row)
    await waitFor(() => expect(screen.queryByTestId('note-hover-preview')).toBeNull(), { timeout: 4000 })
  })

  it('keeps the preview while the pointer sits on the card, and drops it when the pointer leaves', async () => {
    renderView()
    await screen.findByTestId('markdown')

    const row = within(screen.getByTestId('note-tree')).getByText('工程图学')
    fireEvent.mouseOver(row)
    const preview = await waitFor(() => screen.getByTestId('note-hover-preview'), { timeout: 4000 })

    // 指针从树行挪到卡片上：这一段不许把它晃没了（否则永远点不到）。
    fireEvent.mouseOut(row)
    fireEvent.mouseOver(preview)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.queryByTestId('note-hover-preview')).toBeTruthy()

    // 指针再挪开：它就收。
// timeout 给到 4s：悬停意图 220ms + 离开 140ms，本来 1.5s 绰绰有余，但 macOS runner 上
// 同时跑 4 个 worker 时 jsdom 会被挤到几十毫秒一格，1.5s 会偶发超时（12-16 那条
// `closes the hover preview with Escape` 就是这么红的）。改的是等多久，不是断言什么。
    fireEvent.mouseOut(preview)
    await waitFor(() => expect(screen.queryByTestId('note-hover-preview')).toBeNull(), { timeout: 4000 })
  })

  it('offers rename and delete when a note row is right-clicked', async () => {
    renderView()
    await screen.findByTestId('markdown')

    const tree = screen.getByTestId('note-tree')
    fireEvent.contextMenu(within(tree).getByText('工程图学'))

    expect(await screen.findByText('Rename…')).toBeTruthy()
    expect(screen.getByText('Delete')).toBeTruthy()
  })

  it('renames a note inline and sends the new name', async () => {
    renderView()
    await screen.findByTestId('markdown')

    const tree = screen.getByTestId('note-tree')
    fireEvent.contextMenu(within(tree).getByText('工程图学'))
    fireEvent.click(await screen.findByText('Rename…'))

    const input = (await screen.findByLabelText('New name')) as HTMLInputElement
    expect(input.value).toBe('工程图学')
    fireEvent.change(input, { target: { value: '工程图学新' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(renameNote).toHaveBeenCalledWith(DRAWING.path, '工程图学新'))
  })

  it('asks before deleting a note and deletes it on confirm', async () => {
    renderView()
    await screen.findByTestId('markdown')

    const tree = screen.getByTestId('note-tree')
    fireEvent.contextMenu(within(tree).getByText('工程图学'))
    fireEvent.click(await screen.findByText('Delete'))

    expect(await screen.findByText('Delete 工程图学?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(deleteNote).toHaveBeenCalledWith(DRAWING.path))
  })

  it('closes the hover preview with Escape', async () => {
    renderView()
    await screen.findByTestId('markdown')

    const row = within(screen.getByTestId('note-tree')).getByText('工程图学')
    fireEvent.mouseOver(row)
    await waitFor(() => expect(screen.getByTestId('note-hover-preview')).toBeTruthy(), { timeout: 4000 })

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('note-hover-preview')).toBeNull(), { timeout: 4000 })
  })
})
