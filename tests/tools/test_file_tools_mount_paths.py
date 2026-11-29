"""Tests for the four file tools operating on a mounted (remote) folder.

The contract under test: a ``<device>://<path>`` target reaches the device that
owns it, the scheme never leaks into the remote shell, and nothing on that path
touches the host's ``os.path``/``Path`` assumptions. Both halves matter — a scheme
anchored to the local base dir silently reads a same-named local file, and a local
file routed to the device fails for a reason the user never asked about.
"""

from __future__ import annotations

import pytest

from tools import file_tools, file_operations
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
    """Records remote commands instead of connecting, so routing can be asserted."""

    def __init__(self, folder: MountedFolder, output: str = ""):
        self.folder = folder
        self.remote_root = folder.remote_root
        self.cwd = "/"
        self.output = output
        self.commands: list[str] = []

    def execute(self, command, cwd="", **kwargs):
        self.commands.append(command)
        return {"output": self.output, "returncode": 0}

    def single_command(self) -> str:
        return "\n".join(self.commands)


@pytest.fixture
def mount(tmp_path, monkeypatch):
    reg = MountedFolderRegistry(tmp_path / "mounted_folders.json")
    reg.add(_folder(), persist=False)
    env = _FakeMountEnv(_folder(), output="hello remote\n")
    monkeypatch.setattr(reg, "environment", lambda folder: env)
    monkeypatch.setattr("tools.mounted_folders.get_registry", lambda: reg)
    file_tools.clear_file_ops_cache()
    yield env
    file_tools.clear_file_ops_cache()


def test_scheme_path_is_not_resolved_locally(mount):
    resolved = file_tools._resolve_path_for_task("win01://D:/Courses/a.txt")
    assert str(resolved) == "D:/Courses/a.txt"


def test_bare_path_inside_mount_root_stays_remote(mount):
    resolved = file_tools._resolve_path_for_task("D:/Courses/sub/b.txt")
    assert str(resolved) == "D:/Courses/sub/b.txt"


def test_unknown_scheme_raises_instead_of_falling_back_local(mount):
    with pytest.raises(UnknownMountError):
        file_tools._resolve_path_for_task("nosuch://D:/Courses/a.txt")


def test_unknown_scheme_never_reaches_the_local_disk(mount):
    with pytest.raises(UnknownMountError):
        file_tools._get_file_ops_for_path("nosuch://D:/Courses/a.txt")


def test_read_file_tool_sends_remote_path_not_scheme(mount):
    file_tools.read_file_tool("win01://D:/Courses/readme.md")
    assert "win01://" not in mount.single_command()
    assert "D:/Courses/readme.md" in mount.single_command()


def test_write_file_tool_sends_remote_path_not_scheme(mount):
    file_tools.write_file_tool("win01://D:/Courses/out.txt", "body")
    assert "win01://" not in mount.single_command()
    assert "D:/Courses/out.txt" in mount.single_command()


def test_search_tool_targets_the_mount_root(mount):
    file_tools.search_tool("needle", path="win01://D:/Courses")
    assert "win01://" not in mount.single_command()
    assert "D:/Courses" in mount.single_command()


def test_patch_tool_routes_to_mount(mount):
    file_tools.patch_tool(
        mode="replace",
        path="win01://D:/Courses/code.py",
        old_string="a = 1",
        new_string="a = 2",
    )
    assert "win01://" not in mount.single_command()
    assert "D:/Courses/code.py" in mount.single_command()


def test_path_stats_reads_local_file_without_ssh(tmp_path):
    target = tmp_path / "local.txt"
    target.write_text("abc", encoding="utf-8")
    size, mtime = file_tools._path_stats(str(target))
    assert size == 3
    assert mtime > 0


def test_path_stats_uses_remote_stat_for_mount(mount):
    mount.output = "42 1700000000\n"
    stats = file_tools._path_stats("win01://D:/Courses/a.txt")
    assert stats == (42, 1700000000.0)
    assert "stat -c" in mount.single_command()


def test_stat_path_returns_none_when_device_cannot_answer(mount):
    mount.output = ""
    ops = file_operations.ShellFileOperations(mount)
    assert ops.stat_path("D:/Courses/a.txt") is None
