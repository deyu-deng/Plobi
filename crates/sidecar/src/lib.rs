use plobi_core::{get_plobi_home, read_env_value, HostResult};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;

const LAN_ENV_KEY: &str = "PLOBI_LAN";
const BACKEND_MODE_ENV_KEY: &str = "PLOBI_BACKEND_MODE";
const LAN_BIND_HOST: &str = "0.0.0.0";
const LAN_BIND_PORT: &str = "8787";
const LOOPBACK_HOST: &str = "127.0.0.1";
const LOOPBACK_PORT: &str = "0";
const DEFAULT_PORT_ANNOUNCE_TIMEOUT_MS: u64 = 90_000;
const MIN_PORT_ANNOUNCE_TIMEOUT_MS: u64 = 45_000;

/// Selects which local backend runtime the desktop shell spawns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BackendMode {
    /// Native Rust `plobi gateway` server.
    RustGateway,
    /// Legacy Python `plobi_cli.main serve` backend during transition.
    PythonLegacy,
}

/// Resolves the backend mode from `PLOBI_BACKEND_MODE`.
/// Defaults to native `RustGateway`; `"python"` or `"legacy"` opts into `PythonLegacy`.
pub fn resolve_backend_mode(env_override: Option<&str>) -> BackendMode {
    match env_override
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("python") | Some("legacy") => BackendMode::PythonLegacy,
        _ => BackendMode::RustGateway,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServeSpec {
    pub args: Vec<String>,
    pub lan_mode: bool,
    pub host: String,
    pub port: String,
}

/// Running backend sidecar handle.
pub struct BackendProcess {
    pub child: Child,
    pub port: u16,
    pub base_url: String,
    pub token: String,
}

impl BackendProcess {
    pub async fn stop(&mut self) {
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}

/// Mirrors `electron/backend-command.ts::resolveLanMode`.
/// Only the literal string `"1"` enables LAN binding.
pub fn resolve_lan_mode(env_override: Option<&str>, plobi_home_env_path: Option<&Path>) -> bool {
    if let Some(val) = env_override {
        let trimmed = val.trim();
        if trimmed == "1" {
            return true;
        }
        if !trimmed.is_empty() {
            return false;
        }
    }
    read_env_value(plobi_home_env_path, LAN_ENV_KEY)
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// Mirrors `electron/backend-command.ts::serveBackendArgs`.
/// Single-backend contract: never passes the profile selector flag.
pub fn serve_backend_spec() -> ServeSpec {
    let inherited = std::env::var(LAN_ENV_KEY).ok();
    let env_path = get_plobi_home().join(".env");
    let lan_mode = resolve_lan_mode(inherited.as_deref(), Some(&env_path));
    let (host, port) = if lan_mode {
        (LAN_BIND_HOST.to_string(), LAN_BIND_PORT.to_string())
    } else {
        (LOOPBACK_HOST.to_string(), LOOPBACK_PORT.to_string())
    };
    ServeSpec {
        args: vec![
            "serve".to_string(),
            "--host".to_string(),
            host.clone(),
            "--port".to_string(),
            port.clone(),
        ],
        lan_mode,
        host,
        port,
    }
}

/// Rewrites `serve` argv to legacy `dashboard --no-open` for older runtimes.
pub fn dashboard_fallback_args(args: &[String]) -> Vec<String> {
    let Some(pos) = args.iter().position(|a| a == "serve") else {
        return args.to_vec();
    };
    let mut out = Vec::with_capacity(args.len() + 1);
    out.extend_from_slice(&args[..pos]);
    out.push("dashboard".to_string());
    out.push("--no-open".to_string());
    out.extend_from_slice(&args[pos + 1..]);
    out
}

/// Mirrors `electron/backend-ready.ts::resolvePortAnnounceTimeoutMs`.
pub fn resolve_port_announce_timeout_ms() -> u64 {
    if let Ok(raw) = std::env::var("PLOBI_DESKTOP_PORT_ANNOUNCE_TIMEOUT_MS") {
        if let Ok(parsed) = raw.trim().parse::<u64>() {
            if parsed > 0 {
                return parsed.max(MIN_PORT_ANNOUNCE_TIMEOUT_MS);
            }
        }
    }
    DEFAULT_PORT_ANNOUNCE_TIMEOUT_MS
}

/// Parses `PLOBI_BACKEND_READY port=<N>` or `PLOBI_DASHBOARD_READY port=<N>`.
pub fn parse_ready_port(line: &str) -> Option<u16> {
    let trimmed = line.trim();
    let rest = trimmed
        .strip_prefix("PLOBI_BACKEND_READY ")
        .or_else(|| trimmed.strip_prefix("PLOBI_DASHBOARD_READY "))?;
    let port_str = rest.strip_prefix("port=")?;
    let digits: String = port_str
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u16>().ok().filter(|&p| p > 0)
}

/// Walks up from `current_dir` / `current_exe` to find the repo root containing
/// the Rust workspace (`Cargo.toml` + `crates/`) or legacy Python layout.
pub fn resolve_default_repo_root() -> Option<PathBuf> {
    let mut starts = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            starts.push(dir.to_path_buf());
        }
    }
    for start in starts {
        let mut cur = Some(start.as_path());
        while let Some(dir) = cur {
            if (dir.join("Cargo.toml").is_file() && dir.join("crates").is_dir())
                || dir
                    .join("legacy")
                    .join("plobi_cli")
                    .join("main.py")
                    .is_file()
                || dir.join("plobi_cli").join("main.py").is_file()
            {
                return Some(dir.to_path_buf());
            }
            cur = dir.parent();
        }
    }
    None
}

/// Locates the native Rust `plobi` binary beside `current_exe` or in `target/{debug,release}`.
///
/// Debug/dev builds prefer `target/debug` so a stale `target/release` binary never shadows
/// newly compiled gateway routes during local development.
pub fn resolve_rust_cli_binary(repo_root: Option<&Path>) -> Option<PathBuf> {
    resolve_rust_cli_binary_with_preference(repo_root, cfg!(debug_assertions))
}

fn resolve_rust_cli_binary_with_preference(
    repo_root: Option<&Path>,
    prefer_debug: bool,
) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "plobi.exe" } else { "plobi" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.is_file() && sibling != exe {
                return Some(sibling);
            }
        }
    }
    let root = repo_root?;
    let candidates = if prefer_debug {
        [
            root.join("target").join("debug").join(exe_name),
            root.join("target").join("release").join(exe_name),
        ]
    } else {
        [
            root.join("target").join("release").join(exe_name),
            root.join("target").join("debug").join(exe_name),
        ]
    };
    candidates.into_iter().find(|p| p.is_file())
}

