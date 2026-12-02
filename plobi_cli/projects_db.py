"""Per-profile first-class Project store.

A **Project** is a human-named, multi-folder workspace. Unlike the desktop's
old inferred "workspaces" (derived from each session's ``cwd`` + a git probe)
and unlike kanban's self-generated worktrees, a Project is an explicit,
persisted entity the user creates and names. It anchors:

- **Desktop session grouping** — a session belongs to a project when its
  ``cwd`` lives under one of the project's folders (longest-prefix match).
- **Kanban task worktrees** — a task linked to a project creates its worktree
  under the project's primary repo with a deterministic branch name, instead
  of the random ``wt/<task-id>`` fallback.

Scope: **per-profile**, stored at ``$PLOBI_HOME/projects.db`` (resolved via
``get_plobi_home()``), mirroring sessions / config / cron. This deliberately
differs from kanban, whose board DB is root-anchored and shared across
profiles. A Project may *bind* a kanban board (``board_slug``) so the two
systems agree on the repo + branch convention without merging their stores.

The schema is intentionally small and additive: column additions go through
:func:`_add_column_if_missing` so opening an old DB is always safe.
"""

from __future__ import annotations

import contextlib
import os
import re
import secrets
import sqlite3
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

from plobi_cli.sqlite_util import add_column_if_missing as _add_column_if_missing, write_txn
from plobi_constants import get_plobi_home

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------


def projects_db_path() -> Path:
    """The per-profile projects DB path (``$PLOBI_HOME/projects.db``).

    Profile-aware: ``get_plobi_home()`` already points at the active profile's
    home. Tests pass an explicit ``db_path`` to :func:`connect`.
    """
    return get_plobi_home() / "projects.db"


# ---------------------------------------------------------------------------
# Schema
# ---------------------------------------------------------------------------

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS projects (
    id            TEXT PRIMARY KEY,
    slug          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    description   TEXT,
    icon          TEXT,
    color         TEXT,
    board_slug    TEXT,
    primary_path  TEXT,
    created_at    INTEGER NOT NULL,
    archived      INTEGER NOT NULL DEFAULT 0
);

-- ``path`` is either a local absolute path (``device_id`` NULL) or a mounted
-- remote root addressed as ``<device_id>://<remote absolute path>``. Keeping the
-- device in the path string is what makes the row unique: the same literal
-- directory (``D:/work``) can exist on two machines, and the primary key has to
-- stay ``(project_id, path)`` for the additive-only migration below to work.
CREATE TABLE IF NOT EXISTS project_folders (
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path        TEXT NOT NULL,
    label       TEXT,
    is_primary  INTEGER NOT NULL DEFAULT 0,
    added_at    INTEGER NOT NULL,
    device_id   TEXT,
    PRIMARY KEY (project_id, path)
);

CREATE INDEX IF NOT EXISTS idx_project_folders_path
    ON project_folders(path);

CREATE TABLE IF NOT EXISTS project_meta (
    key    TEXT PRIMARY KEY,
    value  TEXT
);

-- Git repos found by scanning the filesystem (desktop "repo-first" discovery).
-- Cached here so the overview is instant after the first scan instead of
-- re-walking the disk every time the Projects view opens.
CREATE TABLE IF NOT EXISTS discovered_repos (
    root          TEXT PRIMARY KEY,
    label         TEXT,
    last_seen     INTEGER NOT NULL
);
"""


# ---------------------------------------------------------------------------
# Slug + id helpers
# ---------------------------------------------------------------------------

# Lowercase alphanumerics, hyphens, underscores; 1-64 chars; no leading
# separator. Strict enough to stop traversal and path separators, loose enough
# for kebab-case names like ``plobi-agent``. Display formatting (spaces,
# emoji, capitalisation) lives in ``name``; the slug is just a stable handle.
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9\-_]{0,63}$")

# Mounted-folder addressing: ``<device_id>://<remote absolute path>``. A single
# letter before ``//`` is a Windows drive (``C://x``), not a device, so the id is
# required to be at least two characters — the same rule ``tools/mounted_folders``
# applies when it parses a path namespace.
SCHEME_SEP = "://"
_DEVICE_PATH_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9_.\-]{1,63})://(.*)$")


def _slugify(name: str) -> str:
    """Derive a slug candidate from a human name (best-effort)."""
    s = str(name or "").strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-_")
    s = s[:64].strip("-_")
    return s or "project"


def normalize_slug(slug: Optional[str]) -> Optional[str]:
    """Lowercase + strip a slug; validate; return ``None`` for empty."""
    if slug is None:
        return None
    s = str(slug).strip().lower()
    if not s:
        return None
    if not _SLUG_RE.match(s):
        raise ValueError(
            f"invalid project slug {slug!r}: must be 1-64 chars, lowercase "
            f"alphanumerics / hyphens / underscores, not starting with "
            f"'-' or '_'"
        )
    return s


def _new_project_id() -> str:
    return "p_" + secrets.token_hex(4)


def _now() -> int:
    return int(time.time())


def _device_of_path(path: str) -> Optional[str]:
    """The device prefix of ``<device_id>://...``, or ``None`` for a local path."""
    match = _DEVICE_PATH_RE.match(str(path or "").strip())
    return match.group(1) if match else None


