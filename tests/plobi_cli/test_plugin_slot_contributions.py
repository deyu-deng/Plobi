"""插件能声明自己填进界面挂载点（slot）里的东西（裁定 239 第二刀）。

浅的那一步是**声明式**：插件在 ``plugin.yaml`` 的 ``slots:`` 一节里声明「填哪个 slot、
带什么内容」，后端把它们收集起来给前端——**插件不在界面上执行代码**（那要打包链＋沙箱＋
权限模型，是"深"的那一步）。
"""

import types

import pytest


def _manifest(**kwargs):
    from plobi_cli.plugins import PluginManifest

    return PluginManifest(name="my-thing", key="my-thing", **kwargs)


def test_manifest_keeps_the_declared_slots(tmp_path):
    from plobi_cli.plugins import get_plugin_manager

    plugin_dir = tmp_path / "my-thing"
    plugin_dir.mkdir()
    (plugin_dir / "plugin.yaml").write_text(
        "name: my-thing\n"
        "kind: standalone\n"
        "slots:\n"
        "  - slot: sidebar/top/my-thing\n"
        "    id: my-thing\n"
        "    icon: star\n"
        "    label: 我的那一格\n",
        encoding="utf-8",
    )

    manifest = get_plugin_manager()._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "user", "")

    assert manifest is not None
    assert manifest.slots, "the manifest dropped the declared slot"
    assert manifest.slots[0]["slot"] == "sidebar/top/my-thing"


def test_contributions_carry_what_the_plugin_declared(monkeypatch):
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[{"slot": "sidebar/top/my-thing", "id": "my-thing", "icon": "star", "label": "我的那一格"}]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    out = plugins.get_plugin_slot_contributions()

    assert len(out) == 1
    row = out[0]
    assert row["slotId"] == "sidebar/top/my-thing"
    assert row["id"] == "my-thing"
    assert row["icon"] == "star"
    assert row["label"] == "我的那一格"
    assert row["providedBy"] == "my-thing"


def test_a_contribution_carries_the_slot_shape_it_declares(monkeypatch):
    """插件**自己声明**一个新 slot 时（"我要在工作区多一个页签"），那几样也得带出来：
    位置、区域、顺序、形状——宿主只认自己声明过的位置，但形状由插件给。"""
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[
            {
                "slot": "workspace/tabs/my-tab",
                "position": "workspace",
                "region": "tabs",
                "order": 70,
                "id": "my-tab",
                "icon": "star",
                "label": "我的那一格",
                "view": "knowledge",
            }
        ]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = plugins.get_plugin_slot_contributions()[0]

    assert row["slotId"] == "workspace/tabs/my-tab"
    assert row["position"] == "workspace"
    assert row["region"] == "tabs"
    assert row["order"] == 70
    assert row["view"] == "knowledge"


def test_a_contribution_carries_the_search_words_it_declared(monkeypatch):
    """插件加的那一格**在命令面板里搜得到** ⇒ 它声明的那几个搜索词得带出来。

    那一列（命令面板「跳到某一处」）是从声明表派生的：插件自己声明的搜索词与快捷键
    action id 一并带过去，宿主不替它猜。
    """
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[
            {
                "slot": "sidebar/top/my-thing",
                "id": "my-thing",
                "icon": "star",
                "label": "我的那一格",
                "route": "/my-thing",
                "keywords": ["my thing", "my-words", "  ", 42],
                "action": "nav.my-thing",
            }
        ]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = plugins.get_plugin_slot_contributions()[0]

    # 非字符串的与空的那些**不许**带过去（前端那一列搜的是词，不是杂货）。
    assert row["keywords"] == ["my thing", "my-words"]
    assert row["action"] == "nav.my-thing"


def test_a_declaration_without_a_target_is_ignored(monkeypatch):
    """没写填哪个 slot 的那一条不算数——宿主不认没指定位置的贡献。"""
    from plobi_cli import plugins

    manifest = _manifest(slots=[{"id": "my-thing", "icon": "star"}])
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    assert plugins.get_plugin_slot_contributions() == []


