use bytes::Bytes;
use http_body_util::Full;
use hyper::body::{Body, Frame};
use hyper::{Response, StatusCode};
use plobi_runtime::RuntimeEvent;
use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::sync::mpsc;

pub const SSE_CHANNEL_CAPACITY: usize = 128;

/// Unified response body supporting both buffered JSON and streamed SSE responses.
pub enum GatewayBody {
    Full(Full<Bytes>),
    Stream(mpsc::Receiver<Bytes>),
}

impl Body for GatewayBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        match self.get_mut() {
            Self::Full(inner) => Pin::new(inner).poll_frame(cx),
            Self::Stream(rx) => match Pin::new(rx).poll_recv(cx) {
                Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(Frame::data(chunk)))),
                Poll::Ready(None) => Poll::Ready(None),
                Poll::Pending => Poll::Pending,
            },
        }
    }
}

/// Formats a raw `(event_name, json_payload)` pair as a standard SSE frame.
pub fn format_raw_sse(event_name: &str, json_data: &str) -> Bytes {
    Bytes::from(format!("event: {event_name}\ndata: {json_data}\n\n"))
}

/// Formats a `RuntimeEvent` as a single standard SSE frame (`event: ...\ndata: ...\n\n`).
pub fn format_sse_event(event: &RuntimeEvent) -> Bytes {
    let event_name = match event {
        RuntimeEvent::TurnStart { .. } => "turn_start",
        RuntimeEvent::TextDelta { .. } => "text_delta",
        RuntimeEvent::ReasoningDelta { .. } => "reasoning_delta",
        RuntimeEvent::ToolStart { .. } => "tool_start",
        RuntimeEvent::ToolResult { .. } => "tool_result",
        RuntimeEvent::InteractionRequest { .. } => "interaction_request",
        RuntimeEvent::SessionInfo { .. } => "session_info",
        RuntimeEvent::Usage { .. } => "usage",
        RuntimeEvent::TurnDone { .. } => "turn_done",
        RuntimeEvent::Error { .. } => "error",
    };
    let data = serde_json::to_string(event).unwrap_or_else(|_| "{}".to_string());
    format_raw_sse(event_name, &data)
}

pub fn sse_response(rx: mpsc::Receiver<Bytes>) -> Response<GatewayBody> {
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "text/event-stream; charset=utf-8")
        .header("cache-control", "no-cache")
        .header("connection", "keep-alive")
        .header("x-accel-buffering", "no")
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-allow-methods",
            "GET, POST, PUT, DELETE, OPTIONS",
        )
        .header(
            "access-control-allow-headers",
            "content-type, authorization, x-plobi-session-token",
        )
        .body(GatewayBody::Stream(rx))
        .unwrap()
}
