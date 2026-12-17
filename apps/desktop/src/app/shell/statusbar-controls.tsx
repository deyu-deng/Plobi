import { useStore } from '@nanostores/react'
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useNavigate } from 'react-router-dom'

import { Codicon } from '@/components/ui/codicon'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { formatCombo } from '@/lib/keybinds/combo'
import { cn } from '@/lib/utils'
import { $bindings } from '@/store/keybinds'

import { dockFitCount, dockItemWidth } from './dock-layout'
import { pickRailFooterItems, type RailFooterSlot, railFooterSlotMap, railSlotKey } from './rail-footer'
import { resolveSlotLabel } from './slot-labels'
import { HOST_PINNED_RAIL_IDS, RAIL_STATUS_ITEM_FRAME } from './slot-registry'
import { useSlotRegistry } from './slot-registry-context'

// Shared chrome styling for interactive statusbar items (button / link / menu
// trigger). The 'text' variant intentionally omits hover/transition/disabled.
const STATUSBAR_ACTION_CLASS =
  'inline-flex h-full items-center gap-1 rounded-none px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) transition-colors hover:bg-(--chrome-action-hover) hover:text-foreground disabled:cursor-default disabled:opacity-45'

/**
 * 底栏那一格的真值只有一份（`slot-registry.ts` 的 `SLOT_SIZE_TOKENS.sm` /
 * `SLOT_RADIUS_TOKENS.sm`），这里把它翻成 CSS 变量交给 `styles.css` 取值——
 * 此前 CSS 写死 24×22／4px、收起条写 28×28／6px，两套并存靠手工对齐（用户 12-03
 * 要求「统一尺寸圆角由宿主定义」）。
 */
const RAIL_FRAME_VARS = {
  '--rail-status-item-size': `${RAIL_STATUS_ITEM_FRAME.size}px`,
  '--rail-status-item-radius': `${RAIL_STATUS_ITEM_FRAME.radius}px`
} as CSSProperties

export interface StatusbarMenuItem {
  id: string
  icon?: ReactNode
  label: string
  className?: string
  disabled?: boolean
  hidden?: boolean
  href?: string
  onSelect?: () => void
  title?: string
  to?: string
}

export interface StatusbarItem {
  id: string
  /**
   * 这一枚挂在底栏哪一格 `status-item` 上（`sidebar/bottom/<id>` 里的 `<id>`）。
   *
   * 不给就按 `id` 找——**那是历史留下的撞名依赖**：状态栏项的 `id` 同时被当成
   * React key、管道键和槽位键三样用，于是 `system:settings` 那种带前缀的格子
   * 写成裸 `settings` 既不报错、也不出声，只是屏上静悄悄少一枚。
   * 新写的项请显式给 `railSlotId`，`id` 随你起（用户 12-09：「状态栏项别靠 id 撞名」）。
   */
  railSlotId?: string
  label?: ReactNode
  detail?: ReactNode
  icon?: ReactNode
  className?: string
  disabled?: boolean
  hidden?: boolean
  href?: string
  menuAlign?: 'center' | 'end' | 'start'
  menuClassName?: string
  // A render fn receives a `close()` to dismiss the popover from inside the content.
  menuContent?: ((close: () => void) => ReactNode) | ReactNode
  menuItems?: readonly StatusbarMenuItem[]
  onSelect?: (modifiers: StatusbarSelectModifiers) => void
  title?: string
  to?: string
  variant?: 'action' | 'link' | 'menu' | 'text'
}

export interface StatusbarSelectModifiers {
  shiftKey: boolean
}

export type StatusbarItemSide = 'left' | 'right'
export type SetStatusbarItemGroup = (id: string, items: readonly StatusbarItem[], side?: StatusbarItemSide) => void

interface StatusbarControlsProps extends ComponentProps<'footer'> {
  /**
   * 卡片模式的左下图标条（用户 10-31）：只留图标、整排跟着左栏宽度走。
   * `dockTools` 是设置/快捷键/触感反馈那三枚——它们只在这条里出现，顶栏不再画。
   */
  dock?: boolean
  /** `rail` = 宽度跟左栏走；`edge` = 左栏收起/换边时按内容宽。 */
  dockAnchor?: 'rail' | 'edge'
  /** 放在左栏底部（展开横排 / 收起只剩⋯）——静态流，不吸在窗口角上。 */
  inline?: boolean
  dockTools?: readonly StatusbarItem[]
  leftItems?: readonly StatusbarItem[]
  items?: readonly StatusbarItem[]
}