def test_the_manifest_keeps_the_declared_config_fields(tmp_path):
    """插件声明自己那几个配置字段（设置屏那一族：一段＝一组配置字段）。"""
    from plobi_cli.plugins import get_plugin_manager

    plugin_dir = tmp_path / "my-thing"
    plugin_dir.mkdir()
    (plugin_dir / "plugin.yaml").write_text(
        "name: my-thing\n"
        "kind: standalone\n"
        "config:\n"
        "  - key: api_key\n"
        "    label: API key\n"
        "    type: string\n"
        "    description: 用来连我的服务\n",
        encoding="utf-8",
    )

    manifest = get_plugin_manager()._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "user", "")

    assert manifest is not None
    assert manifest.config, "the manifest dropped the declared config fields"
    assert manifest.config[0]["key"] == "api_key"


def test_a_settings_section_carries_the_fields_the_plugin_declared(monkeypatch):
    """设置屏那一段＝一组配置字段 ⇒ 那一段带的是**插件自己声明的那几个字段**。

    键是**完整的配置键**（`plugins.entries.<plugin_key>.<field>`）——与插件自己读配置的
    那一处同一处 ⇒ 用户在屏上改的值，插件读得到。
    """
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[
            {
                "slot": "settings/sections/my-section",
                "position": "settings",
                "region": "sections",
                "kind": "settings-section",
                "id": "my-section",
                "label": "我的一段",
            }
        ],
        config=[{"key": "api_key", "label": "API key", "type": "string"}],
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = plugins.get_plugin_slot_contributions()[0]

    assert row["position"] == "settings"
    assert row["region"] == "sections"
    assert row["keys"] == ["plugins.entries.my-thing.api_key"]


def test_the_declared_config_fields_become_schema_entries(monkeypatch):
    """插件声明的字段**并进配置 schema** ⇒ 屏上那一份通用表单直接渲染它。"""
    from plobi_cli import plugins

    manifest = _manifest(
        config=[
            {"key": "api_key", "label": "API key", "type": "string", "description": "连我的服务"},
            {"key": "mode", "label": "Mode", "type": "select", "options": ["a", "b"]},
        ]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    fields = plugins.get_plugin_config_fields()

    key = "plugins.entries.my-thing.api_key"
    assert key in fields
    assert fields[key]["label"] == "API key"
    assert fields[key]["description"] == "连我的服务"
    assert fields[key]["type"] == "string"
    # 给了选项的那一条就是下拉。
    mode = fields["plugins.entries.my-thing.mode"]
    assert mode["type"] == "select"
    assert mode["options"] == ["a", "b"]


class TestSlotsEndpoint:
    """``GET /api/slots`` 把插件的声明交给前端。"""

    @pytest.fixture(autouse=True)
    def _client(self, monkeypatch, _isolate_plobi_home):
        try:
            from starlette.testclient import TestClient
        except ImportError:
            pytest.skip("fastapi/starlette not installed")

        import plobi_state
        from plobi_constants import get_plobi_home
        from plobi_cli.web_server import app, _SESSION_HEADER_NAME, _SESSION_TOKEN

        monkeypatch.setattr(plobi_state, "DEFAULT_DB_PATH", get_plobi_home() / "state.db")
        self.client = TestClient(app)
        self.client.headers[_SESSION_HEADER_NAME] = _SESSION_TOKEN

    def test_it_returns_the_contributions(self, monkeypatch):
        from plobi_cli import plugins

        manifest = _manifest(
            slots=[{"slot": "sidebar/top/my-thing", "id": "my-thing", "icon": "star", "label": "我的那一格"}]
        )
        fake = types.SimpleNamespace(
            _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
            _plugin_tool_names=set(),
        )
        monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

        resp = self.client.get("/api/slots")

        assert resp.status_code == 200
        data = resp.json()
        assert data["contributions"][0]["slotId"] == "sidebar/top/my-thing"
        assert data["contributions"][0]["id"] == "my-thing"

    def test_it_survives_a_broken_plugin(self, monkeypatch):
        """插件炸了不许把整屏带下去——但也要出声（记进日志），不许静悄悄消失。"""
        from plobi_cli import plugins

        def _boom():
            raise RuntimeError("plugin exploded")

        monkeypatch.setattr(plugins, "get_plugin_slot_contributions", _boom)

        resp = self.client.get("/api/slots")

        assert resp.status_code == 200
        assert resp.json()["contributions"] == []


# ---------------------------------------------------------------------------
# 真实的那一份：``plugins/plobi-agenda/plugin.yaml``
#
# 上面那些用例是构造出来的形状；这里钉的是**仓库里真有的那份声明**——
# 端到端那条链（yaml → manifest → 贡献 → 屏上那一段）上任何一环把字段读歪，
# 屏上就是空表单或者干脆没有「日程」这一项。
# ---------------------------------------------------------------------------


def _repo_agenda_manifest():
    import pathlib

    from plobi_cli.plugins import get_plugin_manager

    plugin_dir = pathlib.Path(__file__).resolve().parents[2] / "plugins" / "plobi-agenda"
    return get_plugin_manager()._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "builtin", "")


