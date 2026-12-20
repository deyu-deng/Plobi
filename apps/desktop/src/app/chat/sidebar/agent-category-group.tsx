import { useStore } from '@nanostores/react'
import { type ReactNode, useState } from 'react'

import type { Agent, AgentStatus } from '@/app/console/types'
import { secretaryShortName } from '@/app/desktop-controller-utils'
import { Codicon } from '@/components/ui/codicon'
import { cn } from '@/lib/utils'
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

export interface AgentCategoryGroupProps {
  activeAgentId: null | string
  activeSessionId: null | string
  agents: Agent[]
  category: AgentCategory
  /**
   * 裁定 38/39 (WP-AGENT-MOUTH): in the secretary shell an Agent row is one
   * mouth — never a session drawer, never a session count. The only call site
   * passes `hidesAgentSessions(level)`, so this is true for conductor *and* principal there;
   * only a Plobi mainline consumer would pass false.
   */
  hideSessions?: boolean
  /** 分类图标（用户 10-31：五类各一枚语义清楚的图标）。 */
  icon?: ReactNode
  label: string
  onArchiveSession: (sessionId: string) => void
  onDeleteSession: (sessionId: string) => void
  onNavigateAgent: (agentId: string) => void
  onResumeSession: (sessionId: string) => void
  /** Receives the raw session so the owner can reuse its pinned-id helper. */
  onTogglePin: (session: SessionInfo) => void
  /** Agent-profile -> that agent's sessions (already filtered upstream). */
  sessionsByProfile: Map<string, SessionInfo[]>
  workingSessionIdSet: Set<string>
}

/**
 * R-012: one collapsible sidebar category (项目/管家/事件/研究). Agents sort by
 * name upstream; each agent row expands inline to reveal its own sessions.
 *
 * The row and the fold header are the **same** chrome every other sidebar row
 * uses (`chrome.tsx`) — this column used to carry its own copy of the row
 * classes and its own header, so an agent row looked and folded differently
 * from a session or project row sitting right above it.
 */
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
  // Which agent's session drawer is expanded (one at a time keeps rows calm).
  const [openAgentId, setOpenAgentId] = useState<null | string>(null)
  const [menuOpenAgentId, setMenuOpenAgentId] = useState<null | string>(null)
  const collapsedIds = useStore($sidebarAgentCategoryCollapsedIds)
  const open = !collapsedIds.includes(category)

  return (
    <div className="pb-0.5" data-testid={`agent-category-${category}`}>
      {/* 分类行长得和上面那些导航行一样（用户 10-31：图标和名字之间那块小方块
          很违和）——同一套行高/内缩/字号，只多一枚计数与折角。 */}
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

            const sessionsOpen = !hideSessions && openAgentId === agent.id
            // 数据条目（没有 profile 的行）不可点：它没有自己的会话，点进去只会是一张空壳，
            // 而以前那一下点击正是让主进程去起一个不存在的 profile。
            const navigable = isNavigableAgent(agent)
            // WP-UI-NO-INTERNALS: the rail shows the short label (「日程首席」),
            // never a profile id like `l2-agenda`; the raw id lives in `title`.
            const shortName = secretaryShortName(agent.id, agent.name)
            const isActive = activeAgentId === agent.id

            // 这个 Agent 自己有没有一屏在跑。两条来源，缺一不可：
            //   * `agent.working` —— 后端按**总账**算的（跨家），所以待在指挥时
            //     也看得见某个首席正在干活；
            //   * `workingSessionIdSet` —— 当前绑定那个 gateway 的实时集（同一个家
            //     里刚点发送还没落库的那一瞬只有它知道）。
            // 用户 10-21：「之前底座如果某一个会话在工作，他的抽屉还会有一个光条
            // 围绕旋转。很好看。」——`arc-border` 之前只挂在会话行上，Agent 行从
            // 来没有过。
            const agentWorking =
              agent.working === true || agentSessions.some(session => workingSessionIdSet.has(session.id))

            return (
              <div key={agent.id}>
                <SidebarRowShell
                  actions={
                    <>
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
                      {/* 「三个点」：这一格只放这个 Agent 自己的事（打开 / 能力 /
                          归档）。profile 那个概念已退役，菜单里不再有它。 */}
                      <AgentActionsMenu
                        agent={agent}
                        onNavigate={onNavigateAgent}
                        onOpenChange={next => setMenuOpenAgentId(next ? agent.id : null)}
                        open={menuOpenAgentId === agent.id}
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
                    setMenuOpenAgentId(agent.id)
                  }}
                >
                  {agentWorking && <span aria-hidden="true" className="arc-border" />}
                  <SidebarRowBody
                    className="z-0"
                    disabled={!navigable}
                    onClick={() => navigable && onNavigateAgent(agent.id)}
                    title={navigable ? agent.id : (agent.notNavigableReason || agent.id)}
                  >
                    <SidebarRowLead>
                      {/* WP-AGENT-CREATE-UPGRADE 的那两个选择（图标/颜色）一直
                          只进了名册、没进左栏：用户 10-21「创建新 Agent 的界面
                          不是选了颜色和图标。都没有体现」。有图标就画图标（颜色
                          染它），没图标才回到状态点（有颜色就染那个点）。 */}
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
          })}
        </div>
      )}
    </div>
  )
}
