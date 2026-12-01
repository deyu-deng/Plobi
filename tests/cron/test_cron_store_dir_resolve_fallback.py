"""``use_cron_store*`` 的路径解析容错。

Windows 上 ``Path.resolve()`` 会抛 ``OSError [WinError 1450] 系统资源不足``（句柄紧张），
以前这一下会把 ``_list_cron_jobs_sync`` 里整个 profile 的作业列表打成异常。
现在解析失败退回 ``abspath``：落点仍可用，只降级记一条告警。
"""

from __future__ import annotations

import logging
import os
import pathlib

import pytest

from cron import jobs as cron_jobs


def _make_resolve_explode(target_name: str):
    """只让指定名字的路径 resolve 失败，其余照常——避免牵连同一段里的其它解析。"""

    original = pathlib.Path.resolve

    def _resolve(self, *args, **kwargs):
        if self.name == target_name:
            raise OSError(22, "系统资源不足")  # WinError 1450 在 Python 侧同样是 OSError
        return original(self, *args, **kwargs)

    return _resolve


@pytest.fixture
def restore_resolve(monkeypatch):
    def _install(target_name: str):
        monkeypatch.setattr(pathlib.Path, "resolve", _make_resolve_explode(target_name))

    return _install


def test_use_cron_store_dir_falls_back_to_abspath(tmp_path, restore_resolve, caplog):
    target = tmp_path / "cron" / "agents" / "ii-resolve-fails"
    target.mkdir(parents=True)
    restore_resolve(target.name)

    with caplog.at_level(logging.WARNING, logger="cron.jobs"):
        with cron_jobs.use_cron_store_dir(target):
            paths = cron_jobs._current_cron_store()

    expected = pathlib.Path(os.path.abspath(str(target)))
    assert paths.cron_dir == expected
    assert paths.jobs_file == expected / "jobs.json"
    assert paths.output_dir == expected / "output"
    assert "falling back to abspath" in caplog.text


def test_use_cron_store_falls_back_to_abspath(tmp_path, restore_resolve, caplog):
    home = tmp_path / "home-resolve-fails"
    home.mkdir()
    restore_resolve(home.name)

    with caplog.at_level(logging.WARNING, logger="cron.jobs"):
        with cron_jobs.use_cron_store(home):
            paths = cron_jobs._current_cron_store()

    expected_home = pathlib.Path(os.path.abspath(str(home)))
    assert paths.cron_dir == expected_home / "cron"
    assert paths.jobs_file == expected_home / "cron" / "jobs.json"
    assert "falling back to abspath" in caplog.text


def test_resolve_failure_does_not_leak_store_override(tmp_path, restore_resolve):
    """兜底只是降级，上下文必须照常复原——否则后续读写会钉死在错的那一份上。"""
    target = tmp_path / "cron" / "agents" / "ii-leak-check"
    target.mkdir(parents=True)
    restore_resolve(target.name)

    before = cron_jobs._current_cron_store().cron_dir
    with cron_jobs.use_cron_store_dir(target):
        assert cron_jobs._current_cron_store().cron_dir != before
    assert cron_jobs._current_cron_store().cron_dir == before


def test_normal_path_still_resolves_without_warning(tmp_path, caplog):
    """没出故障的那条路不许被兜底悄悄改掉，也不该刷告警。"""
    target = tmp_path / "cron" / "agents" / "ii-ok"
    target.mkdir(parents=True)

    with caplog.at_level(logging.WARNING, logger="cron.jobs"):
        with cron_jobs.use_cron_store_dir(target):
            paths = cron_jobs._current_cron_store()

    assert paths.cron_dir == target.resolve()
    assert "falling back to abspath" not in caplog.text


def test_resolve_helper_returns_absolute_path_for_relative_input(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    resolved = cron_jobs._resolve_store_dir("cron/agents/rel")
    assert resolved.is_absolute()
    assert resolved == (tmp_path / "cron" / "agents" / "rel").resolve()
