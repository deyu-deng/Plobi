"""The TUN guard (WP-EGRESS-ROUTING §24).

Nothing here creates an adapter or asks for elevation.  What is under test is the
refusal — the machine-wide route is the one thing on this box that, taken wrongly,
leaves the user with no working network until a reboot, so the guard is the product
and the emission is what it permits.
"""

from __future__ import annotations

import pytest

from agent.egress import engine as egress_engine, tun
from agent.egress import engine as engine_module
from agent.egress.engine import FAILED, ensure
from agent.egress.mihomo_config import compile_config
from agent.egress.rules import EgressConfigError, load_table

_PORT = 7899

_BASE = {
    # The exit is *upstream* of the engine, never its own mixed-port — the compiler
    # refuses that self-loop, and it refused my first draft of this file.
    "proxies": {"gw": {"url": "http://127.0.0.1:7898"}},
    "rules": [{"match": "*", "via": "proxy:gw"}],
    "engine": {"enabled": True, "mixed_port": _PORT, "binary": ""},
}

_OUR_TUN = {"enabled": True, "name": "plobi-tun", "stack": "system"}


class _FakeProc:
    """桩进程只回答一件事：还没死（`poll()` 返回 None 就是「还在」）。"""

    def poll(self):
        return None


def _fake_proc() -> _FakeProc:
    return _FakeProc()


def _table(**extra):
    egress = {**_BASE, **extra}
    return load_table(config={"network": {"egress": egress}}, force_reload=True)


def _tun_table():
    return _table(engine={**_BASE["engine"], "tun": dict(_OUR_TUN)})


@pytest.fixture
def quiet_guard(monkeypatch):
    """A machine the guard would let through: Windows, elevated, the driver present, nobody else's TUN."""
    monkeypatch.setattr(tun, "supported", lambda: True)
    monkeypatch.setattr(tun, "is_admin", lambda: (True, ""))
    #: 11-01 added to this fixture: a guard that passes on permissions still cannot build an
    #: adapter without `wintun.dll` beside the binary, and on this box the engine binary is
    #: wherever the table put it — so the tests state the driver rather than touch a disk.
    monkeypatch.setattr(
        tun, "_wintun_side",
        lambda binary="", **kw: {"found": True, "where": "M:/fake/wintun.dll", "searched": [],
                                 "source": "", "target": "M:/fake/wintun.dll"},
    )
    monkeypatch.setattr(tun, "default_route_holders", lambda: ([{"ifIndex": 12, "name": "Wi-Fi",
                                                                 "description": "Intel Wi-Fi"}], ""))
    monkeypatch.setattr(tun, "tun_class_adapters", lambda: ([], ""))
    return None


# ── the table's shape ────────────────────────────────────────────────────────

def test_no_tun_block_means_no_tun():
    assert _table().engine_tun == {}


def test_turned_off_is_said_not_guessed():
    table = _table(engine={**_BASE["engine"], "tun": {"enabled": False}})
    assert table.engine_tun["enabled"] is False


@pytest.mark.parametrize(
    "raw,want",
    [
        ({"enabled": True, "stack": "system"}, "name is required"),
        ({"name": "plobi-tun", "stack": "system"}, "needs an explicit"),
        ({"enabled": True, "name": "plobi-tun"}, "stack"),
        ({"enabled": True, "name": "plobi-tun", "stack": "mixed"}, "not one of"),
        ({"enabled": True, "name": "../etc", "stack": "system"}, "not a usable adapter name"),
        ({"enabled": True, "name": "plobi-tun", "stack": "system", "allow_foreign": "no"},
         "real true|false"),
        (["not", "a", "mapping"], "must be a mapping"),
    ],
)
def test_a_half_written_tun_block_is_refused_at_the_table(raw, want):
    """Nothing is defaulted here: an unnamed adapter or an unchosen stack is a mistake
    that ends up owning somebody's default route."""
    with pytest.raises(EgressConfigError) as exc:
        _table(engine={**_BASE["engine"], "tun": raw})
    assert want in str(exc.value), str(exc.value)


def test_underscore_spelling_reaches_the_engine_as_the_engine_wants_it():
    table = _table(engine={**_BASE["engine"], "tun": {"enabled": True, "name": "plobi-tun",
                                                      "stack": "gvisor", "strict_route": True}})
    assert table.engine_tun["strict-route"] is True, table.engine_tun


# ── the compiler emits only what the table stated ────────────────────────────

