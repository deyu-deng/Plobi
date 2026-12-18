# Plobi Agent — Development Guide

Rules for agents and humans working inside this repo. Project-level truth lives
outside the repo in `../Docs/` (see **Documentation Discipline**); this file is
the repo-local operating manual.

**What this repo is.** Plobi is a personal AI agent running one agent core
across a CLI, a messaging gateway, a TUI, and an Electron desktop app. It
learns across sessions (memory + skills), delegates to subagents, runs scheduled
jobs, and drives a real terminal and browser. Capability lives at the edges
(plugins, skills, MCP servers), not in the core.

**Two things this repo is not.** It is single-owner — no external contributions,
no PR triage, no contributor credit, no upstream sync (ruling R-043). The
upstream open-source playbook (PR review flow, Discord, GitHub Actions gates,
contributor credits) does not apply here and is not repeated in this file. **Release
is the exception**: it has exactly one path of its own — see **§14 Release**.

---

## 0. The rules that bite

1. **Per-conversation prompt caching is sacred.** A long-lived conversation reuses a
   cached prefix every turn; anything that mutates past context, swaps toolsets, or
   rebuilds the system prompt invalidates it and multiplies the user's cost. The only
   exception is context compression. Commands that mutate system-prompt state default
   to deferred invalidation (next session), `--now` opts in.
2. **The core is a narrow waist; capability lives at the edges.** Every model
   tool ships on every API call, so the bar for a new *core* tool is high.
3. **Behavior contracts, not change-detector tests.** Assert how two pieces of
   data must relate, never a snapshot of today's data (model catalogs, config
   version literals, enumeration counts).
4. **E2E validation, not green unit mocks.** For resolution chains, config
   propagation, security boundaries, or real I/O: exercise the real path with
   real imports against a temp `PLOBI_HOME`.
5. **Extend, don't duplicate.** Before adding a module or hook, check whether
   existing infrastructure already covers the case.
6. **No speculative infrastructure.** A hook without a concrete consumer is
   speculative; removing it after plugins depend on it is not.
7. **Never wire dead code.** Unused code that was never shipped was dead for a
   reason. Before wiring an unused module into a live path, E2E-test it.
8. **Don't fabricate a problem.** Read the implementation before calling
   something a bug: check `git log -p -S` for the original intent, and
   consider that the absence of an omission may be deliberate.
9. **Don't type an identifier from memory.** Any commit SHA, package digest, or
   version literal must be produced by a command in the same session and pasted
   — never recalled. Then re-read the written value once against the source.
10. **Fix the source tree; never patch the installed copy.** Edit here, run
    `scripts/run_tests.sh`, commit; the installed copy and its data root are read-only
    for agents. "The app still starts" is never evidence, and dev-tree green is not
    shipped-green. Full rule: `Plobi-Internal/runbooks/dev-workflow.md` §3.7.
11. **Ship in batches — the installed app is a user's, not a dev box.** Whoever runs
    the installed build is an ordinary user: they update when an official release
    lands, not when a fix is written. So never rebuild, repackage or re-tag for a
    single fix. Fixes accumulate on `main` and go out together in one versioned
    release. Driving the installed copy from the dev tree is diagnosis, never
    delivery — and whatever it changed must be reverted before that release ships.
12. **Vector icons first; hover for text.** Whenever an action, state, or piece of
    metadata in the UI can be communicated clearly with a vector icon, render the
    vector icon without inline text clutter, and reveal the text explanation on
    mouse hover (`title` / tooltip + `aria-label` for accessibility). Keep plugin
    updates and controls on unified card icon actions rather than bespoke banner
    or popover blocks.

### Footprint ladder (new capability decision)

Highest acceptable rung first: **extend existing code** (zero new surface) → **CLI command +
skill** (no model-tool footprint) → **service-gated tool** (`check_fn`) → **plugin** (own
directory, discovered at runtime) → **MCP server** in the catalog → **new core tool** (last
resort; tool schemas ship on every call).

---

## 1. Development environment

**Windows (this machine).** Python lives in the repo venv: `.venv\Scripts\python.exe`
(`source .venv/bin/activate` does not exist here). npm goes through the mirror:
`npm_config_registry=https://registry.npmmirror.com` (direct npmjs is blocked
by the local TLS proxy). **POSIX.** `source .venv/bin/activate`.

**Never write literal POSIX paths in code or tests.** Python resolves `/tmp` against
the current drive, `c:\...` is not absolute in Git Bash; use `tempfile`/`pathlib`/env vars.

