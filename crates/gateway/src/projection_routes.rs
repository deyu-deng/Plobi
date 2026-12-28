//! Host-owned unified projection & drift detection for guest Skills, MCP servers,
//! and project/global `AGENTS.md` instructions.
//!
//! Strictly host/plugin decoupled: the host never hardcodes vendor config paths
//! or formats. Each guest plugin declares its own `projection` block in
//! `plugin.json` / `manifest.json`, and this module computes honest drift state
//! (`in_sync` | `conflict` | `missing` | `skipped`) and renders canonical state.

use crate::http_util::{internal_error, parse_json};
use crate::plugin_routes::{disabled_plugins_from_config, discover_for_state};
use crate::routes::GatewayState;
use crate::settings_routes::{load_structured_config, plobi_home_for_state};
use hyper::{Method, StatusCode};
use plobi_mcp::{McpServerConfig, McpTransport};
use plobi_plugin::{GuestProjectionManifest, PluginRuntime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const SNAPSHOT_FILE: &str = "projection_state.json";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatus {
    InSync,
    Conflict,
    Missing,
    Skipped,
}

impl SyncStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InSync => "in_sync",
            Self::Conflict => "conflict",
            Self::Missing => "missing",
            Self::Skipped => "skipped",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ProjectionSnapshot {
    /// `plugin_slug -> (target_kind -> last_synced_digest)`
    #[serde(default)]
    digests: BTreeMap<String, BTreeMap<String, String>>,
}

#[derive(Debug, Deserialize, Default)]
struct SyncPayload {
    #[serde(default)]
    plugin: Option<String>,
    #[serde(default)]
    targets: Option<Vec<String>>,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    strategy: Option<String>,
}

fn snapshot_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join(SNAPSHOT_FILE)
}

fn load_snapshot(state: &GatewayState) -> ProjectionSnapshot {
    let Ok(raw) = std::fs::read_to_string(snapshot_path(state)) else {
        return ProjectionSnapshot::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_snapshot(state: &GatewayState, snap: &ProjectionSnapshot) -> Result<(), String> {
    let path = snapshot_path(state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_string_pretty(snap).map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| e.to_string())
}

/// Deterministic FNV-1a 64-bit hex digest — zero extra crate deps.
fn content_digest(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("fnv1a:{hash:016x}")
}

fn expand_home(raw: &str, home_override: Option<&Path>) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let base = home_override
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("."));
        return base.join(rest);
    }
    PathBuf::from(trimmed)
}

fn guest_plugin_slug(dir_name: &str, manifest_name: &str) -> String {
    if let Some(rest) = dir_name.strip_prefix("guest-") {
        if !rest.trim().is_empty() {
            return rest.trim().to_string();
        }
    }
    manifest_name
        .strip_suffix("-guest")
        .unwrap_or(manifest_name)
        .trim()
        .to_string()
}

fn canonical_mcp_servers(state: &GatewayState) -> Vec<McpServerConfig> {
    state
        .mcp
        .list_servers()
        .into_iter()
        .filter(|s| s.enabled)
        .collect()
}

fn render_mcp_json(servers: &[McpServerConfig], root_key: &str) -> String {
    let mut map = Map::new();
    for srv in servers {
        let entry = match &srv.transport {
            McpTransport::Stdio { command, args, env } => {
                let mut obj = Map::new();
                obj.insert("command".into(), json!(command));
                obj.insert("args".into(), json!(args));
                if !env.is_empty() {
                    obj.insert("env".into(), json!(env));
                }
                Value::Object(obj)
            }
            McpTransport::StreamableHttp { url, headers } => {
                let mut obj = Map::new();
                obj.insert("url".into(), json!(url));
                if !headers.is_empty() {
                    obj.insert("headers".into(), json!(headers));
                }
                Value::Object(obj)
            }
        };
        map.insert(srv.name.clone(), entry);
    }
    let mut root = Map::new();
    root.insert(root_key.to_string(), Value::Object(map));
    serde_json::to_string_pretty(&Value::Object(root)).unwrap_or_else(|_| "{}".to_string()) + "\n"
}

fn toml_quote(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| format!("\"{s}\""))
}

