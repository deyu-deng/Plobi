"""A leg parked by a 429 must say "switch models", not "the lease is probably stale".

Measured 2026-12-10 11:30 (+08): `workbuddy/hy4flash-free` answered 429
("…将在 2026-12-10 14:03:32 UTC+8 重置"), the seat tripped for 30 s, and the very next
turn answered 503 「这条腿现在没有一个能服务回合的账号——通常是它的登录租约刚过期，稍后再发」.
The credential was perfectly healthy: the user was told to re-login over a spent free
allowance, and the fix that actually worked (pick another model) was never named.

Contract (user, 2026-12-10): the 503 body must read 「请切换模型。免费额度用尽了。」
"""

from __future__ import annotations

import asyncio

from providers.hub import main as bezel_main
from providers.hub.providers.base import Account, AccountState
from providers.hub.scheduler import NoAccountAvailable, Scheduler

SPENT = "429 rate limited [upstream body: FreeUsageLimitError: free tier quota exhausted, resets 2026-12-10 14:03:32 UTC+08:00]"
BROKEN = "503 magpie: the local gateway is not ready (it answered 503)"


class _Leg:
    """The two things the scheduler touches on a provider: name and accounts."""

    def __init__(self, name: str, accounts: list[Account]):
        self.name = name
        self.accounts = accounts
        self.served_models: set[str] = set()

    async def revive_accounts(self) -> bool:
        return False


class _Cred:
    """A leg whose credential probe insists everything local is fine (the 12-10 case)."""

    def __init__(self, live: bool, reason: str = ""):
        self._live = live
        self._reason = reason

    def credential_health(self):
        return self._live, self._reason


def _cooling(name: str, refusal: str, seconds: float = 30.0) -> Account:
    acc = Account(id="acc-1", provider=name, label="Nono / Free plan")
    acc.trip(seconds, refusal=refusal)
    return acc


def test_a_429_trip_keeps_the_words_the_upstream_used():
    acc = _cooling("workbuddy", SPENT)
    assert acc.state == AccountState.COOLDOWN
    assert acc.refusal == SPENT, "the refusal is what explains the card later"


def test_recovery_forgets_a_stale_refusal():
    acc = Account(id="acc-1", provider="workbuddy")
    acc.trip(0.0, refusal=SPENT)
    assert acc.schedulable(), "a zero-second trip is already over"
    assert acc.refusal == "", "a healed seat must not keep blaming the old refusal"


def test_a_429_pool_reports_quota_exhausted():
    sched = Scheduler({"workbuddy": _Leg("workbuddy", [_cooling("workbuddy", SPENT)])})
    assert sched.spent_reason(["workbuddy"]) == "quota_exhausted"


def test_a_5xx_pool_is_not_sold_as_a_spent_quota():
    sched = Scheduler({"workbuddy": _Leg("workbuddy", [_cooling("workbuddy", BROKEN)])})
    assert sched.spent_reason(["workbuddy"]) == "", "a restarting sidecar is not a bill"


def test_a_cooling_seat_without_a_recorded_refusal_claims_nothing():
    acc = Account(id="acc-1", provider="workbuddy")
    acc.trip(30.0)
    sched = Scheduler({"workbuddy": _Leg("workbuddy", [acc])})
    assert sched.spent_reason(["workbuddy"]) == ""


def test_dispatch_hands_the_reason_to_the_caller():
    """No schedulable seat -> NoAccountAvailable carrying `reason`, not just retry_after."""
    sched = Scheduler({"workbuddy": _Leg("workbuddy", [_cooling("workbuddy", SPENT)])})
    try:
        asyncio.run(sched.dispatch("workbuddy", {"model": "hy4flash-free"}, None, False))
    except NoAccountAvailable as e:
        assert e.reason == "quota_exhausted"
        assert e.retry_after and e.retry_after > 0
    else:  # pragma: no cover - a schedulable seat here would be the bug
        raise AssertionError("a cooled seat served a turn")


def test_the_card_tells_the_user_to_switch_models():
    prov = _Cred(live=True)  # exactly the 12-10 situation: nothing local is wrong
    assert bezel_main._no_account_detail(prov, "quota_exhausted") == "请切换模型。免费额度用尽了。"


def test_the_reason_outranks_the_credential_probe():
    """A dead credential is a real cause, but a spent quota is still the actionable one."""
    assert bezel_main._no_account_detail(_Cred(live=False, reason="credential_expired"), "quota_exhausted") == (
        "请切换模型。免费额度用尽了。"
    )


def test_without_a_reason_the_old_wording_stands():
    """A stale lease the owner could not re-push is still a lease story, not a quota one."""
    assert "登录租约" in bezel_main._no_account_detail(_Cred(live=True))
    assert bezel_main._no_account_detail(_Cred(live=False, reason="credential_expired")) == (
        bezel_main._NO_ACCOUNT_WORDS["credential_expired"]
    )
