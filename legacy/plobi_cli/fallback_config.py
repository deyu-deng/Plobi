"""Helpers for reading the effective fallback provider chain from config."""

from __future__ import annotations

from typing import Any


def _normalized_base_url(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip().rstrip("/")


def _iter_fallback_entries(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, dict):
        candidates = [raw]
    elif isinstance(raw, list):
        candidates = raw
    else:
        return []

    entries: list[dict[str, Any]] = []
    for entry in candidates:
        if not isinstance(entry, dict):
            continue
        provider = str(entry.get("provider") or "").strip()
        model = str(entry.get("model") or "").strip()
        if not provider or not model:
            continue

        normalized = dict(entry)
        normalized["provider"] = provider
        normalized["model"] = model

        base_url = _normalized_base_url(entry.get("base_url"))
        if base_url:
            normalized["base_url"] = base_url

        entries.append(normalized)
    return entries


def _entry_identity(entry: dict[str, Any]) -> tuple[str, str, str]:
    return (
        str(entry.get("provider") or "").strip().lower(),
        str(entry.get("model") or "").strip().lower(),
        _normalized_base_url(entry.get("base_url")).lower(),
    )


def get_fallback_chain(config: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Return the effective fallback chain merged across old and new config keys.

    ``fallback_providers`` remains the primary source of truth and keeps its
    order. Legacy ``fallback_model`` entries are appended afterwards unless
    they target the same provider/model/base_url route as an earlier entry.
    The returned list always contains fresh dict copies.
    """

    config = config or {}
    chain: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()

    for key in ("fallback_providers", "fallback_model"):
        for entry in _iter_fallback_entries(config.get(key)):
            identity = _entry_identity(entry)
            if identity in seen:
                continue
            seen.add(identity)
            chain.append(entry)

    return chain


def resolve_effective_fallback_chain(
    config: dict[str, Any] | None,
    *,
    primary_provider: str = "",
    primary_model: str = "",
    primary_base_url: str = "",
) -> list[dict[str, Any]]:
    """Return the explicit fallback chain plus optional auto-discovered ready providers.

    1. Explicit ``fallback_providers`` (and legacy ``fallback_model``) always come
       first in user-configured priority order.
    2. When ``agent.auto_fallback_providers`` is enabled (default ``True``),
       ready providers across all three equal provider types (OAuth account,
       API key, subscription quota) are appended as automatic failover targets
       so quota/rate-limit exhaustion continues on another ready provider
       instead of failing silently.
    """

    config = config or {}
    chain = get_fallback_chain(config)
    seen: set[tuple[str, str, str]] = {_entry_identity(entry) for entry in chain}

    p_prov = str(primary_provider or "").strip().lower()
    p_model = str(primary_model or "").strip().lower()
    p_base = _normalized_base_url(primary_base_url).lower()
    if p_prov and p_model:
        seen.add((p_prov, p_model, p_base))

    agent_cfg = config.get("agent") if isinstance(config.get("agent"), dict) else {}
    if agent_cfg.get("auto_fallback_providers", True) is False:
        return chain

    try:
        from plobi_cli.inventory import build_models_payload, load_picker_context

        payload = build_models_payload(
            load_picker_context(),
            explicit_only=False,
            include_unconfigured=False,
            picker_hints=False,
            canonical_order=True,
            pricing=False,
            capabilities=False,
            refresh=False,
            probe_custom_providers=False,
            probe_current_custom_provider=False,
        )
        for row in payload.get("providers") or []:
            if not isinstance(row, dict):
                continue
            if row.get("selectable") is False or row.get("authenticated") is False:
                continue
            slug = str(row.get("slug") or "").strip()
            if not slug or slug.lower() == "moa":
                continue
            if p_prov and slug.lower() == p_prov:
                continue
            models = [str(m).strip() for m in (row.get("models") or []) if str(m).strip()]
            if not models:
                continue
            candidate_model = str(row.get("default_model") or models[0]).strip() or models[0]
            entry = {"provider": slug, "model": candidate_model}
            identity = _entry_identity(entry)
            if identity in seen:
                continue
            seen.add(identity)
            chain.append(entry)
    except Exception:
        pass

    return chain
