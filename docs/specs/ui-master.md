<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# Plobi UI 架构总纲（唯一权威 · 防误解版）

> **状态**：硬冻结（2026-09-02）  
> **读者**：所有改 UI 的 AI Agent、人类开发者  
> **效力**：本文 **优先于** 任何 Agent 的「理解」；若与 [`console-ui.md`](console-ui.md) V0.7 冲突，**以本文为准**（旧规格未写清「复用底座」导致多轮返工）。本文已含三栏共识的用户原话（§1）与元素分配（§5），原 `DESIGN-L1-L2-three-pane.md` 于 2026-09-28 按 §0 第 4 条删除（内容早已并入本文）。

---

## 0. 先读这三句（不懂不要写代码）

1. **我们不是重做界面，是在 Plobi 底座上改。**
2. **L1 和 L2 各有一套三栏，但必须是同一套 Plobi 外壳的两次实例化——切换时只有左右栏内容变，中间聊天机制不变。**
3. **`app/console/` 里自写的 `LeftRail` / `RightRail` / `SubagentList` / `RightViews` 是错误产物，目标是用底座模块替换后删除，不是继续美化它们。**

---

## 1. 用户原话（不可篡改）

> 「我的意思是 L1 和 L2 的都有单独的三栏界面。而且完全复用底座代码模块。」  
> 「我们不是重做界面，是打算在原来的[底座]上面改。」  
> 「有点像把之前 Plobi 底座的聊天界面分裂成两个。L1 和 L2 切换时，仅仅是左右侧边栏的展示内容有点变化而已。」  
> 「console 那个是之前某个 Agent 理解错、把 L1 当侧边栏组件嵌进去的错误产物。」

---

## 2. 正确 mental model（ASCII）

```
┌─────────────────────────────────────────────────────────────────┐
│  Plobi 成熟外壳（PaneShell + 左 Pane + PaneMain + 右 Pane）      │
│  ═══════════════════════════════════════════════════════════════ │
│  左栏（随层级变）  │  中栏（永远 ChatView + 底座聊天）  │  右栏（随层级变） │
├───────────────────┼──────────────────────────────────┼───────────────────┤
│  level = L1       │  Thread + ChatBar（ChatContext）   │  日程时间线、终端   │
│  level = L2:xyz   │  同上，换 scope/session            │  文件树、工作区、终端│
└───────────────────┴──────────────────────────────────┴───────────────────┘
         ↑                        ↑                              ↑
   复用 chat/sidebar        复用 chat/index           复用 right-sidebar
   的基元组装                  已有 SessionChatContext      的基元组装
                              + ScopeChatContext
```

**层级** = 明确上下文：`level: 'l1' | { l2: agentId }`。  
外壳与中栏 **不感知**「这是 L1 还是 L2」的实现差异——只有左右栏的 **插槽内容** 不同。

---

## 3. 被否决的方向（做一条即返工）

| ❌ 禁止 | 为什么错 | 曾经谁这么干过 |
|--------|---------|--------------|
| 把 L1 塞进 `ChatSidebar` 里当一个 section | 用户要的是独立三栏，不是侧边栏加一块 | 「路线 A」 |
| 在 `app/console/` 另写一套简版 LeftRail/RightRail | 空、糙、不像 Plobi；U4 根因 | Turtlelet/U4 |
| 只改主题色 / token / spacing | 用户明确不要换皮 | 多轮 UI 调整 |
| 新建第二套 Thread / ChatBar / composer | §3.6 硬冻结 | — |
| 保留 sidebar 里「Console」按钮跳 `/console` | L1 本身就是 `/`，自跳自 | SIDEBAR_NAV |
| 新建 `/api/chat` 重复造轮子（若底座 gateway 已能聊） | 中栏应走现有 session/gateway 管线 | 部分路线图 |
| 前端直接 import `plobi/` Python 或 `plugins/*/lib/*` | FE/BE 分离 | SPEC-FINAL |
| 两个 Agent 同时改同一文件 |  merge 灾难 | — |
| 「先 mock 再美化」自写组件 | mock 简版会固化成永久代码 | api.ts 现状 |
| **无 grep 就新建 `.tsx`/组件** | 重复造轮子 | 多轮 Agent |
| **`console-v2/`、`NewLeftRail` 等平行目录** | 另起炉灶 | — |
| **在 LeftRail 上「优化样式」而不删** | 保留错误产物 | — |

---

## 3.5 改旧不新建铁律（所有写 Code 的 Agent 必须遵守）

**默认动作 = 修改已有文件、组合已有 export，不是 `New*.tsx`。**

### 动手前三步（缺一步禁止写代码）

1. **grep / 读** 底座是否已有同类（`chat/sidebar`、`right-sidebar`、`pane-shell`、`desktop-controller`）
2. **写清** 你要改哪几个**已有**文件（路径列表）
3. 若必须新建文件 → 在 `Docs/PROGRESS.md` 写 `NEW-FILE-REQUEST:` 说明理由；**未批准不得新建 UI 组件**