**Never leave runtime data on C:** use `get_plobi_home()`, never `.plobi` under `Path.home()`.
**Scratch and verification dirs go to `D:\Temp\plobi-work\<YYYYMMDD>\<name>`** — a folder per
day, a subfolder per task, nothing loose in `D:\Temp`, only rebuildable junk, delete it
when done.

**Tests.** The single entry point is `scripts/run_tests.sh`; direct `pytest`
calls are forbidden (the wrapper unsets credential vars, forces UTC/C.UTF-8,
and creates a throwaway `HOME`/`PLOBI_HOME`). This machine has a registered red
baseline for POSIX-shaped tests — `scripts/plobi/test_baseline_windows.json`
(protocol: `Plobi-Internal/runbooks/environment.md`). Re-measure before and after a
change with `python scripts/plobi/check_test_baseline.py --from-log <log>` and
only count newly red files. Never write into the real `~/.plobi/` from a test.

---

## 2. Project structure

The tree moves; the filesystem is the truth. `scripts/repo_map.md` is the
generated map (recomputed by `scripts/build_repo_map.py`; a stale map is a red
gate). Entry points worth knowing:

| Path | What lives there |
|---|---|
| `apps/cli/` | Native Rust `plobi` CLI & gateway server entry (`gateway`, `status`, `sessions`, `tools`) |
| `crates/shell/` | Tauri v2 desktop host (`plobi-shell`), native bridge commands, `plobi-plugin://` sandbox |
| `crates/sidecar/` | Backend launcher (defaults to Rust `plobi gateway`; `PLOBI_BACKEND_MODE=python` legacy opt-in) |
| `crates/gateway/`, `crates/runtime/` | Hyper HTTP+SSE gateway (`/api/events`, `/api/chat/*`), ReAct loop, cancellation & interactions |
| `crates/providers/`, `crates/state/`, `crates/tools/` | Streaming LLM adapters (hot-reloadable), SQLite v21 ledger, generic built-in tools |
| `crates/plugin/`, `crates/mcp/`, `crates/acp/` | Language-agnostic `plugin.json` discovery, `plugin:*` MCP tool / ACP agent runtime bridge |
| `apps/desktop/`, `apps/shared/` | React 19 + Vite desktop renderer & `HttpSseGatewayClient` (`electron/` read-only reference) |
| `apps/tui/`, `apps/web/`, `apps/website/` | Terminal Ink UI, web UI, documentation site |
| `plugins/`, `skills/` | Bundled multi-language plugins (`plugin.json` + MCP/ACP/UI) and built-in/optional skills |
| `legacy/`, `infra/` | Read-only Python runtime reference (`legacy/`) and CI/Docker/Nix/scripts (`infra/`) |
| `tests/` | Legacy Python pytest suite & contract tests (`cargo test --workspace` owns Rust tests) |

---

## 3. TypeScript style (desktop / TUI / website)

- Small nanostores over component state when state is shared or far from the
  consumer; `useStore` in components, `$atom.get()` in actions.
- Keep persistence next to the atom that owns it.
- `src/app` owns routes and pages; `src/store` owns shared atoms; `src/lib`
  owns shared pure helpers. Route roots stay thin.
- Prefer interfaces for public props; extend React primitives
  (`React.ComponentProps<'button'>`).
- Table-driven beats condition ladders when mapping ids/routes/views.
- Async UI handlers make intent explicit: `onClick={() => void save()}`.

---

## 3.5 界面气质（用户 2026-11-28 令）

**气质统一 ＋ 少用文字多用矢量图标 ＋ 同形态的东西共用一个组件**——细则、落到代码上的
做法与判据在 `Plobi-Internal/specs/ui-tone.md`（根上 `AGENTS.md` 那一节有完整措辞）。**改界面
先读它**：新增一个可点的元素前先找同一族的现成组件。

---

## 4. Agent core

`AIAgent.__init__` takes ~60 parameters; the essential ones are `base_url`,
`api_key`, `provider`, `model`, `enabled_toolsets`, `session_id`,
`skip_context_files`, `skip_memory`. `agent.chat(message)` is the simple API;
`agent.run_conversation(user_message, system_message=..., conversation_history=...)`
is the full one.

**The loop** lives in `run_agent.py` / `agent/conversation_loop.py`: strictly
alternating roles, tools dispatched through `handle_function_call`, iteration
and budget caps, interrupt checks. Never inject a synthetic user message
mid-loop, and never send two same-role messages in a row.

**System prompt** is assembled once per session in `agent/system_prompt.py` in
three tiers — `stable` (identity/SOUL, tool guidance, skills index),
`context` (AGENTS.md / .cursorrules under the cwd), `volatile` (memory
snapshot, USER profile, timestamp) — and cached for the conversation's life.
Only context compression may rebuild it.

