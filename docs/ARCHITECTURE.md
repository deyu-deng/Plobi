---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_d0b48b77f89c11f1aa13525400ffa3eb
    ReservedCode1: i2MTUf4rhyl/YgckeEMimW9Np5mV4ZpegeT93AmS3JAk/dpFz05gvqGN61KYLNuRlKi8Fb9iG3W8uKnTDS42dtT5/khUfgmCeNJEKkqNGckrk1nvKmU/6EhnZwg7z4lNhQqrp/rw0YLKxGZqKt2Nin7GA6BACfABUqDk2gcfW0388JSP+AAhlibaIEw=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_d0b48b77f89c11f1aa13525400ffa3eb
    ReservedCode2: i2MTUf4rhyl/YgckeEMimW9Np5mV4ZpegeT93AmS3JAk/dpFz05gvqGN61KYLNuRlKi8Fb9iG3W8uKnTDS42dtT5/khUfgmCeNJEKkqNGckrk1nvKmU/6EhnZwg7z4lNhQqrp/rw0YLKxGZqKt2Nin7GA6BACfABUqDk2gcfW0388JSP+AAhlibaIEw=
---

# Architecture

> 本文是 Plobi 代码库的**总览与导航**。它只回答「东西在哪、怎么连起来」，
> 不复述各子系统细节——细节在文末的细分文档里。
>
> 最后核对：2026-12-15，对应 `main@21f2d47`。仓库 7,988 个受版本控制文件，
> 其中 Python 3,848 / TypeScript 1,795。

---

## 1. Plobi 是什么（从架构看）

Plobi 是一个 Electron 桌面应用，外壳是 TypeScript，核心是一个 Python 后端。

它解决的问题不是「跑一个模型」，而是**调度多个互不相通的 AI 工具的额度**：桌面 AI 应用
（Cursor、Antigravity、WorkBuddy、Marvis、DevEco）各自养着自己的免费额度，互相看不见。
Plobi 站在它们上面，把额度聚合成一个池子，再按任务把活派下去。

因此架构上有两条独立的主轴，理解 Plobi 的大部分困惑都来自把这两条混成一条：

| 轴 | 关心什么 | 落点 |
|---|---|---|
| **会话轴** | 用户这句话怎么被理解、拆解、执行 | `agent/` → `plugins/plobi-core/` |
| **额度轴** | 这次调用用谁的额度、还剩多少、坏了换谁 | `providers/` → `plugins/model-providers/` |

两条轴在 `providers/runtime/registry.py` 交汇：会话轴要发出一次模型调用时，
向额度轴索取一个健康的 leg。

---

## 2. 运行时拓扑

```
┌─────────────────────────────────────────────────────────────┐
│  Electron 主进程            apps/desktop/electron/           │
│  产物: dist/electron-main.mjs                                │
│  职责: 拉起后端 / 健康探测 / 密钥对账 / 窗口生命周期          │
└───────────────────────────┬─────────────────────────────────┘
                            │ spawn `plobi serve`
                            │ （旧运行时回退 `dashboard --no-open`）
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  Python 后端                 plobi_cli/                      │
│  默认 bind 127.0.0.1:<ephemeral>                             │
│  PLOBI_LAN=1 时 bind 0.0.0.0:8787                            │
│  （见 electron/backend-command.ts 的 WP-H1-LAN 注释）         │
└───────────────────────────┬─────────────────────────────────┘
                            │ WebSocket RPC
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  渲染进程            apps/desktop/src/                       │
│  React 19 + Vite，三栏 console                               │
└─────────────────────────────────────────────────────────────┘
```

**关键约束**：聊天**不走** `POST /api/chat`，走 gateway 的 WebSocket RPC。
这是架构裁定（`Docs/DECISIONS.md` 裁定 2），不是实现偏好。

启动链路上的纯函数（可脱离 Electron 单测）都在 `electron/` 下独立成文件：
`backend-command.ts` 决定用哪个子命令、`backend-ready.ts` 等就绪、
`backend-probes.ts` 探活、`backend-env.ts` 组装环境变量、`bezel-key-reconcile.ts` 对账网关密钥。

---

## 3. 目录 → 职责

顶层目录数量多且命名不直观，下表是唯一权威映射。

### 3.1 后端核心

| 目录 | 职责 | 备注 |
|---|---|---|
| `agent/` | Agent 运行时：上下文引擎、压缩、排队、模型适配器 | 含 `egress/` `lsp/` `pet/` `secret_sources/` `transports/` |
| `plobi_cli/` | CLI 入口（`plobi` 命令）与全部子命令 | 后端进程由它承载 |
| `gateway/` | 消息平台接入 + HTTP API 层 | `platforms/` 下有 qqbot、bluebubbles、msgraph、api_server |
| `tui_gateway/` | **WebSocket RPC 服务端** | `ws.py` `transport.py` `server.py` `event_publisher.py` |
| `cron/` | 定时任务注册表与调度 | |
| `tools/` | Agent 可调用的工具实现 | |
| `utils.py` | 跨模块公用 | |

