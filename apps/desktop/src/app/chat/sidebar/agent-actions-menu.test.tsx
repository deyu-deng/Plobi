import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@/app/console/types'

import { AgentActionsMenu } from './agent-actions-menu'

// 左栏每个 Agent 行旁边的「三个点」（2026-10-21 用户反馈：这格还没有做出来）。
// 这份测试钉住三件事：① 那一格确实在、② 它只放**这个 Agent 自己**的事
// （打开 / 能力 / 归档——没有「换 profile」这类已退役的概念），③ 归档要用户
// 点头，且失败要出声。

const dissolveAgent = vi.fn(async () => ({ id: 'aura' }) as never)
const deleteAgent = vi.fn(async () => undefined)
const updateAgent = vi.fn(async () => ({ id: 'aura' }) as never)
const pickProjectFolder = vi.fn(async (): Promise<null | string> => null)
const refreshConsoleAgents = vi.fn(async () => {})
const notify = vi.fn()
const notifyError = vi.fn()
const navigate = vi.fn()
const writeClipboardText = vi.fn(async (_text: string) => {})

vi.mock('@/app/console/api', () => ({
  deleteAgent: (...args: unknown[]) => deleteAgent(...(args as [])),
  dissolveAgent: (...args: unknown[]) => dissolveAgent(...(args as [])),
  updateAgent: (...args: unknown[]) => updateAgent(...(args as []))
}))

vi.mock('@/store/projects', () => ({
  pickProjectFolder: () => pickProjectFolder()
}))

vi.mock('@/app/console/store/agents', () => ({
  refreshConsoleAgents: () => refreshConsoleAgents()
}))

vi.mock('@/components/ui/copy-button', () => ({
  writeClipboardText: (text: string) => writeClipboardText(text)
}))

vi.mock('@/store/notifications', () => ({
  notify: (input: unknown) => notify(input),
  notifyError: (error: unknown, fallback: string) => notifyError(error, fallback)
}))

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/agents/aura' }),
  useNavigate: () => navigate
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      common: { cancel: '取消', close: '关闭', confirm: '确定', done: '已完成', loading: '处理中…' },
      errors: { genericFailure: '操作失败' },
      console: {
        agentMenuMore: '更多',
        agentMenuMoreFor: (name: string) => `${name} 的更多操作`,
        agentMenuOpen: '打开',
        agentMenuCopyId: '复制 ID',
        agentMenuCopied: 'Agent 的 ID 已复制。',
        agentMenuCopyFailed: 'ID 没能复制：',
        agentMenuArchive: '归档',
        agentMenuArchiveConfirmTitle: '归档这个 Agent？',
        agentMenuArchiveConfirmBody: '{name} 会从左栏消失。',
        agentMenuArchiveCancel: '取消',
        agentMenuArchiveConfirmAction: '归档',
        agentMenuArchived: 'Agent 已归档。',
        agentMenuArchiveFailed: '这个 Agent 没能归档：',
        agentMenuDelete: '删除',
        agentMenuDeleteConfirmTitle: '删除这个 Agent？',
        agentMenuDeleteConfirmBody: '{name} 将被永久删除。',
        agentMenuDeleteConfirmAction: '删除',
        agentMenuDeleted: 'Agent 已删除。',
        agentMenuDeleteFailed: '删除失败：',
        agentMenuEdit: '编辑',
        agentEditTitle: '编辑 Agent',
        agentEditBody: '改的是 {name} 的名字、样子和文件夹。',
        agentEditNameLabel: '左栏里叫它什么',
        agentEditAppearanceLabel: '图标与颜色',
        agentEditAppearanceClear: '清掉图标和颜色',
        agentEditPreviewLabel: '左栏效果',
        agentEditPathsLabel: '工作目录',
        agentEditPathsEmpty: '还没绑文件夹。',
        agentEditPathPrimary: '主目录',
        agentEditPathRemove: '移除这个目录',
        agentEditPathAdd: '添加文件夹',
        agentEditSave: '保存',
        agentEditSaving: '正在保存…',
        agentEditCancel: '取消',
        agentEditSaved: 'Agent 已更新。',
        agentEditFailed: '这个 Agent 没能更新：'
      },
      sidebar: {
        projects: {
          addFolder: '添加文件夹',
          addFromDevice: '从其他设备添加',
          devicePathHint: '填设备上的绝对路径，或挂载根目录下的子目录。',
          loadingDevices: '正在读取已挂载的设备…',
          locationLabel: '位置',
          noMountedDevices: '还没有挂载其他设备。',
          pickDevice: '选择设备'
        }
      }
    }
  })
}))