def _normalize_path(path: str) -> str:
    """Absolute, user-expanded, separator-normalized path (no trailing sep).

    Remote folder rows carry their device as an explicit ``<device_id>://``
    prefix. That prefix must survive untouched: the path to its right belongs to
    another OS (``win01://D:/Courses`` is not a relative path on this machine), so
    only the separator/trailing-slash tidy-up is applied, never ``abspath``.
    """
    raw = str(path).strip()
    match = _DEVICE_PATH_RE.match(raw)
    if match:
        device_id, remote = match.group(1), match.group(2)
        remote_n = remote.replace("\\", "/")
        if not remote_n:
            raise ValueError(f"folder path has no remote path: {raw!r}")
        return f"{device_id}{SCHEME_SEP}{remote_n.rstrip('/')}"
    p = os.path.abspath(os.path.expanduser(raw))
    return p.rstrip("/\\") or p


# ---------------------------------------------------------------------------
# Connection management
# ---------------------------------------------------------------------------

_INITIALIZED_PATHS: set[str] = set()


def connect(db_path: Optional[Path] = None) -> sqlite3.Connection:
    """Open (and initialize if needed) the per-profile projects DB.

    WAL with DELETE fallback for network filesystems (shared helper from
    ``plobi_state``). Schema init is idempotent (``CREATE TABLE IF NOT
    EXISTS`` + additive migrations) and cached per-path per-process.
    """
    path = db_path if db_path is not None else projects_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    resolved = str(path.resolve())
    conn = sqlite3.connect(str(path))
    try:
        conn.row_factory = sqlite3.Row
        from plobi_state import apply_wal_with_fallback

        apply_wal_with_fallback(conn, db_label="projects.db")
        conn.execute("PRAGMA foreign_keys=ON")
        if resolved not in _INITIALIZED_PATHS:
            conn.executescript(SCHEMA_SQL)
            _migrate_add_optional_columns(conn)
            _INITIALIZED_PATHS.add(resolved)
    except Exception:
        conn.close()
        raise
    return conn


@contextlib.contextmanager
def connect_closing(db_path: Optional[Path] = None):
    """Open a projects DB connection and guarantee it is closed on exit.

    sqlite3's connection context manager only commits/rollbacks; it does NOT
    close the file descriptor. Long-lived processes (gateway, dashboard) route
    many project operations through ``connect()``; without closing, FDs to
    ``projects.db`` accumulate. Mirrors ``kanban_db.connect_closing``.
    """
    conn = connect(db_path=db_path)
    try:
        yield conn
    finally:
        try:
            conn.close()
        except Exception:
            pass


# TEXT columns added to `projects` after v1; re-applied idempotently on every
# open so a legacy DB upgrades in place.
_OPTIONAL_PROJECT_COLUMNS = ("board_slug", "primary_path", "icon", "color")


# Columns added to `project_folders` after v1. ``device_id`` NULL means "this
# machine", so every pre-existing row keeps its old meaning without a data pass.
_OPTIONAL_FOLDER_COLUMNS = ("device_id",)


