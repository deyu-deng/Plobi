#!/usr/bin/env python3
"""Generate clean, readable bilingual (zh/en) release notes from git history.

Used automatically by release-desktop.yml when hand-written notes for a tag
are not checked into docs/plobi/releases/. Hand-written notes always take
precedence when present.

Usage:
    python3 scripts/plobi/generate_release_notes.py --version 0.4.0-beta.1
    python3 scripts/plobi/generate_release_notes.py --version 0.4.0-beta.1 --out-dir docs/plobi/releases
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
REPO_URL = "https://github.com/deyu-deng/Plobi"

COMMIT_RE = re.compile(r"^(?P<type>[a-z]+)(?:\((?P<scope>[^)]+)\))?(?P<bang>!)?:\s*(?P<desc>.+)$")

TYPE_GROUPS: tuple[tuple[str, str, str], ...] = (
    ("feat", "新增功能", "New Features"),
    ("fix", "问题修复", "Bug Fixes"),
    ("perf", "性能优化", "Performance"),
    ("refactor", "重构与整理", "Refactoring"),
)

SKIP_TYPES = {"chore", "ci", "test", "style", "build", "docs"}


def _git(*args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return ""
    return proc.stdout.strip()


def previous_tag(current_tag: str) -> str | None:
    tags = _git("tag", "--sort=-v:refname").splitlines()
    for tag in tags:
        tag = tag.strip()
        if not tag or tag == current_tag or tag.startswith("backup/"):
            continue
        if re.match(r"^v\d+\.\d+\.\d+", tag):
            return tag
    return None


def collect_commits(current_tag: str, max_count: int = 40) -> list[tuple[str, str]]:
    prev = previous_tag(current_tag)
    if prev:
        raw = _git("log", f"{prev}..HEAD", "--no-merges", "--format=%h%x09%s")
    else:
        raw = _git("log", f"-n{max_count}", "--no-merges", "--format=%h%x09%s")

    items: list[tuple[str, str]] = []
    for line in raw.splitlines():
        if "\t" not in line:
            continue
        sha, subject = line.split("\t", 1)
        items.append((sha.strip(), subject.strip()))
    return items


def group_commits(commits: list[tuple[str, str]]) -> dict[str, list[tuple[str, str, str]]]:
    grouped: dict[str, list[tuple[str, str, str]]] = {t: [] for t, _, _ in TYPE_GROUPS}
    fallback: list[tuple[str, str, str]] = []

    for sha, subject in commits:
        m = COMMIT_RE.match(subject)
        if m:
            ctype = m.group("type")
            scope = m.group("scope") or ""
            desc = m.group("desc").strip()
            if ctype in grouped:
                grouped[ctype].append((sha, scope, desc))
            elif ctype not in SKIP_TYPES:
                fallback.append((sha, scope, desc))
        else:
            fallback.append((sha, "", subject))

    if not any(grouped.values()) and fallback:
        grouped["feat"] = fallback
    return grouped


def _format_bullet(sha: str, scope: str, desc: str) -> str:
    prefix = f"**{scope}**: " if scope else ""
    return f"- {prefix}{desc} (`{sha}`)"


def render_notes(version: str, commits: list[tuple[str, str]], lang: str) -> str:
    tag = f"v{version}"
    en_asset = f"Plobi-{version}-release-notes.en.md"
    en_blob_url = f"{REPO_URL}/blob/{tag}/docs/plobi/releases/{en_asset}"
    zh_url = f"{REPO_URL}/releases/tag/{tag}"
    grouped = group_commits(commits)
    is_prerelease = "-" in version
    prev = previous_tag(tag)

    def _append_en_section(out: list[str]) -> None:
        out.append("## Changes")
        out.append("")
        any_group = False
        for key, _, en_title in TYPE_GROUPS:
            rows = grouped[key]
            if not rows:
                continue
            any_group = True
            out.append(f"### {en_title}")
            out.append("")
            for sha, scope, desc in rows:
                out.append(_format_bullet(sha, scope, desc))
            out.append("")
        if not any_group:
            out.append("- Maintenance and packaging verification release.")
            out.append("")
        if prev:
            out.append(f"Full Changelog: [{prev}...{tag}]({REPO_URL}/compare/{prev}...{tag})")

    lines: list[str] = []
    if lang == "zh":
        # Jump in-page to the English section instead of linking to releases/download/
        # which forces browsers to download the .md file instead of reading it.
        lines.append(f"[中文]({zh_url}) | [English](#english)")
        lines.append("")
        lines.append(f"# Plobi {tag}")
        lines.append("")
        if is_prerelease:
            lines.append("> 预发布测试版，仅供体验与验证，建议重要数据提前备份。")
            lines.append("")
        lines.append("## 变更内容")
        lines.append("")
        lines.append("> 以下条目来自提交记录；如需人工润色的中文版，请发布前编写 `docs/plobi/releases/v" + version + ".md`。")
        lines.append("")
        any_group = False
        for key, zh_title, _ in TYPE_GROUPS:
            rows = grouped[key]
            if not rows:
                continue
            any_group = True
            lines.append(f"### {zh_title}")
            lines.append("")
            for sha, scope, desc in rows:
                lines.append(_format_bullet(sha, scope, desc))
            lines.append("")
        if not any_group:
            lines.append("- 本次为常规维护与打包验证版本。")
            lines.append("")
        if prev:
            lines.append(f"完整对比：[{prev}...{tag}]({REPO_URL}/compare/{prev}...{tag})")
            lines.append("")
        lines.append("---")
        lines.append("")
        lines.append('<a id="english"></a>')
        lines.append("")
        lines.append(f"# Plobi {tag} (English)")
        lines.append("")
        if is_prerelease:
            lines.append("> Pre-release build for testing and feedback. Please back up important data before upgrading.")
            lines.append("")
        _append_en_section(lines)
        lines.append("")
        lines.append(f"Standalone English notes file: `{en_asset}` ([view in repository]({en_blob_url}))")
    else:
        lines.append(f"[中文]({zh_url}) | [English]({en_blob_url})")
        lines.append("")
        lines.append(f"# Plobi {tag}")
        lines.append("")
        if is_prerelease:
            lines.append("> Pre-release build for testing and feedback. Please back up important data before upgrading.")
            lines.append("")
        _append_en_section(lines)

    return "\n".join(lines).rstrip() + "\n"


def generate(version: str, out_dir: Path, overwrite: bool = False) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    zh_path = out_dir / f"v{version}.md"
    en_path = out_dir / f"Plobi-{version}-release-notes.en.md"

    commits = collect_commits(f"v{version}")
    if overwrite or not zh_path.is_file():
        zh_path.write_text(render_notes(version, commits, "zh"), encoding="utf-8")
    if overwrite or not en_path.is_file():
        en_path.write_text(render_notes(version, commits, "en"), encoding="utf-8")
    return zh_path, en_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Auto-generate bilingual release notes from git commits")
    parser.add_argument("--version", required=True, help="Release version without leading v (e.g. 0.4.0-beta.1)")
    parser.add_argument("--out-dir", default="docs/plobi/releases", help="Output directory")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing release note files")
    args = parser.parse_args(argv)

    version = args.version.lstrip("v")
    out_dir = ROOT / args.out_dir
    zh_path, en_path = generate(version, out_dir, overwrite=args.overwrite)
    def _display(path: Path) -> str:
        try:
            return str(path.relative_to(ROOT))
        except ValueError:
            return str(path)

    print(f"Generated/verified:\n  - {_display(zh_path)}\n  - {_display(en_path)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
