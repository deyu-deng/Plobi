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

仓内技术文档。这里只放**实现级细节**——必须跟着代码走才能保持正确的内容。

> 项目级真源（形态契约、路线图、裁定记录、ADR）在仓库同级 `../Docs/`，
> 不在本仓库内。分工原因见 [ARCHITECTURE.md §7](./ARCHITECTURE.md#7-项目级文档在哪重要)。

## 先读这个

**[ARCHITECTURE.md](./ARCHITECTURE.md)** —— 总览与导航。讲清楚分层怎么切、
40+ 个顶层目录各自干什么、一次调用怎么走、质量闸门在哪、与上游 Hermes 的边界。

新贡献者请从这里开始，不要直接翻代码。

## 按主题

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

## 约定

- 新增文档前先看 ARCHITECTURE.md，别和已有分层文档重复——`docs/` 根下四份
  分层文档就存在过定位重叠，收敛结论以 `software-dual-plugin.md` 为准。
- 文件名不带日期、不带波次编号，直接说清讲什么。
- 项目级内容写 `../Docs/`，不写这里。
*（内容由AI生成，仅供参考）*