**Identity**: `agent/prompt_builder.py::load_soul_md()` prefers the per-agent
SOUL under `$PLOBI_HOME/souls/<agent>.md` (resolved via
`plobi/agents/registry.py::shared_soul_path_for`), falling back to a
roster-generated identity block; it must never fall back to the conductor
SOUL for a principal agent.

---

## 5. CLI, slash commands, TUI, desktop

**CLI** — `plobi_cli/cli.py` resolves commands through the central registry
(`plobi_cli/commands.py`); every consumer (CLI, gateway, Telegram menu,
autocomplete) derives from it. A new slash command needs one `CommandDef` plus
its handler; skill slash commands are injected as user messages, not into the
system prompt, to keep the cache warm.

**TUI** — Ink owns the screen, `tui_gateway/server.py` owns Python; the
dashboard embeds the real TUI over a PTY. Do not re-implement the transcript,
composer, or terminal in React.

**Desktop** (`apps/desktop/`, `apps/shared/`, `crates/shell/`) — Tauri v2
is the primary shell, launching the Rust `plobi gateway` backend by default and
communicating over pure **HTTP + SSE** (`HttpSseGatewayClient`, `/api/events`,
`/api/chat/submit`, `/api/chat/interrupt`). Two load-bearing rules:
slash-command curation lives in `src/lib/desktop-slash-commands.ts`
(`isDesktopSlashCommand` gates execution, `isDesktopSlashSuggestion` gates
discovery — non-built-ins must keep flowing through both, they are
user-activated extensions); and the desktop never grows a second chat surface nor
re-implements the TUI.

---

## 6. Tools

Adding a core tool (last resort per the footprint ladder):

```python
from tools.registry import registry

registry.register(
    name="your_tool", toolset="your_toolset",
    schema={"name": "your_tool", "description": "...", "parameters": {...}},
    handler=lambda args, **kw: json.dumps({"success": True, "data": args.get("param", "")}),
    check_fn=lambda: True,
)
```

Then list the name in a toolset in `toolsets.py` — auto-discovery registers the
schema, but the tool only reaches an agent if a toolset lists it. Handlers return
a JSON string; a schema description must not name tools from other toolsets.

**State files** go under `get_plobi_home()` (profile-aware), never
`~/.plobi` literals. `agent/memory_provider.py` / `agent/memory_manager.py`
orchestrate memory backends; `plugins/memory/` is a closed set — new memory
backends ship as standalone plugins.

**Toolsets** are defined in `toolsets.py` (the live list, not this file).
`delegate_task` spawns subagents: `role="leaf"` (no delegation, no
clarify/memory/send_message) and `role="orchestrator"`; `max_spawn_depth`
defaults to 1 (flat conductor→principal by default). The `delegation-guard` plugin
adds a process-wide ceiling, a lease TTL, and a quota breaker, gating on
`pre_tool_call` (not `subagent_start`, which would deadlock).

---

## 7. Configuration

- `config.yaml` — all behavior. `.env` — **secrets only** (API keys, tokens,
  passwords). Never introduce a new `PLOBI_*` env var for non-secret config.
- Three loaders: `load_cli_config()` (CLI), `load_config()` (most subcommands),
  raw YAML (gateway runtime). New keys belong in `DEFAULT_CONFIG`; bump
  `_config_version` only for migrations.
- cwd: CLI uses the process cwd; messaging uses `terminal.cwd` from
  `config.yaml` (bridged to `TERMINAL_CWD` for children).
- Skins (`plobi_cli/skin_engine.py`) are pure data — customize via
  `~/.plobi/skins/*.yaml`, not code.

---

## 8. Plugins (Language-Agnostic Architecture)

- **Host keeps only generic primitives**: sandboxed static UI serving (`plobi-plugin://`
  with strict CSP + canonical traversal checks in `crates/plugin`), manifest discovery,
  capability grants, and standard JSON-RPC 2.0 `stdio` / `streamable_http` bridges (`crates/mcp`, `crates/acp`).
- **Any implementation language**: Plugins in `$PLOBI_HOME/plugins/` or `plugins/` declare
  `plugin.json` / `manifest.json` (`ui_entry`, `slots`, `capabilities`, `mcp`, `acp`) and can
  run Python, Node/TS, Go, Rust, Shell, or compiled binaries without coupling to host internals.
- `crates/gateway/src/plugin_routes.rs::sync_plugin_backends` mounts enabled plugins' MCP/ACP
  declarations under ephemeral `plugin:<name>` IDs without mutating user `mcp/servers.json` or `acp/agents.json`.