/// Generates a per-process session token injected via `PLOBI_DASHBOARD_SESSION_TOKEN`.
pub fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    #[cfg(unix)]
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        use std::io::Read;
        if f.read_exact(&mut bytes).is_ok() {
            return bytes.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    format!("plobi-{pid:x}-{nanos:032x}")
}

/// Resolves `(program, prefix_args)` for launching the Python backend.
pub fn resolve_backend_command(repo_root: Option<&Path>) -> (String, Vec<String>) {
    if let Some(root) = repo_root {
        let candidates = [
            root.join(".venv").join("bin").join("python"),
            root.join("venv").join("bin").join("python"),
            root.join(".venv").join("Scripts").join("python.exe"),
            root.join("venv").join("Scripts").join("python.exe"),
        ];
        for cand in candidates {
            if cand.is_file() {
                return (
                    cand.to_string_lossy().to_string(),
                    vec!["-m".to_string(), "plobi_cli.main".to_string()],
                );
            }
        }
    }
    ("plobi".to_string(), Vec::new())
}

/// Opens `<plobi_home>/logs/<name>` in append mode for use as a child's stdio.
///
/// Installed macOS bundles run with stderr pointed at `/dev/null`, so the old
/// `Stdio::inherit()` silently discarded every gateway panic and every line the
/// child wrote to fd 2. Redirecting to a real file is the only way to keep that
/// output after the window closes.
fn append_stdio(name: &str) -> Stdio {
    let dir = plobi_core::logging::log_dir(&get_plobi_home());
    if std::fs::create_dir_all(&dir).is_err() {
        return Stdio::null();
    }
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(name))
    {
        Ok(file) => Stdio::from(file),
        Err(_) => Stdio::null(),
    }
}

