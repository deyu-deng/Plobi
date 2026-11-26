"""Tests for the mounted-folder environment.

The load-bearing guarantees here are:

1. no ``FileSyncManager`` is ever created (no mirror, no cache, no sync-back);
2. a path that escapes the whitelisted root is rejected before it reaches SSH;
3. an unreachable device raises ``DEVICE_OFFLINE`` instead of falling back.

SSH is stubbed out throughout — these tests must not open sockets.
"""

from __future__ import annotations

import subprocess

import pytest

from tools.environments import mounted
from tools.environments.mounted import (
    DeviceOfflineError,
    MountedFolderEnvironment,
    PathOutsideMountError,
    normalize_root,
    resolve_within_root,
)

ROOT = "/srv/share/docs"


@pytest.fixture
def env(monkeypatch):
    """A MountedFolderEnvironment with all SSH I/O stubbed."""
    monkeypatch.setattr(mounted, "_ensure_ssh_available", lambda: None)
    monkeypatch.setattr(
        MountedFolderEnvironment, "_establish_connection", lambda self: None
    )
    monkeypatch.setattr(
        MountedFolderEnvironment, "_detect_remote_home", lambda self: "/home/u"
    )
    monkeypatch.setattr(MountedFolderEnvironment, "init_session", lambda self: None)
    return MountedFolderEnvironment(
        host="192.168.1.50", user="u", remote_root=ROOT, alias="win-pc"
    )


# ----------------------------------------------------------------------
# Root validation
# ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("/srv/share/docs", "/srv/share/docs"),
        ("/srv/share/docs/", "/srv/share/docs"),
        ("/srv//share/./docs", "/srv/share/docs"),
    ],
)
def test_normalize_root_accepts_absolute_posix(raw, expected):
    assert normalize_root(raw) == expected


@pytest.mark.parametrize("raw", ["", "/", "rel/path", "~", "  "])
def test_normalize_root_rejects_non_absolute_or_root(raw):
    with pytest.raises(PathOutsideMountError):
        normalize_root(raw)


# ----------------------------------------------------------------------
# Windows drive roots (the Mac <-> Windows case)
# ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("D:\\Courses", "D:/Courses"),
        ("D:/Courses", "D:/Courses"),
        ("d:\\Courses\\电工", "D:/Courses/电工"),
        ("D:\\Courses\\", "D:/Courses"),
    ],
)
def test_normalize_root_accepts_windows_drive(raw, expected):
    assert normalize_root(raw) == expected


@pytest.mark.parametrize("raw", ["D:", "D:/", "d:\\", "C:"])
def test_normalize_root_refuses_bare_drive(raw):
    """Mounting an entire volume is never an accident-free default."""
    with pytest.raises(PathOutsideMountError):
        normalize_root(raw)


def test_windows_root_resolves_backslashes():
    assert resolve_within_root("D:/Courses", "lab\\x.txt") == "D:/Courses/lab/x.txt"


def test_windows_root_accepts_absolute_same_drive():
    assert (
        resolve_within_root("D:/Courses", "D:/Courses/a.txt") == "D:/Courses/a.txt"
    )


@pytest.mark.parametrize("path", ["..\\..\\Windows\\System32", "../etc", "E:/other"])
def test_windows_root_rejects_escapes(path):
    with pytest.raises(PathOutsideMountError):
        resolve_within_root("D:/Courses", path)


# ----------------------------------------------------------------------
# Containment
# ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "path,expected",
    [
        (".", ROOT),
        ("report.md", f"{ROOT}/report.md"),
        ("sub/lab1.pdf", f"{ROOT}/sub/lab1.pdf"),
        ("sub/../b.txt", f"{ROOT}/b.txt"),
        (f"{ROOT}/a.txt", f"{ROOT}/a.txt"),
    ],
)
def test_resolve_allows_paths_inside_root(path, expected):
    assert resolve_within_root(ROOT, path) == expected


@pytest.mark.parametrize(
    "path",
    [
        "../etc/passwd",
        "sub/../../../etc/passwd",
        "/etc/passwd",
        "/srv/share/docs-evil/x",
        "",
    ],
)
def test_resolve_rejects_escapes(path):
    with pytest.raises(PathOutsideMountError):
        resolve_within_root(ROOT, path)


def test_resolve_expands_tilde_when_home_is_inside_root():
    assert (
        resolve_within_root(ROOT, "~/x", home=f"{ROOT}/home/u") == f"{ROOT}/home/u/x"
    )


def test_resolve_rejects_tilde_when_home_leads_outside_root():
    """`~` must not become a back door out of the mount."""
    with pytest.raises(PathOutsideMountError):
        resolve_within_root(ROOT, "~/x", home="/home/u")


def test_resolve_rejects_tilde_without_known_home():
    with pytest.raises(PathOutsideMountError):
        resolve_within_root(ROOT, "~/x")


def test_env_resolve_rejects_home_outside_mount(env):
    """The remote home is not part of the mount, so `~` is refused outright."""
    with pytest.raises(PathOutsideMountError):
        env.resolve("~")


# ----------------------------------------------------------------------
# No-mirror guarantees
# ----------------------------------------------------------------------


def test_no_sync_manager_is_created(env):
    """The whole point: a mount never mirrors files."""
    assert env._sync_manager is None


def test_before_execute_never_syncs(env):
    """SSHEnvironment syncs before each execute; a mount must not."""
    assert env._before_execute() is None


