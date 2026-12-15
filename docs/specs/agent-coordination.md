<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# 双 Agent 并行协调协议

> **⚠️ git 安全铁律（历史事故记录）**：对 **`<repo-root>`** 只允许 `git add` / `git commit` / `git log` / `git diff` / `git status`（本波 ENV 另许 `ls-files` / `bundle create`）。**禁止** `git init` / `fetch` / `clone` / `rebase` / `reset --hard` / 重建或移动 `.git` / 用 Python 删 refs 或 index / 把 HEAD 打成 unborn / 再造根提交冒充修复。**禁止运行 `plobi update` 或任何 `git pull`**。裁定 30.4 唯一例外：`<harmony-repo>` 尚无 `.git` 时允许在该目录 `git init`（独立仓，禁止碰 Code 的 `.git`）。
> **两个新坑（2026-09-20 踩完并修好，别再往里跳）**：① 仓库根**不许有名为 `HEAD` 的文件**——它曾让每条 `git … HEAD`（含每日备份脚本）报 `ambiguous argument`，还因 `.gitignore` 里有 `/HEAD` 而隐身近两周；那条 ignore 现在可以删。② `bundles/run-bundle.cmd` 自带 `forfiles /m *.bundle /d -14 del`，会**自动删掉 `bundles/` 平铺层的旧备份**；有唯一性的历史包必须放 `bundles/keep/`（轮转不递归）。备份清单与还原命令：`environment.md`（内部文档，不公开） §备份与还原。
> **架构师**：统筹文档，不写代码  
> **当前波次（2026-09-17 · 裁定 41）**——按会话，越线即返工：  
> · **后端3 / ENV-REBASELINE**：AGENT-TASK-ENV-REBASELINE（书已删）。整棵工作区按 `.gitignore` 叠在 `01dc28e` 上快照 + bundle。只改 `.gitignore`。禁止产品码、禁止再拆 `.git`  
> · **验收**：PROMPT-ACCEPTANCE-LIVE（书已删）；鼠标点名字；**禁止**重跑 NOW、禁止坐标点左栏、**禁止碰 `.git`**  
> · 前端 / Bug / 后端1 / 后端2 / 鸿蒙：**休息**。Bug 不许再碰 `.git`  
> · **交卷**：`WAVE-REPORTS/` 整夹已于 2026-09-28 删除——干完直接在 `PROGRESS.md` 追加一行 + 单 commit（§0 第 2/3 条）  
> 40 代码在磁盘、git 对象已失，**勿把旧 hash 当已合入真源**。功能刀（CHROME / AXIS-NOW / PROMPT-LIVE / MOUTH / IDENTITY …）本波不重派。  
> **验收已过（NOW 5/5，2026-09-15）**：勿重跑。  
> **上一波（已完成）**：派工骨架 WP-BE-5～9 / WP-G1～G5（任务书 `AGENT-TASK-DISPATCH-*` 历史）  
> **上一波（已完成）**：外壳 WP-A～F、后端 WP-BE-1～4，任务书仍见 AGENT-TASK-FRONTEND / BACKEND（历史）  
> **真源**：[`ui-master.md`](ui-master.md) + [`SPEC-FINAL.md`](../SPEC-FINAL.md) §派工骨架冻结

---

## 1. 分工一览

| | 前端 Agent | 后端 Agent |
|---|-----------|-----------|
| **本波任务书（裁定 41）** | 休息 | 后端3 AGENT-TASK-ENV-REBASELINE（书已删）；验收 PROMPT-ACCEPTANCE-LIVE（书已删） |
| **主战场** | `apps/desktop/src/` | `plobi/`、`plugins/plobi-north-star/` |
| **核心目标** | C3 轨迹、日程右栏即时刷新、禁止切死 master、L2 能看见 N3 | `plobi_secretary_ask`、一轮 pipeline、N3 写入、aigw 作为 Plobi provider |
| **禁止触碰** | Python 包、`run_agent.py`、`cli.py`、`gateway/run.py` | 任何 `.tsx`、`desktop-controller.tsx` |

---

## 2. 文件所有权（避免两人改同一文件）

### 2.1 前端独占（后端只读）

```
apps/desktop/src/app/desktop-controller.tsx
apps/desktop/src/app/chat/sidebar/**
apps/desktop/src/app/chat/index.tsx
apps/desktop/src/app/chat/context.ts
apps/desktop/src/app/chat/session-context.tsx
apps/desktop/src/app/console/chat/scope-context.tsx
apps/desktop/src/app/right-sidebar/**
apps/desktop/src/components/pane-shell/**
apps/desktop/src/app/console/chat/chat-surface.tsx
apps/desktop/src/lib/chat-runtime.ts
apps/desktop/src/store/desktop-quotas.ts
apps/desktop/src/app/shell/model-menu-panel.tsx
apps/desktop/src/app/console/right/use-agenda-timeline.ts
apps/desktop/src/app/console/architecture.guard.test.ts
```

