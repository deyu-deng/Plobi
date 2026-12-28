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
    url: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    name: String,
}

const MAX_REMOTE_SKILL_BYTES: u64 = 25 * 1024 * 1024;
const MAX_GITHUB_ARCHIVE_BYTES: u64 = 50 * 1024 * 1024;
const GITHUB_SKILL_CACHE_TTL_SECS: u64 = 3600;
const DEFAULT_SKILL_REGISTRY_REPOS: &[&str] = &["deyu-deng/Plobi", "deyu-deng/Plobi-Plugins"];

pub(crate) struct AuthoritativeSkillSource {
    pub id: &'static str,
    pub name: &'static str,
    pub label: &'static str,
    pub repo: &'static str,
    pub branch: &'static str,
    pub skills_path: &'static str,
}

pub(crate) const AUTHORITATIVE_SKILL_SOURCES: &[AuthoritativeSkillSource] = &[
    AuthoritativeSkillSource {
        id: "anthropics",
        name: "Anthropic Skills",
        label: "Anthropic 官方技能",
        repo: "anthropics/skills",
        branch: "main",
        skills_path: "skills",
    },
    AuthoritativeSkillSource {
        id: "vercel",
        name: "Vercel Agent Skills",
        label: "Vercel 官方技能",
        repo: "vercel-labs/agent-skills",
        branch: "main",
        skills_path: "skills",
    },
    AuthoritativeSkillSource {
        id: "google",
        name: "Google Skills",
        label: "Google 官方技能",
        repo: "google/skills",
        branch: "main",
        skills_path: "skills",
    },
];

fn authoritative_source_cache_path(state: &GatewayState, source_id: &str) -> PathBuf {
    plobi_home_for_state(state).join(format!("skills_cache_{source_id}.json"))
}

pub(crate) fn parse_github_skill_identifier(raw: &str) -> Option<(String, String, String)> {
    let rest = raw.trim().strip_prefix("github:")?;
    let mut parts = rest.split('/');
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    let skill = parts.next()?.trim();
    if parts.next().is_some() {
        return None;
    }
    if !is_safe_segment(owner) || !is_safe_segment(repo) || !is_safe_segment(skill) {
        return None;
    }
    Some((owner.to_string(), repo.to_string(), skill.to_string()))
}

fn find_authoritative_source(owner: &str, repo: &str) -> Option<&'static AuthoritativeSkillSource> {
    let full = format!("{owner}/{repo}");
    AUTHORITATIVE_SKILL_SOURCES
        .iter()
        .find(|s| s.repo.eq_ignore_ascii_case(&full))
}

#[allow(dead_code)]
pub(crate) fn extract_skill_frontmatter_description(markdown: &str) -> String {
    let trimmed = markdown.trim_start_matches('\u{feff}');
    if let Some(after_open) = trimmed.strip_prefix("---") {
        let rest = after_open
            .strip_prefix("\r\n")
            .or_else(|| after_open.strip_prefix('\n'));
        if let Some(body) = rest {
            for line in body.lines() {
                if line.trim() == "---" {
                    break;
                }
                if let Some(val) = line.trim_start().strip_prefix("description:") {
                    let v = val.trim().trim_matches('"').trim_matches('\'').trim();
                    if !v.is_empty() && v != "|" && v != ">" {
                        return v.chars().take(240).collect();
                    }
                }
            }
        }
    }
    for line in trimmed.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') || t == "---" {
            continue;
        }
        return t.chars().take(240).collect();
    }
    String::new()
}

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_authoritative_github_cache(
    state: &GatewayState,
    source_id: &str,
) -> Option<(Vec<Value>, u64)> {
    let raw = std::fs::read_to_string(authoritative_source_cache_path(state, source_id)).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let skills = val.get("skills").and_then(Value::as_array)?.clone();
    let fetched_at = val.get("fetched_at").and_then(Value::as_u64).unwrap_or(0);
    Some((skills, fetched_at))
}

