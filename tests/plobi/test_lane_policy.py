"""名手/客席两条腿的调度裁决（裁定 240）。

钉四件事，任何一件被改回去都会当场红：

1. **差额法本身**：比例是"累计派几次"，不是"上一趟走了谁"。上一趟法在 70/30 这类
   偏斜比例下会退化成 50/50，所以这里用 7:1 这种"名手已经领先"的账去要客席。
2. **平票的确定性**：两条腿差额都是零时按固定顺序取前者，不留一个"随机挑"。
3. **策略钩子换得了建议、换不掉口径**：挂上去的插件只能返回 LANES 里的腿，
   返回别的一律忽略，退回默认算法。
4. **记账是只追加的次数**：写错 lane 当场抛，不静默落脏账；写不进去不许打断派活。
"""

from __future__ import annotations

import pytest

from plobi.delegation import lane_policy


#: 两条腿都伸得出去。这一份文件测的是**差额法本身**，所以可用性显式喂进来——
#: 否则结论会跟着跑测试那台机器装没装外部 CLI 走（12-09 起 resolve 会先探可用性）。
_BOTH = {"virtuoso": True, "guest": True}


# ── 差额法 ────────────────────────────────────────────────────────────────


def test_deficit_counts_not_alternation():
    """名手已经领先，这一趟就该推客席——不是"上一趟名手所以轮到客席"。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 7, "guest": 1},
        weights={"virtuoso": 70, "guest": 30},
        available=_BOTH,
    )
    # 共 8 趟：名手应得 5.6（实得 7，超前 1.4），客席应得 2.4（实得 1，落后 1.4）
    assert advice.deficits["virtuoso"] == pytest.approx(-1.4)
    assert advice.deficits["guest"] == pytest.approx(1.4)
    assert advice.lane == "guest"


def test_deficit_favours_virtuoso_when_guest_overshoots():
    advice = lane_policy.resolve(
        counts={"virtuoso": 1, "guest": 7},
        weights={"virtuoso": 70, "guest": 30},
        available=_BOTH,
    )
    assert advice.lane == "virtuoso"


def test_empty_ledger_is_deterministic_not_random():
    """零趟时两条腿差额都是 0：按 LANES 固定顺序取前者，且说清这是顺序兜底。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 0, "guest": 0},
        weights={"virtuoso": 70, "guest": 30},
        available=_BOTH,
    )
    assert advice.lane == "virtuoso"
    assert "顺序" in advice.reason


def test_render_uses_chinese_labels_and_the_ratio():
    """注入串要说人话：中文腿名 + 次数 + 目标比例，不出现英文键。"""
    line = lane_policy.resolve(
        counts={"virtuoso": 3, "guest": 3},
        weights={"virtuoso": 70, "guest": 30},
        available=_BOTH,
    ).render()
    assert "名手" in line and "客席" in line
    assert "70 / 30" in line
    assert "virtuoso" not in line


# ── 配置口径 ──────────────────────────────────────────────────────────────


def test_both_weights_zero_falls_back_to_default_ratio():
    """两条都配成 0 是一道解不开的方程，退回默认比例而不是崩。"""
    assert lane_policy.deficits({"virtuoso": 0, "guest": 0}, {"virtuoso": 0, "guest": 0}) == {
        "virtuoso": 0.0,
        "guest": 0.0,
    }
    from plobi.delegation import config

    assert config.DEFAULTS["lane_virtuoso_weight"] == 50
    assert config.DEFAULTS["lane_guest_weight"] == 50


def test_lane_weights_reads_the_same_knobs_as_defaults():
    """配置口只认 delegation.lane_*_weight 这两个键；负数被夹到 0。"""
    from plobi.delegation import config

    monkeypatched = config.DEFAULTS.copy()
    monkeypatched["lane_virtuoso_weight"] = 60
    monkeypatched["lane_guest_weight"] = 40
    original = config.load
    config.load = lambda: monkeypatched
    try:
        assert config.lane_weights() == {"virtuoso": 60, "guest": 40}
    finally:
        config.load = original


