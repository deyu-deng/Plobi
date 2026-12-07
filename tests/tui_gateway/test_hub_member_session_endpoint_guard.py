"""A stored session must not smuggle another provider's endpoint into a hub member.

Hub software providers (``workbuddy`` and friends) have exactly one endpoint:
the local gateway the hub owns. ``_stored_session_runtime_overrides`` used to
trust ``model_config["base_url"]`` / ``["api_mode"]`` verbatim, so a session that
had been switched onto a hub member by an older build — back when a bare
``/model workbuddy/<model>`` switch only swapped the model string and left the
previous provider's endpoint behind — resumed on
``https://api.minimaxi.com/anthropic`` with ``api_mode=anthropic_messages`` and
failed every turn with::

    HTTP 401: login fail: Please carry the API secret key in the
    'X-Api-Key' field of the request header

Fix: drop the stored endpoint for hub members and let resume re-resolve it
through the provider. Non-hub sessions keep their stored endpoint — that field
is how a custom provider's URL survives a resume.

Related: the model-switch half of the same bug lives in
``plobi_cli/model_switch.py`` (``_split_provider_prefix``), covered by
``tests/plobi_cli/test_model_switch_provider_prefix.py``.
"""

import json

from tui_gateway.server import _stored_session_runtime_overrides

POISONED_HUB_ROW = {
    "id": "20261123_222352_161991",
    "model": "workbuddy/hy4flash-free",
    "billing_provider": "workbuddy",
    "model_config": json.dumps(
        {
            "model": "workbuddy/hy4flash-free",
            "provider": "workbuddy",
            "base_url": "https://api.minimaxi.com/anthropic",
            "api_mode": "anthropic_messages",
            "reasoning_config": {"enabled": True, "effort": "high"},
        }
    ),
}

NON_HUB_ROW = {
    "id": "20261117_210706_65fa48",
    "model": "MiniMax-M3",
    "billing_provider": "minimax-cn",
    "model_config": json.dumps(
        {
            "provider": "minimax-cn",
            "base_url": "https://api.minimaxi.com/anthropic",
            "api_mode": "anthropic_messages",
        }
    ),
}


def test_hub_member_drops_foreign_stored_endpoint():
    overrides = _stored_session_runtime_overrides(POISONED_HUB_ROW)
    model_override = overrides["model_override"]

    assert overrides["provider_override"] == "workbuddy"
    assert model_override["model"] == "workbuddy/hy4flash-free"
    assert model_override["base_url"] is None
    assert model_override["api_mode"] is None
    # Reasoning knobs are unrelated to the endpoint and must still be restored.
    assert overrides["reasoning_config_override"] == {"enabled": True, "effort": "high"}


def test_non_hub_session_keeps_stored_endpoint():
    overrides = _stored_session_runtime_overrides(NON_HUB_ROW)
    model_override = overrides["model_override"]

    assert overrides["provider_override"] == "minimax-cn"
    assert model_override["base_url"] == "https://api.minimaxi.com/anthropic"
    assert model_override["api_mode"] == "anthropic_messages"


def test_empty_row_is_harmless():
    assert _stored_session_runtime_overrides(None) == {}
    assert _stored_session_runtime_overrides({}) == {}
