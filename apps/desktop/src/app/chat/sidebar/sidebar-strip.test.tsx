import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@/app/console/types'
import { $openConversation, closeConversation } from '@/store/conversation-view'

import { SidebarStrip, STRIP_HOVER_CLOSE_MS } from './sidebar-strip'

/**
 * 收起态那条 40px 图标条（用户 10-31 定的形状）。这一档钉两条他 11-01 报的缺陷：
 * ① 「新建 Agent」渲染成了英文单词 `add`——图标传成了字符串。屏上任何一枚都不该
 *    把内部图标名当文案印出来。
 * ② 分类图标一悬停，弹窗闪个不停。根因在 Radix 的 DropdownMenu 默认 **modal**：
 *    一打开就把 `document.body` 的 pointer-events 设成 `none`（dismissable-layer），
 *    底下那只鼠标立刻收到一次 pointerleave，于是「开 → 被关 → 再开」自己跟自己打。
 *    第二条就是照这个根因写的判据。
 *
 * 11-01 又加了三件：中段换成无文字开关、外包那一页有自己的两枚浮窗、底部入口贴着底栏。
 */

const onCreateAgent = vi.fn()
const onNavigate = vi.fn()
const onNavigateAgent = vi.fn()

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      common: { close: '关闭' },
      console: {
        agentCategories: { projects: '项目', research: '研究' },
        agentEditAppearanceClear: '清除',
        agentEditAppearanceLabel: '外观',
        agentEditBody: '编辑 {name}',
        agentEditCancel: '取消',
        agentEditFailed: '保存失败',
        agentEditNameLabel: '名称',
        agentEditPathAdd: '添加路径',
        agentEditPathPrimary: '主路径',
        agentEditPathRemove: '移除',
        agentEditPathsEmpty: '暂无路径',
        agentEditPathsLabel: '路径',
        agentEditSave: '保存',
        agentEditSaved: '已保存',
        agentEditSaving: '保存中',
        agentEditTitle: '编辑智能体',
        agentMenuArchive: '归档',
        agentMenuArchiveCancel: '取消',
        agentMenuArchiveConfirmAction: '归档',
        agentMenuArchiveConfirmBody: '确认归档 {name}？',
        agentMenuArchiveConfirmTitle: '归档智能体',
        agentMenuArchived: '已归档',
        agentMenuArchiveFailed: '归档失败',
        agentMenuCopied: '已复制',
        agentMenuCopyFailed: '复制失败',
        agentMenuCopyId: '复制 ID',
        agentMenuDelete: '删除',
        agentMenuDeleteConfirmAction: '删除',
        agentMenuDeleteConfirmBody: '确认删除 {name}？',
        agentMenuDeleteConfirmTitle: '删除智能体',
        agentMenuDeleted: '已删除',
        agentMenuDeleteFailed: '删除失败',
        agentMenuEdit: '编辑',
        agentMenuMoreFor: (name: string) => `更多操作：${name}`,
        agentMenuOpen: '打开',
        agentsEmptyDesc: '还没有 Agent',
        backToSecretary: '返回指挥',
        virtuosoRoleBrowser: '浏览器',
        virtuosoRoleComputer: '电脑',
        virtuosoRoleFile: '文件',
        virtuosoRoleSoftware: '软件',
        virtuososTitle: '专家',
        externalSessionsEmpty: '还没有会话',
        newAgent: '新建 Agent',
        offloadsTitle: '外包',
        tabAgents: '智能体',
        tabOutsourced: '外包'
      },
      sidebar: { nav: {} }
    }
  })
}))

vi.mock('../../desktop-controller-utils', () => ({
  secretaryShortName: (_id: string, name: string) => name
}))

// 底部收敛区是另一档的事（statusbar-controls 自己测），这里只留个占位。
vi.mock('@/app/shell/statusbar-controls', () => ({
  StatusbarControls: () => <div data-stub="statusbar" />
}))

const AGENT = {
  category: 'projects',
  id: 'nymo',
  name: 'Nymo',
  navigable: true,
  profile: 'nymo',
  status: 'idle',
  todayCalls: 0
} as unknown as Agent

function renderStrip(
  groups: { agents: Agent[]; category: string }[] = [{ agents: [AGENT], category: 'projects' }],
  over: Partial<React.ComponentProps<typeof SidebarStrip>> = {}
) {
  return render(
    <>
      {/* 光标路过左栏时，用户可能正在这玩意儿里打字。 */}
      <input aria-label="输入框" />
      <SidebarStrip
        activeAgentId={null}
        agentActions={[]}
        footerItems={[]}
        groups={groups}
        onCreateAgent={onCreateAgent}
        onNavigate={onNavigate}
        onNavigateAgent={onNavigateAgent}
        sharedItems={[]}
        {...over}
      />
    </>
  )
}

