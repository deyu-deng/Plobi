/**
 * 配置段内的「分组」→ 导航子屏（规格 §7 B9）。
 *
 * slot 声明里那四组（工作记忆／长期记忆／Mind／外部记忆）原本只是**一张屏里的四张卡**；
 * 字段一多，那屏就得滚。这里只做一件事：把组名的**末段**当路由值（`settings.groups.memory.working`
 * → `working`），导航与渲染两边用同一个函数取值，谁也不许自己 split。
 */
export function groupValue(titleKey: string): string {
  const parts = titleKey.split('.')
  const last = parts[parts.length - 1]

  return last || titleKey
}
