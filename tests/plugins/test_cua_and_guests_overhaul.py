"""Verification suite for Cua-Driver pluginization, ACP authenticate handshake,
generic GUI offload leg (Marvis), and Chief offload roster recognition.
"""

from __future__ import annotations

import os
import sqlite3
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from unittest import mock

from agent import external_offload as channel
from agent import vendor_registry as vr


REPO_ROOT = Path(__file__).resolve().parents[2]


def _marvis_contract() -> vr.VendorContract:
    return vr.VendorContract(
        id="marvis",
        legs=("gui",),
        gui_app="Marvis",
    )


def _gemini_contract() -> vr.VendorContract:
    return vr.VendorContract(
        id="gemini",
        legs=("acp", "cli"),
        acp_args=("--acp",),
    )


def _marvis_spec() -> vr.ExternalAgentSpec:
    return vr.ExternalAgentSpec(
        name="marvis",
        binary_name="",
        command_env="PLOBI_OFFLOAD_MARVIS_CMD",
        extra_args_env="PLOBI_OFFLOAD_MARVIS_EXTRA_ARGS",
        argv_template=(),
    )


class TestPluginManifestsAndMetadata(unittest.TestCase):
    def test_official_plugins_have_no_plobi_prefix_and_declare_developer(self) -> None:
        targets = [
            REPO_ROOT / "plugins" / "cua-driver" / "plugin.yaml",
            REPO_ROOT / "plugins" / "model-providers" / "marvis" / "plugin.yaml",
            REPO_ROOT / "plugins" / "guests" / "marvis" / "plugin.yaml",
            REPO_ROOT / "plugins" / "guests" / "gemini" / "plugin.yaml",
        ]
        for path in targets:
            self.assertTrue(path.is_file(), f"missing manifest: {path}")
            raw = path.read_text(encoding="utf-8")
            self.assertIn("developer: Plobi", raw, f"developer: Plobi missing in {path}")
            self.assertNotIn("name: plobi-", raw, f"forbidden plobi- prefix in {path}")

        marvis_guest = (REPO_ROOT / "plugins" / "guests" / "marvis" / "plugin.yaml").read_text(encoding="utf-8")
        self.assertIn("offloadable: true", marvis_guest)
        self.assertIn("prefer_leg: gui", marvis_guest)
        self.assertIn("gui_app: Marvis", marvis_guest)

        gemini_guest = (REPO_ROOT / "plugins" / "guests" / "gemini" / "plugin.yaml").read_text(encoding="utf-8")
        self.assertIn("prefer_leg: acp", gemini_guest)

        skill_md = REPO_ROOT / "plugins" / "cua-driver" / "skills" / "cua-driver" / "SKILL.md"
        self.assertTrue(skill_md.is_file())
        self.assertIn("cua-driver", skill_md.read_text(encoding="utf-8"))

    def test_vendor_row_to_contract_preserves_gui_app_and_has_gui_entry(self) -> None:
        self.assertEqual(vr.AGENT_MARVIS, "marvis")
        row = vr.VendorRow(
            id="marvis",
            binary_name="",
            command_env="PLOBI_OFFLOAD_MARVIS_CMD",
            extra_args_env="PLOBI_OFFLOAD_MARVIS_EXTRA_ARGS",
            offloadable=True,
            legs=("gui",),
            prefer_leg="gui",
            gui_app="Marvis",
        )
        contract = row.to_contract()
        self.assertTrue(vr.has_gui_entry(contract))
        self.assertEqual(contract.gui_app, "Marvis")
        self.assertFalse(vr.has_gui_entry(_gemini_contract()))
        self.assertTrue(vr.has_acp_entry(_gemini_contract()))


class TestCuaDriverPluginIsolation(unittest.TestCase):
    def test_disabled_cua_driver_blocks_computer_use_and_gui_leg(self) -> None:
        from tools.computer_use import tool as cu_tool

        with (
            mock.patch.dict(channel.OFFLOAD_CONTRACT, {"marvis": _marvis_contract()}, clear=False),
            mock.patch.object(cu_tool, "_is_cua_driver_plugin_disabled", return_value=True),
            mock.patch.object(channel, "gui_bundle", return_value="/Applications/Marvis.app"),
        ):
            self.assertFalse(cu_tool.check_computer_use_requirements())
            self.assertFalse(channel.gui_driver_ready("marvis"))


