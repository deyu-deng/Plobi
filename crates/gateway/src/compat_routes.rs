use crate::http_util::{bad_request, extract_single_segment, internal_error, parse_json};
use crate::routes::GatewayState;
use crate::settings_routes::{deep_merge_json, load_structured_config, save_structured_config};
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct MemoryProviderConfigPayload {
    values: Value,
}

fn is_safe_provider_name(raw: &str) -> bool {
    !raw.is_empty() && !raw.contains("..") && raw.len() <= 64
}

fn extract_memory_provider_segment(path: &str, suffix: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/memory/providers/", suffix)?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_action_status_name(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/actions/", "/status")?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_oauth_session_id(path: &str) -> Option<String> {
    let decoded = extract_single_segment(path, "/api/providers/oauth/sessions/", "")?;
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn sys_platform_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

fn probe_computer_use_status(state: &GatewayState) -> Value {
    let platform = sys_platform_name();
    let platform_supported = matches!(platform, "darwin" | "win32" | "linux");
    let plugin_name = crate::offload_resume::active_cua_plugin_name();
    let plugin_enabled = crate::offload_resume::is_cua_plugin_enabled(state);
    let bin = crate::offload_resume::find_cua_driver_binary(state);
    let can_grant = platform == "darwin";

    let Some(driver_path) = bin else {
        return json!({
            "platform": platform,
            "platform_supported": platform_supported,
            "plugin": plugin_name,
            "plugin_enabled": plugin_enabled,
            "installed": false,
            "available": false,
            "granted": false,
            "version": Value::Null,
            "ready": Value::Null,
            "can_grant": can_grant,
            "checks": [],
            "accessibility": Value::Null,
            "screen_recording": Value::Null,
            "screen_recording_capturable": Value::Null,
            "source": Value::Null,
            "error": format!("未找到可执行驱动 {plugin_name}"),
        });
    };

    match std::process::Command::new(&driver_path).arg("doctor").output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let parsed = serde_json::from_str::<Value>(stdout.trim()).ok();
            let version = parsed
                .as_ref()
                .and_then(|v| v.get("driver"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let ax_ok = parsed
                .as_ref()
                .and_then(|v| v.get("accessibility_ok"))
                .and_then(Value::as_bool);
            let ax_err = parsed
                .as_ref()
                .and_then(|v| v.get("accessibility_error"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let native_supported = parsed
                .as_ref()
                .and_then(|v| v.get("native_supported"))
                .and_then(Value::as_bool);
            let cdp_supported = parsed
                .as_ref()
                .and_then(|v| v.get("cdp_supported"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let backends = parsed
                .as_ref()
                .and_then(|v| v.get("available_backends"))
                .cloned()
                .unwrap_or_else(|| json!([]));

            let ready = if platform == "darwin" {
                ax_ok
            } else {
                Some(native_supported.unwrap_or(false) || cdp_supported)
            };
            let mut checks: Vec<Value> = vec![json!({
                "label": "driver",
                "status": if out.status.success() { "ok" } else { "error" },
                "message": driver_path.to_string_lossy(),
            })];
            if let Some(ok) = ax_ok {
                checks.push(json!({
                    "label": "accessibility",
                    "status": if ok { "ok" } else { "warn" },
                    "message": if ok { "已授予辅助功能权限" } else { ax_err },
                }));
            }
            if cdp_supported {
                checks.push(json!({
                    "label": "cdp",
                    "status": "ok",
                    "message": "CDP localhost WebSocket 可用",
                }));
            }
            let err_val = if out.status.success() {
                Value::Null
            } else {
                json!(String::from_utf8_lossy(&out.stderr).trim().to_string())
            };

            json!({
                "platform": platform,
                "platform_supported": platform_supported,
                "plugin": plugin_name,
                "plugin_enabled": plugin_enabled,
                "installed": true,
                "available": plugin_enabled && ready.unwrap_or(false),
                "granted": ax_ok.unwrap_or(false),
                "version": version,
                "ready": ready,
                "can_grant": can_grant,
                "available_backends": backends,
                "checks": checks,
                "accessibility": ax_ok,
                "screen_recording": Value::Null,
                "screen_recording_capturable": Value::Null,
                "source": { "executable": driver_path.to_string_lossy() },
                "error": err_val,
            })
        }
        Err(err) => json!({
            "platform": platform,
            "platform_supported": platform_supported,
            "plugin": plugin_name,
            "plugin_enabled": plugin_enabled,
            "installed": true,
            "available": false,
            "granted": false,
            "version": Value::Null,
            "ready": false,
            "can_grant": can_grant,
            "checks": [],
            "accessibility": Value::Null,
            "screen_recording": Value::Null,
            "screen_recording_capturable": Value::Null,
            "source": { "executable": driver_path.to_string_lossy() },
            "error": format!("执行 doctor 失败：{err}"),
        }),
    }
}

/// Handles remaining peripheral compatibility routes with honest local responses:
/// `/api/memory/providers/{name}/{config,oauth/*}`, `/api/providers/oauth`,
/// `/api/providers/oauth/sessions/{id}`, `/api/curator/run`, `/api/tools/computer-use/*`,
/// `/api/network/egress/{subscription,import-pool,import-subscription}`,
/// `/api/dashboard/agent-plugins/install`,
/// `/api/audio/{transcribe,speak}`, and `/api/actions/{name}/status`.
pub fn dispatch_compat_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, p) if p.starts_with("/api/memory/providers/") => {
            if let Some(provider) = extract_memory_provider_segment(p, "/config") {
                let cfg = load_structured_config(state);
                let values = cfg
                    .get("memory_providers")
                    .and_then(|m| m.get(&provider))
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                return Some((
                    StatusCode::OK,
                    json!({
                        "provider": provider,
                        "label": provider,
                        "fields": [],
                        "values": values
                    }),
                ));
            }
            if let Some(provider) = extract_memory_provider_segment(p, "/oauth/status") {
                return Some((
                    StatusCode::OK,
                    json!({
                        "provider": provider,
                        "connected": false,
                        "supported": false,
                        "message": "OAuth not yet configured in Rust engine.",
                    }),
                ));
            }
            None
        }
        (&Method::PUT, p) if p.starts_with("/api/memory/providers/") => {
            let provider = extract_memory_provider_segment(p, "/config")?;
            let payload: MemoryProviderConfigPayload = match parse_json(body, "memory provider config") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            if !payload.values.is_object() {
                return Some(bad_request("values must be a JSON object"));
            }
            let mut cfg = load_structured_config(state);
            deep_merge_json(
                &mut cfg,
                &json!({ "memory_providers": { provider: payload.values } }),
            );
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (StatusCode::OK, json!({ "ok": true })),
                Err(err) => internal_error(err),
            })
        }
        (&Method::POST, p) if p.starts_with("/api/memory/providers/") => {
            let provider = extract_memory_provider_segment(p, "/oauth/start")?;
            Some((
                StatusCode::OK,
                json!({
                    "provider": provider,
                    "connected": false,
                    "supported": false,
                    "message": "OAuth flow is not yet configured in Rust engine.",
                }),
            ))
        }
        (&Method::GET, "/api/providers/oauth") => Some((
            StatusCode::OK,
            json!({ "providers": crate::plugin_routes::providers_oauth_json(state) }),
        )),
        (&Method::DELETE, p) if p.starts_with("/api/providers/oauth/sessions/") => {
            let session_id = extract_oauth_session_id(p)?;
            Some((
                StatusCode::OK,
                json!({ "ok": true, "session_id": session_id }),
            ))
        }
        (&Method::POST, "/api/audio/transcribe") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Audio transcription is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/audio/speak") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Speech synthesis is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/network/egress/import-pool") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Egress pool import is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/network/egress/import-subscription") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Egress subscription import is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/curator/run") => Some((
            StatusCode::OK,
            json!({
                "ok": false,
                "message": "Curator background runner is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::GET, "/api/tools/computer-use/status") => Some((
            StatusCode::OK,
            probe_computer_use_status(state),
        )),
        (&Method::POST, "/api/tools/computer-use/permissions/grant") => Some((
            StatusCode::OK,
            json!({
                "ok": false,
                "platform": sys_platform_name(),
                "can_grant": sys_platform_name() == "darwin",
                "message": if sys_platform_name() == "darwin" {
                    "请在「系统设置 → 隐私与安全性 → 辅助功能」中授予 Plobi / Terminal 权限。"
                } else {
                    "当前平台无需 macOS TCC 授权，请运行对应平台的 CUA 驱动 doctor 检查依赖。"
                },
            }),
        )),
        (&Method::GET, "/api/network/egress/subscription") => {
            let cfg = load_structured_config(state);
            let saved = cfg
                .pointer("/network/egress/subscription_saved")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some((StatusCode::OK, json!({ "saved": saved })))
        }
        (&Method::GET, p) if p.starts_with("/api/actions/") => {
            let name = extract_action_status_name(p)?;
            Some((
                StatusCode::OK,
                json!({
                    "name": name,
                    "running": false,
                    "status": "idle",
                    "lines": [],
                }),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn memory_provider_config_and_honest_compat_routes_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-compat-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let put_body = serde_json::to_vec(&json!({ "values": { "endpoint": "https://mem.local" } }))
            .unwrap();
        let (st, _) = dispatch_compat_route(
            &Method::PUT,
            "/api/memory/providers/mem0/config",
            &put_body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, cfg) = dispatch_compat_route(
            &Method::GET,
            "/api/memory/providers/mem0/config",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cfg["values"]["endpoint"], "https://mem.local");

        let (st, oauth) =
            dispatch_compat_route(&Method::GET, "/api/providers/oauth", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        // Providers are derived from plugin manifests now, so this state (an empty
        // temp home with no plugin roots) is the empty-list case, not a hardcoded [].
        assert!(oauth["providers"].is_array());

        let (st, oauth_del) = dispatch_compat_route(
            &Method::DELETE,
            "/api/providers/oauth/sessions/sess-1",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(oauth_del["ok"], true);
        assert_eq!(oauth_del["session_id"], "sess-1");

        for not_impl_path in [
            "/api/audio/transcribe",
            "/api/audio/speak",
            "/api/network/egress/import-pool",
            "/api/network/egress/import-subscription",
        ] {
            let (st, body) =
                dispatch_compat_route(&Method::POST, not_impl_path, &[], &state).unwrap();
            assert_eq!(st, StatusCode::NOT_IMPLEMENTED, "{not_impl_path}");
            assert_eq!(body["supported"], false, "{not_impl_path}");
        }

        let (st, cu) = dispatch_compat_route(
            &Method::GET,
            "/api/tools/computer-use/status",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cu["platform_supported"], true);
        assert!(cu["plugin"].is_string());
        assert!(cu["checks"].is_array());
        assert!(cu["installed"].is_boolean());

        let (st, action) = dispatch_compat_route(
            &Method::GET,
            "/api/actions/update-check/status",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(action["status"], "idle");

        let (st, cur) =
            dispatch_compat_route(&Method::POST, "/api/curator/run", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cur["ok"], false);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
