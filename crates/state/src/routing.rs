use crate::encoding::now_unix_secs;
use crate::models::StateResult;
use rusqlite::{params, Connection};
use serde_json::Value;
use std::collections::BTreeMap;

pub(crate) fn save_gateway_routing_entry_tx(
    conn: &Connection,
    scope: &str,
    session_key: &str,
    entry: &Value,
) -> StateResult<()> {
    let json = serde_json::to_string(entry)?;
    let ts = now_unix_secs();
    conn.execute(
        "INSERT INTO gateway_routing (scope, session_key, entry_json, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(scope, session_key) DO UPDATE SET
            entry_json = excluded.entry_json,
            updated_at = excluded.updated_at",
        params![scope, session_key, json, ts],
    )?;
    Ok(())
}

pub(crate) fn load_gateway_routing_entries_in_conn(
    conn: &Connection,
    scope: &str,
) -> StateResult<BTreeMap<String, Value>> {
    let mut stmt = conn.prepare(
        "SELECT session_key, entry_json FROM gateway_routing WHERE scope = ?1 ORDER BY session_key ASC",
    )?;
    let rows = stmt.query_map([scope], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (k, raw) = row?;
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            out.insert(k, val);
        }
    }
    Ok(out)
}

pub(crate) fn delete_gateway_routing_entries_tx(
    conn: &Connection,
    scope: &str,
    session_keys: &[&str],
) -> StateResult<usize> {
    let mut deleted = 0usize;
    for key in session_keys {
        deleted += conn.execute(
            "DELETE FROM gateway_routing WHERE scope = ?1 AND session_key = ?2",
            params![scope, key],
        )?;
    }
    Ok(deleted)
}
