#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `timetable-source`.

Uses only the Python 3 standard library and respects `PLOBI_HOME`,
`PLOBI_PLUGIN_DIR`, and `PLOBI_PLUGIN_DATA_DIR` injected by the host.
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "plobi-timetable-source"
SERVER_VERSION = "0.1.0"
SOURCE_ID = "timetable-source"
DATA_DIRS = ['imports']


def _plobi_home() -> Path:
    env_home = os.environ.get("PLOBI_HOME")
    return Path(env_home) if env_home else Path.home() / ".plobi"


def _data_dir() -> Path:
    env_data = os.environ.get("PLOBI_PLUGIN_DATA_DIR")
    return Path(env_data) if env_data else _plobi_home() / "data" / SOURCE_ID


def _pool_path() -> Path:
    return _plobi_home() / "sources" / "pool.json"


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


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "timetable_status",
        "description": "Check Course Timetable plugin data directory, cache state, and readiness.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "timetable_import",
        "description": "Import a local timetable file (.ics/.ical/.csv/.md/.txt) losslessly into the unified Plobi source pool.",
        "inputSchema": {
            "type": "object",
            "required": ["path"],
            "properties": {
                "path": {"type": "string", "description": "Absolute path to the local timetable file."}
            }
        },
    },
    {
        "name": "timetable_collect",
        "description": "Trigger on-demand collection for Course Timetable into the unified Plobi source pool.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "timetable_status":
        data_dir = _data_dir()
        pool = _load_json(_pool_path(), [])
        pool_count = sum(1 for it in (pool if isinstance(pool, list) else []) if isinstance(it, dict) and it.get("source") == SOURCE_ID)
        return _text_result({
            "source": SOURCE_ID,
            "data_dir": str(data_dir),
            "declared_dirs": DATA_DIRS,
            "pool_count": pool_count,
        })
    if name == "timetable_import":
        raw_path = str(args.get("path") or "").strip()
        if not raw_path:
            return _text_result({"error": "path is required"}, is_error=True)
        src = Path(raw_path)
        if not src.is_file():
            return _text_result({"error": f"file not found: {raw_path}"}, is_error=True)
        content = src.read_text(encoding="utf-8", errors="replace")
        now = int(time.time())
        item = {
            "id": f"{SOURCE_ID}:{src}",
            "source": SOURCE_ID,
            "kind": src.suffix.lstrip(".").lower() or "file",
            "title": src.name,
            "content": content,
            "path": str(src),
            "imported_at": now,
        }
        dest = _data_dir() / "imports" / src.name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(content, encoding="utf-8")
        added = _append_to_pool([item])
        return _text_result({"ok": True, "source": SOURCE_ID, "file": src.name, "pool_added": added})
    if name == "timetable_collect":
        imports_dir = _data_dir() / "imports"
        files = sorted(p.name for p in imports_dir.iterdir() if p.is_file()) if imports_dir.is_dir() else []
        return _text_result({
            "ok": True,
            "source": SOURCE_ID,
            "state": "ok",
            "imported_files": len(files),
            "files": files
        })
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
        return {"jsonrpc": "2.0", "id": req_id, "result": _handle_tool_call(str(params.get("name") or ""), dict(params.get("arguments") or {}))}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}
    if req_id is None:
        return None
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}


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
