//! Minimal, dependency-light file logger shared by every Plobi process.
//!
//! ## Why this module exists
//!
//! 0.5.0 shipped without any application-level logging: the Python
//! `plobi_logging` module was deleted during the Rust migration and nothing
//! replaced it. Installed builds therefore wrote nothing to
//! `<plobi_home>/logs`, `plobi_reveal_logs` degraded to opening the bare
//! directory, and every `eprintln!` in the shell vanished because the bundle's
//! stderr points at `/dev/null`.
//!
//! ## Design constraints
//!
//! * No new crate downloads: timing comes from `jiff`, already in the graph via
//!   `trash`. `tracing-subscriber` is deliberately *not* pulled in — three extra
//!   crates of build time for what is, today, a handful of call sites.
//! * The two process roles log to distinct stems so a single `tail -f` per file
//!   is enough to follow either side: `desktop.log` (shell) and `gateway.log`
//!   (the `plobi gateway` child).
//! * `WARN`/`ERROR` lines are mirrored into `errors.log`, matching the file the
//!   Python implementation used to leave behind.
//! * Rotation is size based and keeps the live file at a stable
//!   `<stem>.log` path, because `plobi_fs::resolve_logs_target_with_log_dir`
//!   looks for exactly `desktop.log`.
//! * Logging must never panic, never recurse into itself and never fail a
//!   caller: every filesystem error is swallowed.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

/// Archived log files older than this are removed during rotation.
pub const RETENTION_DAYS: u64 = 7;
/// A live log file is rotated once it grows past this size.
const MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Ceiling for the shared `errors.log`. WARN/ERROR traffic is sparse, so the
/// same value as a live log still keeps a long window while guaranteeing the
/// file cannot grow without bound.
const MAX_ERRORS_BYTES: u64 = MAX_BYTES;
/// Upper bound on same-day archives, guards against rename loops.
const MAX_SAME_DAY_ARCHIVES: u32 = 99;

/// Severity of a log record.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Debug,
    Info,
    Warn,
    Error,
}

impl Level {
    /// Fixed-width tag, keeps columns aligned in a `tail`.
    pub fn tag(self) -> &'static str {
        match self {
            Level::Debug => "DEBUG",
            Level::Info => "INFO ",
            Level::Warn => "WARN ",
            Level::Error => "ERROR",
        }
    }

    /// Whether the record should also be mirrored into `errors.log`.
    pub fn is_problem(self) -> bool {
        matches!(self, Level::Warn | Level::Error)
    }
}

/// Directory holding every Plobi log file for a given home.
///
/// Kept next to the state database rather than in `~/Library/Logs` so the
/// contents survive bundle re-installs and stay together with the rest of the
/// user data.
pub fn log_dir(home: &Path) -> PathBuf {
    home.join("logs")
}

struct Sink {
    dir: PathBuf,
    stem: String,
    main: Option<File>,
    errors: Option<File>,
}

static SINK: OnceLock<Mutex<Sink>> = OnceLock::new();

/// Initialises the process-wide logger and returns the live log file path.
///
/// Idempotent: the first call wins, later calls report the already configured
/// path. Safe to call from any thread.
pub fn init(home: &Path, stem: &str) -> PathBuf {
    let dir = log_dir(home);
    let main_path = dir.join(format!("{stem}.log"));
    // `create_dir_all` failure is not fatal: writes will simply be dropped and
    // the caller still receives the intended path for display purposes.
    let _ = fs::create_dir_all(&dir);

    let mutex = SINK.get_or_init(|| {
        Mutex::new(Sink {
            dir: dir.clone(),
            stem: stem.to_string(),
            main: None,
            errors: None,
        })
    });

    if let Ok(mut sink) = mutex.lock() {
        if sink.main.is_none() {
            sink.main = open_append(&main_path);
            sink.errors = open_append(&dir.join("errors.log"));
        }
    }

    main_path
}

/// Initialises the logger and installs a panic hook that records the panic
/// message, location and backtrace into the log before the default hook runs.
///
/// Without this a crash in a windowed macOS bundle leaves no trace at all: the
/// process dies, the webview disappears, and stderr was `/dev/null`.
pub fn init_with_panic_hook(home: &Path, stem: &str) -> PathBuf {
    let path = init(home, stem);
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let payload = panic_payload(info);
        log(
            Level::Error,
            &format!(
                "PANIC  at {location}: {payload}\n{}",
                std::backtrace::Backtrace::force_capture()
            ),
        );
        previous(info);
    }));
    path
}

