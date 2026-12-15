"""Three-part memory shape (裁定 181): GLOBAL + per-agent + USER, plus the conductor digest.

These are the 判据 of 任务书第 2 步 (``Plobi-Internal/tasks/wp-profile-cancel-all-task.md``),
each pinned to a runnable assertion:

  ① 两个 Agent 各写一条，互相读不到对方那份，但都读得到 GLOBAL.md
  ② 晋升要人批：未批的候选不进 GLOBAL.md，dry-run 产物带 sha256
  ③ 注入合计等于三份之和（走真正的 system-prompt 消费方，不止测函数）
  ④ conductor 读得到各 Agent 的 STATUS 摘要，读不到任何 Agent 的 MEMORY.md 全文
  ⑤ 三份上限来自三个配置键；读路径不再按分身家解析

Everything runs against a temp ``PLOBI_HOME`` through the code's own resolvers —
no hand-built paths, no gateway, zero quota.
"""

import json
from types import SimpleNamespace

import pytest

from tools import memory_tool as mt
from toolsets import TOOLSETS as _TOOLSETS

TOOLSETS_EXPOSED = set(_TOOLSETS['memory']['tools'])


@pytest.fixture()
def mem_root(tmp_path, monkeypatch):
    """A fake install: PLOBI_HOME == the shared root (no profiles involved)."""
    root = tmp_path / "plobihome"
    root.mkdir()
    monkeypatch.setenv("PLOBI_HOME", str(root))
    monkeypatch.delenv("PLOBI_AGENT_ID", raising=False)
    monkeypatch.setattr(mt, "get_shared_plobi_root", lambda: root)
    return root


def _store_for(slug, **limits):
    """Build + load a store for one agent identity, the way agent_init does."""
    kwargs = {"memory_char_limit": 2200, "user_char_limit": 1375,
              "global_char_limit": 2200, "status_char_limit": 200,
              "conductor_status_char_limit": 1500}
    kwargs.update(limits)
    store = mt.MemoryStore(slug=slug, **kwargs)
    store.load_from_disk()
    return store


def _fake_agent(store, **overrides):
    """A stand-in shaped like the real prompt builder expects.

    Same attribute set as ``tests/agent/test_platform_hint_desktop._make_agent``:
    判据③ 要的是「拿一次真实 prompt 快照数出来」，所以这里走真的
    ``build_system_prompt_parts``，不复制它的逻辑。
    """
    base = dict(
        load_soul_identity=False,
        skip_context_files=True,
        valid_tool_names=[],
        platform="",
        active_profile="default",
        _task_completion_guidance=False,
        _tool_use_enforcement=False,
        _environment_probe=False,
        _kanban_worker_guidance="",
        _memory_store=store,
        _memory_enabled=True,
        _user_profile_enabled=True,
        _memory_manager=None,
        _platform_hint_overrides={},
        model="",
        provider="",
        pass_session_id=False,
        session_id="",
    )
    base.update(overrides)
    return SimpleNamespace(**base)


# --------------------------------------------------------------------------- #
# 布局：三份住在共享根下，按 Agent 身份分持
# --------------------------------------------------------------------------- #

def test_layout_is_shared_root_not_the_active_home(mem_root):
    """GLOBAL / per-agent MEMORY / STATUS / USER all live under ``<共享根>/memory``."""
    store = _store_for("aura")
    memory_root = mem_root / "memory"
    assert store._path_for("global") == memory_root / "GLOBAL.md"
    assert store._path_for("user") == memory_root / "USER.md"
    assert store._path_for("memory") == memory_root / "agents" / "aura" / "MEMORY.md"
    # STATUS 是一个文件：一家一节，不按 Agent 分家（用户 11-19 22:39）
    assert store._path_for("status") == memory_root / "STATUS.md"
    # 另一家的路径跟着身份走，不跟着家走
    assert _store_for("nuclide")._path_for("memory") == (
        memory_root / "agents" / "nuclide" / "MEMORY.md")


def test_every_scope_stays_inside_the_memory_root(mem_root):
    store = _store_for("aura")
    for scope in ("global", "memory", "status", "user"):
        assert store._path_for(scope).is_relative_to(mem_root / "memory")


