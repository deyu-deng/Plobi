import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@/app/console/types'

import { AgentEditDialog } from './agent-edit-dialog'

const updateAgent = vi.fn(async () => ({ id: 'ag_01j9x7m2k9ab' }) as never)
const suggestAgentName = vi.fn(async () => ({ englishName: 'Halo' }))
const refreshConsoleAgents = vi.fn(async () => {})
const pickProjectFolder = vi.fn(async (): Promise<null | string> => null)
const notify = vi.fn()
const notifyError = vi.fn()
const onOpenChange = vi.fn()

vi.mock('@/app/console/api', () => ({
  suggestAgentName: (...args: unknown[]) => suggestAgentName(...(args as [])),
  updateAgent: (...args: unknown[]) => updateAgent(...(args as []))
}))

vi.mock('@/store/projects', () => ({
  pickProjectFolder: () => pickProjectFolder()
}))

vi.mock('@/app/console/store/agents', () => ({
  refreshConsoleAgents: () => refreshConsoleAgents()
}))

vi.mock('@/store/notifications', () => ({
  notify: (input: unknown) => notify(input),
  notifyError: (error: unknown, fallback: string) => notifyError(error, fallback)
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      common: { close: '关闭' },
      console: {
        agentEditAppearanceClear: '清掉图标和颜色',
        agentEditAppearanceLabel: '图标与颜色',
        agentEditBody: '改的是 {name} 的名字、样子和文件夹。',
        agentEditCancel: '取消',
        agentEditFailed: '这个 Agent 没能更新：',
        agentEditNameLabel: '左栏里叫它什么',
        agentEditPathAdd: '添加文件夹',
        agentEditPathPrimary: '主目录',
        agentEditPathRemove: '移除这个目录',
        agentEditPathsEmpty: '还没绑文件夹。',
        agentEditPathsLabel: '工作目录',
        agentEditSave: '保存',
        agentEditSaved: 'Agent 已更新。',
        agentEditSaving: '正在保存…',
        agentEditTitle: '编辑 Agent',
        newAgentCustomColorLabel: '自定义颜色',
        newAgentEnglishHelp: '可选，仅用于英文界面显示，不再影响 ID。',
        newAgentEnglishLabel: '英文名',
        newAgentI18nToggleLabel: '多语言名称（中文 / English）',
        newAgentIconEmpty: '没有匹配的图标',
        newAgentIconSearchPlaceholder: '搜索图标',
        newAgentMoreIconsLabel: '更多图标',
        retranslateLabel: '重新翻译'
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
  displayNameEn: 'Aura',
  id: 'ag_01j9x7m2k9ab',
  name: '光环',
  status: 'idle'
} as Agent

afterEach(() => {
  cleanup()
  updateAgent.mockClear()
  suggestAgentName.mockClear()
  refreshConsoleAgents.mockClear()
  notify.mockClear()
  notifyError.mockClear()
  onOpenChange.mockClear()
})

function renderDialog() {
  render(<AgentEditDialog agent={agent} onOpenChange={onOpenChange} open />)
}

describe('AgentEditDialog — 中英文名与 ID 解耦', () => {
  it('默认显示主名称，展开多语言名称后显示已保存的英文名', () => {
    renderDialog()

    expect(screen.getByDisplayValue('光环')).toBeTruthy()
    expect(screen.queryByLabelText('英文名')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /多语言名称/ }))
    expect(screen.getByDisplayValue('Aura')).toBeTruthy()
  })

  it('修改中文名直接走 PATCH，不触发改名迁移', async () => {
    renderDialog()

    fireEvent.change(screen.getByLabelText('左栏里叫它什么'), { target: { value: '光环二号' } })
    fireEvent.click(screen.getByText('保存'))

    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith(
        'ag_01j9x7m2k9ab',
        expect.objectContaining({ displayName: '光环二号', displayNameEn: 'Aura' })
      )
    )
    expect(refreshConsoleAgents).toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith({ message: 'Agent 已更新。' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('修改英文名也直接走 PATCH，不再触发目录/身份重命名', async () => {
    renderDialog()

    fireEvent.click(screen.getByRole('button', { name: /多语言名称/ }))
    fireEvent.change(screen.getByLabelText('英文名'), { target: { value: 'Aura Nova' } })
    fireEvent.click(screen.getByText('保存'))

    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith(
        'ag_01j9x7m2k9ab',
        expect.objectContaining({ displayName: '光环', displayNameEn: 'Aura Nova' })
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('保存失败时通过 notifyError 提示错误', async () => {
    updateAgent.mockRejectedValueOnce(new Error('后端没答上'))
    renderDialog()

    fireEvent.click(screen.getByText('保存'))

    await waitFor(() => expect(notifyError).toHaveBeenCalled())
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