# ── 策略钩子 ──────────────────────────────────────────────────────────────


def test_strategy_hook_overrides_the_advice():
    """挂上去的策略能换掉"建议"——这是给策略插件留的口子。"""
    lane_policy.set_lane_strategy(lambda c, w, d: "guest")
    try:
        advice = lane_policy.resolve(
            counts={"virtuoso": 0, "guest": 0},
            weights={"virtuoso": 70, "guest": 30},
            available=_BOTH,
        )
        assert advice.lane == "guest"
        assert "策略" in advice.reason
    finally:
        lane_policy.set_lane_strategy(None)


def test_strategy_hook_cannot_inject_a_bogus_lane():
    """返回不存在的腿＝无效建议，退回默认裁决，不让它把派活带进沟里。"""
    lane_policy.set_lane_strategy(lambda c, w, d: "deepseek")
    try:
        advice = lane_policy.resolve(
            counts={"virtuoso": 7, "guest": 1},
            weights={"virtuoso": 70, "guest": 30},
            available=_BOTH,
        )
        assert advice.lane == "guest"
        assert "落后最多" in advice.reason
    finally:
        lane_policy.set_lane_strategy(None)


def test_strategy_hook_cannot_pick_a_lane_that_is_not_stretched_out():
    """策略说要客席、可客席这一轮伸不出去 ⇒ 这条建议无效，仍走名手。

    策略插件的裁决权停在「可用腿之内」：它能改偏好，改不了「这条腿现在能不能走」。
    """
    lane_policy.set_lane_strategy(lambda c, w, d: "guest")
    try:
        advice = lane_policy.resolve(
            counts={"virtuoso": 7, "guest": 1},
            weights={"virtuoso": 70, "guest": 30},
            available={"virtuoso": True, "guest": False},
        )
        assert advice.lane == "virtuoso"
        assert "策略" not in advice.reason
    finally:
        lane_policy.set_lane_strategy(None)


# ── 可用性（P1：提示面与工具面同频） ────────────────────────────────────────


def test_a_lane_that_is_not_stretched_out_never_gets_pushed():
    """客席落后最多也不推它——推一条够不着的腿，账上只会永远停在 0 趟。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 16, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        available={"virtuoso": True, "guest": False},
    )
    assert advice.lane == "virtuoso"
    assert advice.unavailable == ("guest",)
    line = advice.render()
    assert "伸不出去" in line and "客席" in line
    # 剔除是「这一轮不推」，不是「这条腿不存在」：比例与次数照旧念出来。
    assert "50 / 50" in line


def test_the_only_stretched_out_lane_is_always_the_answer():
    """只剩客席伸得出去时，账面怎么落后都该让它走（不因为顺序兜底永远挑名手）。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 3, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        available={"virtuoso": False, "guest": True},
    )
    assert advice.lane == "guest"
    assert advice.unavailable == ("virtuoso",)


