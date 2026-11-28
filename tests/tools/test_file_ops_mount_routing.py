"""Tests for routing file operations to a mounted device.

This is the seam between "a path the agent typed" and "which machine executes the
read". Both directions of a mistake are expensive: a remote path served from the
local disk writes the wrong file, and a local path sent to a device fails loudly
for no reason.
"""

from __future__ import annotations

import pytest

from tools import file_tools
from tools.mounted_folders import (
    MountedFolder,
    MountedFolderRegistry,
    UnknownMountError,
)


def _folder(**kw) -> MountedFolder:
    base = dict(
        id="win01",
        label="Windows 桌面",
        host="192.168.1.50",
        user="xgbc",
        remote_root="D:/Courses",
    )
    base.update(kw)
    return MountedFolder(**base)


class _FakeMountEnv:
    """Stand-in for MountedFolderEnvironment: records commands, never connects.

    Real environments establish an SSH connection in ``__init__``; the routing
    tests are about which object gets picked, so they must not touch the network.
    """

    def __init__(self, folder: MountedFolder):
        self.folder = folder
        self.remote_root = folder.remote_root
        self.commands: list[str] = []

    def execute(self, command, cwd="", **kwargs):
        self.commands.append(command)
        return {"output": "", "returncode": 0}


@pytest.fixture
def registry(tmp_path, monkeypatch):
    reg = MountedFolderRegistry(tmp_path / "mounted_folders.json")
    reg.add(_folder(), persist=False)
    envs: dict[str, _FakeMountEnv] = {}
    monkeypatch.setattr(
        reg,
        "environment",
        lambda folder: envs.setdefault(folder.id, _FakeMountEnv(folder)),
    )
    monkeypatch.setattr("tools.mounted_folders.get_registry", lambda: reg)
    file_tools.clear_file_ops_cache()
    yield reg
    file_tools.clear_file_ops_cache()


def test_scheme_path_routes_to_mount(registry):
    ops = file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt")
    assert ops.env.remote_root == "D:/Courses"


def test_bare_path_under_mount_root_routes_to_mount(registry):
    ops = file_tools._get_file_ops_for_path("D:/Courses/hw/b.txt")
    assert ops.env.remote_root == "D:/Courses"


def test_local_path_falls_back_to_local_ops(registry, monkeypatch):
    sentinel = object()
    monkeypatch.setattr(
        file_tools, "_get_file_ops", lambda task_id="default": sentinel
    )
    assert file_tools._get_file_ops_for_path("/Users/ciel/notes.md") is sentinel


def test_empty_path_is_local(registry, monkeypatch):
    sentinel = object()
    monkeypatch.setattr(
        file_tools, "_get_file_ops", lambda task_id="default": sentinel
    )
    assert file_tools._get_file_ops_for_path("") is sentinel


def test_no_registry_entries_means_local(tmp_path, monkeypatch):
    empty = MountedFolderRegistry(tmp_path / "empty.json")
    monkeypatch.setattr("tools.mounted_folders.get_registry", lambda: empty)
    sentinel = object()
    monkeypatch.setattr(
        file_tools, "_get_file_ops", lambda task_id="default": sentinel
    )
    assert file_tools._get_file_ops_for_path("D:/Courses/a.txt") is sentinel


def test_routing_is_cached_per_mount(registry):
    first = file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt")
    second = file_tools._get_file_ops_for_path("win01://D:/Courses/b.txt")
    assert first is second
    assert "mount:win01:default" in file_tools._file_ops_cache


def test_cache_is_partitioned_by_task(registry):
    one = file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt", "t1")
    two = file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt", "t2")
    assert one is not two


def test_unknown_scheme_raises_instead_of_going_local(registry):
    with pytest.raises(UnknownMountError):
        file_tools._get_file_ops_for_path("win99://D:/x.txt")


def test_clear_cache_drops_mount_entries_for_one_task(registry):
    file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt", "t1")
    file_tools._get_file_ops_for_path("win01://D:/Courses/a.txt", "t2")
    file_tools.clear_file_ops_cache("t1")
    assert "mount:win01:t1" not in file_tools._file_ops_cache
    assert "mount:win01:t2" in file_tools._file_ops_cache