fn render_mcp_toml(servers: &[McpServerConfig], root_key: &str) -> String {
    let mut out = String::new();
    out.push_str("# Managed by Plobi unified projection — edit canonical MCP registry in Plobi.\n");
    for srv in servers {
        if !out.is_empty() {
            out.push('\n');
        }
        let safe_name = if srv
            .name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            srv.name.clone()
        } else {
            toml_quote(&srv.name)
        };
        out.push_str(&format!("[{root_key}.{safe_name}]\n"));
        match &srv.transport {
            McpTransport::Stdio { command, args, env } => {
                out.push_str(&format!("command = {}\n", toml_quote(command)));
                let rendered_args: Vec<String> = args.iter().map(|a| toml_quote(a)).collect();
                out.push_str(&format!("args = [{}]\n", rendered_args.join(", ")));
                if !env.is_empty() {
                    out.push_str(&format!("\n[{root_key}.{safe_name}.env]\n"));
                    for (k, v) in env {
                        out.push_str(&format!("{k} = {}\n", toml_quote(v)));
                    }
                }
            }
            McpTransport::StreamableHttp { url, headers } => {
                out.push_str(&format!("url = {}\n", toml_quote(url)));
                if !headers.is_empty() {
                    out.push_str(&format!("\n[{root_key}.{safe_name}.headers]\n"));
                    for (k, v) in headers {
                        out.push_str(&format!("{k} = {}\n", toml_quote(v)));
                    }
                }
            }
        }
    }
    out
}