def test_the_agenda_plugin_declares_a_settings_section():
    manifest = _repo_agenda_manifest()

    assert manifest is not None
    section = next(entry for entry in manifest.slots if entry.get("position") == "settings")

    assert section["slot"] == "plobi-agenda"
    # 前端只认 kind === 'section' 的那一族当一段（别的 kind 不进设置导航）。
    assert section["kind"] == "section"
    assert section["region"] == "sections"
    assert section["icon"] == "calendar"
    assert section["label"] == "日程"
    assert section["order"] == 60


def test_the_agenda_section_carries_the_two_knobs_the_plugin_reads(monkeypatch):
    """屏上那一段要有真字段，不是空表单：两个键必须和插件自己读配置的地方对得上。"""
    from plobi_cli import plugins

    manifest = _repo_agenda_manifest()
    fake = types.SimpleNamespace(
        _plugins={"plobi-agenda": types.SimpleNamespace(manifest=manifest, enabled=True)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = next(entry for entry in plugins.get_plugin_slot_contributions() if entry.get("position") == "settings")

    assert row["providedBy"] == "plobi-agenda"
    assert row["keys"] == [
        "plugins.entries.plobi-agenda.inline_replies",
        "plugins.entries.plobi-agenda.usage_hint",
    ]

    fields = plugins.get_plugin_config_fields()
    assert fields[row["keys"][0]]["label"] == "消息里当场结账"
    assert fields[row["keys"][0]]["type"] == "boolean"
    assert fields[row["keys"][1]]["label"] == "格式不对时的回话"
    assert fields[row["keys"][1]]["type"] == "string"


def test_disabling_the_agenda_plugin_takes_its_section_away(monkeypatch):
    """关掉那个开关 ⇒ 后端不再供这一段 ⇒ 导航里这一项跟着消失（不是留着点不开）。"""
    from plobi_cli import plugins

    manifest = _repo_agenda_manifest()
    fake = types.SimpleNamespace(
        _plugins={"plobi-agenda": types.SimpleNamespace(manifest=manifest, enabled=False)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    assert plugins.get_plugin_slot_contributions() == []


# ── 工作区页签（`workspace/tabs`，插件平台方案第四节 4.3 的 P0）────────────────
# 协议层要说的三件事：**合写的位置要拆开**、**view 必须带出来**、**没有 view
# 的那一条不许下发**（缺 view 的页签打开是一片白）。策略选的是"条目级忽略"：
# 同一份 `slots:` 里其它声明照旧生效，只有这一条不下发。


def _workspace_tab(**overrides):
    """一条能用的工作区页签声明（覆盖项按需改）。"""
    entry = {
        "slot": "workspace/tabs/my-notes",
        "id": "my-notes",
        "position": "workspace/tabs",
        "view": "plugin:my-thing/notes.html",
        "label": "笔记",
        "icon": "notebook",
        "order": 30,
    }
    entry.update(overrides)
    return entry


def _contributions_for(slots, enabled=True, monkeypatch=None):
    from plobi_cli import plugins

    manifest = _manifest(slots=slots)
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest, enabled=enabled)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)
    return plugins.get_plugin_slot_contributions()


def test_a_workspace_tab_carries_its_view(monkeypatch):
    """声明 `position: workspace/tabs` ＋ `view` ⇒ 拆成 `workspace` ＋ `tabs` 下发，
    `view` / `label` / `icon` / `order` 一样不少（前端才拼得出一枚能打开的页签）。"""
    out = _contributions_for([_workspace_tab()], monkeypatch=monkeypatch)

    assert len(out) == 1
    row = out[0]
    assert row["slotId"] == "workspace/tabs/my-notes"
    assert row["id"] == "my-notes"
    # 合写不是位置名（前端那张位置表是封闭枚举）⇒ 后端先拆开再下发。
    assert row["position"] == "workspace"
    assert row["region"] == "tabs"
    assert row["view"] == "plugin:my-thing/notes.html"
    assert row["label"] == "笔记"
    assert row["icon"] == "notebook"
    assert row["order"] == 30
    assert row["providedBy"] == "my-thing"


def test_workspace_and_tabs_written_apart_are_recognised_too(monkeypatch):
    """分开写 `position: workspace` ＋ `region: tabs` 也认（两种写法等价）。"""
    out = _contributions_for(
        [_workspace_tab(position="workspace", region="tabs")], monkeypatch=monkeypatch
    )

    assert len(out) == 1
    assert out[0]["position"] == "workspace"
    assert out[0]["region"] == "tabs"
    assert out[0]["view"] == "plugin:my-thing/notes.html"


def test_a_disabled_plugin_contributes_no_workspace_tab(monkeypatch):
    """开关关掉（hub 那行 `runtime_status: disabled` ⇒ 装载器 `enabled=False`）⇒
    这一枚页签**根本不下发**，不是下发了再让前端藏起来。"""
    assert _contributions_for([_workspace_tab()], enabled=False, monkeypatch=monkeypatch) == []


def test_a_workspace_tab_without_a_view_is_skipped(monkeypatch, caplog):
    """缺 `view` 的那一条**不成立**：条目级忽略——同插件其它声明（侧栏那格）照旧下发，
    日志里说清是哪个插件的哪一条、为什么（失败可见，不静默丢）。"""
    out = _contributions_for(
        [
            _workspace_tab(view=None),
            {"slot": "sidebar/top/my-thing", "id": "my-thing", "icon": "star", "label": "我的那一格"},
        ],
        monkeypatch=monkeypatch,
    )

    assert [row["slotId"] for row in out] == ["sidebar/top/my-thing"]
    assert any("no usable view" in record.getMessage() for record in caplog.records), caplog.text


@pytest.mark.parametrize(
    "bad_view",
    [
        "../out-of-the-plugin.html",  # 爬出插件目录
        "plugin:",  # 说了自带界面但没给目录名
        "plugin:my-thing/",  # 目录里给了个空段
        "/notes.html",  # 绝对路径（必须相对插件目录）
        "notes file.html",  # 带空格
        "notes.html ",  # 前后空格（不 trim，直接判不成立）
        "plugin\\notes.html",  # 反斜杠
    ],
)
def test_a_workspace_tab_with_an_unusable_view_is_skipped(bad_view, monkeypatch):
    """`view` 不是随便一个字符串就算数：爬出目录、空目录名、绝对路径、带空格都不收。"""
    out = _contributions_for([_workspace_tab(view=bad_view)], monkeypatch=monkeypatch)

    assert out == []


def test_the_hub_carries_the_workspace_tabs_a_plugin_declares(monkeypatch):
    """插件一览（`/api/dashboard/plugins/hub`）那一行要能读到"我放了哪几枚页签"：
    设置屏按插件卡片说话，光有全屏那一册 `/api/slots` 指不出是谁放的。"""
    from plobi_cli import web_server

    out = _contributions_for([_workspace_tab()], monkeypatch=monkeypatch)

    monkeypatch.setattr("plobi_cli.plugins.get_plugin_slot_contributions", lambda: out)
    grouped = web_server._workspace_tabs_by_plugin()

    assert list(grouped) == ["my-thing"]
    tab = grouped["my-thing"][0]
    assert tab["id"] == "my-notes"
    assert tab["slot_id"] == "workspace/tabs/my-notes"
    assert tab["label"] == "笔记"
    assert tab["icon"] == "notebook"
    assert tab["view"] == "plugin:my-thing/notes.html"
    assert tab["order"] == 30


def test_the_workspace_tab_pilot_plugin_in_the_repo_declares_a_usable_tab():
    """P1 试点插件（``plugins/plobi-hello``）是一份**真清单**，不是只在测试里捏的形状：
    它必须能被装载器解析、`view` 必须过校验、它说的入口文件必须真的在。

    这条用例只读清单与文件系统，不碰配置（`plugins.enabled`）——这正是"不装不启用也能
    通过全部校验"：清单本身就是合法的，启不启用是别人的事。
    """
    from pathlib import Path

    from plobi_cli.plugins import get_plugin_manager, workspace_tab_view_problem

    plugin_dir = Path(__file__).resolve().parents[2] / "plugins" / "plobi-hello"

    manifest = get_plugin_manager()._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "bundled", "")

    assert manifest is not None, "试点插件的 plugin.yaml 解析不出来"
    assert manifest.name == "plobi-hello"

    tabs = [slot for slot in manifest.slots if str(slot.get("slot", "")).startswith("workspace/tabs/")]
    assert len(tabs) == 1, f"试点插件该声明且只该声明一枚工作区页签，实得 {manifest.slots}"

    tab = tabs[0]
    assert tab["slot"] == "workspace/tabs/hello"
    assert tab["id"] == "hello"
    # 图标/标题/顺序全来自清单，宿主一个都不写死（`order` 让它在宿主那几格之后）
    assert tab["icon"] == "plug"
    assert tab["label"] == "你好插件"
    assert tab["order"] == 70
    assert workspace_tab_view_problem(tab["view"]) == "", "试点插件的 view 过不了校验"

    # `plugin:plobi-hello` 省略入口 ⇒ 入口由 `PLUGIN_UI_SUBDIR` 下的 `index.html` 兜底，
    # 所以那个文件必须真的在，否则页签会开成一片空白。
    assert (plugin_dir / "ui" / "index.html").is_file(), "试点插件声明了界面，却没有 ui/index.html"


def test_a_contribution_carries_the_i18n_keys_and_the_slot_own_notes(monkeypatch):
    """插件把「这一格自己的说明」写在 ``plugin.yaml`` 里就得原样带到前端。

    功能从宿主下沉成插件之后，``labelKey``／``descriptionKey``／``opens``／``badge``／
    ``pipeline`` 这几样**只在插件这一侧**了：少带一个，界面上就是侧栏退回一句硬编码、
    点那一格没反应、角标不亮、页签下面那行说明是空。
    """
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[
            {
                "slot": "workspace/tabs/agenda",
                "id": "agenda",
                "position": "workspace",
                "region": "tabs",
                "view": "agenda",
                "icon": "calendar",
                "labelKey": "workbench.tabs.agenda",
                "descriptionKey": "workbench.actions.agenda",
                "opens": "agenda",
                "pipeline": "statusbar",
                "size": "sm",
                "radius": "full",
                "width": "fill",
                "scope": "agent",
                "keys": [" plugins.entries.agenda.hour ", ""],
                "frame": {"kind": "card"},
            }
        ]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = plugins.get_plugin_slot_contributions()[0]

    assert row["labelKey"] == "workbench.tabs.agenda"
    assert row["descriptionKey"] == "workbench.actions.agenda"
    assert row["opens"] == "agenda"
    assert row["pipeline"] == "statusbar"
    # 尺寸／圆角意图原样过去，宿主那侧才翻得成真值。
    assert (row["size"], row["radius"], row["width"], row["scope"]) == ("sm", "full", "fill", "agent")
    # 抖掉两头的空格、空串丢掉——脏值不许往下走。
    assert row["keys"] == ["plugins.entries.agenda.hour"]
    assert row["frame"] == {"kind": "card"}
    # 工作区那一族仍然照旧：合写位置拆开、view 给出来。
    assert (row["position"], row["region"], row["view"]) == ("workspace", "tabs", "agenda")


def test_a_dialog_card_contribution_keeps_its_badge(monkeypatch):
    """对话卡右上角那一枚的角标是插件声明的（``badge``）——下沉之后这一格归插件，
    角标也跟着归插件；漏带就是"待批有几条"的数不亮。"""
    from plobi_cli import plugins

    manifest = _manifest(
        slots=[
            {
                "slot": "chat-card/top-right/mind-pending",
                "id": "mind-pending",
                "position": "chat-card",
                "region": "top-right",
                "view": "mind-pending",
                "badge": "mind-pending",
                "opens": "mind-pending",
            }
        ]
    )
    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)

    row = plugins.get_plugin_slot_contributions()[0]

    assert row["badge"] == "mind-pending"
    assert row["view"] == "mind-pending"


