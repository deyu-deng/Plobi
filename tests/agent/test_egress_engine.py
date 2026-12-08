"""Supervision of the optional egress engine (WP-EGRESS-ROUTING).

Nothing here starts a real process or touches the network: the three things that
would are seams — ``_spawn``, ``listening`` and ``probe_engine`` — and every test
drives them.
"""

from __future__ import annotations

import json
import urllib.request

import pytest
import yaml

from agent.egress import engine
from agent.egress.engine import FAILED, FOREIGN, OFF, OURS, STOPPED, ensure, probe_engine, snapshot, status, stop_ours
from agent.egress.rules import load_table

_PORT = 7896


def _table(*, include=(), enabled=True, port=_PORT, binary="", tun=None):
    engine_block = {
        "enabled": enabled,
        "binary": binary,
        "mixed_port": port,
        "include_files": list(include),
    }
    if tun is not None:
        engine_block["tun"] = tun
    return load_table(
        config={
            "network": {
                "egress": {
                    "proxies": {"front": {"url": f"http://127.0.0.1:{port + 1}"}},
                    "rules": [{"match": "*", "via": "proxy:front"}],
                    "engine": engine_block,
                }
            }
        }
    )


@pytest.fixture
def pool(tmp_path):
    """A node pool the way a user keeps one: its own file, its own port."""
    d = tmp_path / "egress-pool"
    d.mkdir()
    cfg = d / "config.yaml"
    cfg.write_text(
        yaml.safe_dump(
            {
                "mixed-port": _PORT,
                "mode": "rule",
                "proxies": [{"name": "n1", "type": "ss", "server": "1.2.3.4", "port": 8388}],
                "rules": ["MATCH,n1"],
            },
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    return cfg


@pytest.fixture
def fake_binary(tmp_path):
    b = tmp_path / "mihomo.exe"
    b.write_text("not really a binary", encoding="utf-8")
    return str(b)


class _StillRunning:
    """Stand-in for the ``Popen`` handle ``_spawn`` hands back.

    ``ensure`` polls it while waiting for the listen port; ``None`` means "no exit
    yet", which is what a healthy spawn looks like from inside that window.
    """

    def poll(self):
        return None


class _DiesAtOnce:
    """A spawn that returns and is already gone — the 12-08 shape: exit inside the window."""

    def __init__(self, code: int):
        self._code = code

    def poll(self):
        return self._code


@pytest.fixture
def inert(monkeypatch):
    """Neutralise the side-effecting seams and record what they were asked to do."""
    state = {"spawn": [], "up": set(), "kill": []}
    monkeypatch.setattr(engine, "listening", lambda port, **kw: port in state["up"])
    monkeypatch.setattr(
        engine,
        "probe_engine",
        lambda port, **kw: (True, f"204 via http://127.0.0.1:{port}")
        if port in state["up"]
        else (False, "no listener"),
    )

    def _spawn(snap, log_path):
        state["spawn"].append([snap.binary, "-d", str(snap.workdir)])
        state["up"].add(snap.port)
        #: `_spawn` 交回 `(句柄, pid, 创建时间)`：句柄是给 `ensure` 在启动窗口里
        #: `poll()` 用的——进程自己走了要能读到退出码，而不是只报「没在监听」。
        return _StillRunning(), 4242, 1000.0

    monkeypatch.setattr(engine, "_spawn", _spawn)
    return state


class FakePsutil:
    """Only the surface ``_pid_is_ours`` and ``stop_ours`` use.

    ``up``/``port`` are wired in so ``terminate`` also frees the listen port:
    otherwise the fake keeps answering "somebody is home" after the process is
    gone, and `ensure` — correctly refusing to steal a port it does not own —
    turns the test into a false FOREIGN verdict.
    """

    def __init__(self, procs, up=None, port=None):
        self.procs = procs
        self.terminated = []
        self.up = up
        self.port = port

    def Process(self, pid):  # noqa: N802 - psutil's own spelling
        if pid not in self.procs:
            raise KeyError(pid)
        info = self.procs[pid]
        outer = self

        class _P:
            def name(self):
                return info["name"]

            def create_time(self):
                return info["created"]

            def terminate(self):
                outer.terminated.append(pid)
                if outer.up is not None:
                    outer.up.discard(outer.port)

            def wait(self, timeout=None):
                return 0

        return _P()


def _record(home, **over):
    rec = {
        "pid": 4242,
        "created": 1000.0,
        "binary": "D:/fake/mihomo.exe",
        "workdir": "",
        "mixed_port": _PORT,
        "config_sha": engine._sha(b"pool bytes"),
        "source": "pool",
        "started_by": "plobi",
    }
    rec.update(over)
    path = home / "egress" / engine.STATE_BASENAME
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rec), encoding="utf-8")
    return rec


