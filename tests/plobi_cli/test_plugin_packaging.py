"""**打包与版本钉**（深档机制第五刀 · 规格 ``Docs/specs/plugin-sandbox.md`` §2.5）。

判据是**关系式**的：

- **版本钉**：manifest 里的 ``engines.plobi`` 说了算 ⇒ 宿主版本不满足 ⇒ **那个插件
  装不上**并说清（不自动降级）；写法坏 ⇒ 同样装不上（fail closed）。
- **内容钉**：按**内容**算 sha256 ⇒ **改一个字节 ⇒ 哈希变**（mtime/size 认不出的
  那件事，这里认得出）。
- **钉住与认得出**：用户点头时宿主把当时那份哈希钉住 ⇒ 后来字节变了 ⇒
  **那份同意不再算数**（能力一律不放行）⇒ 重新点一次头才回来。
- **打包工具**：形态由工具定死（``plobi.lock.json``），且**只发不编**。
"""

from __future__ import annotations

import json
import types

import pytest

from plobi_cli.plugin_packaging import (
    PACKAGE_LOCK_NAME,
    PluginPackagingError,
    content_hash,
    engine_requirement_met,
    host_version,
    normalize_engine_requirement,
    verify_package_lock,
    write_package_lock,
)


def _package(tmp_path, *, name="my-thing", engines=">=0.3.0", extra=None):
    """造一个插件包目录（manifest ＋ 一点内容）。"""
    package = tmp_path / name
    package.mkdir()
    manifest = ["name: " + name, "version: 1.0.0"]
    if engines is not None:
        # 引号是必须的：``>=0.3.0`` 以 ``>`` 开头，YAML 当成块标量指标会报错。
        manifest.append("engines:")
        manifest.append('  plobi: "' + str(engines) + '"')
    (package / "plugin.yaml").write_text("\n".join(manifest) + "\n", encoding="utf-8")
    (package / "__init__.py").write_text("def register(ctx):\n    pass\n", encoding="utf-8")
    for relative, body in (extra or {}).items():
        target = package / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
    return package


# ── 版本钉：写法 ─────────────────────────────────────────────────────────────


def test_the_host_version_is_readable():
    """宿主自己的版本号有一处真源（插件声明对的就是它）。"""
    assert host_version()


def test_a_requirement_can_be_written_several_ways():
    """两族写法都收：PEP 440 的区间 ＋ npm 的 ``^``／``~``。"""
    assert normalize_engine_requirement(">=0.3.0") == ">=0.3.0"
    assert normalize_engine_requirement("^0.3.0") == ">=0.3.0,<0.4.0"
    assert normalize_engine_requirement("~0.3.0") == ">=0.3.0,<0.4.0"
    assert normalize_engine_requirement("0.3.4") == "==0.3.4"
    assert normalize_engine_requirement(">=0.3.0,<0.4.0") == ">=0.3.0,<0.4.0"


def test_a_broken_requirement_is_refused():
    """看不懂 ⇒ **拒绝**（fail closed），不是「当作没写」。"""
    with pytest.raises(PluginPackagingError):
        normalize_engine_requirement("not-a-version")
    with pytest.raises(PluginPackagingError):
        normalize_engine_requirement("")


def test_a_met_requirement_passes():
    met, reason = engine_requirement_met(">=0.1.0", version="0.3.4")

    assert met is True
    assert reason == ""


def test_an_unmet_requirement_says_which_version_it_wants():
    """不满足 ⇒ **说清**（要哪个版本、这台是哪个），不自动降级。"""
    met, reason = engine_requirement_met(">=0.4.0", version="0.3.4")

    assert met is False
    assert "0.4.0" in reason
    assert "0.3.4" in reason


def test_a_broken_requirement_is_never_met():
    """写法坏 ⇒ **一律不满足**（fail closed）。"""
    met, reason = engine_requirement_met("gibberish", version="0.3.4")

    assert met is False
    assert reason


# ── 内容钉：按内容算 ─────────────────────────────────────────────────────────


def test_the_content_hash_changes_when_one_byte_changes(tmp_path):
    """**改一个字节 ⇒ 哈希变**（mtime/size 认不出的那件事，这里认得出）。"""
    package = _package(tmp_path, extra={"data.txt": "hello"})

    before = content_hash(package)
    (package / "data.txt").write_text("hellp", encoding="utf-8")
    after = content_hash(package)

    assert before != after


def test_the_content_hash_ignores_mtime_only_changes(tmp_path):
    """只动 mtime（内容没动）⇒ **哈希不变**（这正是 mtime/size 那套的老毛病）。"""
    package = _package(tmp_path, extra={"data.txt": "hello"})

    before = content_hash(package)
    target = package / "data.txt"
    target.write_text("hello", encoding="utf-8")
    after = content_hash(package)

    assert before == after


