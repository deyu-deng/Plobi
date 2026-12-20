import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { deleteAgent, dissolveAgent } from '@/app/console/api'
import { refreshConsoleAgents } from '@/app/console/store/agents'
import type { Agent } from '@/app/console/types'
import { Codicon } from '@/components/ui/codicon'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { writeClipboardText } from '@/components/ui/copy-button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useI18n } from '@/i18n'
import { Archive, Copy, ExternalLink, Pencil, Trash2 } from '@/lib/icons'
import {
  $agentGroupAssignments,
  $customAgentGroups,
  $pinnedAgentIds,
  assignAgentGroup,
  isAgentPinned,
  toggleAgentPinned
} from '@/store/agent-groups-store'
import { notify, notifyError } from '@/store/notifications'

import { AgentEditDialog } from './agent-edit-dialog'
import { AgentTagsDialog } from './agent-tags-dialog'

export interface AgentActionsMenuProps {
  agent: Agent
  /** 打开这个 Agent 的对话（左栏行本身点一下也是同一件事）。 */
  onNavigate: (agentId: string) => void
  /** 可选受控开关，供右键菜单直接复用同一份操作菜单。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function AgentActionsMenu({ agent, onNavigate, onOpenChange, open }: AgentActionsMenuProps) {
  const { t } = useI18n()
  const customGroups = useStore($customAgentGroups)
  const assignments = useStore($agentGroupAssignments)
  const pinnedIds = useStore($pinnedAgentIds)
  const pinned = isAgentPinned(agent.id, pinnedIds)
  const currentGroupId = assignments[agent.id] ?? ''

  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const label = agent.name || agent.id

  const copyId = async () => {
    try {
      await writeClipboardText(agent.id)
      notify({ message: t.console.agentMenuCopied })
    } catch (cause) {
      notifyError(cause, t.console.agentMenuCopyFailed)
    }
  }

  const archive = async () => {
    try {
      await dissolveAgent(agent.id)
      await refreshConsoleAgents()
      notify({ message: t.console.agentMenuArchived })
    } catch (cause) {
      notifyError(cause, t.console.agentMenuArchiveFailed)
      throw cause
    }
  }

  const remove = async () => {
    try {
      await deleteAgent(agent.id)
      await refreshConsoleAgents()
      notify({ message: t.console.agentMenuDeleted })
    } catch (cause) {
      notifyError(cause, t.console.agentMenuDeleteFailed)
      throw cause
    }
  }

  return (
    <>
      <DropdownMenu onOpenChange={onOpenChange} open={open}>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={t.console.agentMenuMoreFor(label)}
            className="flex size-5 shrink-0 items-center justify-center rounded-md text-(--ui-text-tertiary) opacity-0 transition-opacity group-hover:opacity-100 hover:bg-(--ui-control-hover-background) hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100"
            onClick={event => event.stopPropagation()}
            type="button"
          >
            <Codicon name="ellipsis" size="0.75rem" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label={t.console.agentMenuMoreFor(label)} className="w-44" sideOffset={6}>
          <DropdownMenuItem
            onSelect={() => {
              toggleAgentPinned(agent.id)
            }}
          >
            <Codicon className="size-3.5" name={pinned ? 'pinned-dirty' : 'pin'} size="0.875rem" />
            <span>{pinned ? '取消置顶' : '置顶'}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setTagsOpen(true)
            }}
          >
            <Codicon className="size-3.5" name="tag" size="0.875rem" />
            <span>编辑标签</span>
          </DropdownMenuItem>
          {customGroups.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Codicon className="size-3.5" name="folder" size="0.875rem" />
                <span>移动到分组</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-40">
                <DropdownMenuItem
                  onSelect={() => {
                    assignAgentGroup(agent.id, null)
                  }}
                >
                  <Codicon className="size-3.5" name={!currentGroupId ? 'check' : 'circle-small'} size="0.875rem" />
                  <span>未分组</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {customGroups.map(group => (
                  <DropdownMenuItem
                    key={group.id}
                    onSelect={() => {
                      assignAgentGroup(agent.id, group.id)
                    }}
                  >
                    <Codicon className="size-3.5" name={group.icon} size="0.875rem" />
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    {currentGroupId === group.id ? <Codicon name="check" size="0.75rem" /> : null}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              void copyId()
            }}
          >
            <Copy className="size-3.5" />
            <span>{t.console.agentMenuCopyId}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              onNavigate(agent.id)
            }}
          >
            <ExternalLink className="size-3.5" />
            <span>{t.console.agentMenuOpen}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setEditOpen(true)
            }}
          >
            <Pencil className="size-3.5" />
            <span>{t.console.agentMenuEdit}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setArchiveConfirmOpen(true)
            }}
          >
            <Archive className="size-3.5" />
            <span>{t.console.agentMenuArchive}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setDeleteConfirmOpen(true)
            }}
            variant="destructive"
          >
            <Trash2 className="size-3.5" />
            <span>{t.console.agentMenuDelete}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AgentEditDialog agent={agent} onOpenChange={setEditOpen} open={editOpen} />
      <AgentTagsDialog agent={agent} onOpenChange={setTagsOpen} open={tagsOpen} />

      <ConfirmDialog
        cancelLabel={t.console.agentMenuArchiveCancel}
        confirmLabel={t.console.agentMenuArchiveConfirmAction}
        description={t.console.agentMenuArchiveConfirmBody.replace('{name}', label)}
        onClose={() => setArchiveConfirmOpen(false)}
        onConfirm={archive}
        open={archiveConfirmOpen}
        title={t.console.agentMenuArchiveConfirmTitle}
      />

      <ConfirmDialog
        cancelLabel={t.console.agentMenuArchiveCancel}
        confirmLabel={t.console.agentMenuDeleteConfirmAction}
        description={t.console.agentMenuDeleteConfirmBody.replace('{name}', label)}
        destructive
        onClose={() => setDeleteConfirmOpen(false)}
        onConfirm={remove}
        open={deleteConfirmOpen}
        title={t.console.agentMenuDeleteConfirmTitle}
      />
    </>
  )
}
