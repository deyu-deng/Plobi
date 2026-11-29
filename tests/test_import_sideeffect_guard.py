"""Guard: no NEW import-time side effects that can accumulate under re-import.

Root cause this locks out (2026-11-29, incident `edb4c269`): pytest fixtures
that clear ``sys.modules`` with ``patch.dict`` make a module get re-imported
once per test case. If the module starts a thread / thread pool / atexit hook
at import time, a full-suite run accumulates hundreds of them; the commit
charge hit ~51 GB and stalled the whole machine (Marvis went unresponsive as
a bystander). ``tui_gateway.server`` was the one that actually blew up; this
test is the SECOND line of defence so nobody reintroduces the pattern.

Two halves:

1. **Static whitelist** — scan production source with ``ast`` for module-level
   side effects (``atexit.register`` / ``@atexit.register`` / a module-level
   ``ThreadPoolExecutor(...)`` assigned to a name / ``X.start()``). The set is
   pinned to what exists today; adding one outside the whitelist is RED, and
   removing one is also RED (so the whitelist cannot silently rot — a fixed
   module must be checked off here). Entries are keyed by ``path × kind`` and
   counted, not by line number (line numbers drift).

2. **Self-check** — feed the scanner a synthetic source that DOES contain the
   forbidden pattern; if it does not flag it, the guard itself is broken
   (never let a green test be a false green).

3. **Dynamic idempotence** — re-import ``tui_gateway.server`` 8 times under
   ``patch.dict("sys.modules", ...)`` and assert the idle reaper stays at one
   and the pool object is identical. This complements (does not depend on)
   the fixture-local assertion in ``tests/tui_gateway/test_protocol.py``.

Scope note: ``apps/desktop/release/**`` holds packaged COPIES of the backend,
not source — excluded. Tests themselves are excluded (a test may legitimately
spin threads). Only production ``.py`` files are scanned.
"""

from __future__ import annotations

import ast
import concurrent.futures
import importlib
import pathlib
import threading
from collections import Counter
from unittest.mock import MagicMock, patch

import pytest

_CODE_ROOT = pathlib.Path(__file__).resolve().parents[1]

# Directories that are not production source (packaged copies, deps, tests,
# build output). Kept as plain names so the check is OS-agnostic.
_SKIP_DIRS = frozenset(
    {
        ".git",
        ".venv",
        "node_modules",
        "__pycache__",
        "tests",
        "build",
        "dist",
        "web_dist",
        "release",  # apps/desktop/release/** = packaged backend copies
        ".codegraph",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
    }
)

# What counts as an import-time side effect. Kinds are stable strings, keyed
# with the relative source path into a multiset (Counter).
_KIND_ATEXIT = "atexit.register"
_KIND_ATEXIT_DECORATOR = "@atexit.register"
_KIND_POOL = "ThreadPoolExecutor@module"
_KIND_THREAD_START = "Thread.start@module"

# The pinned whitelist — 9 entries, read 2026-11-29 from HEAD edb4c269.
# (path, kind) -> expected count. Every one is a pre-existing production
# singleton or a shutdown hook; none is in the re-import hot path that bit us.
# Keyed by path+kind and counted so a duplicated/removed one is caught.
_WHITELIST: Counter[tuple[str, str]] = Counter(
    {
        ("acp_adapter/server.py", _KIND_POOL): 1,
        ("cron/scheduler.py", _KIND_ATEXIT): 1,
        ("plobi/collectors/chatlog/process.py", _KIND_ATEXIT): 1,
        ("plugins/memory/openviking/__init__.py", _KIND_ATEXIT): 1,
        ("tools/browser_launcher.py", _KIND_ATEXIT_DECORATOR): 1,
        ("tools/browser_tool.py", _KIND_ATEXIT): 2,
        ("tools/terminal_tool.py", _KIND_ATEXIT): 1,
        ("tools/vision_tools.py", _KIND_POOL): 1,
    }
)


def _call_name(node: ast.Call) -> str:
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr
    if isinstance(func, ast.Name):
        return func.id
    return ""


def _is_atexit_register(node: ast.AST) -> bool:
    """`atexit.register(...)` or `@atexit.register` (bare or called)."""
    if isinstance(node, ast.Call):
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr == "register":
            owner = func.value
            return isinstance(owner, ast.Name) and owner.id == "atexit"
        return False
    if isinstance(node, ast.Attribute) and node.attr == "register":
        owner = node.value
        return isinstance(owner, ast.Name) and owner.id == "atexit"
    return False