def test_the_content_hash_covers_the_file_name(tmp_path):
    """换个文件名 ⇒ 哈希变（**相对路径**也进哈希）。"""
    package = _package(tmp_path, extra={"data.txt": "hello"})

    before = content_hash(package)
    (package / "data.txt").rename(package / "other.txt")
    after = content_hash(package)

    assert before != after


def test_the_content_hash_ignores_compiled_noise(tmp_path):
    """编译噪声与版本库**不进哈希**（它们不是产物）。"""
    package = _package(tmp_path)
    before = content_hash(package)

    cache = package / "__pycache__"
    cache.mkdir()
    (cache / "x.pyc").write_bytes(b"\x00noise")
    (package / "x.pyc").write_bytes(b"\x00noise")

    assert content_hash(package) == before


def test_a_symlink_is_pinned_by_its_target(tmp_path):
    """软链**按链目标**算（换成软链也认得出）。"""
    package = _package(tmp_path, extra={"real.txt": "hello"})
    plain = content_hash(package)

    (package / "real.txt").unlink()
    try:
        (package / "real.txt").symlink_to("elsewhere.txt")
    except (OSError, NotImplementedError):
        pytest.skip("这台机器不许建软链")

    assert content_hash(package) != plain


# ── 包锁：工具定死的形态 ─────────────────────────────────────────────────────


def test_packing_writes_the_lock(tmp_path):
    """打包 ⇒ 落一份包锁（版本钉 ＋ 内容钉）。"""
    package = _package(tmp_path)

    lock = write_package_lock(package)

    assert lock["name"] == "my-thing"
    assert lock["version"] == "1.0.0"
    assert lock["engines"]["plobi"] == ">=0.3.0"
    assert lock["content_hash"].startswith("sha256:")
    assert (package / PACKAGE_LOCK_NAME).is_file()


def test_packing_refuses_a_package_without_a_version_pin(tmp_path):
    """没有 ``engines.plobi`` ⇒ **钉不住版本** ⇒ 工具当场拒。"""
    package = _package(tmp_path, engines=None)

    with pytest.raises(PluginPackagingError):
        write_package_lock(package)


def test_packing_refuses_a_package_the_host_cannot_run(tmp_path):
    """宿主版本不够 ⇒ 钉不住（**挡住并说清**）。"""
    package = _package(tmp_path, engines=">=99.0.0")

    with pytest.raises(PluginPackagingError):
        write_package_lock(package)


def test_the_lock_does_not_cover_itself(tmp_path):
    """锁自己**不进自己的哈希**（否则写一次变一次，永远对不上）。"""
    package = _package(tmp_path)

    write_package_lock(package)
    first = content_hash(package)
    write_package_lock(package)

    assert content_hash(package) == first


def test_verifying_a_whole_package_passes(tmp_path):
    """没动过的包 ⇒ 核得过。"""
    package = _package(tmp_path)
    write_package_lock(package)

    consistent, reason, changed = verify_package_lock(package)

    assert consistent is True
    assert reason == ""
    assert changed == []


def test_verifying_a_changed_package_says_what_changed(tmp_path):
    """改了一个字节 ⇒ **认得出是哪个文件**。"""
    package = _package(tmp_path, extra={"data.txt": "hello"})
    write_package_lock(package)
    (package / "data.txt").write_text("hellp", encoding="utf-8")

    consistent, reason, changed = verify_package_lock(package)

    assert consistent is False
    assert reason
    assert any("data.txt" in item for item in changed)


def test_a_package_without_a_lock_is_not_blocked(tmp_path):
    """没钉过的包（浅档插件）⇒ **不拦**。"""
    package = _package(tmp_path)

    consistent, reason, changed = verify_package_lock(package)

    assert consistent is True
    assert changed == []


def test_a_broken_lock_is_reported_not_ignored(tmp_path):
    """锁坏了 ⇒ **说出来**（不是当成没钉过）。"""
    package = _package(tmp_path)
    (package / PACKAGE_LOCK_NAME).write_text("{not json", encoding="utf-8")

    with pytest.raises(PluginPackagingError):
        verify_package_lock(package)


# ── 宿主那一侧：版本不过 ⇒ 那个插件装不上 ────────────────────────────────────


def test_a_plugin_whose_engine_does_not_match_is_not_loaded(tmp_path, caplog):
    """宿主版本不够 ⇒ **那个插件装不上**并说清（不自动降级）。"""
    from plobi_cli.plugins import get_plugin_manager

    package = _package(tmp_path, engines=">=99.0.0")

    with caplog.at_level("WARNING"):
        manifest = get_plugin_manager()._parse_manifest(
            package / "plugin.yaml", package, "user", ""
        )

    assert manifest is None, "版本对不上的插件不该加载"
    assert "99.0.0" in caplog.text


