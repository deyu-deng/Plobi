#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for the Plobi `agenda` plugin.

Uses only the Python 3 standard library so any environment can run it cleanly.
Respects `PLOBI_HOME` and `PLOBI_PLUGIN_DATA_DIR` injected by the host.
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "plobi-agenda"
SERVER_VERSION = "0.2.0"

VALID_STATUSES = {"pending", "confirmed", "in_progress", "done", "dismissed", "cancelled"}


def _items_path() -> Path:
    plobi_home = os.environ.get("PLOBI_HOME")
    if plobi_home:
        return Path(plobi_home) / "agenda" / "items.json"
    data_dir = os.environ.get("PLOBI_PLUGIN_DATA_DIR")
    if data_dir:
        return Path(data_dir) / "items.json"
    return Path.home() / ".plobi" / "agenda" / "items.json"


def _load_items() -> list[dict[str, Any]]:
    path = _items_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save_items(items: list[dict[str, Any]]) -> None:
    path = _items_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "agenda_read",
        "description": "List or search agenda items (optionally filtered by status or keyword).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {
                    "type": "string",
                    "description": "Optional filter: pending, confirmed, in_progress, done, dismissed, cancelled.",
                },
                "query": {
                    "type": "string",
                    "description": "Optional case-insensitive keyword matched against title and notes.",
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of items to return (default 50).",
                },
            },
        },
    },
    {
        "name": "agenda_write",
        "description": "Create, update, confirm, complete, dismiss, or delete an agenda item.",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["create", "update", "confirm", "complete", "dismiss", "delete"],
                },
                "id": {"type": "string", "description": "Agenda item id (required except for create)."},
                "title": {"type": "string"},
                "notes": {"type": "string"},
                "due_at": {"type": "string"},
                "status": {"type": "string"},
            },
        },
    },
]


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "agenda_read":
        status_filter = str(args.get("status") or "").strip()
        query = str(args.get("query") or "").strip().lower()
        limit = max(1, min(int(args.get("limit") or 50), 200))
        items = _load_items()
        if status_filter:
            items = [it for it in items if it.get("status") == status_filter]
        if query:
            items = [
                it
                for it in items
                if query in str(it.get("title", "")).lower()
                or query in str(it.get("notes", "")).lower()
            ]
        items = items[:limit]
        return _text_result({"count": len(items), "items": items})

    if name == "agenda_write":
        action = str(args.get("action") or "").strip()
        now = int(time.time())
        items = _load_items()

        if action == "create":
            title = str(args.get("title") or "").strip()
            if not title:
                return _text_result({"error": "title is required for create"}, is_error=True)
            item_id = str(args.get("id") or "").strip() or f"ag-{now}-{len(items) + 1}"
            item = {
                "id": item_id,
                "title": title,
                "notes": str(args.get("notes") or ""),
                "status": "pending",
                "due_at": args.get("due_at"),
                "created_at": now,
                "updated_at": now,
            }
            items = [it for it in items if it.get("id") != item_id]
            items.append(item)
            _save_items(items)
            return _text_result({"ok": True, "item": item})

        item_id = str(args.get("id") or "").strip()
        if not item_id:
            return _text_result({"error": f"id is required for action '{action}'"}, is_error=True)

        if action == "delete":
            before = len(items)
            items = [it for it in items if it.get("id") != item_id]
            if len(items) == before:
                return _text_result({"error": f"agenda item '{item_id}' not found"}, is_error=True)
            _save_items(items)
            return _text_result({"ok": True, "deleted": item_id})

        target = next((it for it in items if it.get("id") == item_id), None)
        if target is None:
            return _text_result({"error": f"agenda item '{item_id}' not found"}, is_error=True)

        if action in ("confirm", "complete", "dismiss"):
            target["status"] = {"confirm": "confirmed", "complete": "done", "dismiss": "dismissed"}[action]
        elif action == "update":
            if "title" in args and str(args["title"]).strip():
                target["title"] = str(args["title"]).strip()
            if "notes" in args:
                target["notes"] = str(args["notes"])
            if "due_at" in args:
                target["due_at"] = args["due_at"]
            if "status" in args:
                st = str(args["status"]).strip()
                if st not in VALID_STATUSES:
                    return _text_result({"error": f"invalid status '{st}'"}, is_error=True)
                target["status"] = st
        else:
            return _text_result({"error": f"unsupported action '{action}'"}, is_error=True)

        target["updated_at"] = now
        _save_items(items)
        return _text_result({"ok": True, "item": target})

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
