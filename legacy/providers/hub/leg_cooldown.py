"""``leg_cooldown`` 的执行层真源在 :mod:`providers.runtime.leg_cooldown`（provider-layer 阶段 1）。

本文件只是**同一模块对象**的另一个入口：``sys.modules`` 一换，
``from bezel import leg_cooldown`` 与 ``from providers.runtime import leg_cooldown``
拿到的是同一个模块（阶段 1 初版只做了符号级转发，模块对象仍是两个，阶段 3 统一）。
冷却台账只有一份，bezel 侧写、宿主侧读得到，反过来也一样。
"""

from __future__ import annotations

import sys

from ._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime import leg_cooldown as _impl  # noqa: E402

sys.modules[__name__] = _impl
