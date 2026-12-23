//! Local settings control socket (Unix only). The CLI and MCP tools read
//! masked settings and write through the vault coordinator. Values never
//! appear in responses, errors, or logs.

use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::vault_coordinator::{LoadPhase, MutateOutcome, VaultState, WriteState};

/// Non-sensitive keys shown in full (URLs reduced to scheme://host[:port]).
/// Kept separate from RENDERER_READABLE_KEYS, which holds real credentials.
pub const CLI_READABLE_KEYS: [&str; 8] = [
    "OLLAMA_API_URL",
    "OLLAMA_MODEL",
    "CLAUDE_MODEL",
    "WS_RELAY_URL",
    "VITE_WS_RELAY_URL",
    "VITE_OPENSKY_RELAY_URL",
    "S2U_TAK_URL",
    "S2U_TLS_INSECURE_OPT_IN",
];

pub const MAX_VALUE: usize = 4096;

const PENDING_HINT: &str = "Save not yet confirmed. Don't retry.";
const BUSY_HINT: &str = "Busy; the save did not start.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub token: String,
    pub op: Op,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
}

impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Request")
            .field("token", &"<redacted>")
            .field("op", &self.op)
            .field("key", &self.key)
            .field("value", &self.value.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    List,
    Get,
    Set,
    Unset,
}

pub struct ReadView {
    /// Every supported key in canonical order, with its raw cached value.
    pub values: Vec<(String, Option<String>)>,
    pub source: &'static str,
    pub revision: u64,
    pub pending_writes: u64,
}

/// Values, source and revision come from one lock acquisition, so a commit
/// that lands mid-read can never pair old values with its newer revision.
/// Without a writer the pending-write count is unknown, so the read is
/// reported as `unavailable` rather than as authoritative.
pub fn build_read_view(state: &VaultState, keys: &[&str], writer: Option<WriteState>) -> ReadView {
    let (map, source, revision) = state.consistent_view();
    let (source, pending_writes) = match writer {
        Some(w) => (source.as_str(), w.pending),
        None => ("unavailable", 0),
    };
    ReadView {
        values: keys
            .iter()
            .map(|k| (k.to_string(), map.get(*k).cloned()))
            .collect(),
        source,
        revision,
        pending_writes,
    }
}

pub trait ControlBackend: Send + Sync + 'static {
    fn token(&self) -> Option<String>;
    fn phase(&self) -> LoadPhase;
    fn is_supported(&self, key: &str) -> bool;
    fn read(&self) -> ReadView;
    fn mutate(&self, key: &str, value: Option<String>) -> MutateOutcome;
}

pub fn mask_credential(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() < 20 {
        return "set".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("set (…{tail})")
}

/// `scheme://host[:port]`, or `None` when the value is not a well-formed URL.
pub fn mask_url(value: &str) -> Option<String> {
    let (scheme, rest) = value.split_once("://")?;
    let mut scheme_chars = scheme.chars();
    if !scheme_chars.next()?.is_ascii_alphabetic()
        || !scheme_chars.all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    if host_port.is_empty()
        || !host_port
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c))
    {
        return None;
    }
    let port = if let Some(v6) = host_port.strip_prefix('[') {
        let (_, after) = v6.split_once(']')?;
        if after.is_empty() {
            None
        } else {
            Some(after.strip_prefix(':')?)
        }
    } else {
        match host_port.split_once(':') {
            Some((host, port)) if !host.is_empty() => Some(port),
            Some(_) => return None,
            None => None,
        }
    };
    if let Some(port) = port {
        if port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    Some(format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        host_port.to_ascii_lowercase()
    ))
}

pub fn mask_setting(key: &str, value: Option<&str>) -> String {
    let value = value.map(str::trim).unwrap_or("");
    if value.is_empty() {
        return "unset".to_string();
    }
    if !CLI_READABLE_KEYS.contains(&key) {
        return mask_credential(value);
    }
    if key.ends_with("_URL") {
        // A value mask_url rejects may still embed credentials; never show any of it.
        return mask_url(value).unwrap_or_else(|| "set".to_string());
    }
    value.to_string()
}

