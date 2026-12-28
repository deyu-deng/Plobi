use plobi_providers::{ChatMessage, ToolCall};
use plobi_state::{AppendMessageParams, MessageRecord, SessionDb, StateResult};
use serde_json::{json, Value};

/// Lightweight character-based token estimate (~4 chars/token for mixed ASCII/CJK).
pub fn estimate_message_tokens(msg: &MessageRecord) -> usize {
    let content_chars = msg
        .content
        .as_ref()
        .map(|v| match v {
            Value::String(s) => s.chars().count(),
            other => other.to_string().chars().count(),
        })
        .unwrap_or(0);
    let tc_chars = msg
        .tool_calls
        .as_ref()
        .map(|v| v.to_string().chars().count())
        .unwrap_or(0);
    // Count overhead for role/metadata framing.
    (content_chars + tc_chars).div_ceil(4) + 6
}

pub fn estimate_history_tokens(messages: &[MessageRecord]) -> usize {
    messages.iter().map(estimate_message_tokens).sum()
}

/// Converts stored `MessageRecord` rows into provider `ChatMessage` values.
pub fn project_messages(
    system_prompt: Option<&str>,
    history: Vec<MessageRecord>,
) -> Vec<ChatMessage> {
    let mut out = Vec::with_capacity(history.len() + usize::from(system_prompt.is_some()));
    if let Some(sys) = system_prompt {
        if !sys.trim().is_empty() {
            out.push(ChatMessage::system(sys.to_string()));
        }
    }
    for rec in history {
        let content = rec.content.map(|v| match v {
            Value::String(s) => s,
            other => other.to_string(),
        });
        let tool_calls: Vec<ToolCall> = rec
            .tool_calls
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        out.push(ChatMessage {
            role: rec.role,
            content,
            tool_calls,
            tool_call_id: rec.tool_call_id,
            tool_name: rec.tool_name,
        });
    }
    out
}

/// Adjusts a compaction split index so we never orphan leading `tool` result messages
/// without their matching `assistant` `tool_calls` message (which OpenAI/Anthropic reject).
fn align_split_to_tool_boundary(active: &[MessageRecord], mut split_idx: usize) -> usize {
    while split_idx > 0 && split_idx < active.len() && active[split_idx].role == "tool" {
        split_idx -= 1;
    }
    split_idx
}

/// Archives older active messages into a concise summary marker when estimated context
/// exceeds `max_tokens`, preserving the newest `keep_recent` messages verbatim (aligned to
/// tool-call boundaries so no `tool` result is orphaned).
/// Returns `Ok(true)` if compaction occurred.
pub fn compact_if_needed(
    db: &SessionDb,
    session_id: &str,
    max_tokens: usize,
    keep_recent: usize,
) -> StateResult<bool> {
    let active = db.get_messages(session_id, false, None, false)?;
    if active.len() <= keep_recent.max(1) {
        return Ok(false);
    }
    let total_tokens = estimate_history_tokens(&active);
    if total_tokens <= max_tokens {
        return Ok(false);
    }

    let raw_split = active.len().saturating_sub(keep_recent);
    let split_idx = align_split_to_tool_boundary(&active, raw_split);
    if split_idx == 0 {
        return Ok(false);
    }
    let dropped = &active[..split_idx];
    let kept = &active[split_idx..];

    let summary_text = format!(
        "[Compacted context: archived {} earlier message(s), ~{} tokens]",
        dropped.len(),
        estimate_history_tokens(dropped)
    );

    let mut replacement = Vec::with_capacity(kept.len() + 1);
    replacement.push(AppendMessageParams {
        session_id: session_id.to_string(),
        role: "system".to_string(),
        content: Some(json!(summary_text)),
        kind: Some("compaction_summary".to_string()),
        ..Default::default()
    });
    for rec in kept {
        replacement.push(AppendMessageParams {
            session_id: session_id.to_string(),
            role: rec.role.clone(),
            content: rec.content.clone(),
            tool_call_id: rec.tool_call_id.clone(),
            tool_calls: rec.tool_calls.clone(),
            tool_name: rec.tool_name.clone(),
            finish_reason: rec.finish_reason.clone(),
            timestamp: Some(rec.timestamp),
            ..Default::default()
        });
    }

    db.archive_and_compact(session_id, &replacement)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_state::CreateSessionParams;

    #[test]
    fn compact_if_needed_archives_old_messages_and_preserves_recent() {
        let db = SessionDb::open_in_memory().unwrap();
        db.create_session(&CreateSessionParams {
            id: "s-cmp".into(),
            source: "desktop".into(),
            agent_id: "default".into(),
            ..Default::default()
        })
        .unwrap();

        for i in 0..8 {
            db.append_message(&AppendMessageParams {
                session_id: "s-cmp".into(),
                role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
                content: Some(json!("a".repeat(200))),
                ..Default::default()
            })
            .unwrap();
        }

        let compacted = compact_if_needed(&db, "s-cmp", 150, 2).unwrap();
        assert!(compacted);

        let active = db.get_messages("s-cmp", false, None, false).unwrap();
        assert_eq!(active.len(), 3); // 1 compaction_summary + 2 kept recent
        assert_eq!(active[0].kind.as_deref(), Some("compaction_summary"));
    }

    #[test]
    fn compact_does_not_orphan_tool_result_messages() {
        let db = SessionDb::open_in_memory().unwrap();
        db.create_session(&CreateSessionParams {
            id: "s-cmp-tool".into(),
            source: "desktop".into(),
            agent_id: "default".into(),
            ..Default::default()
        })
        .unwrap();

        db.append_message(&AppendMessageParams {
            session_id: "s-cmp-tool".into(),
            role: "user".into(),
            content: Some(json!("x".repeat(200))),
            ..Default::default()
        })
        .unwrap();
        db.append_message(&AppendMessageParams {
            session_id: "s-cmp-tool".into(),
            role: "assistant".into(),
            content: Some(json!("calling tool")),
            tool_calls: Some(json!([{"id": "tc1", "name": "read_file", "arguments": {}}])),
            ..Default::default()
        })
        .unwrap();
        db.append_message(&AppendMessageParams {
            session_id: "s-cmp-tool".into(),
            role: "tool".into(),
            content: Some(json!("tool output")),
            tool_call_id: Some("tc1".into()),
            tool_name: Some("read_file".into()),
            ..Default::default()
        })
        .unwrap();
        db.append_message(&AppendMessageParams {
            session_id: "s-cmp-tool".into(),
            role: "assistant".into(),
            content: Some(json!("done")),
            ..Default::default()
        })
        .unwrap();

        // keep_recent=2 would normally split right before the `tool` message.
        let compacted = compact_if_needed(&db, "s-cmp-tool", 50, 2).unwrap();
        assert!(compacted);

        let active = db.get_messages("s-cmp-tool", false, None, false).unwrap();
        assert_eq!(active[0].kind.as_deref(), Some("compaction_summary"));
        assert_eq!(active[1].role, "assistant");
        assert_eq!(active[2].role, "tool");
        assert_eq!(active[3].role, "assistant");
    }
}
