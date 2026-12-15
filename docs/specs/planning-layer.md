<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# M2 规划层设计

> **状态**：**已通过**（2026-09-06 用户下令大步推进；裁定 17）  
> **日期**：2026-09-06  
> **方向 ADR**：[0012-m2-planner-reuse-agenda.md](../adr/0012-m2-planner-reuse-agenda.md)（复用 `l2_agenda`，不新建规划员 role）  
> **真源**：[ROADMAP.md](../ROADMAP.md) §4 M2 · [SPEC-FINAL.md](../SPEC-FINAL.md) L1 成本纪律 · PLAN §5.3  
> **实现**：Wave C 已开门。`store.py` 已有 `daily_plans` / `plan_items` CRUD。算法/cron/接线按 `PROMPT-M2-C1.md` / `PROMPT-M2-C2.md` / `PROMPT-M2-WIRE.md` 分文件并行（**三份任务书已按 §0 第 2 条在验收后删除**，结论在 `PROGRESS.md` 流水；要原文用 `git log --diff-filter=D -- Docs/PROMPT-M2-C1.md`）。

---

## 0. 一句话

每晚 20:00 用**已有** `events` 事实做次日安排：确定性读窗 → 冲突标注 → 写出带 evidence 的计划；空日程写出诚实空计划。人批走钉钉与看板**同一套** ADR-0009 状态机。L1 只收一段摘要。「明天安排」先读昨夜计划，再附一轮采集刷新。规划员 = 日程 L2 的职责，不是第二个可自建 Agent。

---

## 1. 计划对象：新表，不塞进 `events`

### 1.1 现状（只读证据）

`agenda.db` 现有两张表，见 `plobi/agenda/store.py`：

| 表 | 职责 | 证据 |
|---|---|---|
| `events` | 日程/DDL **事实**（查询、diff、待确认） | `store.py` L117–135：`id/title/start_at/end_at/kind/status/source/evidence/prev_value/confirm_seq` |
| `action_log` | 人的落定台账（改动率） | `store.py` L138–146；口径 `stats.py` |

`events` 词汇已钉死，**本设计不扩这些枚举**：

- `kind`：`meeting / ddl / class / task`（`store.py` L26）
- `status`：`pending / confirmed / cancelled`（L27）
- `source`：`wechat / manual / dingtalk / timetable`（L28）

单条消息证据形状（采集写入，规划只引用）：

```131:137:plobi/collectors/chatlog/pipeline.py
        evidence = {
            "msg_id": message.msg_id,
            "talker": message.talker,
            "sent_at": message.sent_at,
            "snippet": snippet(message.content),
        }
```

`events` 是「日历上有什么」。计划是「今夜秘书怎么排明天」——快照 + 冲突标注 + 人批。两者不能同一行。

### 1.2 推荐：同一库新增两张表

库仍是 `agenda.db`（ADR-0007：运行时状态归 SQLite，不写 Mind）。**不**把计划写成一条假 `events`，**不**新建第三个确认库。

| 表 | 一行是什么 |
|---|---|
| `daily_plans` | 某一个 `for_date` 的整份计划（含空计划） |
| `plan_items` | 计划里的一条安排；必须能指回 `events` 或消息 |

`daily_plans`（意图契约；**现在不建表、不进 `types.ts`**）：

| 列 | 说明 |
|---|---|
| `id` | `plan_<for_date>`（同一天一份，重跑覆盖未确认稿） |
| `for_date` | `YYYY-MM-DD`，被安排的那一天（20:00 跑的是**次日**） |
| `status` | `empty` / `pending` / `confirmed` / `dismissed` |
| `generated_at` | 写出时刻 |
| `summary` | **一段**给 L1 的话（无逐条、无原文） |
| `conflict_count` | 确定性重叠数 |
| `event_count` | 写入时次日 `events` 条数（空计划 = 0） |
| `confirm_seq` / `confirm_seq_at` | **复用**现有短序号分配器（`store.next_confirm_seq`，L418–431） |
| `created_at` / `updated_at` | 与 `events` 同形 |

