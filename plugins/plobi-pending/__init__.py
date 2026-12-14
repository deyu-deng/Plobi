"""Official plugin: Pending Inbox (待放行).

Declares the chat-card top-right ``pending`` slot via ``plugin.yaml`` so users
can toggle the pending approval inbox on or off like any other official plugin.
"""

from __future__ import annotations


def register(ctx) -> None:  # noqa: ARG001 - declarative slot plugin
    """Manifest-driven official plugin; UI slots are declared in plugin.yaml."""
    return
