// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryClient } from '@/lib/query-client'

import { VirtuososTab } from './virtuosos-tab'

/**
 * 「名手」设置屏（统一卡片列表 + 点击进入详情页 + 自定义名手增删改）。
 *
 * 钉五件事：
 * 1. 列表页用统一卡片行展示每位名手（品牌头像、名字、职责摘要、模型标签），点击卡片进入详情页；
 * 2. 详情页写后端给的**人话标签**（"跑命令"），能力项键（`run_commands`）不上屏；
 * 3. 只画这一类**默认就有**的能力项——池子里它没有的那些（"看图"）不画开关；
 * 4. 关掉一项 ⇒ 写它自己的黑名单；模型选择器按 provider 分组且不重复拼前缀；
 * 5. 支持新增和删除自定义名手（内置名手不显示删除按钮）。
 */

const notify = vi.hoisted(() => vi.fn())
const notifyError = vi.hoisted(() => vi.fn())

vi.mock('@/store/notifications', () => ({
  notify: (...args: unknown[]) => notify(...args),
  notifyError: (...args: unknown[]) => notifyError(...args)
}))

const api = vi.hoisted(() => vi.fn())

const POOL = [
  { key: 'read_files', label: '读文件' },
  { key: 'write_files', label: '写文件' },
  { key: 'run_commands', label: '跑命令' },
  { key: 'browse', label: '上网' },
  { key: 'read_pages', label: '抄网页' },
  { key: 'see_images', label: '看图' },
  { key: 'operate_desktop', label: '操作窗口' }
]

const FILE_ROLE = {
  capabilities: ['读文件', '写文件'],
  custom: false,
  disabled_capabilities: [],
  duty: '你是名手（文件与资料）',
  effective_capabilities: ['读文件', '写文件'],
  effective_toolsets: ['file'],
  key: 'file',
  label: '文件',
  mark: '文',
  missing_capabilities: [],
  model: null,
  toolsets: ['file']
}

const SOFTWARE_ROLE = {
  capabilities: ['跑命令', '读文件', '写文件'],
  custom: false,
  disabled_capabilities: [],
  duty: '你是名手（软件与脚本）',
  effective_capabilities: ['跑命令', '读文件', '写文件'],
  effective_toolsets: ['terminal', 'file'],
  key: 'software',
  label: '软件',
  mark: '软',
  missing_capabilities: [],
  model: 'workbuddy/deepseek-v4.1-flash',
  toolsets: ['terminal', 'file']
}

const CUSTOM_ROLE = {
  capabilities: ['读文件', '写文件'],
  custom: true,
  disabled_capabilities: [],
  duty: '你是名手（翻译与润色）',
  effective_capabilities: ['读文件', '写文件'],
  effective_toolsets: ['file'],
  key: 'translator',
  label: '翻译',
  mark: '译',
  missing_capabilities: [],
  model: null,
  toolsets: ['file']
}

const ROLES_BODY = { data: { capabilities: POOL, roles: [FILE_ROLE, SOFTWARE_ROLE] }, ok: true }
const OPTIONS_BODY = { providers: [{ models: ['deepseek-v4.1-flash'], name: 'WorkBuddy', slug: 'workbuddy' }] }

// 一份混了两种清单形态的 options：hub 软件出厂就带前缀（`workbuddy/auto`），
// 普通 provider 给的是裸 id（`claude-opus-4.8`）。选择器两种都得认。
const GROUPED_OPTIONS_BODY = {
  providers: [
    { models: ['auto', 'workbuddy/deepseek-v4.1-flash'], name: 'WorkBuddy', slug: 'workbuddy' },
    { models: ['claude-opus-4.8'], name: 'Anthropic', slug: 'anthropic' }
  ]
}

