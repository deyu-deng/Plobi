## Plobi v0.4.1

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.4.1) | [English](https://github.com/deyu-deng/Plobi/releases/download/v0.4.1/Plobi-0.4.1-release-notes.en.md)

### Overview

Plobi v0.4.1 brings external coding tools, cross-platform computer use and network egress under a single plugin contract: guest sessions resume and fork, computer-use drivers ship per platform, egress moves into one plugin, and the settings pages and sidebar follow declarative layouts.

Installers are attached to this release.

### New

- **Network egress plugin** — The `egress-driver` official plugin absorbs the node pool and subscription import; settings expose proxy status, configuration import and PAC rules as three entries.
- **Cross-platform computer-use drivers** — Computer use splits into `cua-driver`, `cua-driver-windows` and `cua-driver-linux`, enabling the one that matches the current system, with the executable shipped in the installer.
- **Multi-device pairing and routing** — A device list endpoint and live diagnostics status; once paired, sessions on other devices can be inspected and taken over.
- **Guest session lifecycle** — Host-side session resume, fork and thread binding; the guest catalog grows to 53 external coding tools, adding Doubao, Tabbit and VS Code.
- **Three-axis plugin manifest contract** — Manifests declare three-axis enums checked by the host; grouping no longer relies on a whitelist and follows the declaration.
- **Plugin detail view** — The plugin manager shows the contract, including the skills, data directories and toolsets each plugin declares.
- **Plugin creation skill** — A skill that generates a plugin skeleton against the manifest contract inside a session.
- **Agent governance console** — Nested routing and worker roles, plus a console for inspecting dispatch chains and runtime state.
- **Custom model endpoints** — Model sources accept OpenAI and Anthropic compatible endpoints, probing `/v1/models` before adding them to the model list.
- **Knowledge base notes** — The knowledge rail adds search, a daily note, backlinks, a trash view and a selection toolbar.

### Improved

- **Application data directories** — Development builds and installed builds use separate data directories instead of sharing one set of session data.
- **Sidebar organization** — Custom groups, manual pins and multiple tags, with agents, virtuosos and guests switchable in one place.
- **Unified titlebar** — The chat page and workbench merge into one frosted titlebar, and tabs become clickable pill surfaces.
- **Guest source declarations** — Session paths, GUI applications and CLI directories move into plugin manifests, and the sources page becomes a declarative toggle list.
- **Browser control** — Web tabs open inside the embedded panel, and file cards expand inline in the workbench.
- **Settings layout** — Plugin settings render from a declarative schema, and model sources split into official, custom and relay categories.

### Fixed

- **Composer overlap** — A docked composer used to overlap message content; it now sits in normal flex flow so replies are never covered.
- **Model selector** — Resuming a session or switching a profile used to clear the selector or leave it spinning; the previous choice is kept and loading ends immediately.
- **Plugin grouping** — Plugins could land in the wrong group; grouping follows the manifest declaration and entries disappear once a plugin is disabled.
- **Agenda empty state** — The agenda empty state carried a line of explanatory copy; only the icon and action remain.
- **Terminal encoding and environment** — Non-UTF-8 output and environment variables were handled incorrectly; output is decoded with the system encoding and the login environment is inherited.
- **Protocol forwarding** — Link navigation inside the embedded browser was blocked; links navigate inside the panel again.

### Installation

Installers are attached to this release. Windows uses `.exe` or `.msi`, macOS uses `.dmg` or `.zip`, Linux uses `.deb`, `.rpm` or `.AppImage`.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.4.0...v0.4.1)
