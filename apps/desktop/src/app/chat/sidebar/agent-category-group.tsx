import { useStore } from '@nanostores/react'
import { type ReactNode, useState } from 'react'

import type { Agent, AgentStatus } from '@/app/console/types'
import { secretaryShortName } from '@/app/desktop-controller-utils'
import { Codicon } from '@/components/ui/codicon'
import { cn } from '@/lib/utils'
import { $agentTags, $pinnedAgentIds, isAgentPinned } from '@/store/agent-groups-store'
import { $sidebarAgentCategoryCollapsedIds, toggleSidebarAgentCategoryCollapsed } from '@/store/layout'
import type { SessionInfo } from '@/types/plobi'

import { AgentActionsMenu } from './agent-actions-menu'
import type { AgentCategory } from './agent-groups'
import { isNavigableAgent } from './agent-groups'
import { AgentIcon } from './agent-icon'
import {
  SIDEBAR_ROW_DOT_SIZE,
  SidebarRowBody,
  SidebarRowLabel,
  SidebarRowLead,
  SidebarRowShell
} from './chrome'
import { SidebarSessionRow } from './session-row'

const CATEGORY_STATUS_DOT: Record<AgentStatus, string> = {
  awaiting_approval: 'bg-amber-500',
  error: 'bg-destructive',
  idle: 'bg-muted-foreground/40',
  working: 'bg-emerald-500'
}

export interface AgentRowItemProps {
  activeAgentId: null | string
  activeSessionId: null | string
  agent: Agent
  agentSessions: SessionInfo[]
  hideSessions: boolean
  onArchiveSession: (sessionId: string) => void
  onDeleteSession: (sessionId: string) => void
  onNavigateAgent: (agentId: string) => void
  onResumeSession: (sessionId: string) => void
  onTogglePin: (session: SessionInfo) => void
  openAgentId: null | string
  setOpenAgentId: (id: null | string) => void
  workingSessionIdSet: Set<string>
}