beforeEach(() => {
  api.mockReset()
  api.mockImplementation((request: { method?: string; path: string }) => {
    if (request.path.startsWith('/api/model/options')) {
      return Promise.resolve(OPTIONS_BODY)
    }

    if (request.method === 'PUT') {
      return Promise.resolve({ data: { disabled_capabilities: [], model: null, role: 'software' }, ok: true })
    }

    if (request.method === 'POST') {
      return Promise.resolve({ data: CUSTOM_ROLE, ok: true })
    }

    if (request.method === 'DELETE') {
      return Promise.resolve({ data: { deleted: true, role: 'translator' }, ok: true })
    }

    return Promise.resolve(ROLES_BODY)
  })
  Object.defineProperty(window, 'plobiDesktop', {
    configurable: true,
    value: { ...(window.plobiDesktop || {}), api }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  // Shared singleton client — drop the cached roles so each test refetches.
  queryClient.clear()
})

function renderTab() {
  return render(
    <QueryClientProvider client={queryClient}>
      <VirtuososTab />
    </QueryClientProvider>
  )
}

async function openRoleDetail(label: string) {
  const row = await screen.findByText(label)
  fireEvent.click(row)
}

describe('名手那一格', () => {
  it('列表页展示每类名手卡片，点击进入详情页后能力项写人话标签——能力项键不上屏', async () => {
    renderTab()

    await openRoleDetail('Software')
    await screen.findByRole('switch', { name: 'Toggle 跑命令 for 软件' })

    expect(screen.queryByText('run_commands')).toBeNull()
    expect(screen.queryByText('read_files')).toBeNull()
  })

  it('默认没有的能力项不画开关——后端只认黑名单，画了也存不进去', async () => {
    renderTab()

    await openRoleDetail('Software')
    await screen.findByRole('switch', { name: 'Toggle 跑命令 for 软件' })

    expect(screen.queryByRole('switch', { name: /看图/ })).toBeNull()
    expect(screen.queryByText('看图')).toBeNull()
  })

  it('关掉一项能力，写的是它自己的黑名单', async () => {
    renderTab()

    await openRoleDetail('Software')
    const toggle = await screen.findByRole('switch', { name: 'Toggle 跑命令 for 软件' })

    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { disabled_capabilities: ['run_commands'] },
          method: 'PUT',
          path: '/api/virtuosos/roles/software'
        })
      )
    )
  })

  it('后端不认得的能力项，那句原话要报到人眼前', async () => {
    api.mockImplementation((request: { method?: string; path: string }) => {
      if (request.path.startsWith('/api/model/options')) {
        return Promise.resolve(OPTIONS_BODY)
      }

      if (request.method === 'PUT') {
        return Promise.reject(new Error('400: {"ok":false,"error":"不认得的能力项：run_commands"}'))
      }

      return Promise.resolve(ROLES_BODY)
    })

    renderTab()

    await openRoleDetail('Software')
    const toggle = await screen.findByRole('switch', { name: 'Toggle 跑命令 for 软件' })

    fireEvent.click(toggle)

    await waitFor(() => expect(notifyError).toHaveBeenCalled())

    const [error] = notifyError.mock.calls[0] as [Error]

    expect(error.message).toContain('不认得的能力项：run_commands')
  })

  it('模型那一颗读这一格自己的名单：配过的显示模型名，没配的显示跟随首席', async () => {
    renderTab()

    // 存的是 `workbuddy/deepseek-v4.1-flash`，上屏要给人看的名字——不是把机器 id
    // 原样印在胶囊上（那一版直接把 `workbuddy/...` 印出来，看着像路径）。
    expect(await screen.findByText('Deepseek V4.1 Flash')).toBeTruthy()
    expect(screen.queryByText('workbuddy/deepseek-v4.1-flash')).toBeNull()
    expect(screen.getByText('Follow the Principal')).toBeTruthy()
  })

  it('模型清单按 provider 分组：组头写它的人话名字，不把各家模型摊平成一列', async () => {
    api.mockImplementation((request: { method?: string; path: string }) => {
      if (request.path.startsWith('/api/model/options')) {
        return Promise.resolve(GROUPED_OPTIONS_BODY)
      }

      if (request.method === 'PUT') {
        return Promise.resolve({ body: { disabled_capabilities: [], model: null }, ok: true })
      }

      return Promise.resolve(ROLES_BODY)
    })

    renderTab()

    await openRoleDetail('Software')
    fireEvent.pointerDown(
      await screen.findByRole('button', { name: /Model used when dispatching it · Deepseek V4\.1 Flash/ }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: 'mouse'
      }
    )

    expect(await screen.findByText('WorkBuddy')).toBeTruthy()
    expect(screen.getByText('Anthropic')).toBeTruthy()
  })

  it('清单里已带前缀的 id 不再拼一层：写回后端的是单前缀', async () => {
    // 两种清单混在同一份 options 里：hub 软件给 `workbuddy/auto`，普通 provider 给裸 id。
    api.mockImplementation((request: { body?: { model?: string }; method?: string; path: string }) => {
      if (request.path.startsWith('/api/model/options')) {
        return Promise.resolve(GROUPED_OPTIONS_BODY)
      }

      if (request.method === 'PUT') {
        return Promise.resolve({ body: { disabled_capabilities: [], model: request.body?.model }, ok: true })
      }

      return Promise.resolve(ROLES_BODY)
    })

    renderTab()

    await openRoleDetail('Software')
    fireEvent.pointerDown(
      await screen.findByRole('button', { name: /Model used when dispatching it · Deepseek V4\.1 Flash/ }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: 'mouse'
      }
    )

    fireEvent.click(await screen.findByRole('menuitem', { name: 'Auto' }))

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { model: 'workbuddy/auto' },
          method: 'PUT',
          path: '/api/virtuosos/roles/software'
        })
      )
    )

    // 旧的盲拼会写出 `workbuddy/workbuddy/auto`，后端查不到这个 id，切换必失败。
    const written = api.mock.calls
      .filter(([request]) => (request as { method?: string }).method === 'PUT')
      .map(([request]) => (request as { body?: { model?: string } }).body?.model)

    expect(written).toContain('workbuddy/auto')
    expect(written.some(value => (value ?? '').includes('workbuddy/workbuddy/'))).toBe(false)
  })

  it('支持新建自定义名手并提交 POST /api/virtuosos/roles', async () => {
    renderTab()

    const addBtn = await screen.findByRole('button', { name: 'New Virtuoso' })
    fireEvent.click(addBtn)

    const labelInput = await screen.findByPlaceholderText(/Code Reviewer/i)
    const dutyInput = screen.getByPlaceholderText(/Describe this specialist role/i)

    fireEvent.change(labelInput, { target: { value: '翻译' } })
    fireEvent.change(dutyInput, { target: { value: '你是名手（翻译与润色）' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            duty: '你是名手（翻译与润色）',
            label: '翻译'
          }),
          method: 'POST',
          path: '/api/virtuosos/roles'
        })
      )
    )
  })
})
