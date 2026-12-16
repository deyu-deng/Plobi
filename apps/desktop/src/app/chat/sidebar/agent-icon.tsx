import {
  IconAtom,
  IconBolt,
  IconBook,
  IconBrain,
  IconBriefcase,
  IconBug,
  IconBulb,
  IconCalendarEvent,
  IconCamera,
  IconCar,
  IconChartBar,
  IconChecklist,
  IconCode,
  IconCoffee,
  IconCompass,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconDeviceGamepad2,
  IconDna,
  IconFileText,
  IconFlame,
  IconFlask,
  IconFolder,
  IconGlobe,
  IconHammer,
  IconHeadphones,
  IconHeart,
  IconHome,
  IconInbox,
  IconKey,
  IconLanguage,
  IconLeaf,
  IconMail,
  IconMap,
  IconMathFunction,
  IconMessageCircle,
  IconMicrophone,
  IconMicroscope,
  IconMoon,
  IconMusic,
  IconNotebook,
  IconPalette,
  IconPencil,
  IconPlane,
  IconPlanet,
  IconPuzzle,
  IconRobot,
  IconRocket,
  IconScale,
  IconSchool,
  IconSearch,
  IconSettings,
  IconShield,
  IconShoppingBag,
  IconSparkles,
  IconStar,
  IconSun,
  IconTarget,
  IconTerminal2,
  IconTool,
  IconTrophy,
  IconUsers,
  IconVideo,
  IconWallet,
  IconWand,
  IconWorld,
  type Icon as TablerIconComponent
} from '@tabler/icons-react'

import { Codicon } from '@/components/ui/codicon'
import { cn } from '@/lib/utils'

export interface AgentIconEntry {
  /** Stored value, e.g. `tabler:robot`. */
  id: string
  /** Display label (Chinese + English). */
  label: string
  /** Search keywords (lowercase English + Chinese). */
  keywords: string
  component: TablerIconComponent
}