/**
 * React 的 `onPointerEnter` 是从原生 `pointerover` + `relatedTarget` 推出来的，
 * 光发 `pointerenter` 打不到处理器，所以两种都发。
 */
function hover(element: Element) {
  fireEvent.pointerOver(element, { bubbles: true, relatedTarget: document.body })
  fireEvent.pointerEnter(element, { relatedTarget: document.body })
}

function unhover(element: Element) {
  fireEvent.pointerOut(element, { bubbles: true, relatedTarget: document.body })
  fireEvent.pointerLeave(element, { relatedTarget: document.body })
}

beforeEach(() => {
  closeConversation()
  // 外包那一页会自己读两路数据（专家 / 外部会话）；这一档给它们一个空表。
  Object.defineProperty(window, 'plobiDesktop', {
    configurable: true,
    value: {
      ...(window.plobiDesktop || {}),
      api: vi.fn().mockResolvedValue({ data: { virtuosos: [], projects: [], reason: '', sessions: [] }, ok: true })
    }
  })
})

afterEach(() => {
  cleanup()
  closeConversation()
  document.body.style.pointerEvents = ''
  vi.clearAllMocks()
})

describe('左栏收起态图标条', () => {
  it('「新建 Agent」是一枚图标，不是文字', () => {
    renderStrip()

    const button = screen.getByRole('button', { name: '新建 Agent' })

    expect(button.textContent, '屏上印了字：图标名被当文案渲染').toBe('')
    expect(button.querySelector('.codicon-add'), '没有 codicon-add 这枚图标').not.toBeNull()
  })

  it('悬停弹出的分类面板不许锁住全页的 pointer-events', async () => {
    renderStrip()

    hover(screen.getByRole('button', { name: '项目' }))

    await screen.findByRole('menu')

    // 锁了 = 触发键当场收到 pointerleave = 弹窗开开关关闪个不停。
    expect(document.body.style.pointerEvents, 'body 被锁成 pointer-events:none').toBe('')
  })

  it('指针从图标移到面板上不算离开，出了两边才关', async () => {
    renderStrip()

    const trigger = screen.getByRole('button', { name: '项目' })
    hover(trigger)
    const menu = await screen.findByRole('menu')

    // 真实顺序：浏览器先给旧位置 pointerout，再给新位置 pointerover。
    unhover(trigger)
    hover(menu)
    await new Promise(resolve => {
      setTimeout(resolve, STRIP_HOVER_CLOSE_MS + 150)
    })
    expect(menu.getAttribute('data-state'), '移到面板上却被关掉了').toBe('open')

    unhover(menu)
    await waitFor(() => {
      const next = screen.queryByRole('menu')

      expect(next === null || next.getAttribute('data-state') === 'closed').toBe(true)
    })
  })

  it('悬停开的面板不许把焦点从输入框抢走', async () => {
    renderStrip()

    const input = screen.getByLabelText('输入框')

    input.focus()
    hover(screen.getByRole('button', { name: '项目' }))

    // Radix 的 FocusScope 在挂载后的下一帧抓焦点，所以这里要多等几帧。
    await screen.findByRole('menu')
    await new Promise(resolve => {
      setTimeout(resolve, 120)
    })

    expect(document.activeElement, '焦点被面板抢走了：接着打字会打进方向键搜索').toBe(input)
  })

  it('整条同时只开一个分类面板', async () => {
    renderStrip([
      { agents: [AGENT], category: 'projects' },
      { agents: [AGENT], category: 'research' }
    ])

    hover(screen.getByRole('button', { name: '项目' }))
    await screen.findByRole('menu')

    // 手一抖划到下一类：旧的关掉、新的开来，不许两份叠在同一个位置。
    hover(screen.getByRole('button', { name: '研究' }))

    await waitFor(() => {
      const opened = screen.queryAllByRole('menu').filter(item => item.getAttribute('data-state') === 'open')

      expect(opened).toHaveLength(1)
      expect(opened[0]?.textContent).toContain('研究')
    })
  })
})

