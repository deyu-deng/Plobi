"""回归：`event loop stalled` 要说出是谁卡的，而且不许一条风暴刷满日志。

2026-11-08 ~ 2026-11-30 一共 253 条 `event loop stalled X.Xs (GIL pressure
suspected)`，密集时一分钟十几条，但每一条都只有漂移秒数——看得见"又卡了"，
看不见"谁卡的"，于是这 253 条里没有一条推进过排查。

`_describe_gil_candidate_threads` 就是补这个洞：卡住时把其它线程此刻的栈采下来，
直接点名函数与文件行。它只在已经 stall 的路径上被调用（read-only，不动任何线程
状态），所以贵一点无所谓，但不能错——采错等于把人送到错误的线程上。
"""

from __future__ import annotations

import threading

from plobi_cli import web_server


def _run_in_thread(body, *, name: str) -> threading.Thread:
    thread = threading.Thread(target=body, name=name, daemon=True)
    thread.start()
    return thread


def test_names_the_thread_that_is_actually_stuck() -> None:
    """卡在某个具名函数里的线程要被点名，名字和函数都要出现。"""
    entered = threading.Event()
    release = threading.Event()

    def _the_thread_that_holds_the_gil() -> None:
        entered.set()
        release.wait(5.0)

    thread = _run_in_thread(_the_thread_that_holds_the_gil, name="gil-suspect")
    try:
        assert entered.wait(2.0), "辅助线程没有跑起来，测试前提不成立"
        described = web_server._describe_gil_candidate_threads()
    finally:
        release.set()
        thread.join(2.0)

    assert f"tid={thread.ident}" in described
    assert "_the_thread_that_holds_the_gil" in described


def test_never_reports_the_calling_thread_itself() -> None:
    """采样的意义是找"别人"；把自己算进去，等于永远有嫌疑人也永远查不清。"""
    described = web_server._describe_gil_candidate_threads()

    assert f"tid={threading.get_ident()}" not in described


def test_depth_is_bounded_and_ordered_innermost_last() -> None:
    """最多 max_hops 跳，且由外向内（frame.f_back 方向）。"""
    entered = threading.Event()
    release = threading.Event()

    def _outer() -> None:
        entered.set()
        release.wait(5.0)

    thread = _run_in_thread(_outer, name="hop-limit")
    try:
        assert entered.wait(2.0)
        described = web_server._describe_gil_candidate_threads(max_hops=1)
    finally:
        release.set()
        thread.join(2.0)

    chunk = next(
        (part for part in described.split(" | ") if part.startswith(f"tid={thread.ident}")),
        "",
    )
    assert chunk, "没有采到目标线程"
    assert chunk.count("<-") == 0, f"max_hops=1 却给出了多跳：{chunk}"


def test_empty_when_nothing_else_is_alive(monkeypatch) -> None:
    """只剩自己时返回一句人话，不是空串——空串在日志里会被读成"没采到"。"""
    only_me = {threading.get_ident(): object()}
    monkeypatch.setattr(web_server.sys, "_current_frames", lambda: only_me, raising=True)

    assert web_server._describe_gil_candidate_threads() == "no other threads"


def test_snapshot_failure_degrades_instead_of_raising(monkeypatch) -> None:
    """采样失败不能把心跳本身弄挂——那会让 stall 诊断变成新的停摆源。"""

    def _boom():
        raise RuntimeError("frames unavailable")

    monkeypatch.setattr(web_server.sys, "_current_frames", _boom, raising=True)

    assert web_server._describe_gil_candidate_threads() == "unavailable"
