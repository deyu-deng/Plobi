"""Official plugin: Sub-agents & Delegation (子代理).

Declares the sidebar bottom ``agents`` status item and the ``delegation``
settings section via ``plugin.yaml`` so sub-agent UI and delegation config
follow the plugin toggle.
"""

from __future__ import annotations


def register(ctx) -> None:  # noqa: ARG001 - declarative slot plugin
    """Manifest-driven official plugin; UI slots are declared in plugin.yaml."""
    return