fn panic_payload(info: &std::panic::PanicHookInfo<'_>) -> String {
    if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "<non-string panic payload>".to_string()
    }
}

/// Writes one formatted record. Silently no-ops (well: falls back to stderr)
/// when the logger was never initialised, which keeps unit tests quiet.
pub fn log(level: Level, message: &str) {
    let Some(mutex) = SINK.get() else {
        // Not configured: preserve the old behaviour so `cargo run` still shows
        // output. Never panic from here.
        eprintln!("[{}] {message}", level.tag());
        return;
    };
    let Ok(mut sink) = mutex.lock() else {
        return;
    };

    let now = now_local();
    let line = format!("{} [{}] {}\n", now.stamp, level.tag(), message);

    let main_path = sink.dir.join(format!("{}.log", sink.stem));
    if sink.main.is_none() {
        sink.main = open_append(&main_path);
    }
    if let Some(file) = sink.main.as_mut() {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
        // Rotation check is a single `fstat`, cheap enough per record.
        if file
            .metadata()
            .map(|m| m.len() > MAX_BYTES)
            .unwrap_or(false)
        {
            rotate(&mut sink, &now.date);
        }
    }

    let mut errors_full = false;
    if level.is_problem() {
        let errors_path = sink.dir.join("errors.log");
        if sink.errors.is_none() {
            sink.errors = open_append(&errors_path);
        }
        if let Some(file) = sink.errors.as_mut() {
            let _ = file.write_all(line.as_bytes());
            let _ = file.flush();
            errors_full = file
                .metadata()
                .map(|m| m.len() > MAX_ERRORS_BYTES)
                .unwrap_or(false);
        }
    }
    // Rotate after the write so the record that tripped the cap is archived
    // instead of lost. `errors.log` is append-only for the whole installation
    // and is never matched by `prune` while it is live, so it needs its own
    // ceiling or it grows forever on a long-lived machine.
    if errors_full {
        rotate_errors(&mut sink, &now.date);
    }
}

/// Convenience wrappers so call sites stay readable.
pub fn debug(message: &str) {
    log(Level::Debug, message);
}

pub fn info(message: &str) {
    log(Level::Info, message);
}

pub fn warn(message: &str) {
    log(Level::Warn, message);
}

pub fn error(message: &str) {
    log(Level::Error, message);
}

/// Relays a raw line captured from a child process' pipe into the log,
/// preserving its original text. Used to surface gateway stdout/stderr.
pub fn relay(source: &str, line: &str) {
    let trimmed = line.trim_end();
    log(
        classify_relayed_line(trimmed),
        &format!("[{source}] {trimmed}"),
    );
}

/// Best-effort severity for a line captured from a child process.
///
/// Child stderr is unstructured, so this is only a heuristic. It exists so a
/// gateway panic or an `ERROR` line also reaches `errors.log` instead of being
/// buried in the INFO stream, which is exactly what a postmortem needs.
fn classify_relayed_line(line: &str) -> Level {
    let lower = line.trim_start().to_ascii_lowercase();
    if lower.starts_with("error")
        || lower.starts_with("fatal")
        || lower.starts_with("thread '")
        || lower.contains("panicked at")
    {
        Level::Error
    } else if lower.starts_with("warn") {
        Level::Warn
    } else {
        Level::Info
    }
}

fn open_append(path: &Path) -> Option<File> {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    OpenOptions::new().create(true).append(true).open(path).ok()
}

struct Stamp {
    /// `YYYY-MM-DD`, used to name archives.
    date: String,
    /// `YYYY-MM-DD HH:MM:SS`, the record prefix.
    stamp: String,
}

/// Local wall-clock stamp. `jiff` resolves the platform time zone, so the file
/// timestamps line up with what the user sees in Finder instead of being 8 hours
/// off (the classic UTC-only mistake).
///
/// Note: jiff 1.x renamed `Zoned` to `ZonedDateTime`.
fn now_local() -> Stamp {
    let zoned = jiff::ZonedDateTime::now();
    let date = zoned.date();
    let time = zoned.time();
    let date_str = format!(
        "{:04}-{:02}-{:02}",
        date.year(),
        u8::try_from(date.month()).unwrap_or(1),
        u8::try_from(date.day()).unwrap_or(1)
    );
    let stamp = format!(
        "{} {:02}:{:02}:{:02}",
        date_str,
        u8::try_from(time.hour()).unwrap_or(0),
        u8::try_from(time.minute()).unwrap_or(0),
        u8::try_from(time.second()).unwrap_or(0)
    );
    Stamp {
        date: date_str,
        stamp,
    }
}

