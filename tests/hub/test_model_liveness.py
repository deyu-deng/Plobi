"""Offline contracts for gateway-side model liveness (step ① of the picker rule).

The owner's rule, 2026-10-12: a model may only appear where a human can pick it if
picking it actually works. Two independent things make a model un-pickable —
the transport cannot carry tools, or its credential is dead right now — and both
must be decided from live state, never from a hardcoded name list.

Everything here is local: fake providers, monkeypatched credential probes, no
network and no vendor calls.
"""

from __future__ import annotations

import asyncio
import time

import pytest

import providers.hub.main as main
from providers.hub.providers.base import Account, Capabilities
from providers.hub.registry import Registry, _MODELS_MAX_PASSES
from providers.hub.tokens import desktop_stores as ds


class FakeProv:
    def __init__(self, name, models, tools=True, health=(True, "ok"), boom=False):
        self.name = name
        self.served_models = tuple(models)
        self._caps = Capabilities(stream=True, tools=tools)
        self._health = health
        self._boom = boom

    def capabilities(self) -> Capabilities:
        return self._caps

    def credential_health(self):
        if self._boom:
            raise RuntimeError("probe exploded")
        return self._health


def _registry(*provs) -> Registry:
    reg = Registry({"aliases": {}, "routing": {"rules": []}}, None)
    for p in provs:
        reg.providers[p.name] = p
        for m in p.served_models:
            reg.model_to_provider[m] = p.name
    return reg


def ids(rows):
    return sorted(r["id"] for r in rows)


def row_of(rows, model_id):
    return next(r for r in rows if r["id"] == model_id)


def test_selectable_view_drops_a_text_only_transport():
    reg = _registry(
        FakeProv("workbuddy", ["workbuddy/glm-5.2", "workbuddy/hy3"], tools=False),
        FakeProv("workbuddy_api", ["workbuddy_api/hy3"], tools=True),
    )
    assert ids(reg.list_models(selectable_only=True)) == ["workbuddy_api/hy3"], (
        "no surface needs a tools=False leg"
    )
    # routing is untouched — only the pickable view changed, so an existing pinned
    # session keeps working while nobody can newly pick the dead-end model
    assert reg.model_to_provider["workbuddy/glm-5.2"] == "workbuddy"


def test_default_catalog_stays_complete_and_explains_itself():
    """`/v1/models` is the OpenAI-compat catalog; the quota apps are derived from it.

    Filtering it by default would make other surfaces report "no such model" for a
    leg that is merely expired, so the verdict travels on the row instead.
    """
    reg = _registry(
        FakeProv("workbuddy", ["workbuddy/glm-5.2"], tools=False),
        FakeProv("workbuddy_api", ["workbuddy_api/hy3"], tools=True),
    )
    rows = reg.list_models()
    assert ids(rows) == ["workbuddy/glm-5.2", "workbuddy_api/hy3"]
    assert row_of(rows, "workbuddy/glm-5.2")["unselectable_reason"] == "no_tools"
    assert row_of(rows, "workbuddy_api/hy3")["selectable"] is True


def test_dead_credential_leaves_the_pickable_view_and_renewal_brings_it_back():
    prov = FakeProv(
        "antigravity", ["antigravity/gemini-3.8"], tools=True, health=(False, "credential_expired")
    )
    reg = _registry(prov)
    assert reg.list_models(selectable_only=True) == [], "an expired credential must not be pickable"
    row = row_of(reg.list_models(), "antigravity/gemini-3.8")
    assert row["live"] is False and row["unselectable_reason"] == "credential_expired"

    # the desktop app renews its own token: no code change, no name list edit
    prov._health = (True, "ok")
    assert ids(reg.list_models(selectable_only=True)) == ["antigravity/gemini-3.8"]


class CatalogProv(FakeProv):
    """A leg with no seed list — upstream's answer is the only source of its model names."""

    def __init__(self, name, answers, tools=True, health=(True, "ok"), with_account=True):
        super().__init__(name, [], tools=tools, health=health)
        self._answers = list(answers)
        self.accounts = [Account(id=f"{name}-1", provider=name)] if with_account else []
        self.calls = 0

    async def refresh_models(self, acc):
        self.calls += 1
        short = self._answers.pop(0) if self._answers else None
        if short:
            self.served_models = tuple(f"{self.name}/{m}" for m in short)
        return short


def test_a_live_leg_with_no_catalog_is_asked_again_and_self_heals():
    """Measured 2026-10-31 16:47: the hub booted with the Settings → VPN node down,
    Antigravity's fetchAvailableModels failed, and the once-per-process pass left that
    card signed-in and live with zero models until the app was restarted by hand."""
    prov = CatalogProv("antigravity", [None, ["gemini-3.8"]])
    reg = _registry(prov)

    async def _go():
        await reg.ensure_models_refreshed()
        assert reg._models_refreshed is False, "an empty catalog is not a finished refresh"
        reg._models_attempt = time.monotonic() - (Registry._MODELS_RETRY_AFTER + 1)
        await reg.models_refresh_task()

    asyncio.run(_go())
    assert prov.calls == 2
    assert reg._models_refreshed is True
    assert ids(reg.list_models(selectable_only=True)) == ["antigravity/gemini-3.8"]


