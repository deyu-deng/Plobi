use crate::encoding::{now_unix_secs, sanitize_session_title};
use crate::lease::check_lease_fence;
use crate::mappers::{
    delete_session_rows, is_compression_ancestor, map_session_row, SESSION_SELECT_COLS,
};
use crate::models::{
    CreateSessionParams, ListSessionsQuery, SessionRecord, StateError, StateResult,
};
use rusqlite::{params, Connection, OptionalExtension};

pub(crate) fn create_session_tx(
    conn: &Connection,
    params: &CreateSessionParams,
) -> StateResult<String> {
    let model_cfg_json = params
        .model_config
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let started_at = now_unix_secs();

    conn.execute(
        "INSERT INTO sessions (
            id, source, user_id, session_key, chat_id, chat_type, thread_id,
            model, model_config, system_prompt, parent_session_id,
            started_at, cwd, agent_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
            model = COALESCE(excluded.model, sessions.model),
            model_config = COALESCE(excluded.model_config, sessions.model_config),
            system_prompt = COALESCE(excluded.system_prompt, sessions.system_prompt),
            session_key = COALESCE(excluded.session_key, sessions.session_key),
            chat_id = COALESCE(excluded.chat_id, sessions.chat_id),
            chat_type = COALESCE(excluded.chat_type, sessions.chat_type),
            thread_id = COALESCE(excluded.thread_id, sessions.thread_id),
            cwd = COALESCE(excluded.cwd, sessions.cwd),
            agent_id = COALESCE(NULLIF(sessions.agent_id, ''), excluded.agent_id)",
        params![
            params.id,
            params.source,
            params.user_id,
            params.session_key,
            params.chat_id,
            params.chat_type,
            params.thread_id,
            params.model,
            model_cfg_json,
            params.system_prompt,
            params.parent_session_id,
            started_at,
            params.cwd,
            params.agent_id,
        ],
    )?;
    Ok(params.id.clone())
}

pub(crate) fn get_session_in_conn(
    conn: &Connection,
    session_id: &str,
) -> StateResult<Option<SessionRecord>> {
    let sql = format!("SELECT {SESSION_SELECT_COLS} FROM sessions WHERE id = ?1");
    conn.query_row(&sql, [session_id], map_session_row)
        .optional()
        .map_err(StateError::from)
}

