use plobi_core::HostResult;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartOptions {
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    #[serde(default)]
    pub shell: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalResize {
    pub cols: u16,
    pub rows: u16,
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

/// Thread-safe manager for native PTY terminal sessions (replaces `node-pty`).
pub struct PtyManager {
    next_id: AtomicU64,
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Decode complete UTF-8 sequences from `pending`, leaving any trailing partial
/// multi-byte sequence buffered for the next read chunk so CJK glyphs never split
/// into replacement characters (`\u{FFFD}`).
fn drain_utf8_chunks(pending: &mut Vec<u8>) -> String {
    if pending.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    let mut offset = 0;
    while offset < pending.len() {
        match std::str::from_utf8(&pending[offset..]) {
            Ok(valid) => {
                out.push_str(valid);
                offset = pending.len();
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    let valid = std::str::from_utf8(&pending[offset..offset + valid_up_to])
                        .unwrap_or_default();
                    out.push_str(valid);
                    offset += valid_up_to;
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        offset += invalid_len;
                    }
                    // Incomplete multi-byte sequence at the end of the chunk — keep it buffered.
                    None => break,
                }
            }
        }
    }
    if offset > 0 {
        pending.drain(..offset);
    }
    out
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn start<FData, FExit>(
        &self,
        opts: TerminalStartOptions,
        on_data: FData,
        on_exit: FExit,
    ) -> HostResult<String>
    where
        FData: Fn(&str, String) + Send + 'static,
        FExit: Fn(&str, Option<u32>) + Send + 'static,
    {
        let pty_system = native_pty_system();
        let cols = opts.cols.unwrap_or(80).max(2);
        let rows = opts.rows.unwrap_or(24).max(2);
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to allocate PTY ({cols}x{rows}): {e}"))?;

        let shell = opts.shell.filter(|s| !s.trim().is_empty()).unwrap_or_else(default_shell);
        let mut cmd = CommandBuilder::new(&shell);
        #[cfg(not(target_os = "windows"))]
        {
            // Spawn as a login shell so ~/.zprofile, ~/.zshrc, Homebrew, nvm, cargo, etc. load properly.
            if shell.ends_with("zsh") || shell.ends_with("bash") || shell.ends_with("fish") {
                cmd.arg("-l");
            }
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        if std::env::var_os("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        if std::env::var_os("LC_CTYPE").is_none() {
            cmd.env("LC_CTYPE", "UTF-8");
        }
        if let Some(cwd) = opts.cwd.filter(|s| !s.trim().is_empty()) {
            let path = std::path::Path::new(&cwd);
            if path.is_dir() {
                cmd.cwd(path);
            }
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell '{shell}': {e}"))?;
        // Drop slave immediately in parent so EOF is delivered cleanly when the child exits on macOS/Unix.
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to open PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to open PTY writer: {e}"))?;

        let id = format!("term-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        self.sessions
            .lock()
            .map_err(|e| format!("PTY session lock poisoned: {e}"))?
            .insert(
                id.clone(),
                PtySession {
                    master: pair.master,
                    writer,
                    child,
                },
            );

        let reader_id = id.clone();
        let sessions_ref = Arc::clone(&self.sessions);
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending = Vec::with_capacity(64);
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let text = drain_utf8_chunks(&mut pending);
                        if !text.is_empty() {
                            on_data(&reader_id, text);
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            if !pending.is_empty() {
                let tail = String::from_utf8_lossy(&pending).to_string();
                on_data(&reader_id, tail);
            }
            let exit_code = sessions_ref
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&reader_id))
                .and_then(|mut s| s.child.wait().ok())
                .map(|status| status.exit_code());
            on_exit(&reader_id, exit_code);
        });

        Ok(id)
    }

    pub fn write(&self, id: &str, data: &str) -> HostResult<()> {
        let mut map = self.sessions.lock().map_err(|e| format!("PTY lock poisoned: {e}"))?;
        let session = map.get_mut(id).ok_or("Terminal session not found")?;
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|e| format!("Failed to write to terminal '{id}': {e}"))
    }

    pub fn resize(&self, id: &str, size: TerminalResize) -> HostResult<()> {
        let map = self.sessions.lock().map_err(|e| format!("PTY lock poisoned: {e}"))?;
        let session = map.get(id).ok_or("Terminal session not found")?;
        session
            .master
            .resize(PtySize {
                rows: size.rows.max(2),
                cols: size.cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to resize terminal '{id}': {e}"))
    }

    pub fn dispose(&self, id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            if let Some(mut session) = map.remove(id) {
                let _ = session.child.kill();
            }
        }
    }

    pub fn dispose_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, mut session) in map.drain() {
                let _ = session.child.kill();
            }
        }
    }
}

fn default_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        return std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::drain_utf8_chunks;

    #[test]
    fn preserves_split_multibyte_utf8_sequences() {
        let full = "你好 Plobi".as_bytes();
        // Split right inside the second 3-byte Chinese character.
        let mut pending = full[..4].to_vec();
        assert_eq!(drain_utf8_chunks(&mut pending), "你");
        assert_eq!(pending.len(), 1);

        pending.extend_from_slice(&full[4..]);
        assert_eq!(drain_utf8_chunks(&mut pending), "好 Plobi");
        assert!(pending.is_empty());
    }
}
