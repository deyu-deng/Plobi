"""把宿主根（含 ``providers/runtime/`` 的那一层）放上 ``sys.path``。

为什么需要：bezel 有两种被拉起的姿势 —— 打包后由宿主 import，或者开发态在
``bezel/`` 目录里 ``python -m providers.hub start``。后者的 ``sys.path[0]`` 是 ``bezel/``，
够不到 ``providers.runtime``。转发层（``providers/hub/leg_cooldown.py``、
``providers/hub/providers/base.py``）必须两种姿势下都能拿到**同一份**实现，
否则冷却台账会被写进两个进程级副本，界面显示和真实状态就会分家 —— 这正是
「开关亮就要能用」这条红线的反面。

锚点必须用 ``providers/runtime/__init__.py``，不能只用 ``providers/__init__.py``：
bezel 内层自己也有一个 ``providers`` 包（``providers/hub/providers/``），只找
``providers/__init__.py`` 会命中它，拿到一个没有 ``runtime`` 的包，随后
``ModuleNotFoundError: No module named 'providers.runtime'`` —— 2026-12-12 踩过。

只做一次，幂等。
"""

from __future__ import annotations

import os
import sys

from pathlib import Path

_ENSURED = False


def _host_root() -> Path | None:
    """哪个目录是宿主根：它下面要有 ``providers/runtime/__init__.py``。"""
    for parent in Path(__file__).resolve().parents:
        if (parent / "providers" / "runtime" / "__init__.py").is_file():
            return parent
    return None


def _drop_shadowing_providers(root: str) -> None:
    """``sys.modules`` 里若已有一个不来自宿主根的 ``providers``，清掉它。

    只清「指向别处」的那个：宿主自己正常 import 的永远不会被误删。
    """
    module = sys.modules.get("providers")
    if module is None:
        return
    where = getattr(module, "__file__", "") or ""
    if not where:
        return
    if os.path.abspath(where).startswith(os.path.abspath(root) + os.sep):
        return
    for name in [n for n in list(sys.modules) if n == "providers" or n.startswith("providers.")]:
        del sys.modules[name]


def ensure_host_on_path() -> None:
    """确保 ``import providers.runtime`` 可用；已经可用时什么都不做。"""
    global _ENSURED
    if _ENSURED:
        return

    root = _host_root()
    if root is not None:
        entry = str(root)
        if entry not in sys.path:
            sys.path.insert(0, entry)
        _drop_shadowing_providers(entry)

    _ENSURED = True
