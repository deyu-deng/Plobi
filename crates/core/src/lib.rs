use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub mod logging;

/// Unified result alias for host crates.
pub type HostResult<T> = Result<T, String>;

const KEYRING_SERVICE: &str = "com.plobi.desktop";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoomInfo {
    pub level: f64,
    pub percent: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub mode: String,
    pub base_url: Option<String>,
    pub token: Option<String>,
    pub profile: Option<String>,
    pub auth_mode: Option<String>,
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Resolves the active Plobi home directory (`$PLOBI_HOME`, falling back to `~/.plobi`).
pub fn get_plobi_home() -> PathBuf {
    if let Ok(raw) = std::env::var("PLOBI_HOME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(raw) = std::env::var("PLOBI_DEV_HOME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    // WP-DATA-ISOLATION: 开发构建与打包产物各自使用独立数据目录，
    // 避免两边抢同一份 config.yaml / agents/roster.json / souls / state.db。
    if cfg!(debug_assertions) {
        #[cfg(debug_assertions)]
        if let Some(dir) = dev_workspace_data_dir() {
            return dir;
        }
        return home_base().join(".plobi-dev");
    }
    packaged_data_dir()
}

fn home_base() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

/// 开发态数据目录名：与 `Plobi-Agent` 平级的顶层目录。
#[cfg(debug_assertions)]
const DEV_DATA_DIR_NAME: &str = "Plobi-Data";

/// 打包态数据目录名：与 Tauri `app_data_dir()` 的 bundle identifier 保持一致，
/// 落在平台规范的数据目录下
/// （macOS: `~/Library/Application Support/com.plobi.desktop`）。
const PACKAGED_DATA_DIR_NAME: &str = "com.plobi.desktop";

/// 开发构建的数据目录：从编译期源码路径上溯到工作区根
/// （同时含 `crates/` 与 `apps/` 的目录，即 `Plobi-Agent`），
/// 再取其父目录下的 `Plobi-Data`。仓库整体搬家后需重新构建。
#[cfg(debug_assertions)]
fn dev_workspace_data_dir() -> Option<PathBuf> {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    while dir.pop() {
        if dir.join("crates").is_dir() && dir.join("apps").is_dir() {
            return dir.parent().map(|p| p.join(DEV_DATA_DIR_NAME));
        }
    }
    None
}

/// 打包态数据目录：Windows 优先读取安装器写入的 `HKCU\Software\Plobi\DataDir`，
/// 其次回退平台数据目录，再取不到则回退 `~/.plobi`。
fn packaged_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Some(dir) = read_windows_installer_data_dir() {
        return dir;
    }
    dirs::data_dir()
        .map(|d| d.join(PACKAGED_DATA_DIR_NAME))
        .unwrap_or_else(|| home_base().join(".plobi"))
}

#[cfg(target_os = "windows")]
fn read_windows_installer_data_dir() -> Option<PathBuf> {
    let out = std::process::Command::new("reg")
        .args(["query", r"HKCU\Software\Plobi", "/v", "DataDir"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(idx) = trimmed.find("REG_SZ") {
            let val = trimmed[idx + "REG_SZ".len()..].trim();
            if !val.is_empty() {
                return Some(PathBuf::from(val));
            }
        }
    }
    None
}

/// Resolves the session-ledger home (`$PLOBI_STATE_HOME`, falling back to `get_plobi_home()`).
pub fn get_plobi_state_home() -> PathBuf {
    if let Ok(raw) = std::env::var("PLOBI_STATE_HOME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    get_plobi_home()
}

/// Default path to `state.db` (`<PLOBI_STATE_HOME>/state.db`).
pub fn get_default_state_db_path() -> PathBuf {
    get_plobi_state_home().join("state.db")
}

/// Shared root for a given home: `<root>/profiles/<name>` -> `<root>`, otherwise itself.
pub fn shared_root_for(home: &Path) -> PathBuf {
    if let Some(parent) = home.parent() {
        if parent.file_name().and_then(|n| n.to_str()) == Some("profiles") {
            if let Some(grandparent) = parent.parent() {
                return grandparent.to_path_buf();
            }
        }
    }
    home.to_path_buf()
}

/// Effective `config.yaml` path for `home` (prefers shared root when it exists).
pub fn config_path_for_home(home: &Path) -> PathBuf {
    let direct = home.join("config.yaml");
    let root = shared_root_for(home);
    if root == home {
        return direct;
    }
    let shared = root.join("config.yaml");
    if shared.exists() {
        shared
    } else {
        direct
    }
}

pub fn get_config_path() -> PathBuf {
    config_path_for_home(&get_plobi_home())
}

pub fn get_env_path() -> PathBuf {
    get_plobi_home().join(".env")
}

pub fn get_skills_dir() -> PathBuf {
    get_plobi_home().join("skills")
}

/// Reads a single `KEY=VALUE` entry from a `.env`-style file (matches `backend-command.ts`).
pub fn read_env_value(path: Option<&Path>, key: &str) -> Option<String> {
    let target = path?;
    if key.is_empty() {
        return None;
    }
    let text = fs::read_to_string(target).ok()?;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (candidate_key, rest) = line.split_once('=')?;
        if candidate_key.trim() != key {
            continue;
        }
        let mut value = rest.trim().to_string();
        if (value.starts_with('"') && value.len() >= 2)
            || (value.starts_with('\'') && value.len() >= 2)
        {
            let quote = value.chars().next()?;
            if let Some(close_idx) = value[1..].find(quote) {
                value = value[1..1 + close_idx].to_string();
            }
        } else if let Some(comment_idx) = value.find(" #") {
            value = value[..comment_idx].trim().to_string();
        }
        return if value.is_empty() { None } else { Some(value) };
    }
    None
}

/// Normalizes a profile/agent scope key to `None` when empty or whitespace-only.
pub fn connection_scope_key(profile: Option<&str>) -> Option<String> {
    let trimmed = profile?.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Stores a secret in the OS keychain (replaces Electron `safeStorage`).
pub fn secret_set(account: &str, value: &str) -> HostResult<()> {
    let entry = Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())?;
    entry.set_password(value).map_err(|e| e.to_string())
}

/// Retrieves a secret from the OS keychain, returning `None` if absent.
pub fn secret_get(account: &str) -> HostResult<Option<String>> {
    let entry = Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

/// Deletes a secret from the OS keychain. Missing entries are treated as success.
pub fn secret_delete(account: &str) -> HostResult<()> {
    let entry = Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plobi_home_isolates_dev_from_packaged_build() {
        let has_override = ["PLOBI_HOME", "PLOBI_DEV_HOME"].iter().any(|key| {
            std::env::var(key)
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
        });
        if has_override {
            return;
        }
        let name = get_plobi_home()
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        if cfg!(debug_assertions) {
            assert_eq!(name, "Plobi-Data");
        } else {
            assert_eq!(name, "com.plobi.desktop");
        }
    }

    #[test]
    fn shared_root_and_scope_key_behave_consistently() {
        let profile_home = Path::new("/tmp/plobi/profiles/work");
        assert_eq!(shared_root_for(profile_home), PathBuf::from("/tmp/plobi"));
        assert_eq!(
            shared_root_for(Path::new("/tmp/plobi")),
            PathBuf::from("/tmp/plobi")
        );
        assert_eq!(connection_scope_key(Some("  ")), None);
        assert_eq!(connection_scope_key(Some(" work ")), Some("work".into()));
    }

    #[test]
    fn read_env_value_handles_quotes_comments_and_blanks() {
        let tmp = std::env::temp_dir().join(format!("plobi-core-env-{}.env", std::process::id()));
        let content = "\
# comment
PLAIN=abc # inline comment
QUOTED=\"hello world\"
SINGLE='single val'
EMPTY=
";
        fs::write(&tmp, content).unwrap();
        assert_eq!(read_env_value(Some(&tmp), "PLAIN").as_deref(), Some("abc"));
        assert_eq!(
            read_env_value(Some(&tmp), "QUOTED").as_deref(),
            Some("hello world")
        );
        assert_eq!(
            read_env_value(Some(&tmp), "SINGLE").as_deref(),
            Some("single val")
        );
        assert_eq!(read_env_value(Some(&tmp), "EMPTY"), None);
        assert_eq!(read_env_value(Some(&tmp), "MISSING"), None);
        let _ = fs::remove_file(&tmp);
    }
}