pub(crate) fn resolve_session_id_in_conn(
    conn: &Connection,
    query: &str,
) -> StateResult<Option<String>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if let Some(id) = conn
        .query_row("SELECT id FROM sessions WHERE id = ?1", [trimmed], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    {
        return Ok(Some(id));
    }

    let by_title = conn
        .query_row(
            "SELECT id FROM sessions WHERE lower(title) = lower(?1) LIMIT 1",
            [trimmed],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    Ok(by_title)
}

pub(crate) fn set_session_title_tx(
    conn: &Connection,
    session_id: &str,
    title: Option<&str>,
) -> StateResult<Option<String>> {
    let cleaned = title.map(sanitize_session_title).filter(|s| !s.is_empty());
    let exists: Option<String> = conn
        .query_row(
            "SELECT id FROM sessions WHERE id = ?1",
            [session_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(StateError::NotFound(format!("session {session_id}")));
    }

    if let Some(ref next_title) = cleaned {
        let conflict: Option<String> = conn
            .query_row(
                "SELECT id FROM sessions WHERE title = ?1 AND id != ?2",
                params![next_title, session_id],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(conflict_id) = conflict {
            if is_compression_ancestor(conn, session_id, &conflict_id)? {
                conn.execute(
                    "UPDATE sessions SET title = NULL WHERE id = ?1",
                    [&conflict_id],
                )?;
            } else {
                return Err(StateError::TitleConflict {
                    title: next_title.clone(),
                    conflict_id,
                });
            }
        }
    }

    conn.execute(
        "UPDATE sessions SET title = ?1 WHERE id = ?2",
        params![cleaned, session_id],
    )?;
    Ok(cleaned)
}

pub(crate) fn set_session_archived_tx(
    conn: &Connection,
    session_id: &str,
    archived: bool,
) -> StateResult<usize> {
    let flag: i64 = if archived { 1 } else { 0 };
    let updated = conn.execute(
        "WITH RECURSIVE lineage(id) AS (
            SELECT id FROM sessions WHERE id = ?1
            UNION
            SELECT s.parent_session_id FROM sessions s
            JOIN lineage l ON s.id = l.id
            WHERE s.parent_session_id IS NOT NULL
            UNION
            SELECT s.id FROM sessions s
            JOIN lineage l ON s.parent_session_id = l.id
         )
         UPDATE sessions SET archived = ?2 WHERE id IN (SELECT id FROM lineage)",
        params![session_id, flag],
    )?;
    Ok(updated)
}

pub(crate) fn get_compression_tip_in_conn(
    conn: &Connection,
    session_id: &str,
) -> StateResult<String> {
    let mut current = session_id.to_string();
    for _ in 0..64 {
        let child: Option<String> = conn
            .query_row(
                "SELECT id FROM sessions WHERE parent_session_id = ?1 ORDER BY started_at DESC LIMIT 1",
                [&current],
                |r| r.get(0),
            )
            .optional()?;
        match child {
            Some(next) => current = next,
            None => break,
        }
    }
    Ok(current)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_token_counts_tx(
    conn: &Connection,
    session_id: &str,
    input_tokens: i64,
    output_tokens: i64,
    cache_read_tokens: i64,
    cache_write_tokens: i64,
    reasoning_tokens: i64,
    model: Option<&str>,
    billing_provider: Option<&str>,
) -> StateResult<()> {
    let now = now_unix_secs();
    conn.execute(
        "UPDATE sessions SET
            input_tokens = COALESCE(input_tokens, 0) + ?1,
            output_tokens = COALESCE(output_tokens, 0) + ?2,
            cache_read_tokens = COALESCE(cache_read_tokens, 0) + ?3,
            cache_write_tokens = COALESCE(cache_write_tokens, 0) + ?4,
            reasoning_tokens = COALESCE(reasoning_tokens, 0) + ?5,
            api_call_count = COALESCE(api_call_count, 0) + 1
         WHERE id = ?6",
        params![
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            reasoning_tokens,
            session_id,
        ],
    )?;

    if let Some(model_name) = model.filter(|m| !m.is_empty()) {
        let provider = billing_provider.unwrap_or("");
        conn.execute(
            "INSERT INTO session_model_usage (
                session_id, model, billing_provider, billing_base_url, billing_mode,
                api_call_count, input_tokens, output_tokens,
                cache_read_tokens, cache_write_tokens, reasoning_tokens,
                first_seen, last_seen
             ) VALUES (?1, ?2, ?3, '', '', 1, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
             ON CONFLICT(session_id, model, billing_provider, billing_base_url, billing_mode)
             DO UPDATE SET
                api_call_count = session_model_usage.api_call_count + 1,
                input_tokens = session_model_usage.input_tokens + excluded.input_tokens,
                output_tokens = session_model_usage.output_tokens + excluded.output_tokens,
                cache_read_tokens = session_model_usage.cache_read_tokens + excluded.cache_read_tokens,
                cache_write_tokens = session_model_usage.cache_write_tokens + excluded.cache_write_tokens,
                reasoning_tokens = session_model_usage.reasoning_tokens + excluded.reasoning_tokens,
                last_seen = excluded.last_seen",
            params![
                session_id,
                model_name,
                provider,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_write_tokens,
                reasoning_tokens,
                now,
            ],
        )?;
    }
    Ok(())
}

pub(crate) fn list_sessions_in_conn(
    conn: &Connection,
    query: &ListSessionsQuery,
) -> StateResult<Vec<SessionRecord>> {
    let mut clauses: Vec<String> = Vec::new();
    let mut bind_values: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(ref src) = query.source {
        clauses.push("source = ?".to_string());
        bind_values.push(rusqlite::types::Value::Text(src.clone()));
    }
    if !query.exclude_sources.is_empty() {
        let placeholders = vec!["?"; query.exclude_sources.len()].join(", ");
        clauses.push(format!("source NOT IN ({placeholders})"));
        for ex in &query.exclude_sources {
            bind_values.push(rusqlite::types::Value::Text(ex.clone()));
        }
    }
    if let Some(ref aid) = query.agent_id {
        clauses.push("agent_id = ?".to_string());
        bind_values.push(rusqlite::types::Value::Text(aid.clone()));
    }
    if query.archived_only {
        clauses.push("archived = 1".to_string());
    } else if !query.include_archived {
        clauses.push("archived = 0".to_string());
    }
    if query.min_message_count > 0 {
        clauses.push("COALESCE(message_count, 0) >= ?".to_string());
        bind_values.push(rusqlite::types::Value::Integer(query.min_message_count));
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let limit = if query.limit == 0 { 50 } else { query.limit } as i64;
    let offset = query.offset as i64;
    bind_values.push(rusqlite::types::Value::Integer(limit));
    bind_values.push(rusqlite::types::Value::Integer(offset));

    let sql = format!(
        "SELECT {SESSION_SELECT_COLS} FROM sessions {where_sql}
         ORDER BY COALESCE(ended_at, started_at) DESC
         LIMIT ? OFFSET ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(bind_values), map_session_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub(crate) fn bulk_delete_sessions_tx(
    conn: &Connection,
    ids: &[String],
    local_device_id: Option<&str>,
) -> StateResult<usize> {
    const MAX_BULK_DELETE: usize = 500;
    let mut seen = std::collections::HashSet::new();
    let unique: Vec<&str> = ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && seen.insert(*s))
        .take(MAX_BULK_DELETE)
        .collect();
    let mut deleted = 0usize;
    for sid in &unique {
        check_lease_fence(conn, sid, local_device_id)?;
        if delete_session_rows(conn, sid)? {
            deleted += 1;
        }
    }
    Ok(deleted)
}
