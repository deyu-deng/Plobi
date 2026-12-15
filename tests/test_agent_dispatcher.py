"""Tests for the unified equal message channel (plobi.agents.dispatcher) and wake fallback."""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from plobi.agents.dispatcher import (
    AgentDispatcher,
    DispatchRequest,
    dispatch_remote_or_local,
)


class _FakeSessionDB:
    """In-memory SessionDB stub exercising the same contract as plobi_state.SessionDB."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.sessions: dict[str, dict] = {}
        self.messages: dict[str, list[dict]] = {}
        self._next_id = 1

    def latest_conversational_session_for_agent(self, agent_id: str) -> str | None:
        with self._lock:
            for sid, meta in reversed(list(self.sessions.items())):
                if meta.get("agent_id") == agent_id:
                    return sid
            return None

    def create_session(self, session_id: str, source: str = "agent_message", agent_id: str = "") -> None:
        with self._lock:
            self.sessions[session_id] = {"source": source, "agent_id": agent_id}
            self.messages.setdefault(session_id, [])

    def append_message(
        self,
        session_id: str,
        *,
        role: str,
        content: str,
        asked_by: str | None = None,
        kind: str | None = None,
        reply_to: str | None = None,
    ) -> int:
        with self._lock:
            mid = self._next_id
            self._next_id += 1
            self.messages.setdefault(session_id, []).append(
                {
                    "id": mid,
                    "role": role,
                    "content": content,
                    "asked_by": asked_by,
                    "kind": kind,
                    "reply_to": reply_to,
                }
            )
            return mid

    def get_messages(self, session_id: str) -> list[dict]:
        with self._lock:
            return list(self.messages.get(session_id, []))


def _fake_resolver(name: str):
    if name in ("指挥", "researcher", "chief-a"):
        return SimpleNamespace(name=name, archived=False), None
    return None, f"unknown agent {name}"


def test_equal_channel_serializes_user_agent_and_cron_to_single_session(tmp_path: Path):
    db = _FakeSessionDB()
    executed: list[tuple[str, str, str]] = []

    def fake_runner(entry, session_id: str, turn_prompt: str, req: DispatchRequest, _db):
        executed.append((entry.name, req.sender_kind, turn_prompt))
        reply = f"ack({req.sender_kind}): {turn_prompt}"
        mid = _db.append_message(
            session_id,
            role="assistant",
            content=reply,
            asked_by=req.asked_by,
            kind=req.message_kind,
        )
        return reply, str(mid)

    disp = AgentDispatcher(
        turn_runner=fake_runner,
        db_factory=lambda: db,
        entry_resolver=_fake_resolver,
        root=tmp_path,
    )
    try:
        r_user = disp.dispatch(
            DispatchRequest(
                agent_name="researcher",
                content="hi from user",
                sender_kind="user",
                sender_name="用户",
                wait=True,
            )
        )
        r_agent = disp.dispatch(
            DispatchRequest(
                agent_name="researcher",
                content="check doc",
                sender_kind="agent",
                sender_name="指挥",
                wait=True,
            )
        )
        r_cron = disp.dispatch(
            DispatchRequest(
                agent_name="researcher",
                content="morning digest",
                sender_kind="cron",
                sender_name="cron:job-1",
                wait=True,
            )
        )

        assert r_user.ok and r_agent.ok and r_cron.ok
        # All three senders land on the exact same single conversational session!
        assert r_user.session_id == r_agent.session_id == r_cron.session_id
        msgs = db.get_messages(r_user.session_id)
        assert len(msgs) == 6
        assert [m["role"] for m in msgs] == [
            "user",
            "assistant",
            "user",
            "assistant",
            "user",
            "assistant",
        ]
        assert msgs[2]["kind"] == "agent"
        assert msgs[2]["asked_by"] == "指挥"
        assert msgs[4]["kind"] == "cron"
        assert msgs[4]["asked_by"] == "cron:job-1"
        assert "[定时任务" in msgs[4]["content"]
    finally:
        disp.stop()


def test_ipc_dispatch_wakes_unopened_agent_from_out_of_process(tmp_path: Path):
    db = _FakeSessionDB()

    def fake_runner(entry, session_id: str, turn_prompt: str, req: DispatchRequest, _db):
        reply = f"handled {req.sender_name}: {turn_prompt}"
        mid = _db.append_message(session_id, role="assistant", content=reply)
        return reply, str(mid)

    disp = AgentDispatcher(
        turn_runner=fake_runner,
        db_factory=lambda: db,
        entry_resolver=_fake_resolver,
        root=tmp_path,
    )
    port = disp.start_ipc_server()
    assert port > 0
    try:
        # Call dispatch_remote_or_local without setting global in-process dispatcher
        # so it exercises the real localhost TCP + token auth path.
        ok, detail, data = dispatch_remote_or_local(
            DispatchRequest(
                agent_name="chief-a",
                content="run background check",
                sender_kind="agent",
                sender_name="指挥",
                persist_user_message=True,
                wait=True,
            ),
            root=tmp_path,
        )
        assert ok, f"IPC dispatch failed: {detail}"
        assert detail.startswith("backend_ipc:")
        assert data["reply"] == "handled 指挥: run background check"
        msgs = db.get_messages(data["session_id"])
        assert len(msgs) == 2
        assert msgs[1]["role"] == "assistant"
    finally:
        disp.stop()