def test_switched_off_never_spawns(monkeypatch, tmp_path, fake_binary):
    """The switch must have a consumer that can also refuse.

    ``engine.enabled`` used to be read by nothing at all, which is the gap this
    module closes; if ``ensure`` spawned regardless, turning the feature off
    would still leave Plobi starting processes.
    """
    spawned = []
    monkeypatch.setattr(engine, "_spawn", lambda *a, **k: spawned.append(a))
    assert ensure(_table(binary=fake_binary, enabled=False), home=tmp_path, wait_s=0).state == OFF
    assert ensure(_table(enabled=False), home=tmp_path, wait_s=0).state == OFF
    assert spawned == []
    assert not (tmp_path / "egress" / engine.STATE_BASENAME).exists()


def test_a_missing_binary_is_named_not_downloaded(inert, tmp_path):
    """The message has to say which file is missing, where we looked, and what to do next.

    It used to read ``engine binary '...' is not on disk (shipping it is its own
    decision)`` -- true, but written for whoever wrote the code, not for the person
    who just paid for a build that shipped without the engine (0.3.2 did exactly
    that).  Asserted on the three things a user needs, not on the wording around them.
    """
    rep = ensure(_table(binary="D:/nowhere/mihomo.exe"), home=tmp_path, wait_s=0)
    assert rep.state == FAILED
    assert "mihomo.exe" in rep.detail
    assert "D:/nowhere/mihomo.exe" in rep.detail
    assert "放进 egress 目录的 bin 子目录" in rep.detail
    assert inert["spawn"] == []


def test_the_pool_dir_is_handed_to_the_engine_untouched(tmp_path, pool, fake_binary, inert):
    """Membership is a workdir, not a key we render (mihomo ignores ``include``)."""
    before = pool.read_bytes()
    home = tmp_path / "home"
    rep = ensure(_table(include=[str(pool)], binary=fake_binary), home=home, wait_s=0)
    assert rep.state == OURS, rep
    assert inert["spawn"] == [[fake_binary, "-d", str(pool.parent)]]
    assert rep.config_source == "pool"
    assert pool.read_bytes() == before
    rec = json.loads((home / "egress" / engine.STATE_BASENAME).read_text(encoding="utf-8"))
    assert rec["pid"] == 4242 and rec["mixed_port"] == _PORT and rec["source"] == "pool"


def test_a_foreign_listener_is_adopted_not_killed(monkeypatch, tmp_path, pool, fake_binary):
    """The hand-started engine on this box is exactly this case."""
    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "probe_engine", lambda port, **kw: (True, "204 via x"))
    spawned = []
    monkeypatch.setattr(engine, "_spawn", lambda *a, **k: spawned.append(a))
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    assert ensure(table, home=home, wait_s=0).state == FOREIGN
    assert spawned == []
    assert stop_ours(table, home=home).state == STOPPED
    assert not (home / "egress" / engine.STATE_BASENAME).exists()


def test_a_recycled_pid_is_not_ours(monkeypatch, tmp_path, pool, fake_binary):
    """Windows reuses pids: name and creation time are what make one ours."""
    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "probe_engine", lambda port, **kw: (True, "204 via x"))
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    _record(home, binary=fake_binary)

    monkeypatch.setattr(engine, "_psutil", lambda: FakePsutil({4242: {"name": "notepad.exe", "created": 1000.0}}))
    assert status(table, home=home).state == FOREIGN
    assert stop_ours(table, home=home).state == STOPPED

    # stopping a record we no longer trust is exactly when it gets dropped, so the
    # next two readings need a record of their own.
    _record(home, binary=fake_binary)

    monkeypatch.setattr(
        engine, "_psutil", lambda: FakePsutil({4242: {"name": "mihomo.exe", "created": 1900.0}})
    )
    assert status(table, home=home).state == FOREIGN

    monkeypatch.setattr(
        engine, "_psutil", lambda: FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}})
    )
    assert status(table, home=home).state == OURS


