"""``tokens.manager`` 的真源在 :mod:`providers.runtime.tokens.manager`（provider-layer 阶段 3）。

本文件只是**同一模块对象**的另一个入口：``sys.modules`` 一换，
``from .tokens.manager import ...`` 与 ``from providers.runtime.tokens.manager import ...``
拿到的是同一个模块——凭据仓、令牌管理器、桌面凭据读取器全局各只有一份。
"""

from __future__ import annotations

import sys

from .._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime.tokens import manager as _impl  # noqa: E402

sys.modules[__name__] = _impl
