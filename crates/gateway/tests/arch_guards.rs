//! Backend & workspace architecture guards (migrated from Python pytest).
//!
//! Covers:
//! 1. ARCH-UI-MASTER §3.5: prevent resurrecting banned parallel `plobi/console` modules.
//! 2. WP-PROFILE-CANCEL: ensure the Rust CLI help text does not teach the retired `profile` concept.
//! 3. Single-backend contract: ensure `crates/sidecar/src/lib.rs` never passes `"--profile"`,
//!    internal crate dirs stay short-named without `plobi-`, and `tauri` stays isolated to `crates/shell`.

use std::fs;
use std::path::{Path, PathBuf};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

#[test]
fn no_banned_parallel_python_console_modules() {
    let root = repo_root();

    let banned_dirs = [
        root.join("plobi/console_v2"),
        root.join("plobi/api"),
        root.join("plobi/agents_api"),
    ];
    let present_dirs: Vec<String> = banned_dirs
        .iter()
        .filter(|p| p.exists())
        .map(|p| p.strip_prefix(&root).unwrap().display().to_string())
        .collect();
    assert!(
        present_dirs.is_empty(),
        "Banned parallel packages present: {present_dirs:?}"
    );

    let console_dir = if root.join("legacy/plobi").is_dir() {
        root.join("legacy/plobi/console")
    } else {
        root.join("plobi/console")
    };

    if console_dir.is_dir() {
        let allowed = ["__init__.py", "router.py"];
        let banned = [
            "service.py",
            "usage.py",
            "agents_api_service.py",
            "console_service.py",
            "chat_api.py",
            "credential_bridge.py",
            "registry_v2.py",
        ];

        for name in banned {
            let path = console_dir.join(name);
            assert!(
                !path.exists(),
                "Banned parallel layer resurrected: {}",
                path.strip_prefix(&root).unwrap().display()
            );
        }

        let mut extras = Vec::new();
        for entry in fs::read_dir(&console_dir).expect("read console dir") {
            let entry = entry.expect("dir entry");
            let file_name = entry.file_name().to_string_lossy().into_owned();
            if file_name.ends_with(".py") && !allowed.contains(&file_name.as_str()) {
                extras.push(file_name);
            }
        }
        assert!(
            extras.is_empty(),
            "plobi/console/ may only contain {allowed:?}; found extras: {extras:?}"
        );
    }
}

#[test]
fn cli_help_never_teaches_retired_profile_concept() {
    let root = repo_root();
    let cli_main = root.join("apps/cli/src/main.rs");
    let source = fs::read_to_string(&cli_main).expect("read apps/cli/src/main.rs");

    let mut offenders = Vec::new();
    for (idx, line) in source.lines().enumerate() {
        let trimmed = line.trim();
        let is_help_line = trimmed.starts_with("///")
            || trimmed.contains("about =")
            || trimmed.contains("long_about =")
            || trimmed.contains("help =");
        if is_help_line && trimmed.to_ascii_lowercase().contains("profile") {
            offenders.push(format!("{}: {}", idx + 1, trimmed));
        }
    }

    assert!(
        offenders.is_empty(),
        "apps/cli/src/main.rs help text still mentions retired concept `profile`:\n  {}",
        offenders.join("\n  ")
    );
}

#[test]
fn rust_workspace_keeps_crate_boundaries_and_single_backend_contract() {
    let root = repo_root();
    let crates_dir = root.join("crates");
    assert!(crates_dir.is_dir(), "missing crates/ directory");

    let mut crate_names = Vec::new();
    for entry in fs::read_dir(&crates_dir).expect("read crates/") {
        let entry = entry.expect("dir entry");
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        assert!(
            !name.starts_with("plobi-"),
            "crates/{name}: internal private crate dir must not use `plobi-` prefix"
        );
        crate_names.push(name);

        let cargo_toml = path.join("Cargo.toml");
        if cargo_toml.is_file() {
            let text = fs::read_to_string(&cargo_toml).expect("read crate Cargo.toml");
            let mut in_deps = false;
            for (idx, raw) in text.lines().enumerate() {
                let line = raw.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                if line.starts_with('[') && line.ends_with(']') {
                    let section = &line[1..line.len() - 1].trim();
                    in_deps = matches!(
                        *section,
                        "dependencies" | "build-dependencies" | "dev-dependencies"
                    );
                    continue;
                }
                if !in_deps {
                    continue;
                }
                if let Some((dep_key, _)) = line.split_once('=') {
                    let dep_key = dep_key.trim();
                    let crate_name = path.file_name().unwrap().to_string_lossy();
                    if crate_name != "shell" && dep_key.starts_with("tauri") {
                        panic!(
                            "crates/{crate_name}/Cargo.toml:{}: non-shell crate must not depend on `{dep_key}`",
                            idx + 1
                        );
                    }
                }
            }
        }
    }

    assert!(
        !crate_names.is_empty(),
        "expected at least one crate under crates/"
    );

    let sidecar_lib = crates_dir.join("sidecar/src/lib.rs");
    if sidecar_lib.is_file() {
        let source = fs::read_to_string(&sidecar_lib).expect("read sidecar lib.rs");
        for (idx, raw) in source.lines().enumerate() {
            let code = raw.split("//").next().unwrap_or("");
            assert!(
                !code.contains("\"--profile\""),
                "crates/sidecar/src/lib.rs:{}: single-backend contract forbids passing `--profile`",
                idx + 1
            );
        }
    }
}
