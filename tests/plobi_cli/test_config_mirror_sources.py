"""projects.db <-> config mirror bridge: identity, generations, tombstones."""

import sqlite3

from plobi_cli import projects_db
from plobi_cli.config_mirror import MirrorEntry
from plobi_cli.config_mirror_sources import apply_projects, collect_projects

LOCAL_PATH = "/Users/ciel/Projects/Plobi"


def _db(tmp_path, name="projects.db"):
    return projects_db.connect(tmp_path / name)


def _scalar(conn, sql, params=()):
    return conn.execute(sql, params).fetchone()[0]


# ---------------------------------------------------------------------------
# Generation stamping on local writes
# ---------------------------------------------------------------------------


def test_create_project_stamps_sync_metadata(tmp_path):
    conn = _db(tmp_path)
    pid = projects_db.create_project(conn, name="Plobi", folders=[LOCAL_PATH])

    row = conn.execute(
        "SELECT uid, rev, updated_at FROM projects WHERE id = ?", (pid,)
    ).fetchone()
    assert row["uid"] == "project:plobi"
    assert row["rev"] == 1
    assert row["updated_at"] > 0

    folder = conn.execute(
        "SELECT uid, rev, updated_at FROM project_folders WHERE project_id = ?",
        (pid,),
    ).fetchone()
    assert folder["uid"].startswith("folder:")
    assert folder["rev"] == 1
    assert folder["updated_at"] > 0


def test_update_project_bumps_generation(tmp_path):
    conn = _db(tmp_path)
    pid = projects_db.create_project(conn, name="Plobi", folders=[LOCAL_PATH])
    before = conn.execute(
        "SELECT rev, updated_at FROM projects WHERE id = ?", (pid,)
    ).fetchone()

    projects_db.update_project(conn, pid, name="Plobi Desktop")

    after = conn.execute(
        "SELECT rev, updated_at FROM projects WHERE id = ?", (pid,)
    ).fetchone()
    assert after["rev"] == before["rev"] + 1
    assert after["updated_at"] >= before["updated_at"]


def test_removing_folder_leaves_tombstone(tmp_path):
    conn = _db(tmp_path)
    pid = projects_db.create_project(conn, name="Plobi", folders=[LOCAL_PATH])

    projects_db.remove_folder(conn, pid, LOCAL_PATH)

    tombs = projects_db.list_tombstones(conn)
    assert len(tombs) == 1
    assert tombs[0]["kind"] == "folder"
    assert tombs[0]["rev"] >= 2


def test_delete_project_tombstones_project_and_folders(tmp_path):
    conn = _db(tmp_path)
    pid = projects_db.create_project(conn, name="Plobi", folders=[LOCAL_PATH])

    projects_db.delete_project(conn, pid)

    kinds = sorted(t["kind"] for t in projects_db.list_tombstones(conn))
    assert kinds == ["folder", "project"]
    assert _scalar(conn, "SELECT COUNT(*) FROM projects") == 0


# ---------------------------------------------------------------------------
# Cross-device identity
# ---------------------------------------------------------------------------


def test_folder_uid_is_identical_on_two_devices(tmp_path):
    """The uid must not depend on the locally minted project id."""
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    pid_a = projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])
    pid_b = projects_db.create_project(b, name="Plobi", folders=[LOCAL_PATH])
    assert pid_a != pid_b

    uid_a = _scalar(
        a, "SELECT uid FROM project_folders WHERE project_id = ?", (pid_a,)
    )
    uid_b = _scalar(
        b, "SELECT uid FROM project_folders WHERE project_id = ?", (pid_b,)
    )
    assert uid_a == uid_b


def test_peer_csv_uid_matches_slug(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])
    projects_db.create_project(b, name="Plobi", folders=[LOCAL_PATH])

    assert collect_projects(a)[0].uid == collect_projects(b)[0].uid


# ---------------------------------------------------------------------------
# Applying a peer's snapshot
# ---------------------------------------------------------------------------


