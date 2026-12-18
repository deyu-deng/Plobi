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
            .map_err(|e| e.to_string())?;

        let shell = opts.shell.unwrap_or_else(default_shell);
        let mut cmd = CommandBuilder::new(shell);
        if let Some(cwd) = opts.cwd.filter(|s| !s.trim().is_empty()) {
            cmd.cwd(cwd);
        }

        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

        let id = format!("term-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        self.sessions.lock().unwrap().insert(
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
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        on_data(&reader_id, text);
                    }
                    Err(_) => break,
                }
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
        let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
        let session = map.get_mut(id).ok_or("Terminal session not found")?;
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: &str, size: TerminalResize) -> HostResult<()> {
        let map = self.sessions.lock().map_err(|e| e.to_string())?;
        let session = map.get(id).ok_or("Terminal session not found")?;
        session
            .master
            .resize(PtySize {
                rows: size.rows.max(2),
                cols: size.cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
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