`plan_items`：

| 列 | 说明 |
|---|---|
| `id` | `pit_<uuid12>` |
| `plan_id` | 所属 `daily_plans.id` |
| `event_id` | 指向 `events.id`；事实条目必填 |
| `title` / `start_at` / `end_at` / `kind` | **抄**自该 event，不另造 kind |
| `sort_order` | 按 `start_at` |
| `conflict_with` | 与之重叠的 `event_id` 列表（JSON 数组，可空） |
| `evidence` | JSON，见 §1.3；禁止空 |

索引意图：`daily_plans(for_date)` UNIQUE；`plan_items(plan_id, sort_order)`。

### 1.3 每条必须有 evidence

**硬规则**：没有 evidence 的 `plan_items` 行不得写出。cron 不得「补一块作业/通勤」来填空档。

| 条目来源 | evidence 最低字段 | 指向 |
|---|---|---|
| 已有 event（含 `source=manual`，event 自身可能无 snippet） | `{ "kind": "event", "event_id": "evt_…" }` | `events` 行 |
| 该 event 来自消息 | 上式 **并** 抄 event 上已有的 `{msg_id, talker, sent_at, snippet}` | `events` + 原消息 |
| 仅有消息、尚无 event | **M2 不收**。20:00 不跑抽取；漏采交给 10 分钟巡检 / 次日 `refresh_agenda` | — |

空计划没有 `plan_items`。诚实写在**计划头**：

```json
{
  "kind": "empty_window",
  "from": "<次日 00:00>",
  "to": "<次日 23:59:59>",
  "event_count": 0
}
```

这是「查过、没有」，不是「没跑」。

### 1.4 否决的存法

| 选项 | 否决理由 |
|---|---|
| 计划项写成新 `events`（新 `kind`/`source`） | 污染事实表；要扩 `KINDS`/`SOURCES`；看板分不清「课」和「安排」 |
| 只往 Mind / markdown 写计划 | 违反 ADR-0007；次日「明天安排」无法结构化读取 |
| JSON 文件 | ADR-0007 已否：并发与索引 |
| 20:00 直接改 `events.start_at` | 静默改事实；冲突只能**标注**，改期仍走 ADR-0009 `pending` |

`models.py` 里已有 `L2_PLANNER` 路由名（L32–51）。那是**角色→模型预留**，不是表、也不是「必须再注册一个 L2」。见 §3。

---

## 2. 每晚 20:00 cron

### 2.1 挂在已有 butler / cron 骨架上

对照：

- 早报：`scripts/plobi/cron_morning.py`（`no_agent`，默认零 LLM；`PLOBI_BUTLER_POLISH=1` 才走 L2 便宜改写；L1 只转发）
- 注册：`register_butler.py` → `30 7 * * *` 等；`register_cron.py --all` 一并发

Wave C **获批后**才允许增加（现在禁止落地）：

| 项 | 值 |
|---|---|
| 脚本 | `scripts/plobi/cron_evening_plan.py`（设计名；未创建） |
| 任务名 | `plobi-evening-plan` |
| 时刻 | `0 20 * * *`（与现网 cron 一样跟机器本地时区，默认 Asia/Shanghai） |
| 形态 | `no_agent`，与早报同构 |
| 可选润色 | 只改 `summary` 一段话；默认关；走 L2 便宜池，**永不**打 L1 |

20:00 **不再**扫 chatlog 原文。采集已由 `plobi-agenda-watchdog`（10 分钟）承担。规划只读 SQLite。这是 SPEC-FINAL §派工骨架冻结 **Q1**（采集/写库/钉钉/读看板 = 本机程序）。

### 2.2 算法（零抽取）

