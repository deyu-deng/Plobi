"""B2: 首席常驻 Agent 注册表 — registry round-trip / routing 断言 / spawn。

注册表 = $PLOBI_HOME/plobi/projects.yaml（profile-safe）；spawn 落地 profile
（复用 plobi_cli.agent_identity.create_profile）+ 把路由写进**共享层那一份**
plobi/models.json（ADR-0011 断言绿）。裁 42 / 166（ADR-0013）之后 spawn
**不往分身家落任何配置**：模型与工作目录由名册那一行在读时叠
（``plobi.agents.registry.profile_config_overlay`` → ``load_config``）。
"""

from __future__ import annotations

import json
import os
import sys
import types
from pathlib import Path

import pytest
import yaml

from plobi.agents.registry import (
    UNBOUND_CATEGORIES,
    AgentEntry,
    AgentRegistry,
    RegistryError,
    default_path,
)


@pytest.fixture()
def home(tmp_path, monkeypatch):
    """隔离 PLOBI_HOME + Path.home()（run_tests.sh 的 env -i 丢 USERPROFILE）。"""
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("PLOBI_HOME", str(tmp_path / ".plobi"))
    monkeypatch.delenv("PLOBI_MODELS_CONFIG", raising=False)
    monkeypatch.delenv("PLOBI_PROJECTS_CONFIG", raising=False)
    return tmp_path


def _entry(**kw):
    defaults = dict(name="principal-agenda", role="principal", model="deepseek-chat")
    defaults.update(kw)
    return AgentEntry(**defaults)


# ---------------------------------------------------------------------------
# 读链夹具（裁 42 / 166 / ADR-0013）：配置只有一份，分身侧的覆盖在读时叠
# ---------------------------------------------------------------------------


def _plobi_root(home) -> Path:
    """这些夹具里那**唯一的**顶层家（``home`` fixture 把 PLOBI_HOME 钉在这里）。"""
    return Path(home) / ".plobi"


def _top_level_config(home, model: dict) -> Path:
    """写那一份共享的 ``<root>/config.yaml`` 的 ``model:`` 节。

    这一格就是用户口中「我在设置里配一次，大家都能用」的落点：分身家不再有
    ``config.yaml``，所以「配一次」与「单独选」的差别只能在这里读出来。
    """
    path = _plobi_root(home) / "config.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump({"model": dict(model)}, allow_unicode=True), encoding="utf-8"
    )
    return path


def _effective_config(home, profile: str | None = None) -> dict:
    """那个家**实际读到的**那份配置——走被测代码自己的解析器，绝不手拼路径。

    ``profile=None`` 问的是顶层家自己（那时名册行覆盖整条不参与，见
    ``plobi_cli.config.agent_config_overlay``）。切换活跃家用
    ``set_plobi_home_override`` / ``reset_plobi_home_override``，前后各清一次
    ``load_config`` 的缓存——缓存签名带名册 mtime，但夹具要的是"这一次读的就是
    现在盘上这一份"，不留跨测试的陈旧展开。
    """
    from plobi_constants import reset_plobi_home_override, set_plobi_home_override
    from plobi_cli import config as config_mod

    target = _plobi_root(home) if profile is None else _plobi_root(home) / "profiles" / profile
    config_mod._LOAD_CONFIG_CACHE.clear()
    token = set_plobi_home_override(str(target))
    try:
        return config_mod.load_config()
    finally:
        reset_plobi_home_override(token)
        config_mod._LOAD_CONFIG_CACHE.clear()


# ---------------------------------------------------------------------------
# default_path & IO
# ---------------------------------------------------------------------------


def test_default_path_is_plobi_home_anchored(home):
    assert default_path() == Path(home) / ".plobi" / "plobi" / "projects.yaml"


def test_default_path_resolves_to_shared_root_in_profile_mode(tmp_path, monkeypatch):
    """裁定 42 / WP-PROFILE-SHARED-LAYER（R-096）：profile 活跃时名册也解析到 root 那一份。

    关系断言（路径同一性），不写体积/文件数快照——判据③ 的原话。分身侧故意放一份
    自己的副本：它必须被无视，而不是被优先（那就是 R-095 改名改不干净的根因）。
    """
    root = tmp_path / "plobiroot"
    profile = root / "profiles" / "principal-aura"
    (profile / "plobi").mkdir(parents=True)
    (root / "plobi").mkdir(parents=True)
    (profile / "plobi" / "projects.yaml").write_text("agents: []\n", encoding="utf-8")

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("PLOBI_HOME", str(profile))
    monkeypatch.delenv("PLOBI_PROJECTS_CONFIG", raising=False)

    resolved = default_path()
    assert resolved == root / "plobi" / "projects.yaml"
    assert resolved != profile / "plobi" / "projects.yaml"


def test_load_missing_returns_empty(home):
    reg = AgentRegistry.load()
    assert reg.agents == {}
    assert reg.path == default_path()


# ---------------------------------------------------------------------------
# 原子落盘（2026-10-26 现场：改一个 Agent 的工作目录 ⇒ 左栏「全部 Agent 不见了」）
# ---------------------------------------------------------------------------


