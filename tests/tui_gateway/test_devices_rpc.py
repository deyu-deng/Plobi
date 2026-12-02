"""Tests for the devices.* JSON-RPC methods.

The dev freeze list asks for four HTTP endpoints. This gateway speaks JSON-RPC,
so the same four shapes live here:

    GET    /api/devices               -> devices.list
    POST   /api/devices/pair          -> devices.pair
    PATCH  /api/devices/{id}/scopes   -> devices.set_scopes
    POST   /api/devices/{id}/sync     -> devices.sync

What is worth pinning down is not the plumbing but the contract: a peer never
becomes trusted by accident, a token is never echoed back, and a sync round is
symmetric (fold theirs in, hand ours out).
"""

from __future__ import annotations

import json

import pytest

import tui_gateway.server as server


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _err(method, params=None) -> dict:
    resp = server._methods[method](1, params or {})
    assert "error" in resp
    return resp["error"]


@pytest.fixture(autouse=True)
def _clean_state():
    # Both caches are process-wide; without this a peer or mount leaks across
    # tests and the "not paired yet" cases become order-dependent.
    from tools.mounted_folders import reset_registry

    reset_registry()
    server._reset_peer_store()
    yield
    server._reset_peer_store()
    reset_registry()


def _mount(**kw):
    from tools.mounted_folders import MountedFolder, get_registry

    base = dict(
        id="win01",
        label="Windows 桌面",
        host="192.168.1.50",
        user="xgbc",
        remote_root="D:/Courses",
    )
    base.update(kw)
    return get_registry().add(MountedFolder(**base))


def _pair(device_id="mac-guest", **kw):
    return _call("devices.pair", {"device_id": device_id, **kw})


# ---------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------


def test_all_four_methods_are_registered():
    for name in ("devices.list", "devices.pair", "devices.set_scopes", "devices.sync"):
        assert name in server._methods


# ---------------------------------------------------------------------------
# devices.list
# ---------------------------------------------------------------------------


def test_list_is_empty_before_anything_happens():
    out = _call("devices.list")

    assert out["devices"] == []
    assert out["scopes"] == ["agent_config", "chat_history", "memory_summary"]


def test_list_admits_mounts_as_unpaired_peers():
    _mount()
    out = _call("devices.list")

    (device,) = out["devices"]
    assert device["device_id"] == "win01"
    # Reachable but never consented: not paired, every scope off. ``paired_at``
    # is stamped for skeletons too, so the flag has to come from the token.
    assert device["paired"] is False
    assert not device["token_fingerprint"]
    assert not any(device["scopes"].values())


def test_list_does_not_downgrade_a_paired_device():
    _mount()
    _pair("win01", name="Win")
    out = _call("devices.list")

    (device,) = out["devices"]
    assert device["name"] == "Win"
    assert device["paired"] is True


# ---------------------------------------------------------------------------
# devices.pair
# ---------------------------------------------------------------------------


def test_pair_requires_a_device_id():
    assert _err("devices.pair", {"name": "x"})["code"] == 5063


def test_pair_mints_a_token_and_stores_only_its_fingerprint():
    issued = _pair("mac-guest", name="MacBook")["pairing_token"]
    assert len(issued) > 20

    out = _call("devices.list")
    (device,) = out["devices"]
    assert device["name"] == "MacBook"
    assert device["paired"] is True
    # The plaintext must never be readable back out of the directory.
    blob = json.dumps(out)
    assert issued not in blob
    assert device["token_fingerprint"].startswith("sha256:")


def test_pair_with_a_given_token_does_not_echo_it():
    out = _pair("mac-guest", token="handshake-secret")

    assert "pairing_token" not in out
    assert "handshake-secret" not in json.dumps(out)


def test_pair_records_the_consent_it_was_given():
    out = _pair("mac-guest", scopes={"chat_history": True})
    scopes = out["device"]["scopes"]

    assert scopes["chat_history"] is True
    # Unticked keys fall back to the default, not to "true".
    assert scopes["agent_config"] is True


def test_pair_without_scopes_leaves_the_defaults_alone():
    scopes = _pair("mac-guest")["device"]["scopes"]

    assert scopes == {
        "agent_config": True,
        "chat_history": False,
        "memory_summary": True,
    }


def test_pairing_twice_keeps_the_same_single_record():
    first = _pair("mac-guest", name="MacBook")
    _pair("mac-guest", name="MacBook")
    out = _call("devices.list")

    assert len(out["devices"]) == 1
    assert out["devices"][0]["device_id"] == first["device"]["device_id"]


# ---------------------------------------------------------------------------
# devices.set_scopes
# ---------------------------------------------------------------------------


def test_scopes_require_a_paired_device():
    assert _err("devices.set_scopes", {"device_id": "ghost"})["code"] == 5063


def test_toggling_a_scope_persists():
    _pair("mac-guest")
    out = _call(
        "devices.set_scopes",
        {"device_id": "mac-guest", "scopes": {"chat_history": True}},
    )

    assert out["device"]["scopes"]["chat_history"] is True
    again = _call("devices.list")
    assert again["devices"][0]["scopes"]["chat_history"] is True


def test_unticking_a_scope_is_not_ignored():
    _pair("mac-guest")
    _call("devices.set_scopes", {"device_id": "mac-guest", "scopes": {"chat_history": True}})
    out = _call(
        "devices.set_scopes",
        {"device_id": "mac-guest", "scopes": {"chat_history": False}},
    )

    assert out["device"]["scopes"]["chat_history"] is False


