/**
 * 应用里的「页」与组件的对应表 —— **slot 的内容经它解析**。
 *
 * 为什么要有这张表：工作区的页签与对话卡那几枚都是**插件位**（裁定 239）。
 * 插件声明一个页签（或一枚入口）时，浅的那一步**不许在界面上执行代码**（声明式），
 * 所以那一格的内容得由**宿主**给：宿主按插件声明的 view 找到对应的那一页，
 * 真的把它渲染出来——**不是一个占位**。
 *
 * 这张表也是「深」的那一步的落点：插件自己带前端组件时，只要往这张表里注册一个
 * 渲染器就行，**工作区那几行与抬头那一列一个字都不用改**。
 *
 * ⚠️ 壳里那几份懒加载 import 指向的是**同一个模块**（同一份组件只有一处实现），
 * 这里只是多一张「view → 组件」的对应表。
 */
import { createElement, lazy } from 'react'
import type { ComponentType } from 'react'

import { AgentNotesList } from './chat/right-rail/notes-list'
import { DossierFace } from './dossier/dossier-panel'
import { MindPendingFace } from './mind-pending-overlay'
import { PendingTicketsFace } from './shell/pending-tickets'
import { PluginFrame } from './shell/plugin-frame'
import { registerPluginService } from './shell/plugin-services'

// 宿主能力注册：笔记插件向其他插件（如档案）暴露 Agent 关联笔记列表，
// 消费方通过 `usePluginService('knowledge.agent-notes')` 联动并在笔记插件停用时优雅降级。
registerPluginService('knowledge.agent-notes', 'knowledge', AgentNotesList)

/**
 * 一个 view 的渲染器。
 *
 * ⚠️ 这些 view 大多都是**浮层页**：各自带 props（`onClose` 之类），本来就没打算被嵌进
 * 页签里。要让"插件的页签"显示真内容，得先有一层**可复用的面板**（把 view 的内容抽
 * 出来，浮层页与页签共用）——那是壳级的一刀，见 `Docs/specs/shell-slots.md`。
 * 这一层先把"view → 组件"的对应表立起来，插件自己带前端组件时往同一张表里注册就行。
 */
// 这些组件各自带自己的 props，壳只能把它们当"任意组件"装，类型不做约束。
export type ViewRenderer = ComponentType<any>

/** 插件自己的界面那个 view 的前缀（``plugin:<插件目录名>[/<入口>]``）。 */
export const PLUGIN_VIEW_PREFIX = 'plugin:'

/**
 * 一个 ``plugin:`` view 解析出来的落点（**目录名 + 相对入口**）。
 *
 * ``entry`` 省略 ⇒ 交给 `PluginFrame` 自己的默认值（`index.html`），这里**不重复写**
 * 一遍入口名：入口默认名与 UI 子目录名都只有一个真值来源——`app/shell/plugin-frame.tsx`
 * 的 `entry = 'index.html'` 与 `electron/plugin-protocol.ts` 的 `PLUGIN_UI_SUBDIR`。
 */
export interface PluginViewTarget {
  /** 插件目录名（**单段**：协议那侧 `findPluginUiRoot` 不认带斜杠的目录名）。 */
  dir: string
  /** 相对 `ui/` 的入口文件（可多段，如 `panels/board.html`）；省略＝默认入口。 */
  entry?: string
}

/**
 * 把 ``plugin:<目录>[/<入口>]`` 解析成落点（不是这个形状就返回 `null`）。
 *
 * 真值表（与后端 `workspace_tab_view_problem` 同一套规矩，前端再拦一道是因为
 * 声明可能来自用户手写的 manifest，不能只信后端那一遍）：
 *
 * | view | 结果 |
 * | --- | --- |
 * | `plugin:hello` | `{ dir: 'hello' }`（入口取默认 `index.html`） |
 * | `plugin:hello/index.html` | `{ dir: 'hello', entry: 'index.html' }` |
 * | `plugin:hello/panels/board.html` | `{ dir: 'hello', entry: 'panels/board.html' }` |
 * | `plugin:` / `plugin:/x` / `plugin:hello/` | `null`（目录名或路径段为空） |
 * | `plugin:../x` / `plugin:hello/../y` | `null`（跑出插件目录） |
 * | `plugin:hello\\x` | `null`（反斜杠） |
 * | `plugin:hello/a b.html` | `null`（空格） |
 * | `plugin:hello#/board` | `null`（**没有 `#` 路由**，见下） |
 * | 非 `plugin:` 开头 | `null`（那是宿主 view 名，走 `VIEW_RENDERERS`） |
 *
 * **`plugin:` 与 `plugin:#路由` 的取舍**：只有前者。URL 里 `#` 之后的那一段**永远
 * 到不了** `plobi-plugin://` 的 handler（`request.url` 的 path 不含 hash，Chromium
 * 也不把它发给自定义 scheme 的 handler），所以 `plugin:hello#/board` 既指不到文件、
 * 又给不出任何信息——插件要做页内路由，自己在 `ui/` 里用 hash/history 解决，宿主这一层
 * 只认"哪个文件"。
 */
