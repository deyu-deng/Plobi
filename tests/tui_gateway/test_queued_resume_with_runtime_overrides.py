"""Resume + queue together: the two halves were tested apart, never as one path.

`_stored_session_runtime_overrides` (merged from upstream) and the busy-time
queue have their own tests. Nobody covered the case where both are live at the
same time — reopening a chat, which must *both* restore the model/provider that
chat was last using *and* pick a queue that outlived the process back up. That
combination is where the two can quietly undo each other: a queue drained into a
session that lost its provider override is exactly the "No LLM provider
configured" resume failure, and a resume that rebuilds the agent can drop the
persisted queue if the ordering is wrong.

So these tests assert the join, not either half: same session, same order, both
surviving, plus the overflow and stop paths while a restored override is active.
"""

import time
import types

import pytest

from tui_gateway import server


def _session(**extra):
    session = {
        "agent": types.SimpleNamespace(model="gpt-5.4"),
        "attached_images": [],
        "history": [],
        "history_lock": __import__("threading").Lock(),
        "history_version": 0,
        "running": False,
        "session_key": "resume-key",
        "transport": None,
    }
    session.update(extra)

    return session


def _rows(session):
    return [(row["position"], row["preview"]) for row in server._queue_entries_snapshot(session)]


def _queue(entries):
    now = time.time()

    return [
        {"attempts": 0, "queued_at": now, "text": text, "transport": transport}
        for text, transport in entries
    ]


@pytest.fixture
def captured(monkeypatch):
    """Collect emissions and dispatches instead of touching a real transport."""
    events: list = []
    dispatched: list = []
    scheduled: list = []

    monkeypatch.setattr(server, "_emit", lambda kind, sid, payload: events.append((kind, sid, payload)))
    monkeypatch.setattr(
        server,
        "_run_prompt_submit",
        lambda rid, sid, session, text: dispatched.append((text, session)),
    )
    monkeypatch.setattr(
        server,
        "_schedule_queued_drain",
        lambda sid, session, delay=None: scheduled.append((sid, delay)),
    )

    return types.SimpleNamespace(events=events, dispatched=dispatched, scheduled=scheduled)


def _stored_row(**extra):
    row = {
        "billing_provider": "custom",
        "model": "gpt-5.4",
        "model_config": {"provider": "custom:myendpoint"},
    }
    row.update(extra)

    return row


def _resumed_session(tmp_path, overrides, **extra):
    """A session rebuilt the way `session.resume` does it: agent from overrides.

    The queue is intentionally left absent from memory — the real resume reads it
    back from disk, and a test that hands it over in memory would not prove the
    restore happens.
    """
    return _session(
        agent=types.SimpleNamespace(model=overrides["model_override"]["model"]),
        model_override=overrides["model_override"],
        profile_home=str(tmp_path),
        provider_override=overrides.get("provider_override"),
        **extra,
    )


def test_resume_restores_overrides_and_a_persisted_queue_in_one_go(tmp_path, captured):
    overrides = server._stored_session_runtime_overrides(_stored_row())
    assert overrides["provider_override"] == "custom:myendpoint"

    # Last process queued two messages and died before either ran.
    before = _session(profile_home=str(tmp_path), queued_prompts=_queue([("first", None), ("second", "ws-1")]))
    server._persist_pending_prompts(before)

    resumed = _resumed_session(tmp_path, overrides)
    assert "queued_prompts" not in resumed  # only the disk copy survives a restart

    server._restore_pending_prompts("sid", resumed)

    # Both halves landed: overrides on the session, queue back from disk with the
    # positions the client renders.
    assert resumed["provider_override"] == "custom:myendpoint"
    assert resumed["model_override"]["provider"] == "custom:myendpoint"
    assert _rows(resumed) == [(1, "first"), (2, "second")]
    assert ("session.queue_restored", "sid", {"restored": 2}) in captured.events
    assert ("session.queue", "sid", {"depth": 2, "entries": server._queue_entries_snapshot(resumed), "max": server._QUEUE_MAX_DEPTH}) in captured.events
    # Replayed a beat later, so the app does not look like it is typing on its own.
    assert captured.scheduled == [("sid", server._QUEUE_RESTORE_DELAY_S)]

    # And the head goes out into the agent the overrides built — not a default one.
    assert server._drain_queued_prompt(None, "sid", resumed) is True
    assert captured.dispatched[0][0] == "first"
    assert captured.dispatched[0][1]["agent"].model == "gpt-5.4"
    assert captured.dispatched[0][1]["provider_override"] == "custom:myendpoint"
    assert _rows(resumed) == [(1, "second")]

    # Out of the queue ⇒ out of the persisted copy, so a crash mid-turn cannot
    # replay a message that already ran.
    restarted_again = _session(profile_home=str(tmp_path))
    assert [entry["text"] for entry in server._pending_prompts(restarted_again)] == ["second"]