def test_reloading_plugins_rescans_in_place(monkeypatch):
    """启停开关按下后要**就地重扫**，不许要求重启进程。

    重扫走 ``discover_and_load(force=True)``：先清空已加载的插件／钩子／工具名，再按
    当前 ``config.yaml`` 的两个集合重扫一遍——刚启用的插件，它声明的 slots 与 toolsets
    才会立刻出现在 ``/api/slots`` 与插件页上。
    """
    from plobi_cli import plugins

    calls = []

    class _Manager:
        _plugins = {"a": object(), "b": object()}

        def discover_and_load(self, force=False):
            calls.append(force)

    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: _Manager())

    out = plugins.reload_plugins()

    assert calls == [True], "重扫必须是 force 那一趟（否则缓存把刚启用的插件挡在外面）"
    assert out == {"ok": True, "loaded_before": 2, "loaded_after": 2}


# ---------------------------------------------------------------------------
# 五个官方预置插件：声明式插件也必须挂着 `register()`
# ---------------------------------------------------------------------------

OFFICIAL_DECLARATIVE_PLUGINS = (
    "plobi-agenda",
    "plobi-knowledge",
    "plobi-diary",
    "plobi-dossier",
    "plobi-mind",
    # 12-06：评审页签也下沉成声明式插件（用户「review、notes 也要插件化」）。
    "plobi-review",
    # 12-07：文件／终端／浏览器三格也下沉成声明式插件（用户「做成可自由开关的真插件」）。
    "plobi-files",
    "plobi-terminal",
    "plobi-browser",
    # 待放行与子代理下沉为官方声明式插件。
    "plobi-pending",
    "plobi-agents",
)