def test_the_compiled_tun_block_is_written_in_the_engines_own_spelling():
    """Our table says `enabled` / `name`; mihomo reads `enable` / `device`.

    Measured on this box with the shipped v1.19.32 (10-16 08:5x, 纸 §31): a block spelled
    our way produced **no TUN line at all** — engine up, TUN silently off — while
    `enable: true` logged `Start TUN listening error: configure tun interface`.  Passing the
    dict through verbatim is the 假绿 this test now refuses.
    """
    table = _table(engine={**_BASE["engine"],
                           "tun": {**_OUR_TUN, "allow-foreign": True, "strict_route": True}})
    said = compile_config(table)

    assert "tun:" in said, said
    assert "enable: true" in said, said
    assert "device: plobi-tun" in said, said
    assert "stack: system" in said, said
    assert "strict-route: true" in said, said
    for ours in ("enabled:", "name: plobi-tun", "allow-foreign"):
        assert ours not in said, f"{ours} is our guard's spelling and must not reach the engine"


def test_a_table_without_tun_gets_no_tun_block():
    assert "tun:" not in compile_config(_table())


def test_a_disabled_tun_block_is_not_emitted():
    table = _table(engine={**_BASE["engine"], "tun": {"enabled": False}})
    assert "tun:" not in compile_config(table)


# ── the guard ────────────────────────────────────────────────────────────────

def test_a_platform_we_have_not_implemented_is_refused(monkeypatch):
    monkeypatch.setattr(tun.sys, "platform", "linux")
    verdict = tun.preflight(_tun_table())
    assert verdict["ok"] is False and "Windows" in verdict["reasons"][0]


def test_no_elevation_is_refused_without_asking_for_it(monkeypatch, quiet_guard):
    """方案 B 之后：没有那只手就直接说清，**不再**提「会弹 UAC」。

    以前这里断言的是一句「TUN 需要管理员，会弹一次 UAC」；整包 asInvoker + 提权侧车之后
    早就没有那条会弹窗的路了，再留着这句话等于向用户承诺一个不存在的行为。所以这条测试
    改成钉住新契约：拒绝、说清缺什么（缺一个管理员进程）、指向侧车，且绝口不提 UAC。
    """
    monkeypatch.setattr(tun, "is_admin", lambda: (False, ""))
    verdict = tun.preflight(_tun_table())
    assert verdict["ok"] is False
    reasons = "\n".join(verdict["reasons"])
    assert "管理员" in reasons, verdict["reasons"]
    assert "侧车" in reasons, verdict["reasons"]
    assert "UAC" not in reasons, verdict["reasons"]


def test_somebody_elses_tun_means_we_do_not_take_the_default_route(monkeypatch, quiet_guard):
    monkeypatch.setattr(
        tun, "tun_class_adapters",
        lambda: ([{"name": "tun0", "description": "Wintun Userspace Tunnel", "status": "Up"}], ""),
    )
    verdict = tun.preflight(_tun_table())
    assert verdict["ok"] is False
    assert any("tun0" in r and "默认路由" in r for r in verdict["reasons"]), verdict["reasons"]


def test_our_own_adapter_being_present_is_not_a_conflict(monkeypatch, quiet_guard):
    """Re-arming after a reload: ours is already there, so the guard must not refuse itself."""
    monkeypatch.setattr(
        tun, "tun_class_adapters",
        lambda: ([{"name": "plobi-tun", "description": "Wintun Userspace Tunnel", "status": "Up"}], ""),
    )
    assert tun.preflight(_tun_table())["ok"] is True


def test_an_unreadable_routing_table_is_not_read_as_safe(monkeypatch, quiet_guard):
    """`unknown` never means `allowed` when the action is taking the default route."""
    monkeypatch.setattr(tun, "default_route_holders", lambda: ([], "Get-NetRoute : Access denied"))
    verdict = tun.preflight(_tun_table())
    assert verdict["ok"] is False and verdict["probe_errors"], verdict


# ── 表里的显式覆写（口径 27：默认保守，逃生门写在表里，不做 UI 开关）────────────

