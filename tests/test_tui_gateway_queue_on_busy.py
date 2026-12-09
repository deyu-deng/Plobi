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


# ── queue cap, persistence, clearing, fallback dispatch ────────────────────
#
# Everything below also pins the harness around the queue's *edges*: what happens
# when it is full, when the process dies with messages still in it, when a stop
# empties it, and when a dispatch blows up in the sync prologue so the turn's
# tail never runs.

import json  # noqa: E402

import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _isolated_queue_store(monkeypatch, tmp_path):
    """Keep persisted queues out of the developer's real ~/.plobi."""
    monkeypatch.setattr(
        server, "_queue_store_path", lambda session: tmp_path / "queue.json"
    )
    return tmp_path / "queue.json"


@pytest.fixture
def emitted(monkeypatch):
    """Collect emitted events instead of pushing them at a transport."""
    events = []
    monkeypatch.setattr(server, "_emit", lambda *a, **k: events.append(a))
    return events


def test_enqueue_refuses_past_the_cap():
    session = _session()
    for i in range(server._QUEUE_MAX_DEPTH):
        assert server._enqueue_prompt(session, f"m{i}", "ws-1") is True
    assert server._enqueue_prompt(session, "one-too-many", "ws-1") is False
    # Refused, not silently dropped: the queue is untouched.
    assert len(session["queued_prompts"]) == server._QUEUE_MAX_DEPTH
    assert session["queued_prompts"][-1]["text"] == f"m{server._QUEUE_MAX_DEPTH - 1}"


