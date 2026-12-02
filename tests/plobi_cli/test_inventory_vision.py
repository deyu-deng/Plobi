"""The inventory hands the roster's per-model vision answer to the desktop UI.

`_apply_capabilities` used to carry fast / reasoning / context / max_output and
nothing else, so the hub's per-model `vision` never reached the picker: the roster
said these models read pictures, the screen had no field to draw the badge from.
Two rules matter and both fail quietly if broken:

* a model the roster describes gets the flag, verbatim;
* a model the roster did not describe gets **no** field — a missing answer must not
  be turned into `False` here, or the UI would hide a picture that works.
"""
from __future__ import annotations

import types

import pytest

import plobi_cli.inventory as inventory


@pytest.fixture(autouse=True)
def _no_hub_network(monkeypatch):
    """Every hub read is stubbed: this is about the mapping, not the wire."""
    monkeypatch.setattr("plobi.agents.registry.bezel_base_url", lambda: "http://127.0.0.1:8000/v1", raising=True)
    monkeypatch.setattr("plobi.agents.registry.bezel_api_key", lambda: "k", raising=True)
    monkeypatch.setattr("plobi.quota.gateway.catalog_tuning", lambda *a, **k: {}, raising=True)
    monkeypatch.setattr("plobi_cli.models.hub_waiting_models", lambda *a, **k: {}, raising=True)
    monkeypatch.setattr(inventory, "hub_group",
                        lambda: types.SimpleNamespace(owns_member=lambda slug: True), raising=True)


def _rows():
    return [{"slug": "workbuddy", "models": ["hy4flash", "space-bunny"]}]


def test_a_model_the_roster_describes_gets_its_own_answer(monkeypatch):
    monkeypatch.setattr("plobi.quota.gateway.catalog_vision",
                        lambda *a, **k: {"workbuddy/hy4flash": True}, raising=True)
    rows = _rows()

    inventory._apply_capabilities(rows)

    assert rows[0]["capabilities"]["hy4flash"]["vision"] is True


def test_a_model_the_roster_did_not_describe_gets_no_field(monkeypatch):
    monkeypatch.setattr("plobi.quota.gateway.catalog_vision",
                        lambda *a, **k: {"workbuddy/hy4flash": True}, raising=True)
    rows = _rows()

    inventory._apply_capabilities(rows)

    assert "vision" not in rows[0]["capabilities"]["space-bunny"], "silence is not 'cannot'"


def test_the_answer_is_found_with_or_without_the_vendor_prefix(monkeypatch):
    monkeypatch.setattr("plobi.quota.gateway.catalog_vision",
                        lambda *a, **k: {"hy4flash": False}, raising=True)
    rows = _rows()

    inventory._apply_capabilities(rows)

    assert rows[0]["capabilities"]["hy4flash"]["vision"] is False