def test_a_healthy_engine_is_never_restarted_for_its_own_sake(tmp_path, pool, fake_binary, inert, monkeypatch):
    """One outage must not become a loop (裁定 102: no silent retry)."""
    monkeypatch.setattr(engine, "_psutil", lambda: FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}}))
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    assert ensure(table, home=home, wait_s=0).state == OURS
    assert ensure(table, home=home, wait_s=0).state == OURS
    assert len(inert["spawn"]) == 1


def test_a_changed_config_reloads_only_what_plobi_started(tmp_path, pool, fake_binary, inert, monkeypatch):
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    ensure(table, home=home, wait_s=0)
    rec_path = home / "egress" / engine.STATE_BASENAME
    rec = json.loads(rec_path.read_text(encoding="utf-8"))
    rec["config_sha"] = "0123456789abcdef"
    rec_path.write_text(json.dumps(rec), encoding="utf-8")
    fake = FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}})
    monkeypatch.setattr(engine, "_psutil", lambda: fake)

    assert ensure(table, home=home, wait_s=0).state == OURS
    assert fake.terminated == [4242]
    assert len(inert["spawn"]) == 2


def test_table_and_pool_disagreeing_about_the_port_is_said_out_loud(tmp_path, pool, fake_binary, inert):
    """Spawned children get the table's number; the engine listens elsewhere."""
    pool.write_text(
        yaml.safe_dump({"mixed-port": 15000, "mode": "rule", "proxies": [], "rules": []}),
        encoding="utf-8",
    )
    snap = snapshot(_table(include=[str(pool)], binary=fake_binary), home=tmp_path)
    assert any("the pool config says" in n for n in snap.notes), snap.notes


def test_a_compiled_projection_is_validated_before_it_is_started(tmp_path, fake_binary, inert, monkeypatch):
    monkeypatch.setattr(
        engine, "verify_with_binary", lambda b, p: ("REJECTED", "proxy [front] resolves to itself")
    )
    home = tmp_path / "home"
    rep = ensure(_table(include=[], binary=fake_binary), home=home, wait_s=0)
    assert rep.state == FAILED
    assert rep.config_source == "compiled"
    assert inert["spawn"] == []
    assert (home / "egress" / engine.RUNTIME_BASENAME / "config.yaml").exists()


def test_a_pool_reference_that_does_not_resolve_is_refused(tmp_path, fake_binary, inert):
    home = tmp_path / "home"
    rep = ensure(_table(include=["D:/nowhere/egress/config.yaml"], binary=fake_binary), home=home, wait_s=0)
    assert rep.state == FAILED
    assert inert["spawn"] == []


def test_a_start_that_never_carries_shows_the_engines_own_words(monkeypatch, tmp_path, pool, fake_binary, inert):
    """Measured on this box: an engine workdir without GeoSite.dat binds nothing.

    ``connection refused`` alone would send the next reader to the engine's log by
    hand; the report has to carry the reason.
    """

    def _silent_spawn(snap, log_path):
        log_path.write_text(
            'time="x" level=info msg="Geodata Loader mode: memconservative"\n'
            'time="x" level=info msg="Can\'t find GeoSite.dat, start download"\n',
            encoding="utf-8",
        )
        return _StillRunning(), 9999, 1000.0

    monkeypatch.setattr(engine, "_spawn", _silent_spawn)
    home = tmp_path / "home"
    rep = ensure(_table(include=[str(pool)], binary=fake_binary), home=home, wait_s=0)
    assert rep.state == FAILED, rep
    assert any("GeoSite.dat" in n for n in rep.notes), rep.notes


