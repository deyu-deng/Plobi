//! OfficeSDK offline-kit-runtime host bridge and HTTP routes.
//!
//! Manages a lazy, persistent `offline-kit-runtime serve --work <dir>` subprocess
//! using Protocol 5 (4-byte BE length-prefixed JSON command frames on stdin/stdout
//! + 16-byte framed binary side-streams on fd 3 / Windows handles), and serves:
//! - `/api/office/status`
//! - `/api/office/open`, `/change`, `/save`, `/close`, `/discard`
//! - `/api/office/fonts/catalog`, `/api/office/fonts/resource/{resourceId}`
//! - `/api/office/media/{documentId}/{reference}` (GET with optional Range)
//! - `/api/office/media/{documentId}` (POST binary upload)
//! - `/api/office/sdk/*` (static `@officesdk/officesdk-core-editor/dist` files)
//! - `/api/office/host` (self-contained WYSIWYG editor host page)

use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::plobi_home_for_state;
use crate::stream::GatewayBody;
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Method, Response, StatusCode};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

const MAX_COMMAND_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_SIDE_STREAM_BYTES: usize = 512 * 1024 * 1024;
const SUPPORTED_PROTOCOL_VERSION: &str = "5";

#[derive(Debug, Clone)]
pub struct OfficeSdkInstallation {
    pub sdk_root: PathBuf,
    pub target: String,
    pub runtime_path: PathBuf,
    pub editor_dist_dir: PathBuf,
    pub has_runtime: bool,
    pub has_editor: bool,
}

impl OfficeSdkInstallation {
    pub fn available(&self) -> bool {
        self.has_runtime && self.has_editor
    }
}

pub fn current_target_triple() -> String {
    let arch = std::env::consts::ARCH;
    let os = std::env::consts::OS;
    match (arch, os) {
        ("aarch64", "macos") => "aarch64-apple-darwin".to_string(),
        ("x86_64", "macos") => "x86_64-apple-darwin".to_string(),
        ("x86_64", "windows") => "x86_64-pc-windows-msvc".to_string(),
        ("aarch64", "windows") => "aarch64-pc-windows-msvc".to_string(),
        ("x86_64", "linux") => "x86_64-unknown-linux-gnu".to_string(),
        ("aarch64", "linux") => "aarch64-unknown-linux-gnu".to_string(),
        _ => format!("{arch}-{os}"),
    }
}

fn runtime_binary_name() -> &'static str {
    if cfg!(windows) {
        "offline-kit-runtime.exe"
    } else {
        "offline-kit-runtime"
    }
}

fn inspect_sdk_root(sdk_root: PathBuf) -> OfficeSdkInstallation {
    let target = current_target_triple();
    let runtime_path = sdk_root
        .join("vendor")
        .join("kit")
        .join(&target)
        .join(runtime_binary_name());
    let editor_dist_dir = sdk_root
        .join("node_modules")
        .join("@officesdk")
        .join("officesdk-core-editor")
        .join("dist");
    let has_runtime = runtime_path.is_file();
    let has_editor = editor_dist_dir.join("bundle").join("offline-editor.js").is_file()
        && editor_dist_dir
            .join("resources")
            .join("catalog.json")
            .is_file();
    OfficeSdkInstallation {
        sdk_root,
        target,
        runtime_path,
        editor_dist_dir,
        has_runtime,
        has_editor,
    }
}

pub fn resolve_office_sdk(state: &GatewayState) -> OfficeSdkInstallation {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(explicit) = std::env::var("PLOBI_OFFICESDK_ROOT") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Some(ref repo_plugins) = state.repo_plugins_dir {
        candidates.push(repo_plugins.join("office").join(".officesdk"));
    }
    let home = plobi_home_for_state(state);
    candidates.push(home.join("plugins").join("office").join(".officesdk"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("plugins").join("office").join(".officesdk"));
            candidates.push(
                exe_dir
                    .join("..")
                    .join("Resources")
                    .join("plugins")
                    .join("office")
                    .join(".officesdk"),
            );
        }
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../plugins/office/.officesdk"),
    );

    let mut fallback: Option<OfficeSdkInstallation> = None;
    for root in candidates {
        let info = inspect_sdk_root(root);
        if info.available() {
            return info;
        }
        if fallback.is_none() && (info.has_runtime || info.has_editor) {
            fallback = Some(info);
        }
    }
    fallback.unwrap_or_else(|| {
        inspect_sdk_root(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../plugins/office/.officesdk"),
        )
    })
}

// ---------------------------------------------------------------------------
// Protocol 5 process & side-stream manager
// ---------------------------------------------------------------------------

struct SideStreamStore {
    ready: HashMap<u64, Vec<u8>>,
    waiters: HashMap<u64, oneshot::Sender<Result<Vec<u8>, String>>>,
    closed_error: Option<String>,
}

impl SideStreamStore {
    fn new() -> Self {
        Self {
            ready: HashMap::new(),
            waiters: HashMap::new(),
            closed_error: None,
        }
    }

    fn deliver(&mut self, stream_id: u64, data: Vec<u8>) {
        if let Some(tx) = self.waiters.remove(&stream_id) {
            let _ = tx.send(Ok(data));
        } else {
            self.ready.insert(stream_id, data);
        }
    }

    fn take_or_wait(&mut self, stream_id: u64) -> oneshot::Receiver<Result<Vec<u8>, String>> {
        let (tx, rx) = oneshot::channel();
        if let Some(data) = self.ready.remove(&stream_id) {
            let _ = tx.send(Ok(data));
        } else if let Some(ref err) = self.closed_error {
            let _ = tx.send(Err(err.clone()));
        } else {
            self.waiters.insert(stream_id, tx);
        }
        rx
    }

    fn fail_all(&mut self, reason: String) {
        self.closed_error = Some(reason.clone());
        for (_, tx) in self.waiters.drain() {
            let _ = tx.send(Err(reason.clone()));
        }
    }
}

struct PendingStore {
    map: HashMap<String, oneshot::Sender<Result<Value, String>>>,
    closed_error: Option<String>,
}