def test_save_is_atomic_the_target_is_never_half_written(home, monkeypatch):
    """名册落盘必须是「同目录临时文件 + rename」，不许直接覆写目标。

    钉的是**顺序**，不是"最后内容对"：rename 发生的那一刻，目标文件里还得是上一版
    完整内容，新版整份躺在那个临时文件里。直接 `write_text` 覆写做不到这一点——
    并发读（左栏那次 `GET /api/agents`）会读到截断态，24 行名册瞬间读成 0 行。
    """
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-first", role="principal"))
    path = reg.save()
    assert "principal-first" in path.read_text(encoding="utf-8")

    seen = {}
    real_replace = os.replace

    def spy_replace(src, dst):
        seen["target"] = Path(dst).read_text(encoding="utf-8")
        seen["tmp"] = Path(src).read_text(encoding="utf-8")
        return real_replace(src, dst)

    monkeypatch.setattr(os, "replace", spy_replace)
    second = AgentRegistry.load(path)
    second.upsert(_entry(name="principal-second", role="principal"))
    second.save()

    assert "principal-second" not in seen["target"], "rename 时目标已经是新版/半截 —— 不是原子写"
    assert "principal-first" in seen["target"]
    assert "principal-second" in seen["tmp"]
    assert "principal-second" in path.read_text(encoding="utf-8")
    assert not list(path.parent.glob(f"{path.name}.tmp-*")), "临时文件没清掉"


def test_save_failure_leaves_the_previous_registry_intact(home, monkeypatch):
    """写中途炸了（盘满/序列化抛）也不许把原来那份 24 行的名册毁掉。"""
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-keepme", role="principal"))
    path = reg.save()

    import yaml as _yaml

    def boom(*_a, **_kw):
        raise OSError("disk full")

    monkeypatch.setattr(_yaml, "safe_dump", boom)
    second = AgentRegistry.load(path)
    second.upsert(_entry(name="principal-ghost", role="principal"))
    with pytest.raises(OSError):
        second.save()

    assert "principal-keepme" in path.read_text(encoding="utf-8")
    assert "principal-ghost" not in path.read_text(encoding="utf-8")
    assert not list(path.parent.glob(f"{path.name}.tmp-*"))


def test_round_trip_preserves_entries(home):
    reg = AgentRegistry.load()
    # 正面那格 `skills:` 已退役（`WP-AGENT-CAPABILITIES`，11-15：它写了不生效）⇒
    # 这里改钉**还在的**那一份黑名单，判据仍是「存取一圈不丢东西」。
    reg.upsert(_entry(name="principal-agenda", disabled_skills=("a", "b"), description="日程闭环"))
    reg.upsert(_entry(name="principal-srtp", role="principal"))
    path = reg.save()

    assert path.is_file()
    reloaded = AgentRegistry.load(path)
    assert set(reloaded.names()) == {"principal-agenda", "principal-srtp"}
    assert reloaded.get("principal-agenda").disabled_skills == ("a", "b")
    assert reloaded.get("principal-agenda").description == "日程闭环"
    assert reloaded.get("principal-srtp").agent_id == "principal-srtp"


def test_the_retired_positive_skills_field_is_ignored_and_dropped(home):
    """旧名册里写着 `skills:` ⇒ 读盘时忽略、下一次写回自然抹掉（不用手改数据）。"""
    import yaml

    home.mkdir(parents=True, exist_ok=True)
    path = home / ".plobi" / "plobi" / "projects.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "agents": {
                    "principal-agenda": {
                        "name": "principal-agenda",
                        "role": "principal",
                        "skills": ["plobi-principal-resident"],
                        "description": "日程闭环",
                    }
                },
            },
            allow_unicode=True,
        ),
        encoding="utf-8",
    )

    reg = AgentRegistry.load()
    entry = reg.get("principal-agenda")
    assert entry is not None
    assert not hasattr(entry, "skills"), "正面那格退役了，别又长回来"

    reg.save()
    assert "skills" not in path.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# WP-AGENT-CREATE-UPGRADE：多文件夹（用户 10-16「一个 Agent 肯定也要可以添加多个文件夹」）
# ---------------------------------------------------------------------------


def test_project_paths_roundtrip_keeps_primary_first(home):
    """清单存取 + 主文件夹语义：第一个是主文件夹（旧消费方读 project_path 不变）。"""
    reg = AgentRegistry.load()
    reg.upsert(
        _entry(name="principal-multi", category="projects", project_paths=("D:/one", "D:/two", "D:/one"))
    )
    reloaded = AgentRegistry.load(reg.save())
    entry = reloaded.get("principal-multi")
    assert entry.bound_paths() == ("D:/one", "D:/two")  # 去重保序
    assert entry.project_path == "D:/one"  # 主文件夹 = 第一个


def test_legacy_single_project_path_reads_as_one_tuple(home):
    """旧条目只有 project_path：读进来 = 一元清单，存盘不硬写新字段（旧形状原样）。"""
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-legacy", category="projects", project_path="D:/only"))
    path = reg.save()
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert "project_paths" not in raw["agents"]["principal-legacy"]  # 一元不写清单
    reloaded = AgentRegistry.load(path)
    assert reloaded.get("principal-legacy").bound_paths() == ("D:/only",)


