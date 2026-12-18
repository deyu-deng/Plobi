use crate::encoding::now_unix_secs;
use crate::models::{LeaseAcquireResult, LeaseState, OplogEntry, StateError, StateResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub const LEASE_DEFAULT_TTL_S: f64 = 120.0;
pub const LEASE_DEFAULT_GRACE_S: f64 = 30.0;

pub const OPLOG_KIND_LEASE_ACQUIRE: &str = "lease.acquire";
pub const OPLOG_KIND_LEASE_RENEW: &str = "lease.renew";
pub const OPLOG_KIND_LEASE_TAKEOVER: &str = "lease.takeover";
pub const OPLOG_KIND_LEASE_RELEASE: &str = "lease.release";
pub const OPLOG_KIND_LEASE_RECLAIM: &str = "lease.reclaim";

pub fn read_lease(
    conn: &Connection,
    session_id: &str,
    grace_s: f64,
    now: Option<f64>,
) -> StateResult<Option<LeaseState>> {
    let row: Option<(Option<String>, Option<f64>, i64)> = conn
        .query_row(
            "SELECT lease_owner, lease_until, COALESCE(lease_epoch, 0) FROM sessions WHERE id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let Some((owner_opt, until_opt, epoch)) = row else {
        return Ok(None);
    };
    let owner = owner_opt.unwrap_or_default();
    let until = until_opt.unwrap_or(0.0);
    let ts = now.unwrap_or_else(now_unix_secs);
    let expired = owner.is_empty() || until <= ts;
    let takeover_allowed = owner.is_empty() || (until + grace_s) <= ts;

    Ok(Some(LeaseState {
        session_id: session_id.to_string(),
        owner,
        until,
        epoch,
        expired,
        takeover_allowed,
    }))
}

pub fn check_lease_fence(
    conn: &Connection,
    session_id: &str,
    local_device: Option<&str>,
) -> StateResult<()> {
    let Some(local) = local_device.filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let row: Option<(Option<String>, i64)> = conn
        .query_row(
            "SELECT lease_owner, COALESCE(lease_epoch, 0) FROM sessions WHERE id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    if let Some((Some(owner), epoch)) = row {
        if !owner.is_empty() && owner != local {
            return Err(StateError::LeaseLost {
                session_id: session_id.to_string(),
                holder: owner,
                local_device: local.to_string(),
                epoch,
            });
        }
    }
    Ok(())
}

pub fn try_acquire_lease(
    conn: &Connection,
    session_id: &str,
    device_id: &str,
    ttl_s: f64,
    grace_s: f64,
    force: bool,
    now: Option<f64>,
) -> StateResult<LeaseAcquireResult> {
    if device_id.trim().is_empty() {
        return Err(StateError::InvalidArgument(
            "device_id must not be empty".to_string(),
        ));
    }

    let ts = now.unwrap_or_else(now_unix_secs);
    let ttl = ttl_s.max(1.0);
    let new_until = ts + ttl;

    let row: Option<(Option<String>, Option<f64>, i64)> = conn
        .query_row(
            "SELECT lease_owner, lease_until, COALESCE(lease_epoch, 0) FROM sessions WHERE id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let Some((owner_opt, until_opt, epoch)) = row else {
        return Err(StateError::NotFound(format!("session {session_id}")));
    };

    let current_owner = owner_opt.unwrap_or_default();
    let current_until = until_opt.unwrap_or(0.0);

    if current_owner == device_id {
        conn.execute(
            "UPDATE sessions SET lease_until = ?1 WHERE id = ?2",
            params![new_until, session_id],
        )?;
        append_oplog(
            conn,
            session_id,
            OPLOG_KIND_LEASE_RENEW,
            Some(device_id),
            epoch,
            ts,
            Some(&json!({ "lease_until": new_until })),
        )?;
        return Ok(LeaseAcquireResult {
            acquired: true,
            epoch,
            lease_until: new_until,
            owner: device_id.to_string(),
            reason: "renewed".to_string(),
        });
    }

    let is_free = current_owner.is_empty();
    let takeover_allowed = is_free || (current_until + grace_s) <= ts;

    if !takeover_allowed && !force {
        return Ok(LeaseAcquireResult {
            acquired: false,
            epoch,
            lease_until: current_until,
            owner: current_owner,
            reason: "held_by_other".to_string(),
        });
    }

    let next_epoch = epoch + 1;
    let (kind, reason) = if is_free {
        (OPLOG_KIND_LEASE_ACQUIRE, "acquired")
    } else if force {
        (OPLOG_KIND_LEASE_TAKEOVER, "forced_takeover")
    } else {
        (OPLOG_KIND_LEASE_TAKEOVER, "expired_takeover")
    };

    conn.execute(
        "UPDATE sessions SET lease_owner = ?1, lease_until = ?2, lease_epoch = ?3 WHERE id = ?4",
        params![device_id, new_until, next_epoch, session_id],
    )?;
    append_oplog(
        conn,
        session_id,
        kind,
        Some(device_id),
        next_epoch,
        ts,
        Some(&json!({
            "previous_owner": current_owner,
            "lease_until": new_until,
            "forced": force,
        })),
    )?;

    Ok(LeaseAcquireResult {
        acquired: true,
        epoch: next_epoch,
        lease_until: new_until,
        owner: device_id.to_string(),
        reason: reason.to_string(),
    })
}

pub fn release_lease(
    conn: &Connection,
    session_id: &str,
    device_id: &str,
    now: Option<f64>,
) -> StateResult<bool> {
    let ts = now.unwrap_or_else(now_unix_secs);
    let row: Option<(Option<String>, i64)> = conn
        .query_row(
            "SELECT lease_owner, COALESCE(lease_epoch, 0) FROM sessions WHERE id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    let Some((Some(owner), epoch)) = row else {
        return Ok(false);
    };
    if owner != device_id {
        return Ok(false);
    }

    conn.execute(
        "UPDATE sessions SET lease_owner = NULL, lease_until = NULL WHERE id = ?1",
        [session_id],
    )?;
    append_oplog(
        conn,
        session_id,
        OPLOG_KIND_LEASE_RELEASE,
        Some(device_id),
        epoch,
        ts,
        None,
    )?;
    Ok(true)
}

pub fn reclaim_expired_leases(
    conn: &Connection,
    grace_s: f64,
    now: Option<f64>,
) -> StateResult<Vec<String>> {
    let ts = now.unwrap_or_else(now_unix_secs);
    let cutoff = ts - grace_s;

    let mut expired: Vec<(String, String, i64)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, lease_owner, COALESCE(lease_epoch, 0)
             FROM sessions
             WHERE lease_owner IS NOT NULL AND lease_owner != ''
               AND COALESCE(lease_until, 0) <= ?1",
        )?;
        let rows = stmt.query_map([cutoff], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        for r in rows {
            expired.push(r?);
        }
    }

    let mut reclaimed = Vec::with_capacity(expired.len());
    for (sid, prev_owner, epoch) in expired {
        conn.execute(
            "UPDATE sessions SET lease_owner = NULL, lease_until = NULL WHERE id = ?1",
            [&sid],
        )?;
        append_oplog(
            conn,
            &sid,
            OPLOG_KIND_LEASE_RECLAIM,
            Some(&prev_owner),
            epoch,
            ts,
            Some(&json!({ "reclaimed_owner": prev_owner })),
        )?;
        reclaimed.push(sid);
    }

    Ok(reclaimed)
}

