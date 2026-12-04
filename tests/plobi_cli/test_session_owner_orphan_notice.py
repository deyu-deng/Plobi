"""回归：孤儿归属只记一次，且不再用 WARNING 冒充"每次开机都在出事"。

2026-11-28 17:18 / 11-28 19:44 / 11-29 19:24，agent.log 里同样的两条
`session chan_... carries agent_id='nuandong' which is not in the roster` 反复出现。
代码本来就有"同一个值只喊一次"，但那只挡得住同一进程——`_unknown_agent_owner_warned`
是模块级 set，进程一重启就空了，于是一个 11-25 就删掉的 Agent 每次开机都再喊一遍。

它降级到指挥本身是对的（会话照常能用），所以这不是故障而是兼容路径，级别应当是
INFO；消息里则要给出人能动手的那句话。这两件事都要钉住。
"""

from __future__ import annotations

import logging

import pytest

from plobi_cli import web_server

_ORPHAN = "ghost-agent-never-in-roster"


@pytest.fixture(autouse=True)
def _forget_orphan() -> None:
    web_server._unknown_agent_owner_warned.discard(_ORPHAN)


def _orphan_records(caplog) -> list[logging.LogRecord]:
    return [
        r for r in caplog.records
        if _ORPHAN in r.getMessage() and "roster" in r.getMessage()
    ]


def test_orphan_owner_is_downgraded_to_l1(caplog) -> None:
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    owner = web_server._session_owner(
        {"id": "chan_orphan", "agent_id": _ORPHAN}, {"someone-else"}
    )

    assert owner == ""


def test_orphan_notice_is_info_not_warning(caplog) -> None:
    """级别是本条修复的实质：WARNING 留给出事的人，不留给出不了事的人。"""
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    web_server._session_owner({"id": "chan_orphan", "agent_id": _ORPHAN}, set())

    records = _orphan_records(caplog)
    assert len(records) == 1, [r.getMessage() for r in caplog.records]
    assert records[0].levelno == logging.INFO
    assert records[0].levelno != logging.WARNING


def test_orphan_notice_says_what_the_reader_can_do(caplog) -> None:
    """只报"不在名册"等于把结论丢给读者，要写清后果与出路。"""
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    web_server._session_owner({"id": "chan_orphan", "agent_id": _ORPHAN}, set())

    message = _orphan_records(caplog)[0].getMessage()
    assert "showing it as conductor" in message
    assert "recreate that Agent" in message


def test_same_orphan_is_reported_once_per_process(caplog) -> None:
    """同一个孤儿归属只记一次，否则一个多次被扫到的会话能刷满整页。"""
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    for sid in ("chan_a", "chan_b", "chan_c"):
        assert web_server._session_owner({"id": sid, "agent_id": _ORPHAN}, set()) == ""

    assert len(_orphan_records(caplog)) == 1


def test_known_owner_passes_through_untouched(caplog) -> None:
    """名册里有的归属必须原样返回——大小写与中文都不许被抹平。"""
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    assert web_server._session_owner(
        {"id": "chan_ok", "agent_id": "中国近现代人物研究"}, {"中国近现代人物研究"}
    ) == "中国近现代人物研究"
    assert _orphan_records(caplog) == []


def test_blank_owner_stays_l1(caplog) -> None:
    """空串本来就是指挥，不是孤儿，不该因此被记一笔。"""
    caplog.set_level(logging.DEBUG, logger=web_server._log.name)

    assert web_server._session_owner({"id": "chan_l1", "agent_id": ""}, {"x"}) == ""
    assert caplog.records == []