def test_profile_home_never_resolves_a_second_ledger(mem_root, monkeypatch):
    """判据⑤：记忆不再按分身家解析，分身家那个残留的 ``memories/`` 没人读。

    ``PLOBI_HOME`` 指到 ``<root>/profiles/<name>`` 时读路径必须回到共享根那一份；
    存量那些 ``memories/`` 原地留着（本刀一个字节不碰），但不再被读。
    """
    profile = mem_root / "profiles" / "l2-course-ee"
    (profile / "memories").mkdir(parents=True)
    (profile / "memories" / "MEMORY.md").write_text("另一个分身的残留", encoding="utf-8")
    monkeypatch.setenv("PLOBI_HOME", str(profile))

    store = _store_for("l2-course-ee")
    assert store._path_for("memory") == (
        mem_root / "memory" / "agents" / "l2-course-ee" / "MEMORY.md")
    assert not str(store._path_for("memory")).startswith(str(profile))
    # 存量那一份原样在那儿，且读不到它
    assert (profile / "memories" / "MEMORY.md").read_text(encoding="utf-8") == "另一个分身的残留"
    assert "另一个分身的残留" not in (store.format_for_system_prompt("memory") or "")


# --------------------------------------------------------------------------- #
# ① 各 Agent 读写自己那份，GLOBAL 与 USER 共用
# --------------------------------------------------------------------------- #

def test_two_agents_do_not_see_each_other_but_share_global(mem_root):
    aura = _store_for("aura")
    course = _store_for("l2-course-aerobics")

    assert aura.add("memory", "Aura 只知道自己那条")["success"] is True
    assert course.add("memory", "课程分身只知道自己那条")["success"] is True
    aura.add("global", "跨 Agent 都成立的一条")

    aura_block = _store_for("aura").format_for_system_prompt("memory") or ""
    course_block = _store_for("l2-course-aerobics").format_for_system_prompt("memory") or ""

    assert "Aura 只知道自己那条" in aura_block
    assert "课程分身只知道自己那条" not in aura_block
    assert "课程分身只知道自己那条" in course_block
    # 两份都读得到全局那一层
    assert "跨 Agent 都成立的一条" in aura_block
    assert "跨 Agent 都成立的一条" in course_block
    # 画像仍一份
    assert aura._path_for("user") == course._path_for("user")


def test_status_is_one_shared_file_while_own_memory_stays_per_agent(mem_root):
    store = _store_for("aura")
    store.add("status", "在做课表")
    store.add("memory", "课表这条规则的依据")
    status = mem_root / "memory" / "STATUS.md"
    own = mem_root / "memory" / "agents" / "aura" / "MEMORY.md"
    assert "## aura" in status.read_text(encoding="utf-8")
    assert "在做课表" in status.read_text(encoding="utf-8")
    assert "在做课表" not in own.read_text(encoding="utf-8")


# --------------------------------------------------------------------------- #
# ② 晋升走已有的待确认层：未批不进 GLOBAL.md，dry-run 带 sha256
# --------------------------------------------------------------------------- #

def test_writing_the_global_scope_stages_with_hashes_and_writes_nothing(mem_root):
    """判据②：晋升要人批 —— 未批的候选一个字都不进 GLOBAL.md，dry-run 产物带 sha256。

    形状按裁 185 摆：模型递的还是「把这条写进这个作用域」这一件原子事，
    ``action`` 仍是 add／replace／remove，**没有 promote 那种要它猜对的分支**；
    要人点头是 ``global`` 这个位置自己的规则。
    """
    from tools import write_approval as wa

    store = _store_for("aura")
    out = mt.memory_tool(
        action="add", target="global",
        content="这台机的后端测试入口只有 scripts/run_tests.sh",
        source="surface/dossiers/projects/Plobi/plan.md",
        store=store,
    )
    result = json.loads(out)
    assert result["staged"] is True
    assert len(result["base_sha256"]) == 64, "dry-run 要带上当前 GLOBAL.md 的 sha256"
    assert len(result["plan_sha256"]) == 64

    assert not (mem_root / "memory" / "GLOBAL.md").exists(), "未批的候选不许进 GLOBAL.md"
    pending = wa.list_pending(wa.MEMORY)
    assert [r["id"] for r in pending] == [result["pending_id"]]
    payload = pending[0]["payload"]
    assert payload["target"] == "global" and payload["action"] == "add"
    assert "run_tests.sh" in payload["content"]
    assert payload["base_sha256"] == result["base_sha256"]

    # 人批之后才落 GLOBAL.md —— 同一个 store、同一条路径。
    assert mt.apply_memory_pending(payload, store)["success"] is True
    written = (mem_root / "memory" / "GLOBAL.md").read_text(encoding="utf-8")
    assert "run_tests.sh" in written
    assert "出处 surface/dossiers/projects/Plobi/plan.md" in written


