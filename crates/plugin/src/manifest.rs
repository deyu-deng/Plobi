//! Language-agnostic `plugin.json` / `manifest.json` specification.
//!
//! Decouples the Rust host from plugin implementation languages:
//! - UI panels are served as static Web bundles from `<plugin-dir>/ui/` via `plobi-plugin://`.
//! - Tool / data backends attach via MCP (`stdio` or `streamable_http`, JSON-RPC 2.0).
//! - Autonomous agent backends attach via ACP (`stdio`, JSON-RPC 2.0).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub const MANIFEST_FILENAMES: &[&str] = &["plugin.json", "manifest.json"];

/// Returns `true` if `name` is a single safe directory/plugin identifier with no traversal chars.
pub fn is_safe_plugin_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.contains("..")
        && !name.starts_with('.')
}

/// Optional MCP backend declaration allowing any language (Python, Node, Go, Rust, Shell)
/// to provide tools over JSON-RPC 2.0.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "transport", rename_all = "snake_case")]
pub enum PluginMcpBackend {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    StreamableHttp {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
}

/// Optional upstream release source declaration for independently released plugins.
/// Allows the host and Plobi Agent to check, fork, release, and update a plugin
/// independently of the main desktop application.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginUpstreamManifest {
    /// Repository URL or `owner/repo` slug.
    #[serde(default)]
    pub repo: String,
    /// Default branch for inspecting or patching plugin source.
    #[serde(default)]
    pub branch: Option<String>,
    /// Optional release API URL returning latest release metadata.
    #[serde(default)]
    pub release_api: Option<String>,
    /// Optional glob/suffix pattern matching downloadable archive assets (e.g. `*.tar.gz`).
    #[serde(default)]
    pub asset_pattern: Option<String>,
    /// Optional relative path to `plugin.json` inside the upstream repository (for multi-plugin repos).
    #[serde(default)]
    pub manifest_path: Option<String>,
    /// Optional checksum URL or sidecar asset URL for archive verification.
    #[serde(default)]
    pub sha256_url: Option<String>,
}

impl PluginUpstreamManifest {
    /// Returns `true` if a non-empty repository identifier is configured.
    pub fn has_repo(&self) -> bool {
        !self.repo.trim().is_empty()
    }
}

/// Optional ACP external-agent backend declaration over `stdio` JSON-RPC 2.0.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginAcpBackend {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

/// Optional projection declaration allowing a guest plugin to declare where the
/// host should sync canonical Skills, MCP servers, and `AGENTS.md` instructions.
/// Keeps vendor config paths and formats out of host code.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GuestProjectionManifest {
    #[serde(default)]
    pub skills_dir: Option<String>,
    /// `"symlink"` (default) or `"copy"`.
    #[serde(default)]
    pub skills_strategy: Option<String>,
    #[serde(default)]
    pub mcp_config_path: Option<String>,
    /// `"json"` (default) or `"toml"`.
    #[serde(default)]
    pub mcp_format: Option<String>,
    /// Root table/key holding MCP servers (default: `"mcpServers"` for JSON, `"mcp_servers"` for TOML).
    #[serde(default)]
    pub mcp_root_key: Option<String>,
    #[serde(default)]
    pub instructions_path: Option<String>,
}

/// Optional dynamic catalog backend declaration allowing any plugin to expose
/// configurable cards (id, name, icon, description) without hardcoding plugin
/// logic in the host.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginCatalogBackend {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

/// Optional local HTTP sidecar service declaration allowing a plugin to run its
/// own long-lived runtime process behind `/api/plugins/<name>/service/*`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginServiceManifest {
    #[serde(default = "default_service_transport")]
    pub transport: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub health: Option<String>,
}

fn default_service_transport() -> String {
    "http".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginLocaleStrings {
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginCollection {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub order: i32,
    #[serde(default)]
    pub i18n: BTreeMap<String, String>,
}

/// Virtuoso specialist role declaration inside `plugin.json` (e.g. `plugins/virtuosos/plugin.json`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VirtuosoRoleManifest {
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub mark: String,
    #[serde(default)]
    pub duty: String,
    #[serde(default)]
    pub default_capabilities: Vec<String>,
    #[serde(default)]
    pub default_toolsets: Vec<String>,
}

/// Optional environment variable declaration inside `plugin.json` (used by `model-provider`
/// plugins so the host never hardcodes provider catalogs).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProviderEnvVarManifest {
    pub key: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub provider_label: String,
    #[serde(default = "default_env_category")]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub advanced: bool,
    #[serde(default = "default_true")]
    pub is_password: bool,
}

