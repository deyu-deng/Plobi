"""Collect → filter → confirm → ingest.

Order matters and is the privacy contract:

1. scope       — `CollectorConfig.mode` decides which talkers are in scope:
                  blacklist (现行默认) enumerates every conversation and drops
                  blacklisted ones (empty blacklist = all); whitelist reads only
                  the named talkers and is no longer the default.
2. dedupe      — webhook and sweep both deliver; only one wins
3. local rules — on-device; decides what may leave the machine at all
4. confirm     — heuristic first, model only for the remainder (snippet only)
5. ingest      — lands as ``pending`` for the human to confirm (ADR-0009)
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Optional

from plobi.agenda import AgendaService, get_service
from plobi.agenda.rules import match as rule_match
from plobi.agenda.rules import snippet
# WP-POOL（`specs/source-pool.md`）：采集器的落点是**池**，不是日程库。这一层刻意
# 不再 import `ingest_occurrences` —— 少一个 import 就少一条「顺手落日程」的路。
#
# 2026-11-17（`WP-COLLECT-UNIFY`）：落池走 `base.land_occurrences`——**全仓唯一一处**写池
# 的代码。这一层从前自己 `pool_land([PoolItem(...)])`，那是**第二条落池路**，而分岔点
# （`collect()` 还是 `pull()`）是运行时探测出来的隐藏协议 ⇒ 落池语义取决于你抄了谁。
from ..base import Occurrence, land_occurrences

from .client import ChatlogClient, ChatlogUnavailable, ChatMessage, normalize_message
from .client import pool_columns as client_pool_columns
from .config import CollectorConfig
from .confirm import Candidate, Confirmer, ConfirmContext, HeuristicConfirmer
from .media import MAX_MEDIA_BYTES, MAX_MEDIA_PER_ROUND, stage_media
from .retry import MediaRetryTracker
from .state import SeenStore, TalkerStore

logger = logging.getLogger(__name__)

# Two events count as "the same thing rescheduled" when they fall on the same
# day and share this much of their keyword set.
_MATCH_KEYWORDS = ("组会", "例会", "会议", "开会", "答辩", "面试", "课", "培训", "宣讲", "聚餐")

#: 一条只有图没有字的媒体消息，池里那一行靠这个标题说出它是什么（`WP-WECHAT-MEDIA`：
#: 空正文不等于"没采到"，但也不许读成"采到一条空消息"——形状照钉钉那一家）。
_MEDIA_LABEL = {"image": "图片", "video": "视频", "voice": "语音", "file": "文件"}

# The review-complete kick and POST /api/collect/sweep sweep this many days
# (today included); the routine watchdog sweep stays at 1.
DEFAULT_LOOKBACK_DAYS = 3


@dataclass
class IngestReport:
    scanned: int = 0
    skipped_duplicate: int = 0
    skipped_not_whitelisted: int = 0
    # ADR-0010 修订 2026-09-30（裁定 50）：黑名单模式下用户明确关掉的会话。
    # 旧形状里那个"新会话也拒采"的 `skipped_new_talker` 计数随 fail-open 一起删了。
    skipped_excluded: int = 0
    # 这一格在微信这一腿**恒 0**了（`WP-WECHAT-POOL-FULL-LANDING`，用户 10-23 拍「要全量进池，
    # 微信消息的价值不止是待办」）：采集侧不再判"值不值得"，没命中规则的也照样落一条 `message`。
    # 格子留着不删——它是"这一轮为什么只算普通消息"的读数，别的信源还可能用得上。
    filtered_out: int = 0
    unresolved: int = 0
    # 媒体那一腿的账，**四个"没有"分开记**（`WP-WECHAT-MEDIA` §1 第 4 条）：合并成一句
    # "跳过 N 件"就读不出该修哪一个——索引滞后要和侧车坏了分开，放弃要和取回分开。
    media_saved: int = 0
    media_absent: int = 0
    media_failed: int = 0
    media_malformed: int = 0
    media_dropped: int = 0
    media_bytes_staged: int = 0
    # 带件但这一轮没全取回的消息数——它们是"下一轮还要重试"的那一批（没记进 seen）。
    media_pending_messages: int = 0
    # 这一轮**抓取失败了几次**（侧车断了／微信掉线 ⇒ 每一个会话一次）。
    # 2026-11-20（`WP-WECHAT-LEG-OWNS-PROCESS`）：从前这些失败只进一条 warning 就没了，
    # 于是「这一轮什么也没抓到」与「这一轮本来就没新消息」读起来一模一样——
    # 看门狗的健康判据（那一轮采到没有）就没有依据，只能回去看「进程在不在」
    # （按需起之后那个判据也废了：它采完就被收掉了）。这一格把两件事分开。
    fetch_failed: int = 0
    created: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)

    @property
    def pending_ids(self) -> list[str]:
        return [*self.created, *self.updated]

    @property
    def media_asked(self) -> int:
        """这一轮已经问侧车要过几件——用来扣掉一轮的件数上限。"""
        return self.media_saved + self.media_absent + self.media_failed + self.media_malformed

    def as_dict(self) -> dict:
        return {
            "scanned": self.scanned,
            "skipped_duplicate": self.skipped_duplicate,
            "skipped_not_whitelisted": self.skipped_not_whitelisted,
            "skipped_excluded": self.skipped_excluded,
            "filtered_out": self.filtered_out,
            "unresolved": self.unresolved,
            "media_saved": self.media_saved,
            "media_absent": self.media_absent,
            "media_failed": self.media_failed,
            "media_malformed": self.media_malformed,
            "media_dropped": self.media_dropped,
            "media_bytes_staged": self.media_bytes_staged,
            "media_pending_messages": self.media_pending_messages,
            "fetch_failed": self.fetch_failed,
            "created": list(self.created),
            "updated": list(self.updated),
        }


def _media_title(message: ChatMessage) -> str:
    """只有媒体、没有正文的那一条：标题说得出它是什么。有正文的照旧空着（正文就是标题的来源）。"""
    if message.content.strip() or not message.media:
        return ""
    labels = list(dict.fromkeys(_MEDIA_LABEL.get(str(item.get("kind")), "附件") for item in message.media))
    return f"（{'、'.join(labels)}）"


def _topic_tokens(text: str) -> set[str]:
    return {word for word in _MATCH_KEYWORDS if word in text}


from . import roster
from . import sidecar
from . import process


class ChatlogPipeline:
    # Collector protocol (WP-COLLECTOR-ICS): the chatlog source is the first
    # implementation of the pluggable collector surface.
    source_id = "wechat"

    def __init__(
        self,
        *,
        config: Optional[CollectorConfig] = None,
        client: Optional[ChatlogClient] = None,
        service: Optional[AgendaService] = None,
        seen: Optional[SeenStore] = None,
        talkers: Optional[TalkerStore] = None,
        confirmer: Optional[Confirmer] = None,
    ):
        self.config = config or CollectorConfig.load()
        self.client = client or ChatlogClient(self.config.base_url)
        self.service = service or get_service()
        self.seen = seen or SeenStore()
        self.talkers = talkers or TalkerStore()
        self.confirmer = confirmer or self._default_confirmer()
        # talker id → chatlog display name, resolved once, best-effort.
        self._talker_names: Optional[dict[str, str]] = None
        # 本机账号的微信 id（`wxid_…`）——验出来就是它，验不出是空串。
        self._account: Optional[str] = None

    def _switch_on(self) -> tuple[bool, str]:
        """那道开关（`sources.yaml` 的 `enabled`）现在是什么。

        **一处读口**：探活（`health`）与「消息在手那一路」（`collect(records=…)`）都问它。
        从前 webhook 那一路**不问**——它自己处理推送来的消息，绕过了开关（用户关了它，
        推送照样落池）。2026-11-17（`WP-COLLECT-UNIFY`）收进公共触发面之后，
        那一族自己的 `collect()` 说了算 ⇒ 开关是**真的**开关。
        """
        try:
            from plobi_cli.plugins_cmd import _get_disabled_set

            if {"sources/wechat", "wechat-source"} & _get_disabled_set():
                return False, "plugin-disabled"
        except Exception:
            pass
        from plobi.collectors import sources_config

        return sources_config.effective_enabled("wechat")

    def health(self) -> dict:
        """Collector-protocol health：探活仍复用已有那一条，**多答一句"为什么"**。

        以前不健康只回 "chatlog unreachable (/health failed)"——四种完全不同的原因
        （没 Go / 没产物 / 没密钥 / 没在听）在面上是同一句话，判据 8 要的就是拆开它。

        **先问用户开没开这一条**（2026-11-11）：`sources.yaml` 里 `wechat.enabled: false`
        时，这一格答 `disabled` 而不是报那四种病。用户 11-05 就说过「用户没有配置微信。
        就不采集。相关的采集腿也不要反复报错了」；11-11 他又在装机版上看到
        「Service fault · WeChat message collector」——因为桌面 boot 无条件来问一次健康，
        而不健康就被拿去拉起 sidecar，拉不起来就落红。开关关着的时候，「没打开」不是
        「坏了」：这里给一个第四态，桌面据此**不 spawn、不弹红**。
        """
        enabled, origin = self._switch_on()
        if not enabled:
            return {
                "ok": False,
                "detail": f"微信信源没有打开（sources.yaml：{origin}），不采集，也不报故障。",
                "state": "disabled",
                "binary": None,
            }

        ok = chatlog_is_healthy(self.client)
        binary = sidecar.resolved_binary()
        if ok:
            return {
                "ok": True,
                "detail": "chatlog /health ok",
                "state": sidecar.STATE_READY,
                "binary": binary,
            }
        state, why = sidecar.diagnose(healthy=False, repo_root=None)
        return {"ok": False, "detail": f"chatlog 采不到：{why}", "state": state, "binary": binary}

    def collect(self, service: Optional[AgendaService] = None, **params: Any) -> dict:
        """The executor's collector protocol (`plobi.collectors.sweep`).

        This is the piece that was missing: ``wechat`` was declared as a source
        under collection, but nothing could hand it to the daily sweep, so every
        round reported ``no_builder`` — "不会有东西进来" — and the real reason one
        layer down (sidecar down? no key? no product config?) never got asked.

        Probes before spending: an unhealthy chatlog raises :class:`ChatlogDead`
        carrying the diagnosed state instead of returning a clean-looking zero.

        ``params`` 是**公共触发面递进来的参数字典**（键由这一族自己认，公共层不解释
        语义）：现在只有 ``lookback_days``（回看几天）。那几条私有触发路径要把
        「回看三天」这一格递进来，而公共层不按信源名字分支 ⇒ 只能由触发方自己递。
        """
        if service is not None:
            self.service = service

        lookback_days = params.get("lookback_days")
        records = params.get("records")
        if records:
            # 消息**已经在手**（侧车推来的那批）：这一路只问那道开关，**不问侧车在不在**。
            # 为什么：① 探活要多一次往返，而侧车刚把消息推过来（它此刻显然在）；
            # ② 更要紧的是——此刻断连也不该让**在手**的消息白丢（下一轮扫会补上，
            # 但此刻能落就该落）。
            enabled, origin = self._switch_on()
            if not enabled:
                detail = f"微信信源没有打开（sources.yaml：{origin}），不采集。"
                raise ChatlogDead(detail, state="disabled", detail=detail)
            report = self._ingest_records(records)
        else:
            # 扫那一路：**这一轮自带起停**——腿自己把采集进程拉起来、采完收掉
            # （`process` 那一格）。从前这里是「探活 → 探不到就拉一把 → 采」，
            # 而**那一把拉起来的东西没人收** ⇒ 常驻；家长因此落在桌面上 ⇒
            # 桌面关着，cron／巡检（独立进程）那几轮整条腿采不到（11-20 现核）。
            #
            # 「消息在手」那一路（上面那一支）**不走到这里**：消息已经在手，
            # 不探活、不起进程——那正是它「不探活」那条口径的由来。
            health = self.health()
            state = health.get("state")
            if state == "disabled":
                # 开关关着：不采集，也不报故障（逐字用 `health()` 那一格的话）。
                raise ChatlogDead(health["detail"], state="disabled", detail=health["detail"])
            if health["ok"]:
                # 已经有人在应答 ⇒ **借它**：不重复起，也不收它（不是我们起的）。
                report = self._sweep_once(lookback_days)
            elif state == sidecar.STATE_NOT_LISTENING:
                # 前置三步都齐了（产物在、密钥在），只是它没在跑 ⇒ **这一轮自己起它**，
                # 采完收掉（只收自己起的那一个——裁定 105）。
                handle, note = process.ensure_process(self.client)
                if handle is None:
                    detail = health["detail"] + (note or "")
                    raise ChatlogDead(detail, state=str(state), detail=detail)
                try:
                    report = self._sweep_once(lookback_days)
                finally:
                    # **只收自己起的那一个**（借来的那个一动不动——裁定 105）。
                    process.release_process(handle)
            else:
                # 缺产物／缺构建工具／缺密钥 ⇒ **起它也没用**（引擎拿不到密钥会自己退），
                # 白等一轮不如把那一句真话报出去。
                raise ChatlogDead(health["detail"], state=str(state), detail=health["detail"])
        return {
            "state": "ready",
            "rows_seen": report.scanned,
            "created": len(report.created),
            "updated": len(report.updated),
            "unchanged": report.skipped_duplicate,
            "pending": report.pending_ids,
            # **逐条**的那两格（列表）也带出去：通知与读数都要它们。上面那三个是**计数**，
            # 两边不是一回事——从前微信那条的通知就是靠逐条那份。
            "created_ids": list(report.created),
            "updated_ids": list(report.updated),
            "pending_ids": report.pending_ids,
            # 腿自己那份完整读数：公共触发面把它原样带走（`sweep` 的 `report` 格），
            # 触发方从那儿拿这一轮的全貌，不必去翻腿的内部。
            "report": report.as_dict(),
            # 媒体那一腿的三个数要跟着这一轮的读数走（裁 91：跑完 ≠ 观测过）。
            # `absent` 与 `pending` 分开：前者是"侧车今天还不知道"，后者是"还欠着件、没记 seen 的那些条"。
            "media_saved": report.media_saved,
            "media_absent": report.media_absent,
            "media_pending_messages": report.media_pending_messages,
        }

    def _sweep_once(self, lookback_days: Any) -> IngestReport:
        """跑一轮扫描。回看几天由触发方给（不给就按默认窗口）。

        抽这一格是因为「扫那一路」现在有两条分支（借来的 / 自己起的那一个），两处都要调它——
        两处各写一遍 `run_once(lookback_days=…)` 就会有一处漏掉那个参数。
        """
        if lookback_days:
            return self.run_once(lookback_days=int(lookback_days))
        return self.run_once()

    def _ingest_records(self, records: list[Any]) -> IngestReport:
        """侧车推来的那批消息：逐条过一遍——**落点仍是公共那一个**。

        这一格存在的理由（2026-11-17 `WP-COLLECT-UNIFY`）：webhook 那一路从前**自己**
        处理推送来的消息，那是**另一条落池路**；现在触发面只有一处，那一批消息就作为
        **参数**递进来，由这一族自己决定怎么用——落点、seen 账、准入过滤全走同一条路。

        一条坏消息不许带沉整批：没记 seen 的那些下一轮还会被扫到。
        """
        report = IngestReport()
        for raw in records or []:
            message = normalize_message(raw)
            if message is None or message.is_empty:
                continue
            try:
                self.handle_message(message, report)
            except Exception:
                logger.exception("chatlog: 处理一条推送来的消息失败")
        return report

    def _default_confirmer(self) -> Confirmer:
        """Heuristic first, 首席 model for the remainder.

        The ordering is the cost + privacy discipline (a message the heuristic
        can pin never leaves the machine). Construction is deliberately lazy and
        fault-tolerant: if the quota pool / routing / model wiring is unavailable
        we degrade to the heuristic alone rather than refusing to start. When the
        model path is reached but has no usable source it returns ``None``, so
        the message simply stays ``unresolved`` — never a made-up 9:00.
        指挥 is never involved (``ModelConfirmer.route`` enforces it).
        """
        heuristic = HeuristicConfirmer(tier_of=self.config.tier_of)
        try:
            from plobi.quota.route import QuotaAwareCompleter
            from plobi.routing import PRINCIPAL

            from .model_confirm import FallbackConfirmer, ModelConfirmer

            model = ModelConfirmer(completer=QuotaAwareCompleter(), role=PRINCIPAL)
        except Exception as exc:  # pragma: no cover - import/registration seam
            logger.warning(
                "chatlog: model fallback unavailable (%s); using heuristic only", exc
            )
            return heuristic
        return FallbackConfirmer(primary=heuristic, fallback=model)

    def _talker_name_map(self) -> dict[str, str]:
        """会话号／微信号 → 他看得懂的名字。

        **先问联系人与群那两张表**（`roster.display_names`），**再退回 session 列表**：
        4.x 的 session 那一格 `nickName` 是 `LastSenderDisplayName`——**最后发言者的昵称**，
        不是群名（`vendor/chatlog/internal/model/session_v4.go:50`；上游自己在
        `roster.py` 档头第 2 条就写过"拿它当群名就是一句假话"）。11-17 真机现核：
        池里 2427/5035 条的 `talker_name` 仍是机器号或会话号。

        任何一步失败（侧车没在听）都退到空表：界面上退回号，采集本身不受影响。
        """
        if self._talker_names is not None:
            return self._talker_names

        mapping: dict[str, str] = {}
        try:
            mapping.update(roster.display_names(self.client))
        except Exception as exc:  # best-effort; never block collection
            logger.debug("chatlog: display-name lookup failed: %s", exc)

        lister = getattr(self.client, "list_talker_sessions", None)
        if callable(lister):
            try:
                for session in lister():
                    session_id = getattr(session, "id", None)
                    session_name = getattr(session, "name", None)
                    if session_id and session_name:
                        mapping.setdefault(str(session_id), str(session_name))
            except Exception as exc:  # best-effort; never block collection
                logger.debug("chatlog: talker display-name lookup failed: %s", exc)
        self._talker_names = mapping
        return mapping

    def _account_username(self) -> str:
        """本机账号的微信 id（`wxid_…`），或者**空串**（没验出来）。

        候选由 `sidecar.account_candidates` 摆（引擎配置里的账号目录名），
        **由联系人名单验**（`roster.account_username`）。一轮采集只查一次。
        验不出来时它是空串 —— 那一格于是保持"不知道"，而不是被一个会话号顶成假话。
        """
        if self._account is not None:
            return self._account
        try:
            candidates = sidecar.account_candidates()
            self._account = roster.account_username(self.client, candidates) if candidates else ""
        except Exception as exc:  # best-effort; never block collection
            logger.debug("chatlog: account lookup failed: %s", exc)
            self._account = ""
        return self._account

    # --- single message -----------------------------------------------------

    def handle_message(
        self,
        message: ChatMessage,
        report: IngestReport,
        context: Optional[ConfirmContext] = None,
    ) -> None:
        report.scanned += 1

        if not self.config.allows(message.talker):
            report.skipped_not_whitelisted += 1
            return

        # ADR-0010 修订 2026-09-30（裁定 50）＋ 裁定 100 一：黑名单模式下**只有
        # `excluded` 拒采**。首次见到的会话默认采（fail-open），同时记一行 pending，
        # 让看板说得出"这条在采、但还没定过"。旧形状（status != known 一律拒）是被
        # 推翻的那一版，别再复刻。
        if self.config.mode == "blacklist":
            status = self.talkers.status_of(message.talker)
            if status == "excluded":
                report.skipped_excluded += 1
                return
            if status is None:
                self.talkers.mark_pending(message.talker)

        # 判据 6（断电不坏库）：这条账**必须在日程真落下去之后**才写。
        # 旧形状是 `mark_seen` 先落，于是"进程在写入前被杀"留下的是**已认重、库里却没有**
        # 的消息——重启后它被当重复跳过，那一条日程就永久丢了（不是"半条脏记录"，是整条没了）。
        # 现在改成 at-least-once：先看有没有处理过；本轮没有东西要落（规则没命中 / 确认不下来）
        # 才就地记账；有结果的等 `ingest_occurrences` 提交完再记。崩溃窗口里同一 msg_id 可能
        # 重跑一次规则与确认，但落点按 (source, uid/msg_id) 幂等（见 `ingest._row_keys`），
        # 第二次只会是 unchanged，不会多出一条。
        if self.seen.already_seen(message.msg_id):
            report.skipped_duplicate += 1
            return

        hit = rule_match(message.content)
        candidate = None if hit is None else self.confirmer.confirm(message, hit, context)
        if hit is not None and candidate is None:
            # 命中了规则却确认不下来（「三点开会吧」那种没日期的）：这一条**照样进池**，
            # 只是不带上一个编出来的时间。计数格留着——它说的是"这条为什么只是普通消息"。
            report.unresolved += 1

        # 「是不是我发的」这一格：**本人 wxid 对照最硬**——4.x 的 `isSelf` 在群里只认
        # `Status==2`，上游自己在 `vendor/chatlog/internal/model/message_v4.go:60`
        # 标了 FIXME「后续通过 UserName 判断…目前可能不准确」；侧车那个只当退路。
        #
        # **三态**：True／False／**None（"不知道"）**。侧车没说、也没验出本机账号时，
        # 那一格就是 None —— 不知道就说不知道，不猜（与 `client._parse_is_self` 同一口径）。
        is_self = message.is_self
        account = self._account_username()
        if account and message.sender_id:
            is_self = message.sender_id == account

        # 「谁说的」那一格：**人名**。侧车没给名字就查联系人名单；再查不到就**空着**——
        # 空着是"没查到"，拿会话号顶上就是"编了一个名字"。
        #
        # 本人那条：**先写本机账号的昵称**（联系人名单里有就写真名），连它也查不到才写
        # 「我」——那一格是确定的（就是本人），写「我」不是编名字，是"这一格没有名字可写"。
        sender_label = (message.sender or "").strip()
        if not sender_label and message.sender_id:
            sender_label = roster.sender_label(message.sender_id, self._talker_name_map())
        if is_self is True and not sender_label:
            sender_label = "我"

        evidence = {
            "msg_id": message.msg_id,
            "talker": message.talker,
            # 谁说的：**人名**（本机账号那条写它的昵称，查不到才写「我」）。空串＝没查到名字。
            "sender": sender_label,
            # 发件人的微信 id：身份证据，与名字**分开两格**（机器号归它，不许冒充人名）。
            "sender_id": message.sender_id,
            # 是不是本人发出：三态（True／False／None＝"侧车没说，也没验出来"）。
            "is_self": is_self,
            "sent_at": message.sent_at,
        }
        if hit is not None:
            evidence["snippet"] = snippet(message.content)
        if candidate is not None:
            # Source weight: "task"-tier talkers get a higher number so the
            # board / report can surface them above "info" noise. This is the
            # only behaviour change tied to tiers — everything else is gated
            # upstream by the scope layer.
            evidence["tier"] = candidate.tier
            evidence["source_weight"] = candidate.weight
            if candidate.end_at:
                evidence["end_at"] = candidate.end_at
        talker_name = context.talker_name if context is not None else None
        if talker_name:
            evidence["talker_name"] = talker_name
        # 裁 189：规则抽出来的那个「事情发生在什么时候」不是这条消息自己的时间，
        # 它挪进 `context.event_at`——列里 `occurred_at` 归位成**这条在信源那边真实发生的时刻**
        # （微信就是发送时间）。原来这里直接把 `candidate.start_at` 写进列，于是 12 条里
        # 混进过 `2026-10-24T14:00:00` 那种"还没开的会"，`ORDER BY occurred_at DESC` 与 `since`
        # 就都不是它们看起来的那个意思了。
        if candidate is not None and candidate.start_at:
            evidence["event_at"] = candidate.start_at

        # 媒体那一腿（`WP-WECHAT-MEDIA` 的落点那一笔）：件是这条消息自己带的键认出来的
        # （`client.media_of`），字节由侧车解好、我们只搬进 Plobi 自己的家。取不回来**分两种**，
        # 读数不许并成一种：`absent` = 侧车今天还不知道这一件（微信没 checkpoint），下一轮重试；
        # `failed` = 这一趟有问题。两种都不许伪装成"这条没媒体"。
        saved_media, pending_media = self._stage_media(message, report)
        if saved_media:
            evidence["media"] = saved_media
        if pending_media:
            evidence["media_pending"] = pending_media

        if candidate is not None:
            target_id = self._find_change_target(candidate) if candidate.is_change else None
            if target_id:
                # Consumed by ingest_occurrences (never stored): turns this
                # message into an ADR-0009 pending change on the target event.
                evidence["target_event_id"] = target_id

        # WP-POOL（用户 10-19 原话）：**这一层不再往 `agenda.db` 写任何东西。**
        # 采到的东西落进信息池；「要不要变成一条日程」由 Agent 读池之后自己判断、
        # 再用日程工具去做。原先这里 `ingest_occurrences(..., apply="pending")`
        # 让每条消息**直接**变成一条待确认日程——那正是「信息直接去修改日程」。
        #
        # 正文在这里进池（`text` 那一格）：旧形状下正文只活在 `events.evidence` 的
        # 命中片段里，Agent 一个字都读不到（`specs/source-pool.md` §2）。
        # 裁 187①：这两列在**写侧**带上，值就是手里那份 username——不回填旧行，
        # 旧的留空是拍过的口径（`plobi/pool/store.py:61-63`）。
        columns = client_pool_columns(message.talker)
        result = land_occurrences(
            [
                Occurrence(
                    source=self.source_id,
                    external_id=message.msg_id,
                    kind=(candidate.kind if candidate is not None else "") or "message",
                    title=(candidate.title if candidate is not None else "") or _media_title(message),
                    body=message.content or "",
                    start_at=message.sent_at,
                    evidence=evidence,
                    # 形状由池那一侧唯一的归一点管（`store.normalize_time`：aware→本机 naive、
                    # epoch 秒/毫秒都收，原样自动落进 `context.sent_at_raw`），采集侧不再自己拼一种。
                    visibility=columns["visibility"],
                    conversation=columns["conversation"],
                )
            ],
            source=self.source_id,
        )

        if result["created"]:
            report.created.append(message.msg_id)
        elif result["updated"]:
            report.updated.append(message.msg_id)
        # 池里已有这条且没变：不再报——与旧形状那句 early return 同义。
        # 池里有了才落 seen——判据 6 的方向不变（写成功但没记上=重跑幂等，
        # 记上了但没写=永久丢，所以只有这个方向是安全的）。
        if pending_media:
            # 还欠着件就没记 seen：下一轮这条会被再扫到、再问一次侧车（微信没 checkpoint 的那些）。
            # 重试的边界就是引擎那个按天回看的窗口——我们不扩它；窗口过了仍没取回，池里那一行留着
            # `media_pending`，说的是"带过件、没取回"，不是"这条没媒体"。
            report.media_pending_messages += 1
            return
        self.seen.mark_seen(message.msg_id)

    def _stage_media(self, message: ChatMessage, report: IngestReport) -> tuple[list[dict], int]:
        """取回这条消息带的媒体件，返回（落好的清单, 还欠几件）。

        一轮的上限扣在 `report` 上而不是每条一个上限：一轮几百条、每条几件，
        按条给上限会把侧车问爆。到顶之后**一次都不再问**（封顶要保护那次往返，不只是磁盘）。
        """
        if not message.media:
            return [], 0

        left = MAX_MEDIA_PER_ROUND - report.media_asked
        bytes_left = MAX_MEDIA_BYTES - report.media_bytes_staged
        asked = list(message.media)[:max(left, 0)]
        gave_up = len(message.media) - len(asked)
        if gave_up:
            report.media_dropped += gave_up
        if not asked:
            return [], gave_up
        if bytes_left <= 0:
            # 一轮的字节上限到了：剩下的**一次都不再问**，件数照实记成放弃。
            report.media_dropped += len(asked)
            return [], len(asked)

        staged = stage_media(self.client, asked, budget=max(bytes_left, 0))
        report.media_saved += len(staged.saved)
        report.media_bytes_staged += sum(int(item.get("size_bytes") or 0) for item in staged.saved)
        report.media_absent += staged.absent
        report.media_failed += staged.failed
        report.media_malformed += staged.malformed
        report.media_dropped += staged.dropped

        return staged.saved, staged.absent + staged.failed + gave_up

    def _find_change_target(self, candidate: Candidate) -> Optional[str]:
        """Best-effort: which existing event is this message rescheduling?

        Same day plus a shared topic word is a deliberately conservative test —
        a wrong guess would rewrite an unrelated entry, and the fallback
        (creating a separate pending entry) is cheap for the user to dismiss.

        Both ``manual`` and ``confirmed`` events are valid re-targets
        (ARCH-RULING 28.4, which supersedes the earlier "skip manual" rule from
        ruling 27): a message may reschedule a slot the user entered by hand —
        e.g. "the maths lecture moved to 10:00" should become a pending change
        on that manual entry, not a brand-new one. This is safe because the
        change lands as ``status=pending`` with the pre-change values snapshotted
        into ``prev_value`` (ADR-0009): nothing is overwritten until the user
        confirms, and ignoring/dismissing the card rolls the event back. It is a
        deferral, not a silent write — so manually-authored entries are no longer
        skipped. Only ``confirmed`` events are still eligible, so an already
        pending entry can't be re-targeted and start a notification loop.
        """
        try:
            day = datetime.fromisoformat(candidate.start_at).date()
        except ValueError:
            return None

        wanted = _topic_tokens(candidate.title)
        if not wanted:
            return None

        start = datetime.combine(day, datetime.min.time())
        end = datetime.combine(day, datetime.max.time())

        for event in self.service.list_agenda(start, end):
            # Only match against *confirmed* events — pending events are
            # already awaiting user decision and should not be re-targeted
            # by a new change message, which would create notification loops.
            if event.status == "confirmed":
                if _topic_tokens(event.title) & wanted:
                    return event.id
        return None

    # --- batch --------------------------------------------------------------

    def run_once(self, day: Optional[date] = None, lookback_days: int = 1) -> IngestReport:
        """Sweep conversations for one day, or for a lookback window.

        ``lookback_days=3`` sweeps three days ending today (or ending at
        ``day`` when one is given), oldest first; the default ``1`` keeps the
        exact single-day behaviour the 10-minute watchdog relies on.

        Mode drives which talkers are swept:
          * blacklist (现行默认) — enumerate every conversation
            (``/api/v1/session``), drop the blacklisted and the explicitly
            ``excluded`` ones, sweep the rest. 裁定 50 / 裁定 100 一：首次见到的
            会话**默认采**，不再要求先点名。唯一仍会拦下整轮的是首启存量审查
            （``review_done`` 为假时一度都不拉）——那条是 ADR-0010 修订 2026-08-30
            第 4 条，裁定 50 只推翻了同修订的第 2 条，所以它还在；而 webhook 实时路
            不看它，这一处不对称是**待拍**，不是定案。
          * whitelist — only the named ``talkers``. 显式选了才走，不是缺省。
        """
        report = IngestReport()

        if not self.config.enabled:
            logger.debug("chatlog collector disabled in config; nothing scanned")
            return report

        if self.config.mode == "blacklist":
            try:
                candidates = self.client.list_talkers()
            except ChatlogUnavailable as exc:
                logger.warning("chatlog session enumeration failed: %s", exc)
                return report
            black = set(self.config.blacklist)
            candidates = [t for t in candidates if t not in black]
            if not candidates:
                logger.warning(
                    "blacklist mode: no talkers enumerated (chatlog empty or down)"
                )
                return report

            # 裁定 109 一：首启存量审查这道闸由用户本人退役（ADR-0010 修订 2026-08-30
            # 第 4 条作废）。扫描路**不再等** `review_done`——sidecar 一起来就按现行口径全量采。
            # `review_done` 与 `/api/collect/review-complete` 还在，但只当"批量排除"的能力与读数，
            # 不再是采集前置。

            talkers = []
            for talker in candidates:
                # 裁定 50 / 裁定 100 一：枚举到的会话除明确排除的全采，不再要求先点名。
                if self.talkers.status_of(talker) == "excluded":
                    report.skipped_excluded += 1
                    continue
                talkers.append(talker)

            if not talkers:
                logger.warning("blacklist mode: every enumerated talker is excluded")
                return report
        else:
            if not self.config.talkers:
                logger.warning("chatlog collector enabled but the whitelist is empty")
                return report
            talkers = self.config.talkers

        # Lookback window: ``lookback_days`` days ending today (or ending at
        # ``day``), oldest first. The default single-day sweep passes ``day``
        # through untouched so the routine watchdog behaves exactly as before.
        lookback_days = max(1, int(lookback_days))
        if lookback_days > 1:
            anchor = day or datetime.now().date()
            days: list[Optional[date]] = [
                anchor - timedelta(days=offset)
                for offset in range(lookback_days - 1, -1, -1)
            ]
        else:
            days = [day]

        name_map = self._talker_name_map()

        for talker in talkers:
            talker_name = name_map.get(talker)
            for sweep_day in days:
                try:
                    messages = self.client.fetch(talker, sweep_day)
                except ChatlogUnavailable as exc:
                    # Service down or WeChat logged out — surface once, keep going.
                    logger.warning(
                        "chatlog fetch failed for %s (%s): %s", talker, sweep_day, exc
                    )
                    # 但**要记下来**：这一次失败是这个读数的一部分（看门狗判健康靠它）。
                    report.fetch_failed += 1
                    continue

                # ±1 neighbours within the same talker+day batch: "约一下" or
                # "明天" only makes sense with the line before/after. Capped at
                # one on each side and clipped by ``rules.snippet`` (ADR-0010
                # narrow opening for WP-EXTRACT-CONTEXT).
                for index, message in enumerate(messages):
                    context = ConfirmContext(
                        talker_name=talker_name,
                        prev_snippet=snippet(messages[index - 1].content)
                        if index > 0
                        else None,
                        next_snippet=snippet(messages[index + 1].content)
                        if index + 1 < len(messages)
                        else None,
                    )
                    self.handle_message(message, report, context)

        return report


class ChatlogDead(RuntimeError):
    """Dead door: chatlog is down or consecutively failing.

    §8.2 Z4 — 指挥 must say collection is unreachable. Never return an empty
    successful agenda as if the sweep ran.

    ``state`` / ``detail`` exist because the executor reads them verbatim
    (``sweep._collect_one``): four completely different causes — no binary, no
    product config, no data key, nothing listening — used to collapse into one
    "chatlog unreachable" sentence. The state carries which one it actually was.
    """

    def __init__(self, message: str, *, state: str = "raised", detail: str = "") -> None:
        super().__init__(message)
        self.state = state or "raised"
        self.detail = detail or str(message)


def chatlog_is_healthy(client) -> bool:
    """True when ``client.healthy()`` succeeds. Any exception is unhealthy."""
    healthy = getattr(client, "healthy", None)
    if healthy is None:
        return False
    try:
        return bool(healthy())
    except Exception:
        return False


def _event_brief(event) -> dict:
    return {
        "id": event.id,
        "title": event.title,
        "start_at": event.start_at,
        "end_at": event.end_at,
        "kind": event.kind,
        "status": event.status,
        "source": event.source,
    }


def agenda_window_summary(service=None, *, now: Optional[datetime] = None) -> dict:
    """Structured today + tomorrow events for conductor to turn into speech (Q1).

    Zero chat API — this is a SQLite read through :class:`AgendaService`.
    """
    from plobi.agenda import get_service

    moment = now or datetime.now()
    today = moment.date()
    tomorrow = today + timedelta(days=1)
    svc = service or get_service()
    events = svc.list_agenda(
        datetime.combine(today, datetime.min.time()),
        datetime.combine(tomorrow, datetime.max.time()),
    )
    today_events: list[dict] = []
    tomorrow_events: list[dict] = []
    for event in events:
        try:
            day = datetime.fromisoformat(str(event.start_at)).date()
        except ValueError:
            day = today
        brief = _event_brief(event)
        if day == tomorrow:
            tomorrow_events.append(brief)
        else:
            today_events.append(brief)
    return {
        "today": today.isoformat(),
        "tomorrow": tomorrow.isoformat(),
        "today_events": today_events,
        "tomorrow_events": tomorrow_events,
        "events": [*today_events, *tomorrow_events],
    }


def refresh_agenda(
    *,
    pipeline: Optional[ChatlogPipeline] = None,
    now: Optional[datetime] = None,
) -> tuple[IngestReport, dict]:
    """One collection sweep + board snapshot for ``plobi_secretary_ask``.

    Raises :class:`ChatlogDead` when chatlog is not healthy. Does not invent
    events. Uncertain new messages still go through the pipeline confirmer
    (H2: heuristic, then existing ``model_confirm`` — not bezel).
    """
    pipe = pipeline or ChatlogPipeline()
    if not chatlog_is_healthy(pipe.client):
        raise ChatlogDead("chatlog 未启动或 /health 失败，采集不通")
    report = pipe.run_once()
    summary = agenda_window_summary(pipe.service, now=now)
    # One-shot widening (WP-M1-COLLECT-CLOSE): an empty today+tomorrow board gets
    # a single 3-day lookback sweep before conductor reports an honest zero. Boards that
    # already show events are left alone so a routine ask never pays 3 days × all
    # talkers. 裁定 109 一：这里原先还挂着 `review_done()` 当第二个采集前置
    # （"没审过就不加宽"），那道闸已随首启审查一起退役。
    # ⚠️ 代价照实说：从今天起，**空板的一次例行提问就会触发那轮 3 天加宽**，
    # 过去它只发生在"审过之后"；仍是一次性、仍不重叠正常态。
    if not summary["today_events"] and not summary["tomorrow_events"]:
        report = pipe.run_once(lookback_days=DEFAULT_LOOKBACK_DAYS)
        summary = agenda_window_summary(pipe.service, now=now)
        summary["lookback_widened"] = True
    summary["ingest"] = report.as_dict()
    return report, summary
