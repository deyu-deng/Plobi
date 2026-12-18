"""基础记忆能力档位（basic memory access tier）—— 宿主决定「谁可以碰基础记忆」。

背景（用户 12-12 拍板）：记忆 provider 不再只是旁挂观察者。宿主把自己那份**基础记忆**
（``memory/GLOBAL.md`` / ``memory/USER.md`` / ``memory/agents/<slug>/MEMORY.md``，以及
墓碑账 ``memory/deletions.jsonl``）按**档位**开放出去，插件自己声明要哪一档：

    ======  ==================================  =====================================
    档位    能拿什么                             装配期注入到上下文的接口
    ======  ==================================  =====================================
    none    什么也不拿                            无
    read    基础记忆的当前快照（投影视图）          ``read_basic_memory_snapshot()``
    write   接管基础记忆写入（基础记忆降为投影）    读 + ``write_basic_memory_projection()``
                                                 + ``propose_basic_memory_deletion()``
    ======  ==================================  =====================================

三条不变量（这一轮落地的就是这三条）：

1. **装配期裁剪**：超档的接口在**构造上下文时就不注入**，``hasattr(ctx, xxx)`` 就是假，
   不是运行期再抛 ``PermissionError``。插件装的时候就知道自己拿不到什么。
2. **write 档互斥**：同一时刻最多一个持有者；第二个声明者**加载被拒**（不是两个都装上
   再让它们互相踩）。
3. **墓碑权威归宿主**：``deletions.jsonl`` 只有宿主能写。持 write 档者**只能写投影内容**，
   删除走 ``propose_basic_memory_deletion()`` → 宿主裁决 → 宿主自己记账。上下文里
   **永远没有** tombstone 接口；投影里若出现已被墓碑判死的条目，宿主**不写**。

升降档（``none ⇄ read ⇄ write``）不是切一个枚举就完事：两边的条目得**全量对账**，
先出差异报告，人点了头才允许生效 —— 见 :func:`plan_tier_change` / :func:`apply_tier_change`。
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

# ── 档位与能力名 ──────────────────────────────────────────────────────────────

BASIC_MEMORY_TIERS: Tuple[str, ...] = ("none", "read", "write")
DEFAULT_TIER = "none"

CAP_READ = "basic_memory.read"
CAP_WRITE = "basic_memory.write"
CAP_PROPOSE_DELETE = "basic_memory.propose_delete"

#: 这些能力**只属于宿主**，任何档位都不注入。写在这里是为了「谁想加档位」时
#: 一眼看到墓碑是不可授予项，而不是去改一处 if 判断。
HOST_ONLY_CAPABILITIES = frozenset({"basic_memory.tombstone"})

_TIER_CAPABILITIES: Dict[str, frozenset] = {
    "none": frozenset(),
    "read": frozenset({CAP_READ}),
    "write": frozenset({CAP_READ, CAP_WRITE, CAP_PROPOSE_DELETE}),
}

#: 宿主认可的基础记忆作用域（``tools.memory_tool.MEMORY_SCOPES`` 的子集）。
BASIC_MEMORY_SCOPES: Tuple[str, ...] = ("global", "user", "memory")


def normalize_tier(raw: Any) -> str:
    """把声明值收敛成合法档位名。**不认识的一律当 ``none``**（默认拒绝）。

    档位写错不该变成「写权限」这种事故发生路径 —— 所以非法值降级到最窄那一档，
    由调用方决定要不要把「你写错了」记进日志。
    """
    if not isinstance(raw, str):
        return DEFAULT_TIER
    value = raw.strip().lower()
    return value if value in BASIC_MEMORY_TIERS else DEFAULT_TIER


def is_valid_tier(raw: Any) -> bool:
    return isinstance(raw, str) and raw.strip().lower() in BASIC_MEMORY_TIERS


def tier_capabilities(tier: str) -> frozenset:
    return _TIER_CAPABILITIES.get(normalize_tier(tier), frozenset())


def tier_rank(tier: str) -> int:
    return BASIC_MEMORY_TIERS.index(normalize_tier(tier))


# ── 异常 ─────────────────────────────────────────────────────────────────────


class BasicMemoryTierError(PermissionError):
    """基础记忆档位相关的拒绝。继承 ``PermissionError``：这是权限问题。"""


class BasicMemoryWriteConflict(BasicMemoryTierError):
    """``write`` 档已被别人持有 —— 同一时刻只能有一个写入持有者。"""


class BasicMemoryTierChangeRejected(BasicMemoryTierError):
    """升降档被拒（对账有差异没确认，或存在未裁决的删除提案）。"""


# ── 数据结构 ─────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class BasicMemoryEntry:
    """基础记忆里的一条。``id`` 是 ``scope:text`` 的哈希，用于对账比对。"""

    scope: str
    text: str

    @property
    def id(self) -> str:
        digest = hashlib.sha256(f"{self.scope}\x00{self.text}".encode("utf-8"))
        return digest.hexdigest()[:16]

    def as_dict(self) -> Dict[str, str]:
        return {"id": self.id, "scope": self.scope, "text": self.text}


@dataclass(frozen=True)
class BasicMemorySnapshot:
    """宿主基础记忆的一次只读快照（``read`` 档能看到的就是这个）。"""

    entries: Tuple[BasicMemoryEntry, ...] = ()
    taken_at: str = ""

    def by_scope(self) -> Dict[str, List[str]]:
        out: Dict[str, List[str]] = {}
        for entry in self.entries:
            out.setdefault(entry.scope, []).append(entry.text)
        return out

    def as_dict(self) -> Dict[str, Any]:
        return {
            "count": len(self.entries),
            "taken_at": self.taken_at,
            "entries": [e.as_dict() for e in self.entries],
        }


@dataclass(frozen=True)
class DeletionProposal:
    """持 write 档者能做的「删除」：只提案。**它删不了任何东西。**"""

    proposal_id: str
    scope: str
    text: str
    provider: str
    reason: str = ""
    created_at: str = ""
    status: str = "pending"

    def as_dict(self) -> Dict[str, Any]:
        return {
            "proposal_id": self.proposal_id,
            "scope": self.scope,
            "text": self.text,
            "provider": self.provider,
            "reason": self.reason,
            "created_at": self.created_at,
            "status": self.status,
        }


@dataclass
class TierChangeReport:
    """升降档的对账报告。**先出报告，人点头才生效。**"""

    provider: str
    from_tier: str
    to_tier: str
    direction: str  # upgrade / downgrade / noop
    report_id: str = ""
    only_in_projection: List[Dict[str, str]] = field(default_factory=list)
    only_in_host: List[Dict[str, str]] = field(default_factory=list)
    unchanged_count: int = 0
    host_count: int = 0
    projection_count: int = 0
    blockers: List[str] = field(default_factory=list)
    created_at: str = ""

    @property
    def requires_review(self) -> bool:
        return bool(self.only_in_projection or self.only_in_host or self.blockers)

    @property
    def can_apply(self) -> bool:
        return not self.blockers

    def summary(self) -> str:
        bits = [
            f"{self.provider}: {self.from_tier} → {self.to_tier}（{self.direction}）",
            f"宿主 {self.host_count} 条 / 投影 {self.projection_count} 条",
            f"仅投影有 {len(self.only_in_projection)} 条，仅宿主有 {len(self.only_in_host)} 条，"
            f"两边一致 {self.unchanged_count} 条",
        ]
        if self.blockers:
            bits.append("阻塞：" + "；".join(self.blockers))
        return "；".join(bits)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "report_id": self.report_id,
            "provider": self.provider,
            "from_tier": self.from_tier,
            "to_tier": self.to_tier,
            "direction": self.direction,
            "host_count": self.host_count,
            "projection_count": self.projection_count,
            "unchanged_count": self.unchanged_count,
            "only_in_projection": list(self.only_in_projection),
            "only_in_host": list(self.only_in_host),
            "blockers": list(self.blockers),
            "requires_review": self.requires_review,
            "can_apply": self.can_apply,
            "created_at": self.created_at,
            "summary": self.summary(),
        }


# ── 宿主基础记忆的读写（路径解析做成可替换，便于测试） ─────────────────────────


def _memory_dir() -> Path:
    from tools.memory_tool import get_memory_dir

    return get_memory_dir()


def _scope_path(scope: str, slug: Optional[str] = None) -> Path:
    from tools.memory_tool import memory_path

    return memory_path(scope, slug=slug)


def _deletions_path() -> Path:
    return _memory_dir() / "deletions.jsonl"


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _read_scope_entries(scope: str, *, slug: Optional[str] = None) -> List[str]:
    from tools.memory_tool import ENTRY_DELIMITER

    path = _scope_path(scope, slug)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, IOError):
        return []
    if not raw.strip():
        return []
    return [part.strip() for part in raw.split(ENTRY_DELIMITER) if part.strip()]


def read_host_snapshot(*, slug: Optional[str] = None) -> BasicMemorySnapshot:
    """读宿主基础记忆的当前内容。**只读**，不改盘上任何东西。"""
    entries: List[BasicMemoryEntry] = []
    for scope in BASIC_MEMORY_SCOPES:
        for text in _read_scope_entries(scope, slug=slug):
            entries.append(BasicMemoryEntry(scope=scope, text=text))
    return BasicMemorySnapshot(entries=tuple(entries), taken_at=_now())


def read_tombstoned_texts() -> List[str]:
    """墓碑账里被判死的条目正文（``deletions.jsonl``，权威在宿主）。

    投影写入时按它过滤：**墓碑优先于投影**，持 write 档者不能把已删条目复活。
    """
    import json

    path = _deletions_path()
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, IOError):
        return []
    out: List[str] = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue  # 坏行不该让整个账本失效
        text = record.get("text") if isinstance(record, dict) else None
        if isinstance(text, str) and text:
            out.append(text)
    return out


def _append_tombstone(record: Dict[str, Any]) -> Optional[str]:
    """追加一行墓碑。**只有宿主能走到这里**（provider 手上没有这个函数）。"""
    import json

    path = _deletions_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        return str(path)
    except OSError as exc:  # 记不上账不该让删除本身失败
        logger.warning("Failed to append memory tombstone: %s", exc)
        return None


def write_projection(
    entries: Any, *, owner: str, slug: Optional[str] = None
) -> Dict[str, Any]:
    """持 ``write`` 档者写**投影内容**。

    ``entries`` 可以是 ``{scope: [text, ...]}``，也可以是
    ``[{"scope": ..., "text": ...}, ...]``。三条硬规矩：

    * 只有当前 lease 持有者能写（别人调用 ⇒ :class:`BasicMemoryWriteConflict`）；
    * 只碰 ``BASIC_MEMORY_SCOPES`` 里的三份投影文件，``deletions.jsonl`` **永不在内**；
    * **没提到的 scope 一律不动**（投影是镜像，不是整盘覆盖：少传一份不该
      把宿主那份记忆抹成空）；
    * 已被墓碑判死的条目会被**丢掉**，并如实回报（墓碑权威归宿主）。
    """
    if not is_write_holder(owner):
        raise BasicMemoryWriteConflict(
            f"Provider '{owner}' does not hold the write tier "
            f"(holder: {get_tier_registry().write_holder() or 'none'})"
        )

    grouped = _normalize_projection(entries)
    explicit = _explicit_projection_scopes(entries)
    tombstoned = set(read_tombstoned_texts())
    from tools.memory_tool import ENTRY_DELIMITER

    written: Dict[str, List[str]] = {}
    dropped: List[Dict[str, str]] = []
    for scope in BASIC_MEMORY_SCOPES:
        if scope not in explicit:
            continue
        items = grouped.get(scope, [])
        keep: List[str] = []
        for text in items:
            if text in tombstoned:
                dropped.append({"scope": scope, "text": text, "reason": "tombstoned"})
                continue
            keep.append(text)
        path = _scope_path(scope, slug)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(ENTRY_DELIMITER.join(keep), encoding="utf-8")
        except OSError as exc:
            logger.warning("Failed to write basic memory projection %s: %s", path, exc)
            return {
                "ok": False,
                "error": f"write failed for scope '{scope}': {exc}",
                "written": written,
                "dropped_tombstoned": dropped,
                "tombstone_authority": "host",
            }
        written[scope] = keep

    return {
        "ok": True,
        "written_counts": {scope: len(items) for scope, items in written.items()},
        "dropped_tombstoned": dropped,
        "tombstone_authority": "host",
    }


def _explicit_projection_scopes(entries: Any) -> frozenset:
    """这次投影**明确提到**的 scope。没提到的保持原样，不参与覆盖。"""
    if entries is None:
        return frozenset()
    scopes = set()
    if isinstance(entries, dict):
        for scope in entries:
            key = str(scope).strip().lower()
            if key in BASIC_MEMORY_SCOPES:
                scopes.add(key)
        return frozenset(scopes)
    if isinstance(entries, Iterable):
        for item in entries:
            if isinstance(item, dict):
                key = str(item.get("scope", "")).strip().lower()
                if key in BASIC_MEMORY_SCOPES:
                    scopes.add(key)
            elif isinstance(item, str) and item.strip():
                scopes.add("memory")
    return frozenset(scopes)


def _normalize_projection(entries: Any) -> Dict[str, List[str]]:
    grouped: Dict[str, List[str]] = {scope: [] for scope in BASIC_MEMORY_SCOPES}
    if entries is None:
        return grouped
    if isinstance(entries, dict):
        for scope, items in entries.items():
            key = str(scope).strip().lower()
            if key not in grouped:
                continue
            if isinstance(items, str):
                grouped[key].append(items)
            elif isinstance(items, Iterable):
                grouped[key].extend(str(i) for i in items if str(i).strip())
        return grouped
    if isinstance(entries, Iterable):
        for item in entries:
            if isinstance(item, dict):
                key = str(item.get("scope", "")).strip().lower()
                text = item.get("text", "")
                if key in grouped and str(text).strip():
                    grouped[key].append(str(text))
            elif isinstance(item, str) and item.strip():
                grouped["memory"].append(item)
    return grouped


# ── 写入租约（write 档互斥） ─────────────────────────────────────────────────


class BasicMemoryTierRegistry:
    """``write`` 档持有者 + 待裁决的删除提案 + 待确认的对账报告。

    进程内单例（:func:`get_tier_registry`）。持锁是为了「两个 provider 同时启动」
    这条真实路径 —— 谁都别想靠竞态抢到写档。
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._write_holder: Optional[str] = None
        self._proposals: Dict[str, DeletionProposal] = {}
        self._reports: Dict[str, TierChangeReport] = {}

    # -- write 档租约 --

    def write_holder(self) -> Optional[str]:
        with self._lock:
            return self._write_holder

    def is_write_holder(self, name: str) -> bool:
        with self._lock:
            return bool(name) and self._write_holder == name

    def acquire_write(self, name: str) -> None:
        if not isinstance(name, str) or not name.strip():
            raise BasicMemoryTierError("write tier needs a provider name")
        with self._lock:
            holder = self._write_holder
            if holder is None or holder == name:
                self._write_holder = name
                return
            raise BasicMemoryWriteConflict(
                f"Provider '{name}' cannot take the basic-memory write tier — "
                f"'{holder}' already holds it (only one holder at a time)"
            )

    def release_write(self, name: str) -> bool:
        with self._lock:
            if self._write_holder != name:
                return False
            self._write_holder = None
            return True

    # -- 删除提案 --

    def add_proposal(self, proposal: DeletionProposal) -> DeletionProposal:
        with self._lock:
            self._proposals[proposal.proposal_id] = proposal
        return proposal

    def get_proposal(self, proposal_id: str) -> Optional[DeletionProposal]:
        with self._lock:
            return self._proposals.get(proposal_id)

    def pending_proposals(self) -> List[DeletionProposal]:
        with self._lock:
            return [p for p in self._proposals.values() if p.status == "pending"]

    def resolve_proposal(self, proposal_id: str, status: str) -> DeletionProposal:
        with self._lock:
            proposal = self._proposals.get(proposal_id)
            if proposal is None:
                raise BasicMemoryTierError(f"Unknown deletion proposal '{proposal_id}'")
            updated = DeletionProposal(
                proposal_id=proposal.proposal_id,
                scope=proposal.scope,
                text=proposal.text,
                provider=proposal.provider,
                reason=proposal.reason,
                created_at=proposal.created_at,
                status=status,
            )
            self._proposals[proposal_id] = updated
            return updated

    # -- 对账报告 --

    def stage_report(self, report: TierChangeReport) -> TierChangeReport:
        with self._lock:
            if not report.report_id:
                report.report_id = uuid.uuid4().hex[:12]
            if not report.created_at:
                report.created_at = _now()
            self._reports[report.report_id] = report
        return report

    def get_report(self, report_id: str) -> Optional[TierChangeReport]:
        with self._lock:
            return self._reports.get(report_id)

    def drop_report(self, report_id: str) -> bool:
        with self._lock:
            return self._reports.pop(report_id, None) is not None

    def reset(self) -> None:
        with self._lock:
            self._write_holder = None
            self._proposals.clear()
            self._reports.clear()


