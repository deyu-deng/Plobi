pub mod analytics;
pub mod encoding;
pub mod lease;
pub(crate) mod mappers;
mod messages;
pub mod models;
mod ops;
mod routing;
mod sessions;
pub mod schema;
pub mod search;

use encoding::now_unix_secs;
use mappers::{backoff_sleep, delete_session_rows, has_table, is_retryable_sqlite_error};
use search::search_messages_in_conn;
use lease::check_lease_fence;
pub use models::*;
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use schema::{apply_wal_with_fallback, init_schema, SCHEMA_VERSION};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const WRITE_RETRY_ATTEMPTS: usize = 6;
const CHECKPOINT_EVERY_WRITES: u64 = 100;

/// Thread-safe SQLite session & message store compatible with Plobi `state.db` (schema v21).
pub struct SessionDb {
    db_path: Option<PathBuf>,
    conn: Mutex<Connection>,
    fts_enabled: bool,
    trigram_enabled: bool,
    write_counter: AtomicU64,
    local_device_id: Option<String>,
}

impl SessionDb {
    /// Opens (or creates) a SQLite state database at `path` (or the default Plobi state path).
    pub fn open(path: Option<&Path>) -> StateResult<Self> {
        let resolved = match path {
            Some(p) => p.to_path_buf(),
            None => plobi_core::get_default_state_db_path(),
        };
        if let Some(parent) = resolved.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let conn = Connection::open(&resolved)?;
        conn.busy_timeout(Duration::from_secs(15))?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        let _ = apply_wal_with_fallback(&conn)?;
        let (fts_enabled, trigram_enabled) = init_schema(&conn)?;

        Ok(Self {
            db_path: Some(resolved),
            conn: Mutex::new(conn),
            fts_enabled,
            trigram_enabled,
            write_counter: AtomicU64::new(0),
            local_device_id: None,
        })
    }

