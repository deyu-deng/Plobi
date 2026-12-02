"""Bridge between ``projects.db`` and the device configuration mirror.

``config_mirror`` decides which of two versions of a row wins; it deliberately
knows nothing about SQLite. This module is the other half of that pair: it turns
``projects`` / ``project_folders`` rows into :class:`MirrorEntry` values and
writes the winners back.

Keeping the two apart is what lets one set of merge rules serve projects,
folders and devices without a second implementation drifting from the first.
The row-oriented half of the story lives here; the generation-oriented half
lives in ``config_mirror``.

Two invariants this module is responsible for:

* ``uid`` is derived from the project **slug**, never from the local project id.
  Ids are minted per machine, so id-derived uids would give two devices two
  different names for the same directory and they would never pair up.
* ``origin_device`` is copied through untouched. A relay (A→B→C) must not
  rewrite it, or the tie-break key in ``config_mirror`` flips between machines
  on every round trip and the row never settles.
"""

from __future__ import annotations

import sqlite3
from typing import Iterable, List

from plobi_cli.config_mirror import (
    MergeOutcome,
    MirrorEntry,
    merge,
)
from plobi_cli.projects_db import (
    _new_project_id,
    _now,
    _uid_for_folder,
    _uid_for_project,
    _write_tombstone,
    list_tombstones,
)
from plobi_cli.sqlite_util import write_txn

#: Project fields that travel between devices. ``id`` stays local (it is a
#: per-machine handle); ``slug`` is the cross-machine name and is also what the
#: uid is derived from, so it is carried explicitly for the receiving side.
PROJECT_PAYLOAD_FIELDS = (
    "slug",
    "name",
    "description",
    "icon",
    "color",
    "board_slug",
    "primary_path",
    "archived",
)

#: Folder fields that travel. ``project_slug`` replaces the local ``project_id``
#: for exactly the same reason the uid uses the slug.
FOLDER_PAYLOAD_FIELDS = ("project_slug", "path", "label", "is_primary", "device_id")

#: Mount fields that travel (``mounted_folders.json``). No project slug here:
#: a mount is a device-level remote directory, it is not owned by a project.
#: ``id`` travels because it *is* the uid's source (``mount:<id>``), so the two
#: machines must agree on it.
MOUNT_PAYLOAD_FIELDS = (
    "id",
    "label",
    "host",
    "user",
    "remote_root",
    "port",
    "key_path",
)

#: Prefix that keeps mount uids from colliding with project-folder uids
#: (``folder:<sha1>``) inside the same ``folder`` kind.
MOUNT_UID_PREFIX = "mount:"


def collect_projects(
    conn: sqlite3.Connection, *, origin_device: str = ""
) -> List[MirrorEntry]:
    """This device's projects and folders as mirror entries, plus tombstones.

    ``origin_device`` only fills rows that have never been told who wrote them
    (a row created before pairing). A row received from a peer already carries
    that peer's id and keeps it.
    """
    entries: List[MirrorEntry] = []

    for row in conn.execute("SELECT * FROM projects ORDER BY created_at ASC"):
        entries.append(
            MirrorEntry(
                uid=row["uid"] or _uid_for_project(row["slug"]),
                kind="project",
                rev=row["rev"] or 0,
                updated_at=row["updated_at"] or 0.0,
                origin_device=row["origin_device"] or origin_device,
                payload={
                    "slug": row["slug"],
                    "name": row["name"],
                    "description": row["description"],
                    "icon": row["icon"],
                    "color": row["color"],
                    "board_slug": row["board_slug"],
                    "primary_path": row["primary_path"],
                    "archived": bool(row["archived"]),
                },
            )
        )

    folder_sql = (
        "SELECT f.*, p.slug AS project_slug "
        "FROM project_folders f LEFT JOIN projects p ON p.id = f.project_id "
        "ORDER BY f.added_at ASC"
    )
    for row in conn.execute(folder_sql):
        project_slug = row["project_slug"] or ""
        entries.append(
            MirrorEntry(
                uid=row["uid"]
                or _uid_for_folder(project_slug or row["project_id"], row["path"]),
                kind="folder",
                rev=row["rev"] or 0,
                updated_at=row["updated_at"] or 0.0,
                origin_device=row["origin_device"] or origin_device,
                payload={
                    "project_slug": project_slug,
                    "path": row["path"],
                    "label": row["label"],
                    "is_primary": bool(row["is_primary"]),
                    "device_id": row["device_id"],
                },
            )
        )

    for tomb in list_tombstones(conn):
        # Tombstones are the only record that a row ever existed, so they are
        # always exported — including the ones this device adopted from a peer.
        entries.append(
            MirrorEntry(
                uid=tomb["uid"],
                kind=tomb["kind"],
                rev=tomb["rev"],
                updated_at=tomb["updated_at"],
                origin_device=tomb["origin_device"] or origin_device,
                deleted=True,
            )
        )

    return entries


