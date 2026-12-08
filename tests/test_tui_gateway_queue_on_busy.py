"""A prompt that lands mid-turn is interrupted + queued, never dropped.

Before this, ``prompt.submit`` on a running session returned ``session busy``,
forcing clients into a deadline-bounded busy-retry. When turn teardown outlived
the deadline — e.g. a slow, non-interruptible tool (``web_search``) still
running when the user hit stop — the resubmitted message was silently dropped
("it just doesn't listen"). The gateway now applies the ``busy_input_mode``
policy: interrupt the live turn (default) and queue the message to run as the
next turn, drained in ``run``'s tail.

The queue holds every arrival on its own. It used to be a single slot that
merged two plain-text sends and otherwise overwrote the pending one, so a
message carrying images (or any send that landed after a multimodal payload)
disappeared while the client had already been told ``queued``.
"""

import threading
import types

from tui_gateway import server


def _session(agent=None, **extra):
    return {
        "agent": agent if agent is not None else types.SimpleNamespace(),
        "session_key": "session-key",
        "history": [],
        "history_lock": threading.Lock(),
        "history_version": 0,
        "running": False,
        "transport": None,
        "attached_images": [],
        **extra,
    }


def _pending(session):
    return [
        {"text": entry["text"], "transport": entry["transport"]}
        for entry in session.get("queued_prompts") or []
    ]


# ── _enqueue_prompt ────────────────────────────────────────────────────────

def test_enqueue_pins_text_and_transport():
    session = _session()
    server._enqueue_prompt(session, "hello", "ws-1")
    assert _pending(session) == [{"text": "hello", "transport": "ws-1"}]


def test_enqueue_keeps_both_arrivals_in_arrival_order():
    session = _session()
    server._enqueue_prompt(session, "first", "ws-1")
    server._enqueue_prompt(session, "second", "ws-2")
    assert _pending(session) == [
        {"text": "first", "transport": "ws-1"},
        {"text": "second", "transport": "ws-2"},
    ]


def test_enqueue_keeps_an_earlier_text_when_a_multimodal_arrival_follows():
    """The old slot only merged str+str; anything else was overwritten."""
    session = _session()
    server._enqueue_prompt(session, "look at this", "ws-1")
    payload = {"text": "", "images": ["blob-1"]}
    server._enqueue_prompt(session, payload, "ws-1")
    assert _pending(session) == [
        {"text": "look at this", "transport": "ws-1"},
        {"text": payload, "transport": "ws-1"},
    ]


def test_enqueue_keeps_a_multimodal_entry_when_text_follows():
    session = _session()
    payload = {"text": "see attached", "images": ["blob-1"]}
    server._enqueue_prompt(session, payload, "ws-1")
    server._enqueue_prompt(session, "and this", "ws-1")
    pending = _pending(session)
    assert len(pending) == 2
    assert pending[0]["text"] is payload
    assert pending[1]["text"] == "and this"


# ── _handle_busy_submit (policy) ───────────────────────────────────────────

def test_busy_interrupt_mode_interrupts_and_queues(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "interrupt")
    calls = {"interrupt": 0}
    agent = types.SimpleNamespace(interrupt=lambda *a, **k: calls.__setitem__("interrupt", calls["interrupt"] + 1))
    session = _session(agent=agent)

    resp = server._handle_busy_submit("r1", "sid", session, "redirect", "ws-1")

    assert resp["result"]["status"] == "queued"
    assert calls["interrupt"] == 1
    assert _pending(session)[0]["text"] == "redirect"