```
1. 窗 = 次日 00:00:00 … 23:59:59（与 AgendaService.list_agenda 同一套本地日）
2. 读 events：status != cancelled（pending 也读入，条目上保留 event.status）
3. 冲突 = 区间重叠（纯函数，无模型）
      · 有 end_at：半开区间 [start, end)
      · 无 end_at（DDL）：退化成 start 上的点；与覆盖该点的区间冲突
      · cancelled 不参与
4. 按 start_at 排序，逐条写 plan_items + evidence（§1.3）
5. 写 / 覆盖 daily_plans：
      · event_count == 0 → status=empty，items=[]，summary 固定诚实句
      · 否则 status=pending，分配 confirm_seq
6. 推钉钉（§4）。空计划也推，文案必须写「明天没有日程，计划为空」
```

空计划诚实句（冻结意图，实现时可 i18n）：

> 明天没有日程。今夜计划为空，不是没跑。

### 2.3 重跑与过期

| 已有行 | 20:00 再跑 |
|---|---|
| 无行 / `empty` / `pending` / `dismissed` | 覆盖为今夜新快照 |
| `confirmed` | **不覆盖**。新事实只出现在看板上；读计划时标 stale（§6.3） |

人改动率沿用 ROADMAP §4 M1 / PLAN §5.3：对**非空**计划的 `confirm` vs `dismiss`（及之后对手动改系统条目的 `action_log`）。空计划的确认/忽略**不进**改动率分母——没有「系统安排」可否决。

---

## 3. L2「规划员」：复用 `l2_agenda`（推荐）

Grill **只这一次方向**（PLAN §5.3 C-设计）。结论写入 ADR-0012，待你批。

### 3.1 推荐：复用日程秘书，不新建 role

规划是日程域闭环里的一步（读 `events` → 标冲突 → 写计划 → 人批），不是新对话人格。

| 已有约束 | 证据 | 对新建 role 的含义 |
|---|---|---|
| S2：L1 只许按模板自建**一个**日程 L2 | SPEC-FINAL §派工骨架冻结；`registry.ensure_agenda_agent` L396–446 | L1 **不能**再 spawn `l2_planner` |
| 「明天安排」已焊在日程 L2 + `plobi_secretary_ask` | `registry.run_secretary_ask` L449–538；intent 只有 `refresh_agenda` / `write_briefing` | 再加一个规划员，软路由必歧义 |
| 规划在结构化之后主要是机械活 | ADR-0011：「读次日 → 查冲突 → 排序 → 附证据」 | 不需要第二个便宜模型会话 |
| 20:00 应是 `no_agent` | 早报先例 `cron_morning.py`；Q1 | cron **不依赖**左栏里有没有「规划员」 |
| 其它 L2 由人在左栏建 | SPEC-FINAL §派工骨架冻结 S2 | 若坚持新 role，人忘了建则每晚空转 |

`l2_planner` 留在 `KNOWN_ROLES` / `DEFAULT_ROUTES`（`routing/models.py` L32–51）即可：**不注册 Agent、不改 S2、不写进 `projects.yaml`**。M3 若要把「和人争论计划」从采集记忆里拆出去，再由人在左栏建，且仍禁止 L1 自建。

### 3.2 不推荐：M2 就新建 `l2_planner`

ADR-0011 写过「规划可下放专职规划员」；PLAN §0.5 左栏也预告过「日后规划员」。那是天花板，不是 M2 开门条件。

现在新建会踩：

1. **破 S2 或把 cron 绑死在人手建 Agent**——两头都不诚实。  
2. **「明天安排」双候选**——M1 软路由刚钉在日程 L2。  
3. **两套会话抢同一张 `events` 表**——采集确认 vs 夜间规划，N3 简报也会分叉。  
4. **多一个 L2 聊天面**，但 20:00 根本不聊天。

不推荐把规划塞进 L1：违反 GRILL「L1 不参与逐条分类/抽取/工具循环，只收摘要」。

### 3.3 M2 里「规划员」落在哪