def test_global_stays_approval_only_even_with_the_write_gate_off(mem_root):
    """``memory.write_approval`` 关着（出厂默认）也不许把全局那一格写成直写。

    那道闸管的是自己那份／画像要不要每次都问；全局那一份的规则独立且恒定：
    计划 + 哈希 + 点头。这里断的是「闸关着时仍然只落待确认层」。
    """
    from tools import write_approval as wa

    assert wa.write_approval_enabled(wa.MEMORY) is False, (
        "本条测的是默认关闸的形状；把闸开着去测就测不到东西了"
    )
    store = _store_for("aura")
    result = json.loads(mt.memory_tool(action="add", target="global",
                                       content="跨 Agent 都成立的一条", store=store))
    assert result["staged"] is True, f"关闸时全局写被直放：{result}"
    assert not (mem_root / "memory" / "GLOBAL.md").exists()


def test_batch_shape_on_the_global_scope_stages_as_one_record(mem_root):
    from tools import write_approval as wa

    store = _store_for("aura")
    result = json.loads(mt.memory_tool(
        target="global",
        operations=[{"action": "add", "content": "全局第一条"},
                    {"action": "add", "content": "全局第二条"}],
        store=store,
    ))
    assert result["staged"] is True
    pending = wa.get_pending(wa.MEMORY, result["pending_id"])
    assert pending["payload"]["action"] == "batch"
    assert len(pending["payload"]["operations"]) == 2
    assert not (mem_root / "memory" / "GLOBAL.md").exists()


def test_tool_surface_stays_atomic_with_four_data_locations(mem_root):
    """裁 185：``action`` 只有 add／replace／remove；``target`` 是四个数据位置。

    多一个"业务分支"参数就多一处模型必须猜对才走得对的地方（10-17 那颗 P0 的成因）。
    """
    props = mt.MEMORY_SCHEMA["parameters"]["properties"]
    assert props["action"]["enum"] == ["add", "replace", "remove"]
    assert set(props["target"]["enum"]) == {"memory", "user", "status", "global"}
    assert set(mt.MEMORY_SCOPES) == {"global", "memory", "status", "user"}
    assert "source" in props, "出处指针是这三份能只留 2200 字的唯一理由"

    store = _store_for("aura")
    result = json.loads(mt.memory_tool(action="add", target="project",
                                       content="按项目分？", store=store))
    assert result["success"] is False


def test_approved_promotion_is_refused_when_global_moved_since(mem_root):
    """批准绑的是它当时看到的那份 GLOBAL.md。

    排队期间全局那一份被别的批准动过 ⇒ 这一笔过期，拒掉，不盖别人写进去的内容
    （同 ``plobi/mind/proposal.py`` 那条「each change carries the old bytes」）。
    """
    store = _store_for("aura")
    payload = {
        "action": "add", "target": "global", "content": "旧世界的一条事实",
        "base_sha256": mt._file_sha(store._path_for("global")),
    }
    path = store._path_for("global")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("别人已经批进去的新内容", encoding="utf-8")

    refused = mt.apply_memory_pending(payload, _store_for("aura"))
    assert refused["success"] is False and "changed since" in refused["error"]
    assert path.read_text(encoding="utf-8") == "别人已经批进去的新内容"


# --------------------------------------------------------------------------- #
# ③ 注入合计 ＝ 三份之和（走真正的 system-prompt 消费方）
# --------------------------------------------------------------------------- #

