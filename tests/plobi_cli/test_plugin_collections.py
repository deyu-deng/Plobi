"""插件集（manifest 的 ``collection``）：**管理维度**，不是插件。

用户 12-09 的口径：「加一个分类层级，好管理」——比如订阅聚合那一堆插件收进同一个集。
这组用例钉四件事：

① 两种写法都认（``collection: id`` 与 ``{id, name, description, order}``）；
② 集名缺省退回 id —— 块头不许空白；
③ 写坏形状（无 id／不是字符串也不是字典）⇒ ``None``，不猜、不抛；
④ hub 行**只有声明过才带** ``collection`` 键（没声明的老插件形状零变化）。
"""

from __future__ import annotations


def _helper():
    from plobi_cli.web_server import _plugin_collection

    return _plugin_collection


def test_a_bare_string_is_an_id_and_the_id_is_the_name():
    assert _helper()({"collection": "subscription-hub"}) == {
        "id": "subscription-hub",
        "name": "subscription-hub",
    }


def test_a_dict_keeps_the_display_fields():
    out = _helper()(
        {
            "collection": {
                "id": "subscriptions",
                "name": "pluginNames.collections.subscriptions",
                "description": "pluginNames.collections.subscriptions.desc",
                "order": 10,
            }
        }
    )

    assert out == {
        "id": "subscriptions",
        "name": "pluginNames.collections.subscriptions",
        "description": "pluginNames.collections.subscriptions.desc",
        "order": 10,
    }


def test_blanks_and_junk_do_not_become_columns():
    """空串描述、布尔 ``order``（``True`` 会被当成 1，别让它排序）都不带。"""
    out = _helper()({"collection": {"id": "  subscriptions  ", "name": "   ", "description": "  ", "order": True}})

    assert out == {"id": "subscriptions", "name": "subscriptions"}


def test_no_collection_means_none():
    assert _helper()({}) is None
    assert _helper()({"collection": None}) is None
    assert _helper()({"collection": ""}) is None


def test_a_malformed_collection_is_dropped_not_guessed():
    assert _helper()({"collection": {"name": "pluginNames.collections.x"}}) is None
    assert _helper()({"collection": ["subscriptions"]}) is None
    assert _helper()({"collection": 42}) is None


def test_the_hub_row_carries_the_collection_only_when_declared(monkeypatch, tmp_path):
    """声明了就带上，没声明就**不出现这个键**——老形状不动，前端两侧都能跑。"""
    from plobi_cli import plugins_cmd, web_server

    collected = tmp_path / "plobi-collected"
    collected.mkdir()
    loose = tmp_path / "plobi-loose"
    loose.mkdir()

    manifests = {
        "plobi-collected": {"display_name": "pluginNames.plobi-collected", "collection": {"id": "subscriptions", "order": 10}},
        "plobi-loose": {"display_name": "pluginNames.plobi-loose"},
    }

    monkeypatch.setattr(
        plugins_cmd,
        "_discover_all_plugins",
        lambda **_kw: [
            ("plobi-collected", "1.0.0", "收起订阅", "user", str(collected), "plobi-collected"),
            ("plobi-loose", "1.0.0", "散件", "user", str(loose), "plobi-loose"),
        ],
    )
    def _manifest_for(path) -> dict:
        # 发现那侧给的是路径，这里只认目录名（Windows/macOS 两种分隔符都吃）。
        return manifests[str(path).replace("\\", "/").rsplit("/", 1)[-1]]

    monkeypatch.setattr(plugins_cmd, "_read_manifest", _manifest_for)
    monkeypatch.setattr(plugins_cmd, "_get_disabled_set", lambda: set())
    monkeypatch.setattr(plugins_cmd, "_get_enabled_set", lambda: {"plobi-collected", "plobi-loose"})
    monkeypatch.setattr(plugins_cmd, "_discover_context_engines", lambda: [])
    monkeypatch.setattr(plugins_cmd, "_get_current_context_engine", lambda: "")
    monkeypatch.setattr(plugins_cmd, "_get_current_memory_provider", lambda: "")
    monkeypatch.setattr(web_server, "_get_dashboard_plugins", lambda: [])
    monkeypatch.setattr(web_server, "_workspace_tabs_by_plugin", lambda: {})
    monkeypatch.setattr(web_server, "_discover_memory_provider_statuses", lambda: [])
    monkeypatch.setattr(web_server, "load_config", lambda: {})

    rows = {row["name"]: row for row in web_server._merged_plugins_hub()["plugins"]}

    assert rows["plobi-collected"]["collection"] == {
        "id": "subscriptions",
        "name": "subscriptions",
        "order": 10,
    }
    assert "collection" not in rows["plobi-loose"], "没声明的插件不该凭空多出一个空集字段"
