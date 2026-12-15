import type { FC } from 'react'
import { Fragment, useMemo } from 'react'

import { DirectiveContent } from '@/components/assistant-ui/directive-text'
import { UserMessageText } from '@/components/assistant-ui/thread/user-message-text'
import { quoteTextFor } from '@/store/quote'

// 引用块原位（裁定 2026-12-03）：发出去的那一版正文里还带着 chip（`@quote:`、
// `@file:` …），底座把它原样存进 `messages.rich_body`。这里按**用户摆的位置**
// 把 chip 一个个就地渲染出来——不再像原来那样，只要引用了东西就统统摞到正文上面。
//
// 只有引用（`@quote:`）需要自己渲染：DTO 里没有它被引的原文，得靠 `quotes`
// （`reply_to` 查出来的预览）配回来。其余 chip 继续交给 DirectiveContent，
// 跟输入框里那枚长得一样。

const RICH_REF_RE = /@(file|folder|url|image|tool|line|page|section|terminal|session|quote):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g

type RichRun =
  | { kind: 'text'; text: string }
  | { kind: 'quote'; id: string }

/** chip 的值可能被反引号/单双引号裹着（跟 composer 的写盘形态一致）。 */
function chipValue(raw: string): string {
  return raw.replace(/^[`"']/, '').replace(/[`"']$/, '').trim()
}

/** 富文本正文 ⇒ 一段段「文字 / 引用」。顺序就是用户敲的顺序。 */
export function splitRichBody(text: string): RichRun[] {
  const runs: RichRun[] = []
  let cursor = 0

  for (const match of text.matchAll(RICH_REF_RE)) {
    const start = match.index ?? 0

    if (start > cursor) {
      runs.push({ kind: 'text', text: text.slice(cursor, start) })
    }

    if (match[1] === 'quote') {
      runs.push({ kind: 'quote', id: chipValue(match[2] ?? '') })
    } else {
      runs.push({ kind: 'text', text: match[0] })
    }

    cursor = start + match[0].length
  }

  if (cursor < text.length) {
    runs.push({ kind: 'text', text: text.slice(cursor) })
  }

  return runs
}

const InlineQuote: FC<{ text: string }> = ({ text }) => (
  <span
    className="mx-0.5 my-0.5 inline-block max-w-full border-l-2 border-(--ui-stroke-tertiary) pl-2 align-middle text-[0.75rem] leading-5 text-(--ui-text-tertiary)"
    data-slot="aui_message-quote"
  >
    <span className="line-clamp-2">{text}</span>
  </span>
)

interface UserRichBodyProps {
  /** 带 chip 的那一版正文（`messages.rich_body`）。 */
  text: string
  /** `reply_to` 指向的那几条的预览，用来把 `@quote:<id>` 还原成人看得懂的话。 */
  quotes?: { id: string; text: string }[]
  className?: string
}

export const UserRichBody: FC<UserRichBodyProps> = ({ className, quotes, text }) => {
  const runs = useMemo(() => splitRichBody(text), [text])
  const quoteById = useMemo(() => new Map((quotes ?? []).map(q => [q.id, q.text])), [quotes])

  return (
    // 跟 UserMessageText 的正文层同一套换行口径：段落还是用户敲的那样。
    <span className={className} data-slot="aui_user-rich-body">
      {runs.map((run, index) =>
        run.kind === 'quote' ? (
          <InlineQuote key={`quote-${index}`} text={quoteById.get(run.id) ?? quoteTextFor(run.id) ?? '（引用的那一段）'} />
        ) : run.text.includes('```') ? (
          // 围栏代码块还得走原来那条渲染管线（chip 在里面照旧解析）。
          <UserMessageText className="wrap-anywhere" key={`fence-${index}`} text={run.text} />
        ) : (
          <Fragment key={`text-${index}`}>
            <DirectiveContent text={run.text} />
          </Fragment>
        )
      )}
    </span>
  )
}
