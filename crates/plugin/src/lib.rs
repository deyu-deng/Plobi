//! Plugin sandbox protocol & manifest-root resolution.
//!
//! Pure Rust (zero `tauri` dependency), mirroring `apps/desktop/electron/plugin-protocol.ts`:
//! - Plugins serve static UI bundles from `<plugin-dir>/ui/` on `plobi-plugin://<dir>/<entry>`.
//! - Strict CSP (`script-src 'self'`, `connect-src 'none'`, `frame-ancestors 'self'`).
//! - Lexical (`..`) AND canonical symlink-escape checks keep every read inside `ui/`.
//! - In source/dev mode, `$PLOBI_HOME/plugins` takes precedence over `<repo>/plugins` so
//!   agent-created or edited plugins override bundled ones without mutating the repo.

pub mod manifest;

pub use manifest::{
    is_safe_plugin_name, load_manifest, PluginAcpBackend, PluginManifest, PluginMcpBackend,
    MANIFEST_FILENAMES,
};
use serde::Serialize;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub const PLUGIN_PROTOCOL: &str = "plobi-plugin";
pub const PLUGIN_UI_SUBDIR: &str = "ui";

/// Strict non-relaxable CSP for sandboxed plugin UI bundles.
pub fn plugin_asset_csp() -> &'static str {
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAsset {
    pub file_path: PathBuf,
    pub content_type: &'static str,
}

#[derive(Debug, Clone)]
pub struct PluginAssetResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

/// Ordered plugin root directories (earlier roots override later ones).
pub fn plugin_roots(
    packaged: bool,
    resources_dir: Option<&Path>,
    plobi_home: Option<&Path>,
    repo_plugins_dir: Option<&Path>,
) -> Vec<PathBuf> {
    if packaged {
        return resources_dir
            .map(|dir| vec![dir.join("plugins")])
            .unwrap_or_default();
    }

    let mut roots = Vec::new();
    if let Some(home) = plobi_home {
        roots.push(home.join("plugins"));
    }
    if let Some(repo) = repo_plugins_dir {
        roots.push(repo.to_path_buf());
    }
    roots
}

fn is_safe_plugin_dir_name(dir: &str) -> bool {
    !dir.is_empty()
        && !dir.contains('/')
        && !dir.contains('\\')
        && !dir.contains('\0')
        && dir != "."
        && dir != ".."
}

/// Locate `<root>/<dir>/ui` across ordered plugin roots.
pub fn find_plugin_ui_root(roots: &[PathBuf], dir: &str) -> Option<PathBuf> {
    if !is_safe_plugin_dir_name(dir) {
        return None;
    }
    for root in roots {
        let candidate = root.join(dir).join(PLUGIN_UI_SUBDIR);
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

fn content_type_for(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    let mime = match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        _ => return None,
    };
    Some(mime)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            let val = u8::from_str_radix(hex, 16).ok()?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Resolve a request path strictly inside `ui_root` (lexical + symlink check + MIME allowlist).
pub fn resolve_plugin_asset(ui_root: &Path, request_path: &str) -> Option<PluginAsset> {
    let mut decoded = percent_decode(request_path)?;
    decoded = decoded.trim_start_matches(['/', '\\']).to_string();
    if decoded.contains('\0') {
        return None;
    }
    if decoded.is_empty() || decoded.ends_with('/') {
        decoded.push_str("index.html");
    }

    let rel = Path::new(&decoded);
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return None;
        }
    }

    let target = ui_root.join(rel);
    let content_type = content_type_for(&target)?;

    let real_root = fs::canonicalize(ui_root).ok()?;
    let real_target = fs::canonicalize(&target).ok()?;
    if !real_target.starts_with(&real_root) || !real_target.is_file() {
        return None;
    }

    Some(PluginAsset {
        file_path: real_target,
        content_type,
    })
}

/// Parse a `plobi-plugin://<dir>/<path>` URI and load its static asset response.
pub fn read_plugin_asset(roots: &[PathBuf], uri: &str) -> PluginAssetResponse {
    let Ok(parsed) = url::Url::parse(uri) else {
        return PluginAssetResponse {
            status: 400,
            content_type: "text/plain; charset=utf-8",
            body: b"Invalid plugin URL".to_vec(),
        };
    };
    let Some(host) = parsed.host_str() else {
        return PluginAssetResponse {
            status: 404,
            content_type: "text/plain; charset=utf-8",
            body: b"Plugin UI not found".to_vec(),
        };
    };
    let Some(dir) = percent_decode(host) else {
        return PluginAssetResponse {
            status: 400,
            content_type: "text/plain; charset=utf-8",
            body: b"Invalid plugin identifier".to_vec(),
        };
    };
    let Some(ui_root) = find_plugin_ui_root(roots, &dir) else {
        return PluginAssetResponse {
            status: 404,
            content_type: "text/plain; charset=utf-8",
            body: b"Plugin UI not found".to_vec(),
        };
    };
    let Some(asset) = resolve_plugin_asset(&ui_root, parsed.path()) else {
        return PluginAssetResponse {
            status: 404,
            content_type: "text/plain; charset=utf-8",
            body: b"Not found".to_vec(),
        };
    };
    match fs::read(&asset.file_path) {
        Ok(body) => PluginAssetResponse {
            status: 200,
            content_type: asset.content_type,
            body,
        },
        Err(_) => PluginAssetResponse {
            status: 500,
            content_type: "text/plain; charset=utf-8",
            body: b"Plugin UI error".to_vec(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_order_prefers_user_plugins_in_dev() {
        let home = Path::new("/tmp/plobi-home");
        let repo = Path::new("/tmp/repo/plugins");
        let roots = plugin_roots(false, None, Some(home), Some(repo));
        assert_eq!(roots, vec![home.join("plugins"), repo.to_path_buf()]);

        let res = Path::new("/app/Resources");
        let packed = plugin_roots(true, Some(res), Some(home), Some(repo));
        assert_eq!(packed, vec![res.join("plugins")]);
    }

    #[test]
    fn resolves_index_and_blocks_traversal_and_unknown_mime() {
        let dir = std::env::temp_dir().join(format!("plobi-plugin-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let ui = dir.join("demo/ui");
        fs::create_dir_all(&ui).unwrap();
        fs::write(ui.join("index.html"), "<h1>ok</h1>").unwrap();
        fs::write(ui.join("secret.env"), "NOPE").unwrap();
        fs::write(dir.join("outside.html"), "nope").unwrap();

        let roots = vec![dir.clone()];
        let ok = read_plugin_asset(&roots, "plobi-plugin://demo/");
        assert_eq!(ok.status, 200);
        assert_eq!(ok.content_type, "text/html; charset=utf-8");
        assert_eq!(String::from_utf8_lossy(&ok.body), "<h1>ok</h1>");

        assert_eq!(read_plugin_asset(&roots, "plobi-plugin://demo/secret.env").status, 404);
        assert_eq!(read_plugin_asset(&roots, "plobi-plugin://demo/%2e%2e/%2e%2e/outside.html").status, 404);
        assert_eq!(find_plugin_ui_root(&roots, "../demo"), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn csp_locks_down_scripts_and_network() {
        let csp = plugin_asset_csp();
        assert!(csp.contains("script-src 'self'"));
        assert!(csp.contains("connect-src 'none'"));
        assert!(!csp.contains("unsafe-eval"));
    }
}
