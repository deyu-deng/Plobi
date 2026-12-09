"""名手与客席两条派活腿的调度裁决（裁定 240）。

11-25 那一版给的是**定序**判据：名手是默认劳动力，客席只在「名手够不着」时用。
现在改成**平等 + 按派活次数的权重倾向**——两条腿都是正当的劳动力，这一趟先上
哪条由「累计派活次数」和配置里的比例决定（默认 50 : 50），不再由身份定序。
「够不着」那三种仍然是硬门槛（登录态 / 独家能力 / 续会话），但它们已经搬回工具
描述里当**能不能**讲，不再兼任「谁优先」的判据。

三处落点，各管一件事，互不代替：

* **配置**（:func:`plobi.delegation.config.lane_weights`）：比例是用户能改的旋钮，
  落在 ``delegation.lane_*_weight``，不写死在核心。
* **账**（:class:`LaneLedger`）：每次派活落一行（腿 + 当时的权重快照），这是
  「按派活次数算」的唯一真源；与授权票同一份 sqlite，不另起一处真源。
* **裁决**（:func:`resolve`）：差额法（deficit）纯函数，只吐「这一趟先推哪条腿 +
  为什么」，**不执行派活**。核心留接口（:func:`set_lane_strategy`）与这个默认实现；
  策略插件能换掉「建议」，换不掉「裁决权归内核」——否则出错时没有人能从日志里
  读出到底是哪一层挑的腿。

按裁定 239：这里是内核里的一个函数，不是用户可自写调度算法的 slot。
"""

from __future__ import annotations

import os
import sqlite3
import time
import uuid
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping, Optional

from plobi.delegation.config import lane_weights
from plobi.delegation.tickets import DB_ENV, DB_FILENAME

logger = logging.getLogger(__name__)

#: 两条腿的固定顺序。差额打平时按这个顺序取前者——顺序本身就是那条「不偏」的
#: 兜底，不留一个「随机挑」的缺口（随机挑＝这一趟为什么走这条没人答得上来）。
LANES: tuple[str, ...] = ("virtuoso", "guest")

