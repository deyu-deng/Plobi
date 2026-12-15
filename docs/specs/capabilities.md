<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->

# Plobi 能力资产知识库（CAPABILITIES）

> 用途：**Agent 写代码 / 改代码前的第一站**。动手前先查本索引，确认 Hermes 底座（上游，名字是别人的）与 Plobi 自研层（原 Vaelis）是否已有现成资产可复用，禁止重复造轮子。
> 维护：随代码演进持续更新；新增核心模块 / API / 工具时同步补录。

---

## 1. 模块地图

| 模块 | 规模 | 职责 | 关键入口 |
|---|---|---|---|
| `plobi_cli/` | 202 py / 14.3 万行 | 核心后端：CLI 入口、Web 服务、网关、子命令 | `plobi_cli/main.py`（602KB，CLI 总入口）、`plobi_cli/web_server.py`（681KB，REST+WS）、`plobi_cli/gateway.py`（286KB）、`subcommands/`（40 py）、`proxy/`、`dashboard_auth/` |
| `gateway/` | 72 py / 7 万行 | 网关层：RPC 协议、relay 中继、平台适配器 | `gateway/platforms/`（27 py，各平台 Adapter）、`gateway/relay/`（6 py）、`gateway/adapter.py`、`builtin_hooks/` |
| `agent/` | 150 py / 8.2 万行 | Agent 执行层：transport 注册、缓存、用量统计、LSP | `agent/__init__.py`（register_transport/get_transport）、`_cache.py`（DiskCache）、`account_usage.py`、`lsp/` |
| `plugins/` | 209 py / 9.4 万行 | 插件系统：平台、模型 provider、业务插件 | `plugins/` 顶层目录见 §3.4；自研：`plobi-agenda`、`plobi-north-star` |
| `plugins/memory/mind/` | 3 py | MindProvider 桥接层（实现底座 `MemoryProvider` ABC，复用 `plobi.mind`，非平行实现） | `plugins/memory/mind/mind.py` |
| `plobi/` | 28 py / 2.6 千行 | **Plobi 自研业务层**（非底座继承） | `plobi/__init__.py`（get_notifier）、各子包见 §3.2 |
| `aigw/` | 37 py / 5.4 千行 | 自研 AI 网关：桌面配额 provider 转发（Antigravity/WorkBuddy/Cursor/Marvis CLI） | `aigw/aigw/main.py`、`providers/base.py`、`tokens/manager.py`、`config.py` |
| `cron/` | 7 py / 7 千行 | 定时任务：调度器、生命周期守卫（**底座继承**，非自研新增；由 `gateway/run.py` 驱动 tick） | `cron/scheduler.py`、`scheduler_provider.py`、`lifecycle_guard.py`、`jobs.py` |
| `tools/` | 100+ py | 工具实现层（Agent 可调用的全部工具） | 按文件名索引，见 §3.3 |
| `tools/chatlog/` | 151 文件（Go vendor） | 微信本地解密服务（vendor `imldy/chatlog` @ a7162bc；`VENDOR.md` 说明构建方式） | `tools/chatlog/bin/chatlog.exe`、`scripts/chatlog_server.ps1` |
| `tui_gateway/` | 11 py / 1.4 万行 | TUI 网关：事件推送、渲染、git probe、项目树 | `server.py`、`event_publisher.py`、`git_probe.py`、`project_tree.py`、`render.py` |
| `providers/` | 2 py / 328 行 | Provider 注册与发现 | `providers/__init__.py`（register_provider/get_provider_profile/list_providers） |
| `apps/desktop/` | Electron + Vite | 桌面端（MVP 看板 / 聊天 UI） | `electron/`、`src/plobi.ts`（Gateway 客户端）、`src/app/session/` |
| `mind/` | — | Mind 知识库集成（MIND_ROOT，独立 git remote） | `plobi/mind/paths.py`、`reader.py`、`writer.py`、`lock.py` |
| `docs/` | — | 契约文档（ADR / SPEC / reference / runbooks / templates） | 本目录平铺的 `SPEC-FINAL.md` → `risk-and-gates.md` → `architecture.md`/`api.md` 为契约真源 |

---

## 2. 按场景索引：写代码前先查这里

> 场景 → 优先复用资产 → 位置。**查完没有才允许新写，且须在代码注释/PR 说明中注明"未复用原因"。**

### 2.1 通知 / 消息发送

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 发通知（钉钉等） | `Notifier` 协议 + `get_notifier()` | `plobi/notify/`（base.py / dingtalk.py）、`plobi/__init__.py` |
| 发消息（平台） | `send_message_tool.py` | `tools/send_message_tool.py` |
| 钉钉确认流（"确认 3"/"忽略 3"） | `plobi-agenda` 插件 hooks | `plugins/plobi-agenda/` |