def test_injected_memory_block_equals_the_three_parts(mem_root):
    from agent.system_prompt import build_system_prompt_parts

    store = _store_for("aura")
    store.add("global", "全局那一份的内容")
    store.add("memory", "本 Agent 那一份的内容")
    store.add("user", "画像那一份的内容")
    store.add("status", "我这几天的近况")

    reloaded = _store_for("aura")
    global_part = reloaded._render_block("global", reloaded.global_entries)
    own_part = reloaded._render_block("memory", reloaded.memory_entries)
    injected = reloaded.format_for_system_prompt("memory")

    # 合计＝全局 + 本 Agent（不多不少；首席自己那份 STATUS 不并进注入）
    assert injected == f"{global_part}\n\n{own_part}"
    assert len(injected) == len(global_part) + len(own_part) + 2
    assert "我这几天的近况" not in injected

    volatile = build_system_prompt_parts(_fake_agent(reloaded))["volatile"]
    for text in ("全局那一份的内容", "本 Agent 那一份的内容", "画像那一份的内容"):
        assert volatile.count(text) == 1, text
    assert "我这几天的近况" not in volatile


# --------------------------------------------------------------------------- #
# ④ 指挥读 STATUS 摘要，绝不读任何 Agent 的 MEMORY.md 全文（钉住这一条）
# --------------------------------------------------------------------------- #

def test_l1_reads_status_digests_never_other_agents_memory(mem_root):
    markers = {}
    for slug in ("aura", "l2-course-ee"):
        store = _store_for(slug)
        markers[slug] = f"{slug}-PRIVATE-FULLTEXT-9C31"
        store.add("memory", f"{markers[slug]} 这一条只有它自己该看见")
        store.add("status", f"{slug} 现在在做那一块课表")

    block = _store_for(mt.conductor_slug()).format_for_system_prompt("memory") or ""

    assert "各首席近况" in block
    assert "aura 现在在做那一块课表" in block
    assert "l2-course-ee 现在在做那一块课表" in block
    for marker in markers.values():
        assert marker not in block, f"指挥读到了某个 Agent 的 MEMORY.md 全文：{marker}"
    # 而每个 Agent 自己当然读得到自己那份
    assert markers["aura"] in (_store_for("aura").format_for_system_prompt("memory") or "")


def test_l1_status_digest_is_capped_by_its_own_budget(mem_root):
    for i in range(6):
        store = _store_for(f"agent-{i}")
        store.add("status", f"第 {i} 家的近况" + "×" * 80)

    block = _store_for(mt.conductor_slug(), conductor_status_char_limit=200).format_for_system_prompt("memory") or ""
    assert "其余首席的近况这次没列" in block
    # 摘要按总上限截，不随 Agent 数量线性膨胀
    assert len(block.split("各首席近况", 1)[1]) < 500


def test_l1_does_not_read_its_own_status_back_at_itself(mem_root):
    store = _store_for(mt.conductor_slug())
    store.add("status", "指挥自己的近况")
    store.add("memory", "指挥自己的记忆")
    block = _store_for(mt.conductor_slug()).format_for_system_prompt("memory") or ""
    assert "指挥自己的记忆" in block
    assert "指挥自己的近况" not in block


# --------------------------------------------------------------------------- #
# source 指针：memory 指到 vault 的哪一页给人看（方向不可反，裁 182）
# --------------------------------------------------------------------------- #

def test_source_pointer_lands_in_the_entry_with_a_date(mem_root):
    store = _store_for("aura")
    out = mt.memory_tool(action="add", target="memory", content="课表按 calendar_name 全等",
                         source="surface/dossiers/projects/Plobi/plan.md", store=store)
    assert json.loads(out)["success"] is True
    text = store._path_for("memory").read_text(encoding="utf-8")
    assert "〔出处 surface/dossiers/projects/Plobi/plan.md · " in text
    assert "〕" in text


def test_source_pointer_works_in_the_batch_shape_too(mem_root):
    store = _store_for("aura")
    out = mt.memory_tool(
        target="memory", source="mind/wiki/plobi.md",
        operations=[{"action": "add", "content": "一条批量的结论"},
                    {"action": "add", "content": "另一条批量的结论"}],
        store=store,
    )
    assert json.loads(out)["success"] is True
    assert store._path_for("memory").read_text(encoding="utf-8").count(
        "出处 mind/wiki/plobi.md") == 2