def test_a_leg_that_never_answers_is_asked_a_bounded_number_of_times():
    silent = CatalogProv("antigravity", [None] * 20)
    unconfigured = CatalogProv("gemini_api", [None] * 20, with_account=False)
    reg = _registry(silent, unconfigured)

    async def _go():
        for _ in range(_MODELS_MAX_PASSES):
            reg._models_attempt = 0.0
            await reg.models_refresh_task()

    asyncio.run(_go())
    assert silent.calls == _MODELS_MAX_PASSES, "the retry must be capped, not forever"
    assert unconfigured.calls == 0, "a card with no account has nothing to ask for"
    assert reg._models_refreshed is True


def test_a_broken_probe_is_reported_as_not_live_not_guessed_as_working():
    reg = _registry(FakeProv("x", ["x/m"], tools=True, boom=True))
    assert reg.list_models(selectable_only=True) == []
    row = row_of(reg.list_models(), "x/m")
    assert row["live"] is False and row["live_reason"].startswith("probe_error"), row


def test_provider_without_a_probe_is_assumed_live():
    class NoProbe(FakeProv):
        credential_health = None  # type: ignore[assignment]

    reg = _registry(NoProbe("y", ["y/m"], tools=True))
    assert ids(reg.list_models(selectable_only=True)) == ["y/m"], (
        "absence of a probe is not evidence of death"
    )


class Recorder:
    """Stands in for the registry so the HTTP route's own plumbing is covered."""

    def __init__(self):
        self.calls = []

    async def ensure_models_refreshed(self):
        pass

    def models_refresh_task(self):
        """The route waits on this (briefly); the stand-in has nothing to refresh."""
        async def _done():
            return None

        return _done()

    def list_models(self, selectable_only: bool = False):
        self.calls.append(selectable_only)
        return [{"id": "only/when-filtered" if selectable_only else "everything"}]


@pytest.fixture
def state_with(monkeypatch):
    def _install(reg):
        monkeypatch.setitem(main.STATE, "reg", reg)
        monkeypatch.setitem(main.STATE, "api_key", "sk-test")

    return _install


@pytest.mark.parametrize(
    "query,expected",
    [({"selectable": True}, True), ({"selectable": False}, False)],
)
def test_route_passes_the_selectable_flag_through(monkeypatch, state_with, query, expected):
    # Calling the handler directly skips FastAPI's query parsing, so this covers the
    # route -> registry kwarg plumbing only; the omitted-parameter default is proven
    # over HTTP below, where the DI machinery actually runs.
    rec = Recorder()
    state_with(rec)
    body = asyncio.run(main.models(authorization="Bearer sk-test", **query))
    assert rec.calls == [expected]
    assert body["data"][0]["id"] == ("only/when-filtered" if expected else "everything")


def test_http_query_string_reaches_the_filter(monkeypatch, state_with):
    """Same path the desktop will use in step ② — proves `?selectable=1` parses."""
    import httpx

    rec = Recorder()
    state_with(rec)

    async def _go():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://gateway"
        ) as c:
            h = {"authorization": "Bearer sk-test"}
            full = await c.get("/v1/models", headers=h)
            sel = await c.get("/v1/models?selectable=1", headers=h)
            return full.json()["data"], sel.json()["data"]

    full, sel = asyncio.run(_go())
    assert full[0]["id"] == "everything" and sel[0]["id"] == "only/when-filtered"
    assert rec.calls == [False, True]


def test_a_malformed_body_answers_400_and_not_our_own_failure(monkeypatch):
    """A truncated JSON body is the caller's mistake, so it must not look like ours.

    Found while putting real traffic through the hub for this knife: the answer was
    a bare `500 Internal Server Error`, which is what a client would read as
    "the gateway is broken".
    """
    import httpx

    monkeypatch.setitem(main.STATE, "api_key", "sk-test")

    async def _go():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://gateway"
        ) as c:
            return await c.post(
                "/v1/chat/completions",
                headers={"authorization": "Bearer sk-test"},
                content=b'{"model": "workbuddy_api/hy3", "messages": [',
            )

    r = asyncio.run(_go())
    assert r.status_code == 400, (r.status_code, r.text[:80])
    assert "not valid JSON" in r.json()["detail"]


