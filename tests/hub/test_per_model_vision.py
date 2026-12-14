"""One catalogue row may disagree with its leg — and when it does, the row wins.

Magpie's transport is text-only, so the leg answered `vision=False` for the whole
roster; the 17 WorkBuddy ids behind it all read pictures (measured 2026-12-02).
Copying the leg's uniform flag onto every row is what made the picker hide images
that worked, so the grain is pinned here: `capabilities_for(model)` reads the row,
and a row that said nothing leaves the leg's answer alone instead of inventing a
"no".
"""
from __future__ import annotations

import httpx
import pytest

from providers.hub.providers.apps.magpie import MagpieProvider
from providers.hub.providers.apps.magpie.api import _row_vision
from providers.hub.registry import Registry


def _provider(rows: dict[str, dict]) -> MagpieProvider:
    provider = MagpieProvider({"timeout": 30}, httpx.Client())
    provider._model_rows = dict(rows)
    return provider


@pytest.mark.parametrize(
    "row, expected",
    [
        ({"capabilities": {"vision": True}}, True),
        ({"capabilities": {"vision": False}}, False),
        ({"modalities": {"input": ["text", "image"]}}, True),
        ({"modalities": {"input": ["text"]}}, False),
        ({"attachment": True}, True),
        ({"attachment": False}, False),
        ({"capabilities": {"stream": True}}, None),
        ({}, None),
    ],
)
def test_the_three_spellings_and_the_silence_are_told_apart(row, expected):
    assert _row_vision(row) is expected


def test_a_row_that_reads_pictures_overrides_its_text_only_leg():
    provider = _provider({"workbuddy/hy4flash": {"modalities": {"input": ["text", "image"]}}})

    assert provider.capabilities().vision is False, "the leg's own answer is still text-only"
    assert provider.capabilities_for("workbuddy/hy4flash").vision is True


def test_a_row_that_says_nothing_keeps_the_legs_answer():
    provider = _provider({"workbuddy/space-bunny": {"capabilities": {"stream": True}}})

    assert provider.capabilities_for("workbuddy/space-bunny").vision is False


def test_an_id_the_roster_never_mentioned_keeps_the_legs_answer():
    provider = _provider({})

    assert provider.capabilities_for("workbuddy/not-listed").vision is False


def test_the_lookup_survives_the_prefix_an_id_is_filed_under():
    provider = _provider({"workbuddy/deepseek-v4-pro": {"capabilities": {"vision": True}}})

    assert provider.capabilities_for("deepseek-v4-pro").vision is True


class _Leg:
    """A leg that only knows its own uniform answer."""

    def __init__(self, vision: bool, blow_up: bool = False):
        self._vision = vision
        self._blow_up = blow_up

    def capabilities(self):
        from providers.hub.providers.base import Capabilities

        return Capabilities(vision=self._vision)

    def capabilities_for(self, model: str):
        if self._blow_up:
            raise RuntimeError("a broken probe is not evidence the model cannot see")
        return None


def test_the_registry_asks_the_model_before_it_asks_the_leg():
    leg = _Leg(vision=True)
    leg.capabilities_for = lambda model: type(leg.capabilities())(vision=False)

    assert Registry._caps_of(None, leg, "workbuddy/hy4flash")["vision"] is False


def test_a_leg_that_cannot_answer_is_a_leg_that_said_nothing():
    assert Registry._caps_of(None, _Leg(vision=True, blow_up=True), "workbuddy/auto")["vision"] is True
    assert Registry._caps_of(None, _Leg(vision=True), "workbuddy/auto")["vision"] is True


def test_no_provider_claims_nothing_rather_than_everything():
    assert Registry._caps_of(None, None, "workbuddy/auto") == {}