def test_busy_submit_reports_queue_full_instead_of_stacking_payloads(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")
    session = _session(agent=types.SimpleNamespace(interrupt=lambda *a, **k: None))
    for i in range(server._QUEUE_MAX_DEPTH):
        server._handle_busy_submit("r", "sid", session, f"m{i}", "ws-1")

    resp = server._handle_busy_submit("r", "sid", session, {"text": "", "images": ["b"]}, "ws-1")

    assert resp["result"]["status"] == "rejected"
    assert resp["result"]["reason"] == "queue_full"
    assert resp["result"]["max"] == server._QUEUE_MAX_DEPTH
    # The rejected payload is nowhere in the queue — the client hands it back.
    assert len(session["queued_prompts"]) == server._QUEUE_MAX_DEPTH


def test_busy_submit_reports_depth_so_the_client_can_show_position(monkeypatch):
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")
    session = _session(agent=types.SimpleNamespace(interrupt=lambda *a, **k: None))

    first = server._handle_busy_submit("r", "sid", session, "one", "ws-1")["result"]
    second = server._handle_busy_submit("r", "sid", session, "two", "ws-1")["result"]

    assert (first["queue_depth"], second["queue_depth"]) == (1, 2)
    assert second["queue_max"] == server._QUEUE_MAX_DEPTH


def test_persist_then_restore_brings_the_queue_back(_isolated_queue_store):
    session = _session()
    server._enqueue_prompt(session, "survive", "ws-1")
    server._enqueue_prompt(session, "me", "ws-2")
    assert _isolated_queue_store.exists()

    revived = _session()  # fresh process: nothing in memory
    assert [entry["text"] for entry in server._pending_prompts(revived)] == [
        "survive",
        "me",
    ]
    # Transport is process-local and must not be resurrected.
    assert all(entry["transport"] is None for entry in revived["queued_prompts"])
    assert all(entry["attempts"] == 0 for entry in revived["queued_prompts"])


def test_persist_deletes_the_file_once_the_queue_is_empty(_isolated_queue_store):
    session = _session()
    server._enqueue_prompt(session, "only", "ws-1")
    assert _isolated_queue_store.exists()

    session["queued_prompts"].clear()
    server._persist_pending_prompts(session)

    assert not _isolated_queue_store.exists()


def test_restore_drops_entries_past_their_ttl(_isolated_queue_store):
    _isolated_queue_store.parent.mkdir(parents=True, exist_ok=True)
    _isolated_queue_store.write_text(
        json.dumps(
            {
                "version": server._QUEUE_FILE_VERSION,
                "entries": [
                    {"queued_at": 1.0, "text": "ancient"},
                    {"queued_at": 2.0, "text": "also ancient"},
                ],
            }
        ),
        encoding="utf-8",
    )

    assert server._pending_prompts(_session()) == []


def test_restore_drops_nothing_within_ttl(_isolated_queue_store):
    _isolated_queue_store.parent.mkdir(parents=True, exist_ok=True)
    import time as _time

    _isolated_queue_store.write_text(
        json.dumps(
            {
                "version": server._QUEUE_FILE_VERSION,
                "entries": [{"queued_at": _time.time(), "text": "recent"}],
            }
        ),
        encoding="utf-8",
    )

    assert [entry["text"] for entry in server._pending_prompts(_session())] == ["recent"]


def test_corrupt_queue_file_does_not_brick_the_session(_isolated_queue_store):
    _isolated_queue_store.parent.mkdir(parents=True, exist_ok=True)
    _isolated_queue_store.write_text("{not json", encoding="utf-8")

    session = _session()
    assert server._pending_prompts(session) == []
    assert server._enqueue_prompt(session, "still works", "ws-1") is True


def test_clear_queued_prompts_says_how_many_were_cancelled(emitted):
    session = _session(
        queued_prompts=[
            {"text": "a", "transport": None},
            {"text": "b", "transport": None},
        ]
    )

    assert server._clear_queued_prompts("sid", session) == 2
    assert session["queued_prompts"] == []
    methods = [(event[0], event[2]) for event in emitted]
    assert ("session.queue_cleared", {"cleared": 2}) in methods
    # Every entry carries its slot now, so the cleared snapshot comes with the
    # empty list rather than just the new depth.
    assert (
        "session.queue",
        {"depth": 0, "entries": [], "max": server._QUEUE_MAX_DEPTH},
    ) in methods
    error = next(event[2] for event in emitted if event[0] == "error")
    assert "2 queued messages were cancelled" in error["message"]
    assert error["queue_cleared"] == 2


def test_clear_queued_prompts_stays_quiet_when_nothing_waits(emitted):
    session = _session()
    assert server._clear_queued_prompts("sid", session) == 0
    assert emitted == []


def test_failed_dispatch_requeues_the_entry_with_an_attempt(monkeypatch, emitted):
    def _boom(*a, **k):
        raise RuntimeError("prologue blew up")

    monkeypatch.setattr(server, "_run_prompt_submit", _boom)
    monkeypatch.setattr(server, "_schedule_queued_drain", lambda *a, **k: None)
    session = _session(queued_prompts=[{"attempts": 0, "text": "go", "transport": None}])

    server._drain_queued_prompt("r1", "sid", session)

    # Back at the head, one attempt spent, session free for the retry.
    assert [entry["text"] for entry in session["queued_prompts"]] == ["go"]
    assert session["queued_prompts"][0]["attempts"] == 1
    assert session["running"] is False
    error = next(event[2] for event in emitted if event[0] == "error")
    assert error["retryable"] is True


def test_entry_is_dropped_loudly_after_max_attempts(monkeypatch, emitted):
    def _boom(*a, **k):
        raise RuntimeError("prologue blew up")

    monkeypatch.setattr(server, "_run_prompt_submit", _boom)
    monkeypatch.setattr(server, "_schedule_queued_drain", lambda *a, **k: None)
    session = _session(
        queued_prompts=[
            {"attempts": server._QUEUE_MAX_ATTEMPTS - 1, "text": "poison", "transport": None}
        ]
    )

    server._drain_queued_prompt("r1", "sid", session)

    assert session["queued_prompts"] == []
    assert session["running"] is False
    error = next(event[2] for event in emitted if event[0] == "error")
    assert error["dropped"] is True
    assert "dropped" in error["message"]


def test_fallback_drain_does_not_start_a_thread_for_an_empty_queue(monkeypatch):
    started = []
    monkeypatch.setattr(
        server.threading, "Thread", lambda *a, **k: started.append(k) or types.SimpleNamespace(start=lambda: None)
    )

    server._schedule_queued_drain("sid", _session())

    assert started == []


def test_fallback_drain_fires_when_the_turn_tail_never_does(monkeypatch):
    """The turn tail is the normal path; when it is lost the timer must send."""
    fired = []

    class _Immediate:
        def __init__(self, target, **kwargs):
            self._target = target

        def start(self):
            self._target()

    monkeypatch.setattr(server.threading, "Thread", _Immediate)
    monkeypatch.setattr(server.time, "sleep", lambda s: None)
    monkeypatch.setattr(
        server, "_run_prompt_submit", lambda rid, sid, session, text: fired.append(text)
    )
    session = _session(queued_prompts=[{"attempts": 0, "text": "stranded", "transport": None}])

    server._schedule_queued_drain("sid", session, delay=0)

    assert fired == ["stranded"]


def test_a_failed_dispatch_re_arms_the_timer_it_was_called_from(
    monkeypatch, emitted, _isolated_queue_store
):
    """The retry is armed from *inside* the running timer, so it must not be refused.

    Guarding with "a thread is already alive for this session" matched the caller
    itself here, and the retry was silently never armed: one poison entry then
    froze everyone behind it.
    """
    sent = []
    calls = {"n": 0}

    class _Immediate:
        def __init__(self, target, **kwargs):
            self._target = target

        def start(self):
            self._target()

    def _submit(rid, sid, session, text):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("prologue blew up")
        sent.append(text)

    monkeypatch.setattr(server.threading, "Thread", _Immediate)
    monkeypatch.setattr(server.time, "sleep", lambda s: None)
    monkeypatch.setattr(server, "_run_prompt_submit", _submit)
    session = _session(queued_prompts=[{"attempts": 0, "text": "poison", "transport": None}])

    server._schedule_queued_drain("sid", session, delay=0)

    assert sent == ["poison"]
    assert session["queued_prompts"] == []


def test_a_new_schedule_supersedes_an_older_poll_loop(monkeypatch, _isolated_queue_store):
    """One live loop per session: the older one stands down instead of racing."""
    started = []
    fired = []

    class _Deferred:
        def __init__(self, target, **kwargs):
            self._target = target

        def start(self):
            started.append(self._target)

    monkeypatch.setattr(server.threading, "Thread", _Deferred)
    monkeypatch.setattr(server.time, "sleep", lambda s: None)
    monkeypatch.setattr(
        server, "_run_prompt_submit", lambda rid, sid, session, text: fired.append(text)
    )
    session = _session(queued_prompts=[{"attempts": 0, "text": "later", "transport": None}])

    server._schedule_queued_drain("sid", session, delay=0)
    server._schedule_queued_drain("sid", session, delay=0)

    started[0]()
    assert fired == []

    started[1]()
    assert fired == ["later"]


def test_restore_announces_before_it_sends(monkeypatch, emitted, _isolated_queue_store):
    scheduled = []
    monkeypatch.setattr(
        server, "_schedule_queued_drain", lambda sid, session, **k: scheduled.append(k)
    )
    server._enqueue_prompt(_session(), "from before the crash", "ws-1")

    session = _session()
    server._restore_pending_prompts("sid", session)

    assert ("session.queue_restored", {"restored": 1}) in [(e[0], e[2]) for e in emitted]
    assert scheduled == [{"delay": server._QUEUE_RESTORE_DELAY_S}]


def test_restore_is_silent_for_a_session_with_no_queue(emitted, _isolated_queue_store):
    server._restore_pending_prompts("sid", _session())
    assert emitted == []
