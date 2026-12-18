"""腿的**组合根**：装腿、然后把宿主 registry 整个换上来。

provider-layer 阶段 2b 之后，执行层真源在 :mod:`providers.runtime.registry`，
它不认识任何一条具体腿——表在 :mod:`providers.runtime.legs`，空着等装。
装表这件事留在 bezel：9 条腿 + ``mock`` 的实现还在 ``providers/hub/providers/apps``，
阶段 5 摘壳时这份清单改由插件系统声明，本文件跟着消失。

两个不动的东西：
- ``from .registry import Registry, PROVIDER_CLASSES`` 的老写法一行不用改；
  ``PROVIDER_CLASSES`` 拿到的是 legs 里**同一个 dict**，注册即时可见。
- 装腿放在换模块对象**之前**，所以任何 ``import bezel.registry`` 都自带全套腿。
"""

from __future__ import annotations

import sys

from ._hostpath import ensure_host_on_path

ensure_host_on_path()

from .providers.acp import AcpProvider                                  # noqa: E402
from .providers.apps.antigravity import AntigravityCliProvider          # noqa: E402
from .providers.apps.claude_code import ClaudeCodeCliProvider           # noqa: E402
from .providers.apps.codex import CodexCliProvider                      # noqa: E402
from .providers.apps.cursor import CursorProvider                       # noqa: E402
from .providers.apps.magpie import MagpieProvider, MagpieProviderLeg    # noqa: E402
from .providers.apps.marvis import MarvisCliProvider, MarvisGuiProvider  # noqa: E402
from .providers.apps.opencode import OpenCodeCliProvider                # noqa: E402
from .providers.mock import MockProvider                                # noqa: E402

from providers.runtime.legs import (                                    # noqa: E402
    register_leg,
    register_part,
    register_transport,
)

# transport：``transport: acp`` 的开关落到这个类上，不是一条可选腿。
register_transport("acp", AcpProvider)

# 内部构件：magpie 展开子腿时用。
register_part("magpie_leg", MagpieProviderLeg)

# 可选腿清单。11-20 那条注释仍然成立：退场的九条自研腿不留在这里，
# 它们的活全在 magpie 的 provider 列表里；``antigravity_cli`` 与 ``opencode_cli``
# 是另一条仍在用的 CLI 通道，留着。
_LEGS = {
    "cursor": CursorProvider,
    "antigravity_cli": AntigravityCliProvider,
    "codex_cli": CodexCliProvider,
    "claude_code_cli": ClaudeCodeCliProvider,
    "opencode_cli": OpenCodeCliProvider,
    "marvis_cli": MarvisCliProvider,
    "marvis_gui": MarvisGuiProvider,
    "magpie": MagpieProvider,
    "mock": MockProvider,
}

for _name, _cls in _LEGS.items():
    register_leg(_name, _cls)

from providers.runtime import registry as _impl  # noqa: E402

sys.modules[__name__] = _impl
