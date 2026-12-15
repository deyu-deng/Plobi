"""Source collector plugin: wechat (plugin-distributed chatlog, on-demand cadence)."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Optional

PLUGIN_DIR = Path(__file__).resolve().parent


def resolve_chatlog_binary() -> Optional[Path]:
    """Return the plugin-distributed chatlog binary inside this plugin directory, if present."""
    names = ("chatlog.exe", "chatlog") if sys.platform == "win32" else ("chatlog", "chatlog.exe")
    bin_dir = PLUGIN_DIR / "bin"
    for name in names:
        candidate = bin_dir / name
        if candidate.is_file():
            return candidate
    return None


def register(ctx) -> None:  # noqa: ARG001
    """On-demand WeChat collection is triggered by the top-level cadence scheduler via plobi.collectors.chatlog."""