def test_the_official_plugins_declare_slots_and_expose_register():
    """五个官方预置插件「只声明、不写工具」——但仍**必须**有一个 `register()`。

    加载器把「模块里没有 `register()`」当成加载失败：`LoadedPlugin.enabled` 停在
    False，而 `get_plugin_slot_contributions()` 只认 enabled 的插件。少了它，插件页
    的开关明明打开了，侧栏那一枚与工作区页签却一格都不出现（静默失效）。这条用例
    就是钉死这个坑：五个插件的包必须可导入、`register` 可调用、`slots` 非空。
    """
    import pathlib

    from plobi_cli.plugins import get_plugin_manager

    repo = pathlib.Path(__file__).resolve().parents[2]
    manager = get_plugin_manager()

    for name in OFFICIAL_DECLARATIVE_PLUGINS:
        plugin_dir = repo / "plugins" / name
        manifest = manager._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "builtin", "")

        assert manifest is not None, f"{name} 的 plugin.yaml 解析不出来"
        assert manifest.slots, f"{name} 没声明任何 slot"

        module = manager._load_directory_module(manifest)
        assert callable(getattr(module, "register", None)), (
            f"{name} 缺少 register()——加载器会把整份声明当成未启用，界面静默少一格"
        )


def _official_manifest(name: str):
    import pathlib

    from plobi_cli.plugins import get_plugin_manager

    repo = pathlib.Path(__file__).resolve().parents[2]
    plugin_dir = repo / "plugins" / name
    manifest = get_plugin_manager()._parse_manifest(plugin_dir / "plugin.yaml", plugin_dir, "builtin", "")

    assert manifest is not None, f"{name} 的 plugin.yaml 解析不出来"
    return manifest


