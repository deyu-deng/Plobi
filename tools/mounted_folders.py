"""Registry of remote folders mounted into an agent's workspace.

This is the routing table behind the mount feature: for a given path it answers
"is this inside a mounted remote folder, and if so on which device?".

Deliberately self-contained and config-file backed for now. The product-level
source of truth is a project's folder list, but that schema lives behind the
shared ``types.ts`` contract, so wiring it in is a separate, reviewable step
(see ``Docs/specs/multi-device-folder-mount.md`` §4). Keeping the registry
independent means the transport and the routing rules can be tested and proven
before the contract changes.

Path namespace
--------------
``<folder_id>://<absolute path>`` addresses a mount explicitly; a bare path is
matched against every mount root by longest prefix, and reported as local
(``None``) when nothing matches. Two mounts are never merged, and a miss never
silently becomes a local hit — an explicit device id that does not exist is an
error, not a fallback.
"""

from __future__ import annotations

import json
import logging
import os
import posixpath
import re
import threading
import time
from dataclasses import dataclass, field, replace
from pathlib import Path

logger = logging.getLogger(__name__)

SCHEME_SEP = "://"

_WIN_ROOT_RE = re.compile(r"^[A-Za-z]:")
# A single letter before "//" is a drive designator ("C://x"), not a mount id.
_DRIVE_HEAD_RE = re.compile(r"^[A-Za-z]$")

# Keys owned by the dataclass; anything else round-trips through ``extras``.
_RESERVED_MOUNT_KEYS = frozenset(
    {
        "id",
        "label",
        "host",
        "user",
        "remote_root",
        "port",
        "key_path",
        "uid",
        "rev",
        "updated_at",
        "origin_device",
    }
)


# Fields a peer may legitimately change. ``id`` is included-adjacent on purpose:
# renaming the local id would orphan the uid peers already know.
_MUTABLE_MOUNT_FIELDS = frozenset(
    {"label", "host", "user", "remote_root", "port", "key_path"}
)


def mount_uid(folder_id: str) -> str:
    """Stable sync identity for a mount.

    Derived from the mount id only: the id is user-chosen and stable across
    machines (``win01`` on both sides), while the label is cosmetic and the
    index in the list is not stable at all. A rename therefore keeps the same
    uid and merges as an update instead of resurrecting a tombstone.
    """
    return f"mount:{folder_id}"


def _as_int(value: object) -> int:
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0


def _as_float(value: object) -> float:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0


# Per-agent ceiling on mounted folders. A soft constant, not a hard limit baked into
# call sites: the UI reads ``capacity()`` and the ceiling can be raised through
# ``PLOBI_MAX_MOUNTED_FOLDERS`` without touching the on-disk format (``folders`` is a
# list and the payload carries ``version``), so capacity stays an operational choice.
DEFAULT_MAX_MOUNTS = 16
MAX_MOUNTS_ENV = "PLOBI_MAX_MOUNTED_FOLDERS"


class UnknownMountError(LookupError):
    """An explicit ``folder_id://`` prefix names a mount that is not registered."""

    code = "UNKNOWN_MOUNT"


class TooManyMountsError(ValueError):
    """Adding this folder would exceed the per-agent mount capacity."""

    code = "TOO_MANY_MOUNTS"


def max_mounts_from_env() -> int:
    """Resolve the mount ceiling: a positive env override wins, else the default."""
    raw = (os.environ.get(MAX_MOUNTS_ENV) or "").strip()
    if raw:
        try:
            value = int(raw)
        except ValueError:
            logger.warning("ignoring non-integer %s=%r", MAX_MOUNTS_ENV, raw)
        else:
            if value > 0:
                return value
            logger.warning("ignoring non-positive %s=%r", MAX_MOUNTS_ENV, raw)
    return DEFAULT_MAX_MOUNTS


def default_registry_path() -> Path:
    home = os.environ.get("PLOBI_HOME") or os.path.expanduser("~/.plobi")
    return Path(home) / "mounted_folders.json"