| 活 | 谁做 | 模型 |
|---|---|---|
| 读窗、重叠、写表、推钉钉 | `no_agent` cron + `plobi.agenda` | 无 |
| 可选 `summary` 润色 | 日程 L2 的便宜路由（与 butler polish 同级） | L2 |
| 「明天安排 / 写早报」 | 现有 `plobi_secretary_ask` → `l2_agenda` | 早报仍 aigw `workbuddy/*`，F2 退路不变 |
| 对人说人话 | L1 **只改编摘要** | L1 |

---

## 4. 人批：钉钉与看板同一状态机

### 4.1 不新开确认 UI

规格已冻三处入口等价（[console-ui.md](console-ui.md) §4.1）：对话卡 / 右栏 / 钉钉 `确认N`·`忽略N`。卡片正文冻在 §7。

计划头走**同一条** ADR-0009 机器：

```
pending ──确认──→ confirmed
pending ──忽略──→ dismissed
pending ──24h──→ expired（进早报，不自动落定）
empty 的「知悉」可记 confirmed，不进改动率
```

- 短序号与 `events.confirm_seq` **同一命名空间**（实现时 `MAX` 要同时看两张表，避免 #3 对上两件东西）。  
- 回复解析继续用 `dispatch.parse_reply`（`确认12` / `忽略12`）。  
- 看板上就是现有待确认卡 + 确认/忽略，标题「明日计划」，来源行用 §1.3 的 evidence。  
- **不做**：新页面、新 modal、新「批准计划」按钮族、新交互卡片模板、新工具名（`agenda_propose` 仍只服务事件卡）。

忽略计划 = 否决**今夜这份安排**。`events` 一行都不动。次日开口说「昨夜计划被忽略」，以看板事实为准。

确认计划 = 接受安排。**不**自动 `confirm` 窗内仍 `pending` 的事件——事件人批与计划人批同协议、不同对象。

### 4.2 C2 / C3 与「任务板」

PLAN §5.3：C2 晨报+一键批；C3 批准后进时间轴与任务板。

诚实边界：

- **时间轴** = 已有 L1 右栏日程轨（当日+次日，`GET /api/agenda` live）。确认后按 `plan_items.sort_order` 排；10 秒内可见（现有 ≤8s 轮询）。  
- **任务板** ≠ 新看板。`GET /api/agents/:id/board` 规格写明 **mock only、M1 不做**（ui-l1-console-spec §5）。`run_secretary_ask` 注释也写了 No kanban。C3 的 `kind=task` 就是已在 `events` 里的任务，仍走日程轨。  
- 晨推可复用 B5 07:30 早报：**多一段**昨夜计划状态（空 / 待批 / 已批 / 已忽略），不新开推送产品。

Wave C 若要让看板列出计划头，必须**先**改 ui-l1-console-spec §5，再改 `types.ts`。Agent 不得先改类型文件（规格原话）。

---

## 5. L1 只收摘要

GRILL：「L1 **不参与**逐条分类、抽取与工具循环，只收摘要。」ADR-0011 同文。

| 允许进 L1 | 禁止进 L1 |
|---|---|
| `summary` 一段 | `plan_items[]`、消息 `snippet` 列表 |
| `for_date`、`status`、`event_count`、`conflict_count`、`empty`/`stale` 布尔 | 逐条抽取、逐条确认循环 |
| 早报正文（已是生成结果） | 20:00 让 L1「看一下明天怎么排」 |

20:00 不叫 L1。可选润色只打 L2。L1 工具循环仍只许派工窄口（名单 / 派给日程 L2 / 等回执）。终答用模型栏当时选中的 L1 模型把摘要说成人话（§8.2 U1：不解释调度）。

M1 工具回传里已有 `today_events` / `tomorrow_events` 短列表（`pipeline.agenda_window_summary` L305–337）。M2 **不得再附** `plan_items` 或原文。Wave C 若收口，L1 侧应优先念 `plan.summary`，事件列表只留给 C3 轨迹，不喂抽取。

---

## 6. 与 M1 派工骨架的接缝

