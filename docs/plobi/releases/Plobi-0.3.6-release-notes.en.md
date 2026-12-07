## Plobi v0.3.6

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.3.6) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.3.6/Plobi-0.3.6-release-notes.en.md)

v0.3.6 turns the interface from a fixed layout into an assembly of plugins: sidebar entries, tabs, settings sections and conversation-card entries are declared by plugin manifests, and the host only renders them. A conversation now has a defined writer when several devices are involved, so one device writing no longer collides with the other. The accent colour is green.

Installers are attached below.

### New

- **Plugin platform** — a plugin manifest declares the slots and toolsets it contributes; the frontend renders from that declaration and the backend executes from it. Sidebar entries, workspace tabs, settings pages and conversation-card entries all come from the same mechanism.
- **Plugin interface protocol** — plugin interfaces are served over `plobi-plugin://` from a separate origin, with no access to the main interface's internal data. Plugins are shipped into `build/plugins` and distributed with the shell.
- **Sample plugin** — `plobi-hello` ships with this release, complete with a manifest, a backend entry and an interface, and serves as a starting point for new plugins.
- **Plugin authorisation** — each plugin card in Settings has its own authorisation switch, and approval binds the plugin's content fingerprint, so a changed manifest requires confirmation again. Rejected calls keep the 32 most recent records, and replies are rate-limited per plugin.
- **Workspace tabs as plugins** — the file, terminal and browser panes become switchable plugins, and notes and review become the separate plugins `plobi-knowledge` and `plobi-review`; the host keeps only the render entry.
- **Context injection entry** — a plugin can declare a context provider in its manifest or register one at runtime, and the injection point is defined in one place.
- **Plugin changes without a restart** — a `plugin.yaml` fingerprint is compared lazily before data is read: changing slots or toolsets in the manifest, or adding a directory under the plugin root, no longer requires a process restart.
- **Session write lease** — a conversation acquires a write lease across devices through the gateway, with heartbeat and reclaim; while another device holds the lease the input is locked, so both ends no longer write at once.
- **Device registry and configuration mirroring** — device identity and the peer roster live in the state layer, and configuration can be mirrored into mounted folders.
- **Ignored entries in the file tree** — files ignored by version control are visible in the file tree, marked apart from tracked files.
- **Settings sub-screens** — the advanced, voice and memory sections are split into sub-screens by group, so a section with many fields no longer shares one page.
- **Green accent** — the accent colour of the interface and the command-line banner is now `#4E7A49`.

### Improved

- **Input queues while busy** — pressing Enter while a reply is still in progress queues the input instead of interrupting the current turn.
- **Virtuoso and guest balance** — dispatch weight leans on cumulative assignments, so one side no longer takes every job over time.
- **Unified role names** — the repository now uses conductor, chief and guest throughout; the previous codenames are retired, and interface, copy and logs use one set of names.
- **Dev build panel port** — the dev build panel moved to 8010, clear of the regular ports.

### Fixed

- **Message quotes lost after reopening** — a user message's quote and rich body used to live only in memory and were lost on reopening; both are now stored with the message and survive a reopen.
- **Delegation without parent context** — virtuoso delegation used to omit the parent agent context; it is now passed along.
- **Tray restart waiting on itself** — a tray restart used to wait for its own helper to exit, which deadlocked in packaged builds; packaged builds now hand over and relaunch directly.
- **Stale identity on returning to the conductor** — returning from another view left a new-session identity behind, letting another conversation take the conductor position; it is now cleared on the way back.
- **Loopback requests through the egress proxy** — loopback traffic used to go through the egress proxy, where empty-body requests answered 502; loopback now bypasses the egress.
- **No takeover after the gateway exits** — an abnormal gateway exit previously had no replacement; the sidecar now probes liveness and restarts it.
- **Vision capability detection** — whether a model supports vision used to be decided by the client; the gateway registry now answers, matching upstream.
- **Floating preview reopening itself** — a knowledge floating preview dismissed with `Esc` used to reopen; a dismissal now stays dismissed.
- **`watch_all` overridden by specific filters** — Home Assistant `watch_all` used to be overridden by domain and entity filters; it now takes precedence.
- **Swallowed failure causes** — dispatch fallback, state-store retries and configuration reads each keep their cause now, and retries are bounded.

### Install

Download the installer below and run it — `.exe` on Windows (the data directory can be chosen) or `.msi` (default location), `.dmg` on macOS, and `.deb` / `.rpm` / `.AppImage` on Linux.

### Docs

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.3.5...v0.3.6)