const TABLER_ICON_LIST: readonly (readonly [string, string, string, TablerIconComponent])[] = [
  ['robot', '智能体 / Robot', 'robot ai bot agent 机器人 智能体 助手', IconRobot],
  ['sparkles', '灵感 / Sparkles', 'sparkles magic ai 灵感 魔法 星星 创意', IconSparkles],
  ['brain', '思考 / Brain', 'brain think mind memory 大脑 思考 记忆 认知', IconBrain],
  ['code', '代码 / Code', 'code dev programming software 代码 开发 编程 软件', IconCode],
  ['terminal', '终端 / Terminal', 'terminal cli shell console 终端 命令行 脚本', IconTerminal2],
  ['cpu', '硬件 / CPU', 'cpu chip hardware system 芯片 硬件 计算 系统', IconCpu],
  ['bug', '排障 / Bug', 'bug debug fix test 排障 调试 测试 修复', IconBug],
  ['database', '数据 / Database', 'database sql data storage 数据 数据库 存储', IconDatabase],
  ['folder', '项目 / Folder', 'folder project files workspace 项目 文件夹 工作区', IconFolder],
  ['file-text', '文档 / Document', 'file doc note text write 文档 笔记 写作 论文', IconFileText],
  ['notebook', '笔记本 / Notebook', 'notebook journal diary 笔记本 日记 记录', IconNotebook],
  ['pencil', '编辑 / Pencil', 'pencil edit write draw 编辑 写作 润色', IconPencil],
  ['book', '阅读 / Book', 'book read study course 书 阅读 学习 课程', IconBook],
  ['school', '课程 / Course', 'course school study university 课程 学校 大学 考试 作业', IconSchool],
  ['flask', '实验 / Flask', 'flask lab experiment science 实验 科学 化学 研发', IconFlask],
  ['atom', '物理 / Atom', 'atom physics science research 物理 原子 科研', IconAtom],
  ['math', '数学 / Math', 'math formula calc 数学 公式 计算 建模', IconMathFunction],
  ['microscope', '研究 / Research', 'microscope research lab 研究 调研 显微镜', IconMicroscope],
  ['dna', '生物 / DNA', 'dna bio life 生物 生命 基因', IconDna],
  ['briefcase', '工作 / Briefcase', 'work business job career 工作 职场 商务 事务', IconBriefcase],
  ['calendar', '日程 / Calendar', 'calendar schedule event date 日程 计划 活动 日历', IconCalendarEvent],
  ['checklist', '清单 / Checklist', 'checklist todo task plan 清单 待办 任务 规划', IconChecklist],
  ['target', '目标 / Target', 'target goal okr focus 目标 聚焦 冲刺', IconTarget],
  ['chart-bar', '分析 / Analytics', 'chart bar data finance stats 图表 分析 统计 报表', IconChartBar],
  ['wallet', '财务 / Wallet', 'wallet finance money budget 财务 预算 账单 记账', IconWallet],
  ['mail', '邮件 / Mail', 'mail email inbox message 邮件 邮箱 通信', IconMail],
  ['inbox', '收件箱 / Inbox', 'inbox triage message 收件箱 收集 整理', IconInbox],
  ['message', '对话 / Chat', 'message chat talk social 对话 聊天 沟通', IconMessageCircle],
  ['users', '团队 / Team', 'users team group people 团队 协作 成员 组织', IconUsers],
  ['home', '管家 / Home', 'home butler house life 管家 家庭 生活 居家', IconHome],
  ['coffee', '日常 / Coffee', 'coffee daily chill relax 日常 咖啡 休闲', IconCoffee],
  ['shopping-bag', '购物 / Shopping', 'shopping buy store order 购物 采购 消费', IconShoppingBag],
  ['heart', '健康 / Health', 'heart health fitness care 健康 医疗 运动 关怀', IconHeart],
  ['leaf', '自然 / Nature', 'leaf eco green plant 自然 环保 植物 生活', IconLeaf],
  ['sun', '晨报 / Sun', 'sun morning weather day 太阳 晨报 天气 每日', IconSun],
  ['moon', '夜间 / Moon', 'moon night sleep evening 月亮 晚报 夜间', IconMoon],
  ['rocket', '发布 / Rocket', 'rocket launch startup ship 火箭 发布 启动 推进', IconRocket],
  ['bolt', '效率 / Bolt', 'bolt fast energy power 闪电 效率 能源 电力', IconBolt],
  ['flame', '热点 / Flame', 'flame hot trend fire 火焰 热点 趋势 热情', IconFlame],
  ['bulb', '点子 / Idea', 'bulb idea light think 灯泡 想法 创意 点子', IconBulb],
  ['wand', '自动化 / Wand', 'wand auto magic workflow 魔法 自动化 工作流', IconWand],
  ['palette', '设计 / Palette', 'palette design art color ui 设计 美术 调色 视觉', IconPalette],
  ['music', '音乐 / Music', 'music audio song daw 音乐 作曲 音频 编曲', IconMusic],
  ['headphones', '播客 / Audio', 'headphones podcast listen 耳机 播客 语音', IconHeadphones],
  ['microphone', '语音 / Mic', 'mic voice speech record 麦克风 语音 录音', IconMicrophone],
  ['camera', '摄影 / Camera', 'camera photo image visual 相机 摄影 图片 视觉', IconCamera],
  ['video', '视频 / Video', 'video film media clip 视频 剪辑 动画 影视', IconVideo],
  ['gamepad', '游戏 / Game', 'game play fun 3d 游戏 娱乐 互动', IconDeviceGamepad2],
  ['car', '车辆 / Vehicle', 'car vehicle auto ev 车辆 汽车 工程 电动', IconCar],
  ['plane', '出行 / Travel', 'plane travel trip flight 旅行 出行 差旅 航班', IconPlane],
  ['map', '地图 / Map', 'map location route guide 地图 路线 导航', IconMap],
  ['compass', '探索 / Compass', 'compass explore guide 指南针 探索 方向', IconCompass],
  ['globe', '全球 / Globe', 'globe web network internet 全球 网络 网页 资讯', IconGlobe],
  ['world', '世界 / World', 'world news international 世界 新闻 国际', IconWorld],
  ['planet', '宇宙 / Planet', 'planet space universe 星球 宇宙 科幻', IconPlanet],
  ['language', '翻译 / Language', 'language translate i18n 语言 翻译 英语 外语', IconLanguage],
  ['search', '搜索 / Search', 'search find lookup query 搜索 检索 查资料', IconSearch],
  ['shield', '安全 / Shield', 'shield security guard protect 安全 防护 隐私 审计', IconShield],
  ['key', '密钥 / Key', 'key auth secret access 密钥 认证 账号 权限', IconKey],
  ['scale', '法务 / Legal', 'scale law legal contract 法律 法务 合同 合规', IconScale],
  ['tool', '工具 / Tool', 'tool utility repair fix 工具 维修 实用', IconTool],
  ['hammer', '构建 / Build', 'hammer build craft make 构建 打造 工程', IconHammer],
  ['settings', '配置 / Settings', 'settings config gear ops 配置 设置 运维', IconSettings],
  ['desktop', '桌面 / Desktop', 'desktop computer mac pc 桌面 电脑 终端', IconDeviceDesktop],
  ['puzzle', '插件 / Plugin', 'puzzle plugin extension module 插件 扩展 模块', IconPuzzle],
  ['trophy', '竞赛 / Trophy', 'trophy award competition win 奖杯 竞赛 比赛 荣誉', IconTrophy],
  ['star', '收藏 / Star', 'star favorite highlight 星星 收藏 重点 精选', IconStar]
]

