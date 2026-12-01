"""Paired-device directory (``device_peers.json``) for multi-device sync S0."""

from __future__ import annotations

import json

from plobi_cli import device_peers as dp


class _Mount:
    """Stand-in for ``MountedFolder`` (duck-typed, no tools import)."""

    def __init__(self, id, label="", host="", user="", port=22):
        self.id = id
        self.label = label
        self.host = host
        self.user = user
        self.port = port


def test_store_starts_empty_when_file_missing(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    assert store.all() == []
    assert store.get("win01") is None


def test_upsert_then_reload_round_trips(tmp_path):
    path = tmp_path / "device_peers.json"
    store = dp.PeerStore(path)
    store.upsert(
        dp.Peer(
            device_id="win01",
            name="Turtlelet",
            platform="win32",
            host="100.64.0.5",
            user="xgbc",
            port=22,
            app_version="0.3.5",
        )
    )
    store.save()

    again = dp.PeerStore(path)
    peer = again.get("win01")
    assert peer is not None
    assert peer.name == "Turtlelet"
    assert peer.host == "100.64.0.5"
    assert peer.display == "Turtlelet · win01"


def test_pairing_token_never_lands_in_clear(tmp_path):
    path = tmp_path / "device_peers.json"
    store = dp.PeerStore(path)
    store.upsert(dp.Peer(device_id="win01", name="Turtlelet"))
    store.get("win01").token_fingerprint = dp.fingerprint("s3cr3t-token")
    store.save()

    raw = path.read_text(encoding="utf-8")
    assert "s3cr3t-token" not in raw
    assert dp.fingerprint("s3cr3t-token").startswith("sha256:")
    assert dp.fingerprint("s3cr3t-token") != dp.fingerprint("other")


def test_scopes_are_closed_set_and_default_safe(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    store.upsert(dp.Peer(device_id="win01", scopes={"agent_config": False, "bogus": True}))
    peer = store.get("win01")
    assert set(peer.scopes) == set(dp.SCOPES)
    assert peer.scopes["agent_config"] is False
    assert peer.scopes["chat_history"] is False
    assert "bogus" not in peer.scopes


def test_set_scope_rejects_unknown_scope_and_unknown_device(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    store.upsert(dp.Peer(device_id="win01"))

    store.set_scope("win01", "chat_history", True)
    assert store.get("win01").scope_enabled("chat_history") is True
    assert [p.device_id for p in store.enabled_for("chat_history")] == ["win01"]

    try:
        store.set_scope("win01", "everything", True)
    except ValueError as exc:
        assert "unknown scope" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("unknown scope must raise")

    try:
        store.set_scope("nope", "chat_history", True)
    except KeyError as exc:
        assert "unknown device" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("unknown device must raise")


def test_mount_registry_supplies_endpoint_but_grants_no_scope(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    added = store.sync_from_mounts([_Mount("win01", "Turtlelet", "100.64.0.5", "xgbc")])
    assert [p.device_id for p in added] == ["win01"]

    peer = store.get("win01")
    assert peer.host == "100.64.0.5"
    assert peer.user == "xgbc"
    # Reachability is not consent: discovering an endpoint must not switch on sync.
    assert peer.scope_enabled("chat_history") is False

    # Idempotent: a second pass adds nothing.
    assert store.sync_from_mounts([_Mount("win01", "Turtlelet")]) == []


def test_remove_peer(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    store.upsert(dp.Peer(device_id="win01"))
    assert store.remove("win01") is True
    assert store.remove("win01") is False
    assert store.get("win01") is None


def test_corrupt_file_degrades_to_empty(tmp_path):
    path = tmp_path / "device_peers.json"
    path.write_text("{not json", encoding="utf-8")
    store = dp.PeerStore(path)
    assert store.all() == []


def test_duplicate_and_invalid_rows_are_skipped(tmp_path):
    path = tmp_path / "device_peers.json"
    path.write_text(
        json.dumps(
            {
                "schema": 1,
                "peers": [
                    {"device_id": "win01", "name": "first"},
                    {"device_id": "win01", "name": "second"},
                    {"device_id": "  "},
                    "junk",
                ],
            }
        ),
        encoding="utf-8",
    )
    store = dp.PeerStore(path)
    assert [p.device_id for p in store.all()] == ["win01"]
    assert store.get("win01").name == "first"


def test_upsert_keeps_user_consent_when_incoming_record_unset(tmp_path):
    store = dp.PeerStore(tmp_path / "device_peers.json")
    store.upsert(dp.Peer(device_id="win01"))
    store.set_scope("win01", "chat_history", True)

    # A handshake reply carries no scopes → the user's choice must survive.
    store.upsert(dp.Peer(device_id="win01", name="Turtlelet"))
    assert store.get("win01").scope_enabled("chat_history") is True
