use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredConnection {
    #[serde(default = "default_mode")]
    pub(crate) mode: String,
    #[serde(default)]
    pub(crate) remote_url: String,
    #[serde(default = "default_auth_mode")]
    pub(crate) remote_auth_mode: String,
    #[serde(default)]
    pub(crate) remote_token: String,
    #[serde(default)]
    pub(crate) cloud_org: String,
}

pub(crate) fn default_mode() -> String {
    "local".to_string()
}

pub(crate) fn default_auth_mode() -> String {
    "token".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopConfigFile {
    #[serde(default)]
    pub(crate) profile: Option<String>,
    #[serde(default)]
    pub(crate) update_branch: Option<String>,
    #[serde(default)]
    pub(crate) connection: StoredConnection,
    #[serde(default)]
    pub(crate) per_profile: HashMap<String, StoredConnection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConnectionConfigDto {
    pub env_override: bool,
    pub mode: String,
    pub profile: Option<String>,
    pub remote_auth_mode: String,
    pub remote_oauth_connected: bool,
    pub remote_token_preview: Option<String>,
    pub remote_token_set: bool,
    pub remote_url: String,
    pub cloud_org: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConnectionConfigInputDto {
    pub mode: String,
    pub profile: Option<String>,
    pub remote_auth_mode: Option<String>,
    pub remote_token: Option<String>,
    pub remote_url: Option<String>,
    #[allow(dead_code)]
    pub cloud_org: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConnectionTestResultDto {
    pub base_url: String,
    pub ok: bool,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveProfileDto {
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTargetDto {
    pub binary: bool,
    pub byte_size: Option<u64>,
    pub kind: String,
    pub label: String,
    pub large: bool,
    pub language: Option<String>,
    pub mime_type: Option<String>,
    pub path: Option<String>,
    pub preview_kind: String,
    pub render_mode: String,
    pub source: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchNameDto {
    pub branch: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusDto {
    pub supported: bool,
    pub update_available: Option<bool>,
    pub channel: String,
    pub branch: Option<String>,
    pub current_branch: Option<String>,
    pub reason: Option<String>,
    pub behind: Option<u64>,
    pub current_sha: Option<String>,
    pub target_sha: Option<String>,
    pub dirty: Option<bool>,
    pub fetched_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootProgressDto {
    pub error: Option<String>,
    pub fake_mode: bool,
    pub message: String,
    pub phase: String,
    pub progress: u8,
    pub running: bool,
    pub sidecars: Vec<Value>,
    pub timestamp: u64,
}
