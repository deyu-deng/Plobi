"""Magpie subscription quota adapter plugin."""

from __future__ import annotations


def register(ctx) -> None:  # noqa: ARG001
    """Bridges Magpie subscription quotas into Plobi's provider registry."""
