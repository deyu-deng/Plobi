"""End-to-end tests for the Plobi <-> Biweft decoupled co-editing architecture."""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
import zipfile
from pathlib import Path
from typing import List
from unittest import mock

from plobi.files.coedit import (
    CoEditError,
    compile_coedit,
    extract_coedit,
    get_coedit_registry,
    get_coedit_status,
    init_coedit,
    rollback_coedit,
)


def _load_biweft_plugin_module():
    plugin_init = (
        Path(__file__).resolve().parents[2]
        / "plugins"
        / "biweft"
        / "__init__.py"
    )
    spec = importlib.util.spec_from_file_location("biweft_plugin_test", plugin_init)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write_minimal_docx(path: Path, paragraphs: List[str]) -> None:
    """Create a minimal valid Office Open XML .docx file using stdlib zipfile."""
    body_xml = "".join(
        f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in paragraphs
    )
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body_xml}</w:body>"
        "</w:document>"
    )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        "</Types>"
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>"
    )
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", rels_xml)
        zf.writestr("word/document.xml", document_xml)


def _read_docx_xml(path: Path) -> str:
    with zipfile.ZipFile(path, "r") as zf:
        return zf.read("word/document.xml").decode("utf-8")


class PlobiBiweftCoEditTests(unittest.TestCase):
    def setUp(self) -> None:
        self.plugin_mod = _load_biweft_plugin_module()
        if not self.plugin_mod._ensure_biweft_importable():
            # Biweft 是仓外的私有检出（旁边那份 sibling checkout 或 BIWEFT_REPO_PATH），
            # CI runner 上不存在，也没法在测试里造一个 —— 那不是"我们少跑了一条"，
            # 是"这台机器上没有那个软件"。所以跳过并说清原因；本机有检出时照旧跑。
            self.skipTest("这台机器上没有可导入的 Biweft 检出（缺 sibling checkout / BIWEFT_REPO_PATH）")
        self.registry = get_coedit_registry()
        self.registry.clear()

    def tearDown(self) -> None:
        self.registry.clear()

    def test_docx_coedit_lifecycle_and_context_injection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            docx_path = tmp_path / "proposal.docx"
            _write_minimal_docx(
                docx_path, ["Project Overview", "Initial draft budget: $10,000"]
            )

            with (
                mock.patch("plobi.files.coedit._ensure_plugins_loaded", lambda: None),
                mock.patch("plobi.files.coedit._is_plugin_active", lambda _key: True),
            ):
                self.registry.register(self.plugin_mod.BiweftCoEditProvider())

                # 1. Status before init
                status = get_coedit_status(docx_path)
                self.assertTrue(status["available"])
                self.assertTrue(status["supported"])
                self.assertFalse(status["initialized"])
                self.assertEqual(status["provider"]["name"], "biweft")

                # Unsupported extension stays hidden
                txt_path = tmp_path / "notes.unknownext"
                txt_path.write_text("hello", encoding="utf-8")
                self.assertFalse(get_coedit_status(txt_path)["available"])

                # 2. Init co-edit tracking
                init_res = init_coedit(docx_path)
                self.assertTrue(init_res["initialized"])
                self.assertIsNotNone(init_res["spec_path"])
                self.assertTrue(Path(init_res["spec_path"]).is_file())
                self.assertGreaterEqual(len(init_res["history"]), 1)

                # 3. Simulate human editing the .docx in an external Office app
                _write_minimal_docx(
                    docx_path,
                    ["Project Overview", "Approved final budget: $12,500"],
                )
                extract_res = extract_coedit(docx_path)
                self.assertGreaterEqual(len(extract_res["changes"]), 1)
                self.assertIn("12,500", extract_res["last_diff"])

                # Context injector picks up `.biweft/last_diff.txt`
                injected = self.plugin_mod._build_coedit_diff_context(
                    {"workspace": str(tmp_path)}
                )
                self.assertIsNotNone(injected)
                assert injected is not None
                self.assertIn("<coedit_human_diffs>", injected)
                self.assertIn("12,500", injected)

                # 4. Compile back preserves human override
                compile_res = compile_coedit(docx_path)
                self.assertTrue(compile_res["initialized"])
                self.assertIn("12,500", _read_docx_xml(docx_path))

                # 5. Rollback restores initial draft text
                init_event_id = init_res["event"]["id"]
                rollback_res = rollback_coedit(docx_path, snapshot_id=init_event_id)
                self.assertEqual(rollback_res["restored"]["id"], init_event_id)
                restored_xml = _read_docx_xml(docx_path)
                self.assertIn("$10,000", restored_xml)
                self.assertNotIn("$12,500", restored_xml)

    def test_disabled_plugin_hides_coedit_slot(self) -> None:
        import sys
        import types

        fake_plugins = types.ModuleType("plobi_cli.plugins")
        fake_plugins._get_disabled_plugins = lambda: ["biweft"]
        fake_plugins._get_uninstalled_plugins = lambda: []
        fake_plugins._normalize_plugin_keys = lambda items: set(items or [])
        fake_plugins.get_plugin_manager = lambda: types.SimpleNamespace(_plugins={})

        with tempfile.TemporaryDirectory() as tmp_dir:
            docx_path = Path(tmp_dir) / "deck.docx"
            _write_minimal_docx(docx_path, ["Slide 1"])

            with (
                mock.patch("plobi.files.coedit._ensure_plugins_loaded", lambda: None),
                mock.patch.dict(sys.modules, {"plobi_cli.plugins": fake_plugins}),
            ):
                self.registry.register(self.plugin_mod.BiweftCoEditProvider())

                status = get_coedit_status(docx_path)
                self.assertFalse(status["available"])
                self.assertIsNone(status["provider"])

                with self.assertRaises(CoEditError):
                    init_coedit(docx_path)


if __name__ == "__main__":
    unittest.main()