fn is_bidi_or_format(c: char) -> bool {
    matches!(
        c,
        '\u{061C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

pub fn validate_value(value: Option<&str>) -> Result<String, &'static str> {
    let trimmed = value.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return Err("value is empty; use unset to delete a setting");
    }
    if trimmed.len() > MAX_VALUE {
        return Err("value is longer than 4096 bytes");
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || is_bidi_or_format(c))
    {
        return Err("value contains control characters");
    }
    Ok(trimmed.to_string())
}

/// Compares SHA-256 digests with a fixed-length accumulate that never exits early.
pub fn tokens_match(presented: &str, expected: &str) -> bool {
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= std::hint::black_box(a[i] ^ b[i]);
    }
    std::hint::black_box(diff) == 0
}

pub fn reject(code: &str, message: &str) -> Value {
    json!({ "ok": false, "code": code, "message": message })
}

fn outcome_response(outcome: MutateOutcome) -> Value {
    match outcome {
        MutateOutcome::Saved => json!({ "ok": true, "code": "saved", "sidecarSync": "queued" }),
        MutateOutcome::Pending => reject("pending", PENDING_HINT),
        MutateOutcome::Busy => reject("busy", BUSY_HINT),
        MutateOutcome::Refused(message) => reject("saves_gated", message),
        MutateOutcome::Failed(_) => reject("failed", "The Keychain did not accept the change."),
    }
}

fn read_response(backend: &dyn ControlBackend, only: Option<&str>) -> Value {
    let view = backend.read();
    let settings: Vec<Value> = view
        .values
        .iter()
        .filter(|(k, _)| only.is_none_or(|o| o == k))
        .map(|(k, v)| json!({ "key": k, "value": mask_setting(k, v.as_deref()) }))
        .collect();
    json!({
        "ok": true,
        "code": "ok",
        "settings": settings,
        "source": view.source,
        "revision": view.revision,
        "pendingWrites": view.pending_writes,
    })
}

pub fn handle_request(backend: &dyn ControlBackend, line: &str) -> Value {
    let Ok(request) = serde_json::from_str::<Request>(line) else {
        return reject("bad_request", "Malformed request.");
    };
    let Some(expected) = backend.token().filter(|t| !t.trim().is_empty()) else {
        return reject("unavailable", "Crystal Ball is still starting.");
    };
    if !tokens_match(&request.token, &expected) {
        return reject("unauthorized", "Token mismatch.");
    }
    if backend.phase() == LoadPhase::Loading {
        return reject("loading", "The vault is still loading.");
    }
    if request.op == Op::List {
        if request.key.is_some() || request.value.is_some() {
            return reject("bad_request", "list takes no key or value.");
        }
        return read_response(backend, None);
    }
    let Some(key) = request.key.as_deref() else {
        return reject("bad_request", "A key is required.");
    };
    if !backend.is_supported(key) {
        return reject("unknown_key", "Unknown setting.");
    }
    match request.op {
        Op::Get => {
            if request.value.is_some() {
                return reject("bad_request", "get takes no value.");
            }
            read_response(backend, Some(key))
        }
        Op::Set => match validate_value(request.value.as_deref()) {
            Ok(value) => outcome_response(backend.mutate(key, Some(value))),
            Err(reason) => reject("invalid_value", reason),
        },
        Op::Unset => {
            if request.value.is_some() {
                return reject("bad_request", "unset takes no value.");
            }
            outcome_response(backend.mutate(key, None))
        }
        Op::List => unreachable!(),
    }
}