def _norm_for_match(path: str) -> str:
    """Normalise for comparison only — never for display."""
    p = (path or "").strip().replace("\\", "/")
    if _WIN_ROOT_RE.match(p):
        p = p[0].upper() + p[1:]
    return posixpath.normpath(p) if p else p


def _prefix_match(root: str, path: str) -> bool:
    root_n, path_n = _norm_for_match(root), _norm_for_match(path)
    if _WIN_ROOT_RE.match(root_n):
        root_n, path_n = root_n.lower(), path_n.lower()
    return path_n == root_n or path_n.startswith(root_n + "/")


@dataclass(frozen=True)
class MountedFolder:
    """One remote directory exposed to an agent."""

    id: str
    label: str
    host: str
    user: str
    remote_root: str
    port: int = 22
    key_path: str = ""
    extras: dict = field(default_factory=dict)
    # Sync metadata (see plobi_cli/config_mirror.py). ``uid`` is the identity a
    # peer knows this mount by, so it must survive a rename and must never be
    # derived from the label.
    uid: str = ""
    rev: int = 0
    updated_at: float = 0.0
    origin_device: str = ""

    @property
    def sync_uid(self) -> str:
        """The uid a peer uses for this mount, derived if never stamped."""
        return self.uid or mount_uid(self.id)

    @classmethod
    def from_dict(cls, raw: dict) -> "MountedFolder":
        missing = [k for k in ("id", "host", "user", "remote_root") if not raw.get(k)]
        if missing:
            raise ValueError(f"mounted folder missing required keys: {missing}")
        return cls(
            id=str(raw["id"]),
            label=raw.get("label") or str(raw["remote_root"]),
            host=str(raw["host"]),
            user=str(raw["user"]),
            remote_root=str(raw["remote_root"]),
            port=int(raw.get("port") or 22),
            key_path=raw.get("key_path") or "",
            extras={
                k: v for k, v in raw.items() if k not in _RESERVED_MOUNT_KEYS
            },
            uid=str(raw.get("uid") or ""),
            rev=_as_int(raw.get("rev")),
            updated_at=_as_float(raw.get("updated_at")),
            origin_device=str(raw.get("origin_device") or ""),
        )

    def to_dict(self) -> dict:
        out = {
            "id": self.id,
            "label": self.label,
            "host": self.host,
            "user": self.user,
            "remote_root": self.remote_root,
            "port": self.port,
            "key_path": self.key_path,
            "uid": self.sync_uid,
            "rev": self.rev,
            "updated_at": self.updated_at,
            "origin_device": self.origin_device,
        }
        out.update(self.extras)
        return out