def test_absolute_or_traversing_source_is_not_turned_into_a_pointer():
    assert mt.entry_with_source("结论", "/etc/passwd") == "结论"
    assert mt.entry_with_source("结论", "surface/../secrets.md") == "结论"
    assert mt.entry_with_source("结论", r"C:\vault\x.md") == "结论"
    assert mt.entry_with_source("结论", None) == "结论"


# --------------------------------------------------------------------------- #
# 三份上限来自三个配置键（不许硬编）
# --------------------------------------------------------------------------- #

def test_three_limits_come_from_three_config_keys():
    """三份上限来自三个键（裁 181「各自可配、不许硬编」），不是共用一个数字。"""
    limits = mt.memory_limits_from_config({
        "global_char_limit": 111,
        "agent_char_limit": 222,
        "user_char_limit": 333,
        "status_char_limit": 44,
        "conductor_status_char_limit": 555,
        "squeeze_pressure": 0.5,
    })
    assert limits["global_char_limit"] == 111, "全局那一份"
    assert limits["memory_char_limit"] == 222, "本 Agent 那一份（配置键是 agent_char_limit）"
    assert limits["user_char_limit"] == 333, "画像那一份"
    assert limits["status_char_limit"] == 44
    assert limits["conductor_status_char_limit"] == 555
    assert limits["squeeze_pressure"] == 0.5
    assert set(limits) == {"global_char_limit", "memory_char_limit", "user_char_limit",
                           "status_char_limit", "conductor_status_char_limit", "squeeze_pressure"}


def test_limits_fall_back_to_defaults_on_junk_config():
    limits = mt.memory_limits_from_config({"agent_char_limit": "not-a-number"})
    assert limits["memory_char_limit"] == 2200
    assert limits["global_char_limit"] == 2200


def test_store_honours_per_scope_limits(mem_root):
    store = _store_for("aura", global_char_limit=40, status_char_limit=30)
    assert store._char_limit("global") == 40
    assert store._char_limit("status") == 30
    assert store._char_limit("memory") == 2200
    assert store._char_limit("user") == 1375
    over = store.add("global", "x" * 60)
    assert over["success"] is False
    assert "exceed the limit" in over["error"]


def test_default_config_declares_the_three_keys():
    from plobi_cli.config import DEFAULT_CONFIG

    memory = DEFAULT_CONFIG["memory"]
    for key in ("global_char_limit", "agent_char_limit", "user_char_limit",
                "status_char_limit", "conductor_status_char_limit"):
        assert key in memory, f"memory.{key} missing from DEFAULT_CONFIG"
    assert (memory["global_char_limit"], memory["agent_char_limit"],
            memory["user_char_limit"]) == (2200, 2200, 1375)
    # 上一代那一格被拆成三份，不再由一个键同时管两个作用域
    assert "memory_char_limit" not in memory


def test_slug_resolution_prefers_the_roster_identity(mem_root, monkeypatch):
    """身份来自名册行（``PLOBI_AGENT_ID``），空串＝指挥 —— 与裁定 180 的 agent_id 同口径。"""
    monkeypatch.setenv("PLOBI_AGENT_ID", "Aura")
    assert mt.resolve_agent_slug() == "aura"
    monkeypatch.setenv("PLOBI_AGENT_ID", "")
    assert mt.resolve_agent_slug() == mt.conductor_slug()
    # 名字里带路径分隔符也逃不出 agents/ 那一层
    monkeypatch.setenv("PLOBI_AGENT_ID", "../escape")
    assert mt.resolve_agent_slug() == "escape"


# --------------------------------------------------------------------------- #
# 两枚产品面原子（裁 185）：memory_read(scope) ／ memory_write(scope, parts, source)
# --------------------------------------------------------------------------- #