def test_an_engine_that_dies_in_the_window_leaves_a_reason(monkeypatch, tmp_path, pool, fake_binary, inert):
    """12-08 的死因是空的：`plobi-engine.log` 停在上一条正常请求上，没有 fatal、没有 panic。

    `_spawn` 现在把句柄交回来，就为了在这一刻读一次 `poll()`——退出码是唯一一个不依赖引擎
    愿意说话的证据。同时不许写那份"已启动"的记录：它是下一轮排查里的假线索。
    """

    def _dies(snap, log_path):
        return _DiesAtOnce(15), 5555, 1000.0

    monkeypatch.setattr(engine, "_spawn", _dies)
    home = tmp_path / "home"
    rep = ensure(_table(include=[str(pool)], binary=fake_binary), home=home, wait_s=0.5)

    assert rep.state == FAILED, rep
    assert any("rc=15" in n for n in rep.notes), rep.notes
    log = (pool.parent / "plobi-engine.log").read_text(encoding="utf-8")
    assert "rc=15" in log and "5555" in log, log
    assert not (home / "egress" / engine.STATE_BASENAME).exists(), "死了的进程不该留下'已启动'的记录"


class _Resp:
    def __init__(self, status_code):
        self.status = status_code

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_a_probe_is_only_a_probe(monkeypatch):
    """Listening != carrying: the known answer is what counts."""

    def opener(status_code):
        return lambda *a, **k: type("O", (), {"open": lambda s, u, timeout=None: _Resp(status_code)})()

    monkeypatch.setattr(urllib.request, "build_opener", opener(200))
    ok, detail = probe_engine(_PORT)
    assert not ok and "expected 204" in detail

    monkeypatch.setattr(urllib.request, "build_opener", opener(204))
    ok, detail = probe_engine(_PORT)
    assert ok and detail.startswith("204")

    ok, detail = probe_engine(0)
    assert not ok and "mixed_port" in detail


@pytest.fixture
def clean_liveness(monkeypatch):
    monkeypatch.setattr(engine, "listening", lambda port, **kw: False)
    engine.reset_reach_cache()
    engine.reset_downgrades()
    yield
    engine.reset_reach_cache()
    engine.reset_downgrades()


def test_a_dead_local_exit_is_not_handed_to_anyone(clean_liveness):
    """Reproduced on this box, 09:3x: the table pointed everything at 7895, count of
    mihomo processes was 0, and direct fetches to github.com were returning 200."""
    exit_url, reason = engine.usable_exit("http://127.0.0.1:7895")
    assert exit_url is None
    assert reason == "nothing is listening on 127.0.0.1:7895"
    assert engine.recent_downgrades() == [
        {"exit": "http://127.0.0.1:7895", "reason": reason}
    ]


def test_a_live_local_exit_is_used_and_not_logged_as_down(clean_liveness, monkeypatch):
    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: (engine.UP, "204 via http://127.0.0.1:7895"))
    exit_url, reason = engine.usable_exit("http://127.0.0.1:7895")
    assert exit_url == "http://127.0.0.1:7895" and reason is None
    assert engine.recent_downgrades() == []


def test_a_port_in_listening_but_not_carrying_is_a_downgrade(clean_liveness, monkeypatch):
    """Ruled 10-12: the judgement is the known answer, not the socket.

    The old reading stopped at "somebody is home", so an engine that is up but
    whose nodes are all dead kept getting handed to every child.
    """
    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: (engine.DOWN, "10061 via http://127.0.0.1:7895"))
    exit_url, reason = engine.usable_exit("http://127.0.0.1:7895")
    assert exit_url is None and reason == "10061 via http://127.0.0.1:7895"
    assert len(engine.recent_downgrades()) == 1


def test_a_timeout_is_unknown_and_keeps_the_table_in_force(clean_liveness, monkeypatch):
    """Three states, not two: downgrading a slow engine sends children direct.

    That would be worse than the bug — direct is exactly the route the table
    refuses — so only a refusal steps aside.
    """
    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: (engine.UNKNOWN, "timed out after 1.5s"))
    exit_url, reason = engine.usable_exit("http://127.0.0.1:7895")
    assert exit_url == "http://127.0.0.1:7895" and reason is None
    assert engine.recent_downgrades() == []


def test_the_spawn_path_probe_is_shorter_than_the_supervision_one():
    """A command must not stall 8s behind a proxy that is never going to answer."""
    assert engine.SPAWN_PROBE_TIMEOUT < engine.PROBE_TIMEOUT


def test_somebody_elses_proxy_is_not_probed_from_here(clean_liveness, monkeypatch):
    """We do not open a socket to a remote exit on every spawn, and a TCP check
    could not tell reachability from a firewall anyway."""
    calls = []
    monkeypatch.setattr(engine, "listening", lambda port, **kw: calls.append(port) or False)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: calls.append(("probe", port)) or (engine.DOWN, "x"))
    for url in ["http://proxy.internal.test:3128", "socks5h://10.9.9.9:1080"]:
        assert engine.usable_exit(url) == (url, None)
    assert calls == []
    assert engine.recent_downgrades() == []