# Multi-device sync columns (``Docs/specs/multi-device-sync.md`` §5.2). Each row
# carries its own generation so a peer can answer "is this newer?" with no
# server of any kind. ``uid`` is derived from the natural key — both machines
# compute the same value for the same row — while ``rev`` only has to be
# monotonic per row, not global.
_SYNC_COLUMNS: Tuple[Tuple[str, str], ...] = (
    ("uid", "TEXT NOT NULL DEFAULT ''"),
    ("rev", "INTEGER NOT NULL DEFAULT 0"),
    ("updated_at", "REAL NOT NULL DEFAULT 0"),
    # Which device wrote this generation. Never rewritten on receipt: relay
    # chains (A→B→C) must keep the original writer or the tie-break key flips
    # back and forth between two machines forever.
    ("origin_device", "TEXT NOT NULL DEFAULT ''"),
)


#: Deletions cannot live on the row they delete, so tombstones get their own
#: table. A tombstone always outranks the row it killed: that is what stops a
#: peer that missed the delete (or a reinstall) from resurrecting it.
TOMBSTONE_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS sync_tombstones (
    uid           TEXT PRIMARY KEY,
    kind          TEXT NOT NULL,
    rev           INTEGER NOT NULL DEFAULT 0,
    updated_at    REAL NOT NULL DEFAULT 0,
    origin_device TEXT NOT NULL DEFAULT ''
);
"""


def _migrate_add_optional_columns(conn: sqlite3.Connection) -> None:
    """Add columns introduced after v1 to legacy DBs (safe on every open)."""
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(projects)")}
    for col in _OPTIONAL_PROJECT_COLUMNS:
        if col not in cols:
            _add_column_if_missing(conn, "projects", col, f"{col} TEXT")
    folder_cols = {row["name"] for row in conn.execute("PRAGMA table_info(project_folders)")}
    for col in _OPTIONAL_FOLDER_COLUMNS:
        if col not in folder_cols:
            _add_column_if_missing(conn, "project_folders", col, f"{col} TEXT")
    for table in ("projects", "project_folders"):
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
        for col, decl in _SYNC_COLUMNS:
            if col not in existing:
                _add_column_if_missing(conn, table, col, f"{col} {decl}")
    conn.executescript(TOMBSTONE_SCHEMA_SQL)
    _backfill_sync_columns(conn)


def _uid_for_project(slug: str) -> str:
    """Stable sync identity for a project (same value on every machine)."""
    from plobi_cli.config_mirror import uid_for_project

    return uid_for_project(slug)


def _uid_for_folder(project_slug: str, path: str) -> str:
    """Stable sync identity for one project folder row.

    Keyed on the project *slug*, not the project id: ids are minted locally per
    machine (``_new_project_id``), so two devices holding the same project would
    otherwise derive two different uids for the same directory and never pair up.
    """
    from plobi_cli.config_mirror import uid_for_folder

    return uid_for_folder(project_slug, path)


def _backfill_sync_columns(conn: sqlite3.Connection) -> None:
    """Stamp legacy rows with uid/rev/updated_at. Idempotent, safe on every open.

    Runs unconditionally on open because a row written by an older build (or
    restored from a backup) may arrive with an empty uid long after the first
    upgrade. Only rows that are *missing* a value are touched — bumping rev every
    open would make every row look newer than the peer's copy forever.
    """
    conn.execute(
        "UPDATE projects SET uid = 'project:' || slug "
        "WHERE uid IS NULL OR uid = ''"
    )
    conn.execute("UPDATE projects SET rev = 1 WHERE rev IS NULL OR rev = 0")
    conn.execute(
        "UPDATE projects SET updated_at = created_at "
        "WHERE (updated_at IS NULL OR updated_at = 0) AND created_at > 0"
    )
    rows = conn.execute(
        "SELECT f.project_id, f.path, f.added_at, p.slug "
        "FROM project_folders f LEFT JOIN projects p ON p.id = f.project_id "
        "WHERE f.uid IS NULL OR f.uid = '' OR f.rev IS NULL OR f.rev = 0 "
        "   OR f.updated_at IS NULL"
    ).fetchall()
    for row in rows:
        conn.execute(
            "UPDATE project_folders SET "
            "uid = ?, "
            "rev = CASE WHEN rev IS NULL OR rev = 0 THEN 1 ELSE rev END, "
            "updated_at = CASE WHEN updated_at IS NULL OR updated_at = 0 "
            "                  THEN ? ELSE updated_at END "
            "WHERE project_id = ? AND path = ?",
            (
                _uid_for_folder(row["slug"] or row["project_id"], row["path"]),
                float(row["added_at"] or 0),
                row["project_id"],
                row["path"],
            ),
        )
    conn.commit()


def _stamp_project(conn: sqlite3.Connection, project_id: str, *, now: float | None = None) -> None:
    """Bump one project's generation. Caller already holds a write txn."""
    conn.execute(
        "UPDATE projects SET rev = rev + 1, updated_at = ? WHERE id = ?",
        (float(now if now is not None else _now()), project_id),
    )