### 2.2 后端独占（前端只读）

```
plobi/agents/**
plobi/collectors/chatlog/**
plobi/delegation/**
plobi/quota/**
plobi/agenda/**          （已有，勿破坏刷新语义以外的行为）
plugins/plobi-north-star/master_tools.py
plobi/console/router.py
tests/plobi/test_console_arch_guard.py
scripts/check_arch_gates.py
plobi_cli/web_server.py  （仅当必须 include；本波默认不要新 REST）
```

### 2.3 共享契约（架构师改；执行者只读对齐）

| 文件 | 用途 |
|------|------|
| `apps/desktop/src/app/console/types.ts` | §5 TypeScript 类型真源 |
| `apps/desktop/src/app/console/api.ts` | 前端数据入口；后端就绪后前端改调用 |
| `Docs/console-ui.md` §5 | HTTP 契约 |
| `Docs/ui-master.md` | UI 总纲 |

**规则**：要改 `types.ts` 或 §5 契约 → **停手，让架构师/user 先改文档**，禁止 Agent 私自增删 API 字段。

### 2.4 已删（历史 · WP-F 完成，不要复活）

```
app/console/left/left-rail.tsx
app/console/agent/subagent-list.tsx
app/console/right/right-rail.tsx
app/console/agent/right-views.tsx
app/console/index.tsx
app/console/agent/workbench.tsx
```

架构闸门会拦复活。前端独占：`architecture.guard.test.ts`。后端独占：`tests/plobi/test_console_arch_guard.py`、`scripts/check_arch_gates.py`（已有则只扩测试，不拆新业务模块）。

---

## 3. 接口冻结点（前后端对接）

### 3.1 后端必须先交付（前端 WP-B 左栏依赖）

```http
GET /api/agents
→ { ok: true, data: Agent[] }
Agent = { id, name, status, model, todayCalls }  // 见 console/types.ts
```

```http
GET /api/agents/:id/subagents
→ { ok: true, data: AgentSubagent[] }
AgentSubagent = { id, name, status }
```

数据源已存在：`plobi/agents/registry.py`、`plobi/delegation/tracker.py` — **缺 HTTP 挂载**。

### 3.2 后端交付（左栏额度条，可晚于 WP-B）

```http
GET /api/quota/summary
→ { ok: true, data: { sources: SourceStatus[], totalUsd?: number } }
```

依赖凭证桥（`auth.json` ↔ `quota.yaml`）。

### 3.3 中栏聊天 — 特别说明（最易误解）

**默认方案（架构师裁定）**：

- **前端**把 `ScopeChatContext.onSubmit` 接到与 `SessionChatContext` **相同的** session store + gateway RPC 路径（`store/session`、`plobi.ts` gateway client）
- **不是**优先新建 `POST /api/chat` REST（除非证明 gateway 无法表达 L1/L2 scope）
- **后端**提供：
  1. `GET /api/agents` 里每个 agent 的 `profile` / `sessionId` 映射（`profile` 字段见裁定 10，已在脏工作区）
  2. L1 用**当前活动 profile**。无 `master` 也可以聊（裁定 6）。不要再写「L1 必须绑 master」

若后端 Agent 发现必须新增 REST，**先写 ADR 片段到 PROGRESS 再实现**，不得 silent 造端点。

### 3.4 agenda（已 live，后端勿破坏）

前端 `@/plobi` → `/api/agenda` 已通。后端改动 agenda router 须跑 `tests/plobi/`。

---

## 4. 时间线（本波 · 可并行）

上一波 WP-A～F / WP-BE-1～4 **已完成**。本波：

```mermaid
gantt
  title M1 派工骨架
  dateFormat YYYY-MM-DD
  section Frontend
  WP-G3 无 master 不切网关 :g3, 2026-09-04, 1d
  WP-G2 忙完刷新日程右栏  :g2, 2026-09-04, 1d
  WP-G1 C3 工具轨迹       :g1, after g3, 1d
  WP-G4 L2 看见 N3        :g4, after g1, 1d
  section Backend
  WP-BE-5 secretary_ask   :b5, 2026-09-04, 1d
  WP-BE-8 当前 profile 开 toolset :b8, 2026-09-04, 1d
  WP-BE-6 N3 写入 L2      :b6, after b5, 1d
  WP-BE-7 aigw workbuddy  :b7, after b5, 1d
```