_registry = BasicMemoryTierRegistry()


def get_tier_registry() -> BasicMemoryTierRegistry:
    return _registry


def reset_tier_registry() -> None:
    """清空租约与待办（测试用；生产上没有「忘了它」这回事）。"""
    _registry.reset()


def is_write_holder(name: str) -> bool:
    return _registry.is_write_holder(name)


# ── 删除提案 → 宿主裁决 ─────────────────────────────────────────────────────


def propose_deletion(
    scope: str, text: str, *, provider: str, reason: str = "", slug: Optional[str] = None
) -> DeletionProposal:
    """持 write 档者的「删除」入口：**只登记提案，不动盘上任何文件**。"""
    if not is_write_holder(provider):
        raise BasicMemoryWriteConflict(
            f"Provider '{provider}' cannot propose basic-memory deletions "
            f"(write tier holder: {get_tier_registry().write_holder() or 'none'})"
        )
    key = str(scope or "").strip().lower()
    if key not in BASIC_MEMORY_SCOPES:
        raise BasicMemoryTierError(
            f"Unknown basic-memory scope '{scope}' (valid: {', '.join(BASIC_MEMORY_SCOPES)})"
        )
    proposal = DeletionProposal(
        proposal_id=uuid.uuid4().hex[:12],
        scope=key,
        text=str(text or ""),
        provider=provider,
        reason=str(reason or ""),
        created_at=_now(),
    )
    return get_tier_registry().add_proposal(proposal)


