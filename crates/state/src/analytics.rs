use crate::models::{ModelUsageBreakdown, StateResult, UsageSummary};
use rusqlite::Connection;

/// Aggregates lifetime session, message, token, and per-model usage totals from SQLite.
pub(crate) fn compute_usage_summary(conn: &Connection) -> StateResult<UsageSummary> {
    let (
        session_count,
        message_count,
        tool_call_count,
        api_call_count,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens,
    ) = conn.query_row(
        "SELECT
            COUNT(*),
            COALESCE(SUM(COALESCE(message_count, 0)), 0),
            COALESCE(SUM(COALESCE(tool_call_count, 0)), 0),
            COALESCE(SUM(COALESCE(api_call_count, 0)), 0),
            COALESCE(SUM(COALESCE(input_tokens, 0)), 0),
            COALESCE(SUM(COALESCE(output_tokens, 0)), 0),
            COALESCE(SUM(COALESCE(cache_read_tokens, 0)), 0),
            COALESCE(SUM(COALESCE(cache_write_tokens, 0)), 0),
            COALESCE(SUM(COALESCE(reasoning_tokens, 0)), 0)
         FROM sessions",
        [],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
            ))
        },
    )?;

    let mut stmt = conn.prepare(
        "SELECT
            model,
            billing_provider,
            COALESCE(SUM(api_call_count), 0),
            COALESCE(SUM(input_tokens), 0),
            COALESCE(SUM(output_tokens), 0),
            COALESCE(SUM(cache_read_tokens), 0),
            COALESCE(SUM(cache_write_tokens), 0),
            COALESCE(SUM(reasoning_tokens), 0)
         FROM session_model_usage
         GROUP BY model, billing_provider
         ORDER BY SUM(input_tokens + output_tokens) DESC, model ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ModelUsageBreakdown {
            model: r.get(0)?,
            billing_provider: r.get(1)?,
            api_call_count: r.get(2)?,
            input_tokens: r.get(3)?,
            output_tokens: r.get(4)?,
            cache_read_tokens: r.get(5)?,
            cache_write_tokens: r.get(6)?,
            reasoning_tokens: r.get(7)?,
        })
    })?;
    let mut by_model = Vec::new();
    for row in rows {
        by_model.push(row?);
    }

    Ok(UsageSummary {
        session_count,
        message_count,
        tool_call_count,
        api_call_count,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens,
        by_model,
    })
}
