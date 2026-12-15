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

# docs/plobi/ — 底座机制说明

本目录放**上游 Hermes 底座**的英文机制文档：讲底座本身的形状，不随 Plobi 的
MVP 排期变，所以按「实现级细节若确需随代码走才写进本仓」的规矩随代码走。

## 七份机制文档

| 文档 | 讲什么 |
|---|---|
| [`session-lifecycle.md`](./session-lifecycle.md) | 会话从创建到回收的完整生命周期（状态迁移、持久化点、失败恢复） |
| [`streaming-support.md`](./streaming-support.md) | 流式输出的分层支持（provider → agent → 传输层） |
| [`openai-api-server.md`](./openai-api-server.md) | 内置 OpenAI 兼容 API server 的路由与鉴权 |
| [`multi-gateway.md`](./multi-gateway.md) | 多网关并存与路由选择 |
| [`relay-connector-contract.md`](./relay-connector-contract.md) | relay connector 的接口契约 |
| [`chronos-managed-cron-contract.md`](./chronos-managed-cron-contract.md) | chronos 托管定时任务的契约 |
| [`network-egress-isolation.md`](./network-egress-isolation.md) | 网络出口隔离机制 |

共约 2,637 行。标题里的「Plobi Agent」是 R-038 改名扫描换上去的，原文来自上游。

## 怎么用这几份

**只当参考，不当契约。** R-038「路线 A：放弃同步上游」之后，底座的真实行为
以本仓代码为准——这些文档描述的是上游当时的形状，本仓可能已经改过。
读它们是为了**懂底座的骨架**，判断某个行为「本来就该这样」还是「我们改出来的」；
要确认现状一律读代码。

## 同目录其余内容

| 路径 | 是什么 |
|---|---|
| [`profiles/`](./profiles/) | profile 模板。`master/config.yaml` 文件在，但**裁定 6：不创建 `master` profile**，勿据此启用 |
| [`releases/`](./releases/) | 每一版的正式发布说明（中文正文 + 英文附件），发版时手写 |

发版流程见 [`../runbooks/release.md`](../runbooks/release.md)。

## 其余文档去哪找

| 你要的 | 去哪 |
|---|---|
| 总览与导航、目录职责、调用走向 | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) |
| 形态契约、路线图、ADR、子系统规格 | 本仓 [`../`](../)（入口 [`../README.md`](../README.md)） |
| 额度聚合网关（原 bezel）文档 | [`../hub/`](../hub/) |
| 进展流水、裁定原文与作废链、设计草案 | 仓库根下的 `Plobi-Internal/`（独立仓，不随公开仓分发） |

*（内容由AI生成，仅供参考）*