impl PendingStore {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            closed_error: None,
        }
    }

    fn fail_all(&mut self, reason: String) {
        self.closed_error = Some(reason.clone());
        for (_, tx) in self.map.drain() {
            let _ = tx.send(Err(reason.clone()));
        }
    }
}

#[cfg(unix)]
type SideWriter = std::os::unix::net::UnixStream;
#[cfg(windows)]
type SideWriter = std::fs::File;

struct KitProcess {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    side_writer: Mutex<SideWriter>,
    pending: Arc<Mutex<PendingStore>>,
    side_streams: Arc<Mutex<SideStreamStore>>,
    next_id: AtomicU64,
    ready_info: Value,
    alive: Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for KitProcess {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn read_command_frame<R: Read>(reader: &mut R) -> std::io::Result<Value> {
    let mut len_buf = [0u8; 4];
    reader.read_exact(&mut len_buf)?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > MAX_COMMAND_FRAME_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("invalid command frame length: {len}"),
        ));
    }
    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    serde_json::from_slice(&payload)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

fn write_command_frame<W: Write>(writer: &mut W, value: &Value) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(value)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    if bytes.len() > MAX_COMMAND_FRAME_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("command frame exceeds 64 MiB limit ({} bytes)", bytes.len()),
        ));
    }
    let len = (bytes.len() as u32).to_be_bytes();
    writer.write_all(&len)?;
    writer.write_all(&bytes)?;
    writer.flush()
}

fn read_side_frame<R: Read>(reader: &mut R) -> std::io::Result<(u64, Vec<u8>)> {
    let mut header = [0u8; 16];
    reader.read_exact(&mut header)?;
    let stream_id = u64::from_be_bytes(header[0..8].try_into().unwrap());
    let byte_len = u64::from_be_bytes(header[8..16].try_into().unwrap()) as usize;
    if byte_len > MAX_SIDE_STREAM_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("side-stream frame exceeds limit: {byte_len}"),
        ));
    }
    let mut payload = vec![0u8; byte_len];
    if byte_len > 0 {
        reader.read_exact(&mut payload)?;
    }
    Ok((stream_id, payload))
}

fn write_side_frame<W: Write>(
    writer: &mut W,
    stream_id: u64,
    bytes: &[u8],
) -> std::io::Result<()> {
    let mut header = [0u8; 16];
    header[0..8].copy_from_slice(&stream_id.to_be_bytes());
    header[8..16].copy_from_slice(&(bytes.len() as u64).to_be_bytes());
    writer.write_all(&header)?;
    if !bytes.is_empty() {
        writer.write_all(bytes)?;
    }
    writer.flush()
}

#[cfg(unix)]
fn spawn_kit_process(runtime_path: &Path, work_dir: &Path) -> Result<Arc<KitProcess>, String> {
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::os::unix::process::CommandExt;

    extern "C" {
        fn dup2(oldfd: i32, newfd: i32) -> i32;
        fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    }
    const F_SETFD: i32 = 2;

    std::fs::create_dir_all(work_dir)
        .map_err(|e| format!("failed to create office work dir: {e}"))?;

    let (parent_sock, child_sock) =
        UnixStream::pair().map_err(|e| format!("socketpair failed: {e}"))?;
    let child_fd = child_sock.as_raw_fd();

    let mut cmd = Command::new(runtime_path);
    cmd.arg("serve")
        .arg("--work")
        .arg(work_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Duplicate child_sock onto fd 3 in the child process and clear FD_CLOEXEC
    // so offline-kit-runtime inherits fd 3 as its Protocol 5 side-stream channel.
    unsafe {
        cmd.pre_exec(move || {
            if child_fd != 3 {
                if dup2(child_fd, 3) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            if fcntl(3, F_SETFD, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn offline-kit-runtime: {e}"))?;
    drop(child_sock);

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "kit stdin unavailable".to_string())?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "kit stdout unavailable".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "kit stderr unavailable".to_string())?;

    // Drain stderr continuously so Kit never blocks on a full stderr pipe.
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
        }
    });

    // Read the initial ready frame synchronously before accepting requests.
    let ready_info = read_command_frame(&mut stdout)
        .map_err(|e| format!("failed to read kit ready frame: {e}"))?;
    if ready_info.get("ready").and_then(Value::as_bool) != Some(true) {
        let _ = child.kill();
        return Err(format!("unexpected kit initial frame: {ready_info}"));
    }
    let proto = ready_info
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or("");
    if proto != SUPPORTED_PROTOCOL_VERSION {
        let _ = child.kill();
        return Err(format!(
            "unsupported kit protocolVersion '{proto}' (expected '{SUPPORTED_PROTOCOL_VERSION}')"
        ));
    }

    let mut side_reader = parent_sock
        .try_clone()
        .map_err(|e| format!("failed to clone side-stream socket: {e}"))?;

    let pending = Arc::new(Mutex::new(PendingStore::new()));
    let side_streams = Arc::new(Mutex::new(SideStreamStore::new()));
    let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));

    // Command stdout reader loop.
    {
        let pending = pending.clone();
        let side_streams = side_streams.clone();
        let alive = alive.clone();
        std::thread::spawn(move || loop {
            match read_command_frame(&mut stdout) {
                Ok(frame) => {
                    let id = frame
                        .get("id")
                        .and_then(|v| {
                            v.as_str()
                                .map(ToString::to_string)
                                .or_else(|| v.as_u64().map(|n| n.to_string()))
                        });
                    if let Some(id) = id {
                        if let Ok(mut guard) = pending.lock() {
                            if let Some(tx) = guard.map.remove(&id) {
                                let _ = tx.send(Ok(frame));
                            }
                        }
                    }
                }
                Err(err) => {
                    alive.store(false, Ordering::SeqCst);
                    let msg = format!("office-kit stdout closed: {err}");
                    if let Ok(mut guard) = pending.lock() {
                        guard.fail_all(msg.clone());
                    }
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.fail_all(msg);
                    }
                    break;
                }
            }
        });
    }

    // Side-stream fd 3 reader loop.
    {
        let side_streams = side_streams.clone();
        std::thread::spawn(move || loop {
            match read_side_frame(&mut side_reader) {
                Ok((stream_id, data)) => {
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.deliver(stream_id, data);
                    }
                }
                Err(err) => {
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.fail_all(format!("office-kit side-stream closed: {err}"));
                    }
                    break;
                }
            }
        });
    }

    Ok(Arc::new(KitProcess {
        child: Mutex::new(child),
        stdin: Mutex::new(stdin),
        side_writer: Mutex::new(parent_sock),
        pending,
        side_streams,
        next_id: AtomicU64::new(1),
        ready_info,
        alive,
    }))
}