def test_courses_category_can_bind_folders(home):
    """用户 10-16：courses 移出 UNBOUND_CATEGORIES——课程 Agent 可绑文件夹。"""
    assert "courses" not in UNBOUND_CATEGORIES
    reg = AgentRegistry.load()
    entry = reg.upsert(
        _entry(name="principal-c1", category="courses", project_path="D:/Cloud/Courses/x")
    )
    assert entry.bound_paths() == ("D:/Cloud/Courses/x",)
    reloaded = AgentRegistry.load(reg.save())
    assert reloaded.get("principal-c1").category == "courses"
    assert reloaded.get("principal-c1").bound_paths() == ("D:/Cloud/Courses/x",)


def test_missing_profile_field_falls_back_to_name(home):
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-x"))
    assert reg.get("principal-x").agent_id == "principal-x"


# ---------------------------------------------------------------------------
# routing 断言（ADR-0011：指挥≠首席，指挥不得 GUI-only）
# ---------------------------------------------------------------------------


def test_registry_with_l1_and_l2_is_green(home):
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3"))
    reg.upsert(_entry(name="principal-agenda", role="principal", model="deepseek-chat"))
    assert reg.routing_problems() == []


def test_l2_sharing_l1_model_is_flagged(home):
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3"))
    reg.upsert(_entry(name="principal-bad", role="principal", provider="moonshot", model="kimi-k3"))
    problems = reg.routing_problems()
    assert any("shares conductor" in p for p in problems)


def test_upsert_removes_and_round_trips(home):
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-agenda"))
    assert reg.remove("principal-agenda") is True
    assert reg.remove("nope") is False


# ---------------------------------------------------------------------------
# spawn
# ---------------------------------------------------------------------------


@pytest.fixture()
def spawn_env(home, monkeypatch):
    """（WP-REGISTRY-NO-HOME 之后这里基本空了）

    B 刀之前这个 fixture 把 ``create_profile`` 换成"只 mkdir"：spawn 会建家，
    而真 create_profile 要走 seed skills / clone 那套重逻辑。**spawn 现在不再建家**
    （:meth:`_ensure_shared_layer` 只接共享层那一份），那个桩一个调用方都不剩，
    删掉——免得下一个人以为 spawn 还在建家。

    仍保留 ``profile_exists`` 的本地口径：个别用例要靠 ``_seed_profile_dir``
    预建一个家来模拟"已有家"，读侧判据问的就是它。
    """
    import plobi_cli.agent_identity as profiles_mod

    def fake_profile_exists(name):
        return (Path(home) / ".plobi" / "profiles" / name).is_dir()

    monkeypatch.setattr(profiles_mod, "profile_exists", fake_profile_exists)
    return home


def test_spawn_creates_profile_and_models(spawn_env):
    """路由表只存共享层那一份；**分身家里不许再落复印件**（裁定 166 决定一，判据①）。

    这一条以前断言的是 ``<profile>/plobi/models.json`` 存在——那一行就是现核
    「分身 models.json 23 份、去重后内容只有 1 份」的来源：``spawn`` 每次都往那个家整表复印一遍，
    而顶层反倒没有那一份（``$PLOBI_HOME/plobi/models.json`` 不存在），于是「配一次模型大家能用」
    在机制上不可能成立。改成断言共享那一份存在且生效 + 分身家没有复印件。
    配置文件同理：这一行声明的模型覆盖**在读时叠**，家里不落 ``config.yaml``。

    WP-REGISTRY-NO-HOME（B 刀）之后判据更强：**家不再被创建**，所以"分身家没有
    复印件"从"检查一个空目录里没有某文件"变成"那个目录压根不存在"。
    """
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3"))
    reg.upsert(_entry(name="principal-agenda", role="principal", provider="deepseek", model="deepseek-chat"))
    reg.save()

    _top_level_config(spawn_env, dict(_CONFIGURED_DEFAULT))
    result = reg.spawn("principal-agenda")

    assert result["routing_ok"] is True
    # WP-REGISTRY-NO-HOME（B 刀）：spawn 不再建家，而这一行**要按家读配置**
    # （`_effective_config(spawn_env, profile)` 把 PLOBI_HOME 指到
    # ``profiles/<profile>``，`ensure_plobi_home()` 对不存在的 named home 是
    # 拒绝而非播种）。所以家由测试自己预建——模拟「显式 -p 过的机器」。
    # 注意用 ``_agent_id_of(result)``（那一行没显式传 profile，``profile_name``
    # 回退成名册 name「agenda」），别硬编码「l2-agenda」。
    # 「名册加一行不建家」那条不变量由 test_registry_no_home.py 钉，这里改回钉
    # **不往家里写**（本用例真正的主题：复印件）。
    profile_dir = _seed_profile_dir(spawn_env, _agent_id_of(result))

    from plobi.routing import ModelRouter
    from plobi.routing.models import shared_config_path

    shared = shared_config_path()
    models = json.loads(shared.read_text(encoding="utf-8"))
    # 裁 172：那张表是「这一类默认用什么」，**不接收任何一行的覆盖**（名册 24 行里
    # principal 占 23 行，折进去就是给一个 Agent 单选 = 整类一起变）。这一行自己的生效值
    # 问 ``route_for``——它仍是 deepseek/deepseek-chat，但只属于 agenda 那一行。
    # 11-18 第三处之后：**软件名就是 provider**，路由表里写的是 `workbuddy`；
    # `bezel` 只剩传输身份，不该再出现在这张表里。
    assert models["roles"]["principal"]["provider"] == "workbuddy"
    assert models["roles"]["principal"]["model"] == "workbuddy/deepseek-v4.1-flash"
    agenda_route = reg.route_for(reg.get("principal-agenda"))
    assert (agenda_route.provider, agenda_route.model) == ("deepseek", "deepseek-chat")
    # ADR-0011：那张唯一的表断言绿（指挥≠首席）
    assert ModelRouter.load(shared).violations() == []
    # 判据①：这个（预建的）家不许带路由表复印件
    assert not (profile_dir / "plobi" / "models.json").exists(), "spawn 又把整张表复印进了分身家"
    # 判据①的另一半：也不许带配置文件复印件
    assert not (profile_dir / "config.yaml").exists(), "spawn 又往分身家落了一份 config.yaml"
    # 名册行上的覆盖仍生效——读时叠：只有这个分身读到它自己那一行，顶层照旧
    profile_model = _effective_config(spawn_env, _agent_id_of(result))["model"]
    assert profile_model["provider"] == "deepseek"
    assert profile_model["default"] == "deepseek-chat"
    assert _effective_config(spawn_env)["model"] == _CONFIGURED_DEFAULT


