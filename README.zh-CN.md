<div align="center">

# Plobi

**交代一句，安心生活。**

[English](./README.md) | [简体中文](./README.zh-CN.md)

Plobi 是你的人生总管与个人 AI 秘书。你只需要面对一个「指挥」，它会记住你生活里的每一个细节，统筹日程与事项，在后台调度常驻首席、名手、本机 AI 软件与各类插件——你不必再在十几个工具之间来回切换，也不用反复解释上下文。

[![Python](https://img.shields.io/badge/Python-3.11+-blue)](https://www.python.org/)
[![Electron](https://img.shields.io/badge/Electron-40-9feaf4)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-MIT-green)](#license)

[![UI tests](https://img.shields.io/github/actions/workflow/status/deyu-deng/Plobi/ui-tests.yml?label=UI%20tests)](https://github.com/deyu-deng/Plobi/actions/workflows/ui-tests.yml)
[![Lint](https://img.shields.io/github/actions/workflow/status/deyu-deng/Plobi/lint.yml?label=Lint)](https://github.com/deyu-deng/Plobi/actions/workflows/lint.yml)
[![Architecture gates](https://img.shields.io/github/actions/workflow/status/deyu-deng/Plobi/arch-gates.yml?label=Architecture%20gates)](https://github.com/deyu-deng/Plobi/actions/workflows/arch-gates.yml)
[![Action pin audit](https://img.shields.io/github/actions/workflow/status/deyu-deng/Plobi/action-pin-audit.yml?label=Action%20pin%20audit)](https://github.com/deyu-deng/Plobi/actions/workflows/action-pin-audit.yml)
[![Dependency health](https://img.shields.io/github/actions/workflow/status/deyu-deng/Plobi/dependency-health.yml?label=Dependency%20health)](https://github.com/deyu-deng/Plobi/actions/workflows/dependency-health.yml)
[![Dependency Graph](https://github.com/deyu-deng/Plobi/actions/workflows/dependabot/update-graph/badge.svg)](https://github.com/deyu-deng/Plobi/actions/workflows/dependabot/update-graph)

</div>

---

## Screenshot

![Plobi 主界面](docs/screenshots/plobi-screenshot-main.png)

*Plobi 桌面控制台 —— 与您的指挥对话、看首席与名手在干什么，并在同一界面浏览日程时间线。*

---

## 为什么做 Plobi？

大多数 AI 工具都在要求你伺候它：开十几个窗口、重复交代背景、盯着各家额度、自己把结果拼回来。Plobi 反过来——前台只有一位真正懂你的总管，后台替你把一切安排妥当：

- **一个指挥，一条连续对话**：每个智能体只有一条持续演进的对话，没有「新建会话」导致的上下文碎片
- **四级角色协作**：**指挥**接住你的一句话并拆解派工；**首席**常驻各个生活与工作领域、保留长期上下文；**名手**按任务临时上岗；**客席**把你电脑上已有的外部 AI 软件编排进来
- **长期记忆与日程统筹**：基于 SQLite 的会话检索、聊天记录日程提取、待确认队列，以及持久化的定时晨报与提醒
- **原生 Rust 宿主，语言无关插件**：`plugins/` 下全部 **197 个顶级插件扁平存放**，通过 `plugin.json` 自主声明 `kind`、`collection` 与 `env_vars`；后端可通过 MCP 或 ACP 用任意语言（Python / Node / Go / Rust / Shell）实现
- **严格的宿主 / 插件边界**：模型供应商、客席软件适配、消息平台、界面面板全部由插件声明，不在 Rust 宿主代码里硬编码目录

## 核心能力

### 角色编排
- **指挥**：唯一对话入口，听懂意图、拆分任务、回收结果并给出清晰答复
- **首席**：长期负责学习、工程、财务、出行、日常等各个领域的常驻助手
- **名手**：带着专属工具与模型完成单次任务后即释放
- **客席**：通过 ACP 与插件清单接入你本机已有的外部 AI 工具

### 原生 Rust 底座
- 本地 HTTP/SSE 网关（`plobi-gateway`）、SQLite 会话与状态存储（`plobi-state`）、原子文件写入（`plobi-fs`）、嵌入式终端（`plobi-pty`）与定时调度（`plobi-cron`）
- 扁平插件发现（`plobi-plugin`）与严格 CSP 的 `plobi-plugin://` 沙箱 UI 加载
- 模型供应商目录与密钥模板完全从已启用插件的 `plugin.json` 动态收集，并与 `~/.plobi/.env` 合并

### 扁平插件生态（`plugins/`）
197 个自包含顶级插件，零嵌套分类目录：
- **54 个模型供应商**（`provider-*`、`magpie`）：OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter、xAI、Mistral、Groq、Moonshot、Zhipu GLM、MiniMax、Qwen/DashScope、SiliconFlow、Volcano Ark 等
- **48 个客席软件适配**（`guest-*`）：各类外部 AI 编程与桌面工具
- **20 个消息平台**（`platform-*`）：Telegram、Discord、Slack、飞书、钉钉、企业微信、邮件、WhatsApp 等
- **52 个后端能力**：浏览器、定时、认证、生图/生视频、记忆、可观测性、数据源、网页搜索
- **界面与编排插件**：日程、日记、看板、档案、知识库、终端、审查、办公与文件处理器、委派守卫等

## 技术栈

| 层级 | 技术 |
|------|------|
| 宿主与网关 | Rust 工作区（16 个 crate）、Hyper HTTP/SSE、Tokio |
| 桌面外壳 | Tauri 桥接（`crates/shell`） |
| 桌面界面 | React 19、TypeScript 5、Vite、Tailwind CSS、Nanostores |
| 本地存储 | SQLite（会话、日程、状态）、原子 JSON / `.env` 配置 |
| 扩展协议 | 扁平 `plugin.json` / `manifest.json`、MCP（`stdio` / `streamable_http`）、ACP（`stdio`） |

## 快速开始

### 环境要求
- Rust 工具链（`cargo`）
- Node.js 20+ 与 npm
- Git

### 安装与运行

```bash
git clone https://github.com/deyu-deng/Plobi.git
cd Plobi

# 安装桌面端前端依赖
cd apps/desktop
npm install

# 启动桌面端开发模式
npm run dev
```

### 运行测试

```bash
# Rust 单元测试
cargo test -p plobi-plugin -p plobi-gateway --lib

# 桌面端类型检查与前端测试
cd apps/desktop
npm run typecheck
npm run test
```

### 配置模型供应商

在桌面端「设置 → 提供商」中填写密钥，或直接写入 `~/.plobi/.env`。每家供应商所需的环境变量（如 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY`）都由各自插件的 `plugin.json` 声明，无需改动宿主代码。

## 项目结构

```text
Plobi-Agent/
├── crates/                 # 原生 Rust 工作区（16 个 crate）
│   ├── core/               # 核心类型与领域契约
│   ├── runtime/            # Agent 运行时与委派编排
│   ├── gateway/            # 本地 HTTP/SSE 网关与 API 路由
│   ├── state/              # SQLite 会话与状态存储
│   ├── plugin/             # 扁平插件发现、清单解析与沙箱协议
│   ├── providers/          # 模型提供方传输与 SSE 流式适配
│   ├── mcp/                # MCP 工具/数据后端宿主
│   ├── acp/                # ACP 外部智能体协议
│   ├── tools/              # 工具注册表与内置工具
│   ├── cron/               # 持久化定时调度
│   ├── pty/                # 嵌入式终端 PTY
│   ├── fs/                 # 原子文件读写
│   ├── git/                # Git 操作封装
│   ├── proxy/              # 代理配置
│   ├── sidecar/            # 子进程 / sidecar 生命周期
│   └── shell/              # 桌面外壳桥接
├── apps/
│   ├── desktop/            # 桌面端 UI（React 19 + TypeScript + Vite）
│   ├── cli/                # CLI 入口
│   ├── tui/                # 终端界面
│   ├── web/                # Web 端
│   ├── website/            # 官网
│   └── shared/             # 共享模块
├── plugins/                # 197 个扁平、语言无关插件（plugin.json）
├── skills/                 # 可复用技能
├── docs/                   # 文档与截图
├── infra/                  # 构建与部署配置
├── tests/                  # 测试集
└── legacy/                 # 遗留旧版 Python / Electron 代码
```

## 参与贡献

1. Fork 仓库并创建特性分支。
2. 新增插件请直接扁平放在 `plugins/` 下，通过 `plugin.json` 声明元数据，不要往 `crates/` 硬编码目录。
3. 提交 PR 前请确保前端类型检查/测试与 Rust 单元测试通过。

## 许可证

MIT License —— 详见 [LICENSE](LICENSE)。

---

## 致谢

Plobi 是 **[Hermes Agent](https://github.com/NousResearch/hermes-agent)**（Nous Research 出品）的一个分支，其 Agent 核心、消息网关、TUI、插件/技能系统与 CLI 均源自该项目。MIT 许可证全文及两份版权声明见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)；其余第三方依赖见 `pyproject.toml`、`uv.lock`、`package.json` 与 `package-lock.json`。

<div align="center">

基于 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 构建。

</div>
