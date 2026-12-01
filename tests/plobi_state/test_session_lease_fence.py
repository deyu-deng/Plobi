"""S2 会话租约的 fencing 行为。

这些用例锁住的是「谁能写」这一件事，而不是租约表的每一条字段：
单机路径必须零成本，多端路径必须只有一个主，旧主回来必须被挡住。
"""

import sqlite3

import pytest

from plobi_state import SessionDB, SessionLeaseLostError


@pytest.fixture()
def db_factory(tmp_path):
    path = tmp_path / "state.db"

    def make(device_id: str) -> SessionDB:
        db = SessionDB(path, device_id_provider=lambda: device_id)
        db.create_session("s1", source="test", model="m")
        return db

    return make


def test_write_allowed_when_nobody_holds_lease(db_factory):
    db = db_factory("devA")
    db.append_message(session_id="s1", role="user", content="hello")
    assert db.read_session_lease("s1")["owner"] == ""


def test_holder_can_write_and_peer_is_fenced(db_factory):
    db_a = db_factory("devA")
    result = db_a.try_acquire_session_lease("s1", "devA")
    assert result["acquired"] and result["epoch"] == 1

    db_b = db_factory("devB")
    blocked = db_b.try_acquire_session_lease("s1", "devB")
    assert blocked["reason"] == "held_by_peer"

    db_a.append_message(session_id="s1", role="user", content="owner writes")
    with pytest.raises(SessionLeaseLostError) as excinfo:
        db_b.append_message(session_id="s1", role="user", content="peer writes")
    assert excinfo.value.holder == "devA"
    assert excinfo.value.local_device == "devB"


def test_takeover_bumps_epoch_and_fences_old_holder(db_factory):
    db_a = db_factory("devA")
    db_a.try_acquire_session_lease("s1", "devA", ttl_seconds=0.0)

    db_b = db_factory("devB")
    taken = db_b.try_acquire_session_lease("s1", "devB", ttl_seconds=0.0, grace_seconds=0.0)
    assert taken["acquired"] and taken["reason"] == "takeover" and taken["epoch"] == 2

    db_b.append_message(session_id="s1", role="user", content="new owner writes")
    with pytest.raises(SessionLeaseLostError):
        db_a.append_message(session_id="s1", role="user", content="stale writer")


def test_release_unlocks_writes_for_everyone(db_factory):
    db_a = db_factory("devA")
    db_a.try_acquire_session_lease("s1", "devA")
    assert db_a.release_session_lease("s1", "devA")

    db_b = db_factory("devB")
    db_b.append_message(session_id="s1", role="user", content="after release")
    assert db_b.read_session_lease("s1")["owner"] == ""


def test_release_is_ownership_checked(db_factory):
    db_a = db_factory("devA")
    db_a.try_acquire_session_lease("s1", "devA")
    db_b = db_factory("devB")
    assert db_b.release_session_lease("s1", "devB") is False
    assert db_b.read_session_lease("s1")["owner"] == "devA"


def test_bulk_replace_is_fenced_too(db_factory):
    db_a = db_factory("devA")
    db_a.try_acquire_session_lease("s1", "devA")
    db_b = db_factory("devB")
    with pytest.raises(SessionLeaseLostError):
        db_b.replace_messages("s1", [{"role": "user", "content": "rewrite"}])


def test_unknown_local_identity_fails_open(db_factory):
    """身份取不到时放行：身份子系统坏掉不能变成整库禁写。"""
    db_a = db_factory("devA")
    db_a.try_acquire_session_lease("s1", "devA")

    db_anon = db_factory("")
    db_anon.append_message(session_id="s1", role="user", content="anonymous writer")


def test_fence_defers_to_foreign_key_for_missing_session(db_factory):
    """fence 不负责判断会话是否存在，那是外键的活。"""
    db = db_factory("devA")
    with pytest.raises(sqlite3.IntegrityError):
        db.append_message(session_id="never-created", role="user", content="x")


def test_lease_survives_reopen(tmp_path):
    path = tmp_path / "state.db"
    db = SessionDB(path, device_id_provider=lambda: "devA")
    db.create_session("s1", source="test", model="m")
    db.try_acquire_session_lease("s1", "devA")
    epoch = db.read_session_lease("s1")["epoch"]
    db.close()

    reopened = SessionDB(path, device_id_provider=lambda: "devB")
    lease = reopened.read_session_lease("s1")
    assert lease["owner"] == "devA"
    assert lease["epoch"] == epoch
