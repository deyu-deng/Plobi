import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useMemo, useState } from 'react'

import { OverlayTopBar } from '@/app/overlays/overlay-split-layout'
import { Button } from '@/components/ui/button'
import { SearchField } from '@/components/ui/search-field'
import { useI18n } from '@/i18n'
import { RefreshCw, Wrench } from '@/lib/icons'
import { queryClient } from '@/lib/query-client'
import { getToolsetsCatalog, installToolsetFromCatalog, type ToolsetCatalogEntry } from '@/plobi'

import { ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'

export function ToolsetsDiscoverView({
  onOpenManage,
  topbarLeft
}: {
  onOpenManage: () => void
  topbarLeft?: ReactNode
}) {
  const { locale, t } = useI18n()
  const isZh = locale.startsWith('zh')
  const [query, setQuery] = useState('')
  const [installingKey, setInstallingKey] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const catalogQuery = useQuery({
    queryFn: getToolsetsCatalog,
    queryKey: ['toolsets-catalog-discover'],
    staleTime: 60_000
  })

  const entries = useMemo(() => catalogQuery.data?.toolsets ?? [], [catalogQuery.data])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()

    if (!q) {
      return entries
    }

    return entries.filter(
      entry =>
        entry.name.toLowerCase().includes(q) ||
        entry.plugin.toLowerCase().includes(q) ||
        (entry.description ?? '').toLowerCase().includes(q) ||
        entry.tools.some(tool => tool.toLowerCase().includes(q))
    )
  }, [entries, query])

  const handleInstall = async (entry: ToolsetCatalogEntry) => {
    setErrorMsg(null)
    setInstallingKey(entry.name)

    try {
      const res = await installToolsetFromCatalog({ name: entry.name, plugin: entry.plugin })

      if (!res?.ok) {
        setErrorMsg(res?.error || (isZh ? `安装工具集 ${entry.name} 失败` : `Failed to install ${entry.name}`))
      } else {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['toolsets-catalog-discover'] }),
          queryClient.invalidateQueries({ queryKey: ['toolsets-list'] }),
          queryClient.invalidateQueries({ queryKey: ['plobi-plugins-hub'] })
        ])
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setInstallingKey(null)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <OverlayTopBar
        left={topbarLeft}
        right={
          <div className="flex items-center gap-2">
            <button
              aria-label={isZh ? '刷新工具集目录' : 'Refresh toolset catalog'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              onClick={() => void queryClient.invalidateQueries({ queryKey: ['toolsets-catalog-discover'] })}
              title={isZh ? '刷新' : 'Refresh'}
              type="button"
            >
              <RefreshCw className={catalogQuery.isFetching ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            </button>
            <SearchField
              aria-label={isZh ? '搜索工具集' : 'Search toolsets'}
              containerClassName="w-44 sm:w-52"
              onChange={setQuery}
              placeholder={isZh ? '搜索名称、工具或所属插件' : 'Search toolset, tool, or plugin'}
              value={query}
            />
            <Button onClick={onOpenManage} size="sm" variant="outline">
              {isZh ? '已安装工具集' : 'Installed'}
            </Button>
          </div>
        }
      />
      <SettingsContent>
        <SettingsPageHeader
          description={
            isZh
              ? '来自官方与市场插件的可安装工具集；安装后会自动安装对应插件并启用工具。'
              : 'Installable toolsets declared by official and marketplace plugins. Installing enables the backing plugin automatically.'
          }
          title={isZh ? `发现${t.skills.tabToolsets}` : 'Discover Toolsets'}
        />

        {errorMsg ? (
          <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
            {errorMsg}
          </div>
        ) : null}

        <SettingsGroup>
          {catalogQuery.isLoading ? (
            <div className="px-4 py-8 text-center text-[13px] text-muted-foreground">
              {isZh ? '正在加载工具集目录…' : 'Loading toolset catalog…'}
            </div>
          ) : filtered.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <Wrench className="mx-auto mb-2 h-5 w-5 text-muted-foreground/70" />
              <div className="text-[13px] font-medium text-foreground">
                {isZh ? '暂无可安装的工具集' : 'No downloadable toolsets yet'}
              </div>
              <div className="mt-1 text-[12px] text-muted-foreground">
                {isZh
                  ? '推送并发布插件索引后，插件声明的工具集会自动出现在这里。'
                  : 'Toolsets declared by plugins appear here once the plugin index is published.'}
              </div>
            </div>
          ) : (
            filtered.map(entry => (
              <ListRow
                description={
                  [
                    entry.description,
                    entry.plugin ? `${isZh ? '来自插件' : 'Plugin'}: ${entry.plugin}` : '',
                    entry.tools.length > 0 ? `${entry.tools.length} ${isZh ? '个工具' : 'tools'}` : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }
                icon={<Wrench className="h-4 w-4 text-muted-foreground" />}
                key={`${entry.plugin}:${entry.name}`}
                action={
                  entry.installed ? (
                    <span className="text-[12px] text-muted-foreground">{isZh ? '已安装' : 'Installed'}</span>
                  ) : (
                    <Button
                      disabled={installingKey !== null}
                      onClick={() => void handleInstall(entry)}
                      size="sm"
                      variant="default"
                    >
                      {installingKey === entry.name
                        ? isZh
                          ? '安装中…'
                          : 'Installing…'
                        : isZh
                          ? '安装'
                          : 'Install'}
                    </Button>
                  )
                }
                title={entry.name}
              />
            ))
          )}
        </SettingsGroup>
      </SettingsContent>
    </div>
  )
}