def _stamp_folder(
    conn: sqlite3.Connection,
    project_id: str,
    path: str,
    *,
    now: float | None = None,
) -> None:
    """Bump one folder row's generation. Caller already holds a write txn."""
    conn.execute(
        "UPDATE project_folders SET rev = rev + 1, updated_at = ? "
        "WHERE project_id = ? AND path = ?",
        (float(now if now is not None else _now()), project_id, path),
    )


def _write_tombstone(
    conn: sqlite3.Connection,
    uid: str,
    kind: str,
    rev: int,
    *,
    origin_device: str = "",
    now: float | None = None,
) -> None:
    """Record a deletion that must outlive the row. Caller holds the txn."""
    conn.execute(
        "INSERT INTO sync_tombstones (uid, kind, rev, updated_at, origin_device) "
        "VALUES (?, ?, ?, ?, ?) "
        "ON CONFLICT(uid) DO UPDATE SET "
        "  kind = excluded.kind, "
        "  rev = MAX(sync_tombstones.rev, excluded.rev), "
        "  updated_at = MAX(sync_tombstones.updated_at, excluded.updated_at), "
        "  origin_device = excluded.origin_device",
        (
            uid,
            kind,
            max(int(rev), 1),
            float(now if now is not None else _now()),
            origin_device,
        ),
    )


def list_tombstones(conn: sqlite3.Connection) -> List[dict]:
    """All tombstones, newest first — used by the config mirror to export."""
    rows = conn.execute(
        "SELECT uid, kind, rev, updated_at, origin_device FROM sync_tombstones "
        "ORDER BY updated_at DESC"
    ).fetchall()
    return [dict(row) for row in rows]


# ---------------------------------------------------------------------------
# Dataclasses
# ---------------------------------------------------------------------------


@dataclass
class ProjectFolder:
    path: str
    label: Optional[str] = None
    is_primary: bool = False
    added_at: int = 0
    # ``None`` == this machine. Otherwise the device the directory is mounted
    # from, and ``path`` is ``<device_id>://<remote absolute path>``.
    device_id: Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "path": self.path,
            "label": self.label,
            "is_primary": bool(self.is_primary),
            "added_at": self.added_at,
            "device_id": self.device_id,
        }


@dataclass
class Project:
    id: str
    slug: str
    name: str
    created_at: int
    description: Optional[str] = None
    icon: Optional[str] = None
    color: Optional[str] = None
    board_slug: Optional[str] = None
    primary_path: Optional[str] = None
    archived: bool = False
    folders: List[ProjectFolder] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "slug": self.slug,
            "name": self.name,
            "description": self.description,
            "icon": self.icon,
            "color": self.color,
            "board_slug": self.board_slug,
            "primary_path": self.primary_path,
            "archived": bool(self.archived),
            "created_at": self.created_at,
            "folders": [f.to_dict() for f in self.folders],
        }


def _project_from_row(row: sqlite3.Row) -> Project:
    keys = row.keys()
    return Project(
        id=row["id"],
        slug=row["slug"],
        name=row["name"],
        created_at=row["created_at"],
        description=row["description"] if "description" in keys else None,
        icon=row["icon"] if "icon" in keys else None,
        color=row["color"] if "color" in keys else None,
        board_slug=row["board_slug"] if "board_slug" in keys else None,
        primary_path=row["primary_path"] if "primary_path" in keys else None,
        archived=bool(row["archived"]) if "archived" in keys else False,
    )


def _load_folders(conn: sqlite3.Connection, project_id: str) -> List[ProjectFolder]:
    rows = conn.execute(
        "SELECT path, label, is_primary, added_at, device_id FROM project_folders "
        "WHERE project_id = ? ORDER BY is_primary DESC, added_at ASC",
        (project_id,),
    ).fetchall()
    return [
        ProjectFolder(
            path=r["path"],
            label=r["label"],
            is_primary=bool(r["is_primary"]),
            added_at=r["added_at"],
            # Rows written before the column existed carry a NULL device even
            # when their path already names one, so derive it from the path.
            device_id=(
                r["device_id"] if "device_id" in r.keys() and r["device_id"] else _device_of_path(r["path"])
            ),
        )
        for r in rows
    ]


