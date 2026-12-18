## Plobi v0.4.0

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.4.0) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.4.0/Plobi-0.4.0-release-notes.en.md)

### Overview

Plobi v0.4.0 is the first stable release powered by the native Rust engine and Tauri 2 desktop shell. Core agent orchestration, SQLite session ledgers, tool dispatch, plugin hosting, and the HTTP/SSE gateway run natively in Rust alongside symmetric `app_control`, virtuoso and guest collaboration, host-level proxy routing, and isolated plugin boundaries.

Installer packages are listed among the assets below.

### New

- **Native Rust runtime and Tauri 2 shell** — The desktop app replaces Electron with the native Rust `plobi` gateway and Tauri 2 shell, including streaming turns, instant interruption, interactive approvals, workspace search, and Git review surfaces.
- **Symmetric agent application control (`app_control`)** — Agents can inspect and update settings, create or dissolve roster agents, edit persona instructions, switch models and themes, and toggle plugins or skills symmetrically with live UI refresh.
- **Unified tool registry with virtuosos and ACP guests** — Built-in tools, skill readers, `stdio`/Streamable HTTP MCP servers, and external ACP guest agents register into one dispatch plane, with virtuosos and subagents packaged as toggleable official plugins.
- **Lightweight host proxy and decoupled `vpn` plugin** — Host Network Proxy settings offer Direct, Follow system, and Manual modes with domain routing, while node pools, subscriptions, and the bottom-rail egress panel move into the official `vpn` plugin.
- **Sidebar plugin center and standard `plugin.json` manifests** — Plugin management sits next to Settings in the bottom rail, discovering sandboxed UI bundles and polyglot backends via `plugin.json` with local directory installation.
- **Three-mode smart execution approval** — Shell execution and control actions default to smart approval mode, combining fast allowlists and risk classification while remembering per-agent user preferences.

### Improved

- **Settings sidebar taxonomy and ordering** — Navigation chapters remain single-concept, with Advanced positioned cleanly right above About at the bottom of the settings list.
- **Conversation caching, ledgers, and search** — Three-tier system prompt assembly keeps prefixes cache-friendly and isolates per-agent persona files, backed by WAL SQLite ledgers with multi-device leases and bilingual full-text search.
- **Unified card feedback and icon-first controls** — Interactive cards share consistent surface and hover states, prioritizing vector icons with hover tooltips to keep controls uncluttered.

### Fixed

- **Accurate backend readiness reporting** — Connection validation and probe bridges report the gateway's true readiness status instead of optimistic defaults.
- **Complete plugin capability isolation** — Disabling official plugins such as Office, Virtuosos, Agenda, or VPN cleanly unregisters both their UI slots and runtime tools and backends.
- **Process-group timeouts and sandbox path hardening** — Shell execution enforces process-tree termination on timeout, while plugin asset serving and network status responses enforce canonical traversal checks and credential redaction.

### Installation

Installer packages are provided among the assets below. Windows provides `.exe` or `.msi`; macOS provides `.dmg` or `.zip`; Linux provides `.deb`, `.rpm`, or `.AppImage`.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.3.6...v0.4.0)
