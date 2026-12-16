"""Verify that disabling or uninstalling a plugin genuinely disables its
runtime tools, toolsets, toolset cards, and API routes (no fake plugins)."""

from __future__ import annotations

import json
from unittest.mock import patch

import model_tools
from plobi_cli import plugins as plugins_mod
from plobi_cli import web_server
from tools.registry import registry


def test_discover_and_load_force_deregisters_removed_plugin_tools():
    """Force reload must deregister previously registered plugin tools from tools.registry."""
    mgr = plugins_mod.PluginManager()
    dummy_tool = "_test_fake_plugin_enforcement_tool"
    registry.register(
        name=dummy_tool,
        toolset="test_plugin_ts",
        schema={"name": dummy_tool, "description": "test", "parameters": {"type": "object", "properties": {}}},
        handler=lambda args, **kw: json.dumps({"ok": True}),
    )
    mgr._plugin_tool_names.add(dummy_tool)
    assert registry.get_entry(dummy_tool) is not None

    with patch.object(mgr, "_discover_and_load_inner", return_value=None):
        mgr.discover_and_load(force=True)

    assert dummy_tool not in mgr._plugin_tool_names
    assert registry.get_entry(dummy_tool) is None


def test_get_plugin_toolset_cards_skips_disabled_plugins():
    """Disabled plugins must not leak toolset cards to the Capabilities screen."""
    mgr = plugins_mod.PluginManager()
    enabled_manifest = plugins_mod.PluginManifest(
        name="enabled-demo",
        key="enabled-demo",
        toolsets=[{"key": "demo_on", "label": "Demo On"}],
    )
    disabled_manifest = plugins_mod.PluginManifest(
        name="disabled-demo",
        key="disabled-demo",
        toolsets=[{"key": "demo_off", "label": "Demo Off"}],
    )
    mgr._plugins["enabled-demo"] = plugins_mod.LoadedPlugin(manifest=enabled_manifest, enabled=True)
    mgr._plugins["disabled-demo"] = plugins_mod.LoadedPlugin(manifest=disabled_manifest, enabled=False)

    with patch.object(plugins_mod, "get_plugin_manager", return_value=mgr):
        cards = plugins_mod.get_plugin_toolset_cards()

    assert "demo_on" in cards
    assert "demo_off" not in cards


def test_disabled_bundled_plugin_strips_tools_and_blocks_dispatch():
    """Disabling plobi-diary strips diary_* from get_tool_definitions and blocks handle_function_call."""
    model_tools._clear_tool_defs_cache()
    with (
        patch.object(plugins_mod, "_get_disabled_plugins", return_value={"plobi-diary", "cua-driver"}),
        patch.object(plugins_mod, "_get_uninstalled_plugins", return_value=set()),
    ):
        defs = model_tools.get_tool_definitions(
            enabled_toolsets=["diary", "computer_use", "file"],
            quiet_mode=True,
            skip_tool_search_assembly=True,
        )
        names = {d["function"]["name"] for d in defs}
        assert "diary_read" not in names
        assert "diary_write" not in names
        assert "computer_use" not in names

        raw_result = model_tools.handle_function_call("diary_read", {})
        parsed = json.loads(raw_result)
        assert "disabled" in (parsed.get("error") or "").lower()
    model_tools._clear_tool_defs_cache()


def test_official_plugin_api_prefixes_cover_biweft_and_review():
    """Official plugin API runtime gate covers biweft and plobi-review routes."""
    assert web_server._match_official_plugin_api("/api/files/coedit/status") == "biweft"
    assert web_server._match_official_plugin_api("/api/git/review/diff") == "plobi-review"
    assert web_server._match_official_plugin_api("/api/surface/diary/today") == "plobi-diary"
