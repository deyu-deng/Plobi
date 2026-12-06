/**
 * 工作区那枚「宿主自带状态」的页签脸：评审（`review`）。
 *
 * 为什么要这一层：`app/views.ts` 的 `VIEW_RENDERERS` 里那张表是
 * `ComponentType<any>`——按声明渲染那一刻**不带 props**（`desktop-controller`
 * 里就是 `<Renderer />`）。知识库、日程那种页面自己会取状态，所以无所谓；但
 * `ReviewPane` 要一个 `key`（换 agent 换 cwd 就重挂，否则 diff 会串台），
 * 还要一道「没有 cwd 就别渲染」的闸。
 *
 * 所以这一格包一层薄壳：**状态从哪儿来由宿主说了算，插件只声明"这一格在
 * 不在"**。声明在 `plugins/plobi-review` 的 `plugin.yaml` 里（`view: review`），
 * 关掉插件那一格就整格消失。
 */
import { useStore } from '@nanostores/react'

import { ReviewPane } from '@/app/right-sidebar/review'
import { $agentCwd } from '@/store/session'

/** 评审页签：没有 cwd 就没有可评审的仓，直接不渲染（与门控同一口径）。 */
export function ReviewTabFace() {
  const agentCwd = useStore($agentCwd)

  if (!agentCwd.trim()) {
    return null
  }

  // `key` 跟着 cwd 走：换一个 agent 就是另一个仓，diff 与选中文件都得重来。
  return <ReviewPane embedded key={agentCwd} />
}
