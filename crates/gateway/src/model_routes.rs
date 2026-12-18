use crate::routes::GatewayState;
use crate::settings_routes::{deep_merge_json, load_structured_config, save_structured_config};
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct SetModelPayload {
    model: String,
    provider: Option<String>,
    context_length: Option<u64>,
}

/// Returns the JSON schema descriptor for structured `config.json` settings.
pub fn config_schema_json() -> Value {
    json!({
        "type": "object",
        "properties": {
            "model": { "type": "string", "title": "Active Model" },
            "provider": { "type": "string", "title": "Active Provider" },
            "context_length": { "type": "integer", "minimum": 1024, "title": "Context Length" },
            "skills": {
                "type": "object",
                "properties": {
                    "disabled": { "type": "array", "items": { "type": "string" } }
                }
            },
            "plugins": {
                "type": "object",
                "properties": {
                    "disabled": { "type": "array", "items": { "type": "string" } },
                    "capabilities": { "type": "object" }
                }
            },
            "ui": {
                "type": "object",
                "properties": {
                    "theme": { "type": "string" },
                    "fontSize": { "type": "number" }
                }
            }
        }
    })
}

fn active_model_and_provider(state: &GatewayState) -> (String, String, Option<u64>) {
    let cfg = load_structured_config(state);
    let model = cfg
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_default();
    let cfg_provider = cfg
        .get("provider")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let default_provider = state
        .providers
        .as_ref()
        .and_then(|reg| reg.default_id().map(ToString::to_string));
    let provider = cfg_provider.or(default_provider).unwrap_or_default();
    let ctx_len = cfg.get("context_length").and_then(|v| v.as_u64());
    (model, provider, ctx_len)
}

/// Handles `/api/model/*` and `/api/config/schema`.
pub fn dispatch_model_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/model/info") => {
            let (model, provider, ctx_len) = active_model_and_provider(state);
            let mut resp = json!({ "model": model, "provider": provider });
            if let Some(len) = ctx_len {
                resp["config_context_length"] = json!(len);
                resp["effective_context_length"] = json!(len);
            }
            Some((StatusCode::OK, resp))
        }
        (&Method::GET, "/api/model/options") => {
            let (model, provider, ctx_len) = active_model_and_provider(state);
            let providers = state
                .providers
                .as_ref()
                .map(|r| r.list_ids())
                .unwrap_or_default();
            Some((
                StatusCode::OK,
                json!({
                    "current": {
                        "model": model,
                        "provider": provider,
                        "context_length": ctx_len,
                    },
                    "providers": providers,
                }),
            ))
        }
        (&Method::GET, "/api/model/recommended-default") => {
            let (model, provider, _) = active_model_and_provider(state);
            Some((
                StatusCode::OK,
                json!({ "model": model, "provider": provider }),
            ))
        }
        (&Method::POST, "/api/model/set") => {
            let Ok(payload) = serde_json::from_slice::<SetModelPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid model set json" }),
                ));
            };
            let model = payload.model.trim();
            if model.is_empty() {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "model must not be empty" }),
                ));
            }
            let mut patch = json!({ "model": model });
            if let Some(ref prov) = payload.provider {
                let trimmed = prov.trim();
                if !trimmed.is_empty() {
                    patch["provider"] = json!(trimmed);
                }
            }
            if let Some(ctx) = payload.context_length {
                patch["context_length"] = json!(ctx);
            }
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &patch);
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "model": model }))),
                Err(err) => Some((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err }),
                )),
            }
        }
        (&Method::GET, "/api/model/auxiliary") => {
            let cfg = load_structured_config(state);
            let aux = cfg.get("model_auxiliary").cloned().unwrap_or_else(|| json!({}));
            Some((StatusCode::OK, aux))
        }
        (&Method::POST, "/api/model/auxiliary") => {
            let Ok(patch) = serde_json::from_slice::<Value>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid auxiliary model json" }),
                ));
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &json!({ "model_auxiliary": patch }));
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true }))),
                Err(err) => Some((StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": err }))),
            }
        }
        (&Method::GET, "/api/model/moa") => {
            let cfg = load_structured_config(state);
            let moa = cfg
                .get("model_moa")
                .cloned()
                .unwrap_or_else(|| json!({ "enabled": false, "models": [] }));
            Some((StatusCode::OK, moa))
        }
        (&Method::POST, "/api/model/moa") => {
            let Ok(patch) = serde_json::from_slice::<Value>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid moa config json" }),
                ));
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &json!({ "model_moa": patch }));
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true }))),
                Err(err) => Some((StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": err }))),
            }
        }
        (&Method::GET, "/api/config/schema") => Some((StatusCode::OK, config_schema_json())),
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
    fn model_set_options_recommended_and_schema_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-model-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let body = serde_json::to_vec(&json!({
            "model": "gpt-4.1",
            "provider": "openai",
            "context_length": 128000
        }))
        .unwrap();
        let (st, set) = dispatch_model_route(&Method::POST, "/api/model/set", &body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(set["ok"], true);

        let (st, info) = dispatch_model_route(&Method::GET, "/api/model/info", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(info["model"], "gpt-4.1");
        assert_eq!(info["provider"], "openai");
        assert_eq!(info["effective_context_length"], 128000);

        let (st, opts) =
            dispatch_model_route(&Method::GET, "/api/model/options", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(opts["current"]["model"], "gpt-4.1");

        let (st, rec) =
            dispatch_model_route(&Method::GET, "/api/model/recommended-default", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rec["provider"], "openai");

        let (st, schema) =
            dispatch_model_route(&Method::GET, "/api/config/schema", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(schema["type"], "object");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