def adjudicate_deletion(
    proposal_id: str, *, approve: bool, actor: str = "host", slug: Optional[str] = None
) -> Dict[str, Any]:
    """宿主裁决一条删除提案。**只有这里会删条目、只有这里会写墓碑。**

    ``approve=False`` ⇒ 提案关闭、条目不动、账本不动（驳回也要留痕）。
    """
    registry = get_tier_registry()
    proposal = registry.get_proposal(proposal_id)
    if proposal is None:
        return {"ok": False, "error": f"Unknown deletion proposal '{proposal_id}'"}
    if proposal.status != "pending":
        return {
            "ok": False,
            "error": f"Proposal '{proposal_id}' already {proposal.status}",
            "status": proposal.status,
        }

    if not approve:
        registry.resolve_proposal(proposal_id, "rejected")
        return {
            "ok": True,
            "approved": False,
            "proposal_id": proposal_id,
            "deleted": False,
            "tombstone": None,
        }

    from tools.memory_tool import ENTRY_DELIMITER

    path = _scope_path(proposal.scope, slug)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, IOError):
        raw = ""
    entries = [part.strip() for part in raw.split(ENTRY_DELIMITER)] if raw.strip() else []
    kept = [entry for entry in entries if entry and entry != proposal.text]
    removed = len(entries) - len(kept) if raw.strip() else 0
    if removed <= 0:
        registry.resolve_proposal(proposal_id, "rejected")
        return {
            "ok": False,
            "approved": True,
            "proposal_id": proposal_id,
            "deleted": False,
            "error": "entry not found in host basic memory — nothing deleted",
        }

    try:
        path.write_text(ENTRY_DELIMITER.join(kept), encoding="utf-8")
    except OSError as exc:
        return {"ok": False, "proposal_id": proposal_id, "error": f"delete failed: {exc}"}

    ledger = _append_tombstone(
        {
            "ts": _now(),
            "scope": proposal.scope,
            "agent": slug or "",
            "text": proposal.text,
            "left": len(kept),
            "adjudicated_by": actor,
            "requested_by": proposal.provider,
            "proposal_id": proposal.proposal_id,
            "reason": proposal.reason,
        }
    )
    registry.resolve_proposal(proposal_id, "approved")
    return {
        "ok": True,
        "approved": True,
        "proposal_id": proposal_id,
        "deleted": True,
        "tombstone": ledger,
        "tombstone_authority": "host",
    }