def test_one_slow_leg_does_not_delay_the_others():
    """Measured 2026-10-29: the spawn-based legs boot their own process before they can
    name a model (cline ~10 s, qwen ~25 s). Refreshed one after another they pushed the
    whole step past 35 s, and `/v1/models` waits on it — a desktop that opened in those
    seconds saw an empty picker. They are independent, so they run together."""

    class _Leg:
        def __init__(self, name, delay):
            self.name = name
            self.delay = delay
            self.served_models = (f"{name}/seed",)
            self.accounts = [Account(id=f"{name}-a", provider=name)]

        async def refresh_models(self, acc):
            await asyncio.sleep(self.delay)
            self.served_models = (f"{self.name}/real",)
            return [f"{self.name}/real"]

    async def _go():
        reg = Registry({"providers": {}, "routing": {"rules": []}}, None)
        reg.providers = {"a": _Leg("a", 0.4), "b": _Leg("b", 0.4)}
        started = time.monotonic()
        await reg._refresh_all_models()
        elapsed = time.monotonic() - started
        assert reg.model_to_provider == {"a/real": "a", "b/real": "b"}
        assert elapsed < 0.75, f"the legs ran one after another ({elapsed:.2f}s)"

    asyncio.run(_go())


def test_shutdown_closes_the_legs_that_hold_child_processes(monkeypatch):
    """An ACP session is a live `cline`/`qwen` node process. The desktop reaps the tree
    with `taskkill /T` on quit, but a graceful stop (Ctrl+C in dev, a test teardown) runs
    this handler and nothing else — measured 2026-10-29: it closed the shared client and
    left the children behind."""
    closed: list[str] = []

    class _Prov:
        async def aclose(self):
            closed.append("leg")

    class _Reg:
        providers = {"a": _Prov()}

    class _Http:
        async def aclose(self):
            closed.append("http")

    monkeypatch.setitem(main.STATE, "reg", _Reg())
    monkeypatch.setitem(main.STATE, "http", _Http())
    monkeypatch.setitem(main.STATE, "quota_task", None)
    monkeypatch.setitem(main.STATE, "tokenmgr", None)

    asyncio.run(main._shutdown())

    assert closed == ["leg", "http"]


def test_single_model_detail_route_supports_slashed_ids(monkeypatch, state_with):
    """OpenAI clients (including Plobi's own model check) query `GET /v1/models/<id>`
    where `<id>` contains a slash (`antigravity/gemini-3-flash-agent`, `qoder/sonus`)."""
    import httpx

    reg = _registry(FakeProv("qoder", ["qoder/sonus"], tools=True))
    reg._models_refreshed = True
    state_with(reg)

    async def _go():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://gateway"
        ) as c:
            h = {"authorization": "Bearer sk-test"}
            ok = await c.get("/v1/models/qoder/sonus", headers=h)
            missing = await c.get("/v1/models/unknown/nope", headers=h)
            return ok, missing

    ok, missing = asyncio.run(_go())
    assert ok.status_code == 200
    assert ok.json()["id"] == "qoder/sonus"
    assert missing.status_code == 404



class UmbrellaProv(CatalogProv):
    """A leg that fans out to per-vendor legs and publishes nothing itself."""

    publishes_models = False


def test_an_umbrella_leg_with_no_catalog_of_its_own_settles_in_one_pass():
    """The umbrella is answered by definition; it must not look like a stalled leg.

    Reported symptom (2026-11-19): the picker showed "no model" while chat kept
    working. The umbrella (magpie) is signed in and answers, but by design
    publishes an empty catalogue — every row belongs to a vendor leg. Counting
    it as pending burned all ``_MODELS_MAX_PASSES`` passes on a leg that never
    could fill its list, and the refresh loop then switched itself off.
    """
    umbrella = UmbrellaProv("magpie", [None] * 20)
    leg = CatalogProv("workbuddy", [["deepseek-v4.1-flash"]])
    reg = _registry(umbrella, leg)

    asyncio.run(reg.ensure_models_refreshed())

    assert reg._models_passes == 1, "one pass is enough once the umbrella is not pending"
    assert reg._models_refreshed is True, "the catalogue is settled, not abandoned"
    assert reg._legs_without_catalog() == []
    assert ids(reg.list_models(selectable_only=True)) == ["workbuddy/deepseek-v4.1-flash"]


def test_the_retry_budget_is_spent_only_on_legs_that_could_answer():
    umbrella = UmbrellaProv("magpie", [None] * 20)
    silent = CatalogProv("qoder", [None] * 20)
    reg = _registry(umbrella, silent)

    async def _go():
        for _ in range(_MODELS_MAX_PASSES):
            reg._models_attempt = 0.0
            await reg.models_refresh_task()

    asyncio.run(_go())

    assert silent.calls == _MODELS_MAX_PASSES, "a leg that could answer is still retried"
    assert reg._legs_without_catalog() == ["qoder"], "the umbrella is never a retry candidate"