async fn wait_for_ready_port(child: &mut Child, label: &str, relay_tag: &str) -> HostResult<u16> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{label} stdout pipe unavailable"))?;
    let mut lines = BufReader::new(stdout).lines();
    let deadline = Duration::from_millis(resolve_port_announce_timeout_ms());
    let port_result = timeout(deadline, async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(port) = parse_ready_port(&line) {
                return Ok(port);
            }
            // Lines emitted before the announcement (warnings, trace banners)
            // used to be swallowed here; forward them instead.
            if !line.trim().is_empty() {
                plobi_core::logging::relay(relay_tag, &line);
            }
        }
        Err(format!(
            "{label} exited before announcing its listening port"
        ))
    })
    .await;

    match port_result {
        Ok(Ok(p)) => {
            // Keep draining stdout in the background so the child never hits SIGPIPE/EPIPE
            // when writing subsequent log lines after startup announcement.
            //
            // These lines previously went nowhere: `while let Ok(Some(_))` dropped
            // every record, which is why a 0.5.0 install produced no gateway output
            // no matter what the gateway printed. Relay them into the host log.
            let tag = relay_tag.to_string();
            tokio::spawn(async move {
                while let Ok(Some(line)) = lines.next_line().await {
                    if !line.trim().is_empty() {
                        plobi_core::logging::relay(&tag, &line);
                    }
                }
            });
            Ok(p)
        }
        Ok(Err(msg)) => {
            let _ = child.kill().await;
            // Reap after killing: dropping a tokio child only detaches it, so a
            // failed spawn used to leave a zombie behind for the lifetime of the
            // host process.
            let _ = child.wait().await;
            Err(msg)
        }
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Err(format!(
                "Timed out waiting for {label} port announcement ({}ms)",
                deadline.as_millis()
            ))
        }
    }
}