def test_tool_surface_has_no_branch_selector():
    """裁 185 的尺，量我们自己新铸的工具：``action``／``intent``／``mode`` 一个都不许有。

    10-17 那颗 P0 的成因就是把业务流程写成带枚举参数的工具（``intent=plan_day`` 不带
    ``action`` 时走另一条分支）。这两枚是这条尺的第一批受试者，所以把尺本身钉成测试。
    """
    from tools.registry import registry

    for name in ("memory_read", "memory_write"):
        schema = registry.get_schema(name) if hasattr(registry, "get_schema") else None
        assert schema is not None, f"{name} 没注册进工具表"
        props = schema["parameters"]["properties"]
        assert not ({"action", "intent", "mode"} & set(props)), f"{name} 带了选分支的参数"
        assert set(props) <= {"scope", "edits", "parts", "source"}, name
    assert "memory_read" in TOOLSETS_EXPOSED and "memory_write" in TOOLSETS_EXPOSED


def test_read_then_write_is_the_whole_round_trip(mem_root):
    """读回来的就是写回去的：整份写、按最终内容判上限、不静默丢条目。"""
    store = _store_for("aura")
    assert json.loads(mt.memory_write(scope="self",
                                       parts=["课表按 calendar_name 全等", "作业按 evidence.course_id"],
                                       source="surface/dossiers/projects/Plobi/plan.md",
                                       store=store))["success"] is True

    read = json.loads(mt.memory_read(scope="self", store=_store_for("aura")))
    assert len(read["entries"]) == 2
    assert read["entries"][0].startswith("课表按 calendar_name 全等")
    assert "出处 surface/dossiers/projects/Plobi/plan.md" in read["entries"][0]
    assert read["path"] == str(store._path_for("memory"))

    # 整份替换：只留一条，另一条就离开 L0（这次有位置 ⇒ 不算被挤出去）
    written = json.loads(mt.memory_write(scope="self", parts=[read["entries"][0]], store=store))
    assert written["success"] is True and written["entry_count"] == 1
    assert written["dropped"] and "作业按 evidence.course_id" in written["dropped"][0]


# --------------------------------------------------------------------------- #
# 外科手术式改写（memory_write 的 `edits`）：改一条，别的字节一个都不动
# --------------------------------------------------------------------------- #

_THREE = ["课表按 calendar_name 全等", "作业按 evidence.course_id", "日程块只认 events 里的行"]


def test_an_edit_changes_one_entry_and_leaves_the_others_byte_identical(mem_root):
    """判据的正面：改一条，另外两条**逐字相同**（不是"差不多"，是不变）。"""
    store = _store_for("aura")
    assert json.loads(mt.memory_write(scope="self", parts=_THREE, store=store))["success"]

    result = json.loads(mt.memory_write(
        scope="self",
        edits=[{"op": "replace", "old_text": "evidence.course_id",
                "content": "作业按 evidence.course_id＋提交时间"}],
        store=store))
    assert result["success"] is True and result["edited"] == 1

    entries = mt.memory_read(scope="self", store=_store_for("aura"))
    entries = json.loads(entries)["entries"]
    assert entries == [_THREE[0], "作业按 evidence.course_id＋提交时间", _THREE[2]]


def test_an_edit_that_cannot_apply_writes_nothing_at_all(mem_root):
    """全有或全无：一条改得动、一条匹配不到 ⇒ 整批不落盘，盘上逐字还是原来的。"""
    store = _store_for("aura")
    mt.memory_write(scope="self", parts=_THREE, store=store)
    path = store._path_for("memory")
    before = path.read_text(encoding="utf-8")

    result = json.loads(mt.memory_write(
        scope="self",
        edits=[
            {"op": "replace", "old_text": "calendar_name", "content": "课表按 uid 全等"},
            {"op": "remove", "old_text": "这句在记忆里不存在"},
        ],
        store=store))
    assert result["success"] is False
    assert "no entry matched" in result["error"]
    assert result["current_entries"] == _THREE
    assert path.read_text(encoding="utf-8") == before


def test_an_ambiguous_phrase_is_refused_rather_than_guessed(mem_root):
    """两行都含这半句 ⇒ 拒，不猜「大概改第一行」。"""
    store = _store_for("aura")
    mt.memory_write(scope="self", parts=["Plobi 用 pytest", "Plobi 用 electron"],
                    store=store)
    result = json.loads(mt.memory_write(
        scope="self", edits=[{"op": "remove", "old_text": "Plobi"}], store=store))
    assert result["success"] is False
    assert "be more specific" in result["error"]
    assert len(store._entries_for("memory")) == 2