pub fn append_oplog(
    conn: &Connection,
    session_id: &str,
    kind: &str,
    device_id: Option<&str>,
    epoch: i64,
    ts: f64,
    payload: Option<&Value>,
) -> StateResult<i64> {
    let payload_json = payload.map(serde_json::to_string).transpose()?;
    conn.execute(
        "INSERT INTO session_oplog (session_id, kind, device_id, epoch, ts, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![session_id, kind, device_id, epoch, ts, payload_json],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn pending_oplog(
    conn: &Connection,
    after_id: i64,
    limit: usize,
) -> StateResult<Vec<OplogEntry>> {
    let cap = limit.clamp(1, 1000) as i64;
    let mut stmt = conn.prepare(
        "SELECT id, session_id, kind, device_id, epoch, ts, payload_json
         FROM session_oplog
         WHERE id > ?1
         ORDER BY id ASC
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![after_id, cap], |r| {
        let payload_raw: Option<String> = r.get(6)?;
        let payload = payload_raw
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok());
        Ok(OplogEntry {
            id: r.get(0)?,
            session_id: r.get(1)?,
            kind: r.get(2)?,
            device_id: r.get(3)?,
            epoch: r.get(4)?,
            ts: r.get(5)?,
            payload,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn ack_oplog(conn: &Connection, up_to_id: i64) -> StateResult<usize> {
    let deleted = conn.execute("DELETE FROM session_oplog WHERE id <= ?1", [up_to_id])?;
    Ok(deleted)
}
