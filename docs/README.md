---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_d1566831f89c11f1b0e9525400dc9a98
    ReservedCode1: Ex3jlfX1uoUv4EpjoFQ/q+fwiypLlYw7FnCz9VvSz48HE5uLODZ+qMPDMyOMTW43VJPnLenbvBbi9l9aP1IhCK6jahIxfPcqWSnMJF6Pz0L3aM/XSzV45F+MhHJGxNUm64BdBgiuCmuyB0AxZZHKmg7EDFJtbzMb2HzMwwJhusuU1hkApLphnENnId8=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_d1566831f89c11f1b0e9525400dc9a98
    ReservedCode2: Ex3jlfX1uoUv4EpjoFQ/q+fwiypLlYw7FnCz9VvSz48HE5uLODZ+qMPDMyOMTW43VJPnLenbvBbi9l9aP1IhCK6jahIxfPcqWSnMJF6Pz0L3aM/XSzV45F+MhHJGxNUm64BdBgiuCmuyB0AxZZHKmg7EDFJtbzMb2HzMwwJhusuU1hkApLphnENnId8=
---

# docs/

本目录分两层：**可公开的项目级文档**与**实现级细节**。

> **内部文档不在本仓库。** 进展流水、裁定原文、设计草案、上游 PR 参考、
> 含机器特有权重的运行手册，都在仓库同级的 `../Plobi-Internal/`
> （独立 git 仓，只 commit 不 push）。分工原因见
> [ARCHITECTURE.md §7](./ARCHITECTURE.md#7-项目级文档在哪重要)。

## 先读这个

**[ARCHITECTURE.md](./ARCHITECTURE.md)** —— 总览与导航。讲清楚分层怎么切、
40+ 个顶层目录各自干什么、一次调用怎么走、质量闸门在哪、与上游 Hermes 的边界。

新贡献者请从这里开始，不要直接翻代码。

## 项目级文档（公开）

### 形态与路线

| 文档 | 内容 |
|---|---|
| [`SPEC-FINAL.md`](./SPEC-FINAL.md) | 产品形态契约（已冻结）。三条主轴、L1/L2/L3 分层、验收面 |
| [`ROADMAP.md`](./ROADMAP.md) | 路线图与当前真实状态快照 |

### 架构决策记录

[`adr/`](./adr/) —— 12 份 ADR，一份一个不可逆决策，含被否决的备选方案。

新增 ADR 用 [`templates/adr.md`](./templates/adr.md)。

### 实现规格

[`specs/`](./specs/) —— 18 份实现级规格，一份一个子系统：

| 主题 | 文档 |
|---|---|
| 底座架构 | [`specs/architecture.md`](./specs/architecture.md) |
| 日程与计划 | [`specs/agenda-board.md`](./specs/agenda-board.md)、[`specs/planning-layer.md`](./specs/planning-layer.md) |
| 多 Agent 协作 | [`specs/agent-coordination.md`](./specs/agent-coordination.md) |
| 记忆与水合 | [`specs/memory-adapter.md`](./specs/memory-adapter.md) |
| 会话历史 | [`specs/session-history-sync.md`](./specs/session-history-sync.md) |
| 能力与风险闸门 | [`specs/capabilities.md`](./specs/capabilities.md)、[`specs/risk-and-gates.md`](./specs/risk-and-gates.md)、[`specs/hard-gates.md`](./specs/hard-gates.md) |
| 桌面 UI | [`specs/ui-master.md`](./specs/ui-master.md)、[`specs/console-ui.md`](./specs/console-ui.md)、[`specs/desktop-design-system.md`](./specs/desktop-design-system.md)、[`specs/settings-taxonomy.md`](./specs/settings-taxonomy.md)、[`specs/shell-slots.md`](./specs/shell-slots.md) |
| 插件与 API | [`specs/plugin-surfaces.md`](./specs/plugin-surfaces.md)、[`specs/api.md`](./specs/api.md) |
| 多设备 | [`specs/multi-device-sync.md`](./specs/multi-device-sync.md)、[`specs/multi-device-folder-mount.md`](./specs/multi-device-folder-mount.md) |

新增规格用 [`templates/spec.md`](./templates/spec.md)。

### 运行手册

[`runbooks/release.md`](./runbooks/release.md) —— 发版流程（改号 → 写说明 →
本地自检 → 合 main → 出包 → 挂附件 → 核资产）。

其余运行手册属内部文档，见 `../Plobi-Internal/runbooks/`。

## 实现级文档（随代码走）

### 额度聚合网关（原 bezel）

把桌面 AI 应用的额度聚合成一个本地 OpenAI 兼容接口。

| 文档 | 内容 |
|---|---|
| [`hub/README.md`](./hub/README.md) | 网关全貌：账号池、智能调度、粘性会话、熔断计费 |
| [`hub/ANTIGRAVITY_IMPLEMENTATION.md`](./hub/ANTIGRAVITY_IMPLEMENTATION.md) | Antigravity 适配器实现报告 |
| [`hub/ANTIGRAVITY_VERIFIED.md`](./hub/ANTIGRAVITY_VERIFIED.md) | Antigravity 端到端验证（已确证消费真实额度） |
| [`hub/CURSOR_INTEGRATION.md`](./hub/CURSOR_INTEGRATION.md) | Cursor 适配器：gRPC 协议未完成，当前为 skeleton |
| [`hub/GUI_AUTOMATION.md`](./hub/GUI_AUTOMATION.md) | GUI 自动化路线：Marvis / WorkBuddy 控件抓取 |
| [`hub/quality-baseline.md`](./hub/quality-baseline.md) | 网关质量基线 |

> `hub/` 下文档正文里的 `bezel/`、`python -m bezel` 是 2026-12-13 摘壳前的路径。
> 现状：`providers/hub/`、`python -m providers.hub`。正文保留原样以对应当时的实测记录。

### 分层模型

| 文档 | 内容 |
|---|---|
| [`provider-layer.md`](./provider-layer.md) | provider layer：46 个模型供应商插件 |
| [`guest-layer.md`](./guest-layer.md) | guest layer：客席，外部 AI 应用的会话 |
| [`software-dual-plugin.md`](./software-dual-plugin.md) | 一家软件拆成两个插件（额度 + 客席）的模式 |
| [`plugin-platform.md`](./plugin-platform.md) | 插件平台机制 |

### 上游底座机制

[`plobi/`](./plobi/) 下 7 篇来自上游 Hermes 底座的英文机制文档：会话生命周期、
流式支持、OpenAI API server、多网关、relay connector 契约、chronos 托管 cron、
网络出口隔离。

**注意**：自 R-038「路线 A：放弃同步上游」之后，底座真实行为以本仓代码为准，
这 7 篇只当参考，不当契约。

## 旧名对照

2026-12-15 仓库根上移（原 `Plobi-Desktop/Code/` 的内容即现在的仓库根），文档仓也随之
改名并下移。本目录下的历史文档（尤其 `adr/`，属裁定原文、只加注不重写）里仍会出现旧名，
按此对照：

| 旧写法 | 现在指 |
|---|---|
| `Docs/`、`Plobi-Desktop/Docs/` | 本目录 `docs/` 或 `Plobi-Internal/`——看引用的是公开文档还是内部文档 |
| `Code/`、`Plobi-Desktop/Code/` | 仓库根（即本文件上两级） |
| `../Docs/xxx` | 公开的看 `xxx`，内部的看 `../Plobi-Internal/xxx` |

`adr/` 里的旧名一律保留原样：ADR 是当时的决策记录，改路径等于篡改证据。

## 约定

- 新增文档前先看 ARCHITECTURE.md，别和已有分层文档重复——`docs/` 根下四份
  分层文档就存在过定位重叠，收敛结论以 `software-dual-plugin.md` 为准。
- 文件名全小写 kebab，不带日期、不带波次编号、不带里程碑号，直接说清讲什么。
- 阶段性文档落地即删，过时即删不归档。
- 公开文档里不写本机绝对路径、不写个人运行时数据规模；路径一律用
  `<repo-root>` / `$PLOBI_HOME` / `$MIND_ROOT` 占位符。
- 内部内容（进展流水、裁定原文、含个人路径的手册）写 `../Plobi-Internal/`，不写这里。
*（内容由AI生成，仅供参考）*
