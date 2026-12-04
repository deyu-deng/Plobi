import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  type RightRailTabDef,
  type RightRailTabId,
  RightRailWorkbench,
  type RightRailWorkbenchLabels
} from './right-rail'

const labels: RightRailWorkbenchLabels = {
  add: 'Open tab',
  aria: 'Right rail',
  close: label => `Close ${label}`,
  emptyBody: 'Use + to open a tab.',
  emptyTitle: 'No open tabs',
  noFolderBody: 'Bind a folder to this agent.',
  noFolderTitle: 'This agent has no folder'
}

const files: RightRailTabDef = { icon: 'folder-opened', id: 'files', title: 'Workspace files' }
const agenda: RightRailTabDef = { icon: 'calendar', id: 'agenda', title: 'Agenda' }
const review: RightRailTabDef = { icon: 'git-pull-request', id: 'review', title: 'Review' }

function Host({ initialTabs = [files, agenda] }: { initialTabs?: RightRailTabDef[] }) {
  const [tabs, setTabs] = useState(initialTabs)
  const [active, setActive] = useState<null | RightRailTabId>(initialTabs[0]?.id ?? null)
  const available = [files, agenda, review].filter(tab => !tabs.some(open => open.id === tab.id))

  return (
    <RightRailWorkbench
      activeTab={active}
      availableTabs={available}
      contents={{
        agenda: <div data-testid="agenda-body">agenda</div>,
        files: <div data-testid="files-body">files</div>,
        review: <div data-testid="review-body">review</div>
      }}
      labels={labels}
      onTabChange={setActive}
      onTabClose={tab => {
        setTabs(current => current.filter(item => item.id !== tab))

        if (active === tab) {setActive(null)}
      }}
      onTabOpen={tab => {
        const def = [files, agenda, review].find(item => item.id === tab)

        if (def && !tabs.some(item => item.id === tab)) {setTabs(current => [...current, def])}
        setActive(tab)
      }}
      tabs={tabs}
    />
  )
}

afterEach(cleanup)

describe('RightRailWorkbench', () => {
  it('switches tabs and keeps panels addressable', () => {
    render(<Host />)

    expect(screen.getByRole('tab', { name: 'Workspace files' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('right-rail-panel-files').hidden).toBe(false)
    expect(screen.getByTestId('right-rail-panel-agenda').hidden).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }))

    expect(screen.getByRole('tab', { name: 'Agenda' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('right-rail-panel-files').hidden).toBe(true)
    expect(screen.getByTestId('right-rail-panel-agenda').hidden).toBe(false)
  })

  it('closes a tab from its leading control without activating it', () => {
    const onClose = vi.fn()

    render(
      <RightRailWorkbench
        activeTab="agenda"
        availableTabs={[]}
        contents={{}}
        labels={labels}
        onTabChange={vi.fn()}
        onTabClose={onClose}
        onTabOpen={vi.fn()}
        tabs={[files, agenda]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close Workspace files' }))
    expect(onClose).toHaveBeenCalledWith('files')
  })

  it('opens an available tab from the + menu', () => {
    const onOpen = vi.fn()

    render(
      <RightRailWorkbench
        activeTab="files"
        availableTabs={[review]}
        contents={{}}
        labels={labels}
        onTabChange={vi.fn()}
        onTabClose={vi.fn()}
        onTabOpen={onOpen}
        tabs={[files]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open tab' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review' }))
    expect(onOpen).toHaveBeenCalledWith('review')
  })

  it('renders and closes a dynamic file tab', () => {
    const onClose = vi.fn()
    const fileTab: RightRailTabDef = { icon: 'file', id: 'file:/tmp/notes.md', title: 'notes.md' }

    render(
      <RightRailWorkbench
        activeTab={fileTab.id}
        availableTabs={[]}
        contents={{ [fileTab.id]: <div data-testid="file-body">file body</div> }}
        labels={labels}
        onTabChange={vi.fn()}
        onTabClose={onClose}
        onTabOpen={vi.fn()}
        tabs={[files, fileTab]}
      />
    )

    expect(screen.getByRole('tab', { name: 'notes.md' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('file-body')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Close notes.md' }))
    expect(onClose).toHaveBeenCalledWith(fileTab.id)
  })

  it('opens a tab from the empty-state action list', () => {
    const onOpen = vi.fn()

    render(
      <RightRailWorkbench
        activeTab={null}
        availableTabs={[files, agenda]}
        contents={{}}
        labels={labels}
        onTabChange={vi.fn()}
        onTabClose={vi.fn()}
        onTabOpen={onOpen}
        tabs={[]}
      />
    )

    expect(screen.queryByRole('tablist')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
    expect(onOpen).toHaveBeenCalledWith('agenda')
  })

  it('keeps a non-deferred tab mounted while it is switched away（宿主那几枚照老路走）', () => {
    // 不传 `mountOnlyWhenActive` ⇒ 每枚页签的内容都一直挂着、只靠 `hidden` 藏起来。
    // 这是 P1 之前的行为，**不能**被插件页签的策略带偏。
    render(<Host />)

    expect(screen.getByTestId('files-body')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }))

    expect(screen.getByTestId('right-rail-panel-files').hidden).toBe(true)
    expect(screen.getByTestId('files-body')).toBeTruthy()
  })

  it('mounts a deferred tab only while it is the active one（插件页签打开才实例化、切走即销毁）', () => {
    const pluginTab: RightRailTabDef = { icon: 'plug', id: 'plobi-hello', title: 'Hello plugin' }

    function DeferredHost() {
      const [active, setActive] = useState<null | RightRailTabId>('files')

      return (
        <RightRailWorkbench
          activeTab={active}
          availableTabs={[]}
          contents={{
            files: <div data-testid="files-body">files</div>,
            'plobi-hello': <div data-testid="hello-body">hello</div>
          }}
          labels={labels}
          mountOnlyWhenActive={['plobi-hello']}
          onTabChange={setActive}
          onTabClose={vi.fn()}
          onTabOpen={vi.fn()}
          tabs={[files, pluginTab]}
        />
      )
    }

    render(<DeferredHost />)

    // 没打开过 ⇒ 根本没挂（不是挂着再藏起来）。
    expect(screen.queryByTestId('hello-body')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Hello plugin' }))
    expect(screen.getByTestId('hello-body')).toBeTruthy()

    // 切走 ⇒ 真的卸载。
    fireEvent.click(screen.getByRole('tab', { name: 'Workspace files' }))
    expect(screen.queryByTestId('hello-body')).toBeNull()
  })
})
