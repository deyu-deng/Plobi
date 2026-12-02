"""The gateway is the deployment; its roster answers "can this model see?".

Before this seam, a whole vendor's roster needed one hand-written
`supports_vision: true` line per model in `~/.plobi/config.yaml`, because the leg
had published a single uniform answer for all of them. The roster now answers per
model, so the routing question is put to it — after the user's override, and before
models.dev (which is a public catalog, not the thing serving the turn).
"""
from __future__ import annotations

import types

import pytest

from agent.image_routing import _hub_declared_vision, _lookup_supports_vision


def _patch_hub(monkeypatch, *, owns: bool = True):
    group = types.SimpleNamespace(owns_member=lambda slug: owns, owns=lambda slug: owns)
    monkeypatch.setattr("providers.hub_software.hub_group", lambda: group, raising=True)


def _patch_roster(monkeypatch, roster, calls: list | None = None):
    def catalog_vision(base_url, api_key=""):
        if calls is not None:
            calls.append(1)
        return roster

    monkeypatch.setattr("plobi.agents.registry.bezel_base_url", lambda: "http://127.0.0.1:8000/v1", raising=True)
    monkeypatch.setattr("plobi.agents.registry.bezel_api_key", lambda: "k", raising=True)
    monkeypatch.setattr("plobi.quota.gateway.catalog_vision", catalog_vision, raising=True)


def test_a_hub_model_the_roster_calls_vision_reads_as_vision(monkeypatch):
    _patch_hub(monkeypatch)
    _patch_roster(monkeypatch, {"workbuddy/hy4flash": True})

    assert _lookup_supports_vision("workbuddy", "hy4flash", {}) is True


def test_the_roster_is_asked_in_either_spelling_of_the_id(monkeypatch):
    _patch_hub(monkeypatch)
    _patch_roster(monkeypatch, {"workbuddy/hy4flash": True})

    assert _hub_declared_vision("workbuddy", "workbuddy/hy4flash") is True
    assert _hub_declared_vision("workbuddy", "hy4flash") is True


def test_the_rosters_no_beats_the_public_catalog(monkeypatch):
    _patch_hub(monkeypatch)
    _patch_roster(monkeypatch, {"workbuddy/glm-5.3": False})

    class _Caps:
        supports_vision = True

    monkeypatch.setattr("agent.models_dev.get_model_capabilities", lambda p, m: _Caps(), raising=True)

    assert _lookup_supports_vision("workbuddy", "glm-5.3", {}) is False


def test_a_silent_roster_falls_through_instead_of_saying_no(monkeypatch):
    _patch_hub(monkeypatch)
    _patch_roster(monkeypatch, {})

    assert _hub_declared_vision("workbuddy", "hy4flash") is None


def test_a_leg_that_is_not_the_hub_is_not_asked(monkeypatch):
    _patch_hub(monkeypatch, owns=False)
    calls: list[int] = []
    _patch_roster(monkeypatch, {"workbuddy/hy4flash": True}, calls)

    assert _hub_declared_vision("ollama", "hy4flash") is None
    assert calls == [], "a local deployment keeps its own answer"


def test_a_hub_that_cannot_be_read_is_not_a_verdict(monkeypatch):
    _patch_hub(monkeypatch)

    def boom(base_url, api_key=""):
        raise RuntimeError("roster unavailable")

    monkeypatch.setattr("plobi.agents.registry.bezel_base_url", lambda: "http://127.0.0.1:8000/v1", raising=True)
    monkeypatch.setattr("plobi.agents.registry.bezel_api_key", lambda: "k", raising=True)
    monkeypatch.setattr("plobi.quota.gateway.catalog_vision", boom, raising=True)

    assert _hub_declared_vision("workbuddy", "hy4flash") is None