fn default_env_category() -> String {
    "provider".to_string()
}

/// Declares that a `model-provider` plugin is account/session based (OAuth, CLI
/// subscription, cloud credential chain) instead of a plain API-key entry.
///
/// The host derives the desktop Settings → Providers "accounts" rows from these
/// declarations, so no provider list is hardcoded in the gateway.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProviderAuthManifest {
    /// Provider slug surfaced to the dashboard. Defaults to the plugin directory
    /// name with the `provider-` prefix stripped.
    #[serde(default)]
    pub slug: String,
    /// Display name override. Empty falls back to the plugin `display_name`.
    #[serde(default)]
    pub label: String,
    /// `oauth_device_code` | `oauth_external` | `oauth_minimax` |
    /// `external_process` | `copilot` | `api_key`.
    #[serde(default)]
    pub auth: String,
    /// `device_code` | `external` | `pkce` — how the desktop drives the login.
    #[serde(default)]
    pub flow: String,
    /// Command surfaced to the user for CLI-driven flows.
    #[serde(default)]
    pub cli_command: String,
    /// Command that clears external credentials; `None` when unknown.
    #[serde(default)]
    pub disconnect_command: Option<String>,
    #[serde(default)]
    pub docs_url: String,
}

impl ProviderAuthManifest {
    /// Resolved provider slug: explicit `slug`, else `dir_name` minus `model-` / `provider-` prefix (case-insensitive).
    pub fn resolved_slug(&self, dir_name: &str) -> String {
        if !self.slug.trim().is_empty() {
            return self.slug.trim().to_string();
        }
        let lower = dir_name.to_ascii_lowercase();
        if let Some(rest) = lower
            .strip_prefix("model-")
            .or_else(|| lower.strip_prefix("provider-"))
        {
            return rest.to_string();
        }
        lower
    }

    /// Resolved flow: explicit `flow` wins, else inferred from `auth`.
    pub fn resolved_flow(&self) -> &str {
        if !self.flow.trim().is_empty() {
            return self.flow.trim();
        }
        match self.auth.trim() {
            "oauth_device_code" | "oauth_minimax" => "device_code",
            "oauth_pkce" => "pkce",
            _ => "external",
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_context_tier() -> String {
    "context".to_string()
}

fn default_context_scope() -> String {
    "all".to_string()
}

/// Declarative context injection entry inside `plugin.json`.
///
/// Plugins declare what context they want injected into the ordered system
/// prompt pipeline instead of hardcoding host-side prompt paths.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContextInjectionManifest {
    #[serde(default)]
    pub id: String,
    /// `stable` | `context` | `volatile` (default: `context`).
    #[serde(default = "default_context_tier")]
    pub tier: String,
    /// `all` | `conductor` | `principal` (default: `all`).
    #[serde(default = "default_context_scope")]
    pub scope: String,
    /// Ascending sort order within the tier (lower values appear earlier).
    #[serde(default)]
    pub order: i32,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub max_chars: Option<usize>,
}

/// Declarative private setting option for `select` fields in `settings_schema`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginSettingOption {
    pub value: String,
    #[serde(default)]
    pub label: String,
}

/// Declarative private setting field inside `plugin.json`.
///
/// Plugins declare private configuration (e.g. collector groups, key modes, local
/// paths) here instead of leaking plugin-specific controls into host Settings pages.
/// The host renders these generically inside Plugin Detail View.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PluginSettingFieldManifest {
    pub key: String,
    #[serde(default)]
    pub label: String,
    /// `string` | `password` | `boolean` | `number` | `select` | `list` | `directory` | `conversations`.
    #[serde(rename = "type", default = "default_setting_type")]
    pub field_type: String,
    #[serde(default)]
    pub default: Option<Value>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub options: Vec<PluginSettingOption>,
}