def test_one_call_can_free_space_and_add_the_new_fact(mem_root):
    """腾位与新增同一笔：上一版的整份写能做，外科手术式也得能做。"""
    store = _store_for("aura", memory_char_limit=120)
    store.add("memory", "老事实甲 " + "×" * 20)
    store.add("memory", "老事实乙 " + "×" * 20)

    result = json.loads(mt.memory_write(
        scope="self",
        edits=[{"op": "remove", "old_text": "老事实甲"},
               {"op": "add", "content": "新事实 " + "×" * 20}],
        store=store))
    assert result["success"] is True
    kept = store._entries_for("memory")
    assert len(kept) == 2 and "老事实乙" in kept[0] and kept[1].startswith("新事实")


def test_edits_and_parts_in_one_call_are_refused(mem_root):
    """两种形状各有一个意思，混着发就没有一个意思 —— 拒，并说清怎么改。"""
    store = _store_for("aura")
    result = json.loads(mt.memory_write(
        scope="self", parts=["x"], edits=[{"op": "add", "content": "y"}], store=store))
    assert result["success"] is False and "not both" in result["error"]


def test_a_write_with_neither_shape_is_refused(mem_root):
    """一个都没给时，不许被读成「清空」——那是这版改动之前最容易发生的静默丢失。"""
    store = _store_for("aura")
    store.add("memory", "别把我清掉")
    result = json.loads(mt.memory_write(scope="self", store=store))
    assert result["success"] is False and "Nothing to write" in result["error"]
    assert store._entries_for("memory") == ["别把我清掉"]


def test_global_edits_stage_the_ops_not_a_whole_file_rewrite(mem_root):
    """global 照旧要人批，但批的那张卡上写的是「把哪条换成什么」，不是「整份变了」。"""
    from tools import write_approval as wa

    store = _store_for("aura")
    first = json.loads(mt.memory_write(
        scope="global", parts=["这台机测试唯一入口是 scripts/run_tests.sh"], store=store))
    assert first["staged"] is True
    assert mt.apply_memory_pending(wa.get_pending(wa.MEMORY, first["pending_id"])["payload"],
                                  store)["success"] is True

    staged = json.loads(mt.memory_write(
        scope="global",
        edits=[{"op": "replace", "old_text": "run_tests.sh",
                "content": "这台机测试唯一入口是 scripts/run_tests.sh（禁直调 pytest）"}],
        store=store))
    assert staged["staged"] is True
    payload = wa.get_pending(wa.MEMORY, staged["pending_id"])["payload"]
    assert payload["action"] == "batch"
    assert payload["operations"] == [{
        "action": "replace",
        "content": "这台机测试唯一入口是 scripts/run_tests.sh（禁直调 pytest）",
        "old_text": "run_tests.sh",
    }]


def test_write_is_refused_over_cap_without_dropping_anything(mem_root):
    """超上限的整份写：拒掉，并把现状摊回去 —— 不静默截断、不静默丢。"""
    store = _store_for("aura", memory_char_limit=120)
    store.add("memory", "第一条本机的旧事实")
    big = ["新的一条事实 " + "×" * 80, "另一条新的 " + "×" * 80, "第三条 " + "×" * 80]

    result = json.loads(mt.memory_write(scope="self", parts=big, store=store))
    assert result["success"] is False
    assert "over the cap" in result["error"] or "nothing was written" in result["error"]
    assert result["current_entries"] == list(store.memory_entries)
    assert store._entries_for("memory") == ["第一条本机的旧事实"]


def test_emptying_the_user_profile_needs_an_explicit_delete(mem_root):
    """硬边界「不改历史画像」的形状：画像不许被一次整份写清空。"""
    store = _store_for("aura")
    store.add("user", "用户要大白话")
    result = json.loads(mt.memory_write(scope="user", parts=[], store=store))
    assert result["success"] is False
    assert "user profile" in result["error"]
    assert store.user_entries == ["用户要大白话"]


