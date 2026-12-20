// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectionDriftBoard } from './projection-drift-board'

const getProjectionStatus = vi.fn()
const syncProjections = vi.fn()

vi.mock('@/plobi', () => ({
  getProjectionStatus: () => getProjectionStatus(),
  syncProjections: (options?: unknown) => syncProjections(options)
}))

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <ProjectionDriftBoard />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  getProjectionStatus.mockReset()
  syncProjections.mockReset()
  getProjectionStatus.mockResolvedValue({
    canonical_root: '/tmp/plobi',
    mcp_server_count: 1,
    ok: true,
    plugins: [
      {
        enabled: true,
        items: [
          {
            detail: 'symlink',
            kind: 'skills',
            status: 'in_sync',
            strategy: 'symlink',
            target_path: '~/.codex/skills'
          },
          {
            detail: 'target_not_created',
            format: 'toml',
            kind: 'mcp',
            status: 'missing',
            target_path: '~/.codex/config.toml'
          },
          {
            detail: 'target_modified_externally',
            kind: 'instructions',
            status: 'conflict',
            target_path: '~/.codex/AGENTS.md'
          }
        ],
        label: 'Codex',
        plugin: 'codex'
      }
    ],
    summary: { conflict: 1, in_sync: 1, missing: 1 }
  })
  syncProjections.mockResolvedValue({ conflicts: 0, ok: true, results: [], synced: 1 })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ProjectionDriftBoard', () => {
  it('展示汇总计数与三态，并支持安全同步和显式覆盖冲突', async () => {
    renderBoard()

    expect(await screen.findByText(/1 in sync|已同步 1/)).toBeTruthy()
    expect(screen.getByText(/1 missing|缺失 1/)).toBeTruthy()
    expect(screen.getByText(/1 conflict|冲突 1/)).toBeTruthy()

    // 缺失项点同步不带 force
    fireEvent.click(screen.getByRole('button', { name: /^(Sync|同步)$/ }))
    await waitFor(() =>
      expect(syncProjections).toHaveBeenCalledWith({ plugin: 'codex', targets: ['mcp'] })
    )

    // 冲突项点覆盖同步显式带 force: true
    fireEvent.click(screen.getByRole('button', { name: /^(Force sync|覆盖同步)$/ }))
    await waitFor(() =>
      expect(syncProjections).toHaveBeenCalledWith({
        force: true,
        plugin: 'codex',
        targets: ['instructions']
      })
    )
  })
})