def apply_projects(
    conn: sqlite3.Connection,
    entries: Iterable[MirrorEntry],
    *,
    origin_device: str = "",
) -> MergeOutcome:
    """Merge remote entries into this device's ``projects.db``.

    Only entries the merge actually decided to change are written, so a no-op
    sync performs no writes at all and cannot bump generations by accident.
    """
    remote = [e for e in entries if e.kind in ("project", "folder")]
    local = {e.uid: e for e in collect_projects(conn, origin_device=origin_device)}
    merged, outcome = merge(local, remote)

    touched = outcome.applied + outcome.tombstoned
    if touched:
        with write_txn(conn):
            for uid in touched:
                entry = merged.get(uid)
                if entry is None:
                    continue
                if entry.kind == "project":
                    _apply_project(conn, entry)
                elif entry.kind == "folder":
                    _apply_folder(conn, entry)

    return outcome


def _apply_project(conn: sqlite3.Connection, entry: MirrorEntry) -> None:
    row = conn.execute(
        "SELECT id FROM projects WHERE uid = ?", (entry.uid,)
    ).fetchone()

    if entry.deleted:
        if row is not None:
            conn.execute("DELETE FROM projects WHERE id = ?", (row["id"],))
        _remember_tombstone(conn, entry)
        return

    slug = str(entry.payload.get("slug") or "").strip()
    if not slug:
        return

    name = str(entry.payload.get("name") or "").strip() or slug
    fields = (
        slug,
        name,
        entry.payload.get("description"),
        entry.payload.get("icon"),
        entry.payload.get("color"),
        entry.payload.get("board_slug"),
        entry.payload.get("primary_path"),
        1 if entry.payload.get("archived") else 0,
    )

    if row is None:
        conn.execute(
            "INSERT INTO projects "
            "(id, slug, name, description, icon, color, board_slug, primary_path, "
            " created_at, archived, uid, rev, updated_at, origin_device) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                _new_project_id(),
                *fields,
                int(entry.updated_at or _now()),
                entry.uid,
                entry.rev,
                entry.updated_at,
                entry.origin_device,
            ),
        )
        return

    conn.execute(
        "UPDATE projects SET slug = ?, name = ?, description = ?, icon = ?, "
        "color = ?, board_slug = ?, primary_path = ?, archived = ?, "
        "rev = ?, updated_at = ?, origin_device = ? "
        "WHERE id = ?",
        (*fields, entry.rev, entry.updated_at, entry.origin_device, row["id"]),
    )


def _apply_folder(conn: sqlite3.Connection, entry: MirrorEntry) -> None:
    if entry.deleted:
        conn.execute(
            "DELETE FROM project_folders WHERE uid = ?", (entry.uid,)
        )
        _remember_tombstone(conn, entry)
        return

    project_slug = str(entry.payload.get("project_slug") or "").strip()
    path = str(entry.payload.get("path") or "").strip()
    if not project_slug or not path:
        return

    project = conn.execute(
        "SELECT id FROM projects WHERE slug = ?", (project_slug,)
    ).fetchone()
    if project is None:
        # The folder arrived before its project (entries are applied in merge
        # order, not dependency order). Dropping it here is safe: the next round
        # will still carry it, because the sender keeps it.
        return

    project_id = project["id"]
    values = (
        entry.payload.get("label"),
        1 if entry.payload.get("is_primary") else 0,
        entry.payload.get("device_id"),
    )

    existing = conn.execute(
        "SELECT uid FROM project_folders WHERE project_id = ? AND path = ?",
        (project_id, path),
    ).fetchone()

    if existing is None:
        conn.execute(
            "INSERT INTO project_folders "
            "(project_id, path, label, is_primary, added_at, device_id, "
            " uid, rev, updated_at, origin_device) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                project_id,
                path,
                values[0],
                values[1],
                int(entry.updated_at or _now()),
                values[2],
                entry.uid,
                entry.rev,
                entry.updated_at,
                entry.origin_device,
            ),
        )
        return

    conn.execute(
        "UPDATE project_folders SET label = ?, is_primary = ?, device_id = ?, "
        "uid = ?, rev = ?, updated_at = ?, origin_device = ? "
        "WHERE project_id = ? AND path = ?",
        (
            values[0],
            values[1],
            values[2],
            entry.uid,
            entry.rev,
            entry.updated_at,
            entry.origin_device,
            project_id,
            path,
        ),
    )


