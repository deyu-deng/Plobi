"""Derive the desktop-quota source list from the local gateway (裁定 46).

裁定 46 says the list of quota-bearing desktop apps has **one** source of truth —
the gateway itself — and forbids a second copy maintained elsewhere. Until now
``plobi/quota/config.py`` carried exactly such a copy (hardcoded ``antigravity``
/ ``workbuddy`` entries), which is 裁定 46.3 登记为「未落地」的那半件事.

This module replaces that copy: ask the gateway ``GET /v1/models`` and derive one
source per **``provider``**. Two details learned from the live gateway, both
load-bearing:

* Group by the ``provider`` field, **not** by the ``<app>/`` id prefix. The mock
  provider currently serves ``workbuddy/deepseek-chat`` (see
  ``providers/hub/config.yaml``), so prefix-matching reads a fake channel as a real one.
* ``capabilities`` is a *claim about the adapter*, not proof a chat round-trip
  works. A derived source is therefore at best DEGRADED (「存在 ≠ 能用」,
  ``docs/hub/README.md`` 诚实清单).

Three outcomes are kept distinct on purpose — 埋雷清单 R-048 forbids both folding
a fault into "not wired yet" and painting "not wired yet" as a fault:
``OK`` (answered; the list, possibly empty), ``UNREACHABLE`` (no listener),
``REJECTED`` (answered but wrong — bad key, non-200, unparseable body).
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Callable, Optional

#: Local loopback gateways answer instantly; this only bounds a wedged process.
DEFAULT_TIMEOUT = 2.5

#: The gateway's own dev/demo channel — never a spendable quota source.
MOCK_PROVIDER = "mock"


class CatalogState(str, Enum):
    OK = "ok"
    UNREACHABLE = "unreachable"
    REJECTED = "rejected"
    #: ``gateway.enabled: false`` — a choice, not a fault and not an empty list.
    DISABLED = "disabled"


@dataclass(frozen=True)
class GatewayOutcome:
    """One catalog read. ``sources`` is only meaningful when ``state`` is OK."""

    state: CatalogState
    sources: dict[str, dict[str, Any]] = field(default_factory=dict)
    detail: str = ""
    checked_at: float = 0.0
    models_seen: int = 0

    @property
    def answered(self) -> bool:
        """Did the gateway actually reply? Empty-but-answered ≠ unreachable."""
        return self.state is CatalogState.OK

    def as_dict(self) -> dict:
        return {
            "state": self.state.value,
            "detail": self.detail,
            "checked_at": self.checked_at,
            "models_seen": self.models_seen,
            "source_names": sorted(self.sources),
        }


def catalog_url(base_url: str) -> str:
    """Models endpoint for a gateway base URL (which may or may not end in /v1)."""
    base = (base_url or "").rstrip("/")
    if not base:
        return ""
    return f"{base}/models" if base.endswith("/v1") else f"{base}/v1/models"


def _pick_model(entries: list[dict]) -> tuple[str, dict]:
    """Deterministic representative: tool-capable first, then sessionful, then id.

    Ordered by capability rather than by arrival because ``served_models`` is a
    plain list whose order comes from provider config, and a source that silently
    changes model between two catalog reads would move the principal loop's context.
    """
    scored = sorted(
        entries,
        key=lambda e: (
            not (e[1].get("tools") or e[1].get("sessionful")),
            e[0],
        ),
    )
    return scored[0]


def sources_from_catalog(
    payload: Any, *, base_url: str, api_key: str
) -> tuple[dict[str, dict[str, Any]], int]:
    """Group the catalog by ``provider`` into one source dict per app.

    Returns ``(sources, models_seen)`` where ``models_seen`` counts every entry
    including the mock ones — so a caller can tell "gateway serves only mock"
    apart from "gateway serves nothing".
    """
    if isinstance(payload, dict):
        rows = payload.get("data") or payload.get("models") or []
    elif isinstance(payload, list):
        rows = payload
    else:
        rows = []
    grouped: dict[str, list[tuple[str, dict]]] = {}
    #: model id → what that model itself says the user may change (its thinking levels,
    #: its context windows, its output cap). The hub writes it; we only carry it.
    tuning: dict[str, dict[str, Any]] = {}
    #: model id → does *this* model read pictures, as the hub's own row says. Kept
    #: per model because one vendor's roster mixes both kinds; an id that did not
    #: say is absent, which the readers must treat as "unknown", never as "no".
    vision: dict[str, bool] = {}
    # 可用性不由我们再判一遍：目录里每条模型已经带了 `live/selectable` 与各自的 reason
    # （写入方是 `bezel/registry.py:230-232`，判据在 provider 那一侧，如 `workbuddy.py:102`）。
    # 这里只按 provider 汇总，R-108 那一格要用它回答"这条腿现在能不能用"。
    availability: dict[str, dict[str, Any]] = {}
    seen = 0
    for row in rows:
        if isinstance(row, str):
            provider, model_id, caps = "", row, {}
        elif isinstance(row, dict):
            model_id = str(row.get("id") or "")
            provider = str(row.get("provider") or "").strip().lower()
            caps = row.get("capabilities") if isinstance(row.get("capabilities"), dict) else {}
        else:
            continue
        if not model_id:
            continue
        seen += 1
        if not provider or provider == MOCK_PROVIDER:
            continue
        if isinstance(row, dict):
            slot = availability.setdefault(
                provider,
                {"live": False, "selectable": False, "live_reason": "", "unselectable_reason": "", "models": 0},
            )
            slot["models"] += 1
            if row.get("live") is True:
                slot["live"] = True
            if row.get("selectable") is True:
                slot["selectable"] = True
                slot["live_reason"] = str(row.get("live_reason") or "")
                slot["unselectable_reason"] = ""
            elif not slot["selectable"]:
                slot["live_reason"] = str(row.get("live_reason") or slot["live_reason"] or "")
                slot["unselectable_reason"] = str(row.get("unselectable_reason") or "")
        # No fabricated defaults: an adapter that reports no capabilities gets an
        # empty claim dict, which reads as "unknown" downstream rather than "no
        # streaming".
        grouped.setdefault(provider, []).append((model_id, dict(caps)))
        if isinstance(row, dict) and isinstance(row.get("tuning"), dict):
            tuning[model_id] = dict(row["tuning"])
        # The hub answers the picture question per model (`capabilities.vision` on the
        # row). Carrying it here is what lets a leg stop declaring one uniform answer
        # for a whole roster — see `providers/hub/registry.py:_caps_of`.
        if isinstance(caps.get("vision"), bool):
            vision[model_id] = bool(caps["vision"])

    sources: dict[str, dict[str, Any]] = {}
    for provider, entries in grouped.items():
        model, caps = _pick_model(entries)
        sources[provider] = {
            "kind": "bezel",
            "model": model,
            "models": [m for m, _ in sorted(entries, key=lambda e: e[0])],
            "base_url": base_url,
            "api_key": api_key,
            "capabilities": dict(caps),
            "derived": True,
            "availability": dict(availability.get(provider) or {}),
            "model_tuning": {
                m: tuning[m] for m, _ in entries if m in tuning
            },
            "model_vision": {
                m: vision[m] for m, _ in entries if m in vision
            },
        }
    return sources, seen


def fetch_sources(
    base_url: str,
    api_key: str,
    *,
    timeout: float = DEFAULT_TIMEOUT,
    open_url: Optional[Callable[[urllib.request.Request, float], Any]] = None,
) -> GatewayOutcome:
    """Read the gateway catalog once. Never raises — an unreadable gateway is data.

    ``open_url`` is the test seam (``(request, timeout) -> context manager``).
    """
    now = time.time()
    url = catalog_url(base_url)
    if not url:
        return GatewayOutcome(
            CatalogState.UNREACHABLE, {}, "no gateway base_url configured", now
        )

    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    # The gateway key is a local shared secret, not a per-user credential; the
    # loopback hub is deliberately key-optional (裁定 46.1), so send it only
    # when one is actually configured.
    if api_key:
        request.add_header("Authorization", f"Bearer {api_key}")

    try:
        if open_url is not None:
            response = open_url(request, timeout)
        else:
            from plobi_cli.urllib_security import open_credentialed_url

            response = open_credentialed_url(request, timeout=timeout)
        with response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        code = getattr(exc, "code", "?")
        reason = "gateway rejected the key" if code in (401, 403) else f"HTTP {code}"
        return GatewayOutcome(CatalogState.REJECTED, {}, f"{url} {reason}", now)
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        return GatewayOutcome(
            CatalogState.UNREACHABLE, {}, f"{url} unreachable ({exc})", now
        )
    except (ValueError, UnicodeDecodeError) as exc:
        return GatewayOutcome(CatalogState.REJECTED, {}, f"{url} bad JSON ({exc})", now)

    sources, seen = sources_from_catalog(payload, base_url=base_url, api_key=api_key)
    return GatewayOutcome(
        CatalogState.OK,
        sources,
        f"{url} answered with {seen} models, {len(sources)} quota app(s)",
        now,
        seen,
    )


#: The picker builds this payload on every open; the hub is a loopback process whose
#: catalog only moves when a leg refreshes, so one read per half-minute is plenty.
_TUNING_TTL = 30.0
_TUNING_CACHE: dict[str, tuple[float, dict[str, dict[str, Any]]]] = {}


def catalog_tuning(
    base_url: str,
    api_key: str = "",
    *,
    open_url: Optional[Callable[[urllib.request.Request, float], Any]] = None,
) -> dict[str, dict[str, Any]]:
    """`{model id: what that model lets the user change}` for the whole hub catalog.

    The numbers come from each vendor's own model list — a thinking level the vendor
    does not sell never appears here, and neither does a context window it does not
    offer. An unreachable hub answers `{}`: the picker then keeps the generic controls
    it had before, because "we could not ask" is not "there is nothing to choose".
    ``open_url`` is the test seam, same as :func:`fetch_sources`.
    """
    url = (base_url or "").strip()
    if not url:
        return {}
    now = time.time()
    if open_url is None:
        hit = _TUNING_CACHE.get(url)
        if hit and now - hit[0] < _TUNING_TTL:
            return hit[1]

    merged: dict[str, dict[str, Any]] = {}
    outcome = fetch_sources(url, api_key, open_url=open_url)
    if outcome.answered:
        for source in outcome.sources.values():
            for model_id, knobs in (source.get("model_tuning") or {}).items():
                merged[str(model_id)] = knobs
    if open_url is None:
        _TUNING_CACHE[url] = (now, merged)
    return merged


_VISION_TTL = 30.0
_VISION_CACHE: dict[str, tuple[float, dict[str, bool]]] = {}


def catalog_vision(
    base_url: str,
    api_key: str = "",
    *,
    open_url: Optional[Callable[[urllib.request.Request, float], Any]] = None,
) -> dict[str, bool]:
    """`{model id: does this model read pictures}` for the whole hub catalog.

    The one place that knows the answer for a fleet of models is the fleet's own
    roster: every row carries `capabilities`, written by the leg that serves it
    (`providers/hub/providers/base.py:capabilities_for`). Reading it here keeps the
    runtime from having to be told by hand in `config.yaml` which of a vendor's
    models take pictures — that file is the user's override, not the fact.

    An id missing from the map means the hub did not say; callers must treat it as
    unknown and fall through to whatever they did before. An unreachable hub
    answers `{}` for the same reason: "we could not ask" is not "no".
    """
    url = (base_url or "").strip()
    if not url:
        return {}
    now = time.time()
    if open_url is None:
        hit = _VISION_CACHE.get(url)
        if hit and now - hit[0] < _VISION_TTL:
            return hit[1]

    merged: dict[str, bool] = {}
    outcome = fetch_sources(url, api_key, open_url=open_url)
    if outcome.answered:
        for source in outcome.sources.values():
            for model_id, can_see in (source.get("model_vision") or {}).items():
                merged[str(model_id)] = bool(can_see)
    if open_url is None:
        _VISION_CACHE[url] = (now, merged)
    return merged