fn dir_digest(dir: &Path) -> Option<String> {
    if !dir.exists() {
        return None;
    }
    let mut entries = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else {
        return None;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_file() {
            let bytes = std::fs::read(&path).unwrap_or_default();
            entries.push(format!("f:{name}:{}", content_digest(&bytes)));
        } else if path.is_dir() {
            let sub = dir_digest(&path).unwrap_or_default();
            entries.push(format!("d:{name}:{sub}"));
        }
    }
    entries.sort();
    Some(content_digest(entries.join("\n").as_bytes()))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            std::fs::copy(&src_path, &dst_path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn declared_projection_targets(
    state: &GatewayState,
) -> Vec<(String, String, bool, GuestProjectionManifest)> {
    let cfg = load_structured_config(state);
    let disabled = disabled_plugins_from_config(&cfg);
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();

    for entry in discover_for_state(state) {
        let Some(proj) = entry.manifest.projection.clone() else {
            continue;
        };
        let is_guest = entry.manifest.resolved_runtime() == PluginRuntime::AcpGuest
            || entry.manifest.kind == "guest-surface";
        if !is_guest
            && proj.skills_dir.is_none()
            && proj.mcp_config_path.is_none()
            && proj.instructions_path.is_none()
        {
            continue;
        }
        let slug = guest_plugin_slug(&entry.dir_name, &entry.manifest.name);
        if slug.is_empty() || !seen.insert(slug.to_ascii_lowercase()) {
            continue;
        }
        let enabled =
            !disabled.contains(&entry.manifest.name) && !disabled.contains(&entry.dir_name);
        let label = if entry.manifest.display_name.trim().is_empty() {
            slug.clone()
        } else {
            entry.manifest.display_name.clone()
        };
        out.push((slug, label, enabled, proj));
    }
    out
}

fn check_file_status(
    source_bytes: Option<&[u8]>,
    target_path: &Path,
) -> (SyncStatus, Option<String>, Option<String>, String) {
    let Some(src) = source_bytes else {
        return (
            SyncStatus::Skipped,
            None,
            None,
            "canonical_source_absent".to_string(),
        );
    };
    let expected = content_digest(src);
    if !target_path.exists() {
        return (
            SyncStatus::Missing,
            Some(expected),
            None,
            "target_not_created".to_string(),
        );
    }
    let Ok(existing) = std::fs::read(target_path) else {
        return (
            SyncStatus::Conflict,
            Some(expected),
            None,
            "target_unreadable".to_string(),
        );
    };
    let actual = content_digest(&existing);
    if actual == expected {
        (
            SyncStatus::InSync,
            Some(expected),
            Some(actual),
            String::new(),
        )
    } else {
        (
            SyncStatus::Conflict,
            Some(expected),
            Some(actual),
            "target_modified_externally".to_string(),
        )
    }
}

fn check_skills_status(
    canonical_skills: &Path,
    target_dir: &Path,
) -> (SyncStatus, Option<String>, Option<String>, String) {
    if !canonical_skills.exists() {
        return (
            SyncStatus::Skipped,
            None,
            None,
            "canonical_skills_absent".to_string(),
        );
    }
    let expected = dir_digest(canonical_skills);
    if let Ok(meta) = std::fs::symlink_metadata(target_dir) {
        if meta.file_type().is_symlink() {
            let points_to = std::fs::read_link(target_dir).ok();
            if points_to.as_deref() == Some(canonical_skills) {
                return (
                    SyncStatus::InSync,
                    expected.clone(),
                    expected,
                    "symlink".to_string(),
                );
            }
            return (
                SyncStatus::Conflict,
                expected,
                None,
                "symlink_points_elsewhere".to_string(),
            );
        }
    }
    if !target_dir.exists() {
        return (
            SyncStatus::Missing,
            expected,
            None,
            "target_not_created".to_string(),
        );
    }
    let actual = dir_digest(target_dir);
    if actual == expected {
        (SyncStatus::InSync, expected, actual, "copy".to_string())
    } else {
        (
            SyncStatus::Conflict,
            expected,
            actual,
            "target_modified_externally".to_string(),
        )
    }
}

/// Computes the drift board for all guest plugins declaring `projection`.
pub fn compute_projection_status(state: &GatewayState) -> Value {
    let home = plobi_home_for_state(state);
    let canonical_skills = home.join("skills");
    let canonical_instructions = home.join("AGENTS.md");
    let instructions_bytes = std::fs::read(&canonical_instructions).ok();
    let mcp_servers = canonical_mcp_servers(state);
    let snapshot = load_snapshot(state);

    let mut plugins_out = Vec::new();
    let mut in_sync_count = 0usize;
    let mut conflict_count = 0usize;
    let mut missing_count = 0usize;

    let tally = |st: SyncStatus, ok: &mut usize, cf: &mut usize, ms: &mut usize| match st {
        SyncStatus::InSync => *ok += 1,
        SyncStatus::Conflict => *cf += 1,
        SyncStatus::Missing => *ms += 1,
        SyncStatus::Skipped => {}
    };

    for (slug, label, enabled, proj) in declared_projection_targets(state) {
        let mut items = Vec::new();
        let saved = snapshot.digests.get(&slug);

        if let Some(ref raw_skills) = proj.skills_dir {
            let target = expand_home(raw_skills, None);
            let strategy = proj
                .skills_strategy
                .as_deref()
                .unwrap_or("symlink")
                .to_string();
            let (status, expected, actual, detail) =
                check_skills_status(&canonical_skills, &target);
            tally(
                status,
                &mut in_sync_count,
                &mut conflict_count,
                &mut missing_count,
            );
            items.push(json!({
                "kind": "skills",
                "target_path": target.display().to_string(),
                "strategy": strategy,
                "status": status.as_str(),
                "detail": detail,
                "expected_digest": expected,
                "actual_digest": actual,
                "last_synced_digest": saved.and_then(|m| m.get("skills")),
            }));
        }

        if let Some(ref raw_mcp) = proj.mcp_config_path {
            let target = expand_home(raw_mcp, None);
            let fmt = proj
                .mcp_format
                .as_deref()
                .unwrap_or("json")
                .to_ascii_lowercase();
            let root_key = proj.mcp_root_key.clone().unwrap_or_else(|| {
                if fmt == "toml" {
                    "mcp_servers".to_string()
                } else {
                    "mcpServers".to_string()
                }
            });
            let rendered = if fmt == "toml" {
                render_mcp_toml(&mcp_servers, &root_key)
            } else {
                render_mcp_json(&mcp_servers, &root_key)
            };
            let (status, expected, actual, detail) =
                check_file_status(Some(rendered.as_bytes()), &target);
            tally(
                status,
                &mut in_sync_count,
                &mut conflict_count,
                &mut missing_count,
            );
            items.push(json!({
                "kind": "mcp",
                "target_path": target.display().to_string(),
                "format": fmt,
                "root_key": root_key,
                "server_count": mcp_servers.len(),
                "status": status.as_str(),
                "detail": detail,
                "expected_digest": expected,
                "actual_digest": actual,
                "last_synced_digest": saved.and_then(|m| m.get("mcp")),
            }));
        }

        if let Some(ref raw_inst) = proj.instructions_path {
            let target = expand_home(raw_inst, None);
            let (status, expected, actual, detail) =
                check_file_status(instructions_bytes.as_deref(), &target);
            tally(
                status,
                &mut in_sync_count,
                &mut conflict_count,
                &mut missing_count,
            );
            items.push(json!({
                "kind": "instructions",
                "target_path": target.display().to_string(),
                "status": status.as_str(),
                "detail": detail,
                "expected_digest": expected,
                "actual_digest": actual,
                "last_synced_digest": saved.and_then(|m| m.get("instructions")),
            }));
        }

        plugins_out.push(json!({
            "plugin": slug,
            "label": label,
            "enabled": enabled,
            "items": items,
        }));
    }

    json!({
        "ok": true,
        "canonical_root": home.display().to_string(),
        "mcp_server_count": mcp_servers.len(),
        "summary": {
            "in_sync": in_sync_count,
            "conflict": conflict_count,
            "missing": missing_count,
        },
        "plugins": plugins_out,
    })
}

fn apply_skills_sync(
    canonical_skills: &Path,
    target: &Path,
    strategy: &str,
    force: bool,
) -> (SyncStatus, Option<String>, String) {
    let (current, expected, _, detail) = check_skills_status(canonical_skills, target);
    if current == SyncStatus::Skipped {
        return (SyncStatus::Skipped, None, detail);
    }
    if current == SyncStatus::InSync {
        return (SyncStatus::InSync, expected, "already_in_sync".to_string());
    }
    if current == SyncStatus::Conflict && !force {
        return (
            SyncStatus::Conflict,
            expected,
            "conflict_requires_force".to_string(),
        );
    }
    if let Some(parent) = target.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            return (SyncStatus::Conflict, expected, err.to_string());
        }
    }
    if target.exists() || std::fs::symlink_metadata(target).is_ok() {
        let meta = std::fs::symlink_metadata(target);
        let removed = if meta
            .map(|m| m.file_type().is_symlink() || m.is_file())
            .unwrap_or(false)
        {
            std::fs::remove_file(target)
        } else {
            std::fs::remove_dir_all(target)
        };
        if let Err(err) = removed {
            return (SyncStatus::Conflict, expected, err.to_string());
        }
    }
    let want_symlink = !strategy.eq_ignore_ascii_case("copy");
    if want_symlink {
        #[cfg(unix)]
        {
            if std::os::unix::fs::symlink(canonical_skills, target).is_ok() {
                return (SyncStatus::InSync, expected, "symlink".to_string());
            }
        }
    }
    match copy_dir_recursive(canonical_skills, target) {
        Ok(()) => (SyncStatus::InSync, expected, "copy".to_string()),
        Err(err) => (SyncStatus::Conflict, expected, err),
    }
}