/// Spawns the native Rust `plobi gateway` process and waits for port announcement.
pub async fn spawn_rust_gateway(repo_root: Option<PathBuf>) -> HostResult<BackendProcess> {
    let effective_root = repo_root.or_else(resolve_default_repo_root);
    let binary = resolve_rust_cli_binary(effective_root.as_deref())
        .ok_or("Native Rust `plobi` binary not found in target/{release,debug}")?;
    let spec = serve_backend_spec();
    let bind_addr = format!("{}:{}", spec.host, spec.port);
    let token = generate_session_token();

    let mut cmd = Command::new(&binary);
    cmd.args(["gateway", "--addr", &bind_addr])
        .env("PLOBI_DASHBOARD_SESSION_TOKEN", &token)
        .env("PLOBI_DESKTOP", "1")
        // 父进程已决议的 home 显式下传，避免子进程自行回退到不同目录。
        .env("PLOBI_HOME", get_plobi_home())
        .stdout(Stdio::piped())
        .stderr(append_stdio("gateway.stderr.log"))
        .kill_on_drop(true);
    if let Some(ref root) = effective_root {
        cmd.current_dir(root);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn Rust gateway `{}`: {e}", binary.display()))?;
    let port = wait_for_ready_port(&mut child, "Plobi Rust gateway", "gateway").await?;
    let host = if spec.lan_mode {
        LOOPBACK_HOST
    } else {
        &spec.host
    };
    Ok(BackendProcess {
        child,
        port,
        base_url: format!("http://{host}:{port}"),
        token,
    })
}

/// Spawns the single headless backend process and waits for port announcement.
pub async fn spawn_backend(repo_root: Option<PathBuf>) -> HostResult<BackendProcess> {
    let effective_root = repo_root.or_else(resolve_default_repo_root);
    let spec = serve_backend_spec();
    let (program, mut args) = resolve_backend_command(effective_root.as_deref());
    args.extend(spec.args.clone());
    let token = generate_session_token();

    let mut cmd = Command::new(&program);
    cmd.args(&args)
        .env("PLOBI_DASHBOARD_SESSION_TOKEN", &token)
        .env("PLOBI_DESKTOP", "1")
        // 父进程已决议的 home 显式下传，避免子进程自行回退到不同目录。
        .env("PLOBI_HOME", get_plobi_home())
        .stdout(Stdio::piped())
        .stderr(append_stdio("gateway.stderr.log"))
        .kill_on_drop(true);
    if let Some(ref root) = effective_root {
        cmd.current_dir(root);
        let legacy_dir = root.join("legacy");
        if legacy_dir.is_dir() {
            let mut paths = vec![legacy_dir];
            if let Some(existing) = std::env::var_os("PYTHONPATH") {
                paths.extend(std::env::split_paths(&existing));
            }
            if let Ok(joined) = std::env::join_paths(paths) {
                cmd.env("PYTHONPATH", joined);
            }
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn backend `{program}`: {e}"))?;
    let port = wait_for_ready_port(&mut child, "Plobi backend", "backend").await?;

    let host = if spec.lan_mode {
        LOOPBACK_HOST
    } else {
        &spec.host
    };
    let base_url = format!("http://{host}:{port}");

    Ok(BackendProcess {
        child,
        port,
        base_url,
        token,
    })
}

/// Spawns the backend using `PLOBI_BACKEND_MODE` (defaults to `RustGateway`).
pub async fn spawn_backend_auto(repo_root: Option<PathBuf>) -> HostResult<BackendProcess> {
    let env_val = std::env::var(BACKEND_MODE_ENV_KEY).ok();
    match resolve_backend_mode(env_val.as_deref()) {
        BackendMode::RustGateway => spawn_rust_gateway(repo_root).await,
        BackendMode::PythonLegacy => spawn_backend(repo_root).await,
    }
}

/// Fast HTTP readiness probe against `<base_url>/api/status`.
pub async fn probe_backend_ready(client: &reqwest::Client, base_url: &str) -> bool {
    let trimmed = base_url.trim_end_matches('/');
    if trimmed.is_empty() {
        return false;
    }
    let url = format!("{trimmed}/api/status");
    match client
        .get(&url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ready_port_markers_strictly() {
        assert_eq!(
            parse_ready_port("PLOBI_BACKEND_READY port=8765"),
            Some(8765)
        );
        assert_eq!(
            parse_ready_port("  PLOBI_DASHBOARD_READY port=41234 extra"),
            Some(41234)
        );
        assert_eq!(parse_ready_port("PLOBI_BACKEND_READY port=0"), None);
        assert_eq!(parse_ready_port("unrelated log line"), None);
    }

    #[test]
    fn rewrites_serve_to_dashboard_fallback() {
        let orig = vec!["serve".into(), "--host".into(), "127.0.0.1".into()];
        assert_eq!(
            dashboard_fallback_args(&orig),
            vec!["dashboard", "--no-open", "--host", "127.0.0.1"]
        );
    }

    #[test]
    fn lan_mode_only_enables_for_literal_one() {
        assert!(resolve_lan_mode(Some("1"), None));
        assert!(!resolve_lan_mode(Some("true"), None));
        assert!(!resolve_lan_mode(Some("0"), None));
        assert!(!resolve_lan_mode(None, None));
    }

    #[test]
    fn backend_mode_defaults_to_rust_and_accepts_python_legacy() {
        assert_eq!(resolve_backend_mode(None), BackendMode::RustGateway);
        assert_eq!(resolve_backend_mode(Some("")), BackendMode::RustGateway);
        assert_eq!(resolve_backend_mode(Some("auto")), BackendMode::RustGateway);
        assert_eq!(resolve_backend_mode(Some("rust")), BackendMode::RustGateway);
        assert_eq!(
            resolve_backend_mode(Some(" RUST ")),
            BackendMode::RustGateway
        );
        assert_eq!(
            resolve_backend_mode(Some("python")),
            BackendMode::PythonLegacy
        );
        assert_eq!(
            resolve_backend_mode(Some(" LEGACY ")),
            BackendMode::PythonLegacy
        );
    }

    #[test]
    fn resolve_default_repo_root_finds_legacy_layout() {
        let root = resolve_default_repo_root().expect("should detect repo root");
        assert!(root.join("Cargo.toml").is_file());
    }

    #[test]
    fn resolve_rust_cli_binary_prefers_debug_in_dev_and_release_otherwise() {
        let exe_name = if cfg!(windows) { "plobi.exe" } else { "plobi" };
        let tmp = std::env::temp_dir().join(format!("plobi-sidecar-bin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let debug_dir = tmp.join("target/debug");
        let release_dir = tmp.join("target/release");
        std::fs::create_dir_all(&debug_dir).unwrap();
        std::fs::create_dir_all(&release_dir).unwrap();
        let debug_bin = debug_dir.join(exe_name);
        let release_bin = release_dir.join(exe_name);
        std::fs::write(&debug_bin, b"debug").unwrap();
        std::fs::write(&release_bin, b"release").unwrap();

        assert_eq!(
            resolve_rust_cli_binary_with_preference(Some(&tmp), true),
            Some(debug_bin)
        );
        assert_eq!(
            resolve_rust_cli_binary_with_preference(Some(&tmp), false),
            Some(release_bin)
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