class _FakeAcpClient:
    """In-memory ACP server stub exercising initialize/authenticate/session/prompt."""

    def __init__(
        self,
        *,
        auth_methods: list[dict[str, Any]],
        require_auth_before_new: bool = False,
        reply_text: str = "hello from gemini acp",
    ) -> None:
        self.auth_methods = auth_methods
        self.require_auth_before_new = require_auth_before_new
        self.reply_text = reply_text
        self.allow_permissions = True
        self.permission_requests = 0
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.authenticated = False

    def start(self) -> None:
        return None

    def close(self) -> None:
        return None

    def agent_text(self) -> str:
        return self.reply_text

    def request(self, method: str, params: dict[str, Any], timeout: float) -> dict[str, Any]:
        del timeout
        self.calls.append((method, params))
        if method == "initialize":
            return {
                "result": {
                    "protocolVersion": 1,
                    "agentCapabilities": {"loadSession": True},
                    "authMethods": self.auth_methods,
                }
            }
        if method == "authenticate":
            self.authenticated = True
            return {"result": {}}
        if method == "session/new":
            if self.require_auth_before_new and not self.authenticated:
                return {"error": {"code": -32000, "message": "Authentication required"}}
            return {
                "result": {
                    "sessionId": "acp-sess-1",
                    "modes": {
                        "availableModes": [{"id": "default"}, {"id": "yolo"}],
                        "currentModeId": "default",
                    },
                }
            }
        if method == "session/set_mode":
            return {"result": {}}
        if method == "session/prompt":
            return {"result": {"stopReason": "end_turn"}}
        return {"error": {"code": -32601, "message": f"unknown method {method}"}}


class TestAcpAuthenticateHandshake(unittest.TestCase):
    def test_proactive_authenticate_with_api_key(self) -> None:
        fake = _FakeAcpClient(
            auth_methods=[
                {"id": "oauth-personal", "name": "Google OAuth"},
                {"id": "gemini-api-key", "name": "Gemini API Key"},
            ],
            require_auth_before_new=True,
        )
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.dict(channel.OFFLOAD_CONTRACT, {"gemini": _gemini_contract()}, clear=False),
                mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-123"}, clear=False),
                mock.patch.object(channel, "acp_argv", return_value=("/usr/local/bin/gemini", "--acp")),
                mock.patch.object(channel, "_read_gemini_selected_auth", return_value=""),
                mock.patch("agent.acp_client.AcpClient", return_value=fake),
            ):
                res = channel.run_acp_task("ping", cwd=tmp, agent="gemini")

        self.assertTrue(res.ok, res.error)
        self.assertEqual(res.text, "hello from gemini acp")
        methods = [m for m, _ in fake.calls]
        self.assertEqual(methods[:3], ["initialize", "authenticate", "session/new"])
        auth_params = fake.calls[1][1]
        self.assertEqual(auth_params["methodId"], "gemini-api-key")
        self.assertEqual(auth_params["_meta"]["api-key"], "test-key-123")

    def test_reactive_authenticate_retry_on_session_new_error(self) -> None:
        fake = _FakeAcpClient(
            auth_methods=[{"id": "oauth-personal", "name": "Google OAuth"}],
            require_auth_before_new=True,
        )
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.dict(channel.OFFLOAD_CONTRACT, {"gemini": _gemini_contract()}, clear=False),
                mock.patch.dict(os.environ, {"GEMINI_API_KEY": "", "GOOGLE_API_KEY": ""}, clear=False),
                mock.patch.object(channel, "acp_argv", return_value=("/usr/local/bin/gemini", "--acp")),
                mock.patch.object(channel, "_read_gemini_selected_auth", return_value=""),
                mock.patch.object(Path, "is_file", return_value=False),
                mock.patch("agent.acp_client.AcpClient", return_value=fake),
            ):
                res = channel.run_acp_task("ping", cwd=tmp, agent="gemini")

        self.assertTrue(res.ok, res.error)
        methods = [m for m, _ in fake.calls]
        self.assertEqual(methods[:4], ["initialize", "session/new", "authenticate", "session/new"])
        self.assertEqual(fake.calls[2][1]["methodId"], "oauth-personal")


@dataclass
class _FakeAction:
    success: bool = True
    error: str = ""


@dataclass
class _FakeElem:
    index: int
    role: str
    label: str
    bounds: tuple[int, int, int, int]


@dataclass
class _FakeCapture:
    elements: list[_FakeElem]


