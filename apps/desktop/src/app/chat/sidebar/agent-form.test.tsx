import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AgentFormDialog } from './agent-form'

afterEach(cleanup)

const labels = {
  advancedLabels: {
    customIdHelp: '留空自动生成短 ID',
    customIdLabel: '自定义 ID',
    customIdPlaceholder: '例如：plobi-core',
    toggle: '高级（自定义 ID）'
  },
  appearanceLabels: {
    clear: '清掉',
    customColor: '自定义颜色',
    hint: '空着就用默认',
    iconEmpty: '没有匹配的图标',
    iconSearchPlaceholder: '搜索图标',
    label: '图标与颜色',
    moreIcons: '更多图标'
  },
  folderLabels: { add: '添加文件夹', empty: '还没选目录', label: '工作目录', primary: '主目录', remove: '移除' },
  i18nToggleLabel: '多语言名称（中文 / English）'
}

function renderForm(overrides: Partial<Parameters<typeof AgentFormDialog>[0]> = {}) {
  const onOpenChange = vi.fn()
  const onSubmit = vi.fn()

  render(
    <AgentFormDialog
      {...labels}
      busy={false}
      busyLabel="保存中…"
      cancelLabel="取消"
      canSubmit
      color=""
      displayName="日程秘书"
      englishHelp="仅用于英文界面显示"
      englishLabel="英文名"
      englishName="Agenda Secretary"
      icon=""
      idPrefix="test-agent"
      nameLabel="左栏里叫它什么"
      onAddFolder={() => {}}
      onCancel={() => onOpenChange(false)}
      onChangeColor={() => {}}
      onChangeIcon={() => {}}
      onClearAppearance={() => {}}
      onDisplayNameChange={() => {}}
      onEnglishNameChange={() => {}}
      onOpenChange={onOpenChange}
      onRemoveFolder={() => {}}
      onRetranslate={() => {}}
      onSubmit={onSubmit}
      open
      paths={[]}
      retranslateLabel="重新翻译"
      submitLabel="建册"
      title="新建一个 Agent"
      translating={false}
      {...overrides}
    />
  )

  return { onOpenChange, onSubmit }
}

describe('AgentFormDialog 这一份壳子', () => {
  it('把标题、主名称、多语言折叠区、extra、错误和 footer 都摆出来', () => {
    renderForm({ description: '给它一个名字、一个样子', error: '重名了' })

    expect(screen.getByText('新建一个 Agent')).toBeTruthy()
    expect(screen.getByText('给它一个名字、一个样子')).toBeTruthy()
    expect(screen.getByLabelText('左栏里叫它什么')).toBeTruthy()
    // 多语言名称默认折叠，点击展开后可见其余全部语言输入框与自动翻译按钮
    expect(screen.queryByLabelText('简体中文')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /多语言名称/ }))
    expect(screen.getByLabelText('简体中文')).toBeTruthy()
    expect(screen.getByLabelText('繁體中文')).toBeTruthy()
    expect(screen.getByLabelText('日本語')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新翻译 (简体中文)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新翻译 (繁體中文)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新翻译 (日本語)' })).toBeTruthy()
    expect(screen.getByText('仅用于英文界面显示')).toBeTruthy()

    expect(screen.getByText('重名了')).toBeTruthy()
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '建册' })).toBeTruthy()
  })

  it('开启 showCustomId 时可通过高级折叠区填写自定义 ID', () => {
    const onChangeCustomId = vi.fn()

    renderForm({ customId: '', onChangeCustomId, showCustomId: true })

    expect(screen.queryByLabelText('自定义 ID')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /高级/ }))
    const input = screen.getByLabelText('自定义 ID')

    fireEvent.change(input, { target: { value: 'custom-slug' } })
    expect(onChangeCustomId).toHaveBeenCalledWith('custom-slug')
  })

  it('可展开并搜索图标库', () => {
    const onChangeIcon = vi.fn()

    renderForm({ onChangeIcon })

    fireEvent.click(screen.getByRole('button', { name: /更多图标/ }))
    const search = screen.getByPlaceholderText('搜索图标')

    fireEvent.change(search, { target: { value: '车辆' } })
    const carBtn = screen.getByRole('button', { name: /车辆/ })

    fireEvent.click(carBtn)
    expect(onChangeIcon).toHaveBeenCalledWith('tabler:car')
  })

  it('中间那一格由调用方决定（新建放品类）', () => {
    renderForm({ extra: <p>这一格是调用方的</p> })

    expect(screen.getByText('这一格是调用方的')).toBeTruthy()
  })

  it('提交按钮禁用时点了也不 onSubmit', () => {
    const { onSubmit } = renderForm({ canSubmit: false })

    fireEvent.click(screen.getByRole('button', { name: '建册' }))

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('可以提交时点一下就走调用方那一步', () => {
    const { onSubmit } = renderForm()

    fireEvent.click(screen.getByRole('button', { name: '建册' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('落库中按钮写「保存中…」且不接受第二次提交', () => {
    const { onSubmit } = renderForm({ busy: true })

    const button = screen.getByRole('button', { name: '保存中…' })

    expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('落库中关窗请求被吞掉，不许半截状态跑掉', () => {
    const { onOpenChange } = renderForm({ busy: true })

    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('没在忙的时候取消就真关掉', () => {
    const { onOpenChange } = renderForm()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('工作文件夹那一行不再横向溢出', () => {
  const longPath =
    '/Users/ciel/Library/Application Support/com.tencent.mac.marvis/MarvisData/User/oAN1i2WPcpE7-l0GfDdWisqZJY5Y/workspace/conv_e3059a5a1d1b40a4a47be32376e4d422'

  it('长路径整串摆出来，用换行收纳而不是省略号', () => {
    renderForm({ paths: [longPath] })

    const cell = screen.getByText(longPath)

    expect(cell.className).toContain('break-all')
    expect(cell.className).not.toContain('truncate')
    expect(cell.parentElement?.className).toContain('min-w-0')
  })

  it('弹窗放宽到 max-w-xl，不再压在 max-w-md 上', () => {
    renderForm()

    const dialog = document.querySelector('[data-slot="dialog-content"]')

    expect(dialog?.className).toContain('max-w-xl')
    expect(dialog?.className).not.toContain('max-w-md')
  })
})