pub const MAX_REQUEST: usize = 64 * 1024;
pub const MAX_RESPONSE: usize = 256 * 1024;
/// macOS sun_path is 104 bytes including the terminating NUL.
const SUN_PATH_MAX: usize = 104;
/// Minimum write budget for a response produced after a slow save.
const MIN_WRITE_BUDGET: Duration = Duration::from_millis(500);
/// Bound on waiting for the client to close after a reply (see `send`).
const DRAIN_BUDGET: Duration = Duration::from_millis(250);

#[derive(Clone, Copy)]
pub struct Limits {
    pub io_deadline: Duration,
    pub max_connections: usize,
}

impl Limits {
    pub const DEFAULT: Limits = Limits {
        io_deadline: Duration::from_secs(5),
        max_connections: 4,
    };
}

pub struct ControlServer {
    path: PathBuf,
    dev: u64,
    ino: u64,
}

impl ControlServer {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Remove the socket file only if it is still the inode this process bound.
    pub fn unlink_if_ours(&self) {
        let path = self.path();
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.dev() == self.dev && meta.ino() == self.ino {
                let _ = fs::remove_file(path);
            }
        }
    }
}

pub fn socket_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("control").join("control.sock")
}

pub fn check_path_len(path: &Path) -> Result<(), String> {
    let len = path.as_os_str().len();
    if len >= SUN_PATH_MAX {
        return Err(format!(
            "control socket path is {len} bytes; the limit is {} bytes",
            SUN_PATH_MAX - 1
        ));
    }
    Ok(())
}

fn prepare_dir(dir: &Path, uid: u32) -> Result<(), String> {
    match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(dir)
                .map_err(|e| format!("cannot create control directory: {:?}", e.kind()))?;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
                .map_err(|e| format!("cannot set control directory mode: {:?}", e.kind()))?;
        }
        Err(e) => return Err(format!("cannot inspect control directory: {:?}", e.kind())),
        Ok(_) => {}
    }
    let meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("cannot inspect control directory: {:?}", e.kind()))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("control directory is not a real directory".to_string());
    }
    if meta.uid() != uid {
        return Err("control directory is owned by another user".to_string());
    }
    if meta.mode() & 0o777 != 0o700 {
        return Err("control directory mode is not 0700".to_string());
    }
    Ok(())
}

fn claim_socket_path(path: &Path) -> Result<(), String> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("cannot inspect control socket: {:?}", e.kind())),
        Ok(meta) => meta,
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_socket() {
        return Err("control.sock exists and is not a socket".to_string());
    }
    match UnixStream::connect(path) {
        Ok(_) => Err("another Crystal Ball instance owns the control socket".to_string()),
        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => fs::remove_file(path)
            .map_err(|e| format!("cannot remove stale control socket: {:?}", e.kind())),
        Err(e) => Err(format!("cannot probe control socket: {:?}", e.kind())),
    }
}

pub fn start(
    app_data_dir: &Path,
    backend: Arc<dyn ControlBackend>,
) -> Result<ControlServer, String> {
    start_with(app_data_dir, backend, Limits::DEFAULT)
}

pub fn start_with(
    app_data_dir: &Path,
    backend: Arc<dyn ControlBackend>,
    limits: Limits,
) -> Result<ControlServer, String> {
    let uid = fs::symlink_metadata(app_data_dir)
        .map_err(|e| format!("cannot inspect app data directory: {:?}", e.kind()))?
        .uid();
    let path = socket_path(app_data_dir);
    check_path_len(&path)?;
    prepare_dir(path.parent().expect("socket has a parent"), uid)?;
    claim_socket_path(&path)?;
    // The 0700 directory already blocks other users between bind and chmod.
    let listener = UnixListener::bind(&path)
        .map_err(|e| format!("cannot bind control socket: {:?}", e.kind()))?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("cannot set control socket mode: {:?}", e.kind()))?;
    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("cannot inspect control socket: {:?}", e.kind()))?;
    let server = ControlServer {
        path,
        dev: meta.dev(),
        ino: meta.ino(),
    };
    std::thread::Builder::new()
        .name("control-socket".into())
        .spawn(move || serve(listener, backend, limits))
        .map_err(|e| format!("cannot start control socket thread: {:?}", e.kind()))?;
    Ok(server)
}

struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn serve(listener: UnixListener, backend: Arc<dyn ControlBackend>, limits: Limits) {
    let active = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            // e.g. EMFILE: back off so a persistent error cannot spin a core.
            std::thread::sleep(Duration::from_millis(50));
            continue;
        };
        let previous = active.fetch_add(1, Ordering::SeqCst);
        let slot = Slot(active.clone());
        if previous >= limits.max_connections {
            send(&stream, &reject("busy", BUSY_HINT), MIN_WRITE_BUDGET);
            drop(slot);
            continue;
        }
        let backend = backend.clone();
        // If the spawn fails the closure (and its Slot) is dropped, freeing the slot.
        let _ = std::thread::Builder::new()
            .name("control-conn".into())
            .spawn(move || {
                let _slot = slot;
                serve_one(&stream, &*backend, limits.io_deadline);
            });
    }
}

enum ReadError {
    Io,
    TooLarge,
}

fn read_request(mut stream: &UnixStream, budget: Duration) -> Result<Vec<u8>, ReadError> {
    let started = Instant::now();
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    loop {
        let remaining = budget.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(ReadError::Io);
        }
        stream
            .set_read_timeout(Some(remaining))
            .map_err(|_| ReadError::Io)?;
        let room = (MAX_REQUEST + 1 - buf.len()).min(chunk.len());
        let n = stream.read(&mut chunk[..room]).map_err(|_| ReadError::Io)?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            buf.truncate(pos);
            break;
        }
        if buf.len() > MAX_REQUEST {
            return Err(ReadError::TooLarge);
        }
    }
    Ok(buf)
}

fn send(mut stream: &UnixStream, response: &Value, budget: Duration) {
    let mut bytes = response.to_string().into_bytes();
    if bytes.len() > MAX_RESPONSE {
        bytes = reject("failed", "Response too large.")
            .to_string()
            .into_bytes();
    }
    bytes.push(b'\n');
    if stream.set_write_timeout(Some(budget)).is_ok() {
        let _ = stream.write_all(&bytes);
    }
    // Linux resets the peer, discarding this reply, when a Unix socket closes
    // with unread bytes queued (e.g. a busy-rejected request). Send EOF, then
    // drain what the client sent until it closes or the drain budget runs out.
    let _ = stream.shutdown(std::net::Shutdown::Write);
    drain(stream, DRAIN_BUDGET);
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

fn drain(mut stream: &UnixStream, budget: Duration) {
    let deadline = Instant::now() + budget;
    let mut chunk = [0u8; 4096];
    let mut total = 0;
    while total <= MAX_REQUEST {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            return;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => total += n,
        }
    }
}

/// The I/O deadline covers reading the request plus writing the response.
/// Request handling (bounded by the coordinator's save wait) is not counted:
/// only the time spent in `read_request` is subtracted from the write budget,
/// and the write always gets at least MIN_WRITE_BUDGET.
fn serve_one(stream: &UnixStream, backend: &dyn ControlBackend, io_deadline: Duration) {
    let started = Instant::now();
    let read_result = read_request(stream, io_deadline);
    let read_time = started.elapsed().min(io_deadline);
    let response = match read_result {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(line) => handle_request(backend, &line),
            Err(_) => reject("bad_request", "Malformed request."),
        },
        Err(ReadError::TooLarge) => reject("too_large", "Request is larger than 64 KiB."),
        Err(ReadError::Io) => {
            let _ = stream.shutdown(std::net::Shutdown::Both);
            return;
        }
    };
    send(
        stream,
        &response,
        io_deadline.saturating_sub(read_time).max(MIN_WRITE_BUDGET),
    );
}
