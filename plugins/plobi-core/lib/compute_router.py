"""Compute routing: HID primary, bezel bypass.

路由表有**两个出处**，形状一样：

* 本文件的 :data:`BASE_RULES` —— 不随插件装删变化的那几条（marvis / browser /
  antigravity / workbuddy / master）；
* ``plugins/guests/<id>/plugin.yaml`` 里的 ``route:`` 段 —— 一家外部软件装成
  **客席插件**之后自己声明"先走哪条腿、不行退到哪条"。

⇒ 给一家新软件补路由 = 写它的客席插件，**不回来改这个文件**。
Cursor 就是这么搬走的（12-12）：它的那条 ``hid / bezel`` 现在只有插件在说，
本文件里已经没影了。

⚠️ 插件声明读不出来时**照实报错**，不许"读不到就当没这家"——
少一条路由意味着那一家会被当成 unknown surface 走默认腿，那是假绿。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Dict, Optional

logger = logging.getLogger(__name__)


@dataclass
class RouteDecision:
    surface: str
    path: str  # hid | bezel | local | blocked
    reason: str
    fallback: Optional[str] = None


#: 不随插件装删变化的那几条。**一条软件一个出处**：插件声明过的不要再回来加。
BASE_RULES: Dict[str, RouteDecision] = {
    "marvis": RouteDecision(
        surface="marvis",
        path="hid",
        reason="Marvis is closed-source GUI; HID is the only path",
        fallback=None,
    ),
    "antigravity": RouteDecision(
        surface="antigravity",
        path="bezel",
        reason="Protocol-adapted via bezel (OpenDesign-style); not HID primary",
        fallback="hid",
    ),
    "browser": RouteDecision(
        surface="browser",
        path="hid",
        reason="Browser free tiers via GUI automation",
        fallback=None,
    ),
    "workbuddy": RouteDecision(
        surface="workbuddy",
        path="bezel",
        reason="Desktop quota via bezel when available",
        fallback="hid",
    ),
    "master": RouteDecision(
        surface="master",
        path="local",
        reason="Master uses paid API — never free-tier GUI",
        fallback=None,
    ),
}

_rules_cache: Optional[Dict[str, RouteDecision]] = None


def guest_rules() -> Dict[str, RouteDecision]:
    """客席插件声明过的路由（``plugins/guests/<id>/plugin.yaml`` 的 ``route:`` 段）。"""
    try:
        from agent import guest_plugins
    except Exception as exc:  # noqa: BLE001
        # 宿主包不在（插件被单独 import）⇒ 这一层没有插件可读，照实说。
        logger.error("客席插件读不到，这层只能用内置那几条路由：%s", exc)
        return {}
    try:
        return {
            surface: RouteDecision(surface=surface, **decision)
            for surface, decision in guest_plugins.guest_route_table().items()
        }
    except Exception as exc:  # noqa: BLE001
        logger.error("客席插件声明的路由读不出来：%s", exc)
        return {}


def route_table() -> Dict[str, RouteDecision]:
    """内置那几条 ＋ 客席插件声明的那几条（后者覆盖前者），只算一次。"""
    global _rules_cache
    if _rules_cache is None:
        _rules_cache = {**BASE_RULES, **guest_rules()}
    return _rules_cache


def forget_route_table() -> None:
    """插件被启停之后调一下：下次 ``route_table()`` 按新声明重算。

    不清这一格就等于"插件页关了、路由还照着旧表走"。
    """
    global _rules_cache
    _rules_cache = None


class ComputeRouter:
    """Map intent/surface → execution path."""

    RULES = BASE_RULES

    def route(self, surface: str, *, prefer: Optional[str] = None) -> RouteDecision:
        rules = route_table()
        key = (surface or "").strip().lower()
        if prefer in {"hid", "bezel", "local"}:
            base = rules.get(key) or RouteDecision(key or "unknown", prefer, "explicit prefer")
            return RouteDecision(
                surface=base.surface,
                path=prefer,
                reason=f"explicit prefer={prefer}; default would be {base.path}",
                fallback=base.fallback,
            )
        if key in rules:
            return rules[key]
        return RouteDecision(
            surface=key or "unknown",
            path="hid",
            reason="unknown surface — default HID worker",
            fallback="bezel",
        )

    def table(self) -> dict:
        return {
            k: {"path": v.path, "reason": v.reason, "fallback": v.fallback}
            for k, v in route_table().items()
        }