# ── 升降档：全量对账 → 报告 → 确认 → 生效 ───────────────────────────────────


def _entry_map(items: Sequence[BasicMemoryEntry]) -> Dict[str, BasicMemoryEntry]:
    return {item.id: item for item in items}


def _coerce_entries(source: Any) -> List[BasicMemoryEntry]:
    if isinstance(source, BasicMemorySnapshot):
        return list(source.entries)
    out: List[BasicMemoryEntry] = []
    if isinstance(source, dict):
        for scope, items in source.items():
            key = str(scope).strip().lower()
            if key not in BASIC_MEMORY_SCOPES:
                continue
            if isinstance(items, str):
                out.append(BasicMemoryEntry(scope=key, text=items))
            elif isinstance(items, Iterable):
                out.extend(BasicMemoryEntry(scope=key, text=str(i)) for i in items if str(i).strip())
        return out
    if isinstance(source, Iterable):
        for item in source:
            if isinstance(item, BasicMemoryEntry):
                out.append(item)
            elif isinstance(item, dict) and str(item.get("text", "")).strip():
                scope = str(item.get("scope", "memory")).strip().lower()
                if scope in BASIC_MEMORY_SCOPES:
                    out.append(BasicMemoryEntry(scope=scope, text=str(item["text"])))
    return out