### 6.1 今天「明天安排」做什么

`plobi_secretary_ask` + `intent=refresh_agenda`（`registry.py` L449–538）：

1. S2 找到或自建**一个** `l2_agenda`  
2. `refresh_agenda`：chatlog 健康检查 → **一轮**采集 → 今日+次日 events 摘要（`pipeline.py` L341–358）  
3. 死门：采集不通则 `ok: false`，L1 明说，不编  
4. 前端 busy 下降沿刷右栏（WP-G2）；C3 认现有 JSON 键（WP-G5）：`agent.id`、`agenda.events`、`briefing`、`route`、`dead`

**没有**「昨夜计划」字段。次日开口只会 refresh，念的是采集后的事实，不是 20:00 的安排。

### 6.2 设计通过后的读法（仍不新 intent）

同一句、同一工具、同一日程 L2。刷新**之后**读 `daily_plans` where `for_date = 明天`：

| 库里的计划 | 工具回传 `plan`（意图；**现在不改代码、不改 types.ts**） | L1 终答 |
|---|---|---|
| `confirmed` / `pending` | `status` + `summary` + 计数 + `stale?` | 先说昨夜安排，再提刷新是否有新事实 |
| `empty` | `status=empty`，诚实空句 | 「昨天晚上写过：明天没有日程」 |
| `dismissed` | `status=dismissed` | 「昨夜计划被你忽略，下面是看板事实」 |
| 无行 | `status=missing`，「昨夜未生成计划」 | 不编计划；只陈述刷新后的 events |

`write_briefing`：有可用计划时，早报输入以 `plan.summary` + 冲突计数为先，**不要**再做一次逐条抽取。无计划则维持 M1：用 `agenda` 摘要生成。`route: workbuddy|fallback` 不变。

Z4 仍成立：等的是**一轮刷新**，不是等规划模型。读计划是本地 SQLite，不另开等待。

### 6.3 stale

确认（或待批）之后，窗内 `events` 集合与写出时的 `event_id` 集不同（夜间改期、晨间新消息）→ 读时算 `stale=true`。摘要加一句「计划生成后日程有变，以看板为准」。不自动重排；下一 20:00 再覆盖未确认稿。

### 6.4 明确不做的接缝

- 不新增 `intent=read_plan` / `intent=plan_tomorrow`  
- 不把规划派到第二个 L2  
- 不在 L1 里展开 items 再排一遍  
- 采集不通时仍死门；**不准**用昨夜计划假装今天采到了

---

## 7. 复用调研（O3，短）

| 候选 | 结论 |
|---|---|
| 现有 `events` + ADR-0009 + butler `no_agent` cron | **采用**。计划只是事实之上的一夜快照 |
| 新 L2 人格 / 新确认产品 / 新看板 | **放弃**。S2、§4.1 三入口、mock 任务板 |
| 外部日历规划库、LangGraph | **放弃**。MVP 不引入 LangGraph（ADR-0006）；重叠检测不必上库 |
| 把计划写入 Mind 当真源 | **放弃**。ADR-0007。确认后一段摘要可经现有 `mind_sync` 进 Loom，与每日日程摘要同路，不新 API |

---

## 8. 门禁：已解除（通过后按片写码）

下列曾禁止，**2026-09-06 起改为按片实现**（C1 算法/cron · C2 人批 · wire 回传）：

- `store.py` / `service.py` / `router.py` 建表或改运行时语义  
- `cron_evening_plan.py` 及注册进 `--all`  
- 改 `plugins/**`、`plobi_secretary_ask` 回传、desktop 计划 UI  
- 向 `apps/desktop/src/app/console/types.ts`（或任何桌面 API 类型）加 `plan` / `dailyPlan` 等字段  
- 扩大 S2、注册 `l2_planner` Agent、新 REST（含 `/api/agenda/plans`）  
- 实现级「先打一版表结构再说」

W2 只允许：本文、ADR-0012、进度一行。实现顺序在关门之后：

