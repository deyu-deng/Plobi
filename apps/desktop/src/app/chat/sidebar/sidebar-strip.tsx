import { type Dispatch, type ReactElement, type SetStateAction, useEffect, useRef, useState } from 'react'

import type { Agent } from '@/app/console/types'
import { StatusbarControls, type StatusbarItem } from '@/app/shell/statusbar-controls'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { openConversation } from '@/store/conversation-view'

import { secretaryShortName } from '../../desktop-controller-utils'
import type { SidebarNavItem } from '../../types'

import { AgentActionsMenu } from './agent-actions-menu'
import { type AgentCategoryGroup, isNavigableAgent } from './agent-groups'
import { AgentIcon } from './agent-icon'
import { categoryIcon } from './category-icons'
import { groupByVendor, titleOf, vendorLabel, whenText } from './external-sessions'
import { useExternalSessions } from './external-sessions-panel'
import { VendorBrandBlock } from './offload-vendor-icon'
import { useAgentVirtuosos } from './virtuoso-panel'
import { latestRun, runsOfRole, VIRTUOSO_ROLES } from './virtuoso-roles'

/**
 * 左栏中段的内容：`agents`（首席）/ `virtuosos`（名手）/ `guests`（客席）。
 * `outsourced` 保留作兼容别名（视作 `guests`）。
 */
export type StripMiddleView = string

/** 可选带自定义图标与显示名的分组条目。 */
export interface StripGroupItem extends AgentCategoryGroup<Agent> {
  icon?: string
  label?: string
}

interface SidebarStripProps {
  activeAgentId: null | string
  agentActions: readonly { icon: string; id: string; label: string; onClick: () => void }[]
  /** 扁平列表模式下的 Agent 清单（无自定义分组时展示置顶/全部）。 */
  flatAgents?: Agent[]
  footerItems: readonly StatusbarItem[]
  groups: StripGroupItem[]
  middleView?: StripMiddleView
  onBackToSecretary?: () => void
  onChangeMiddleView?: (next: StripMiddleView) => void
  onCreateAgent: () => void
  onNavigate: (item: SidebarNavItem) => void
  onNavigateAgent: (id: string) => void
  sharedItems: readonly SidebarNavItem[]
}

const STRIP_BUTTON =
  'grid size-7 shrink-0 place-items-center rounded-md text-(--ui-text-tertiary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:cursor-default disabled:opacity-40'

const STRIP_BUTTON_ACTIVE = 'bg-(--ui-control-active-background) text-foreground'

export const STRIP_HOVER_OPEN_MS = 80
export const STRIP_HOVER_CLOSE_MS = 240

function StripSep() {
  return <div aria-hidden="true" className="my-[0.4375rem] h-px w-5 shrink-0 bg-(--ui-stroke-tertiary)" />
}

