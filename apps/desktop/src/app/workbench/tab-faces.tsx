/**
 * 工作区那几枚「宿主自带状态」的页签脸：评审（`review`）与笔记（`notes`）。
 *
 * 为什么要这一层：`app/views.ts` 的 `VIEW_RENDERERS` 里那张表是
 * `ComponentType<any>`——按声明渲染那一刻**不带 props**（`desktop-controller`
 * 里就是 `<Renderer />`）。知识库、日程那种页面自己会取状态，所以无所谓；但
 * `ReviewPane` 要一个 `key`（换 agent 换 cwd 就重挂，否则 diff 会串台），
 * `AgentNotesList` 更要一个 `agentId`（笔记是按 Agent 归属的投影）。
 *
 * 所以这两格各包一层薄壳：**状态从哪儿来由宿主说了算，插件只声明"这一格在
 * 不在"**。声明分别在各插件的 `plugin.yaml` 里（`review` 在 `plugins/plobi-review`，
 * `notes` 与侧栏那枚「知识库」同属 `plugins/plobi-knowledge`，`view: notes`），
 * 关掉插件那几格就整格消失。
 */
import { useStore } from '@nanostores/react'

import { AgentNotesList } from '@/app/chat/right-rail/notes-list'
import { ReviewPane } from '@/app/right-sidebar/review'
import { useActiveAgentId } from '@/store/agent-scope'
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

/**
 * 笔记页签：笔记是**按 Agent 归属的投影**，没有 Agent（指挥 / 裸聊）就没有可列的
 * 那一摞——直接不渲染（与 `desktop-controller` 里原来的 `activeAgentId ? … : null`
 * 同一口径）。
 *
 * `key` 跟着 agentId 走：换一个 Agent 就换一份笔记，列表与空态计数都得重新取。
 */
export function NotesTabFace() {
  const agentId = useActiveAgentId()

  if (!agentId) {
    return null
  }

  return <AgentNotesList agentId={agentId} key={agentId} />
}
