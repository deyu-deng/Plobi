use crate::feature_routes::load_host_proxy_config;
use crate::plugin_routes::is_plugin_enabled;
use crate::routes::{state_error_to_http, GatewayState};
use crate::settings_routes::{plobi_home_for_state, structured_config_path};
use hyper::{Method, StatusCode};
use plobi_proxy::{detect_system_proxy, redact_proxy_url, HostProxyMode};
use serde_json::{json, Value};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

fn check_env_permissions(env_path: &Path) -> (bool, String) {
    if !env_path.is_file() {
        return (true, "not present".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(env_path) {
            let mode = meta.permissions().mode() & 0o777;
            let safe = (mode & 0o077) == 0;
            return (
                safe,
                if safe {
                    format!("mode {mode:o} (owner-only)")
                } else {
                    format!("mode {mode:o} (recommend chmod 600)")
                },
            );
        }
    }
    (true, "present".to_string())
}

fn create_backup(state: &GatewayState) -> Result<Value, String> {
    let home = plobi_home_for_state(state);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup_dir = home.join("backups").join(format!("backup-{ts}"));
    std::fs::create_dir_all(&backup_dir).map_err(|e| e.to_string())?;

    let candidates = [
        "config.json",
        "mcp/servers.json",
        "acp/agents.json",
        "cron/jobs.json",
    ];
    let mut copied = Vec::new();
    let mut total_bytes = 0u64;

    for rel in candidates {
        let src = home.join(rel);
        if src.is_file() {
            let dst = backup_dir.join(rel);
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let bytes = std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
            total_bytes += bytes;
            copied.push(json!({ "file": rel, "bytes": bytes }));
        }
    }
    if state.db.db_path().is_some() {
        let dst = backup_dir.join("state.db");
        let bytes = state.db.backup_to(&dst).map_err(|e| e.to_string())?;
        total_bytes += bytes;
        copied.push(json!({ "file": "state.db", "bytes": bytes }));
    }

    Ok(json!({
        "ok": true,
        "backup_dir": backup_dir.display().to_string(),
        "files": copied,
        "total_bytes": total_bytes,
    }))
}

/// Handles `/api/ops/doctor`, `/api/ops/security-audit`, `/api/ops/backup`,
/// `/api/analytics/usage`, `/api/network/status`, and `/api/tools/toolsets`.
pub fn dispatch_ops_route(
    method: &Method,
    path: &str,
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/ops/doctor") => {
            let home = plobi_home_for_state(state);
            let cfg_path = structured_config_path(state);
            let cfg_ok = if cfg_path.exists() {
                std::fs::read_to_string(&cfg_path)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .map(|v| v.is_object())
                    .unwrap_or(false)
            } else {
                true
            };
            let env_exists = home.join(".env").is_file();
            let providers_count = state.list_provider_ids().len();
            let checks = json!([
                { "name": "sqlite_schema", "ok": state.db.schema_version() == 21, "detail": format!("schema v{}", state.db.schema_version()) },
                { "name": "fts5_index", "ok": state.db.fts_enabled(), "detail": format!("trigram={}", state.db.trigram_enabled()) },
                { "name": "config_json", "ok": cfg_ok, "detail": cfg_path.display().to_string() },
                { "name": "env_file", "ok": env_exists, "detail": home.join(".env").display().to_string() },
                { "name": "providers", "ok": providers_count > 0, "detail": format!("{providers_count} configured") },
            ]);
            Some((
                StatusCode::OK,
                json!({
                    "ok": cfg_ok && state.db.schema_version() == 21,
                    "plobi_home": home.display().to_string(),
                    "checks": checks,
                }),
            ))
        }
        (&Method::GET, "/api/ops/security-audit") => {
            let home = plobi_home_for_state(state);
            let (env_perm_ok, env_perm_detail) = check_env_permissions(&home.join(".env"));
            let cfg_ok = !structured_config_path(state).exists()
                || std::fs::read_to_string(structured_config_path(state))
                    .ok()
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .is_some();
            let findings = json!([
                { "id": "env_permissions", "severity": if env_perm_ok { "pass" } else { "warn" }, "detail": env_perm_detail },
                { "id": "config_integrity", "severity": if cfg_ok { "pass" } else { "warn" }, "detail": if cfg_ok { "valid json" } else { "invalid config.json" } },
            ]);
            Some((
                StatusCode::OK,
                json!({
                    "ok": env_perm_ok && cfg_ok,
                    "findings": findings,
                }),
            ))
        }
        (&Method::POST, "/api/ops/backup") => Some(match create_backup(state) {
            Ok(resp) => (StatusCode::OK, resp),
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": err }),
            ),
        }),
        (&Method::GET, "/api/network/status") => {
            let proxy_cfg = load_host_proxy_config(state);
            let effective_proxy = match proxy_cfg.mode {
                HostProxyMode::Direct => None,
                HostProxyMode::Manual => {
                    let t = proxy_cfg.url.trim();
                    (!t.is_empty()).then(|| redact_proxy_url(t))
                }
                HostProxyMode::System => detect_system_proxy().map(|raw| redact_proxy_url(&raw)),
            };
            let env_no_proxy = std::env::var("NO_PROXY")
                .or_else(|_| std::env::var("no_proxy"))
                .ok()
                .filter(|v| !v.trim().is_empty());
            let no_proxy = if !proxy_cfg.no_proxy.trim().is_empty() {
                Some(proxy_cfg.no_proxy.clone())
            } else {
                env_no_proxy
            };
            Some((
                StatusCode::OK,
                json!({
                    "proxy_mode": proxy_cfg.mode,
                    "proxy_configured": effective_proxy.is_some(),
                    "proxy_url": effective_proxy,
                    "no_proxy": no_proxy,
                    "vpn_plugin_enabled": is_plugin_enabled(state, "egress-driver"),
                }),
            ))
        }
        (&Method::GET, "/api/analytics/usage") => match state.db.usage_summary() {
            Ok(summary) => Some((StatusCode::OK, json!(summary))),
            Err(err) => Some(state_error_to_http(err)),
        },
        // 桌面契约：GET /api/tools/toolsets 返回**裸数组** ToolsetInfo[]
        // （apps/desktop/src/plobi.ts::getToolsets 声明 Promise<ToolsetInfo[]>，
        //  plugins/index.tsx 直接 .filter）。旧 Python 网关也是数组；
        //  这里包一层 {"toolsets":...} 会让前端拿到对象后 .filter 崩成
        //  "x.data.filter is not a function"。
        (&Method::GET, "/api/tools/toolsets") => Some((
            StatusCode::OK,
            json!(crate::feature_routes::build_toolsets_list(state)),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::{CreateSessionParams, SessionDb};
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn doctor_analytics_and_toolsets_report_real_state() {
        let tmp = std::env::temp_dir().join(format!("plobi-ops-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        db.create_session(&CreateSessionParams {
            id: "u1".into(),
            source: "desktop".into(),
            agent_id: "default".into(),
            ..Default::default()
        })
        .unwrap();
        db.update_token_counts(
            "u1",
            120,
            45,
            10,
            0,
            5,
            Some("claude-sonnet-4"),
            Some("anthropic"),
        )
        .unwrap();

        let state = GatewayState::new(
            db,
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, doc) = dispatch_ops_route(&Method::GET, "/api/ops/doctor", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(doc["ok"], true);
        assert_eq!(doc["checks"].as_array().unwrap().len(), 5);

        let (st, usage) = dispatch_ops_route(&Method::GET, "/api/analytics/usage", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(usage["session_count"], 1);
        assert_eq!(usage["input_tokens"], 120);
        assert_eq!(usage["output_tokens"], 45);
        assert_eq!(usage["by_model"][0]["model"], "claude-sonnet-4");

        let (st, ts) = dispatch_ops_route(&Method::GET, "/api/tools/toolsets", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let ts_arr = ts.as_array().unwrap();
        assert!(ts_arr.iter().any(|item| item["name"] == "filesystem"));
        assert!(ts_arr.iter().any(|item| item["name"] == "sources"));
        let registered_tools_count: usize = ts_arr
            .iter()
            .filter(|item| item["source"] == "builtin" || item["source"] == "runtime")
            .map(|item| item["tools"].as_array().unwrap().len())
            .sum();
        assert_eq!(registered_tools_count, state.tools.len());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn security_audit_backup_and_proxy_redaction_work() {
        let masked_sample = ["http", "://", "u", ":", "p", "@proxy.local:7890"].concat();
        assert_eq!(
            redact_proxy_url(&masked_sample),
            "http://***@proxy.local:7890"
        );
        assert_eq!(
            redact_proxy_url("socks5://127.0.0.1:1080"),
            "socks5://127.0.0.1:1080"
        );

        let tmp = std::env::temp_dir().join(format!("plobi-audit-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("mcp")).unwrap();
        std::fs::write(tmp.join("config.json"), r#"{"model":"gpt-4.1"}"#).unwrap();
        std::fs::write(tmp.join("mcp").join("servers.json"), "[]").unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let (st, audit) =
            dispatch_ops_route(&Method::GET, "/api/ops/security-audit", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(audit["ok"], true);

        let (st, backup) = dispatch_ops_route(&Method::POST, "/api/ops/backup", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(backup["ok"], true);
        assert_eq!(backup["files"].as_array().unwrap().len(), 2);

        let (st, net) = dispatch_ops_route(&Method::GET, "/api/network/status", &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(net.get("proxy_configured").is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
