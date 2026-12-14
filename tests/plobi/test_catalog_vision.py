"""The hub's roster answers "which models read pictures" — per model, not per leg.

The fact lives where the serving leg wrote it: every catalogue row carries
`capabilities.vision`, produced by `providers/hub/providers/base.py:capabilities_for`
(which normalises the three spellings a vendor may use). Reading it here is what
lets `~/.plobi/config.yaml` go back to being the user's *override* instead of the
load-bearing copy of a fact the user never owned.

Two disciplines are pinned below, because both regress silently:

* an id the hub did not describe is **absent**, never `False` — "did not say" is
  not "cannot";
* an unreachable hub is not a verdict either (same rule as R-048: deferred != no).

No test here reaches the network: the catalog read goes through the `open_url` seam,
and the cached path is exercised by patching the module's own opener.
"""
from __future__ import annotations

import json
import urllib.error

import pytest

from plobi.quota import gateway
from plobi.quota.gateway import catalog_vision, sources_from_catalog

CATALOG = {
    "object": "list",
    "data": [
        {"id": "workbuddy/hy4flash", "provider": "workbuddy",
         "capabilities": {"vision": True, "stream": True}},
        # A text-only id beside them in the same vendor's roster.
        {"id": "workbuddy/glm-5.3", "provider": "workbuddy",
         "capabilities": {"vision": False}},
        # Said nothing: must not appear in the map as False.
        {"id": "workbuddy/space-bunny", "provider": "workbuddy"},
        {"id": "mock/echo", "provider": "mock", "capabilities": {"vision": False}},
    ],
}


class _Resp:
    def __init__(self, payload):
        self._payload = payload

    def read(self):
        return json.dumps(self._payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _opener(payload, calls=None):
    def open_url(request, timeout):
        if calls is not None:
            calls.append(1)
        return _Resp(payload)

    return open_url


@pytest.fixture(autouse=True)
def _clean_cache():
    gateway._VISION_CACHE.clear()
    yield
    gateway._VISION_CACHE.clear()


def test_each_row_is_read_as_itself_not_as_its_leg():
    vision = catalog_vision("http://127.0.0.1:8000/v1", "k", open_url=_opener(CATALOG))

    assert vision["workbuddy/hy4flash"] is True
    assert vision["workbuddy/glm-5.3"] is False, "a text-only row must stay readable as such"
    assert "mock/echo" not in vision, "the mock channel is not a quota app we carry"


def test_a_row_that_said_nothing_is_absent_never_false():
    vision = catalog_vision("http://127.0.0.1:8000/v1", "k", open_url=_opener(CATALOG))

    assert "workbuddy/space-bunny" not in vision
    assert all(isinstance(v, bool) for v in vision.values())


def test_the_derived_source_carries_the_per_model_answer_forward():
    sources, _seen = sources_from_catalog(CATALOG, base_url="http://127.0.0.1:8000/v1", api_key="k")

    assert sources["workbuddy"]["model_vision"] == {
        "workbuddy/hy4flash": True,
        "workbuddy/glm-5.3": False,
    }
    assert "workbuddy/space-bunny" not in sources["workbuddy"]["model_vision"]


def test_an_unreachable_hub_is_not_a_verdict():
    def refuse(request, timeout):
        raise urllib.error.URLError("connection refused")

    assert catalog_vision("http://127.0.0.1:8000/v1", "k", open_url=refuse) == {}


def test_a_rejected_key_is_not_a_verdict_either():
    def reject(request, timeout):
        raise urllib.error.HTTPError("http://x", 401, "unauthorized", {}, None)

    assert catalog_vision("http://127.0.0.1:8000/v1", "bad", open_url=reject) == {}


def test_no_base_url_asks_nobody():
    def never(request, timeout):  # pragma: no cover - must not be reached
        raise AssertionError("asked a hub we do not have an address for")

    assert catalog_vision("", "k", open_url=never) == {}
    assert catalog_vision("   ", "k", open_url=never) == {}


def test_the_read_is_cached_for_a_ttl_so_the_picker_does_not_refetch_per_open(monkeypatch):
    calls: list[int] = []
    # The real opener is imported inside fetch_sources, so the patch belongs on the
    # module it is imported from.
    import plobi_cli.urllib_security as security

    monkeypatch.setattr(security, "open_credentialed_url",
                        lambda request, timeout=None: _opener(CATALOG, calls)(request, timeout))

    first = catalog_vision("http://127.0.0.1:8000/v1", "k")
    second = catalog_vision("http://127.0.0.1:8000/v1", "k")

    assert first == second
    assert len(calls) == 1, "the cached path is the picker's path"