def test_apply_brings_project_and_folder_over(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    projects_db.create_project(
        a, name="Plobi", folders=[LOCAL_PATH], description="desk"
    )

    outcome = apply_projects(b, collect_projects(a, origin_device="dev-a"))
    assert outcome.applied
    assert not outcome.conflicts

    project = b.execute(
        "SELECT slug, name, description FROM projects WHERE slug = 'plobi'"
    ).fetchone()
    assert project["name"] == "Plobi"
    assert project["description"] == "desk"
    paths = [r["path"] for r in b.execute("SELECT path FROM project_folders")]
    assert paths == [LOCAL_PATH]


def test_apply_is_idempotent(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])
    entries = collect_projects(a)

    apply_projects(b, entries)
    first_rev = _scalar(b, "SELECT rev FROM projects WHERE slug = 'plobi'")

    outcome = apply_projects(b, entries)
    assert not outcome.applied and not outcome.tombstoned
    assert _scalar(b, "SELECT rev FROM projects WHERE slug = 'plobi'") == first_rev


def test_remote_edit_wins_with_higher_rev(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    pid = projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])
    apply_projects(b, collect_projects(a))

    projects_db.update_project(a, pid, description="from A")
    apply_projects(b, collect_projects(a, origin_device="dev-a"))

    assert (
        _scalar(b, "SELECT description FROM projects WHERE slug = 'plobi'")
        == "from A"
    )


def test_delete_propagates_and_never_resurrects(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    pid = projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])
    apply_projects(b, collect_projects(a))

    projects_db.remove_folder(a, pid, LOCAL_PATH)
    entries = collect_projects(a)
    apply_projects(b, entries)
    assert _scalar(b, "SELECT COUNT(*) FROM project_folders") == 0

    # Replaying the same snapshot must not bring the folder back.
    apply_projects(b, entries)
    assert _scalar(b, "SELECT COUNT(*) FROM project_folders") == 0
    assert any(t["kind"] == "folder" for t in projects_db.list_tombstones(b))


def test_origin_device_survives_a_relay(tmp_path):
    a = _db(tmp_path, "a.db")
    b = _db(tmp_path, "b.db")
    projects_db.create_project(a, name="Plobi", folders=[LOCAL_PATH])

    apply_projects(b, collect_projects(a, origin_device="dev-a"))

    relayed = {e.uid: e for e in collect_projects(b, origin_device="dev-b")}
    assert relayed["project:plobi"].origin_device == "dev-a"


def test_folder_waiting_for_its_project_is_kept_by_sender(tmp_path):
    b = _db(tmp_path, "b.db")
    orphan = MirrorEntry(
        uid="folder:orphan",
        kind="folder",
        rev=1,
        updated_at=1.0,
        payload={"project_slug": "not-there", "path": LOCAL_PATH},
    )

    outcome = apply_projects(b, [orphan])

    assert outcome.applied == ["folder:orphan"]
    assert _scalar(b, "SELECT COUNT(*) FROM project_folders") == 0


# ---------------------------------------------------------------------------
# Legacy databases
# ---------------------------------------------------------------------------


def test_legacy_db_is_backfilled_on_open(tmp_path):
    path = tmp_path / "legacy.db"
    raw = sqlite3.connect(path)
    raw.executescript(projects_db.SCHEMA_SQL)
    raw.execute(
        "INSERT INTO projects (id, slug, name, created_at) "
        "VALUES ('p1', 'legacy', 'Legacy', 1700000000)"
    )
    raw.execute(
        "INSERT INTO project_folders (project_id, path, label, is_primary, added_at) "
        "VALUES ('p1', '/tmp/x', NULL, 1, 1700000100)"
    )
    raw.commit()
    raw.close()

    conn = projects_db.connect(path)

    project = conn.execute(
        "SELECT uid, rev, updated_at FROM projects WHERE id = 'p1'"
    ).fetchone()
    assert project["uid"] == "project:legacy"
    assert project["rev"] == 1
    assert project["updated_at"] == 1700000000

    folder = conn.execute(
        "SELECT uid, rev, updated_at FROM project_folders WHERE project_id = 'p1'"
    ).fetchone()
    assert folder["uid"].startswith("folder:")
    assert folder["rev"] == 1
    assert folder["updated_at"] == 1700000100


def test_backfill_does_not_bump_live_rows(tmp_path):
    conn = _db(tmp_path)
    pid = projects_db.create_project(conn, name="Plobi", folders=[LOCAL_PATH])
    projects_db.update_project(conn, pid, description="edited")
    before = conn.execute(
        "SELECT rev, updated_at FROM projects WHERE id = ?", (pid,)
    ).fetchone()

    projects_db._backfill_sync_columns(conn)

    after = conn.execute(
        "SELECT rev, updated_at FROM projects WHERE id = ?", (pid,)
    ).fetchone()
    assert after["rev"] == before["rev"]
    assert after["updated_at"] == before["updated_at"]
