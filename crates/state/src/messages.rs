use crate::encoding::{encode_content, now_unix_secs};
use crate::lease::check_lease_fence;
use crate::mappers::{map_message_row, MESSAGE_SELECT_COLS};
use crate::models::{AppendMessageParams, MessageRecord, RewindResult, StateResult};
use rusqlite::{params, Connection, OptionalExtension};

pub(crate) fn append_message_tx(
    conn: &Connection,
    msg: &AppendMessageParams,
    local_device_id: Option<&str>,
) -> StateResult<i64> {
    let encoded_content = encode_content(msg.content.as_ref());
    let tool_calls_json = msg
        .tool_calls
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let reasoning_details_json = msg
        .reasoning_details
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let ts = msg.timestamp.unwrap_or_else(now_unix_secs);
    let observed_int: i64 = if msg.observed { 1 } else { 0 };
    let is_tool_call_msg = msg
        .tool_calls
        .as_ref()
        .and_then(|v| v.as_array())
        .map(|a| a.len() as i64)
        .unwrap_or(0);

    check_lease_fence(conn, &msg.session_id, local_device_id)?;

    conn.execute(
        "INSERT INTO messages (
            session_id, role, content, tool_call_id, tool_calls, tool_name,
            effect_disposition, timestamp, token_count, finish_reason,
            reasoning, reasoning_content, reasoning_details,
            platform_message_id, asked_by, kind, reply_to, rich_body,
            observed, active, compacted
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6,
            ?7, ?8, ?9, ?10,
            ?11, ?12, ?13,
            ?14, ?15, ?16, ?17, ?18,
            ?19, 1, 0
         )",
        params![
            msg.session_id,
            msg.role,
            encoded_content,
            msg.tool_call_id,
            tool_calls_json,
            msg.tool_name,
            msg.effect_disposition,
            ts,
            msg.token_count,
            msg.finish_reason,
            msg.reasoning,
            msg.reasoning_content,
            reasoning_details_json,
            msg.platform_message_id,
            msg.asked_by,
            msg.kind,
            msg.reply_to,
            msg.rich_body,
            observed_int,
        ],
    )?;
    let row_id = conn.last_insert_rowid();

    conn.execute(
        "UPDATE sessions SET
            message_count = COALESCE(message_count, 0) + 1,
            tool_call_count = COALESCE(tool_call_count, 0) + ?1
         WHERE id = ?2",
        params![is_tool_call_msg, msg.session_id],
    )?;
    Ok(row_id)
}

pub(crate) fn get_messages_in_conn(
    conn: &Connection,
    session_id: &str,
    include_inactive: bool,
    limit: Option<usize>,
    from_end: bool,
) -> StateResult<Vec<MessageRecord>> {
    let active_filter = if include_inactive {
        ""
    } else {
        "AND active = 1"
    };

    let mut records = Vec::new();
    match limit {
        Some(lim) if from_end => {
            let sql = format!(
                "SELECT {MESSAGE_SELECT_COLS} FROM messages
                 WHERE session_id = ?1 {active_filter}
                 ORDER BY id DESC LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params![session_id, lim as i64], map_message_row)?;
            for r in rows {
                records.push(r?);
            }
            records.reverse();
        }
        Some(lim) => {
            let sql = format!(
                "SELECT {MESSAGE_SELECT_COLS} FROM messages
                 WHERE session_id = ?1 {active_filter}
                 ORDER BY id ASC LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params![session_id, lim as i64], map_message_row)?;
            for r in rows {
                records.push(r?);
            }
        }
        None => {
            let sql = format!(
                "SELECT {MESSAGE_SELECT_COLS} FROM messages
                 WHERE session_id = ?1 {active_filter}
                 ORDER BY id ASC"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([session_id], map_message_row)?;
            for r in rows {
                records.push(r?);
            }
        }
    }
    Ok(records)
}

pub(crate) fn archive_and_compact_tx(
    conn: &Connection,
    session_id: &str,
    new_messages: &[AppendMessageParams],
    local_device_id: Option<&str>,
) -> StateResult<Vec<i64>> {
    check_lease_fence(conn, session_id, local_device_id)?;
    conn.execute(
        "UPDATE messages SET active = 0, compacted = 1
         WHERE session_id = ?1 AND active = 1",
        [session_id],
    )?;

    let mut inserted = Vec::with_capacity(new_messages.len());
    for msg in new_messages {
        let encoded = encode_content(msg.content.as_ref());
        let tc_json = msg
            .tool_calls
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let rd_json = msg
            .reasoning_details
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let ts = msg.timestamp.unwrap_or_else(now_unix_secs);
        conn.execute(
            "INSERT INTO messages (
                session_id, role, content, tool_call_id, tool_calls, tool_name,
                effect_disposition, timestamp, token_count, finish_reason,
                reasoning, reasoning_content, reasoning_details,
                platform_message_id, asked_by, kind, reply_to, rich_body,
                observed, active, compacted
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10,
                ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18,
                ?19, 1, 0
             )",
            params![
                session_id,
                msg.role,
                encoded,
                msg.tool_call_id,
                tc_json,
                msg.tool_name,
                msg.effect_disposition,
                ts,
                msg.token_count,
                msg.finish_reason,
                msg.reasoning,
                msg.reasoning_content,
                rd_json,
                msg.platform_message_id,
                msg.asked_by,
                msg.kind,
                msg.reply_to,
                msg.rich_body,
                if msg.observed { 1i64 } else { 0i64 },
            ],
        )?;
        inserted.push(conn.last_insert_rowid());
    }

    conn.execute(
        "UPDATE sessions SET message_count = (
            SELECT COUNT(*) FROM messages WHERE session_id = ?1 AND active = 1
         ) WHERE id = ?1",
        [session_id],
    )?;
    Ok(inserted)
}

pub(crate) fn rewind_to_message_tx(
    conn: &Connection,
    session_id: &str,
    target_message_id: i64,
    local_device_id: Option<&str>,
) -> StateResult<RewindResult> {
    check_lease_fence(conn, session_id, local_device_id)?;
    let rewound = conn.execute(
        "UPDATE messages SET active = 0
         WHERE session_id = ?1 AND active = 1 AND id >= ?2",
        params![session_id, target_message_id],
    )?;
    if rewound > 0 {
        conn.execute(
            "UPDATE sessions SET
                rewind_count = COALESCE(rewind_count, 0) + 1,
                message_count = (
                    SELECT COUNT(*) FROM messages WHERE session_id = ?1 AND active = 1
                )
             WHERE id = ?1",
            [session_id],
        )?;
    }
    let new_head_id: Option<i64> = conn
        .query_row(
            "SELECT MAX(id) FROM messages WHERE session_id = ?1 AND active = 1",
            [session_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();

    Ok(RewindResult {
        rewound_count: rewound,
        target_message_id,
        new_head_id,
    })
}

pub(crate) fn restore_rewound_tx(
    conn: &Connection,
    session_id: &str,
    from_message_id: i64,
    local_device_id: Option<&str>,
) -> StateResult<usize> {
    check_lease_fence(conn, session_id, local_device_id)?;
    let restored = conn.execute(
        "UPDATE messages SET active = 1
         WHERE session_id = ?1 AND active = 0 AND compacted = 0 AND id >= ?2",
        params![session_id, from_message_id],
    )?;
    if restored > 0 {
        conn.execute(
            "UPDATE sessions SET message_count = (
                SELECT COUNT(*) FROM messages WHERE session_id = ?1 AND active = 1
             ) WHERE id = ?1",
            [session_id],
        )?;
    }
    Ok(restored)
}