def test_a_quiet_tunnel_still_blocks_us_and_says_why_it_may_not_stay_quiet(monkeypatch, quiet_guard):
    """The refusal has to name the future grab, or "it isn't routing today" reads as a free pass."""
    monkeypatch.setattr(
        tun, "tun_class_adapters",
        lambda: ([{"name": "Tailscale", "description": "Wintun Userspace Tunnel", "status": "Up"}], ""),
    )
    verdict = tun.preflight(_tun_table())

    assert verdict["ok"] is False, verdict
    said = " ".join(verdict["reasons"])
    assert "Tailscale" in said and "现在不持默认路由" in said and "之后可能抢走" in said, verdict["reasons"]
    assert "allow-foreign" in said, "拒的时候要点名那把逃生门在哪，否则用户只能去猜怎么放行"


def test_the_tables_own_override_opens_the_guard_and_still_refuses_a_blind_probe(monkeypatch, quiet_guard):
    """`allow-foreign: true` buys the tunnel clash, not the unreadable machine.

    The override is a named decision in the table, so it must show up in the same prose the
    status surface prints (裁定 94) — and it must not punch through "we cannot read who is
    out there", because that one is not a conflict we are accepting, it is a blindfold.
    """
    monkeypatch.setattr(
        tun, "tun_class_adapters",
        lambda: ([{"name": "tun0", "description": "Wintun Userspace Tunnel", "status": "Up"}], ""),
    )
    table = _table(engine={**_BASE["engine"], "tun": {**_OUR_TUN, "allow-foreign": True}})
    verdict = tun.preflight(table)

    assert verdict["ok"] is True, verdict["reasons"]
    assert verdict["allow_foreign"] is True and verdict["overridden"] is True, verdict
    said = "\n".join(tun.status_lines(verdict))
    assert "allow-foreign" in said and "tun0" in said, said

    monkeypatch.setattr(tun, "tun_class_adapters", lambda: ([], "Get-NetAdapter : boom"))
    blind = tun.preflight(table)

    assert blind["ok"] is False, "读不到场上有谁，覆写也不许放行"
    assert blind["overridden"] is False, blind


def test_a_table_that_asked_for_nothing_is_answered_without_probing(monkeypatch):
    calls = []
    monkeypatch.setattr(tun, "default_route_holders", lambda: calls.append(1) or ([], ""))
    verdict = tun.preflight(_table())
    assert verdict["ok"] is False and verdict["requested"] is False
    assert calls == [], "an unrequested TUN must not cost two PowerShell probes"


# ── supervision: the gate runs before anything is written or started ─────────

@pytest.fixture
def inert(monkeypatch, tmp_path):
    state = {"spawn": [], "up": set()}
    monkeypatch.setattr("agent.egress.engine.listening", lambda port, **kw: port in state["up"])
    monkeypatch.setattr("agent.egress.engine.probe_engine",
                        lambda port, **kw: (True, f"204 via 127.0.0.1:{port}") if port in state["up"] else (False, "no listener"))

    def _spawn(snap, log_path):
        state["spawn"].append(str(snap.workdir))
        state["up"].add(snap.port)
        #: `_spawn` 现在把进程句柄也交出来（12-08：退出码要有人收），桩得跟着给三个。
        return _fake_proc(), 4242, 1000.0

    monkeypatch.setattr("agent.egress.engine._spawn", _spawn)
    monkeypatch.setattr("agent.egress.engine.verify_with_binary", lambda b, p: ("VERIFIED", ""))
    binary = tmp_path / "mihomo.exe"
    binary.write_text("not a binary", encoding="utf-8")
    state["binary"] = str(binary)
    return state


def test_a_refused_tun_never_writes_a_config_and_never_spawns(monkeypatch, tmp_path, inert):
    table = _table(engine={**_BASE["engine"], "binary": inert["binary"], "tun": dict(_OUR_TUN)})
    monkeypatch.setattr(tun, "supported", lambda: True)
    monkeypatch.setattr(tun, "is_admin", lambda: (False, ""))
    monkeypatch.setattr(tun, "default_route_holders", lambda: ([], ""))
    monkeypatch.setattr(tun, "tun_class_adapters", lambda: ([], ""))

    rep = ensure(table, home=tmp_path / "home", wait_s=0)

    assert rep.state == FAILED, rep
    assert "管理员" in rep.detail, rep.detail
    assert inert["spawn"] == [], "a refused TUN must not reach the spawn path"
    assert not (tmp_path / "home" / "egress" / "runtime" / "config.yaml").exists(), \
        "nothing is written when the guard says no"


