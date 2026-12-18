"""Configuration mirroring for multi-device collaboration (S0).

Config is **mirrored**, not merged: whole entries are copied and the newer write
wins. Anything that needs real merging (chat turns) belongs to the session
oplog, not here — see ``Docs/specs/multi-device-sync.md`` §5.

Reconciliation key, lexicographic descending::

    (rev, updated_at, origin_device)

``origin_device`` is carried through a relay chain untouched (A → B → C keeps
``A``); rewriting it to the relay would make ties flap between devices.
"""

from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1

#: Entity families that take part in the mirror. Order is presentation only.
KINDS: tuple[str, ...] = ("agent", "project", "folder", "device")


def make_uid(kind: str, *parts: object) -> str:
    """Deterministic uid derived from an entity's natural key.

    Both machines must compute the same uid for the same entity, so this can
    never be random: ``folder`` uses a hash because a path is long and contains
    separators; the others are short enough to read in a log line.
    """
    kind = (kind or "").strip()
    if kind not in KINDS:
        raise ValueError(f"unknown kind: {kind}")
    fields = [str(p or "").strip() for p in parts]
    if kind == "folder":
        digest = hashlib.sha1("|".join(fields).encode("utf-8")).hexdigest()
        return f"folder:{digest[:16]}"
    if not fields or not fields[0]:
        raise ValueError(f"empty natural key for {kind}")
    return f"{kind}:{fields[0]}"


def uid_for_agent(agent_id: str) -> str:
    return make_uid("agent", agent_id)


def uid_for_project(slug: str) -> str:
    return make_uid("project", slug)


def uid_for_folder(project_id: str, path: str) -> str:
    return make_uid("folder", project_id, path)


def uid_for_device(device_id: str) -> str:
    return make_uid("device", device_id)


@dataclass
class MirrorEntry:
    """One mirrored configuration row."""

    uid: str
    kind: str
    rev: int = 0
    updated_at: float = 0.0
    origin_device: str = ""
    deleted: bool = False
    payload: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.uid = (self.uid or "").strip()
        self.kind = (self.kind or "").strip()
        try:
            self.rev = int(self.rev)
        except (TypeError, ValueError):
            self.rev = 0
        try:
            self.updated_at = float(self.updated_at)
        except (TypeError, ValueError):
            self.updated_at = 0.0

    @property
    def key(self) -> tuple[int, float, str]:
        return (self.rev, self.updated_at, self.origin_device)

    def wins_over(self, other: "MirrorEntry") -> bool:
        """Strictly newer by the reconciliation key."""
        return self.key > other.key

    def same_generation(self, other: "MirrorEntry") -> bool:
        return self.key == other.key

    def to_dict(self, *, with_payload: bool = True) -> dict[str, Any]:
        data: dict[str, Any] = {
            "uid": self.uid,
            "kind": self.kind,
            "rev": self.rev,
            "updated_at": self.updated_at,
            "origin_device": self.origin_device,
            "deleted": bool(self.deleted),
        }
        if with_payload:
            data["payload"] = self.payload
        return data

    @classmethod
    def from_dict(cls, raw: object) -> "MirrorEntry | None":
        if not isinstance(raw, dict):
            return None
        uid = str(raw.get("uid") or "").strip()
        kind = str(raw.get("kind") or "").strip()
        if not uid or kind not in KINDS:
            return None
        payload = raw.get("payload")
        return cls(
            uid=uid,
            kind=kind,
            rev=raw.get("rev") or 0,
            updated_at=raw.get("updated_at") or 0.0,
            origin_device=str(raw.get("origin_device") or ""),
            deleted=bool(raw.get("deleted")),
            payload=payload if isinstance(payload, dict) else {},
        )

    @classmethod
    def tombstone(
        cls,
        entry: "MirrorEntry",
        *,
        origin_device: str = "",
        updated_at: float = 0.0,
    ) -> "MirrorEntry":
        """Delete marker that always outranks the row it kills."""
        return cls(
            uid=entry.uid,
            kind=entry.kind,
            rev=entry.rev + 1,
            updated_at=updated_at or entry.updated_at,
            origin_device=origin_device or entry.origin_device,
            deleted=True,
            payload={},
        )


@dataclass
class MergeOutcome:
    """What :func:`merge` did, per uid — the audit trail the UI can show."""

    applied: list[str] = field(default_factory=list)
    tombstoned: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)

    @property
    def changed(self) -> bool:
        return bool(self.applied or self.tombstoned)

    def summary(self) -> str:
        return (
            f"applied={len(self.applied)} tombstoned={len(self.tombstoned)} "
            f"skipped={len(self.skipped)} conflicts={len(self.conflicts)}"
        )


