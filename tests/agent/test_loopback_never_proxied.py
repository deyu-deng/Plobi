"""2026-12-01: our own gateway must never be reached through an exit.

The backend gateway listens on ``127.0.0.1:8000`` and the agent talks to it
through the same client stack as any remote model.  A catch-all node rule
answered for that loopback call, the request left for a node in another country,
and every model call came back as ``HTTP 502`` with an empty body while the
gateway's own log showed no request at all.

Four layers have to agree that loopback is not a routing decision.  Each gets a
test here, so the next refactor cannot quietly restore the other three answers.
"""

from __future__ import annotations

import httpx
import pytest
import yaml

from agent.egress import rules as egress
from agent.egress.env_projection import apply_egress_env
from agent.egress.mihomo_config import compile_config
from agent.process_bootstrap import _get_proxy_for_base_url, build_keepalive_http_client

_GATEWAY = "http://127.0.0.1:8000/v1"
_FAR = "http://far.test:8080"
_ENV_KEYS = (
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "all_proxy",
    "no_proxy",
)


_REAL_LOAD_TABLE = egress.load_table


def _catch_all_table() -> egress.Table:
    """Exactly the shape that broke: one exit for everything, no exceptions."""
    return _REAL_LOAD_TABLE(
        config={
            "network": {
                "egress": {
                    "proxies": {"far": {"url": _FAR}},
                    "rules": [{"match": "*", "via": "proxy:far"}],
                }
            }
        }
    )


@pytest.fixture()
def system_proxy(monkeypatch):
    """A machine-level proxy, which knows nothing about our own listeners."""
    for key in _ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:7890")


def test_the_table_cannot_send_loopback_through_an_exit():
    table = _catch_all_table()
    for host in ("127.0.0.1", "127.0.0.53", "localhost", "::1"):
        decision = egress.decide(table, host)
        assert decision.proxy_url is None, host
        assert decision.rule.via == egress.DIRECT, host
    # The table still owns every address that is not this machine.
    assert egress.decide(table, "api.example.com").proxy_url == _FAR


def test_the_engine_config_pins_loopback_ahead_of_every_user_rule():
    doc = yaml.safe_load(compile_config(_catch_all_table(), mixed_port=7899))
    assert doc["rules"][:2] == [
        "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
        "IP-CIDR6,::1/128,DIRECT,no-resolve",
    ]
    assert doc["rules"][-1] == "MATCH,far"


def test_a_table_that_already_lists_loopback_does_not_compile_it_twice():
    """The runtime config carries the 2026-12-01 hotfix lines; the built-in ones
    already answer, so the user copy must not show up a second time."""
    table = _REAL_LOAD_TABLE(
        config={
            "network": {
                "egress": {
                    "proxies": {"far": {"url": _FAR}},
                    "rules": [
                        {"match": "127.0.0.0/8", "via": "direct"},
                        {"match": "::1/128", "via": "direct"},
                        {"match": "*", "via": "proxy:far"},
                    ],
                }
            }
        }
    )
    doc = yaml.safe_load(compile_config(table, mixed_port=7899))
    assert doc["rules"] == [
        "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
        "IP-CIDR6,::1/128,DIRECT,no-resolve",
        "MATCH,far",
    ]


def test_a_child_process_is_told_to_bypass_loopback():
    env: dict[str, str] = {}
    apply_egress_env(env, _catch_all_table())
    bypass = env["NO_PROXY"].split(",")
    for name in ("127.0.0.1", "localhost", "::1"):
        assert name in bypass


def test_the_agent_client_does_not_proxy_our_own_gateway(monkeypatch, system_proxy):
    monkeypatch.setattr(egress, "load_table", _catch_all_table)
    assert _get_proxy_for_base_url(_GATEWAY) is None
    assert _get_proxy_for_base_url("https://api.openai.com/v1") == _FAR


def test_the_loopback_client_ignores_env_and_system_proxy(monkeypatch, system_proxy):
    monkeypatch.setattr(egress, "load_table", _catch_all_table)
    client = build_keepalive_http_client(_GATEWAY)
    assert isinstance(client, httpx.Client)
    try:
        assert client._trust_env is False
        pools = [
            type(getattr(mount, "_pool", None)).__name__
            for mount in client._mounts.values()
        ]
        assert "HTTPProxy" not in pools
    finally:
        client.close()
