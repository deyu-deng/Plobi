## Plobi v0.4.0-beta.2

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.4.0-beta.2) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.4.0-beta.2/Plobi-0.4.0-beta.2-release-notes.en.md)

### Overview

v0.4.0-beta.2 is the public beta release of the 0.4.0 series. It moves the plugin center out of settings into a dedicated entry on the bottom sidebar rail, converges the built-in host memory system with a redesigned memory settings screen, upgrades the files, notes and dossier surfaces, and adds script-only scheduled tasks alongside automatic model provider failover.

Installer packages are listed among the assets below.

### New

- **Dedicated plugin center in the sidebar** — Plugin management moves out of settings into a pinned bottom-rail entry right next to the settings icon. It provides Installed and Market views and opens each plugin's own configuration directly in place.
- **Converged host memory and redesigned memory settings** — The built-in exocortex is retired in favor of four host-managed memory documents: shared global memory, user profile, per-agent memory, and principal status summaries for the conductor, presented in a clean grouped settings screen.
- **File tree sidebar and external app picker** — The files workspace tab adds a collapsible file tree for fast switching and a dropdown menu to open any file with compatible desktop applications installed on the machine.
- **Unified notes plugin with dual entry points** — Renamed consistently to Notes, the plugin provides both a sidebar library entry and a per-agent workspace tab, automatically injecting relevant note indices and writing guidelines into agent context.
- **Structured dossier board and split file-handler plugins** — The dossier tab is upgraded to a structured board, and file preview and processing capabilities for office documents, 3D models and CAD drawings are split into dedicated official plugins.
- **Simplified scheduling and script-only cron jobs** — Scheduled task creation is streamlined, supports sending scheduled prompts directly to the conductor or a principal, and supports pure script jobs without invoking a language model.
- **Model provider priority and automatic failover** — Model management allows setting preferred provider priority; when an active provider runs out of quota or becomes unavailable, tasks automatically continue on the next configured model.
- **Plugin collections and two-step official plugin uninstall** — Plugins are organized into groups, collections and individual packages, and official plugins can be uninstalled and reinstalled independently.

### Improved

- **Unified message dispatch and background response** — User messages, inter-agent calls and scheduled triggers share one dispatch channel so agents respond automatically even when their chat window is not open.
- **Unified composer and message actions** — Attached images render as compact pills, and message action bars, global quote toolbars, caret handling, undo and rich paste behavior are unified.
- **Busy-state message queue with position display** — Messages submitted while a reply is in progress queue in order with visible queue positions, and clear notices appear when the queue is full or another device takes over the session.

### Fixed

- **Renderer auto-recovery and system sleep handling** — Unresponsive renderer processes reload automatically, and system sleep no longer triggers false long-stall reports upon wake.
- **Cross-platform path parsing and first-launch backend alignment** — Windows drive-letter path parsing is fixed, and packaged builds wait for backend alignment to complete before starting local services on first launch.
- **On-demand WeChat collector and plugin isolation** — The WeChat collector binary is bundled with its plugin and runs on demand, and disabling any official plugin cleanly withdraws its UI slots and background capabilities.

### Installation

Installer packages are provided among the assets below. Windows uses `.exe` (data directory selectable) or `.msi` (default location); macOS uses `.dmg`; Linux uses `.deb`, `.rpm` or `.AppImage`.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.3.6...v0.4.0-beta.2)
