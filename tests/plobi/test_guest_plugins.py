"""客席插件（`plugins/guests/<id>/plugin.yaml`）的契约测试。

客席事实从 `agent/vendor_registry.py` 的硬编码表搬进插件之后，这里守住四件事：

1. 五十份清单都读得进来，`software_id` 与 `guest.id` 一致，名册位次不撞；
2. `VENDOR_ROWS` 只由清单生成，条目数与位次跟清单对得上；
3. 路由表与 HID 适配器表只认清单声明，别再偷偷加硬编码；
4. 每份清单的 `display_name` 在四份 i18n 里都有文案，屏上不会露出 i18n 键。
"""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest

from agent import guest_plugins


REPO_ROOT = Path(__file__).resolve().parents[2]
GUESTS_DIR = REPO_ROOT / "plugins" / "guests"
I18N_DIR = REPO_ROOT / "apps" / "desktop" / "src" / "i18n"


def _manifest_paths() -> list[Path]:
    return sorted(GUESTS_DIR.glob("*/plugin.yaml"))


def test_every_guest_dir_has_manifest() -> None:
    dirs = sorted(p.name for p in GUESTS_DIR.iterdir() if p.is_dir())
    manifests = sorted(p.parent.name for p in _manifest_paths())
    assert dirs == manifests, "plugins/guests/ 下有目录没有 plugin.yaml"


def test_all_guests_load() -> None:
    plugins = guest_plugins.load_guest_plugins()
    assert len(plugins) == len(_manifest_paths())
    keys = [p.key for p in plugins]
    assert len(set(keys)) == len(keys), f"客席插件 key 撞了：{keys}"


def test_software_id_matches_guest_id() -> None:
    for plugin in guest_plugins.load_guest_plugins():
        assert plugin.software_id == plugin.guest["id"], (
            f"{plugin.key}: software_id={plugin.software_id} "
            f"与 guest.id={plugin.guest['id']} 不一致"
        )


def test_order_is_unique_and_complete() -> None:
    plugins = guest_plugins.load_guest_plugins()
    orders = [p.order for p in plugins]
    assert all(isinstance(o, int) for o in orders), "每家都得写 order（整数名册位次）"
    assert len(set(orders)) == len(orders), f"order 撞了：{sorted(orders)}"
    assert sorted(orders) == list(range(min(orders), min(orders) + len(orders))), (
        "order 应该是连续的一段，名册位次不能留洞"
    )


def test_vendor_rows_come_from_manifests() -> None:
    from agent import vendor_registry

    plugins = guest_plugins.load_guest_plugins()
    rows = vendor_registry.VENDOR_ROWS
    assert len(rows) == len(plugins)
    assert [r.id for r in rows] == [
        p.software_id for p in sorted(plugins, key=lambda p: p.order)
    ]


def test_cursor_declares_hid_route_and_adapter() -> None:
    plugin = guest_plugins.guest_plugin("cursor")
    assert plugin is not None
    assert plugin.route == {
        "surface": "cursor",
        "path": "hid",
        "reason": "Cursor 有 HID 适配器，直接点它的界面",
        "fallback": "bezel",
    }
    assert guest_plugins.guest_route_table()["cursor"]["path"] == "hid"
    assert guest_plugins.guest_hid_adapters() == {"cursor": "cursor:CursorAdapter"}


def test_extra_root_can_add_a_guest(tmp_path: Path) -> None:
    """插件目录之外的第三处入口：测试与用户自定义插件走这条路。"""
    manifest = {
        "name": "zztmp-guest",
        "display_name": "pluginNames.guests-zztmp",
        "kind": "guest-surface",
        "version": "1.0.0",
        "description": "临时客席",
        "software_id": "zztmp",
        "order": 999,
        "guest": {"id": "zztmp", "binary_name": "zztmp", "offloadable": False},
    }
    guest_dir = tmp_path / "zztmp"
    guest_dir.mkdir()
    (guest_dir / "plugin.yaml").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )

    plugins = guest_plugins.load_guest_plugins(extra_roots=(tmp_path,))
    ids = [p.software_id for p in plugins]
    assert "zztmp" in ids
    assert len(plugins) == len(_manifest_paths()) + 1


def test_display_names_are_translated() -> None:
    plugins = guest_plugins.load_guest_plugins()
    wanted = {p.display_name for p in plugins if p.display_name}
    assert wanted, "清单里应该有 display_name"
    for lang in ("zh", "en", "ja", "zh-hant"):
        text = io.open(I18N_DIR / f"{lang}.ts", encoding="utf-8").read()
        missing = [k for k in sorted(wanted) if f"'{k.replace('pluginNames.', '')}'" not in text]
        assert not missing, f"{lang}.ts 缺客席插件显示名：{missing}"


def test_guest_kind_is_registered() -> None:
    from plobi_cli.plugins import _VALID_PLUGIN_KINDS

    assert guest_plugins.GUEST_KIND in _VALID_PLUGIN_KINDS


# ──────────────────────────────────────────────────────────────────────────
# 插件页开关：关掉一张客席声明，名册/路由/HID/客席屏一起灭
# ──────────────────────────────────────────────────────────────────────────


def _disable(monkeypatch: pytest.MonkeyPatch, names: list[str]) -> None:
    import plobi_cli.config as config_module

    monkeypatch.setattr(
        config_module,
        "load_config_readonly",
        lambda: {"plugins": {"disabled": names}},
    )


def test_disabled_guest_disappears_from_route_and_hid(monkeypatch: pytest.MonkeyPatch) -> None:
    assert guest_plugins.guest_route_table().get("cursor"), "前置：cursor 默认有路由声明"
    _disable(monkeypatch, ["cursor"])

    assert "cursor" not in guest_plugins.guest_route_table()
    assert guest_plugins.guest_hid_adapters() == {}
    assert guest_plugins.guest_enabled(guest_plugins.guest_plugin("cursor")) is False


def test_disabled_guest_disappears_from_offload_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    """客席屏：cursor 还没接派活腿，靠「装好之后再说」那一排只读行露面，关掉就该消失。"""
    from plobi.delegation import offload_surface

    offload_surface.forget_rows_cache()
    before = {row.get("name") for row in offload_surface.external_agent_rows()["agents"]}
    assert "cursor" in before, "前置：cursor 本该在客席屏那一排只读行里"

    _disable(monkeypatch, ["cursor"])
    offload_surface.forget_rows_cache()
    after = {row.get("name") for row in offload_surface.external_agent_rows()["agents"]}

    assert "cursor" not in after
    assert before - after == {"cursor"}, "关一张客席声明不该连坐别家"

    offload_surface.forget_rows_cache()


def test_disabled_guest_disappears_from_offload_roster(monkeypatch: pytest.MonkeyPatch) -> None:
    """名册：能派活的那一张关了，工具层名册里也不该再列它。"""
    from agent import external_offload as channel
    from tools import offload_tools

    target = sorted(channel.EXTERNAL_AGENTS)[0]
    roster_before = {agent.name for agent in offload_tools.agent_roster()}
    assert target in roster_before, f"前置：{target} 本该在可派活名册里"

    _disable(monkeypatch, [guest_plugins.software_id_of(target)])
    roster_after = {agent.name for agent in offload_tools.agent_roster()}

    assert target not in roster_after
    assert roster_before - roster_after == {target}, "关一张客席声明不该连坐别家"