def test_spawn_routing_violation_aborts(spawn_env):
    reg = AgentRegistry.load()
    # 指挥缺失 → spawn 时 profile 路由表断言失败
    reg.upsert(_entry(name="principal-agenda", role="principal", provider="moonshot", model="kimi-k3"))
    reg.save()

    with pytest.raises(RegistryError, match="routing"):
        reg.spawn("principal-agenda")


def test_spawn_unknown_agent_raises(home):
    reg = AgentRegistry.load()
    with pytest.raises(RegistryError, match="not registered"):
        reg.spawn("nope")


def test_spawn_reuses_existing_profile(spawn_env):
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3"))
    reg.upsert(_entry(name="principal-agenda", role="principal", provider="deepseek", model="deepseek-chat"))
    reg.save()

    reg.spawn("principal-agenda")
    # 第二次 spawn：profile 已存在，仍成功且复用同一目录
    result2 = reg.spawn("principal-agenda")
    assert result2["routing_ok"] is True


# ---------------------------------------------------------------------------
# CLI（薄壳）冒烟
# ---------------------------------------------------------------------------


class _Args:
    def __init__(self, **kw):
        self.__dict__.update(kw)
        for attr in ("role", "profile", "provider", "model", "mind_subtree", "skills", "description", "clone_from", "registry"):
            if attr not in self.__dict__:
                self.__dict__[attr] = None


def test_cli_list_empty(home, capsys):
    from plobi.agents.cli import run_plobi

    run_plobi(_Args(plobi_action="agents", agents_action="list"))
    out = capsys.readouterr().out
    assert "No resident agents registered" in out


def test_cli_register_then_spawn(spawn_env, capsys, monkeypatch):
    from plobi.agents import cli

    run_plobi = cli.run_plobi

    run_plobi(_Args(
        plobi_action="agents", agents_action="register", name="conductor-secretary",
        role="conductor", profile="master", provider="moonshot", model="kimi-k3",
    ))
    run_plobi(_Args(
        plobi_action="agents", agents_action="register", name="principal-agenda",
        role="principal", category="projects", provider="deepseek", model="deepseek-chat",
    ))

    run_plobi(_Args(plobi_action="agents", agents_action="spawn", name="principal-agenda"))
    out = capsys.readouterr().out
    assert "Spawned principal-agenda" in out
    # WP-REGISTRY-NO-HOME：command 不再带 `-p`（那是已判废的形状，裁定 42）。
    # 只钉 Start 那一行——整段 out 里别处也可能出现 `-p`（usage 文本等）。
    assert "Start:    plobi chat" in out
    # 落盘后注册表可见
    reg = AgentRegistry.load()
    assert set(reg.names()) == {"principal-agenda", "conductor-secretary"}


def test_cli_spawn_inline_register(spawn_env, capsys):
    """spawn 未注册的 agent 且带 --role/--model → 自动注册再 spawn。"""
    from plobi.agents.cli import run_plobi

    run_plobi(_Args(
        plobi_action="agents", agents_action="spawn", name="conductor-secretary",
        role="conductor", profile="master", provider="moonshot", model="kimi-k3",
    ))
    run_plobi(_Args(
        plobi_action="agents", agents_action="spawn", name="principal-agenda",
        role="principal", category="projects", provider="deepseek", model="deepseek-chat",
    ))
    out = capsys.readouterr().out
    assert "Spawned principal-agenda" in out
    assert "ADR-0011 green" in out


def test_cli_register_principal_without_category_is_refused(spawn_env, capsys):
    """2026-11-15 用户裁定：建造 Principal 必须当场说清类别。

    ``principal`` 底下五类 category 是平行的，不给类别就只能静默落进
    ``butler``（``DEFAULT_CATEGORY``）——那是一次看不见的错分类，事后没人知道
    它本该怎么归。所以宁可在写名册之前拒掉。
    """
    import pytest

    from plobi.agents.cli import run_plobi

    with pytest.raises(SystemExit) as exc:
        run_plobi(_Args(
            plobi_action="agents", agents_action="register", name="principal-agenda",
            role="principal",
        ))
    assert exc.value.code == 2
    err = capsys.readouterr().err
    assert "--category" in err
    # 拒在写盘之前：名册里没有这一行空壳
    assert "principal-agenda" not in AgentRegistry.load().names()


