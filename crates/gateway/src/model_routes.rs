use crate::http_util::{bad_request, internal_error, parse_json};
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

/// Returns the structured `ConfigSchemaResponse` (`{ category_order, fields }`)
/// expected by the desktop settings form renderer.
pub fn config_schema_json() -> Value {
    let mut fields = serde_json::Map::new();
    let mut extend = |chunk: Value| {
        if let Value::Object(map) = chunk {
            fields.extend(map);
        }
    };

    extend(json!({
        "model_context_length": {
            "category": "model",
            "type": "number",
            "label": "Context Length",
            "description": "Maximum context window length in tokens."
        },
        "display.personality": {
            "category": "chat",
            "type": "select",
            "options": ["", "concise", "warm", "direct", "technical"],
            "label": "Personality"
        },
        "timezone": {
            "category": "chat",
            "type": "string",
            "label": "Timezone"
        },
        "display.show_reasoning": {
            "category": "chat",
            "type": "boolean",
            "label": "Show Reasoning"
        },
        "agent.image_input_mode": {
            "category": "chat",
            "type": "select",
            "options": ["auto", "native", "caption", "off"],
            "label": "Image Input Mode"
        },
        "stt.enabled": {
            "category": "voice",
            "type": "boolean",
            "label": "Enable Dictation"
        },
        "stt.echo_transcripts": {
            "category": "voice",
            "type": "boolean",
            "label": "Echo Transcripts"
        },
        "stt.provider": {
            "category": "voice",
            "type": "select",
            "options": ["local", "openai", "groq", "mistral", "elevenlabs"],
            "label": "STT Provider"
        },
        "stt.local.model": {
            "category": "voice",
            "type": "select",
            "options": ["tiny", "base", "small", "medium", "large-v3"],
            "label": "Local Whisper Model"
        },
        "stt.local.language": {
            "category": "voice",
            "type": "string",
            "label": "Local Language"
        },
        "stt.openai.model": {
            "category": "voice",
            "type": "string",
            "label": "OpenAI STT Model"
        },
        "stt.groq.model": {
            "category": "voice",
            "type": "string",
            "label": "Groq STT Model"
        },
        "stt.mistral.model": {
            "category": "voice",
            "type": "string",
            "label": "Mistral STT Model"
        },
        "stt.elevenlabs.model_id": {
            "category": "voice",
            "type": "string",
            "label": "ElevenLabs STT Model"
        },
        "stt.elevenlabs.language_code": {
            "category": "voice",
            "type": "string",
            "label": "ElevenLabs Language"
        }
    }));

    extend(json!({
        "stt.elevenlabs.tag_audio_events": {
            "category": "voice",
            "type": "boolean",
            "label": "Tag Audio Events"
        },
        "stt.elevenlabs.diarize": {
            "category": "voice",
            "type": "boolean",
            "label": "Speaker Diarization"
        },
        "voice.record_key": {
            "category": "voice",
            "type": "string",
            "label": "Record Key"
        },
        "voice.max_recording_seconds": {
            "category": "voice",
            "type": "number",
            "label": "Max Recording Seconds"
        },
        "tts.provider": {
            "category": "voice",
            "type": "select",
            "options": ["edge", "openai", "elevenlabs", "minimax", "mistral", "gemini", "xai", "piper"],
            "label": "TTS Provider"
        },
        "voice.auto_tts": {
            "category": "voice",
            "type": "boolean",
            "label": "Auto Read Aloud"
        },
        "tts.edge.voice": {
            "category": "voice",
            "type": "string",
            "label": "Edge Voice"
        },
        "tts.openai.model": {
            "category": "voice",
            "type": "string",
            "label": "OpenAI TTS Model"
        },
        "tts.openai.voice": {
            "category": "voice",
            "type": "string",
            "label": "OpenAI TTS Voice"
        },
        "tts.elevenlabs.voice_id": {
            "category": "voice",
            "type": "string",
            "label": "ElevenLabs Voice"
        },
        "tts.elevenlabs.model_id": {
            "category": "voice",
            "type": "string",
            "label": "ElevenLabs TTS Model"
        },
        "tts.minimax.model": {
            "category": "voice",
            "type": "string",
            "label": "MiniMax TTS Model"
        },
        "tts.minimax.voice_id": {
            "category": "voice",
            "type": "string",
            "label": "MiniMax Voice ID"
        },
        "tts.gemini.model": {
            "category": "voice",
            "type": "string",
            "label": "Gemini TTS Model"
        },
        "tts.gemini.voice": {
            "category": "voice",
            "type": "string",
            "label": "Gemini Voice"
        }
    }));

    extend(json!({
        "tts.xai.voice_id": {
            "category": "voice",
            "type": "string",
            "label": "xAI Voice ID"
        },
        "tts.xai.language": {
            "category": "voice",
            "type": "string",
            "label": "xAI Language"
        },
        "tts.mistral.model": {
            "category": "voice",
            "type": "string",
            "label": "Mistral TTS Model"
        },
        "tts.mistral.voice_id": {
            "category": "voice",
            "type": "string",
            "label": "Mistral Voice ID"
        },
        "tts.piper.voice": {
            "category": "voice",
            "type": "string",
            "label": "Piper Voice"
        },
        "tts.neutts.ref_audio": {
            "category": "voice",
            "type": "string",
            "label": "NeuTTS Reference Audio"
        },
        "tts.neutts.ref_text": {
            "category": "voice",
            "type": "string",
            "label": "NeuTTS Reference Text"
        },
        "tts.neutts.model": {
            "category": "voice",
            "type": "string",
            "label": "NeuTTS Model"
        },
        "tts.neutts.device": {
            "category": "voice",
            "type": "select",
            "options": ["auto", "cpu", "cuda", "mps"],
            "label": "NeuTTS Device"
        },
        "tts.kittentts.voice": {
            "category": "voice",
            "type": "string",
            "label": "KittenTTS Voice"
        },
        "tts.kittentts.model": {
            "category": "voice",
            "type": "string",
            "label": "KittenTTS Model"
        }
    }));

    extend(json!({
        "terminal.cwd": {
            "category": "workspace",
            "type": "string",
            "label": "Working Directory"
        },
        "code_execution.mode": {
            "category": "workspace",
            "type": "select",
            "options": ["auto", "local", "sandbox", "disabled"],
            "label": "Code Execution Mode"
        },
        "terminal.persistent_shell": {
            "category": "workspace",
            "type": "boolean",
            "label": "Persistent Shell"
        },
        "terminal.env_passthrough": {
            "category": "workspace",
            "type": "boolean",
            "label": "Env Passthrough"
        },
        "approvals.mode": {
            "category": "safety",
            "type": "select",
            "options": ["smart", "always", "never"],
            "label": "Approval Mode"
        },
        "approvals.timeout": {
            "category": "safety",
            "type": "number",
            "label": "Approval Timeout (s)"
        },
        "approvals.mcp_reload_confirm": {
            "category": "safety",
            "type": "boolean",
            "label": "Confirm MCP Reload"
        },
        "command_allowlist": {
            "category": "safety",
            "type": "string",
            "label": "Command Allowlist"
        },
        "security.redact_secrets": {
            "category": "safety",
            "type": "boolean",
            "label": "Redact Secrets"
        },
        "security.allow_private_urls": {
            "category": "safety",
            "type": "boolean",
            "label": "Allow Private URLs"
        },
        "browser.allow_private_urls": {
            "category": "safety",
            "type": "boolean",
            "label": "Browser Allow Private URLs"
        },
        "browser.auto_local_for_private_urls": {
            "category": "safety",
            "type": "boolean",
            "label": "Browser Auto-Local for Private URLs"
        },
        "checkpoints.enabled": {
            "category": "safety",
            "type": "boolean",
            "label": "Enable Checkpoints"
        },
        "checkpoints.max_snapshots": {
            "category": "safety",
            "type": "number",
            "label": "Max Snapshots"
        },
        "updates.non_interactive_local_changes": {
            "category": "safety",
            "type": "select",
            "options": ["stash", "abort", "overwrite"],
            "label": "Update Local Changes Policy"
        }
    }));

    extend(json!({
        "delegation.model": {
            "category": "delegation",
            "type": "string",
            "label": "Delegation Model"
        },
        "delegation.provider": {
            "category": "delegation",
            "type": "string",
            "label": "Delegation Provider"
        },
        "delegation.base_url": {
            "category": "delegation",
            "type": "string",
            "label": "Delegation Base URL"
        },
        "delegation.api_key": {
            "category": "delegation",
            "type": "password",
            "label": "Delegation API Key"
        },
        "delegation.api_mode": {
            "category": "delegation",
            "type": "select",
            "options": ["", "chat_completions", "responses", "anthropic_messages"],
            "label": "Delegation API Mode"
        },
        "delegation.inherit_mcp_toolsets": {
            "category": "delegation",
            "type": "boolean",
            "label": "Inherit MCP Toolsets"
        },
        "delegation.max_iterations": {
            "category": "delegation",
            "type": "number",
            "label": "Max Iterations"
        },
        "delegation.max_summary_chars": {
            "category": "delegation",
            "type": "number",
            "label": "Max Summary Characters"
        },
        "delegation.child_timeout_seconds": {
            "category": "delegation",
            "type": "number",
            "label": "Child Timeout (s)"
        },
        "delegation.reasoning_effort": {
            "category": "delegation",
            "type": "select",
            "options": ["", "low", "medium", "high"],
            "label": "Reasoning Effort"
        },
        "delegation.max_concurrent_children": {
            "category": "delegation",
            "type": "number",
            "label": "Max Concurrent Subagents"
        },
        "delegation.max_spawn_depth": {
            "category": "delegation",
            "type": "number",
            "label": "Max Spawn Depth"
        },
        "delegation.orchestrator_enabled": {
            "category": "delegation",
            "type": "boolean",
            "label": "Orchestrator Enabled"
        },
        "delegation.subagent_auto_approve": {
            "category": "delegation",
            "type": "boolean",
            "label": "Subagent Auto-Approve"
        }
    }));

    extend(json!({
        "context.engine": {
            "category": "memory",
            "type": "select",
            "options": ["default", "compact", "rolling"],
            "label": "Context Engine"
        },
        "compression.enabled": {
            "category": "memory",
            "type": "boolean",
            "label": "Enable Compression"
        },
        "compression.threshold": {
            "category": "memory",
            "type": "number",
            "label": "Compression Threshold"
        },
        "compression.target_ratio": {
            "category": "memory",
            "type": "number",
            "label": "Compression Target Ratio"
        },
        "compression.protect_last_n": {
            "category": "memory",
            "type": "number",
            "label": "Protect Last N Messages"
        },
        "memory.memory_enabled": {
            "category": "memory",
            "type": "boolean",
            "label": "Enable Memory"
        },
        "memory.user_profile_enabled": {
            "category": "memory",
            "type": "boolean",
            "label": "Enable User Profile"
        },
        "memory.write_approval": {
            "category": "memory",
            "type": "boolean",
            "label": "Require Write Approval"
        },
        "memory.global_char_limit": {
            "category": "memory",
            "type": "number",
            "label": "Global Memory Char Limit"
        },
        "memory.agent_char_limit": {
            "category": "memory",
            "type": "number",
            "label": "Agent Memory Char Limit"
        },
        "memory.user_char_limit": {
            "category": "memory",
            "type": "number",
            "label": "User Profile Char Limit"
        },
        "memory.status_char_limit": {
            "category": "memory",
            "type": "number",
            "label": "Status Char Limit"
        },
        "memory.conductor_status_char_limit": {
            "category": "memory",
            "type": "number",
            "label": "Conductor Status Char Limit"
        },
        "memory.squeeze_pressure": {
            "category": "memory",
            "type": "number",
            "label": "Memory Squeeze Pressure"
        },
        "memory.nudge_interval": {
            "category": "memory",
            "type": "number",
            "label": "Memory Nudge Interval"
        },
        "memory.provider": {
            "category": "memory",
            "type": "string",
            "label": "Memory Provider"
        }
    }));

    extend(json!({
        "terminal.backend": {
            "category": "advanced",
            "type": "select",
            "options": ["local", "docker", "singularity", "modal", "daytona"],
            "label": "Terminal Backend"
        },
        "terminal.timeout": {
            "category": "advanced",
            "type": "number",
            "label": "Terminal Timeout (s)"
        },
        "terminal.docker_image": {
            "category": "advanced",
            "type": "string",
            "label": "Docker Image"
        },
        "terminal.singularity_image": {
            "category": "advanced",
            "type": "string",
            "label": "Singularity Image"
        },
        "terminal.modal_image": {
            "category": "advanced",
            "type": "string",
            "label": "Modal Image"
        },
        "terminal.daytona_image": {
            "category": "advanced",
            "type": "string",
            "label": "Daytona Image"
        },
        "toolsets": {
            "category": "advanced",
            "type": "string",
            "label": "Active Toolsets"
        },
        "agent.max_turns": {
            "category": "advanced",
            "type": "number",
            "label": "Max Agent Turns"
        },
        "agent.api_max_retries": {
            "category": "advanced",
            "type": "number",
            "label": "API Max Retries"
        },
        "agent.service_tier": {
            "category": "advanced",
            "type": "select",
            "options": ["", "auto", "default", "flex", "priority"],
            "label": "Service Tier"
        },
        "agent.tool_use_enforcement": {
            "category": "advanced",
            "type": "select",
            "options": ["auto", "strict", "off"],
            "label": "Tool Use Enforcement"
        },
        "file_read_max_chars": {
            "category": "advanced",
            "type": "number",
            "label": "File Read Max Chars"
        },
        "tool_output.max_bytes": {
            "category": "advanced",
            "type": "number",
            "label": "Tool Output Max Bytes"
        },
        "tool_output.max_lines": {
            "category": "advanced",
            "type": "number",
            "label": "Tool Output Max Lines"
        },
        "tool_output.max_line_length": {
            "category": "advanced",
            "type": "number",
            "label": "Tool Output Max Line Length"
        }
    }));

    json!({
        "category_order": ["model", "chat", "voice", "memory", "safety", "workspace", "advanced"],
        "fields": fields
    })
}