function StripButton({
  active,
  disabled,
  icon,
  label,
  onClick,
  onContextMenu
}: {
  active?: boolean
  disabled?: boolean
  icon: ReactElement
  label: string
  onClick: () => void
  onContextMenu?: (event: React.MouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        aria-pressed={active || undefined}
        className={cn(STRIP_BUTTON, active && STRIP_BUTTON_ACTIVE)}
        disabled={disabled}
        onClick={onClick}
        onContextMenu={onContextMenu}
        type="button"
      >
        {icon}
      </button>
    </Tip>
  )
}

const STRIP_VIEW_CYCLE = ['agents', 'virtuosos', 'guests'] as const

function normalizeStripView(view: StripMiddleView): 'agents' | 'virtuosos' | 'guests' {
  if (view === 'virtuosos') {
    return 'virtuosos'
  }

  if (view === 'guests' || view === 'outsourced') {
    return 'guests'
  }

  return 'agents'
}

/**
 * 收起态的三态循环切换按钮（40px 宽只放一枚无文字图标按钮）：
 * 首席 (`agents`) → 名手 (`virtuosos`) → 客席 (`guests`) → 首席。
 */
function CollapsedMiddleSwitch({
  onChange,
  value
}: {
  onChange: (next: StripMiddleView) => void
  value: StripMiddleView
}) {
  const { t } = useI18n()
  const current = normalizeStripView(value)
  const next = STRIP_VIEW_CYCLE[(STRIP_VIEW_CYCLE.indexOf(current) + 1) % STRIP_VIEW_CYCLE.length]!

  const icon = current === 'virtuosos' ? 'tools' : current === 'guests' ? 'plug' : 'organization'

  const currentLabel =
    current === 'virtuosos'
      ? '名手'
      : current === 'guests'
        ? '客席'
        : (t.console.tabAgents || '首席')

  const nextLabel =
    next === 'virtuosos' ? '名手' : next === 'guests' ? '客席' : (t.console.tabAgents || '首席')

  return (
    <Tip label={`${currentLabel}（点击切换至${nextLabel}）`}>
      <button
        aria-label={`切换视图：${currentLabel}`}
        className={cn(STRIP_BUTTON, 'size-6 rounded-full bg-(--ui-bg-secondary)')}
        data-strip-view={current}
        onClick={() => onChange(next)}
        type="button"
      >
        <Codicon name={icon} size="0.8125rem" />
      </button>
    </Tip>
  )
}

function StripHoverMenu({
  active,
  children,
  icon,
  label,
  menuClassName = 'w-56',
  menuKey,
  open,
  setOpenKey
}: {
  active?: boolean
  children: React.ReactNode
  icon: ReactElement
  label: string
  menuClassName?: string
  menuKey: string
  open: boolean
  setOpenKey: Dispatch<SetStateAction<null | string>>
}) {
  const timer = useRef<number | null>(null)
  const openedByHover = useRef(false)

  const closeSelf = () => setOpenKey(current => (current === menuKey ? null : current))

  const cancelPending = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
      }
    },
    []
  )

  const handleEnter = () => {
    cancelPending()

    if (open) {
      return
    }

    timer.current = window.setTimeout(() => {
      timer.current = null
      openedByHover.current = true
      setOpenKey(menuKey)
    }, STRIP_HOVER_OPEN_MS)
  }

  const handleLeave = () => {
    cancelPending()
    timer.current = window.setTimeout(() => {
      timer.current = null
      closeSelf()
    }, STRIP_HOVER_CLOSE_MS)
  }

  const handleOpenChange = (next: boolean) => {
    cancelPending()

    if (next) {
      setOpenKey(menuKey)
    } else {
      closeSelf()
    }
  }

  const openFocusGuard = {
    onOpenAutoFocus: (event: Event) => {
      if (!openedByHover.current) {
        return
      }

      event.preventDefault()
      openedByHover.current = false
    }
  } as Record<string, unknown>

  return (
    <DropdownMenu modal={false} onOpenChange={handleOpenChange} open={open}>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={label}
          className={cn(STRIP_BUTTON, active && STRIP_BUTTON_ACTIVE)}
          onPointerEnter={handleEnter}
          onPointerLeave={handleLeave}
          type="button"
        >
          {icon}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={menuClassName}
        onPointerEnter={handleEnter}
        onPointerLeave={handleLeave}
        side="right"
        sideOffset={6}
        {...openFocusGuard}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function AgentMenuItems({
  agents,
  onNavigateAgent
}: {
  agents: readonly Agent[]
  onNavigateAgent: (id: string) => void
}) {
  const { t } = useI18n()
  const [contextAgentId, setContextAgentId] = useState<null | string>(null)

  if (agents.length === 0) {
    return <div className="px-2 pb-2 text-xs text-(--ui-text-tertiary)">{t.console.agentsEmptyDesc}</div>
  }

  return (
    <>
      {agents.map(agent => {
        const navigable = isNavigableAgent(agent)

        return (
          <div
            className="group relative flex items-center"
            key={agent.id}
            onContextMenu={event => {
              event.preventDefault()
              event.stopPropagation()
              setContextAgentId(agent.id)
            }}
          >
            <DropdownMenuItem
              className="w-full gap-2 pr-7"
              disabled={!navigable}
              onSelect={() => navigable && onNavigateAgent(agent.id)}
            >
              {agent.icon ? (
                <span
                  aria-hidden="true"
                  className="flex size-4 shrink-0 items-center justify-center"
                  style={agent.color ? { color: agent.color } : undefined}
                >
                  <AgentIcon icon={agent.icon} size={14} />
                </span>
              ) : (
                <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                  <span
                    className="size-1.5 rounded-full bg-muted-foreground/40"
                    style={agent.color ? { backgroundColor: agent.color } : undefined}
                  />
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{secretaryShortName(agent.id, agent.name)}</span>
              {agent.working ? <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" /> : null}
            </DropdownMenuItem>
            <div className="absolute right-1 flex items-center">
              <AgentActionsMenu
                agent={agent}
                onNavigate={onNavigateAgent}
                onOpenChange={open => setContextAgentId(open ? agent.id : null)}
                open={contextAgentId === agent.id}
              />
            </div>
          </div>
        )
      })}
    </>
  )
}

function CategoryStripMenu({
  activeAgentId,
  group,
  label,
  onNavigateAgent,
  open,
  setOpenKey
}: {
  activeAgentId: null | string
  group: StripGroupItem
  label: string
  onNavigateAgent: (id: string) => void
  open: boolean
  setOpenKey: Dispatch<SetStateAction<null | string>>
}) {
  return (
    <StripHoverMenu
      active={group.agents.some(agent => agent.id === activeAgentId)}
      icon={<Codicon name={group.icon || categoryIcon(group.category)} size="1rem" />}
      label={label}
      menuKey={`cat:${group.category}`}
      open={open}
      setOpenKey={setOpenKey}
    >
      <div className="px-2 pb-1 pt-1.5 text-[0.68rem] font-medium text-(--ui-text-quaternary)">{label}</div>
      <AgentMenuItems agents={group.agents} onNavigateAgent={onNavigateAgent} />
    </StripHoverMenu>
  )
}

/** 折叠态「名手」中段：直接展示各个名手的配置图标，点击打开对应名手最近一次会话。 */
function VirtuososStripMiddle({ agentId }: { agentId: string }) {
  const { t } = useI18n()
  const c = t.console
  const virtuosos = useAgentVirtuosos(agentId)

  return (
    <>
      {VIRTUOSO_ROLES.map(role => {
        const latest = latestRun(runsOfRole(virtuosos, role.key))
        const roleLabel = c[role.labelKey]
        const running = latest?.status === 'running'

        return (
          <StripButton
            active={running}
            icon={<Codicon name={role.icon} size="1rem" />}
            key={role.key}
            label={roleLabel}
            onClick={() =>
              openConversation({
                agentId,
                kind: 'virtuoso',
                role: role.key,
                running,
                sessionId: latest?.id ?? null,
                title: latest?.goal || roleLabel
              })}
          />
        )
      })}
    </>
  )
}

/** 折叠态「客席」中段：直接展示各个客席软件的真实品牌图标，悬停展开该软件会话列表。 */
function GuestsStripMiddle({
  agentId,
  openKey,
  setOpenKey
}: {
  agentId: string
  openKey: null | string
  setOpenKey: Dispatch<SetStateAction<null | string>>
}) {
  const { t } = useI18n()
  const c = t.console
  const { data } = useExternalSessions(agentId)

  const sessions = (data?.sessions ?? []).filter(session => !session.archived && session.related !== false)
  const vendorGroups = groupByVendor(sessions)

  if (vendorGroups.length === 0) {
    return (
      <StripHoverMenu
        icon={<Codicon name="plug" size="1rem" />}
        label={c.offloadsTitle}
        menuKey="guests-empty"
        open={openKey === 'guests-empty'}
        setOpenKey={setOpenKey}
      >
        <div className="px-2 pb-1 pt-1.5 text-[0.68rem] font-medium text-(--ui-text-quaternary)">
          {c.offloadsTitle}
        </div>
        <div className="px-2 pb-2 text-xs text-(--ui-text-tertiary)">{c.externalSessionsEmpty}</div>
      </StripHoverMenu>
    )
  }

  return (
    <>
      {vendorGroups.map(group => (
        <StripHoverMenu
          icon={<VendorBrandBlock className="size-5 rounded-md" size="sm" vendor={group.vendor} />}
          key={group.vendor}
          label={vendorLabel(group.vendor)}
          menuKey={`guest:${group.vendor}`}
          open={openKey === `guest:${group.vendor}`}
          setOpenKey={setOpenKey}
        >
          <div className="px-2 pb-1 pt-1.5 text-[0.68rem] font-medium text-(--ui-text-quaternary)">
            {vendorLabel(group.vendor)}
          </div>
          {group.sessions.slice(0, 20).map(session => (
            <DropdownMenuItem
              className="gap-2"
              key={`${session.vendor}-${session.id}`}
              onSelect={() =>
                openConversation({
                  agentId,
                  kind: 'external',
                  sendable: session.sendable,
                  sessionId: session.id,
                  title: session.title || session.id.slice(0, 8),
                  titleWritable: session.title_writable,
                  updatedAt: session.updated_at,
                  vendor: session.vendor
                })}
            >
              <VendorBrandBlock className="size-4 rounded-sm" size="sm" vendor={session.vendor} />
              <span className="min-w-0 flex-1 truncate">{titleOf(session)}</span>
              <span className="shrink-0 text-[0.62rem] text-(--ui-text-quaternary)">
                {whenText(session.updated_at)}
              </span>
            </DropdownMenuItem>
          ))}
        </StripHoverMenu>
      ))}
    </>
  )
}

export function SidebarStrip({
  activeAgentId,
  agentActions,
  flatAgents,
  footerItems,
  groups,
  middleView = 'agents',
  onBackToSecretary,
  onChangeMiddleView,
  onCreateAgent,
  onNavigate,
  onNavigateAgent,
  sharedItems
}: SidebarStripProps) {
  const { t } = useI18n()
  const [openKey, setOpenKey] = useState<null | string>(null)
  const [contextAgentId, setContextAgentId] = useState<null | string>(null)

  const normalizedView = normalizeStripView(middleView)

  return (
    <div className="flex h-full min-h-0 flex-col items-center pt-2" data-slot="sidebar-strip">
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-px overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <StripButton icon={<Codicon name="add" size="1rem" />} label={t.console.newAgent} onClick={onCreateAgent} />

        {onBackToSecretary ? (
          <StripButton
            icon={<Codicon name="arrow-left" size="1rem" />}
            label={t.console.backToSecretary}
            onClick={onBackToSecretary}
          />
        ) : null}

        {sharedItems.map(item => (
          <StripButton
            icon={<Codicon className="size-4 leading-none" name={item.icon} />}
            key={item.id}
            label={t.sidebar.nav[item.id] ?? item.label}
            onClick={() => onNavigate(item)}
          />
        ))}

        <StripSep />

        {activeAgentId && onChangeMiddleView ? (
          <div className="flex h-6 w-full shrink-0 items-center justify-center pb-1.5">
            <CollapsedMiddleSwitch onChange={onChangeMiddleView} value={normalizedView} />
          </div>
        ) : null}

        {normalizedView === 'virtuosos' && activeAgentId ? (
          <VirtuososStripMiddle agentId={activeAgentId} />
        ) : normalizedView === 'guests' && activeAgentId ? (
          <GuestsStripMiddle agentId={activeAgentId} openKey={openKey} setOpenKey={setOpenKey} />
        ) : groups.length > 0 ? (
          groups.map(group => (
            <CategoryStripMenu
              activeAgentId={activeAgentId}
              group={group}
              key={group.category}
              label={group.label ?? t.console.agentCategories[group.category] ?? group.category}
              onNavigateAgent={onNavigateAgent}
              open={openKey === `cat:${group.category}`}
              setOpenKey={setOpenKey}
            />
          ))
        ) : flatAgents ? (
          flatAgents.map(agent => {
            const navigable = isNavigableAgent(agent)
            const name = secretaryShortName(agent.id, agent.name)

            return (
              <div
                className="relative flex items-center justify-center"
                key={agent.id}
                onContextMenu={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  setContextAgentId(agent.id)
                }}
              >
                <StripButton
                  active={agent.id === activeAgentId}
                  disabled={!navigable}
                  icon={
                    agent.icon ? (
                      <span
                        className="flex size-4 items-center justify-center"
                        style={agent.color ? { color: agent.color } : undefined}
                      >
                        <AgentIcon icon={agent.icon} size={14} />
                      </span>
                    ) : (
                      <span className="flex size-4 items-center justify-center">
                        <span
                          className="size-1.5 rounded-full bg-muted-foreground/50"
                          style={agent.color ? { backgroundColor: agent.color } : undefined}
                        />
                      </span>
                    )
                  }
                  label={name}
                  onClick={() => navigable && onNavigateAgent(agent.id)}
                  onContextMenu={event => {
                    event.preventDefault()
                    event.stopPropagation()
                    setContextAgentId(agent.id)
                  }}
                />
                {contextAgentId === agent.id ? (
                  <div className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 opacity-0">
                    <AgentActionsMenu
                      agent={agent}
                      onNavigate={onNavigateAgent}
                      onOpenChange={open => {
                        if (!open) {
                          setContextAgentId(null)
                        }
                      }}
                      open
                    />
                  </div>
                ) : null}
              </div>
            )
          })
        ) : null}
      </div>

      {agentActions.length > 0 || footerItems.length > 0 ? (
        <div className="w-full shrink-0 border-t border-(--ui-stroke-tertiary) px-1.5 py-1">
          {agentActions.length > 0 ? (
            <div className="flex flex-col items-center gap-px">
              {agentActions.map(action => (
                <StripButton
                  icon={<Codicon name={action.icon} size="1rem" />}
                  key={action.id}
                  label={action.label}
                  onClick={action.onClick}
                />
              ))}
            </div>
          ) : null}
          <StatusbarControls dock inline items={footerItems} />
        </div>
      ) : null}
    </div>
  )
}