def test_the_liveness_reading_is_reused_within_its_ttl(clean_liveness, monkeypatch):
    seen = []
    monkeypatch.setattr(engine, "listening", lambda port, **kw: seen.append("listen") or True)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: seen.append("probe") or (engine.UP, "204"))
    for _ in range(4):
        assert engine.usable_exit("http://127.0.0.1:7895")[0] == "http://127.0.0.1:7895"
    assert seen == ["listen", "probe"]


def test_a_downgrade_is_written_down_once_while_it_stays_down(clean_liveness, monkeypatch):
    monkeypatch.setattr(engine, "listening", lambda port, **kw: False)
    for _ in range(5):
        assert engine.usable_exit("http://127.0.0.1:7895")[0] is None
    assert len(engine.recent_downgrades()) == 1

    monkeypatch.setattr(engine, "listening", lambda port, **kw: True)
    monkeypatch.setattr(engine, "_probe_once", lambda port, **kw: (engine.UP, "204"))
    engine.reset_reach_cache()
    assert engine.usable_exit("http://127.0.0.1:7895")[0] == "http://127.0.0.1:7895"

    monkeypatch.setattr(engine, "listening", lambda port, **kw: False)
    engine.reset_reach_cache()
    assert engine.usable_exit("http://127.0.0.1:7895")[0] is None
    assert len(engine.recent_downgrades()) == 2


def test_reload_restarts_our_engine_and_refuses_a_foreign_one(monkeypatch, tmp_path, pool, fake_binary, inert):
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    fake = FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}}, up=inert["up"], port=_PORT)
    monkeypatch.setattr(engine, "_psutil", lambda: fake)

    ensure(table, home=home, wait_s=0)
    rep = engine.reload_engine(table, home=home)
    assert rep.state == OURS, rep
    assert fake.terminated == [4242]
    assert len(inert["spawn"]) == 2

    # a listener we did not start is reported, never taken over
    monkeypatch.setattr(engine, "_pid_is_ours", lambda rec: (False, "record is stale"))
    engine._clear_record(home)
    rep = engine.reload_engine(table, home=home)
    assert rep.state == FOREIGN
    assert any("was not started by Plobi" in n for n in rep.notes), rep.notes
    assert len(inert["spawn"]) == 2


def test_the_visible_surface_prints_this_object_not_a_second_reading():
    """裁定 94: one reader — ``lines()`` is the report's only rendering."""
    rep = engine.EngineReport(OURS, "started by Plobi", _PORT, "/w", "pool", 4242, "204 via x", ("n1",))
    text = "\n".join(rep.lines())
    assert "running-ours" in text and "7896" in text and "n1" in text and "204 via x" in text


# ── the compiled config carries resolved credentials: lock it, and say which one ──

_BROAD_PRINCIPALS = (r"Everyone", r"Authenticated Users", r"BUILTIN\Users", r"S-1-1-0", r"S-1-5-11", r"S-1-5-32-545")


def test_the_acl_helper_refuses_to_say_it_locked_a_file_on_a_platform_it_cannot_serve(monkeypatch, tmp_path):
    monkeypatch.setattr(engine.sys, "platform", "linux")

    ok, why = engine.restrict_file_acl(tmp_path / "x.yaml")

    assert ok is False and "Windows" in why, (ok, why)


def test_the_acl_helper_refuses_to_guess_the_account_when_the_env_has_none(monkeypatch, tmp_path):
    """Refusing beats inventing a principal — that is how you hand credentials to a stranger."""
    monkeypatch.setattr(engine.sys, "platform", "win32")
    monkeypatch.delenv("USERNAME", raising=False)
    monkeypatch.delenv("USER", raising=False)
    f = tmp_path / "config.yaml"
    f.write_text("x: 1\n", encoding="utf-8")

    ok, why = engine.restrict_file_acl(f)

    assert ok is False and "账户名" in why, (ok, why)


