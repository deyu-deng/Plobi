import type { ReactNode } from 'react'

import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

import { ConnectionControl } from './connection-control'
import { EntityAvatar } from './entity-avatar'
import { ListRow } from './primitives'

/**
 * 配置卡的共用外壳（用户 2026-11-08：「Providers 三个 Tab 得是一套语法……卡片全部统一成
 * Sources 那一屏的样子，最好能复用一个组件」）。
 *
 * 一张卡只有五格（`Docs/specs/settings-card-system.md` §1）：图标／名字／一行简介／右侧
 * **一颗**控件／藏在控件上的详情。三屏（Accounts / API keys / Subscriptions）与插件/信源
 * 都 import 它；能力（Capabilities）左侧列表则复用它的 `compact` 模式（保留统一的卡面令牌
 * 卡片容器、圆角边框与选中高亮，省去大头像以在一屏容纳更多行）。
 */
export interface ConfigCardProps {
  /** 产品自己的名字（不是我们的叫法）。 */
  name: string
  /** 一行简介：「这是什么」。截断成一行，不写机制。 */
  description?: ReactNode
  /** 第一格图标的退路：名字首字母。`compact` 模式下可省略。 */
  monogram?: string
  /** 交给调用方自己画第一格（订阅那屏有自己的品牌表：`QuotaAppIcon`）。 */
  avatar?: ReactNode
  /** 品牌字形（来自各屏自己的品牌表）。没有就落 monogram。 */
  glyph?: ReactNode
  /** 品牌色：给了就 16% 底染。 */
  color?: string
  /** 官方标志 / favicon URL：给了就只画它。 */
  iconUrl?: string
  /** 右侧控件的形状，由状态决定。 */
  mode?: 'configure' | 'toggle' | 'pending' | 'none'
  /** 开关是否打开——只有此刻真能用才许 true（用户 11-08 的真值不变量）。 */
  checked?: boolean
  /** 请求在飞：此刻按不动。不用于「它坏了」。 */
  busy?: boolean
  /** 控件不可操作（例如全局已关闭的能力项）。 */
  disabled?: boolean
  /** 坏了才红点（配过但此刻不能服务）。 */
  error?: boolean
  /** 红点的原因，只进 tooltip，不上正文。 */
  errorTitle?: string
  /** 加号那颗的可达名字。 */
  configureLabel?: string
  /** 开关那颗的可达名字。 */
  toggleLabel?: string
  /** 加号的稳定测试挂钩（屏上不靠它）。 */
  configureTestId?: string
  onConfigure?: () => void
  onToggle?: (next: boolean) => void
  /** 点开的那一层是否打开（尖角与 aria-expanded 由原语画）。 */
  expanded?: boolean
  /** 整行可点时的动作（键盘与指针走同一条路）。 */
  onActivate?: () => void
  /** 点开后的内容，或坏了时那一小行原因。 */
  below?: ReactNode
  /** 名字旁的一行提示（语气不进正文，由调用方决定）。 */
  hint?: ReactNode
  /** 右侧主控件旁的可选辅助矢量图标按钮（如插件更新按钮，悬浮显示文字说明）。 */
  trailingAction?: ReactNode
  /** 紧凑模式：用于左列表 + 右详情页，共用卡面令牌视觉语言但省去大头像。 */
  compact?: boolean
  /** 紧凑模式下的选中态（联动右侧详情）。 */
  selected?: boolean
  /** 紧凑模式下的点击选中回调。 */
  onSelect?: () => void
  /** 紧凑模式下的小徽标（如工具数量）。 */
  meta?: ReactNode
  /** 紧凑模式下可选的自定义右侧控件（如 MCP 开关）。 */
  customControl?: ReactNode
  rowId?: string
  testId?: string
}

export function ConfigCard({
  avatar,
  below,
  busy = false,
  checked = false,
  color,
  compact = false,
  configureLabel = '',
  configureTestId,
  customControl,
  description,
  disabled = false,
  error = false,
  errorTitle,
  expanded = false,
  glyph,
  hint,
  iconUrl,
  meta,
  mode = 'toggle',
  monogram = '',
  name,
  onActivate,
  onConfigure,
  onSelect,
  onToggle,
  rowId,
  selected = false,
  testId,
  toggleLabel = '',
  trailingAction
}: ConfigCardProps) {
  if (compact) {
    const resolvedToggleLabel = toggleLabel || name

    return (
      <div
        className={cn(
          'dl-card group/row flex w-full shrink-0 items-center gap-2 px-2.5 py-2 transition-[box-shadow,border-color,background-color] duration-150',
          selected
            ? 'border-(--ui-accent)/45 bg-(--ui-row-active-background) text-foreground ring-1 ring-(--ui-accent)/20'
            : 'text-(--ui-text-secondary) hover:text-foreground'
        )}
        data-selected={selected ? 'true' : undefined}
        data-slot="config-card-compact"
        data-testid={testId}
        id={rowId}
      >
        <button
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          onClick={onSelect ?? onActivate}
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                'block truncate text-[length:var(--conversation-text-font-size)] leading-tight',
                checked || mode === 'none'
                  ? 'font-medium text-foreground'
                  : 'font-normal text-muted-foreground/70'
              )}
            >
              {name}
            </span>
            {description != null && (
              <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[length:var(--conversation-caption-font-size)] leading-tight text-(--ui-text-tertiary)">
                {typeof description === 'string' ? <span className="truncate">{description}</span> : description}
              </span>
            )}
          </span>
          {meta != null && (
            <span className="shrink-0 rounded bg-(--ui-bg-quinary) px-1.5 py-0.5 text-[0.62rem] tabular-nums leading-3.5 text-(--ui-text-tertiary)">
              {meta}
            </span>
          )}
        </button>
        {trailingAction ? <span className="inline-flex shrink-0 items-center gap-1">{trailingAction}</span> : null}
        {customControl ??
          (mode === 'toggle' && onToggle ? (
            <Switch
              aria-label={resolvedToggleLabel}
              checked={checked}
              className={cn(
                'shrink-0',
                disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer',
                !checked && 'opacity-60'
              )}
              disabled={busy || disabled}
              onCheckedChange={onToggle}
              size="xs"
              title={resolvedToggleLabel}
            />
          ) : null)}
      </div>
    )
  }

  const control = (
    <ConnectionControl
      busy={busy}
      checked={checked}
      configureLabel={configureLabel}
      configureTestId={configureTestId}
      error={error}
      errorTitle={errorTitle}
      mode={mode}
      onConfigure={onConfigure}
      onToggle={onToggle}
      toggleLabel={toggleLabel}
    />
  )

  return (
    <ListRow
      action={
        trailingAction ? (
          <span className="inline-flex items-center gap-1.5">
            {trailingAction}
            {control}
          </span>
        ) : (
          control
        )
      }
      below={below}
      description={description}
      expanded={expanded}
      hint={hint}
      icon={avatar ?? (
        <EntityAvatar
          color={color}
          glyph={glyph}
          iconUrl={iconUrl}
          monogram={monogram}
          testId={testId ? `${testId}-icon` : undefined}
        />
      )}
      onActivate={onActivate}
      title={name}
    />
  )
}
