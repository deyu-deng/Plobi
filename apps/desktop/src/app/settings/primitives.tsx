import type { ReactNode } from 'react'

import { PageLoader } from '@/components/page-loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import type { IconComponent } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { PAGE_INSET_X } from '../layout-constants'

export function SettingsContent({ children }: { children: ReactNode }) {
  return (
    <section className="min-h-0 flex-1 overflow-hidden">
      {/* 正文尺收到 820px 居中（Qoder 实测 `max-w-[820px]`）：设置是一行一行的读物流，
          跟着窗口铺到 1200px 时"标题—控件"之间那条空档会宽到看不出是一对。
          尺收在内容这一层，不靠压窄右边那张白卡（那张卡是贴边的，不是浮在中间的）。 */}
      <div
        className={cn(
          'mx-auto h-full min-h-0 w-full max-w-[var(--dl-measure-page)] overflow-y-auto pb-20 pt-5',
          PAGE_INSET_X
        )}
      >
        {children}
      </div>
    </section>
  )
}

/**
 * 一屏一段抬头（用户 12-07：设置里有的那一格写了「这一屏是什么」，有的一进去就是一张卡，
 * 得自己猜这堆开关归谁管）。
 *
 * 规格统一成这一种：**标题一行 + 一句人话**。标题是这一格的名字（与左导航那一格同一个词，
 * 不再另取花名），说明只讲"这里能改什么、改完影响谁"，不写"请在此配置"这类空话。
 * 组抬头（`SettingsGroup` 的 title/description）继续管"卡里这几行是什么"——两层各管一层，
 * 单组的那一屏把原来组抬头上的那句话搬到这一层来，不再重复写两遍。
 */
export function SettingsPageHeader({
  action,
  description,
  title
}: {
  /** 抬头右侧的徽标／按钮位（如信源那枚条数）。 */
  action?: ReactNode
  /** 一句人话；确实没有可说的就整行不画，不拿空字符串占位。 */
  description?: ReactNode
  title: ReactNode
}) {
  const caption = 'text-[length:var(--conversation-caption-font-size)] leading-[var(--dl-leading-row-desc)]'

  return (
    <header className="flex flex-col gap-1 px-1 pb-1" data-slot="settings-page-header">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h1 className="truncate text-[length:var(--conversation-text-font-size)] font-medium text-foreground">
          {title}
        </h1>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {description ? <p className={cn('text-(--ui-text-tertiary)', caption)}>{description}</p> : null}
    </header>
  )
}

export function Pill({ tone = 'muted', children }: { tone?: 'muted' | 'primary'; children: ReactNode }) {
  return <Badge variant={tone === 'primary' ? 'default' : 'muted'}>{children}</Badge>
}

/** Provider card status badge — the shared five-state visual for all three provider
 *  pillars (desktop quota / API key / OAuth). `ok` mirrors the onboarding "connected"
 *  chip; `unusable` warns in destructive tone; `configuring` / `connecting` are the
 *  transient amber states; `disabled` is the flat grey of a leg the hub cannot serve. */
export function ProviderStatusBadge({
  children,
  className,
  state = 'ok',
  title
}: {
  children: ReactNode
  className?: string
  state?: 'ok' | 'unusable' | 'configuring' | 'connecting' | 'disabled'
  title?: string
}) {
  const dot =
    state === 'ok'
      ? 'bg-primary'
      : state === 'unusable'
        ? 'bg-destructive'
        : state === 'disabled'
          ? 'bg-muted-foreground'
          : 'bg-warning'

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[0.68rem] font-medium leading-4',
        state === 'ok' && 'bg-primary/10 text-primary',
        state === 'unusable' && 'bg-destructive/10 text-destructive',
        (state === 'configuring' || state === 'connecting') && 'bg-warning/10 text-warning',
        state === 'disabled' && 'bg-muted text-muted-foreground',
        className
      )}
      title={title}
    >
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dot)} />
      {children}
    </span>
  )
}

/**
 * 一组一张卡（用户 11-02 拍「外壳 + 设置」，形状照 Qoder 实测搬：卡 + 44px 组抬头 +
 * 行与行之间**虚线**分隔，末行不带）。组名不再画中黑体 + 图标那一行——它是"这一堆是什么"，
 * 不是标题，所以 12px 常规体、tertiary 色。
 *
 * 卡面几何不在这里写：`.dl-card` 那一份（8px squircle + 1px 发丝边 + 同一支阴影），
 * 与浮层外壳、主窗口那两张卡同源。
 */