/// Parses legacy CLI-style model switch strings like
/// `"deepseek-v4.1-flash --provider custom:magpie --session"`
/// into `(model, optional_provider)`.
pub(crate) fn parse_model_switch_value(raw: &str) -> (String, Option<String>) {
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    let mut model_parts: Vec<&str> = Vec::new();
    let mut provider: Option<String> = None;
    let mut i = 0;
    while i < tokens.len() {
        let tok = tokens[i];
        if tok == "--session" || tok == "--persist" {
            i += 1;
            continue;
        }
        if tok == "--provider" {
            if let Some(next) = tokens.get(i + 1) {
                let trimmed = next.trim();
                if !trimmed.is_empty() {
                    provider = Some(trimmed.to_string());
                }
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if let Some(val) = tok.strip_prefix("--provider=") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                provider = Some(trimmed.to_string());
            }
            i += 1;
            continue;
        }
        model_parts.push(tok);
        i += 1;
    }
    (model_parts.join(" "), provider)
}

fn active_model_and_provider(state: &GatewayState) -> (String, String, Option<u64>) {
    let cfg = load_structured_config(state);
    let raw_model = cfg
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or_default();
    let (model, parsed_provider) = parse_model_switch_value(raw_model);
    let cfg_provider = cfg
        .get("provider")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let default_provider = state.default_provider_id();
    let provider = parsed_provider
        .or(cfg_provider)
        .or(default_provider)
        .unwrap_or_default();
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
            let cfg = load_structured_config(state);
            let mut providers: Vec<Value> = state
                .list_provider_ids()
                .into_iter()
                .filter(|id| !id.starts_with("custom:"))
                .map(|id| {
                    json!({
                        "slug": id,
                        "name": id,
                        "models": [],
                        "authenticated": true,
                        "selectable": true,
                        "is_current": id == provider,
                    })
                })
                .collect();
            if let Some(custom_list) = cfg.get("custom_providers").and_then(|v| v.as_array()) {
                for entry in custom_list {
                    let enabled = entry
                        .get("enabled")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(true);
                    if !enabled {
                        continue;
                    }
                    let id = entry
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    let name = entry
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(id)
                        .trim();
                    if id.is_empty() {
                        continue;
                    }
                    let slug = format!("custom:{id}");
                    let models = entry
                        .get("models")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    providers.push(json!({
                        "slug": slug,
                        "name": if name.is_empty() { id } else { name },
                        "models": models,
                        "authenticated": true,
                        "selectable": true,
                        "auth_type": "custom",
                        "is_user_defined": true,
                        "is_current": slug == provider,
                    }));
                }
            }
            Some((
                StatusCode::OK,
                json!({
                    "model": model,
                    "provider": provider,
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
            let payload: SetModelPayload = match parse_json(body, "model set") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let (parsed_model, parsed_provider) = parse_model_switch_value(&payload.model);
            let model = parsed_model.trim();
            if model.is_empty() {
                return Some(bad_request("model must not be empty"));
            }
            let mut patch = json!({ "model": model });
            let effective_provider = payload
                .provider
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or(parsed_provider);
            if let Some(ref prov) = effective_provider {
                patch["provider"] = json!(prov);
            }
            if let Some(ctx) = payload.context_length {
                patch["context_length"] = json!(ctx);
            }
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &patch);
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "model": model,
                        "provider": effective_provider.unwrap_or_default(),
                    }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/model/auxiliary") => {
            let cfg = load_structured_config(state);
            let saved = cfg
                .get("model_auxiliary")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let task_keys = [
                "vision",
                "web_extract",
                "compression",
                "skills_hub",
                "approval",
                "mcp",
                "title_generation",
                "curator",
            ];
            let saved_tasks = saved.get("tasks").and_then(|v| v.as_array());
            let tasks: Vec<Value> = task_keys
                .iter()
                .map(|key| {
                    if let Some(existing) = saved_tasks.and_then(|arr| {
                        arr.iter()
                            .find(|item| item.get("task").and_then(|v| v.as_str()) == Some(*key))
                    }) {
                        return existing.clone();
                    }
                    if let Some(obj) = saved.get(*key).and_then(|v| v.as_object()) {
                        let provider = obj
                            .get("provider")
                            .and_then(|v| v.as_str())
                            .unwrap_or("auto");
                        let model = obj.get("model").and_then(|v| v.as_str()).unwrap_or("");
                        return json!({ "task": key, "provider": provider, "model": model });
                    }
                    json!({ "task": key, "provider": "auto", "model": "" })
                })
                .collect();
            Some((StatusCode::OK, json!({ "tasks": tasks })))
        }
        (&Method::POST, "/api/model/auxiliary") | (&Method::PUT, "/api/model/auxiliary") => {
            let patch: Value = match parse_json(body, "auxiliary model") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &json!({ "model_auxiliary": patch }));
            match save_structured_config(state, &cfg) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true }))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/model/moa") => {
            let cfg = load_structured_config(state);
            let mut moa = cfg.get("model_moa").cloned().unwrap_or_else(|| json!({}));
            if let Some(obj) = moa.as_object_mut() {
                obj.entry("default_preset".to_string())
                    .or_insert_with(|| json!(""));
                obj.entry("active_preset".to_string())
                    .or_insert_with(|| json!(""));
                if !obj.get("presets").map(|v| v.is_object()).unwrap_or(false) {
                    obj.insert("presets".to_string(), json!({}));
                }
                obj.entry("enabled".to_string())
                    .or_insert_with(|| json!(false));
                obj.entry("max_tokens".to_string())
                    .or_insert_with(|| json!(0));
                obj.entry("aggregator_temperature".to_string())
                    .or_insert_with(|| json!(0.0));
                obj.entry("reference_temperature".to_string())
                    .or_insert_with(|| json!(0.0));
                obj.entry("aggregator".to_string())
                    .or_insert_with(|| json!({ "provider": "", "model": "" }));
                obj.entry("reference_models".to_string())
                    .or_insert_with(|| json!([]));
            } else {
                moa = json!({
                    "default_preset": "",
                    "active_preset": "",
                    "presets": {},
                    "enabled": false,
                    "max_tokens": 0,
                    "aggregator_temperature": 0.0,
                    "reference_temperature": 0.0,
                    "aggregator": { "provider": "", "model": "" },
                    "reference_models": []
                });
            }
            Some((StatusCode::OK, moa))
        }
        (&Method::POST, "/api/model/moa") | (&Method::PUT, "/api/model/moa") => {
            let patch: Value = match parse_json(body, "moa config") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let mut cfg = load_structured_config(state);
            deep_merge_json(&mut cfg, &json!({ "model_moa": patch }));
            match save_structured_config(state, &cfg) {
                Ok(()) => {
                    let saved = cfg.get("model_moa").cloned().unwrap_or_else(|| json!({}));
                    let mut resp = saved;
                    if let Some(obj) = resp.as_object_mut() {
                        obj.insert("ok".to_string(), json!(true));
                    }
                    Some((StatusCode::OK, resp))
                }
                Err(err) => Some(internal_error(err)),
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
        let (st, set) =
            dispatch_model_route(&Method::POST, "/api/model/set", &body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(set["ok"], true);

        let (st, info) =
            dispatch_model_route(&Method::GET, "/api/model/info", &[], &state).unwrap();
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
        assert!(schema["fields"].is_object());
        assert!(schema["fields"]["stt.enabled"].is_object());
        assert!(schema["fields"]["tts.provider"].is_object());

        // Legacy CLI-style flags must never leak into stored model id.
        let cli_body = serde_json::to_vec(&json!({
            "model": "deepseek-v4.1-flash --provider custom:magpie --session"
        }))
        .unwrap();
        let (st, cli_set) =
            dispatch_model_route(&Method::POST, "/api/model/set", &cli_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cli_set["model"], "deepseek-v4.1-flash");
        assert_eq!(cli_set["provider"], "custom:magpie");

        let (st, cli_info) =
            dispatch_model_route(&Method::GET, "/api/model/info", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cli_info["model"], "deepseek-v4.1-flash");
        assert_eq!(cli_info["provider"], "custom:magpie");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
