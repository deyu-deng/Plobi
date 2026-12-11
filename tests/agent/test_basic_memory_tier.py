"""基础记忆能力档位（basic memory access tier）的测试。

盯的是四条不变量：

1. 档位是**声明**出来的（manifest ``basic_memory_access``），写错值当 ``none``；
2. **装配期裁剪** —— 超档的接口在上下文里根本不存在，而不是运行期抛错；
3. ``write`` 档**同一时刻只有一个持有者**，第二个声明者加载被拒；
4. ``deletions.jsonl`` 的墓碑**只归宿主**，持 write 档者只能提案、只能写投影。
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from agent import basic_memory_tier as tier_mod  # noqa: E402
from agent.basic_memory_tier import (  # noqa: E402
    BasicMemoryContext,
    BasicMemoryWriteConflict,
    BasicMemoryTierChangeRejected,
    BASIC_MEMORY_SCOPES,
    apply_tier_change,
    build_context,
    get_tier_registry,
    normalize_tier,
    plan_tier_change,
    propose_deletion,
    read_host_snapshot,
    reset_tier_registry,
    write_projection,
)
from agent.memory_manager import MemoryManager  # noqa: E402
from agent.memory_provider import MemoryProvider  # noqa: E402


# ── 测试替身 ────────────────────────────────────────────────────────────────


class _StubProvider(MemoryProvider):
    """最小可注册 provider；``basic_memory_access`` 由每个用例自己给。"""

    def __init__(self, name: str, tier: Optional[str] = None) -> None:
        self._name = name
        if tier is not None:
            self.basic_memory_access = tier

    @property
    def name(self) -> str:
        return self._name

    def is_available(self) -> bool:
        return True

    def initialize(self, session_id: str, **kwargs) -> None:
        return None

    def system_prompt_block(self) -> str:
        return ""

    def prefetch(self, query: str, **kwargs) -> str:
        return ""

    def queue_prefetch(self, query: str, **kwargs) -> None:
        return None

    def sync_turn(self, user_content: str, assistant_content: str, **kwargs) -> None:
        return None

    def get_tool_schemas(self) -> List[Dict[str, Any]]:
        return []

    def handle_tool_call(self, tool_name: str, args: Dict[str, Any], **kwargs) -> str:
        return ""

    def shutdown(self) -> None:
        return None

    def get_config_schema(self) -> Dict[str, Any]:
        return {}

    def save_config(self, values: Dict[str, Any], plobi_home: Optional[str] = None) -> None:
        return None

    def backup_paths(self) -> List[str]:
        return []


@pytest.fixture(autouse=True)
def _isolated_memory(tmp_path, monkeypatch):
    """把宿主基础记忆目录指向 tmp，并清掉租约/提案的进程内状态。"""
    memory_dir = tmp_path / "memory"
    (memory_dir / "agents" / "default").mkdir(parents=True, exist_ok=True)
    files = {"global": tmp_path / "GLOBAL.md", "user": tmp_path / "USER.md",
             "memory": memory_dir / "agents" / "default" / "MEMORY.md"}

    monkeypatch.setattr(tier_mod, "_memory_dir", lambda: memory_dir)
    monkeypatch.setattr(
        tier_mod, "_scope_path", lambda scope, slug=None: files[scope]
    )
    monkeypatch.setattr(
        tier_mod, "_deletions_path", lambda: memory_dir / "deletions.jsonl"
    )
    reset_tier_registry()
    yield memory_dir
    reset_tier_registry()


# ── ① 档位声明 ──────────────────────────────────────────────────────────────


def test_tier_normalization_fails_closed():
    assert normalize_tier("read") == "read"
    assert normalize_tier(" WRITE ") == "write"
    assert normalize_tier("none") == "none"
    # 写错值绝不升级成写权限
    assert normalize_tier("write!") == "none"
    assert normalize_tier("rw") == "none"
    assert normalize_tier(None) == "none"
    assert normalize_tier(True) == "none"


def test_manifest_defaults_to_none_and_records_declaration(tmp_path):
    from plobi_cli.plugins import get_plugin_manager

    plugin_dir = tmp_path / "plain-plugin"
    plugin_dir.mkdir()
    (plugin_dir / "__init__.py").write_text("def register(ctx):\n    pass\n")
    manifest = plugin_dir / "plugin.yaml"
    manifest.write_text("name: plain-plugin\nversion: 1.0.0\n")

    parsed = get_plugin_manager()._parse_manifest(
        manifest, plugin_dir, "user", "plain-plugin"
    )
    assert parsed is not None
    assert parsed.basic_memory_access == "none"
    assert parsed.basic_memory_access_declared is False


@pytest.mark.parametrize("declared,expected", [("read", "read"), ("write", "write"),
                                               ("NONE", "none"), ("bogus", "none")])
def test_manifest_reads_declared_tier(tmp_path, declared, expected):
    from plobi_cli.plugins import get_plugin_manager

    plugin_dir = tmp_path / f"mem-{declared}"
    plugin_dir.mkdir()
    (plugin_dir / "__init__.py").write_text("def register(ctx):\n    pass\n")
    manifest = plugin_dir / "plugin.yaml"
    manifest.write_text(
        "name: mem-provider\n"
        "version: 1.0.0\n"
        "provides_memory_provider: true\n"
        f"basic_memory_access: {declared}\n"
    )

    parsed = get_plugin_manager()._parse_manifest(
        manifest, plugin_dir, "user", "mem-provider"
    )
    assert parsed is not None
    assert parsed.basic_memory_access == expected
    assert parsed.basic_memory_access_declared is True


# ── ② 装配期裁剪 ────────────────────────────────────────────────────────────


def test_read_tier_context_has_no_write_surface():
    ctx = build_context("poyi", "read")
    assert ctx.tier == "read"
    assert hasattr(ctx, "read_basic_memory_snapshot")
    # 超档接口**不存在**（hasattr 直接是假，不是"存在但一用就抛"）
    assert not hasattr(ctx, "write_basic_memory_projection")
    assert not hasattr(ctx, "propose_basic_memory_deletion")


def test_none_tier_context_is_empty():
    ctx = build_context("poyi", "none")
    for attr in (
        "read_basic_memory_snapshot",
        "write_basic_memory_projection",
        "propose_basic_memory_deletion",
    ):
        assert not hasattr(ctx, attr), attr


def test_write_tier_context_has_no_tombstone_surface():
    ctx = build_context("poyi", "write")
    assert hasattr(ctx, "write_basic_memory_projection")
    assert hasattr(ctx, "propose_basic_memory_deletion")
    # 墓碑永远不注入：上下文里任何"删了算数"的入口都不该有
    for attr in dir(ctx):
        assert "tombstone" not in attr
        assert "delete" not in attr or attr == "propose_basic_memory_deletion"


def test_manager_injects_narrow_context_by_tier():
    manager = MemoryManager()
    read_provider = _StubProvider("reader", tier="read")
    manager.add_provider(read_provider)

    ctx = manager.basic_memory_context("reader")
    assert isinstance(ctx, BasicMemoryContext)
    assert manager.basic_memory_tier_of("reader") == "read"
    assert read_provider.basic_memory_context is ctx
    assert not hasattr(ctx, "write_basic_memory_projection")


def test_manager_leaves_undeclared_provider_untouched():
    manager = MemoryManager()
    legacy = _StubProvider("legacy")  # 没声明档位 = 老行为
    manager.add_provider(legacy)
    assert manager.basic_memory_context("legacy") is None
    assert not hasattr(legacy, "basic_memory_context")


# ── ③ write 档互斥 ──────────────────────────────────────────────────────────


def test_second_write_provider_is_rejected_at_load():
    manager = MemoryManager()
    first = _StubProvider("alpha", tier="write")
    second = _StubProvider("beta", tier="write")

    manager.add_provider(first)
    manager.add_provider(second)  # 冲突 ⇒ 拒绝加载，不是两个都装上

    assert [p.name for p in manager.providers] == ["alpha"]
    assert get_tier_registry().write_holder() == "alpha"


def test_registry_lease_is_exclusive_and_reentrant():
    registry = get_tier_registry()
    registry.acquire_write("alpha")
    registry.acquire_write("alpha")  # 同一家重复取租约不炸
    with pytest.raises(BasicMemoryWriteConflict):
        registry.acquire_write("beta")
    assert registry.release_write("alpha") is True
    registry.acquire_write("beta")  # 前一个放手，后一个才拿得到
    assert registry.write_holder() == "beta"


# ── ④ 升降档全量对账 ────────────────────────────────────────────────────────


def _seed_host(scope: str, texts: List[str]) -> None:
    from tools.memory_tool import ENTRY_DELIMITER

    path = tier_mod._scope_path(scope)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(ENTRY_DELIMITER.join(texts), encoding="utf-8")


def test_reconcile_reports_both_directions():
    _seed_host("global", ["host-only-entry", "shared-entry"])
    projection = {"global": ["shared-entry", "projection-only-entry"]}

    report = plan_tier_change(
        provider="poyi", from_tier="none", to_tier="read",
        host=None, projection=projection,
    )
    assert report.host_count == 2
    assert report.projection_count == 2
    assert report.unchanged_count == 1
    assert [e["text"] for e in report.only_in_host] == ["host-only-entry"]
    assert [e["text"] for e in report.only_in_projection] == ["projection-only-entry"]
    assert report.requires_review is True


def test_tier_change_needs_review_before_it_can_take_effect():
    _seed_host("global", ["host-only-entry"])
    report = plan_tier_change(
        provider="poyi", from_tier="none", to_tier="read",
        host=None, projection={"global": ["projection-only-entry"]},
    )

    with pytest.raises(BasicMemoryTierChangeRejected):
        apply_tier_change(report.report_id)  # 有差异、人还没点头 ⇒ 拒绝生效

    applied = apply_tier_change(report.report_id, approved=True)
    assert applied.to_tier == "read"


def test_pending_deletion_proposal_blocks_tier_change():
    manager = MemoryManager()
    manager.add_provider(_StubProvider("wid", tier="write"))
    ctx = manager.basic_memory_context("wid")

    _seed_host("memory", ["doomed-entry"])
    proposal = ctx.propose_basic_memory_deletion("memory", "doomed-entry", reason="试")

    report = plan_tier_change(
        provider="wid", from_tier="write", to_tier="read",
        host=None, projection={"memory": []},
    )
    assert report.blockers, "未裁决的提案必须挡住升降档"
    with pytest.raises(BasicMemoryTierChangeRejected):
        apply_tier_change(report.report_id, approved=True)

    # 裁决之后才放行
    tier_mod.adjudicate_deletion(proposal.proposal_id, approve=True)
    report2 = plan_tier_change(
        provider="wid", from_tier="write", to_tier="read",
        host=None, projection={"memory": []},
    )
    assert report2.blockers == []
    apply_tier_change(report2.report_id, approved=True)
    assert get_tier_registry().write_holder() is None


# ── ⑤ 墓碑权威归宿主 ────────────────────────────────────────────────────────


def test_projection_write_drops_tombstoned_entries(_isolated_memory):
    _seed_host("memory", ["keep-me", "already-deleted"])
    deleted = propose_deletion  # noqa: F841  (仅为可读性)
    _seed_host("memory", ["keep-me", "already-deleted"])

    # 宿主先删一条，账本记下来
    tier_mod._append_tombstone(
        {"ts": "2026-12-12 10:00:00", "scope": "memory", "text": "already-deleted"}
    )

    manager = MemoryManager()
    manager.add_provider(_StubProvider("writer", tier="write"))
    ctx = manager.basic_memory_context("writer")

    result = ctx.write_basic_memory_projection(
        {"memory": ["keep-me", "already-deleted", "new-entry"]}
    )
    assert result["ok"] is True
    assert result["tombstone_authority"] == "host"
    assert [d["text"] for d in result["dropped_tombstoned"]] == ["already-deleted"]

    from tools.memory_tool import ENTRY_DELIMITER

    written = tier_mod._scope_path("memory").read_text(encoding="utf-8")
    assert written.split(ENTRY_DELIMITER) == ["keep-me", "new-entry"]


def test_write_projection_refuses_non_holder():
    manager = MemoryManager()
    manager.add_provider(_StubProvider("reader", tier="read"))
    with pytest.raises(BasicMemoryWriteConflict):
        write_projection({"memory": ["x"]}, owner="reader")


def test_proposal_then_host_adjudication_writes_the_ledger():
    manager = MemoryManager()
    manager.add_provider(_StubProvider("writer", tier="write"))
    ctx = manager.basic_memory_context("writer")

    _seed_host("memory", ["entry-a", "entry-b"])
    proposal = ctx.propose_basic_memory_deletion("memory", "entry-a", reason="重复")

    # 提案阶段：盘上什么都没变，账本也没动
    from tools.memory_tool import ENTRY_DELIMITER

    assert tier_mod._scope_path("memory").read_text(encoding="utf-8").split(
        ENTRY_DELIMITER
    ) == ["entry-a", "entry-b"]
    assert tier_mod.read_tombstoned_texts() == []

    # 宿主裁决：宿主删、宿主记账
    outcome = tier_mod.adjudicate_deletion(proposal.proposal_id, approve=True)
    assert outcome["ok"] is True and outcome["deleted"] is True
    assert outcome["tombstone_authority"] == "host"
    assert tier_mod._scope_path("memory").read_text(encoding="utf-8").split(
        ENTRY_DELIMITER
    ) == ["entry-b"]
    assert tier_mod.read_tombstoned_texts() == ["entry-a"]

    # 提案只能被裁决一次
    again = tier_mod.adjudicate_deletion(proposal.proposal_id, approve=True)
    assert again["ok"] is False


def test_rejected_proposal_deletes_nothing():
    manager = MemoryManager()
    manager.add_provider(_StubProvider("writer", tier="write"))
    ctx = manager.basic_memory_context("writer")
    _seed_host("memory", ["must-stay"])

    proposal = ctx.propose_basic_memory_deletion("memory", "must-stay")
    outcome = tier_mod.adjudicate_deletion(proposal.proposal_id, approve=False)

    assert outcome["approved"] is False and outcome["deleted"] is False
    assert tier_mod.read_tombstoned_texts() == []
    from tools.memory_tool import ENTRY_DELIMITER

    assert tier_mod._scope_path("memory").read_text(encoding="utf-8").split(
        ENTRY_DELIMITER
    ) == ["must-stay"]


def test_snapshot_only_covers_basic_scopes():
    _seed_host("global", ["g1"])
    _seed_host("user", ["u1"])
    _seed_host("memory", ["m1"])
    snapshot = read_host_snapshot()
    assert snapshot.by_scope() == {"global": ["g1"], "user": ["u1"], "memory": ["m1"]}
    assert set(snapshot.by_scope()).issubset(set(BASIC_MEMORY_SCOPES))
