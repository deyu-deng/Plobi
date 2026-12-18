use crate::lease::{
    ack_oplog, pending_oplog, read_lease, reclaim_expired_leases, release_lease, try_acquire_lease,
    LEASE_DEFAULT_GRACE_S, LEASE_DEFAULT_TTL_S,
};
use crate::models::{LeaseAcquireResult, LeaseState, OplogEntry, StateError, StateResult};
use crate::routing;
use crate::SessionDb;
use rusqlite::params;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

impl SessionDb {
    /// Creates a consistent, WAL-safe snapshot of the database at `dest` using `VACUUM INTO`
    /// a temporary sibling file followed by an atomic rename so existing backups are never lost
    /// if the snapshot fails mid-way. Returns the written snapshot size in bytes.
    pub fn backup_to(&self, dest: &Path) -> StateResult<u64> {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file_name = dest
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("state.db");
        let tmp_dest = dest.with_file_name(format!("{file_name}.tmp.{}", std::process::id()));
        if tmp_dest.exists() {
            let _ = std::fs::remove_file(&tmp_dest);
        }
        let tmp_str = tmp_dest.to_string_lossy().into_owned();
        let vacuum_res = {
            let conn = self.lock_conn();
            conn.execute("VACUUM INTO ?1", params![tmp_str])
        };
        if let Err(err) = vacuum_res {
            let _ = std::fs::remove_file(&tmp_dest);
            return Err(StateError::Sqlite(err));
        }
        if let Err(err) = std::fs::rename(&tmp_dest, dest) {
            let _ = std::fs::remove_file(&tmp_dest);
            return Err(StateError::Io(err));
        }
        let bytes = std::fs::metadata(dest)?.len();
        Ok(bytes)
    }

    // -------------------------------------------------------------------------
    // Gateway Routing Table
    // -------------------------------------------------------------------------

    pub fn save_gateway_routing_entry(
        &self,
        scope: &str,
        session_key: &str,
        entry: &Value,
    ) -> StateResult<()> {
        self.with_write_tx(|conn| {
            routing::save_gateway_routing_entry_tx(conn, scope, session_key, entry)
        })
    }

    pub fn load_gateway_routing_entries(&self, scope: &str) -> StateResult<BTreeMap<String, Value>> {
        let conn = self.lock_conn();
        routing::load_gateway_routing_entries_in_conn(&conn, scope)
    }

    pub fn delete_gateway_routing_entries(
        &self,
        scope: &str,
        session_keys: &[&str],
    ) -> StateResult<usize> {
        if session_keys.is_empty() {
            return Ok(0);
        }
        self.with_write_tx(|conn| {
            routing::delete_gateway_routing_entries_tx(conn, scope, session_keys)
        })
    }

    // -------------------------------------------------------------------------
    // Multi-Device Leases & Oplog
    // -------------------------------------------------------------------------

    pub fn read_session_lease(
        &self,
        session_id: &str,
        grace_s: Option<f64>,
        now: Option<f64>,
    ) -> StateResult<Option<LeaseState>> {
        let conn = self.lock_conn();
        read_lease(
            &conn,
            session_id,
            grace_s.unwrap_or(LEASE_DEFAULT_GRACE_S),
            now,
        )
    }

    pub fn try_acquire_session_lease(
        &self,
        session_id: &str,
        device_id: &str,
        ttl_s: Option<f64>,
        grace_s: Option<f64>,
        force: bool,
        now: Option<f64>,
    ) -> StateResult<LeaseAcquireResult> {
        self.with_write_tx(|conn| {
            try_acquire_lease(
                conn,
                session_id,
                device_id,
                ttl_s.unwrap_or(LEASE_DEFAULT_TTL_S),
                grace_s.unwrap_or(LEASE_DEFAULT_GRACE_S),
                force,
                now,
            )
        })
    }

    pub fn release_session_lease(
        &self,
        session_id: &str,
        device_id: &str,
        now: Option<f64>,
    ) -> StateResult<bool> {
        self.with_write_tx(|conn| release_lease(conn, session_id, device_id, now))
    }

    pub fn reclaim_expired_session_leases(
        &self,
        grace_s: Option<f64>,
        now: Option<f64>,
    ) -> StateResult<Vec<String>> {
        self.with_write_tx(|conn| {
            reclaim_expired_leases(conn, grace_s.unwrap_or(LEASE_DEFAULT_GRACE_S), now)
        })
    }

    pub fn pending_session_oplog(
        &self,
        after_id: i64,
        limit: usize,
    ) -> StateResult<Vec<OplogEntry>> {
        let conn = self.lock_conn();
        pending_oplog(&conn, after_id, limit)
    }

    pub fn ack_session_oplog(&self, up_to_id: i64) -> StateResult<usize> {
        self.with_write_tx(|conn| ack_oplog(conn, up_to_id))
    }
}
