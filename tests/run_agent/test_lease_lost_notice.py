"""A turn refused by the session lease must reach the user, not just the log.

S2 multi-device: when another device takes a conversation over, the local
``append_message`` raises ``SessionLeaseLostError``, the whole turn is dropped
and nothing is written to state.db. Before this notice existed the only trace
was ``logger.error(...this turn was not persisted)`` — invisible to the desktop,
so the user simply watched their message vanish. These tests pin the notice the
driver now receives.
"""

import os
import tempfile
from pathlib import Path
from unittest.mock import patch

SESSION_ID = "test-lease-lost-notice"


def _make_agent(session_db, session_id=SESSION_ID):
    with patch.dict(os.environ, {"OPENROUTER_API_KEY": "test-key"}):
        from run_agent import AIAgent

        agent = AIAgent(
            api_key="test-key",
            base_url="https://openrouter.ai/api/v1",
            model="test/model",
            quiet_mode=True,
            session_db=session_db,
            session_id=session_id,
            skip_context_files=True,
            skip_memory=True,
        )
    agent._ensure_db_session()
    return agent


def _flush_against_lost_lease(agent, session_db):
    """Make the DB reject writes the way a lost lease does, then flush a turn."""
    from plobi_state import SessionLeaseLostError

    def _refuse(**_kwargs):
        raise SessionLeaseLostError(SESSION_ID, holder="other-mac", local_device="this-mac", epoch=7)

    session_db.append_message = _refuse
    turn = [
        {"role": "user", "content": "question that must not disappear silently"},
        {"role": "assistant", "content": "answer"},
    ]
    agent._flush_messages_to_session_db(turn, [])


class TestLeaseLostNotice:
    def test_flush_emits_a_sticky_error_notice_the_driver_can_render(self):
        from plobi_state import SessionDB

        from run_agent import LEASE_LOST_NOTICE_KEY

        with tempfile.TemporaryDirectory() as tmpdir:
            db = SessionDB(db_path=Path(tmpdir) / "t.db")
            try:
                agent = _make_agent(db)
                notices = []
                agent.notice_callback = notices.append

                _flush_against_lost_lease(agent, db)

                assert len(notices) == 1
                notice = notices[0]
                assert notice.key == LEASE_LOST_NOTICE_KEY
                # A lost turn is an error, and it must stay on screen until the
                # user deals with it — not a 5s toast they can blink past.
                assert notice.level == "error"
                assert notice.kind == "sticky"
                assert notice.id == LEASE_LOST_NOTICE_KEY
                assert "not saved" in notice.text
                assert "other-mac" in notice.text
                # The lease loss is still recorded for any other caller.
                assert agent._session_lease_lost is not None
            finally:
                db.close()

    def test_a_failing_notice_callback_does_not_break_the_flush(self):
        """D-D fail-open: a broken driver must never take the agent loop down."""
        from plobi_state import SessionDB

        with tempfile.TemporaryDirectory() as tmpdir:
            db = SessionDB(db_path=Path(tmpdir) / "t.db")
            try:
                agent = _make_agent(db)

                def _boom(_notice):
                    raise RuntimeError("driver exploded")

                agent.notice_callback = _boom

                # No exception escapes, and the loss is still recorded.
                _flush_against_lost_lease(agent, db)

                assert agent._session_lease_lost is not None
            finally:
                db.close()