fn apply_file_sync(
    content: Option<&[u8]>,
    target: &Path,
    force: bool,
) -> (SyncStatus, Option<String>, String) {
    let (current, expected, _, detail) = check_file_status(content, target);
    if current == SyncStatus::Skipped {
        return (SyncStatus::Skipped, None, detail);
    }
    if current == SyncStatus::InSync {
        return (SyncStatus::InSync, expected, "already_in_sync".to_string());
    }
    if current == SyncStatus::Conflict && !force {
        return (
            SyncStatus::Conflict,
            expected,
            "conflict_requires_force".to_string(),
        );
    }
    let Some(bytes) = content else {
        return (SyncStatus::Skipped, None, detail);
    };
    if let Some(parent) = target.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            return (SyncStatus::Conflict, expected, err.to_string());
        }
    }
    match std::fs::write(target, bytes) {
        Ok(()) => (SyncStatus::InSync, expected, "written".to_string()),
        Err(err) => (SyncStatus::Conflict, expected, err.to_string()),
    }
}

/// Handles:
/// - `GET /api/projections/status`
/// - `POST /api/projections/sync`
pub fn dispatch_projection_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/projections/status") => {
            Some((StatusCode::OK, compute_projection_status(state)))
        }
        (&Method::POST, "/api/projections/sync") => {
            let payload: SyncPayload = if body.is_empty() {
                SyncPayload::default()
            } else {
                match parse_json(body, "projection sync") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                }
            };
            let home = plobi_home_for_state(state);
            let canonical_skills = home.join("skills");
            let canonical_instructions = home.join("AGENTS.md");
            let instructions_bytes = std::fs::read(&canonical_instructions).ok();
            let mcp_servers = canonical_mcp_servers(state);
            let filter_plugin = payload
                .plugin
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase());
            let allowed_targets: Option<BTreeSet<String>> = payload.targets.map(|list| {
                list.into_iter()
                    .map(|s| s.trim().to_ascii_lowercase())
                    .collect()
            });
            let allow = |kind: &str| {
                allowed_targets
                    .as_ref()
                    .map(|s| s.contains(kind))
                    .unwrap_or(true)
            };

            let mut snap = load_snapshot(state);
            let mut results = Vec::new();
            let mut synced = 0usize;
            let mut conflicts = 0usize;

            for (slug, _label, enabled, proj) in declared_projection_targets(state) {
                if !enabled {
                    continue;
                }
                if let Some(ref only) = filter_plugin {
                    if slug.to_ascii_lowercase() != *only {
                        continue;
                    }
                }
                let entry_map = snap.digests.entry(slug.clone()).or_default();

                if allow("skills") {
                    if let Some(ref raw_skills) = proj.skills_dir {
                        let target = expand_home(raw_skills, None);
                        let strategy = payload
                            .strategy
                            .as_deref()
                            .or(proj.skills_strategy.as_deref())
                            .unwrap_or("symlink");
                        let (status, digest, detail) =
                            apply_skills_sync(&canonical_skills, &target, strategy, payload.force);
                        if status == SyncStatus::InSync {
                            synced += 1;
                            if let Some(d) = digest {
                                entry_map.insert("skills".into(), d);
                            }
                        } else if status == SyncStatus::Conflict {
                            conflicts += 1;
                        }
                        results.push(json!({
                            "plugin": slug,
                            "kind": "skills",
                            "target_path": target.display().to_string(),
                            "status": status.as_str(),
                            "detail": detail,
                        }));
                    }
                }

                if allow("mcp") {
                    if let Some(ref raw_mcp) = proj.mcp_config_path {
                        let target = expand_home(raw_mcp, None);
                        let fmt = proj
                            .mcp_format
                            .as_deref()
                            .unwrap_or("json")
                            .to_ascii_lowercase();
                        let root_key = proj.mcp_root_key.clone().unwrap_or_else(|| {
                            if fmt == "toml" {
                                "mcp_servers".to_string()
                            } else {
                                "mcpServers".to_string()
                            }
                        });
                        let rendered = if fmt == "toml" {
                            render_mcp_toml(&mcp_servers, &root_key)
                        } else {
                            render_mcp_json(&mcp_servers, &root_key)
                        };
                        let (status, digest, detail) =
                            apply_file_sync(Some(rendered.as_bytes()), &target, payload.force);
                        if status == SyncStatus::InSync {
                            synced += 1;
                            if let Some(d) = digest {
                                entry_map.insert("mcp".into(), d);
                            }
                        } else if status == SyncStatus::Conflict {
                            conflicts += 1;
                        }
                        results.push(json!({
                            "plugin": slug,
                            "kind": "mcp",
                            "target_path": target.display().to_string(),
                            "format": fmt,
                            "status": status.as_str(),
                            "detail": detail,
                        }));
                    }
                }

                if allow("instructions") {
                    if let Some(ref raw_inst) = proj.instructions_path {
                        let target = expand_home(raw_inst, None);
                        let (status, digest, detail) =
                            apply_file_sync(instructions_bytes.as_deref(), &target, payload.force);
                        if status == SyncStatus::InSync {
                            synced += 1;
                            if let Some(d) = digest {
                                entry_map.insert("instructions".into(), d);
                            }
                        } else if status == SyncStatus::Conflict {
                            conflicts += 1;
                        }
                        results.push(json!({
                            "plugin": slug,
                            "kind": "instructions",
                            "target_path": target.display().to_string(),
                            "status": status.as_str(),
                            "detail": detail,
                        }));
                    }
                }
            }

            if let Err(err) = save_snapshot(state, &snap) {
                return Some(internal_error(err));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "synced": synced,
                    "conflicts": conflicts,
                    "results": results,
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
    fn drift_detection_sync_and_conflict_guard_work() {
        let tmp = std::env::temp_dir().join(format!("plobi-proj-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let skills_src = tmp.join("skills");
        std::fs::create_dir_all(&skills_src).unwrap();
        std::fs::write(skills_src.join("review.md"), "# Review Skill\n").unwrap();
        std::fs::write(tmp.join("AGENTS.md"), "# Canonical Instructions\n").unwrap();

        let target_root = tmp.join("guest-targets");
        let plugin_dir = tmp.join("plugins").join("guest-demo");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        let manifest = json!({
            "name": "demo-guest",
            "display_name": "Demo Guest",
            "origin": "local-created",
            "category": "agents",
            "runtime": "acp-guest",
            "kind": "guest-surface",
            "projection": {
                "skills_dir": target_root.join("skills").display().to_string(),
                "skills_strategy": "copy",
                "mcp_config_path": target_root.join("config.toml").display().to_string(),
                "mcp_format": "toml",
                "mcp_root_key": "mcp_servers",
                "instructions_path": target_root.join("AGENTS.md").display().to_string()
            }
        });
        std::fs::write(
            plugin_dir.join("plugin.json"),
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone())
        .with_repo_plugins_dir(tmp.join("plugins"));

        state.mcp.upsert_server(McpServerConfig {
            name: "filesystem".into(),
            transport: McpTransport::Stdio {
                command: "npx".into(),
                args: vec!["-y".into(), "mcp-fs".into()],
                env: BTreeMap::new(),
            },
            enabled: true,
        });

        // 1. Initially all 3 targets are missing.
        let (st, status) =
            dispatch_projection_route(&Method::GET, "/api/projections/status", &[], &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status["summary"]["missing"], 3);
        assert_eq!(status["summary"]["in_sync"], 0);

        // 2. Sync populates skills (copy), TOML MCP, and AGENTS.md.
        let (st, sync_res) =
            dispatch_projection_route(&Method::POST, "/api/projections/sync", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sync_res["synced"], 3);
        assert_eq!(sync_res["conflicts"], 0);
        let toml_text = std::fs::read_to_string(target_root.join("config.toml")).unwrap();
        assert!(toml_text.contains("[mcp_servers.filesystem]"));
        assert!(toml_text.contains("command = \"npx\""));

        let (_, status_after) =
            dispatch_projection_route(&Method::GET, "/api/projections/status", &[], &state)
                .unwrap();
        assert_eq!(status_after["summary"]["in_sync"], 3);

        // 3. External edit triggers conflict and refuses silent overwrite without force.
        std::fs::write(target_root.join("AGENTS.md"), "# Edited externally\n").unwrap();
        let (_, status_cf) =
            dispatch_projection_route(&Method::GET, "/api/projections/status", &[], &state)
                .unwrap();
        assert_eq!(status_cf["summary"]["conflict"], 1);

        let (_, sync_safe) =
            dispatch_projection_route(&Method::POST, "/api/projections/sync", &[], &state).unwrap();
        assert_eq!(sync_safe["conflicts"], 1);
        assert_eq!(
            std::fs::read_to_string(target_root.join("AGENTS.md")).unwrap(),
            "# Edited externally\n"
        );

        // 4. Force sync resolves the conflict.
        let force_body =
            serde_json::to_vec(&json!({ "force": true, "targets": ["instructions"] })).unwrap();
        let (_, sync_force) =
            dispatch_projection_route(&Method::POST, "/api/projections/sync", &force_body, &state)
                .unwrap();
        assert_eq!(sync_force["synced"], 1);
        assert_eq!(sync_force["conflicts"], 0);
        assert_eq!(
            std::fs::read_to_string(target_root.join("AGENTS.md")).unwrap(),
            "# Canonical Instructions\n"
        );

        // 5. JSON MCP renderer smoke check.
        let json_out = render_mcp_json(&canonical_mcp_servers(&state), "mcpServers");
        let parsed: Value = serde_json::from_str(&json_out).unwrap();
        assert_eq!(parsed["mcpServers"]["filesystem"]["command"], "npx");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