#[cfg(windows)]
fn spawn_kit_process(runtime_path: &Path, work_dir: &Path) -> Result<Arc<KitProcess>, String> {
    use std::ffi::c_void;
    use std::os::windows::io::{FromRawHandle, RawHandle};

    #[repr(C)]
    struct SecurityAttributes {
        n_length: u32,
        lp_security_descriptor: *mut c_void,
        b_inherit_handle: i32,
    }

    const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;

    extern "system" {
        fn CreatePipe(
            h_read_pipe: *mut RawHandle,
            h_write_pipe: *mut RawHandle,
            lp_pipe_attributes: *mut SecurityAttributes,
            n_size: u32,
        ) -> i32;
        fn SetHandleInformation(h_object: RawHandle, dw_mask: u32, dw_flags: u32) -> i32;
        fn CloseHandle(h_object: RawHandle) -> i32;
    }

    std::fs::create_dir_all(work_dir)
        .map_err(|e| format!("failed to create office work dir: {e}"))?;

    let mut sa = SecurityAttributes {
        n_length: std::mem::size_of::<SecurityAttributes>() as u32,
        lp_security_descriptor: std::ptr::null_mut(),
        b_inherit_handle: 1,
    };

    // Pipe 1: host writes -> kit reads (kit_read is inherited)
    let mut kit_read: RawHandle = std::ptr::null_mut();
    let mut host_write: RawHandle = std::ptr::null_mut();
    // Pipe 2: kit writes -> host reads (kit_write is inherited)
    let mut host_read: RawHandle = std::ptr::null_mut();
    let mut kit_write: RawHandle = std::ptr::null_mut();

    unsafe {
        if CreatePipe(&mut kit_read, &mut host_write, &mut sa, 0) == 0 {
            return Err("CreatePipe (host->kit) failed".to_string());
        }
        SetHandleInformation(host_write, HANDLE_FLAG_INHERIT, 0);

        if CreatePipe(&mut host_read, &mut kit_write, &mut sa, 0) == 0 {
            CloseHandle(kit_read);
            CloseHandle(host_write);
            return Err("CreatePipe (kit->host) failed".to_string());
        }
        SetHandleInformation(host_read, HANDLE_FLAG_INHERIT, 0);
    }

    let handles_env = format!("{},{}", kit_read as usize, kit_write as usize);
    let mut cmd = Command::new(runtime_path);
    cmd.arg("serve")
        .arg("--work")
        .arg(work_dir)
        .env("OFFLINE_KIT_STREAM_HANDLES", handles_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child_res = cmd.spawn();
    unsafe {
        CloseHandle(kit_read);
        CloseHandle(kit_write);
    }

    let mut child = match child_res {
        Ok(c) => c,
        Err(e) => {
            unsafe {
                CloseHandle(host_write);
                CloseHandle(host_read);
            }
            return Err(format!("failed to spawn offline-kit-runtime: {e}"));
        }
    };

    let side_writer = unsafe { std::fs::File::from_raw_handle(host_write) };
    let mut side_reader = unsafe { std::fs::File::from_raw_handle(host_read) };

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "kit stdin unavailable".to_string())?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "kit stdout unavailable".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "kit stderr unavailable".to_string())?;

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
        }
    });

    let ready_info = read_command_frame(&mut stdout)
        .map_err(|e| format!("failed to read kit ready frame: {e}"))?;
    if ready_info.get("ready").and_then(Value::as_bool) != Some(true) {
        let _ = child.kill();
        return Err(format!("unexpected kit initial frame: {ready_info}"));
    }

    let pending = Arc::new(Mutex::new(PendingStore::new()));
    let side_streams = Arc::new(Mutex::new(SideStreamStore::new()));
    let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));

    {
        let pending = pending.clone();
        let side_streams = side_streams.clone();
        let alive = alive.clone();
        std::thread::spawn(move || loop {
            match read_command_frame(&mut stdout) {
                Ok(frame) => {
                    let id = frame.get("id").and_then(|v| {
                        v.as_str()
                            .map(ToString::to_string)
                            .or_else(|| v.as_u64().map(|n| n.to_string()))
                    });
                    if let Some(id) = id {
                        if let Ok(mut guard) = pending.lock() {
                            if let Some(tx) = guard.map.remove(&id) {
                                let _ = tx.send(Ok(frame));
                            }
                        }
                    }
                }
                Err(err) => {
                    alive.store(false, Ordering::SeqCst);
                    let msg = format!("office-kit stdout closed: {err}");
                    if let Ok(mut guard) = pending.lock() {
                        guard.fail_all(msg.clone());
                    }
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.fail_all(msg);
                    }
                    break;
                }
            }
        });
    }

    {
        let side_streams = side_streams.clone();
        std::thread::spawn(move || loop {
            match read_side_frame(&mut side_reader) {
                Ok((stream_id, data)) => {
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.deliver(stream_id, data);
                    }
                }
                Err(err) => {
                    if let Ok(mut guard) = side_streams.lock() {
                        guard.fail_all(format!("office-kit side-stream closed: {err}"));
                    }
                    break;
                }
            }
        });
    }

    Ok(Arc::new(KitProcess {
        child: Mutex::new(child),
        stdin: Mutex::new(stdin),
        side_writer: Mutex::new(side_writer),
        pending,
        side_streams,
        next_id: AtomicU64::new(1),
        ready_info,
        alive,
    }))
}

