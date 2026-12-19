#!/usr/bin/env python3
"""Self-contained MCP stdio server for Plobi's knowledge (notes) plugin."""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "plobi-knowledge", "version": "0.4.0"}
WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]")


def _notes_root() -> Path:
    data_dir = os.environ.get("PLOBI_PLUGIN_DATA_DIR", "").strip()
    if data_dir:
        base = Path(data_dir)
    else:
        home = Path(os.environ.get("PLOBI_HOME", str(Path.home() / ".plobi")))
        base = home / "data" / "knowledge"
    notes = base / "notes"
    notes.mkdir(parents=True, exist_ok=True)
    return notes


def _safe_note_path(root: Path, rel: str) -> Path:
    cleaned = rel.strip().lstrip("/")
    if cleaned.startswith("Notes/"):
        cleaned = cleaned[len("Notes/") :]
    if not cleaned:
        raise ValueError("Note path is required")
    if not cleaned.endswith(".md"):
        cleaned = f"{cleaned}.md"
    target = (root / cleaned).resolve()
    root_resolved = root.resolve()
    if root_resolved != target and root_resolved not in target.parents:
        raise ValueError("Note path escapes data directory")
    return target


def _parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, text
    meta: dict[str, Any] = {}
    for line in lines[1:end_idx]:
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        key = k.strip().lower()
        val = v.strip()
        if val.startswith("[") and val.endswith("]"):
            items = [x.strip().strip("\"'") for x in val[1:-1].split(",") if x.strip()]
            meta[key] = items
        else:
            meta[key] = val.strip("\"'")
    body = "\n".join(lines[end_idx + 1 :])
    return meta, body


def _note_meta(root: Path, file_path: Path) -> dict[str, Any]:
    rel = file_path.relative_to(root).as_posix()
    logical_path = f"Notes/{rel}"
    raw = file_path.read_text(encoding="utf-8", errors="replace")
    meta, body = _parse_frontmatter(raw)
    title = str(meta.get("title") or file_path.stem)
    topic = str(meta.get("topic") or (rel.split("/", 1)[0] if "/" in rel else ""))
    tags = meta.get("tags") if isinstance(meta.get("tags"), list) else []
    belongs = meta.get("belongs") if isinstance(meta.get("belongs"), list) else []
    if isinstance(meta.get("belongs"), str) and meta["belongs"]:
        belongs = [meta["belongs"]]
    stat = file_path.stat()
    updated = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat()
    excerpt = " ".join(body.strip().splitlines()[:2])[:180]
    return {
        "path": logical_path,
        "fsPath": str(file_path),
        "title": title,
        "topic": topic,
        "tags": tags,
        "belongs": belongs,
        "updated": updated,
        "chars": len(raw),
        "excerpt": excerpt,
    }


def _scan_notes(root: Path) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for p in sorted(root.rglob("*.md")):
        if any(part.startswith(".") for part in p.relative_to(root).parts):
            continue
        items.append(_note_meta(root, p))
    items.sort(key=lambda x: x["updated"], reverse=True)
    return items


TOOLS = [
    {
        "name": "note_list",
        "description": "List Markdown notes stored in the plugin's self-contained data directory.",
        "inputSchema": {
            "type": "object",
            "properties": {"agent": {"type": "string", "description": "Optional agent ID filter"}},
        },
    },
    {
        "name": "note_read",
        "description": "Read a note by logical path (e.g. 'Notes/example.md' or 'example.md').",
        "inputSchema": {
            "type": "object",
            "required": ["path"],
            "properties": {"path": {"type": "string"}},
        },
    },
    {
        "name": "note_write",
        "description": "Create or update a Markdown note.",
        "inputSchema": {
            "type": "object",
            "required": ["path", "text"],
            "properties": {
                "path": {"type": "string"},
                "text": {"type": "string"},
            },
        },
    },
    {
        "name": "note_search",
        "description": "Search notes by keyword across title, tags, path, and content.",
        "inputSchema": {
            "type": "object",
            "required": ["query"],
            "properties": {"query": {"type": "string"}},
        },
    },
    {
        "name": "note_delete",
        "description": "Move a note into the .trash/ folder inside the notes directory.",
        "inputSchema": {
            "type": "object",
            "required": ["path"],
            "properties": {"path": {"type": "string"}},
        },
    },
]


def _handle_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
    root = _notes_root()
    if name == "note_list":
        agent = str(args.get("agent") or "").strip().lower()
        notes = _scan_notes(root)
        if agent:
            notes = [n for n in notes if agent in [str(b).lower() for b in n["belongs"]]]
        return {"root": str(root), "notes": notes, "count": len(notes)}

    if name == "note_read":
        target = _safe_note_path(root, str(args.get("path") or ""))
        if not target.exists():
            raise FileNotFoundError(f"Note not found: {args.get('path')}")
        text = target.read_text(encoding="utf-8", errors="replace")
        rel = target.relative_to(root).as_posix()
        return {"path": f"Notes/{rel}", "fsPath": str(target), "text": text, "chars": len(text)}

    if name == "note_write":
        target = _safe_note_path(root, str(args.get("path") or ""))
        text = str(args.get("text") or "")
        created = not target.exists()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        rel = target.relative_to(root).as_posix()
        return {
            "path": f"Notes/{rel}",
            "fsPath": str(target),
            "bytes": len(text.encode("utf-8")),
            "created": created,
        }

    if name == "note_search":
        q = str(args.get("query") or "").strip().lower()
        hits = []
        for meta in _scan_notes(root):
            text = Path(meta["fsPath"]).read_text(encoding="utf-8", errors="replace")
            if not q or q in meta["title"].lower() or q in meta["path"].lower() or q in text.lower():
                hits.append(meta)
        return {"query": q, "notes": hits, "count": len(hits)}

    if name == "note_delete":
        target = _safe_note_path(root, str(args.get("path") or ""))
        if not target.exists():
            raise FileNotFoundError(f"Note not found: {args.get('path')}")
        trash_dir = root / ".trash"
        trash_dir.mkdir(parents=True, exist_ok=True)
        dest = trash_dir / f"{int(datetime.now(tz=timezone.utc).timestamp())}-{target.name}"
        shutil.move(str(target), str(dest))
        rel = target.relative_to(root).as_posix()
        return {"path": f"Notes/{rel}", "trash": str(dest)}

    raise ValueError(f"Unknown tool: {name}")


def _send(msg: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "notifications/initialized":
            continue
        if method == "initialize":
            _send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": PROTOCOL_VERSION,
                        "capabilities": {"tools": {}},
                        "serverInfo": SERVER_INFO,
                    },
                }
            )
        elif method == "tools/list":
            _send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            try:
                out = _handle_tool(str(params.get("name") or ""), params.get("arguments") or {})
                _send(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}]
                        },
                    }
                )
            except Exception as exc:
                _send(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": True,
                            "content": [{"type": "text", "text": str(exc)}],
                        },
                    }
                )
        elif req_id is not None:
            _send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                }
            )


if __name__ == "__main__":
    main()