def test_resume_with_a_bare_billing_bucket_still_drains_the_queue(tmp_path, captured):
    """The non-routable-provider case must not also eat the queue.

    A custom endpoint persists ``billing_provider="custom"`` only. Restoring that
    as the provider broke resume outright; these two fixes have to coexist, so a
    session with no provider override still has to hand its queue to a live agent.
    """
    overrides = server._stored_session_runtime_overrides(_stored_row(billing_provider="custom", model_config={}))
    assert "provider_override" not in overrides

    before = _session(profile_home=str(tmp_path), queued_prompts=_queue([("only one", None)]))
    server._persist_pending_prompts(before)

    resumed = _resumed_session(tmp_path, overrides)
    server._restore_pending_prompts("sid", resumed)

    assert resumed.get("provider_override") is None
    assert _rows(resumed) == [(1, "only one")]
    assert server._drain_queued_prompt(None, "sid", resumed) is True
    assert captured.dispatched[0][0] == "only one"
    assert captured.dispatched[0][1].get("provider_override") is None


def test_a_full_restored_queue_refuses_the_next_message_without_reordering(tmp_path, captured, monkeypatch):
    overrides = server._stored_session_runtime_overrides(_stored_row())
    entries = [(f"q{index}", None) for index in range(1, server._QUEUE_MAX_DEPTH + 1)]
    before = _session(profile_home=str(tmp_path), queued_prompts=_queue(entries))
    server._persist_pending_prompts(before)

    resumed = _resumed_session(tmp_path, overrides)
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")

    response = server._handle_busy_submit(7, "sid", resumed, "one too many", None)

    assert response["result"] == {
        "max": server._QUEUE_MAX_DEPTH,
        "queue_depth": server._QUEUE_MAX_DEPTH,
        "reason": "queue_full",
        "status": "rejected",
    }
    # Refused, not silently dropped: the line keeps its order and the override the
    # resume restored is still the one the session will run with.
    assert [row[0] for row in _rows(resumed)] == list(range(1, server._QUEUE_MAX_DEPTH + 1))
    assert _rows(resumed)[0] == (1, "q1")
    assert resumed["provider_override"] == "custom:myendpoint"
    disk = _session(profile_home=str(tmp_path))
    assert [entry["text"] for entry in server._pending_prompts(disk)] == [f"q{index}" for index in range(1, server._QUEUE_MAX_DEPTH + 1)]
    assert captured.dispatched == []


def test_accepting_one_more_on_a_restored_queue_reports_its_position(tmp_path, captured, monkeypatch):
    overrides = server._stored_session_runtime_overrides(_stored_row())
    before = _session(profile_home=str(tmp_path), queued_prompts=_queue([("first", None), ("second", None)]))
    server._persist_pending_prompts(before)

    resumed = _resumed_session(tmp_path, overrides)
    resumed["queued_prompts"] = server._pending_prompts(resumed)
    resumed["running"] = True
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")

    response = server._handle_busy_submit(7, "sid", resumed, "third", None)

    assert response["result"]["position"] == 3
    assert response["result"]["queue_depth"] == 3
    assert _rows(resumed) == [(1, "first"), (2, "second"), (3, "third")]


def test_stop_clears_a_restored_queue_but_keeps_the_restored_runtime(tmp_path, captured):
    overrides = server._stored_session_runtime_overrides(_stored_row())
    before = _session(profile_home=str(tmp_path), queued_prompts=_queue([("first", None), ("second", None)]))
    server._persist_pending_prompts(before)

    resumed = _resumed_session(tmp_path, overrides)
    server._pending_prompts(resumed)

    assert server._clear_queued_prompts("sid", resumed) == 2

    assert ("session.queue_cleared", "sid", {"cleared": 2}) in captured.events
    assert _rows(resumed) == []
    assert captured.dispatched == []
    # The user stopped the queue, not the chat's model/provider.
    assert resumed["provider_override"] == "custom:myendpoint"
    assert resumed["model_override"] == overrides["model_override"]
    assert server._pending_prompts(_session(profile_home=str(tmp_path))) == []