describe('收起态：三态循环切换与名手/客席图标（首席 → 名手 → 客席）', () => {
  it('中段是一枚**无文字**的三态循环按钮，依次切 首席 → 名手 → 客席', () => {
    const onChangeMiddleView = vi.fn()

    const { rerender } = renderStrip(undefined, {
      activeAgentId: 'l2-a',
      middleView: 'agents',
      onChangeMiddleView
    })

    const btn = screen.getByRole('button', { name: /切换视图：/ })

    expect(btn.textContent, '按钮上印了字').toBe('')
    expect(btn.getAttribute('data-strip-view')).toBe('agents')

    fireEvent.click(btn)
    expect(onChangeMiddleView).toHaveBeenCalledWith('virtuosos')

    rerender(
      <>
        <input aria-label="输入框" />
        <SidebarStrip
          activeAgentId="l2-a"
          agentActions={[]}
          footerItems={[]}
          groups={[{ agents: [AGENT], category: 'projects' }]}
          middleView="virtuosos"
          onChangeMiddleView={onChangeMiddleView}
          onCreateAgent={onCreateAgent}
          onNavigate={onNavigate}
          onNavigateAgent={onNavigateAgent}
          sharedItems={[]}
        />
      </>
    )

    fireEvent.click(screen.getByRole('button', { name: /切换视图：/ }))
    expect(onChangeMiddleView).toHaveBeenCalledWith('guests')
  })

  it('停在「名手」那一页时，直接展示各个名手的图标并可点击打开', async () => {
    const api = window.plobiDesktop.api as unknown as ReturnType<typeof vi.fn>

    api.mockImplementation(({ path }: { path: string }) =>
      path.endsWith('/virtuosos')
        ? Promise.resolve({
          data: {
            virtuosos: [{
              goal: '整理三份资料', id: 'kid-1', messages: 2, model: 'glm', parent_session_id: 'p',
              role: 'file', started_at: 1, status: 'running', tool_calls: 1
            }]
          },
          ok: true
        })
        : Promise.resolve({ data: { virtuosos: [], projects: [], reason: '', sessions: [] }, ok: true })
    )

    renderStrip(undefined, { activeAgentId: 'l2-a', middleView: 'virtuosos', onChangeMiddleView: vi.fn() })

    expect(screen.getByRole('button', { name: '文件' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '电脑' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '项目' })).toBeNull()

    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: '文件' }))
      expect($openConversation.get()).toEqual(expect.objectContaining({ kind: 'virtuoso', sessionId: 'kid-1' }))
    })
  })

  it('停在「客席」那一页时，展示对应软件的真实图标，悬浮挑一条会话', async () => {
    const api = window.plobiDesktop.api as unknown as ReturnType<typeof vi.fn>

    api.mockImplementation(({ path }: { path: string }) =>
      path.endsWith('/external-sessions')
        ? Promise.resolve({
          data: {
            projects: [],
            reason: '',
            sessions: [{
              id: 's-1', project: '', related: true, sendable: true,
              title: '先读 README', updated_at: '2026-10-27T10:00:00.000Z', vendor: 'qoder'
            }]
          },
          ok: true
        })
        : Promise.resolve({ data: { virtuosos: [], projects: [], reason: '', sessions: [] }, ok: true })
    )

    renderStrip(undefined, { activeAgentId: 'l2-a', middleView: 'guests', onChangeMiddleView: vi.fn() })

    const vendorBtn = await screen.findByRole('button', { name: /qoder/i })
    hover(vendorBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: /先读 README/ }))

    await waitFor(() =>
      expect($openConversation.get()).toEqual(
        expect.objectContaining({ kind: 'external', sessionId: 's-1', vendor: 'qoder' })
      )
    )
  })

  it('底栏是一个容器：本 Agent 入口与状态那几枚同一块、只有一条分界线', () => {
    const { container } = renderStrip(undefined, {
      agentActions: [
        { icon: 'extensions', id: 'capabilities', label: '能力', onClick: vi.fn() },
        { icon: 'archive', id: 'artifacts', label: '产物', onClick: vi.fn() }
      ]
    })

    const blocks = Array.from(container.querySelectorAll('[data-slot="sidebar-strip"] > div'))

    // 两块自上而下：可滚动的图标区 / 底栏（用户 12-03：底栏统一，不再各画一条线）。
    expect(blocks).toHaveLength(2)
    expect(blocks[0]?.getAttribute('data-stub')).toBeNull()

    const footer = blocks[1]

    expect(footer?.className).toContain('border-t')
    expect(footer?.querySelector('[data-stub="statusbar"]')).not.toBeNull()
    expect(footer?.querySelectorAll('button')).toHaveLength(2)

    // 一条分界线：整根收起条上只有底栏这一处 border-t。
    expect(container.querySelectorAll('[data-slot="sidebar-strip"] .border-t')).toHaveLength(1)
  })
})