export function SettingsGroup({
  action,
  children,
  description,
  title,
  tone = 'default'
}: {
  action?: ReactNode
  children: ReactNode
  description?: ReactNode
  /** 不给组名就只剩一张卡（有些屏本来就没有第二个组名可叫）。 */
  title?: ReactNode
  /**
   * 调性。`danger` 只给「危险区」这一类整块动作入口用：底色与描边换成破坏色，
   * **几何仍然是卡面令牌那一份**（圆角 / 发丝边 / 阴影不改），所以危险区卡
   * 与同屏其余卡是一个尺寸。此前卸载区自己拼了 `rounded-xl border
   * border-destructive/30 bg-destructive/5`，圆角 12px、无阴影，是全设置页唯一
   * 一张跟别人不一样大的卡。
   */
  tone?: 'default' | 'danger'
}) {
  const caption = 'text-[length:var(--conversation-caption-font-size)] leading-[var(--dl-leading-row-desc)]'

  return (
    <section className="mt-4 first:mt-0">
      {(title || description || action) && (
        <header className={cn('flex items-end justify-between gap-3 px-1', title || description ? 'min-h-8' : 'min-h-6')}>
          <div className="min-w-0">
            {title && <h2 className={cn('truncate font-normal text-(--ui-text-tertiary)', caption)}>{title}</h2>}
            {description && <p className={cn('mt-0.5 text-(--ui-text-tertiary)', caption)}>{description}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      <div
        className={cn(
          'dl-card px-4',
          // 卡面令牌定义在 @layer components 里，工具类才翻得动底色与描边（圆角/阴影不动）。
          tone === 'danger' && 'border-destructive/30 bg-destructive/5',
          (title || description || action) && 'mt-2'
        )}
      >
        {/* 虚线分隔不写在这里：判据落在"行"自己身上（`.dl-card [data-slot=settings-row]` 那条
            CSS），这样通用渲染器、骨架屏、自带 grid 包层的屏都不用为了加分隔线重排缩进。 */}
        <div className="flex flex-col">{children}</div>
      </div>
    </section>
  )
}

export function SectionHeading({ icon: Icon, title, meta }: { icon: IconComponent; title: string; meta?: string }) {
  return (
    <div className="mb-2.5 flex items-center gap-2 pt-2 text-[length:var(--conversation-text-font-size)] font-medium">
      <Icon className="size-4 text-muted-foreground" />
      <span>{title}</span>
      {meta && <Pill>{meta}</Pill>}
    </div>
  )
}

export function NavLink({
  icon: Icon,
  label,
  active,
  onClick
}: {
  icon: IconComponent
  label: string
  active: boolean
  onClick: () => void
}) {
  return (
    <Button
      className={cn(
        'flex min-h-7 w-full justify-start gap-2 rounded-md px-2 text-left text-[length:var(--conversation-text-font-size)] transition',
        active
          ? 'bg-(--ui-bg-tertiary) text-foreground'
          : 'text-(--ui-text-secondary) hover:bg-(--chrome-action-hover) hover:text-foreground'
      )}
      onClick={onClick}
      size="sm"
      type="button"
      variant="ghost"
    >
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </Button>
  )
}

export function ListRow({
  title,
  icon,
  description,
  hint,
  action,
  below,
  onActivate,
  expanded,
  wide = false
}: {
  title: ReactNode
  /**
   * 卡片语法的第一格（`Docs/specs/settings-card-system.md` §1）：名字左边那颗图标。
   * **间距归原语，不归调用方**——`gap-2` 与 `shrink-0` 由这里保证，调用方只递节点。
   * 不传就等于不存在，其余设置页一个字不变。
   */
  icon?: ReactNode
  description?: ReactNode
  hint?: ReactNode
  action?: ReactNode
  below?: ReactNode
  /**
   * 给整行标题加"点开"这一层（`WP-SOURCE-SURFACE`：一条信源一行，行上只留一颗开关，
   * 其余信息收进点开的抽屉）。**不传就等于不存在**——其余设置页一个字不变。
   * `expanded` 只管 `aria-expanded` 与那个尖角，画法由调用方决定。
   */
  expanded?: boolean
  onActivate?: () => void
  wide?: boolean
}) {
  const heading = (
    <div className="text-[length:var(--conversation-text-font-size)] leading-[var(--dl-leading-row-title)] font-medium text-foreground">
      {title}
    </div>
  )

  const label = (
    <div className="min-w-0">
      {onActivate ? (
        <button
          aria-expanded={expanded ?? false}
          className="-mx-1 flex w-[calc(100%+0.5rem)] items-start gap-1 rounded-md px-1 text-left row-hover"
          onClick={onActivate}
          type="button"
        >
          {heading}
          <DisclosureCaret className="mt-1 size-3.5 shrink-0 text-(--ui-text-tertiary)" open={expanded ?? false} />
        </button>
      ) : (
        heading
      )}
      {description && (
        <div className="mt-1 text-[length:var(--conversation-caption-font-size)] leading-[var(--dl-leading-row-desc)] text-(--ui-text-tertiary)">
          {description}
        </div>
      )}
      {hint && <div className="mt-1 block font-mono text-[0.68rem] text-muted-foreground/45">{hint}</div>}
      {below}
    </div>
  )

  return (
    // Container-queried, not viewport-queried: the label/control split keys on
    // the row's own pane width, so a narrow detail column (messaging, split
    // views) stacks instead of squishing the label against the control.
    //
    // 控件那一列改成 `auto`（Qoder 实测：控件靠右、不预留一条固定宽）。以前那条
    // `minmax(15rem,22rem)` 让一颗开关后面拖着 240px 空白，一行读起来是断的。
    <div className="@container" data-slot="settings-row">
      <div
        className={cn(
          'grid gap-3 py-[var(--dl-row-pad-y)]',
          !wide && '@2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-center'
        )}
      >
        {icon ? (
          <div className="flex min-w-0 items-start gap-2">
            <span className="shrink-0">{icon}</span>
            {label}
          </div>
        ) : (
          label
        )}
        {action && <div className={cn('min-w-0', !wide && '@2xl:justify-self-end')}>{action}</div>}
      </div>
    </div>
  )
}

export function LoadingState({ label }: { label: string }) {
  return <PageLoader label={label} />
}

// Canonical implementation lives in components/ui; re-exported so the many
// settings call sites keep their import path.
export { EmptyState } from '@/components/ui/empty-state'
