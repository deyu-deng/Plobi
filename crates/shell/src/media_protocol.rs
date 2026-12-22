use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use tauri::http::{Request, Response, StatusCode};

const MAX_CHUNK_BYTES: u64 = 4 * 1024 * 1024; // 4 MiB per Range slice for smooth streaming & seeking

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("flac") => "audio/flac",
        Some("ogg") => "audio/ogg",
        Some("opus") => "audio/ogg; codecs=opus",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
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
    // Expected: `plobi-media://stream/<percent-encoded-absolute-path>`
    let without_query = uri.split(['?', '#']).next().unwrap_or(uri);
    let rest = without_query
        .strip_prefix("plobi-media://stream/")
        .or_else(|| without_query.strip_prefix("plobi-media://localhost/stream/"))?;
    let decoded = percent_decode(rest);
    if decoded.is_empty() {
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

fn error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn handle_media_protocol(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri().to_string();
    let Some(raw_path) = extract_media_path(&uri) else {
        return error_response(StatusCode::BAD_REQUEST, "Invalid plobi-media URI");
    };
    let path = Path::new(&raw_path);
    if !path.is_absolute() {
        return error_response(StatusCode::BAD_REQUEST, "Media path must be absolute");
    }
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return error_response(StatusCode::NOT_FOUND, "Media file not found"),
    };
    let meta = match file.metadata() {
        Ok(m) if m.is_file() => m,
        _ => return error_response(StatusCode::NOT_FOUND, "Media path is not a file"),
    };
    let total = meta.len();
    let mime = mime_for_path(path);

    let range_header = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok());

    if let Some(range_raw) = range_header {
        let Some((start, end)) = parse_range_header(range_raw, total) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header("Content-Range", format!("bytes */{total}"))
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        };
        let len = (end - start) + 1;
        let mut buf = vec![0u8; len as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read media range");
        }
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header("Content-Type", mime)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes {start}-{end}/{total}"))
            .header("Content-Length", len.to_string())
            .header("Access-Control-Allow-Origin", "*")
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    // No Range header: serve initial chunk as 200 (or full file if <= MAX_CHUNK_BYTES)
    if total > MAX_CHUNK_BYTES {
        let end = MAX_CHUNK_BYTES - 1;
        let len = MAX_CHUNK_BYTES;
        let mut buf = vec![0u8; len as usize];
        if file.read_exact(&mut buf).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read media");
        }
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header("Content-Type", mime)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes 0-{end}/{total}"))
            .header("Content-Length", len.to_string())
            .header("Access-Control-Allow-Origin", "*")
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let mut buf = Vec::with_capacity(total as usize);
    if file.read_to_end(&mut buf).is_err() {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read media");
    }
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", total.to_string())
        .header("Access-Control-Allow-Origin", "*")
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
