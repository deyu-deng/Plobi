"""Configuration mirror reconciliation (LWW + tombstones) for multi-device sync S0."""

from __future__ import annotations

import pytest

from plobi_cli import config_mirror as cm


def entry(uid, *, rev=0, ts=100.0, origin="mac01", deleted=False, payload=None, kind="agent"):
    return cm.MirrorEntry(
        uid=uid,
        kind=kind,
        rev=rev,
        updated_at=ts,
        origin_device=origin,
        deleted=deleted,
        payload=payload if payload is not None else {"name": uid.split(":")[-1]},
    )


# ------------------------------------------------------------------ identities
def test_uid_is_deterministic_across_devices():
    assert cm.uid_for_agent("atlas") == cm.uid_for_agent("atlas") == "agent:atlas"
    assert cm.uid_for_project("plobi") == "project:plobi"
    assert cm.uid_for_device("win01") == "device:win01"
    # A folder path is long and separator-laden → hashed, but still stable.
    a = cm.uid_for_folder("proj-1", "win01://D:/Courses")
    b = cm.uid_for_folder("proj-1", "win01://D:/Courses")
    assert a == b and a.startswith("folder:") and len(a) == len("folder:") + 16
    assert a != cm.uid_for_folder("proj-1", "win01://D:/Other")


def test_uid_rejects_unknown_kind_and_empty_key():
    with pytest.raises(ValueError):
        cm.make_uid("session", "x")
    with pytest.raises(ValueError):
        cm.make_uid("agent", "")


# ----------------------------------------------------------------------- merge
def test_unknown_uid_is_adopted():
    merged, outcome = cm.merge({}, [entry("agent:atlas")])
    assert "agent:atlas" in merged
    assert outcome.applied == ["agent:atlas"]
    assert outcome.changed is True


def test_newer_revision_wins():
    local = {"agent:atlas": entry("agent:atlas", rev=1, payload={"name": "old"})}
    remote = [entry("agent:atlas", rev=2, payload={"name": "new"}, origin="win01")]
    merged, outcome = cm.merge(local, remote)
    assert merged["agent:atlas"].payload == {"name": "new"}
    assert outcome.applied == ["agent:atlas"]


def test_stale_remote_is_skipped():
    local = {"agent:atlas": entry("agent:atlas", rev=5)}
    remote = [entry("agent:atlas", rev=2, origin="win01")]
    merged, outcome = cm.merge(local, remote)
    assert merged["agent:atlas"].rev == 5
    assert outcome.skipped == ["agent:atlas"]
    assert outcome.changed is False


def test_equal_revision_newer_timestamp_wins():
    local = {"agent:atlas": entry("agent:atlas", rev=3, ts=100.0)}
    remote = [entry("agent:atlas", rev=3, ts=200.0, origin="win01", payload={"name": "new"})]
    merged, _ = cm.merge(local, remote)
    assert merged["agent:atlas"].updated_at == 200.0


def test_same_rev_and_time_tie_breaks_on_origin_device():
    local = {"agent:atlas": entry("agent:atlas", rev=3, ts=100.0, origin="aaa")}
    remote = [entry("agent:atlas", rev=3, ts=100.0, origin="zzz", payload={"name": "z"})]
    merged, outcome = cm.merge(local, remote)
    # Deterministic (not a race): the higher device id wins on both machines.
    assert merged["agent:atlas"].origin_device == "zzz"
    assert outcome.applied == ["agent:atlas"]
    assert outcome.conflicts == []


def test_identical_generation_with_different_payload_is_a_conflict():
    local = {"agent:atlas": entry("agent:atlas", rev=3, ts=100.0, origin="mac01")}
    remote = [
        cm.MirrorEntry(
            uid="agent:atlas",
            kind="agent",
            rev=3,
            updated_at=100.0,
            origin_device="mac01",
            payload={"name": "drifted"},
        )
    ]
    merged, outcome = cm.merge(local, remote)
    assert merged["agent:atlas"].payload == {"name": "atlas"}
    assert outcome.conflicts == ["agent:atlas"]
    assert outcome.skipped == []