def test_the_review_tab_is_declared_by_plobi_review_itself():
    """评审页签**归 plobi-review 这个插件**，不在宿主的出厂声明里。

    用户 12-06：「review、notes 也要插件化」。评审那格原来钉在
    `slot-registry.ts` 的出厂表里，关不掉；现在它由插件声明 `workspace/tabs/review`
    说了算，`view` 落在宿主内建的 `review` 上（内建组件渲染，不是 `plugin:` 那个
    iframe——评审要用 `window.plobiDesktop.git.review`，独立 origin 拿不到）。
    """
    review = _official_manifest("plobi-review")
    slots = [slot for slot in (review.slots or []) if slot.get("slot") == "workspace/tabs/review"]

    assert len(slots) == 1, "plobi-review 必须且只能声明一次工作区那格（重复声明＝两枚同名页签）"
    slot = slots[0]

    assert slot.get("view") == "review", "view 必须是宿主内建那个名字，走 iframe 会把 bridge 挡在外面"
    assert not str(slot.get("view") or "").startswith("plugin:"), "评审不走 plugin: 那条 iframe 路"
    assert slot.get("position") == "workspace"
    assert slot.get("region") == "tabs"
    # `l1`（按目录铺的壳）里没有工位，评审页只在 `l2` 出现。
    assert slot.get("shells") == ["l2"]
    # `labelKey` 缺一条，栏上就没字；而 `opens` 是底栏/状态栏那一族的语义，页签写它
    # 是抄错了族（前端 `plugin-tab-declarations` 也拦这一条，12-10 起宿主不再读它）。
    assert "opens" not in slot, "页签只写 view，别把 opens 那族的字段抄过来"
    assert slot.get("labelKey") == "workbench.tabs.review"


