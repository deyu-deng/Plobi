use plobi_plugin::{plugin_asset_csp_for_uri, plugin_roots, read_plugin_asset};
use plobi_sidecar::resolve_default_repo_root;
use std::path::PathBuf;
use tauri::{http::Response, AppHandle, Emitter, Manager};

fn resolve_roots(app: &AppHandle) -> Vec<PathBuf> {
    // 统一走 core 的判定链（含 dev/安装版隔离），避免 shell 侧自成一套。
    let plobi_home = Some(plobi_core::get_plobi_home());
    let repo_plugins = resolve_default_repo_root()
        .and_then(|root| plobi_plugin::resolve_dev_plugins_dir(&root));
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
    let csp = plugin_asset_csp_for_uri(uri);
    Response::builder()
        .status(res.status)
        .header("Content-Type", res.content_type)
        .header("Content-Security-Policy", csp)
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
