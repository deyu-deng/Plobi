"""`cua-driver` — 基于 Cua-Driver 的后台桌面控制官方插件（developer: Plobi）。

职责：
1. 统一管控 `computer_use` 桌面控制能力与纯 GUI 客席（`legs: [gui]`，如 Marvis）的底层驱动；
2. 当用户在插件页禁用 `cua-driver` 时，宿主 `check_computer_use_requirements()` 与
   `gui_driver_ready()` 自动关闭，实现真正的插件化隔离；
3. 注册 `cua-driver` Skill，指导 Agent 以不抢占焦点的方式安全操作桌面应用。
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict

logger = logging.getLogger(__name__)

_PLUGIN_KEY = "cua-driver"
_PLUGIN_DIR = Path(__file__).resolve().parent
_SKILL_PATH = _PLUGIN_DIR / "skills" / "cua-driver" / "SKILL.md"


def is_cua_driver_enabled() -> bool:
    """Return False when `cua-driver` is explicitly disabled in config.yaml."""
    try:
        from plobi_cli.config import load_config_readonly

        cfg = load_config_readonly()
    except Exception:  # noqa: BLE001 - config unreadable should not crash plugin check
        return True
    if not isinstance(cfg, dict):
        return True
    plugins_cfg = cfg.get("plugins")
    disabled = plugins_cfg.get("disabled") if isinstance(plugins_cfg, dict) else None
    if not isinstance(disabled, list):
        return True
    disabled_set = {str(item).strip() for item in disabled if str(item).strip()}
    return _PLUGIN_KEY not in disabled_set


def is_cua_driver_ready() -> bool:
    """Return True iff the `cua-driver` plugin is enabled AND the binary is available."""
    if not is_cua_driver_enabled():
        return False
    try:
        from tools.computer_use.tool import check_computer_use_requirements

        return bool(check_computer_use_requirements())
    except Exception:  # noqa: BLE001
        return False


def status() -> Dict[str, Any]:
    """Structured health summary for settings / diagnostics."""
    enabled = is_cua_driver_enabled()
    if not enabled:
        return {"enabled": False, "ready": False, "reason": "cua-driver 插件已在设置中禁用"}
    try:
        from tools.computer_use.cua_backend import cua_driver_binary_available

        installed = bool(cua_driver_binary_available())
    except Exception:  # noqa: BLE001
        installed = False
    return {
        "enabled": True,
        "installed": installed,
        "ready": installed,
        "reason": "" if installed else "本机未检测到 cua-driver 可执行文件",
    }


def register(ctx) -> None:
    """Register the `cua-driver` Skill into the host plugin context."""
    if _SKILL_PATH.is_file():
        try:
            ctx.register_skill(
                "cua-driver",
                _SKILL_PATH,
                description="规范 Agent 通过 Cua-Driver 后台控制桌面应用与纯 GUI 客席的工作流。",
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("cua-driver plugin failed to register skill: %s", exc)