@pytest.mark.skipif("sys.platform != 'win32'")
def test_the_compiled_config_is_granted_to_the_running_account_only(tmp_path, monkeypatch):
    """Real `icacls`, real file — a mocked ACL would prove nothing about credentials.

    The engine has to be able to read this file, so the lock is one principal, full
    control, with inheritance removed — not "no one can open it".  The runner's clean
    env may carry no `USERNAME`, so the principal is asked of the machine itself.
    """
    import subprocess

    account = subprocess.run(["whoami"], capture_output=True).stdout.decode("utf-8", "replace").strip()
    local = account.split("\\")[-1]
    monkeypatch.setenv("USERNAME", local)

    f = tmp_path / "config.yaml"
    f.write_text("proxies: []\n", encoding="utf-8")

    ok, why = engine.restrict_file_acl(f)
    said = subprocess.run(["icacls", str(f)], capture_output=True).stdout.decode("utf-8", "replace")

    assert ok, why
    # `whoami` answers `cycle\turtlelet`, `icacls` renders `CYCLE\Turtlelet` — the
    # principal is the same account in different cases, so match it case-insensitively.
    assert local.lower() in said.lower() and ":(F)" in said, said
    for broad in _BROAD_PRINCIPALS:
        assert broad not in said, f"{broad} still holds the credential file:\n{said}"
    assert f.read_text(encoding="utf-8").startswith("proxies:")


def test_the_acl_we_applied_on_the_compiled_config_is_part_of_the_reading(monkeypatch, tmp_path, fake_binary, inert):
    """`config_source == compiled` means *we* wrote the file, so we report its lock."""
    import sys

    monkeypatch.setattr(engine.sys, "platform", "win32")
    monkeypatch.setattr(engine, "verify_with_binary", lambda b, p: ("VERIFIED", ""))
    seen = []

    def lock(path):
        seen.append(path)
        return True, "Turtlelet:F（继承已断）"

    monkeypatch.setattr(engine, "restrict_file_acl", lock)

    rep = ensure(_table(include=[], binary=fake_binary), home=tmp_path / "home", wait_s=0)

    assert rep.config_source == "compiled"
    assert seen and seen[0].name == "config.yaml", seen
    assert any("compiled config ACL: Turtlelet:F" in n for n in rep.notes), rep.notes


def test_a_failed_tightening_is_not_reported_as_a_success(monkeypatch, tmp_path, fake_binary, inert):
    """'We meant to lock it' must not read as 'it is locked'."""
    monkeypatch.setattr(engine.sys, "platform", "win32")
    monkeypatch.setattr(engine, "verify_with_binary", lambda b, p: ("VERIFIED", ""))
    monkeypatch.setattr(engine, "restrict_file_acl", lambda path: (False, "icacls rc=5: Access is denied"))

    rep = ensure(_table(include=[], binary=fake_binary), home=tmp_path / "home", wait_s=0)

    assert any("NOT tightened" in n and "Access is denied" in n for n in rep.notes), rep.notes


def test_the_pool_file_is_named_as_a_credential_file_that_is_not_ours_to_rewrite(monkeypatch, tmp_path, pool, fake_binary, inert):
    """The live engine on this box reads a hand-maintained pool config, not our product."""
    monkeypatch.setattr(engine.sys, "platform", "win32")

    rep = ensure(_table(include=[str(pool)], binary=fake_binary), home=tmp_path / "home", wait_s=0)

    assert rep.config_source == "pool"
    assert any("not ours to rewrite" in n for n in rep.notes), rep.notes


def test_a_reload_that_cannot_compile_leaves_the_running_engine_alone(
    tmp_path, pool, fake_binary, inert, monkeypatch
):
    """10-29 现核：表被面板抹空之后的一次 reload —— 先把在跑的引擎停了，再编译失败。

    结果是系统代理还指着那个端口，而端口上什么都没有了。重载的语义是"换成新的"，
    不是"先把能用的停掉再试试"，所以编译必须发生在停止**之前**。
    """
    from agent.egress.rules import EgressConfigError

    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    fake = FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}}, up=inert["up"], port=_PORT)
    monkeypatch.setattr(engine, "_psutil", lambda: fake)
    assert ensure(table, home=home, wait_s=0).state == OURS
    assert inert["up"] == {_PORT}

    def boom(snap, tbl):
        raise EgressConfigError("nodes.乌克兰W01.password_env names 'PLOBI_EGRESS_X' but that variable is not set")

    monkeypatch.setattr(engine, "_render", boom)
    rep = engine.reload_engine(table, home=home)

    assert fake.terminated == [], "编译不出来就不许先停在跑的引擎"
    assert inert["up"] == {_PORT}, "在跑的引擎必须还在服务"
    assert rep.state == OURS and "没动在跑的引擎" in rep.detail, rep


