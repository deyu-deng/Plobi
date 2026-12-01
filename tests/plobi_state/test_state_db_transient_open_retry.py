"""state.db 瞬时打不开要能自愈，持续打不开要给出可读的领域错误（0.3.6 / A2）。

Regression 背景：errors.log 在 11-24 ~ 11-28 共 7 次 ``sqlite3.OperationalError:
disk I/O error`` + 2 次 ``unable to open database file``，叶子全部落在
``web_server.py`` 的 ``_open_session_db_for_profile``。这类错误原先既没有重试，
也没有被分类：裸 ``OperationalError`` 一路冒到 ASGI 层，变成一堆看不出库名和
原因的 500，``/api/sessions/*`` 直接不可用。

区分两类失败是这次修复的核心：
* **malformed**（schema 坏）——已有 repair 路径，行为不变；
* **transient**（句柄一时拿不到）——先短重试，仍失败抛 ``StateDBUnavailable``，
  让 HTTP 层回 503 而不是 500。
"""
import sqlite3

import pytest

import plobi_state
from plobi_state import SessionDB, StateDBUnavailable


class TestClassification:
    @pytest.mark.parametrize(
        "msg",
        [
            "disk I/O error",
            "unable to open database file",
            "database is locked",
            "attempt to write a readonly database",
        ],
        ids=["disk-io", "unable-open", "locked", "readonly"],
    )
    def test_transient_messages(self, msg):
        assert plobi_state._is_transient_state_open_error(
            sqlite3.OperationalError(msg)
        ) is True

    @pytest.mark.parametrize(
        "exc",
        [
            sqlite3.OperationalError("no such table: messages"),
            sqlite3.IntegrityError("UNIQUE constraint failed"),
            ValueError("nope"),
            StateDBUnavailable("already wrapped"),
        ],
        ids=["no-such-table", "integrity", "valueerror", "wrapped"],
    )
    def test_non_transient_left_alone(self, exc):
        assert plobi_state._is_transient_state_open_error(exc) is False


def _flaky_connect(target, failures):
    """返回一个「针对 target 的」connect：先抛掉 ``failures`` 里的事，再交给真 connect。

    只对指向 state.db 的连接生效——SessionDB 初始化过程中还会开 ``:memory:``
    的 FTS 探测库，那些不该被算进重试预算。
    """
    real_connect = sqlite3.connect
    wanted = str(target)
    calls = []

    def connect(*args, **kwargs):
        if args and str(args[0]) == wanted:
            calls.append(args)
            if failures:
                raise failures.pop(0)
        return real_connect(*args, **kwargs)

    return connect, calls


class TestOpenRetry:
    def test_recovers_after_one_disk_io_error(self, tmp_path, monkeypatch):
        target = tmp_path / "state.db"
        connect, calls = _flaky_connect(
            target, [sqlite3.OperationalError("disk I/O error")]
        )
        monkeypatch.setattr(plobi_state.sqlite3, "connect", connect)

        db = SessionDB(db_path=target)
        try:
            assert db._conn is not None
            assert len(calls) == 2
        finally:
            db._conn.close()

    def test_persistent_failure_raises_state_db_unavailable(
        self, tmp_path, monkeypatch
    ):
        failure = sqlite3.OperationalError("disk I/O error")
        target = tmp_path / "state.db"
        connect, calls = _flaky_connect(target, [failure] * 3)
        monkeypatch.setattr(plobi_state.sqlite3, "connect", connect)

        with pytest.raises(StateDBUnavailable) as ei:
            SessionDB(db_path=target)

        assert len(calls) == SessionDB._OPEN_MAX_RETRIES
        assert ei.value.db_path == target
        assert isinstance(ei.value.cause, sqlite3.OperationalError)
        assert "disk I/O error" in str(ei.value)

    def test_retry_budget_matches_delay_table(self):
        assert len(SessionDB._OPEN_RETRY_DELAYS_S) == (
            SessionDB._OPEN_MAX_RETRIES - 1
        )

    def test_non_transient_error_not_retried(self, tmp_path, monkeypatch):
        target = tmp_path / "state.db"
        connect, calls = _flaky_connect(
            target, [sqlite3.OperationalError("no such table: messages")]
        )
        monkeypatch.setattr(plobi_state.sqlite3, "connect", connect)

        with pytest.raises(sqlite3.OperationalError):
            SessionDB(db_path=target)
        assert len(calls) == 1

    def test_success_path_opens_once(self, tmp_path, monkeypatch):
        target = tmp_path / "state.db"
        connect, calls = _flaky_connect(target, [])
        monkeypatch.setattr(plobi_state.sqlite3, "connect", connect)

        db = SessionDB(db_path=target)
        try:
            assert len(calls) == 1
        finally:
            db._conn.close()
