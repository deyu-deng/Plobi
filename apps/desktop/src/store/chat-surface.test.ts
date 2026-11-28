import { describe, expect, it } from 'vitest'

import { $lastChatSurfacePath, chatSurfaceReturnPath, rememberChatSurface } from './chat-surface'

/**
 * 「刚打开的那个聊天界面」的记忆（用户 11-28 23:0x：「从首席进入知识库，或或者是
 * 其他左栏的组件，再退出后应该要留在首席这一页，而不是返回指挥」）。
 *
 * 判据是关系：**退出键该去的地方＝你刚才在跟谁说话那一面**，不是固定的一处。
 */

describe('聊天界面的记忆', () => {
  it('记住的那个界面就是退出键该去的地方', () => {
    $lastChatSurfacePath.set('/')
    expect(chatSurfaceReturnPath()).toBe('/')

    rememberChatSurface('/agent/aura')
    expect(chatSurfaceReturnPath()).toBe('/agent/aura')

    // 切回指挥那一面 ⇒ 退出键跟着回到指挥。
    rememberChatSurface('/')
    expect(chatSurfaceReturnPath()).toBe('/')
  })

  it('空路径不记（那不是一处可回的地方）', () => {
    $lastChatSurfacePath.set('/agent/aura')

    rememberChatSurface('')
    rememberChatSurface('   ')

    expect(chatSurfaceReturnPath()).toBe('/agent/aura')
  })

  it('这个记忆是一份共享状态：谁记了，下一个来问的都看得见', () => {
    // 形状上的关系：退出键在**别的**组件里读它 ⇒ 它不能是某一份组件私有的状态。
    const seen: string[] = []
    const stop = $lastChatSurfacePath.subscribe(value => seen.push(value))

    rememberChatSurface('/agent/nymo')

    stop()
    expect(seen).toContain('/agent/nymo')
  })
})
