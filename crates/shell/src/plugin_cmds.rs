use plobi_plugin::{plugin_asset_csp, plugin_roots, read_plugin_asset};
use plobi_sidecar::resolve_default_repo_root;
use std::path::PathBuf;
use tauri::{http::Response, AppHandle, Emitter, Manager};

fn resolve_roots(app: &AppHandle) -> Vec<PathBuf> {
    let plobi_home = std::env::var("PLOBI_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| app.path().home_dir().ok().map(|h| h.join(".plobi")));
    let repo_plugins = resolve_default_repo_root().map(|root| root.join("plugins"));
    let packaged = !cfg!(debug_assertions);
    let resources_dir = app.path().resource_dir().ok();
    plugin_roots(
        packaged,
        resources_dir.as_deref(),
        plobi_home.as_deref(),
        repo_plugins.as_deref(),
    )
}

pub fn handle_plugin_protocol(app: &AppHandle, uri: &str) -> Response<Vec<u8>> {
    let roots = resolve_roots(app);
    let res = read_plugin_asset(&roots, uri);
    Response::builder()
        .status(res.status)
        .header("Content-Type", res.content_type)
        .header("Content-Security-Policy", plugin_asset_csp())
        .header("X-Content-Type-Options", "nosniff")
        .body(res.body)
        .unwrap_or_else(|_| {
            Response::builder()
                .status(500)
                .body(b"Plugin UI response error".to_vec())
                .unwrap()
        })
}

#[tauri::command]
pub fn plobi_plugin_roots(app: AppHandle) -> Vec<String> {
    resolve_roots(&app)
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

/// Broadcast a hot-reload event so open windows refresh plugin slots and sandboxed iframes.
#[tauri::command]
pub fn plobi_plugin_reload(app: AppHandle, plugin: Option<String>) -> bool {
    app.emit(
        "plobi:plugins-changed",
        serde_json::json!({ "plugin": plugin }),
    )
    .is_ok()
}
