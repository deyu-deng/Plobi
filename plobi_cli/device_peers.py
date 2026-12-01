"""Trusted peer devices for multi-device collaboration (S0).

Pairing does **not** open a second transport: a mounted folder already knows how
to reach a device (``host`` / ``user`` / ``port`` / ``key_path``). A peer is that
same endpoint plus an identity and a per-scope consent record — see
``Docs/specs/multi-device-sync.md`` §4.

Storage: ``PLOBI_HOME/device_peers.json``. The pairing token never lands on disk
in clear text, only its ``sha256:`` fingerprint (same discipline as
``state.db``'s ``_SECRET_FILE_NAMES``).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

logger = logging.getLogger(__name__)

#: Sync scopes a user can tick per device. Keep this list closed and short: every
#: entry is a separate mechanism, not a separate flag on one mechanism.
SCOPES: tuple[str, ...] = ("agent_config", "chat_history", "memory_summary")

#: Off by default: chat history is the expensive, conflict-bearing one.
DEFAULT_SCOPES: dict[str, bool] = {
    "agent_config": True,
    "chat_history": False,
    "memory_summary": True,
}

SCHEMA_VERSION = 1


def fingerprint(token: str) -> str:
    """Return the storage form of a pairing token (never the token itself)."""
    raw = (token or "").encode("utf-8")
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def normalize_scopes(raw: object) -> dict[str, bool]:
    """Coerce ``raw`` into exactly :data:`SCOPES` keys with bool values."""
    out = dict(DEFAULT_SCOPES)
    if isinstance(raw, dict):
        for name in SCOPES:
            value = raw.get(name)
            if isinstance(value, bool):
                out[name] = value
    return out


@dataclass
class Peer:
    """One paired device, as this machine remembers it."""

    device_id: str
    name: str = ""
    platform: str = ""
    host: str = ""
    port: int = 22
    user: str = ""
    app_version: str = ""
    schema: int = SCHEMA_VERSION
    paired_at: float = 0.0
    last_seen_at: float = 0.0
    token_fingerprint: str = ""
    #: ``None`` means "the caller said nothing about consent" (e.g. a handshake
    #: reply). That must not silently reset a scope the user already ticked, so
    #: the distinction is kept in :attr:`scopes_provided` instead of guessed from
    #: the normalised dict (which always has every key).
    scopes: dict[str, bool] | None = None
    scopes_provided: bool = False
    extra: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.device_id = (self.device_id or "").strip()
        if self.scopes is None:
            self.scopes = dict(DEFAULT_SCOPES)
            self.scopes_provided = False
        else:
            self.scopes = normalize_scopes(self.scopes)
            self.scopes_provided = True
        try:
            self.port = int(self.port)
        except (TypeError, ValueError):
            self.port = 22

    @property
    def display(self) -> str:
        """``Turtlelet · win01`` — name first, id second, never a scheme."""
        return f"{self.name} · {self.device_id}" if self.name else self.device_id

    def scope_enabled(self, scope: str) -> bool:
        return bool(self.scopes.get(scope, False))

    def enabled_scopes(self) -> tuple[str, ...]:
        return tuple(s for s in SCOPES if self.scopes.get(s))

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "device_id": self.device_id,
            "name": self.name,
            "platform": self.platform,
            "host": self.host,
            "port": self.port,
            "user": self.user,
            "app_version": self.app_version,
            "schema": self.schema,
            "paired_at": self.paired_at,
            "last_seen_at": self.last_seen_at,
            "token_fingerprint": self.token_fingerprint,
            "scopes": dict(self.scopes),
        }
        data.update(self.extra)
        return data

    @classmethod
    def from_dict(cls, raw: object) -> "Peer | None":
        if not isinstance(raw, dict):
            return None
        device_id = str(raw.get("device_id") or "").strip()
        if not device_id:
            return None
        known = {
            "device_id",
            "name",
            "platform",
            "host",
            "port",
            "user",
            "app_version",
            "schema",
            "paired_at",
            "last_seen_at",
            "token_fingerprint",
            "scopes",
        }
        extra = {k: v for k, v in raw.items() if k not in known}
        return cls(
            device_id=device_id,
            name=str(raw.get("name") or ""),
            platform=str(raw.get("platform") or ""),
            host=str(raw.get("host") or ""),
            port=raw.get("port") or 22,
            user=str(raw.get("user") or ""),
            app_version=str(raw.get("app_version") or ""),
            schema=int(raw.get("schema") or SCHEMA_VERSION),
            paired_at=float(raw.get("paired_at") or 0.0),
            last_seen_at=float(raw.get("last_seen_at") or 0.0),
            token_fingerprint=str(raw.get("token_fingerprint") or ""),
            scopes=raw.get("scopes") if "scopes" in raw else None,
            extra=extra,
        )

    @classmethod
    def from_mounted_folder(
        cls, folder: object, *, name: str = "", now: float | None = None
    ) -> "Peer | None":
        """Build a peer skeleton from a mounted-folder record.

        The mount registry already holds the reachability facts; the caller only
        needs to add consent. Duck-typed on purpose so this module never imports
        ``tools.mounted_folders`` (that one reaches into tools, not plobi_cli).
        """
        device_id = str(getattr(folder, "id", "") or "").strip()
        if not device_id:
            return None
        return cls(
            device_id=device_id,
            name=name or str(getattr(folder, "label", "") or ""),
            host=str(getattr(folder, "host", "") or ""),
            port=getattr(folder, "port", 22) or 22,
            user=str(getattr(folder, "user", "") or ""),
            paired_at=float(now if now is not None else time.time()),
        )


def default_peers_path() -> Path:
    """``PLOBI_HOME/device_peers.json`` (respects the PLOBI_HOME override)."""
    override = os.environ.get("PLOBI_DEVICE_PEERS", "").strip()
    if override:
        return Path(override)
    try:
        from plobi_constants import get_plobi_home

        root = Path(get_plobi_home())
    except Exception:  # pragma: no cover - constant import is best effort
        root = Path.home() / ".plobi"
    return root / "device_peers.json"


class PeerStore:
    """Tiny JSON-backed peer directory.

    Deliberately dumb: no locking beyond atomic replace, no merge logic. Config
    reconciliation lives in :mod:`plobi_cli.config_mirror`.
    """

    def __init__(self, config_path: Path | str | None = None) -> None:
        self.config_path = Path(config_path) if config_path is not None else default_peers_path()
        self._peers: dict[str, Peer] = {}
        self.load()

    # ---------------------------------------------------------------- loading
    def load(self) -> None:
        self._peers = {}
        if not self.config_path.exists():
            return
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            logger.warning("device_peers: unreadable %s (%s); starting empty", self.config_path, exc)
            return
        rows = data.get("peers") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            return
        for raw in rows:
            peer = Peer.from_dict(raw)
            if peer is None:
                continue
            if peer.device_id in self._peers:
                logger.warning("device_peers: duplicate device_id %s skipped", peer.device_id)
                continue
            self._peers[peer.device_id] = peer

    def save(self) -> None:
        payload = {
            "schema": SCHEMA_VERSION,
            "peers": [p.to_dict() for p in self._peers.values()],
        }
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.config_path.with_suffix(self.config_path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.config_path)

    # ----------------------------------------------------------------- access
    def all(self) -> list[Peer]:
        return list(self._peers.values())

    def get(self, device_id: str) -> Peer | None:
        return self._peers.get((device_id or "").strip())

    def known(self, device_id: str) -> bool:
        return (device_id or "").strip() in self._peers

    def upsert(self, peer: Peer) -> Peer:
        existing = self._peers.get(peer.device_id)
        if existing is not None:
            # Runtime facts belong to the new record; consent belongs to the user,
            # so an unset scope in the incoming record keeps the stored choice.
            if not peer.scopes_provided:
                peer.scopes = dict(existing.scopes)
                peer.scopes_provided = True
            if not peer.paired_at:
                peer.paired_at = existing.paired_at
        if not peer.paired_at:
            peer.paired_at = time.time()
        self._peers[peer.device_id] = peer
        return peer

    def remove(self, device_id: str) -> bool:
        return self._peers.pop((device_id or "").strip(), None) is not None

    def set_scope(self, device_id: str, scope: str, enabled: bool) -> Peer:
        if scope not in SCOPES:
            raise ValueError(f"unknown scope: {scope}")
        peer = self.get(device_id)
        if peer is None:
            raise KeyError(f"unknown device: {device_id}")
        peer.scopes[scope] = bool(enabled)
        return peer

    def record_seen(self, device_id: str, now: float | None = None) -> None:
        peer = self.get(device_id)
        if peer is not None:
            peer.last_seen_at = float(now if now is not None else time.time())

    def enabled_for(self, scope: str) -> list[Peer]:
        if scope not in SCOPES:
            raise ValueError(f"unknown scope: {scope}")
        return [p for p in self._peers.values() if p.scope_enabled(scope)]

    def sync_from_mounts(self, folders: Iterable[object]) -> list[Peer]:
        """Adopt endpoints that exist as mounts but were never paired.

        A mount is reachability only; adopting it grants **no** scope. The result
        lists the newly visible (unpaired-consent) peers so the UI can prompt.
        """
        added: list[Peer] = []
        for folder in folders:
            skeleton = Peer.from_mounted_folder(folder)
            if skeleton is None or self.known(skeleton.device_id):
                continue
            self._peers[skeleton.device_id] = skeleton
            added.append(skeleton)
        return added
