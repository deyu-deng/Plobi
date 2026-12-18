/// Incremental Server-Sent Events (SSE) parser conforming to the WHATWG spec.
///
/// Handles `\n` and `\r\n` line endings, comment lines starting with `:`,
/// multi-line `data:` concatenation, optional `event:` names, and chunk boundaries
/// landing mid-line or mid-event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseFrame {
    pub event: Option<String>,
    pub data: String,
}

#[derive(Debug, Default)]
pub struct SseParser {
    buffer: String,
    current_event: Option<String>,
    data_lines: Vec<String>,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feeds a chunk of UTF-8 text and returns all complete SSE frames emitted.
    pub fn push(&mut self, chunk: &str) -> Vec<SseFrame> {
        self.buffer.push_str(chunk);
        let mut frames = Vec::new();

        while let Some(pos) = self.buffer.find('\n') {
            let mut line = self.buffer.drain(..=pos).collect::<String>();
            if line.ends_with('\n') {
                line.pop();
            }
            if line.ends_with('\r') {
                line.pop();
            }

            if line.is_empty() {
                if let Some(frame) = self.flush_frame() {
                    frames.push(frame);
                }
                continue;
            }

            if line.starts_with(':') {
                // SSE comment / keepalive ping
                continue;
            }

            let (field, value) = match line.split_once(':') {
                Some((k, v)) => (k, v.strip_prefix(' ').unwrap_or(v)),
                None => (line.as_str(), ""),
            };

            match field {
                "event" => {
                    self.current_event = if value.is_empty() {
                        None
                    } else {
                        Some(value.to_string())
                    };
                }
                "data" => {
                    self.data_lines.push(value.to_string());
                }
                _ => {}
            }
        }

        frames
    }

    /// Flushes any trailing buffered frame when the stream reaches EOF.
    pub fn finish(&mut self) -> Option<SseFrame> {
        if !self.buffer.is_empty() {
            let tail = std::mem::take(&mut self.buffer);
            let line = tail.trim_end_matches('\r');
            if let Some(rest) = line.strip_prefix("data:") {
                self.data_lines
                    .push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            } else if let Some(rest) = line.strip_prefix("event:") {
                let ev = rest.strip_prefix(' ').unwrap_or(rest);
                self.current_event = if ev.is_empty() {
                    None
                } else {
                    Some(ev.to_string())
                };
            }
        }
        self.flush_frame()
    }

    fn flush_frame(&mut self) -> Option<SseFrame> {
        if self.data_lines.is_empty() {
            self.current_event = None;
            return None;
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        let event = self.current_event.take();
        Some(SseFrame { event, data })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_split_chunks_crlf_comments_and_multiline_data() {
        let mut p = SseParser::new();
        assert!(p.push(": ping\r\n").is_empty());
        assert!(p.push("event: content_block_delta\r\nda").is_empty());
        let f1 = p.push("ta: line1\r\ndata: line2\r\n\r\n");
        assert_eq!(f1.len(), 1);
        assert_eq!(f1[0].event.as_deref(), Some("content_block_delta"));
        assert_eq!(f1[0].data, "line1\nline2");

        let f2 = p.push("data: [DONE]\n");
        assert!(f2.is_empty());
        let tail = p.finish().unwrap();
        assert_eq!(tail.data, "[DONE]");
    }
}