### 允许新建的唯一例外

| 类型 | 条件 | 示例 |
|------|------|------|
| 测试 | 测新 HTTP 路由 | `tests/plobi/test_console_api.py` |
| 极薄 router | 不能塞进现有 router 模式 | `plobi/console/router.py` **一个文件**，调已有 registry/tracker |
| 文档 | 豆包任务 | `Docs/*.md` |

### 禁止新建（见到即打回）

`app/console/**/new-*.tsx`、`console-v2/`、`ConsoleSidebar*.tsx`、`NewLeftRail*.tsx`

### Commit 自检

- 新增 `.tsx` = 0（除非 PROGRESS 有 `NEW-FILE-REQUEST`）
- 自写 rail 相关代码行数在**减少**
- 不得「复制 sidebar 到新文件改两行」——必须 **import 原组件**

### 后端同理

- 禁止 `registry_v2.py`、平行 `AgentsService` 层
- WP-BE-1 新增 `.py` 上限：router + test；业务逻辑加在**已有模块**里的函数

---

## 4. 代码地图（事实，不是建议）

### 4.1 应该复用的底座（成熟）

| 模块 | 路径 | 行数/规模 | 用途 |
|------|------|----------|------|
| 外壳 | `components/pane-shell/` | PaneShell/Pane/PaneMain | 三栏拖拽、折叠、hover-reveal |
| 左栏 | `app/chat/sidebar/` | index 1242 行 + 24 文件 | NAV、profile、会话分组、搜索、cron |
| 中栏 | `app/chat/index.tsx` (ChatView) | 完整聊天 | session store、gateway、流式 |
| 中栏 composer | `app/chat/composer/` + `context.ts` | ChatContext 抽象 | SessionChatContext / ScopeChatContext |
| 右栏 | `app/right-sidebar/` | 20+ 文件 | 文件树、终端、工作区 |
| 挂载点 | `app/desktop-controller.tsx` | 主控制器 | **应在此收敛 L1/L2** |

### 4.2 应被替换删除的自写组件（错误产物）

| 文件 | 替换为 |
|------|--------|
| `app/console/left/left-rail.tsx` | sidebar 基元 + L1 内容配置 |
| `app/console/agent/subagent-list.tsx` | sidebar 基元 + L2 内容配置 |
| `app/console/right/right-rail.tsx` | right-sidebar 基元 + L1 内容 |
| `app/console/agent/right-views.tsx` | right-sidebar 基元 + L2 内容 |
| `app/console/index.tsx` (ConsoleHome 自组装三栏) | desktop-controller 层级插槽 |
| `app/console/agent/workbench.tsx` (自组装三栏) | 同上 |

**保留可复用部分**（不要删）：

- `app/console/chat/chat-surface.tsx` — 若最终中栏统一为 ChatView，可合并进 ChatView；过渡期可保留
- `app/console/chat/scope-context.tsx` — ScopeChatContext，中栏接真实后端的 seam
- `app/console/api.ts` — **数据层**；mock 由后端 Agent 替换真实 API 后前端改调用

### 4.3 当前路由（desktop-controller.tsx）

