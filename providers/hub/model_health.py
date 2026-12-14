"""``model_health`` 的执行层真源在 :mod:`providers.runtime.model_health`（provider-layer 阶段 3）。

本文件只是**同一模块对象**的另一个入口：``sys.modules`` 一换，
``from bezel import model_health`` 与 ``from providers.runtime import model_health`` 拿到的是同一个东西，
台账/状态不会分裂成两份。旧导入路径（含 bezel 内部 ``from . import model_health``、
``from .. import model_health`` 与测试里的 ``from bezel import model_health``）因此零改动可用。
"""

from __future__ import annotations

import sys

from ._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime import model_health as _impl  # noqa: E402

sys.modules[__name__] = _impl
