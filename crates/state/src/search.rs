use crate::encoding::{escape_like_pattern, has_cjk, max_cjk_run_len, sanitize_fts5_query};
use crate::models::{SearchHit, StateResult};
use rusqlite::Connection;

/// Searches messages across active and compacted history (`m.active = 1 OR m.compacted = 1`).
/// Uses FTS5 `messages_fts`, `messages_fts_trigram` for 3+ char CJK, and escaped `LIKE` for 1-2 char CJK.
pub(crate) fn search_messages_in_conn(
    conn: &Connection,
    fts_enabled: bool,
    trigram_enabled: bool,
    query: &str,
    agent_id: Option<&str>,
    source_filter: Option<&str>,
    limit: usize,
) -> StateResult<Vec<SearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let cap = limit.clamp(1, 200) as i64;

    let use_cjk = has_cjk(trimmed);
    let cjk_len = if use_cjk { max_cjk_run_len(trimmed) } else { 0 };

    if !use_cjk && fts_enabled {
        let fts_q = sanitize_fts5_query(trimmed);
        if !fts_q.is_empty() {
            if let Ok(hits) =
                run_fts_query(conn, "messages_fts", &fts_q, agent_id, source_filter, cap)
            {
                return Ok(hits);
            }
        }
    }

    if use_cjk && cjk_len >= 3 && trigram_enabled {
        let fts_q = sanitize_fts5_query(trimmed);
        if !fts_q.is_empty() {
            if let Ok(hits) = run_fts_query(
                conn,
                "messages_fts_trigram",
                &fts_q,
                agent_id,
                source_filter,
                cap,
            ) {
                return Ok(hits);
            }
        }
    }

    run_like_search(conn, trimmed, agent_id, source_filter, cap)
}

fn run_fts_query(
    conn: &Connection,
    fts_table: &str,
    fts_query: &str,
    agent_id: Option<&str>,
    source_filter: Option<&str>,
    limit: i64,
) -> StateResult<Vec<SearchHit>> {
    let mut extra = String::new();
    let mut binds: Vec<rusqlite::types::Value> =
        vec![rusqlite::types::Value::Text(fts_query.to_string())];
    if let Some(aid) = agent_id {
        extra.push_str(" AND s.agent_id = ?");
        binds.push(rusqlite::types::Value::Text(aid.to_string()));
    }
    if let Some(src) = source_filter {
        extra.push_str(" AND s.source = ?");
        binds.push(rusqlite::types::Value::Text(src.to_string()));
    }
    binds.push(rusqlite::types::Value::Integer(limit));

    let sql = format!(
        "SELECT m.id, m.session_id, m.role,
                snippet({fts_table}, 0, '>>>', '<<<', '...', 24) AS snip,
                m.timestamp, m.tool_name, s.source, s.model
         FROM {fts_table}
         JOIN messages m ON m.id = {fts_table}.rowid
         JOIN sessions s ON s.id = m.session_id
         WHERE {fts_table} MATCH ?
           AND (m.active = 1 OR m.compacted = 1)
           {extra}
         ORDER BY bm25({fts_table}) ASC, m.timestamp DESC
         LIMIT ?"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(binds), |r| {
        Ok(SearchHit {
            id: r.get(0)?,
            session_id: r.get(1)?,
            role: r.get(2)?,
            snippet: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
            timestamp: r.get(4)?,
            tool_name: r.get(5)?,
            source: r.get(6)?,
            model: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn run_like_search(
    conn: &Connection,
    query: &str,
    agent_id: Option<&str>,
    source_filter: Option<&str>,
    limit: i64,
) -> StateResult<Vec<SearchHit>> {
    let pattern = escape_like_pattern(query);
    let mut extra = String::new();
    let mut binds: Vec<rusqlite::types::Value> = vec![
        rusqlite::types::Value::Text(pattern.clone()),
        rusqlite::types::Value::Text(pattern),
    ];
    if let Some(aid) = agent_id {
        extra.push_str(" AND s.agent_id = ?");
        binds.push(rusqlite::types::Value::Text(aid.to_string()));
    }
    if let Some(src) = source_filter {
        extra.push_str(" AND s.source = ?");
        binds.push(rusqlite::types::Value::Text(src.to_string()));
    }
    binds.push(rusqlite::types::Value::Integer(limit));

    let sql = format!(
        "SELECT m.id, m.session_id, m.role, COALESCE(m.content, ''),
                m.timestamp, m.tool_name, s.source, s.model
         FROM messages m
         JOIN sessions s ON s.id = m.session_id
         WHERE (m.active = 1 OR m.compacted = 1)
           AND (COALESCE(m.content, '') LIKE ? ESCAPE '\\' OR COALESCE(m.tool_name, '') LIKE ? ESCAPE '\\')
           {extra}
         ORDER BY m.timestamp DESC
         LIMIT ?"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(binds), |r| {
        let content: String = r.get(3)?;
        let snippet: String = content.chars().take(160).collect();
        Ok(SearchHit {
            id: r.get(0)?,
            session_id: r.get(1)?,
            role: r.get(2)?,
            snippet,
            timestamp: r.get(4)?,
            tool_name: r.get(5)?,
            source: r.get(6)?,
            model: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}
