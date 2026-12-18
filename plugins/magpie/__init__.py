"""Magpie subscription quota & multi-account gateway adapter plugin.

Owns Magpie's lifecycle, independent update checks, and its catalog of
community/official adapter plugins (e.g. ``model-providers/marvis``) so the
Tauri host shell does not hardcode Magpie-specific IPC logic.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class MagpieAdapterSpec:
    """Descriptor for an adapter plugin managed inside Magpie's detail page."""

    id: str
    plugin_key: str
    display_name: str
    description: str
    install_ref: str
    source_repo: str = ""
    community: bool = False


MAGPIE_ADAPTERS: tuple[MagpieAdapterSpec, ...] = (
    MagpieAdapterSpec(
        id="marvis",
        plugin_key="model-providers/marvis",
        display_name="Marvis (Magpie Bridge)",
        description="Reuse local Marvis quota via community Magpie bridge (MYCF711/magpie-marvis).",
        install_ref="official:model-providers/marvis",
        source_repo="MYCF711/magpie-marvis",
        community=True,
    ),
)


def list_adapters() -> list[dict[str, Any]]:
    """Return Magpie's known adapter plugins as JSON-serializable dicts."""
    return [
        {
            "id": spec.id,
            "plugin_key": spec.plugin_key,
            "display_name": spec.display_name,
            "description": spec.description,
            "install_ref": spec.install_ref,
            "source_repo": spec.source_repo,
            "community": spec.community,
        }
        for spec in MAGPIE_ADAPTERS
    ]


def get_status() -> dict[str, Any]:
    """Return Magpie plugin ownership status (host delegates lifecycle here)."""
    return {
        "owner": "magpie-plugin",
        "running": False,
        "port": 0,
        "baseUrl": "",
        "adapters": list_adapters(),
    }


def register(ctx: Any) -> None:
    """Register Magpie plugin metadata and adapter catalog with Plobi."""
    # Some minimal test/loader contexts only expose a subset of helper methods.
    register_meta = getattr(ctx, "register_metadata", None)
    if callable(register_meta):
        register_meta(
            name="magpie",
            kind="model-provider",
            updatable=True,
            adapters=list_adapters(),
        )
