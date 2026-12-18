from pathlib import Path

import pytest

from plobi_cli.plugin_authoring import PluginAuthoringError, scaffold_plugin, validate_plugin


def test_scaffold_produces_valid_csp_compliant_plugin(tmp_path: Path) -> None:
    plugin_dir = scaffold_plugin(
        tmp_path,
        name="quick-notes",
        display_name="Quick Notes",
        description="Lightweight sandboxed note pad.",
        developer="Plobi",
    )
    assert (plugin_dir / "plugin.yaml").is_file()
    assert (plugin_dir / "ui" / "index.html").is_file()
    assert (plugin_dir / "ui" / "app.js").is_file()
    assert (plugin_dir / "__init__.py").is_file()
    assert (plugin_dir / "tests" / "test_plugin.py").is_file()

    report = validate_plugin(plugin_dir)
    assert report.ok, report.errors
    assert report.name == "quick-notes"


def test_scaffold_rejects_bad_name_or_existing_dir(tmp_path: Path) -> None:
    with pytest.raises(PluginAuthoringError):
        scaffold_plugin(tmp_path, name="../escape")

    scaffold_plugin(tmp_path, name="demo-card")
    with pytest.raises(PluginAuthoringError):
        scaffold_plugin(tmp_path, name="demo-card")


def test_validate_rejects_inline_script_and_bad_permissions(tmp_path: Path) -> None:
    plugin_dir = scaffold_plugin(tmp_path, name="unsafe-demo")
    (plugin_dir / "ui" / "index.html").write_text(
        "<!doctype html><html><body><script>alert(1)</script></body></html>",
        encoding="utf-8",
    )
    yaml_path = plugin_dir / "plugin.yaml"
    yaml_path.write_text(
        yaml_path.read_text(encoding="utf-8")
        + "permissions:\n  - net.fetch\n  - magic.root\n",
        encoding="utf-8",
    )

    report = validate_plugin(plugin_dir)
    assert not report.ok
    joined = "\n".join(report.errors)
    assert "inline <script>" in joined
    assert "magic.root" in joined
    assert "net.fetch" in joined


def test_validate_rejects_escaping_tests_and_unsafe_tab_view(tmp_path: Path) -> None:
    plugin_dir = tmp_path / "bad-paths"
    plugin_dir.mkdir()
    (plugin_dir / "plugin.yaml").write_text(
        'name: bad-paths\nversion: "0.1.0"\ndescription: test\n'
        'engines:\n  plobi: ">=0.4.0"\n'
        "slots:\n"
        "  - slot: workspace/tabs/bad\n"
        "    view: plugin:../outside\n"
        "tests:\n"
        "  - ../outside_test.py\n",
        encoding="utf-8",
    )

    report = validate_plugin(plugin_dir)
    assert not report.ok
    joined = "\n".join(report.errors)
    assert "unsafe view path" in joined
    assert "escapes plugin directory" in joined