def _attach_folders(conn: sqlite3.Connection, project: Project) -> Project:
    project.folders = _load_folders(conn, project.id)
    return project


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------


def _unique_slug(conn: sqlite3.Connection, candidate: str) -> str:
    """Return ``candidate`` or ``candidate-2``, ``-3`` ... if taken."""
    base = candidate
    n = 1
    slug = base
    while conn.execute(
        "SELECT 1 FROM projects WHERE slug = ?", (slug,)
    ).fetchone() is not None:
        n += 1
        suffix = f"-{n}"
        slug = (base[: 64 - len(suffix)]).rstrip("-_") + suffix
    return slug


def create_project(
    conn: sqlite3.Connection,
    *,
    name: str,
    slug: Optional[str] = None,
    folders: Optional[Iterable[str]] = None,
    primary_path: Optional[str] = None,
    description: Optional[str] = None,
    icon: Optional[str] = None,
    color: Optional[str] = None,
    board_slug: Optional[str] = None,
) -> str:
    """Create a project and return its id.

    ``folders`` are normalized to absolute paths. If ``primary_path`` is given
    it is added to the folder set (if not already present) and marked primary;
    otherwise the first folder becomes primary.
    """
    name = str(name or "").strip()
    if not name:
        raise ValueError("project name must not be empty")

    slug_candidate = normalize_slug(slug) if slug else _slugify(name)
    pid = _new_project_id()
    now = _now()

    folder_paths: List[str] = []
    for f in folders or []:
        norm = _normalize_path(f)
        if norm and norm not in folder_paths:
            folder_paths.append(norm)

    primary = _normalize_path(primary_path) if primary_path else None
    if primary and primary not in folder_paths:
        folder_paths.insert(0, primary)
    if primary is None and folder_paths:
        primary = folder_paths[0]

    with write_txn(conn):
        unique = _unique_slug(conn, slug_candidate)
        conn.execute(
            "INSERT INTO projects "
            "(id, slug, name, description, icon, color, board_slug, "
            " primary_path, created_at, archived, uid, rev, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)",
            (
                pid,
                unique,
                name,
                description,
                icon,
                color,
                normalize_slug(board_slug) if board_slug else None,
                primary,
                now,
                _uid_for_project(unique),
                float(now),
            ),
        )
        for path in folder_paths:
            # 挂载文件夹（`win01://D:/Courses`）在 path 里已经带了设备：这里把
            # device_id 一并落库，否则 `to_dict()` 对「新建项目时绑的远端目录」与
            # 「事后用 add_folder 加的」会给出两个形状，前端就得猜。
            conn.execute(
                "INSERT INTO project_folders "
                "(project_id, path, label, is_primary, added_at, device_id, "
                " uid, rev, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
                (
                    pid,
                    path,
                    None,
                    1 if path == primary else 0,
                    now,
                    _device_of_path(path),
                    _uid_for_folder(unique, path),
                    float(now),
                ),
            )
    return pid


def list_projects(
    conn: sqlite3.Connection, *, include_archived: bool = False
) -> List[Project]:
    sql = "SELECT * FROM projects"
    if not include_archived:
        sql += " WHERE archived = 0"
    sql += " ORDER BY created_at ASC"
    rows = conn.execute(sql).fetchall()
    return [_attach_folders(conn, _project_from_row(r)) for r in rows]


def get_project(
    conn: sqlite3.Connection, id_or_slug: str
) -> Optional[Project]:
    """Look up a project by id first, then by slug."""
    row = conn.execute(
        "SELECT * FROM projects WHERE id = ?", (id_or_slug,)
    ).fetchone()
    if row is None:
        row = conn.execute(
            "SELECT * FROM projects WHERE slug = ?", (str(id_or_slug).lower(),)
        ).fetchone()
    if row is None:
        return None
    return _attach_folders(conn, _project_from_row(row))