def test_cli_register_refuses_a_name_that_derives_no_slug(spawn_env, capsys):
    """中文名建不出门牌就被拒——不再有 slug 层，但「名字得是 ASCII」这条仍是硬要求。"""
    import pytest
    from plobi.agents.cli import run_plobi

    with pytest.raises(SystemExit) as exc:
        run_plobi(_Args(plobi_action="agents", agents_action="register", name="档案室", role="principal", category="projects"))
    assert exc.value.code == 2
    assert "ASCII" in capsys.readouterr().err


# --------------------------------------------------------------------------- #
# C5 pace field (weekly_hours) on principal entries
# --------------------------------------------------------------------------- #


def test_pace_roundtrip_and_weekly_hours():
    entry = AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": 6}})
    assert entry.weekly_hours == 6.0
    data = entry.to_dict()
    assert data["pace"] == {"weekly_hours": 6.0}
    clone = AgentEntry.from_dict("sim", data)
    assert clone.weekly_hours == 6.0


def test_pace_defaults_to_none():
    entry = AgentEntry.from_dict("sim", {"role": "principal"})
    assert entry.pace is None
    assert entry.weekly_hours is None
    assert "pace" not in entry.to_dict()


def test_pace_rejects_bad_values():
    with pytest.raises(RegistryError):
        AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": 0}})
    with pytest.raises(RegistryError):
        AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": -3}})
    with pytest.raises(RegistryError):
        AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": 200}})
    with pytest.raises(RegistryError):
        AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": "abc"}})


def test_registry_roundtrip_preserves_pace(home):
    registry = AgentRegistry(path=home / "projects.yaml")
    registry.upsert(AgentEntry.from_dict("sim", {"role": "principal", "pace": {"weekly_hours": 6}}))
    registry.save()
    reloaded = AgentRegistry.load(home / "projects.yaml")
    assert reloaded.get("sim").weekly_hours == 6.0


# ---------------------------------------------------------------------------
# WP-AGENT-DISPLAY-NAME / 裁定 37.1：display_name 字段往返 + 回退 + slug 不漂
# ---------------------------------------------------------------------------


def test_display_name_round_trips_through_yaml(home):
    reg = AgentRegistry.load()
    reg.upsert(
        _entry(name="principal-aura", display_name="Aura", description="iPhone 项目节奏")
    )
    reg.save()

    reloaded = AgentRegistry.load(reg.path)
    entry = reloaded.get("principal-aura")
    assert entry is not None
    assert entry.display_name == "Aura"
    # description 继续存长标语——不再承担显示名职责。
    assert entry.description == "iPhone 项目节奏"


def test_display_name_empty_falls_back_to_id(home):
    """老条目无 display_name 字段 → 回退到 entry.name（小写 slug）。"""
    raw = {
        "version": 1,
        "agents": {
            "old-agent": {"role": "principal", "description": "pre-AGENT-DISPLAY-NAME"},
        },
    }
    import yaml

    path = home / "plobi" / "projects.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(raw, allow_unicode=True), encoding="utf-8")

    reloaded = AgentRegistry.load(path)
    entry = reloaded.get("old-agent")
    assert entry is not None
    assert entry.display_name == ""


def test_display_name_preserves_case_and_caps(home):
    """不做 title-case、不截断——「iPhone 项目」就存这个。"""
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-aura", display_name="Aura"))
    reg.upsert(_entry(name="principal-iphone-proj", display_name="iPhone 项目"))
    reg.save()

    reloaded = AgentRegistry.load(reg.path)
    assert reloaded.get("principal-aura").display_name == "Aura"
    assert reloaded.get("principal-iphone-proj").display_name == "iPhone 项目"
    # id 永远是小写 slug。
    assert reloaded.get("principal-iphone-proj").name == "principal-iphone-proj"


def test_to_dict_omits_empty_display_name(home):
    """空 display_name 不进 yaml（避免老条目 yaml 噪声增长）。"""
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="principal-naked", display_name=""))
    data = reg.get("principal-naked").to_dict()
    assert "display_name" not in data
    reg.upsert(_entry(name="principal-dressed", display_name="有名字"))
    data2 = reg.get("principal-dressed").to_dict()
    assert data2["display_name"] == "有名字"


def test_from_dict_handles_missing_display_name_key(home):
    """老 yaml 没 display_name 字段 → 视为空字符串，不抛。"""
    raw = {
        "version": 1,
        "agents": {
            "principal-legacy": {"role": "principal", "description": "x"},
        },
    }
    import yaml

    path = home / "plobi" / "projects.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(raw, allow_unicode=True), encoding="utf-8")
    reloaded = AgentRegistry.load(path)
    assert reloaded.get("principal-legacy").display_name == ""


