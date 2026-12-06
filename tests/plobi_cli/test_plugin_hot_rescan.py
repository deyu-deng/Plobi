"""插件磁盘变更热重扫：改了 ``plugin.yaml`` 不重启，下次取数就看见。

三条要求各对应一组用例：

* 指纹变化 ⇒ 触发一次重扫（新增插件目录、改 slots/toolsets 都算）；
* 指纹不变 ⇒ 不重扫（这条是"零额外开销"的底线，退化成"每次取数都重扫"就白干）；
* 重扫失败 ⇒ 不跪（不许把取数路径带崩，且失败后不要每个请求都再撞一次）。
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Dict, List

import pytest

from plobi_cli import plugins as plugins_mod


class _FakeManager:
    """只记"被叫了几次、是不是 force"的假管理器。"""

    def __init__(self) -> None:
        self._plugins: Dict[str, Any] = {}
        self.calls: List[bool] = []
        self.fail = False

    def discover_and_load(self, force: bool = False) -> None:
        self.calls.append(force)
        if self.fail:
            raise RuntimeError("plugin loader exploded")

    @property
    def force_calls(self) -> List[bool]:
        return [called_force for called_force in self.calls if called_force]


@pytest.fixture()
def plugin_roots(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """把两个插件根指到临时目录，并把指纹基线清空。"""
    bundled = tmp_path / "plugins"
    home = tmp_path / "home"
    (bundled / "alpha").mkdir(parents=True)
    (bundled / "alpha" / "plugin.yaml").write_text(
        "name: alpha\nslots:\n  - id: alpha-main\n    position: workspace\n",
        encoding="utf-8",
    )
    (home / "plugins").mkdir(parents=True)

    monkeypatch.setattr(plugins_mod, "get_bundled_plugins_dir", lambda: bundled)
    monkeypatch.setattr(plugins_mod, "get_plobi_home", lambda: home)
    monkeypatch.delenv("PLOBI_ENABLE_PROJECT_PLUGINS", raising=False)

    manager = _FakeManager()
    monkeypatch.setattr(plugins_mod, "get_plugin_manager", lambda: manager)
    monkeypatch.setattr(plugins_mod, "_PLUGIN_DISK_FINGERPRINT", None)
    return bundled, home, manager


def _add_plugin(root: Path, name: str) -> Path:
    directory = root / name
    directory.mkdir(parents=True)
    manifest = directory / "plugin.yaml"
    manifest.write_text(f"name: {name}\nslots:\n  - id: {name}-main\n", encoding="utf-8")
    return manifest


def test_fingerprint_sees_every_manifest_under_both_roots(plugin_roots) -> None:
    bundled, home, _manager = plugin_roots
    _add_plugin(home / "plugins", "beta")

    fingerprint = plugins_mod.plugin_disk_fingerprint()

    assert [Path(entry[0]).name for entry in fingerprint] == ["plugin.yaml", "plugin.yaml"]
    assert {Path(entry[0]).parent.name for entry in fingerprint} == {"alpha", "beta"}
    # 每格都是 (路径, mtime_ns, 大小)。
    assert all(len(entry) == 3 and isinstance(entry[1], int) and isinstance(entry[2], int) for entry in fingerprint)


def test_the_first_look_only_records_the_baseline(plugin_roots) -> None:
    """进程起来后的第一次取数：补上惰性装载，但**不**当成"磁盘变了"去清表重扫。"""
    _bundled, _home, manager = plugin_roots

    assert plugins_mod.refresh_plugins_if_disk_changed() is False

    assert manager.calls == [False]
    assert manager.force_calls == []


def test_an_untouched_disk_does_not_rescan(plugin_roots) -> None:
    """指纹不变 ⇒ 一次都不重扫（"零额外开销"的底线）。"""
    _bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()
    calls_after_baseline = len(manager.calls)

    for _ in range(5):
        assert plugins_mod.refresh_plugins_if_disk_changed() is False

    assert len(manager.calls) == calls_after_baseline
    assert manager.force_calls == []


def test_a_new_plugin_directory_triggers_one_rescan(plugin_roots) -> None:
    """新增插件目录 ⇒ 下一次取数就地重扫，之后回到"不重扫"。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    _add_plugin(bundled, "gamma")

    assert plugins_mod.refresh_plugins_if_disk_changed() is True
    assert manager.force_calls == [True]
    # 扫完把基线对上 ⇒ 紧接着的取数不再重扫。
    assert plugins_mod.refresh_plugins_if_disk_changed() is False
    assert manager.force_calls == [True]