def test_busy_queue_mode_queues_without_interrupting(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")
    calls = {"interrupt": 0}
    agent = types.SimpleNamespace(interrupt=lambda *a, **k: calls.__setitem__("interrupt", calls["interrupt"] + 1))
    session = _session(agent=agent)

    resp = server._handle_busy_submit("r1", "sid", session, "later", "ws-1")

    assert resp["result"]["status"] == "queued"
    assert calls["interrupt"] == 0
    assert _pending(session)[0]["text"] == "later"


def test_busy_queue_mode_keeps_every_message_the_user_sends(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")
    session = _session(agent=types.SimpleNamespace(interrupt=lambda *a, **k: None))

    for text in ("one", "two", "three"):
        assert server._handle_busy_submit("r1", "sid", session, text, "ws-1")["result"]["status"] == "queued"

    assert [entry["text"] for entry in session["queued_prompts"]] == ["one", "two", "three"]


def test_busy_steer_mode_injects_when_accepted(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "steer")
    agent = types.SimpleNamespace(steer=lambda text: True, interrupt=lambda *a, **k: None)
    session = _session(agent=agent)

    resp = server._handle_busy_submit("r1", "sid", session, "nudge", "ws-1")

    assert resp["result"]["status"] == "steered"
    assert not session.get("queued_prompts")


def test_busy_steer_mode_falls_back_to_queue_when_rejected(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "steer")
    agent = types.SimpleNamespace(steer=lambda text: False, interrupt=lambda *a, **k: None)
    session = _session(agent=agent)

    resp = server._handle_busy_submit("r1", "sid", session, "nudge", "ws-1")

    assert resp["result"]["status"] == "queued"
    assert _pending(session)[0]["text"] == "nudge"


# ── _drain_queued_prompt ───────────────────────────────────────────────────

def test_drain_fires_queued_prompt_and_claims_running(monkeypatch):
    fired = {}
    monkeypatch.setattr(
        server, "_run_prompt_submit",
        lambda rid, sid, session, text: fired.update(rid=rid, sid=sid, text=text),
    )
    session = _session(queued_prompts=[{"text": "go", "transport": "ws-9"}])

    assert server._drain_queued_prompt("r1", "sid", session) is True
    assert fired == {"rid": "r1", "sid": "sid", "text": "go"}
    assert session["running"] is True
    assert not session["queued_prompts"]
    assert session["transport"] == "ws-9"


def test_drain_sends_the_head_and_leaves_the_rest_in_order(monkeypatch):
    fired = []
    monkeypatch.setattr(
        server, "_run_prompt_submit",
        lambda rid, sid, session, text: fired.append((text, session.get("transport"))),
    )
    session = _session(queued_prompts=[
        {"text": "first", "transport": "ws-1"},
        {"text": "second", "transport": "ws-2"},
    ])

    assert server._drain_queued_prompt("r1", "sid", session) is True
    assert fired == [("first", "ws-1")]
    assert _pending(session) == [{"text": "second", "transport": "ws-2"}]

    # The turn that just started ends by draining again; the second follows.
    session["running"] = False
    assert server._drain_queued_prompt("r2", "sid", session) is True
    assert fired == [("first", "ws-1"), ("second", "ws-2")]
    assert not session["queued_prompts"]


def test_drain_noop_when_nothing_queued(monkeypatch):
    monkeypatch.setattr(server, "_run_prompt_submit", lambda *a, **k: (_ for _ in ()).throw(AssertionError("should not fire")))
    session = _session()
    assert server._drain_queued_prompt("r1", "sid", session) is False
    assert session["running"] is False


def test_drain_noop_when_session_already_running(monkeypatch):
    """A fresh turn that claimed the session beats a stale queued entry —
    the drain leaves it for that turn's own tail."""
    monkeypatch.setattr(server, "_run_prompt_submit", lambda *a, **k: (_ for _ in ()).throw(AssertionError("should not fire")))
    session = _session(running=True, queued_prompts=[{"text": "go", "transport": None}])
    assert server._drain_queued_prompt("r1", "sid", session) is False
    assert _pending(session) == [{"text": "go", "transport": None}]


def test_drain_releases_running_on_dispatch_failure(monkeypatch):
    def _boom(*a, **k):
        raise RuntimeError("dispatch failed")
    monkeypatch.setattr(server, "_run_prompt_submit", _boom)
    session = _session(queued_prompts=[{"text": "go", "transport": None}])

    assert server._drain_queued_prompt("r1", "sid", session) is True
    # Failure must not leave the session wedged as running.
    assert session["running"] is False
