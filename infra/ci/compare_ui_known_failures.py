#!/usr/bin/env python3
"""Compare a vitest run against ``ci/known-ui-test-failures.yml``.

Red means exactly two things:

* a **new** failing file appeared (it is not in the baseline), or
* the suite **did not complete** (no usable JSON report, zero tests collected,
  or a non-zero vitest exit code that the report cannot explain).

Everything else is reported, not failed.

Why per-file sets and not failing-test **counts**: under ``--maxWorkers=4``
every test file builds its own jsdom, and on an unchanged tree the failing
count drifts between 19 and 20 (measured 2026-12-04). A count-based gate reads
that drift as noise, someone adds ``continue-on-error`` to silence it, and the
gate joins ``arch-gates`` in being green-and-dead for weeks. A file set is
stable: one new failing file is one new failing file, no matter what the rest
of the slice did.

Usage (from the repo root)::

    python3 ci/compare_ui_known_failures.py \
        --report ui-tests.json \
        --baseline ci/known-ui-test-failures.yml \
        --rc-file /tmp/vitest.rc
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys

# vitest run with `--environment jsdom` reports absolute paths. Keep only the
# part the repo tracks so a mac local run and a linux CI run produce the same
# baseline keys.
PREFIX_PROBE = "apps/desktop/"


def _normalise(name: str, repo_root: pathlib.Path) -> str:
    """Turn an absolute or cwd-relative test path into a repo-relative posix path."""
    raw = name.replace("\\", "/")
    path = pathlib.PurePosixPath(raw)
    try:
        return path.relative_to(pathlib.PurePosixPath(repo_root.as_posix())).as_posix()
    except ValueError:
        pass
    marker = raw.find(PREFIX_PROBE)
    if marker >= 0:
        return raw[marker:]
    # Baseline entries get written by hand, usually by copying the path out of
    # vitest's output — which is relative to apps/desktop (`src/foo.test.tsx`),
    # not to the repo. Without this the entry silently fails to match, and a
    # known failure gets reported as NEW while also being reported as fixed.
    rel = path.as_posix()
    if rel.startswith(("src/", "electron/")):
        return PREFIX_PROBE + rel
    return path.name


def _load_report(report: pathlib.Path, repo_root: pathlib.Path) -> tuple[dict[str, int], int, int]:
    """Return ({failed file: failing assertion count}, total files, total tests)."""
    data = json.loads(report.read_text(encoding="utf-8"))
    failed: dict[str, int] = {}
    files = data.get("testResults") or []
    total_tests = 0
    for entry in files:
        assertions = entry.get("assertionResults") or []
        total_tests += len(assertions)
        failing = sum(1 for a in assertions if a.get("status") == "failed")
        name = _normalise(str(entry.get("name", "")), repo_root)
        # status == "failed" also covers a file that never got to a test: a bad
        # import, a throwing beforeAll, a collection error. Those have no
        # failing assertion to count, so they must be caught by status too.
        if failing or entry.get("status") == "failed":
            failed[name] = max(failing, 1)
    return failed, len(files), total_tests


def _load_baseline(path: pathlib.Path) -> dict[str, str]:
    """Read the baseline into {file: note}.

    A missing or unreadable baseline is not "no known failures" — it is a
    broken gate, and treating it as empty would turn the first run red for no
    reason the reader can act on.
    """
    if not path.exists():
        raise SystemExit(f"::error::baseline not found: {path}")
    import yaml  # only needed in CI; the local dry run goes through the same path

    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    entries = raw.get("known_failures") or []
    known: dict[str, str] = {}
    for item in entries:
        if isinstance(item, str):
            known[_normalise(item, pathlib.Path.cwd())] = ""
        elif isinstance(item, dict):
            file_key = item.get("file") or item.get("path")
            if not file_key:
                raise SystemExit(f"::error::baseline entry without a file: {item!r}")
            known[_normalise(str(file_key), pathlib.Path.cwd())] = str(item.get("note", ""))
        else:
            raise SystemExit(f"::error::baseline entry is neither string nor mapping: {item!r}")
    return known


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=pathlib.Path, default=pathlib.Path("ui-tests.json"))
    parser.add_argument("--baseline", type=pathlib.Path, default=pathlib.Path("ci/known-ui-test-failures.yml"))
    parser.add_argument("--rc-file", type=pathlib.Path, default=None, help="file holding the vitest exit code")
    parser.add_argument("--repo-root", type=pathlib.Path, default=pathlib.Path.cwd())
    args = parser.parse_args()

    rc: int | None = None
    if args.rc_file and args.rc_file.exists():
        text = args.rc_file.read_text(encoding="utf-8").strip()
        rc = int(text) if text else None

    if not args.report.exists():
        print(f"::error::no vitest report at {args.report} — the suite never produced results")
        return 1

    try:
        failed, file_count, test_count = _load_report(args.report, args.repo_root)
    except (json.JSONDecodeError, OSError) as exc:
        print(f"::error::vitest report unreadable ({exc}) — the suite did not complete")
        return 1

    # A run that collected nothing is not a pass. vitest exits 0 when no test
    # matches, and a silently empty suite would otherwise leave this gate green
    # forever while nothing is actually tested.
    if test_count == 0:
        print(f"::error::vitest collected 0 tests across {file_count} files — nothing was verified")
        return 1

    known = _load_baseline(args.baseline)
    new_failures = {f: n for f, n in failed.items() if f not in known}
    fixed = sorted(f for f in known if f not in failed)

    print(f"vitest: {file_count} files, {test_count} tests, {len(failed)} failing file(s)")
    if known:
        print(f"baseline allows {len(known)} failing file(s)")
    if fixed:
        print("no longer failing (drop these from the baseline, keep it honest):")
        for name in fixed:
            print(f"  - {name}")
    if failed:
        print("failing files:")
        for name in sorted(failed):
            mark = "NEW" if name in new_failures else "known"
            print(f"  [{mark}] {name} ({failed[name]} test(s))")

    # vitest was killed or crashed before writing a report we could trust.
    if rc not in (None, 0, 1) and not failed:
        print(f"::error::vitest exited with {rc} and left no failing file — the run did not complete")
        return 1

    if new_failures:
        for name in sorted(new_failures):
            print(f"::error file={name}::{new_failures[name]} failing test(s) and not in ci/known-ui-test-failures.yml")
        print(
            "::error::new failing UI test file(s). Fix them, or — only if the failure "
            "predates your change — add the file to ci/known-ui-test-failures.yml with a note."
        )
        return 1

    if rc == 1 and not failed:
        print("::error::vitest exited 1 but the report shows no failing file — treat as incomplete, not as a pass")
        return 1

    print("no new failures")
    return 0


if __name__ == "__main__":
    sys.exit(main())
