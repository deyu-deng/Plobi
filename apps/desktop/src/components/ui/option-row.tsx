import * as React from 'react'

import { cn } from '@/lib/utils'

/**
 * 一枚「选项行」：整行可点的粗粒度选择项（图标 + 标题 + 一句话，如卸载三选一）。
 *
 * 为什么放在 `components/ui` 而不是设置正文卡那套原语里：它的圆角与描边是**控件边界**，
 * 不是内容卡壳 —— 与 `dialog` / `dropdown-menu` 同类（见裁定 242 的豁免段）。裁定 242
 * 要求「卡面只有三套原语」，但一枚可点选的选项不是卡，把它塞进 `SettingsGroup` 只会
 * 让交互变形（现在是整行点，塞进行原语就只剩标题可点）。
 *
 * 样式只在这里写一次：此前卸载区自己拼了 `rounded-lg border border-border/60
 * bg-background/40` + 手工 hover，别处要再来一枚同样的选项行就只能复制。
 */
interface OptionRowProps extends React.ComponentProps<'button'> {
  /** `danger` 用于破坏性选项：悬停时描边与底色转向破坏色。 */
  tone?: 'default' | 'danger'
}

function OptionRow({ className, tone = 'default', type = 'button', ...props }: OptionRowProps) {
  return (
    <button
      className={cn(
        'flex items-start gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-left transition',
        tone === 'danger'
          ? 'hover:border-destructive/40 hover:bg-destructive/5'
          : 'hover:border-border hover:bg-muted/40',
        className
      )}
      data-slot="option-row"
      type={type}
      {...props}
    />
  )
}

export { OptionRow }