fn default_setting_type() -> String {
    "string".to_string()
}

/// Orthogonal axis 1: where the plugin comes from / its trust tier.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PluginOrigin {
    Official,
    Community,
    LocalCreated,
    System,
}

impl PluginOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Community => "community",
            Self::LocalCreated => "local-created",
            Self::System => "system",
        }
    }

    /// Whether this plugin's files may be edited or replaced in place.
    /// Plugins from external sources (Plobi or community developers) and system plugins
    /// are equal and read-only; only user-authored local plugins are replaceable.
    pub fn is_replaceable(self) -> bool {
        matches!(self, Self::LocalCreated)
    }
}

/// Orthogonal axis 2: functional domain category displayed in the host UI.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PluginCategory {
    Productivity,
    Workspace,
    Knowledge,
    Comms,
    Models,
    Agents,
    Media,
    Sources,
    Core,
}

impl PluginCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Productivity => "productivity",
            Self::Workspace => "workspace",
            Self::Knowledge => "knowledge",
            Self::Comms => "comms",
            Self::Models => "models",
            Self::Agents => "agents",
            Self::Media => "media",
            Self::Sources => "sources",
            Self::Core => "core",
        }
    }

    pub fn parse_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "productivity" => Some(Self::Productivity),
            "workspace" => Some(Self::Workspace),
            "knowledge" => Some(Self::Knowledge),
            "comms" => Some(Self::Comms),
            "models" => Some(Self::Models),
            "agents" => Some(Self::Agents),
            "media" => Some(Self::Media),
            "sources" => Some(Self::Sources),
            "core" => Some(Self::Core),
            _ => None,
        }
    }
}

/// Orthogonal axis 3: how the plugin executes relative to the host.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PluginRuntime {
    McpStdio,
    McpHttp,
    AcpGuest,
    Provider,
    HostEnhanced,
    SkillOnly,
    UiOnly,
}

impl PluginRuntime {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::McpStdio => "mcp-stdio",
            Self::McpHttp => "mcp-http",
            Self::AcpGuest => "acp-guest",
            Self::Provider => "provider",
            Self::HostEnhanced => "host-enhanced",
            Self::SkillOnly => "skill-only",
            Self::UiOnly => "ui-only",
        }
    }
}

/// Normalized, language-agnostic plugin manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub origin: Option<PluginOrigin>,
    #[serde(default)]
    pub runtime: Option<PluginRuntime>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub collection: Option<PluginCollection>,
    #[serde(default)]
    pub category: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub developer: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_ui_entry")]
    pub ui_entry: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub slots: Vec<Value>,
    #[serde(default)]
    pub toolsets: Vec<Value>,
    #[serde(default)]
    pub host_tools: Vec<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub data_dirs: Vec<String>,
    #[serde(default)]
    pub virtuosos: Vec<VirtuosoRoleManifest>,
    #[serde(default)]
    pub env_vars: Vec<ProviderEnvVarManifest>,
    #[serde(default)]
    pub context: Vec<ContextInjectionManifest>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub optional_permissions: Vec<String>,
    #[serde(default)]
    pub experimental: bool,
    #[serde(default)]
    pub provider: Option<ProviderAuthManifest>,
    #[serde(default)]
    pub mcp: Option<PluginMcpBackend>,
    #[serde(default)]
    pub acp: Option<PluginAcpBackend>,
    #[serde(default)]
    pub projection: Option<GuestProjectionManifest>,
    #[serde(default)]
    pub catalog: Option<PluginCatalogBackend>,
    #[serde(default)]
    pub service: Option<PluginServiceManifest>,
    #[serde(default)]
    pub settings_schema: Vec<PluginSettingFieldManifest>,
    #[serde(default)]
    pub upstream: Option<PluginUpstreamManifest>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub i18n: BTreeMap<String, PluginLocaleStrings>,
    #[serde(default)]
    pub guest: Option<Value>,
}

fn default_version() -> String {
    "0.0.0".to_string()
}

fn default_ui_entry() -> String {
    "index.html".to_string()
}

