"""Start, watch and stop the engine the egress table may point at.

``network.egress.engine.enabled`` used to be a key nothing read: an engine could
only be running because somebody started it by hand, which is not a product
capability.  This module is the one reader of that switch.  It deliberately does
three things and nothing else — find out who owns the listen port, bring the
engine up if nobody does, and answer *"is it actually carrying traffic?"* by
shooting a request with a known answer through it.

Two measured facts on this box (mihomo v1.19.32, 2026-10-12) shape the design:

* **A listening port is not a working exit.**  ``netstat`` says a port is open
  while the engine behind it returns nothing useful.  So :func:`probe_engine`
  asks ``http://www.gstatic.com/generate_204`` through the engine and expects
  the ``204`` it only gives when it really reached the far end.
* **A node pool is a workdir, not a config key.**  ``include:`` is ignored by the
  engine (see :mod:`agent.egress.mihomo_config`), so when the table references a
  pool file we start ``mihomo -d <the directory holding that file>`` and never
  rewrite the pool.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import socket
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

import yaml

from agent.egress.mihomo_config import CONFIG_BASENAME, compile_config, verify_with_binary
from agent.egress import engine_files
from agent.egress import helper_client
from agent.egress.rules import EgressConfigError, Table, load_table
from agent.egress.winspawn import NO_WINDOW, hidden

#: The known answer.  ``generate_204`` returns 204 with an empty body only if the
#: request actually left the machine; a captive portal or a dead proxy gives
#: anything else.
PROBE_URL = "http://www.gstatic.com/generate_204"
PROBE_EXPECTED = 204

#: 表里没有 ``engine.mixed_port`` 时的说明。这条会原样出现在 ``plobi network status``、
#: 托盘提示和设置页里，是用户最需要读懂的一句话之一（11-11 的安装包正是这个状态：
#: 节点、规则、接管都在，engine 段只剩 tun.enabled），所以写中文并点名配置项，
#: 而不是让人对着 ``no listen port declared`` 猜字段该怎么填。
NO_PORT_NOTE = "表里没写监听端口（network.egress.engine.mixed_port），引擎没有前门可探"

STATE_BASENAME = "plobi-engine.json"
RUNTIME_BASENAME = "runtime"

_log = logging.getLogger(__name__)

OFF = "off"
OURS = "running-ours"
FOREIGN = "running-foreign"
STOPPED = "stopped"
FAILED = "failed"

_POOL_OWNED = ("mixed-port", "port", "socks-port")


@dataclass(frozen=True)
class EngineReport:
    """What the engine looks like from the product's side.

    :meth:`lines` exists so the visible surface prints *this* object rather than
    re-deriving it — 裁定 94 forbids a second, narrower reader of the same truth.
    """

    state: str
    detail: str
    mixed_port: int = 0
    workdir: str = ""
    config_source: str = ""
    pid: Optional[int] = None
    probe: str = ""
    notes: tuple[str, ...] = ()

    def lines(self) -> list[str]:
        out = [f"engine: {self.state} — {self.detail}"]
        if self.mixed_port:
            out.append(f"listen: 127.0.0.1:{self.mixed_port} ({self.config_source or 'no config'})")
        if self.pid:
            out.append(f"pid: {self.pid}")
        if self.probe:
            out.append(f"probe: {self.probe}")
        out.extend(f"note: {n}" for n in self.notes)
        return out


@dataclass(frozen=True)
class _Snapshot:
    enabled: bool
    binary: str
    port: int
    workdir: Optional[Path]
    config_path: Optional[Path]
    source: str
    record: Optional[dict]
    notes: tuple[str, ...] = ()


def egress_dir(home: str | Path | None = None) -> Path:
    return Path(home or _default_home()) / "egress"


def _default_home() -> str:
    from plobi_constants import get_plobi_home

    return get_plobi_home()


def _state_path(home: str | Path | None = None) -> Path:
    return egress_dir(home) / STATE_BASENAME


def _read_record(home: str | Path | None = None) -> Optional[dict]:
    path = _state_path(home)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        # A record we cannot parse is not "no engine of ours"; say so rather than
        # starting a second one on top of the first.
        return {"unreadable": f"{path}: {type(exc).__name__}: {exc}"}
    return raw if isinstance(raw, dict) else {"unreadable": f"{path}: not a mapping"}


def _write_record(rec: dict, home: str | Path | None = None) -> None:
    path = _state_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(rec, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def _clear_record(home: str | Path | None = None) -> None:
    try:
        _state_path(home).unlink()
    except FileNotFoundError:
        pass


_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}

#: The known answer and the patience it needs.  ``ensure``/``status`` may wait
#: ``PROBE_TIMEOUT``; a **spawn path** may not — a command should not stall 8s
#: behind a proxy that is never going to answer, so it waits ``SPAWN_PROBE_TIMEOUT``.
PROBE_TIMEOUT = 8.0
SPAWN_PROBE_TIMEOUT = 1.5
#: How long a verdict may be reused across spawns before we shoot again.
REACH_TTL = 5.0

UP = "up"
DOWN = "down"
UNKNOWN = "unknown"

#: (verdict, reason) per local exit, with the moment it was taken.
_reach_cache: dict[tuple[str, int], tuple[str, str, float]] = {}


def _probe_once(
    port: int, *, url: str = PROBE_URL, timeout: float = PROBE_TIMEOUT
) -> tuple[str, str]:
    """Ask the exit its known question and return **three** states, not two.

    ``up`` is only the known answer (204).  Anything we got back that is not it —
    a refusal, a reset, a 200 from something that is not the far end — is ``down``,
    because the exit is demonstrably not carrying traffic the way the table assumes.
    A **timeout is ``unknown``, and ``unknown`` keeps the table in force**:
    downgrading a slow-but-alive engine would send children direct precisely when
    direct is the route the user said not to use, which is worse than the bug we
    set out to fix.  (用户 10-12 拍的就是这个三态，不是两值。)
    """
    proxy = f"http://127.0.0.1:{port}"
    if port <= 0:
        return UNKNOWN, NO_PORT_NOTE

    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy, "https": proxy})
    )
    try:
        with opener.open(url, timeout=timeout) as resp:
            status = resp.status
    except Exception as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, (TimeoutError, OSError)) and not isinstance(reason, ConnectionError):
            # socket.timeout is an alias of TimeoutError; a bare 10060 also lands here.
            return UNKNOWN, f"timed out after {timeout}s via {proxy}"
        return DOWN, f"via {proxy}: {type(exc).__name__} {str(exc)[:80]}"
    if status == PROBE_EXPECTED:
        return UP, f"{status} via {proxy}"
    return DOWN, f"{status} via {proxy} (expected {PROBE_EXPECTED})"


def probe_engine(port: int, *, url: str = PROBE_URL, timeout: float = PROBE_TIMEOUT) -> tuple[bool, str]:
    """Ask the engine a question with a known answer — the two-state view.

    Returns ``(ok, detail)`` and never raises: a supervision path that dies
    because a probe timed out would take the product down with it.
    """
    if port <= 0:
        return False, NO_PORT_NOTE
    verdict, detail = _probe_once(port, url=url, timeout=timeout)
    return verdict == UP, detail


def exit_verdict(proxy_url: str, *, ttl: float = REACH_TTL) -> tuple[str, str]:
    """``('up'|'down'|'unknown', why)`` for an exit we are about to hand a child.

    Only an exit on **this machine** is judged: that is the case that silently
    poisons every spawn when the engine is gone, and it is the one we can test in
    0.4s without touching somebody else's proxy.  A remote exit passes through
    unprobed — ``listening`` could not tell unreachability from a firewall anyway.

    Measured on this box, 2026-10-12 09:3x: the table pointed every child at
    ``http://127.0.0.1:7895`` while no mihomo process existed (count 0), and
    direct fetches to ``github.com`` / ``www.google.com`` returned **200** — the
    table was making Plobi worse than no table.  That is what this notices.
    """
    parsed = urlparse(proxy_url)
    host = (parsed.hostname or "").lower()
    if host not in _LOOPBACK_HOSTS:
        return UP, f"{proxy_url} is not a local exit — not probed"
    port = parsed.port or 0
    key = (host, port)
    now = time.monotonic()
    cached = _reach_cache.get(key)
    if cached is not None and now - cached[2] < ttl:
        return cached[0], f"cached {ttl:.0f}s: {cached[1]}"
    if not listening(port):
        verdict, why = DOWN, f"nothing is listening on {host}:{port}"
    else:
        verdict, why = _probe_once(port, timeout=SPAWN_PROBE_TIMEOUT)
    _reach_cache[key] = (verdict, why, now)
    return verdict, why


def exit_reachable(proxy_url: str, *, ttl: float = REACH_TTL) -> tuple[bool, str]:
    """Two-state view of :func:`exit_verdict` — ``False`` only on a refusal."""
    verdict, why = exit_verdict(proxy_url, ttl=ttl)
    return verdict != DOWN, why


def reset_reach_cache() -> None:
    _reach_cache.clear()


#: Downgrades decided by :func:`usable_exit`, newest last, capped so a dead exit
#: cannot grow memory.  The visible surface reads :func:`recent_downgrades` — a
#: downgrade that only appears in a log file is not one the user can see (裁定 94).
_DOWNGRADES: list[dict[str, str]] = []
_MAX_DOWNGRADES = 20
#: Exits already recorded as down, so a second failure after a recovery is said
#: out loud again instead of being swallowed by "same text as last time".
_currently_down: set[str] = set()


def recent_downgrades() -> list[dict[str, str]]:
    return list(_DOWNGRADES)


def reset_downgrades() -> None:
    _DOWNGRADES.clear()
    _currently_down.clear()


def usable_exit(proxy_url: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    """The exit to hand a caller, after liveness.  ``(None, reason)`` = go direct.

    One reader for both consumers — spawned children
    (:mod:`agent.egress.env_projection`) and our own in-process HTTP clients
    (``agent.process_bootstrap``) — because the same dead port has to produce the
    same answer in both, and 裁定 94 forbids a second, narrower reading of it.

    Only ``DOWN`` steps aside.  ``UNKNOWN`` (a slow probe) keeps the table in
    force — downgrading a live-but-slow engine would send children out the route
    the table explicitly refuses.
    """
    if not proxy_url:
        return None, None
    verdict, why = exit_verdict(proxy_url)
    if verdict != DOWN:
        _currently_down.discard(proxy_url)
        return proxy_url, None
    if proxy_url not in _currently_down:
        _currently_down.add(proxy_url)
        _DOWNGRADES.append({"exit": proxy_url, "reason": why})
        del _DOWNGRADES[:-_MAX_DOWNGRADES]
        _log.warning(
            "network.egress: exit %s is not carrying (%s) — traffic is left unrouted rather than "
            "handed to a dead port",
            proxy_url,
            why,
        )
    return None, why


def _psutil():
    """Import seam: ownership checks are tested against a fake, not a real pid."""
    import psutil

    return psutil


def _pid_is_ours(rec: dict) -> tuple[bool, str]:
    """Is the process we recorded still that same process?

    A bare ``pid_exists`` is not enough: Windows recycles pids, so the check is
    name *and* creation time against what we recorded.
    """
    try:
        psutil = _psutil()
    except ImportError:
        return False, "psutil is unavailable, so ownership of the recorded pid cannot be checked"
    pid = rec.get("pid")
    if not isinstance(pid, int):
        return False, "record has no usable pid"
    try:
        proc = psutil.Process(pid)
        name = proc.name().lower()
        created = proc.create_time()
    except Exception as exc:  # psutil.Error and plain OS errors both mean "gone"
        return False, f"pid {pid} is not ours any more ({type(exc).__name__})"
    stem = os.path.basename(str(rec.get("binary", ""))).lower()
    if stem and name != stem:
        return False, f"pid {pid} is now '{name}', not '{stem}'"
    if abs(created - float(rec.get("created", 0.0))) > 1.0:
        return False, f"pid {pid} was created at a different time than we recorded"
    return True, f"pid {pid} ({name}) is the process we started"


def listening(port: int, *, host: str = "127.0.0.1", timeout: float = 0.4) -> bool:
    if port <= 0:
        return False
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _pool_config_path(table: Table) -> Optional[Path]:
    """Where the engine's own ``config.yaml`` is, when the table references a pool.

    ``mihomo -d <dir>`` validates ``<dir>/config.yaml`` and nothing else, so a
    reference to some other filename is a refusal, not a guess.
    """
    if not table.engine_include:
        return None
    first = Path(table.engine_include[0])
    if first.name != CONFIG_BASENAME:
        candidate = first.parent / CONFIG_BASENAME
        if not candidate.exists() and first.exists():
            return None
        return candidate
    return first if first.exists() else None


def snapshot(table: Table, *, home: str | Path | None = None) -> _Snapshot:
    """Everything a caller needs to know, without starting or stopping anything."""
    notes: list[str] = []
    port = table.engine_mixed_port
    if not table.engine_enabled:
        # The record is kept **even with the switch off**: `enabled` is a table field, and
        # a process that is already running never reads the table.  Without the record,
        # `stop_ours` cannot tell "there is nothing to stop" from "there is, but you threw
        # away the only handle on it" — which is exactly how a switched-off engine stayed
        # alive on this box (11-08: settings said off, mihomo kept the port and kept
        # carrying traffic, system proxy still pointed at it).  Nothing else reads it:
        # `status` still short-circuits to OFF above this line.
        return _Snapshot(False, table.engine_binary, port, None, None, "", _read_record(home),
                         ("network.egress.engine.enabled is false",))
    binary = table.engine_binary
    if not binary:
        # 随包落位的那一份（`$PLOBI_HOME/egress/bin/mihomo.exe`）先用它——仓里没有这 59MB，
        # 也不该有（裁定 134：Code 是公开产品仓），所以「装上」与「指路」是同一条链的两半。
        binary = engine_files.default_binary(home=home)
        if binary:
            notes.append(f"network.egress.engine.binary is empty — using the shipped engine at {binary}")
        else:
            notes.append("network.egress.engine.binary is empty — nothing to start "
                         f"(place mihomo at {engine_files.artifact_path(engine_files.BINARY, home=home)})")
    elif not os.path.isfile(binary if os.path.isabs(binary) else _which(binary) or binary):
        notes.append(f"engine binary '{binary}' is not on disk — installing it is its own slice")

    pool = _pool_config_path(table)
    if table.engine_include and pool is None:
        return _Snapshot(True, binary, port, None, None, "pool", None,
                         (f"the pool reference '{table.engine_include[0]}' does not resolve to an "
                          f"existing <dir>/{CONFIG_BASENAME}; mihomo validates exactly that name",
                          *notes))
    if pool is not None:
        workdir = pool.parent
        source = "pool"
        try:
            doc = yaml.safe_load(pool.read_text(encoding="utf-8")) or {}
        except (OSError, ValueError) as exc:
            return _Snapshot(True, binary, port, workdir, pool, source, None,
                             (f"cannot read the pool config '{pool}': {type(exc).__name__}", *notes))
        pool_ports = {doc.get(k) for k in _POOL_OWNED if doc.get(k)}
        if port not in pool_ports:
            notes.append(
                f"the table says the engine listens on {port}, the pool config says "
                f"{sorted(p for p in pool_ports if isinstance(p, int))} — spawned children get the "
                f"table's number and would hand traffic to a port nobody is on"
            )
    else:
        workdir = egress_dir(home) / RUNTIME_BASENAME
        source = "compiled"
        pool = workdir / CONFIG_BASENAME

    #: The cold-start deadlock, named before it happens: no geo data in the workdir
    #: makes mihomo print "start download" and never bind — and that download needs the
    #: very egress this engine is supposed to provide (measured on this box 10-12).
    if workdir is not None:
        notes.extend(engine_files.geo_warnings(workdir))
        # One line for the shipped-files picture, stat only: the panel renders
        # `engine.notes`, so this is the same sentence at three surfaces (裁定 94).
        # Counted on what the user actually asks: is there an engine to run, and does it
                # have its two data files where it looks. A binary named by the table
                # somewhere else still counts as 在位 — otherwise this line lies on
                # machines that keep it in a portable toolchain directory.
        resolved = bool(binary) and os.path.isfile(binary if os.path.isabs(binary) else _which(binary) or binary)
        geo_here = [a.key for a in (engine_files.GEOSITE, engine_files.GEOIP)
                    if engine_files.artifact_path(a, workdir=workdir).is_file()]
        notes.append(
            f"engine files: {int(resolved) + len(geo_here)}/3 在位（binary "
            f"{'在' if resolved else '缺'}、geo {len(geo_here)}/2；随包落点 "
            f"{engine_files.egress_root(home)}，不放进仓——裁定 134）"
        )

    rec = _read_record(home)
    if rec and rec.get("unreadable"):
        notes.append(f"engine record is unreadable: {rec['unreadable']}")
        rec = None
    return _Snapshot(True, binary, port, workdir, pool, source, rec, tuple(notes))


def _which(binary: str) -> Optional[str]:
    import shutil

    return shutil.which(binary)


def _render(snap: _Snapshot, table: Table) -> tuple[bytes, tuple[str, ...]]:
    """The bytes the engine will read, plus what we had to do to get them."""
    notes: list[str] = []
    if snap.source == "pool":
        assert snap.config_path is not None
        return snap.config_path.read_bytes(), ()
    assert snap.workdir is not None
    text = compile_config(table)
    notes.append(f"compiled from the egress table into {snap.config_path}")
    return text.encode("utf-8"), tuple(notes)


def _config_refused(
    current: EngineReport, snap: _Snapshot, exc: Exception
) -> EngineReport:
    """编不出引擎能读的配置时，把它变成一个**看得见的失败**。

    12-08 实测：表里某个节点的 `password_env` 没被这个进程加载（`.env` 没读），
    `compile_config` 抛 `EgressConfigError`，异常直接穿过 `ensure()` 冒到调用方——
    启动路径只记一句「egress engine supervision did not start」，引擎没起来这件事
    界面上一个字都没有。配置问题也要按「引擎起不来」这条口径报出去。
    """
    said = str(exc).strip().splitlines()
    _log.warning("egress engine config refused: %s", said[0] if said else exc)
    return replace(
        current,
        state=FAILED,
        pid=None,
        detail=f"表里这一版编不出引擎能读的配置，所以引擎没起来：{said[0] if said else exc}",
        notes=(*snap.notes, *(said[1:3] if len(said) > 1 else ())),
    )


def status(table: Table, *, home: str | Path | None = None) -> EngineReport:
    snap = snapshot(table, home=home)
    if not snap.enabled:
        return EngineReport(OFF, "配置里把引擎这一路关了", snap.port,
                            notes=snap.notes)
    listening_now = listening(snap.port)
    ours = bool(snap.record) and not snap.record.get("unreadable") and _pid_is_ours(snap.record)[0]
    if listening_now and ours:
        ok, detail = probe_engine(snap.port)
        return EngineReport(OURS, "started by Plobi and still running", snap.port,
                            str(snap.workdir or ""), snap.source, snap.record.get("pid"),
                            detail if ok else f"FAIL {detail}", snap.notes)
    if listening_now:
        ok, detail = probe_engine(snap.port)
        who = _pid_is_ours(snap.record)[1] if snap.record else "no Plobi engine record"
        return EngineReport(FOREIGN, f"Plobi did not start this engine and will not stop it ({who})",
                            snap.port, str(snap.workdir or ""), snap.source, None,
                            detail if ok else f"FAIL {detail}", snap.notes)
    if ours:
        return EngineReport(FAILED, "the process we recorded is alive but its port is not accepting",
                            snap.port, str(snap.workdir or ""), snap.source,
                            snap.record.get("pid"), "", snap.notes)
    return EngineReport(STOPPED, "nothing is listening on the declared port", snap.port,
                        str(snap.workdir or ""), snap.source, None, "", snap.notes)


def _spawn(snap: _Snapshot, log_path: Path) -> tuple[Any, int, float]:
    """Start the engine. **The handle comes back on purpose** (12-08).

    `Popen` 的返回值以前被丢掉，于是「进程起来两秒就退出」这条路只剩一句
    「started but is not carrying traffic」：退出码没人收、日志里也没有一行告诉我们
    它为什么走。把句柄交出去，`ensure` 才能在启动窗口里 `poll()` 到那个码并把它写进
    `plobi-engine.log` —— 下一次再出这种事故，日志里至少有一句它自己的遗言。
    """
    cmd = [snap.binary, "-d", str(snap.workdir)]
    flags = 0
    kwargs: dict[str, Any] = {}
    if os.name == "nt":
        # `CREATE_NO_WINDOW` is belt-and-braces next to `DETACHED_PROCESS` (measured
        # 11-17): mihomo is a **console-subsystem** binary (PE Subsystem=3), and the
        # backend that spawns it is itself console-less under Electron's
        # `windowsHide`, so any path where the detach flag fails to keep the console
        # away shows the user a black window.  Both flags mean "no visible console",
        # so setting them together cannot regress the current behaviour — it only
        # removes the dependency on which one Windows honours first.
        #
        # Do not read that as "CREATE_NO_WINDOW is doing the work here": MSDN says it
        # is **ignored** when combined with DETACHED_PROCESS.  On this path the detach
        # is what keeps the window away (and the pid really has no conhost child,
        # measured 11-17).  The flag stays as a guard for whoever later drops the
        # detach — that is the change that would put a black window back on screen.
        flags = hidden(
            subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "DETACHED_PROCESS", 0)
        )
    else:
        kwargs["start_new_session"] = True
    log = open(log_path, "ab")  # noqa: SIM115 - the child keeps the handle, we close ours below
    try:
        proc = subprocess.Popen(  # noqa: S603 - the binary path comes from the user's own config
            cmd,
            stdout=log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            cwd=str(snap.workdir),
            creationflags=flags,
            **kwargs,
        )
    finally:
        log.close()
    return proc, proc.pid, proc.create_time() if hasattr(proc, "create_time") else time.time()


def _tun_precheck(
    table: Table, snap: _Snapshot, *, home: str | Path | None = None
) -> tuple[Optional[EngineReport], tuple[str, ...]]:
    """Place the driver, then ask the guard — **before** anything of ours is stopped.

    The driver goes in first: without `wintun.dll` next to the binary the guard would
    refuse a machine that only lacked a file we ship ourselves (measured 11-01).
    One implementation for both callers: `ensure` (cold start) and `reload_engine`
    (a switch), because a refusal must read the same in both places.
    """
    placed, why = engine_files.install_wintun(snap.binary, home=home, workdir=snap.workdir)
    notes = (f"wintun: {'在位' if placed else '没放好'} — {why}",)
    refused, said = _tun_gate(table, snap)
    if refused is not None:
        return refused, (*notes, *said)
    return None, (*notes, *said)


def _tun_gate(table: Table, snap: _Snapshot) -> tuple[Optional[EngineReport], tuple[str, ...]]:
    """Refuse a TUN start this machine cannot host — and hand back the machine readings.

    The evidence (who owns `0.0.0.0/0`, which tunnel adapters are on the box) is
    returned on **both** paths: passing without saying what it saw would leave
    "nobody else is here" as one reader's eyeball instead of a re-runnable line.
    """
    from agent.egress import tun

    if snap.source == "pool":
        # We do not rewrite somebody else's engine file, so we cannot deliver TUN from it.
        return EngineReport(
            FAILED,
            "TUN 要写进引擎那份 config.yaml，而现在跑的是别人维护的目录（config_source=pool）——"
            "本线不改写那份文件。要么把成员搬进 network.egress.nodes/.groups 让我们自己编译，"
            "要么在那份文件里自己加 tun 段",
            snap.port, str(snap.workdir or ""), snap.source,
            notes=(*snap.notes, "tun: refused — the pool file is not ours to rewrite"),
        ), ()
    verdict = tun.preflight(table, workdir=str(snap.workdir) if snap.workdir else None)
    said = tuple(tun.status_lines(verdict))
    if verdict["ok"]:
        return None, said
    return EngineReport(
        FAILED,
        "TUN 被守卫拒了：" + "；".join(verdict["reasons"]),
        snap.port, str(snap.workdir or ""), snap.source,
        notes=(*snap.notes, *said),
    ), said


#: 一次要建网卡的启动等多久才认「它起不来」。6 秒是普通启动的窗口，实测不够 wintun 交出适配器。
TUN_START_WAIT_SECONDS = 25.0


def _tun_module():
    """Late import: `agent.egress.tun` imports the rules, and the engine owns the spawn."""
    from agent.egress import tun as _tun

    return _tun


def _wants_a_supervisor(table: Table) -> bool:
    """这台机器需不需要有人盯着引擎的进程。

    三种「需要」：接过系统代理、开了 TUN、或者表本身就声明了要跑的 mixed_port。第三种
    以前漏掉，是 12-08 那次「引擎死了三天、界面只说不承运」的根因：那一档两个开关都是
    false，`_arm_supervisor` 直接 return，于是没有监督者、也没有任何路径再调 `ensure`。

    一律 `getattr`：这条路上有人递进来的是只有两三个属性的窄假表（tests 里的 `_WideTable`
    就是这么用的），少一个字段不该把整条启动路径打成异常。
    """
    if getattr(table, "system_proxy_enabled", False):
        return True
    if getattr(table, "engine_tun", {}).get("enabled"):
        return True
    return bool(getattr(table, "engine_enabled", False) and getattr(table, "engine_mixed_port", 0))


def _arm_supervisor(table: Table, *, home: str | Path | None = None) -> None:
    """引擎活着的那两条路都顺手问一句「监督者还在吗」。

    11-02 这台：看门狗 10:06 被外力杀掉，日志停在一句 `healthy`，之后三小时没人挂回去——
    `enable()` 只在接管发生的那一刻起它，而接管一旦已经生效，之后任何一次 `engine.ensure()`
    都不再碰它。引擎有监督者、监督者自己没有，这一格就是补那一层。
    只在这台机器真的把流量交给引擎时才问（整机接管 / TUN / 表里声明的 mixed_port）：
    没东西要监督就别起一个每 20 秒读一次表的进程。

    12-08 补上的那一格：只用引擎当**出口**（规则指向节点，系统代理和 TUN 都没开）的配置，
    上面那两个开关都是 false —— 于是进程一死就没有任何路径把它拉回来，界面只剩一句
    「nothing is listening on the declared port」。判据从「整机承载」改成「引擎被要求工作」。
    """
    if not _wants_a_supervisor(table):
        return
    from agent.egress import watchdog as _watchdog

    try:
        alive, why = _watchdog.ensure_running(home=home)
    except Exception as exc:  # noqa: BLE001 - 监督者起不来不许把引擎这条路带崩
        _log.warning("engine is up but arming the supervisor raised %s: %s", type(exc).__name__, exc)
        return
    if not alive:
        _log.warning("engine is up but the supervisor did not arm: %s", why)


def _report_from(payload: dict[str, Any]) -> EngineReport:
    """侧车回的 dict → 本进程的 ``EngineReport``。

    ``EngineReport`` 是 frozen dataclass，两侧都认它、屏幕只读它的 ``lines()``；所以在
    边界上立刻还原成对象，别让「有时是对象、有时是 dict」漏到调用方去——那种东西一旦
    漏出去，第一个 ``.state`` 就会在某个分支上炸。
    """
    data = payload or {}
    return EngineReport(
        str(data.get("state") or FAILED),
        str(data.get("detail") or ""),
        int(data.get("mixed_port") or 0),
        str(data.get("workdir") or ""),
        str(data.get("config_source") or ""),
        data.get("pid"),
        str(data.get("probe") or ""),
        tuple(data.get("notes") or ()),
    )


def _relay(cmd: str, *, home: str | Path | None = None, **args: Any) -> Optional[EngineReport]:
    """能交给提权侧车就交给它；交不了（或半路没了）返回 ``None``，本进程照旧干。

    三条判断，每条都有代价：

    * **先问在不在**（``should_delegate``）。不在就不必让每条命令各撞一次超时——普通权限
      起 mixed 端口引擎本来就是这条路的常态，侧车是加分项而不是前提。
    * **侧车自己报的失败不重来**：它可能已经停掉了旧引擎、写了记录，本进程再干一遍就是两个
      进程抢一个端口。所以只有 ``sidecar-*``（压根没接上握手）才回落本地。
    * 成功时在日志里留一句「谁干的」：一次 TUN 究竟是提权侧车建的还是本进程建的，事后只能
      从这一行看出来。
    """
    if not helper_client.should_delegate(home=home):
        # 侧车不在就叫它一次（登录时起过，空闲久了会自己退）。叫不醒就本进程干：没有提权
        # 也照样能起 mixed 端口引擎，只是 TUN 那一条路走不通——那是降级，不是失败。
        if not helper_client.start(home=home):
            return None
    reply = helper_client.call(cmd, home=home, **args)
    if not reply.get("ok"):
        error = str(reply.get("error") or "")
        if error.startswith("sidecar-"):
            _log.warning("sidecar could not take %s (%s) — doing it here", cmd, error)
            return None
        return EngineReport(FAILED, f"侧车执行 {cmd} 失败：{reply.get('error') or '没有原因'}")
    _log.info("command %s executed by the elevated sidecar", cmd)
    return _report_from(reply.get("result") or {})


def ensure(table: Table, *, home: str | Path | None = None, wait_s: float = 6.0) -> EngineReport:
    """Bring the engine up if it is ours to bring up.

    Never stops a process Plobi did not start, and never restarts a healthy one:
    a supervision path that retries on its own turns one outage into a loop.
    """
    relayed = _relay("engine.ensure", home=home, wait_s=wait_s)
    if relayed is not None:
        return relayed
    snap = snapshot(table, home=home)
    current = status(table, home=home)
    if not snap.enabled:
        # 「关掉」不光是不再启动：手上还活着的那个引擎也要停。`status` above reports OFF the
        # moment the table says so, which means a running process would otherwise become
        # invisible to every supervision path while still holding the port (11-08).
        stopped = stop_ours(table, home=home)
        if stopped.state != STOPPED:
            return replace(current, notes=(*snap.notes,
                                           f"表里已关掉，但停不掉我们自己起的引擎：{stopped.detail}"))
        return current
    if current.state == OURS:
        recorded = snap.record or {}
        try:
            want = _sha(_render(snap, table)[0]) if snap.config_path else ""
        except EgressConfigError as exc:
            # 配的表已经编不出来了：这个「活着」的引擎跑的是旧配置，属于该被叫醒的状态，
            # 但不是靠崩溃叫醒调用方——照实报失败。
            return _config_refused(current, snap, exc)
        if want and recorded.get("config_sha") and recorded["config_sha"] != want:
            stopped = stop_ours(table, home=home)
            if stopped.state != STOPPED:
                return replace(current, notes=(*snap.notes, f"reload refused: {stopped.detail}"))
        else:
            _arm_supervisor(table, home=home)
            return current
    if current.state == FOREIGN:
        return current
    if current.state == FAILED:
        return current

    if not snap.binary or not os.path.isfile(snap.binary):
        # 这句话是给用户看的，不是给写代码的人看的。0.3.2 的安装包漏了四件套，界面上
        # 显示的是 `engine binary " " is not on disk`——一个空字符串加一句英文自嘲，
        # 用户既不知道"是什么没带"，也不知道"该怎么办"。现在说清三件事：缺的是什么、
        # 期望在哪儿、怎么补。
        where = snap.binary or "（这一版没有随包带引擎，连路径都是空的）"
        return replace(
            current, state=FAILED,
            detail=("这版没带路由引擎，所以开关打不开：找不到 mihomo.exe。"
                    f"期望位置：{where}。"
                    "换一个带到引擎的版本，或者手动把 mihomo.exe 放进 egress 目录的 bin 子目录再试。"),
        )
    if snap.workdir is None or snap.config_path is None:
        return replace(current, state=FAILED, detail=",".join(snap.notes) or "no workdir resolved")

    #: A TUN rewrites this machine's default route, so it gets a gate before anything
    #: is written or started: no admin, another party's TUN on the box, or an unreadable
    #: routing table all mean **refuse**, never "start without it and hope nobody notices".
    tun_notes: tuple[str, ...] = ()
    if table.engine_tun.get("enabled"):
        refused, tun_notes = _tun_precheck(table, snap, home=home)
        if refused is not None:
            return refused

    snap.workdir.mkdir(parents=True, exist_ok=True)
    #: The engine reads its geo data out of the directory it was started in. Copying it there
    #: from 随包 is what makes "装机后不碰命令行" true: without it mihomo prints "start download"
    #: and never binds, and that download needs the egress it is supposed to provide (纸 §28).
    #: Copy only — this never reaches the network.
    seed_notes = tuple(engine_files.seed_into(snap.workdir, home=home))
    try:
        data, render_notes = _render(snap, table)
    except EgressConfigError as exc:
        return _config_refused(current, snap, exc)
    acl_notes: list[str] = []
    if snap.source != "pool":
        snap.config_path.write_bytes(data)
        if sys.platform == "win32":
            locked, why = restrict_file_acl(snap.config_path)
            # Say it either way: the file holds resolved credentials, and "we meant to
            # lock it" must not read as "it is locked".
            acl_notes.append(f"compiled config ACL: {why}" if locked
                             else f"compiled config ACL NOT tightened — {why}")
        verdict, why = verify_with_binary(snap.binary, str(snap.config_path))
        if verdict != "VERIFIED":
            return EngineReport(FAILED, f"the engine refused the config we compiled ({verdict})",
                                snap.port, str(snap.workdir), snap.source, None, "",
                                (*snap.notes, *seed_notes, *render_notes, *acl_notes, *tun_notes, why[:300]))
    else:
        acl_notes.append(
            f"engine reads {snap.config_path} (pool source) — that file is not ours to rewrite "
            f"or re-ACL, and it carries the same credentials"
        )

    log_path = snap.workdir / "plobi-engine.log"
    proc, pid, created = _spawn(snap, log_path)
    #: 要建网卡的启动不是同一种启动：11-02 这台 6 秒窗口里 wintun 还没把适配器交出来，
    #: 探针没答 ⇒ 我把它判成 failed 并回滚了，而它其实正在起来。等待必须跟着动作变。
    budget = max(wait_s, TUN_START_WAIT_SECONDS) if table.engine_tun.get("enabled") else wait_s
    deadline = time.time() + budget
    exit_code: Optional[int] = None
    while time.time() < deadline and not listening(snap.port):
        #: 进程先死（缺 dll、端口被人占、config 被拒）的话，等到窗口结束只是把一次
        #: 立刻可判的死拖成 6 秒，而结局仍然是「没在监听」——一句死因都没有。
        exit_code = proc.poll()
        if exit_code is not None:
            _note_exit(log_path, pid, exit_code, snap)
            break
        time.sleep(0.2)
    if exit_code is None:
        _write_record({"pid": pid, "created": created, "binary": snap.binary,
                       "workdir": str(snap.workdir), "mixed_port": snap.port,
                       "config_sha": _sha(data), "source": snap.source,
                       "started_by": "plobi", "started_at": time.time()}, home=home)
    #: 端口 listen 不等于首包已经能出去：11-24 这台经美国节点探 gstatic 首包 2.4s，刚 bind 就探
    #: 会拿到一次 refused/超时，然后被当成「起来了但不承运」把 TUN 撤掉。给它三次机会，任一次 UP 即算。
    #: 这份耐心只给**要建网卡**的那种启动：普通启动的探针第一次答不上来就是真的没起来，
    #: 多等 3 秒只会让「关了再开」这件事变慢（tun 之外没人要求过这个等待）。
    ok, detail = probe_engine(snap.port)
    if not ok and table.engine_tun.get("enabled"):
        for _attempt in range(2):
            time.sleep(1.5)
            ok, detail = probe_engine(snap.port)
            if ok:
                break
    if ok:
        _arm_supervisor(table, home=home)
    #: 「网卡建出来了」不等于「流量进来了」。mihomo 自己会看见默认路由还在别人那里
    #: （11-02：WLAN 2 metric 0 压过我们），那种 TUN 对用户就是「开了但 Antigravity 还是不通」，
    #: 比直接失败更难查——所以当场验一次，没抢到就把我们这块网卡撤掉、照实说。
    if ok and table.engine_tun.get("enabled"):
        tun_name = str(table.engine_tun.get("name") or "")
        time.sleep(_tun_module().ROUTE_SETTLE_SECONDS)
        #: 「默认路由还在别人那里」多半不是别人更强，而是我们自己这块 wintun 网卡被 Windows
        #: 按链路速度自动分了个更高的接口 metric（11-24：WLAN 2 im=45，strict-route 写了也照样
        #: 抢不到）。strict-route 删的是**别人的**默认路由，解决不了这件事；把我们自己这块网卡的
        #: metric 压到 1 只动我们造的东西，撤 TUN 时网卡消失、无残留。失败不拦路：照旧去查路由。
        preferred, said_preferred = _tun_module().prefer_own_adapter(tun_name)
        if preferred:
            tun_notes = (*tun_notes, f"tun: {said_preferred}")
            time.sleep(1.0)
        taken, said, _holders = _tun_module().route_taken(tun_name)
        if not taken:
            stopped = stop_ours(table, home=home)
            notes_extra = (*snap.notes, *seed_notes, *render_notes, *acl_notes, *tun_notes,
                           f"tun: {said}", f"tun: 网卡已撤（{stopped.state}）——不留一块不承运流量的 TUN 骗屏幕")
            return EngineReport(FAILED, said, snap.port, str(snap.workdir), snap.source, None,
                                detail, tuple(notes_extra))
    notes = [*snap.notes, *seed_notes, *render_notes, *acl_notes, *tun_notes]
    if not ok:
        if exit_code is not None:
            notes.append(f"engine exited before it could listen: rc={exit_code}（已写进 plobi-engine.log）")
        # Measured on this box (09:10): an engine workdir without GeoSite.dat
        # starts, prints "Can't find GeoSite.dat, start download", and never
        # binds — the download needs the egress the engine is supposed to provide.
        # The engine's own last words are the difference between that diagnosis
        # and "connection refused".
        tail = _log_tail(log_path)
        if tail:
            notes.append(f"engine log says: {tail}")
    return EngineReport(OURS if ok else FAILED,
                        "started by Plobi" if ok else "started but is not carrying traffic",
                        snap.port, str(snap.workdir), snap.source, pid,
                        detail if ok else f"FAIL {detail}", tuple(notes))


def _note_exit(log_path: Path, pid: int, code: int, snap: _Snapshot) -> str:
    """把「引擎在启动窗口里自己走了」这件事写进**引擎自己的日志**。

    以前这条路是盲的：进程退出码没人收，`plobi-engine.log` 停在上一条正常请求上，
    事后只能从「没有 fatal、没有 panic、没有退出原因」倒推——12-08 那次就是靠这个
    倒推了三轮。退出码是唯一一个不依赖引擎愿意说话的证据。
    """
    said = (f"engine pid={pid} 在启动窗口内退出，rc={code}"
            f"（binary={snap.binary}, workdir={snap.workdir}, port={snap.port}）")
    try:
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] [plobi] {said}\n")
    except OSError as exc:  # noqa: BLE001 - 写不进日志也不许把启动这条路带崩
        _log.warning("could not write the engine's exit to its log: %s", exc)
    return said


def _log_tail(path: Path, limit: int = 400) -> str:
    try:
        size = path.stat().st_size
        with path.open("rb") as fh:
            fh.seek(max(0, size - limit))
            raw = fh.read()
    except OSError:
        return ""
    lines = [ln for ln in raw.decode("utf-8", "replace").splitlines() if ln.strip()]
    return " / ".join(lines[-2:])[-limit:]


def reload_engine(table: Table, *, home: str | Path | None = None) -> EngineReport:
    """Pick the engine back up with the current table — only if it is ours to restart.

    A foreign listener is refused rather than killed: the port may be somebody
    else's proxy, and stealing it is not what "reload" was asked to mean.
    """
    snap = snapshot(table, home=home)
    if not snap.enabled:
        # 关掉开关也是一次「保存」，它必须落到进程上：表是唯一事实来源（裁定 94），
        # 但一个已经起来的引擎不读表 —— 不停它，界面写 off、进程还在跑、系统代理还指着它
        # （11-08 现场）。这一段与 `ensure` 的同名分支是同一件事的两个入口。
        stopped = stop_ours(table, home=home)
        if stopped.state != STOPPED:
            return EngineReport(OFF, f"表里已关掉，但停不掉我们自己起的引擎：{stopped.detail}",
                                snap.port, notes=snap.notes)
        # `pid` 只在真的杀掉一个进程时才被填上（stop_ours 其余分支都是「没什么可停」），
        # 比在一句 detail 里找子串可靠。原先是没加 f 的普通串，`{stopped.detail}`
        # 会原样上屏 —— 用户看到的是花括号，不是原因。
        if stopped.pid:
            return EngineReport(OFF, f"配置里把引擎关了；已停掉 Plobi 起的那个（{stopped.detail}）",
                                snap.port, notes=snap.notes)
        return EngineReport(OFF, "配置里把引擎关了，盘上没有我们的进程要停", snap.port,
                            notes=snap.notes)
    current = status(table, home=home)
    if current.state == FOREIGN:
        return replace(current, notes=(*current.notes, "reload refused: this engine was not started by Plobi"))
    if current.state == OURS:
        # **Compile before stopping anything.**  Measured 10-29 on this box: the settings
        # pane wiped the members, the next reload stopped the running engine, the render
        # then raised — so the machine kept a system proxy pointing at a dead port with
        # nothing listening.  A reload that cannot produce a config is not a reload.
        try:
            _render(snap, table)
        except Exception as exc:  # noqa: BLE001 - any render failure is a reason not to stop
            return EngineReport(
                OURS,
                f"新表编译不出来，**没动在跑的引擎**：{type(exc).__name__}: {str(exc)[:180]}",
                snap.port, str(snap.workdir or ""), snap.source,
                notes=(*snap.notes, "reload refused before the stop — the old config is still serving"),
            )
        #: 守卫先问、引擎后停。Measured 11-01: `ensure` asks the TUN guard **after** the old
        #: engine is gone, so a refused switch cost this machine its exit for as long as the
        #: caller took to roll back — and the command-line half never rolled back at all
        #: (`9a2b6a35`). Asking the same guard here makes a refusal cost nothing: the old
        #: config keeps serving and the report says why (纸 §37 的形状，只有一次也没发生).
        if table.engine_tun.get("enabled") and snap.workdir is not None:
            refused, _notes = _tun_precheck(table, snap, home=home)
            if refused is not None:
                return replace(
                    refused,
                    notes=(*refused.notes, "reload refused before the stop — the old config is still serving"),
                )
        stopped = stop_ours(table, home=home)
        if stopped.state != STOPPED:
            return replace(current, notes=(*current.notes, f"reload refused: {stopped.detail}"))
    return ensure(table, home=home)


def stop_ours(table: Table, *, home: str | Path | None = None) -> EngineReport:
    """Stop only an engine Plobi started."""
    # 停引擎必须走同一个身体：侧车起的那个进程，普通权限的后端能看见、能探端口，但
    # 未必杀得掉（它继承了管理员令牌）。谁起的谁停，否则「关了开关、进程还在」。
    relayed = _relay("engine.stop", home=home)
    if relayed is not None:
        return relayed
    snap = snapshot(table, home=home)
    rec = snap.record
    if not rec or rec.get("unreadable"):
        return EngineReport(STOPPED, "no engine record, so nothing of ours to stop", snap.port,
                            str(snap.workdir or ""), snap.source)
    alive, why = _pid_is_ours(rec)
    if not alive:
        _clear_record(home)
        return EngineReport(STOPPED, f"recorded engine is gone ({why})", snap.port,
                            str(snap.workdir or ""), snap.source)
    psutil = _psutil()
    try:
        psutil.Process(int(rec["pid"])).terminate()
        psutil.Process(int(rec["pid"])).wait(10)
    except Exception as exc:
        return EngineReport(FAILED, f"could not stop pid {rec['pid']}: {type(exc).__name__}",
                            snap.port, str(snap.workdir or ""), snap.source, pid=rec.get("pid"))
    _clear_record(home)
    return EngineReport(STOPPED, f"stopped the engine we started ({why})", snap.port,
                        str(snap.workdir or ""), snap.source, pid=rec.get("pid"))


def restrict_file_acl(path: Path) -> tuple[bool, str]:
    """Put an owner-only DACL on a file **we** wrote, and say what happened.

    The compiled ``config.yaml`` carries the node credentials the engine has to be
    able to read, so leaving it to inherit whatever the directory's ACL happens to
    be is the exposure.  This never raises and never blocks a start: a failed
    tightening is reported as a note, because "we meant to lock it" is not the same
    as "it is locked" (裁定 94 — the surface has to carry the difference).
    """
    if sys.platform != "win32":
        return False, f"这一格只实现 Windows（这台是 {sys.platform}）"
    user = os.environ.get("USERNAME") or os.environ.get("USER")
    if not user:
        # Guessing a principal is how you hand the file to the wrong account.
        return False, "拿不到当前账户名（USERNAME / USER 都没设）——不敢凭空改 ACL"
    try:
        r = subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:F"],
            capture_output=True,
            timeout=20,
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, f"icacls 没跑起来：{type(exc).__name__}: {exc}"
    out = (r.stdout + r.stderr).decode("utf-8", "replace").strip()
    if r.returncode != 0:
        return False, f"icacls rc={r.returncode}：{out.splitlines()[-1] if out else ''}"
    return True, f"{user}:F（继承已断，{out.splitlines()[-1] if out else ''}）"


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def current_status(*, home: str | Path | None = None) -> EngineReport:
    """Read-only entry point for callers that only want to report."""
    return status(load_table(), home=home)