def test_studio_cwd_still_lands_when_agent_has_display_name(home, monkeypatch):
    """WP-STUDIO-CWD / 裁定 36.1 仍跑得动——display_name 不影响工作目录绑定。

    这条是裁定 37.1 / 39 显式要求的回归：确保本刀没碰 cwd 逻辑。机制换了（裁 42 /
    166）：那一格不再往分身家写 ``terminal.cwd``，而是**读时**从名册那一行的
    ``project_path`` 取（:func:`plobi.agents.registry.project_cwd_for_profile`），
    所以这里问的对象换成那条读链——绑定仍要落得出那个目录，而家里不许多出
    一份 ``config.yaml``。走 stub 后的 ``AgentRegistry.spawn``（不走 _stub_spawn）。
    """
    from plobi.agents import registry as registry_mod

    # Stub plobi_cli.agent_identity 让 reg.spawn 能找到 profile_dir。
    # 底座从**真模块**整本拷一份再改三个口：import 机制在 ``sys.modules`` 命中那一跳会把
    # 这个 fake setattr 回 ``plobi_cli.agent_identity`` 这个包属性上，teardown 只还原
    # ``sys.modules``、不还原包属性——于是后面任何 ``from plobi_cli import agent_identity``
    # 都拿到这个只有三个函数的空壳，撞出 ``no attribute 'normalize_profile_name'``
    # 这种与本次改动无关的红条（2026-11-06 全量跑 test_agent_tool_prefs 时踩到）。
    fake = types.ModuleType("plobi_cli.agent_identity")
    import plobi_cli.agent_identity as _real_identity

    fake.__dict__.update(_real_identity.__dict__)
    fake.create_profile = lambda name, **kw: home / ".plobi" / "profiles" / name
    fake.get_profile_dir = lambda name: home / ".plobi" / "profiles" / name
    fake.profile_exists = lambda name: (home / ".plobi" / "profiles" / name).is_dir()
    monkeypatch.setitem(sys.modules, "plobi_cli.agent_identity", fake)
    monkeypatch.setenv("PLOBI_HOME", str(home / ".plobi"))
    monkeypatch.setenv(
        "PLOBI_PROJECTS_CONFIG", str(home / ".plobi" / "plobi" / "projects.yaml")
    )

    project_dir = home / "workspace"
    project_dir.mkdir()
    profile_dir = _seed_profile_dir(home, "principal-plobi")

    reg = AgentRegistry.load()
    # display_name / category 是本刀新增字段；工作目录仍要跟着这一行。
    reg.upsert(
        AgentEntry(
            name="principal-plobi",
            role="principal",
            model="deepseek-chat",
            project_path=str(project_dir),
            category="projects",
            display_name="principal-plobi",
        )
    )
    # 读时叠的前提是那一行**在盘上**（旧机制由 spawn 落文件，所以以前这里不用 save）。
    reg.save()
    result = reg.spawn("principal-plobi")

    assert _agent_id_of(result) == "principal-plobi"
    assert registry_mod.project_cwd_for_profile("principal-plobi") == str(project_dir.absolute())
    # 生效链上同样读得到（不只那个查询函数）：名册行覆盖 → 顶层 → 出厂默认。
    _top_level_config(home, dict(_CONFIGURED_DEFAULT))
    assert _effective_config(home, "principal-plobi")["terminal"]["cwd"] == str(
        project_dir.absolute()
    )
    assert not (profile_dir / "config.yaml").exists(), "spawn 又往分身家落了一份 config.yaml"


# ---------------------------------------------------------------------------
# 可解析闸门：底座认不出来的 provider **不进那一个家的生效 model 节**
# （症状：桌面点进分身 → 「Unknown provider 'bezel'. Check 'plobi model' …」）
# 闸门原样还在（:func:`plobi.agents.registry.profile_config_overlay`），只是位置从
# "spawn 落盘那一节" 挪到了"读时叠这一节"，所以②那条的 warning 要从一次读取里收。
# ---------------------------------------------------------------------------

_UNRESOLVABLE_PROVIDER = "no-such-provider-gate-check"


def _resolvable_provider_name() -> str:
    """从底座那个权威自己的注册表里取一个它认的名字（不写死 provider 名单）。

    注册表里既有规范名也有**别名**（``aci`` 解出来是 ``actual``）。测试要的是「名册行
    写这个名字，闸门照样解得出来」，所以挑第一个**自反**的名字——直接拿排序后的第一个
    键会把别名当成闸门坏了（2026-11-11 这条就是这么红的）。
    """
    from plobi_cli.auth import PROVIDER_REGISTRY, resolve_provider

    assert PROVIDER_REGISTRY, "底座注册表为空 —— 闸门无从验证"
    for name in sorted(PROVIDER_REGISTRY):
        if resolve_provider(name) == name:
            return name
    raise AssertionError("注册表里没有一个自反的 provider 名 —— 闸门无从验证")


def _agent_id_of(result: dict) -> str:
    """spawn 返回体里的身份 → 它的门牌（家目录名 / ``-p`` 参数那种写法）。

    2026-11-16（i18n 定名刀）：门牌就是名册 name 本身，没有派生层可借用，
    读回来再确认一遍形状即可。
    """
    from plobi.agents.registry import AgentEntry

    return AgentEntry(name=result["name"], role=result.get("role") or "principal").agent_id


def _seed_profile_dir(home, profile: str) -> Path:
    """预建 profile 目录 + ``plobi/`` 子目录（spawn 见目录已存在就直接用）。

    家里**不写 ``config.yaml``**：本刀关掉的就是这一格——生效配置只读共享根那一份
    ＋名册行的读时覆盖，家里那份复印件既不该新增也不该被读。
    """
    profile_dir = Path(home) / ".plobi" / "profiles" / profile
    profile_dir.mkdir(parents=True, exist_ok=True)
    (profile_dir / "plobi").mkdir(exist_ok=True)
    return profile_dir