export function parsePluginView(view: string): PluginViewTarget | null {
  if (!view.startsWith(PLUGIN_VIEW_PREFIX)) {
    return null
  }

  const rest = view.slice(PLUGIN_VIEW_PREFIX.length).trim()

  if (!rest || rest.includes('..') || rest.includes('\\') || rest.includes('#')) {
    return null
  }

  if (/\s/.test(rest)) {
    return null
  }

  const [dir, ...entrySegments] = rest.split('/')

  if (!dir || dir === '.') {
    return null
  }

  if (entrySegments.some(segment => !segment || segment === '.' || segment === '..')) {
    return null
  }

  return entrySegments.length > 0 ? { dir, entry: entrySegments.join('/') } : { dir }
}

/**
 * 这里放**不带 props 就能渲染**的那些。
 *
 * 知识库是**样板**（用户 11-25 21:3x 拍定）：它的内容抽成了 `KnowledgePanel`，浮层页与
 * 工作区页签共用同一份实现。其余页面还是"浮层页"（自带 `onClose` 这类 props，本来就没
 * 打算被嵌进页签里）⇒ 它们各自照知识库这个形状拆一次面板之后，才进这张表。
 *
 * **对话卡那三枚**（档案／待放行／写脑待批）也在这张表里——它们是**那一面**的内容，
 * 同样由**声明的 view** 指过来（裁定 239 第四刀）：那一列不再按 id 写死分支。
 */
const VIEW_RENDERERS: Record<string, ViewRenderer> = {
  diary: lazy(async () => ({ default: (await import('./diary')).DiaryView })),
  knowledge: lazy(async () => ({ default: (await import('./knowledge')).KnowledgePanel })),
  dossier: DossierFace,
  pending: PendingTicketsFace,
  'mind-pending': MindPendingFace,
  // 日程页签（`agenda`）：官方插件 `plobi-agenda` 声明的那一格，仍在宿主里渲染
  // （不走 iframe）——插件只说"哪一格用什么名字"，组件归宿主。
  // ⚠️ 这里给的是**页签脸**（`AgendaTabFace` → `AgendaBoard`，无浮层外壳）：
  // 工作区页签必须是页签。侧栏/底栏那枚日历图标点开的**浮层**（`AgendaView`，
  // `Panel` + 遮罩 + 右上 X）由 `desktop-controller` 的 `agendaOpen` 分支单独挂。
  agenda: lazy(async () => ({ default: (await import('./workbench/tab-faces')).AgendaTabFace })),
  // 评审页签（`review`）：官方插件 `plobi-review` 声明的那一页（用户 12-06
  // 「review 也要插件化」）。**只能内建渲染**——它读的是 `window.plobiDesktop.git`
  // 那套 preload 桥，`plugin:` 的独立 origin iframe 根本摸不到。
  // 那一层薄壳负责取 cwd 与重挂用的 `key`（见 `workbench/tab-faces.tsx`）。
  review: lazy(async () => ({ default: (await import('./workbench/tab-faces')).ReviewTabFace })),
  // 笔记页签（`notes`）：官方插件 `plobi-knowledge` 声明的第二格（用户 12-06
  // 「知识库与 notes 页签都由一个『笔记』插件负责」）。同样**只能内建渲染**——
  // 它按当前 Agent 取笔记（`$agentScope`），`plugin:` 的独立 origin iframe
  // 摸不到宿主 store。薄壳见 `workbench/tab-faces.tsx` 的 `NotesTabFace`。
  notes: lazy(async () => ({ default: (await import('./workbench/tab-faces')).NotesTabFace })),
  // 文件页签（`files`）：官方插件 `plobi-files` 声明（用户 12-06「文件、终端、浏览器
  // 做成可自由开关的真插件」）。**只能内建渲染**——树读 `window.plobiDesktop.readDir`，
  // 点文件还要把路径插进宿主的输入框（composer），`plugin:` 的独立 origin iframe
  // 两样都摸不到。薄壳见 `workbench/tab-faces.tsx` 的 `FilesTabFace`。
  files: lazy(async () => ({ default: (await import('./workbench/tab-faces')).FilesTabFace })),
  // 终端页签（`terminal`）：官方插件 `plobi-terminal` 声明。**只能内建渲染**——
  // PTY 会话在主进程（`window.plobiDesktop.terminal`），页面这头还有一层常驻
  // overlay 追着同一个 DOM 走。薄壳见 `workbench/tab-faces.tsx` 的 `TerminalTabFace`。
  terminal: lazy(async () => ({ default: (await import('./workbench/tab-faces')).TerminalTabFace })),
  // 档案看板页签（`dossier-tab`）：官方插件 `plobi-dossier` 声明的工作区页签，
  // 展示首席的项目进度看板（STATUS 摘要、阶段里程碑、关键产物、每日任务与相关笔记）。
  'dossier-tab': lazy(async () => ({ default: (await import('./workbench/tab-faces')).DossierTabFace })),
  // 浏览器页签（`browser`）：官方插件 `plobi-browser` 声明。**只能内建渲染**——
  // 那一格是 `<webview>`，要窗口开着 `webviewTag` 与 `persist:plobi-browser` 分区。
  // 薄壳见 `workbench/tab-faces.tsx` 的 `BrowserTabFace`。
  browser: lazy(async () => ({ default: (await import('./workbench/tab-faces')).BrowserTabFace }))
}

