use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::{deep_merge_json, load_structured_config, save_structured_config};
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct MemoryProviderConfigPayload {
    values: Value,
}

fn is_safe_provider_name(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.contains('/')
        && !raw.contains('\\')
        && !raw.contains("..")
        && raw.len() <= 64
}

fn extract_memory_provider_segment(path: &str, suffix: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/memory/providers/")?;
    let name = rest.strip_suffix(suffix)?.trim_end_matches('/');
    let decoded = percent_decode_segment(name);
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_action_status_name(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/actions/")?;
    let name = rest.strip_suffix("/status")?.trim_end_matches('/');
    let decoded = percent_decode_segment(name);
    is_safe_provider_name(&decoded).then_some(decoded)
}

fn extract_oauth_session_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/providers/oauth/sessions/")?;
    let trimmed = rest.trim_end_matches('/');
    let decoded = percent_decode_segment(trimmed);
    is_safe_provider_name(&decoded).then_some(decoded)
}

/// Handles remaining peripheral compatibility routes with honest local responses:
/// `/api/memory/providers/{name}/{config,oauth/*}`, `/api/providers/oauth`,
/// `/api/providers/oauth/sessions/{id}`, `/api/curator/run`, `/api/tools/computer-use/*`,
/// `/api/network/egress/{subscription,import-pool,import-subscription}`,
/// `/api/dashboard/agent-plugins/install`, `/api/offload/resume`,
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
                    json!({ "provider": provider, "values": values }),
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
            let Ok(payload) = serde_json::from_slice::<MemoryProviderConfigPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid memory provider config json" }),
                ));
            };
            if !payload.values.is_object() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "values must be a JSON object" }),
                ));
            }
            let mut cfg = load_structured_config(state);
            deep_merge_json(
                &mut cfg,
                &json!({ "memory_providers": { provider: payload.values } }),
            );
            Some(match save_structured_config(state, &cfg) {
                Ok(()) => (StatusCode::OK, json!({ "ok": true })),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                ),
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
        (&Method::GET, "/api/providers/oauth") => Some((StatusCode::OK, json!({ "providers": [] }))),
        (&Method::DELETE, p) if p.starts_with("/api/providers/oauth/sessions/") => {
            let session_id = extract_oauth_session_id(p)?;
            Some((
                StatusCode::OK,
                json!({ "ok": true, "session_id": session_id }),
            ))
        }
        (&Method::POST, "/api/dashboard/agent-plugins/install") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "Remote agent plugin installation is not yet enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/offload/resume") => Some((
            StatusCode::NOT_IMPLEMENTED,
            json!({
                "ok": false,
                "supported": false,
                "error": "External offload resume is not yet enabled in Rust engine.",
            }),
        )),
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
            json!({
                "available": false,
                "granted": false,
                "platform": std::env::consts::OS,
                "message": "Computer-use driver is not enabled in Rust engine.",
            }),
        )),
        (&Method::POST, "/api/tools/computer-use/permissions/grant") => Some((
            StatusCode::OK,
            json!({
                "ok": false,
                "message": "Computer-use permission grant is not enabled in Rust engine.",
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
        assert_eq!(oauth["providers"], json!([]));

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
            "/api/dashboard/agent-plugins/install",
            "/api/offload/resume",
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
        assert_eq!(cu["available"], false);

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