def test_spawn_writes_model_section_when_provider_resolves(spawn_env, home):
    """① 名册行声明了可解析的 provider/model ⇒ **只有那个分身**的生效模型变成它选的值。

    落盘的 ``model:`` 节改成了读时叠（:func:`profile_config_overlay`），所以"写这一格"
    现在的形状是：那个家读到名册行，其他家（含顶层）继续读「配一次」的那一份。
    """
    provider = _resolvable_provider_name()
    _top_level_config(home, dict(_CONFIGURED_DEFAULT))
    reg = AgentRegistry.load()
    reg.upsert(
        _entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3")
    )
    reg.upsert(
        _entry(name="principal-proj", role="principal", provider=provider, model="a-model")
    )
    reg.save()

    result = reg.spawn("principal-proj")

    # WP-REGISTRY-NO-HOME：返回值里不再有 profile_dir（家不再被创建）。
    assert "profile_dir" not in result
    assert "-p" not in result["command"]
    # 这一行要按家读配置 ⇒ 家由测试预建；spawn 不许往里写任何东西。
    profile_dir = _seed_profile_dir(spawn_env, _agent_id_of(result))
    assert not (profile_dir / "config.yaml").exists(), "spawn 又往分身家落了一份 config.yaml"
    model = _effective_config(home, _agent_id_of(result))["model"]
    assert model["provider"] == provider
    assert model["default"] == "a-model"
    # 「配一次大家用」：顶层那一份没被这一行带跑。
    assert _effective_config(home)["model"] == _CONFIGURED_DEFAULT


def test_spawn_skips_unresolvable_provider_without_failing(spawn_env, home, caplog):
    """② provider 不可解析 ⇒ 那一行不进生效模型、spawn 照常返回、留一条点名 warning。

    「不写」现在长得像"这个家没拿到覆盖"：它的生效模型就是顶层那一份（继承）。
    warning 也换了发出处——闸门在**读时**那道闸上（``profile_config_overlay``），
    所以这一条把"读一次生效配置"放进 caplog 的窗口里。
    """
    import logging
    from plobi_cli.auth import AuthError, resolve_provider

    # 前提自证（不是写死的名字表）：底座权威确实拒这个名字，红条就是它抛的。
    with pytest.raises(AuthError) as excinfo:
        resolve_provider(_UNRESOLVABLE_PROVIDER)
    assert excinfo.value.code == "invalid_provider"

    _top_level_config(home, dict(_CONFIGURED_DEFAULT))
    profile_dir = _seed_profile_dir(spawn_env, "principal-proj")
    reg = AgentRegistry.load()
    reg.upsert(
        _entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3")
    )
    reg.upsert(
        _entry(name="principal-proj", role="principal", provider=_UNRESOLVABLE_PROVIDER, model="a-model",)
    )
    reg.save()

    with caplog.at_level(logging.WARNING, logger="plobi.agents.registry"):
        result = reg.spawn("principal-proj")  # 不许抛
        profile_cfg = _effective_config(home, "principal-proj")

    assert result["routing_ok"] is True
    # WP-REGISTRY-NO-HOME：以前这里断言「spawn 复用了那个已存在的家」
    # （`result["profile_dir"] == profile_dir`）。家不再被创建/复用，改成钉
    # 「家不受影响、返回值不泄露家路径」。
    assert "profile_dir" not in result
    assert not (profile_dir / "config.yaml").exists()
    assert profile_cfg["model"] == _CONFIGURED_DEFAULT, "不可解析的 provider 进了生效模型"
    # 原「跳过 model 节不许动 config 的其他键」的新形状：那一行被闸门拒掉之后，这个家
    # 读到的**整份**配置与顶层逐字相同——覆盖没进去，也没有第二个键被顺手改掉。
    assert profile_cfg == _effective_config(home)
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any(_UNRESOLVABLE_PROVIDER in m for m in warnings), warnings
    assert any("plobi model" in m for m in warnings), warnings


def test_unresolvable_provider_skip_leaves_terminal_cwd_and_inherited_model(spawn_env, home):
    """③ 跳过模型覆盖不影响 terminal.cwd；那个家继承的是顶层那一份。

    cwd 与模型是两件事（WP-STUDIO-CWD / 裁定 36.1 已拆开）：模型不可解析不许把
    工作目录一起带走；而"不给覆盖"的语义正是**继承**——生效值回到「配一次」那一份，
    不是回落到出厂默认，也不是读家里那份根本不存在的复印件。
    """
    _top_level_config(home, dict(_CONFIGURED_DEFAULT))
    project_dir = Path(home) / "workspace"
    project_dir.mkdir(parents=True, exist_ok=True)
    profile_dir = _seed_profile_dir(spawn_env, "principal-proj")

    reg = AgentRegistry.load()
    reg.upsert(
        _entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3")
    )
    reg.upsert(
        _entry(name="principal-proj", role="principal", provider=_UNRESOLVABLE_PROVIDER, model="a-model", project_path=str(project_dir), category="projects",)
    )
    reg.save()

    result = reg.spawn("principal-proj")

    cfg = _effective_config(home, _agent_id_of(result))
    assert cfg["terminal"]["cwd"] == str(project_dir.absolute())
    assert cfg["model"] == _effective_config(home)["model"] == _CONFIGURED_DEFAULT
    assert not (profile_dir / "config.yaml").exists()
    assert result["routing_ok"] is True


