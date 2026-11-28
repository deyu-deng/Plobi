import { atom } from 'nanostores'

import { HOME_ROUTE } from '@/app/routes'

/**
 * 「刚打开的那个聊天界面」的记忆（用户 11-28 23:0x：「从首席进入知识库，或或者是
 * 其他左栏的组件，再退出后应该要留在首席这一页，而不是返回指挥」）。
 *
 * **病根**：那些页左上角那枚退出键一律 `navigate(HOME_ROUTE)` ⇒ 不管你从哪进来，
 * 退出都把你送回指挥那一面。你在某个首席（L2）那一屏点进知识库，退出却被丢回指挥
 * ⇒ 像是"换了个人"。
 *
 * **为什么是"聊天界面"而不是"上一个路径"**：左栏那些页之间还能互相跳（知识库 →
 * 日记 → 能力），若只记上一个路径，从日记退出会落到知识库——那不是用户要的。
 * 用户要的是**回到你刚才在跟谁说话那一面**（指挥 `/`，或某个首席 `/agent/:id`）。
 *
 * 覆写型浮层（设置／命令中心／名册／星图／日程）**不用这一份**：它们自己记得
 * 底下那一页（`app/shell/hooks/use-overlay-routing.ts` 的 `returnPathRef`），
 * 关闭时回到被盖住的那一页——那是另一条规矩，不混。
 */
export const $lastChatSurfacePath = atom<string>(HOME_ROUTE)

/** 记下"刚刚打开的那个聊天界面"。空路径不记（那不是一处可回的地方）。 */
export function rememberChatSurface(path: string): void {
  const trimmed = (path || '').trim()

  if (trimmed) {
    $lastChatSurfacePath.set(trimmed)
  }
}

/** 退出键该去的地方；什么都没记过就回指挥那一面（冷启动直接开在知识库的那种）。 */
export function chatSurfaceReturnPath(): string {
  return $lastChatSurfacePath.get() || HOME_ROUTE
}
