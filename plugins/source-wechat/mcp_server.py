#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `wechat-source`.

All WeChat-specific concerns (chatlog binary check, group/contact allowlist,
local endpoint configuration, and message normalization into the generic
Plobi source pool) live strictly inside this plugin. The host stays generic.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "plobi-source-wechat"
SERVER_VERSION = "0.1.0"
SOURCE_ID = "wechat-source"


def _plugin_dir() -> Path:
    env_dir = os.environ.get("PLOBI_PLUGIN_DIR")
    return Path(env_dir) if env_dir else Path(__file__).resolve().parent


def _plobi_home() -> Path:
    env_home = os.environ.get("PLOBI_HOME")
    return Path(env_home) if env_home else Path.home() / ".plobi"


def _data_dir() -> Path:
    env_data = os.environ.get("PLOBI_PLUGIN_DATA_DIR")
    if env_data:
        return Path(env_data)
    return _plobi_home() / "data" / SOURCE_ID


def _allowlist_path() -> Path:
    return _data_dir() / "sessions" / "allowlist.json"


def _cache_path() -> Path:
    return _data_dir() / "cache" / "messages.json"


def _pool_path() -> Path:
    return _plobi_home() / "sources" / "pool.json"


def _find_chatlog_binary() -> str | None:
    pdir = _plugin_dir()
    for rel in ("bin/chatlog", "bin/chatlog.exe"):
        candidate = pdir / rel
        if candidate.is_file():
            return str(candidate)
    return shutil.which("chatlog")


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "wechat_status",
        "description": "Check plugin-managed chatlog binary availability, session allowlist count, and cache state.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "wechat_conversations",
        "description": "List or update allowed WeChat groups/contacts stored inside this plugin's data directory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["list", "add", "remove", "replace"],
                    "description": "Default: list.",
                },
                "conversations": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Conversation IDs or display names to add/remove/replace.",
                },
            },
        },
    },
    {
        "name": "wechat_collect",
        "description": "Trigger on-demand WeChat collection from a configured chatlog endpoint into the unified Plobi source pool.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "endpoint": {
                    "type": "string",
                    "description": "Optional chatlog endpoint base URL (overrides CHATLOG_URL).",
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum messages to pull (default: 50).",
                },
            },
        },
    },
]


def _append_to_pool(items: list[dict[str, Any]]) -> int:
    pool_file = _pool_path()
    pool = _load_json(pool_file, [])
    if not isinstance(pool, list):
        pool = []
    existing_ids = {str(it.get("id")) for it in pool if isinstance(it, dict)}
    added = 0
    for item in items:
        if item["id"] not in existing_ids:
            pool.append(item)
            existing_ids.add(item["id"])
            added += 1
    _save_json(pool_file, pool)
    return added


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "wechat_status":
        allowlist = _load_json(_allowlist_path(), [])
        cached = _load_json(_cache_path(), [])
        binary = _find_chatlog_binary()
        return _text_result(
            {
                "source": SOURCE_ID,
                "chatlog_binary": binary,
                "data_dir": str(_data_dir()),
                "allowlist_count": len(allowlist) if isinstance(allowlist, list) else 0,
                "cached_messages": len(cached) if isinstance(cached, list) else 0,
                "ready": binary is not None,
            }
        )

    if name == "wechat_conversations":
        action = str(args.get("action") or "list").strip()
        incoming = [
            str(x).strip()
            for x in (args.get("conversations") or [])
            if str(x).strip()
        ]
        current = _load_json(_allowlist_path(), [])
        if not isinstance(current, list):
            current = []
        current_set = list(dict.fromkeys(str(x).strip() for x in current if str(x).strip()))

        if action == "list":
            return _text_result({"conversations": current_set})
        if action == "add":
            updated = list(dict.fromkeys(current_set + incoming))
        elif action == "remove":
            remove_set = set(incoming)
            updated = [c for c in current_set if c not in remove_set]
        elif action == "replace":
            updated = list(dict.fromkeys(incoming))
        else:
            return _text_result({"error": f"unsupported action '{action}'"}, is_error=True)

        _save_json(_allowlist_path(), updated)
        return _text_result({"ok": True, "conversations": updated})

    if name == "wechat_collect":
        endpoint = str(args.get("endpoint") or os.environ.get("CHATLOG_URL") or "").strip().rstrip("/")
        limit = max(1, min(int(args.get("limit") or 50), 200))
        allowlist = _load_json(_allowlist_path(), [])
        binary = _find_chatlog_binary()

        if not endpoint:
            return _text_result(
                {
                    "ok": False,
                    "source": SOURCE_ID,
                    "state": "needs_config",
                    "chatlog_binary": binary,
                    "allowlist_count": len(allowlist) if isinstance(allowlist, list) else 0,
                    "detail": (
                        "No chatlog endpoint configured. Pass `endpoint` or set CHATLOG_URL "
                        "in this plugin's environment."
                    ),
                }
            )

        url = f"{endpoint}/api/v1/chatlog?limit={limit}"
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:
                raw_text = resp.read().decode("utf-8", errors="replace")
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            return _text_result(
                {
                    "ok": False,
                    "source": SOURCE_ID,
                    "state": "unavailable",
                    "endpoint": endpoint,
                    "chatlog_binary": binary,
                    "allowlist_count": len(allowlist) if isinstance(allowlist, list) else 0,
                    "detail": (
                        f"chatlog endpoint not reachable ({exc}). "
                        "Start plugin-managed chatlog or verify `endpoint`."
                    ),
                }
            )

        now = int(time.time())
        try:
            payload = json.loads(raw_text)
        except ValueError:
            payload = [{"text": raw_text}]
        records = payload if isinstance(payload, list) else payload.get("items", [payload])

        normalized: list[dict[str, Any]] = []
        allowed_set = set(allowlist) if isinstance(allowlist, list) else set()
        for idx, rec in enumerate(records[:limit]):
            if not isinstance(rec, dict):
                rec = {"text": str(rec)}
            talker = str(rec.get("talker") or rec.get("chat") or "wechat").strip()
            if allowed_set and talker not in allowed_set:
                continue
            body = str(rec.get("content") or rec.get("text") or json.dumps(rec, ensure_ascii=False))
            rec_id = str(rec.get("id") or f"{talker}-{now}-{idx}")
            normalized.append(
                {
                    "id": f"{SOURCE_ID}:{rec_id}",
                    "source": SOURCE_ID,
                    "kind": "message",
                    "title": talker,
                    "content": body,
                    "path": endpoint,
                    "imported_at": now,
                }
            )

        _save_json(_cache_path(), normalized)
        added = _append_to_pool(normalized)
        return _text_result(
            {
                "ok": True,
                "source": SOURCE_ID,
                "fetched": len(records),
                "accepted": len(normalized),
                "pool_added": added,
            }
        )

    return _text_result({"error": f"unknown tool '{name}'"}, is_error=True)


def _handle_request(req: dict[str, Any]) -> dict[str, Any] | None:
    method = req.get("method")
    req_id = req.get("id")
    params = req.get("params") or {}

    if method == "notifications/initialized":
        return None
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        result = _handle_tool_call(str(params.get("name") or ""), dict(params.get("arguments") or {}))
        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}
    if req_id is None:
        return None
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def main() -> int:
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            resp = _handle_request(req)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
