## Plobi v0.3.6

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.3.6) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.3.6/Plobi-0.3.6-release-notes.en.md)

### Overview

v0.3.6 hands the layout of the interface to the plugin manifest. Entries in the sidebar, workspace tabs, settings and chat cards are declared by plugins, and appear when a plugin is installed and disappear when it is removed. When several devices open the same session, only one of them can write, and the others see their input locked. The primary colour is now green.

Installer packages are listed among the assets below.

### New

- **Plugin entries loaded and unloaded** — After a plugin is installed, its entries appear in the sidebar, workspace tabs, settings and chat cards, and disappear when it is removed. Entries and tool sets are declared in the plugin manifest, and the host renders only what is declared.
- **A separate address for plugin interfaces** — Plugin interfaces are served over `plobi-plugin://`, which is a different origin from the main interface, so they cannot read the internal data of the main interface. Plugins are dropped into `build/plugins` and shipped with the shell.
- **Sample plugin `plobi-hello`** — A sample plugin ships with the release, containing a manifest, a backend entry and an interface, and can serve as a reference when writing a plugin.
- **Per-plugin permission switch** — Each plugin card in settings has its own switch. A plugin that is not yet approved sits in a pending approval state; approval binds the plugin's content fingerprint, and any change to the manifest requires approval again. The last 32 rejected calls are retained, and replies are rate limited per plugin.
- **Workspace tabs can be installed or removed** — Files, terminal and browser become switchable plugins, and notes and review become the separate plugins `plobi-knowledge` and `plobi-review`. The host keeps only the rendering entry point.
- **Context contributed by plugins** — A plugin can declare that it contributes context to a conversation, and can register at runtime. The insertion point is defined in one place.
- **Editing a plugin no longer requires a restart** — After the slots or tool sets in a plugin manifest change, or a plugin directory is added, the change takes effect on the next read. Reads compare the `plugin.yaml` fingerprint lazily before use.
- **Only one device may write to a session** — When several devices open the same session, one of them holds write access and the input fields of the others are locked. Write access carries a heartbeat and a reclaim path, and another device can take over after the holder disconnects.
- **Device registration and configuration mirroring** — The state layer records device identities and peer rosters, and configuration can be mirrored into a mounted folder.
- **Ignored files shown in the file tree** — Files ignored by version control are visible in the file tree and marked separately from tracked files.
- **Settings split into sub-screens** — Advanced, voice and memory each become their own sub-screen, so a group with many fields is no longer crowded onto the same page as the others.
- **Primary colour is now green** — The primary colour of the interface and the command-line banner is `#4E7A49`.

### Improved

- **Input entered with Enter while an answer is in progress** — Pressing Enter while an answer is still being produced queues the input instead of interrupting the current answer.
- **Share of work between virtuosos and guests** — Dispatch weighting between virtuosos (temporary experts) and guests (externally connected agents) follows accumulated assignments, reducing long stretches in which one side takes everything.
- **Unified role names** — Interface, copy and logs now use four role words: conductor (the agent holding the conversation), principal (the agent on a project), virtuoso (temporary expert) and guest (externally connected agent). Older code names are retired.
- **Panel port in development builds** — The development build panel moves to 8010, separate from the regular port.

### Fixed

- **Message quotes no longer lost after reopening a session** — Quotes and rich bodies in user messages previously existed only in memory and vanished when a session was reopened; they are now written to storage with the message and remain after reopening.
- **Tasks dispatched to a virtuoso carry the parent context** — Tasks received by a virtuoso previously did not include the context of the parent agent; it is now passed along with the task.
- **Restart from the tray no longer waits on itself** — In packaged builds, restarting from the tray made the old and new processes wait for each other to exit; the new process now takes over directly.
- **Returning to the conductor no longer shows another session** — When returning from another surface, a new session identity was not cleared and the conductor position could be taken by another session; it is now cleared on return.
- **Local requests no longer go through the egress proxy** — Loopback traffic previously went through the egress proxy as well, and empty-body requests returned 502 from the proxy; loopback traffic now bypasses it.
- **The gateway restarts automatically after an unexpected exit** — The gateway process previously had no one to take over after it exited; the sidecar (a local process shipped with the installer) now probes liveness and restarts it.
- **Vision support is answered by the gateway roster** — This was previously decided by the client and disagreed with the upstream roster; the backend roster is now authoritative.
- **A knowledge base preview closed with `Esc` no longer reappears** — The preview no longer comes back on its own, and stays closed as dismissed.
- **`watch_all` in Home Assistant takes precedence over specific filters** — `watch_all` was previously overridden by domain and entity filters; it is no longer narrowed when it is in effect.
- **Failures keep their cause** — Dispatch fallbacks, state store retries and configuration read/write errors previously swallowed the cause; the attribution is retained, and retries are bounded.

### Installation

Installer packages are provided among the assets below. Windows uses `.exe` (data directory selectable) or `.msi` (default location); macOS uses `.dmg`; Linux uses `.deb`, `.rpm` or `.AppImage`.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.3.5...v0.3.6)
