"""Tests for the mounted-folder registry.

Focus: path routing (longest-prefix, explicit scheme, no silent fallback) and
the rule that a corrupt registry must never be mistaken for "no mounts" —
that would quietly route every remote path to the local disk.
"""

from __future__ import annotations

import json

import pytest

from tools.mounted_folders import (
    MountedFolder,
    MountedFolderRegistry,
    UnknownMountError,
)


def make_folder(**kw) -> MountedFolder:
    base = dict(
        id="win01",
        label="Windows 桌面",
        host="192.168.1.50",
        user="xgbc",
        remote_root="D:/Courses",
    )
    base.update(kw)
    return MountedFolder(**base)


@pytest.fixture
def registry(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    cfg.write_text(
        json.dumps(
            {
                "version": 1,
                "folders": [
                    {
                        "id": "win01",
                        "label": "Windows 桌面",
                        "host": "192.168.1.50",
                        "user": "xgbc",
                        "remote_root": "D:/Courses",
                    },
                    {
                        "id": "mac02",
                        "label": "Mac 实验课",
                        "host": "100.64.0.9",
                        "user": "ciel",
                        "remote_root": "/srv/data",
                    },
                    {
                        "id": "mac02sub",
                        "label": "Mac 子目录",
                        "host": "100.64.0.9",
                        "user": "ciel",
                        "remote_root": "/srv/data/docs",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    return MountedFolderRegistry(cfg)


# ----------------------------------------------------------------------
# Loading
# ----------------------------------------------------------------------


def test_missing_registry_yields_no_mounts(tmp_path):
    reg = MountedFolderRegistry(tmp_path / "nope.json")
    assert reg.folders == ()


def test_loads_all_folders(registry):
    assert [f.id for f in registry.folders] == ["win01", "mac02", "mac02sub"]


def test_corrupt_registry_raises(tmp_path):
    cfg = tmp_path / "bad.json"
    cfg.write_text("{not json", encoding="utf-8")
    with pytest.raises(RuntimeError):
        MountedFolderRegistry(cfg)


def test_invalid_entry_is_skipped_not_fatal(tmp_path):
    cfg = tmp_path / "partial.json"
    cfg.write_text(
        json.dumps({"folders": [{"id": "x"}, {"id": "ok", "host": "h", "user": "u",
                                 "remote_root": "/srv/a"}]}),
        encoding="utf-8",
    )
    reg = MountedFolderRegistry(cfg)
    assert [f.id for f in reg.folders] == ["ok"]


def test_duplicate_ids_rejected(tmp_path):
    cfg = tmp_path / "dup.json"
    entry = {"id": "a", "host": "h", "user": "u", "remote_root": "/srv/a"}
    cfg.write_text(json.dumps({"folders": [entry, dict(entry)]}), encoding="utf-8")
    with pytest.raises(ValueError):
        MountedFolderRegistry(cfg)


# ----------------------------------------------------------------------
# Persistence round-trip
# ----------------------------------------------------------------------


def test_add_persists_and_reloads(tmp_path):
    cfg = tmp_path / "r.json"
    reg = MountedFolderRegistry(cfg)
    reg.add(make_folder())
    again = MountedFolderRegistry(cfg)
    assert [f.id for f in again.folders] == ["win01"]
    assert again.get("win01").remote_root == "D:/Courses"


def test_add_duplicate_raises(registry):
    with pytest.raises(ValueError):
        registry.add(make_folder(), persist=False)


def test_remove_persists(tmp_path):
    cfg = tmp_path / "r.json"
    reg = MountedFolderRegistry(cfg)
    reg.add(make_folder())
    reg.remove("win01")
    assert MountedFolderRegistry(cfg).folders == ()


def test_remove_unknown_raises(registry):
    with pytest.raises(UnknownMountError):
        registry.remove("ghost", persist=False)


# ----------------------------------------------------------------------
# Routing: longest prefix
# ----------------------------------------------------------------------


def test_unmatched_path_is_local(registry):
    assert registry.resolve("/Users/ciel/Desktop/x.md") == (
        None,
        "/Users/ciel/Desktop/x.md",
    )


def test_posix_root_matches(registry):
    folder, path = registry.resolve("/srv/data/report.pdf")
    assert folder.id == "mac02"
    assert path == "/srv/data/report.pdf"


def test_longest_prefix_wins(registry):
    folder, _ = registry.resolve("/srv/data/docs/lab1.pdf")
    assert folder.id == "mac02sub"


def test_prefix_requires_segment_boundary(registry):
    """'/srv/database' must not match root '/srv/data'."""
    folder, _ = registry.resolve("/srv/database/x")
    assert folder is None


def test_windows_root_match_is_case_insensitive(registry):
    folder, _ = registry.resolve("d:/courses/lab1.pdf")
    assert folder.id == "win01"


def test_windows_path_after_normalisation(registry):
    folder, _ = registry.resolve("D:\\Courses\\lab1.pdf")
    assert folder.id == "win01"


# ----------------------------------------------------------------------
# Routing: explicit scheme
# ----------------------------------------------------------------------


def test_explicit_scheme_selects_mount(registry):
    folder, path = registry.resolve("mac02:///srv/elsewhere/x.txt")
    assert folder.id == "mac02"
    assert path == "/srv/elsewhere/x.txt"


def test_explicit_scheme_on_unknown_id_raises(registry):
    """No silent fallback to local for a device the user explicitly named."""
    with pytest.raises(UnknownMountError):
        registry.resolve("ghost:///srv/data/x")


def test_windows_drive_path_is_not_a_scheme(registry):
    folder, path = registry.resolve("C://Windows/notepad.exe")
    assert folder is None
    assert path == "C://Windows/notepad.exe"


# ----------------------------------------------------------------------
# Environments
# ----------------------------------------------------------------------


def test_remove_cleans_up_environment(registry):
    class FakeEnv:
        cleaned = False

        def cleanup(self):
            FakeEnv.cleaned = True

    registry._envs["win01"] = FakeEnv()
    registry.remove("win01", persist=False)
    assert FakeEnv.cleaned is True
    assert "win01" not in registry._envs
