#!/usr/bin/env python3
"""Build a static Plobi plugin registry (index.json + packages/*.tar.gz).

Uses only the Python standard library so it can run directly in CI without pip.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import os
import tarfile
from pathlib import Path
from typing import Any

SKIP_DIRS = {"__pycache__", ".git", "node_modules", ".pytest_cache", ".mypy_cache"}
MANIFEST_FILES = ("plugin.json", "manifest.json")


def load_manifest(plugin_dir: Path) -> dict[str, Any] | None:
    for fname in MANIFEST_FILES:
        manifest_path = plugin_dir / fname
        if manifest_path.is_file():
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    return None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def should_skip(rel_parts: tuple[str, ...]) -> bool:
    return any(part in SKIP_DIRS or part.startswith(".DS_Store") for part in rel_parts)


def build_archive(plugin_dir: Path, archive_name: str, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(out_path, "w:gz") as tf:
        for root, dirs, files in os.walk(plugin_dir):
            dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
            root_path = Path(root)
            for fname in sorted(files):
                fpath = root_path / fname
                rel = fpath.relative_to(plugin_dir)
                if should_skip(rel.parts):
                    continue
                arcname = f"{archive_name}/{rel.as_posix()}"
                info = tarfile.TarInfo(name=arcname)
                stat = fpath.stat()
                info.size = stat.st_size
                info.mode = 0o755 if (stat.st_mode & 0o111) else 0o644
                info.mtime = 0
                raw = fpath.read_bytes()
                tf.addfile(info, io.BytesIO(raw))


def detect_platforms(name: str, manifest: dict[str, Any]) -> list[str]:
    declared = manifest.get("platforms")
    if isinstance(declared, list) and declared:
        return [str(p) for p in declared]
    if name.endswith("-windows"):
        return ["win32"]
    if name.endswith("-linux"):
        return ["linux"]
    if name == "cua-driver":
        return ["darwin"]
    return ["any"]


def build_registry(
    plugins_dir: Path,
    out_dir: Path,
    base_url: str,
    only: set[str] | None = None,
) -> dict[str, Any]:
    packages_dir = out_dir / "packages"
    packages_dir.mkdir(parents=True, exist_ok=True)
    clean_base = base_url.rstrip("/")

    entries: list[dict[str, Any]] = []
    for child in sorted(plugins_dir.iterdir()):
        if not child.is_dir() or child.name in SKIP_DIRS or child.name.startswith("."):
            continue
        manifest = load_manifest(child)
        if not manifest:
            continue
        name = str(manifest.get("name") or child.name).strip()
        if not name:
            continue
        if only and name not in only and child.name not in only:
            continue

        version = str(manifest.get("version") or "0.1.0").strip()
        archive_filename = f"{name}-{version}.tar.gz"
        archive_rel = f"packages/{archive_filename}"
        archive_path = packages_dir / archive_filename

        build_archive(child, name, archive_path)
        digest = sha256_file(archive_path)
        size_bytes = archive_path.stat().st_size

        url = f"{clean_base}/{archive_rel}" if clean_base else archive_rel
        entries.append(
            {
                "name": name,
                "display_name": str(manifest.get("display_name") or name),
                "version": version,
                "description": str(manifest.get("description") or ""),
                "kind": str(manifest.get("kind") or "plugin"),
                "category": str(manifest.get("category") or ""),
                "platforms": detect_platforms(name, manifest),
                "min_host_version": str(manifest.get("min_host_version") or "0.4.0"),
                "archive": archive_rel,
                "url": url,
                "sha256": digest,
                "size_bytes": size_bytes,
            }
        )

    index = {
        "schema_version": 1,
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "base_url": clean_base,
        "count": len(entries),
        "plugins": entries,
    }
    index_path = out_dir / "index.json"
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return index


def main() -> None:
    parser = argparse.ArgumentParser(description="Build static Plobi plugin registry")
    parser.add_argument("--plugins-dir", default="plugins", help="Path to plugins directory")
    parser.add_argument(
        "--out-dir",
        default="dist/plugin-registry",
        help="Output directory for index.json and packages/",
    )
    parser.add_argument(
        "--base-url",
        default="",
        help="Public HTTPS base URL bound to your storage/CDN (defaults to relative archive paths)",
    )
    parser.add_argument(
        "--only",
        default="",
        help="Optional comma-separated plugin names to package",
    )
    args = parser.parse_args()

    only = {s.strip() for s in args.only.split(",") if s.strip()} or None
    index = build_registry(Path(args.plugins_dir), Path(args.out_dir), args.base_url, only=only)
    print(f"Built plugin registry: {index['count']} plugins -> {args.out_dir}/index.json")


if __name__ == "__main__":
    main()
