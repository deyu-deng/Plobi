import { Fragment, type ReactNode } from 'react'

import { TabDropdown, tabMetaContent } from '@/components/ui/tab-dropdown'
import { TextTabMeta } from '@/components/ui/text-tab'
import type { IconComponent } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { PAGE_INSET_X } from '../layout-constants'

// The wide rail and the narrow dropdown swap at exactly the width where
// OverlaySplitLayout drops to a single column, so the rail never stacks.
const RAIL_HIDDEN = 'max-[47.5rem]:hidden'
const BAR_HIDDEN = 'hidden max-[47.5rem]:flex'

interface OverlaySplitLayoutProps {
  children: ReactNode
  className?: string
}

interface OverlaySidebarProps {
  children: ReactNode
  className?: string
}

interface OverlayMainProps {
  children: ReactNode
  className?: string
}

interface OverlayNavItemProps {
  active: boolean
  icon: IconComponent
  label: string
  /** 行末那枚计数（与顶部那排 Tab 同一个形状、同一把尺：`TextTabMeta`）。
   *  `null` = 还在加载（画骨架），`undefined` = 这一条没有计数。 */
  meta?: number | string | null
  // Renders as an indented child of another nav item: smaller icon and a
  // lighter active state so it never competes with the boxed parent item.
  nested?: boolean
  onClick: () => void
  trailing?: ReactNode
}

export function OverlaySplitLayout({ children, className }: OverlaySplitLayoutProps) {
  return (
    <div
      className={cn(
        // Narrow: one column, and pin rows to [nav-bar auto | main 1fr] — without
        // an explicit template the grid's default align-content:stretch splits the
        // height evenly across the two rows, shoving the content to mid-screen.
        'grid h-full min-h-0 flex-1 grid-cols-[13rem_minmax(0,1fr)] overflow-hidden bg-transparent max-[47.5rem]:grid-cols-1 max-[47.5rem]:grid-rows-[auto_minmax(0,1fr)]',
        className
      )}
    >
      {children}
    </div>
  )
}

export function OverlaySidebar({ children, className }: OverlaySidebarProps) {
  return (
    <aside
      className={cn(
        'flex min-h-0 flex-col gap-0.5 overflow-y-auto bg-transparent px-2.5 pb-3 pt-3',
        className
      )}
    >
      {children}
    </aside>
  )
}

export function OverlayMain({ children, className }: OverlayMainProps) {
  return (
    <main
      className={cn(
        'dl-page flex min-h-0 w-full flex-1 flex-col overflow-hidden border-l border-(--dl-card-line) pb-4 pt-3 max-[47.5rem]:border-l-0 max-[47.5rem]:pt-2',
        PAGE_INSET_X,
        className
      )}
    >
      {children}
    </main>
  )
}

export function OverlayNavItem({ active, icon: Icon, label, meta, nested, onClick, trailing }: OverlayNavItemProps) {
  return (
    <button
      className={cn(
        // 选中态不再画"描边盒子"（Qoder 的导航条目只变文字与一层软底）：描边会让
        // 每一条看起来像一张卡，和卡里的卡打架。半径走设计语言那一阶，不是随手 rounded-md。
        'flex h-7 w-full items-center justify-start gap-2 rounded-[var(--dl-radius-lg)] dl-squircle px-2 text-left text-[length:var(--conversation-text-font-size)] font-normal transition-colors',
        nested
          ? active
            ? 'bg-(--chrome-action-hover) font-medium text-foreground'
            : 'bg-transparent text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
          : active
            ? 'bg-(--ui-bg-tertiary) font-medium text-foreground'
            : 'bg-transparent text-(--ui-text-secondary) hover:bg-(--chrome-action-hover) hover:text-foreground'
      )}
      onClick={onClick}
      type="button"
    >
      <Icon
        className={cn(
          // 一个尺寸一格、一个颜色一档（用户 11-04：「颜色深浅和样式还是不统一」）。
          // 深浅原来有两处：图标比同一行的文字暗一档（`muted-foreground/80`），选中态
          // 又叠一层 80% 透明——现在图标跟着文字那一档走，选中就是前景色。
          // `[&_.codicon]` 那一手是防呆：这一列万一混进一枚字体图标，字号也钉在同一格。
          'size-4 shrink-0 text-(--ui-text-secondary) [&_.codicon]:text-[1rem]',
          nested && 'size-3.5',
          active && 'text-foreground'
        )}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta === undefined ? null : <TextTabMeta>{tabMetaContent(meta)}</TextTabMeta>}
      {trailing}
    </button>
  )
}

export interface OverlayNavLink {
  active: boolean
  icon: IconComponent
  id: string
  label: string
  /** 行末计数（见 `OverlayNavItemProps.meta`）。 */
  meta?: number | string | null
  onSelect: () => void
}

export interface OverlayNavGroup extends OverlayNavLink {
  /** Sub-links: expanded under the active group on the rail, always listed
   *  (flattened + indented) in the narrow dropdown. */
  children?: OverlayNavLink[]
  /** Visual break before this group — a spacer on the rail, a separator in
   *  the dropdown. `'large'` is the heavier spacer kept for a closing group
   *  (settings 的「关于」：它不是配置项，是这一屏的收尾). */
  gapBefore?: boolean | 'large'
}

