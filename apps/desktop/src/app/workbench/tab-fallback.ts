/**
 * 工作面右栏「当前那一格收起了，落回哪一格」的**唯一判据**。
 *
 * 为什么要单独一个函数：12-07 之前这件事是四个 `'files'` 字面量写死的
 * （`desktop-controller` 里的 2208-2210 / 912 / 923 / 970）——`review` 一关、
 * 没有 cwd、`file:` 预览一空，全都硬落到文件栏。文件那一格下沉成
 * `plugins/plobi-files` 之后，「文件栏在不在」由插件开关说了算：插件关掉时
 * 再硬落过去就是一片空白（`right-rail` 的空态只在 `availableTabs` 都空时才出，
 * 而那时候栏里明明还有日程／评审／笔记）。所以落点必须**跟着当前还剩哪些页签走**。
 *
 * 挑第一枚「不是 `review` 自己的」：`review` 的几处回落都是「评审这一格没法显示
 * 了（关掉了 / 没有可评审的仓）」触发的，落回它自己没有意义。
 */
export function fallbackWorkbenchTabId(
  defs: readonly { id: string }[],
  exceptId = 'review'
): string | null {
  return defs.find(def => def.id !== exceptId)?.id ?? null
}