impl PluginManifest {
    /// Creates a minimal fallback manifest for directories lacking `plugin.json`/`manifest.json`.
    pub fn fallback(dir_name: &str) -> Self {
        Self {
            name: dir_name.to_string(),
            display_name: String::new(),
            origin: None,
            runtime: None,
            kind: String::new(),
            collection: None,
            category: String::new(),
            version: default_version(),
            developer: String::new(),
            description: String::new(),
            ui_entry: default_ui_entry(),
            extensions: Vec::new(),
            slots: Vec::new(),
            toolsets: Vec::new(),
            host_tools: Vec::new(),
            skills: Vec::new(),
            data_dirs: Vec::new(),
            virtuosos: Vec::new(),
            env_vars: Vec::new(),
            context: Vec::new(),
            capabilities: Vec::new(),
            permissions: Vec::new(),
            optional_permissions: Vec::new(),
            experimental: false,
            provider: None,
            mcp: None,
            acp: None,
            projection: None,
            catalog: None,
            service: None,
            settings_schema: Vec::new(),
            upstream: None,
            aliases: Vec::new(),
            i18n: BTreeMap::new(),
            guest: None,
        }
    }

    /// Returns `true` if `query` matches this plugin's canonical `name`, `dir_name`,
    /// or any declared `aliases` (case-insensitive).
    pub fn matches_id(&self, dir_name: &str, query: &str) -> bool {
        let q = query.trim();
        if q.is_empty() {
            return false;
        }
        self.name.eq_ignore_ascii_case(q)
            || dir_name.eq_ignore_ascii_case(q)
            || self.aliases.iter().any(|a| a.eq_ignore_ascii_case(q))
    }

    /// Parses a JSON manifest string, filling `name` from `fallback_dir` when omitted.
    pub fn parse_json(raw: &str, fallback_dir: &str) -> Result<Self, serde_json::Error> {
        let mut parsed: Self = serde_json::from_str(raw)?;
        if parsed.name.trim().is_empty() {
            parsed.name = fallback_dir.to_string();
        }
        if parsed.version.trim().is_empty() {
            parsed.version = default_version();
        }
        if parsed.ui_entry.trim().is_empty() {
            parsed.ui_entry = default_ui_entry();
        }
        Ok(parsed)
    }

    /// Returns `true` if this plugin exposes any cross-language backend (`mcp` or `acp`).
    pub fn has_backend(&self) -> bool {
        self.mcp.is_some() || self.acp.is_some()
    }

    /// Resolves effective origin, enforcing host trust boundaries: non-bundled plugins
    /// cannot self-promote to `system` or `official`.
    pub fn resolved_origin(&self, bundled: bool) -> PluginOrigin {
        match (self.origin, bundled) {
            (Some(PluginOrigin::System), true) => PluginOrigin::System,
            (Some(PluginOrigin::Official), true) => PluginOrigin::Official,
            (Some(PluginOrigin::Community), _) => PluginOrigin::Community,
            (Some(PluginOrigin::LocalCreated), _) => PluginOrigin::LocalCreated,
            (Some(PluginOrigin::System | PluginOrigin::Official), false) => {
                PluginOrigin::LocalCreated
            }
            (None, true) => PluginOrigin::Official,
            (None, false) => PluginOrigin::LocalCreated,
        }
    }

    /// Parses the declared `category` into the closed `PluginCategory` enum if valid.
    pub fn resolved_category(&self) -> Option<PluginCategory> {
        PluginCategory::parse_str(&self.category)
    }

    /// Resolves effective runtime from explicit `runtime` or attached backends.
    pub fn resolved_runtime(&self) -> PluginRuntime {
        if let Some(rt) = self.runtime {
            return rt;
        }
        match &self.mcp {
            Some(PluginMcpBackend::Stdio { .. }) => return PluginRuntime::McpStdio,
            Some(PluginMcpBackend::StreamableHttp { .. }) => return PluginRuntime::McpHttp,
            None => {}
        }
        if self.acp.is_some() || self.kind == "guest-surface" {
            return PluginRuntime::AcpGuest;
        }
        if self.provider.is_some() || self.kind == "model-provider" {
            return PluginRuntime::Provider;
        }
        if !self.skills.is_empty() && self.slots.is_empty() {
            return PluginRuntime::SkillOnly;
        }
        PluginRuntime::UiOnly
    }