impl KitProcess {
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    async fn request(&self, mut payload: serde_json::Map<String, Value>) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        payload.insert("id".to_string(), Value::String(id.clone()));

        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self
                .pending
                .lock()
                .map_err(|_| "kit pending lock poisoned".to_string())?;
            if let Some(ref err) = guard.closed_error {
                return Err(err.clone());
            }
            guard.map.insert(id.clone(), tx);
        }

        let write_res = {
            let mut stdin = self
                .stdin
                .lock()
                .map_err(|_| "kit stdin lock poisoned".to_string())?;
            write_command_frame(&mut *stdin, &Value::Object(payload))
        };
        if let Err(err) = write_res {
            if let Ok(mut guard) = self.pending.lock() {
                guard.map.remove(&id);
            }
            return Err(format!("failed to write kit command frame: {err}"));
        }

        rx.await
            .map_err(|_| "kit request cancelled before response".to_string())?
    }

    async fn read_side_stream(&self, stream_id: u64) -> Result<Vec<u8>, String> {
        let rx = {
            let mut guard = self
                .side_streams
                .lock()
                .map_err(|_| "side-stream lock poisoned".to_string())?;
            guard.take_or_wait(stream_id)
        };
        rx.await
            .map_err(|_| "side-stream channel dropped".to_string())?
    }

    fn write_side_stream(&self, stream_id: u64, bytes: &[u8]) -> Result<(), String> {
        let mut writer = self
            .side_writer
            .lock()
            .map_err(|_| "side-stream writer lock poisoned".to_string())?;
        write_side_frame(&mut *writer, stream_id, bytes)
            .map_err(|e| format!("failed to write side-stream frame: {e}"))
    }
}

#[derive(Default)]
pub struct OfficeSdkManager {
    process: Mutex<Option<Arc<KitProcess>>>,
}

impl OfficeSdkManager {
    pub fn new() -> Self {
        Self {
            process: Mutex::new(None),
        }
    }

    fn get_or_spawn(&self, state: &GatewayState) -> Result<Arc<KitProcess>, String> {
        let mut guard = self
            .process
            .lock()
            .map_err(|_| "office sdk manager lock poisoned".to_string())?;
        if let Some(ref proc) = *guard {
            if proc.is_alive() {
                return Ok(proc.clone());
            }
        }
        let info = resolve_office_sdk(state);
        if !info.has_runtime {
            return Err(format!(
                "offline-kit-runtime not found at {}",
                info.runtime_path.display()
            ));
        }
        let work_dir = plobi_home_for_state(state).join("office-work");
        let proc = spawn_kit_process(&info.runtime_path, &work_dir)?;
        *guard = Some(proc.clone());
        Ok(proc)
    }

    fn ready_info_if_running(&self) -> Option<Value> {
        let guard = self.process.lock().ok()?;
        let proc = guard.as_ref()?;
        proc.is_alive().then(|| proc.ready_info.clone())
    }
}

// ---------------------------------------------------------------------------
// HTTP response helpers
// ---------------------------------------------------------------------------

fn cors_builder(status: StatusCode) -> hyper::http::response::Builder {
    Response::builder()
        .status(status)
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-allow-methods",
            "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        )
        .header(
            "access-control-allow-headers",
            "content-type, authorization, x-plobi-session-token, range",
        )
}

fn json_resp(status: StatusCode, body: Value) -> Response<GatewayBody> {
    let bytes = if status == StatusCode::NO_CONTENT {
        Vec::new()
    } else {
        serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec())
    };
    cors_builder(status)
        .header("content-type", "application/json; charset=utf-8")
        .body(GatewayBody::Full(Full::new(Bytes::from(bytes))))
        .unwrap()
}

fn bytes_resp(
    status: StatusCode,
    content_type: &str,
    data: Vec<u8>,
    cache_control: Option<&str>,
) -> Response<GatewayBody> {
    let mut builder = cors_builder(status).header("content-type", content_type);
    if let Some(cc) = cache_control {
        builder = builder.header("cache-control", cc);
    }
    builder
        .body(GatewayBody::Full(Full::new(Bytes::from(data))))
        .unwrap()
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("ico") => "image/x-icon",
        Some("txt" | "map") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn parse_byte_range(header: &str) -> Option<(u64, Option<u64>)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    let start: u64 = start_s.trim().parse().ok()?;
    let end = if end_s.trim().is_empty() {
        None
    } else {
        Some(end_s.trim().parse::<u64>().ok()?)
    };
    Some((start, end))
}

