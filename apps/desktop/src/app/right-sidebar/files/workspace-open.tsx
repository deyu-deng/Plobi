import SiCursor from '@icons-pack/react-simple-icons/icons/SiCursor'
import { useEffect, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tip } from '@/components/ui/tooltip'
import type { PlobiWorkspaceApplication } from '@/global'
import { type Translations, useI18n } from '@/i18n'
import {
  isDesktopFsRemoteMode,
  listDesktopWorkspaceApplications,
  openDesktopWorkspaceWith
} from '@/lib/desktop-fs'
import { persistString, storedString } from '@/lib/storage'
import { notifyError } from '@/store/notifications'

const PREFERENCE_KEY = 'plobi.desktop.workspaceOpenApp'

function VsCodeIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden className={className} fill="none" viewBox="0 0 24 24">
      <path d="M17.583 2.345a1.2 1.2 0 0 1 1.07-.03l3.15 1.515A1.2 1.2 0 0 1 22.5 4.91v14.18a1.2 1.2 0 0 1-.697 1.08l-3.15 1.515a1.2 1.2 0 0 1-1.364-.245L1.89 7.82a.8.8 0 0 1 .04-1.22l1.22-.99a.8.8 0 0 1 1.05.03L17.583 2.345Z" fill="#0065A9" opacity="0.2" />
      <path d="M21.8 3.83 18.65 2.32a1.2 1.2 0 0 0-1.36.25L1.9 16.18a.8.8 0 0 0 .04 1.22l1.22.99a.8.8 0 0 0 1.05-.03L21.95 5.1a.9.9 0 0 0-.15-1.27Z" fill="#007ACC" />
      <path d="M21.8 20.17 18.65 21.68a1.2 1.2 0 0 1-1.36-.25L1.9 7.82a.8.8 0 0 1 .04-1.22l1.22-.99a.8.8 0 0 1 1.05.03L21.95 18.9a.9.9 0 0 1-.15 1.27Z" fill="#1F9CF0" />
      <path d="M18.65 21.68a1.2 1.2 0 0 1-1.36-.25L17.5 2.35a1.2 1.2 0 0 1 1.15-.03l3.15 1.51a1.2 1.2 0 0 1 .7 1.08v14.18a1.2 1.2 0 0 1-.7 1.08l-3.15 1.51Z" fill="#007ACC" />
    </svg>
  )
}

function FinderIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden className={className} viewBox="0 0 24 24">
      <rect fill="#2FA4FF" height="20" rx="5" width="20" x="2" y="2" />
      <path d="M12.6 2H17a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5h-4.9c-.8-3.4-1.1-6.9-.6-10.3.3-2.5.7-6.1 1.1-9.7Z" fill="#DDF3FF" />
      <path d="M8 8.5v2.2M16 8.5v2.2" stroke="#1B4965" strokeLinecap="round" strokeWidth="1.6" />
      <path d="M7.8 15.2c2.3 1.7 6.1 1.7 8.4 0" fill="none" stroke="#1B4965" strokeLinecap="round" strokeWidth="1.5" />
    </svg>
  )
}

function ExplorerIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden className={className} viewBox="0 0 24 24">
      <path d="M2.5 7.5A2.5 2.5 0 0 1 5 5h4.2l2 2H19a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5v-10Z" fill="#F2B830" />
      <path d="M2.5 9.5h19v8A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5v-8Z" fill="#FFD15C" />
      <rect fill="#3B82F6" height="4" rx="1" width="8" x="8" y="13" />
    </svg>
  )
}

function TerminalAppIcon({ className, isWindows }: { className?: string; isWindows?: boolean }) {
  return (
    <svg aria-hidden className={className} viewBox="0 0 24 24">
      <rect fill={isWindows ? '#2563EB' : '#1E1E22'} height="19" rx="4" width="20" x="2" y="2.5" />
      <path d="M7 9l3.2 3L7 15" fill="none" stroke={isWindows ? '#FFFFFF' : '#4ADE80'} strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" />
      <path d="M12.2 15.2H17" fill="none" stroke="#E5E7EB" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  )
}

