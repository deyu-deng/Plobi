"""原位置：已搬到 :mod:`providers.runtime.base`（provider-layer 阶段 1）。

bezel 里的腿（``providers/apps/*``）从这里 import ``Provider`` / ``Account`` 等。
转发的是同一个类对象 —— 不是重建一份，否则宿主的 ``isinstance`` 判断会不认
bezel 侧造出来的实例。
"""

from __future__ import annotations

from .._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime.base import (  # noqa: E402,F401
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
]
