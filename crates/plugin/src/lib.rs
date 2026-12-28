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
    is_safe_plugin_name, load_manifest, ContextInjectionManifest, GuestProjectionManifest,
    PluginAcpBackend, PluginCatalogBackend, PluginCategory, PluginCollection, PluginManifest,
    PluginMcpBackend, PluginOrigin, PluginRuntime, PluginServiceManifest, PluginUpstreamManifest,
    ProviderAuthManifest, ProviderEnvVarManifest, VirtuosoRoleManifest, MANIFEST_FILENAMES,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

pub const PLUGIN_PROTOCOL: &str = "plobi-plugin";
pub const PLUGIN_UI_SUBDIR: &str = "ui";
pub const PLUGIN_BACKEND_PREFIX: &str = "plugin:";

#[derive(Debug, Clone)]
pub struct DiscoveredPlugin {
    pub dir_name: String,
    pub dir_path: PathBuf,
    pub manifest: PluginManifest,
    pub has_manifest: bool,
}

/// Discovers plugins across ordered `roots` (earlier roots shadow later ones on matching dir names).
pub fn discover_plugins(roots: &[PathBuf]) -> Vec<DiscoveredPlugin> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for root in roots {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            if dir_name == "__pycache__" || !is_safe_plugin_name(&dir_name) {
                continue;
            }
            let (manifest, has_manifest) = load_manifest(&path, &dir_name);
            if !has_manifest && !path.join(PLUGIN_UI_SUBDIR).is_dir() {
                continue;
            }
            if !seen.insert(dir_name.clone()) {
                continue;
            }
            out.push(DiscoveredPlugin {
                dir_name,
                dir_path: path,
                manifest,
                has_manifest,
            });
        }
    }
    out.sort_by(|a, b| a.manifest.name.cmp(&b.manifest.name));
    out
}

/// Resolves relative plugin entry executables (`./...` or files inside `plugin_dir`);
/// resolves `"plobi"` to the running `plobi` binary (or sibling executable) so bundled
/// plugins work even when `plobi` is not on `PATH`; keeps other PATH commands verbatim.
pub fn resolve_command_path(plugin_dir: &Path, command: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "plobi" {
        if let Ok(exe) = std::env::current_exe() {
            let is_plobi = exe
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("plobi"))
                .unwrap_or(false);
            if is_plobi {
                return exe.to_string_lossy().to_string();
            }
            if let Some(dir) = exe.parent() {
                for candidate in ["plobi", "plobi.exe"] {
                    let sib = dir.join(candidate);
                    if sib.is_file() {
                        return sib.to_string_lossy().to_string();
                    }
                }
            }
        }
    }
    let rel = Path::new(trimmed);
    if !rel.is_absolute()
        && (trimmed.starts_with("./") || trimmed.starts_with("../") || plugin_dir.join(rel).is_file())
    {
        return plugin_dir.join(rel).to_string_lossy().to_string();
    }
    trimmed.to_string()
}

/// Resolves argument entries that point to existing files inside `plugin_dir` (e.g. `server.py`, `dist/index.js`).
pub fn resolve_plugin_args(plugin_dir: &Path, args: &[String]) -> Vec<String> {
    args.iter()
        .map(|arg| {
            let trimmed = arg.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('-') {
                let rel = Path::new(trimmed);
                if !rel.is_absolute() && plugin_dir.join(rel).exists() {
                    return plugin_dir.join(rel).to_string_lossy().to_string();
                }
            }
            arg.clone()
        })
        .collect()
}

/// Returns `true` if `rel` is a safe relative subdirectory path (no `..`, no absolute prefix).
pub fn is_safe_relative_dir(rel: &str) -> bool {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return false;
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return false;
    }
    p.components()
        .all(|c| matches!(c, Component::Normal(_)))
}

/// Provisions plugin-declared `data_dirs` safely under `<plobi_home>/data/<plugin_name>/`.
/// Plugins declare the storage layout they need; the host creates directories generically
/// without hardcoding any plugin name or schema.
pub fn provision_plugin_data_dirs(
    plobi_home: &Path,
    plugin: &DiscoveredPlugin,
) -> Vec<PathBuf> {
    if !is_safe_plugin_name(&plugin.manifest.name) {
        return Vec::new();
    }
    let base = plobi_home.join("data").join(&plugin.manifest.name);
    let mut created = Vec::new();
    for raw in &plugin.manifest.data_dirs {
        if !is_safe_relative_dir(raw) {
            continue;
        }
        let target = base.join(raw.trim());
        if fs::create_dir_all(&target).is_ok() {
            created.push(target);
        }
    }
    created
}

/// Builds the execution environment for a language-agnostic plugin subprocess
/// (`PLOBI_PLUGIN_DIR`, `PLOBI_HOME`, `PLOBI_PLUGIN_DATA_DIR`, plus manifest env).
pub fn build_plugin_env(
    plugin_dir: &Path,
    plobi_home: Option<&Path>,
    extra: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut env = extra.clone();
    env.insert(
        "PLOBI_PLUGIN_DIR".to_string(),
        plugin_dir.to_string_lossy().to_string(),
    );
    if let Some(home) = plobi_home {
        env.insert(
            "PLOBI_HOME".to_string(),
            home.to_string_lossy().to_string(),
        );
        if let Some(name) = plugin_dir.file_name().and_then(|n| n.to_str()) {
            if is_safe_plugin_name(name) {
                env.insert(
                    "PLOBI_PLUGIN_DATA_DIR".to_string(),
                    home.join("data").join(name).to_string_lossy().to_string(),
                );
            }
        }
    }
    env
}

