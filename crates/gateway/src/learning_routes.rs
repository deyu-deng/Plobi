use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Deserialize)]
struct LearningNodeWritePayload {
    id: String,
    content: String,
}

#[derive(Deserialize)]
struct LearningNodeDeletePayload {
    id: String,
}

#[derive(Deserialize)]
struct SkillUninstallPayload {
    name: String,
}

#[derive(Deserialize)]
struct SkillInstallPayload {
    identifier: String,
}

fn is_safe_segment(raw: &str) -> bool {
    !raw.is_empty()
        && !raw.contains('/')
        && !raw.contains('\\')
        && !raw.contains("..")
        && !raw.starts_with('.')
        && raw.len() <= 128
}

/// Resolves a learning graph node ID (`memory:<stem>` or `skill:<name>`) to a safe path
/// strictly inside `<plobi_home>/{memories,skills}`.
fn resolve_learning_node_path(state: &GatewayState, node_id: &str) -> Option<(String, PathBuf, bool)> {
    let home = plobi_home_for_state(state);
    if let Some(stem) = node_id.strip_prefix("memory:") {
        if !is_safe_segment(stem) {
            return None;
        }
        let filename = if stem.ends_with(".md") {
            stem.to_string()
        } else {
            format!("{stem}.md")
        };
        return Some(("memory".to_string(), home.join("memories").join(filename), false));
    }
    if let Some(name) = node_id.strip_prefix("skill:") {
        if !is_safe_segment(name) {
            return None;
        }
        return Some((
            "skill".to_string(),
            home.join("skills").join(name).join("SKILL.md"),
            true,
        ));
    }
    None
}

fn scan_skill_text(content: &str) -> Vec<Value> {
    let checks: &[(&str, &str, &str)] = &[
        ("curl | sh", "pipe-to-shell", "high"),
        ("wget | sh", "pipe-to-shell", "high"),
        ("rm -rf /", "destructive-delete", "high"),
        ("sudo ", "privilege-escalation", "medium"),
        ("base64 -d", "encoded-exec", "medium"),
    ];
    let lower = content.to_ascii_lowercase();
    let mut findings = Vec::new();
    for (needle, rule, severity) in checks {
        if lower.contains(needle) {
            findings.push(json!({
                "rule": rule,
                "severity": severity,
                "pattern": needle,
            }));
        }
    }
    findings
}

