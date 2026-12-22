import { type ReactNode, useCallback, useMemo, useState } from 'react'

import { RightSidebarPane } from '@/app/right-sidebar'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { PlobiFileApplication } from '@/global'
import { listDesktopFileApplications, openDesktopFileWith, revealDesktopPath } from '@/lib/desktop-fs'
import { ChevronDown, ChevronRight, ExternalLink, FolderOpen } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { PreviewTarget } from '@/store/preview'

import { CoEditPopover } from './coedit-popover'

export interface FileWorkbenchShellProps {
  children: ReactNode
  filePath: string
  onActivateFile: (path: string) => void
  onActivateFolder: (path: string) => void
  onOpenFile: (target: PreviewTarget) => void
  workspaceCwd: string
}

function buildBreadcrumbs(filePath: string, workspaceCwd: string): string[] {
  const normFile = filePath.replace(/\\/gu, '/')
  const normRoot = workspaceCwd.trim().replace(/\\/gu, '/').replace(/\/+$/u, '')

  if (normRoot && normFile.startsWith(`${normRoot}/`)) {
    const rootName = normRoot.split('/').filter(Boolean).pop()
    const rel = normFile.slice(normRoot.length + 1).split('/').filter(Boolean)

    return rootName ? [rootName, ...rel] : rel
  }

  const parts = normFile.split('/').filter(Boolean)

  return parts.length > 4 ? parts.slice(-4) : parts
}

export function FileWorkbenchShell({
  children,
  filePath,
  onActivateFile,
  onActivateFolder,
  onOpenFile,
  workspaceCwd
}: FileWorkbenchShellProps) {
  const [treeOpen, setTreeOpen] = useState(false)
  const [apps, setApps] = useState<PlobiFileApplication[] | null>(null)
  const [loadingApps, setLoadingApps] = useState(false)

  const breadcrumbs = useMemo(() => buildBreadcrumbs(filePath, workspaceCwd), [filePath, workspaceCwd])
  const hasWorkspace = Boolean(workspaceCwd.trim())

  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      if (!open || !filePath || apps !== null || loadingApps) {
        return
      }

      setLoadingApps(true)
      void listDesktopFileApplications(filePath)
        .then(list => setApps(list))
        .catch(() => setApps([]))
        .finally(() => setLoadingApps(false))
    },
    [apps, filePath, loadingApps]
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="file-workbench-shell">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-surface-1/30 px-3">
        <nav
          aria-label="文件路径"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-xs text-muted-foreground"
          title={filePath}
        >
          {breadcrumbs.map((segment, index) => {
            const isLast = index === breadcrumbs.length - 1

            return (
              <span className="flex min-w-0 items-center gap-1" key={`${segment}-${index}`}>
                {index > 0 ? <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" /> : null}
                <span className={cn('truncate', isLast && 'font-medium text-foreground')}>{segment}</span>
              </span>
            )
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1">
          {filePath ? <CoEditPopover filePath={filePath} /> : null}
          {filePath ? (
            <DropdownMenu onOpenChange={handleMenuOpenChange}>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label="选择外部软件打开"
                  className="h-6 gap-1 text-[0.72rem] text-muted-foreground hover:text-foreground"
                  size="xs"
                  title="选择外部软件打开"
                  type="button"
                  variant="outline"
                >
                  <ExternalLink className="size-3" />
                  <ChevronDown className="size-3 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                <DropdownMenuLabel className="text-[0.68rem]">使用外部软件打开</DropdownMenuLabel>
                {loadingApps ? (
                  <DropdownMenuItem disabled>正在读取本地应用…</DropdownMenuItem>
                ) : apps && apps.length > 0 ? (
                  <>
                    {apps.map(app => (
                      <DropdownMenuItem
                        className="gap-2"
                        key={app.id}
                        onSelect={() => {
                          void openDesktopFileWith(filePath, app.path)
                        }}
                      >
                        {app.icon ? (
                          <img alt="" className="size-4 shrink-0 rounded-[3px] object-contain" src={app.icon} />
                        ) : (
                          <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{app.name}</span>
                        {app.isDefault ? (
                          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[0.625rem] text-muted-foreground">
                            默认
                          </span>
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                  </>
                ) : null}
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() => {
                    void openDesktopFileWith(filePath, 'system-default')
                  }}
                >
                  <ExternalLink className="size-3.5 shrink-0" />
                  <span>系统默认打开</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() => {
                    void revealDesktopPath(filePath)
                  }}
                >
                  <FolderOpen className="size-3.5 shrink-0" />
                  <span>在访达中显示</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {hasWorkspace ? (
            <Button
              aria-label="切换文件树侧栏"
              aria-pressed={treeOpen}
              className={cn(
                'size-6 rounded-md p-0 text-muted-foreground hover:text-foreground',
                treeOpen && 'bg-(--ui-control-active-background) text-foreground'
              )}
              onClick={() => setTreeOpen(open => !open)}
              size="icon-xs"
              title={treeOpen ? '收起文件树侧栏' : '展开文件树侧栏'}
              type="button"
              variant="ghost"
            >
              <Codicon name="layout-sidebar-right" size="0.875rem" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
        {treeOpen && hasWorkspace ? (
          <aside
            aria-label="工作区文件树"
            className="flex min-h-0 w-56 shrink-0 flex-col border-l border-border/60 bg-surface-1/40"
          >
            <RightSidebarPane
              cwd={workspaceCwd}
              embedded
              onActivateFile={onActivateFile}
              onActivateFolder={onActivateFolder}
              onOpenFile={onOpenFile}
            />
          </aside>
        ) : null}
      </div>
    </div>
  )
}
