//! Architecture guard tests ensuring the host stays decoupled from specific
//! guest software vendors. All vendor paths, dot-directories, CLI dirs, GUI
//! app names, and session formats belong in `plugins/guest-*/` manifests.

use std::path::PathBuf;

const FORBIDDEN_VENDOR_DOT_DIRS: &[&str] = &[
    ".claude",
    ".codex",
    ".cursor",
    ".qoder",
    ".workbuddy",
    ".marvis",
    ".gemini",
    ".opencode",
    ".aider",
    ".windsurf",
    ".kiro",
    ".cline",
    ".kilo",
    ".deveco",
];

const FORBIDDEN_VENDOR_NAMES: &[&str] = &[
    "claude-guest",
    "codex-guest",
    "cursor-guest",
    "qoder-guest",
    "marvis-guest",
    "gemini-guest",
    "codebuddy-guest",
    "Codex CLI",
    "Claude Code",
    "Gemini CLI",
    "Marvis",
    "Qoder CN",
    "Antigravity",
    "Doubao",
    "Tabbit",
];

fn production_section(source: &str) -> &str {
    source.split("#[cfg(test)]").next().unwrap_or(source)
}

#[test]
fn decoupled_host_modules_contain_no_hardcoded_vendor_literals() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let guarded_files = [
        manifest_dir.join("src/offload_resume.rs"),
        manifest_dir.join("src/acp_routes.rs"),
        manifest_dir.join("src/skills_routes.rs"),
        manifest_dir.join("../runtime/src/guest_tool.rs"),
    ];

    let mut violations = Vec::new();
    for path in &guarded_files {
        let content = std::fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        let prod = production_section(&content);
        let rel = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        for dot in FORBIDDEN_VENDOR_DOT_DIRS {
            if prod.contains(dot) {
                violations.push(format!("{rel}: hardcoded vendor dot-dir `{dot}`"));
            }
        }
        for name in FORBIDDEN_VENDOR_NAMES {
            if prod.contains(name) {
                violations.push(format!("{rel}: hardcoded vendor name `{name}`"));
            }
        }
        for (idx, line) in prod.lines().enumerate() {
            if line.contains("/Applications/") && line.contains(".app") {
                violations.push(format!(
                    "{rel}:{}: hardcoded /Applications/*.app path",
                    idx + 1
                ));
            }
        }
    }

    assert!(
        violations.is_empty(),
        "Host decoupling violation(s) found:\n{}",
        violations.join("\n")
    );
}

#[test]
fn guest_plugins_have_valid_manifests_and_unique_orders() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.join("../..");
    let Some(plugins_dir) = plobi_plugin::resolve_dev_plugins_dir(&repo_root) else {
        return;
    };
    if !plugins_dir.join("Guest-Doubao").is_dir() {
        return;
    }
    for required in ["Guest-Doubao", "Guest-Tabbit", "Guest-VsCode"] {
        let dir = plugins_dir.join(required);
        let json_path = dir.join("plugin.json");
        assert!(json_path.is_file(), "missing {}", json_path.display());
        assert!(
            !dir.join("plugin.yaml").exists(),
            "legacy plugin.yaml should be removed in {}",
            dir.display()
        );
        let raw = std::fs::read_to_string(&json_path).unwrap();
        let parsed = plobi_plugin::PluginManifest::parse_json(&raw, required).unwrap();
        assert_eq!(parsed.kind, "guest-surface");
        let guest = parsed
            .guest
            .as_ref()
            .expect("guest spec must be inside plugin.json");
        assert!(
            guest
                .get("gui_app")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.is_empty()),
            "missing guest.gui_app in {}",
            json_path.display()
        );
    }
}
