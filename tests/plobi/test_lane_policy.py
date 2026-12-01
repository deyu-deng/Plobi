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


# ── 差额法 ────────────────────────────────────────────────────────────────


def test_deficit_counts_not_alternation():
    """名手已经领先，这一趟就该推客席——不是"上一趟名手所以轮到客席"。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 7, "guest": 1}, weights={"virtuoso": 70, "guest": 30}
    )
    # 共 8 趟：名手应得 5.6（实得 7，超前 1.4），客席应得 2.4（实得 1，落后 1.4）
    assert advice.deficits["virtuoso"] == pytest.approx(-1.4)
    assert advice.deficits["guest"] == pytest.approx(1.4)
    assert advice.lane == "guest"


def test_deficit_favours_virtuoso_when_guest_overshoots():
    advice = lane_policy.resolve(
        counts={"virtuoso": 1, "guest": 7}, weights={"virtuoso": 70, "guest": 30}
    )
    assert advice.lane == "virtuoso"


def test_empty_ledger_is_deterministic_not_random():
    """零趟时两条腿差额都是 0：按 LANES 固定顺序取前者，且说清这是顺序兜底。"""
    advice = lane_policy.resolve(
        counts={"virtuoso": 0, "guest": 0}, weights={"virtuoso": 70, "guest": 30}
    )
    assert advice.lane == "virtuoso"
    assert "顺序" in advice.reason


def test_render_uses_chinese_labels_and_the_ratio():
    """注入串要说人话：中文腿名 + 次数 + 目标比例，不出现英文键。"""
    line = lane_policy.resolve(
        counts={"virtuoso": 3, "guest": 3}, weights={"virtuoso": 70, "guest": 30}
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
            counts={"virtuoso": 0, "guest": 0}, weights={"virtuoso": 70, "guest": 30}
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
            counts={"virtuoso": 7, "guest": 1}, weights={"virtuoso": 70, "guest": 30}
        )
        assert advice.lane == "guest"
        assert "落后最多" in advice.reason
    finally:
        lane_policy.set_lane_strategy(None)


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