def test_editing_the_slots_declaration_triggers_a_rescan(plugin_roots) -> None:
    """改 ``slots:``/``toolsets:``（大小与 mtime 都变）⇒ 重扫。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    manifest = bundled / "alpha" / "plugin.yaml"
    manifest.write_text(
        "name: alpha\nslots:\n  - id: alpha-main\n    position: workspace\n"
        "  - id: alpha-side\n    position: settings\n",
        encoding="utf-8",
    )

    assert plugins_mod.refresh_plugins_if_disk_changed() is True
    assert manager.force_calls == [True]


def test_a_deleted_plugin_directory_triggers_a_rescan(plugin_roots) -> None:
    """插件目录被删了也算磁盘变了（否则页签会一直挂着一个不存在的插件）。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    manifest = bundled / "alpha" / "plugin.yaml"
    manifest.unlink()
    manifest.parent.rmdir()

    assert plugins_mod.refresh_plugins_if_disk_changed() is True
    assert manager.force_calls == [True]


def test_a_failed_rescan_does_not_take_the_read_path_down(plugin_roots, caplog) -> None:
    """重扫炸了：不往外抛、日志出声、取数照旧拿到空清单。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    _add_plugin(bundled, "delta")
    manager.fail = True

    with caplog.at_level("WARNING"):
        assert plugins_mod.refresh_plugins_if_disk_changed() is False
    assert "plugin rescan after disk change failed" in caplog.text

    # 取数路径本身不炸：管理器里没装载东西，就返回空清单。
    assert plugins_mod.get_plugin_slot_contributions() == []


def test_a_failed_rescan_does_not_retry_on_every_request(plugin_roots) -> None:
    """失败也记指纹 ⇒ 后面的请求不再撞同一堵墙（否则日志与延迟一起垮）。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    _add_plugin(bundled, "epsilon")
    manager.fail = True
    plugins_mod.refresh_plugins_if_disk_changed()
    calls_after_failure = len(manager.calls)

    for _ in range(3):
        assert plugins_mod.refresh_plugins_if_disk_changed() is False

    assert len(manager.calls) == calls_after_failure


def test_concurrent_readers_rescan_only_once(plugin_roots) -> None:
    """两个请求同时发现磁盘变了：只让一个真去扫，其余拿现成结果。"""
    bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    _add_plugin(bundled, "zeta")

    results: List[bool] = []
    lock = threading.Lock()
    barrier = threading.Barrier(4)

    def _reader() -> None:
        barrier.wait()
        outcome = plugins_mod.refresh_plugins_if_disk_changed()
        with lock:
            results.append(outcome)

    threads = [threading.Thread(target=_reader) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert manager.force_calls == [True]
    assert results.count(True) == 1


def test_an_explicit_reload_also_resets_the_baseline(plugin_roots) -> None:
    """设置页那颗"重载插件"开关已经扫过了 ⇒ 紧接着的取数不该再白扫一次。"""
    _bundled, _home, manager = plugin_roots
    plugins_mod.refresh_plugins_if_disk_changed()

    result = plugins_mod.reload_plugins()

    assert result["ok"] is True
    force_calls_after_reload = len(manager.force_calls)
    assert force_calls_after_reload == 1
    assert plugins_mod.refresh_plugins_if_disk_changed() is False
    assert len(manager.force_calls) == force_calls_after_reload