def test_a_plugin_with_a_matching_engine_loads(tmp_path):
    from plobi_cli.plugins import get_plugin_manager

    package = _package(tmp_path, engines=">=0.1.0")

    manifest = get_plugin_manager()._parse_manifest(
        package / "plugin.yaml", package, "user", ""
    )

    assert manifest is not None
    assert manifest.engines == {"plobi": ">=0.1.0"}


def test_a_broken_engine_requirement_is_not_loaded(tmp_path, caplog):
    """版本要求写坏 ⇒ **装不上**（fail closed）。"""
    from plobi_cli.plugins import get_plugin_manager

    package = _package(tmp_path, engines="totally-not-a-version")

    with caplog.at_level("WARNING"):
        manifest = get_plugin_manager()._parse_manifest(
            package / "plugin.yaml", package, "user", ""
        )

    assert manifest is None
    assert "totally-not-a-version" in caplog.text


# ── 宿主那一侧：字节变了 ⇒ 那份同意不再算数 ──────────────────────────────────


def _fake_manager(monkeypatch, manifest):
    from plobi_cli import plugins

    fake = types.SimpleNamespace(
        _plugins={"my-thing": types.SimpleNamespace(manifest=manifest)},
        _plugin_tool_names=set(),
    )
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: fake)
    return fake


def _manifest(path=None, **kwargs):
    from plobi_cli.plugins import PluginManifest

    return PluginManifest(name="my-thing", key="my-thing", path=str(path or ""), **kwargs)


def test_changed_bytes_invalidate_the_consent(tmp_path, monkeypatch):
    """**字节变了 ⇒ 那份同意不再算数**（能力一律不放行）。"""
    from plobi_cli.plugins import plugin_capability_grants

    package = _package(tmp_path, extra={"data.txt": "hello"})
    manifest = _manifest(
        package, permissions=["fs.read"], limits={"fs": {"paths": ["/tmp/**"]}}
    )
    _fake_manager(monkeypatch, manifest)
    # 钉住的是**当时**那份哈希（这里先取一次，别让它跟着文件变）。
    pinned = content_hash(package)
    monkeypatch.setattr(
        "plobi_cli.plugins._plugin_entry_config",
        lambda key: {
            "granted_capabilities": ["fs.read"],
            "content_hash": pinned,
        },
    )

    # 还没改 ⇒ 那份同意算数。
    assert plugin_capability_grants(
        "my-thing", ["fs.read"], [], {"fs": {"paths": ["/tmp/**"]}}
    ) == {"fs.read": True}

    # 改了一个字节 ⇒ 对不上 ⇒ **一律不放行**。
    (package / "data.txt").write_text("hellp", encoding="utf-8")

    assert plugin_capability_grants(
        "my-thing", ["fs.read"], [], {"fs": {"paths": ["/tmp/**"]}}
    ) == {"fs.read": False}


def test_approving_pins_the_current_bytes(tmp_path, monkeypatch):
    """点一下头 ⇒ **把此刻的字节钉住**（这一票是给这些字节投的）。"""
    from plobi_cli import plugins

    package = _package(tmp_path)
    manifest = _manifest(package, permissions=["fs.read"])
    _fake_manager(monkeypatch, manifest)

    written = {}
    from plobi_cli import config as config_module

    monkeypatch.setattr(config_module, "read_raw_config", lambda: {})
    monkeypatch.setattr(config_module, "save_config", lambda raw: written.update(raw))

    plugins.set_plugin_capability_grant("my-thing", "fs.read", True)

    entry = written["plugins"]["entries"]["my-thing"]
    assert entry["content_hash"] == content_hash(package)
    assert entry["granted_capabilities"] == ["fs.read"]


def test_the_screen_read_out_carries_the_pin_state(tmp_path, monkeypatch):
    """宿主读得出的那一份**带着内容钉与包锁的状态**。"""
    from plobi_cli.plugins import get_plugin_capabilities

    package = _package(tmp_path, extra={"data.txt": "hello"})
    manifest = _manifest(
        package,
        permissions=["fs.read"],
        engines={"plobi": ">=0.3.0"},
    )
    _fake_manager(monkeypatch, manifest)

    row = get_plugin_capabilities()[0]

    assert row["content"]["hash"] == content_hash(package)
    assert row["content"]["changed"] is False
    assert row["package"]["locked"] is False
    assert row["engine_requirement"] == ">=0.3.0"