def test_a_passing_guard_starts_and_the_tun_block_is_in_what_we_wrote(monkeypatch, tmp_path, inert, quiet_guard):
    table = _table(engine={**_BASE["engine"], "binary": inert["binary"], "tun": dict(_OUR_TUN)})

    rep = ensure(table, home=tmp_path / "home", wait_s=0)

    assert inert["spawn"], rep
    written = (tmp_path / "home" / "egress" / "runtime" / "config.yaml").read_text(encoding="utf-8")
    #: what is in the file the engine actually reads — its own spelling, not ours
    assert "tun:" in written and "enable: true" in written and "device: plobi-tun" in written, written
    #: ① 的正面：放行也要把两条机器读数留下，否则"没人占着默认路由"只是某个人的一次肉眼。
    said = " ".join(rep.notes)
    assert "默认路由: 1 条" in said and "Wi-Fi" in said, rep.notes
    assert "场上别人的 tunnel/虚拟网卡: 无" in said, rep.notes


def test_the_two_machine_readings_are_printed_even_when_it_refuses(monkeypatch, quiet_guard):
    """Same reason, refusal side: the reader has to see *who* we are refusing to fight."""
    monkeypatch.setattr(tun, "is_admin", lambda: (False, ""))
    monkeypatch.setattr(
        tun, "tun_class_adapters",
        lambda: ([{"name": "Wintun-WG", "description": "Wintun Userspace Tunnel", "status": "Up"}], ""),
    )

    lines = tun.status_lines(tun.preflight(_tun_table()))

    assert any("默认路由: 1 条" in l and "Wi-Fi" in l for l in lines), lines
    assert any("Wintun-WG" in l for l in lines), lines
    assert lines[0].startswith("tun: 守卫拒绝开启"), lines


def test_an_unreadable_route_table_is_said_as_unreadable(monkeypatch, quiet_guard):
    monkeypatch.setattr(tun, "default_route_holders", lambda: ([], "Get-NetRoute : Access denied"))

    lines = tun.status_lines(tun.preflight(_tun_table()))

    assert any("默认路由: 读不到" in l and "Access denied" in l for l in lines), lines


def test_a_failed_adapter_probe_never_prints_as_nobody_is_out_there(monkeypatch, quiet_guard):
    """10-15 09:0x 我用真机抓到的形状：那行曾经印成「无（探针成功）」，而探针是失败的。"""
    monkeypatch.setattr(tun, "tun_class_adapters", lambda: ([], "ExpressionsMustBeFirstInPipeline"))

    lines = tun.status_lines(tun.preflight(_tun_table()))

    assert any("读不到" in l and "ExpressionsMustBeFirstInPipeline" in l for l in lines), lines
    assert not any("无（探针成功）" in l for l in lines), lines
    assert tun.preflight(_tun_table())["ok"] is False


@pytest.mark.skipif("sys.platform != 'win32'")
def test_the_two_real_probes_actually_parse_on_this_box():
    """The mocked tests cannot catch a malformed PowerShell script — this one runs the real thing.

    Read-only: `Get-NetRoute` / `Get-NetAdapter -IncludeHidden`.  A probe that errors is
    not a green light, so asserting the error string is empty is the whole point.
    """
    holders, err_h = tun.default_route_holders()
    adapters, err_a = tun.tun_class_adapters()

    assert err_h == "", err_h
    assert err_a == "", err_a
    assert isinstance(holders, list) and isinstance(adapters, list)
    if holders:
        assert {"ifIndex", "name", "description"} <= set(holders[0]), holders[0]


def test_a_pool_workdir_cannot_be_handed_a_tun_by_us(monkeypatch, tmp_path, inert, quiet_guard):
    """The engine running from somebody else's directory: we do not rewrite that file."""
    pool = tmp_path / "pool" / "config.yaml"
    pool.parent.mkdir()
    pool.write_text("mixed-port: 7895\n", encoding="utf-8")
    table = _table(engine={**_BASE["engine"], "binary": inert["binary"],
                           "mixed_port": 7895, "include_files": [str(pool)],
                           "tun": dict(_OUR_TUN)})

    rep = ensure(table, home=tmp_path / "home", wait_s=0)

    assert rep.state == FAILED, rep
    assert "pool" in rep.detail or "别人维护" in rep.detail, rep.detail
    assert "not ours to rewrite" in " ".join(rep.notes), rep.notes


@pytest.mark.skipif("sys.platform != 'win32'")
def test_is_admin_answers_from_a_real_windows_call_and_never_raises():
    """口径 27：每颗探针要有一条不 mock 的测试——它决定"拒/放行"的哪一半都是真的。"""
    ok, why = tun.is_admin()

    assert isinstance(ok, bool)
    assert (why == "") or ok is False, (ok, why)   # 有理由时必须是"拿不到"，不是"拿到了还说谎"


