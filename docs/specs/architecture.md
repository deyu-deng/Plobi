<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# North Star 架构（最终形态）

真源决策见 [SPEC-FINAL.md](../SPEC-FINAL.md)。短期 MVP 目标见 [ROADMAP.md](../ROADMAP.md) §4 M1。

## 角色

```mermaid
flowchart TB
  Human[Human_review_and_ideas]
  DingTalk[DingTalk_stream_bot]
  App[Plobi_App_future]
  Board[Desktop_agenda_board]
  L1[L1_secretary_best_model]
  L2[L2_project_agents_cheap_models]
  L3[L3_gui_executors_pico_hid]
  Mind[Mind_knowledge_and_profile]
  State[SQLite_runtime_state]

  Human --> DingTalk
  Human --> Board
  Human --> App
  Human --> L1
  DingTalk --> L1
  App --> L1
  L1 --> L2
  L2 --> L3
  L1 --> Mind
  Mind --> L1
  Mind --> L2
  L2 --> State
  State --> Board
  L2 --> DingTalk
```

| 层 | 职责 | 算力 |
|---|---|---|
| **L1** | 统筹、决策、派工、与你对话；只收摘要 | 市面最好（当前 GLM-5.3-Flash） |
| **L2** | 每项目/专职任务一个，领域闭环，有记忆 | 便宜模型或 aigw 聚合 |
| **L3** | 专能子 Agent + GUI 闭源软件执行体 | 尽量零 token（Pico HID） |

| 存储 | 用途 |
|---|---|
| **Mind** | 知识与画像真源；`MIND_ROOT` + 单 git remote |
| **SQLite** | 运行时状态（日程 / DDL / 任务），ADR-0007 |

## 原则

1. **品牌独立**：Plobi 产品契约不变；底座可替换。  
2. **先复用再自建**：全 GitHub + oss-reuse.md（内部文档，不公开）（O3）。  
3. **深模块 W1**：胖在 L2 领域包与 Mind；L1 不吞脏上下文。  
4. **FE/BE 分离**：UI 只走 HTTP；桌面端统一经 `apps/desktop/src/plobi.ts` 的 `window.plobiDesktop.api({ path })`，页面内禁裸 `fetch`。  
5. **设计一致**：桌面新界面遵守 `apps/desktop/DESIGN.md`（复用 primitive、只用 token、四语言同步）。

## 成本纪律

L1 用旗舰模型（推理成本为硬约束），因此：

- L1 **不进**工具循环、不做逐条分类抽取，只接摘要与决策请求。
- L1 与 L2 **独立会话**，不在同一条消息历史中切换模型。
- 分类 / 抽取 / 执行下放 L2；能用 GUI 免费额度的下放 L3。

## 派工与额度（2026-08-30）

- 任务分配由 **L1 自主完成**：任务板 + 窄接口四件套（派工 / 状态 / 预览 / 批准），人只批门禁。
- L2 = **每项目一个常驻 Agent**；L1 挑额度源（便宜 API 优先，aigw 聚合桌面端免费额度兜底）。
- L2 调用 L3 子 Agent **数量不设限**，只受全局并发上限与额度上限约束（护栏值见 `docs/specs/slice-map-v1.md` B4）。
- 最终形态拓展 X1–X7 见 [SPEC-FINAL.md](../SPEC-FINAL.md)「最终形态拓展」节。

## 人机面演进

1. **现在**：Electron 内置日程看板（ADR-0008）+ 钉钉 Stream 双向机器人（推送 + 文本确认）。  
2. **以后**：独立 Plobi App 承接手机指挥面；钉钉降级为通知通道。

## Mind 接线

- 适配：`plugins/memory/mind/`（当前为空壳，按切片做实；合规见 `docs/specs/memory-adapter.md`）。  
- **读**：L2 直读自己项目子树；L1 读画像。  
- **写**：统一经不带 LLM 的串行写入服务（安全前缀 + 批量提交 + verifier 预检）。  
- **边界**：Mind 存知识与画像，不存高频运行时状态。

## GUI 执行体与设备

- Marvis 等闭源 GUI 走 L3；协议可用的表面走 aigw。  
- Pico 仅一只 → **优先级队列**（前台交互 > 时效任务 > 夜间批量），带时间片与抢占（ADR-0011）。  
- 夜窗可配置；供电 K3 降级策略见 [risk-and-gates.md](./risk-and-gates.md)。