def test_agent_id_is_normalized_to_the_on_disk_id():
    assert AgentEntry(name="Principal-Aura", role="principal").agent_id == "principal-aura"


# ---------------------------------------------------------------------------
# 裁定 45 / 42 §42.2 ⑥：没有模型覆盖的分身继承用户配置的默认，不落硬编码路由
# ---------------------------------------------------------------------------

# 用户 2026-09-29 在本机设置的默认（根 config.yaml 与 13 个分身的实测值）。
_CONFIGURED_DEFAULT = {
    "provider": "minimax-cn",
    "default": "MiniMax-M3",
    "base_url": "https://api.minimaxi.com/anthropic",
}


def test_spawn_without_model_override_inherits_the_configured_default(spawn_env, home):
    """注册表那条记录没写 provider/model 时，那个分身生效的模型＝顶层「配一次」那一份。

    反例（本次修掉的病症）：新落的 Framelet / Plobi 两条被盖成
    ``provider: bezel`` + ``default: workbuddy/deepseek-chat``，而 ``base_url`` 还是
    克隆来的 minimax —— 一个自相矛盾的三元组，用户从没选过它。它来自
    :data:`plobi.routing.models.DEFAULT_ROUTES` 的硬编码兜底：省略覆盖被当成了
    「用默认路由」，而那个默认路由和「用户当前配置的默认模型」不是一回事
    （``e9b6034`` 把 bezel 注册成真 provider 后，可解析闸门也不再拦它）。
    机制换了（裁 166 / ADR-0013）之后这一格是**读时**判的：行上没声明 ⇒ 整节覆盖都不给，
    于是生效值逐字等于顶层那一份，而不是"某处落盘的值没被改写"。
    """
    _top_level_config(home, dict(_CONFIGURED_DEFAULT))
    profile_dir = _seed_profile_dir(spawn_env, "principal-proj")
    reg = AgentRegistry.load()
    reg.upsert(_entry(name="conductor-secretary", role="conductor", provider="moonshot", model="kimi-k3"))
    reg.upsert(
        _entry(name="principal-proj", role="principal", provider="", model="")
    )
    reg.save()

    result = reg.spawn("principal-proj")

    model = _effective_config(home, _agent_id_of(result))["model"]
    assert model == _CONFIGURED_DEFAULT, "分身被盖上了它没被选择的模型"
    rendered = json.dumps(model, ensure_ascii=False)
    assert "bezel" not in rendered, rendered
    assert "workbuddy" not in rendered, rendered
    assert result["routing_ok"] is True
    # 家里既没有配置文件、也没有路由表复印件（两样都只有共享层那一份）。
    assert not (profile_dir / "config.yaml").exists(), "spawn 又往分身家落了一份 config.yaml"
    # ADR-0011 那张路由账本照旧落 DEFAULT_ROUTES——收口的是屏幕上那份 model 配置，不是路由账本。
    # 落点按裁定 166 决定一改成**共享层那一份**（以前这里读的是分身家的复印件，23 份内容全同）。
    from plobi.routing.models import shared_config_path

    models = json.loads(shared_config_path().read_text(encoding="utf-8"))
    assert "principal" in models["roles"]
    assert not (profile_dir / "plobi" / "models.json").exists(), "spawn 又往分身家复印了一张表"

    # 控制组：同一条读链在记录**确实**写了覆盖时必须落到那个分身。没有这一段，
    # 上面那句「没写」可能只是覆盖整条根本不生效的假绿。
    _seed_profile_dir(spawn_env, "principal-ctrl")
    provider = _resolvable_provider_name()
    reg.upsert(
        _entry(name="principal-ctrl", role="principal", provider=provider, model="a-chosen-model",)
    )
    reg.save()
    reg.spawn("principal-ctrl")
    ctrl_model = _effective_config(home, "principal-ctrl")["model"]
    assert ctrl_model["provider"] == provider
    assert ctrl_model["default"] == "a-chosen-model"
    # 而且只有它变：顶层那一份仍是用户配的那一个，别人没被这一行带跑。
    assert _effective_config(home)["model"] == _CONFIGURED_DEFAULT


def test_agent_id_requires_its_own_role_prefix():
    """门牌就是 name 自己，但必须带着自己那条职级前缀。

    2026-11-16（i18n 定名刀）：slug 派生层与保留名闸一起删除。``Default``
    不再需要特批——它是 ``principal-default``，跟指挥那枚 ``default`` 不是一把门牌。
    前缀是「Conductor 与 Principal 允许同名」的唯一隔离依据，所以读侧必须强制。
    """
    assert AgentEntry(name="principal-aura", role="principal").agent_id == "principal-aura"
    assert AgentEntry(name="Principal-Aura", role="principal").agent_id == "principal-aura"
    assert AgentEntry(name="principal-default", role="principal").agent_id == "principal-default"
    assert AgentEntry(name="conductor-secretary", role="conductor").agent_id == "conductor-secretary"
    # 裸名自动补前缀（录入侧只需要英文名）
    assert AgentEntry(name="Aura", role="principal").agent_id == "principal-aura"
    # 幂等：不重复拼
    assert AgentEntry(name="principal-aura", role="principal").agent_id == "principal-aura"
    # 空值不许炸（未设 profile 的老行）
    assert AgentEntry(name="", role="principal").agent_id == ""

