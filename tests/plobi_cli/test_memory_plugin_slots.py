"""记忆类插件贡献 slot（P1 硬阻塞 ③）。

记忆 provider 现在既能进插件行列表（①）、也能像普通插件一样启停（②），
这一份锁定第三件事：**它声明的 ``slots:`` 真的能到屏上** ——
对话卡右上角那枚角标，与「记忆」这一段里折进 ``attachTo: memory`` 的设置段。

判据是关系式的：不写死"某一个插件"，而是造一个装在 ``$PLOBI_HOME/plugins/``
下的记忆 provider，问「它的 slot 有没有出现在合并清单里」。
"""

from __future__ import annotations

import textwrap

import pytest

@pytest.fixture(autouse=True)
def _restore_plugin_singletons():
    """本文件的用例会建自己的 PluginManager；跑完把全局单例与磁盘指纹还原，
    免得后面的用例（`test_plugins.py` 那几个惰性发现）拿到本文件留下的管理器。"""
    import plobi_cli.plugins as plugin_mod

    saved_manager = plugin_mod._plugin_manager
    saved_fp = plugin_mod._PLUGIN_DISK_FINGERPRINT
    try:
        yield
    finally:
        plugin_mod._plugin_manager = saved_manager
        plugin_mod._PLUGIN_DISK_FINGERPRINT = saved_fp


MEMTEST_INIT = textwrap.dedent(
    """
    from agent.memory_provider import MemoryProvider


    class MemtestMemoryProvider(MemoryProvider):
        @property
        def name(self) -> str:
            return "memtest"

        def is_available(self) -> bool:
            return True


    def register(ctx) -> None:
        ctx.register_memory_provider(MemtestMemoryProvider())
    """
)

MEMTEST_MANIFEST = textwrap.dedent(
    """
    name: memtest
    display_name: pluginNames.memtest
    label: Memtest
    version: 0.1.0
    description: 测试用的记忆 provider
    slots:
      - slot: chat-card/top-right/memtest-pending
        id: memtest-pending
        icon: star
        label: 待批改动
        view: knowledge
        position: chat-card
        region: top-right
        kind: entry-row
        order: 30
      - slot: settings/sections/memtest
        id: memtest
        icon: brain
        label: Memtest
        attachTo: memory
        group: external
        keys:
          - memtest.provider
          - memtest.root
    """
)


@pytest.fixture
def fake_home(tmp_path, monkeypatch):
    home = tmp_path / "plobi-home"
    plugins_dir = home / "plugins" / "memtest"
    plugins_dir.mkdir(parents=True)
    (plugins_dir / "__init__.py").write_text(MEMTEST_INIT, encoding="utf-8")
    (plugins_dir / "plugin.yaml").write_text(MEMTEST_MANIFEST, encoding="utf-8")
    monkeypatch.setenv("PLOBI_HOME", str(home))
    monkeypatch.setenv("PLOBI_CONFIG", str(home / "config.yaml"))
    return home


def _contributions(monkeypatch):
    """Set up a manager over the fake home and return slot contributions."""
    import plobi_cli.plugins as plugin_mod

    manager = plugin_mod.PluginManager()
    manager.discover_and_load()
    monkeypatch.setattr(plugin_mod, "get_plugin_manager", lambda: manager)
    return manager, plugin_mod.get_plugin_slot_contributions()


class TestMemoryPluginSlots:
    def test_manifest_is_memory_kind(self, fake_home, monkeypatch):
        manager, _ = _contributions(monkeypatch)
        entry = manager._plugins["memtest"]
        assert entry.manifest.kind == "memory"
        assert entry.enabled is True

    def test_badge_slot_reaches_contributions(self, fake_home, monkeypatch):
        _manager, slots = _contributions(monkeypatch)
        badge = [s for s in slots if s["slotId"] == "chat-card/top-right/memtest-pending"]
        assert len(badge) == 1
        entry = badge[0]
        assert entry["providedBy"] == "memtest"
        assert entry["id"] == "memtest-pending"
        assert entry["position"] == "chat-card"
        assert entry["region"] == "top-right"
        assert entry["kind"] == "entry-row"
        assert entry["icon"] == "star"
        assert entry["view"] == "knowledge"
        assert entry["order"] == 30

    def test_settings_section_folds_into_memory(self, fake_home, monkeypatch):
        _manager, slots = _contributions(monkeypatch)
        sections = [s for s in slots if s["slotId"] == "settings/sections/memtest"]
        assert len(sections) == 1
        entry = sections[0]
        assert entry["attachTo"] == "memory"
        assert entry["group"] == "external"
        assert entry["keys"] == ["memtest.provider", "memtest.root"]

    def test_disabled_memory_plugin_drops_its_slots(self, fake_home, monkeypatch):
        import yaml

        (fake_home / "config.yaml").write_text(
            yaml.safe_dump({"plugins": {"disabled": ["memtest"]}}), encoding="utf-8"
        )
        _manager, slots = _contributions(monkeypatch)
        assert not [s for s in slots if s["providedBy"] == "memtest"]

    def test_bundled_memory_providers_still_contribute_nothing_extra(
        self, fake_home, monkeypatch
    ):
        """八家 bundled provider 没声明 slots ⇒ 不凭空多出条目（不回归）。"""
        _manager, slots = _contributions(monkeypatch)
        fabricated = [
            s
            for s in slots
            if str(s.get("providedBy", "")).startswith("memory/")
        ]
        assert fabricated == []
