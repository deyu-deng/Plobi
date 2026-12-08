/**
 * 设置 → **插件** 那一屏的**图标判定**：清单给了 `icon` 就用清单的（那走 `Codicon`，不经过这里）；
 * 没给的按「名字 + 给人看的名字 + 简介」猜一枚功能域图标，猜不出来走兜底那一套，
 * 并保证同一组内连续相同的兜底图标不超过 3 个。
 *
 * 纯函数与常量，不碰 React。屏与卡片分别在 `./plugins-settings`、`./plugin-card`。
 */

import {
  Activity,
  Bookmark,
  Box,
  Calendar,
  Clock,
  Cpu,
  FolderOpen,
  Globe,
  Heart,
  type IconComponent,
  ImageIcon,
  KeyRound,
  Library,
  ListCheck,
  Music,
  NotebookTabs,
  Package,
  Plug,
  Puzzle,
  Search,
  Server,
  ShieldLock,
  Terminal,
  Trash2,
  Users,
  Video
} from '@/lib/icons'
import type { PluginHubRow } from '@/plobi'

import { displayNameOf, type PluginGroupId, pluginGroupOf, type PluginNameLookup } from './plugins-list-model'

/**
 * 功能域 → 图标（**清单没给 `icon`** 时才走这里）。顺序就是判据的优先级：
 * 「日程」排在「文件」前面，「搜索」排在「浏览」前面——不然「搜网页」的插件会被浏览器那枚
 * 抢走，「日记」「笔记」也会被更宽泛的词吃掉。用的都是 `@/lib/icons` 里既有那一套。
 */
const PLUGIN_DOMAIN_ICONS: readonly { icon: IconComponent; keywords: readonly string[] }[] = [
  { icon: Calendar, keywords: ['agenda', 'calendar', 'schedule', '日程', '日历', '会议', '待办'] },
  { icon: FolderOpen, keywords: ['file', 'folder', '文件', '文件夹', '工作区', '目录'] },
  { icon: Terminal, keywords: ['terminal', 'shell', 'command', '终端', '命令'] },
  { icon: Search, keywords: ['search', 'query', '搜索', '检索', '查询'] },
  { icon: Globe, keywords: ['browser', 'web', 'crawl', '浏览器', '浏览', '网页', '抓取'] },
  { icon: NotebookTabs, keywords: ['note', '笔记', '便签', '随记'] },
  { icon: Library, keywords: ['knowledge', '知识库', '资料库', '文献'] },
  { icon: Heart, keywords: ['diary', 'journal', '日记', '心情'] },
  { icon: ListCheck, keywords: ['mind', 'review', 'approve', '待批', '审阅', '审批', '核对'] },
  { icon: Bookmark, keywords: ['dossier', 'archive', '档案', '资料卡', '收藏'] },
  { icon: KeyRound, keywords: ['login', 'auth', 'account', '登录', '账号', '密码', '凭据'] },
  { icon: ShieldLock, keywords: ['token', 'guard', 'security', 'safety', '令牌', '安全', '守卫', '停机'] },
  { icon: Activity, keywords: ['langfuse', 'observability', 'telemetry', 'trace', '观测', '遥测', '指标'] },
  { icon: Trash2, keywords: ['cleanup', 'clean', 'purge', '清理', '清空', '回收'] },
  { icon: Users, keywords: ['delegat', 'offload', 'team', '派活', '委派', '协作', '外包'] },
  { icon: Clock, keywords: ['cron', 'timer', 'pending', '定时', '调度', '计时', '待机'] },
  { icon: ImageIcon, keywords: ['image', 'picture', 'photo', 'draw', '图片', '出图', '绘图', '画图'] },
  { icon: Video, keywords: ['video', 'clip', '视频', '片段'] },
  { icon: Music, keywords: ['music', 'audio', 'spotify', '音乐', '音频'] },
  { icon: Package, keywords: ['hello', 'example', 'sample', '示例', '样例', '演示'] },
  {
    icon: Server,
    keywords: ['core', 'runtime', 'self_hosted', 'self-hosted', 'gateway', '运行时', '核心', '自建', '网关']
  },
  { icon: Cpu, keywords: ['model', 'provider', '模型', '供应商', '推理'] }
]

/** 名字就是身份的那几个系统件，给它一枚说得通的图标（比按功能域猜准）。 */
const SYSTEM_PLUGIN_ICONS: Record<string, IconComponent> = {
  'disk-cleanup': Trash2,
  'plobi-core': Server,
  'plobi-delegation-guard': Users,
  'plobi-hello': Package,
  'security-guidance': ShieldLock
}

/** 兜底那一套（清单没图标、功能域也判不出来时轮着用，免得一排全是同一个方块）。 */
export const GENERIC_PLUGIN_ICONS: readonly IconComponent[] = [Puzzle, Plug, Box]

/**
 * 这一行的图标：清单 `icon` 有值就走清单（`{@link assignPluginIcons} 不覆盖它）；
 * 否则按 {@link PLUGIN_DOMAIN_ICONS} 的功能域判，判不出来给 `Puzzle`。
 */
export function pluginIconOf(row: PluginHubRow, names?: PluginNameLookup): IconComponent {
  const pinned = SYSTEM_PLUGIN_ICONS[row.name]

  if (pinned) {
    return pinned
  }

  if ((row.kind ?? 'standalone') === 'model-provider') {
    return Cpu
  }

  const haystack = `${row.name} ${displayNameOf(row, names)} ${row.description ?? ''}`.toLowerCase()

  for (const domain of PLUGIN_DOMAIN_ICONS) {
    if (domain.keywords.some(keyword => haystack.includes(keyword))) {
      return domain.icon
    }
  }

  return Puzzle
}

/**
 * 给**清单没给 `icon`** 的那些行分图标（`key ?? name` → 图标）。两条硬规矩：
 *
 * 1. 同一分组内**连续相同的兜底图标不超过 3 个**，第 4 个换一枚兜底打断它；
 * 2. 清单给了 `icon` 的行不进这张表（它走 `Codicon`），并顺手把连续计数打断——
 *    中间夹着一张自带图标的卡，本来也算断开了。
 */
export function assignPluginIcons(rows: readonly PluginHubRow[], names?: PluginNameLookup): Map<string, IconComponent> {
  const icons = new Map<string, IconComponent>()
  let previous: IconComponent | undefined
  let group: PluginGroupId | undefined
  let run = 0

  for (const row of rows) {
    const id = row.key ?? row.name
    const nextGroup = pluginGroupOf(row)

    if (nextGroup !== group) {
      group = nextGroup
      previous = undefined
      run = 0
    }

    if (row.icon) {
      previous = undefined
      run = 0

      continue
    }

    let icon = pluginIconOf(row, names)
    run = icon === previous ? run + 1 : 1

    if (GENERIC_PLUGIN_ICONS.includes(icon) && run > 3) {
      icon = GENERIC_PLUGIN_ICONS.find(candidate => candidate !== previous) ?? Puzzle
      run = 1
    }

    previous = icon
    icons.set(id, icon)
  }

  return icons
}