def _scan_source(source: str) -> list[str]:
    """Return side-effect kinds found at module top level in ``source``."""
    tree = ast.parse(source)
    found: list[str] = []
    for node in tree.body:  # module level only — functions are lazy, not import-time
        # bare statement: atexit.register(...) / X.start()
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            call = node.value
            if _is_atexit_register(call):
                found.append(_KIND_ATEXIT)
            elif _call_name(call) == "start":
                found.append(_KIND_THREAD_START)
        # decorated def: @atexit.register / @atexit.register(...)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                if _is_atexit_register(dec):
                    found.append(_KIND_ATEXIT_DECORATOR)
        # module-level assignment from ThreadPoolExecutor(...) / Thread(...)
        if isinstance(node, ast.Assign):
            value = node.value
        elif isinstance(node, ast.AnnAssign):
            value = node.value
        else:
            continue
        if isinstance(value, ast.Call) and _call_name(value) == "ThreadPoolExecutor":
            found.append(_KIND_POOL)
    return found


def _scan_repo() -> Counter[tuple[str, str]]:
    """Scan every production .py file under Code/, excluding _SKIP_DIRS."""
    hits: Counter[tuple[str, str]] = Counter()
    for path in _CODE_ROOT.rglob("*.py"):
        rel = path.relative_to(_CODE_ROOT)
        if any(part in _SKIP_DIRS for part in rel.parts):
            continue
        try:
            source = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        try:
            kinds = _scan_source(source)
        except SyntaxError:
            continue
        for kind in kinds:
            hits[(rel.as_posix(), kind)] += 1
    return hits


def test_guard_detects_its_target():
    """Self-check: a module with top-level side effects must be flagged.

    Without this, a bug in the scanner (or an over-broad skip rule) would make
    the whitelist test green on an empty hit set — a false green.
    """
    synthetic = (
        "import atexit\n"
        "import concurrent.futures\n"
        "import threading\n"
        "_pool = concurrent.futures.ThreadPoolExecutor(max_workers=2)\n"
        "atexit.register(_pool.shutdown)\n"
        "@atexit.register\n"
        "def _cleanup():\n"
        "    pass\n"
        "threading.Thread(target=_cleanup).start()\n"
        "\n"
        "def _lazy():\n"
        "    atexit.register(_cleanup)  # inside a function: NOT import-time\n"
    )
    found = Counter(_scan_source(synthetic))
    assert found[_KIND_POOL] == 1
    assert found[_KIND_ATEXIT] == 1
    assert found[_KIND_ATEXIT_DECORATOR] == 1
    assert found[_KIND_THREAD_START] == 1
    # The in-function atexit.register must NOT count as a module-level side effect.
    assert sum(found.values()) == 4


def test_no_new_module_level_side_effects():
    """Production source may not GAIN a module-level side effect without an
    explicit whitelist entry; neither may it LOSE one (forces a conscious
    check-off when a pinned module gets fixed/removed)."""
    hits = _scan_repo()
    assert hits == _WHITELIST, (
        "模块顶层副作用与白名单不符——新增的会被视为回归，减少的请同步白名单："
        f"新增={sorted((hits - _WHITELIST).items())} "
        f"消失={sorted((_WHITELIST - hits).items())}"
    )


def test_reimport_tui_gateway_stays_single_instance(plobi_constants_stub, monkeypatch):
    """8 re-imports under patch.dict must not multiply reapers or pools.

    This is the exact mechanism that produced 51 GB commit charge on 11-29.
    It deliberately does NOT use the ``server`` fixture from test_protocol.py
    so the two assertions are independent.
    """
    # Patch the gateway's heavy deps so importing it is cheap and side-effect
    # free apart from the module's own bootstrap.
    stub_deps = {
        "plobi_constants": plobi_constants_stub("plobi_import_guard"),
        "plobi_cli.env_loader": MagicMock(),
        "plobi_cli.banner": MagicMock(),
        "plobi_state": MagicMock(),
    }

    def reaper_count() -> int:
        return sum(1 for t in threading.enumerate() if t.name == "tui-idle-reaper")

    # The FIRST import is expected to create the one singleton reaper (0 -> 1).
    # Establish the baseline AFTER it; what we guard against is *further*
    # accumulation on subsequent re-imports.
    with patch.dict("sys.modules", stub_deps):
        mod0 = importlib.import_module("tui_gateway.server")
    before_reapers = reaper_count()
    assert before_reapers == 1, "首次 import 应起且只起一个 reaper"

    pools: list[concurrent.futures.ThreadPoolExecutor] = [mod0._pool]
    for _ in range(8):
        with patch.dict("sys.modules", stub_deps):
            mod = importlib.import_module("tui_gateway.server")
            pools.append(mod._pool)
    after_reapers = reaper_count()

    assert all(p is pools[0] for p in pools), "重复 import 不该新建线程池"
    assert after_reapers == before_reapers, (
        f"重复 import 多起了常驻 reaper：{before_reapers} -> {after_reapers}"
    )
    # Be a good citizen: clear session state so this test does not leak into
    # any other test that happens to import the same module object.
    mod._sessions.clear()
    mod._pending.clear()
    mod._answers.clear()
