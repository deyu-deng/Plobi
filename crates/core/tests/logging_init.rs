//! End-to-end check that the logger actually writes to disk.
//!
//! Kept as a single integration test on purpose: the logger installs a
//! process-wide sink through a `OnceLock`, so only the *first* `init` in a
//! process takes effect. Splitting these assertions across several `#[test]`
//! functions would make the losers silently write into the winner's file and
//! the results would depend on thread scheduling.
//!
//! Regression guard for 0.5.0: the installed bundle produced no log files at
//! all, `<plobi_home>/logs/desktop.log` never existed, and the "reveal logs"
//! action degraded to opening the bare directory.

use std::fs;
use std::path::PathBuf;

fn scratch_home(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("plobi-log-int-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn logger_writes_files_records_and_errors() {
    let home = scratch_home("e2e");

    // --- init creates the live file at the path the shell advertises ---------
    let path = plobi_core::logging::init(&home, "desktop");
    assert_eq!(path, home.join("logs").join("desktop.log"));
    assert!(path.is_file(), "init must create the live log file");

    // --- plain records land in the live file --------------------------------
    plobi_core::logging::info("hello from the shell");
    plobi_core::logging::warn("something looks off");

    let body = fs::read_to_string(&path).unwrap();
    assert!(body.contains("hello from the shell"), "body: {body}");
    assert!(body.contains("something looks off"), "body: {body}");
    assert!(body.contains("[INFO ]"), "level tag missing: {body}");
    assert!(body.contains("[WARN ]"), "level tag missing: {body}");

    // Every record starts with a local timestamp, `YYYY-MM-DD HH:MM:SS`.
    for line in body.lines().filter(|l| !l.trim().is_empty()) {
        assert_eq!(&line[4..5], "-", "date separator: {line}");
        assert_eq!(&line[7..8], "-", "date separator: {line}");
        assert_eq!(&line[10..11], " ", "date/time separator: {line}");
        assert_eq!(&line[13..14], ":", "time separator: {line}");
        assert_eq!(&line[16..17], ":", "time separator: {line}");
    }

    // --- WARN/ERROR are mirrored, INFO is not -------------------------------
    plobi_core::logging::error("boom");
    let errors = fs::read_to_string(home.join("logs").join("errors.log")).unwrap();
    assert!(errors.contains("boom"), "errors.log: {errors}");
    assert!(
        errors.contains("something looks off"),
        "warn must be mirrored: {errors}"
    );
    assert!(
        !errors.contains("hello from the shell"),
        "info must not pollute errors.log: {errors}"
    );

    // --- relay keeps child output on one line, payload untouched ------------
    plobi_core::logging::relay("gateway", "  PL0BI_BACKEND_READY port=51234\n");
    let body = fs::read_to_string(&path).unwrap();
    assert!(
        body.contains("[gateway]   PL0BI_BACKEND_READY port=51234"),
        "relayed line must keep its leading spaces and drop only the newline: {body}"
    );

    // --- a second init reports its own path but does not steal the sink -----
    let second = plobi_core::logging::init(&home, "gateway");
    assert_eq!(second, home.join("logs").join("gateway.log"));
    assert!(
        !second.is_file(),
        "the loser of the init race must not silently take writes"
    );
    plobi_core::logging::info("still routed to the first sink");
    assert!(fs::read_to_string(&path)
        .unwrap()
        .contains("still routed to the first sink"));

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn logging_before_init_does_not_panic() {
    // A panic in the logger during early boot would be worse than losing lines:
    // the panic hook itself logs, so it would recurse.
    plobi_core::logging::info("dropped, no sink yet");
    plobi_core::logging::error("dropped, no sink yet");
}