def test_ensure_remote_dirs_is_inert(env):
    """The mount root belongs to the user — do not scaffold ~/.plobi in it."""
    assert env._ensure_remote_dirs() is None


def test_cleanup_does_not_sync_back(env):
    """Teardown must not download remote state; it only closes the socket."""
    env.cleanup()  # would raise AttributeError if it reached sync_back


# ----------------------------------------------------------------------
# Liveness / offline semantics
# ----------------------------------------------------------------------


def test_probe_returns_false_on_transport_error(env, monkeypatch):
    def boom(*a, **kw):
        raise OSError("no route to host")

    monkeypatch.setattr(subprocess, "run", boom)
    assert env.probe() is False


def test_probe_returns_false_on_nonzero_exit(env, monkeypatch):
    monkeypatch.setattr(
        subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess(a, 255, "", "")
    )
    assert env.probe() is False


def test_ensure_online_raises_device_offline(env, monkeypatch):
    monkeypatch.setattr(MountedFolderEnvironment, "probe", lambda self: False)
    with pytest.raises(DeviceOfflineError) as exc:
        env.ensure_online()
    assert exc.value.code == "DEVICE_OFFLINE"
    # The message must state that no fallback happens — that is the contract.
    assert "fall back" in str(exc.value)


def test_ensure_online_passes_when_reachable(env, monkeypatch):
    monkeypatch.setattr(MountedFolderEnvironment, "probe", lambda self: True)
    assert env.ensure_online() is None


# ----------------------------------------------------------------------
# Symlink escape
# ----------------------------------------------------------------------


def test_real_path_check_rejects_symlink_escape(env, monkeypatch):
    monkeypatch.setattr(
        MountedFolderEnvironment,
        "execute",
        lambda self, cmd, **kw: {"output": "/etc\n", "returncode": 0},
    )
    with pytest.raises(PathOutsideMountError):
        env.assert_real_path_within_root("sub/b.txt")


def test_real_path_check_accepts_inside(env, monkeypatch):
    monkeypatch.setattr(
        MountedFolderEnvironment,
        "execute",
        lambda self, cmd, **kw: {"output": f"{ROOT}/sub\n", "returncode": 0},
    )
    assert env.assert_real_path_within_root("sub/b.txt") == f"{ROOT}/sub/b.txt"


# ----------------------------------------------------------------------
# Misc
# ----------------------------------------------------------------------


def test_alias_defaults_to_host(monkeypatch):
    monkeypatch.setattr(mounted, "_ensure_ssh_available", lambda: None)
    monkeypatch.setattr(
        MountedFolderEnvironment, "_establish_connection", lambda self: None
    )
    monkeypatch.setattr(
        MountedFolderEnvironment, "_detect_remote_home", lambda self: "/home/u"
    )
    monkeypatch.setattr(MountedFolderEnvironment, "init_session", lambda self: None)
    e = MountedFolderEnvironment(host="10.0.0.9", user="u", remote_root=ROOT)
    assert e.alias == "10.0.0.9"


def test_control_socket_is_short_enough_for_macos(env):
    """macOS caps sun_path at 104 bytes; the hashed socket must fit."""
    assert len(str(env.control_socket)) < 104


# ----------------------------------------------------------------------
# Root spelling: configured path vs. remote canonical path
#
# ``pwd -P`` rewrites symlinked roots (``/var/x`` -> ``/private/var/x`` on
# macOS). Containment must accept both spellings or every legitimate path
# under the mount reads as an escape.
# ----------------------------------------------------------------------


def _bare_env(root, resolved=None, cwd=None, home="/home/u"):
    """Build an environment without touching SSH."""
    env = MountedFolderEnvironment.__new__(MountedFolderEnvironment)
    env.remote_root = root
    env.remote_root_resolved = resolved
    env.cwd = cwd or root
    env._remote_home = home
    return env


def test_root_candidates_includes_resolved_spelling():
    env = _bare_env("/var/data/docs", "/private/var/data/docs")
    assert env.root_candidates == ["/var/data/docs", "/private/var/data/docs"]


def test_root_candidates_dedupes_when_identical():
    env = _bare_env("/srv/data", None)
    assert env.root_candidates == ["/srv/data"]


def test_resolve_accepts_relative_path_when_cwd_is_canonical():
    env = _bare_env("/var/data/docs", "/private/var/data/docs", cwd="/private/var/data/docs")
    assert env.resolve("note.txt") == "/private/var/data/docs/note.txt"


def test_resolve_accepts_absolute_path_in_configured_spelling():
    env = _bare_env("/var/data/docs", "/private/var/data/docs", cwd="/private/var/data/docs")
    assert env.resolve("/var/data/docs/a.txt") == "/var/data/docs/a.txt"


def test_resolve_still_blocks_escape_with_two_spellings():
    env = _bare_env("/var/data/docs", "/private/var/data/docs", cwd="/private/var/data/docs")
    with pytest.raises(PathOutsideMountError):
        env.resolve("../../../../etc/passwd")


def test_resolve_blocks_sibling_sharing_prefix():
    """A second spelling must not widen the mount to a sibling directory."""
    env = _bare_env("/var/data/docs", "/private/var/data/docs", cwd="/private/var/data/docs")
    with pytest.raises(PathOutsideMountError):
        env.resolve("/private/var/data/docs-private/x")
