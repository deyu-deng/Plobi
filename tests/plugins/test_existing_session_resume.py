"""Unit tests for existing-session discovery, inspection, unified multi-leg plugins, and auto-fallback."""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


class TestExistingSessionResume(unittest.TestCase):
    def test_cwd_is_allowed_treats_plobi_dirs_equally_and_honors_env_override(self) -> None:
        from agent import external_offload as channel

        with tempfile.TemporaryDirectory() as tmp:
            plobi_dir = Path(tmp) / "Plobi-Desktop"
            code_dir = Path(tmp) / "Code"
            plobi_dir.mkdir()
            code_dir.mkdir()

            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop(channel.FORBIDDEN_CWDS_ENV, None)
                ok1, why1 = channel.cwd_is_allowed(plobi_dir)
                ok2, why2 = channel.cwd_is_allowed(code_dir)
                self.assertTrue(ok1, why1)
                self.assertTrue(ok2, why2)

            with mock.patch.dict(os.environ, {channel.FORBIDDEN_CWDS_ENV: "Plobi-Desktop"}, clear=False):
                ok_blocked, why_blocked = channel.cwd_is_allowed(plobi_dir)
                ok_other, _ = channel.cwd_is_allowed(code_dir)
                self.assertFalse(ok_blocked)
                self.assertIn("blocked", why_blocked)
                self.assertTrue(ok_other)

    def test_unified_gemini_plugin_merges_acp_cli_gui_and_discovers_gui_sidebar_sessions(self) -> None:
        from agent import external_offload as channel
        from plobi.delegation import external_sessions as ext_sessions

        self.assertIn("gemini", channel.OFFLOAD_CONTRACT)
        self.assertNotIn("gemini-web", channel.OFFLOAD_CONTRACT)
        self.assertNotIn("gemini-web", ext_sessions.SESSION_SPECS)

        contract = channel.OFFLOAD_CONTRACT["gemini"]
        self.assertEqual(contract.legs, ("acp", "cli", "gui"))
        self.assertEqual(contract.gui_app, "Gemini")
        self.assertTrue(contract.gui_web_fallback)
        self.assertIn("gemini", ext_sessions.SENDABLE)

        sidebar_elements = [
            SimpleNamespace(index=1, role="button", label="New Chat", bounds=(20, 40, 120, 30)),
            SimpleNamespace(index=2, role="listitem", label="Plobi 客席续接开发", bounds=(20, 120, 220, 34)),
            SimpleNamespace(index=3, role="listitem", label="周末旅行规划", bounds=(20, 160, 220, 34)),
            SimpleNamespace(index=4, role="textarea", label="", bounds=(320, 720, 600, 80)),
        ]
        after_send_elements = [
            *sidebar_elements,
            SimpleNamespace(index=5, role="statictext", label="已经帮你检查完 offload_tools.py 了", bounds=(340, 400, 500, 40)),
        ]

        class FakeBackend:
            def __init__(self) -> None:
                self.clicked: list[int] = []
                self.typed: list[str] = []

            def focus_app(self, name: str, raise_window: bool = False):
                return SimpleNamespace(success=(name == "Google Chrome"), error="")

            def launch_app(self, name: str = ""):
                return SimpleNamespace(success=False, error="")

            def capture(self, mode: str = "som", app: str = ""):
                if self.typed:
                    return SimpleNamespace(elements=after_send_elements)
                return SimpleNamespace(elements=sidebar_elements)

            def click(self, element: int):
                self.clicked.append(element)
                return SimpleNamespace(success=True, error="")

            def type_text(self, text: str):
                self.typed.append(text)
                return SimpleNamespace(success=True, error="")

            def key(self, key_name: str):
                return SimpleNamespace(success=True, error="")

        fake = FakeBackend()
        spec = ext_sessions.SESSION_SPECS["gemini"]
        with (
            tempfile.TemporaryDirectory() as empty_root,
            mock.patch.object(ext_sessions, "gemini_root", return_value=Path(empty_root)),
            mock.patch.object(channel, "gui_driver_ready", return_value=True),
            mock.patch.object(channel, "_get_gui_backend", return_value=fake),
            mock.patch("tools.computer_use.tool.check_computer_use_requirements", return_value=True),
            mock.patch.object(channel, "_GUI_POLL_INTERVAL_S", 0.01),
            mock.patch.object(channel, "_GUI_SWITCH_SETTLE_S", 0.0),
        ):
            rows = ext_sessions.read_sessions(spec)
            self.assertEqual(len(rows), 2)
            target = next(r for r in rows if r["title"] == "Plobi 客席续接开发")
            self.assertTrue(target["sendable"])
            self.assertTrue(target["id"].startswith("gui-"))
            self.assertEqual(target["vendor"], "gemini")

            send_res = ext_sessions.send_message("gemini", target, "继续把测试补齐", timeout=2.0)
            self.assertTrue(send_res["ok"], send_res)
            self.assertTrue(send_res["data"]["resumed"])
            self.assertEqual(send_res["data"]["via"], "gui")
            self.assertIn("已经帮你检查完 offload_tools.py 了", send_res["data"]["reply"])
            self.assertEqual(fake.clicked[:2], [2, 4])

    def test_marvis_sqlite_existing_session_switch_and_scoped_polling(self) -> None:
        from agent import external_offload as channel
        from plobi.delegation import external_sessions as ext_sessions

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "data.db"
            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, updated_at TEXT)")
            conn.execute("CREATE TABLE messages (conversation_id TEXT, role TEXT, content TEXT, created_at TEXT)")
            conn.execute("INSERT INTO conversations VALUES ('conv_plobi', 'Plobi 架构讨论', '2026-12-15T10:00:00')")
            conn.execute("INSERT INTO messages VALUES ('conv_plobi', 'user', '先看下插件架构', '2026-12-15T10:00:00')")
            conn.execute("INSERT INTO messages VALUES ('conv_plobi', 'assistant', '旧回复内容', '2026-12-15T10:00:05')")
            conn.commit()
            conn.close()

            elements = [
                SimpleNamespace(index=10, role="listitem", label="Plobi 架构讨论", bounds=(16, 100, 200, 32)),
                SimpleNamespace(index=20, role="textarea", label="", bounds=(300, 700, 500, 80)),
            ]

            class FakeMarvisBackend:
                def __init__(self) -> None:
                    self.clicked: list[int] = []

                def focus_app(self, name: str, raise_window: bool = False):
                    return SimpleNamespace(success=True, error="")

                def capture(self, mode: str = "som", app: str = ""):
                    return SimpleNamespace(elements=elements)

                def click(self, element: int):
                    self.clicked.append(element)
                    return SimpleNamespace(success=True, error="")

                def type_text(self, text: str):
                    c = sqlite3.connect(db_path)
                    c.execute("INSERT INTO messages VALUES ('conv_other', 'assistant', '串台回复', '2026-12-15T10:01:00')")
                    c.execute("INSERT INTO messages VALUES ('conv_plobi', 'assistant', 'Marvis 定向新回复', '2026-12-15T10:01:01')")
                    c.commit()
                    c.close()
                    return SimpleNamespace(success=True, error="")

                def key(self, key_name: str):
                    return SimpleNamespace(success=True, error="")

            fake = FakeMarvisBackend()
            with (
                mock.patch.object(channel, "_gui_sqlite_db_path", return_value=db_path),
                mock.patch.object(channel, "_get_gui_backend", return_value=fake),
                mock.patch("tools.computer_use.tool.check_computer_use_requirements", return_value=True),
                mock.patch.object(channel, "_GUI_POLL_INTERVAL_S", 0.01),
                mock.patch.object(channel, "_GUI_SWITCH_SETTLE_S", 0.0),
            ):
                res = ext_sessions.send_message(
                    "marvis",
                    {"id": "conv_plobi", "title": "Plobi 架构讨论", "project": ""},
                    "继续分析",
                    timeout=2.0,
                )
                self.assertTrue(res["ok"], res)
                self.assertTrue(res["data"]["resumed"])
                self.assertEqual(res["data"]["via"], "gui")
                self.assertEqual(res["data"]["reply"], "Marvis 定向新回复")
                self.assertEqual(fake.clicked[:2], [10, 20])

    def test_multi_leg_auto_fallback_and_explicit_leg_selection(self) -> None:
        from agent import external_offload as channel

        with tempfile.TemporaryDirectory() as tmp:
            fake_acp_fail = channel.OffloadResult(
                agent="gemini", cwd=tmp, permission_flags=(), sandboxed=False,
                exit_code=None, duration_s=0.1, argv=("gemini", "--acp"),
                usage={}, cost=None, cost_status="not_started", artifacts=(),
                text="", ok=False,
                error="这一家不能续接那条会话：它的 ACP server 没宣告 session/load。",
                leg="acp", resumed=False,
            )
            captured_argv: list[list[str]] = []

            def fake_run_child(argv, **kwargs):
                captured_argv.append(list(argv))
                return SimpleNamespace(
                    returncode=0,
                    stdout=json.dumps({"response": "Gemini CLI resumed ok"}),
                    stderr="",
                )

            with (
                mock.patch.object(channel, "leg_readiness", return_value={"acp": True, "cli": True, "gui": False}),
                mock.patch.object(channel, "run_acp_task", return_value=fake_acp_fail),
                mock.patch.object(channel, "resolve_command", return_value="/usr/local/bin/gemini"),
                mock.patch.object(channel, "_run_child", side_effect=fake_run_child),
            ):
                # Default (no leg specified): ACP fails -> automatically falls back to ready CLI leg
                res = channel.run_task(
                    "继续改代码", cwd=tmp, agent="gemini", session_id="gem-sess-123",
                )
                self.assertTrue(res.ok, res.error)
                self.assertEqual(res.leg, "cli")
                self.assertTrue(res.resumed)
                self.assertEqual(res.external_session, "gem-sess-123")
                self.assertEqual(res.external_session_source, "cli.resume")
                self.assertTrue(captured_argv)
                self.assertIn("--resume", captured_argv[0])

                # Explicit leg="acp": must NOT silently fall back to CLI
                pinned = channel.run_task(
                    "继续改代码", cwd=tmp, agent="gemini", leg="acp", session_id="gem-sess-123",
                )
                self.assertFalse(pinned.ok)
                self.assertEqual(pinned.leg, "acp")

    def test_status_exposes_ready_legs_and_prefer_leg_and_principal_read_send(self) -> None:
        from tools import offload_tools
        from tools.registry import registry

        self.assertIn("external_session_read", registry._tools)
        self.assertIn("leg", offload_tools.RUN_SCHEMA["parameters"]["properties"])
        self.assertIn("leg", offload_tools.SEND_SCHEMA["parameters"]["properties"])

        facts = offload_tools._vendor_facts()
        self.assertIn("gemini", facts)
        self.assertNotIn("gemini-web", facts)
        self.assertEqual(facts["gemini"]["legs"], ["acp", "cli", "gui"])
        self.assertEqual(facts["gemini"]["prefer_leg"], "acp")
        self.assertIn("ready_legs", facts["gemini"])
        self.assertIn("leg_status", facts["gemini"])

        fake_session = {"id": "gem-sess-9", "vendor": "gemini", "title": "Plobi Dev", "project": "/tmp"}
        fake_transcript = {
            "ok": True,
            "data": {
                "id": "gem-sess-9",
                "vendor": "gemini",
                "project": "/tmp",
                "messages": [{"role": "user", "text": f"msg-{i}", "ts": ""} for i in range(20)],
            },
        }
        fake_send = {"ok": True, "data": {"reply": "收到，继续推进", "resumed": True, "via": "acp"}}

        with (
            mock.patch.object(offload_tools, "_agent_identity", return_value=""),
            mock.patch("plobi.delegation.external_sessions.read_transcript", return_value=fake_transcript),
            mock.patch("plobi.delegation.external_sessions._locate", return_value=fake_session),
            mock.patch("plobi.delegation.external_sessions.send_message", return_value=fake_send),
        ):
            read_out = json.loads(offload_tools._handle_read({"vendor": "gemini", "id": "gem-sess-9", "limit": 5}))
            self.assertTrue(read_out["ok"])
            self.assertEqual(read_out["data"]["total_messages"], 20)
            self.assertEqual(len(read_out["data"]["messages"]), 5)
            self.assertEqual(read_out["data"]["messages"][-1]["text"], "msg-19")

            send_out = json.loads(offload_tools._handle_send({"vendor": "gemini", "id": "gem-sess-9", "text": "继续"}))
            self.assertTrue(send_out["ok"])
            self.assertTrue(send_out["data"]["resumed"])
            self.assertEqual(send_out["data"]["reply"], "收到，继续推进")


if __name__ == "__main__":
    unittest.main()