    /// Validates this manifest against the 3-axis plugin contract and returns warnings.
    pub fn validate(&self) -> Vec<String> {
        let mut warnings = Vec::new();
        if self.origin.is_none() {
            warnings.push("missing required 'origin' field".to_string());
        }
        if self.category.trim().is_empty() {
            warnings.push("missing required 'category' field".to_string());
        } else if self.resolved_category().is_none() {
            warnings.push(format!("invalid 'category' value: '{}'", self.category));
        }
        if self.runtime.is_none() {
            warnings.push("missing required 'runtime' field".to_string());
        }
        match self.runtime {
            Some(PluginRuntime::McpStdio)
                if !matches!(self.mcp, Some(PluginMcpBackend::Stdio { .. })) =>
            {
                warnings.push("runtime 'mcp-stdio' requires a stdio 'mcp' backend".to_string());
            }
            Some(PluginRuntime::McpHttp)
                if !matches!(self.mcp, Some(PluginMcpBackend::StreamableHttp { .. })) =>
            {
                warnings.push(
                    "runtime 'mcp-http' requires a streamable_http 'mcp' backend".to_string(),
                );
            }
            Some(PluginRuntime::AcpGuest)
                if self.acp.is_none() && self.kind != "guest-surface" =>
            {
                warnings.push(
                    "runtime 'acp-guest' requires an 'acp' backend or guest-surface declaration"
                        .to_string(),
                );
            }
            _ => {}
        }
        if let Some(ref upstream) = self.upstream {
            if !upstream.has_repo() {
                warnings.push("upstream declaration is missing required 'repo' field".to_string());
            }
            if let Some(ref api) = upstream.release_api {
                let trimmed = api.trim();
                if !trimmed.is_empty()
                    && !trimmed.starts_with("http://")
                    && !trimmed.starts_with("https://")
                {
                    warnings.push(format!(
                        "upstream.release_api must be an http(s) URL: '{trimmed}'"
                    ));
                }
            }
            if let Some(ref sha_url) = upstream.sha256_url {
                let trimmed = sha_url.trim();
                if !trimmed.is_empty()
                    && !trimmed.starts_with("http://")
                    && !trimmed.starts_with("https://")
                {
                    warnings.push(format!(
                        "upstream.sha256_url must be an http(s) URL: '{trimmed}'"
                    ));
                }
            }
        }
        warnings
    }
}