#: 两条腿的中文名：日志与注入串里用，报告里不出现英文键。
LANE_LABELS = {"virtuoso": "名手", "guest": "客席"}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS lane_dispatches (
  id          TEXT PRIMARY KEY,
  lane        TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 0,
  session_id  TEXT NOT NULL DEFAULT '',
  created_at  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lane_dispatches_lane
  ON lane_dispatches(lane, created_at);
"""


@dataclass(frozen=True)
class LaneDispatch:
    """一趟派活的记账行。``weight`` 是**派出那一刻**的比例快照。

    存快照而不是回读当前配置：比例改了以后，历史上每一趟仍然答得出「当时按什么
    比例派的」，否则改一次配置就把整本旧账的解释权抹掉了。
    """

    id: str
    lane: str
    weight: int
    session_id: str
    created_at: float

    def as_dict(self) -> dict:
        return {
            "id": self.id, "lane": self.lane, "weight": self.weight,
            "session_id": self.session_id, "created_at": self.created_at,
        }


@dataclass(frozen=True)
class LaneAdvice:
    """裁决结果：这一趟先推哪条腿，以及为什么。"""

    lane: str
    reason: str
    counts: dict[str, int]
    weights: dict[str, int]
    deficits: dict[str, float]
    #: 本轮被剔除的腿（伸不出去）。空元组=两条都可用，与 12-09 之前的行为一致。
    unavailable: tuple[str, ...] = ()

    def as_dict(self) -> dict:
        return {
            "lane": self.lane, "reason": self.reason, "counts": dict(self.counts),
            "weights": dict(self.weights), "deficits": dict(self.deficits),
            "unavailable": list(self.unavailable),
        }

    def render(self) -> str:
        """压成一句人话（给回合入口的注入串用，不超过一行）。"""
        label = LANE_LABELS.get(self.lane, self.lane)
        pairs = "、".join(
            f"{LANE_LABELS.get(lane, lane)} {self.counts.get(lane, 0)}"
            for lane in LANES
        )
        ratio = " / ".join(str(self.weights.get(lane, 0)) for lane in LANES)
        line = (
            f"这一趟先倾向{label}（累计派活 {pairs}，目标比例 {ratio}）。{self.reason}"
        )
        if self.unavailable:
            names = "、".join(LANE_LABELS.get(lane, lane) for lane in self.unavailable)
            line += f"{names}这一轮伸不出去（本机没有可驱动的外部 AI 软件），不推它。"
        return line


class LaneLedger:
    """一趟派活一行；只追加、不改写——账是次数，不是状态。"""

    def __init__(self, path: Optional[Path | str] = None) -> None:
        self._path = Path(path) if path is not None else None

    @property
    def path(self) -> Path:
        if self._path is not None:
            return self._path
        override = os.environ.get(DB_ENV, "").strip()
        if override:
            return Path(override)
        from plobi_constants import get_plobi_state_home

        return get_plobi_state_home() / DB_FILENAME

    def _connect(self) -> sqlite3.Connection:
        target = self.path
        target.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(target), timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.executescript(_SCHEMA)
        return conn

    def record(
        self, lane: str, *, weight: Optional[int] = None, session_id: str = ""
    ) -> LaneDispatch:
        """记一趟派活。``lane`` 只认 :data:`LANES`，写错了当场抛，不静默落一行脏账。"""
        target = str(lane or "").strip().lower()
        if target not in LANES:
            raise ValueError(f"unknown lane: {lane!r}")
        if weight is None:
            weight = int(lane_weights().get(target, 0))
        row = LaneDispatch(
            id="lane_" + uuid.uuid4().hex[:12],
            lane=target,
            weight=int(weight),
            session_id=str(session_id or "")[:120],
            created_at=time.time(),
        )
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO lane_dispatches (id, lane, weight, session_id, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (row.id, row.lane, row.weight, row.session_id, row.created_at),
            )
        return row

    def counts(self) -> dict[str, int]:
        """每条腿累计派了几趟。读不出来就当全零（宁可建议偏，也不打断派活）。"""
        out = {lane: 0 for lane in LANES}
        try:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT lane, COUNT(*) AS n FROM lane_dispatches GROUP BY lane"
                ).fetchall()
        except sqlite3.Error:
            return out
        for row in rows:
            lane = str(row["lane"] or "").strip().lower()
            if lane in out:
                out[lane] = int(row["n"])
        return out

    def recent(self, *, limit: int = 20) -> list[LaneDispatch]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM lane_dispatches ORDER BY created_at DESC, id DESC LIMIT ?",
                (max(1, int(limit)),),
            ).fetchall()
        return [
            LaneDispatch(
                id=r["id"], lane=r["lane"], weight=int(r["weight"]),
                session_id=r["session_id"], created_at=float(r["created_at"]),
            )
            for r in rows
        ]


def deficits(
    counts: Mapping[str, int], weights: Mapping[str, int]
) -> dict[str, float]:
    """差额法：每条腿「按比例该派几趟」减去「实际派了几趟」。

    正数＝这条腿落后于它应得的份额，负数＝超前。用累计次数而不是上一趟走了谁，
    是为了让比例在长跑里成立（上一趟走名手就下一趟走客席的交替法，在 70/30 这类
    偏斜比例下会退化成 50/50）。
    """
    total = sum(int(counts.get(lane, 0)) for lane in LANES)
    share = sum(max(0, int(weights.get(lane, 0))) for lane in LANES)
    out: dict[str, float] = {}
    for lane in LANES:
        if share <= 0:
            out[lane] = 0.0
            continue
        expected = total * max(0, int(weights.get(lane, 0))) / share
        out[lane] = expected - int(counts.get(lane, 0))
    return out


#: 策略插件的挂载点。``None`` ⇒ 用本模块的默认实现（差额法）。
#: 签名 ``(counts, weights, deficits) -> lane``，只许返回 :data:`LANES` 里的一个。
_STRATEGY: Optional[Callable[[dict, dict, dict], str]] = None


def set_lane_strategy(
    strategy: Optional[Callable[[dict, dict, dict], str]]
) -> None:
    """换掉「建议」的算法（策略插件入口）。传 ``None`` 退回默认实现。

    这里换的只是**建议**：派活仍由模型自己发工具调用，账仍由 :class:`LaneLedger`
    记。裁决权留在内核，不让插件一路改到「用户自写调度算法」——那样出错时没人
    能从日志里读出是哪一层挑的腿（裁定 239 的同一道理）。
    """
    global _STRATEGY
    _STRATEGY = strategy


def current_strategy() -> Optional[Callable[[dict, dict, dict], str]]:
    return _STRATEGY


def resolve(
    counts: Optional[Mapping[str, int]] = None,
    weights: Optional[Mapping[str, int]] = None,
    available: Optional[Mapping[str, bool]] = None,
) -> LaneAdvice:
    """这一趟先推哪条腿。不读盘（``counts`` 传 None 才读账），纯算。

    ``available`` 是「哪条腿这一轮伸得出去」；传 ``None`` 就先探一次
    （:func:`plobi.delegation.availability.probe_lanes`，30 秒内复用结果）。
    伸不出去的腿**不参与竞选**：一条腿关着还继续推它，模型照着去派也派不动，
    账上于是永远是「客席 0 趟」，而这件事看着像是模型不肯派。
    """
    weights = dict(weights if weights is not None else lane_weights())
    counts = dict(counts if counts is not None else LaneLedger().counts())
    gaps = deficits(counts, weights)

    if available is None:
        try:
            from plobi.delegation.availability import probe_lanes

            available = probe_lanes()
        except Exception as exc:  # noqa: BLE001 - 判不出来就当两条都能走
            logger.debug("lane policy: availability probe failed: %s", exc)
            available = None
    avail = {lane: True for lane in LANES}
    if available is not None:
        for lane in LANES:
            avail[lane] = bool(available.get(lane, True))
    usable = [lane for lane in LANES if avail[lane]]
    dropped = tuple(lane for lane in LANES if not avail[lane])
    if not usable:
        # 两条都问不出来（探测口径过严，或配置临时坏了）：按老规矩挑，但把话
        # 说清楚——宁可推一条可能够不着的腿，也不要在这一层把派活整个停掉。
        usable = list(LANES)
        dropped = ()

    lane = max(usable, key=lambda item: (gaps.get(item, 0.0), -LANES.index(item)))
    reason = "落后最多的那条先补上；两条腿是平等的，比例可在设置里改。"
    if all(abs(gaps.get(item, 0.0)) < 1e-9 for item in usable):
        # 零趟（或恰好打平）：说清这是**顺序**兜底，不是"名手优先"悄悄回来了。
        reason = "两条腿的差额都为零，按固定顺序取前者；比例可在设置里改。"
    if dropped:
        reason = "另一条腿这一轮伸不出去，只按还伸得出去的那条派（比例不因此改）。"
    strategy = _STRATEGY
    if strategy is not None:
        picked = str(strategy(dict(counts), dict(weights), dict(gaps)) or "").strip().lower()
        if picked in usable:
            lane = picked
            reason = "按已挂载的调度策略挑的腿。"
        elif picked:
            logger.debug("lane policy: strategy picked unavailable lane %r", picked)
    return LaneAdvice(
        lane=lane,
        reason=reason,
        counts=counts,
        weights=weights,
        deficits=gaps,
        unavailable=dropped,
    )


def advice_line(
    counts: Optional[Mapping[str, int]] = None,
    weights: Optional[Mapping[str, int]] = None,
) -> str:
    """:meth:`LaneAdvice.render` 的便捷口；读账失败就返回空串（不打断回合）。"""
    try:
        return resolve(counts, weights).render()
    except Exception:  # noqa: BLE001 - 判据层坏了不该连累派活
        return ""


def record_dispatch(
    lane: str, *, weight: Optional[int] = None, session_id: str = ""
) -> Optional[LaneDispatch]:
    """记一趟派活；记不上就吞掉异常返回 ``None``。

    账是**比例的依据**，不是**派活的条件**：sqlite 恰好锁住或盘满时，宁可这一趟
    的比例略偏，也不能让一次已经派出去的活因为记账失败而整条断掉。
    """
    try:
        return LaneLedger().record(lane, weight=weight, session_id=session_id)
    except Exception:  # noqa: BLE001 - 见 docstring
        return None
