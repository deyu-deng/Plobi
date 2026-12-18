use crate::sse::SseParser;
use crate::stream_acc::StreamAccumulator;
use crate::types::{ChatResponse, ProviderError, ProviderResult, StreamEvent, StreamEventSink};
use serde_json::Value;

/// Extracts a human-readable error message from a provider JSON error body (or falls back to raw text).
pub(crate) fn extract_api_error(status: reqwest::StatusCode, raw: &str) -> ProviderError {
    let message = serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| raw.to_string());
    ProviderError::ApiError {
        status: status.as_u16(),
        message,
    }
}

/// Streams SSE chunks from a successful HTTP response through `parse_frame`,
/// folding deltas into `StreamAccumulator` while forwarding every event to `on_event`.
pub(crate) async fn drive_sse_stream<F>(
    mut resp: reqwest::Response,
    fallback_model: String,
    on_event: StreamEventSink<'_>,
    parse_frame: F,
) -> ProviderResult<ChatResponse>
where
    F: Fn(Option<&str>, &str) -> ProviderResult<Vec<StreamEvent>>,
{
    let mut parser = SseParser::new();
    let mut acc = StreamAccumulator::new(fallback_model);

    while let Some(chunk) = resp.chunk().await? {
        let text = String::from_utf8_lossy(&chunk);
        for frame in parser.push(&text) {
            for ev in parse_frame(frame.event.as_deref(), &frame.data)? {
                acc.apply(&ev);
                on_event(ev);
            }
        }
    }
    if let Some(frame) = parser.finish() {
        for ev in parse_frame(frame.event.as_deref(), &frame.data)? {
            acc.apply(&ev);
            on_event(ev);
        }
    }

    Ok(acc.finish())
}
