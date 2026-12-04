# Changelog

Plobi 的变更记录分两处，各管一件事，不要往同一个地方塞两种用途。

| 位置 | 记什么 | 谁看 |
| --- | --- | --- |
| [apps/desktop/CHANGELOG.md](apps/desktop/CHANGELOG.md) | 按版本汇总用户可感知的变更，一条一句话 | 想翻历史的人 |
| [docs/plobi/releases/](docs/plobi/releases/) | 每一版的正式发布说明：中文正文 + 英文附件，发版时手写 | 发布页读者 |

发版流程见仓外 [Docs/runbooks/release.md](../Docs/runbooks/release.md)（本仓 `docs/` 下不放第二套发版文档）。

新增一版时两处都要动：先在 `docs/plobi/releases/` 写中英两份说明，发版后再把要点摘进 `apps/desktop/CHANGELOG.md`。