def test_listening_is_a_real_socket_call_not_a_string_match(tmp_path):
    """`netstat | grep :7895` 数出过临时端口的假命中——这颗必须是真 connect。"""
    import socket

    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen(1)
    port = s.getsockname()[1]
    try:
        assert egress_engine.listening(port, timeout=1.0) is True
        assert egress_engine.listening(1, timeout=0.2) is False
    finally:
        s.close()
    assert egress_engine.listening(port, timeout=0.6) is False, "关掉之后必须不再说有人在听"


# ── the driver (11-01): 权限过了不等于网卡建得出来 ────────────────────────────

def test_no_driver_is_refused_even_with_everything_else_in_place(monkeypatch, quiet_guard):
    """Measured on this box: an elevated engine with a clean route still came up with **no
    TUN at all**, because nothing was loading `wintun.dll`.  A guard that only asks about
    permissions calls that machine "放行" — the refusal has to name the file."""
    monkeypatch.setattr(
        tun, "_wintun_side",
        lambda binary="", **kw: {"found": False, "where": "", "searched": ["M:/x/wintun.dll"],
                                 "source": "", "target": "M:/x/wintun.dll"},
    )

    verdict = tun.preflight(_tun_table())

    assert verdict["ok"] is False
    assert any("wintun.dll" in r for r in verdict["reasons"]), verdict["reasons"]
    said = " ".join(tun.status_lines(verdict))
    assert "wintun 驱动: 不在场" in said, said


def test_a_shipped_copy_is_named_as_the_way_to_fix_it(monkeypatch, quiet_guard):
    monkeypatch.setattr(
        tun, "_wintun_side",
        lambda binary="", **kw: {"found": False, "where": "", "searched": [],
                                 "source": "D:/plobi/egress/bin/wintun.dll", "target": "D:/run/wintun.dll"},
    )

    verdict = tun.preflight(_tun_table())

    assert "D:/plobi/egress/bin/wintun.dll" in verdict["reasons"][0], verdict["reasons"]


def test_the_switch_writes_the_shape_the_guard_reads_by_name():
    """`allow-foreign` never arrives by default, and the adapter name is the guard's own
    way of telling ours from theirs — so both come from one function, not from a pane."""
    assert tun.default_block() == {"name": tun.DEFAULT_NAME, "stack": tun.DEFAULT_STACK,
                                   "allow-foreign": False}
    assert tun.default_block(keep={"name": "mine", "strict-route": True})["name"] == "mine"
    assert tun.default_block(keep={"allow-foreign": True})["allow-foreign"] is True
    assert tun.default_block(allow_foreign=False, keep={"allow-foreign": True})["allow-foreign"] is False


# ── 起了网卡 ≠ 拿到路由（11-02 这台：WLAN 2 的 metric 是 0，我们抢不过它）──────

def _ours_top():
    return ([{"ifIndex": 12, "name": "plobi-tun", "description": "Wintun Userspace Tunnel",
              "status": "Up", "metric": 15}], "")


def test_route_taken_passes_only_when_our_adapter_is_the_best_metric():
    monkey = _ours_top()
    original = tun.default_route_holders
    tun.default_route_holders = lambda: monkey
    try:
        taken, said, holders = tun.route_taken("plobi-tun")
    finally:
        tun.default_route_holders = original
    assert taken is True and holders, said
    assert "metric 15" in said


def test_a_route_still_held_by_somebody_else_is_said_as_a_failure_with_the_way_out():
    original = tun.default_route_holders
    tun.default_route_holders = lambda: ([{"ifIndex": 10, "name": "WLAN 2", "description": "Intel Wi-Fi",
                                           "status": "Up", "metric": 0}], "")
    try:
        taken, said, _ = tun.route_taken("plobi-tun")
    finally:
        tun.default_route_holders = original
    assert taken is False
    assert "WLAN 2" in said and "metric 0" in said
    assert "strict-route" in said, "拒了要给出口：要么调别人的 metric（我们不动），要么明示接管"