| 路由 | 现在挂载 | 目标挂载 |
|------|---------|---------|
| `/` | `ConsoleHome`（自写三栏）❌ | 成熟外壳 + level=L1 |
| `/agent/:id` | `AgentWorkbenchRoute`（自写三栏）❌ | 成熟外壳 + level=L2 |
| `/new` | `ChatView` | **删除**（WP-E） |
| `/:sessionId` | `ChatView` | **删除**（WP-E） |
| `/console` | `ConsoleHome` | **删除或重定向 /** |

---

## 5. 元素分配（硬约束）

### 5.1 左栏

| 底座元素 | L1 | L2 | 说明 |
|----------|----|----|------|
| 新建 | **new-agent**（新建 L2 秘书） | **new-session**（本 agent 内新会话） | 语义不同 |
| Skills | ✅ 仅 L1 配置（全局） | ❌ 不重复入口 | L2 继承 |
| Messaging / Artifacts | 先保留 | 先保留 | 待定 |
| ~~Console 按钮~~ | ❌ 删除 | — | 错误产物 |
| Profile 切换 | 先保留 | 先保留 | 待定 |
| 会话列表 | 倾向全局 | 倾向本 agent | 待定 |
| Cron | 先保留 | 先保留 | 待定 |
| L2 秘书列表 | ✅ L1 左栏 | — | 点进 `/agent/:id` |
| 返回总秘书 | — | ✅ L2 左栏顶部 | 回 `/` |
| L2↔L2 直切 | — | ✅ 左栏列表可点 | 不必先回 L1 |

### 5.2 中栏

- L1、L2 **同一套** Thread + ChatBar + ChatContext
- **必须**接底座真实聊天（gateway / session store / LLM 流式）
- **禁止** `api.ts` 的 mock `sendChat`（120ms 假回复）
- 先不做仪表盘/总览

### 5.3 右栏

| 元素 | L1 | L2 |
|------|----|----|
| 文件树 | ❌ | ✅（复用 right-sidebar） |
| 工作区 | ❌ | ✅ |
| 终端 | 先保留 | 先保留 |
| 日程时间轴 | ✅（仅 L1） | ❌ |
| 工作日志/产物 RightViews | 待定 | 待定（占位） |

**语义**：L1 = 整个生活的秘书，**无工作区边界**；L2 = 有边界专职秘书。

### 5.4 纯聊天取消

- 不存在不挂 L1/L2 的「纯聊天」
- 移除 `/new`、`/:sessionId` 独立入口（WP-E）
- 冷启动落地 `/` = L1

---

## 6. 前后端分工边界（两个 Agent 不得越界）

```mermaid
flowchart TB
  subgraph FE [前端 Agent 领地]
    Shell[desktop-controller 外壳收敛]
    Sidebar[sidebar 基元层级化]
    RightRail[right-sidebar 层级化]
    ScopeChat[ScopeChatContext 接真实 session]
    Routes[路由 WP-E]
  end

  subgraph BE [后端 Agent 领地]
    AgentsAPI["GET /api/agents"]
    SubAPI["GET /api/agents/:id/subagents"]
    QuotaAPI["GET /api/quota/summary"]
    CredBridge[凭证桥 auth.json ↔ quota.yaml]
    Registry[agents/registry 暴露]
  end

  subgraph Shared [接口契约 · 架构师维护]
    API5[ui-l1-console-spec §5]
    Types[console/types.ts]
  end

  BE --> API5
  FE --> API5
  FE --> Types
```

| 谁做 | 做什么 | 不做什么 |
|------|--------|---------|
| **前端** | 外壳收敛、复用 sidebar/right-sidebar、ScopeChatContext 接 **底座已有** session/gateway、删自写 rail | 不新建 REST 聊天端点；不改 Python；不 mock 新 UI |
| **后端** | §5 数据 API（agents/subagents/quota）、凭证桥、registry HTTP 暴露 | 不改 desktop-controller；不写 React；不碰 PaneShell |
| **中栏聊天** | **前端为主**：接 SessionChatContext 同款 gateway 路径；后端仅提供 agent→profile/session **映射文档或轻量 API** | 禁止两端各做一半 mock |

**协调真源**：[`agent-coordination.md`](agent-coordination.md)

---

## 7. 实施顺序（不得跳步）

| 阶段 | 内容 | 负责 | 前置 |
|------|------|------|------|
| **WP-A** | L1/L2 都走 desktop-controller 成熟外壳 | 前端 | 无 |
| **WP-B** | 左栏层级化，删 LeftRail/SubagentList | 前端 | WP-A |
| **WP-C** | 中栏去 mock，接真实 gateway | 前端（+后端映射说明） | WP-A |
| **WP-D** | 右栏层级化，删 RightRail/RightViews | 前端 | WP-A |
| **WP-BE-1** | GET /api/agents + subagents + quota | 后端 | 无（可与 WP-A 并行） |
| **WP-BE-2** | 凭证桥 | 后端 | 无 |
| **WP-E** | 删 /new、/:sessionId、Console 按钮 | 前端 | WP-A–D |
| **WP-F** | 删死代码、回归测试 | 双方 | 全部 |

**规则**：每阶段结束 app 必须能跑；**禁止大爆炸重写**。

---

## 8. 验收标准（Done 的定义）

1. L1、L2 **肉眼是 Plobi 质感**（sidebar 行高、hover、分组、cron——不是「AGENTS + 一行字」）
2. 全仓 **搜不到** 为 console 单独手写的、底座已有同类的重复组件
3. L1/L2 发消息 → **真实 LLM 流式**（不是「mock·L1 已收到」）
4. L1 右栏 **无** 文件树/工作区；L2 右栏 **有** 文件树/工作区（与底座一致）
5. sidebar **无** Console 自跳按钮；`/` 即 L1
6. `tsc --noEmit` 0 错；console vitest 全绿；不破坏底座原有 `/settings` 等 overlay

---

## 9. 相关文档索引

| 文档 | 用途 |
|------|------|
| [`agent-coordination.md`](agent-coordination.md) | 双 Agent 协调协议 |
| [`console-ui.md`](console-ui.md) | §4 状态机、§5 API 契约、§7 钉钉格式 |

> WP-A–F 与双端任务书（原 `TASK-L1-L2-shell-reuse.md` / `AGENT-TASK-FRONTEND.md` / `AGENT-TASK-BACKEND.md`）**已全部落地并于 2026-09-19 删除**；结论在 `PROGRESS.md` 与本文 §8 验收清单。派新刀时按协调协议现写任务书，不要找旧书。

---

## 修订记录

- 2026-09-02：初版。统筹 L1/L2 底座复用；纠正 ui-l1-console-spec 未写清的「复用 vs 自写」；为双 Agent 并行开工设边界。
