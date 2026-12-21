import { useStore } from '@nanostores/react'
import type { HTMLAttributes, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { quoteSnippetIntoComposer } from '@/app/chat/composer/composer-chips'
import { CardEdgeControlButtons, type CardEdgeControls } from '@/app/shell/card-edge-controls'
import { SelectionToolbar, type SelectionToolbarAction } from '@/components/selection-toolbar/selection-toolbar'
import { Codicon } from '@/components/ui/codicon'
import { writeClipboardText } from '@/components/ui/copy-button'
import { useI18n } from '@/i18n'
import { Copy, MessageSquareText } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { $browserAgentState } from './browser-agent-state'

/**
 * 右栏页签的身份——**开放的**（裁定 239）：工作区页签是插件位，插件带来的页签 id
 * 宿主不预先知道。以前这里是六值的闭集联合类型，那正是"插件加不进页签"的病根
 * （类型写死 ⇒ 新页签进不来）。
 *
 * 文件页签仍用 `file:` 前缀区分（约定，不是类型）。
 */
export type RightRailTabId = string

/** 文件页签的 id 前缀（约定）。 */
export const FILE_TAB_PREFIX = 'file:'

/** 这一格是不是文件页签。 */
export function isFileTabId(id: string): boolean {
  return id.startsWith(FILE_TAB_PREFIX)
}

export interface RightRailTabDef {
  id: RightRailTabId
  icon: string
  title: string
  description?: string
}

export interface RightRailWorkbenchLabels {
  aria: string
  add: string
  close: (label: string) => string
  emptyTitle: string
  emptyBody: string
  noFolderTitle: string
  noFolderBody: string
}

function EmptyAction({
  description,
  icon,
  onClick,
  title
}: {
  description?: string
  icon: string
  onClick: () => void
  title: string
}) {
  return (
    <button
      className="group flex w-full items-center gap-3 rounded-xl border border-(--ui-stroke-tertiary) bg-muted/25 px-3 py-3 text-left transition-colors hover:bg-muted/60"
      onClick={onClick}
      type="button"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted/70 text-muted-foreground transition-colors group-hover:text-foreground">
        <Codicon name={icon} size="1.1rem" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8rem] font-medium text-foreground">{title}</span>
        {description ? (
          <span className="mt-0.5 block truncate text-[0.66rem] text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
    </button>
  )
}

export function RightRailWorkbench({
  activeTab,
  availableTabs,
  contents,
  dragHandleProps,
  edgeControls,
  labels,
  mountOnlyWhenActive,
  onTabChange,
  onTabClose,
  onTabOpen,
  tabs,
  trailing
}: {
  activeTab: RightRailTabId | null
  availableTabs: RightRailTabDef[]
  /** 收起这一栏的箭头方向：左右互换时朝另一边（用户 10-30：收起按钮跟卡片放一起）。 */
  contents: Partial<Record<string, ReactNode>>
  /** 靠窗口边那张卡的右上角两枚符号（收起/展开 + 只显示这张卡）。 */
  edgeControls?: CardEdgeControls
  /** 卡片互换：抬头那一行当拖动把手（用户 10-31 拖右栏卡到对话卡上换位）。 */
  dragHandleProps?: HTMLAttributes<HTMLDivElement>
  labels: RightRailWorkbenchLabels
  /**
   * **只有打开时才实例化**的那几枚页签（插件自带界面的那一类）。
   *
   * 不传 ⇒ 行为与从前**一模一样**（每枚页签的内容都挂着、只靠 `hidden` 藏起来）——
   * 宿主的六个页签走的就是这条老路，不在这里改。
   * 传了 ⇒ 名单里的页签切走时内容真的卸载（iframe 一起销毁、内存一起还回去），
   * 切回来重新加载。插件界面是独立 origin 的 iframe，常驻代价太大。
   */
  mountOnlyWhenActive?: readonly string[]
  onTabChange: (tab: RightRailTabId) => void
  onTabClose: (tab: RightRailTabId) => void
  onTabOpen: (tab: RightRailTabId) => void
  tabs: RightRailTabDef[]
  trailing?: ReactNode
}) {
  const { t } = useI18n()
  const browserAgent = useStore($browserAgentState)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const panelContainerRef = useRef<HTMLDivElement | null>(null)
  const hasTabs = tabs.length > 0

  const globalSelectionActions = useMemo<SelectionToolbarAction[]>(
    () => [
      {
        id: 'copy',
        icon: <Copy className="size-3.5" />,
        label: t.selectionToolbar.copy,
        onSelect: ({ text }) => {
          void writeClipboardText(text)
        }
      },
      {
        id: 'quote',
        icon: <MessageSquareText className="size-3.5" />,
        label: t.selectionToolbar.quote,
        onSelect: ({ text }) => {
          quoteSnippetIntoComposer(text)
        }
      }
    ],
    [t]
  )

  const hasActions = availableTabs.length > 0
  // 空名单 ⇒ 空集合：下面那个判断恒假，一棵子树都不多卸。
  const deferredTabs = new Set(mountOnlyWhenActive ?? [])

  useEffect(() => {
    if (!menuOpen) {
      return
    }

    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }

    window.addEventListener('mousedown', onPointerDown)

    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [menuOpen])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 有拖动把手时也必须画抬头：没开标签页时它就是这张卡唯一的拖拽入口 */}
      {hasTabs || edgeControls?.collapse || edgeControls?.maximize || dragHandleProps ? (
        <div
          className={cn(
            'relative z-20 flex h-(--titlebar-height) shrink-0 select-none items-center gap-1 px-1 [-webkit-app-region:drag]'
          )}
          data-tauri-drag-region=""
          data-workbench-topbar-row=""
          ref={menuRef}
        >
          {dragHandleProps ? (
            <div
              className="grid h-7 w-5 shrink-0 cursor-grab place-items-center rounded-md text-(--ui-text-tertiary) transition-colors hover:bg-foreground/5 hover:text-foreground active:cursor-grabbing [-webkit-app-region:no-drag]"
              data-rail-drag-handle=""
              {...dragHandleProps}
            >
              <Codicon name="gripper" size="0.85rem" />
            </div>
          ) : null}
          {hasTabs ? (
          <div
            aria-label={labels.aria}
            className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            data-tauri-drag-region=""
            role="tablist"
          >
            {tabs.map(tab => {
              const active = tab.id === activeTab

              return (
                <div
                  className={cn(
                    'group/tab flex h-7 max-w-44 min-w-24 shrink-0 items-center rounded-full border text-xs transition-all duration-150 [-webkit-app-region:no-drag]',
                    active
                      ? 'border-(--ui-stroke-secondary) bg-(--dl-card-bg) text-foreground shadow-[0_1px_3px_rgba(16,24,40,0.12),0_1px_1px_rgba(16,24,40,0.06)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'border-(--ui-stroke-quaternary) bg-foreground/[0.04] text-muted-foreground hover:border-(--ui-stroke-tertiary) hover:bg-foreground/[0.075] hover:text-foreground'
                  )}
                  data-active={active || undefined}
                  key={tab.id}
                >
                  <button
                    aria-label={labels.close(tab.title)}
                    className="ml-1.5 grid size-3.5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:bg-muted"
                    onClick={() => onTabClose(tab.id)}
                    title={labels.close(tab.title)}
                    type="button"
                  >
                    {tab.id === 'browser' && browserAgent.active ? (
                      <svg
                        aria-hidden="true"
                        className="col-start-1 row-start-1 animate-pulse text-primary opacity-100 group-hover/tab:opacity-0 group-focus-within/tab:opacity-0"
                        data-testid="browser-tab-robot-icon"
                        fill="none"
                        height={14}
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.8}
                        viewBox="0 0 24 24"
                        width={14}
                      >
                        <rect height="11" rx="2.5" width="16" x="4" y="8" />
                        <path d="M12 4v4M9 13h.01M15 13h.01M9.5 16.5h5" />
                        <circle cx="12" cy="3" fill="currentColor" r="1" stroke="none" />
                      </svg>
                    ) : (
                      <Codicon
                        className="col-start-1 row-start-1 opacity-100 group-hover/tab:opacity-0 group-focus-within/tab:opacity-0"
                        name={tab.icon}
                        size="0.875rem"
                      />
                    )}
                    <Codicon
                      className="col-start-1 row-start-1 opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100"
                      name="close"
                      size="0.875rem"
                    />
                  </button>
                  <button
                    aria-selected={active}
                    className="flex h-full min-w-0 flex-1 items-center bg-transparent py-0 pr-2 pl-1.5 text-left text-inherit outline-none"
                    onClick={() => onTabChange(tab.id)}
                    role="tab"
                    title={tab.title}
                    type="button"
                  >
                    <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                  </button>
                </div>
              )
            })}
          </div>
          ) : (
            <div className="h-full min-w-0 flex-1" data-tauri-drag-region="" />
          )}

          {trailing ? <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">{trailing}</div> : null}

          {hasActions && hasTabs ? (
            <div className="relative shrink-0 [-webkit-app-region:no-drag]">
              <button
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label={labels.add}
                className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setMenuOpen(open => !open)}
                title={labels.add}
                type="button"
              >
                <Codicon name="add" size="0.85rem" />
              </button>
              {menuOpen ? (
                <div
                  className="absolute top-8 right-0 z-20 w-48 rounded-lg border border-(--ui-stroke-secondary) bg-[color-mix(in_srgb,var(--ui-bg-elevated)_96%,transparent)] backdrop-blur-md p-1 shadow-xl"
                  role="menu"
                >
                  {availableTabs.map(tab => (
                    <button
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.72rem] text-foreground hover:bg-accent"
                      key={tab.id}
                      onClick={() => {
                        setMenuOpen(false)
                        onTabOpen(tab.id)
                      }}
                      role="menuitem"
                      type="button"
                    >
                      <Codicon name={tab.icon} size="0.8rem" />
                      <span className="truncate">{tab.title}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
            <CardEdgeControlButtons controls={edgeControls ?? {}} />
          </div>
        </div>
      ) : null}

      <div
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[inherit]"
        data-selectable-text="true"
        ref={panelContainerRef}
      >
        {hasTabs ? (
          tabs.map(tab => (
            <div
              aria-label={tab.title}
              className="flex min-h-0 flex-1 flex-col"
              data-testid={`right-rail-panel-${tab.id}`}
              hidden={tab.id !== activeTab}
              key={tab.id}
              role="tabpanel"
            >
              {deferredTabs.has(tab.id) && tab.id !== activeTab ? null : (contents[tab.id] ??
                (tab.id === 'files' ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                    <Codicon name="folder" size="1.25rem" />
                    <p className="text-[0.78rem] font-medium text-foreground">{labels.noFolderTitle}</p>
                    <p className="text-[0.68rem] text-(--ui-text-tertiary)">{labels.noFolderBody}</p>
                  </div>
                ) : null))}
            </div>
          ))
        ) : hasActions ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-3 py-6">
            <div className="flex w-full max-w-[21rem] flex-col gap-2.5">
              {availableTabs.map(tab => (
                <EmptyAction
                  description={tab.description}
                  icon={tab.icon}
                  key={tab.id}
                  onClick={() => onTabOpen(tab.id)}
                  title={tab.title}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <Codicon name="layout-sidebar-right" size="1.25rem" />
            <p className="text-[0.78rem] font-medium text-foreground">{labels.emptyTitle}</p>
            <p className="text-[0.68rem] text-(--ui-text-tertiary)">{labels.emptyBody}</p>
          </div>
        )}
        <SelectionToolbar
          actions={globalSelectionActions}
          containerRef={panelContainerRef}
          isFallbackHost
          testId="workbench-selection-toolbar"
        />
      </div>
    </div>
  )
}
