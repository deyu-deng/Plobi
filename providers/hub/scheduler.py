"""``scheduler`` 的执行层真源在 :mod:`providers.runtime.scheduler`（provider-layer 阶段 3）。

本文件只是**同一模块对象**的另一个入口：``from .scheduler import Scheduler``
与 ``from providers.runtime.scheduler import Scheduler`` 拿到的是同一个类、
同一份池状态——调度器全局只有一个。
"""

from __future__ import annotations

import sys

from ._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime import scheduler as _impl  # noqa: E402

sys.modules[__name__] = _impl