pub(crate) fn fetch_authoritative_github_skills(
    state: &GatewayState,
    src: &AuthoritativeSkillSource,
    force_refresh: bool,
) -> (Vec<Value>, &'static str) {
    let now = now_unix_secs();
    let cached = read_authoritative_github_cache(state, src.id);
    if !force_refresh {
        if let Some((skills, fetched_at)) = &cached {
            if fetched_at > &0 && now.saturating_sub(*fetched_at) < GITHUB_SKILL_CACHE_TTL_SECS {
                return (skills.clone(), "cache");
            }
        }
    }

    let api_url = format!(
        "https://api.github.com/repos/{}/contents/{}?ref={}",
        src.repo, src.skills_path, src.branch
    );
    let dl_url = format!(
        "https://codeload.github.com/{}/tar.gz/refs/heads/{}",
        src.repo, src.branch
    );
    let fetched = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "10",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "User-Agent: Plobi-Agent",
            &api_url,
        ])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
        .and_then(|v| v.as_array().cloned());

    if let Some(entries) = fetched {
        let mut skills = Vec::new();
        for entry in entries {
            if entry.get("type").and_then(Value::as_str) != Some("dir") {
                continue;
            }
            let name = entry
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !is_safe_segment(name) {
                continue;
            }
            skills.push(json!({
                "name": name,
                "identifier": format!("github:{}/{name}", src.repo),
                "source": src.id,
                "repo": src.repo,
                "branch": src.branch,
                "skills_path": src.skills_path,
                "description": format!("{} ({})", src.label, src.repo),
                "download_url": dl_url,
            }));
        }
        skills.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        let cache_file = authoritative_source_cache_path(state, src.id);
        if let Some(parent) = cache_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let payload = json!({
            "version": 1,
            "source_id": src.id,
            "repo": src.repo,
            "branch": src.branch,
            "fetched_at": now,
            "skills": skills,
        });
        if let Ok(bytes) = serde_json::to_vec_pretty(&payload) {
            let _ = plobi_fs::write_buffer_atomic(cache_file.to_string_lossy().to_string(), &bytes);
        }
        return (skills, "remote");
    }

    if let Some((skills, _)) = cached {
        return (skills, "stale_cache");
    }
    (Vec::new(), "unavailable")
}

fn fetch_github_skill_markdown(
    owner: &str,
    repo: &str,
    skill_name: &str,
) -> Result<(String, &'static str), (StatusCode, Value)> {
    let (branch, skills_path, source_id) = match find_authoritative_source(owner, repo) {
        Some(s) => (s.branch, s.skills_path, s.id),
        None => ("main", "skills", "github"),
    };
    let raw_url = format!(
        "https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{skills_path}/{skill_name}/SKILL.md"
    );
    let out = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "10",
            "-H",
            "User-Agent: Plobi-Agent",
            &raw_url,
        ])
        .output()
        .map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                json!({ "error": format!("failed to fetch skill markdown: {e}") }),
            )
        })?;
    if !out.status.success() {
        return Err(not_found(format!(
            "skill 'github:{owner}/{repo}/{skill_name}' not found"
        )));
    }
    let content = String::from_utf8_lossy(&out.stdout).to_string();
    Ok((content, source_id))
}