### 3.2 额度与供应商

| 目录 | 职责 | 备注 |
|---|---|---|
| `providers/hub/` | **额度聚合网关**（原 `bezel/`，2026-12-13 搬迁） | OpenAI 兼容 `/v1/chat/completions`，启动 `python -m providers.hub` |
| `providers/runtime/` | provider 运行时：注册表、健康度、冷却、令牌库 | `registry.py` `legs.py` `model_health.py` `leg_cooldown.py` `tokens/` |
| `providers/apps/` | 具名应用的 provider 适配（如 `magpie/`） | 真源 `providers/apps/magpie/providers.yaml` |
| `plugins/model-providers/` | 46 个模型供应商插件 | **provider layer**，见 `provider-layer.md` |
| `plugins/guests/` | 客席插件：外部 AI 应用会话 | **guest layer**，见 `guest-layer.md` |

> `bezel` 一词在代码中大量残留，它是 **Quota Hub 的历史内部名**。
> 见到 `bezel` 一律理解为 `providers/hub/`。`apps/desktop/build/bezel/` 是打包产物，不是源码。

### 3.3 插件与技能

| 目录 | 职责 |
|---|---|
| `plugins/plobi-core/` | 核心插件：`facade.py` `master.py` `compute_router.py` |
| `plugins/` | 其他插件（485 文件） |
| `skills/` | 随包分发的内置技能 |
| `optional-skills/` | 可选技能，不默认安装 |

一家软件为什么拆成两个插件（额度插件 + 客席插件）——见 `software-dual-plugin.md`，
这是已经定型的模式，Cursor 是第一个走通的实例。

### 3.4 前端三面

| 目录 | 形态 | 说明 |
|---|---|---|
| `apps/desktop/` | Electron 桌面应用 | 主形态。`electron/` 主进程 + `src/` 渲染进程 |
| `ui-tui/` | 终端 TUI（Node） | 381 文件 |
| `web/` | 浏览器界面（Vite） | 142 文件 |

三套前端共享后端 RPC，不共享 UI 代码。`apps/shared/` 放跨端共享类型。

### 3.5 工程设施

| 目录 | 职责 |
|---|---|
| `tests/` | Python 测试（2,510 文件） |
| `ci/` | 已知失败基线：`known-test-failures.yml` `known-ui-test-failures.yml` 及对比脚本 |
| `scripts/` | 构建与发布脚本，含 `plobi/release_readiness.py` `bump_version.py` |
| `docker/` `nix/` `packaging/` | 三种打包路径 |
| `docs/` | 仓内技术文档（本文件所在） |
| `.github/workflows/` | 9 条流水线，见 §5 |

---

## 4. 一次调用的实际走向

以「用户在桌面端说一句话」为例：

1. 渲染进程 `apps/desktop/src/` 通过 WebSocket 连上 `tui_gateway/`，发出请求。
2. `tui_gateway/` 把事件交给 `agent/` —— 上下文引擎组装历史（`context_engine.py`、
   `context_compressor.py` 负责裁剪）。
3. `agent/` 需要模型调用时，向 `providers/runtime/registry.py` 索取 leg。
4. `registry.py` 检查各 provider 健康度（`model_health.py`）、冷却状态（`leg_cooldown.py`），
   授权额度，返回一个可用 leg。
5. 若这个 leg 指向桌面应用额度，实际请求从 `providers/hub/` 转发出去，
   用 `providers/runtime/tokens/vault.py` 里加密存放的凭据。
6. 结果沿原路回到 `tui_gateway/`，推送回渲染进程。

派工（把活拆给首席/名手/客席）发生在第 2 步与第 3 步之间，由
`plugins/plobi-core/` 承担，不改变上面这条链路的形状。

---

## 5. 质量闸门

`.github/workflows/` 共 9 条：

| 流水线 | 作用 |
|---|---|
| `lint.yml` | 双闸：ruff `PLW1514` + eslint error + `tsc --noEmit`（两套 tsconfig） |
| `test-suite.yml` | Python 测试，对比 `ci/known-test-failures.yml` |
| `ui-tests.yml` | Vitest（jsdom），对比 `ci/known-ui-test-failures.yml` |
| `arch-gates.yml` | 架构守门 |
| `release-readiness.yml` | `release_readiness.py` 校验 |
| `release-one-click.yml` | 四段式发版：name → gate → tag → verify |
| `release-desktop.yml` | 三平台构建 |
| `action-pin-audit.yml` | Action 必须 SHA 钉死 |
| `dependency-health.yml` | 依赖健康 |

**已知缺口**：全 workflow 无覆盖率采集（无 `--cov` / codecov）。
`lint.yml` `test-suite.yml` `ui-tests.yml` 带 concurrency 取消，其余六条没有。