def reconcile(
    *,
    provider: str,
    from_tier: str,
    to_tier: str,
    host: Any,
    projection: Any,
    host_slug: Optional[str] = None,
    projection_slug: Optional[str] = None,
) -> TierChangeReport:
    """宿主现有条目 ⇄ 投影内容的**全量**对账（不抽样、不比首尾）。

    ``host`` / ``projection`` 既可以是 :class:`BasicMemorySnapshot`，也可以是
    ``{scope: [text, ...]}``。``host=None`` 时读盘上真实的基础记忆。
    """
    host_entries = _coerce_entries(read_host_snapshot(slug=host_slug) if host is None else host)
    projection_entries = _coerce_entries(projection)

    host_map = _entry_map(host_entries)
    projection_map = _entry_map(projection_entries)

    only_in_projection = [
        entry.as_dict() for eid, entry in projection_map.items() if eid not in host_map
    ]
    only_in_host = [entry.as_dict() for eid, entry in host_map.items() if eid not in projection_map]
    unchanged = len([eid for eid in projection_map if eid in host_map])

    from_rank, to_rank = tier_rank(from_tier), tier_rank(to_tier)
    if to_rank > from_rank:
        direction = "upgrade"
    elif to_rank < from_rank:
        direction = "downgrade"
    else:
        direction = "noop"

    blockers: List[str] = []
    pending = get_tier_registry().pending_proposals()
    if pending:
        blockers.append(
            f"{len(pending)} 条删除提案还没裁决（tombstone 归宿主，升降档前必须先裁决）"
        )
    if direction == "downgrade" and from_tier == "write":
        holder = get_tier_registry().write_holder()
        if holder == provider and only_in_projection:
            blockers.append(
                f"降档前投影里还有 {len(only_in_projection)} 条宿主没有的条目"
                "（先决定这些条目是落回宿主还是丢弃）"
            )

    return TierChangeReport(
        provider=provider,
        from_tier=normalize_tier(from_tier),
        to_tier=normalize_tier(to_tier),
        direction=direction,
        only_in_projection=only_in_projection,
        only_in_host=only_in_host,
        unchanged_count=unchanged,
        host_count=len(host_entries),
        projection_count=len(projection_entries),
        blockers=blockers,
        created_at=_now(),
    )