/// Strict non-relaxable CSP for sandboxed plugin UI bundles.
pub fn plugin_asset_csp() -> &'static str {
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
}

/// Scoped CSP for a specific plugin URI so opaque-origin sandboxed iframes
/// (`sandbox="allow-scripts"` without `allow-same-origin`) can still load their own
/// relative `css`/`js`/font/image assets under WKWebView without relaxing cross-plugin
/// or network isolation.
pub fn plugin_asset_csp_for_uri(uri: &str) -> String {
    let dir = url::Url::parse(uri)
        .ok()
        .filter(|parsed| parsed.scheme() == PLUGIN_PROTOCOL)
        .and_then(|parsed| parsed.host_str().and_then(percent_decode))
        .filter(|d| is_safe_plugin_dir_name(d) && d.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'));
    let Some(dir) = dir else {
        return plugin_asset_csp().to_string();
    };
    let origin = format!("{PLUGIN_PROTOCOL}://{dir}");
    format!(
        "default-src 'none'; script-src 'self' {origin}; style-src 'self' 'unsafe-inline' {origin}; img-src 'self' data: {origin}; font-src 'self' {origin}; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
    )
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

fn dir_has_plugin_manifests(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "__pycache__" {
            continue;
        }
        if p.join("plugin.json").is_file() || p.join("manifest.json").is_file() {
            return true;
        }
    }
    false
}

/// Resolve the dev/build plugins directory containing plugin manifests.
/// Checks in order:
/// 1. `PLOBI_PLUGINS_DIR` env var
/// 2. `<repo_root>/plugins`
/// 3. `<repo_root>/build/bundled-plugins`
/// 4. `<repo_root>/../Plobi-Plugins/plugins`
pub fn resolve_dev_plugins_dir(repo_root: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("PLOBI_PLUGINS_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if dir_has_plugin_manifests(&p) {
                return Some(p);
            }
        }
    }
    let candidates = [
        repo_root.join("plugins"),
        repo_root.join("build").join("bundled-plugins"),
        repo_root.join("..").join("Plobi-Plugins").join("plugins"),
    ];
    candidates.into_iter().find(|p| dir_has_plugin_manifests(p))
}