def merge(
    local: dict[str, MirrorEntry],
    remote: Iterable[MirrorEntry],
) -> tuple[dict[str, MirrorEntry], MergeOutcome]:
    """Fold remote entries into ``local`` (in place on a copy) and report.

    Rules (spec §5.3):
    * unknown uid → adopt, tombstones included (a tombstone must survive a
      reinstall so the row cannot come back from the dead);
    * known uid, remote strictly newer → overwrite;
    * known uid, same generation but different payload → conflict, keep local
      (this only happens after a bug; never resolve it by coin flip);
    * otherwise → skip (idempotent replay).
    """
    merged = dict(local)
    outcome = MergeOutcome()

    for entry in remote:
        if not isinstance(entry, MirrorEntry) or not entry.uid:
            continue
        current = merged.get(entry.uid)
        if current is None:
            merged[entry.uid] = entry
            (outcome.tombstoned if entry.deleted else outcome.applied).append(entry.uid)
            continue

        if entry.same_generation(current):
            if entry.deleted != current.deleted or entry.payload != current.payload:
                logger.warning(
                    "config_mirror: same-generation drift on %s (local=%s remote=%s)",
                    entry.uid,
                    current.origin_device,
                    entry.origin_device,
                )
                outcome.conflicts.append(entry.uid)
            else:
                outcome.skipped.append(entry.uid)
            continue

        if entry.wins_over(current):
            merged[entry.uid] = entry
            (outcome.tombstoned if entry.deleted else outcome.applied).append(entry.uid)
        else:
            outcome.skipped.append(entry.uid)

    return merged, outcome


def live_entries(entries: dict[str, MirrorEntry], kind: str | None = None) -> list[MirrorEntry]:
    """Entries that still exist (tombstones excluded), optionally by kind."""
    return [
        e
        for e in entries.values()
        if not e.deleted and (kind is None or e.kind == kind)
    ]


@dataclass
class MirrorSnapshot:
    """A transportable view of one device's mirrored configuration."""

    device_id: str
    entries: list[MirrorEntry] = field(default_factory=list)
    generated_at: float = 0.0
    schema: int = SCHEMA_VERSION

    def by_uid(self) -> dict[str, MirrorEntry]:
        return {e.uid: e for e in self.entries}

    def to_dict(self, *, include_tombstones: bool = True) -> dict[str, Any]:
        rows = [
            e.to_dict()
            for e in self.entries
            if include_tombstones or not e.deleted
        ]
        return {
            "schema": self.schema,
            "device_id": self.device_id,
            "generated_at": self.generated_at,
            "entries": rows,
        }

    def to_json(self, *, include_tombstones: bool = True) -> str:
        return json.dumps(
            self.to_dict(include_tombstones=include_tombstones),
            ensure_ascii=False,
            indent=2,
        )

    @classmethod
    def from_dict(cls, raw: object) -> "MirrorSnapshot":
        if not isinstance(raw, dict):
            raise ValueError("snapshot must be an object")
        schema = int(raw.get("schema") or SCHEMA_VERSION)
        if schema > SCHEMA_VERSION:
            raise ValueError(f"snapshot schema {schema} newer than supported {SCHEMA_VERSION}")
        rows = raw.get("entries")
        entries: list[MirrorEntry] = []
        if isinstance(rows, list):
            for row in rows:
                entry = MirrorEntry.from_dict(row)
                if entry is None:
                    logger.warning("config_mirror: skipping malformed entry %r", row)
                    continue
                entries.append(entry)
        return cls(
            device_id=str(raw.get("device_id") or ""),
            entries=entries,
            generated_at=float(raw.get("generated_at") or 0.0),
            schema=schema,
        )

    @classmethod
    def from_json(cls, text: str) -> "MirrorSnapshot":
        return cls.from_dict(json.loads(text))

    def write_to(self, path: Path | str) -> Path:
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(self.to_json(), encoding="utf-8")
        return target

    @classmethod
    def read_from(cls, path: Path | str) -> "MirrorSnapshot":
        return cls.from_json(Path(path).read_text(encoding="utf-8"))


def bump(entry: MirrorEntry, *, origin_device: str, updated_at: float) -> MirrorEntry:
    """Return ``entry`` as a new generation written by ``origin_device``.

    Every local write must go through this so the peer always sees a strictly
    newer key; forgetting it makes edits invisible instead of losing them.
    """
    return MirrorEntry(
        uid=entry.uid,
        kind=entry.kind,
        rev=entry.rev + 1,
        updated_at=updated_at,
        origin_device=origin_device,
        deleted=entry.deleted,
        payload=dict(entry.payload),
    )