| 片 | 做什么 | 验收（PLAN §5.3） |
|---|---|---|
| C1 | 表 + 20:00 + 冲突 + 空计划 | cron 真跑；空日程诚实空计划 |
| C2 | 钉钉/看板同一状态机；早报带计划态 | 手机能批；无第三套 UI |
| C3 | 确认后右栏时间轴按计划序 | 10 秒内可见 |
| 课表 | 仅当有课表文件，`source=timetable` 已在枚举里 | 次日课出现在计划项里（evidence=`event`） |

**M2 开门**仍是 PLAN §5.3：M1 Demo 关门 **且** 采集真有次日事件（否则除空计划外都是空转）。  
**M2 关门**：连续 7 天有次日计划（空计划算「有计划」）；人改动率 ≤ 20%（非空计划 + 沿用 §3 日程口径）。

---

## 9. 待你批的四条方向

> **状态注（2026-09-30 补）**：下面四条**都已批准并落地**——规划员复用 `l2_agenda`（ADR-0012 在册）、
> 计划进 `daily_plans` + `plan_items`（含 §10 的锚点与项目块两种来源）、人批不新开 UI、Wave C 先过设计再写码。
> 标题保留当时的原话（`唯方向` 是原件里的写法），因为 §9 是批准范围的记录，不是待办队列；
> 现行排期与关门条件看 [ROADMAP.md](../ROADMAP.md) §4 M2。

1. **规划员复用 `l2_agenda`**，不新建 role、不扩大 S2（ADR-0012）。  
2. **计划进新表** `daily_plans` + `plan_items`，每条 evidence 指向 event 或（抄自 event 的）消息；空窗写 `empty`。  
3. **人批不新开 UI**。  
4. **本设计通过前不写 Wave C 产品码。**

否决其中任何一条再改文档，不要先写码。


---

## 10. 全天作息表：三桶模型（C4 作息锚点 / C5 项目块 / C6 每日回访）

> 本节是 2026-09-06 那份《M2 设计增补提案》的**落地结论**（提案原件已于 2026-09-30 按「落地即删」并入本节后删除；
> 原文用 `git log --diff-filter=D -- Docs/proposals/routine-anchors.md` 取回）。
> 交付状态：C4 作息锚点、C5 项目节奏块、C6a/C6b 回访卡 **均已验收**（R-005 / R-006 / R-007）；
> 本节写的是**怎么算对**，M2 与后续改动照此打靶。

### 10.1 用户诉求原话（第一手证据，2026-09-06，附手机日历截图）

> 「我希望日常表是安排好我一整天的学习生活，就像我手机上的日历。包括吃饭睡觉的起止时间。因为我有时候会忘记规划，
> 也因为信息不全忘记安排一些事情，还有我的 projects 如果不安排进去的话，我有时候也会忘记推进而荒废时间。」

截图是 Samsung 日历日视图：**一条时间轴铺满全天，生活、学习、项目混排**（2:30 simulation、4:30 modeling、7:00 Guitar、
Take a Shower、9:00 Code、10:00 Game、Sleep）。

### 10.2 三桶：一天的三种来源

| 桶 | 是什么 | 落在哪 | evidence 口径 |
|---|---|---|---|
| **① 事实事件** | 课、会、DDL —— 从采集 / 课表 / 手动来 | `events` 表，词表**不动**（`meeting/ddl/class/task`） | 消息或来源（现有） |
| **② 作息锚点** | 起床、三餐、睡觉等**用户一次性授权的固定作息** | 模板表 + 每日实例化为计划项 | `{"kind":"routine","template_id":"…"}` —— **不是 AI 编造，是用户授权的固定事实** |
| **③ 意向块** | 项目推进 / 爱好块，由项目清单 + 节奏配置（每周目标时长、下次 DDL、上次推进时间）驱动 | `plan_items` 的新来源 | `{"kind":"project_block","project_id":"…","pace":"weekly_hours:6"}` |

