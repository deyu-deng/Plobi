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
> 最后核对：2026-12-18（Rust + Tauri v2 主线重构）。

---

## 1. Plobi 是什么（从架构看）

Plobi 是原生 **Rust + Tauri v2 + React** 桌面智能体平台：桌面宿主 (`crates/shell`)、
本地网关与智能体运行时 (`apps/cli` + `crates/*`) 全量以原生 Rust 构建，并通过插件清单 +
MCP / ACP 标准协议把扩展能力解耦到进程外（支持 Python、Node/TS、Go、Rust、Shell 等任意语言）。

因此架构上有两条独立的主轴，加上一条可插拔扩展轴：

| 轴 | 关心什么 | 落点 |
|---|---|---|
| **会话轴** | 用户这句话怎么被理解、拆解、持久化、执行 | `crates/runtime` + `crates/state` + `crates/tools` |
| **额度与模型轴** | Provider 鉴权、热重载、OpenAI/Anthropic 流式适配 | `crates/providers` |
| **多语言插件轴** | 沙盒 UI (`plobi-plugin://`)、MCP 工具集、ACP 外置 Agent | `crates/plugin` + `crates/mcp` + `crates/acp` |

---

## 2. 运行时拓扑

```
┌─────────────────────────────────────────────────────────────┐
│  Tauri v2 桌面宿主           crates/shell/ (plobi-shell)     │
│  职责: 拉起 sidecar / 窗口托盘 / 原生 FS/Git/PTY / plugin:// │
└───────────────────────────┬─────────────────────────────────┘
                            │ spawn `plobi gateway` (默认 RustGateway；
                            │ `PLOBI_BACKEND_MODE=python` 可显式回退 legacy/)
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  原生 Rust HTTP+SSE 网关      apps/cli/ + crates/gateway/    │
│  默认 bind 127.0.0.1:<ephemeral> (`PLOBI_LAN=1` bind 8787)  │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTP REST + SSE (`/api/events`, `/api/chat/submit`)
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  共享传输 & 桌面渲染          apps/shared/ + apps/desktop/    │
│  HttpSseGatewayClient + React 19 + Vite + Nanostores        │
└─────────────────────────────────────────────────────────────┘
```

**关键约束**：
- **纯 HTTP + SSE 通信**：桌面端聊天通过 `POST /api/chat/submit` 提交回合、通过长连接
  `GET /api/events` 接收 `turn_start` → `text_delta` / `tool_start` / `tool_result` → `turn_done`
  事件流，以及 `POST /api/chat/interrupt`、`/api/approval/respond`、`/api/clarify/respond` 完成交互控制；不再新建 WebSocket JSON-RPC 依赖。
- **插件语言无关**：宿主只提供通用基础设施（`plobi-plugin://` 静态 UI 沙盒、能力授权、`stdio`/`streamable_http` MCP 与 `stdio` ACP 注册发现）。第三方插件通过 `plugin.json` 声明 `mcp` 或 `acp` 后端，由宿主以 `plugin:<name>` 命名空间动态挂载/卸载（不污染用户配置文件）。

---

## 3. 目录 → 职责

### 3.1 Rust 核心与宿主（17 个 Workspace Crates）

| 路径 | 职责 |
|---|---|
| `apps/cli/` | 原生 `plobi` CLI 入口（`gateway`、`status`、`sessions`、`tools`） |
| `crates/shell/` | Tauri v2 桌面宿主（`plobi-shell`）、窗口/托盘、本地命令、`plobi-plugin://` 协议 |
| `crates/sidecar/` | 后端进程孵化器，默认拉起 Rust `plobi gateway`（`PLOBI_BACKEND_MODE=python` 回退） |
| `crates/gateway/` | Hyper HTTP+SSE 网关：`/api/events`、`/api/chat/*`、`/api/sessions/*`、`/api/interactions/*`、插件同步 |
| `crates/runtime/` | Agent ReAct 主循环、`TurnConfig`、`RuntimeEvent`、可中断流、上下文压缩 |
| `crates/providers/` | OpenAI-compatible & Anthropic 流式客户端、`ProviderRegistry`（支持 env 热重载） |
| `crates/state/` | SQLite `state.db`（schema v21、FTS5 + trigram 搜索、租约栅栏） |
| `crates/tools/` | 宿主通用内建工具（fs、search、shell）与沙盒校验 |
| `crates/plugin/` | 语言无关 `plugin.json` 发现、`plobi-plugin://` 路径逃逸防护与严格 CSP |
| `crates/mcp/`, `crates/acp/` | 标准 JSON-RPC 2.0 MCP 工具客户端与 ACP 外部 Agent 进程管理 |
| `crates/cron/`, `crates/fs/`, `crates/git/`, `crates/pty/`, `crates/proxy/`, `crates/core/` | Cron 调度、原子读写/监听、Git Porcelain、PTY 终端、代理与 Keychain |

### 3.2 前端、插件与遗留参考

| 目录 | 形态 | 说明 |
|---|---|---|
| `apps/shared/` | 共享通信层 | `HttpSseGatewayClient`（桌面主用 HTTP+SSE 客户端）与协议类型 |
| `apps/desktop/` | 桌面渲染器 | React 19 + Vite + Tauri Bridge（原生宿主在 `crates/shell/`） |
| `apps/tui/`, `apps/web/`, `apps/website/` | 终端 TUI、Web 界面、文档站 | 各自前端界面 |
| `plugins/` | 多语言插件集合 | `$PLOBI_HOME/plugins` 优先于仓库 `plugins/`（如 `plugins/office/` 通过 `plobi-plugin://` 承载 Word/Sheets/Slides 渲染，关停后宿主不带 Office 编辑器） |
| `skills/` | 内置与可选技能 | `SKILL.md` |
| `legacy/` | 只读历史参考 | 原 Python 运行时与 CLI，主路径稳定后整包移除 |
| `infra/` | 工程基础设施 | CI、Docker、Nix、打包与辅助脚本 |
| `docs/` | 仓内技术文档 | 本文件与 specs / ADR / runbooks |

---

## 4. 一次调用的实际走向

以「用户在桌面端发送一条消息」为例：

1. 渲染进程 `apps/desktop/src/` 通过 `apps/shared/src/http-sse-gateway.ts` 的 `HttpSseGatewayClient`
   维持 `GET /api/events` SSE 长连接，并通过 `POST /api/chat/submit` 提交对话回合。
2. `crates/gateway/` 立即返回 `202 Accepted` 并在后台触发 `crates/runtime` (`AgentRuntime`)；
   若触发 `POST /api/chat/interrupt` 或 `/api/approval/respond` / `/api/clarify/respond`，由网关协调取消或应答。
3. `crates/runtime` 读取 `crates/state`（SQLite `state.db`）的会话历史并投影消息，从热重载 `ProviderRegistry` 解析 `LlmProvider` 发起流式补全。
4. 工具调用由 `crates/tools`（宿主通用工具）及 `crates/mcp`（含 `plugin:<name>` 外部多语言 MCP 后端）统一调度。
5. 所有 `RuntimeEvent` 经 `EventHub` 扇出到 `/api/events`，由 `HttpSseGatewayClient` 翻译为前端事件流渲染。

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
- **`agent/` 与 `plugins/core/` 的分界**：通用 Agent 能力在 `agent/`，
  Plobi 特有的派工与指挥逻辑在 `plugins/core/`。
- 提交前请确认 `ci/known-test-failures.yml` 基线未被你新增的失败污染——
  基线是逐条比对，不是「允许失败」的白名单。
*（内容由AI生成，仅供参考）*
