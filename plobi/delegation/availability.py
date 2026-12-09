"""哪条腿这一轮**真能派出去**（P1：让提示面跟工具面说同一件事）。

账面是一直在算的：:mod:`plobi.delegation.lane_policy` 按派活次数给出「这一趟先推
谁的」，:mod:`plugins.plobi-core.forced_report` 把它念给模型听。可这两处原先都不
问一句「那条腿现在伸得出去吗」——本机一家外部 AI 软件都没接上时，照样会推客席，
模型照着去派，派不动，然后账上继续是客席 0 趟。提示面与工具面由此脱节。

这里只做一件事：把「伸不伸得出去」收成一个可以缓存、可以注入、可以测试的判据。

- 名手这一条腿不需要探测：``delegate_virtuoso`` 是内核工具，永远在。
- 客席要问本机有没有一家**可驱动**的外部软件（命令行解得出来，见
  :func:`agent.external_offload.drivable_agents`）。

判不出来一律算「可用」（fail-open）：探测是旁路，坏了不能让派活本身跟着停。
"""

from __future__ import annotations

import logging
import time
from typing import Callable, Optional

logger = logging.getLogger(__name__)

#: 探测结果的保鲜期（秒）。装了一个 CLI 之后最迟这么久才会被看见。
PROBE_TTL: float = 30.0

#: 缓存：{时间戳, 结果}。None 表示还没探过。
_cache: Optional[tuple[float, bool]] = None

#: 探针可替换（测试注入，或换一套「什么算接上了」的口径）。
_probe: Optional[Callable[[], bool]] = None


def set_probe(probe: Optional[Callable[[], bool]]) -> None:
    """换掉「客席伸不伸得出去」的探法；传 ``None`` 退回默认实现。"""
    global _probe, _cache
    _probe = probe
    _cache = None


def forget() -> None:
    """丢掉缓存（装完软件、改完配置之后调一次，下一次问就是新的）。"""
    global _cache
    _cache = None


def _default_probe() -> bool:
    """客席伸不伸得出去——**直接问工具面那一格**，不另立一套口径。

    原先这里只问 ``has_drivable_agent()``（命令行解得出来就算接上），结果与工具面
    脱节：本机 agy 解得出来但**没登录**，``has_drivable_agent()`` 说能走，
    ``pickable_guests()`` 却是一家也挑不出来（实际派不动）。提示面于是继续念
    客席，模型照着去派、派不动，账上还是客席 0 趟——P1 要修的正是这件事。
    ``pickable_guests()`` 与设置页、派活工具吃的是同一个 :func:`availability`，
    问它才有意义。
    """
    try:
        from tools.offload_tools import pickable_guests

        return bool(pickable_guests())
    except Exception as exc:  # noqa: BLE001 - 拿不到工具面口径再退回粗判
        logger.debug("availability: 工具面口径不可用，退回命令行粗判: %s", exc)
        from agent.external_offload import has_drivable_agent

        return bool(has_drivable_agent())


def guest_available(*, refresh: bool = False) -> bool:
    """客席这一条腿现在伸不伸得出去。

    默认实现问 ``agent.external_offload``（能解出命令行就算接上了）。探测抛异常
    时返回 ``True``——那只是判据坏了，不该顺手把一条本来能走的腿说成不能走。
    """
    global _cache
    now = time.monotonic()
    if not refresh and _cache is not None:
        stamp, value = _cache
        if now - stamp < PROBE_TTL:
            return value
    probe = _probe or _default_probe
    try:
        value = bool(probe())
    except Exception as exc:  # noqa: BLE001 - 旁路判据，坏了就当可用
        logger.debug("availability: guest probe failed: %s", exc)
        value = True
    _cache = (now, value)
    return value


def probe_lanes(*, refresh: bool = False) -> dict[str, bool]:
    """两条腿各自伸不伸得出去。名手恒为 ``True``，客席看探测。"""
    return {"virtuoso": True, "guest": guest_available(refresh=refresh)}


def unavailable_summary() -> str:
    """一句人话：客席为什么这轮不推（可用时返回空串）。

    给提示面直接拼进注入串用——说「这轮没推它」比说「它不存在」更不容易被
    模型读成「客席这个角色没有」。
    """
    if guest_available():
        return ""
    return "客席这一侧本机没有可驱动的外部 AI 软件（没装命令行入口，或装了自己还没登录），这一轮只按名手派。"