def _remember_tombstone(conn: sqlite3.Connection, entry: MirrorEntry) -> None:
    """Keep the deletion on disk so a later reinstall cannot undo it."""
    _write_tombstone(
        conn,
        entry.uid,
        entry.kind,
        entry.rev,
        origin_device=entry.origin_device,
        now=entry.updated_at or None,
    )


# ----------------------------------------------------------------------
# Mounted folders (``mounted_folders.json``)
# ----------------------------------------------------------------------
#
# Mounts share the ``folder`` kind with project folders, because both answer
# the same question ("which remote directory is addressable here"). What keeps
# them apart is the uid namespace: ``mount:<id>`` vs ``folder:<sha1>``. The
# registry is duck-typed rather than imported: ``tools`` is the layer above
# ``plobi_cli``, so importing it here would invert the dependency for the sake
# of a type hint.


def _mount_uid(folder: object) -> str:
    uid = getattr(folder, "sync_uid", "") or ""
    if uid:
        return uid
    return f"{MOUNT_UID_PREFIX}{getattr(folder, 'id', '')}"


def collect_mounts(
    folders: Iterable[object],
    *,
    tombstones: Iterable[dict] = (),
    origin_device: str = "",
) -> List[MirrorEntry]:
    """Mounts (and their tombstones) as mirror entries.

    ``origin_device`` fills only rows that have never been attributed; a row
    adopted from a peer keeps the peer's id so the tie-break stays stable.
    """
    entries: List[MirrorEntry] = []
    for folder in folders:
        payload = {
            field: getattr(folder, field)
            for field in MOUNT_PAYLOAD_FIELDS
            if hasattr(folder, field)
        }
        entries.append(
            MirrorEntry(
                uid=_mount_uid(folder),
                kind="folder",
                rev=getattr(folder, "rev", 0) or 0,
                updated_at=getattr(folder, "updated_at", 0.0) or 0.0,
                origin_device=getattr(folder, "origin_device", "") or origin_device,
                payload=payload,
            )
        )

    for tomb in tombstones:
        # Mirrors ``collect_projects``: a tombstone is the only evidence the
        # mount ever existed, so it always travels — including the ones we
        # adopted from a peer.
        entries.append(
            MirrorEntry(
                uid=tomb["uid"],
                kind="folder",
                rev=tomb.get("rev", 0),
                updated_at=tomb.get("updated_at", 0.0),
                origin_device=tomb.get("origin_device") or origin_device,
                deleted=True,
            )
        )
    return entries


def apply_mounts(
    registry: object,
    entries: Iterable[MirrorEntry],
    *,
    origin_device: str = "",
) -> MergeOutcome:
    """Merge remote entries into this device's mount registry.

    Only winners are written, so a no-op sync touches neither the json file nor
    any generation counter.
    """
    remote = [
        e for e in entries if e.kind == "folder" and e.uid.startswith(MOUNT_UID_PREFIX)
    ]
    local = {
        e.uid: e
        for e in collect_mounts(
            getattr(registry, "folders", ()),
            tombstones=getattr(registry, "tombstones", ()),
            origin_device=origin_device,
        )
    }
    merged, outcome = merge(local, remote)

    for uid in outcome.applied:
        entry = merged.get(uid)
        if entry is None or entry.deleted:
            continue
        registry.put(_folder_from_entry(entry), persist=False)
    for uid in outcome.tombstoned:
        entry = merged.get(uid)
        if entry is None:
            continue
        registry.apply_tombstone(
            uid,
            rev=entry.rev,
            updated_at=entry.updated_at,
            origin_device=entry.origin_device,
            persist=False,
        )

    if outcome.applied or outcome.tombstoned:
        registry.save()
    return outcome


def _folder_from_entry(entry: MirrorEntry):
    """Rebuild a ``MountedFolder`` from a winning entry (import stays local)."""
    from tools.mounted_folders import MountedFolder

    payload = entry.payload or {}
    return MountedFolder(
        id=str(payload.get("id") or entry.uid[len(MOUNT_UID_PREFIX) :]),
        label=str(payload.get("label") or ""),
        host=str(payload.get("host") or ""),
        user=str(payload.get("user") or ""),
        remote_root=str(payload.get("remote_root") or ""),
        port=int(payload.get("port") or 22),
        key_path=str(payload.get("key_path") or ""),
        uid=entry.uid,
        rev=entry.rev,
        updated_at=entry.updated_at,
        origin_device=entry.origin_device,
    )
