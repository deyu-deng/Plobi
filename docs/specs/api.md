<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# Plobi North Star — Public Interface

Deep-module contract: **simple surface, rich implementation**.  
Consumers must use only the interfaces below. Do not import `plugins/plobi-north-star/lib/*` from Electron or other UI code.

契约真源：[SPEC-FINAL.md](../SPEC-FINAL.md)。

## Design principles

1. **Reuse first (O3)** — Survey mature GitHub projects before building; not limited to the current agent substrate. See oss-reuse.md（内部文档，不公开）.
2. **Brand** — Product is Plobi; substrate pieces are replaceable.
3. **FE/BE separation** — UI talks HTTP (`/api/plugins/plobi-north-star/*` and future App APIs). Agent talks one deep tool (`plobi`) unless a slice explicitly adds more.
4. **Narrow Master (W1)** — Domain packages may be heavy; Master only sees dispatch / status / preview / approval.
5. **Mind** — Official memory brain via `memory.provider: mind` + `MIND_ROOT`; never dump the whole vault into Master context.

## Reuse map (examples — always re-survey)

| Need | Prefer surveying |
|---|---|
| Collaboration board | Existing board in current substrate **or** better OSS after O3 survey |
| Messaging / DingTalk | Gateway adapters; ultimate surface = Plobi App |
| Schedules | Existing cron **or** better OSS scheduler |
| Sub-agents | Existing delegation **or** better orchestrator OSS |
| Protocol free tier | aigw / OpenDesign-style adapters |
| Desktop preview | Existing preview rail + preview-bus |
| Knowledge / memory | **Mind** (official) |
| Marvis GUI-only | HID worker (owned); captcha = human (C1) |

## Agent tool (backend → model)

**Name:** `plobi`  
**Toolset:** `plobi_north_star`

```json
{ "area": "task|compute|preview|ops", "action": "<verb>", "...params": "..." }
```

### `area=task`

| action | purpose |
|---|---|
| `enqueue` | Create risk/stage task (L0 / L1a / L1b / L2–L4) |
| `board` | Counts + awaiting human |
| `get` | One task |
| `approve` / `reject` | Human gate (DingTalk / App / desktop) |
| `complete` / `update` | Finish or patch (Master-safe summary) |
| `stage_status` / `stage_advance` / `stage_approve` | Stage gates (code + docs first) |

### `area=compute`

| action | purpose |
|---|---|
| `route` | surface → `hid` \| `aigw` \| `local` |
| `hid_status` | Devices + screen lock |
| `hid_run` | Pico/Marvis/Cursor/browser job |

### `area=preview`

| action | purpose |
|---|---|
| `push` | Auto bus (artifact > progress > resource) |
| `list` / `latest` | Read bus |

### `area=ops`

| action | purpose |
|---|---|
| `master_plan` / `master_summarize` | Clean Master helpers |
| `morning_report` / `night_tick` | Night autonomy + K3-aware resume |
| `mobile_board` / `mobile_instruct` | Phone command surface (DingTalk P1 → App) |
| `domain_list` / `domain_register` | Domain slots (D3) |
| `diagnose` | L4 proposals (U1 human merge) |
| `learn_observe` / `learn_drafts` / `learn_resolve` | Passive Skill drafts (3× → human approve) |

## L1 Master narrow tools (B1, service-gated)

Principle 4 made concrete. L1 never sees raw `kanban_*` lifecycle tools; it gets four thin tools that wrap the substrate kanban (dispatch / stats / promote / specify).

**Toolset:** `plobi_north_star` (same as the deep `plobi` tool — enabling the profile gets all five)  
**Gate:** `check_plobi_master_mode()` — off when `PLOBI_KANBAN_TASK` is set (dispatcher-spawned workers never dispatch); on only when the profile enables the toolset.  
**Source:** `plugins/plobi-north-star/master_tools.py`

| Tool | Purpose | Wraps |
|---|---|---|
| `plobi_master_status` | Board counts, oldest-ready age, awaiting-human (triage/blocked/review) + ready queue | `kanban_db.board_stats` / `list_tasks` |
| `plobi_master_preview` | Dry-run dispatch: what *would* spawn, no DB writes | `kanban_db.dispatch_once(dry_run=True)` |
| `plobi_master_dispatch` | Real dispatch (or `dry_run: true`) | `kanban_db.dispatch_once` |
| `plobi_master_approve` | Human gate: triage → ready (specify + promote, optional assignee), blocked → ready; refuses running/unknown | `specify_triage_task` + `promote_task` |

All tools return `{"ok": bool, ...}` JSON; errors carry `{"ok": false, "error": ...}`. Optional `board` param targets a specific board (default: active board).

## HTTP API (frontend → backend)

