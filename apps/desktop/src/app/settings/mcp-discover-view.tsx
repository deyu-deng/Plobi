import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useMemo, useState } from 'react'

import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { McpCatalog } from '@/app/skills/mcp-tab'
import { Button } from '@/components/ui/button'
import { SearchField } from '@/components/ui/search-field'
import { useI18n } from '@/i18n'
import { ExternalLink, RefreshCw, Server } from '@/lib/icons'
import { queryClient } from '@/lib/query-client'
import { getMcpCatalog } from '@/plobi'

import { ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import { ProjectionDriftBoard } from './projection-drift-board'

const MCP_SOURCES = [
  {
    descriptionZh: 'Anthropic 官方维护的参考 MCP Server 集合（Filesystem、GitHub、PostgreSQL 等）。',
    descriptionEn: 'Official reference MCP servers maintained by the Model Context Protocol team.',
    id: 'official-github',
    label: 'modelcontextprotocol/servers',
    url: 'https://github.com/modelcontextprotocol/servers'
  },
  {
    descriptionZh: '社区 MCP 服务器目录与在线发现注册表。',
    descriptionEn: 'Community MCP server directory and registry.',
    id: 'smithery',
    label: 'Smithery Registry',
    url: 'https://smithery.ai'
  },
  {
    descriptionZh: '开源 MCP 服务器索引与工具筛选平台。',
    descriptionEn: 'Open-source MCP server index and discovery hub.',
    id: 'glama',
    label: 'Glama MCP Directory',
    url: 'https://glama.ai/mcp/servers'
  }
] as const

export function McpDiscoverView({
  onOpenManage,
  topbarLeft
}: {
  onOpenManage: () => void
  topbarLeft?: ReactNode
}) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [query, setQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])

  const catalogQuery = useQuery({
    queryFn: getMcpCatalog,
    queryKey: ['mcp-catalog-discover'],
    staleTime: 5 * 60_000
  })

  const entries = useMemo(() => catalogQuery.data?.entries ?? [], [catalogQuery.data])

  const entryTags = (entry: (typeof entries)[number]): string[] => {
    const out: string[] = []

    if (entry.transport) {
      out.push(entry.transport.toLowerCase())
    }

    if (entry.auth_type) {
      out.push(entry.auth_type.toLowerCase())
    }

    if (entry.needs_install) {
      out.push('installable')
    }

    if (entry.installed) {
      out.push('installed')
    }

    return out
  }

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>()

    for (const entry of entries) {
      for (const tag of entryTags(entry)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }

    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [entries])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()

    return entries.filter(entry => {
      if (selectedTags.length > 0) {
        const tags = new Set(entryTags(entry))

        if (!selectedTags.every(tag => tags.has(tag))) {
          return false
        }
      }

      if (!q) {
        return true
      }

      return (
        entry.name.toLowerCase().includes(q) ||
        (entry.description ?? '').toLowerCase().includes(q) ||
        (entry.transport ?? '').toLowerCase().includes(q)
      )
    })
  }, [entries, query, selectedTags])

  const toggleTag = (tag: string) => {
    setSelectedTags(prev => (prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]))
  }

  const handleRefresh = () => {
    void catalogQuery.refetch()
    void queryClient.invalidateQueries({ queryKey: ['mcp-catalog'] })
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={topbarLeft}
        right={
          <>
            <button
              aria-label={t.common.refresh}
              className="inline-flex size-7 items-center justify-center rounded-lg text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-(--ui-text-primary)"
              onClick={handleRefresh}
              title={t.common.refresh}
              type="button"
            >
              <RefreshCw
                aria-hidden
                className={catalogQuery.isFetching ? 'animate-spin' : undefined}
                size={14}
                stroke={1.75}
              />
            </button>
            <SearchField
              aria-label={isZh ? '搜索 MCP 服务' : 'Search MCP servers'}
              containerClassName="w-44 sm:w-52"
              onChange={setQuery}
              placeholder={isZh ? '搜索 MCP 服务或工具' : 'Search MCP servers'}
              value={query}
            />
            <Button onClick={onOpenManage} size="sm" type="button" variant="outline">
              <Server aria-hidden size={13.5} stroke={1.75} />
              {isZh ? '管理 mcp.json' : 'Manage mcp.json'}
            </Button>
          </>
        }
      />

      <SettingsContent>
        <SettingsPageHeader
          description={
            isZh
              ? '从精选目录一键安装 MCP 服务，或前往外部注册表浏览更多工具。已安装服务的启停与工具白名单可在左侧「MCP」管理。'
              : 'Install curated MCP servers with one click or browse external registries. Manage active servers in MCP.'
          }
          title={isZh ? '发现 MCP' : 'Discover MCP'}
        />

        {availableTags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pb-2 pt-1">
            {availableTags.map(([tag, count]) => {
              const active = selectedTags.includes(tag)

              return (
                <button
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'border-(--ui-stroke-primary) bg-(--ui-bg-secondary) text-foreground'
                      : 'border-(--dl-card-line) bg-(--dl-card-bg) text-(--ui-text-secondary) hover:bg-(--chrome-action-hover)'
                  }`}
                  key={tag}
                  onClick={() => toggleTag(tag)}
                  type="button"
                >
                  <span>#{tag}</span>
                  <span className="text-[10.5px] tabular-nums opacity-65">{count}</span>
                </button>
              )
            })}
            {selectedTags.length > 0 ? (
              <button
                className="px-1.5 py-0.5 text-[11.5px] text-(--ui-text-tertiary) transition-colors hover:text-foreground"
                onClick={() => setSelectedTags([])}
                type="button"
              >
                {isZh ? '清空' : 'Clear'}
              </button>
            ) : null}
          </div>
        ) : null}

        <SettingsGroup title={isZh ? `可安装目录 · ${filtered.length}` : `Installable Catalog · ${filtered.length}`}>
          <McpCatalog
            entries={filtered}
            loading={catalogQuery.isLoading}
            onInstalled={() => {
              void catalogQuery.refetch()
              void queryClient.invalidateQueries({ queryKey: ['mcp-catalog'] })
            }}
          />
        </SettingsGroup>

        <ProjectionDriftBoard />

        <SettingsGroup title={isZh ? '外部 MCP 来源与注册表' : 'External MCP Registries'}>
          {MCP_SOURCES.map(source => (
            <ListRow
              action={
                <a
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground"
                  href={source.url}
                  rel="noreferrer"
                  target="_blank"
                >
                  <span>{isZh ? '打开' : 'Open'}</span>
                  <ExternalLink aria-hidden size={12.5} stroke={1.75} />
                </a>
              }
              description={isZh ? source.descriptionZh : source.descriptionEn}
              key={source.id}
              title={source.label}
            />
          ))}
        </SettingsGroup>
      </SettingsContent>
    </div>
  )
}
