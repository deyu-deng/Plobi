## Plobi v0.5.0

[中文](https://github.com/deyu-deng/Plobi/releases/tag/v0.5.0) | [English](https://github.com/deyu-deng/Plobi/blob/v0.5.0/docs/plobi/releases/Plobi-0.5.0-release-notes.en.md)

### Overview

Plobi v0.5.0 consolidates the entire plugin ecosystem into a single-manifest, independently released architecture. All 204 plugins now live in `deyu-deng/Plobi-Plugins` with unified `plugin.json` manifests, 1–2 word Title-Case identifiers, self-declared 4-language `i18n`, and explicit `upstream` repository metadata. The desktop host resolves localized names and single-plugin updates directly from plugins without requiring full app releases, and all CI quality gates are green.

Installers are attached under Assets below.

### New

- **Unified plugin repository and batch releases** — Consolidated 82 built-in plugins and 122 extension plugins into `deyu-deng/Plobi-Plugins`, starting at `0.1.0` with batched GitHub Releases and the single `plugins-index-latest` index. Desktop builds stage bundled plugins from the manifest list.
- **Single `plugin.json` manifest contract** — Retired legacy `plugin.yaml` files and merged all metadata (`guest`, `upstream`, `aliases`, `i18n`) into `plugin.json`.
- **Self-declared plugin localization** — Plugins carry their own `zh`, `en`, `ja`, and `zh-Hant` `display_name`, `description`, and collection labels, decoupling display names from host dictionaries.
- **Custom upstream single-plugin updates** — Updating an individual plugin checks the merged registry first and falls back to the plugin's declared `upstream.release_api` or GitHub Releases endpoint.
- **Agent plugin lifecycle workflow** — Upgraded the built-in `plugin-creator` skill to scaffold unified `plugin.json` plugins, hot-reload locally, and either push directly or fork and open a pull request based on repository permissions.
- **Document editing and authoritative skill sources** — Integrated GenOffice and OfficeSDK editing/preview in the workbench, and connected Anthropic, Vercel, and Google official skill sources with built-in security scanning.
- **Native agenda, notes, and local video preview** — Moved agenda and notes endpoints to native Rust services and enabled streaming local video playback through the `File-Video` plugin.

### Improved

- **Consistent Title-Case plugin naming with aliases** — Standardized all 204 plugins to 1–2 word hyphenated Title-Case names with shared category prefixes (such as `Agenda`, `Office`, `Model-OpenAI`, `Guest-Claude`, `File-Pdf`, `Platform-Slack`, and `Source-Dingtalk`), while preserving case-insensitive compatibility via `aliases`.
- **Single default plugin registry** — Default registry resolution now points exclusively to `deyu-deng/Plobi-Plugins`.
- **macOS bundle signature verification** — Desktop packaging explicitly performs full local bundle signing and checks signature integrity when no developer certificate is configured.
- **Consistent UI alerts and lint compliance** — Replaced ad-hoc alert containers in discovery and PDF fallback views with semantic alert text, passing ESLint and card-surface guards.

### Fixed

- **Video file handler routing** — Corrected test expectations that treated `clip.mp4` as host-native → routed consistently to `File-Video` with legacy alias support.
- **Collapsed sidebar strip tests** — Restored missing menu and dialog translation keys in test mocks so all strip interaction tests pass.
- **Plugin directory resolution and CI** — Updated Rust, TypeScript, and CI path handling for extracted plugins including case-sensitive Linux paths, restoring green typecheck, lint, architecture guards, and full frontend test runs.

### Install

Installers are available under Assets below: `.exe` or `.msi` on Windows, `.dmg` or `.zip` on macOS, and `.deb`, `.rpm`, or `.AppImage` on Linux.

### Documentation

- [README](https://github.com/deyu-deng/Plobi#readme)
- [Plugin repository](https://github.com/deyu-deng/Plobi-Plugins)
- [Full changelog](https://github.com/deyu-deng/Plobi/compare/v0.4.3...v0.5.0)