class _FakeCuaBackend:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.focus_calls: list[tuple[str, bool]] = []
        self.clicked: list[int] = []
        self.typed: list[str] = []
        self.keys: list[str] = []

    def focus_app(self, app: str, raise_window: bool = False) -> _FakeAction:
        self.focus_calls.append((app, raise_window))
        return _FakeAction(True)

    def launch_app(self, **kwargs: Any) -> dict[str, Any]:
        return {"ok": True, **kwargs}

    def capture(self, mode: str = "som", app: str | None = None) -> _FakeCapture:
        del mode, app
        return _FakeCapture(
            elements=[
                _FakeElem(1, "AXButton", "New Chat", (10, 20, 80, 30)),
                _FakeElem(2, "AXTextArea", "Message Marvis", (100, 720, 600, 80)),
            ]
        )

    def click(self, *, element: int | None = None, **kwargs: Any) -> _FakeAction:
        del kwargs
        if element is not None:
            self.clicked.append(element)
        return _FakeAction(True)

    def type_text(self, text: str) -> _FakeAction:
        self.typed.append(text)
        return _FakeAction(True)

    def key(self, keys: str) -> _FakeAction:
        self.keys.append(keys)
        if keys == "enter":
            conn = sqlite3.connect(self.db_path)
            conn.execute(
                "INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)",
                ("conv-marvis-42", "assistant", "Marvis background reply ready."),
            )
            conn.commit()
            conn.close()
        return _FakeAction(True)


class TestGuiOffloadLegAndRoster(unittest.TestCase):
    def test_marvis_gui_offload_runs_in_background_and_reads_sqlite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "data.db"
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "conversation_id TEXT, role TEXT, content TEXT)"
            )
            conn.execute(
                "INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)",
                ("conv-old", "assistant", "old message"),
            )
            conn.commit()
            conn.close()

            fake_backend = _FakeCuaBackend(db_path)
            with (
                mock.patch.dict(channel.OFFLOAD_CONTRACT, {"marvis": _marvis_contract()}, clear=False),
                mock.patch.dict(channel.DISPATCH_LEGS, {"marvis": ("gui",)}, clear=False),
                mock.patch.dict(channel.PREFER_LEGS, {"marvis": "gui"}, clear=False),
                mock.patch("tools.computer_use.tool.check_computer_use_requirements", return_value=True),
                mock.patch.object(channel, "_get_gui_backend", return_value=fake_backend),
                mock.patch.object(channel, "_gui_sqlite_db_path", return_value=db_path),
                mock.patch.object(channel, "_GUI_POLL_INTERVAL_S", 0.01),
            ):
                res = channel.run_task("summarize this", cwd=tmp, agent="marvis", timeout=5.0)

        self.assertTrue(res.ok, res.error)
        self.assertEqual(res.leg, "gui")
        self.assertEqual(res.text, "Marvis background reply ready.")
        self.assertEqual(res.external_session, "conv-marvis-42")
        self.assertEqual(res.external_session_source, "gui.sqlite")
        self.assertEqual(fake_backend.focus_calls, [("Marvis", False)])
        self.assertEqual(fake_backend.clicked, [2])
        self.assertEqual(fake_backend.keys, ["enter"])

    def test_agent_roster_recognizes_gui_leg_guest_via_can_drive(self) -> None:
        from tools import offload_tools

        def fake_can_drive(name: str) -> bool:
            return name == "marvis"

        with (
            mock.patch.dict(channel.EXTERNAL_AGENTS, {"marvis": _marvis_spec()}, clear=False),
            mock.patch.object(channel, "resolve_command", return_value=""),
            mock.patch.object(channel, "can_drive", side_effect=fake_can_drive),
            mock.patch.object(channel, "gui_bundle", return_value="/Applications/Marvis.app"),
            mock.patch.object(offload_tools, "_probe_logged_in", return_value=None),
        ):
            roster = offload_tools.agent_roster()
            rows = offload_tools.selectable(roster)

        marvis_agents = [a for a in roster if a.name == "marvis"]
        self.assertEqual(len(marvis_agents), 1)
        self.assertTrue(marvis_agents[0].installed)
        self.assertTrue(marvis_agents[0].channel_ready)

        marvis_rows = [r for r in rows if r["name"] == "marvis"]
        self.assertEqual(len(marvis_rows), 1)
        self.assertTrue(marvis_rows[0]["can_use"])


if __name__ == "__main__":
    unittest.main()
