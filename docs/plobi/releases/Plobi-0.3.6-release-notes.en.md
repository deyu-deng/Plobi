## Plobi v0.3.6

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.3.6) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.3.6/Plobi-0.3.6-release-notes.en.md)

v0.3.6 makes the shell, the backend and the update button one thing: a single version installs everywhere, and startup silently aligns the backend to the installed package. It adds mounted folders, plugin capabilities and consent, virtuoso dispatch with receipts, and fixes a test defect that could exhaust machine memory and freeze Plobi alongside Marvis.

Installers are attached below.

> The v0.3.5 build from the same day could not be published because an encoding issue tripped a Windows build check. That issue is fixed; this is the corrected re-release, with the same feature set described above.

### New

- **Mounted folders** — a project can point directly at a mounted device or folder instead of copying it first. The folder picker lists available devices, any conductor can bind a mount to their own work, and a new project can be born on the mounted location. The four file tools understand mounted devices and report a single, clear offline state instead of a permissions error or an empty result. Each agent can hold up to 16 mounts, raisable through a setting.
- **Plugins declare their own capabilities** — a plugin manifest can state the capabilities it provides, and the capability cards render from that declaration: a name, a description and an environment, instead of a guess assembled into a blank card. The host also gives plugins a controlled file and network surface; anything not granted is simply not reachable.
- **Plugin interfaces live in their own space** — plugin UI is served from a separate origin, so it shares neither the main page structure nor its internal data.
- **Settings and shell are declaration-driven** — the eight settings sections, the sidebar rows, workspace tabs, the three entries at the top right of a conversation card and the four command-centre sections all come from one declaration table. Plugins can contribute an entry to each; creating an agent uses a dedicated component so it is distinct from a plugin entry at a glance.
- **Virtuosos and receipts** — temporary experts now appear in the roster, dispatch explains why a job was split the way it was, and completion reports a result. When a virtuoso and a guest are both available, who answers first and how empty optional fields are stored are both defined. External software can now send a receipt: dispatch issues a token, the other side replies with it, and possession of the token is the identity.
- **The external-brain entry is back** — Settings finally has a row for which external brain to connect to, and the candidate list comes straight from the backend registry instead of a hand-copied table in the app.
- **Long messages can be expanded again** — folded messages gain an expand control that no longer appears only on hover, and the fold threshold is defined in one place.

### Improved

- **One version installs everywhere** — a new release replaces the shell and the backend together. Startup also checks silently that the two agree and, when they do not, aligns the copy in the home directory using the backend shipped inside the installer — no dialog, no interruption, and no effect on a source checkout under active development. The About panel has a single button that applies an update.
- **A stuck install has a way out** — if shell installation makes no progress for ten minutes, it is treated as stuck and offers a retry instead of spinning forever.
- **No false personality warnings** — the health check reads the configuration actually in effect rather than comparing it with the raw file, so a working setting is no longer reported as skipped. Switching models no longer races the backend at the thirty-second mark.
- **The repeating warning stops** — an unrecognised project path is reported once, and the desktop's background refresh no longer refills the log with the same warning every ten seconds.
- **Creating an agent is no longer held up by a local model** — discovery bypasses the proxy, dead endpoints are checked before use, and failures are cached.
- **Pickers list only what works** — the window size a provider states in its catalogue takes precedence over probing; subscription cards and sign-in entries come from that provider's own roster, and a minimum-turn probe marks a not-yet-ready service as such with the evidence kept.
- **Model alias ordering** — virtuoso and guest each have an explicit priority, so the same question no longer produces two different answers.
- **Cleaner dependencies** — a speech dependency with a known vulnerability was removed, two media parsers were upgraded, a size limit was added to spreadsheet previews, and desktop and renderer versions were unified.

### Fixed

- **The root cause of machine-wide memory exhaustion** — while investigating a slowdown, tests would repeatedly clear the module cache and reload the gateway service, and each reload created another thread pool and resident thread. Hundreds of test cases pushed committed memory to roughly 50 GB, triggering a system memory warning and freezing Plobi along with other applications. Those resources are now created once per process, and a guard turns any future "start a thread when the module loads" pattern into a failing test.
- **The post-install egress sidecar could not read its configuration** — the bundled driver no longer relies on environment variables alone; on an installed machine it finds its resource directory itself. Release builds now run it as a black box before packaging and refuse to ship if it cannot read the configuration.
- **Returning to the conductor waits for content** — entering another area from the conductor and coming back now shows a loading state: the title changes first and the content follows, instead of leaving the title updated while the chat still shows the previous view. Leaving a sidebar page returns to the page you opened, not always to the conductor.
- **Slash completion reports only real entries** — an empty query no longer lists arbitrary candidates, and the count comes from the caller.
- **ACP wake-ups no longer rouse the whole chain** — an inline local wake-up leaves a marker on the session instead of waking the full chain; before starting a process it checks that the command can run, and afterwards that it is still alive.

### Install

Download the installer below and run it — `.exe` on Windows (the data directory can be chosen) or `.msi` (default location), `.dmg` on macOS, and `.deb` / `.rpm` / `.AppImage` on Linux.

### Docs

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.3.4...v0.3.6)