fn kit_error_status(resp: &Value) -> StatusCode {
    match resp.get("code").and_then(Value::as_str) {
        Some("not-found" | "file-not-found" | "document-not-found" | "resource-not-found") => {
            StatusCode::NOT_FOUND
        }
        Some("bad-request" | "invalid-argument" | "password-required" | "invalid-password") => {
            StatusCode::BAD_REQUEST
        }
        Some("conflict" | "already-open") => StatusCode::CONFLICT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

// ---------------------------------------------------------------------------
// Route dispatcher
// ---------------------------------------------------------------------------

pub fn is_office_route(path: &str) -> bool {
    path == "/api/office" || path.starts_with("/api/office/")
}

pub async fn handle_office_route(
    method: &Method,
    path: &str,
    query: &BTreeMap<String, String>,
    range_header: Option<&str>,
    body: &[u8],
    state: &GatewayState,
) -> Response<GatewayBody> {
    if method == Method::OPTIONS {
        return json_resp(StatusCode::NO_CONTENT, Value::Null);
    }

    if method == Method::GET && path == "/api/office/status" {
        let info = resolve_office_sdk(state);
        let ready = state.office_sdk.ready_info_if_running();
        return json_resp(
            StatusCode::OK,
            json!({
                "ok": true,
                "available": info.available(),
                "hasRuntime": info.has_runtime,
                "hasEditor": info.has_editor,
                "target": info.target,
                "running": ready.is_some(),
                "kitVersion": ready.as_ref().and_then(|r| r.get("kitVersion")).cloned(),
                "protocolVersion": ready.as_ref().and_then(|r| r.get("protocolVersion")).cloned(),
                "capabilities": ready.as_ref().and_then(|r| r.get("capabilities")).cloned(),
            }),
        );
    }

    if method == Method::GET && path == "/api/office/host" {
        return serve_office_host_page();
    }

    if method == Method::GET {
        if let Some(rel) = path.strip_prefix("/api/office/sdk/") {
            return serve_sdk_static(rel, state);
        }
    }

    if method == Method::GET && path == "/api/office/fonts/catalog" {
        return handle_font_catalog(state).await;
    }

    if method == Method::GET {
        if let Some(raw_id) = path.strip_prefix("/api/office/fonts/resource/") {
            let resource_id = percent_decode_segment(raw_id);
            return handle_font_read(&resource_id, state).await;
        }
        if let Some(rest) = path.strip_prefix("/api/office/media/") {
            if let Some((doc_raw, ref_raw)) = rest.split_once('/') {
                let doc_id = percent_decode_segment(doc_raw);
                let reference = percent_decode_segment(ref_raw);
                let purpose = query
                    .get("purpose")
                    .map(String::as_str)
                    .unwrap_or("display");
                return handle_media_read(&doc_id, &reference, purpose, range_header, state).await;
            }
        }
    }

    if method == Method::POST {
        match path {
            "/api/office/open" => return handle_kit_json_op("open", body, state).await,
            "/api/office/change" => return handle_kit_json_op("change", body, state).await,
            "/api/office/save" => return handle_kit_json_op("save", body, state).await,
            "/api/office/close" => return handle_kit_json_op("close", body, state).await,
            "/api/office/discard" => return handle_kit_json_op("discard", body, state).await,
            _ => {}
        }
        if let Some(rest) = path.strip_prefix("/api/office/media/") {
            if let Some(doc_raw) = rest.strip_suffix("/cancel") {
                let doc_id = percent_decode_segment(doc_raw);
                return handle_media_cancel(&doc_id, body, state).await;
            }
            if !rest.is_empty() && !rest.contains('/') {
                let doc_id = percent_decode_segment(rest);
                return handle_media_write(&doc_id, query, body, state).await;
            }
        }
    }

    json_resp(StatusCode::NOT_FOUND, json!({ "error": "office route not found" }))
}

fn serve_sdk_static(rel_path: &str, state: &GatewayState) -> Response<GatewayBody> {
    let info = resolve_office_sdk(state);
    if !info.has_editor {
        return json_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "officesdk-core-editor dist not installed" }),
        );
    }

    let decoded = percent_decode_segment(rel_path);
    let candidate = Path::new(&decoded);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return json_resp(StatusCode::BAD_REQUEST, json!({ "error": "invalid sdk path" }));
    }

    let full_path = info.editor_dist_dir.join(candidate);
    match std::fs::read(&full_path) {
        Ok(data) => bytes_resp(
            StatusCode::OK,
            mime_for_path(&full_path),
            data,
            Some("public, max-age=3600"),
        ),
        Err(_) => json_resp(StatusCode::NOT_FOUND, json!({ "error": "sdk asset not found" })),
    }
}

async fn handle_kit_json_op(op: &str, body: &[u8], state: &GatewayState) -> Response<GatewayBody> {
    let mut map = if body.is_empty() {
        serde_json::Map::new()
    } else {
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Object(m)) => m,
            _ => {
                return json_resp(
                    StatusCode::BAD_REQUEST,
                    json!({ "ok": false, "error": "request body must be a JSON object" }),
                )
            }
        }
    };
    map.insert("op".to_string(), Value::String(op.to_string()));

    let proc = match state.office_sdk.get_or_spawn(state) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            )
        }
    };

    match proc.request(map).await {
        Ok(resp) => {
            let status = if resp.get("ok").and_then(Value::as_bool) == Some(true) {
                StatusCode::OK
            } else {
                kit_error_status(&resp)
            };
            json_resp(status, resp)
        }
        Err(err) => json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        ),
    }
}

async fn handle_font_catalog(state: &GatewayState) -> Response<GatewayBody> {
    let proc = match state.office_sdk.get_or_spawn(state) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    let mut map = serde_json::Map::new();
    map.insert("op".to_string(), Value::String("font-catalog".to_string()));
    match proc.request(map).await {
        Ok(resp) => json_resp(StatusCode::OK, resp),
        Err(err) => json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        ),
    }
}

async fn handle_font_read(resource_id: &str, state: &GatewayState) -> Response<GatewayBody> {
    if resource_id.is_empty() {
        return json_resp(StatusCode::BAD_REQUEST, json!({ "error": "missing resourceId" }));
    }
    let proc = match state.office_sdk.get_or_spawn(state) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    let mut map = serde_json::Map::new();
    map.insert("op".to_string(), Value::String("font-read".to_string()));
    map.insert(
        "resourceId".to_string(),
        Value::String(resource_id.to_string()),
    );
    let resp = match proc.request(map).await {
        Ok(r) => r,
        Err(err) => {
            return json_resp(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    if resp.get("ok").and_then(Value::as_bool) != Some(true) {
        return json_resp(kit_error_status(&resp), resp);
    }
    let Some(stream_id) = resp.get("stream").and_then(Value::as_u64) else {
        return json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "error": "font-read response missing stream id" }),
        );
    };
    let content_type = resp
        .get("contentType")
        .and_then(Value::as_str)
        .unwrap_or("application/octet-stream");
    match proc.read_side_stream(stream_id).await {
        Ok(data) => bytes_resp(
            StatusCode::OK,
            content_type,
            data,
            Some("public, max-age=3600"),
        ),
        Err(err) => json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        ),
    }
}

