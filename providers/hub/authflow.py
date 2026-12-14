"""转发层：真源已搬到 :mod:`providers.runtime.authflow`（provider-layer 阶段 3b）。

它原来的两个依赖 —— ``login_ledger`` 与 ``registry`` 的 ``ADAPTED_APPS`` /
``detect_installed`` / ``spec_for`` —— 现在都在 ``providers/runtime/`` 里了，
所以这次搬迁的 import 一行都不用改，只要把模块对象换过去。

留着这个名字是为了阶段 5 之前那批 ``from .authflow import …`` 的老引用。
"""

from __future__ import annotations

import sys

from ._hostpath import ensure_host_on_path

ensure_host_on_path()

from providers.runtime import authflow as _impl  # noqa: E402

sys.modules[__name__] = _impl
