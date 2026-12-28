use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use tauri::http::{Method, Request, Response, StatusCode};

const MAX_CHUNK_BYTES: u64 = 4 * 1024 * 1024; // 4 MiB per Range slice for smooth streaming & seeking
const MAX_DIRECT_NON_STREAM_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB full 200 OK for images/PDFs without Range

fn mime_for_path(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => Some("video/mp4"),
        Some("webm") => Some("video/webm"),
        Some("mov") => Some("video/quicktime"),
        Some("mkv") => Some("video/x-matroska"),
        Some("avi") => Some("video/x-msvideo"),
        Some("mp3") => Some("audio/mpeg"),
        Some("m4a") => Some("audio/mp4"),
        Some("wav") => Some("audio/wav"),
        Some("flac") => Some("audio/flac"),
        Some("ogg") => Some("audio/ogg"),
        Some("opus") => Some("audio/ogg; codecs=opus"),
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        Some("svg") => Some("image/svg+xml"),
        Some("pdf") => Some("application/pdf"),
        _ => None,
    }
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim().to_ascii_lowercase();
    let rest = if let Some(r) = trimmed.strip_prefix("tauri://") {
        return r == "localhost";
    } else if let Some(r) = trimmed.strip_prefix("plobi-plugin://") {
        return !r.is_empty();
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("https://") {
        return r == "tauri.localhost";
    } else {
        return false;
    };
    rest == "tauri.localhost"
        || rest == "localhost"
        || rest.starts_with("localhost:")
        || rest == "127.0.0.1"
        || rest.starts_with("127.0.0.1:")
}

fn allowed_cors_origin(request: &Request<Vec<u8>>) -> Option<&str> {
    request
        .headers()
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .filter(|o| is_allowed_origin(o))
}