async fn handle_media_read(
    document_id: &str,
    reference: &str,
    purpose: &str,
    range_header: Option<&str>,
    state: &GatewayState,
) -> Response<GatewayBody> {
    let proc = match state.office_sdk.get_or_spawn(state) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    let mut map = serde_json::Map::new();
    map.insert(
        "op".to_string(),
        Value::String("open-media-read".to_string()),
    );
    map.insert(
        "documentId".to_string(),
        Value::String(document_id.to_string()),
    );
    map.insert(
        "reference".to_string(),
        Value::String(reference.to_string()),
    );
    map.insert(
        "purpose".to_string(),
        Value::String(if purpose == "download" {
            "download".to_string()
        } else {
            "display".to_string()
        }),
    );
    let parsed_range = range_header.and_then(parse_byte_range);
    if let Some((start, end_opt)) = parsed_range {
        let mut r = serde_json::Map::new();
        r.insert("start".to_string(), json!(start));
        if let Some(end) = end_opt {
            r.insert("end".to_string(), json!(end));
        }
        map.insert("range".to_string(), Value::Object(r));
    }

    let resp = match proc.request(map).await {
        Ok(r) => r,
        Err(err) => {
            return json_resp(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    if resp.get("ok").and_then(Value::as_bool) != Some(true) {
        return json_resp(kit_error_status(&resp), resp);
    }
    let Some(stream_id) = resp.get("stream").and_then(Value::as_u64) else {
        return json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "error": "open-media-read response missing stream id" }),
        );
    };
    let content_type = resp
        .get("contentType")
        .and_then(Value::as_str)
        .unwrap_or("application/octet-stream");
    match proc.read_side_stream(stream_id).await {
        Ok(data) => {
            let status = if parsed_range.is_some() {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            };
            bytes_resp(status, content_type, data, Some("private, max-age=300"))
        }
        Err(err) => json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        ),
    }
}

async fn handle_media_write(
    document_id: &str,
    query: &BTreeMap<String, String>,
    body: &[u8],
    state: &GatewayState,
) -> Response<GatewayBody> {
    let extension = query
        .get("extension")
        .map(String::as_str)
        .unwrap_or("png")
        .trim_start_matches('.');
    let proc = match state.office_sdk.get_or_spawn(state) {
        Ok(p) => p,
        Err(err) => {
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "ok": false, "error": err }),
            )
        }
    };

    let mut begin_map = serde_json::Map::new();
    begin_map.insert(
        "op".to_string(),
        Value::String("begin-media-write".to_string()),
    );
    begin_map.insert(
        "documentId".to_string(),
        Value::String(document_id.to_string()),
    );
    begin_map.insert(
        "extension".to_string(),
        Value::String(extension.to_string()),
    );
    if let Some(kind) = query.get("kind").filter(|k| !k.trim().is_empty()) {
        begin_map.insert("kind".to_string(), Value::String(kind.clone()));
    }

    let begin_resp = match proc.request(begin_map).await {
        Ok(r) => r,
        Err(err) => {
            return json_resp(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": err }),
            )
        }
    };
    if begin_resp.get("ok").and_then(Value::as_bool) != Some(true) {
        return json_resp(kit_error_status(&begin_resp), begin_resp);
    }
    let Some(stream_id) = begin_resp.get("stream").and_then(Value::as_u64) else {
        return json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "error": "begin-media-write missing stream id" }),
        );
    };

    if let Err(err) = proc.write_side_stream(stream_id, body) {
        return json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        );
    }

    let mut finish_map = serde_json::Map::new();
    finish_map.insert(
        "op".to_string(),
        Value::String("finish-media-write".to_string()),
    );
    finish_map.insert(
        "documentId".to_string(),
        Value::String(document_id.to_string()),
    );
    finish_map.insert("stream".to_string(), json!(stream_id));

    match proc.request(finish_map).await {
        Ok(resp) => {
            let status = if resp.get("ok").and_then(Value::as_bool) == Some(true) {
                StatusCode::OK
            } else {
                kit_error_status(&resp)
            };
            json_resp(status, resp)
        }
        Err(err) => json_resp(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": err }),
        ),
    }
}

async fn handle_media_cancel(
    document_id: &str,
    body: &[u8],
    state: &GatewayState,
) -> Response<GatewayBody> {
    let reference = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v.get("reference").and_then(Value::as_str).map(ToString::to_string));
    let Some(reference) = reference else {
        return json_resp(StatusCode::OK, json!({ "ok": true }));
    };
    let Ok(proc) = state.office_sdk.get_or_spawn(state) else {
        return json_resp(StatusCode::OK, json!({ "ok": true }));
    };
    let mut map = serde_json::Map::new();
    map.insert(
        "op".to_string(),
        Value::String("cancel-media-write".to_string()),
    );
    map.insert(
        "documentId".to_string(),
        Value::String(document_id.to_string()),
    );
    map.insert("reference".to_string(), Value::String(reference));
    let _ = proc.request(map).await;
    json_resp(StatusCode::OK, json!({ "ok": true }))
}

// ---------------------------------------------------------------------------
// Self-contained OfficeSDK WYSIWYG Host Page (`/api/office/host`)
// ---------------------------------------------------------------------------

