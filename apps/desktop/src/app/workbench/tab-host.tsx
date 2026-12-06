/**
 * 工作区页签的「宿主能力」传递口：**文件那一格**要用的三只手。
 *
 * 为什么要这一层：`app/views.ts` 的 `VIEW_RENDERERS` 是
 * `ComponentType<any>`，按声明渲染那一刻**不带 props**（`desktop-controller` 里
 * 就是 `<Renderer />`）。评审、笔记那种薄壳自己就能从 store 取到 cwd / agent，
 * 但文件那一格还要摸三件只有控制器手里才有的东西：
 *
 * - `insertContextPathInlineRef`：点文件把路径**插进输入框**（`composer` 的活）；
 * - `openFileTab`：点文件在这一栏里再开一枚预览页签；
 * - `setFileBrowserOpen`：收起/展开这条右栏。
 *
 * 这三件都留在**宿主**，插件只管"这一格在不在"（`plobi-files` 的 `plugin.yaml`）。
 * 用 context 而不是 props，是因为声明式渲染的入口不带 props；用 context 而不是把
 * 它们塞进 store，是因为它们本来就是控制器里的一次性回调（`composer` 的闭包）。
 */
import { createContext, useContext } from 'react'

import type { PreviewTarget } from '@/store/preview'

export interface WorkbenchTabHost {
  /** 把一条路径当行内引用插进输入框（`isDirectory` 决定带不带尾斜杠）。 */
  insertContextPathInlineRef: (path: string, isDirectory?: boolean) => void
  /** 在右栏再开一枚 `file:` 预览页签（对话卡单独展开时会先把那一档退掉）。 */
  openFileTab: (target: PreviewTarget, titleOverride?: string) => void
  /** 收起 / 展开工作面这条右栏。 */
  setFileBrowserOpen: (open: boolean) => void
}

const WorkbenchTabHostContext = createContext<WorkbenchTabHost | null>(null)

export const WorkbenchTabHostProvider = WorkbenchTabHostContext.Provider

/**
 * 取宿主能力。**不在工作面卡里面**（比如单元测试里单独挂一枚页面）时是 `null`
 * ——调用方据此不渲染，而不是瞎猜一个空实现。
 */
export function useWorkbenchTabHost(): WorkbenchTabHost | null {
  return useContext(WorkbenchTabHostContext)
}
