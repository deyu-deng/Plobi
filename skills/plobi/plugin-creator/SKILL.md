---
name: plugin-creator
description: Create, validate, and hot-reload self-contained Plobi plugins live in conversation following the 3-axis manifest contract (origin, category, runtime).
---

# Live Plugin Creator (Plobi)

Use this skill when the user asks to create, scaffold, or prototype a new Plobi plugin directly in conversation.

## Core Principles

1. **Self-contained & language-agnostic**: Communicate with the host via MCP (`mcp-stdio` / `mcp-http`), ACP (`acp-guest`), or pure UI/skill declarations (`ui-only` / `skill-only`). Never add special-case name whitelists or host code hacks.
2. **3-axis manifest contract** (required in `plugin.json`):
   - `origin`: Use `"local-created"` for plugins created on this machine in conversation. (Other valid values: `"official"`, `"community"`, `"system"`.)
   - `category`: One of `"productivity"`, `"workspace"`, `"knowledge"`, `"comms"`, `"models"`, `"agents"`, `"media"`, `"sources"`, `"core"`.
   - `runtime`: One of `"mcp-stdio"`, `"mcp-http"`, `"acp-guest"`, `"provider"`, `"host-enhanced"`, `"skill-only"`, `"ui-only"`.
3. **Strict location**: Always place user-created plugins inside `$PLOBI_HOME/plugins/<plugin-name>/` (default `~/.plobi/plugins/<plugin-name>/`), using lowercase kebab-case for `<plugin-name>`.

## Workflow

1. **Inspect needs & choose minimal runtime**:
   - Tools / APIs / local data access → `mcp-stdio` (Python/Node/Go/Rust stdio MCP server).
   - Pure prompt/workflow guidance → `skill-only`.
   - Embedded tab/view with no backend → `ui-only`.
   - External CLI/agent session → `acp-guest`.
2. **Author files under `$PLOBI_HOME/plugins/<plugin-name>/`**:
   - `plugin.json` — valid manifest declaring `name`, `display_name`, `version`, `description`, `developer`, `origin`, `category`, `runtime`, plus any declared `skills`, `toolsets`, `mcp`, `acp`, `context`, `data_dirs`, `slots`, `permissions`, `optional_permissions`.
   - Backend entrypoint (if `mcp-stdio`/`mcp-http`/`acp-guest`) and/or `ui/index.html` (if `slots` declares a `workspace/tabs` view).
   - Declare every persistent directory explicitly in `data_dirs` (e.g. `["data"]`), relative to the plugin directory or `$PLOBI_HOME`.
3. **Hot-reload & verify**:
   - Call `POST /api/dashboard/plugins/rescan` on the local gateway.
   - Verify the plugin appears in the response with:
     - `enabled: true`
     - `origin: "local-created"`
     - expected `category` and `runtime`
     - `manifest_warnings: []` (empty array — fix any reported warnings immediately).
4. **Report concisely**:
   - Tell the user the plugin name, path, 3-axis classification, and how to open or toggle it in **Settings → Plugins**.

## Minimal `plugin.json` Template

```json
{
  "name": "my-plugin",
  "display_name": "My Plugin",
  "version": "0.1.0",
  "description": "What this plugin does.",
  "developer": "local",
  "origin": "local-created",
  "category": "productivity",
  "runtime": "mcp-stdio",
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