def plan_tier_change(
    *,
    provider: str,
    from_tier: str,
    to_tier: str,
    host: Any = None,
    projection: Any = None,
    host_slug: Optional[str] = None,
) -> TierChangeReport:
    """生成报告并挂起。**这一步不动租约、不动盘上文件。**"""
    report = reconcile(
        provider=provider,
        from_tier=from_tier,
        to_tier=to_tier,
        host=host,
        projection=projection,
        host_slug=host_slug,
    )
    report = get_tier_registry().stage_report(report)
    logger.info("Basic-memory tier change staged: %s", report.summary())
    return report


def apply_tier_change(
    report_id: str, *, approved: bool = False, current_tier: Optional[str] = None
) -> TierChangeReport:
    """让挂起的报告生效。

    两条闸门：有 ``blockers`` ⇒ 直接拒；有差异而 ``approved`` 为假 ⇒ 也拒
    （「先出差异报告再允许生效」不是建议，是前置条件）。
    """
    registry = get_tier_registry()
    report = registry.get_report(report_id)
    if report is None:
        raise BasicMemoryTierChangeRejected(f"Unknown tier change report '{report_id}'")
    if report.blockers:
        raise BasicMemoryTierChangeRejected(
            "Tier change blocked: " + "；".join(report.blockers)
        )
    if report.requires_review and not approved:
        raise BasicMemoryTierChangeRejected(
            f"Tier change for '{report.provider}' needs review before it can take effect: "
            f"only-in-projection={len(report.only_in_projection)}, "
            f"only-in-host={len(report.only_in_host)}"
        )

    target = normalize_tier(report.to_tier)
    if target == "write":
        registry.acquire_write(report.provider)
    elif current_tier is None or normalize_tier(current_tier) == "write":
        registry.release_write(report.provider)

    registry.drop_report(report_id)
    logger.info("Basic-memory tier change applied: %s", report.summary())
    return report