def test_tombstone_removes_row_and_blocks_resurrection():
    local = {"agent:atlas": entry("agent:atlas", rev=1)}
    dead = entry("agent:atlas", rev=2, deleted=True, origin="win01")
    merged, outcome = cm.merge(local, [dead])
    assert merged["agent:atlas"].deleted is True
    assert outcome.tombstoned == ["agent:atlas"]

    # A stale replica that still believes the row is alive must not revive it.
    stale_live = entry("agent:atlas", rev=1, origin="mac01")
    merged2, outcome2 = cm.merge(merged, [stale_live])
    assert merged2["agent:atlas"].deleted is True
    assert outcome2.skipped == ["agent:atlas"]

    # ...and it must not show up as a live row.
    assert cm.live_entries(merged2) == []


def test_tombstone_for_unknown_uid_is_kept():
    # Reinstalling a device must not resurrect what the peer already deleted.
    merged, outcome = cm.merge({}, [entry("agent:ghost", rev=1, deleted=True)])
    assert merged["agent:ghost"].deleted is True
    assert outcome.tombstoned == ["agent:ghost"]


def test_merge_is_idempotent():
    local = {"agent:atlas": entry("agent:atlas", rev=2)}
    remote = [entry("agent:atlas", rev=1), entry("agent:atlas2", rev=1)]
    once, _ = cm.merge(local, remote)
    twice, outcome = cm.merge(once, remote)
    assert {k: v.to_dict() for k, v in once.items()} == {k: v.to_dict() for k, v in twice.items()}
    assert outcome.changed is False


def test_bump_always_makes_a_strictly_newer_generation():
    before = entry("agent:atlas", rev=2, ts=100.0, origin="mac01")
    after = cm.bump(before, origin_device="mac01", updated_at=150.0)
    assert after.wins_over(before) is True
    assert after.payload == before.payload and after.payload is not before.payload


def test_live_entries_filters_tombstones_and_kind():
    entries = {
        "agent:a": entry("agent:a"),
        "agent:b": entry("agent:b", deleted=True),
        "project:p": entry("project:p", kind="project"),
    }
    assert {e.uid for e in cm.live_entries(entries)} == {"agent:a", "project:p"}
    assert [e.uid for e in cm.live_entries(entries, "agent")] == ["agent:a"]


# -------------------------------------------------------------------- snapshot
def test_snapshot_json_round_trip(tmp_path):
    snap = cm.MirrorSnapshot(
        device_id="mac01",
        entries=[entry("agent:atlas", rev=1), entry("agent:dead", rev=1, deleted=True)],
        generated_at=1764400000.0,
    )
    path = snap.write_to(tmp_path / "snap.json")
    back = cm.MirrorSnapshot.read_from(path)
    assert back.device_id == "mac01"
    assert {e.uid for e in back.entries} == {"agent:atlas", "agent:dead"}
    assert back.by_uid()["agent:dead"].deleted is True


def test_snapshot_can_omit_tombstones():
    snap = cm.MirrorSnapshot(
        device_id="mac01",
        entries=[entry("agent:atlas"), entry("agent:dead", deleted=True)],
    )
    data = snap.to_dict(include_tombstones=False)
    assert [r["uid"] for r in data["entries"]] == ["agent:atlas"]


def test_snapshot_rejects_newer_schema_and_bad_shape():
    with pytest.raises(ValueError):
        cm.MirrorSnapshot.from_dict({"schema": 99, "device_id": "x", "entries": []})
    with pytest.raises(ValueError):
        cm.MirrorSnapshot.from_dict(["not", "an", "object"])


def test_snapshot_skips_malformed_entries(tmp_path):
    path = tmp_path / "snap.json"
    path.write_text(
        '{"schema": 1, "device_id": "mac01", "entries": ['
        '{"uid": "agent:a", "kind": "agent", "rev": 1},'
        '{"uid": "", "kind": "agent"},'
        '{"uid": "agent:b", "kind": "wat"},'
        '"junk"]}',
        encoding="utf-8",
    )
    snap = cm.MirrorSnapshot.read_from(path)
    assert [e.uid for e in snap.entries] == ["agent:a"]