def update_project(
    conn: sqlite3.Connection,
    project_id: str,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    icon: Optional[str] = None,
    color: Optional[str] = None,
    board_slug: Optional[str] = None,
) -> bool:
    """Patch top-level project fields. Only provided fields change.

    ``icon``, ``color``, and ``board_slug`` accept an empty string to clear
    (store NULL) — passing ``None`` leaves the field untouched, so callers that
    want to clear must send ``""``.
    """
    sets: List[str] = []
    params: List[object] = []
    if name is not None:
        n = str(name).strip()
        if not n:
            raise ValueError("project name must not be empty")
        sets.append("name = ?")
        params.append(n)
    if description is not None:
        sets.append("description = ?")
        params.append(description)
    if icon is not None:
        sets.append("icon = ?")
        params.append(icon or None)
    if color is not None:
        sets.append("color = ?")
        params.append(color or None)
    if board_slug is not None:
        sets.append("board_slug = ?")
        params.append(normalize_slug(board_slug) if board_slug.strip() else None)
    if not sets:
        return False
    params.append(float(_now()))
    params.append(project_id)
    with write_txn(conn):
        cur = conn.execute(
            f"UPDATE projects SET {', '.join(sets)}, "
            "rev = rev + 1, updated_at = ? WHERE id = ?",
            params,
        )
    return cur.rowcount > 0


def add_folder(
    conn: sqlite3.Connection,
    project_id: str,
    path: str,
    *,
    label: Optional[str] = None,
    is_primary: bool = False,
    device_id: Optional[str] = None,
) -> str:
    """Add a folder to a project. Returns the normalized path.

    When ``is_primary`` is set, the folder becomes the project's primary repo
    (the previous primary is demoted, and ``projects.primary_path`` updates).

    ``device_id`` names the machine the directory lives on. It is optional and
    may also be carried by ``path`` itself (``win01://D:/Courses``); the two are
    reconciled here so callers can pass whichever they have. A folder added
    without a device is a local folder, exactly as before this column existed.
    """
    raw = str(path or "").strip()
    path_device = _device_of_path(raw)
    device = (str(device_id).strip() or None) if device_id is not None else None
    if device and path_device and device != path_device:
        raise ValueError(
            f"device mismatch: device_id={device!r} but path names {path_device!r}"
        )
    device = device or path_device
    if device and not path_device:
        raw = f"{device}{SCHEME_SEP}{raw}"
    norm = _normalize_path(raw)
    if not norm:
        raise ValueError("folder path must not be empty")
    project = get_project(conn, project_id)
    if project is None:
        raise ValueError(f"no such project: {project_id}")
    now = _now()
    with write_txn(conn):
        conn.execute(
            "INSERT OR IGNORE INTO project_folders "
            "(project_id, path, label, is_primary, added_at, device_id, "
            " uid, rev, updated_at) "
            "VALUES (?, ?, ?, 0, ?, ?, ?, 1, ?)",
            (
                project_id,
                norm,
                label,
                now,
                device,
                _uid_for_folder(project.slug, norm),
                float(now),
            ),
        )
        if label is not None:
            conn.execute(
                "UPDATE project_folders SET label = ?, rev = rev + 1, "
                "updated_at = ? WHERE project_id = ? AND path = ?",
                (label, float(now), project_id, norm),
            )
        # Re-adding an existing path may be how a caller corrects a row that was
        # written before device_id existed, so keep the column truthful.
        conn.execute(
            "UPDATE project_folders SET device_id = ?, rev = rev + 1, "
            "updated_at = ? "
            "WHERE project_id = ? AND path = ? AND device_id IS NOT ?",
            (device, float(now), project_id, norm, device),
        )
        if is_primary:
            _set_primary_locked(conn, project_id, norm)
        else:
            # First folder of an empty project becomes primary implicitly.
            existing_primary = conn.execute(
                "SELECT 1 FROM project_folders "
                "WHERE project_id = ? AND is_primary = 1",
                (project_id,),
            ).fetchone()
            if existing_primary is None:
                _set_primary_locked(conn, project_id, norm)
    return norm