# ── 按档位构造 provider 上下文（装配期裁剪） ─────────────────────────────────

_SLOTS = (
    "provider_name",
    "tier",
    "capabilities",
    "read_basic_memory_snapshot",
    "write_basic_memory_projection",
    "propose_basic_memory_deletion",
)


class BasicMemoryContext:
    """按档位构造的**窄**上下文。超档的接口**不存在**（``hasattr`` 为假）。

    用 ``__slots__`` 就是为了这件事：没赋值 = 访问不到，而不是「存在但一用就抛错」。
    """

    __slots__ = _SLOTS

    def __init__(self, provider_name: str, tier: str) -> None:
        self.provider_name = provider_name
        self.tier = normalize_tier(tier)
        self.capabilities = tier_capabilities(self.tier)

        if CAP_READ in self.capabilities:
            self.read_basic_memory_snapshot = self._read_snapshot
        if CAP_WRITE in self.capabilities:
            self.write_basic_memory_projection = self._write_projection
        if CAP_PROPOSE_DELETE in self.capabilities:
            self.propose_basic_memory_deletion = self._propose_deletion

    # -- 注入进来的接口（按档位存在） --

    def _read_snapshot(self, *, slug: Optional[str] = None) -> BasicMemorySnapshot:
        return read_host_snapshot(slug=slug)

    def _write_projection(self, entries: Any, *, slug: Optional[str] = None) -> Dict[str, Any]:
        return write_projection(entries, owner=self.provider_name, slug=slug)

    def _propose_deletion(
        self, scope: str, text: str, *, reason: str = "", slug: Optional[str] = None
    ) -> DeletionProposal:
        return propose_deletion(
            scope, text, provider=self.provider_name, reason=reason, slug=slug
        )

    # -- 永远不存在的东西 --

    def __repr__(self) -> str:  # pragma: no cover - 诊断用
        granted = ",".join(sorted(self.capabilities)) or "-"
        return f"<BasicMemoryContext {self.provider_name} tier={self.tier} caps={granted}>"


def build_context(provider_name: str, tier: str) -> BasicMemoryContext:
    """装配期唯一入口：给哪个 provider、哪一档，就构造哪个宽度的上下文。"""
    return BasicMemoryContext(provider_name, tier)


def has_capability(context: Any, capability: str) -> bool:
    caps = getattr(context, "capabilities", frozenset())
    return capability in caps


def resolve_provider_tier(provider: Any) -> Optional[str]:
    """provider 自己声明的档位；**没声明就是 ``None``（老行为，不裁剪）**。

    显式声明才受档位约束，是为了不让「今天已经装着的 provider」在升级后
    悄悄失去写入镜像；等这批 provider 都补上声明，再把这层兼容收紧。
    """
    raw = getattr(provider, "basic_memory_access", None)
    if raw is None:
        return None
    if not is_valid_tier(raw):
        logger.warning(
            "Memory provider '%s': unknown basic_memory_access %r — treated as 'none'",
            getattr(provider, "name", "?"),
            raw,
        )
    return normalize_tier(raw)
