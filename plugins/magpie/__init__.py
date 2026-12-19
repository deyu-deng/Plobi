"""Magpie quota relay & multi-account gateway plugin (self-contained).

All Magpie-specific logic — registry fetching, caching, local Magpie fallback,
and normalization into Plobi's generic card contract ({id, name, icon,
description, summary, version, providers}) — lives strictly inside this plugin.
The host only invokes ``python3 __init__.py catalog [--refresh]`` and renders
the returned cards.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

REGISTRY_REPO = "magpie-community/plugins"
REGISTRY_PATH = "registry.json"
# Default upstreams probed in order when PLOBI_MAGPIE_REGISTRY_URL is not set.
DEFAULT_REGISTRY_URLS = (
    "https://cdn.jsdelivr.net/gh/magpie-community/plugins@main/registry.json",
    "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json",
)
CACHE_TTL_SECONDS = 3600


def _plobi_home() -> Path:
    env_home = os.environ.get("PLOBI_HOME", "").strip()
    if env_home:
        return Path(env_home)
    return Path.home() / ".plobi"


def _cache_path() -> Path:
    return _plobi_home() / "cache" / "magpie-registry.json"


def _normalize_entries(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, dict):
        if isinstance(raw.get("plugins"), list):
            items = raw["plugins"]
        elif isinstance(raw.get("packages"), list):
            items = raw["packages"]
        else:
            return []
    else:
        return []

    out: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        providers = item.get("providers")
        if not isinstance(providers, list) or not providers:
            continue
        pkg = str(item.get("package") or item.get("npm") or "").strip()
        name = str(item.get("name") or "").strip()
        entry_id = name or pkg
        if not entry_id:
            continue
        summary = item.get("summary") if isinstance(item.get("summary"), dict) else {}
        desc = str(summary.get("zh") or summary.get("en") or item.get("description") or "").strip()
        out.append(
            {
                "id": entry_id,
                "name": name or entry_id,
                "icon": str(item.get("icon") or "").strip(),
                "description": desc,
                "summary": summary,
                "package": pkg,
                "providers": providers,
                "version": str(item.get("version") or "").strip(),
            }
        )
    return out


def _read_json_file(path: Path) -> Any | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _fetch_registry(force_refresh: bool = False) -> tuple[Any, str, bool]:
    cache = _cache_path()
    if not force_refresh and cache.is_file():
        try:
            age = time.time() - cache.stat().st_mtime
            if age < CACHE_TTL_SECONDS:
                cached = _read_json_file(cache)
                if cached is not None:
                    return cached, "cache", False
        except OSError:
            pass

    candidates: list[str] = []
    env_url = os.environ.get("PLOBI_MAGPIE_REGISTRY_URL", "").strip()
    if env_url:
        candidates.append(env_url)
    candidates.extend(DEFAULT_REGISTRY_URLS)

    for registry_url in candidates:
        try:
            req = urllib.request.Request(
                registry_url,
                headers={"User-Agent": "plobi-magpie-plugin/1.0"},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                body = resp.read()
                parsed = json.loads(body.decode("utf-8"))
                try:
                    cache.parent.mkdir(parents=True, exist_ok=True)
                    cache.write_bytes(body)
                except OSError:
                    pass
                return parsed, "live", False
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
            continue

    for rel in (".config/magpie/registry.json", ".local/share/magpie/registry.json"):
        local_path = Path.home() / rel
        if local_path.is_file():
            local_data = _read_json_file(local_path)
            if local_data is not None:
                return local_data, "local-magpie", False

    if cache.is_file():
        stale = _read_json_file(cache)
        if stale is not None:
            return stale, "stale-cache", True

    return [], "unavailable", True


def get_catalog(force_refresh: bool = False) -> dict[str, Any]:
    raw, source, stale = _fetch_registry(force_refresh=force_refresh)
    entries = _normalize_entries(raw)
    return {
        "ok": source != "unavailable",
        "source": source,
        "stale": stale,
        "entries": entries,
    }


def get_status() -> dict[str, Any]:
    """Return Magpie plugin ownership status (host delegates lifecycle here)."""
    return {
        "owner": "magpie-plugin",
        "running": False,
        "port": 0,
        "baseUrl": "",
        "registryRepo": REGISTRY_REPO,
        "registryPath": REGISTRY_PATH,
    }


def register(ctx: Any) -> None:
    """Register Magpie plugin metadata with Plobi."""
    register_meta = getattr(ctx, "register_metadata", None)
    if callable(register_meta):
        register_meta(
            name="magpie",
            kind="model-provider",
            updatable=True,
            registry_repo=REGISTRY_REPO,
        )


def _main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "status"
    if cmd == "catalog":
        force = "--refresh" in argv[2:]
        print(json.dumps(get_catalog(force_refresh=force), ensure_ascii=False))
        return 0
    if cmd == "status":
        print(json.dumps(get_status(), ensure_ascii=False))
        return 0
    print(json.dumps({"ok": False, "error": f"unknown command: {cmd}"}))
    return 1


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv))