算法在 §2.2 四步之后加一步：**①铺底 → ②锚点入位 → ③空窗按优先级/临近 DDL 填意向块 → 冲突标注不变**。
依然零 LLM 抽取；意向块的挑选与排序先用确定性规则（DDL 近者优先），LLM 排序是可选后置。

### 10.3 对 §1.1 / §1.3 两条硬规则的**显式修订**

1. 「cron 不得补一块作业/通勤来填空档」→ 改为：不得**编造事实**补空；**用户授权的作息锚点与项目节奏是合法计划来源**，
   但必须带 §10.2 那个 evidence。这条区分是整件事的关键：**固定配置 ≠ 幻觉**。
2. 「本设计不扩 kind/source 枚举」→ 锚点与项目块**只进 `plan_items` 的来源字段**，`events` 事实表词表不动 ——
   看板因此仍分得清「事实」与「安排」。
3. §3 规划员复用 `l2_agenda`、L1 只收摘要、人批走 ADR-0009 同一状态机 —— **全部不变**。

### 10.4 不变式（诚实性边界）

- 锚点**未经用户配置不得出现**；项目块**不得超过节奏上限**；空窗填不下的要计划在头部列出「今日未能安排：<项目>+原因」。
- 吃饭/睡觉**可以让位**（用户临时约了饭局 → 锚点让位并标注，**不改事实**）。
- 改动率口径不变：锚点与项目块的确认/忽略同样计入 ADR-0009 台账。
- M2 只负责「排进一天」；「推进了没有、产出对不对」归 M3 验证层。

### 10.5 C6 每日回访：让秘书越排越懂你

| 环节 | 做什么 | 靠什么 |
|---|---|---|
| 触发 | 每天固定时间（默认 21:30，可改）生成「回访简报」 | 现有 cron 骨架（no_agent 起草） |
| 选题 | **确定性差异**而非瞎聊：日历新增/改动、被忽略或驳回的安排、项目块连续未推进、改动率异常那类、空窗 | `events` diff + `action_log` 台账 + C4/C5 配置 |
| 起草 | L2 便宜模型把差异写成 2–3 个具体问题 | L2 路由（与早报润色同级） |
| 开口 | 秘书主动发问（桌面窗口；~~钉钉双向~~ **已作废**，裁定 28.1 只留单向日报，所以自由文本回复只发生在桌面） | L1 同一张嘴（裁定 43/44：不因此多开会话） |
| 落地 | 回答直接改配置：练琴时间 → 作息模板（C4）；每周想推多久 → 项目节奏（C5）；找资料/规划路线 → 走派工骨架 | C4/C5 配置面 + `SPEC-FINAL §派工骨架冻结` |
| 反思 | 某类安排总被改 → 反推缺什么数据，产出**机制补全提案**等用户批 | 改动率口径 + X4「夜校」的日间轻量版（只出方案） |

**四条硬边界**：① 问题必须 evidence 驱动，只问真实观察到的差异，不编话题不寒暄；② L1 成本纪律不破 —— 准备在 L2，
L1 只说人话和听；③ 提问属低风险（L1a 可直接做），**改时间表/改配置仍须人批**（L1b）；④ 每天**一次**、问题 ≤3 个，
连续被忽略 3 天自动降频为每周。访谈结论**沉淀进 Mind 画像**，不散在聊天记录里。

> 一句话定位：**C4/C5 让秘书排得出你的一天，C6 让秘书越排越懂你**——「主动型」三个字真正兑现的是后者。

### 10.6 验收口径

- 配一份含睡眠/三餐的作息模板后，次日计划含锚点且时间正确；
- 给任一项目配每周节奏后，空窗出现推进块，evidence 能点回项目；
- 批准/忽略走现有状态机，**无新 UI**；
- 「明天的日常安排是什么」的终答按时间轴念出全天（含锚点与项目块）——这条已由 `WP-QUERY-DAY` 落地。