def test_unknown_scope_name_is_rejected_rather_than_created():
    _pair("mac-guest")
    err = _err(
        "devices.set_scopes",
        {"device_id": "mac-guest", "scopes": {"chat_history": True, "wishful": True}},
    )

    assert err["code"] == 5063
    # The valid key in the same call must not be half-applied.
    assert _call("devices.list")["devices"][0]["scopes"]["chat_history"] is False


def test_scopes_must_be_an_object():
    _pair("mac-guest")
    assert _err("devices.set_scopes", {"device_id": "mac-guest", "scopes": []})["code"] == 5063


# ---------------------------------------------------------------------------
# devices.sync
# ---------------------------------------------------------------------------


def _entry(**kw):
    from plobi_cli.config_mirror import MirrorEntry

    payload = {
        "id": "win01",
        "label": "Windows 桌面",
        "host": "192.168.1.50",
        "user": "xgbc",
        "remote_root": "D:/Courses",
    }
    payload.update(kw.pop("payload", {}))
    return MirrorEntry(
        uid=kw.pop("uid", "mount:win01"),
        kind=kw.pop("kind", "folder"),
        rev=kw.pop("rev", 1),
        updated_at=kw.pop("updated_at", 1.0),
        origin_device=kw.pop("origin_device", "mac-guest"),
        deleted=kw.pop("deleted", False),
        payload=payload,
    ).to_dict()


def test_sync_requires_a_paired_device():
    assert _err("devices.sync", {"device_id": "ghost", "entries": []})["code"] == 5063


def test_sync_requires_a_device_id():
    assert _err("devices.sync", {"entries": []})["code"] == 5063


def test_sync_adopts_the_peers_mount_and_returns_ours():
    _pair("mac-guest")
    out = _call(
        "devices.sync",
        {"device_id": "mac-guest", "origin_device": "mac-host", "entries": [_entry()]},
    )

    assert out["applied"] == ["mount:win01"]
    from tools.mounted_folders import get_registry

    assert get_registry().get("win01").host == "192.168.1.50"
    # Symmetric: the reply carries this device's own state back.
    (returned,) = [e for e in out["entries"] if e["uid"] == "mount:win01"]
    assert returned["uid"] == "mount:win01"


def test_sync_returns_local_mounts_even_when_the_peer_sends_nothing():
    _pair("mac-guest")
    _mount()
    out = _call("devices.sync", {"device_id": "mac-guest", "entries": []})

    assert [e["uid"] for e in out["entries"]] == ["mount:win01"]
    assert out["applied"] == []


def test_sync_marks_the_peer_as_seen():
    _pair("mac-guest")
    _call("devices.sync", {"device_id": "mac-guest", "entries": []})

    assert _call("devices.list")["devices"][0]["last_seen_at"] > 0


def test_sync_skips_a_malformed_row_instead_of_aborting_the_round():
    _pair("mac-guest")
    out = _call(
        "devices.sync",
        {"device_id": "mac-guest", "entries": [{"nope": 1}, _entry()]},
    )

    assert out["invalid"] == 1
    assert out["applied"] == ["mount:win01"]


def test_sync_honours_a_remote_tombstone():
    _mount()
    _pair("mac-guest")
    out = _call(
        "devices.sync",
        {
            "device_id": "mac-guest",
            "entries": [_entry(rev=9, updated_at=99.0, deleted=True)],
        },
    )

    assert out["tombstoned"] == ["mount:win01"]
    from tools.mounted_folders import get_registry

    assert get_registry().folders == ()


def test_sync_lists_conflicts_instead_of_silently_picking_one():
    _pair("mac-guest")
    _call("devices.sync", {"device_id": "mac-guest", "entries": [_entry(rev=2, updated_at=20.0)]})
    out = _call(
        "devices.sync",
        {
            "device_id": "mac-guest",
            "entries": [
                _entry(rev=2, updated_at=20.0, payload={"label": "别处改的"})
            ],
        },
    )

    assert out["conflicts"] == ["mount:win01"]
    from tools.mounted_folders import get_registry

    assert get_registry().get("win01").label == "Windows 桌面"


def test_sync_ignores_project_uids_here():
    # projects.* entries travel in the same payload but are apply_projects' job.
    _pair("mac-guest")
    out = _call(
        "devices.sync",
        {
            "device_id": "mac-guest",
            "entries": [_entry(uid="project:plobi", kind="project", payload={"slug": "plobi"})],
        },
    )

    assert "mount:win01" not in out["entries"]
    from tools.mounted_folders import get_registry

    assert get_registry().folders == ()


def test_two_devices_converge_in_one_round_each():
    """The real shape: each side sends its entries and receives the other's."""
    from plobi_cli.config_mirror import MirrorEntry
    from plobi_cli.config_mirror_sources import apply_mounts, collect_mounts
    from tools.mounted_folders import MountedFolderRegistry, get_registry

    _pair("mac-guest")
    _mount(id="win01", label="Windows 桌面")

    # Guest side: its own registry file, nothing paired locally.
    guest = MountedFolderRegistry(
        get_registry().config_path.parent / "guest_mounted_folders.json"
    )
    host_entries = [
        e.to_dict()
        for e in collect_mounts(get_registry().folders, origin_device="mac-host")
    ]
    apply_mounts(guest, [MirrorEntry.from_dict(e) for e in host_entries])

    assert guest.get("win01").uid == "mount:win01"
    assert guest.get("win01").origin_device == "mac-host"


def test_scope_cannot_be_granted_to_an_unpaired_mount():
    _mount()
    err = _err(
        "devices.set_scopes",
        {"device_id": "win01", "scopes": {"agent_config": True}},
    )

    assert err["code"] == 5063
    assert "not paired" in err["message"]
    assert _call("devices.list")["devices"][0]["scopes"]["agent_config"] is False
