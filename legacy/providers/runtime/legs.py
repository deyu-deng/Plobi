"""腿注册表：``PROVIDER_CLASSES`` 的唯一真源（provider-layer 阶段 2b）。

搬 `registry.py` 时撞上的反向依赖就是这个字典——`Registry.build()` 要按名字取腿类，
但那 9 条腿 + ``mock`` 的实现还住在 :mod:`bezel.bezel.providers.apps`，宿主包去 import
它们就是把寄生关系写进宿主。于是把「表」和「装表的人」拆开：

- 表在这里，宿主侧只认 ``register_leg()``，自己一条腿都不认识；
- 装表的是组合根（此刻是 :mod:`bezel.bezel.registry`，阶段 5 之后是插件系统）。

``PROVIDER_CLASSES`` 是**同一个 dict 对象**在宿主与组合根之间共享——不是快照，
注册之后立刻可见，`bezel.registry.PROVIDER_CLASSES` 与
`providers.runtime.legs.PROVIDER_CLASSES` 是同一个箱子。
"""

from __future__ import annotations

import logging

from .base import Provider

log = logging.getLogger(__name__)

#: 腿名 -> Provider 子类。注册即写入，全进程一份。
PROVIDER_CLASSES: dict[str, type[Provider]] = {}

#: transport 名 -> Provider 子类。目前只有 ``acp``；与上面分开，
#: 免得 ``acp`` 混进「可选腿清单」被当成一条可启用的产品通道。
_TRANSPORTS: dict[str, type[Provider]] = {}


def register_leg(name: str, cls: type[Provider], *, overwrite: bool = True) -> None:
    """登记一条腿。``overwrite=False`` 时保留先到的那条（插件系统显式抢占用）。"""
    if not overwrite and name in PROVIDER_CLASSES:
        return
    PROVIDER_CLASSES[name] = cls


def register_transport(name: str, cls: type[Provider], *, overwrite: bool = True) -> None:
    """登记一个 transport 实现（``acp`` 这类「能把我们的工具塞进去」的通道）。"""
    if not overwrite and name in _TRANSPORTS:
        return
    _TRANSPORTS[name] = cls


#: 内部构件表：不属于「可选腿」、但 ``Registry`` 要造出来的东西
#: （眼下只有 magpie 的子腿 ``MagpieProviderLeg``）。塞进 ``PROVIDER_CLASSES``
#: 会让它混进可选腿清单，所以单开一张。
_PARTS: dict[str, object] = {}


def register_part(name: str, obj: object, *, overwrite: bool = True) -> None:
    if not overwrite and name in _PARTS:
        return
    _PARTS[name] = obj


def part(name: str):
    return _PARTS.get(name)


def leg_class(name: str) -> type[Provider] | None:
    return PROVIDER_CLASSES.get(name)


def transport_class(name: str) -> type[Provider] | None:
    """先找 transport 表，再回落到腿表——``transport: cursor`` 这种写法也认。"""
    return _TRANSPORTS.get(name) or PROVIDER_CLASSES.get(name)


def leg_names() -> tuple[str, ...]:
    return tuple(PROVIDER_CLASSES)


def clear() -> None:
    """测试专用：把三张表清空，让组合根重新装一遍。"""
    PROVIDER_CLASSES.clear()
    _TRANSPORTS.clear()
    _PARTS.clear()