const agent: Agent = {
  category: 'projects',
  id: 'aura',
  name: 'Aura',
  status: 'idle'
} as Agent

afterEach(() => {
  cleanup()
  dissolveAgent.mockClear()
  deleteAgent.mockClear()
  updateAgent.mockClear()
  pickProjectFolder.mockClear()
  refreshConsoleAgents.mockClear()
  notify.mockClear()
  notifyError.mockClear()
  writeClipboardText.mockClear()
  navigate.mockClear()
})

describe('AgentActionsMenu', () => {
  it('has a "more" trigger next to the agent row', () => {
    render(<AgentActionsMenu agent={agent} onNavigate={() => {}} />)

    expect(screen.getByLabelText('Aura 的更多操作')).toBeTruthy()
  })

  it('offers only this agent’s own things — no profile switching', async () => {
    render(<AgentActionsMenu agent={agent} onNavigate={() => {}} />)

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })

    expect(await screen.findByRole('menuitem', { name: '打开' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '复制 ID' })).toBeTruthy()
    // 2026-10-21：用户要「可以编辑更多信息，比如修改添加工作目录。重命名等等」
    expect(screen.getByRole('menuitem', { name: '编辑' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '归档' })).toBeTruthy()
    // profile 那个概念已退役：菜单里不许再冒出它。
    expect(screen.queryByText(/profile/i)).toBeNull()
  })

  it('copies the agent id and opens its conversation', async () => {
    const onNavigate = vi.fn()
    render(<AgentActionsMenu agent={agent} onNavigate={onNavigate} />)

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '打开' }))
    expect(onNavigate).toHaveBeenCalledWith('aura')

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '复制 ID' }))
    expect(writeClipboardText).toHaveBeenCalledWith('aura')
  })

  it('edits the rail name and the working folders through the narrow PATCH', async () => {
    pickProjectFolder.mockResolvedValueOnce('/work/shared')
    render(
      <AgentActionsMenu
        agent={{ ...agent, icon: 'robot', projectPaths: ['/work/aura'] } as Agent}
        onNavigate={() => {}}
      />
    )

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '编辑' }))

    // 回填现状（显示名 + 已有目录）
    const nameInput = (await screen.findByDisplayValue('Aura')) as HTMLInputElement
    expect(nameInput).toBeTruthy()
    expect(screen.getByText('/work/aura')).toBeTruthy()

    fireEvent.change(nameInput, { target: { value: '欧拉' } })
    fireEvent.click(screen.getByLabelText('添加文件夹'))
    await waitFor(() => expect(pickProjectFolder).toHaveBeenCalled())
    fireEvent.click(screen.getByText('保存'))

    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith('aura', {
        color: '',
        displayName: '欧拉',
        // 英文名那一格是 11-16 的 i18n 定名刀加进来的：这张表单把它一起存
        // （门牌 `agent_id` 由它派生）。这一档没填 ⇒ 空串（「没有英文名」）。
        displayNameEn: '',
        icon: 'robot',
        projectPaths: ['/work/aura', '/work/shared']
      })
    )
    expect(notify).toHaveBeenCalled()
  })

  it('asks before archiving, then archives and refreshes the roster', async () => {
    render(<AgentActionsMenu agent={agent} onNavigate={() => {}} />)

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '归档' }))

    // 点头之前不许动手。
    expect(await screen.findByText('归档这个 Agent？')).toBeTruthy()
    expect(dissolveAgent).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('归档'))

    await waitFor(() => expect(dissolveAgent).toHaveBeenCalledWith('aura'))
    await waitFor(() => expect(refreshConsoleAgents).toHaveBeenCalled())
    expect(notify).toHaveBeenCalled()
  })

  it('says so when archiving fails', async () => {
    dissolveAgent.mockRejectedValueOnce(new Error('boom'))
    render(<AgentActionsMenu agent={agent} onNavigate={() => {}} />)

    fireEvent.pointerDown(screen.getByLabelText('Aura 的更多操作'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '归档' }))
    fireEvent.click(screen.getByText('归档'))

    await waitFor(() => expect(notifyError).toHaveBeenCalled())
  })
})