/// Loads `plugin.json` or `manifest.json` from `plugin_dir` if present.
/// Returns `(manifest, has_manifest_file)`.
pub fn load_manifest(plugin_dir: &Path, dir_name: &str) -> (PluginManifest, bool) {
    for fname in MANIFEST_FILENAMES {
        let candidate = plugin_dir.join(fname);
        if candidate.is_file() {
            if let Ok(raw) = fs::read_to_string(&candidate) {
                if let Ok(manifest) = PluginManifest::parse_json(&raw, dir_name) {
                    return (manifest, true);
                }
            }
            return (PluginManifest::fallback(dir_name), true);
        }
    }
    (PluginManifest::fallback(dir_name), false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_cross_language_mcp_and_acp_manifest() {
        let raw = json!({
            "name": "office",
            "display_name": "pluginNames.file-handlers-office",
            "kind": "ui",
            "collection": {
                "id": "file-handlers",
                "name": "pluginNames.collections.file-handlers",
                "order": 25
            },
            "category": "office",
            "version": "1.2.0",
            "developer": "Plobi",
            "description": "Office converter plugin",
            "extensions": [".docx", ".xlsx"],
            "slots": [{ "id": "office-panel", "title": "Office" }],
            "toolsets": [{ "key": "office", "label": "Office" }],
            "skills": ["skills"],
            "data_dirs": ["cache", "exports"],
            "virtuosos": [{
                "key": "docs",
                "label": "Docs",
                "mark": "D",
                "duty": "Handle office docs",
                "default_capabilities": ["read_files"],
                "default_toolsets": ["filesystem"]
            }],
            "context": [{
                "id": "office-rules",
                "tier": "context",
                "scope": "all",
                "order": 40,
                "content": "Prefer preserving document formatting.",
                "files": ["context.md"]
            }],
            "capabilities": ["fs:read", "fs:write"],
            "mcp": {
                "transport": "stdio",
                "command": "python3",
                "args": ["server.py"]
            },
            "acp": {
                "command": "node",
                "args": ["agent.mjs"],
                "capabilities": ["document"]
            }
        })
        .to_string();

        let m = PluginManifest::parse_json(&raw, "office-dir").unwrap();
        assert_eq!(m.name, "office");
        assert_eq!(m.display_name, "pluginNames.file-handlers-office");
        assert_eq!(m.kind, "ui");
        assert_eq!(m.collection.as_ref().unwrap().id, "file-handlers");
        assert_eq!(m.collection.as_ref().unwrap().order, 25);
        assert_eq!(m.category, "office");
        assert_eq!(m.extensions, vec![".docx", ".xlsx"]);
        assert_eq!(m.toolsets.len(), 1);
        assert_eq!(m.skills, vec!["skills"]);
        assert_eq!(m.data_dirs, vec!["cache", "exports"]);
        assert_eq!(m.virtuosos.len(), 1);
        assert_eq!(m.virtuosos[0].key, "docs");
        assert_eq!(m.context.len(), 1);
        assert_eq!(m.context[0].id, "office-rules");
        assert_eq!(m.context[0].tier, "context");
        assert_eq!(m.context[0].scope, "all");
        assert_eq!(m.context[0].order, 40);
        assert_eq!(m.context[0].files, vec!["context.md"]);
        assert_eq!(m.developer, "Plobi");
        assert_eq!(m.ui_entry, "index.html");
        assert!(m.has_backend());
        assert_eq!(m.capabilities, vec!["fs:read", "fs:write"]);
        assert!(matches!(m.mcp, Some(PluginMcpBackend::Stdio { .. })));
        assert!(m.acp.is_some());
    }

    #[test]
    fn fallback_and_safe_name_guards_work() {
        let m = PluginManifest::parse_json("{}", "agenda").unwrap();
        assert_eq!(m.name, "agenda");
        assert_eq!(m.version, "0.0.0");
        assert!(!m.has_backend());

        assert!(is_safe_plugin_name("agenda"));
        assert!(is_safe_plugin_name("delegation-guard"));
        assert!(!is_safe_plugin_name("../etc"));
        assert!(!is_safe_plugin_name("a/b"));
        assert!(!is_safe_plugin_name(".hidden"));
        assert!(!is_safe_plugin_name(""));
    }

    #[test]
    fn parses_and_validates_upstream_manifest_metadata() {
        let https = "https";
        let ftp = "ftp";
        let raw = json!({
            "name": "source-zju",
            "origin": "official",
            "category": "sources",
            "runtime": "mcp-stdio",
            "mcp": { "transport": "stdio", "command": "python3", "args": ["mcp_server.py"] },
            "upstream": {
                "repo": "org/plobi-plugins",
                "branch": "main",
                "release_api": format!("{https}://example.invalid/releases/latest"),
                "asset_pattern": "source-zju-*.tar.gz",
                "manifest_path": "source-zju/plugin.json",
                "sha256_url": format!("{https}://example.invalid/plugins/source-zju/latest.sha256")
            }
        })
        .to_string();

        let m = PluginManifest::parse_json(&raw, "source-zju").unwrap();
        let u = m.upstream.as_ref().expect("upstream should parse");
        assert!(u.has_repo());
        assert_eq!(u.branch.as_deref(), Some("main"));
        assert_eq!(u.asset_pattern.as_deref(), Some("source-zju-*.tar.gz"));
        assert_eq!(u.manifest_path.as_deref(), Some("source-zju/plugin.json"));
        assert!(m.validate().is_empty());

        let bad_raw = json!({
            "name": "bad-upstream",
            "origin": "community",
            "category": "sources",
            "runtime": "skill-only",
            "upstream": {
                "repo": "",
                "release_api": format!("{ftp}://example.invalid/release")
            }
        })
        .to_string();
        let bad = PluginManifest::parse_json(&bad_raw, "bad-upstream").unwrap();
        let warnings = bad.validate();
        assert!(warnings.iter().any(|w| w.contains("missing required 'repo'")));
        assert!(warnings.iter().any(|w| w.contains("upstream.release_api")));
    }
}
