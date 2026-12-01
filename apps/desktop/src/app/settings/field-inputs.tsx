import type { KeyboardEvent } from 'react'
import { useEffect, useState } from 'react'

import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

import { CONTROL_TEXT } from './constants'

/**
 * 带草稿的输入框（2026-12-01 修 bug，裁定 241 §bug）。
 *
 * 通用渲染器原来把 `value` 直接喂给受控控件、每个按键就 `onChange` 规范化一次 ——
 * 中间态被当场抹掉，于是：
 *   · 逗号分隔的列表（`list`）永远**打不出第二项**：敲下 `,` 就被 split+filter 掉；
 *   · JSON（`object`）**打不进第一个字符**：`{` 不合法 ⇒ keep last valid ⇒ 值被冲回旧文本；
 *   · 数字想打负号/小数点：`-`、`1.` 当场 Number 成 NaN ⇒ 不提交 ⇒ 光标内容被还原。
 *
 * 修法是把「中间态」留在控件里，**提交发生在离开这一格或按回车时**。三种类型共用这一件，
 * 于是加一格新设置仍然不用写控件。
 */
interface DraftFieldProps {
  value: string
  onCommit: (raw: string) => void
  multiline?: boolean
  placeholder?: string
  className?: string
  spellCheck?: boolean
}

function useDraft(value: string): [string, (next: string) => void, () => void] {
  const [draft, setDraft] = useState(value)

  // 外部值变了（保存回来、切段、切换 profile）就以外部为准。
  useEffect(() => {
    setDraft(value)
  }, [value])

  return [draft, setDraft, () => setDraft(value)]
}

/** 单行/多行的草稿输入。`onCommit` 只在失焦或回车时调用一次。 */
export function DraftInput({ value, onCommit, multiline, placeholder, className, spellCheck }: DraftFieldProps) {
  const [draft, setDraft, reset] = useDraft(value)
  const commit = () => onCommit(draft)

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      reset()
      onCommit(value)

      return
    }

    if (!multiline && event.key === 'Enter') {
      event.currentTarget.blur()
    }
  }

  if (multiline) {
    return (
      <Textarea
        className={cn('min-h-28 resize-y bg-background font-mono', CONTROL_TEXT, className)}
        onBlur={commit}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        spellCheck={spellCheck}
        value={draft}
      />
    )
  }

  return (
    <Input
      className={cn(CONTROL_TEXT, className)}
      onBlur={commit}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      type="text"
      value={draft}
    />
  )
}