def test_the_notes_tab_and_the_knowledge_entry_belong_to_one_plugin():
    """笔记页签与侧栏那枚「知识库」**同属 plobi-knowledge 一个插件**（用户 12-07）。

    两条入口读的是同一份 ``Notes/``、同一套后端（``plobi/human/notes_view.py``、
    ``/api/surface/notes``）⇒ 拆成两个插件等于把 toolset ``note`` 声明两遍、并长出
    两条数据路径。所以这里钉三件事：①笔记那格在 ``plobi-knowledge`` 的 ``slots:``
    里；②**没有**独立的 ``plobi-notes`` 插件目录；③两格在同一个 ``slots:`` 里。
    """
    import pathlib

    repo = pathlib.Path(__file__).resolve().parents[2]
    knowledge = _official_manifest("plobi-knowledge")
    slots = knowledge.slots or []

    notes = [slot for slot in slots if slot.get("slot") == "workspace/tabs/notes"]
    assert len(notes) == 1, "笔记那格必须且只能声明一次（重复声明＝两枚同名页签）"
    slot = notes[0]

    assert slot.get("view") == "notes", "view 必须是宿主内建那个名字，走 iframe 会把当前 agent 挡在外面"
    assert not str(slot.get("view") or "").startswith("plugin:"), "笔记不走 plugin: 那条 iframe 路"
    assert slot.get("position") == "workspace"
    assert slot.get("region") == "tabs"
    # `l1`（按目录铺的壳）里没有工位，笔记是按 agent 归属的投影，只在 `l2` 出现。
    assert slot.get("shells") == ["l2"]
    assert "opens" not in slot, "页签只写 view，别把 opens 那族的字段抄过来"
    assert slot.get("labelKey") == "workbench.tabs.notes"

    # 同一个插件里还有侧栏那枚「知识库」——两条入口同源，不是两个插件各供一格。
    assert [s.get("slot") for s in slots if s.get("slot") == "sidebar/top/knowledge"], (
        "知识库入口不在同一份 slots: 里 ⇒ 两个入口不会再跟着同一个开关走"
    )
    assert not (repo / "plugins" / "plobi-notes").exists(), "笔记不许拆成独立插件（会重复声明 toolset note）"


def test_the_notes_tab_survives_the_workspace_tab_filters(monkeypatch):
    """笔记那格的声明**过得了后端那两道关**，否则它就静默消失。

    ``get_plugin_slot_contributions()`` 对工作区页签有两道判定：``_is_workspace_tab_declaration``
    认出这一族，``workspace_tab_view_problem`` 认下 ``view``。任一不过就是"条目级忽略"
    ——插件页上开关亮着，栏上却没有那一格。这条用例把 ``plobi-knowledge`` 的真实声明
    喂进去，钉住两颗页签都在、``providedBy`` 是同一个插件键。
    """
    from plobi_cli import plugins

    manifest = _official_manifest("plobi-knowledge")
    for entry in manifest.slots or []:
        if entry.get("slot") == "workspace/tabs/notes":
            item = dict(entry, id=entry.get("id") or "notes")
            assert plugins._is_workspace_tab_declaration("workspace/tabs/notes", item), (
                "后端没认出这是工作区页签 ⇒ 这条贡献会被整条丢掉"
            )
            # 这个函数用空串表示"没问题"（`get_plugin_slot_contributions()` 里就是
            # `if problem:` 判的），所以这里问的是"有没有话说"，不是 is None。
            assert not plugins.workspace_tab_view_problem(item.get("view")), (
                "view 过不了校验 ⇒ 页签被条目级忽略，开关打开也看不见"
            )

    class _Loaded:
        enabled = True

    _Loaded.manifest = manifest

    class _Manager:
        _plugins = {"plobi-knowledge": _Loaded()}

    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: _Manager())

    contributions = plugins.get_plugin_slot_contributions()
    by_slot = {c["slotId"]: c for c in contributions}

    assert "workspace/tabs/notes" in by_slot, "笔记那格没被收上来"
    assert "sidebar/top/knowledge" in by_slot, "知识库那枚没被收上来"
    # 同插件 ⇒ 同一个 providedBy（前端按它判开关，两个值就成了两个插件）。
    assert by_slot["workspace/tabs/notes"]["providedBy"] == by_slot["sidebar/top/knowledge"]["providedBy"]
    # 位置是拆开的两段（前端那张位置表是分层封闭枚举）。
    assert by_slot["workspace/tabs/notes"]["position"] == "workspace"
    assert by_slot["workspace/tabs/notes"]["region"] == "tabs"
    assert by_slot["workspace/tabs/notes"]["view"] == "notes"


