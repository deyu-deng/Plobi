"""名册真源的位置，由宿主回答。

方向只有一条：**下游问宿主，宿主不问下游**。bezel 的 magpie 腿要读这张表时走
:func:`magpie_roster_path`，而不是自己再 ``Path(__file__).with_name("providers.yaml")``
——后者把真源钉在执行层里，摘壳的时候还得再改一遍。

路径本身也不是随便定的：``providers/apps/magpie/`` 就是摘壳后 magpie 腿的终点，
数据先到、实现后到，搬一次就够。
"""

from __future__ import annotations

from pathlib import Path

_PKG_DIR = Path(__file__).resolve().parent

#: 宿主里的真源。生成链（``scripts/gen_hub_software.py``）和测试都读它。
MAGPIE_ROSTER = _PKG_DIR / "apps" / "magpie" / "providers.yaml"

def magpie_roster_path() -> Path:
    """magpie 名册的路径，只有宿主这一个真源。

    阶段 5 删壳后老位置的退路已随之消失（壳里那份 ``providers.yaml`` 在阶段 2a 就
    删掉了，留一条指向空路径的退路只会把「文件漏拷」伪装成「另一个位置还在」）。
    这里继续不抛异常是**故意**的：调用方在模块级取这个值（``PROVIDERS_FILE``），一个
    漏拷的文件不该让整条腿在 import 期就炸掉，读的时候自然会在入手处报
    ``FileNotFoundError``。
    """
    return MAGPIE_ROSTER


__all__ = ["MAGPIE_ROSTER", "magpie_roster_path"]
