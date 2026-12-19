"""Magpie quota relay & multi-account gateway adapter plugin.

Owns Magpie's lifecycle and independent update checks. Its catalog of official
provider plugins (such as WorkBuddy, Trae, ZCode, Cursor, Qoder, etc.) is
sourced dynamically by the host gateway from the local Magpie installation or
the configured ``magpie-community/plugins`` registry endpoint (never hardcoded
here).
"""

from __future__ import annotations

from typing import Any

REGISTRY_REPO = "magpie-community/plugins"
REGISTRY_PATH = "registry.json"


def get_status() -> dict[str, Any]:
    """Return Magpie plugin ownership status (host delegates lifecycle here)."""
    return {
        "owner": "magpie-plugin",
        "running": False,
        "port": 0,
        "baseUrl": "",
        "registryRepo": REGISTRY_REPO,
        "registryPath": REGISTRY_PATH,
    }


def register(ctx: Any) -> None:
    """Register Magpie plugin metadata with Plobi."""
    register_meta = getattr(ctx, "register_metadata", None)
    if callable(register_meta):
        register_meta(
            name="magpie",
            kind="model-provider",
            updatable=True,
            registry_repo=REGISTRY_REPO,
        )
