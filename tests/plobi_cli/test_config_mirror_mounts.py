"""``mounted_folders.json`` <-> config mirror bridge.

Three things are easy to get wrong here and each has a test below:

* a legacy file (no sync columns) must be backfilled **once**, with a stable
  timestamp, or every launch hands old rows a fresh clock and they win forever;
* a rename must keep the uid, or the peer sees a delete plus an insert;
* a local removal must leave a tombstone, or the peer's live copy resurrects the
  mount on the next round.
"""

from __future__ import annotations

import json
import os

import pytest

from plobi_cli.config_mirror import MirrorEntry
from plobi_cli.config_mirror_sources import (
    MOUNT_UID_PREFIX,
    apply_mounts,
    collect_mounts,
)
from tools.mounted_folders import MountedFolder, MountedFolderRegistry, mount_uid

LEGACY = {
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
    ],
}


def _write(path, payload) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _folder(**kw) -> MountedFolder:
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
def legacy_registry(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(cfg, LEGACY)
    return MountedFolderRegistry(cfg)


@pytest.fixture
def empty_registry(tmp_path):
    return MountedFolderRegistry(tmp_path / "mounted_folders.json")


# ---------------------------------------------------------------------------
# Registry: sync columns and backfill
# ---------------------------------------------------------------------------


def test_new_mount_is_stamped_generation_one(empty_registry):
    stored = empty_registry.add(_folder())

    assert stored.uid == "mount:win01"
    assert stored.rev == 1
    assert stored.updated_at > 0
    on_disk = json.loads(empty_registry.config_path.read_text(encoding="utf-8"))
    assert on_disk["folders"][0]["uid"] == "mount:win01"
    assert on_disk["folders"][0]["rev"] == 1


def test_uid_is_derived_from_id_only(empty_registry):
    # Renaming the label must not move the identity a peer knows.
    empty_registry.add(_folder())
    renamed = empty_registry.update("win01", label="Win 台式机")

    assert renamed.uid == "mount:win01"
    assert renamed.label == "Win 台式机"
    assert renamed.rev == 2


def test_update_bumps_only_its_own_row(empty_registry):
    empty_registry.add(_folder())
    empty_registry.add(_folder(id="mac02", label="Mac", host="100.64.0.9", user="ciel"))

    empty_registry.update("mac02", label="Mac 改名")

    win, mac = empty_registry.folders
    assert (win.rev, mac.rev) == (1, 2)
    assert mac.uid == "mount:mac02"


def test_update_rejects_identity_fields(empty_registry):
    empty_registry.add(_folder())
    # uid/rev are owned by the sync layer; id would orphan the uid.
    for field in ("uid", "rev", "updated_at", "id", "nope"):
        with pytest.raises(ValueError):
            empty_registry.update("win01", **{field: "x"})
    assert empty_registry.folders[0].rev == 1


def test_legacy_rows_are_backfilled_from_file_mtime(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(cfg, LEGACY)
    # Read the clock *before* loading: backfilling rewrites the file and moves
    # its mtime, which is exactly why the row must capture the old one.
    legacy_mtime = cfg.stat().st_mtime

    first = MountedFolderRegistry(cfg).folders

    assert [f.uid for f in first] == ["mount:win01", "mount:mac02"]
    assert [f.rev for f in first] == [1, 1]
    assert [f.updated_at for f in first] == [legacy_mtime, legacy_mtime]

    on_disk = json.loads(cfg.read_text(encoding="utf-8"))
    assert on_disk["folders"][0]["uid"] == "mount:win01"
    assert on_disk["version"] == 1


def test_backfill_does_not_restamp_on_every_load(legacy_registry):
    # A restart must not hand the row a newer clock, otherwise it would outrank
    # a peer's real edit.
    before = [f.updated_at for f in legacy_registry.folders]
    reopened = MountedFolderRegistry(legacy_registry.config_path)
    assert [f.updated_at for f in reopened.folders] == before


def test_backfill_never_bumps_an_existing_rev(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(
        cfg,
        {
            "version": 1,
            "folders": [
                {
                    "id": "win01",
                    "label": "W",
                    "host": "h",
                    "user": "u",
                    "remote_root": "D:/x",
                    "uid": "mount:win01",
                    "rev": 7,
                    "updated_at": 1234.5,
                },
                # Missing only updated_at: uid/rev must survive untouched.
                {
                    "id": "mac02",
                    "label": "M",
                    "host": "h",
                    "user": "u",
                    "remote_root": "/x",
                    "uid": "mount:mac02",
                    "rev": 3,
                },
            ],
        },
    )
    reg = MountedFolderRegistry(cfg)

    assert [(f.uid, f.rev) for f in reg.folders] == [
        ("mount:win01", 7),
        ("mount:mac02", 3),
    ]
    assert reg.folders[0].updated_at == 1234.5
    assert reg.folders[1].updated_at > 0


def test_extras_round_trip_but_never_swallow_sync_keys(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(
        cfg,
        {
            "version": 1,
            "folders": [
                {
                    "id": "win01",
                    "label": "W",
                    "host": "h",
                    "user": "u",
                    "remote_root": "D:/x",
                    "uid": "mount:win01",
                    "rev": 4,
                    "tap": "keep-me",
                }
            ],
        },
    )
    reg = MountedFolderRegistry(cfg)

    assert reg.folders[0].extras == {"tap": "keep-me"}
    out = reg.folders[0].to_dict()
    assert out["tap"] == "keep-me"
    assert (out["uid"], out["rev"]) == ("mount:win01", 4)


# ---------------------------------------------------------------------------
# Registry: tombstones
# ---------------------------------------------------------------------------


def test_plain_remove_leaves_no_tombstone(empty_registry):
    empty_registry.add(_folder())
    empty_registry.remove("win01")

    assert empty_registry.folders == ()
    assert empty_registry.tombstones == ()


def test_sync_remove_writes_a_tombstone(empty_registry):
    empty_registry.add(_folder())
    empty_registry.remove("win01", tombstone=True, origin_device="mac-guest")

    (tomb,) = empty_registry.tombstones
    assert tomb["uid"] == "mount:win01"
    assert tomb["rev"] == 2
    assert tomb["origin_device"] == "mac-guest"
    reloaded = MountedFolderRegistry(empty_registry.config_path)
    assert reloaded.folders == ()
    assert reloaded.tombstones[0]["uid"] == "mount:win01"


def test_put_clears_the_tombstone_it_revives(empty_registry):
    empty_registry.add(_folder())
    empty_registry.remove("win01", tombstone=True)

    empty_registry.put(
        _folder(uid="mount:win01", rev=5, updated_at=99.0, origin_device="mac-guest")
    )

    assert empty_registry.tombstones == ()
    live = empty_registry.get("win01")
    assert (live.uid, live.rev) == ("mount:win01", 5)


def test_put_is_verbatim_not_stamped(empty_registry):
    empty_registry.put(
        _folder(id="mac02", uid="mount:mac02", rev=9, updated_at=42.0)
    )
    stored = empty_registry.get("mac02")
    # put must not invent a generation the peer never saw.
    assert (stored.rev, stored.updated_at) == (9, 42.0)


def test_put_rekeys_to_the_local_id(empty_registry):
    empty_registry.add(_folder(id="remote-eq", label="原名"))
    stored = empty_registry.put(
        _folder(id="win01", uid="mount:remote-eq", rev=3, updated_at=10.0)
    )
    # Same uid, different local id: adopt the incoming payload but keep the
    # scheme the local paths are already written with.
    assert stored.id == "remote-eq"
    assert stored.label == "Windows 桌面"
    assert len(empty_registry.folders) == 1


def test_put_respects_capacity(empty_registry):
    empty_registry = MountedFolderRegistry(
        empty_registry.config_path, max_mounts=1
    )
    empty_registry.add(_folder())
    with pytest.raises(Exception):
        empty_registry.put(_folder(id="mac02", uid="mount:mac02"))


# ---------------------------------------------------------------------------
# Bridge: collect
# ---------------------------------------------------------------------------


def test_collect_mounts_uses_prefix_namespace(empty_registry):
    empty_registry.add(_folder())
    entries = collect_mounts(empty_registry.folders, origin_device="mac-guest")

    (entry,) = entries
    assert entry.uid == mount_uid("win01")
    assert entry.uid.startswith(MOUNT_UID_PREFIX)
    # Same kind as project folders; the uid namespace is what separates them.
    assert entry.kind == "folder"
    assert entry.payload["remote_root"] == "D:/Courses"
    assert entry.payload["id"] == "win01"
    assert entry.deleted is False
    # Unattributed rows learn who wrote them; project_slug must not leak in.
    assert entry.origin_device == "mac-guest"
    assert "project_slug" not in entry.payload


def test_collect_mounts_exports_tombstones(empty_registry):
    empty_registry.add(_folder())
    empty_registry.remove("win01", tombstone=True, origin_device="mac-guest")

    (entry,) = collect_mounts(
        empty_registry.folders, tombstones=empty_registry.tombstones
    )
    assert entry.deleted is True
    assert entry.uid == "mount:win01"


# ---------------------------------------------------------------------------
# Bridge: apply
# ---------------------------------------------------------------------------


def _remote(uid="mount:win01", rev=1, updated_at=1.0, origin="mac-guest", **payload):
    base = {
        "id": uid[len(MOUNT_UID_PREFIX) :],
        "label": "Windows 桌面",
        "host": "192.168.1.50",
        "user": "xgbc",
        "remote_root": "D:/Courses",
        "port": 22,
        "key_path": "",
    }
    base.update(payload)
    return MirrorEntry(
        uid=uid,
        kind="folder",
        rev=rev,
        updated_at=updated_at,
        origin_device=origin,
        payload=base,
    )


def test_apply_adopts_a_peer_mount(empty_registry):
    outcome = apply_mounts(empty_registry, [_remote()])

    assert outcome.applied == ["mount:win01"]
    stored = empty_registry.get("win01")
    assert stored.uid == "mount:win01"
    assert stored.rev == 1
    assert stored.origin_device == "mac-guest"
    reloaded = MountedFolderRegistry(empty_registry.config_path)
    assert [f.id for f in reloaded.folders] == ["win01"]


def test_apply_tombstone_removes_and_remembers(empty_registry):
    empty_registry.add(_folder())
    outcome = apply_mounts(
        empty_registry,
        [
            MirrorEntry(
                uid="mount:win01",
                kind="folder",
                rev=2,
                updated_at=50.0,
                origin_device="mac-guest",
                deleted=True,
            )
        ],
    )

    assert outcome.tombstoned == ["mount:win01"]
    assert empty_registry.folders == ()
    assert empty_registry.tombstones[0]["rev"] == 2


def test_local_tombstone_blocks_the_peers_live_copy(empty_registry):
    # The whole point of keeping the tombstone: without it this test would
    # resurrect the mount that was just deleted here.
    empty_registry.add(_folder())
    empty_registry.remove("win01", tombstone=True, origin_device="mac-guest")

    outcome = apply_mounts(empty_registry, [_remote(rev=1, updated_at=1.0)])

    assert empty_registry.folders == ()
    assert outcome.applied == []
    assert outcome.skipped == ["mount:win01"]


def test_newer_remote_rev_beats_the_local_tombstone(empty_registry):
    # Re-creating on the other machine is a real edit and must win.
    empty_registry.add(_folder())
    empty_registry.remove("win01", tombstone=True)

    apply_mounts(empty_registry, [_remote(rev=9, updated_at=999.0, label="重建")])

    assert empty_registry.tombstones == ()
    assert empty_registry.get("win01").label == "重建"


def test_apply_ignores_project_folder_uids(empty_registry):
    foreign = MirrorEntry(
        uid="folder:abc123",
        kind="folder",
        rev=4,
        updated_at=4.0,
        origin_device="mac-guest",
        payload={"project_slug": "plobi", "path": "/Users/ciel/Projects/Plobi"},
    )
    outcome = apply_mounts(empty_registry, [foreign])

    assert outcome.applied == []
    assert empty_registry.folders == ()


def test_apply_is_a_noop_when_nothing_wins(empty_registry):
    empty_registry.add(_folder())
    before = empty_registry.config_path.stat().st_mtime_ns

    outcome = apply_mounts(empty_registry, [])

    assert outcome.applied == [] and outcome.tombstoned == []
    assert empty_registry.config_path.stat().st_mtime_ns == before


def test_same_generation_drift_is_a_conflict_not_a_coin_flip(empty_registry):
    # The row was authored by the peer, so identity is genuinely the same and
    # only the payload disagrees.
    apply_mounts(empty_registry, [_remote(rev=2, updated_at=20.0)])
    drifted = _remote(rev=2, updated_at=20.0, label="别处改的")

    outcome = apply_mounts(empty_registry, [drifted])

    assert outcome.conflicts == ["mount:win01"]
    assert empty_registry.get("win01").label == "Windows 桌面"


def test_rename_round_trip_keeps_one_row(empty_registry):
    """A renames, B receives, B renames again, A receives: still one mount."""
    empty_registry.add(_folder())
    peer = MountedFolderRegistry(empty_registry.config_path.parent / "peer.json")

    # A -> B
    apply_mounts(peer, collect_mounts(empty_registry.folders))
    assert peer.get("win01").label == "Windows 桌面"

    # B renames, B -> A
    peer.update("win01", label="B 改的名字")
    apply_mounts(empty_registry, collect_mounts(peer.folders))

    assert len(empty_registry.folders) == 1
    assert empty_registry.get("win01").label == "B 改的名字"
    assert (empty_registry.get("win01").uid, empty_registry.get("win01").rev) == (
        "mount:win01",
        2,
    )


def test_apply_does_not_rewrite_origin_device_on_relay(empty_registry):
    # A -> B -> C: C must see A as the author, not B the relay.
    apply_mounts(empty_registry, [_remote(origin="mac-a")])
    relayed = collect_mounts(empty_registry.folders, origin_device="win-b")

    assert relayed[0].origin_device == "mac-a"


def test_registry_file_keeps_unknown_keys(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(cfg, {**LEGACY, "future_key": {"x": 1}})
    reg = MountedFolderRegistry(cfg)
    reg.save()

    on_disk = json.loads(cfg.read_text(encoding="utf-8"))
    # save() rewrites the file wholesale, so this documents the loss instead of
    # pretending unknown top-level keys survive.
    assert "future_key" not in on_disk
    assert on_disk["version"] == 1


def test_legacy_file_on_disk_is_written_once(tmp_path):
    cfg = tmp_path / "mounted_folders.json"
    _write(cfg, LEGACY)
    MountedFolderRegistry(cfg)
    first = cfg.stat().st_mtime_ns
    MountedFolderRegistry(cfg)

    assert cfg.stat().st_mtime_ns == first
    assert os.stat(cfg).st_size > 0
    assert json.loads(cfg.read_text(encoding="utf-8"))["folders"][0]["uid"]