/// Ordered plugin root directories (earlier roots override later ones).
pub fn plugin_roots(
    packaged: bool,
    resources_dir: Option<&Path>,
    plobi_home: Option<&Path>,
    repo_plugins_dir: Option<&Path>,
) -> Vec<PathBuf> {
    if packaged {
        let mut roots = Vec::new();
        if let Some(home) = plobi_home {
            roots.push(home.join("plugins"));
        }
        if let Some(dir) = resources_dir {
            roots.push(dir.join("plugins"));
        }
        return roots;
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
/// Falls back to case-insensitive / manifest alias lookup so legacy `plobi-plugin://office/...`
/// URIs resolve Title-Case directories like `Office/ui/`.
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
    for entry in discover_plugins(roots) {
        if entry.manifest.matches_id(&entry.dir_name, dir) {
            let candidate = entry.dir_path.join(PLUGIN_UI_SUBDIR);
            if candidate.is_dir() {
                return Some(candidate);
            }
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
        assert_eq!(packed, vec![home.join("plugins"), res.join("plugins")]);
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

        let scoped = plugin_asset_csp_for_uri("plobi-plugin://office/index.html?kind=docx");
        assert!(scoped.contains("script-src 'self' plobi-plugin://office"));
        assert!(scoped.contains("style-src 'self' 'unsafe-inline' plobi-plugin://office"));
        assert!(scoped.contains("connect-src 'none'"));
        assert!(!scoped.contains("unsafe-eval"));

        let fallback = plugin_asset_csp_for_uri("plobi-plugin://bad;dir/index.html");
        assert_eq!(fallback, csp);
    }

    #[test]
    fn discover_plugins_respects_root_precedence_and_resolves_paths() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-disc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let user_root = tmp.join("user_plugins");
        let repo_root = tmp.join("repo_plugins");
        fs::create_dir_all(user_root.join("notes")).unwrap();
        fs::create_dir_all(repo_root.join("notes")).unwrap();
        fs::create_dir_all(repo_root.join("calc")).unwrap();
        fs::write(user_root.join("notes/plugin.json"), r#"{"name":"notes","version":"2.0.0"}"#)
            .unwrap();
        fs::write(repo_root.join("notes/plugin.json"), r#"{"name":"notes","version":"1.0.0"}"#)
            .unwrap();
        fs::write(repo_root.join("calc/server.py"), "# py mcp").unwrap();
        fs::write(
            repo_root.join("calc/plugin.json"),
            r#"{"name":"calc","mcp":{"transport":"stdio","command":"python3","args":["server.py","--stdio"]}}"#,
        )
        .unwrap();

        let found = discover_plugins(&[user_root.clone(), repo_root.clone()]);
        assert_eq!(found.len(), 2);
        let notes = found.iter().find(|p| p.manifest.name == "notes").unwrap();
        assert_eq!(notes.manifest.version, "2.0.0");

        let calc = found.iter().find(|p| p.manifest.name == "calc").unwrap();
        assert_eq!(resolve_command_path(&calc.dir_path, "python3"), "python3");
        let args = resolve_plugin_args(
            &calc.dir_path,
            &["server.py".to_string(), "--stdio".to_string()],
        );
        assert!(args[0].ends_with("server.py"));
        assert!(Path::new(&args[0]).is_absolute());
        assert_eq!(args[1], "--stdio");

        let env = build_plugin_env(&calc.dir_path, Some(&tmp), &BTreeMap::new());
        assert_eq!(env.get("PLOBI_HOME").unwrap(), &tmp.to_string_lossy().to_string());
        assert_eq!(
            env.get("PLOBI_PLUGIN_DIR").unwrap(),
            &calc.dir_path.to_string_lossy().to_string()
        );
        assert_eq!(
            env.get("PLOBI_PLUGIN_DATA_DIR").unwrap(),
            &tmp.join("data").join("calc").to_string_lossy().to_string()
        );

        let mut data_plugin = calc.clone();
        data_plugin.manifest.data_dirs = vec![
            "cache".to_string(),
            "nested/items".to_string(),
            "../escape".to_string(),
            "/abs/escape".to_string(),
        ];
        let provisioned = provision_plugin_data_dirs(&tmp, &data_plugin);
        assert_eq!(provisioned.len(), 2);
        assert!(tmp.join("data/calc/cache").is_dir());
        assert!(tmp.join("data/calc/nested/items").is_dir());
        assert!(!tmp.join("data/escape").exists());
        assert!(is_safe_relative_dir("cache/items"));
        assert!(!is_safe_relative_dir("../escape"));
        assert!(!is_safe_relative_dir("/abs"));
        assert!(!is_safe_relative_dir(""));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn repo_plugins_discover_flat_file_handlers_without_duplicates_or_pycache() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let repo_plugins = resolve_dev_plugins_dir(&repo_root)
            .expect("expected plugin manifests in PLOBI_PLUGINS_DIR, plugins/, build/bundled-plugins/, or ../Plobi-Plugins/plugins");
        let found = discover_plugins(&[repo_plugins]);
        let names: BTreeSet<&str> = found.iter().map(|p| p.manifest.name.as_str()).collect();
        assert_eq!(found.iter().filter(|p| p.manifest.name.eq_ignore_ascii_case("office")).count(), 1);
        for expected in [
            "Office",
            "Virtuosos",
            "Agents",
            "Agenda",
            "Browser",
            "Terminal",
            "Review",
            "Note",
            "Diary",
            "Dossier",
            "Egress-Driver",
            "Magpie",
            "Pending",
            "Security-Guidance",
            "Delegation-Guard",
            "File-Pdf",
            "File-Model3d",
            "File-Cad",
            "File-Notebook",
            "Model-OpenAI",
            "Model-Anthropic",
            "Model-DeepSeek",
            "Model-Mistral",
            "Model-Groq",
            "Model-SiliconFlow",
            "Model-Volcengine",
        ] {
            assert!(names.contains(expected), "missing plugin {expected}");
        }
        assert!(!names.contains("__pycache__"));
        assert!(!names.contains("file-handlers"));
        assert!(!names.contains("model-providers"));
    }

    #[test]
    fn find_plugin_ui_root_resolves_case_and_aliases() {
        let tmp = std::env::temp_dir().join(format!("plobi-plugin-alias-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let ui_dir = tmp.join("Office").join("ui");
        fs::create_dir_all(&ui_dir).unwrap();
        fs::write(ui_dir.join("index.html"), "<html>office</html>").unwrap();
        fs::write(
            tmp.join("Office").join("plugin.json"),
            r#"{"name":"Office","aliases":["office","office-suite"],"ui_entry":"index.html"}"#,
        )
        .unwrap();

        let roots = vec![tmp.clone()];
        let expected_canonical = fs::canonicalize(&ui_dir).unwrap();
        assert_eq!(find_plugin_ui_root(&roots, "Office"), Some(ui_dir.clone()));
        assert_eq!(
            find_plugin_ui_root(&roots, "office").map(|p| fs::canonicalize(p).unwrap()),
            Some(expected_canonical.clone())
        );
        assert_eq!(
            find_plugin_ui_root(&roots, "office-suite").map(|p| fs::canonicalize(p).unwrap()),
            Some(expected_canonical)
        );
        let asset = read_plugin_asset(&roots, "plobi-plugin://office/index.html");
        assert_eq!(asset.status, 200);
        assert_eq!(String::from_utf8_lossy(&asset.body), "<html>office</html>");

        let _ = fs::remove_dir_all(&tmp);
    }
}