export function StatusbarControls({
  className,
  dock = false,
  dockAnchor = 'edge',
  inline = false,
  dockTools = [],
  leftItems = [],
  items = [],
  ...props
}: StatusbarControlsProps) {
  const navigate = useNavigate()
  const { t } = useI18n()
  // 底栏那一列跟着**当前注册表**走：用户 `slots.removed` 关掉的那几格、插件贡献的那几格
  // 都在这里生效（此前读的是出厂常量，用户与插件都改不动底栏）。
  const registry = useSlotRegistry()
  const railSlots = useMemo(() => railFooterSlotMap(registry), [registry])
  const allItems = useMemo(() => [...dockTools, ...leftItems, ...items], [dockTools, items, leftItems])

  // 声明里排了这一格、状态栏管道却没给读数（插件刚贡献上来的那一格就是这样）⇒ 按声明
  // 造一枚最小项：图标与文案取声明，点开去哪取声明的 route。管道给了的（会话、网关、
  // 日程那些带读数与点击闭包的）一律以管道为准，这里是**只补缺口**。
  const declaredItems = useMemo<StatusbarItem[]>(() => {
    // 「管道已经给了这一格」按**挂的槽位**算（`railSlotId`，没写才退回 `id`）：
    // 拿 `id` 当键的话，管道那一枚只要改了名，这里就以为缺一格、再造一枚出来，
    // 屏上同一格里并排两枚一样的图标。
    const known = new Set(allItems.map(item => railSlotKey(item)))
    // 同一个落点已经有一枚（内置日程 vs 插件声明的日程入口）⇒ 只留管道那一枚：
    // 两枚一样的图标挨着，用户只会以为坏了。
    const takenRoutes = new Set(allItems.map(item => item.to).filter((to): to is string => Boolean(to)))

    return [...railSlots.values()]
      .filter(slot => !known.has(slot.id) && !HOST_PINNED_RAIL_IDS.includes(slot.id))
      .filter(slot => !(slot.route && takenRoutes.has(slot.route)))
      .map(slot => {
        const text = resolveSlotLabel(t, slot.labelKey) ?? slot.label

        return {
          icon: slot.icon ? <Codicon name={slot.icon} size="0.75rem" /> : undefined,
          id: slot.id,
          label: text,
          title: text,
          to: slot.route,
          variant: 'action' as const
        }
      })
  }, [allItems, railSlots, t])

  const dockSource = useMemo(() => [...allItems, ...declaredItems], [allItems, declaredItems])

  if (dock) {
    // `inline` 就是"这一条住在左栏底部"（展开横排 / 收起只剩「⋯」）——那几枚、以及
    // 「整屏的在前、面板的在后」这一条顺序，单子和理由都写在 rail-footer.ts（用户
    // 11-03 拍顺序）。吸在窗口角上的经典状态栏不走这张单子，照旧全给。挂在这里而不是
    // 左栏调用方，是因为左栏那一档此刻压着别人未提交的活（11-02 现核 `chat/sidebar/index.tsx`
    // 工树 88/61），一行也不许替他签。
    const dockItems = inline ? pickRailFooterItems(dockSource, registry) : dockSource

    return (
      <StatusbarDock
        anchor={dockAnchor}
        className={className}
        inline={inline}
        items={dockItems}
        slots={inline ? railSlots : undefined}
        {...props}
      />
    )
  }

  return (
    <footer
      className={cn(
        'flex h-5 shrink-0 items-stretch justify-between gap-2 border-t border-(--ui-stroke-tertiary) bg-(--ui-sidebar-surface-background) px-1 py-0 text-(--ui-text-tertiary) [-webkit-app-region:no-drag]',
        className
      )}
      data-slot="statusbar"
      {...props}
    >
      {/* `overflow-x-clip` (not `overflow-x-auto`) so a wide status item — for
          example "Connecting…" on a fresh/untitled session — can't paint a
          horizontal scrollbar across the bottom of the window. Items already
          `truncate` their labels, so clipping is the right behavior. */}
      <div className="flex min-w-0 items-stretch gap-0.5 overflow-x-clip">
        {leftItems
          .filter(item => !item.hidden)
          .map(item => (
            <StatusbarItemView item={item} key={`left:${item.id}`} navigate={navigate} />
          ))}
      </div>
      <div className="flex min-w-0 items-stretch gap-0.5 overflow-x-clip">
        {items
          .filter(item => !item.hidden)
          .map(item => (
            <StatusbarItemView item={item} key={`right:${item.id}`} navigate={navigate} />
          ))}
      </div>
    </footer>
  )
}