def test_global_write_is_the_same_verb_and_lands_in_the_pending_layer(mem_root):
    """写 ``global`` 不加任何分支参数：同一个动作、那个位置自己的规则是「要人批」。"""
    from tools import write_approval as wa

    store = _store_for("aura")
    result = json.loads(mt.memory_write(
        scope="global", parts=["这台机的后端测试唯一入口是 scripts/run_tests.sh"],
        source="surface/dossiers/projects/Plobi/plan.md", store=store))
    assert result["staged"] is True
    assert not (mem_root / "memory" / "GLOBAL.md").exists()
    payload = wa.get_pending(wa.MEMORY, result["pending_id"])["payload"]
    assert payload["action"] == "batch" and payload["target"] == "global"
    assert any("run_tests.sh" in op.get("content", "") for op in payload["operations"])
    assert len(payload["base_sha256"]) == 64

    assert mt.apply_memory_pending(payload, store)["success"] is True
    assert "run_tests.sh" in (mem_root / "memory" / "GLOBAL.md").read_text(encoding="utf-8")


def test_status_sections_are_isolated_per_principal(mem_root):
    """一份文件、一人一节：写自己那节不动别人，读也读不到别人的。"""
    aura = _store_for("aura")
    nuclide = _store_for("nuclide")
    aura.add("status", "在核对实验数据")
    nuclide.add("status", "在排下周课表")

    text = (mem_root / "memory" / "STATUS.md").read_text(encoding="utf-8")
    assert "## aura" in text and "## nuclide" in text
    assert "在核对实验数据" in text and "在排下周课表" in text

    # 首席只读自己那一节
    assert "在排下周课表" not in (_store_for("aura").format_for_system_prompt("memory") or "")
    # 指挥读整份摘要
    digest = _store_for(mt.conductor_slug()).format_for_system_prompt("memory") or ""
    assert "在核对实验数据" in digest and "在排下周课表" in digest


def test_status_section_has_a_hard_char_gate(mem_root):
    """字数门：一节超过上限就**拒绝这次写入**，不静默截断、不挤掉别人那一节。"""
    store = _store_for("aura", status_char_limit=20)
    first = store.add("status", "一" * 20)
    assert first["success"] is True, first

    over = store.add("status", "二" * 5)
    assert over["success"] is False, over
    assert "20" in over["error"]

    other = _store_for("nuclide", status_char_limit=20)
    assert other.add("status", "在排下周课表")["success"] is True
    text = (mem_root / "memory" / "STATUS.md").read_text(encoding="utf-8")
    assert "一" * 20 in text and "在排下周课表" in text


def test_writing_global_with_nothing_to_change_says_so(mem_root):
    store = _store_for("aura")
    store.add("global", "已经在全局里的一条")
    again = json.loads(mt.memory_write(scope="global", parts=["已经在全局里的一条"], store=store))
    assert again["success"] is True and again.get("unchanged") is True


def test_status_scope_writes_the_digest_file_l1_reads(mem_root):
    store = _store_for("aura")
    out = json.loads(mt.memory_write(scope="status", parts=["在做配对令牌"], store=store))
    assert out["success"] is True
    path = mem_root / "memory" / "STATUS.md"
    assert "在做配对令牌" in path.read_text(encoding="utf-8")
    l1 = _store_for(mt.conductor_slug())
    assert "在做配对令牌" in (l1.format_for_system_prompt("memory") or "")


def test_unknown_scope_is_refused_not_guessed(mem_root):
    store = _store_for("aura")
    for fn in (mt.memory_read, mt.memory_write):
        result = json.loads(fn(scope="project", store=store,
                               **({"parts": ["x"]} if fn is mt.memory_write else {})))
        assert result["success"] is False
        assert "self" in result["error"] and "global" in result["error"]


def test_atoms_share_the_store_with_the_legacy_hand(mem_root):
    """两枚原子与上游那把 ``memory`` 手共用同一个 store／同一批文件——不许长出第二份账。"""
    store = _store_for("aura")
    json.loads(mt.memory_write(scope="self", parts=["原子写的一条"], store=store))
    assert any("原子写的一条" in e for e in store.memory_entries)

    legacy = json.loads(mt.memory_tool(action="add", target="memory",
                                       content="上游手写的一条", store=store))
    assert legacy["success"] is True
    read = json.loads(mt.memory_read(scope="self", store=_store_for("aura")))
    assert len(read["entries"]) == 2
    assert (mem_root / "memory" / "agents" / "aura" / "MEMORY.md").is_file()
