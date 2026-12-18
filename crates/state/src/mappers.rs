use crate::encoding::decode_content;
use crate::models::{MessageRecord, SessionRecord, StateResult};
use rusqlite::{Connection, OptionalExtension, Row};
use serde_json::Value;
use std::thread;
use std::time::Duration;

// -----------------------------------------------------------------------------
// Row Mappers & Helpers
// -----------------------------------------------------------------------------

pub(crate) const SESSION_SELECT_COLS: &str = "
    id, source, user_id, session_key, chat_id, chat_type, thread_id, display_name,
    model, model_config, parent_session_id, started_at, ended_at, end_reason,
    COALESCE(message_count, 0), COALESCE(tool_call_count, 0),
    COALESCE(input_tokens, 0), COALESCE(output_tokens, 0),
    COALESCE(cache_read_tokens, 0), COALESCE(cache_write_tokens, 0),
    COALESCE(reasoning_tokens, 0),
    cwd, git_branch, git_repo_root, title,
    COALESCE(api_call_count, 0), COALESCE(rewind_count, 0),
    COALESCE(archived, 0), COALESCE(agent_id, ''),
    lease_owner, lease_until, COALESCE(lease_epoch, 0)
";

pub(crate) fn map_session_row(row: &Row<'_>) -> rusqlite::Result<SessionRecord> {
    let model_cfg_raw: Option<String> = row.get(9)?;
    let model_config = model_cfg_raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    Ok(SessionRecord {
        id: row.get(0)?,
        source: row.get(1)?,
        user_id: row.get(2)?,
        session_key: row.get(3)?,
        chat_id: row.get(4)?,
        chat_type: row.get(5)?,
        thread_id: row.get(6)?,
        display_name: row.get(7)?,
        model: row.get(8)?,
        model_config,
        parent_session_id: row.get(10)?,
        started_at: row.get(11)?,
        ended_at: row.get(12)?,
        end_reason: row.get(13)?,
        message_count: row.get(14)?,
        tool_call_count: row.get(15)?,
        input_tokens: row.get(16)?,
        output_tokens: row.get(17)?,
        cache_read_tokens: row.get(18)?,
        cache_write_tokens: row.get(19)?,
        reasoning_tokens: row.get(20)?,
        cwd: row.get(21)?,
        git_branch: row.get(22)?,
        git_repo_root: row.get(23)?,
        title: row.get(24)?,
        api_call_count: row.get(25)?,
        rewind_count: row.get(26)?,
        archived: row.get::<_, i64>(27)? != 0,
        agent_id: row.get(28)?,
        lease_owner: row.get(29)?,
        lease_until: row.get(30)?,
        lease_epoch: row.get(31)?,
    })
}

pub(crate) const MESSAGE_SELECT_COLS: &str = "
    id, session_id, role, content, tool_call_id, tool_calls, tool_name,
    effect_disposition, timestamp, token_count, finish_reason,
    reasoning, reasoning_content, reasoning_details,
    platform_message_id, asked_by, kind, reply_to, rich_body,
    COALESCE(observed, 0), COALESCE(active, 1), COALESCE(compacted, 0)
";

pub(crate) fn map_message_row(row: &Row<'_>) -> rusqlite::Result<MessageRecord> {
    let raw_content: Option<String> = row.get(3)?;
    let tool_calls_raw: Option<String> = row.get(5)?;
    let reasoning_details_raw: Option<String> = row.get(13)?;

    Ok(MessageRecord {
        id: row.get(0)?,
        session_id: row.get(1)?,
        role: row.get(2)?,
        content: decode_content(raw_content),
        tool_call_id: row.get(4)?,
        tool_calls: tool_calls_raw
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok()),
        tool_name: row.get(6)?,
        effect_disposition: row.get(7)?,
        timestamp: row.get(8)?,
        token_count: row.get(9)?,
        finish_reason: row.get(10)?,
        reasoning: row.get(11)?,
        reasoning_content: row.get(12)?,
        reasoning_details: reasoning_details_raw
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok()),
        platform_message_id: row.get(14)?,
        asked_by: row.get(15)?,
        kind: row.get(16)?,
        reply_to: row.get(17)?,
        rich_body: row.get(18)?,
        observed: row.get::<_, i64>(19)? != 0,
        active: row.get::<_, i64>(20)? != 0,
        compacted: row.get::<_, i64>(21)? != 0,
    })
}

pub(crate) fn is_compression_ancestor(
    conn: &Connection,
    session_id: &str,
    candidate_ancestor: &str,
) -> StateResult<bool> {
    let mut cur = session_id.to_string();
    for _ in 0..64 {
        let parent: Option<String> = conn
            .query_row(
                "SELECT parent_session_id FROM sessions WHERE id = ?1",
                [&cur],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        match parent {
            Some(p) if p == candidate_ancestor => return Ok(true),
            Some(p) => cur = p,
            None => return Ok(false),
        }
    }
    Ok(false)
}

pub(crate) fn delete_session_rows(conn: &Connection, session_id: &str) -> StateResult<bool> {
    conn.execute(
        "UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id = ?1",
        [session_id],
    )?;
    conn.execute("DELETE FROM messages WHERE session_id = ?1", [session_id])?;
    conn.execute(
        "DELETE FROM session_model_usage WHERE session_id = ?1",
        [session_id],
    )?;
    conn.execute(
        "DELETE FROM compression_locks WHERE session_id = ?1",
        [session_id],
    )?;
    conn.execute(
        "DELETE FROM session_oplog WHERE session_id = ?1",
        [session_id],
    )?;
    let removed = conn.execute("DELETE FROM sessions WHERE id = ?1", [session_id])?;
    Ok(removed > 0)
}

pub(crate) fn has_table(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE name = ?1 LIMIT 1",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

pub(crate) fn is_retryable_sqlite_error(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

pub(crate) fn backoff_sleep(attempt: usize) {
    let base_ms = 20u64.saturating_mul(1u64 << attempt.min(5));
    thread::sleep(Duration::from_millis(base_ms));
}
