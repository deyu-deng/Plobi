#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `zdbk-source`.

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
SERVER_NAME = "plobi-zdbk-source"
SERVER_VERSION = "0.1.0"
SOURCE_ID = "zdbk-source"
DATA_DIRS = ["cache"]
ENV_PREFIX = "ZDBK"
LABEL = "浙大教务"
SUPPORTED_CACHE_EXTS = {".json", ".ics", ".csv", ".md", ".txt"}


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


def _configured_setup() -> dict[str, Any]:
    merged: dict[str, Any] = {}
    plugin_dir_name = Path(os.environ.get("PLOBI_PLUGIN_DIR", "")).name

    # 1. Read plugin settings saved from the Plugin Details page (config.json / config.yaml)
    host_cfg = _load_json(_plobi_home() / "config.json", {})
    if isinstance(host_cfg, dict):
        plugins_node = host_cfg.get("plugins")
        if isinstance(plugins_node, dict):
            settings_map = plugins_node.get("settings")
            if isinstance(settings_map, dict):
                for key in (SOURCE_ID, plugin_dir_name):
                    if key and isinstance(settings_map.get(key), dict):
                        merged.update(settings_map[key])

    # 2. Overlay sources.json setup (saved from the Sources page)
    cfg = _load_json(_plobi_home() / "sources.json", {})
    if isinstance(cfg, dict):
        sources = cfg.get("sources")
        if isinstance(sources, dict):
            entry = sources.get(SOURCE_ID)
            if isinstance(entry, dict) and isinstance(entry.get("setup"), dict):
                merged.update(entry["setup"])

    return merged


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


def _collect_cached_files(cache_dir: Path) -> tuple[int, int]:
    if not cache_dir.is_dir():
        return 0, 0
    items: list[dict[str, Any]] = []
    scanned = 0
    for file_path in sorted(cache_dir.rglob("*")):
        if not file_path.is_file() or file_path.suffix.lower() not in SUPPORTED_CACHE_EXTS:
            continue
        scanned += 1
        try:
            content = file_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        rel = str(file_path.relative_to(cache_dir))
        stat = file_path.stat()
        items.append({
            "id": f"{SOURCE_ID}:{rel}:{int(stat.st_mtime)}",
            "source": SOURCE_ID,
            "kind": "schedule",
            "title": file_path.stem,
            "content": content,
            "path": str(file_path),
            "imported_at": int(time.time()),
        })
    added = _append_to_pool(items) if items else 0
    return scanned, added


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "zdbk_status",
        "description": "检查 浙大教务 插件数据目录、缓存状态与配置完整性。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "zdbk_collect",
        "description": "按需同步 浙大教务 的本地缓存数据到统一信源池。",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    cache_dir = _data_dir() / "cache"
    setup = _configured_setup()
    username = str(
        args.get("username")
        or setup.get("username")
        or os.environ.get(f"{ENV_PREFIX}_USERNAME")
        or ""
    ).strip()
    password = str(
        args.get("password")
        or setup.get("password")
        or os.environ.get(f"{ENV_PREFIX}_PASSWORD")
        or ""
    ).strip()
    cookie = str(
        args.get("cookie")
        or setup.get("cookie")
        or os.environ.get(f"{ENV_PREFIX}_COOKIE")
        or os.environ.get("SOURCE_TOKEN")
        or ""
    ).strip()

    if name == "zdbk_status":
        pool = _load_json(_pool_path(), [])
        pool_count = sum(1 for it in (pool if isinstance(pool, list) else []) if isinstance(it, dict) and it.get("source") == SOURCE_ID)
        return _text_result({
            "source": SOURCE_ID,
            "data_dir": str(_data_dir()),
            "cache_dir": str(cache_dir),
            "configured": bool((username and password) or username or cookie),
            "declared_dirs": DATA_DIRS,
            "pool_count": pool_count,
        })

    if name == "zdbk_collect":
        scanned, added = _collect_cached_files(cache_dir)
        if scanned > 0:
            return _text_result({
                "ok": True,
                "source": SOURCE_ID,
                "state": "ok",
                "scanned": scanned,
                "added": added,
                "detail": f"已从 {LABEL} 缓存扫描 {scanned} 个文件，新增 {added} 条到信源池。",
            })
        if not username and not password and not cookie:
            return _text_result({
                "ok": False,
                "source": SOURCE_ID,
                "state": "needs_config",
                "detail": f"请在 {LABEL} 插件详情页填写统一身份认证学号和密码，或将导出文件放入 {cache_dir}。",
            })
        return _text_result({
            "ok": False,
            "source": SOURCE_ID,
            "state": "needs_cache",
            "detail": f"已检测到 {LABEL} 配置，但 {cache_dir} 中暂无可导入的缓存/导出文件。",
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