    /// Opens an in-memory SQLite state database (ideal for tests and ephemeral runs).
    pub fn open_in_memory() -> StateResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        let (fts_enabled, trigram_enabled) = init_schema(&conn)?;
        Ok(Self {
            db_path: None,
            conn: Mutex::new(conn),
            fts_enabled,
            trigram_enabled,
            write_counter: AtomicU64::new(0),
            local_device_id: None,
        })
    }

    /// Opens an existing SQLite state database in read-only mode (no schema writes).
    pub fn open_read_only(path: &Path) -> StateResult<Self> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(path, flags)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let fts_enabled = has_table(&conn, "messages_fts");
        let trigram_enabled = has_table(&conn, "messages_fts_trigram");
        Ok(Self {
            db_path: Some(path.to_path_buf()),
            conn: Mutex::new(conn),
            fts_enabled,
            trigram_enabled,
            write_counter: AtomicU64::new(0),
            local_device_id: None,
        })
    }

    pub fn with_local_device_id(mut self, device_id: impl Into<String>) -> Self {
        let trimmed = device_id.into().trim().to_string();
        self.local_device_id = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
        self
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    pub fn schema_version(&self) -> i64 {
        SCHEMA_VERSION
    }

    pub fn fts_enabled(&self) -> bool {
        self.fts_enabled
    }

    pub fn trigram_enabled(&self) -> bool {
        self.trigram_enabled
    }

    fn lock_conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Runs a write closure inside a `BEGIN IMMEDIATE` transaction with busy/locked retry
    /// and periodic WAL truncation checkpointing.
    fn with_write_tx<T, F>(&self, mut op: F) -> StateResult<T>
    where
        F: FnMut(&Connection) -> StateResult<T>,
    {
        let mut last_err: Option<StateError> = None;
        for attempt in 0..WRITE_RETRY_ATTEMPTS {
            let outcome = {
                let mut conn = self.lock_conn();
                let res = match conn.transaction_with_behavior(TransactionBehavior::Immediate) {
                    Ok(tx) => match op(&tx) {
                        Ok(value) => match tx.commit() {
                            Ok(()) => Ok(value),
                            Err(e) => Err(StateError::Sqlite(e)),
                        },
                        Err(err) => {
                            let _ = tx.rollback();
                            Err(err)
                        }
                    },
                    Err(e) => Err(StateError::Sqlite(e)),
                };
                res
            };

            match outcome {
                Ok(value) => {
                    self.maybe_checkpoint();
                    return Ok(value);
                }
                Err(StateError::Sqlite(ref e)) if is_retryable_sqlite_error(e) => {
                    let detail = e.to_string();
                    last_err = Some(StateError::Sqlite(rusqlite::Error::SqliteFailure(
                        e.sqlite_error().copied().unwrap_or(rusqlite::ffi::Error {
                            code: rusqlite::ErrorCode::DatabaseBusy,
                            extended_code: 5,
                        }),
                        Some(detail),
                    )));
                    backoff_sleep(attempt);
                }
                Err(err) => return Err(err),
            }
        }
        Err(last_err.unwrap_or_else(|| {
            StateError::InvalidArgument("write transaction retries exhausted".to_string())
        }))
    }

    fn maybe_checkpoint(&self) {
        if self.db_path.is_none() {
            return;
        }
        let n = self.write_counter.fetch_add(1, Ordering::Relaxed) + 1;
        if n.is_multiple_of(CHECKPOINT_EVERY_WRITES) {
            let conn = self.lock_conn();
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    // -------------------------------------------------------------------------
    // Sessions
    // -------------------------------------------------------------------------

    pub fn create_session(&self, params: &CreateSessionParams) -> StateResult<String> {
        self.with_write_tx(|conn| sessions::create_session_tx(conn, params))
    }

    /// Returns the canonical ledger ID for an Agent's single continuous conversation.
    pub fn canonical_agent_thread_id(agent_id: &str) -> String {
        let trimmed = agent_id.trim();
        let effective = if trimmed.is_empty() { "default" } else { trimmed };
        format!("agent:{effective}")
    }

    /// Resolves (or idempotently creates) the single continuous conversation for `agent_id`.
    /// Plobi Desktop follows a one-Agent-one-continuous-conversation model (no "new session").
    pub fn ensure_agent_thread(
        &self,
        agent_id: &str,
        source: &str,
        model: Option<&str>,
        cwd: Option<&str>,
    ) -> StateResult<SessionRecord> {
        let effective_agent = {
            let t = agent_id.trim();
            if t.is_empty() { "default" } else { t }
        };
        let existing = self.list_sessions(&ListSessionsQuery {
            agent_id: Some(effective_agent.to_string()),
            include_archived: false,
            limit: 1,
            ..Default::default()
        })?;
        if let Some(record) = existing.into_iter().next() {
            return Ok(record);
        }
        let id = Self::canonical_agent_thread_id(effective_agent);
        self.create_session(&CreateSessionParams {
            id: id.clone(),
            source: source.to_string(),
            agent_id: effective_agent.to_string(),
            model: model.map(ToString::to_string),
            cwd: cwd.map(ToString::to_string),
            ..Default::default()
        })?;
        self.get_session(&id)?
            .ok_or_else(|| StateError::NotFound(format!("agent thread {id}")))
    }

    pub fn get_session(&self, session_id: &str) -> StateResult<Option<SessionRecord>> {
        let conn = self.lock_conn();
        sessions::get_session_in_conn(&conn, session_id)
    }

    pub fn resolve_session_id(&self, query: &str) -> StateResult<Option<String>> {
        let conn = self.lock_conn();
        sessions::resolve_session_id_in_conn(&conn, query)
    }

    pub fn end_session(&self, session_id: &str, reason: &str) -> StateResult<()> {
        let ended_at = now_unix_secs();
        self.with_write_tx(|conn| {
            conn.execute(
                "UPDATE sessions SET ended_at = ?1, end_reason = ?2 WHERE id = ?3",
                params![ended_at, reason, session_id],
            )?;
            Ok(())
        })
    }

    pub fn reopen_session(&self, session_id: &str) -> StateResult<()> {
        self.with_write_tx(|conn| {
            conn.execute(
                "UPDATE sessions SET ended_at = NULL, end_reason = NULL WHERE id = ?1",
                [session_id],
            )?;
            Ok(())
        })
    }

    pub fn update_session_cwd(&self, session_id: &str, cwd: &str) -> StateResult<()> {
        self.with_write_tx(|conn| {
            conn.execute(
                "UPDATE sessions SET cwd = ?1 WHERE id = ?2",
                params![cwd, session_id],
            )?;
            Ok(())
        })
    }

    pub fn set_session_title(
        &self,
        session_id: &str,
        title: Option<&str>,
    ) -> StateResult<Option<String>> {
        self.with_write_tx(|conn| sessions::set_session_title_tx(conn, session_id, title))
    }

    pub fn set_session_archived(&self, session_id: &str, archived: bool) -> StateResult<usize> {
        self.with_write_tx(|conn| sessions::set_session_archived_tx(conn, session_id, archived))
    }

    pub fn get_compression_tip(&self, session_id: &str) -> StateResult<String> {
        let conn = self.lock_conn();
        sessions::get_compression_tip_in_conn(&conn, session_id)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_token_counts(
        &self,
        session_id: &str,
        input_tokens: i64,
        output_tokens: i64,
        cache_read_tokens: i64,
        cache_write_tokens: i64,
        reasoning_tokens: i64,
        model: Option<&str>,
        billing_provider: Option<&str>,
    ) -> StateResult<()> {
        self.with_write_tx(|conn| {
            sessions::update_token_counts_tx(
                conn,
                session_id,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_write_tokens,
                reasoning_tokens,
                model,
                billing_provider,
            )
        })
    }

    pub fn list_sessions(&self, query: &ListSessionsQuery) -> StateResult<Vec<SessionRecord>> {
        let conn = self.lock_conn();
        sessions::list_sessions_in_conn(&conn, query)
    }

    /// Aggregates lifetime session, message, token, and per-model usage totals from SQLite.
    pub fn usage_summary(&self) -> StateResult<UsageSummary> {
        let conn = self.lock_conn();
        analytics::compute_usage_summary(&conn)
    }

    /// Permanently deletes a single session and its messages, usage rows, locks, and oplog entries.
    pub fn delete_session(&self, session_id: &str) -> StateResult<bool> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| {
            check_lease_fence(conn, trimmed, local_dev.as_deref())?;
            delete_session_rows(conn, trimmed)
        })
    }

    /// Permanently deletes up to 500 unique sessions in a single transaction.
    pub fn bulk_delete_sessions(&self, ids: &[String]) -> StateResult<usize> {
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| {
            sessions::bulk_delete_sessions_tx(conn, ids, local_dev.as_deref())
        })
    }

    // -------------------------------------------------------------------------
    // Messages, Compaction & Rewind
    // -------------------------------------------------------------------------

    pub fn append_message(&self, msg: &AppendMessageParams) -> StateResult<i64> {
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| messages::append_message_tx(conn, msg, local_dev.as_deref()))
    }

    pub fn get_messages(
        &self,
        session_id: &str,
        include_inactive: bool,
        limit: Option<usize>,
        from_end: bool,
    ) -> StateResult<Vec<MessageRecord>> {
        let conn = self.lock_conn();
        messages::get_messages_in_conn(&conn, session_id, include_inactive, limit, from_end)
    }

    /// Marks current active messages as compacted (`active = 0, compacted = 1`) and appends
    /// the replacement compacted message list as fresh active rows.
    pub fn archive_and_compact(
        &self,
        session_id: &str,
        new_messages: &[AppendMessageParams],
    ) -> StateResult<Vec<i64>> {
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| {
            messages::archive_and_compact_tx(conn, session_id, new_messages, local_dev.as_deref())
        })
    }

    /// Soft-rewinds all active messages with `id >= target_message_id` (`active = 0, compacted = 0`).
    pub fn rewind_to_message(
        &self,
        session_id: &str,
        target_message_id: i64,
    ) -> StateResult<RewindResult> {
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| {
            messages::rewind_to_message_tx(conn, session_id, target_message_id, local_dev.as_deref())
        })
    }

    /// Restores soft-rewound (`active = 0 AND compacted = 0`) messages from `from_message_id` onward.
    pub fn restore_rewound(&self, session_id: &str, from_message_id: i64) -> StateResult<usize> {
        let local_dev = self.local_device_id.clone();
        self.with_write_tx(|conn| {
            messages::restore_rewound_tx(conn, session_id, from_message_id, local_dev.as_deref())
        })
    }

    // -------------------------------------------------------------------------
    // Full-Text & CJK Search
    // -------------------------------------------------------------------------

    /// Searches messages across active and compacted history (`m.active = 1 OR m.compacted = 1`).
    /// Uses FTS5 `messages_fts`, `messages_fts_trigram` for 3+ char CJK, and `LIKE` for 1-2 char CJK.
    pub fn search_messages(
        &self,
        query: &str,
        agent_id: Option<&str>,
        source_filter: Option<&str>,
        limit: usize,
    ) -> StateResult<Vec<SearchHit>> {
        let conn = self.lock_conn();
        search_messages_in_conn(
            &conn,
            self.fts_enabled,
            self.trigram_enabled,
            query,
            agent_id,
            source_filter,
            limit,
        )
    }
}

#[cfg(test)]
mod tests;
