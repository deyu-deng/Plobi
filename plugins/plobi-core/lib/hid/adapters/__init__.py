"""HID surface 适配器名册。

名册有两个出处：

* 本文件的 :data:`BASE_ADAPTERS` —— 不随插件装删变化的（marvis / browser）；
* ``plugins/guests/<id>/plugin.yaml`` 的 ``hid_surface`` ＋ ``hid_adapter`` 两格 ——
  一家外部软件装成**客席插件**之后自己声明"我在 HID 这层叫什么、用哪个类"。

⇒ 给一家新软件补 HID = 写它的客席插件（另加一个 ``<surface>.py`` 类），
**不回来改这个文件**。Cursor 就是这么搬出去的（12-12）。

``hid_adapter`` 的写法是 ``"模块:类名"``，模块名相对本包解析
（``cursor:CursorAdapter`` → ``.cursor.CursorAdapter``），也容得下全路径写法。
"""

from __future__ import annotations

import importlib
import logging
from typing import Dict, Type

from .base import SurfaceAdapter
from .browser import BrowserAdapter
from .marvis import MarvisAdapter

logger = logging.getLogger(__name__)

#: 不随插件装删变化的那几条。
BASE_ADAPTERS: Dict[str, Type[SurfaceAdapter]] = {
    "marvis": MarvisAdapter,
    "browser": BrowserAdapter,
}

_adapters_cache: Dict[str, Type[SurfaceAdapter]] | None = None


def _import_adapter(spec: str) -> Type[SurfaceAdapter]:
    module_name, _, attr = spec.partition(":")
    if not module_name or not attr:
        raise ValueError(f"hid_adapter 得写成 '模块:类名'，读到 {spec!r}")
    last_error: Exception | None = None
    for candidate in (f".{module_name}", module_name):
        try:
            module = importlib.import_module(candidate, __package__)
        except ImportError as exc:
            last_error = exc
            continue
        try:
            return getattr(module, attr)
        except AttributeError as exc:
            raise ValueError(f"hid_adapter {spec!r} 里没有 {attr!r}") from exc
    raise ValueError(f"hid_adapter {spec!r} 的模块 import 不进来：{last_error}")


def guest_adapters() -> Dict[str, Type[SurfaceAdapter]]:
    """客席插件声明过的适配器。读不出来的**照实报错**，不许静默少一家。"""
    try:
        from agent import guest_plugins
    except Exception as exc:  # noqa: BLE001 - 插件被单独 import 时没有宿主包
        logger.error("客席插件读不到，这层只能用内置那两个 surface：%s", exc)
        return {}

    table: Dict[str, Type[SurfaceAdapter]] = {}
    try:
        declared = guest_plugins.guest_hid_adapters()
    except Exception as exc:  # noqa: BLE001
        logger.error("客席插件声明的 HID surface 读不出来：%s", exc)
        return {}
    for surface, spec in declared.items():
        try:
            table[surface] = _import_adapter(spec)
        except Exception as exc:  # noqa: BLE001
            logger.error("客席 %s 声明的 HID 适配器用不了（%s），这一家先不接 HID", surface, exc)
    return table


def adapters() -> Dict[str, Type[SurfaceAdapter]]:
    """内置那两个 ＋ 客席插件声明的那几个，只算一次。"""
    global _adapters_cache
    if _adapters_cache is None:
        _adapters_cache = {**BASE_ADAPTERS, **guest_adapters()}
    return _adapters_cache


def forget_adapters() -> None:
    """插件被启停之后调一下：下次 :func:`adapters` 按新声明重算。

    不清这一格，关掉的那一家还会被 HID worker 拿出来用——开关就等于只关了界面。
    """
    global _adapters_cache
    _adapters_cache = None


def get_adapter(surface: str) -> SurfaceAdapter:
    key = (surface or "marvis").strip().lower()
    cls = adapters().get(key)
    if cls is None:
        raise ValueError(f"Unknown HID surface: {surface!r}. Known: {sorted(adapters())}")
    return cls()


def list_surfaces() -> list[str]:
    return sorted(adapters())