/// Handles `/api/learning/node` CRUD and local `/api/skills/hub/{preview,scan,install,uninstall,update}`.
pub fn dispatch_learning_route(
    method: &Method,
    path: &str,
    query_map: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/learning/node") => {
            let Some(id) = query_map.get("id").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "missing id query parameter" }),
                ));
            };
            let Some((kind, target, _)) = resolve_learning_node_path(state, id) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid learning node id" }),
                ));
            };
            if !target.is_file() {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("learning node '{id}' not found") }),
                ));
            }
            Some(match std::fs::read_to_string(&target) {
                Ok(content) => (
                    StatusCode::OK,
                    json!({
                        "id": id,
                        "kind": kind,
                        "path": target.display().to_string(),
                        "content": content,
                    }),
                ),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                ),
            })
        }
        (&Method::PUT, "/api/learning/node") => {
            let Ok(payload) = serde_json::from_slice::<LearningNodeWritePayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid learning node payload json" }),
                ));
            };
            let Some((_, target, _)) = resolve_learning_node_path(state, payload.id.trim()) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid learning node id" }),
                ));
            };
            if let Some(parent) = target.parent() {
                if let Err(err) = std::fs::create_dir_all(parent) {
                    return Some((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({ "error": err.to_string() }),
                    ));
                }
            }
            Some(
                match plobi_fs::write_buffer_atomic(
                    target.to_string_lossy().to_string(),
                    payload.content.as_bytes(),
                ) {
                    Ok(_) => (
                        StatusCode::OK,
                        json!({ "ok": true, "message": "Saved node." }),
                    ),
                    Err(err) => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({ "error": err }),
                    ),
                },
            )
        }
        (&Method::DELETE, "/api/learning/node") => {
            let Ok(payload) = serde_json::from_slice::<LearningNodeDeletePayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid learning node delete json" }),
                ));
            };
            let Some((_, target, is_skill_dir)) = resolve_learning_node_path(state, payload.id.trim()) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid learning node id" }),
                ));
            };
            let res = if is_skill_dir {
                match target.parent() {
                    Some(dir) if dir.is_dir() => std::fs::remove_dir_all(dir),
                    _ => {
                        return Some((
                            StatusCode::NOT_FOUND,
                            json!({ "ok": false, "message": "Node not found." }),
                        ))
                    }
                }
            } else if target.is_file() {
                std::fs::remove_file(&target)
            } else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "ok": false, "message": "Node not found." }),
                ));
            };
            Some(match res {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "message": "Deleted node." }),
                ),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "ok": false, "message": err.to_string() }),
                ),
            })
        }
        (&Method::GET, "/api/skills/hub/preview") => {
            let raw = query_map
                .get("identifier")
                .map(|s| percent_decode_segment(s))
                .unwrap_or_default();
            if !is_safe_segment(&raw) {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid skill identifier" }),
                ));
            }
            let skill_md = plobi_home_for_state(state)
                .join("skills")
                .join(&raw)
                .join("SKILL.md");
            if !skill_md.is_file() {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("skill '{raw}' not found locally") }),
                ));
            }
            Some(match std::fs::read_to_string(&skill_md) {
                Ok(content) => (
                    StatusCode::OK,
                    json!({
                        "identifier": raw,
                        "content": content,
                        "source": "local",
                    }),
                ),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                ),
            })
        }
        (&Method::GET, "/api/skills/hub/scan") => {
            let raw = query_map
                .get("identifier")
                .map(|s| percent_decode_segment(s))
                .unwrap_or_default();
            if !is_safe_segment(&raw) {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid skill identifier" }),
                ));
            }
            let skill_md = plobi_home_for_state(state)
                .join("skills")
                .join(&raw)
                .join("SKILL.md");
            if !skill_md.is_file() {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("skill '{raw}' not found locally") }),
                ));
            }
            Some(match std::fs::read_to_string(&skill_md) {
                Ok(content) => {
                    let findings = scan_skill_text(&content);
                    let ok = findings.is_empty();
                    (
                        StatusCode::OK,
                        json!({
                            "identifier": raw,
                            "ok": ok,
                            "safe": ok,
                            "findings": findings,
                        }),
                    )
                }
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": err.to_string() }),
                ),
            })
        }
        (&Method::POST, "/api/skills/hub/uninstall") => {
            let Ok(payload) = serde_json::from_slice::<SkillUninstallPayload>(body) else {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "invalid skill uninstall json" }),
                ));
            };
            let name = payload.name.trim();
            if !is_safe_segment(name) {
                return Some((
                    StatusCode::BAD_REQUEST,
                    json!({ "ok": false, "message": "Invalid skill name." }),
                ));
            }
            let dir = plobi_home_for_state(state).join("skills").join(name);
            if !dir.is_dir() {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({ "ok": false, "message": format!("Skill '{name}' not found.") }),
                ));
            }
            Some(match std::fs::remove_dir_all(&dir) {
                Ok(()) => (
                    StatusCode::OK,
                    json!({ "ok": true, "message": format!("Uninstalled '{name}'.") }),
                ),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "ok": false, "message": err.to_string() }),
                ),
            })
        }
        (&Method::POST, "/api/skills/hub/install") => {
            let identifier = serde_json::from_slice::<SkillInstallPayload>(body)
                .map(|p| p.identifier)
                .unwrap_or_default();
            Some((
                StatusCode::NOT_IMPLEMENTED,
                json!({
                    "ok": false,
                    "message": format!("Remote hub install for '{identifier}' is not yet enabled in Rust engine."),
                }),
            ))
        }
        (&Method::POST, "/api/skills/hub/update") => Some((
            StatusCode::OK,
            json!({
                "ok": true,
                "message": "Local skills index is up to date (remote hub sync not enabled in Rust engine).",
            }),
        )),
        _ => None,
    }
}

#[cfg(test)]
#[path = "learning_tests.rs"]
mod tests;
