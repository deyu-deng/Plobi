<div align="center">

# Plobi

**Tell it once. Live your life.**

[English](./README.md) | [简体中文](./README.zh-CN.md)

Plobi is your personal AI chief of staff. You talk to one conductor that remembers the details of your life, manages your schedule and projects, and quietly coordinates specialized agents, local AI apps, and plugins behind the scenes — so you don't have to juggle tools or repeat yourself.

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

![Plobi main interface](docs/screenshots/plobi-screenshot-main.png)

*The Plobi desktop console — talk to your conductor, watch principals and hired hands at work, and review your agenda timeline in one place.*

---

## Why Plobi?

Most AI tools make you manage them: switch windows, re-explain context, track quotas, and stitch outputs back together. Plobi flips that around — one life secretary sits in front, learns what matters to you, and runs the rest:

- **One conductor, one continuous thread** — you speak to a single front door; each agent keeps one ongoing conversation so context never fragments
- **Four-role delegation** — the **Conductor** (指挥) splits your request; resident **Principals** (首席) own life and work domains with their own memory; **Hired hands** (名手) handle focused tasks; **Guest seats** (客席) bring in external AI tools already on your machine
- **Long-term memory & agenda** — SQLite + FTS5 session recall, chatlog-driven schedule extraction, confirmation queues, and persistent cron jobs for morning digests and follow-ups
- **Native Rust host, language-agnostic plugins** — 197 flat plugins under `plugins/` declare their own `kind`, `collection`, and `env_vars` via `plugin.json`; backends attach over MCP or ACP in any language (Python, Node, Go, Rust, or shell)
- **Strict host/plugin boundary** — model providers, guest software adapters, messaging platforms, and UI panels all live in plugins rather than hardcoded host tables

## Features

### Agent Orchestration
- **Conductor** — takes one sentence, plans the work, dispatches specialists, and reports back cleanly
- **Principals** — persistent owners of your ongoing domains (study, engineering, finances, travel, daily life)
- **Hired hands** — on-demand specialists brought in for a specific task and released afterward
- **Guest seats** — external AI apps and CLIs coordinated through ACP and plugin declarations

### Native Rust Core
- Local HTTP/SSE gateway (`plobi-gateway`), SQLite session & state store (`plobi-state`), atomic file I/O (`plobi-fs`), embedded terminal PTY (`plobi-pty`), and cron scheduler (`plobi-cron`)
- Language-agnostic plugin discovery (`plobi-plugin`) with sandboxed `plobi-plugin://` UI serving and strict CSP
- Dynamic provider catalog driven entirely by plugin manifests (`env_vars` merged with `~/.plobi/.env`)

### Flat Plugin Ecosystem (`plugins/`)
197 self-contained top-level plugins with zero nested category folders:
- **54 model providers** (`provider-*`, `magpie`) — OpenAI, Anthropic, Google Gemini, DeepSeek, OpenRouter, xAI, Mistral, Groq, Moonshot, Zhipu GLM, MiniMax, Qwen/DashScope, SiliconFlow, Volcano Ark, and more
- **48 guest surfaces** (`guest-*`) — external AI coding and desktop agents
- **20 messaging platforms** (`platform-*`) — Telegram, Discord, Slack, Feishu, DingTalk, WeCom, Email, WhatsApp, etc.
- **52 backend capabilities** — browser, cron, auth, image/video gen, memory, observability, data sources, and web search
- **UI & orchestration plugins** — agenda, diary, kanban, dossier, knowledge, terminal, browser, review, office, file handlers, agents, virtuosos, and delegation guards

## Tech Stack

| Layer | Technology |
|-------|------------|
| Host & Gateway | Rust workspace (16 crates), Hyper HTTP/SSE, Tokio |
| Desktop Shell | Tauri bridge (`crates/shell`) |
| Desktop UI | React 19, TypeScript 5, Vite, Tailwind CSS, Nanostores |
| Storage | SQLite (sessions, agenda, state), atomic JSON/env config |
| Extensions | Flat `plugin.json` / `manifest.json`, MCP (`stdio` / `streamable_http`), ACP (`stdio`) |

## Quick Start

### Prerequisites
- Rust toolchain (`cargo`)
- Node.js 20+ and npm
- Git

### Install & Run

```bash
git clone https://github.com/deyu-deng/Plobi.git
cd Plobi

# Install desktop frontend dependencies
cd apps/desktop
npm install

# Run desktop dev server
npm run dev
```

### Run Tests

```bash
# Rust workspace tests
cargo test -p plobi-plugin -p plobi-gateway --lib

# Desktop frontend typecheck & tests
cd apps/desktop
npm run typecheck
npm run test
```

### Configure Providers

Open **Settings → Providers** in the desktop app, or configure keys in `~/.plobi/.env`. Each provider plugin declares its own environment variables (for example `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) — no host code edits required.

## Project Structure

```text
Plobi-Agent/
├── crates/                 # Native Rust workspace (16 crates)
│   ├── core/               # Core types and domain contracts
│   ├── runtime/            # Agent runtime and delegation orchestration
│   ├── gateway/            # Local HTTP/SSE gateway and API routes
│   ├── state/              # SQLite session and state storage
│   ├── plugin/             # Flat plugin discovery, manifests, and sandbox protocol
│   ├── providers/          # Model provider transports and SSE streaming
│   ├── mcp/                # MCP tool/data backend host
│   ├── acp/                # ACP external agent protocol
│   ├── tools/              # Tool registry and built-in tools
│   ├── cron/               # Persistent cron scheduler
│   ├── pty/                # Embedded terminal PTY
│   ├── fs/                 # Atomic filesystem helpers
│   ├── git/                # Git operations wrapper
│   ├── proxy/              # Proxy management
│   ├── sidecar/            # Subprocess / sidecar lifecycle
│   └── shell/              # Desktop shell bridge
├── apps/
│   ├── desktop/            # Desktop console UI (React 19 + TypeScript + Vite)
│   ├── cli/                # CLI entrypoint
│   ├── tui/                # Terminal UI
│   ├── web/                # Web frontend
│   ├── website/            # Project website
│   └── shared/             # Shared frontend utilities
├── plugins/                # 197 flat, language-agnostic plugins (plugin.json)
├── skills/                 # Reusable agent skills
├── docs/                   # Documentation and screenshots
├── infra/                  # Build and deployment infrastructure
├── tests/                  # Integration and verification suites
└── legacy/                 # Archived legacy Python / Electron code
```

## Contributing

1. Fork the repository and create a feature branch.
2. Keep plugins flat under `plugins/` and declare metadata in `plugin.json` rather than hardcoding catalogs in `crates/`.
3. Verify frontend typecheck/tests and Rust unit tests before opening a pull request.

## License

MIT License — see [LICENSE](LICENSE) for details.

---

## Acknowledgements

Plobi is a fork of **[Hermes Agent](https://github.com/NousResearch/hermes-agent)** by
[Nous Research](https://nousresearch.com), from which the agent core, the messaging
gateway, the TUI, the plugin/skill system and the CLI derive. The full text of the MIT
license and both copyright notices ship in [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE);
every other third-party dependency is named in `pyproject.toml`, `uv.lock`,
`package.json` and `package-lock.json`.

<div align="center">

Built on the [Hermes Agent](https://github.com/NousResearch/hermes-agent) foundation.

</div>