/// Archives the live file and reopens a fresh one.
///
/// The live path stays `<stem>.log` on purpose: the "reveal logs" button opens
/// that exact file, so it must always point at the newest data.
fn rotate(sink: &mut Sink, date: &str) {
    let main_path = sink.dir.join(format!("{}.log", sink.stem));
    // Drop the handle first so the rename is not blocked on Windows.
    sink.main = None;

    let mut target = sink.dir.join(format!("{}.{}.log", sink.stem, date));
    let mut index = 1;
    while target.exists() && index <= MAX_SAME_DAY_ARCHIVES {
        target = sink
            .dir
            .join(format!("{}.{}-{}.log", sink.stem, date, index));
        index += 1;
    }
    let _ = fs::rename(&main_path, &target);

    sink.main = open_append(&main_path);
    prune(sink);
}

/// Archives `errors.log` and reopens a fresh one.
///
/// Mirrors [`rotate`], but keys on the `errors.` prefix so the two files can
/// never clobber each other's archives on the same day.
fn rotate_errors(sink: &mut Sink, date: &str) {
    let errors_path = sink.dir.join("errors.log");
    // Drop the handle first so the rename is not blocked on Windows.
    sink.errors = None;

    let mut target = sink.dir.join(format!("errors.{date}.log"));
    let mut index = 1;
    while target.exists() && index <= MAX_SAME_DAY_ARCHIVES {
        target = sink.dir.join(format!("errors.{date}-{index}.log"));
        index += 1;
    }
    let _ = fs::rename(&errors_path, &target);

    sink.errors = open_append(&errors_path);
    prune(sink);
}