// Data-driven pane nav: one model renders a persistent left rail on wide
// viewports and a single dropdown bar on narrow ones (matching the tab
// dropdown in PageSearchShell), so every OverlaySplitLayout pane degrades the
// same way instead of stacking its whole sidebar. Drop it in as the first
// child of an OverlaySplitLayout, before OverlayMain.
export function OverlayNav({
  footer,
  groups,
  search
}: {
  footer?: ReactNode
  groups: OverlayNavGroup[]
  /** 导航顶上那格过滤（设置那一屏用，Qoder 就有这一格）。窄条那一行已经排满
   *  了下拉与关闭键，所以这一格只在宽栏上画——不在窄条里塞第三个控件。 */
  search?: ReactNode
}) {
  return (
    <>
      <OverlaySidebar className={RAIL_HIDDEN}>
        {search ? <div className="pb-2">{search}</div> : null}
        {groups.map(group => (
          <Fragment key={group.id}>
            {group.gapBefore && (
              <div aria-hidden className={group.gapBefore === 'large' ? 'h-6' : 'h-2'} />
            )}
            <OverlayNavItem
              active={group.active}
              icon={group.icon}
              label={group.label}
              meta={group.meta}
              onClick={group.onSelect}
            />
            {group.children && group.active && (
              <div className="ml-3.5 flex flex-col gap-0.5 pl-1.5">
                {group.children.map(child => (
                  <OverlayNavItem
                    active={child.active}
                    icon={child.icon}
                    key={child.id}
                    label={child.label}
                    meta={child.meta}
                    nested
                    onClick={child.onSelect}
                  />
                ))}
              </div>
            )}
          </Fragment>
        ))}
        {footer && <div className="mt-auto flex items-center gap-1 pt-2">{footer}</div>}
      </OverlaySidebar>

      {/* Narrow: ride the OverlayView titlebar strip so the dropdown shares the
          close button's row instead of taking its own. The bar is
          pointer-events-none (children opt back in) so the floating X underneath
          stays clickable; pr clears it, no-drag beats the strip's drag region,
          and the height matches the strip so the trigger lines up with the X. */}
      <div
        className={cn(
          'pointer-events-none relative z-20 h-[calc(var(--titlebar-height)+0.1875rem)] items-center justify-between gap-2 pl-3 pr-12',
          BAR_HIDDEN
        )}
      >
        <div className="pointer-events-auto min-w-0 [-webkit-app-region:no-drag]">
          <TabDropdown
            align="start"
            items={groups.flatMap(group => [
              {
                active: group.active && !group.children?.some(child => child.active),
                icon: group.icon,
                id: group.id,
                label: group.label,
                meta: group.meta,
                onSelect: group.onSelect,
                separatorBefore: Boolean(group.gapBefore)
              },
              ...(group.children ?? []).map(child => ({
                active: child.active,
                icon: child.icon,
                id: child.id,
                indent: true,
                label: child.label,
                meta: child.meta,
                onSelect: child.onSelect
              }))
            ])}
          />
        </div>
        {footer && (
          <div className="pointer-events-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
            {footer}
          </div>
        )}
      </div>
    </>
  )
}

export interface TopbarSwitchItem<T extends string = string> {
  count?: number
  id: T
  label: string
}

/**
 * 顶栏左侧统一分段切换器（用于扩展发现页、插件分组过滤与设置子视图切换）。
 */
export function TopbarSwitch<T extends string>({
  items,
  onChange,
  value
}: {
  items: readonly TopbarSwitchItem<T>[]
  onChange: (next: T) => void
  value: T
}) {
  return (
    <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist">
      {items.map(item => {
        const active = item.id === value

        return (
          <button
            aria-selected={active}
            className={cn(
              'relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2.5 text-[13px] transition-colors',
              active
                ? 'font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground'
                : 'text-(--ui-text-tertiary) hover:text-foreground'
            )}
            key={item.id}
            onClick={() => onChange(item.id)}
            role="tab"
            type="button"
          >
            <span>{item.label}</span>
            {typeof item.count === 'number' ? (
              <span className="text-[11px] tabular-nums opacity-65">{item.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/**
 * 统一紧凑顶栏（40px 高）：左侧放置 Switch / 面包屑 / 标题，右侧放置搜索与主操作，
 * 右侧自动预留关闭按钮空间。
 */
export function OverlayTopBar({
  className,
  left,
  right
}: {
  className?: string
  left?: ReactNode
  right?: ReactNode
}) {
  return (
    <header
      className={cn(
        'sticky top-0 z-10 flex h-10 shrink-0 items-center justify-between gap-3 border-b border-(--dl-card-line)/75 bg-(--dl-page-bg)/85 px-6 pr-12 backdrop-blur-md [-webkit-app-region:drag]',
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">{left}</div>
      <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">{right}</div>
    </header>
  )
}