- **可立刻并行**：前端 G3/G2 ∥ 后端 BE-5（+ BE-8 若只是 config）
- **前端 G4 等后端 BE-6** 往 L2 会话写入之后才能验收
- **G1** 可先打开已有 tool-call 渲染；工具名以 BE-5 落地为准

---

## 5. 合并与 commit 规则

1. **本波继续 `main` 分支**（2026-09-22 由 `windows` 改名，远端只剩这一条），不要另开 `feat/ui-shell-reuse-*`。
2. **每 WP 一个 commit**，前缀 `[WP-G1]` / `[WP-BE-5]` 等。不要把 QA 历史修复还原进 diff。
3. **禁止**在同一 commit 里既改 `desktop-controller.tsx` 又改 `web_server.py` / `master_tools.py`
4. 干完**直接在 `PROGRESS.md`（内部文档，不公开） 追加一行**（做了什么 + commit hash + 实测数字）+ 单 commit。原 `WAVE-REPORTS/` 交卷夹已于 2026-09-28 按 §0 第 3 条整夹删除——**不要再建交卷子目录**，多 Agent 并发写同一文件的所有权，靠「一片一 commit、按序派、不并行」保证（ROADMAP §3.4）
5. 遇 `types.ts` / 新 REST → **停止**，PROGRESS 写 `blocked:`（裁定 10：`Agent.profile` 已批，不要再加字段）
6. ~~工作区已有未提交 QA 补丁（裁定 11）~~ → **已失效**：`a045944` 全量快照后工作区干净（2026-09-21 复核 `git status` 为空）。仍**禁止** `git restore` / `reset --hard`。若 WP commit 必须带上相邻脏文件，commit message 写清，不要 silently 丢掉闸门脚本
7. **新标识一律 `plobi`，禁止再新增 `vaelis` / `hermes` 命名（R-038 冻结令，2026-09-22 生效）**：新建脚本、工具名、cron 任务名、环境变量、目录、插件一律用 `plobi_*` / `PLOBI_*`。存量等切片清，**新增一律不许再往旧名字上加**——否则改名永远是在追一个跑掉的目标。判据：`git diff --name-only` 里新增文件不得含 `plobi`/`plobi` 字样，新文件内容里的新标识符同理。
8. **不许把残渣留在仓库里**：pytest 一律 `--basetemp=<win-path>`（仓库外，见 `../runbooks/environment.md` §测试临时目录）；调试输出写进那个目录或 `PLOBI_HOME`，不要在仓库根建 `.pytest-<wave>-<n>`、`.<wave>-<n>.log` 之类——`.gitignore` 会让它们对 git 隐身，只有磁盘在付账。交卷前自查 `git status --porcelain --ignored | grep '^!!' | grep -vE "node_modules|\.venv|__pycache__"` 应为空

---

## 6. 联调检查清单

| # | 检查项 | 通过标准 |
|---|--------|---------|
| 1 | 冷启动 `/` | Plobi 质感三栏，非 ConsoleHome 简版 |
| 2 | 点 L2 秘书 | `/agent/id`，左右栏变、中栏外壳不重挂载 |
| 3 | L1 发消息 | 真实流式，非 mock |
| 4 | L2 发消息 | 真实流式，scope 隔离 |
| 5 | L1 右栏 | 无文件树；有时间轴占位 |
| 6 | L2 右栏 | 文件树/终端与底座一致 |
| 7 | sidebar | 无 Console 按钮 |
| 8 | GET /api/agents | 返回 registry 真实 agent，非 MOCK_AGENTS |
| 9 | 配额 | 至少一源非 unavailable（凭证桥后） |
| 10 | vitest | `npm run test:ui -- src/app/console` + `npm run test:arch` 全绿 |
| 11 | 无 master | Gateway 保持 open，不切死（裁定 6） |
| 12 | 多轮历史 | 中栏能看见整段对话，不是只剩最后一条助手回复 |
| 13 | §8.2 句① | 「明天的日常安排是什么」→ C3 轨迹 → 一轮刷新 → 右栏跟上；不等人批 |
| 14 | §8.2 句② | 「根据明天的日程写一段早报」→ 终答有早报；C3 能看出 workbuddy 或 F2 |

---

## 7. 冲突仲裁

优先级：**用户原话 > ARCH-RULINGS_2026-09-04 > ARCH-UI-MASTER > AGENT-TASK-DISPATCH-* > 历史 AGENT-TASK-FRONTEND/BACKEND > ui-l1-console-spec > Agent 自行理解**

Agent 若认为文档矛盾，**默认停止实现**，列出矛盾点，不得「我猜用户想要」。