/**
 * 只给**页签**用的那几个 view（渲染器都是 `workbench/tab-faces` 的 `*TabFace`：
 * 一块板子，不带浮层外壳）。
 *
 * 守卫测试据它断言：插件声明页签时 `view` 只许落在这一组或 `plugin:` 前缀里。
 * `diary` / `knowledge` 这类**自带 `OverlayView` 外壳的浮层页**不许当页签落点——
 * 那正是日程页签曾被接到 `AgendaView` 上（遮罩压住页签栏、X 关不掉）的同一个坑。
 */
export const TAB_FACE_VIEWS: readonly string[] = ['agenda', 'review', 'notes', 'files', 'terminal', 'browser', 'dossier-tab']

/**
 * 一个 view 的渲染器（没有就是没有——插件声明了一个宿主没有的 view ⇒ 那一格不渲染）。
 *
 * **命名空间的优先级**（P1 定死，不随声明变）：
 *
 * 1. `plugin:` 是**保留前缀**，只可能指向"插件自己的 `ui/` 产物"，宿主表里查不到它，
 *    插件也没法用某个名字把它盖掉（P1 不提供"插件注册 view"的接口）；
 * 2. 其余名字一律在 `VIEW_RENDERERS` 里查——所以插件如果写了个跟宿主同名的 view
 *    （如 `knowledge`），渲染的**是宿主那一页**，不是插件的。这不是"冲突需要裁决"，
 *    而是两个命名空间互斥：插件只能**引用**宿主已有的页，不能**定义**新名字。
 */
export function viewRenderer(view: string): ViewRenderer | undefined {
  // 插件自己的界面（深档机制第三刀）：`plugin:<插件目录名>[/<入口>]` ⇒ 那个插件的
  // `ui/` 产物跑在**独立 origin** 的 iframe 里（`plobi-plugin://`）⇒ 碰不到宿主 DOM
  // 与内存。入口省略时由 `PluginFrame` 补默认值，这里不写死文件名。
  const pluginView = parsePluginView(view)

  if (pluginView) {
    const { dir, entry } = pluginView

    return () => createElement(PluginFrame, { dir, entry, title: dir })
  }

  if (view.startsWith(PLUGIN_VIEW_PREFIX)) {
    // `plugin:` 前缀但形状不合法（空目录、`..`、`#`、空格…）⇒ 不渲染，别退回宿主表
    // 去猜一个同名页（那会让一枚写错的页签显示成完全不相干的东西）。
    return undefined
  }

  return VIEW_RENDERERS[view]
}
