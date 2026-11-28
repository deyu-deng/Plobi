"""**用户的同意**那一层（深档机制第四刀 · 规格 ``Docs/specs/plugin-sandbox.md`` §2.4）。

用户 2026-11-28 14:1x 拍板：**安装时给最小必需集 ＋ 运行期新增能力走用户手势再问**（MV3 形状）。

这一刀的判据是**关系式**的：

- **必需**的那几项（``permissions:``）⇒ 装上即放行（那就是「安装时给最小必需集」）；
- **可选**的那几项（``optional_permissions:``）⇒ **默认不放行**，要用户点头；
- 用户**撤销过**的 ⇒ **立刻不放行**（撤销优先于一切）；
- **缺边界** ⇒ 不放行（**用户的同意也造不出边界来**）；
- 放行一个**没声明**的能力 ⇒ **不认**（那要改 manifest ⇒ 装新版 ⇒ 重新走一次同意）。
"""

import types

import pytest

from plobi_cli.plugins import (
    PLUGIN_CAPABILITIES,
    capability_grantable,
    get_plugin_capabilities,
    plugin_capability_grants,
    set_plugin_capability_grant,
)


def _manifest(**kwargs):
    from plobi_cli.plugins import PluginManifest

    return PluginManifest(name="my-thing", key="my-thing", **kwargs)


def _fake_manager(monkeypatch, manifest, config=None):
    """把插件管理器与配置都替掉（不碰真的家目录）。"""
    from plobi_cli import plugins

    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)
    monkeypatch.setattr(plugins, "_plugin_entry_config", lambda key: dict((config or {}).get(key, {})))
    return fake


# ── 必需 vs 可选 ─────────────────────────────────────────────────────────────


def test_required_capabilities_are_granted_on_install(monkeypatch):
    """**必需**的那几项 ⇒ 装上即放行（安装时给的最小必需集）。"""
    _fake_manager(monkeypatch, _manifest(permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}))

    grants = plugin_capability_grants(
        "my-thing", ["fs.read"], [], {"fs": {"paths": ["/tmp/**"]}}
    )

    assert grants == {"fs.read": True}


def test_optional_capabilities_need_a_nod(monkeypatch):
    """**可选**的那几项 ⇒ **默认不放行**，用户点头才放行。"""
    _fake_manager(monkeypatch, _manifest(optional_permissions=["net.fetch"]))
    limits = {"net": {"hosts": ["api.example.com"]}}

    assert plugin_capability_grants("my-thing", [], ["net.fetch"], limits) == {"net.fetch": False}
    # 用户点过那一下 ⇒ 放行
    _fake_manager(
        monkeypatch,
        _manifest(optional_permissions=["net.fetch"]),
        config={"my-thing": {"granted_capabilities": ["net.fetch"]}},
    )
    assert plugin_capability_grants("my-thing", [], ["net.fetch"], limits) == {"net.fetch": True}


def test_a_revoked_capability_is_not_granted(monkeypatch):
    """用户撤销过 ⇒ **立刻不放行**（撤销优先于「装上即同意」）。"""
    _fake_manager(
        monkeypatch,
        _manifest(permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}),
        config={"my-thing": {"revoked_capabilities": ["fs.read"]}},
    )

    grants = plugin_capability_grants("my-thing", ["fs.read"], [], {"fs": {"paths": ["/tmp/**"]}})

    assert grants == {"fs.read": False}


def test_a_missing_limit_means_not_granted_even_with_a_nod(monkeypatch):
    """**用户的同意也造不出边界来**（缺 ``net.hosts`` ⇒ 不给）。"""
    _fake_manager(
        monkeypatch,
        _manifest(optional_permissions=["net.fetch"]),
        config={"my-thing": {"granted_capabilities": ["net.fetch"]}},
    )

    grants = plugin_capability_grants("my-thing", [], ["net.fetch"], {})

    assert grants == {"net.fetch": False}
    assert capability_grantable("net.fetch", {}) is False


def test_an_undeclared_capability_can_never_be_granted(monkeypatch):
    """放行一个**没声明**的能力 ⇒ 那一项压根不在清单里（用户点不出来）。"""
    _fake_manager(
        monkeypatch,
        _manifest(permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}),
        config={"my-thing": {"granted_capabilities": ["net.fetch"]}},
    )

    grants = plugin_capability_grants(
        "my-thing", ["fs.read"], [], {"fs": {"paths": ["/tmp/**"]}}
    )

    assert "net.fetch" not in grants


# ── 落盘 ─────────────────────────────────────────────────────────────────────


def test_granting_writes_the_plugin_entry(monkeypatch):
    """点头 ⇒ 落盘（``plugins.entries.<key>.granted_capabilities``）。"""
    written = {}

    from plobi_cli import config as config_module

    monkeypatch.setattr(config_module, "read_raw_config", lambda: {})
    monkeypatch.setattr(config_module, "save_config", lambda raw: written.update(raw))

    _fake_manager(monkeypatch, _manifest(optional_permissions=["net.fetch"]))

    result = set_plugin_capability_grant("my-thing", "net.fetch", True)

    assert result["granted"] is True
    entry = written["plugins"]["entries"]["my-thing"]
    assert entry["granted_capabilities"] == ["net.fetch"]
    assert entry["revoked_capabilities"] == []


def test_revoking_moves_it_to_the_revoked_list(monkeypatch):
    written = {}

    from plobi_cli import config as config_module

    monkeypatch.setattr(config_module, "read_raw_config", lambda: {})
    monkeypatch.setattr(config_module, "save_config", lambda raw: written.update(raw))

    _fake_manager(monkeypatch, _manifest(permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}))

    set_plugin_capability_grant("my-thing", "fs.read", False)

    entry = written["plugins"]["entries"]["my-thing"]
    assert entry["revoked_capabilities"] == ["fs.read"]
    assert entry["granted_capabilities"] == []


def test_granting_an_undeclared_capability_is_refused(monkeypatch):
    """放行一个**没声明**的能力 ⇒ 拒（那要改 manifest ⇒ 装新版 ⇒ 重新走一次同意）。"""
    _fake_manager(monkeypatch, _manifest(permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}))

    with pytest.raises(KeyError):
        set_plugin_capability_grant("my-thing", "net.fetch", True)


def test_granting_for_an_uninstalled_plugin_is_refused(monkeypatch):
    _fake_manager(monkeypatch, _manifest())

    with pytest.raises(KeyError):
        set_plugin_capability_grant("not-here", "fs.read", True)


# ── 宿主读得出那一份 ─────────────────────────────────────────────────────────


def test_the_read_out_carries_the_consent_state(monkeypatch):
    """宿主读得出的那一份**带着同意状态**（放行／撤销／不可放行）。"""
    _fake_manager(
        monkeypatch,
        _manifest(
            permissions=["fs.read"],
            optional_permissions=["net.fetch"],
            limits={"fs": {"paths": ["/tmp/**"]}, "net": {"hosts": ["api.example.com"]}},
        ),
        config={"my-thing": {"granted_capabilities": ["net.fetch"], "revoked_capabilities": []}},
    )

    row = get_plugin_capabilities()[0]

    assert row["optional_permissions"] == ["net.fetch"]
    assert row["granted"] == {"fs.read": True, "net.fetch": True}
    assert row["revoked"] == []
    assert row["ungrantable"] == []


def test_the_capability_names_stay_a_closed_set():
    assert PLUGIN_CAPABILITIES == {
        "fs.read",
        "fs.write",
        "net.fetch",
        "config.read",
        "config.write",
        "model.invoke",
        "tools.register",
        "ui.render",
    }