def remove_folder(conn: sqlite3.Connection, project_id: str, path: str) -> bool:
    """Remove a folder from a project. Repoints primary if it was primary."""
    norm = _normalize_path(path)
    with write_txn(conn):
        row = conn.execute(
            "SELECT uid, rev, is_primary FROM project_folders "
            "WHERE project_id = ? AND path = ?",
            (project_id, norm),
        ).fetchone()
        slug_row = conn.execute(
            "SELECT slug FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        cur = conn.execute(
            "DELETE FROM project_folders WHERE project_id = ? AND path = ?",
            (project_id, norm),
        )
        if row is not None and cur.rowcount > 0:
            # The row is gone, so its generation has to survive somewhere or a
            # peer that missed the delete would put it straight back.
            _write_tombstone(
                conn,
                row["uid"]
                or _uid_for_folder(
                    slug_row["slug"] if slug_row else project_id, norm
                ),
                "folder",
                int(row["rev"] or 0) + 1,
            )
        if row is not None and row["is_primary"]:
            nxt = conn.execute(
                "SELECT path FROM project_folders WHERE project_id = ? "
                "ORDER BY added_at ASC LIMIT 1",
                (project_id,),
            ).fetchone()
            new_primary = nxt["path"] if nxt else None
            if new_primary:
                _set_primary_locked(conn, project_id, new_primary)
            else:
                conn.execute(
                    "UPDATE projects SET primary_path = NULL, "
                    "rev = rev + 1, updated_at = ? WHERE id = ?",
                    (float(_now()), project_id),
                )
    return cur.rowcount > 0


def _set_primary_locked(
    conn: sqlite3.Connection, project_id: str, path: str
) -> None:
    """Set the primary folder (caller already holds a write txn)."""
    now = float(_now())
    # Each row's generation moves with its own content; only rows that actually
    # change get bumped, so a peer does not see the whole folder list churn.
    conn.execute(
        "UPDATE project_folders SET is_primary = 0, rev = rev + 1, updated_at = ? "
        "WHERE project_id = ? AND is_primary = 1",
        (now, project_id),
    )
    conn.execute(
        "UPDATE project_folders SET is_primary = 1, rev = rev + 1, updated_at = ? "
        "WHERE project_id = ? AND path = ?",
        (now, project_id, path),
    )
    conn.execute(
        "UPDATE projects SET primary_path = ?, rev = rev + 1, updated_at = ? "
        "WHERE id = ?",
        (path, now, project_id),
    )


def set_primary(conn: sqlite3.Connection, project_id: str, path: str) -> bool:
    norm = _normalize_path(path)
    with write_txn(conn):
        exists = conn.execute(
            "SELECT 1 FROM project_folders WHERE project_id = ? AND path = ?",
            (project_id, norm),
        ).fetchone()
        if exists is None:
            return False
        _set_primary_locked(conn, project_id, norm)
    return True


def archive_project(conn: sqlite3.Connection, project_id: str) -> bool:
    with write_txn(conn):
        cur = conn.execute(
            "UPDATE projects SET archived = 1, rev = rev + 1, updated_at = ? "
            "WHERE id = ?",
            (float(_now()), project_id),
        )
    return cur.rowcount > 0


def restore_project(conn: sqlite3.Connection, project_id: str) -> bool:
    with write_txn(conn):
        cur = conn.execute(
            "UPDATE projects SET archived = 0, rev = rev + 1, updated_at = ? "
            "WHERE id = ?",
            (float(_now()), project_id),
        )
    return cur.rowcount > 0


def delete_project(conn: sqlite3.Connection, project_id: str) -> bool:
    """Hard-delete a project and its folders (cascade).

    Every deleted row leaves a tombstone behind: another device that already has
    the project (or a reinstall that re-runs an old bootstrap) must be able to
    learn that it is gone, and a bare absence carries no such information.
    """
    with write_txn(conn):
        proj = conn.execute(
            "SELECT uid, rev, slug FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        folders = conn.execute(
            "SELECT uid, rev, path FROM project_folders WHERE project_id = ?",
            (project_id,),
        ).fetchall()
        cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        if proj is not None and cur.rowcount > 0:
            now = float(_now())
            _write_tombstone(
                conn,
                proj["uid"] or _uid_for_project(proj["slug"]),
                "project",
                int(proj["rev"] or 0) + 1,
                now=now,
            )
            for folder in folders:
                _write_tombstone(
                    conn,
                    folder["uid"]
                    or _uid_for_folder(proj["slug"], folder["path"]),
                    "folder",
                    int(folder["rev"] or 0) + 1,
                    now=now,
                )
    return cur.rowcount > 0


# ---------------------------------------------------------------------------
# Active-project pointer (project_meta KV)
# ---------------------------------------------------------------------------


_ACTIVE_META_KEY = "active_id"