Base: `/api/plugins/plobi-north-star`  
Auth: dashboard session token (same as other plugin APIs).  
Future Plobi App should consume the same resource model (board / task / preview / ops).

| Method | Path | Maps to |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/board` | `task(board)` |
| POST | `/task` | `task(...)` |
| POST | `/compute` | `compute(...)` |
| GET/POST | `/preview` | `preview(...)` |
| POST | `/ops` | `ops(...)` |
| GET | `/morning-report` | `ops(morning_report)` |

## Timetable import (`/api/collect/timetable*`, WP-COLLECTOR-ICS)

Board-facing .ics course-table import (frontend: `apps/desktop/src/app/agenda/timetable/api.ts`).
Mounted under the existing collection prefix `/api/collect` — no new prefix.
`path` must be a local absolute path; `..` segments are refused. Events land
in the agenda as `source=timetable`, `kind=class`, `status=confirmed`
(deduped by calendar UID; a repeated import with an unchanged file changes
nothing; a changed lecture becomes a pending ADR-0009 change, never a silent
overwrite; lectures missing from the file are never deleted).

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/collect/timetable/preview` | `{path}` | `{calendar_name, count, courses, first, last, sample[≤5: {title,start_at,end_at,location}]}` — read-only, no DB write |
| POST | `/api/collect/timetable/import` | `{path, apply?="confirmed"}` | preview fields + `{created, updated, unchanged}` |
| GET | `/api/collect/timetable` | — | `{path, calendar_name, event_count, imported_at}`; 404 when nothing was ever imported |

## DingTalk (P1 mobile)

Commands / bot flows map to the same approve / instruct / board / report actions.  
Payload richness: **V2** — text summary + image/file thumbnails; no remote mouse.

## Plobi App / LAN (WP-H1-LAN)

Pairing contract for the Plobi App (iOS / HarmonyOS / any LAN HTTP client). The
desktop **only exposes LAN when** ``PLOBI_LAN=1`` is set (typically via
``$PLOBI_HOME/.env``). Unset = loopback-only bind (``127.0.0.1``, ephemeral
port) — unchanged from pre-WP-H1-LAN behaviour.

| 项 | 值 |
|---|---|
| 基址 | `http://<LAN-IPv4>:8787`（仅 `PLOBI_LAN=1`） |
| 鉴权 | `X-Plobi-Session-Token: <app_token>` 或 `Authorization: Bearer <app_token>` |
| 版本 | 响应必带 `X-Plobi-Api-Version: 1`；主版本不同 App 提示升级桌面 |
| 今日 | `GET /api/agenda?from=YYYY-MM-DD&to=YYYY-MM-DD` |
| 待确认 | `GET /api/agenda/pending` |
| 批 | `POST /api/agenda/{id}/confirm` |
| 忽略 | `POST /api/agenda/{id}/dismiss` |
| 禁止 | `/api/app/*`；把令牌放 query（`?token=` 仍只给既有 download 白名单） |

WebSocket（WP-H3-WS）— 平板与桌面同一条 L1 对话：

| 项 | 值 |
|---|---|
| 端点 | `ws://<LAN-IPv4>:8787/api/ws` |
| 鉴权 | 升级请求头 `X-Plobi-Session-Token: <app_token>` 或 `Authorization: Bearer <app_token>`，与 HTTP 同一张持久令牌 |
| 会话 id | `GET /api/agents` 里 L1 的 `sessionId`；App 在已绑会话后用同一 id 续聊 |
| 拒绝码 | 4401 `app_token mismatch` / `no_credential`；旧 `?ticket=` / `?internal=` 路径保留；legacy `?token=` 在 gated 模式仍被无条件拒绝 |
| 失败日志 | audit-log `reason` 只写 `app_token mismatch`，**不**记录 token 任何部分 |

App token 持久化在 ``$PLOBI_HOME/plobi/app_token``：首启自动 mint
（``secrets.token_urlsafe(32)``），后续读盘，单行无换行杂质。失败 → 后端保留
loopback 绑定并写 warning 日志，**不** 绑 `0.0.0.0`。CORS 仍仅 localhost
regex；鸿蒙 `@ohos.net.http` 不是浏览器，不走 CORS，所以无需放行。

获取令牌：`python scripts/plobi/doctor.py --print-app-token`（stdout 一行全量，
用户知情）。检查 LAN 状态：`python scripts/plobi/doctor.py --app-info`（LAN
IPv4 / URL / `PLOBI_LAN` 开关 / 令牌文件是否存在 / 令牌**后 4 位**，**不**
打印全量令牌）。**默认仍绑** `127.0.0.1:<OS-ephemeral>`：未设 `PLOBI_LAN`
时打开 `http://<LAN-IP>:8787` 必然超时 — 这是预期行为，不是 bug。

## Private

`lib/*` internals are not a public interface. Stable surface = façade methods + this document.
