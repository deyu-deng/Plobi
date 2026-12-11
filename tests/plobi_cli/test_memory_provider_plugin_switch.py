"""记忆 provider 的 per-provider 启停通道（P1 硬阻塞 ②）。

背景：memory provider 在插件管理器里现在是一条普通插件行 ``memory/<name>``。
本文件锁定三件事：

1. ``plugins.disabled`` 是真正的关闭键 —— 被关掉的 provider 从
   ``discover_memory_providers()`` 里消失，``load_memory_provider()`` 返回 None；
2. ``plugins.enabled`` 里的显式条目可以把一条 provider 拉回来（默认仍然是
   "装着即可用"，bundled 八家不需要先 opt-in）；
3. ``PluginManager`` 里那条插件行的 ``enabled`` 反映开关状态，而 module 永远
   不经通用装载器导入。
"""

from __future__ import annotations

import pytest


@pytest.fixture
def fake_home(tmp_path, monkeypatch):
    """把 PLOBI_HOME 指到空目录，避免读到开发机上的真实 config.yaml。"""
    home = tmp_path / "plobi-home"
    home.mkdir()
    monkeypatch.setenv("PLOBI_HOME", str(home))
    monkeypatch.setenv("PLOBI_CONFIG", str(home / "config.yaml"))
    return home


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


def _write_plugins_cfg(home, *, enabled=None, disabled=None) -> None:
    import yaml

    plugins: dict = {}
    if enabled is not None:
        plugins["enabled"] = list(enabled)
    if disabled is not None:
        plugins["disabled"] = list(disabled)
    (home / "config.yaml").write_text(
        yaml.safe_dump({"plugins": plugins}), encoding="utf-8"
    )


class TestDiscoverGate:
    def test_bundled_providers_listed_by_default(self, fake_home):
        import plugins.memory as memory

        names = {name for name, _desc, _avail in memory.discover_memory_providers()}
        assert {"mem0", "honcho", "supermemory"} <= names

    def test_disabled_provider_hidden_by_key(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["memory/honcho"])
        names = {name for name, _desc, _avail in memory.discover_memory_providers()}
        assert "honcho" not in names
        assert "mem0" in names

    def test_disabled_provider_hidden_by_bare_name(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["honcho"])
        names = {name for name, _desc, _avail in memory.discover_memory_providers()}
        assert "honcho" not in names

    def test_enabled_entry_overrides_disabled(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(
            fake_home, enabled=["memory/honcho"], disabled=["memory/honcho"]
        )
        names = {name for name, _desc, _avail in memory.discover_memory_providers()}
        assert "honcho" in names

    def test_is_provider_disabled_helper(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["memory/mem0"])
        assert memory.is_provider_disabled("mem0") is True
        assert memory.is_provider_disabled("honcho") is False


class TestLoadGate:
    def test_disabled_provider_does_not_load(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["memory/honcho"])
        assert memory.load_memory_provider("honcho") is None

    def test_enabled_provider_still_loads(self, fake_home):
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["memory/honcho"])
        provider = memory.load_memory_provider("mem0")
        assert provider is not None
        assert provider.name == "mem0"

    def test_official_provider_not_gated(self, fake_home):
        """官方脑不是插件行，插件开关不该把它关掉。"""
        import plugins.memory as memory

        _write_plugins_cfg(fake_home, disabled=["mind"])
        assert memory.is_provider_disabled("mind") is True  # 闸本身只看字面
        # 但 CORE_PROVIDERS 短路在闸之前，官方 provider 仍会被构造出来
        from agent.memory_manager import OFFICIAL_MEMORY_PROVIDER

        provider = memory.load_memory_provider(OFFICIAL_MEMORY_PROVIDER)
        assert provider is not None


class TestManagerRow:
    def test_memory_row_enabled_by_default(self, fake_home):
        from plobi_cli.plugins import PluginManager

        manager = PluginManager()
        manager.discover_and_load()
        entry = manager._plugins["memory/mem0"]
        assert entry.manifest.kind == "memory"
        assert entry.enabled is True
        assert entry.error is None
        assert entry.module is None  # 仍由 plugins/memory 导入

    def test_memory_row_disabled_carries_reason(self, fake_home):
        from plobi_cli.plugins import PluginManager

        _write_plugins_cfg(fake_home, disabled=["memory/mem0"])
        manager = PluginManager()
        manager.discover_and_load()
        entry = manager._plugins["memory/mem0"]
        assert entry.enabled is False
        assert "disabled" in (entry.error or "").lower()

    def test_disabled_memory_row_contributes_no_slots(self, fake_home, monkeypatch):
        """关掉的 memory 插件不该再往里塞 slot（启用状态是 slot 的闸）。"""
        import plobi_cli.plugins as plugin_mod

        _write_plugins_cfg(fake_home, disabled=["memory/mem0"])
        manager = plugin_mod.PluginManager()
        manager.discover_and_load()
        monkeypatch.setattr(plugin_mod, "get_plugin_manager", lambda: manager)
        slots = plugin_mod.get_plugin_slot_contributions()
        sources = {str(s.get("providedBy") or "") for s in slots}
        assert not any(src in ("memory/mem0", "mem0") for src in sources)


class TestCliResolution:
    def test_resolve_memory_key(self, fake_home):
        from plobi_cli.plugins_cmd import _resolve_plugin_key

        assert _resolve_plugin_key("memory/mem0") == "memory/mem0"
        assert _resolve_plugin_key("mem0") == "memory/mem0"