export function AgentRowItem({
  activeAgentId,
  activeSessionId,
  agent,
  agentSessions,
  hideSessions,
  onArchiveSession,
  onDeleteSession,
  onNavigateAgent,
  onResumeSession,
  onTogglePin,
  openAgentId,
  setOpenAgentId,
  workingSessionIdSet
}: AgentRowItemProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const pinnedIds = useStore($pinnedAgentIds)
  const tagsMap = useStore($agentTags)
  const pinned = isAgentPinned(agent.id, pinnedIds)
  const tags = tagsMap[agent.id] ?? []

  const sessionsOpen = !hideSessions && openAgentId === agent.id
  const navigable = isNavigableAgent(agent)
  const shortName = secretaryShortName(agent.id, agent.name)
  const isActive = activeAgentId === agent.id

  const agentWorking =
    agent.working === true || agentSessions.some(session => workingSessionIdSet.has(session.id))

  const titleParts = [
    navigable ? agent.id : (agent.notNavigableReason || agent.id),
    tags.length > 0 ? tags.map(tag => `#${tag}`).join(' ') : ''
  ].filter(Boolean)

  return (
    <div>
      <SidebarRowShell
        actions={
          <>
            {pinned ? (
              <span
                aria-label="已置顶"
                className="flex size-4 shrink-0 items-center justify-center text-(--ui-text-quaternary) group-hover:hidden"
              >
                <Codicon name="pin" size="0.6875rem" />
              </span>
            ) : null}
            {agentSessions.length > 0 && (
              <button
                aria-expanded={sessionsOpen}
                aria-label={sessionsOpen ? undefined : `${shortName}: ${agentSessions.length}`}
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-md text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground',
                  isActive && 'text-foreground'
                )}
                onClick={() => setOpenAgentId(sessionsOpen ? null : agent.id)}
                type="button"
              >
                <Codicon name={sessionsOpen ? 'chevron-down' : 'chevron-right'} size="0.75rem" />
              </button>
            )}
            <AgentActionsMenu
              agent={agent}
              onNavigate={onNavigateAgent}
              onOpenChange={setMenuOpen}
              open={menuOpen}
            />
          </>
        }
        className={cn(
          'group row-hover relative',
          isActive && 'bg-(--ui-row-active-background)',
          !navigable && 'cursor-default opacity-70'
        )}
        onContextMenu={event => {
          event.preventDefault()
          setMenuOpen(true)
        }}
      >
        {agentWorking && <span aria-hidden="true" className="arc-border" />}
        <SidebarRowBody
          className="z-0"
          disabled={!navigable}
          onClick={() => navigable && onNavigateAgent(agent.id)}
          title={titleParts.join(' · ')}
        >
          <SidebarRowLead>
            {agent.icon ? (
              <span
                aria-hidden="true"
                className="flex size-4 shrink-0 items-center justify-center"
                style={agent.color ? { color: agent.color } : undefined}
              >
                <AgentIcon icon={agent.icon} size={14} />
              </span>
            ) : (
              <span
                aria-hidden="true"
                className={cn(SIDEBAR_ROW_DOT_SIZE, 'rounded-full', CATEGORY_STATUS_DOT[agent.status])}
                style={agent.color ? { backgroundColor: agent.color } : undefined}
              />
            )}
          </SidebarRowLead>
          <SidebarRowLabel>{shortName}</SidebarRowLabel>
        </SidebarRowBody>
      </SidebarRowShell>

      {sessionsOpen && (
        <div className="ml-5 flex flex-col gap-px border-l border-(--sidebar-edge-border) py-0.5 pl-1.5">
          {agentSessions.map(session => (
            <SidebarSessionRow
              isPinned={false}
              isSelected={session.id === activeSessionId}
              isWorking={workingSessionIdSet.has(session.id)}
              key={session.id}
              onArchive={() => onArchiveSession(session.id)}
              onDelete={() => onDeleteSession(session.id)}
              onPin={() => onTogglePin(session)}
              onResume={() => onResumeSession(session.id)}
              session={session}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export interface AgentCategoryGroupProps {
  activeAgentId: null | string
  activeSessionId: null | string
  agents: Agent[]
  category: AgentCategory
  hideSessions?: boolean
  icon?: ReactNode
  label: string
  onArchiveSession: (sessionId: string) => void
  onDeleteSession: (sessionId: string) => void
  onNavigateAgent: (agentId: string) => void
  onResumeSession: (sessionId: string) => void
  onTogglePin: (session: SessionInfo) => void
  sessionsByProfile: Map<string, SessionInfo[]>
  workingSessionIdSet: Set<string>
}

export function AgentCategoryGroup({
  activeAgentId,
  activeSessionId,
  agents,
  category,
  hideSessions = false,
  icon,
  label,
  onArchiveSession,
  onDeleteSession,
  onNavigateAgent,
  onResumeSession,
  onTogglePin,
  sessionsByProfile,
  workingSessionIdSet
}: AgentCategoryGroupProps) {
  const [openAgentId, setOpenAgentId] = useState<null | string>(null)
  const collapsedIds = useStore($sidebarAgentCategoryCollapsedIds)
  const open = !collapsedIds.includes(category)

  return (
    <div className="pb-0.5" data-testid={`agent-category-${category}`}>
      <button
        aria-expanded={open}
        className="group/category flex h-7 w-full shrink-0 items-center gap-2 rounded-md border border-transparent px-2 text-left text-[0.8125rem] font-medium text-(--ui-text-secondary) transition-colors duration-100 ease-out [-webkit-app-region:no-drag] hover:bg-(--ui-control-hover-background) hover:text-foreground hover:transition-none"
        onClick={() => toggleSidebarAgentCategoryCollapsed(category)}
        type="button"
      >
        {icon ? <span className="grid size-4 shrink-0 place-items-center">{icon}</span> : null}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-[0.68rem] font-medium text-(--ui-text-quaternary)">{agents.length}</span>
        <Codicon
          className="shrink-0 text-(--ui-text-tertiary) opacity-60"
          name={open ? 'chevron-down' : 'chevron-right'}
          size="0.75rem"
        />
      </button>

      {open && (
        <div className="flex flex-col gap-px pt-0.5">
          {agents.map(agent => {
            const agentSessions = hideSessions
              ? []
              : (sessionsByProfile.get((agent.id ?? '').trim()) ?? [])

            return (
              <AgentRowItem
                activeAgentId={activeAgentId}
                activeSessionId={activeSessionId}
                agent={agent}
                agentSessions={agentSessions}
                hideSessions={hideSessions}
                key={agent.id}
                onArchiveSession={onArchiveSession}
                onDeleteSession={onDeleteSession}
                onNavigateAgent={onNavigateAgent}
                onResumeSession={onResumeSession}
                onTogglePin={onTogglePin}
                openAgentId={openAgentId}
                setOpenAgentId={setOpenAgentId}
                workingSessionIdSet={workingSessionIdSet}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
