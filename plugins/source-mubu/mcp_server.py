#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `mubu-source`.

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
SERVER_NAME = "plobi-mubu-source"
SERVER_VERSION = "0.1.0"
SOURCE_ID = "mubu-source"
DATA_DIRS = ['cache']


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
        "name": "mubu_status",
        "description": "Check Mubu plugin data directory, cache state, and readiness.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "mubu_collect",
        "description": "Trigger on-demand collection for Mubu into the unified Plobi source pool.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


SUPPORTED_EXPORT_EXTS = {".md", ".opml", ".txt", ".json"}


def _configured_setup() -> dict[str, Any]:
    cfg = _load_json(_plobi_home() / "sources.json", {})
    if not isinstance(cfg, dict):
        return {}
    sources = cfg.get("sources")
    if not isinstance(sources, dict):
        return {}
    entry = sources.get(SOURCE_ID)
    if not isinstance(entry, dict):
        return {}
    setup = entry.get("setup")
    return setup if isinstance(setup, dict) else {}


def _resolve_export_dir(args: dict[str, Any]) -> Path | None:
    setup = _configured_setup()
    raw = str(
        args.get("data_dir")
        or setup.get("data_dir")
        or os.environ.get("MUBU_DATA_DIR")
        or os.environ.get("SOURCE_DATA_DIR")
        or ""
    ).strip()
    if raw:
        return Path(raw).expanduser()
    default_exports = _data_dir() / "cache"
    return default_exports if default_exports.is_dir() else None


def _collect_local_exports(export_dir: Path) -> tuple[int, int]:
    items: list[dict[str, Any]] = []
    scanned = 0
    for file_path in sorted(export_dir.rglob("*")):
        if not file_path.is_file() or file_path.suffix.lower() not in SUPPORTED_EXPORT_EXTS:
            continue
        scanned += 1
        try:
            content = file_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        rel = str(file_path.relative_to(export_dir))
        stat = file_path.stat()
        items.append({
            "id": f"{SOURCE_ID}:{rel}:{int(stat.st_mtime)}",
            "source": SOURCE_ID,
            "kind": "note",
            "title": file_path.stem,
            "content": content,
            "path": str(file_path),
            "imported_at": int(time.time()),
        })
    added = _append_to_pool(items) if items else 0
    return scanned, added


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "mubu_status":
        data_dir = _data_dir()
        export_dir = _resolve_export_dir(args)
        pool = _load_json(_pool_path(), [])
        pool_count = sum(1 for it in (pool if isinstance(pool, list) else []) if isinstance(it, dict) and it.get("source") == SOURCE_ID)
        return _text_result({
            "source": SOURCE_ID,
            "data_dir": str(data_dir),
            "export_dir": str(export_dir) if export_dir else "",
            "export_dir_exists": bool(export_dir and export_dir.is_dir()),
            "declared_dirs": DATA_DIRS,
            "pool_count": pool_count,
        })
    if name == "mubu_collect":
        setup = _configured_setup()
        export_dir = _resolve_export_dir(args)
        token = str(
            args.get("token")
            or setup.get("token")
            or os.environ.get("MUBU_TOKEN")
            or os.environ.get("SOURCE_TOKEN")
            or ""
        ).strip()
        endpoint = str(args.get("endpoint") or os.environ.get("SOURCE_ENDPOINT") or "").strip()

        if export_dir and export_dir.is_dir():
            scanned, added = _collect_local_exports(export_dir)
            return _text_result({
                "ok": True,
                "source": SOURCE_ID,
                "state": "ok",
                "scanned": scanned,
                "added": added,
                "export_dir": str(export_dir),
                "detail": f"已扫描 {scanned} 个导出文件，新增 {added} 条大纲到信源池。",
            })

        if not token and not endpoint:
            return _text_result({
                "ok": False,
                "source": SOURCE_ID,
                "state": "needs_config",
                "detail": "请在幕布插件详情页填写「幕布导出目录（data_dir）」或「访问凭证 / Cookie（token）」后再采集。",
            })
        return _text_result({
            "ok": False,
            "source": SOURCE_ID,
            "state": "needs_export_dir",
            "detail": "当前暂未检测到本地幕布导出目录；请先在幕布中导出 .md / .opml 文件并设置 data_dir 目录。",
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
