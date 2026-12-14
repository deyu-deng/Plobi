"""`plugin.yaml` 的 `tests:` 声明字段。

插件自带测试的位置由**插件自己那张清单**说了算，宿主不再靠一张手工维护的
名单去猜「这个目录的测试属于哪个插件」。这样 `plugins.enabled/disabled` 与
测试集才能对得上：关掉一个插件，它的测试就该一起从测试集里消失。

这组测试钉住四件事：
1. 正常声明能读到（list 与单值两种写法）；
2. 路径不许跑出插件目录（绝对路径 / `..` 一律丢）；
3. 重复项去重；
4. **写坏了不影响装载**——这项只服务测试基建，测不出来不该让功能下线。
   这与 `permissions:` 的 fail-closed 刻意相反，所以必须有一条测试钉住，
   免得以后有人「顺手统一成 fail closed」把功能带崩。
"""

from pathlib import Path

import pytest
import yaml

from plobi_cli.plugins import PluginManager


def _make_plugin(base: Path, name: str, *, manifest_extra: dict | None = None) -> Path:
    """建一个最小插件目录（plugin.yaml + __init__.py），并写进 enabled。"""
    plugin_dir = base / name
    plugin_dir.mkdir(parents=True, exist_ok=True)

    manifest = {"name": name, "version": "0.1.0", "description": f"Test plugin {name}"}
    if manifest_extra:
        manifest.update(manifest_extra)
    (plugin_dir / "plugin.yaml").write_text(yaml.dump(manifest), encoding="utf-8")
    (plugin_dir / "__init__.py").write_text(
        "def register(ctx):\n    pass\n", encoding="utf-8"
    )

    plobi_home = base.parent
    plobi_home.mkdir(parents=True, exist_ok=True)
    cfg_path = plobi_home / "config.yaml"
    cfg: dict = {}
    if cfg_path.exists():
        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    cfg.setdefault("plugins", {}).setdefault("enabled", []).append(name)
    cfg_path.write_text(yaml.dump(cfg), encoding="utf-8")
    return plugin_dir


def _discover(tmp_path, monkeypatch):
    """在 tmp 的 PLOBI_HOME 下跑一次真实发现流程。"""
    plugins_dir = tmp_path / "plobi_test" / "plugins"
    monkeypatch.setenv("PLOBI_HOME", str(tmp_path / "plobi_test"))
    mgr = PluginManager()
    mgr.discover_and_load()
    return mgr, plugins_dir


class TestTestsFieldParsing:
    def test_accepts_list(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "with_tests", manifest_extra={"tests": ["tests", "test_x.py"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["with_tests"].manifest.tests == ["tests", "test_x.py"]

    def test_accepts_bare_string(self, tmp_path, monkeypatch):
        """只写一个路径时不必套列表。"""
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "single_test", manifest_extra={"tests": "tests"})

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["single_test"].manifest.tests == ["tests"]

    def test_absent_means_empty(self, tmp_path, monkeypatch):
        """没声明 ⇒ 空列表（测试留在根 tests/，与插件开关脱钩）。"""
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "no_tests")

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["no_tests"].manifest.tests == []

    def test_backslashes_normalised(self, tmp_path, monkeypatch):
        """Windows 写法也能用，落库统一成正斜杠。"""
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "win_path", manifest_extra={"tests": ["tests\\unit"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["win_path"].manifest.tests == ["tests/unit"]


class TestTestsFieldSafety:
    def test_drops_absolute_path(self, tmp_path, monkeypatch):
        """绝对路径丢弃——清单不该能指到插件目录以外的任何位置。"""
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(
            plugins_dir,
            "abs_path",
            manifest_extra={"tests": ["C:/Windows/System32", "/etc/passwd", "tests"]},
        )

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["abs_path"].manifest.tests == ["tests"]

    @pytest.mark.parametrize("escape", ["../tests", "tests/../../up", "..", "../.."])
    def test_drops_parent_traversal(self, tmp_path, monkeypatch, escape):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "escape", manifest_extra={"tests": [escape, "tests"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["escape"].manifest.tests == ["tests"]

    def test_dedupes(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(
            plugins_dir, "dupes", manifest_extra={"tests": ["tests", "tests", " tests "]}
        )

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["dupes"].manifest.tests == ["tests"]

    def test_ignores_blank_entries(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "blanks", manifest_extra={"tests": ["", "  ", None, "tests"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert mgr._plugins["blanks"].manifest.tests == ["tests"]


class TestTestsFieldIsNotFailClosed:
    def test_broken_declaration_still_loads_plugin(self, tmp_path, monkeypatch):
        """声明写坏了，插件**照样装载**。

        测试声明只服务测试基建；它错了就丢掉那一项并告警，不能因此让功能下线。
        （`permissions:` 是反过来的：那里写错必须拒绝加载。）
        """
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "broken", manifest_extra={"tests": ["../outside"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        plugin = mgr._plugins["broken"]
        assert plugin.enabled is True
        assert plugin.error is None
        assert plugin.manifest.tests == []


class TestDeclaredTestTargets:
    """`PluginManager.declared_test_targets()` —— 交给测试运行器的出口。"""

    def test_resolves_existing_targets(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        plugin_dir = _make_plugin(plugins_dir, "has_tests", manifest_extra={"tests": ["tests"]})
        (plugin_dir / "tests").mkdir()
        (plugin_dir / "tests" / "test_a.py").write_text("def test_a():\n    pass\n")

        mgr, _ = _discover(tmp_path, monkeypatch)

        entry = next(e for e in mgr.declared_test_targets() if e["key"] == "has_tests")
        assert entry["missing"] == []
        assert len(entry["targets"]) == 1
        assert Path(entry["targets"][0]).name == "tests"

    def test_reports_missing_as_missing_not_empty(self, tmp_path, monkeypatch):
        """声明了但目录不存在 ⇒ 进 `missing`，不能悄悄当空。

        当空就是「插件说测过了、实际一个都没跑」，正是要防的假绿。
        """
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "ghost_tests", manifest_extra={"tests": ["tests", "nope.py"]})

        mgr, _ = _discover(tmp_path, monkeypatch)

        entry = next(e for e in mgr.declared_test_targets() if e["key"] == "ghost_tests")
        assert entry["targets"] == []
        assert entry["missing"] == ["tests", "nope.py"]

    def test_enabled_only_filters(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "off_plugin", manifest_extra={"tests": ["tests"]})

        mgr, _ = _discover(tmp_path, monkeypatch)
        assert mgr._plugins["off_plugin"].enabled

        # 模拟被关掉：关掉的插件，测试也不该跑。
        mgr._plugins["off_plugin"].enabled = False
        assert [e["key"] for e in mgr.declared_test_targets()] == []
        assert [e["key"] for e in mgr.declared_test_targets(enabled_only=False)] == ["off_plugin"]

    def test_plugins_without_declaration_are_absent(self, tmp_path, monkeypatch):
        plugins_dir = tmp_path / "plobi_test" / "plugins"
        _make_plugin(plugins_dir, "silent")

        mgr, _ = _discover(tmp_path, monkeypatch)

        assert [e for e in mgr.declared_test_targets() if e["key"] == "silent"] == []