/// Removes archived logs older than [`RETENTION_DAYS`].
///
/// Only files matching `<stem>.*.log` are considered, so neither `errors.log`
/// (shared) nor another role's live log can be pruned by mistake.
fn prune(sink: &Sink) {
    let Ok(entries) = fs::read_dir(&sink.dir) else {
        return;
    };
    let prefix = format!("{}.", sink.stem);
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs(RETENTION_DAYS * 86_400))
        .unwrap_or(SystemTime::UNIX_EPOCH);

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // `errors.log` is the live shared file: never prune it itself, only its
        // dated archives, which must also age out or the log would outlive the
        // retention window it is supposed to honour.
        if !name.ends_with(".log") || name == "errors.log" {
            continue;
        }
        if !name.starts_with(&prefix) && !name.starts_with("errors.") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if modified < cutoff {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_tags_are_fixed_width_and_flags_problems() {
        assert_eq!(Level::Info.tag(), "INFO ");
        assert_eq!(Level::Error.tag(), "ERROR");
        assert!(Level::Warn.is_problem());
        assert!(Level::Error.is_problem());
        assert!(!Level::Debug.is_problem());
    }

    #[test]
    fn stamp_uses_local_civil_date() {
        let stamp = now_local();
        let bytes = stamp.date.as_bytes();
        assert_eq!(bytes.len(), 10);
        assert_eq!(bytes[4], b'-');
        assert_eq!(bytes[7], b'-');
        assert!(stamp.stamp.starts_with(&stamp.date));
        assert_eq!(stamp.stamp.len(), 19);
    }

    #[test]
    fn prune_only_touches_same_stem_archives() {
        let dir = std::env::temp_dir().join(format!("plobi-log-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Fresh archive: must survive.
        let fresh = dir.join("desktop.2026-12-27.log");
        fs::write(&fresh, b"fresh").unwrap();
        // Shared error file: wrong prefix, must survive even if old.
        let errors = dir.join("errors.log");
        fs::write(&errors, b"keep").unwrap();
        // Another role's log: wrong prefix, must survive.
        let gateway = dir.join("gateway.log");
        fs::write(&gateway, b"keep").unwrap();

        let sink = Sink {
            dir: dir.clone(),
            stem: "desktop".to_string(),
            main: None,
            errors: None,
        };
        prune(&sink);

        assert!(fresh.is_file());
        assert!(errors.is_file());
        assert!(gateway.is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rotate_errors_archives_shared_log_and_keeps_live_path() {
        let dir = std::env::temp_dir().join(format!("plobi-log-errrot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let errors = dir.join("errors.log");
        fs::write(&errors, b"boom").unwrap();

        let mut sink = Sink {
            dir: dir.clone(),
            stem: "desktop".to_string(),
            main: None,
            errors: open_append(&errors),
        };
        rotate_errors(&mut sink, "2026-12-27");

        assert!(errors.is_file());
        assert_eq!(fs::metadata(&errors).unwrap().len(), 0);
        assert_eq!(
            fs::read(dir.join("errors.2026-12-27.log")).unwrap(),
            b"boom"
        );
        assert!(sink.errors.is_some());

        // Second rotation in the same day must not clobber the first archive.
        sink.errors = None;
        fs::write(&errors, b"boom2").unwrap();
        sink.errors = open_append(&errors);
        rotate_errors(&mut sink, "2026-12-27");
        assert_eq!(
            fs::read(dir.join("errors.2026-12-27-1.log")).unwrap(),
            b"boom2"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_reclaims_errors_archives_but_keeps_live_error_log() {
        let dir = std::env::temp_dir().join(format!("plobi-log-errprune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let live = dir.join("errors.log");
        fs::write(&live, b"keep").unwrap();
        let archive = dir.join("errors.2020-01-01.log");
        fs::write(&archive, b"old").unwrap();
        let old =
            std::time::SystemTime::now() - Duration::from_secs(RETENTION_DAYS * 86_400 + 3_600);
        let f = OpenOptions::new().append(true).open(&archive).unwrap();
        let _ = f.set_modified(old);

        let sink = Sink {
            dir: dir.clone(),
            stem: "desktop".to_string(),
            main: None,
            errors: None,
        };
        prune(&sink);

        assert!(live.is_file(), "live errors.log must survive pruning");
        assert!(!archive.exists(), "stale errors archive must be reclaimed");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn relayed_child_errors_are_classified_as_problems() {
        assert_eq!(classify_relayed_line("ERROR: gateway died"), Level::Error);
        assert_eq!(
            classify_relayed_line("thread 'main' panicked at src/lib.rs:1"),
            Level::Error
        );
        assert_eq!(classify_relayed_line("WARN slow query"), Level::Warn);
        assert_eq!(classify_relayed_line("listening on 127.0.0.1"), Level::Info);
    }

    #[test]
    fn rotate_keeps_live_path_and_archives_previous_content() {
        let dir = std::env::temp_dir().join(format!("plobi-log-rotate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let live = dir.join("desktop.log");
        fs::write(&live, b"before rotation").unwrap();

        let mut sink = Sink {
            dir: dir.clone(),
            stem: "desktop".to_string(),
            main: open_append(&live),
            errors: None,
        };
        rotate(&mut sink, "2026-12-27");

        // Live file exists again (reopened empty) and stays at the stable path.
        assert!(live.is_file());
        assert_eq!(fs::metadata(&live).unwrap().len(), 0);
        // Previous content moved into the dated archive.
        let archive = dir.join("desktop.2026-12-27.log");
        assert_eq!(fs::read(&archive).unwrap(), b"before rotation");
        // Handle was reopened so subsequent writes land in the live file.
        assert!(sink.main.is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rotation_twice_in_one_day_does_not_clobber() {
        let dir = std::env::temp_dir().join(format!("plobi-log-rotate2-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let live = dir.join("desktop.log");
        fs::write(&live, b"first").unwrap();

        let mut sink = Sink {
            dir: dir.clone(),
            stem: "desktop".to_string(),
            main: open_append(&live),
            errors: None,
        };
        rotate(&mut sink, "2026-12-27");
        sink.main = None;
        fs::write(&live, b"second").unwrap();
        sink.main = open_append(&live);
        rotate(&mut sink, "2026-12-27");

        assert_eq!(
            fs::read(dir.join("desktop.2026-12-27.log")).unwrap(),
            b"first"
        );
        assert_eq!(
            fs::read(dir.join("desktop.2026-12-27-1.log")).unwrap(),
            b"second"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