export const AGENT_ICON_CATALOG: readonly AgentIconEntry[] = TABLER_ICON_LIST.map(
  ([slug, label, keywords, component]) => ({
    id: `tabler:${slug}`,
    label,
    keywords: `${slug} ${keywords}`.toLowerCase(),
    component
  })
)

const TABLER_ICON_MAP = new Map<string, TablerIconComponent>(
  AGENT_ICON_CATALOG.map(entry => [entry.id, entry.component])
)

/** Curated 12 quick-pick icons shown before expanding the full searchable library. */
export const QUICK_AGENT_ICON_IDS: readonly string[] = [
  'tabler:robot',
  'tabler:sparkles',
  'tabler:code',
  'tabler:folder',
  'tabler:book',
  'tabler:flask',
  'tabler:calendar',
  'tabler:home',
  'tabler:palette',
  'tabler:music',
  'tabler:rocket',
  'tabler:brain'
]

export const QUICK_AGENT_ICONS: readonly AgentIconEntry[] = QUICK_AGENT_ICON_IDS.map(id =>
  AGENT_ICON_CATALOG.find(entry => entry.id === id)
).filter((entry): entry is AgentIconEntry => Boolean(entry))

export function filterAgentIcons(query: string): readonly AgentIconEntry[] {
  const needle = query.trim().toLowerCase()

  if (!needle) {
    return AGENT_ICON_CATALOG
  }

  const terms = needle.split(/\s+/).filter(Boolean)

  return AGENT_ICON_CATALOG.filter(entry => terms.every(term => entry.keywords.includes(term)))
}

/**
 * Unified agent icon renderer:
 * - `tabler:<name>` renders crisp Tabler SVG icons
 * - Any legacy icon name (e.g. `robot`, `organization`, `files`) falls back to `Codicon`
 */
export function AgentIcon({
  className,
  icon,
  size = 14
}: {
  className?: string
  icon: string
  size?: number
}) {
  const TablerComp = TABLER_ICON_MAP.get(icon)

  if (TablerComp) {
    return <TablerComp aria-hidden="true" className={cn('shrink-0', className)} size={size} stroke={1.8} />
  }

  return <Codicon className={cn('leading-none', className)} name={icon} size={`${size / 16}rem`} />
}
