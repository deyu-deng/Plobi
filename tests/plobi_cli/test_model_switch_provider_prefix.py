"""Regression tests for ``<provider>/<model>`` prefix handling in /model.

Typing ``/model workbuddy/hy4flash-free`` while the session is still on another
provider used to keep the *current* provider and only swap the model string, so
the request went out on the previous provider's ``base_url`` / ``api_mode``.
With a MiniMax ``/anthropic`` endpoint and the bezel dev key that surfaced as
``HTTP 401 ... carry the API secret key in the 'X-Api-Key' field``.
"""

from __future__ import annotations

from unittest.mock import patch

from plobi_cli.model_switch import _split_provider_prefix
from plobi_cli.providers import ProviderDef


def _pdef(pid: str, *, aggregator: bool = False) -> ProviderDef:
    return ProviderDef(
        id=pid,
        name=pid,
        transport="openai_chat",
        api_key_env_vars=(),
        base_url=f"http://{pid}.local/v1",
        is_aggregator=aggregator,
    )


def _split(raw_input: str, current_provider: str, pdef: ProviderDef | None):
    with patch("plobi_cli.model_switch.resolve_provider_full", return_value=pdef):
        return _split_provider_prefix(raw_input, current_provider, {}, [])


def test_hub_prefixed_model_upgrades_provider():
    """workbuddy/hy4flash-free on a minimax session must switch provider."""
    provider, rest = _split("workbuddy/hy4flash-free", "minimax-cn", _pdef("workbuddy"))
    assert provider == "workbuddy"
    assert rest == "hy4flash-free"


def test_same_provider_prefix_is_left_alone():
    provider, rest = _split("workbuddy/hy4flash-free", "workbuddy", _pdef("workbuddy"))
    assert provider == ""
    assert rest == "workbuddy/hy4flash-free"


def test_vendor_alias_does_not_upgrade():
    """``openai`` resolves to the ``openrouter`` aggregator - not a provider switch."""
    provider, rest = _split("openai/gpt-4o", "workbuddy", _pdef("openrouter", aggregator=True))
    assert provider == ""
    assert rest == "openai/gpt-4o"


def test_aggregator_slug_is_not_a_provider_switch():
    provider, rest = _split("anthropic/claude-sonnet-4", "openrouter", _pdef("openrouter", aggregator=True))
    assert provider == ""
    assert rest == "anthropic/claude-sonnet-4"


def test_unknown_prefix_is_kept_as_model_id():
    provider, rest = _split("nonsense/model-x", "workbuddy", None)
    assert provider == ""
    assert rest == "nonsense/model-x"


def test_plain_model_name_is_untouched():
    provider, rest = _split("hy4flash-free", "minimax-cn", _pdef("workbuddy"))
    assert provider == ""
    assert rest == "hy4flash-free"