const OFFICE_HOST_HTML: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:;" />
  <title>Plobi Office</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #f5f6f8;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    #editor-root {
      width: 100%;
      height: 100%;
      position: relative;
      overflow: hidden;
    }
    #status-overlay {
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      background: rgba(255, 255, 255, 0.94);
      color: #475569;
      font-size: 13px;
      z-index: 9999;
    }
    #status-overlay.hidden { display: none; }
    .spinner {
      width: 22px;
      height: 22px;
      border: 2px solid #cbd5e1;
      border-top-color: #0f172a;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div id="editor-root"></div>
  <div id="status-overlay">
    <div class="spinner"></div>
    <div id="status-text">正在加载 Office 引擎...</div>
  </div>
  <script type="module">
    import {
      createOfflineEditor,
      parseResourceCatalog,
      EDITOR_CAPABILITIES
    } from '/api/office/sdk/bundle/offline-editor.js';

    const params = new URLSearchParams(window.location.search);
    const filePath = params.get('path') || '';
    const requestedMode = params.get('mode') === 'readonly' ? 'readonly' : 'edit';
    const requestedLang = params.get('lang') || 'zh-CN';
    const container = document.getElementById('editor-root');
    const overlay = document.getElementById('status-overlay');
    const statusText = document.getElementById('status-text');

    let editor = null;
    let documentId = null;
    let dirty = false;
    let changeChain = Promise.resolve();
    let saving = false;

    function notifyParent(type, payload = {}) {
      try {
        window.parent?.postMessage({ source: 'plobi-office-sdk', type, ...payload }, '*');
      } catch {}
    }

    function showError(message) {
      statusText.textContent = message;
      overlay.classList.remove('hidden');
      const sp = overlay.querySelector('.spinner');
      if (sp) sp.style.display = 'none';
      notifyParent('error', { message });
    }

    async function apiJson(url, opts = {}) {
      const resp = await fetch(url, {
        ...opts,
        headers: {
          'content-type': 'application/json',
          ...(opts.headers || {})
        }
      });
      const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (!resp.ok || data.ok === false) {
        throw new Error(data.message || data.error || data.code || `HTTP ${resp.status}`);
      }
      return data;
    }

    function enqueueChange(changeBody) {
      dirty = true;
      notifyParent('dirty', { unsaved: true });
      changeChain = changeChain
        .then(() =>
          apiJson('/api/office/change', {
            method: 'POST',
            body: JSON.stringify({ documentId, body: changeBody })
          })
        )
        .catch((err) => {
          notifyParent('change-error', { message: String(err?.message || err) });
        });
    }

    async function saveDocument() {
      if (!editor || !documentId || saving) return;
      saving = true;
      notifyParent('saving', { saving: true });
      try {
        await editor.prepare();
        await changeChain;
        const res = await apiJson('/api/office/save', {
          method: 'POST',
          body: JSON.stringify({ documentId })
        });
        dirty = false;
        notifyParent('dirty', { unsaved: false });
        notifyParent('saved', { ok: true, rebound: res.rebound || null });
      } catch (err) {
        notifyParent('saved', { ok: false, error: String(err?.message || err) });
      } finally {
        saving = false;
        notifyParent('saving', { saving: false });
      }
    }

    function closeBeacon() {
      if (!documentId) return;
      const id = documentId;
      documentId = null;
      try {
        if (editor) {
          editor.destroy();
          editor = null;
        }
      } catch {}
      try {
        navigator.sendBeacon(
          '/api/office/close',
          new Blob([JSON.stringify({ documentId: id })], { type: 'application/json' })
        );
      } catch {}
    }

    window.addEventListener('pagehide', closeBeacon);
    window.addEventListener('beforeunload', closeBeacon);

    window.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        if (requestedMode === 'edit') {
          void saveDocument();
        }
      }
    });

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || msg.source !== 'plobi-office-host') return;
      if (msg.type === 'save') {
        void saveDocument();
      } else if (msg.type === 'undo' && editor?.undo) {
        void editor.undo();
      } else if (msg.type === 'redo' && editor?.redo) {
        void editor.redo();
      }
    });

    async function boot() {
      if (!filePath) {
        showError('缺少文件路径参数');
        return;
      }

      statusText.textContent = '正在加载资源清单...';
      const catalogResp = await fetch('/api/office/sdk/resources/catalog.json');
      if (!catalogResp.ok) {
        throw new Error(`资源清单加载失败 (${catalogResp.status})`);
      }
      const catalog = parseResourceCatalog(await catalogResp.json());

      statusText.textContent = '正在解析文档...';
      const opened = await apiJson('/api/office/open', {
        method: 'POST',
        body: JSON.stringify({ path: filePath })
      });

      documentId = opened.documentId;
      const suite = opened.suite;
      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      const mode = suite === 'pdf' ? 'readonly' : requestedMode;
      const language = suite === 'sheet' ? 'zh-CN' : requestedLang;

      const fontProvider = {
        async getSystemCatalog() {
          const fc = await apiJson('/api/office/fonts/catalog', { method: 'GET' });
          return {
            status: 'available',
            pending: Boolean(fc.pending),
            catalog: {
              schemaVersion: fc.schemaVersion || 'font-catalog-v1',
              catalogVersion: fc.catalogVersion || 'font-resource-cache-v1',
              fonts: Array.isArray(fc.fonts) ? fc.fonts : []
            }
          };
        },
        async readResource(resourceId) {
          const r = await fetch(`/api/office/fonts/resource/${encodeURIComponent(resourceId)}`);
          if (!r.ok) throw new Error(`font read failed: ${r.status}`);
          return new Uint8Array(await r.arrayBuffer());
        }
      };

      const assets = {
        baseUrl: `/api/office/media/${encodeURIComponent(documentId)}/`,
        resolveReadUrl(resourceRef, info) {
          const purpose = info?.purpose === 'download' ? 'download' : 'display';
          return `/api/office/media/${encodeURIComponent(documentId)}/${encodeURIComponent(resourceRef)}?purpose=${purpose}`;
        }
      };

      const fileInfo = { id: documentId, name: fileName };
      if ((suite === 'document' || suite === 'sheet') && opened.file && EDITOR_CAPABILITIES?.fileMetadata) {
        if (Number.isInteger(opened.file.createdAt) && opened.file.createdAt > 0) {
          fileInfo.createdAt = opened.file.createdAt;
        }
        if (Number.isInteger(opened.file.updatedAt) && opened.file.updatedAt > 0) {
          fileInfo.updatedAt = opened.file.updatedAt;
        }
        if (Number.isInteger(opened.file.size) && opened.file.size >= 0) {
          fileInfo.size = opened.file.size;
        }
      }

      const opts = {
        container,
        suite,
        content: opened.content,
        mode,
        language,
        direction: 'ltr',
        resources: {
          baseUrl: '/api/office/sdk/resources/',
          catalog
        },
        fontProvider,
        assets,
        file: fileInfo
      };

      if (mode === 'edit') {
        if (suite === 'document' || suite === 'presentation') {
          opts.nextChangeSetRevision =
            typeof opened.nextChangeSetRevision === 'number' ? opened.nextChangeSetRevision : 0;
        }
        if (suite === 'sheet' || suite === 'document' || (suite === 'presentation' && EDITOR_CAPABILITIES?.presentationComment)) {
          opts.user = { uid: 'plobi-local', name: 'Plobi' };
        }
        opts.attachment = {
          store: {
            async store(input) {
              const ext = input?.extension || 'png';
              const qs = new URLSearchParams({ extension: ext });
              if (input?.kind) qs.set('kind', input.kind);
              const rawBytes =
                input?.bytes instanceof Uint8Array
                  ? input.bytes
                  : input?.file
                    ? new Uint8Array(await input.file.arrayBuffer())
                    : new Uint8Array();
              const resp = await fetch(`/api/office/media/${encodeURIComponent(documentId)}?${qs.toString()}`, {
                method: 'POST',
                headers: { 'content-type': 'application/octet-stream' },
                body: rawBytes
              });
              const data = await resp.json();
              if (!resp.ok || !data.ok) {
                throw new Error(data.error || `media upload failed (${resp.status})`);
              }
              return data.reference;
            },
            async cancel(resourceRef) {
              await fetch(`/api/office/media/${encodeURIComponent(documentId)}/cancel`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ reference: resourceRef })
              }).catch(() => {});
            }
          }
        };
      }

      statusText.textContent = '正在渲染文档...';
      editor = createOfflineEditor(opts);

      editor.on('change', (ev) => {
        enqueueChange(ev.body);
      });

      editor.on('saveIntent', () => {
        if (mode === 'edit') {
          void saveDocument();
        }
      });

      editor.on('stateChange', (st) => {
        if (st?.phase === 'ready') {
          overlay.classList.add('hidden');
          notifyParent('ready', {
            suite,
            documentId,
            mode,
            unsaved: Boolean(opened.unsaved)
          });
        } else if (st?.phase === 'failed') {
          showError(st?.error?.message || '编辑器初始化失败');
        }
      });

      editor.on('transferFault', (fault) => {
        notifyParent('error', { message: fault?.message || '文档同步异常' });
      });

      await editor.start();
      overlay.classList.add('hidden');
      notifyParent('ready', {
        suite,
        documentId,
        mode,
        unsaved: Boolean(opened.unsaved)
      });
    }

    boot().catch((err) => {
      showError(String(err?.message || err));
    });
  </script>
