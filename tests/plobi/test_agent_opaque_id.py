"""测试按时间排序的不透明 Agent ID 生成与可选 id 建号（与中英文显示名解耦）。"""

from __future__ import annotations

import time
from pathlib import Path

from plobi.agents.registry import AGENT_ID_RE, AgentRegistry, generate_agent_id
from plobi.console import router as console_router


def test_generate_agent_id_format_and_time_order():
    first = generate_agent_id()
    time.sleep(0.002)
    second = generate_agent_id(existing={first})

    assert first.startswith("ag_")
    assert len(first) == 15
    assert AGENT_ID_RE.match(first)
    assert AGENT_ID_RE.match(second)
    assert first != second
    # 前 8 位毫秒时间戳保证字典序单调不减
    assert first[:11] <= second[:11]


def test_create_agent_auto_generates_opaque_id_when_omitted(tmp_path: Path, monkeypatch):
    reg_path = tmp_path / "projects.yaml"
    reg = AgentRegistry(path=reg_path, agents={})
    monkeypatch.setattr(console_router, "get_registry", lambda: reg)
    monkeypatch.setattr(console_router, "reload_registry", lambda: reg)
    monkeypatch.setattr(reg, "spawn", lambda name: {"name": name, "routing_ok": True})

    res = console_router.create_agent({
        "name": "物理课程助手",
        "displayNameEn": "Physics Course Helper",
        "category": "butler",
        "icon": "tabler:atom",
        "color": "#4f46e5",
    })
    assert isinstance(res, dict)
    assert res["ok"] is True
    created = res["data"]
    assert created["id"].startswith("ag_")
    assert AGENT_ID_RE.match(created["id"])
    assert created["name"] == "物理课程助手"
    assert created["displayNameEn"] == "Physics Course Helper"
    assert created["icon"] == "tabler:atom"
    assert created["color"] == "#4f46e5"


def test_create_agent_accepts_optional_custom_id(tmp_path: Path, monkeypatch):
    reg_path = tmp_path / "projects.yaml"
    reg = AgentRegistry(path=reg_path, agents={})
    monkeypatch.setattr(console_router, "get_registry", lambda: reg)
    monkeypatch.setattr(console_router, "reload_registry", lambda: reg)
    monkeypatch.setattr(reg, "spawn", lambda name: {"name": name, "routing_ok": True})

    res = console_router.create_agent({
        "id": "my-custom-butler",
        "name": "自定义管家",
        "category": "butler",
    })
    assert isinstance(res, dict)
    assert res["ok"] is True
    assert res["data"]["id"] == "my-custom-butler"
    assert res["data"]["name"] == "自定义管家"
