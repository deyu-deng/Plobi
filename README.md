<div align="center">

# Plobi

**AI Secretary for the Multi-App Era**

[English](./README.md) | [简体中文](./README.zh-CN.md)

Plobi is a desktop AI agent that orchestrates your free-tier AI tools — Cursor, Antigravity, WorkBuddy, Marvis, DevEco, and API providers — into one unified secretary. It tracks quotas, dispatches tasks, manages your agenda, and runs unattended automations, so you don't have to jump between apps.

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

Every AI tool gives away free quota, but using them all means constant context-switching. Plobi sits above them all:

- **Unified quota awareness** — knows which tools have remaining quota and routes work accordingly
- **Four-role delegation** — a conductor (指挥) takes your one sentence and splits it; resident principals (首席) hold one domain each and can delegate further; hired hands (名手) bring their own model and tools to a single job; guest seats (客席) are the other AI apps already on your machine
- **Local AI gateway** — aggregates desktop AI app quotas behind a single OpenAI-compatible endpoint
- **Agenda & automation** — chatlog-driven schedule extraction, confirmation flow, cron-based digests and alerts
- **Desktop-native** — Electron app with a three-pane console, not a terminal or a web tab

## Features

### Agent Orchestration
- **Conductor** — the conversational front door: takes one sentence, splits it, and collects the results as one plain answer
- **Principals** — resident owners of one domain each, carrying their own context and sub-agent roster; can delegate further down
- **Hired hands** — temporary specialists bringing their own model and tools, hired for one job and released
- **Guest seats** — the other AI apps on your machine (Cursor, Antigravity, WorkBuddy, Marvis, DevEco), lending their own skills from the side

### Quota Management
- **Quota pool** — tracks health and remaining quota across API providers and desktop apps
- **Health probing** — periodic probes with per-source status (healthy / cooldown / reauth / disabled)
- **Failover routing** — automatic source switching when a provider goes unhealthy or hits quota
- **Butler alerts** — scheduled morning reports, todo digests, and quota-warning notifications

### Quota Hub (bezel)
- OpenAI-compatible `/v1/chat/completions` endpoint on `localhost`
- Three integration modes: spawn-CLI (compliant), GUI automation, reverse-engineered API
- Sticky sessions, circuit breaking, rate limiting, encrypted credential vault
- Supported: Antigravity, WorkBuddy, Marvis, Cursor (partial)

### Agenda & Memory
- **Chatlog collection** — extracts schedule changes from chat platforms with a privacy-first blacklist
- **Pending confirmation** — proposed events wait for your approval before landing on the calendar
- **Mind memory** — FTS5 session search, skill creation from experience, cross-session recall

### Desktop Console
- Three-pane layout: agent roster · conversation · agenda timeline
- Principal workbench per agent: sub-agent status, outsourced app sessions, files, board, artifacts
- Theme system with seed-color derivation and global density / radius tokens

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.11, LangGraph agent runtime |
| Desktop | Electron 40, React 19, TypeScript, Vite |
| UI | Tailwind CSS, assistant-ui, custom design-token system |
| Gateway | Python, FastAPI, subprocess + Windows UI Automation |
| Storage | SQLite (agenda, sessions, quota), JSON config |
| Scheduling | Built-in cron with persistent job registry |

## Quick Start

### Prerequisites
- Python 3.11+
- Node.js 20+ and npm
- Git

### Install

```bash
git clone https://github.com/deyu-deng/Plobi.git
cd Plobi

# Python backend (uv recommended)
uv venv --python 3.13 && uv sync --extra dev --extra acp --extra messaging --extra web --extra anthropic
source .venv/bin/activate                # macOS/Linux
# .venv\Scripts\activate                # Windows
# One-shot environment setup on Windows:
#   powershell -ExecutionPolicy Bypass -File scripts/install.ps1

# Required for the SOCKS-proxy test suite (uv sync with these extras drops it)
uv pip install aiohttp-socks==0.11.0 python-socks

# Desktop app
cd apps/desktop
npm install
```

### Run

```bash
# Terminal agent (CLI)
plobi

# Desktop app (dev mode with hot reload)
cd apps/desktop
npm run dev
```

### Configure Providers

Add API keys through the desktop app's Settings → Providers, or via environment variables:

```bash
# OpenAI-compatible providers
export OPENAI_API_KEY=sk-...
# Zhipu / Z.ai
export GLM_API_KEY=...
# Custom OpenAI-compatible endpoint
export OPENAI_BASE_URL=https://api.example.com/v1
```

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Desktop Console (Electron / React)             │
│  ┌──────────┬──────────────┬────────────────┐  │
│  │ Agents   │ Conversation │ Agenda / Files │  │
│  │ Roster   │ (ChatSurface)│ Timeline       │  │
│  └──────────┴──────────────┴────────────────┘  │
└──────────────────────┬──────────────────────────┘
                       │ HTTP / IPC
┌──────────────────────▼──────────────────────────┐
│  Python Backend                                 │
│  ┌─────────┐  ┌──────────┐  ┌───────────────┐  │
│  │Conductor│→ │Principal │→ │ Hand & Guest  │  │
│  └─────────┘  └──────────┘  └───────┬───────┘  │
│                                     │           │
│  ┌─────────────┐  ┌────────────┐   │           │
│  │ Quota Pool  │  │ bezel  │←──┘           │
│  │ (health)    │  │ (routing)  │               │
│  └─────────────┘  └─────┬──────┘               │
└──────────────────────────┼──────────────────────┘
                           │
            ┌──────────────┼──────────────┐
            ▼              ▼              ▼
       API Providers   Desktop Apps   Hardware HID
       (zhipu, etc.)   (Cursor, ...)   (Pico 2W)
```

## Project Structure

```
├── agent/              # Core agent runtime (LangGraph)
├── bezel/          # Local quota gateway (OpenAI-compatible)
├── apps/desktop/       # Electron desktop app
├── plobi/             # Plobi-specific modules
│   ├── agenda/         # Agenda service & collectors
│   ├── quota/          # Quota pool & source probes
│   ├── delegation/     # hand / guest delegation guard
│   ├── butler/         # Scheduled reports & alerts
│   └── collectors/     # Chatlog collection
├── plugins/            # Agent plugins (memory, platforms, etc.)
├── skills/             # Reusable agent skills
├── tools/              # Tool implementations
├── gateway/            # Multi-platform messaging gateway
├── plobi_cli/         # CLI interface
└── tests/              # Test suite
```

## Contributing

Contributions are welcome. Please:

1. Fork the repository and create a feature branch
2. Write tests for new functionality
3. Ensure `pytest` and `npm run test` pass
4. Submit a pull request with a clear description

### Development Notes

- Backend tests: `pytest tests/`
- Frontend type check: `cd apps/desktop && npx tsc --noEmit`
- Frontend tests: `cd apps/desktop && npm run test`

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
