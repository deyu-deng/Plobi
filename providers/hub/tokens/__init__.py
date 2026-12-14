"""``tokens`` 包的真源在 :mod:`providers.runtime.tokens`（provider-layer 阶段 3）。

旧位置保留为**同一个包对象**的入口：``sys.modules`` 一换，
``from bezel.tokens import manager`` 与 ``from providers.runtime.tokens import manager``
拿到的是同一个模块——凭据仓、令牌管理器、桌面凭据读取器全局各只有一份。

子模块必须在这里**显式预注册**：包对象换成宿主包后，``__path__`` 也指向宿主目录，
若 ``bezel.tokens.manager`` 不在 ``sys.modules`` 里，Python 会拿同一份源码按旧名
重新加载，``from ..base import ...`` 就会被解析成 ``bezel.base`` 而炸（阶段 3 踩过）。
"""

from __future__ import annotations

import sys

from .._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime import tokens as _impl  # noqa: E402

for _sub in ("vault", "desktop_stores", "manager"):
    sys.modules[f"{__name__}.{_sub}"] = getattr(_impl, _sub)

sys.modules[__name__] = _impl