/**
 * 卡片模式的左下图标条：一格一个图标，排到左栏右沿为止；放不下的收进「⋯」。
 * 宽度是量出来的（ResizeObserver），不是写死的格数——左栏可拖宽（186–300）。
 */
function StatusbarDock({
  anchor,
  className,
  inline = false,
  items,
  slots,
  ...props
}: {
  anchor: 'rail' | 'edge'
  inline?: boolean
  items: readonly StatusbarItem[]
  /** 每一格的声明（icon／labelKey／label）——渲染真消费它，不再只有 id 与顺序。 */
  slots?: Map<string, RailFooterSlot>
} & ComponentProps<'footer'>) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const dockRef = useRef<HTMLElement | null>(null)
  const visible = useMemo(() => items.filter(item => !item.hidden), [items])
  const [fitCount, setFitCount] = useState(visible.length)

  useEffect(() => {
    const element = dockRef.current

    if (!element) {
      return
    }

    const measure = () => {
      const available = element.clientWidth - 4
      setFitCount(dockFitCount(visible.map(dockItemWidth), available))
    }

    measure()

    const observer = new ResizeObserver(measure)
    observer.observe(element)

    return () => observer.disconnect()
  }, [visible])

  const shown = visible.slice(0, Math.min(fitCount, visible.length))
  const overflow = visible.slice(shown.length)

  return (
    <footer
      className={cn('[-webkit-app-region:no-drag]', className)}
      data-dock=""
      data-dock-anchor={anchor}
      data-inline={inline ? '' : undefined}
      data-slot="statusbar"
      ref={dockRef}
      // 尺寸与圆角的唯一真源是 RAIL_STATUS_ITEM_FRAME：这里翻成 CSS 变量，
      // `styles.css` 只取值、不再写死数值。
      style={RAIL_FRAME_VARS}
      {...props}
    >
      {shown.map(item => (
        <StatusbarItemView dock item={item} key={`dock:${item.id}`} navigate={navigate} slot={slots?.get(railSlotKey(item))} />
      ))}
      {overflow.length > 0 ? <DockOverflow items={overflow} label={t.shell.statusbar.more} /> : null}
    </footer>
  )
}

/**
 * 放不下的那几格：先给清单（图标 + 话），带面板的那几格点开就直接是那个面板。
 *
 * 图标一律装进一条 16px 的列里再排话（用户 11-02：「这些图标为什么没有对齐」）。
 * 这一列必须固定：SVG 被 `[&_svg]:size-4` 撑成 16px，而 Codicon 是字体字形、不吃
 * 这条，各家的字形宽度不一样 ⇒ 没有这一列时，每一行的文字起点都不一样，没有图标的
 * 那一行更是直接顶到最左。
 *
 * 读数那一格（跑了多久、版本号）的**数**在 `detail` 里，光留 `label` 就剩一个
 * 孤零零的词挂在菜单上（同一次反馈里的「莫名其妙的 session」）。
 */