class MountedFolderRegistry:
    """Loads mounts from disk, resolves paths, owns their environments."""

    def __init__(
        self,
        config_path: Path | None = None,
        *,
        max_mounts: int | None = None,
    ):
        self.config_path = Path(config_path) if config_path else default_registry_path()
        self.max_mounts = (
            max_mounts if max_mounts is not None else max_mounts_from_env()
        )
        if self.max_mounts <= 0:
            raise ValueError(f"max_mounts must be positive, got {self.max_mounts!r}")
        self._folders: list[MountedFolder] = []
        #: uid -> {rev, updated_at, origin_device}. A removal is only knowable
        #: from a record of the thing that is gone, so this lives next to the
        #: mounts: without it a peer re-offers its live copy and the mount
        #: resurrects on the next sync round.
        self._tombstones: dict[str, dict] = {}
        self._envs: dict[str, object] = {}
        self.load()

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------

    def load(self) -> None:
        self._folders = []
        self._tombstones = {}
        if not self.config_path.exists():
            return
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            # A broken registry must not silently look like "no mounts": that
            # would send every path to the local disk.
            raise RuntimeError(
                f"cannot read mount registry {self.config_path}: {exc}"
            ) from exc

        entries = raw.get("folders", raw) if isinstance(raw, dict) else raw
        seen: set[str] = set()
        for item in entries or []:
            try:
                folder = MountedFolder.from_dict(item)
            except (TypeError, ValueError) as exc:
                logger.warning("skipping invalid mount entry %r: %s", item, exc)
                continue
            if folder.id in seen:
                raise ValueError(f"duplicate mount id {folder.id!r}")
            seen.add(folder.id)
            self._folders.append(folder)

        for item in (raw.get("tombstones") or []) if isinstance(raw, dict) else []:
            if not isinstance(item, dict) or not item.get("uid"):
                continue
            self._tombstones[str(item["uid"])] = {
                "rev": _as_int(item.get("rev")),
                "updated_at": _as_float(item.get("updated_at")),
                "origin_device": str(item.get("origin_device") or ""),
            }

        if len(self._folders) > self.max_mounts:
            # Hand-edited files may exceed the ceiling; load must still succeed so the
            # user can see and prune them, otherwise the app cannot start.
            logger.warning(
                "mount registry %s holds %d folders, above the %d ceiling",
                self.config_path,
                len(self._folders),
                self.max_mounts,
            )

        self._backfill_sync_metadata()

    def _stamp_for_backfill(self) -> float:
        """Wall clock for rows that predate the sync columns.

        The file's own mtime, not ``time.time()``: otherwise every launch would
        hand old rows a fresh timestamp, and those rows would keep winning
        merges against a peer that actually edited them.
        """
        try:
            return self.config_path.stat().st_mtime
        except OSError:
            return 0.0

    def _backfill_sync_metadata(self) -> None:
        """Stamp uid/rev/updated_at on rows written before the sync columns.

        Fills only blanks and never bumps an existing rev: a legacy row is
        generation 1, and rewriting it must not look like a peer-side edit.
        """
        stamp = self._stamp_for_backfill()
        stamped: list[MountedFolder] = []
        changed = False
        for folder in self._folders:
            # Field-level, not row-level: a row may carry uid and rev from an
            # older writer yet still miss its timestamp.
            if folder.uid and folder.rev > 0 and folder.updated_at > 0:
                stamped.append(folder)
                continue
            stamped.append(
                replace(
                    folder,
                    uid=folder.sync_uid,
                    rev=folder.rev or 1,
                    updated_at=folder.updated_at or stamp,
                )
            )
            changed = True
        self._folders = stamped
        if not changed:
            return
        try:
            self.save()
        except OSError:
            # Read-only home: keep the in-memory stamps so the session still
            # syncs, just tell the truth about not persisting them.
            logger.warning(
                "could not persist backfilled mount metadata to %s",
                self.config_path,
                exc_info=True,
            )

    def save(self) -> None:
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "folders": [f.to_dict() for f in self._folders],
            "tombstones": [
                {"uid": uid, **meta} for uid, meta in sorted(self._tombstones.items())
            ],
        }
        tmp = self.config_path.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        tmp.replace(self.config_path)

    # ------------------------------------------------------------------
    # Accessors
    # ------------------------------------------------------------------

    @property
    def folders(self) -> tuple[MountedFolder, ...]:
        return tuple(self._folders)

    def get(self, folder_id: str) -> MountedFolder:
        for f in self._folders:
            if f.id == folder_id:
                return f
        raise UnknownMountError(f"no mounted folder with id {folder_id!r}")

    def get_by_uid(self, uid: str) -> MountedFolder | None:
        """Look a mount up by its sync identity (``None`` when unknown)."""
        for f in self._folders:
            if f.sync_uid == uid:
                return f
        return None

    def capacity(self) -> tuple[int, int]:
        """``(used, max)`` — the UI renders "3 / 16" from this and never hardcodes 16."""
        return len(self._folders), self.max_mounts

    def add(self, folder: MountedFolder, *, persist: bool = True) -> MountedFolder:
        if any(f.id == folder.id for f in self._folders):
            raise ValueError(f"duplicate mount id {folder.id!r}")
        self._check_capacity(folder.id)
        # A locally created mount is generation 1 of its own history. Callers
        # may pass an already-stamped folder (re-import, tests); rev is only
        # ever raised here, never reset, so a round-trip cannot lose a win.
        staged = replace(
            folder,
            uid=folder.sync_uid,
            rev=max(folder.rev, 1),
            updated_at=folder.updated_at or time.time(),
        )
        self._folders.append(staged)
        if persist:
            self.save()
        return staged

    def update(
        self,
        folder_id: str,
        *,
        persist: bool = True,
        origin_device: str = "",
        **changes: object,
    ) -> MountedFolder:
        """Edit an existing mount locally, bumping its generation.

        Only routing/cosmetic fields are mutable: ``id`` would orphan the uid
        peers know, and ``uid``/``rev`` are owned by the sync layer.
        """
        unknown = sorted(set(changes) - _MUTABLE_MOUNT_FIELDS)
        if unknown:
            raise ValueError(f"cannot update mount field(s) {unknown}")
        current = self.get(folder_id)
        updated = replace(
            current,
            **changes,
            rev=current.rev + 1,
            updated_at=time.time(),
            origin_device=origin_device or current.origin_device,
        )
        self._folders = [updated if f.id == folder_id else f for f in self._folders]
        if persist:
            self.save()
        return updated

    @property
    def tombstones(self) -> tuple[dict, ...]:
        """Removals this device must keep advertising, oldest uid first."""
        return tuple(
            {"uid": uid, **meta} for uid, meta in sorted(self._tombstones.items())
        )

    def record_tombstone(
        self,
        uid: str,
        *,
        rev: int = 0,
        updated_at: float = 0.0,
        origin_device: str = "",
        persist: bool = True,
    ) -> None:
        self._tombstones[uid] = {
            "rev": int(rev),
            "updated_at": float(updated_at) or time.time(),
            "origin_device": origin_device,
        }
        if persist:
            self.save()

    def clear_tombstone(self, uid: str, *, persist: bool = True) -> None:
        if self._tombstones.pop(uid, None) is not None and persist:
            self.save()

    def apply_tombstone(
        self,
        uid: str,
        *,
        rev: int = 0,
        updated_at: float = 0.0,
        origin_device: str = "",
        persist: bool = True,
    ) -> bool:
        """Drop the mount behind ``uid`` and remember that it is gone.

        Returns whether a live mount was actually removed, so the caller can
        tell "this deletion was news" from "already gone, just re-recorded".
        """
        folder = self.get_by_uid(uid)
        if folder is not None:
            self.remove(folder.id, persist=False)
        self._tombstones[uid] = {
            "rev": int(rev),
            "updated_at": float(updated_at) or time.time(),
            "origin_device": origin_device,
        }
        if persist:
            self.save()
        return folder is not None

    def put(self, folder: MountedFolder, *, persist: bool = True) -> MountedFolder:
        """Write a mount verbatim, sync metadata included.

        This is the merge-side entry point: the caller has already decided that
        this generation wins, so rev/uid/updated_at must survive untouched —
        stamping here would invent a generation the peer never saw.
        """
        staged = replace(folder, uid=folder.sync_uid)
        # A live row always beats a tombstone: the peer either re-created the
        # mount or the removal never reached us. Keeping the tombstone would
        # make the next merge delete the row we just wrote.
        self._tombstones.pop(staged.sync_uid, None)
        existing = self.get_by_uid(staged.sync_uid)
        if existing is not None:
            staged = replace(staged, id=existing.id)
            self._folders = [
                staged if f.id == existing.id else f for f in self._folders
            ]
            self._envs.pop(existing.id, None)
        else:
            self._check_capacity(staged.id)
            if any(f.id == staged.id for f in self._folders):
                raise ValueError(f"duplicate mount id {staged.id!r}")
            self._folders.append(staged)
        if persist:
            self.save()
        return staged

    def _check_capacity(self, folder_id: str) -> None:
        if len(self._folders) >= self.max_mounts:
            raise TooManyMountsError(
                f"cannot add mount {folder_id!r}: already at capacity "
                f"({len(self._folders)}/{self.max_mounts}); raise {MAX_MOUNTS_ENV} "
                "or remove a mount first"
            )

    def remove(
        self,
        folder_id: str,
        *,
        persist: bool = True,
        tombstone: bool = False,
        origin_device: str = "",
    ) -> None:
        """Drop a mount. ``tombstone=True`` is the sync-visible deletion.

        The plain call stays tombstone-free on purpose: unpairing a device is a
        local teardown, not a statement that other machines must forget it.
        """
        victim = next((f for f in self._folders if f.id == folder_id), None)
        before = len(self._folders)
        self._folders = [f for f in self._folders if f.id != folder_id]
        if len(self._folders) == before:
            raise UnknownMountError(f"no mounted folder with id {folder_id!r}")
        env = self._envs.pop(folder_id, None)
        if env is not None:
            try:
                env.cleanup()
            except Exception:  # teardown must never raise into the caller
                logger.debug("cleanup failed for mount %s", folder_id, exc_info=True)
        if tombstone and victim is not None:
            self._tombstones[victim.sync_uid] = {
                "rev": victim.rev + 1,
                "updated_at": time.time(),
                "origin_device": origin_device or victim.origin_device,
            }
        if persist:
            self.save()

    # ------------------------------------------------------------------
    # Routing
    # ------------------------------------------------------------------

    def resolve(self, path: str) -> tuple[MountedFolder | None, str]:
        """Map a user-facing path to ``(folder, remote_path)``.

        Returns ``(None, path)`` for a path that belongs to no mount, which the
        caller treats as the local filesystem.
        """
        raw = (path or "").strip()
        if not raw:
            return None, raw

        if SCHEME_SEP in raw:
            head, rest = raw.split(SCHEME_SEP, 1)
            # Guard against a Windows path like "C://x" being read as a scheme.
            if head and not _WIN_ROOT_RE.match(head) and not _DRIVE_HEAD_RE.match(head):
                folder = self.get(head)
                if not rest.startswith("/") and not _WIN_ROOT_RE.match(rest):
                    rest = "/" + rest
                return folder, folder.remote_root if rest == "/" else rest

        matches = [f for f in self._folders if _prefix_match(f.remote_root, raw)]
        if not matches:
            return None, raw
        # Longest root wins, so /data/docs/sub beats /data on nesting.
        best = max(matches, key=lambda f: len(_norm_for_match(f.remote_root)))
        return best, raw

    def find_for_path(self, path: str) -> MountedFolder | None:
        return self.resolve(path)[0]

    # ------------------------------------------------------------------
    # Environments
    # ------------------------------------------------------------------

    def environment(self, folder: MountedFolder | str):
        """Lazily build (and cache) the environment for a mount."""
        from .environments.mounted import MountedFolderEnvironment

        folder = self.get(folder) if isinstance(folder, str) else folder
        env = self._envs.get(folder.id)
        if env is None:
            env = MountedFolderEnvironment(
                host=folder.host,
                user=folder.user,
                remote_root=folder.remote_root,
                alias=folder.label,
                port=folder.port,
                key_path=folder.key_path,
            )
            self._envs[folder.id] = env
        return env

    def close_all(self) -> None:
        for folder_id, env in list(self._envs.items()):
            try:
                env.cleanup()
            except Exception:
                logger.debug("cleanup failed for mount %s", folder_id, exc_info=True)
        self._envs.clear()


# ----------------------------------------------------------------------
# Process-wide registry
# ----------------------------------------------------------------------

_registry: MountedFolderRegistry | None = None
_registry_lock = threading.Lock()


def get_registry() -> MountedFolderRegistry:
    """Return the process-wide registry, loading it on first use.

    Lazy and cached because the routing table is read on every file operation;
    rebuilding it (and re-opening a registry file) per call would be wasteful.
    """
    global _registry
    with _registry_lock:
        if _registry is None:
            _registry = MountedFolderRegistry()
        return _registry


def reset_registry(registry: MountedFolderRegistry | None = None) -> None:
    """Swap the shared registry (tests) and tear down any live environments."""
    global _registry
    with _registry_lock:
        previous, _registry = _registry, registry
    if previous is not None:
        try:
            previous.close_all()
        except Exception:  # teardown must never raise into the caller
            logger.debug("registry close_all failed", exc_info=True)
