"""Provider 执行层（provider-layer 阶段 1）。

这里回答的是「怎么跟这家 provider 说话」——凭据、腿、冷却、请求构造。
「这家 provider 是什么」（名字、端点、模型、分组）在上一层 :mod:`providers`。

搬迁来源：``providers/hub/providers/base.py`` 与 ``providers/hub/leg_cooldown.py``。
两个旧位置现在是转发层，``from bezel.providers.base import Provider`` 拿到的是
同一个类对象，不是副本 —— 否则 isinstance 与冷却状态会各说各话。
"""

from __future__ import annotations

from . import leg_cooldown
from .base import (
    Account,
    AccountState,
    Capabilities,
    Credential,
    Provider,
    UpstreamError,
)

__all__ = [
    "Account",
    "AccountState",
    "Capabilities",
    "Credential",
    "Provider",
    "UpstreamError",
    "leg_cooldown",
]
from . import login_ledger, model_health  # noqa: E402