def test_an_unreadable_route_is_never_read_as_a_pass():
    """口径 27：读不到就不算生效——半截 TUN 比没有 TUN 更难查。"""
    original = tun.default_route_holders
    tun.default_route_holders = lambda: ([], "Get-NetRoute : Access denied")
    try:
        taken, said, _ = tun.route_taken("plobi-tun")
    finally:
        tun.default_route_holders = original
    assert taken is False and "读不到默认路由" in said

    tun.default_route_holders = lambda: ([], "")
    try:
        assert tun.route_taken("plobi-tun")[0] is False, "0 条默认路由也不算我们拿到了"
    finally:
        tun.default_route_holders = original


def test_a_tun_that_never_took_the_route_is_taken_back_down_instead_of_fooling_the_screen(
        monkeypatch, tmp_path, inert, quiet_guard):
    """引擎起来了、探针也 204，但默认路由还在 WLAN 2 ⇒ 这块网卡必须撤掉并照实说。"""
    monkeypatch.setattr(tun, "ROUTE_SETTLE_SECONDS", 0.0)
    monkeypatch.setattr(tun, "default_route_holders",
                        lambda: ([{"ifIndex": 10, "name": "WLAN 2", "description": "Intel Wi-Fi",
                                   "status": "Up", "metric": 0}], ""))
    stopped: list = []

    def fake_stop(table, **kw):
        stopped.append("stop")
        return engine_module.EngineReport(engine_module.STOPPED, "fake stopped")

    monkeypatch.setattr(engine_module, "stop_ours", fake_stop)
    table = _table(engine={**_BASE["engine"], "binary": inert["binary"], "tun": dict(_OUR_TUN)})

    rep = ensure(table, home=tmp_path / "home", wait_s=0)

    assert rep.state == FAILED, rep
    assert stopped == ["stop"], "不许留一块不承运流量的 TUN 在屏幕上装作开着"
    assert "WLAN 2" in rep.detail and "strict-route" in rep.detail, rep.detail
    assert any("网卡已撤" in n for n in rep.notes), rep.notes


def test_a_tun_that_took_the_route_stays_up(monkeypatch, tmp_path, inert, quiet_guard):
    monkeypatch.setattr(tun, "ROUTE_SETTLE_SECONDS", 0.0)
    monkeypatch.setattr(tun, "default_route_holders", _ours_top)
    table = _table(engine={**_BASE["engine"], "binary": inert["binary"], "tun": dict(_OUR_TUN)})

    rep = ensure(table, home=tmp_path / "home", wait_s=0)

    assert rep.state == engine_module.OURS, (rep.state, rep.detail, rep.notes)


def test_a_tun_start_waits_longer_than_a_plain_one(monkeypatch, tmp_path, quiet_guard):
    """6 秒是普通启动的窗口；wintun 交出适配器比这慢，等太短会把「正在起来」判成失败。

    11-02 实测到的正是这个：面板报了 `started but is not carrying traffic`，而引擎日志里
    那块网卡后来是建出来了的——它不是失败，是我没等够。
    """
    ticks = {"now": 1000.0}
    slept: list = []

    monkeypatch.setattr("agent.egress.engine.time.sleep", lambda s: (slept.append(s), ticks.__setitem__("now", ticks["now"] + s)))
    monkeypatch.setattr("agent.egress.engine.time.time", lambda: ticks["now"])
    monkeypatch.setattr("agent.egress.engine.listening", lambda port, **kw: False)  # 一直不监听 ⇒ 走完整个窗口
    monkeypatch.setattr("agent.egress.engine._spawn", lambda snap, log_path: (_fake_proc(), 4242, 1000.0))
    monkeypatch.setattr("agent.egress.engine.probe_engine", lambda port, **kw: (False, "no listener"))
    monkeypatch.setattr("agent.egress.engine.verify_with_binary", lambda b, p: ("VERIFIED", ""))
    binary = tmp_path / "mihomo.exe"
    binary.write_text("not a binary", encoding="utf-8")
    tun_table = _table(engine={**_BASE["engine"], "binary": str(binary), "tun": dict(_OUR_TUN)})
    plain_table = _table(engine={**_BASE["engine"], "binary": str(binary)})

    ensure(tun_table, home=tmp_path / "tun-home", wait_s=0)
    tun_waits = sum(slept)

    slept.clear()
    ticks["now"] = 1000.0
    ensure(plain_table, home=tmp_path / "plain-home", wait_s=0)
    plain_waits = sum(slept)

    assert tun_waits >= engine_module.TUN_START_WAIT_SECONDS * 0.8, (tun_waits, plain_waits)
    assert plain_waits < 1.0, f"普通启动不该跟着等 25 秒（等了 {plain_waits}）"