### 2.2 会话 / 模型调用

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 创建/恢复/关闭会话 | `session.create` / `session.resume` / `session.close` RPC | `plobi_cli/web_server.py`（/api/ws）、`apps/desktop/src/app/session/hooks/` |
| 提交 prompt（完整对话） | `prompt.submit` RPC（fire-and-forget，事件回传） | 同上；调用示例见 `apps/desktop/src/app/session/hooks/use-prompt-actions/submit.ts` |
| 模型 Provider 注册/查询 | `register_provider` / `get_provider_profile` / `list_providers` | `providers/__init__.py`、`plugins/model-providers/` |
| 桌面配额模型（Antigravity 等） | AIGW Provider 转发 | `aigw/aigw/providers/`（antigravity / workbuddy / cursor / marvis_cli） |

### 2.3 定时任务

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 定义/调度定时任务 | `CronScheduler` + `resolve_cron_scheduler()` | `cron/scheduler_provider.py` |
| 任务蓝图（表单/slash 命令） | `AutomationBlueprint` / `get_blueprint` | `tools/blueprints.py` |
| 生命周期守卫（防误关网关） | `check_gateway_lifecycle` / `contains_gateway_lifecycle_command` | `cron/lifecycle_guard.py` |
| 任务存储/输出 | `use_cron_store` / `get_cron_output_dir` | `cron/jobs.py` |

### 2.4 文件 / 代码执行

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 文件读写/搜索 | `file_operations.py`、`file_tools.py`、`read_extract.py`、`file_state.py` | `tools/` |
| 路径安全校验 | `path_security.py`（路径遍历防护） | `tools/path_security.py` |
| 代码执行 | `code_execution_tool.py` | `tools/code_execution_tool.py` |
| 终端交互 | `terminal_tool.py`、`read_terminal_tool.py`、`close_terminal_tool.py` | `tools/` |

### 2.5 浏览器 / Web

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 浏览器控制 | `browser_tool.py`、`browser_cdp_tool.py`、`browser_supervisor.py`、`browser_camofox.py` | `tools/`、`plugins/browser/` |
| 网页抓取/工具 | `web_tools.py`、`website_policy.py`、`url_safety.py` | `tools/` |
| 飞书文档/云盘 | `feishu_doc_tool.py`、`feishu_drive_tool.py` | `tools/` |

### 2.6 记忆 / 知识库

| 场景 | 复用资产 | 位置 |
|---|---|---|
| Mind 读写（PLOBI 主记忆） | `plobi/mind/`：paths / reader / writer / lock | `plobi/mind/` |
| 记忆工具 | `memory_tool.py`、`plugins/memory/` | `tools/memory_tool.py`、`plugins/memory/` |
| Mind 桥接（底座 ABC 接入） | `MindProvider(MemoryProvider)` 实现底座记忆 ABC，复用 `plobi.mind`（非平行实现） | `plugins/memory/mind/mind.py` |
| 会话搜索 | `session_search_tool.py` | `tools/session_search_tool.py` |

### 2.7 采集 / 日程（Plobi 自研）

| 场景 | 复用资产 | 位置 |
|---|---|---|
| chatlog 采集（微信） | `plobi/collectors/chatlog/`：client / config / pipeline / webhook / confirm / model_confirm / state / timeparse | `plobi/collectors/chatlog/` |
| 议程 / 日程 | `plobi/agenda/`：service / store / router / rules / dispatch / mind_sync | `plobi/agenda/` |
| 模型路由（三层 Agent） | `plobi/routing/models.py`（ADR-0011） | `plobi/routing/` |

### 2.8 安全 / 凭据

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 安全审计（Tirith） | `tirith_security.py`、`threat_patterns.py`、`osv_check.py`、`skills_ast_audit.py` | `tools/` |
| 写入审批 | `write_approval.py`、`approval.py`、`slash_confirm.py` | `tools/` |
| 凭据文件约定 | `credential_files.py`（凭据零硬编码，走环境变量） | `tools/credential_files.py` |
| MCP OAuth | `mcp_oauth.py`、`mcp_oauth_manager.py` | `tools/` |

### 2.9 其他高频工具

| 场景 | 复用资产 | 位置 |
|---|---|---|
| 图片生成/理解 | `image_generation_tool.py`、`vision_tools.py`、`image_source.py` | `tools/` |
| 音视频 | `transcription_tools.py`、`tts_tool.py`、`video_generation_tool.py`、`xai_video_tools.py` | `tools/` |
| 工具检索/注册 | `tool_search.py`、`registry.py`、`managed_tool_gateway.py` | `tools/` |
| MCP 工具调用 | `mcp_tool.py`、`mcp_stdio_watchdog.py` | `tools/` |
| 技能管理 | `skills_tool.py`、`skills_hub.py`、`skills_sync.py`、`skills_guard.py`、`skill_provenance.py`、`skill_usage.py` | `tools/` |
| 委派/并行 | `delegate_tool.py`、`async_delegation.py`、`daemon_pool.py` | `tools/` |
| 键盘/剪贴板/输入 | `computer_use_tool.py`、`tools/computer_use/` | `tools/` |