def set_active(conn: sqlite3.Connection, project_id: Optional[str]) -> None:
    """Set (or clear, when ``None``) the active project pointer."""
    with write_txn(conn):
        if project_id is None:
            conn.execute("DELETE FROM project_meta WHERE key = ?", (_ACTIVE_META_KEY,))
        else:
            conn.execute(
                "INSERT INTO project_meta (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (_ACTIVE_META_KEY, project_id),
            )


def get_active_id(conn: sqlite3.Connection) -> Optional[str]:
    row = conn.execute(
        "SELECT value FROM project_meta WHERE key = ?", (_ACTIVE_META_KEY,)
    ).fetchone()
    return row["value"] if row else None


# ---------------------------------------------------------------------------
# Discovered repos (filesystem scan cache)
# ---------------------------------------------------------------------------


def record_discovered_repos(
    conn: sqlite3.Connection,
    repos: Iterable[tuple[str, Optional[str]]],
    *,
    replace: bool = False,
) -> int:
    """Persist scanned git repo roots into the cache.

    ``repos`` is an iterable of ``(root, label)``. Roots are normalized; the
    label falls back to the basename. Returns the number of rows written.

    When ``replace`` is true, this is the authoritative result of a fresh disk
    scan: delete stale rows first so old eval/worktree noise disappears instead
    of living forever in the cache.
    """
    now = _now()
    rows = []
    for root, label in repos:
        norm = _normalize_path(root)
        if not norm:
            continue
        rows.append((norm, (label or os.path.basename(norm) or norm), now))

    with write_txn(conn):
        if replace:
            conn.execute("DELETE FROM discovered_repos")
        if rows:
            conn.executemany(
                "INSERT INTO discovered_repos (root, label, last_seen) VALUES (?, ?, ?) "
                "ON CONFLICT(root) DO UPDATE SET label = excluded.label, "
                "last_seen = excluded.last_seen",
                rows,
            )
    return len(rows)


def list_discovered_repos(conn: sqlite3.Connection) -> List[dict]:
    """All cached discovered repo roots, most-recently-seen first."""
    rows = conn.execute(
        "SELECT root, label, last_seen FROM discovered_repos ORDER BY last_seen DESC"
    ).fetchall()
    return [
        {"root": r["root"], "label": r["label"], "last_seen": r["last_seen"]}
        for r in rows
    ]


# ---------------------------------------------------------------------------
# Resolution + naming
# ---------------------------------------------------------------------------


def project_for_path(
    conn: sqlite3.Connection, path: str, *, include_archived: bool = False
) -> Optional[Project]:
    """Return the project owning ``path`` (longest-prefix folder match).

    A folder owns ``path`` when ``path`` equals the folder or is nested under
    it. The most specific (longest) folder wins, so nested projects resolve to
    the innermost one.
    """
    if not str(path or "").strip():
        return None
    target = _normalize_path(path)
    sql = (
        "SELECT pf.project_id AS pid, pf.path AS folder "
        "FROM project_folders pf JOIN projects p ON p.id = pf.project_id"
    )
    if not include_archived:
        sql += " WHERE p.archived = 0"
    best_pid: Optional[str] = None
    best_len = -1
    for row in conn.execute(sql).fetchall():
        folder = row["folder"]
        if target == folder or target.startswith(folder.rstrip("/\\") + os.sep) or \
                target.startswith(folder.rstrip("/\\") + "/"):
            if len(folder) > best_len:
                best_len = len(folder)
                best_pid = row["pid"]
    if best_pid is None:
        return None
    return get_project(conn, best_pid)


# Deterministic branch slug: lowercase, separators collapsed, capped.
_BRANCH_SAFE_RE = re.compile(r"[^a-z0-9._-]+")


def branch_name_for(project: Project, task_id: str, *, title: str = "") -> str:
    """Deterministic branch name for a project-linked kanban task.

    Shape: ``<project-slug>/<task-id>`` (optionally ``-<title-slug>``). Stable
    and human-meaningful, replacing the random ``wt/<task-id>`` fallback.
    """
    slug = project.slug or _slugify(project.name)
    base = f"{slug}/{task_id}"
    if title:
        tslug = _BRANCH_SAFE_RE.sub("-", str(title).strip().lower()).strip("-")
        tslug = tslug[:40].strip("-")
        if tslug:
            base = f"{base}-{tslug}"
    return base
