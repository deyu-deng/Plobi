## Plobi v0.4.4

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.4.4) | [English](https://github.com/deyu-deng/Plobi/blob/v0.4.4/docs/plobi/releases/Plobi-0.4.4-release-notes.en.md)

### Overview

Plobi v0.4.4 brings document editing, curated skill sources, plugin discovery, and native backend services into one consistent release: the office workbench bundles GenOffice and OfficeSDK editing support, the skills hub connects to official Anthropic, Vercel, and Google repositories with built-in security scanning, agenda and note services move to native Rust, and macOS builds enforce full bundle signature verification.

Installers are listed under Assets at the bottom of this page.

### New

- **Curated skill sources** — The skills hub now connects to official Anthropic, Vercel, and Google skill repositories with per-source caching, search, preview, install, and refresh, running security checks during preview, scan, and install.
- **Toolsets catalog and install** — Discover now includes a Toolsets tab backed by a remote catalog for inspecting entries and installing them in place.
- **Office engine and editing ribbon** — The office plugin integrates the open-source GenOffice engine and OfficeSDK protocol with working editing actions, toolbar controls, and an engine selector.
- **Local video handler plugin** — Adds a local video handler plugin for streaming local video files directly in the workbench.
- **Plugin backends and single-plugin updates** — Plugin management displays MCP backends owned by each plugin and supports checking and updating individual plugins.
- **Discover detail view** — Discover now opens a detail view with full descriptions and source metadata instead of showing only titles and install buttons.
- **Native agenda and note services** — Agenda and note standard services now run in native Rust for lighter startup and fewer runtime dependencies.

### Improved

- **macOS bundle signing gate** — Release packaging signs macOS bundles explicitly when no Developer ID certificate is configured and verifies code signature resources so downloaded builds open cleanly.
- **Media streaming and security boundaries** — Local media streaming restricts allowed origins and file extensions, and PDF preview streams safely without detached buffer errors.
- **Composer and chat layout** — Tightens bottom spacing, keeps controls on a single row, queues messages on Enter while busy, prevents tool timer overlap, and keeps assistant bubbles full width.
- **Settings and extensions navigation** — Removes the standalone Extensions entry, keeps redirects inside Settings, separates host tabs from extensions, and stops redirect loops.
- **Document preview compatibility** — Adds macOS CJK font substitution and a LibreOffice high-fidelity PDF preview fallback when needed.

### Fixed

- **Skill source metadata** — Fixes missing display labels and availability fields returned by the skill hub sources endpoint.
- **Toolset install encoding** — Fixes JSON encoding on toolset installation requests so parameters are submitted accurately.
- **Bilingual release note links** — Changes the English link on release pages to open the rendered document or in-page anchor instead of triggering a file download.

### Install

Installers are available under Assets below: `.exe` or `.msi` on Windows, `.dmg` or `.zip` on macOS, and `.deb`, `.rpm`, or `.AppImage` on Linux.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Full comparison](https://github.com/deyu-deng/Plobi/compare/v0.4.3...v0.4.4)
