"""Project folders on other devices (``device_id`` / ``<device>://<path>``).

A project folder is local by default. Naming a device keeps the row unique even
when the same literal directory exists on two machines, and it must never drag
the remote path through this machine's ``abspath``.
"""

from __future__ import annotations

import sqlite3

import pytest

from plobi_cli import projects_db as pdb


@pytest.fixture
def conn(tmp_path):
    c = pdb.connect(db_path=tmp_path / "projects.db")
    try:
        yield c
    finally:
        c.close()


@pytest.fixture
def project(conn):
    return pdb.create_project(conn, name="Alpha")


def _folder(conn, project_id, path):
    proj = pdb.get_project(conn, project_id)
    return next(f for f in proj.folders if f.path == path)


def test_local_folder_stays_device_less(conn, project):
    path = pdb.add_folder(conn, project, "/Users/ciel/work")

    folder = _folder(conn, project, path)
    assert folder.device_id is None
    assert path == "/Users/ciel/work"


def test_remote_folder_keeps_device_prefix_and_is_not_mangled(conn, project):
    path = pdb.add_folder(conn, project, "D:/Courses/", device_id="win01")

    assert path == "win01://D:/Courses"
    folder = _folder(conn, project, path)
    assert folder.device_id == "win01"
    # The remote path belongs to another OS; abspath would have rewritten it.
    assert folder.path.startswith("win01://D:/")


def test_device_is_inferred_from_the_path_itself(conn, project):
    path = pdb.add_folder(conn, project, "win01://D:/Courses")

    assert _folder(conn, project, path).device_id == "win01"


def test_conflicting_device_is_rejected(conn, project):
    with pytest.raises(ValueError, match="device mismatch"):
        pdb.add_folder(conn, project, "win01://D:/Courses", device_id="mac02")


def test_same_literal_path_on_two_devices_coexists(conn, project):
    a = pdb.add_folder(conn, project, "D:/work", device_id="win01")
    b = pdb.add_folder(conn, project, "D:/work", device_id="mac02")

    assert a != b
    paths = {f.path: f.device_id for f in pdb.get_project(conn, project).folders}
    assert paths == {"win01://D:/work": "win01", "mac02://D:/work": "mac02"}


def test_drive_letter_is_not_read_as_a_device(conn, project):
    path = pdb.add_folder(conn, project, "C://weird")

    assert _folder(conn, project, path).device_id is None


def test_create_project_accepts_a_remote_folder(conn):
    project_id = pdb.create_project(conn, name="Beta", folders=["win01://D:/Courses"])

    proj = pdb.get_project(conn, project_id)
    assert [f.path for f in proj.folders] == ["win01://D:/Courses"]
    assert proj.folders[0].device_id == "win01"
    assert proj.folders[0].is_primary


def test_legacy_db_without_the_column_upgrades_in_place(tmp_path):
    db_path = tmp_path / "legacy.db"
    legacy = sqlite3.connect(str(db_path))
    legacy.execute(
        "CREATE TABLE projects (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, "
        "name TEXT NOT NULL, description TEXT, icon TEXT, color TEXT, "
        "board_slug TEXT, primary_path TEXT, created_at INTEGER NOT NULL, "
        "archived INTEGER NOT NULL DEFAULT 0)"
    )
    legacy.execute(
        "CREATE TABLE project_folders (project_id TEXT NOT NULL REFERENCES projects(id) "
        "ON DELETE CASCADE, path TEXT NOT NULL, label TEXT, "
        "is_primary INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL, "
        "PRIMARY KEY (project_id, path))"
    )
    legacy.execute(
        "INSERT INTO projects (id, slug, name, created_at) VALUES ('p_old', 'old', 'Old', 1)"
    )
    legacy.execute(
        "INSERT INTO project_folders (project_id, path, label, is_primary, added_at) "
        "VALUES ('p_old', '/Users/ciel/old', NULL, 1, 1)"
    )
    legacy.commit()
    legacy.close()

    conn = pdb.connect(db_path=db_path)
    try:
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(project_folders)")}
        assert "device_id" in cols

        proj = pdb.get_project(conn, "p_old")
        assert [f.path for f in proj.folders] == ["/Users/ciel/old"]
        assert proj.folders[0].device_id is None

        # And the upgraded DB accepts a device folder afterwards.
        path = pdb.add_folder(conn, "p_old", "D:/x", device_id="win01")
        assert _folder(conn, "p_old", path).device_id == "win01"
    finally:
        conn.close()


def test_to_dict_exposes_device_id(conn, project):
    path = pdb.add_folder(conn, project, "D:/x", device_id="win01")

    payload = _folder(conn, project, path).to_dict()
    assert payload["device_id"] == "win01"
    assert payload["path"] == "win01://D:/x"


def test_create_project_records_the_device_of_a_mounted_folder(conn):
    """新建项目时直接绑一台机器上的目录：``device_id`` 必须一起落库。

    否则 ``to_dict()`` 对「创建时绑的远端目录」与「事后 add_folder 加的」给出两
    个形状——前端就得靠猜。
    """
    pid = pdb.create_project(conn, name="Mounted", folders=["win01://D:/Courses/信号与系统"])

    folder = pdb.get_project(conn, pid).folders[0]
    assert folder.path == "win01://D:/Courses/信号与系统"
    assert folder.device_id == "win01"


def test_create_project_keeps_local_folders_device_less(conn):
    pid = pdb.create_project(conn, name="Local", folders=["/Users/ciel/work"])

    folder = pdb.get_project(conn, pid).folders[0]
    assert folder.device_id is None