def test_both_lanes_unavailable_falls_back_to_the_old_rule():
    """两条都问不出来：按老规矩挑，且不把它说成「有腿被剔除」。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 0, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        available={"virtuoso": False, "guest": False},
    )
    assert advice.lane == "virtuoso"
    assert advice.unavailable == ()
    assert "伸不出去" not in advice.render()


def test_resolve_probes_availability_when_not_told(monkeypatch):
    """不喂 available 时自己去探；探到客席不可用 ⇒ 只推名手。"""
    from plobi.delegation import availability

    monkeypatch.setattr(availability, "_probe", lambda: False)
    availability.forget()
    try:
        advice = lane_policy.resolve(
            counts={"virtuoso": 9, "guest": 0}, weights={"virtuoso": 50, "guest": 50}
        )
        assert advice.lane == "virtuoso"
        assert advice.unavailable == ("guest",)
    finally:
        monkeypatch.setattr(availability, "_probe", None)
        availability.forget()


def test_probe_failure_keeps_the_lane_usable(monkeypatch):
    """探测本身炸了不等于这条腿不能走：退回「可用」，别顺手把派活停掉。"""
    from plobi.delegation import availability

    def _boom() -> bool:
        raise RuntimeError("probe exploded")

    monkeypatch.setattr(availability, "_probe", _boom)
    availability.forget()
    try:
        assert availability.guest_available(refresh=True) is True
        assert availability.probe_lanes() == {"virtuoso": True, "guest": True}
    finally:
        monkeypatch.setattr(availability, "_probe", None)
        availability.forget()


def test_availability_result_is_cached_between_rounds(monkeypatch):
    """同一轮里反复问、反复 `which` 没意义：缓存期内只探一次。"""
    from plobi.delegation import availability

    calls: list[int] = []

    def _probe() -> bool:
        calls.append(1)
        return False

    monkeypatch.setattr(availability, "_probe", _probe)
    availability.forget()
    try:
        assert availability.guest_available() is False
        assert availability.guest_available() is False
        assert len(calls) == 1
        assert availability.guest_available(refresh=True) is False
        assert len(calls) == 2
    finally:
        monkeypatch.setattr(availability, "_probe", None)
        availability.forget()


# ── 记账 ──────────────────────────────────────────────────────────────────


def test_ledger_counts_per_lane(tmp_path):
    ledger = lane_policy.LaneLedger(tmp_path / "tickets.db")
    ledger.record("virtuoso", weight=70)
    ledger.record("virtuoso", weight=70)
    ledger.record("guest", weight=30, session_id="sess-1")
    assert ledger.counts() == {"virtuoso": 2, "guest": 1}
    rows = ledger.recent(limit=2)
    assert len(rows) == 2
    assert rows[0].lane == "guest"
    assert rows[0].session_id == "sess-1"


def test_ledger_refuses_unknown_lane(tmp_path):
    """写错腿名当场抛，不静默落一行脏账把比例算歪。"""
    ledger = lane_policy.LaneLedger(tmp_path / "tickets.db")
    with pytest.raises(ValueError):
        ledger.record("expert")


def test_weight_is_snapshotted_at_dispatch_time(tmp_path):
    """比例改了以后，旧账仍答得出"当时按什么比例派的"。"""
    ledger = lane_policy.LaneLedger(tmp_path / "tickets.db")
    row_a = ledger.record("virtuoso", weight=70)
    row_b = ledger.record("virtuoso", weight=60)
    assert (row_a.weight, row_b.weight) == (70, 60)


def test_record_dispatch_swallows_errors(monkeypatch):
    """记账坏了只许"这一趟比例略偏"，不许把已经派出去的活带崩。"""

    class Boom:
        def __init__(self, *a, **kw):
            raise RuntimeError("sqlite is locked")

    monkeypatch.setattr(lane_policy, "LaneLedger", Boom)
    assert lane_policy.record_dispatch("guest") is None


# ── 没派 vs 派不了：账上要分得开 ────────────────────────────────────────


@pytest.fixture()
def tmp_ledger(monkeypatch, tmp_path):
    """把默认库指到临时盘，别写进真实的 delegation_tickets.db。"""
    real = lane_policy.LaneLedger
    monkeypatch.setattr(lane_policy, "LaneLedger", lambda *a, **kw: real(tmp_path / "tickets.db"))
    return lane_policy.LaneLedger(tmp_path / "tickets.db")


def test_record_miss_lands_a_missed_row(tmp_ledger):
    row = lane_policy.record_miss(
        "guest", "not_installed", detail="本机没有可执行文件", session_id="s1"
    )
    assert row is not None
    assert (row.lane, row.kind, row.reason_code) == ("guest", "missed", "not_installed")
    assert row.session_id == "s1"
    assert len(tmp_ledger.events(kind="missed")) == 1


def test_same_miss_is_deduped_within_window(tmp_ledger):
    """同一轮反复注入不该把库刷成一万行同一个理由；换个会话算另一件事。"""
    assert lane_policy.record_miss("guest", "not_installed", session_id="s1") is not None
    assert lane_policy.record_miss("guest", "not_installed", session_id="s1") is None
    assert len(tmp_ledger.events(kind="missed")) == 1
    assert lane_policy.record_miss("guest", "not_installed", session_id="s2") is not None
    assert len(tmp_ledger.events(kind="missed")) == 2


def test_record_miss_refuses_unknown_lane(tmp_ledger):
    with pytest.raises(ValueError):
        lane_policy.record_miss("expert", "not_installed")


def test_record_miss_swallows_errors(monkeypatch):
    """记账坏了只许这一趟少一行，不许把注入带崩。"""

    class Boom:
        def __init__(self, *a, **kw):
            raise RuntimeError("sqlite is locked")

    monkeypatch.setattr(lane_policy, "LaneLedger", Boom)
    assert lane_policy.record_miss("guest", "not_installed") is None


def test_record_advice_lands_advised_and_unavailable(tmp_ledger):
    advice = lane_policy.LaneAdvice(
        lane="guest",
        reason="客席还欠一趟",
        counts={"virtuoso": 16, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        deficits={"virtuoso": -8.0, "guest": 8.0},
        unavailable=("guest",),
    )
    lane_policy.record_advice(advice, session_id="s1")
    kinds = {e.kind for e in tmp_ledger.events()}
    assert kinds == {"advised", "missed"}
    missed = tmp_ledger.events(kind="missed")
    assert missed[0].lane == "guest"
    assert missed[0].reason_code == "unavailable"


def test_record_advice_swallows_errors(monkeypatch):
    class Boom:
        def __init__(self, *a, **kw):
            raise RuntimeError("sqlite is locked")

    monkeypatch.setattr(lane_policy, "LaneLedger", Boom)
    advice = lane_policy.LaneAdvice(
        lane="guest",
        reason="客席还欠一趟",
        counts={"virtuoso": 16, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        deficits={"virtuoso": -8.0, "guest": 8.0},
    )
    assert lane_policy.record_advice(advice, session_id="s1") is None


def test_summary_tells_not_dispatched_from_undispatchable(tmp_ledger):
    """16:0 要读得出区别：推过没人派（advised 有、dispatch 零）≠ 根本推不出去（missed）。"""
    advised_only = lane_policy.LaneAdvice(
        lane="guest",
        reason="按差额该轮到客席",
        counts={"virtuoso": 16, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        deficits={"virtuoso": -8.0, "guest": 8.0},
    )
    lane_policy.record_advice(advised_only, session_id="s1")
    summary = tmp_ledger.summary()
    assert summary["advised"]["guest"] == 1
    assert summary["missed"]["guest"] == 0
    assert summary["dispatched"] == {"virtuoso": 0, "guest": 0}
    assert summary["reasons"] == []

    undispatchable = lane_policy.LaneAdvice(
        lane="guest",
        reason="按差额该轮到客席",
        counts={"virtuoso": 16, "guest": 0},
        weights={"virtuoso": 50, "guest": 50},
        deficits={"virtuoso": -8.0, "guest": 8.0},
        unavailable=("guest",),
    )
    lane_policy.record_advice(undispatchable, session_id="s2")
    summary = tmp_ledger.summary()
    assert summary["missed"]["guest"] == 1
    assert summary["reasons"][0]["reason_code"] == "unavailable"


def test_describe_miss_speaks_human_but_never_invents():
    assert lane_policy.describe_miss("gui_only") == "只装了图形版，没有命令行入口"
    assert "weird_code" in lane_policy.describe_miss("weird_code")