def test_a_refused_tun_reload_leaves_the_running_engine_alone(
    tmp_path, pool, fake_binary, inert, monkeypatch
):
    """11-01：守卫在 `ensure` 里问得太晚 —— 老引擎已经停了才说「TUN 不行」。

    那一下的代价是**这台机器一度没有出口**：引擎没了，注册表还指着它的端口，而命令行
    那一半根本不回退（`9a2b6a35` 之前）。所以顺序钉在这里：要 TUN 的 reload，守卫在停
    **之前**就得说话；被拒 = 这一拨没发生，老配置继续服务。
    """
    home = tmp_path / "home"
    table = _table(include=[str(pool)], binary=fake_binary)
    fake = FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}}, up=inert["up"], port=_PORT)
    monkeypatch.setattr(engine, "_psutil", lambda: fake)
    assert ensure(table, home=home, wait_s=0).state == OURS

    monkeypatch.setattr(engine.engine_files, "install_wintun", lambda *a, **kw: (True, "test"))
    monkeypatch.setattr(
        engine,
        "_tun_gate",
        lambda tbl, snap: (
            engine.EngineReport(engine.FAILED, "TUN 被守卫拒了：场上已经有别人的 TUN 类网卡（Tailscale）", _PORT),
            ("tun: 守卫拒绝开启",),
        ),
    )

    rep = engine.reload_engine(_table(include=[str(pool)], binary=fake_binary,
                                      tun={"enabled": True, "name": "PlobiTun", "stack": "gvisor"}),
                               home=home)

    assert fake.terminated == [], "守卫还没说话就不许停在跑的引擎"
    assert inert["up"] == {_PORT}, "被拒的那一拨不许让机器少一个出口"
    assert rep.state == engine.FAILED and "TUN 被守卫拒了" in rep.detail, rep
    assert any("before the stop" in n for n in rep.notes), rep.notes



def _engine_of_ours(monkeypatch, tmp_path, fake_binary):
    """A running engine of ours, plus the record that points at it."""
    home = tmp_path / "home"
    _record(home, binary=fake_binary)
    fake = FakePsutil({4242: {"name": "mihomo.exe", "created": 1000.0}}, up={_PORT}, port=_PORT)
    monkeypatch.setattr(engine, "_psutil", lambda: fake)
    monkeypatch.setattr(engine, "listening", lambda port, **kw: port in fake.up)
    monkeypatch.setattr(
        engine,
        "probe_engine",
        lambda port, **kw: (True, "204 via x") if port in fake.up else (False, "no listener"),
    )
    return home, fake


def test_switching_the_engine_off_stops_the_process_we_started(monkeypatch, tmp_path, pool, fake_binary):
    """The switch is a promise about a process, not only about a table.

    11-08 现场：设置里关掉出口，界面写 off，mihomo 还在跑、还占着 mixed_port、系统代理
    还指着它。`status` 在表说 off 的那一刻就不再往下看，于是下面每一层都以为干净了。
    """
    home, fake = _engine_of_ours(monkeypatch, tmp_path, fake_binary)

    rep = ensure(_table(include=[str(pool)], binary=fake_binary, enabled=False), home=home, wait_s=0)

    assert rep.state == OFF, rep
    assert fake.terminated == [4242], "关掉开关必须落到进程上"
    assert not (home / "egress" / engine.STATE_BASENAME).exists()


def test_a_reload_that_switches_the_engine_off_says_what_it_stopped(monkeypatch, tmp_path, pool, fake_binary):
    """保存即重载 —— 保存的是「关」，就要说清楚停掉了谁，而不是只说一句 off。"""
    home, fake = _engine_of_ours(monkeypatch, tmp_path, fake_binary)

    rep = engine.reload_engine(_table(include=[str(pool)], binary=fake_binary, enabled=False), home=home)

    assert rep.state == OFF, rep
    assert fake.terminated == [4242]
    assert "已停掉" in rep.detail, rep.detail
