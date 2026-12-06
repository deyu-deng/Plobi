import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 阶段四：文件／终端／浏览器从宿主出厂表下沉成三份官方插件。
 *
 * 这一组用例问的就一句话：**关掉插件，那一格真的没有了吗？**
 * 数据层看 `plugin.yaml` 那条声明（这里的样本照 `plugins/plobi-*` 的 yaml 抄，
 * 后端那一侧由 pytest 钉住），界面层看那三格各自的「脸」是否仍是宿主内建渲染。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { registryWithOfficialPlugins } from '@/app/shell/official-plugin-slots.fixture'
import { workspaceTabDefsFor } from '@/app/shell/slot-registry'
import { viewRenderer } from '@/app/views'
import { BrowserTabFace, FilesTabFace, TerminalTabFace } from '@/app/workbench/tab-faces'
import { fallbackWorkbenchTabId } from '@/app/workbench/tab-fallback'
import { WorkbenchTabHostProvider } from '@/app/workbench/tab-host'

const LABELS = {
  agenda: '日程',
  browser: '浏览器',
  files: '文件',
  knowledge: '知识库',
  notes: '笔记',
  review: '审阅',
  terminal: '终端'
}

/** 某几份插件关掉之后，两个壳里各剩哪些页签。 */
function idsWith(disabledPlugins: readonly string[]) {
  const registry = registryWithOfficialPlugins({ disabledPlugins: [...disabledPlugins] })

  return {
    l1: workspaceTabDefsFor(registry, 'l1', LABELS).map(def => def.id),
    l2: workspaceTabDefsFor(registry, 'l2', LABELS).map(def => def.id)
  }
}

afterEach(cleanup)

describe('文件／终端／浏览器：三份插件各自管一格', () => {
  it('插件在，那三格就在', () => {
    expect(idsWith([]).l2).toEqual(['files', 'agenda', 'review', 'browser', 'terminal', 'notes'])
    expect(idsWith([]).l1).toEqual(['agenda', 'browser', 'terminal'])
  })

  it('关掉 plobi-files，文件那一格从首席栏里消失（指挥栏本来就没有它）', () => {
    const { l1, l2 } = idsWith(['files'])

    expect(l2).not.toContain('files')
    expect(l2).toEqual(['agenda', 'review', 'browser', 'terminal', 'notes'])
    expect(l1).not.toContain('files')
  })

  it('关掉 plobi-terminal，两个壳都没有终端那一格', () => {
    const { l1, l2 } = idsWith(['terminal'])

    expect(l1).toEqual(['agenda', 'browser'])
    expect(l2).not.toContain('terminal')
  })

  it('关掉 plobi-browser，两个壳都没有浏览器那一格', () => {
    const { l1, l2 } = idsWith(['browser'])

    expect(l1).toEqual(['agenda', 'terminal'])
    expect(l2).not.toContain('browser')
  })

  it('三份全关：栏里还剩日程／评审／笔记，**不是空的，也不落回 files**', () => {
    const { l1, l2 } = idsWith(['files', 'terminal', 'browser'])

    expect(l2).toEqual(['agenda', 'review', 'notes'])
    expect(l2.length).toBeGreaterThan(0)
    expect(l1).toEqual(['agenda'])

    // 关闭插件后「review 没了 / 没有 cwd / 预览清空」这三处回落实际落到哪一格：
    // 不能再有 `'files'` 这个字面量兜底（那会落到一个不存在的页签上，栏里一片空白）。
    const fallback = fallbackWorkbenchTabId(
      workspaceTabDefsFor(registryWithOfficialPlugins({ disabledPlugins: ['files'] }), 'l2', LABELS)
    )

    expect(fallback).not.toBe('files')
    expect(fallback).toBe('agenda')
  })

  it('回落判据本身：挑第一枚不是 review 的，栏里只剩 review 时给 null（交给右栏空态）', () => {
    expect(fallbackWorkbenchTabId([{ id: 'review' }, { id: 'notes' }])).toBe('notes')
    expect(fallbackWorkbenchTabId([{ id: 'agenda' }, { id: 'review' }])).toBe('agenda')
    expect(fallbackWorkbenchTabId([{ id: 'review' }])).toBeNull()
    expect(fallbackWorkbenchTabId([])).toBeNull()
  })
})

describe('三格的「脸」仍是宿主内建渲染（不走 plugin: 的 iframe）', () => {
  it('views.ts 里三格各有自己的渲染器，且都不是插件 iframe', () => {
    for (const view of ['files', 'terminal', 'browser'] as const) {
      expect(viewRenderer(view), view).toBeTruthy()
    }

    // `plugin:` 那个命名空间是"独立 origin 的 iframe"（`PluginFrame`）——那里面摸不到
    // `window.plobiDesktop`（readDir / terminal / webview 全在这儿断掉），所以这三格
    // 的三份 `plugin.yaml` 写的是裸名字，落进宿主表，由宿主组件渲染。
    expect(viewRenderer('plugin:plobi-files')).not.toBe(viewRenderer('files'))
    expect(viewRenderer('plugin:plobi-terminal')).not.toBe(viewRenderer('terminal'))
    expect(viewRenderer('plugin:plobi-browser')).not.toBe(viewRenderer('browser'))
  })

  it('文件那一格离开宿主的 context 就不渲染（不瞎猜一个空实现）', () => {
    const { container } = render(<FilesTabFace />)

    expect(container.firstChild).toBeNull()
  })

  it('终端那一格在 l1 / l2 都是同一枚 chrome：原来两句互补三元各自恒真，下沉不改行为', () => {
    // 原文：l2 卡 `isL1Workbench ? null : <TerminalPaneChrome />`
    //       l1 卡 `isL1Workbench ? <TerminalPaneChrome /> : null`
    // 两张卡各自只在自己的壳里挂，所以两句都是恒真/恒假，网上两腿本来就都是这一枚。
    // 这一格下沉时不新增 level 判断，也不趁机把指挥那腿的终端收掉。
    const { container } = render(<TerminalTabFace />)

    expect(container.firstChild).not.toBeNull()
  })

  it('浏览器那一格仍是 `<webview>` ＋ `persist:plobi-browser` 分区（iframe 里没有这些）', () => {
    render(<BrowserTabFace />)

    fireEvent.change(document.querySelector('input') as HTMLInputElement, { target: { value: 'example.com' } })
    fireEvent.submit(screen.getByTestId('browser-form'))

    const webview = document.querySelector('webview')

    expect(webview).toBeTruthy()
    expect(webview?.getAttribute('partition')).toBe('persist:plobi-browser')
    expect(webview?.getAttribute('webpreferences')).toContain('sandbox=yes')
  })

  it('窗口仍然开着 `webviewTag`（关掉它，上面那枚 webview 就永远不会加载）', () => {
    const source = readFileSync(resolve(process.cwd(), 'electron/session-windows.ts'), 'utf8')

    expect(source).toContain('webviewTag: true')
  })

  it('文件那一格在宿主里拿得到 context 时按 cwd 挂上（cwd 来自宿主，插件只管"这一格在不在"）', () => {
    const host = {
      insertContextPathInlineRef: () => {},
      openFileTab: () => {},
      setFileBrowserOpen: () => {}
    }

    const { container } = render(
      <WorkbenchTabHostProvider value={host}>
        <FilesTabFace />
      </WorkbenchTabHostProvider>
    )

    // 没有 cwd（裸聊）⇒ 不渲染；这条与原来 `agentCwd.trim() ? … : null` 同一口径。
    expect(container.firstChild).toBeNull()
  })
})