**本地跑 UI 测试的前提**：`apps/desktop` 需 `npx vitest run --environment jsdom`。
注意 rolldown 原生 binding 与平台绑定，跨平台 `node_modules` 不可复用；
CI 用 `npm ci --ignore-scripts` 规避 node-pty 的 node-gyp 报错。

---

## 6. 与上游的关系

Plobi 是 **[Hermes Agent](https://github.com/NousResearch/hermes-agent)** 的 fork（MIT）。

这一点必须知道，否则会反复踩两个坑：

1. **`docs/plobi/` 里的 7 份英文机制文档**（session-lifecycle、streaming-support、
   openai-api-server、multi-gateway、relay-connector-contract、
   chronos-managed-cron-contract、network-egress-isolation）来自上游 Hermes 底座，
   讲的是底座形状。自 R-038「路线 A：放弃同步上游」之后，**底座真实行为以本仓代码为准**，
   这 7 份只当参考，不当契约。
2. **想改的东西该提到哪**：底座机制 → 本仓；通用 Agent 能力 → 可考虑回提上游；
   额度调度与派工 → 本仓独有，上游没有。

`pyproject.toml` 里 `description` 仍是上游原文，属未收尾的历史遗留，
以 README 定位为准。

---

## 7. 项目级文档在哪（重要）

文档按**能否公开**分成两处：

**在本仓库内**（`docs/`，clone 就有）：形态契约、路线图、ADR、实现规格、发版手册。
**在仓库同级 `../Plobi-Internal/`**（独立 git 仓，只 commit 不 push）：进展流水、
裁定原文与作废链、设计草案、上游 PR 参考、含机器特有权重的运行手册。

拆开的理由是后者含个人运行时细节（本机绝对路径、运行时数据规模、事故记录），
不适合随公开仓分发；不是遗漏。两边共用同一套命名与登记纪律。

| 想找 | 去哪 |
|---|---|
| 模块级实现细节、机制说明 | 本仓 `docs/`（本文件就是入口） |
| 最终形态契约、派工骨架 | [`SPEC-FINAL.md`](./SPEC-FINAL.md) |
| 范围与排期、M1 四条标准 | [`ROADMAP.md`](./ROADMAP.md) |
| 子系统实现规格 | [`specs/`](./specs/) |
| ADR（12 份） | [`adr/00xx-*.md`](./adr/) |
| 采集黑名单与隐私边界、三层 Agent | ADR 0010、0011 |
| 发版流程 | [`runbooks/release.md`](./runbooks/release.md) |
| 架构裁定与作废链（现至裁定 48） | `../Plobi-Internal/DECISIONS.md` |
| 进展流水、设计草案、其余手册 | `../Plobi-Internal/` |

---

## 8. 细分文档导航

| 主题 | 文档 |
|---|---|
| 额度聚合网关（原 bezel）全貌 | [`hub/README.md`](./hub/README.md) |
| Antigravity 适配器实现与验证 | [`hub/ANTIGRAVITY_IMPLEMENTATION.md`](./hub/ANTIGRAVITY_IMPLEMENTATION.md)，[`hub/ANTIGRAVITY_VERIFIED.md`](./hub/ANTIGRAVITY_VERIFIED.md) |
| Cursor 适配器（gRPC，未完成） | [`hub/CURSOR_INTEGRATION.md`](./hub/CURSOR_INTEGRATION.md) |
| GUI 自动化适配器（Marvis / WorkBuddy） | [`hub/GUI_AUTOMATION.md`](./hub/GUI_AUTOMATION.md) |
| provider layer（46 个模型供应商插件） | [`provider-layer.md`](./provider-layer.md) |
| guest layer（客席） | [`guest-layer.md`](./guest-layer.md) |
| 一家软件两个插件的模式 | [`software-dual-plugin.md`](./software-dual-plugin.md) |
| 插件平台机制 | [`plugin-platform.md`](./plugin-platform.md) |
| 上游底座机制 7 篇 | [`plobi/`](./plobi/) |

`docs/hub/` 下 5 份文档正文中的 `bezel/`、`Code/bezel/bezel/`、`python -m bezel`
均为 2026-12-13 摘壳前的路径，现状是 `providers/hub/`、`python -m providers.hub`。
文档顶部有同样声明，正文保留原样以对应当时的实测记录。

---

## 9. 改动前的注意事项

- **别在根目录新增平铺模块**。根目录已有 40+ 个平铺目录，是历史形态不是规范。
  新代码优先落到已有目录的语义位置；确属新领域才开新目录，并在此文 §3 补一行。
- **`providers/` 与 `plugins/model-providers/` 不是一回事**：前者是运行时与网关实现，
  后者是插件声明。改错地方会绕过插件加载。
- **`agent/` 与 `plugins/plobi-core/` 的分界**：通用 Agent 能力在 `agent/`，
  Plobi 特有的派工与指挥逻辑在 `plugins/plobi-core/`。
- 提交前请确认 `ci/known-test-failures.yml` 基线未被你新增的失败污染——
  基线是逐条比对，不是「允许失败」的白名单。
*（内容由AI生成，仅供参考）*
