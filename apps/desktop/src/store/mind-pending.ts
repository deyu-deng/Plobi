import { atom, computed } from 'nanostores'

/**
 * 待确认（写进脑之前要点的那一下）的屏幕侧状态 —— `WP-MIND-PENDING-VISIBLE`。
 *
 * 后端是唯一真源（`plobi/mind/pending_api.py` → `/api/memory/pending`）；这里只是渲染缓存，
 * 任何动作都走服务器返回的答案往回写，不做「先乐观改本地」。
 *
 * 为什么要有这颗 store：摘要每天进闸、六小时 TTL 作废，而那一问过去只有 CLI 看得见
 * （这台现核：count 7 / expired 6）。看不见＝永远不会被点头。
 */

/** 一条打算写进脑的具体内容（WP-MIND-PENDING-CONTENT）：不是文件名，是正文。 */
export interface MindPendingChange {
  path: string
  mode: string
  content: string
}

export interface MindPendingItem {
  id: string
  kind: string
  paths: string[]
  summary: string
  created_at?: number | string
  expired: boolean
  /** 这张纸属于哪个 Agent（L0 改写才有；屏幕上要说得出来）。 */
  agent?: string
  /** mind_plan 才有；其余两类走 summary，形状不变。 */
  changes?: MindPendingChange[]
}

/** 还没被指挥起草过的评论（复用 lesson_write 起草候选，草稿不自动生效）。 */
export interface MindPendingFeedback {
  pending_id: string
  feedback_id: string
  comment: string
  /** 待批记录的分类（mind_plan / memory / …）。 */
  kind?: string
  /** 这张纸指向的第一个对象；读不出时为空串。 */
  path: string
}

export interface MindPendingState {
  items: MindPendingItem[]
  count: number
  expired_count: number
  /** 闸开没开（memory.mind_write_approval）——屏幕上要说真话，别假装能批 */
  gate: boolean
  /** 自动档（memory.mind_write_auto_approve）：开着时这一屏通常是空的，那是正常 */
  auto: boolean
  /** 未起草的评论：等指挥那一轮读到后复用 lesson_write 起草候选。 */
  pending_feedback?: MindPendingFeedback[]
  message?: string
  ok?: boolean
}

const EMPTY: MindPendingState = { items: [], count: 0, expired_count: 0, gate: true, auto: false }

export const $mindPending = atom<MindPendingState>(EMPTY)
export const $mindPendingOpen = atom(false)

/** 只数还批得动的：过期那张点下去也不会落盘，把它们算进角标＝让人去点一个死东西。 */
export const $mindPendingCount = computed($mindPending, state =>
  state.items.filter(item => !item.expired).length
)
export const $mindPendingExpiredCount = computed($mindPending, state => state.expired_count)

async function call(path: string, method?: 'POST'): Promise<MindPendingState> {
  return window.plobiDesktop.api<MindPendingState>(method ? { path, method } : { path })
}

export async function refreshMindPending(): Promise<MindPendingState> {
  try {
    let state = await call('/api/memory/pending')

    // 过期纸先归档再清掉（后端 prune 会先抄一份），否则它们会在角标/面板上冒充"等你点头"。
    // 只在真有过期时调一次，失败不影响主流程（下一轮再试）。
    if ((state.expired_count ?? 0) > 0) {
      try {
        state = await call('/api/memory/pending/prune', 'POST')
      } catch {
        // 清不动就照实显示（过期那条仍会带 expired 标）
      }
    }

    $mindPending.set({ ...EMPTY, ...state })

    return state
  } catch {
    // 读不到就当没有：这一颗角标不该因为后端一时不在线而变成谎话
    $mindPending.set(EMPTY)

    return EMPTY
  }
}

export async function actOnMindPending(id: string, verb: 'approve' | 'reject'): Promise<MindPendingState> {
  const state = await call(`/api/memory/pending/${encodeURIComponent(id)}/${verb}`, 'POST')
  $mindPending.set({ ...EMPTY, ...state })

  return state
}

/** 三态的第三态：评论原话入账，不改票状态、不放行写入。 */
export async function commentOnMindPending(id: string, comment: string): Promise<MindPendingState> {
  const state = await window.plobiDesktop.api<MindPendingState>({
    body: { comment },
    method: 'POST',
    path: `/api/memory/pending/${encodeURIComponent(id)}/comment`
  })

  $mindPending.set({ ...EMPTY, ...state })

  return state
}

export function setMindPendingOpen(open: boolean): void {
  $mindPendingOpen.set(open)
}