- Third-party product integrations do not live in core — ship them as standalone plugins.

---

## 9. Skills

`skills/` ships built-ins; `optional-skills/` ships heavy/niche skills that are
installed explicitly. A skill needs `name` + `description` in frontmatter;
`description` is one sentence ≤ 60 characters. Prose must reference native
tools by name (`terminal`, `read_file`, `patch`, `search_files`,
`delegate_task`), not shell utilities. Scripts live in `scripts/`, references in
`references/`, templates in `templates/`. Tests live at
`tests/skills/test_<skill>_skill.py` (stdlib + pytest + mocks only). The curator
(`agent/curator.py`) archives stale agent-created skills; it never deletes and
never touches bundled skills.

---

## 10. Profiles and identities

One shared home (`~/.plobi/`): skills, plugins, config, cron, sessions. A principal
agent is a *row* in the roster (`$PLOBI_HOME/plobi/projects.yaml` → roster,
`plobi/agents/registry.py`), not a copied directory: it carries at most an
identity fragment, a model, a secret, a mind subtree, and its own few files
(SOUL under `souls/`, memory under `memory/agents/<slug>/`).

Profile-safe code rules: use `get_plobi_home()` for state paths and
`display_plobi_home()` in user-facing messages; module-level constants are fine;
tests that mock `Path.home()` must also set `PLOBI_HOME`.

---

## 11. Known pitfalls

- **Do not use `simple_term_menu`** — it has ghost-duplication rendering bugs;
  use `plobi_cli/curses_ui.py`.
- **Do not emit `\033[K`** (ANSI erase-to-EOL) — it leaks as literal text under
  prompt_toolkit's `patch_stdout`.
- **`_last_resolved_tool_names` is a process-global** in `model_tools.py`; it
  may be stale during child-agent runs.
- **The gateway has two message guards** (base adapter + gateway runner); any
  new command that must reach a running agent has to bypass both and dispatch
  inline.

---

## 12. Testing

```bash
scripts/run_tests.sh [tests/agent/ | tests/agent/test_x.py::test_y] [-v --tb=long]
```

Each test file runs in a fresh subprocess (`run_tests_parallel.py`) — module
state cannot leak between files. Write behavior tests: a test that fails
whenever today's data changes (catalog snapshots, config versions, counts) is a
change-detector test — delete it or convert it into an invariant.

---

## 13. Documentation discipline

- **Truth is split in two, on purpose.** `Plobi-Internal/` holds requirements,
  specs, rulings, runbooks, progress (index: `Plobi-Internal/README.md`); it is a
  separate git repo with no remote and never gets pushed. `docs/` holds only what
  is meant to be public — architecture, ADRs, integration specs. Publish a doc by
  sanitising it into `docs/`, never by copying it: the same fact must not live in
  both trees.

---

## 14. Release

There is exactly one path, and it is not "tag and push". The runbook is
`docs/runbooks/release.md` — read it before touching anything release-shaped.
What matters when you are in a hurry:

1. **Numbers come from one script.** `python scripts/plobi/bump_version.py <X.Y.Z> --date <YYYY-MM-DD>`
   edits all seven places (`release_readiness.PLACES` is the only table); never hand-edit them.
   `--check` verifies.
2. **The gate is a script, not your reading.** `python scripts/plobi/release_readiness.py <X.Y.Z> --require-remote`
   covers version / release date / both notes / remote tag collision. `CHANGELOG.md` is housekeeping —
   it is **not** a gate, and a missing `[0.3.x]` section is not a release blocker.
3. **Tag only through the pipeline.** `release-one-click.yml` takes a commit you name, waits for
   *that commit*'s suite to go green, runs the gate, then pushes that one tag. `git push --tags` is
   banned (it revives deleted tags); a hand-rolled `git tag` bypasses the green-commit check.
4. **Two notes per version, written by hand**: `docs/plobi/releases/vX.Y.Z.md` and
   `Plobi-X.Y.Z-release-notes.en.md`. Style, blocked words and the asset-name rule live in
   `docs/plobi/releases/README.md`; the gate scans those two files only.
5. **Frontend tests are not in any workflow.** `tsc -p . --noEmit`, `tsc -p tsconfig.electron.json --noEmit`
   and `vitest run --environment jsdom` must be run locally, **with `export PATH="/opt/homebrew/bin:$PATH"`** —
   the bundled node (Tencent Team ID + hardened runtime) cannot load the adhoc-signed rolldown binding.
   A known-red baseline exists; before calling a red a regression, reproduce it on a clean `git worktree`.
6. **Never `release.py --publish`.** It races the pipeline's `gh release create`, and the loser is
   usually the run holding the installers.