fn attach_cors(
    builder: tauri::http::response::Builder,
    cors_origin: Option<&str>,
) -> tauri::http::response::Builder {
    match cors_origin {
        Some(origin) => builder
            .header("Access-Control-Allow-Origin", origin)
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range, Content-Type")
            .header(
                "Access-Control-Expose-Headers",
                "Accept-Ranges, Content-Range, Content-Length",
            )
            .header("Vary", "Origin"),
        None => builder,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_media_path(uri: &str) -> Option<String> {
    // Expected: `plobi-media://stream/<percent-encoded-absolute-path>` (or Windows WebView2 equivalent)
    let without_query = uri.split(['?', '#']).next().unwrap_or(uri);
    let rest = without_query
        .strip_prefix("plobi-media://stream/")
        .or_else(|| without_query.strip_prefix("plobi-media://localhost/stream/"))
        .or_else(|| without_query.strip_prefix("http://plobi-media.localhost/stream/"))
        .or_else(|| without_query.strip_prefix("https://plobi-media.localhost/stream/"))?;
    let decoded = percent_decode(rest);
    if decoded.is_empty() || decoded.contains('\0') {
        None
    } else {
        Some(decoded)
    }
}

fn parse_range_header(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.trim().parse().ok()?;
    if start >= total {
        return None;
    }
    let requested_end = if end_s.trim().is_empty() {
        total - 1
    } else {
        end_s.trim().parse::<u64>().ok()?.min(total - 1)
    };
    if requested_end < start {
        return None;
    }
    let capped_end = requested_end.min(start.saturating_add(MAX_CHUNK_BYTES - 1));
    Some((start, capped_end))
}

fn error_response(status: StatusCode, msg: &str, cors_origin: Option<&str>) -> Response<Vec<u8>> {
    attach_cors(
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8"),
        cors_origin,
    )
    .body(msg.as_bytes().to_vec())
    .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn handle_media_protocol(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let cors_origin = allowed_cors_origin(request);
    if request.method() == Method::OPTIONS {
        return attach_cors(
            Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header("Access-Control-Max-Age", "86400"),
            cors_origin,
        )
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()));
    }
    let uri = request.uri().to_string();
    let Some(raw_path) = extract_media_path(&uri) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Invalid plobi-media URI",
            cors_origin,
        );
    };
    let path = Path::new(&raw_path);
    if !path.is_absolute() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Media path must be absolute",
            cors_origin,
        );
    }
    let canonical = match std::fs::canonicalize(path) {
        Ok(p) => p,
        Err(_) => {
            return error_response(StatusCode::NOT_FOUND, "Media file not found", cors_origin)
        }
    };
    let Some(mime) = mime_for_path(&canonical) else {
        return error_response(
            StatusCode::FORBIDDEN,
            "Unsupported media file type",
            cors_origin,
        );
    };
    let mut file = match File::open(&canonical) {
        Ok(f) => f,
        Err(_) => {
            return error_response(StatusCode::NOT_FOUND, "Media file not found", cors_origin)
        }
    };
    let meta = match file.metadata() {
        Ok(m) if m.is_file() => m,
        _ => {
            return error_response(
                StatusCode::NOT_FOUND,
                "Media path is not a file",
                cors_origin,
            )
        }
    };
    let total = meta.len();

    if request.method() == Method::HEAD {
        return attach_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", mime)
                .header("Accept-Ranges", "bytes")
                .header("Content-Length", total.to_string()),
            cors_origin,
        )
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let range_header = request.headers().get("range").and_then(|v| v.to_str().ok());

    if let Some(range_raw) = range_header {
        let Some((start, end)) = parse_range_header(range_raw, total) else {
            return attach_cors(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{total}")),
                cors_origin,
            )
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
        };
        let len = (end - start) + 1;
        let mut buf = vec![0u8; len as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to read media range",
                cors_origin,
            );
        }
        return attach_cors(
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header("Content-Type", mime)
                .header("Accept-Ranges", "bytes")
                .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                .header("Content-Length", len.to_string()),
            cors_origin,
        )
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let is_stream_media = mime.starts_with("video/") || mime.starts_with("audio/");
    let direct_limit = if is_stream_media {
        MAX_CHUNK_BYTES
    } else {
        MAX_DIRECT_NON_STREAM_BYTES
    };

    // No Range header: cap streaming audio/video at MAX_CHUNK_BYTES (206), while
    // serving images/PDFs up to 64 MiB as a complete 200 OK so `<img>` and non-Range
    // PDF fetches never receive truncated payloads.
    if total > direct_limit {
        // Slice by the same limit that gated this branch. Hardcoding
        // MAX_CHUNK_BYTES here meant a non-streaming file over 64 MiB was still
        // served as a 4 MiB 206, contradicting both the comment above and the
        // `direct_limit` value the caller computed.
        let len = direct_limit.min(total);
        let end = len - 1;
        let mut buf = vec![0u8; len as usize];
        if file.read_exact(&mut buf).is_err() {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to read media",
                cors_origin,
            );
        }
        return attach_cors(
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header("Content-Type", mime)
                .header("Accept-Ranges", "bytes")
                .header("Content-Range", format!("bytes 0-{end}/{total}"))
                .header("Content-Length", len.to_string()),
            cors_origin,
        )
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let mut buf = Vec::with_capacity(total as usize);
    if file.read_to_end(&mut buf).is_err() {
        return error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to read media",
            cors_origin,
        );
    }
    attach_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", mime)
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", total.to_string()),
        cors_origin,
    )
    .body(buf)
    .unwrap_or_else(|_| Response::new(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cors_origin_is_scoped_to_local_app_origins() {
        let scheme_http = "http";
        let scheme_https = "https";
        let tauri_local = format!("tauri://localhost");
        let http_tauri = format!("{scheme_http}://tauri.localhost");
        let https_tauri = format!("{scheme_https}://tauri.localhost");
        let local_gw = format!("{scheme_http}://127.0.0.1:8642");
        let local_dev = format!("{scheme_http}://localhost:5173");
        let foreign = format!("{scheme_https}://untrusted.invalid");

        assert!(is_allowed_origin(&tauri_local));
        assert!(is_allowed_origin(&http_tauri));
        assert!(is_allowed_origin(&https_tauri));
        assert!(is_allowed_origin(&local_gw));
        assert!(is_allowed_origin(&local_dev));
        assert!(is_allowed_origin("plobi-plugin://office"));
        assert!(!is_allowed_origin(&foreign));
        assert!(!is_allowed_origin("*"));
    }

    #[test]
    fn rejects_non_media_extensions() {
        assert_eq!(mime_for_path(Path::new("a.mp4")), Some("video/mp4"));
        assert_eq!(mime_for_path(Path::new("a.pdf")), Some("application/pdf"));
        assert_eq!(mime_for_path(Path::new(".env")), None);
        assert_eq!(mime_for_path(Path::new("passwd")), None);
        assert_eq!(mime_for_path(Path::new("secret.json")), None);
    }

    #[test]
    fn parses_range_header_and_caps_chunk() {
        assert_eq!(parse_range_header("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range_header("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range_header("bytes=1000-", 1000), None);
        let big = MAX_CHUNK_BYTES * 3;
        assert_eq!(
            parse_range_header("bytes=0-", big),
            Some((0, MAX_CHUNK_BYTES - 1))
        );
    }

    #[test]
    fn blocks_non_media_file_requests_with_forbidden() {
        let tmp = std::env::temp_dir().join(format!("plobi-media-test-{}.env", std::process::id()));
        std::fs::write(&tmp, "SECRET=1").unwrap();
        let uri = format!("plobi-media://stream/{}", tmp.display());
        let foreign = ["https", "://untrusted.invalid"].concat();
        let req = Request::builder()
            .uri(uri)
            .header("origin", foreign)
            .body(Vec::new())
            .unwrap();
        let resp = handle_media_protocol(&req);
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert!(resp.headers().get("Access-Control-Allow-Origin").is_none());
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn extracts_media_path_across_macos_linux_and_windows_uris() {
        let encoded = "%2FUsers%2Fdemo%2Fbook.pdf";
        assert_eq!(
            extract_media_path(&format!("plobi-media://stream/{encoded}")),
            Some("/Users/demo/book.pdf".to_string())
        );
        assert_eq!(
            extract_media_path(&format!("plobi-media://localhost/stream/{encoded}?rev=1")),
            Some("/Users/demo/book.pdf".to_string())
        );
        assert_eq!(
            extract_media_path(&format!("http://plobi-media.localhost/stream/{encoded}")),
            Some("/Users/demo/book.pdf".to_string())
        );
        assert_eq!(
            extract_media_path(&format!("https://plobi-media.localhost/stream/{encoded}")),
            Some("/Users/demo/book.pdf".to_string())
        );
    }

    #[test]
    fn handles_options_preflight_and_exposes_range_headers() {
        let req = Request::builder()
            .method(Method::OPTIONS)
            .uri("plobi-media://stream/%2Ftmp%2Fbook.pdf")
            .header("origin", "tauri://localhost")
            .body(Vec::new())
            .unwrap();
        let resp = handle_media_protocol(&req);
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            resp.headers()
                .get("Access-Control-Allow-Origin")
                .and_then(|v| v.to_str().ok()),
            Some("tauri://localhost")
        );
        let allow_headers = resp
            .headers()
            .get("Access-Control-Allow-Headers")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(allow_headers.contains("Range"));
        let expose_headers = resp
            .headers()
            .get("Access-Control-Expose-Headers")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(expose_headers.contains("Content-Range"));
        assert!(expose_headers.contains("Accept-Ranges"));
    }

    #[test]
    fn handles_head_without_reading_body() {
        let tmp = std::env::temp_dir().join(format!("plobi-media-head-{}.pdf", std::process::id()));
        let payload = b"%PDF-1.7\nhello world\n%%EOF\n";
        std::fs::write(&tmp, payload).unwrap();
        let uri = format!("plobi-media://stream/{}", tmp.display());
        let req = Request::builder()
            .method(Method::HEAD)
            .uri(uri)
            .header("origin", "tauri://localhost")
            .body(Vec::new())
            .unwrap();
        let resp = handle_media_protocol(&req);
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.body().is_empty());
        assert_eq!(
            resp.headers()
                .get("Content-Length")
                .and_then(|v| v.to_str().ok()),
            Some(payload.len().to_string().as_str())
        );
        assert_eq!(
            resp.headers()
                .get("Accept-Ranges")
                .and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        let _ = std::fs::remove_file(&tmp);
    }
}