function WorkspaceAppIcon({
  application,
  className = 'size-3.5 shrink-0'
}: {
  application: PlobiWorkspaceApplication | undefined
  className?: string
}) {
  if (!application) {
    return <Codicon name="folder" size="0.8125rem" />
  }

  const id = application.id.toLowerCase()
  const name = application.name.toLowerCase()

  if (id === 'vscode' || name.includes('vs code')) {
    return <VsCodeIcon className={className} />
  }

  if (id === 'cursor' || name.includes('cursor')) {
    return <SiCursor aria-hidden className={className} color="#111827" title="" />
  }

  if (id === 'file-manager') {
    if (name.includes('explorer')) {
      return <ExplorerIcon className={className} />
    }

    return <FinderIcon className={className} />
  }

  if (id === 'terminal') {
    return <TerminalAppIcon className={className} isWindows={name.includes('windows')} />
  }

  return <Codicon name="code" size="0.8125rem" />
}

function applicationLabel(application: PlobiWorkspaceApplication | undefined, labels: Translations['rightSidebar']) {
  if (!application) {
    return labels.openInFileManager
  }

  if (application.id === 'file-manager') {
    return labels.openInFileManager
  }

  if (application.id === 'terminal') {
    return labels.openInTerminal
  }

  return application.name
}

export function WorkspaceOpenWith({ cwd }: { cwd: string }) {
  const { t } = useI18n()
  const r = t.rightSidebar
  const remote = isDesktopFsRemoteMode()
  const [applications, setApplications] = useState<PlobiWorkspaceApplication[]>([])
  const [selectedId, setSelectedId] = useState(() => storedString(PREFERENCE_KEY) ?? 'file-manager')
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    if (!cwd || remote) {
      return
    }

    let cancelled = false

    void listDesktopWorkspaceApplications().then(next => {
      if (cancelled || next.length === 0) {
        return
      }

      setApplications(next)
      setSelectedId(current => (next.some(item => item.id === current) ? current : next[0].id))
    })

    return () => {
      cancelled = true
    }
  }, [cwd, remote])

  if (!cwd || remote) {
    return null
  }

  const selected = applications.find(item => item.id === selectedId) ?? applications[0]
  const label = applicationLabel(selected, r)

  const open = async (application: PlobiWorkspaceApplication | undefined) => {
    if (!application || opening) {
      return
    }

    setOpening(true)

    try {
      const result = await openDesktopWorkspaceWith(cwd, application.id)

      if (!result.ok) {
        notifyError(new Error(result.error ?? r.openWorkspaceFailed), r.openWorkspaceFailed)
      } else {
        setSelectedId(application.id)
        persistString(PREFERENCE_KEY, application.id)
      }
    } catch (error) {
      notifyError(error, r.openWorkspaceFailed)
    } finally {
      setOpening(false)
    }
  }

  return (
    <div className="relative flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-(--ui-stroke-tertiary)">
      <Tip label={r.openWith(label)} side="bottom">
        <button
          aria-label={r.openWith(label)}
          className="grid h-6 w-7 place-items-center text-(--ui-text-secondary) transition-colors hover:bg-(--ui-row-hover-background) hover:text-foreground disabled:opacity-50"
          disabled={opening || !selected}
          onClick={() => void open(selected)}
          type="button"
        >
          {opening ? (
            <Codicon name="loading" size="0.8125rem" spinning />
          ) : (
            <WorkspaceAppIcon application={selected} className="size-3.5 shrink-0" />
          )}
        </button>
      </Tip>
      <span aria-hidden className="h-3.5 w-px bg-(--ui-stroke-tertiary)" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={r.chooseOpenWith}
            className="grid h-6 w-5 place-items-center text-(--ui-text-tertiary) transition-colors hover:bg-(--ui-row-hover-background) hover:text-foreground"
            type="button"
          >
            <Codicon name="chevron-down" size="0.7rem" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {applications.length === 0 ? (
            <DropdownMenuItem disabled>{r.workspaceAppsLoading}</DropdownMenuItem>
          ) : (
            applications.map(application => (
              <DropdownMenuItem key={application.id} onSelect={() => void open(application)}>
                <WorkspaceAppIcon application={application} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {applicationLabel(application, r)}
                </span>
                {application.id === selected?.id ? (
                  <Codicon className="ml-auto" name="check" size="0.75rem" />
                ) : null}
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