---

## 3. 关键数据流

### 3.1 桌面对话（UI → 模型）

```
renderer → plobiDesktop.api (REST) / /api/ws (WebSocket JSON-RPC)
  → gateway（token 鉴权 X-Plobi-Session-Token / WS ?token=）
  → session.create → prompt.submit（fire-and-forget）
  → 流式事件（stream / message.complete / error）回推 renderer
```

WS URL 构造（Electron 内）：`ws(s)://{baseUrl}/api/ws?token={token}`（见 `apps/desktop/dist/electron-main.mjs` `buildGatewayWsUrl`）。

### 3.2 chatlog 采集链路（Plobi 自研）

```
chatlog.exe server（127.0.0.1:5030，微信 4.x 解密）
  → plobi/collectors/chatlog webhook（~13s 投递）+ poll 兜底（10min，ADR-0005）
  → 白名单过滤（fail-closed，ADR-0010）
  → SQLite 议程存储（ADR-0007）
  → MVP 看板（Electron 原生，ADR-0008）
  → 钉钉通知（ADR-0002）
```

### 3.3 定时任务

```
cron/scheduler → jobs（SQLite 存储）→ 按 toolset 执行
  → 输出目录 get_cron_output_dir() → 失败摘要投递
```

### 3.4 三层 Agent 路由（ADR-0011）

```
L1 旗舰模型（贵，只做硬活/架构）
L2 常规执行
L3 便宜模型（文档/配置/验证/审查脏活）
```

> 注：L1/L2/L3 具体模型名不具约束力——模型 provider 复用底座 `plugins/model-providers/` 注册体系，可随时经 `$PLOBI_HOME/plobi/models.json` 覆盖切换，无需改代码。

### 3.5 自研层与底座集成方式（hooks / ABC / 挂载）

- 插件 hook：`plobi-agenda`、`plobi-north-star` 通过 `pre_gateway_dispatch` hook 接入底座 gateway
- ABC 实现：`plugins/memory/mind/mind.py` 实现底座 `MemoryProvider` ABC（桥接 `plobi.mind`）
- web_server 挂载：agenda router 与 chatlog webhook 挂载进底座 `plobi_cli/web_server.py`（:266-274）
- 调度注册：`scripts/plobi/register_cron.py` / `register_report.py` 复用 `cron.jobs` + `plobi_constants`
- 定时驱动：`cron/` 为底座继承，由 `gateway/run.py` 调用 `cron.scheduler_provider` 驱动 tick

---

## 4. 配置与约定

| 项 | 值/约定 |
|---|---|
| 数据目录 | `PLOBI_HOME = <PLOBI_HOME>`（config.yaml、.env） |
| 项目配置 | `<repo-root>\config.yaml`（model.provider=deepseek、memory.provider=mind） |
| chatlog 白名单 | `%USERPROFILE%\.plobi\plobi\chatlog.json`，经 `PLOBI_CHATLOG_CONFIG` 注入后端 |
| 凭据 | **零硬编码**；走环境变量（`CHATLOG_DATA_KEY` / `CHATLOG_IMG_KEY` / `DEEPSEEK_API_KEY` 等），见 `tools/credential_files.py` |
| 契约真源 | 本目录平铺的 `SPEC-FINAL.md` → `risk-and-gates.md` → `architecture.md`/`api.md` |
| Mind 真源 | `<repo-root>\mind`（MIND_ROOT，独立 git remote） |
| 采集白名单 | 只处理用户显式列出的会话；空白名单 = 全不采集（fail-closed） |

---

## 5. Agent 写代码前强制检查清单

1. **工具层**：grep `tools/` 是否已有对应工具（100+ 现成实现）
2. **插件层**：查 `plugins/` 是否已有对应插件（含 `plobi-agenda` / `plobi-north-star` 等自研）
3. **自研层**：查 `plobi/` 是否已有对应子包（agenda / collectors / mind / notify / routing）
4. **底座层**：查 `plobi_cli/` / `gateway/` / `agent/` 是否已有 API（session / prompt / provider / cron）
5. **契约层**：查 `docs/adr/` 与 `docs/plobi/north_star/` 是否已有相关决策（勿违反已拍板 ADR）
6. **复用失败才新写**，并在注释/PR 中写明"为什么不复用已有资产"
7. **凭据**：一律环境变量，禁止硬编码
8. **路径**：涉及本地文件先查 `tools/path_security.py` 约定；跨工作区访问需确认

---

## 6. 维护说明

- 本文件由 Marvis 于 2026-08-30 基于仓库扫描生成
- 新增核心模块/工具/API 时，同步更新 §2 场景索引
- 发现索引与实际不符时，先更新索引再改代码（索引是 Agent 的第一信息来源）
*（内容由AI生成，仅供参考）*
