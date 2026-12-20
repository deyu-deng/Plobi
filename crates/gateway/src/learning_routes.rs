use crate::http_util::{bad_request, internal_error, not_found, parse_json};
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
    #[serde(default)]
    identifier: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    name: String,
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

fn copy_skill_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = std::fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(name_str.as_ref(), "__pycache__" | ".git" | "node_modules") {
            continue;
        }
        let child_src = entry.path();
        let child_dst = dst.join(&name);
        if child_src.is_dir() {
            copy_skill_dir_recursive(&child_src, &child_dst)?;
        } else if child_src.is_file() {
            std::fs::copy(&child_src, &child_dst).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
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
                return Some(bad_request("missing id query parameter"));
            };
            let Some((kind, target, _)) = resolve_learning_node_path(state, id) else {
                return Some(bad_request("invalid learning node id"));
            };
            if !target.is_file() {
                return Some(not_found(format!("learning node '{id}' not found")));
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
                Err(err) => internal_error(err.to_string()),
            })
        }
        (&Method::PUT, "/api/learning/node") => {
            let payload: LearningNodeWritePayload = match parse_json(body, "learning node payload") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let Some((_, target, _)) = resolve_learning_node_path(state, payload.id.trim()) else {
                return Some(bad_request("invalid learning node id"));
            };
            if let Some(parent) = target.parent() {
                if let Err(err) = std::fs::create_dir_all(parent) {
                    return Some(internal_error(err.to_string()));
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
                    Err(err) => internal_error(err),
                },
            )
        }
        (&Method::DELETE, "/api/learning/node") => {
            let payload: LearningNodeDeletePayload = match parse_json(body, "learning node delete") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let Some((_, target, is_skill_dir)) = resolve_learning_node_path(state, payload.id.trim()) else {
                return Some(bad_request("invalid learning node id"));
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
                return Some(bad_request("invalid skill identifier"));
            }
            let skill_md = plobi_home_for_state(state)
                .join("skills")
                .join(&raw)
                .join("SKILL.md");
            if !skill_md.is_file() {
                return Some(not_found(format!("skill '{raw}' not found locally")));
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
                Err(err) => internal_error(err.to_string()),
            })
        }
        (&Method::GET, "/api/skills/hub/scan") => {
            let raw = query_map
                .get("identifier")
                .map(|s| percent_decode_segment(s))
                .unwrap_or_default();
            if !is_safe_segment(&raw) {
                return Some(bad_request("invalid skill identifier"));
            }
            let skill_md = plobi_home_for_state(state)
                .join("skills")
                .join(&raw)
                .join("SKILL.md");
            if !skill_md.is_file() {
                return Some(not_found(format!("skill '{raw}' not found locally")));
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
                Err(err) => internal_error(err.to_string()),
            })
        }
        (&Method::POST, "/api/skills/hub/uninstall") => {
            let payload: SkillUninstallPayload = match parse_json(body, "skill uninstall") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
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
            let payload: SkillInstallPayload = match parse_json(body, "skill install") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let raw_src = if !payload.path.trim().is_empty() {
                payload.path.trim()
            } else if !payload.source.trim().is_empty() {
                payload.source.trim()
            } else {
                payload.identifier.trim()
            };
            if raw_src.is_empty() {
                return Some(bad_request(
                    "missing local skill directory 'path' or 'identifier'",
                ));
            }
            if raw_src.starts_with("http://") || raw_src.starts_with("https://") {
                return Some((
                    StatusCode::NOT_IMPLEMENTED,
                    json!({
                        "ok": false,
                        "supported": false,
                        "message": format!("Remote hub install for '{raw_src}' is not yet enabled in Rust engine."),
                    }),
                ));
            }

            let src_dir = PathBuf::from(raw_src);
            if src_dir.is_dir() {
                if !src_dir.join("SKILL.md").is_file() {
                    return Some(bad_request(
                        "local skill directory must contain SKILL.md",
                    ));
                }
                let fallback_name = src_dir
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .trim();
                let target_name = if !payload.name.trim().is_empty() {
                    payload.name.trim()
                } else {
                    fallback_name
                };
                if !is_safe_segment(target_name) {
                    return Some(bad_request("invalid skill name"));
                }
                let dest_dir = plobi_home_for_state(state).join("skills").join(target_name);
                if let (Ok(canon_src), Ok(canon_dst)) = (
                    std::fs::canonicalize(&src_dir),
                    std::fs::canonicalize(&dest_dir),
                ) {
                    if canon_src == canon_dst {
                        return Some((
                            StatusCode::OK,
                            json!({
                                "ok": true,
                                "name": target_name,
                                "installed_path": dest_dir.display().to_string(),
                                "source": "local",
                                "message": format!("Skill '{target_name}' is already installed."),
                            }),
                        ));
                    }
                }
                if dest_dir.exists() {
                    if let Err(err) = std::fs::remove_dir_all(&dest_dir) {
                        return Some(internal_error(err.to_string()));
                    }
                }
                if let Err(err) = copy_skill_dir_recursive(&src_dir, &dest_dir) {
                    return Some(internal_error(err));
                }
                return Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "name": target_name,
                        "installed_path": dest_dir.display().to_string(),
                        "source": "local",
                        "message": format!("Installed local skill '{target_name}'."),
                    }),
                ));
            }

            if raw_src.starts_with('/')
                || raw_src.starts_with("./")
                || raw_src.starts_with("../")
                || raw_src.starts_with("~/")
            {
                return Some(bad_request(format!(
                    "local skill directory not found: '{raw_src}'"
                )));
            }

            Some((
                StatusCode::NOT_IMPLEMENTED,
                json!({
                    "ok": false,
                    "supported": false,
                    "message": format!("Remote hub install for '{raw_src}' is not yet enabled in Rust engine."),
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
