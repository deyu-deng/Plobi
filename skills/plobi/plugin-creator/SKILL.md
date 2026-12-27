---
name: plugin-creator
description: Create, validate, hot-reload, update, and contribute self-contained Plobi plugins using the unified plugin.json contract.
---

# Live Plugin Creator (Plobi)

Use this skill when the user asks to create, scaffold, update, or contribute a Plobi plugin directly in conversation.

## Core Principles

1. **Self-contained & language-agnostic**: Communicate with the host via MCP (`mcp-stdio` / `mcp-http`), ACP (`acp-guest`), HTTP sidecar (`service`), or pure UI/skill declarations (`ui-only` / `skill-only`). Never add special-case name whitelists or host code hacks.
2. **Single manifest (`plugin.json` only)**: Do not create `plugin.yaml`. Everything lives in `plugin.json`.
3. **Canonical naming**: 1 word or at most 2 words, hyphen-linked, Title-Case (`^[A-Z][A-Za-z0-9]*(?:-[A-Z][A-Za-z0-9]*)?$`), e.g. `Agenda`, `Office`, `Model-OpenAI`, `Guest-Claude`, `File-Pdf`, `Platform-Slack`, `Source-Dingtalk`.
4. **3-axis manifest contract** (required in `plugin.json`):
   - `origin`: `"local-created"` for local plugins created in conversation (`"official"`, `"community"`, `"system"` for upstream/bundled).
   - `category`: `"productivity"` | `"workspace"` | `"knowledge"` | `"comms"` | `"models"` | `"agents"` | `"media"` | `"sources"` | `"core"`.
   - `runtime`: `"mcp-stdio"` | `"mcp-http"` | `"acp-guest"` | `"provider"` | `"host-enhanced"` | `"skill-only"` | `"ui-only"`.
5. **Self-declared `i18n` & `upstream`**:
   - Declare human-readable `display_name` (e.g. `"日程"`, never the package ID) and `description`, plus `i18n` entries for `zh`, `en`, `ja`, and `zh-Hant`.
   - Open-source plugins declare `upstream: { repo, branch, manifest_path, release_api?, asset_pattern? }` so the host and Agent can check updates, push directly, or open PRs independently of the desktop app.
6. **Versioning**: Start every plugin at `"0.1.0"`. Bump only the plugin's own semver when publishing updates.
7. **Location**: Place locally created plugins under `$PLOBI_HOME/plugins/<Plugin-Name>/` (default `~/.plobi/plugins/<Plugin-Name>/`).

## Workflows

### A. Create & Hot-Reload a Plugin Locally
1. Choose minimal runtime (`mcp-stdio`, `mcp-http`, `acp-guest`, `skill-only`, or `ui-only`).
2. Write `$PLOBI_HOME/plugins/<Plugin-Name>/plugin.json` plus backend/UI files, explicitly declaring every persistent directory in `data_dirs`.
3. Call `POST /api/dashboard/plugins/rescan` on the local gateway.
4. Confirm `enabled: true`, `origin: "local-created"`, and `manifest_warnings: []`.

### B. Single-Plugin Update (Official Registry or Custom `upstream`)
- Call `POST /api/dashboard/agent-plugins/<Plugin-Name>/update`.
- The gateway checks the merged registry (`plugins-index.json`) first, and falls back directly to the plugin's declared `upstream.release_api` or `https://api.github.com/repos/<upstream.repo>/releases/latest`.
- Updated archives overwrite `$PLOBI_HOME/plugins/<Plugin-Name>/` without touching the desktop host binary.

### C. Contribute Fixes / Features Upstream (Direct Push vs PR)
When a plugin declares `upstream.repo`:
1. Check whether the current GitHub account has push permission:
   ```bash
   gh api "repos/<owner>/<repo>" --jq '.permissions.push'
   ```
2. **If `true` (user owns/maintains the plugin)**:
   - Clone or update the upstream repo, edit files under `upstream.manifest_path` (e.g. `plugins/<Plugin-Name>/`), bump `version` in `plugin.json`, run tests, commit, and push directly to `upstream.branch` (e.g. `main`).
3. **If `false` (official or third-party open-source plugin)**:
   - Fork via `gh repo fork <owner>/<repo> --clone=true`.
   - Create a branch (`fix/<plugin-name>-<summary>`), apply minimal focused changes, bump version if requested, run plugin tests, push the branch, and open a PR with `gh pr create --repo <owner>/<repo>`.
4. Never push secrets, tokens, or local user data into any plugin repository.

## Minimal `plugin.json` Template

```json
{
  "name": "My-Plugin",
  "display_name": "我的插件",
  "version": "0.1.0",
  "origin": "local-created",
  "category": "productivity",
  "runtime": "mcp-stdio",
  "developer": "local",
  "description": "简洁说明插件功能。",
  "upstream": {
    "repo": "owner/my-plugin",
    "branch": "main",
    "manifest_path": "plugin.json"
  },
  "i18n": {
    "zh": { "display_name": "我的插件", "description": "简洁说明插件功能。" },
    "en": { "display_name": "My Plugin", "description": "Concise plugin summary." },
    "ja": { "display_name": "マイプラグイン", "description": "プラグインの簡潔な説明。" },
    "zh-Hant": { "display_name": "我的外掛", "description": "簡潔說明外掛功能。" }
  },
  "mcp": {
    "transport": "stdio",
    "command": "python3",
    "args": ["server.py"]
  },
  "data_dirs": ["data"],
  "permissions": [],
  "optional_permissions": []
}
```