fn install_github_skill_from_archive(
    state: &GatewayState,
    archive_path: &std::path::Path,
    owner: &str,
    repo_name: &str,
    skills_path: &str,
    skill_name: &str,
    source_label: &str,
) -> (StatusCode, Value) {
    let meta = match std::fs::metadata(archive_path) {
        Ok(m) => m,
        Err(e) => return bad_request(format!("cannot read skill archive: {e}")),
    };
    if meta.len() > MAX_GITHUB_ARCHIVE_BYTES {
        return bad_request("github repository archive exceeds 50 MiB limit");
    }
    let list_out = match std::process::Command::new("tar")
        .arg("-tzf")
        .arg(archive_path)
        .output()
    {
        Ok(o) if o.status.success() => o,
        _ => return bad_request("failed to inspect github tar.gz archive"),
    };
    for line in String::from_utf8_lossy(&list_out.stdout).lines() {
        if !crate::plugin_routes::is_safe_archive_entry(line) {
            return bad_request(format!("unsafe archive entry rejected: '{line}'"));
        }
    }

    let stage_dir = std::env::temp_dir().join(format!(
        "plobi-gh-skill-stage-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::create_dir_all(&stage_dir);
    let extract_ok = std::process::Command::new("tar")
        .arg("-xzf")
        .arg(archive_path)
        .arg("-C")
        .arg(&stage_dir)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !extract_ok {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return bad_request("failed to extract github repository archive");
    }

    let mut found_dir: Option<PathBuf> = None;
    if let Ok(entries) = std::fs::read_dir(&stage_dir) {
        for entry in entries.flatten() {
            let root = entry.path();
            if !root.is_dir() {
                continue;
            }
            let nested = root.join(skills_path).join(skill_name);
            if nested.is_dir() && nested.join("SKILL.md").is_file() {
                found_dir = Some(nested);
                break;
            }
            let direct = root.join(skill_name);
            if direct.is_dir() && direct.join("SKILL.md").is_file() {
                found_dir = Some(direct);
                break;
            }
        }
    }

    let Some(skill_root) = found_dir else {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return not_found(format!(
            "skill '{skill_name}' with SKILL.md not found in '{owner}/{repo_name}'"
        ));
    };

    let skill_md_text = std::fs::read_to_string(skill_root.join("SKILL.md")).unwrap_or_default();
    let findings = scan_skill_text(&skill_md_text);
    let safe = findings.is_empty();

    let dest_dir = plobi_home_for_state(state).join("skills").join(skill_name);
    if dest_dir.exists() {
        if let Err(err) = std::fs::remove_dir_all(&dest_dir) {
            let _ = std::fs::remove_dir_all(&stage_dir);
            return internal_error(err.to_string());
        }
    }
    let copy_res = copy_skill_dir_recursive(&skill_root, &dest_dir);
    let _ = std::fs::remove_dir_all(&stage_dir);
    if let Err(err) = copy_res {
        return internal_error(err);
    }

    let identifier = format!("github:{owner}/{repo_name}/{skill_name}");
    (
        StatusCode::OK,
        json!({
            "ok": true,
            "name": skill_name,
            "identifier": identifier,
            "installed_path": dest_dir.display().to_string(),
            "source": source_label,
            "scan": {
                "safe": safe,
                "findings": findings,
            },
            "message": format!("Installed skill '{skill_name}' from {source_label}."),
        }),
    )
}

fn install_github_skill(
    state: &GatewayState,
    owner: &str,
    repo_name: &str,
    skill_name: &str,
) -> (StatusCode, Value) {
    let (branch, skills_path, source_label) = match find_authoritative_source(owner, repo_name) {
        Some(s) => (s.branch, s.skills_path, s.id),
        None => ("main", "skills", "github"),
    };
    let dl_url =
        format!("https://codeload.github.com/{owner}/{repo_name}/tar.gz/refs/heads/{branch}");
    let tmp_archive = std::env::temp_dir().join(format!(
        "plobi-gh-skill-dl-{}-{}.tar.gz",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let dl_ok = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "45",
            "--max-filesize",
            &MAX_GITHUB_ARCHIVE_BYTES.to_string(),
            "-H",
            "User-Agent: Plobi-Agent",
            "-o",
        ])
        .arg(&tmp_archive)
        .arg(&dl_url)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !dl_ok {
        let _ = std::fs::remove_file(&tmp_archive);
        return (
            StatusCode::BAD_GATEWAY,
            json!({
                "ok": false,
                "error": format!("failed to download github archive from '{dl_url}'"),
            }),
        );
    }
    let res = install_github_skill_from_archive(
        state,
        &tmp_archive,
        owner,
        repo_name,
        skills_path,
        skill_name,
        source_label,
    );
    let _ = std::fs::remove_file(&tmp_archive);
    res
}

fn default_skill_registry_urls() -> Vec<String> {
    DEFAULT_SKILL_REGISTRY_REPOS
        .iter()
        .map(|repo| {
            format!(
                "https://github.com/{repo}/releases/download/skills-index-latest/skills-index.json"
            )
        })
        .collect()
}

pub(crate) fn resolve_skill_registry_urls(cfg: &Value) -> Vec<String> {
    if let Some(env_raw) = std::env::var("PLOBI_SKILL_REGISTRY_URL")
        .ok()
        .or_else(|| option_env!("PLOBI_SKILL_REGISTRY_URL").map(ToString::to_string))
    {
        let parsed = crate::plugin_routes::parse_registry_url_list(&env_raw);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    for ptr in ["/skills/registry_url", "/skills/registry_urls"] {
        if let Some(val) = cfg.pointer(ptr) {
            if let Some(s) = val.as_str() {
                let parsed = crate::plugin_routes::parse_registry_url_list(s);
                if !parsed.is_empty() {
                    return parsed;
                }
            } else if let Some(arr) = val.as_array() {
                let mut out = Vec::new();
                for item in arr {
                    if let Some(s) = item.as_str() {
                        for u in crate::plugin_routes::parse_registry_url_list(s) {
                            if !out.contains(&u) {
                                out.push(u);
                            }
                        }
                    }
                }
                if !out.is_empty() {
                    return out;
                }
            }
        }
    }
    default_skill_registry_urls()
}

fn skills_cache_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("skills_index_cache.json")
}

pub(crate) fn read_skill_registry_cache(state: &GatewayState) -> Option<Value> {
    let raw = std::fs::read_to_string(skills_cache_path(state)).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("skills").and_then(Value::as_array)?;
    Some(val)
}

pub(crate) fn fetch_and_cache_skill_registry(
    state: &GatewayState,
    cfg: &Value,
) -> (Vec<Value>, &'static str) {
    let urls = resolve_skill_registry_urls(cfg);
    let mut merged: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut fetched_urls: Vec<String> = Vec::new();

    for url in &urls {
        let fetched = std::process::Command::new("curl")
            .args(["-fsSL", "--max-time", "8", url])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
            .and_then(|v| {
                v.get("skills")
                    .or_else(|| v.get("results"))
                    .and_then(Value::as_array)
                    .cloned()
            });
        if let Some(list) = fetched {
            fetched_urls.push(url.clone());
            for item in list {
                let key = item
                    .get("name")
                    .or_else(|| item.get("identifier"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !key.is_empty() && !seen.insert(key) {
                    continue;
                }
                merged.push(item);
            }
        }
    }

    if !fetched_urls.is_empty() {
        let cache_file = skills_cache_path(state);
        if let Some(parent) = cache_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let val = json!({
            "version": 1,
            "sources": fetched_urls,
            "skills": merged,
        });
        if let Ok(bytes) = serde_json::to_vec_pretty(&val) {
            let _ = plobi_fs::write_buffer_atomic(cache_file.to_string_lossy().to_string(), &bytes);
        }
        return (merged, "remote");
    }

    if let Some(cached) = read_skill_registry_cache(state) {
        let list = cached
            .get("skills")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        return (list, "cache");
    }

    // Fallback: surface skills declared inside cached plugins index so users can discover them.
    if let Some(p_cache) = crate::plugin_routes::read_registry_cache(state) {
        if let Some(plugins) = p_cache.get("plugins").and_then(Value::as_array) {
            let mut from_plugins = Vec::new();
            for p in plugins {
                let p_name = p.get("name").and_then(Value::as_str).unwrap_or("").trim();
                let dl_url = p
                    .get("download_url")
                    .or_else(|| p.get("url"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if let Some(skills) = p.get("skills").and_then(Value::as_array) {
                    for s in skills {
                        let s_name = s
                            .as_str()
                            .or_else(|| s.get("name").and_then(Value::as_str))
                            .unwrap_or("")
                            .trim();
                        if s_name.is_empty() || !seen.insert(s_name.to_string()) {
                            continue;
                        }
                        let desc = s
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        from_plugins.push(json!({
                            "name": s_name,
                            "identifier": format!("official:{s_name}"),
                            "description": desc,
                            "source": "official",
                            "plugin": p_name,
                            "download_url": dl_url,
                        }));
                    }
                }
            }
            if !from_plugins.is_empty() {
                return (from_plugins, "plugins_cache");
            }
        }
    }

    (Vec::new(), "unavailable")
}

fn find_skill_root(dir: &std::path::Path) -> Option<PathBuf> {
    if dir.join("SKILL.md").is_file() {
        return Some(dir.to_path_buf());
    }
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() && p.join("SKILL.md").is_file() {
            return Some(p);
        }
    }
    None
}

fn install_skill_from_archive(
    state: &GatewayState,
    archive_path: &std::path::Path,
    expected_sha256: &str,
    preferred_name: &str,
    source_label: &str,
) -> (StatusCode, Value) {
    let meta = match std::fs::metadata(archive_path) {
        Ok(m) => m,
        Err(e) => return bad_request(format!("cannot read skill archive: {e}")),
    };
    if meta.len() > MAX_REMOTE_SKILL_BYTES {
        return bad_request("skill archive exceeds 25 MiB limit");
    }
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if !expected.is_empty() {
        let actual = std::fs::read(archive_path)
            .map(|b| crate::plugin_routes::sha256_hex(&b))
            .unwrap_or_default();
        if !actual.eq_ignore_ascii_case(&expected) {
            return bad_request(format!(
                "skill archive sha256 mismatch (expected {expected}, got {actual})"
            ));
        }
    }

    let list_out = match std::process::Command::new("tar")
        .arg("-tzf")
        .arg(archive_path)
        .output()
    {
        Ok(o) if o.status.success() => o,
        _ => return bad_request("failed to inspect skill tar.gz archive"),
    };
    for line in String::from_utf8_lossy(&list_out.stdout).lines() {
        if !crate::plugin_routes::is_safe_archive_entry(line) {
            return bad_request(format!("unsafe archive entry rejected: '{line}'"));
        }
    }

    let stage_dir = std::env::temp_dir().join(format!(
        "plobi-skill-stage-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::create_dir_all(&stage_dir);
    let extract_ok = std::process::Command::new("tar")
        .arg("-xzf")
        .arg(archive_path)
        .arg("-C")
        .arg(&stage_dir)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !extract_ok {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return bad_request("failed to extract skill archive");
    }

    let Some(skill_root) = find_skill_root(&stage_dir) else {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return bad_request("skill archive must contain SKILL.md");
    };
    let derived_name = if !preferred_name.trim().is_empty() {
        preferred_name.trim().to_string()
    } else {
        skill_root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("skill")
            .trim()
            .to_string()
    };
    if !is_safe_segment(&derived_name) {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return bad_request("invalid skill name");
    }

    let dest_dir = plobi_home_for_state(state)
        .join("skills")
        .join(&derived_name);
    if dest_dir.exists() {
        if let Err(err) = std::fs::remove_dir_all(&dest_dir) {
            let _ = std::fs::remove_dir_all(&stage_dir);
            return internal_error(err.to_string());
        }
    }
    let copy_res = copy_skill_dir_recursive(&skill_root, &dest_dir);
    let _ = std::fs::remove_dir_all(&stage_dir);
    if let Err(err) = copy_res {
        return internal_error(err);
    }

    (
        StatusCode::OK,
        json!({
            "ok": true,
            "name": derived_name,
            "installed_path": dest_dir.display().to_string(),
            "source": source_label,
            "message": format!("Installed skill '{derived_name}' from {source_label}."),
        }),
    )
}

fn install_remote_skill(
    state: &GatewayState,
    url: &str,
    expected_sha256: &str,
    preferred_name: &str,
) -> (StatusCode, Value) {
    let tmp_archive = std::env::temp_dir().join(format!(
        "plobi-skill-dl-{}-{}.tar.gz",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let dl_ok = std::process::Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "30",
            "--max-filesize",
            &MAX_REMOTE_SKILL_BYTES.to_string(),
            "-o",
        ])
        .arg(&tmp_archive)
        .arg(url)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !dl_ok {
        let _ = std::fs::remove_file(&tmp_archive);
        return (
            StatusCode::BAD_GATEWAY,
            json!({
                "ok": false,
                "error": format!("failed to download skill archive from '{url}'"),
            }),
        );
    }
    let res = install_skill_from_archive(
        state,
        &tmp_archive,
        expected_sha256,
        preferred_name,
        "remote",
    );
    let _ = std::fs::remove_file(&tmp_archive);
    res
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
fn resolve_learning_node_path(
    state: &GatewayState,
    node_id: &str,
) -> Option<(String, PathBuf, bool)> {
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
        return Some((
            "memory".to_string(),
            home.join("memories").join(filename),
            false,
        ));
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
            let Some(id) = query_map
                .get("id")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            else {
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
            let payload: LearningNodeWritePayload = match parse_json(body, "learning node payload")
            {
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
            let payload: LearningNodeDeletePayload = match parse_json(body, "learning node delete")
            {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let Some((_, target, is_skill_dir)) =
                resolve_learning_node_path(state, payload.id.trim())
            else {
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
            if let Some((owner, repo, skill_name)) = parse_github_skill_identifier(&raw) {
                return Some(
                    match fetch_github_skill_markdown(&owner, &repo, &skill_name) {
                        Ok((content, source)) => (
                            StatusCode::OK,
                            json!({
                                "identifier": raw,
                                "content": content,
                                "source": source,
                            }),
                        ),
                        Err(err_resp) => err_resp,
                    },
                );
            }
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
            if let Some((owner, repo, skill_name)) = parse_github_skill_identifier(&raw) {
                return Some(
                    match fetch_github_skill_markdown(&owner, &repo, &skill_name) {
                        Ok((content, source)) => {
                            let findings = scan_skill_text(&content);
                            let ok = findings.is_empty();
                            (
                                StatusCode::OK,
                                json!({
                                    "identifier": raw,
                                    "source": source,
                                    "ok": ok,
                                    "safe": ok,
                                    "findings": findings,
                                }),
                            )
                        }
                        Err(err_resp) => err_resp,
                    },
                );
            }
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
            } else if !payload.url.trim().is_empty() {
                payload.url.trim()
            } else {
                payload.identifier.trim()
            };
            if raw_src.is_empty() {
                return Some(bad_request(
                    "missing local skill directory 'path', archive 'url', or 'identifier'",
                ));
            }
            if let Some((owner, repo, skill_name)) = parse_github_skill_identifier(raw_src) {
                return Some(install_github_skill(state, &owner, &repo, &skill_name));
            }
            if raw_src.starts_with("http://") || raw_src.starts_with("https://") {
                return Some(install_remote_skill(
                    state,
                    raw_src,
                    &payload.sha256,
                    &payload.name,
                ));
            }

            let src_path = PathBuf::from(raw_src);
            if src_path.is_file() && (raw_src.ends_with(".tar.gz") || raw_src.ends_with(".tgz")) {
                return Some(install_skill_from_archive(
                    state,
                    &src_path,
                    &payload.sha256,
                    &payload.name,
                    "local-archive",
                ));
            }

            if src_path.is_dir() {
                if !src_path.join("SKILL.md").is_file() {
                    return Some(bad_request("local skill directory must contain SKILL.md"));
                }
                let fallback_name = src_path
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
                    std::fs::canonicalize(&src_path),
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
                if let Err(err) = copy_skill_dir_recursive(&src_path, &dest_dir) {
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

            // Resolve identifier (`official:<name>` or `<name>`) against skill registry index.
            let target = raw_src.strip_prefix("official:").unwrap_or(raw_src).trim();
            if target.is_empty() {
                return Some(bad_request("missing skill name after 'official:'"));
            }
            let cfg = crate::settings_routes::load_structured_config(state);
            let (skills, _) = fetch_and_cache_skill_registry(state, &cfg);
            let found = skills.iter().find(|item| {
                let name = item.get("name").and_then(Value::as_str).unwrap_or("");
                let ident = item.get("identifier").and_then(Value::as_str).unwrap_or("");
                name == target || ident == raw_src || ident == target
            });
            let Some(entry) = found else {
                return Some((
                    StatusCode::NOT_FOUND,
                    json!({
                        "ok": false,
                        "error": format!("skill '{target}' not found in registry"),
                    }),
                ));
            };
            let dl_url = entry
                .get("download_url")
                .or_else(|| entry.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if dl_url.is_empty() {
                return Some(bad_request(format!(
                    "registry skill '{target}' is missing download_url"
                )));
            }
            let sha = entry
                .get("sha256")
                .and_then(Value::as_str)
                .unwrap_or(&payload.sha256);
            let entry_name = entry
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(if !payload.name.trim().is_empty() {
                    payload.name.trim()
                } else {
                    target
                });
            Some(install_remote_skill(state, dl_url, sha, entry_name))
        }
        (&Method::POST, "/api/skills/hub/update") => {
            let cfg = crate::settings_routes::load_structured_config(state);
            let (skills, source) = fetch_and_cache_skill_registry(state, &cfg);
            let mut total_count = skills.len();
            let mut source_summaries = vec![json!({
                "id": "official",
                "status": source,
                "count": skills.len(),
            })];
            for src in AUTHORITATIVE_SKILL_SOURCES {
                let (gh_skills, gh_status) = fetch_authoritative_github_skills(state, src, true);
                total_count += gh_skills.len();
                source_summaries.push(json!({
                    "id": src.id,
                    "repo": src.repo,
                    "status": gh_status,
                    "count": gh_skills.len(),
                }));
            }
            Some((
                StatusCode::OK,
                json!({
                    "ok": true,
                    "source": source,
                    "count": total_count,
                    "sources": source_summaries,
                    "message": format!("Refreshed skills index across {} sources ({total_count} skills).", source_summaries.len()),
                }),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "learning_tests.rs"]
mod tests;
