"""回归：`agent initialization timed out` 那一句话，得同时说清"谁发起"和"停在哪"。

2026-11-22 10:29 现场只有一串标准库帧（http_proxy ← connection ← http11 ← sync.read），
看着像"网络卡了"；11-23 22:24 又是纯 urllib 帧（request.http_open ← client.getresponse
← socket.readinto），同样把人指向网络。于是补了"只留项目帧"的过滤——结果又走到另一个
极端：卡在 httpx/httpcore 里的那类阻塞，项目帧只能说明"谁发起的"，看不到"停在哪一层"。

最终形态是两半都要：最后 3 个项目帧 + 尾部 3 帧。这里钉住的就是这个组合。
"""

from __future__ import annotations

import threading

import pytest

from tui_gateway.server import _build_stack_hint


@pytest.fixture()
def stuck_thread():
    """一条真正卡住的线程，栈里同时有本测试文件的帧和 threading 的帧。"""
    entered = threading.Event()
    release = threading.Event()

    def _the_blocking_probe() -> None:
        entered.set()
        release.wait(5.0)

    thread = threading.Thread(target=_the_blocking_probe, name="agent-build-probe", daemon=True)
    thread.start()
    assert entered.wait(2.0), "辅助线程没跑起来，测试前提不成立"
    try:
        yield thread
    finally:
        release.set()
        thread.join(2.0)


def test_hint_names_the_project_frame_that_started_the_block(stuck_thread) -> None:
    hint = _build_stack_hint({"agent_build_thread": stuck_thread})

    assert "_the_blocking_probe" in hint


def test_hint_also_shows_the_library_frame_it_is_stuck_in(stuck_thread) -> None:
    """只有项目帧时读者仍不知道它卡在 wait/read/connect 的哪一层。"""
    hint = _build_stack_hint({"agent_build_thread": stuck_thread})

    assert "wait" in hint


def test_hint_is_prefixed_and_short_enough_for_a_toast(stuck_thread) -> None:
    """这句话要过 RPC 进 toast，长度必须受控。"""
    hint = _build_stack_hint({"agent_build_thread": stuck_thread})

    assert hint.startswith("（卡在：")
    assert len(hint) <= 600


def test_missing_build_thread_is_reported_explicitly() -> None:
    """没有线程可采时说"没起"，而不是给一个空括号让读者猜。"""
    hint = _build_stack_hint({})

    assert "agent_build_started" in hint


def test_dead_build_thread_is_reported_explicitly() -> None:
    """线程已经没了、ready 却没 set：要说"建到一半被杀"。"""

    def _quick() -> None:
        return

    thread = threading.Thread(target=_quick, name="agent-build-done", daemon=True)
    thread.start()
    thread.join(2.0)

    hint = _build_stack_hint({"agent_build_thread": thread})

    assert "已经不在" in hint
