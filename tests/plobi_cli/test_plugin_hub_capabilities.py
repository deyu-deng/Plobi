"""插件一览（``/api/dashboard/plugins/hub``）要带上**能力声明**（深档授权链路第一段）。

为什么这一格必须由后端补上：前端那侧的能力桥（``plugin-bridge.ts``）判定"这个写类
请求能不能放行"时，读的是 manifest 的 ``permissions`` / ``optional_permissions``；
而 hub 那一行原本只有 ``experimental``。缺了这一格，真实路径上的桥永远只能判成
"没声明过" ⇒ 写类一律被拒，整条授权链是断的。

这组用例钉三件事：
① 正常声明原样透传（顺序照 manifest，去重）；
② 没写／写坏类型 ⇒ 空数组（不是 ``None``：前端 ``new Set(undefined)`` 会炸）；
③ 闭集外的名字**滤掉**且日志里带插件名 ＋ 那个名字——不能把它透给界面。
"""

import logging


def _helper():
    from plobi_cli.web_server import _declared_capabilities

    return _declared_capabilities


def test_declared_capabilities_pass_through_in_manifest_order():
    out = _helper()(
        {"permissions": ["fs.read", "net.fetch"], "optional_permissions": ["ui.render", "config.write"]},
        "plobi-thing",
    )

    assert out["permissions"] == ["fs.read", "net.fetch"]
    assert out["optional_permissions"] == ["ui.render", "config.write"]


def test_declared_capabilities_default_to_empty_lists():
    """没写这一节 ⇒ 空数组（前端拿它建 `Set`，`None` 会直接抛）。"""
    out = _helper()({}, "plobi-quiet")

    assert out == {"permissions": [], "optional_permissions": []}


def test_declared_capabilities_tolerate_a_broken_shape():
    """写成字符串／丢了类型 ⇒ 当"没声明"，不猜、不抛。"""
    out = _helper()({"permissions": "fs.read", "optional_permissions": {"a": 1}}, "plobi-broken")

    assert out == {"permissions": [], "optional_permissions": []}


def test_declared_capabilities_dedupe_and_skip_blanks():
    out = _helper()({"permissions": ["fs.read", " fs.read ", "", "  "]}, "plobi-dupes")

    assert out["permissions"] == ["fs.read"]


def test_an_unknown_capability_is_dropped_and_logged(caplog):
    """闭集外的名字：**滤掉**（界面上不能出现一行点不动的假能力），日志带全信息。"""
    with caplog.at_level(logging.WARNING, logger="plobi_cli.web_server"):
        out = _helper()(
            {"permissions": ["fs.read", "process.spawn"], "optional_permissions": ["exec"]},
            "plobi-sketchy",
        )

    assert out["permissions"] == ["fs.read"], "unknown name must not reach the frontend"
    assert out["optional_permissions"] == []

    messages = [record.getMessage() for record in caplog.records]
    assert any("plobi-sketchy" in message and "process.spawn" in message for message in messages), messages
    assert any("plobi-sketchy" in message and "exec" in message for message in messages), messages
    # 闭集本身也写进日志，排查的人不用再翻源码。
    assert any("fs.write" in message for message in messages), messages


def test_the_hub_row_carries_the_declared_capabilities(monkeypatch, tmp_path):
    """端到端那一格：hub 的每一行都要有 `permissions` / `optional_permissions`。

    只喂"一个插件、一份 manifest"，其余发现流程全打桩——这里要钉的是**行的形状**，
    不是发现逻辑。
    """
    from plobi_cli import plugins_cmd, web_server

    plugin_dir = tmp_path / "plobi-cap"
    plugin_dir.mkdir()

    monkeypatch.setattr(
        plugins_cmd,
        "_discover_all_plugins",
        lambda **_kw: [("plobi-cap", "1.0.0", "带能力声明的插件", "user", str(plugin_dir), "plobi-cap")],
    )
    monkeypatch.setattr(
        plugins_cmd,
        "_read_manifest",
        lambda _dir: {
            "experimental": True,
            "permissions": ["fs.read", "bogus.capability"],
            "optional_permissions": ["net.fetch"],
        },
    )
    monkeypatch.setattr(plugins_cmd, "_get_disabled_set", lambda: set())
    monkeypatch.setattr(plugins_cmd, "_get_enabled_set", lambda: {"plobi-cap"})
    monkeypatch.setattr(plugins_cmd, "_discover_context_engines", lambda: [])
    monkeypatch.setattr(plugins_cmd, "_get_current_context_engine", lambda: "")
    monkeypatch.setattr(plugins_cmd, "_get_current_memory_provider", lambda: "")
    monkeypatch.setattr(web_server, "_get_dashboard_plugins", lambda: [])
    monkeypatch.setattr(web_server, "_workspace_tabs_by_plugin", lambda: {})
    monkeypatch.setattr(web_server, "_discover_memory_provider_statuses", lambda: [])
    monkeypatch.setattr(web_server, "load_config", lambda: {})

    hub = web_server._merged_plugins_hub()
    row = next(entry for entry in hub["plugins"] if entry["name"] == "plobi-cap")

    assert row["permissions"] == ["fs.read"], "闭集外的名字不该出现在 hub 行里"
    assert row["optional_permissions"] == ["net.fetch"]
    # 旧字段照旧（前端那张卡还要用它分"实验性"那一组）。
    assert row["experimental"] is True
