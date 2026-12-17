// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'
import type { PluginHubRow } from '@/plobi'

import { PluginDetailView } from './plugin-detail-view'

afterEach(() => {
  cleanup()
})

function renderDetail(row: PluginHubRow) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider
        configClient={{
          getConfig: async () => ({ display: { language: 'zh' } }),
          saveConfig: async () => ({ ok: true })
        }}
        initialLocale="zh"
      >
        <PluginDetailView
          busy={false}
          capabilities={undefined}
          glyph={undefined}
          onBack={vi.fn()}
          onClearGlobalError={vi.fn()}
          onClearRowError={vi.fn()}
          onFail={vi.fn()}
          onRefresh={vi.fn()}
          onRowError={vi.fn()}
          onToggle={vi.fn()}
          onToggleCapability={vi.fn()}
          own={undefined}
          row={row}
          rowError={undefined}
        />
      </I18nProvider>
    </QueryClientProvider>
  )
}

describe('PluginDetailView manifest object normalization', () => {
  it('renders object-shaped skills, toolsets, provides_tools, and mcp_servers without crashing', () => {
    const knowledgeRow: PluginHubRow = {
      name: 'plobi-knowledge',
      display_name: '笔记',
      version: '1.0.0',
      description: '笔记与知识库',
      source: 'bundled',
      runtime_status: 'enabled',
      skills: [
        {
          name: 'note-writing',
          path: 'skills/note-writing/SKILL.md',
          description: '结构化笔记写作'
        }
      ],
      toolsets: [
        {
          key: 'note',
          label: '笔记工具集',
          description: '读写与检索笔记'
        }
      ],
      provides_tools: [
        { name: 'note_search', description: '搜索本地笔记' },
        'note_read'
      ],
      mcp_servers: [
        { name: 'knowledge-mcp', description: '知识库 MCP' }
      ]
    }

    renderDetail(knowledgeRow)

    expect(screen.getByText('note-writing')).toBeTruthy()
    expect(screen.getByText('结构化笔记写作')).toBeTruthy()
    expect(screen.getByText('笔记工具集')).toBeTruthy()
    expect(screen.getByText('读写与检索笔记')).toBeTruthy()
    expect(screen.getByText('note_search')).toBeTruthy()
    expect(screen.getByText('note_read')).toBeTruthy()
    expect(screen.getByText('knowledge-mcp')).toBeTruthy()
  })
})