function DockOverflow({ items, label }: { items: readonly StatusbarItem[]; label: string }) {
  const navigate = useNavigate()
  const [panelId, setPanelId] = useState<string | null>(null)
  const panel = items.find(item => item.id === panelId)

  return (
    <DropdownMenu
      onOpenChange={open => {
        if (!open) {
          setPanelId(null)
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-label={label}
          data-dock-item=""
          data-variant="action"
          title={label}
          type="button"
        >
          <Codicon name="ellipsis" size="0.875rem" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // 宽度只有一个来源：带面板的那一格，卡片跟着**那一格自己**的口径走（出口是
        // `w-auto`——面板自己 384px；网关是 `w-72`）。这里再压一个 `w-56` 就是第二个来源：
        // 面板多出来那一截被卡片自己的 `overflow-x-hidden` 裁掉——用户 11-07 截图正是
        // 出口那一屏右边被裁（选中的那颗只剩一块蓝底，右边那颗按钮整颗不见了）。
        // 清单那一头照旧 `w-56`（那是一张菜单，不是一块面板）。
        className={cn(panel ? (panel.menuClassName ?? 'w-auto') : 'w-56', panel && 'p-0')}
        side="top"
        sideOffset={6}
      >
        {panel ? (
          typeof panel.menuContent === 'function' ? panel.menuContent(() => setPanelId(null)) : panel.menuContent
        ) : (
          items.map(item => (
            <DropdownMenuItem
              className="items-start gap-2 py-1.5 text-foreground focus:bg-accent [&_svg]:size-4"
              key={item.id}
              onSelect={event => {
                if (item.menuContent) {
                  // 面板留在同一张下拉里，别把它关掉
                  event.preventDefault()
                  setPanelId(item.id)

                  return
                }

                if (item.to) {
                  navigate(item.to)
                }

                if (item.href) {
                  window.open(item.href, '_blank', 'noreferrer')
                }

                item.onSelect?.({ shiftKey: false })
              }}
            >
              <span
                aria-hidden="true"
                className="grid size-4 shrink-0 place-items-center [&_.codicon]:text-[0.875rem]! [&_svg]:size-3.5!"
              >
                {item.icon}
              </span>
              {/*
               * 两行：名字一行、读数一行（用户 11-07 20:5x 拍板）。
               *
               * 以前读数是 `shrink-0`（不许缩），名字是 `min-w-0 flex-1 truncate`
               * （唯一准缩的那一格）⇒ 一句长读数（"needs setup · 3 sidecars not
               * running"，36 个字）把整行吃光，名字被压成一个字母，屏幕上根本看不出
               * 这一行是什么（用户截图里只剩一个"G"）。所以读数另起一行：名字永远
               * 完整，读数自己省略、悬停给全文。
               *
               * 没有读数的行仍是**一行**——那几行（设置／Cron／日程／出口）不长高。
               */}
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate">{typeof item.label === 'string' ? item.label : (item.title ?? item.id)}</span>
                {item.detail ? (
                  <span
                    className="truncate text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)"
                    title={typeof item.detail === 'string' ? item.detail : undefined}
                  >
                    {item.detail}
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const ROUTE_KEYBIND_ACTION: Record<string, string> = {
  '/agents': 'nav.agents',
  '/artifacts': 'nav.artifacts',
  '/cron': 'nav.cron',
  '/diary': 'nav.diary',
  '/knowledge': 'nav.knowledge',
  '/messaging': 'nav.messaging',
  '/settings': 'nav.settings',
  '/skills': 'nav.skills'
}

function StatusbarItemView({
  dock = false,
  item,
  navigate,
  slot
}: {
  dock?: boolean
  item: StatusbarItem
  navigate: ReturnType<typeof useNavigate>
  /** 这一格的声明（只有底栏那条给）：图标／文案／点开方式都以声明为准。 */
  slot?: RailFooterSlot
}) {
  const { t } = useI18n()
  const bindings = useStore($bindings)
  const [menuOpen, setMenuOpen] = useState(false)

  // 名字按**声明**兜底（用户 12-03：「让底栏渲染真正消费声明字段的 icon／labelKey」）：状态栏管道给了 label 就用它的（会话/读数是动态文案），没给才走声明的
  // `labelKey`，再退到 id。
  const slotLabel = slot?.labelKey ? resolveSlotLabel(t, slot.labelKey) : undefined
  const label: ReactNode = item.label ?? slotLabel ?? slot?.labelKey
  // 图标同理：管道给了就用它的（会变：转圈／告警），没给才用声明里那一枚。
  const icon: ReactNode = item.icon ?? (slot?.icon ? <Codicon name={slot.icon} size="0.75rem" /> : null)

  // 图标条里没有文字可读，tooltip 退到 label 那一句；a11y 也用它当名字。
  const tip = item.title ?? (typeof label === 'string' ? label : undefined)
  const targetRoute = item.to ?? slot?.route
  const keybindId = targetRoute ? ROUTE_KEYBIND_ACTION[targetRoute] : undefined
  const shortcutCombo = keybindId ? bindings[keybindId]?.[0] : undefined
  const shortcut = shortcutCombo ? formatCombo(shortcutCombo) : undefined
  const dockLabel = dock ? (tip ?? item.id) : undefined

  const dockAttrs = {
    'data-dock-item': dock ? '' : undefined,
    'data-variant': dock ? (item.variant ?? 'action') : undefined
  }

  const content = (
    <>
      {icon ? (
        dock ? (
          // 图标条里每一格都装进同一条 16px 的列，并把字形钉成 14px（用户 11-03：
          // 「底下的那一行图标也参差不齐、样式不统一」）。两台字形家族量出来的不是一个
          // 大小：lucide 的 SVG 原先被各格写成 12px，codicon 是字体字形、自带 16px 且
          // 只认内联 fontSize——不在这里强制，同一排就会出现两种重量。`!` 是因为
          // Codicon 内部用 style 写 fontSize，普通类压不过它。
          <span
            aria-hidden
            className="grid size-4 shrink-0 place-items-center [&_.codicon]:text-[0.875rem]! [&_svg]:size-3.5!"
          >
            {item.icon}
          </span>
        ) : (
          icon
        )
      ) : null}
      {(label && (!dock || item.variant === 'text')) ? <span className="truncate">{label}</span> : null}
      {(item.detail && (!dock || item.variant === 'text')) ? (
        <span className="truncate text-muted-foreground/80">{item.detail}</span>
      ) : null}
    </>
  )

  if (item.variant === 'menu' && (item.menuContent || (item.menuItems && item.menuItems.length > 0))) {
    // The `Tip` helper can't wrap a menu: its TooltipTrigger needs a DOM child,
    // but DropdownMenu's Root renders no element, so the hover listeners never
    // land on the button and the tooltip silently never shows. Compose the two
    // trigger Slots directly onto the same <button> instead (both asChild), the
    // way profile-switcher.tsx stacks Popover/ContextMenu/Tooltip triggers.
    const trigger = (
      <DropdownMenuTrigger asChild>
        <button
          aria-label={dockLabel}
          className={cn(STATUSBAR_ACTION_CLASS, item.className)}
          disabled={item.disabled}
          title={dock ? tip : undefined}
          type="button"
          {...dockAttrs}
        >
          {content}
        </button>
      </DropdownMenuTrigger>
    )

    return (
      <DropdownMenu onOpenChange={setMenuOpen} open={menuOpen}>
        {item.title ? (
          <TooltipProvider delayDuration={0}>
            <Tooltip>
              <TooltipTrigger asChild>{trigger}</TooltipTrigger>
              <TooltipContent>{item.title}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          trigger
        )}
        <DropdownMenuContent
          align={item.menuAlign ?? 'start'}
          className={cn('w-56', item.menuContent && 'p-0', item.menuClassName)}
          side="top"
          sideOffset={8}
        >
          {item.menuContent
            ? typeof item.menuContent === 'function'
              ? item.menuContent(() => setMenuOpen(false))
              : item.menuContent
            : (item.menuItems ?? [])
                .filter(menuItem => !menuItem.hidden)
                .map(menuItem => (
                  <DropdownMenuItem
                    className={cn('gap-2 text-foreground focus:bg-accent [&_svg]:size-4', menuItem.className)}
                    disabled={menuItem.disabled}
                    key={menuItem.id}
                    onSelect={() => {
                      if (menuItem.to) {
                        navigate(menuItem.to)
                      }

                      menuItem.onSelect?.()
                    }}
                  >
                    {menuItem.href ? (
                      <a
                        className="inline-flex w-full items-center gap-2"
                        href={menuItem.href}
                        rel="noreferrer"
                        target="_blank"
                      >
                        {menuItem.icon}
                        <span className="truncate">{menuItem.label}</span>
                      </a>
                    ) : (
                      <>
                        {menuItem.icon}
                        <span className="truncate">{menuItem.label}</span>
                      </>
                    )}
                  </DropdownMenuItem>
                ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  if (item.variant === 'text' && !item.onSelect && !item.to && !item.href) {
    return (
      <Tip label={item.title}>
        <div
          className={cn(
            'inline-flex h-full items-center gap-1 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary)',
            item.className
          )}
          {...dockAttrs}
        >
          {content}
        </div>
      </Tip>
    )
  }

  if (item.href || item.variant === 'link') {
    return (
      <Tip label={tip}>
        <a
          aria-label={dockLabel}
          className={cn(STATUSBAR_ACTION_CLASS, item.className)}
          href={item.href}
          rel="noreferrer"
          target="_blank"
          title={dock ? tip : undefined}
          {...dockAttrs}
        >
          {content}
        </a>
      </Tip>
    )
  }

  return (
    <Tip label={tip} shortcut={shortcut}>
      <button
        aria-label={dockLabel}
        className={cn(STATUSBAR_ACTION_CLASS, item.className)}
        disabled={item.disabled}
        onClick={event => {
          // 落点：管道给了 `to` 就用它；没给就退回这一格的声明（`slot.route`）——
          // 插件贡献上来的格子只带声明、不带点击闭包（用户 12-09：点开去哪由路由说），
          // 此前这种格子点了没反应。
          const target = item.to ?? slot?.route

          if (target) {
            navigate(target)
          }

          item.onSelect?.({ shiftKey: event.shiftKey })
        }}
        title={dock ? tip : undefined}
        type="button"
        {...dockAttrs}
      >
        {content}
      </button>
    </Tip>
  )
}