# ---------------------------------------------------------------------------
# 文件／终端／浏览器：三格各归一份官方插件
# ---------------------------------------------------------------------------

#: 三格各自的声明要点：`shells` 与 `labelKey` 照宿主原来的出厂表抄，下沉不改行为。
_WORKBENCH_TAB_PLUGINS = {
    "plobi-files": ("files", ["l2"]),
    "plobi-terminal": ("terminal", ["l1", "l2"]),
    "plobi-browser": ("browser", ["l1", "l2"]),
}


def test_the_workbench_tabs_are_declared_by_their_own_plugins():
    """文件／终端／浏览器三格**各由一份官方插件声明**，且都是宿主内建渲染。

    三格原来钉在 `slot-registry.ts` 的出厂表里，关不掉；现在关掉插件，那一格就真的
    不在栏里。三者的 `view` 必须是宿主内建那个裸名字——它们全都要
    `window.plobiDesktop`（`readDir` / PTY / `<webview>` 与 `persist:plobi-browser`
    分区），`plugin:` 那条独立 origin 的 iframe 一样都摸不到。
    """
    for name, (view, shells) in _WORKBENCH_TAB_PLUGINS.items():
        manifest = _official_manifest(name)
        slots = [s for s in (manifest.slots or []) if s.get("slot") == f"workspace/tabs/{view}"]

        assert len(slots) == 1, f"{name} 必须且只能声明一次 workspace/tabs/{view}"
        slot = slots[0]

        assert slot.get("view") == view, f"{name} 的 view 必须是宿主内建那个名字"
        assert not str(slot.get("view") or "").startswith("plugin:"), (
            f"{name} 不能走 plugin: 那条 iframe 路——那里面没有 window.plobiDesktop"
        )
        assert slot.get("position") == "workspace"
        assert slot.get("region") == "tabs"
        assert slot.get("shells") == shells, f"{name} 的 shells 要和出厂表里那一格一致"
        assert "opens" not in slot, f"{name} 是页签，只写 view：opens 是底栏那一族的语义"
        assert slot.get("labelKey") == f"workbench.tabs.{view}"
        assert slot.get("descriptionKey") == f"workbench.actions.{view}"


def test_the_workbench_tab_declarations_survive_the_backend_filters():
    """三格都要过 `_is_workspace_tab_declaration` 与 `workspace_tab_view_problem`。

    任一不过就是"条目级忽略"——插件页上开关亮着，栏里却没有那一格。
    """
    from plobi_cli import plugins

    for name, (view, _shells) in _WORKBENCH_TAB_PLUGINS.items():
        manifest = _official_manifest(name)
        entry = next(s for s in (manifest.slots or []) if s.get("slot") == f"workspace/tabs/{view}")
        item = dict(entry, id=entry.get("id") or view)

        assert plugins._is_workspace_tab_declaration(f"workspace/tabs/{view}", item), (
            f"{name} 那格没被后端认成工作区页签 ⇒ 整条贡献被丢掉"
        )
        # 空串表示"没问题"（`get_plugin_slot_contributions()` 里就是 `if problem:` 判的）。
        assert not plugins.workspace_tab_view_problem(item.get("view")), (
            f"{name} 的 view 过不了校验 ⇒ 页签被条目级忽略"
        )


def test_switching_the_three_plugins_off_drops_their_tabs(monkeypatch):
    """只留日程／知识库／评审时，栏里**不会**再冒出文件／终端／浏览器那三格。

    这三格以前是宿主出厂表里的，关不掉；下沉之后「收不收」只看插件是否 enabled。
    """
    from plobi_cli import plugins

    loaded = {}

    for name in ("plobi-agenda", "plobi-knowledge", "plobi-review"):
        manifest = _official_manifest(name)

        class _Loaded:
            enabled = True

        _Loaded.manifest = manifest
        loaded[name] = _Loaded()

    class _Manager:
        _plugins = loaded

    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: _Manager())

    slot_ids = {c["slotId"] for c in plugins.get_plugin_slot_contributions()}

    assert "workspace/tabs/agenda" in slot_ids, "对照组：日程那格还在，说明这份 Mock 是有内容的"
    for view in ("files", "terminal", "browser"):
        assert f"workspace/tabs/{view}" not in slot_ids, f"{view} 那格没跟着插件一起关掉"