</body>
</html>
"#;

fn serve_office_host_page() -> Response<GatewayBody> {
    cors_builder(StatusCode::OK)
        .header("content-type", "text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .body(GatewayBody::Full(Full::new(Bytes::from(
            OFFICE_HOST_HTML.as_bytes().to_vec(),
        ))))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::GatewayState;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::io::Cursor;

    #[test]
    fn command_and_side_frame_roundtrip() {
        let mut buf = Vec::new();
        let val = json!({ "id": "1", "op": "font-catalog" });
        write_command_frame(&mut buf, &val).unwrap();
        let mut cursor = Cursor::new(buf);
        let decoded = read_command_frame(&mut cursor).unwrap();
        assert_eq!(decoded, val);

        let mut sbuf = Vec::new();
        let payload = b"hello-side-stream";
        write_side_frame(&mut sbuf, 42, payload).unwrap();
        let mut scursor = Cursor::new(sbuf);
        let (sid, bytes) = read_side_frame(&mut scursor).unwrap();
        assert_eq!(sid, 42);
        assert_eq!(bytes, payload);
    }

    #[test]
    fn parse_byte_range_handles_open_and_closed_ranges() {
        assert_eq!(parse_byte_range("bytes=0-1023"), Some((0, Some(1023))));
        assert_eq!(parse_byte_range("bytes=512-"), Some((512, None)));
        assert_eq!(parse_byte_range("invalid"), None);
    }

    #[tokio::test]
    async fn live_officesdk_status_open_and_font_catalog() {
        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        let tools = Arc::new(ToolRegistry::new());
        let cron = Arc::new(Mutex::new(CronScheduler::default()));
        let tmp = std::env::temp_dir().join(format!(
            "plobi-office-gw-test-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let repo_plugins = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let state = GatewayState::new(db, tools, cron)
            .with_plobi_home(tmp.clone())
            .with_repo_plugins_dir(repo_plugins);

        let info = resolve_office_sdk(&state);
        if !info.available() {
            // Skip live runtime test on environments where `.officesdk` is not downloaded.
            return;
        }

        // Verify /api/office/status
        let resp = handle_office_route(
            &Method::GET,
            "/api/office/status",
            &BTreeMap::new(),
            None,
            &[],
            &state,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);

        // Verify static SDK asset serving + path traversal rejection
        let js_resp = handle_office_route(
            &Method::GET,
            "/api/office/sdk/bundle/offline-editor.js",
            &BTreeMap::new(),
            None,
            &[],
            &state,
        )
        .await;
        assert_eq!(js_resp.status(), StatusCode::OK);

        let bad_resp = handle_office_route(
            &Method::GET,
            "/api/office/sdk/../package.json",
            &BTreeMap::new(),
            None,
            &[],
            &state,
        )
        .await;
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // Verify live font-catalog via Protocol 5
        let fc_resp = handle_office_route(
            &Method::GET,
            "/api/office/fonts/catalog",
            &BTreeMap::new(),
            None,
            &[],
            &state,
        )
        .await;
        assert_eq!(fc_resp.status(), StatusCode::OK);

        // Verify opening a real minimal DOCX if present in /tmp/plobi-officesdk-probe/test.docx
        let sample_docx = PathBuf::from("/tmp/plobi-officesdk-probe/test.docx");
        if sample_docx.is_file() {
            let body = serde_json::to_vec(&json!({ "path": sample_docx })).unwrap();
            let open_resp = handle_office_route(
                &Method::POST,
                "/api/office/open",
                &BTreeMap::new(),
                None,
                &body,
                &state,
            )
            .await;
            assert_eq!(open_resp.status(), StatusCode::OK);
        }
    }
}
