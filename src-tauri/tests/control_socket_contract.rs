#![cfg(unix)]
// Local settings control socket protocol, driven by a fake backend. No I/O.
// Items only main.rs uses are dead code in this test crate.
#[allow(dead_code)]
#[path = "../src/control_socket.rs"]
mod control_socket;
#[allow(dead_code)]
#[path = "../src/secret_sync.rs"]
mod secret_sync;
#[allow(dead_code)]
#[path = "../src/vault_coordinator.rs"]
mod vault_coordinator;

use control_socket::*;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use vault_coordinator::{
    LateOutcome, LoadPhase, MutateOutcome, ReadResult, VaultCoordinator, VaultState, VaultStore,
};

const SENTINEL: &str = "sk-SENTINEL-0123456789abcdef";
const TOKEN: &str = "fake-token-abc"; // secret-scan: allow (test fixture)

struct FakeBackend {
    token: Option<String>,
    phase: LoadPhase,
    values: Mutex<Vec<(String, Option<String>)>>,
    outcome: Mutex<MutateOutcome>,
    calls: Mutex<Vec<String>>,
}

impl FakeBackend {
    fn new() -> Self {
        FakeBackend {
            token: Some(TOKEN.to_string()),
            phase: LoadPhase::Ready,
            values: Mutex::new(vec![
                ("OLLAMA_MODEL".into(), Some("gemma4:12b".into())),
                ("GROQ_API_KEY".into(), Some(SENTINEL.into())),
                ("OLLAMA_API_URL".into(), None),
            ]),
            outcome: Mutex::new(MutateOutcome::Saved),
            calls: Mutex::new(Vec::new()),
        }
    }
}

impl ControlBackend for FakeBackend {
    fn token(&self) -> Option<String> {
        self.token.clone()
    }
    fn phase(&self) -> LoadPhase {
        self.phase
    }
    fn is_supported(&self, key: &str) -> bool {
        self.values.lock().unwrap().iter().any(|(k, _)| k == key)
    }
    fn read(&self) -> ReadView {
        ReadView {
            values: self.values.lock().unwrap().clone(),
            source: "vault",
            revision: 7,
            pending_writes: 0,
        }
    }
    fn mutate(&self, key: &str, value: Option<String>) -> MutateOutcome {
        self.calls
            .lock()
            .unwrap()
            .push(format!("{key}:{}", value.is_some()));
        self.outcome.lock().unwrap().clone()
    }
}

fn req(backend: &FakeBackend, line: &str) -> Value {
    let out = handle_request(backend, line);
    assert!(
        !out.to_string().contains(SENTINEL),
        "response leaked the value: {out}"
    );
    out
}

fn code(v: &Value) -> &str {
    v["code"].as_str().unwrap()
}

#[test]
fn mask_shows_readable_keys_and_masks_everything_else() {
    assert_eq!(
        mask_setting("OLLAMA_MODEL", Some("gemma4:12b")),
        "gemma4:12b"
    );
    assert_eq!(mask_setting("OLLAMA_MODEL", None), "unset");
    assert_eq!(mask_setting("GROQ_API_KEY", Some("  ")), "unset");
    assert_eq!(mask_setting("GROQ_API_KEY", Some("short-key")), "set");
    assert_eq!(mask_setting("GROQ_API_KEY", Some(SENTINEL)), "set (…cdef)");
    assert_eq!(mask_setting("ACLED_EMAIL", Some("me@example.com")), "set");
}

#[test]
fn a_url_key_that_is_not_a_valid_url_is_never_partially_shown() {
    for key in ["OLLAMA_API_URL", "WS_RELAY_URL", "S2U_TAK_URL"] {
        for value in [
            format!("user:{SENTINEL}@host"),
            SENTINEL.to_string(),
            format!("host/{SENTINEL}"),
        ] {
            let masked = mask_setting(key, Some(&value));
            assert_eq!(masked, "set");
            assert!(!masked.contains("SENTINEL") && !masked.contains("cdef"));
        }
    }
}

#[test]
fn url_masking_keeps_only_scheme_host_and_port() {
    assert_eq!(
        mask_setting("OLLAMA_API_URL", Some("http://127.0.0.1:11434")),
        "http://127.0.0.1:11434"
    );
    assert_eq!(
        mask_setting(
            "OLLAMA_API_URL",
            Some("https://user:pw@host.example:8443/x")
        ),
        "https://host.example:8443"
    );
    assert_eq!(
        mask_setting("WS_RELAY_URL", Some("wss://relay.example/tok/abcdef")),
        "wss://relay.example"
    );
    assert_eq!(
        mask_setting("WS_RELAY_URL", Some("https://relay.example?key=abc#frag")),
        "https://relay.example"
    );
    assert_eq!(
        mask_setting("S2U_TAK_URL", Some("https://[::1]:8089/")),
        "https://[::1]:8089"
    );
    assert_eq!(
        mask_setting("OLLAMA_API_URL", Some("not a url at all, really long")),
        "set"
    );
    assert_eq!(
        mask_setting("OLLAMA_API_URL", Some("https://user:pa/ss@host")),
        "set"
    );
    assert_eq!(mask_setting("OLLAMA_API_URL", Some("://host")), "set");
}

#[test]
fn value_validation() {
    assert_eq!(validate_value(Some("  ok  ")), Ok("ok".to_string()));
    assert!(validate_value(None).is_err());
    assert!(validate_value(Some("   ")).is_err());
    assert!(validate_value(Some(&"a".repeat(4097))).is_err());
    assert!(validate_value(Some(&"a".repeat(4096))).is_ok());
    assert!(validate_value(Some("a\u{7}b")).is_err());
    for c in [
        '\u{061C}', '\u{200B}', '\u{200F}', '\u{2028}', '\u{202E}', '\u{2060}', '\u{2069}',
        '\u{FEFF}',
    ] {
        assert!(validate_value(Some(&format!("a{c}b"))).is_err(), "{c:?}");
    }
    assert!(validate_value(Some("caf\u{e9} \u{4e2d}")).is_ok());
}

#[test]
fn bidi_values_are_rejected_without_echo() {
    let b = FakeBackend::new();
    let line = format!(
        r#"{{"token":"fake-token-abc","op":"set","key":"GROQ_API_KEY","value":"{SENTINEL}\u202Edef"}}"#
    );
    let out = req(&b, &line);
    assert_eq!(code(&out), "invalid_value");
    assert!(!out.to_string().contains("def"));
    assert!(b.calls.lock().unwrap().is_empty());
}

#[test]
fn an_empty_expected_token_is_unavailable() {
    for t in ["", "  "] {
        let mut b = FakeBackend::new();
        b.token = Some(t.to_string());
        assert_eq!(code(&req(&b, r#"{"token":"","op":"list"}"#)), "unavailable");
    }
}

#[test]
fn token_comparison() {
    assert!(tokens_match(TOKEN, TOKEN));
    assert!(!tokens_match("fake-token-abd", TOKEN));
    assert!(!tokens_match("", TOKEN));
    assert!(!tokens_match(&format!("{TOKEN}x"), TOKEN));
}

#[test]
fn request_parsing_rejects_bad_input() {
    let b = FakeBackend::new();
    assert_eq!(code(&req(&b, "not json")), "bad_request");
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"list","extra":1}"#
        )),
        "bad_request"
    );
    assert_eq!(
        code(&req(&b, r#"{"token":"fake-token-abc","op":"drop"}"#)),
        "bad_request"
    );
    assert_eq!(
        code(&req(&b, r#"{"token":"wrong","op":"list"}"#)),
        "unauthorized"
    );
    assert_eq!(
        code(&req(&b, r#"{"token":"fake-token-abc","op":"get"}"#)),
        "bad_request"
    );
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"get","key":"NOPE"}"#
        )),
        "unknown_key"
    );
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"unset","key":"GROQ_API_KEY","value":"x"}"#
        )),
        "bad_request"
    );
}

#[test]
fn missing_token_is_unavailable_and_loading_blocks_everything() {
    let mut b = FakeBackend::new();
    b.token = None;
    assert_eq!(
        code(&req(&b, r#"{"token":"x","op":"list"}"#)),
        "unavailable"
    );
    let mut b = FakeBackend::new();
    b.phase = LoadPhase::Loading;
    assert_eq!(
        code(&req(&b, r#"{"token":"fake-token-abc","op":"list"}"#)),
        "loading"
    );
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"x"}"#
        )),
        "loading"
    );
    assert!(b.calls.lock().unwrap().is_empty());
}

#[test]
fn reads_are_masked_and_carry_provenance() {
    let b = FakeBackend::new();
    let out = req(&b, r#"{"token":"fake-token-abc","op":"list"}"#);
    assert_eq!(out["ok"], true);
    assert_eq!(out["source"], "vault");
    assert_eq!(out["revision"], 7);
    assert_eq!(out["pendingWrites"], 0);
    let settings = out["settings"].as_array().unwrap();
    assert_eq!(settings.len(), 3);
    assert_eq!(settings[1]["value"], "set (…cdef)");
    let one = req(
        &b,
        r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#,
    );
    assert_eq!(one["settings"][0]["value"], "gemma4:12b");
}

#[test]
fn writes_map_every_coordinator_outcome() {
    let b = FakeBackend::new();
    let set = format!(
        r#"{{"token":"fake-token-abc","op":"set","key":"GROQ_API_KEY","value":"{SENTINEL}"}}"#
    );
    let saved = req(&b, &set);
    assert_eq!(
        (
            code(&saved),
            saved["ok"].as_bool(),
            saved["sidecarSync"].as_str()
        ),
        ("saved", Some(true), Some("queued"))
    );
    for (outcome, expected) in [
        (MutateOutcome::Pending, "pending"),
        (MutateOutcome::Busy, "busy"),
        (MutateOutcome::Refused("Saves are paused."), "saves_gated"),
        (
            MutateOutcome::Failed(format!("keychain said {SENTINEL}")),
            "failed",
        ),
    ] {
        *b.outcome.lock().unwrap() = outcome;
        let out = req(&b, &set);
        assert_eq!(code(&out), expected);
        assert_eq!(out["ok"], false);
    }
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"set","key":"GROQ_API_KEY","value":"  "}"#
        )),
        "invalid_value"
    );
    *b.outcome.lock().unwrap() = MutateOutcome::Saved;
    assert_eq!(
        code(&req(
            &b,
            r#"{"token":"fake-token-abc","op":"unset","key":"GROQ_API_KEY"}"#
        )),
        "saved"
    );
    assert_eq!(
        b.calls.lock().unwrap().last().unwrap(),
        "GROQ_API_KEY:false"
    ); // secret-scan: allow (test fixture)
}

use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

fn temp_root() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    // Short base: macOS temp_dir() is ~49 bytes, and the socket path must stay under 104.
    let dir = PathBuf::from("/tmp").join(format!(
        "cbctl-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn fast() -> Limits {
    Limits {
        io_deadline: Duration::from_millis(300),
        max_connections: 4,
    }
}

fn call(path: &Path, line: &str) -> Value {
    let mut s = UnixStream::connect(path).unwrap();
    s.write_all(line.as_bytes()).unwrap();
    s.write_all(b"\n").unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    serde_json::from_str(out.trim()).unwrap()
}

#[test]
fn path_length_limit() {
    assert!(check_path_len(Path::new(&format!("/{}", "a".repeat(102)))).is_ok());
    assert!(check_path_len(Path::new(&format!("/{}", "a".repeat(103)))).is_err());
    let real = socket_path(Path::new(
        "/Users/bradleybond/Library/Application Support/com.bradleybond.crystalball",
    ));
    assert!(real.ends_with("control/control.sock"));
    assert!(check_path_len(&real).is_ok());
}

#[test]
fn start_creates_a_private_dir_and_socket_and_serves() {
    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    let dir = std::fs::symlink_metadata(root.join("control")).unwrap();
    assert_eq!(dir.mode() & 0o777, 0o700);
    let sock = std::fs::symlink_metadata(server.path()).unwrap();
    assert_eq!(sock.mode() & 0o777, 0o600);
    let out = call(
        server.path(),
        r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#,
    );
    assert_eq!(out["settings"][0]["value"], "gemma4:12b");
}

#[test]
fn a_loose_or_symlinked_control_dir_disables_the_socket() {
    let root = temp_root();
    std::fs::create_dir(root.join("control")).unwrap();
    std::fs::set_permissions(root.join("control"), std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err());

    let root = temp_root();
    let elsewhere = temp_root();
    std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::os::unix::fs::symlink(&elsewhere, root.join("control")).unwrap();
    assert!(start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err());
}

#[test]
fn a_symlink_or_regular_file_at_the_socket_path_is_refused() {
    let root = temp_root();
    std::fs::create_dir(root.join("control")).unwrap();
    std::fs::set_permissions(root.join("control"), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(root.join("control/control.sock"), b"x").unwrap();
    assert!(start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err());
    std::fs::remove_file(root.join("control/control.sock")).unwrap();
    std::os::unix::fs::symlink("/tmp", root.join("control/control.sock")).unwrap();
    assert!(start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err());
}

#[test]
fn a_live_instance_is_left_alone_and_a_stale_socket_is_replaced() {
    let root = temp_root();
    let _first = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    assert!(
        start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err(),
        "live socket must not be stolen"
    );

    let root = temp_root();
    std::fs::create_dir(root.join("control")).unwrap();
    std::fs::set_permissions(root.join("control"), std::fs::Permissions::from_mode(0o700)).unwrap();
    drop(UnixListener::bind(root.join("control/control.sock")).unwrap());
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    assert_eq!(
        call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["ok"],
        true
    );
}

#[test]
fn unlink_only_removes_the_socket_this_process_bound() {
    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    std::fs::remove_file(server.path()).unwrap();
    let replacement = UnixListener::bind(server.path()).unwrap();
    server.unlink_if_ours();
    assert!(server.path().exists(), "a different inode must survive");
    drop(replacement);
    std::fs::remove_file(server.path()).unwrap();

    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    server.unlink_if_ours();
    assert!(!server.path().exists());
}

#[test]
fn oversized_requests_are_rejected_without_reading_the_rest() {
    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    let mut s = UnixStream::connect(server.path()).unwrap();
    let _ = s.write_all(&vec![b'a'; 64 * 1024 + 10]);
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    assert_eq!(v["code"], "too_large");
}

#[test]
fn a_silent_client_is_dropped_at_the_io_deadline() {
    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    let mut s = UnixStream::connect(server.path()).unwrap();
    let started = Instant::now();
    let mut out = Vec::new();
    s.read_to_end(&mut out).unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "deadline not enforced"
    );
    assert!(out.is_empty());
}

#[test]
fn a_trickling_client_hits_the_total_deadline() {
    let root = temp_root();
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    let mut s = UnixStream::connect(server.path()).unwrap();
    let started = Instant::now();
    let mut closed = false;
    for _ in 0..20 {
        if s.write_all(b"a").is_err() {
            closed = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
        if started.elapsed() > Duration::from_millis(800) {
            break;
        }
    }
    let mut out = Vec::new();
    let _ = s.read_to_end(&mut out);
    assert!(
        started.elapsed() < Duration::from_millis(1200),
        "deadline is per-read, not total (closed early: {closed})"
    );
}

struct BlockingBackend {
    inner: FakeBackend,
    entered: Mutex<mpsc::Sender<()>>,
    release: Mutex<mpsc::Receiver<()>>,
}
impl ControlBackend for BlockingBackend {
    fn token(&self) -> Option<String> {
        self.inner.token()
    }
    fn phase(&self) -> LoadPhase {
        self.inner.phase()
    }
    fn is_supported(&self, key: &str) -> bool {
        self.inner.is_supported(key)
    }
    fn read(&self) -> ReadView {
        self.inner.read()
    }
    fn mutate(&self, _key: &str, _value: Option<String>) -> MutateOutcome {
        self.entered.lock().unwrap().send(()).unwrap();
        self.release.lock().unwrap().recv().unwrap();
        MutateOutcome::Saved
    }
}

#[test]
fn a_fifth_concurrent_connection_gets_busy() {
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let backend = Arc::new(BlockingBackend {
        inner: FakeBackend::new(),
        entered: Mutex::new(entered_tx),
        release: Mutex::new(release_rx),
    });
    let root = temp_root();
    let server = start_with(&root, backend, fast()).unwrap();
    let set = r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"x"}"#;
    let mut held = Vec::new();
    // The first connection blocks in mutate holding the release lock; the other
    // three block on that lock. All four hold slots.
    let mut first = UnixStream::connect(server.path()).unwrap();
    first.write_all(format!("{set}\n").as_bytes()).unwrap();
    entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    held.push(first);
    for _ in 0..3 {
        let mut s = UnixStream::connect(server.path()).unwrap();
        s.write_all(format!("{set}\n").as_bytes()).unwrap();
        held.push(s);
    }
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(call(server.path(), set)["code"], "busy");
    for _ in 0..4 {
        release_tx.send(()).unwrap();
    }
    for mut s in held {
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        assert!(out.contains("\"saved\""), "{out}");
    }
    assert_eq!(
        call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["ok"],
        true,
        "slots are released"
    );
}

#[derive(Default)]
struct MemStore {
    events: Mutex<Vec<String>>,
    holds: Mutex<VecDeque<mpsc::Receiver<Result<(), String>>>>,
}
impl MemStore {
    fn hold_next_write(&self) -> mpsc::Sender<Result<(), String>> {
        let (tx, rx) = mpsc::channel();
        self.holds.lock().unwrap().push_back(rx);
        tx
    }
    fn events(&self) -> Vec<String> {
        self.events.lock().unwrap().clone()
    }
    fn wait_for(&self, needle: &str) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.events().iter().any(|e| e == needle) {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {needle}: {:?}",
                self.events()
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
impl VaultStore for MemStore {
    fn write_vault(&self, _s: &HashMap<String, String>) -> Result<(), String> {
        let hold = self.holds.lock().unwrap().pop_front();
        match hold {
            Some(rx) => rx.recv().unwrap_or(Err("dropped".into())),
            None => Ok(()),
        }
    }
    fn write_shadow(&self, _s: &HashMap<String, String>) {}
    fn push_key(&self, key: &str, _v: Option<&str>) {
        self.events.lock().unwrap().push(format!("push:{key}"));
    }
    fn push_all(&self, _s: &HashMap<String, String>) {}
    fn push_launch_keys(&self, _g: u64, _k: Vec<String>) {}
    fn finish_migration(&self, _k: &[String]) {}
    fn late_outcome(&self, _o: &LateOutcome) {}
    fn committed(&self, key: &str) {
        self.events.lock().unwrap().push(format!("committed:{key}"));
    }
}

const KEYS: [&str; 2] = ["OLLAMA_MODEL", "GROQ_API_KEY"];

struct CoordBackend {
    state: Arc<VaultState>,
    writer: VaultCoordinator,
    wait: Duration,
}
impl ControlBackend for CoordBackend {
    fn token(&self) -> Option<String> {
        Some(TOKEN.into())
    }
    fn phase(&self) -> LoadPhase {
        self.state.phase()
    }
    fn is_supported(&self, key: &str) -> bool {
        KEYS.contains(&key)
    }
    fn read(&self) -> ReadView {
        build_read_view(&self.state, &KEYS, Some(self.writer.write_state()))
    }
    fn mutate(&self, key: &str, value: Option<String>) -> MutateOutcome {
        self.writer.mutate(key, value, self.wait)
    }
}

fn coord(load: ReadResult, wait: Duration) -> (Arc<CoordBackend>, Arc<MemStore>) {
    let state = Arc::new(VaultState::new());
    let store = Arc::new(MemStore::default());
    let (writer, _t) = VaultCoordinator::start(state.clone(), store.clone()).unwrap();
    writer.load(load, state.generation(), Duration::from_secs(5));
    (
        Arc::new(CoordBackend {
            state,
            writer,
            wait,
        }),
        store,
    )
}

fn vault(pairs: &[(&str, &str)]) -> ReadResult {
    ReadResult::Vault(
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    )
}

#[test]
fn socket_writes_commit_through_the_real_coordinator_and_fire_the_hook() {
    let (backend, store) = coord(vault(&[]), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let out = call(
        server.path(),
        r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"gemma4:12b"}"#,
    );
    assert_eq!(out["code"], "saved");
    assert_eq!(out["sidecarSync"], "queued");
    store.wait_for("committed:OLLAMA_MODEL");
    let read = call(
        server.path(),
        r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#,
    );
    assert_eq!(read["settings"][0]["value"], "gemma4:12b");
    assert_eq!(read["source"], "vault");
}

#[test]
fn gui_and_socket_writes_to_one_key_commit_in_order() {
    let (backend, store) = coord(vault(&[]), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let hold = store.hold_next_write();
    let gui = {
        let b = backend.clone();
        std::thread::spawn(move || {
            b.writer
                .mutate("OLLAMA_MODEL", Some("gui".into()), Duration::from_secs(5))
        })
    };
    std::thread::sleep(Duration::from_millis(50));
    let path = server.path().to_path_buf();
    let cli = std::thread::spawn(move || {
        call(
            &path,
            r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"cli"}"#,
        )
    });
    std::thread::sleep(Duration::from_millis(50));
    hold.send(Ok(())).unwrap();
    assert_eq!(gui.join().unwrap(), MutateOutcome::Saved);
    assert_eq!(cli.join().unwrap()["code"], "saved");
    assert_eq!(
        backend
            .state
            .snapshot()
            .get("OLLAMA_MODEL")
            .map(String::as_str),
        Some("cli")
    );
}

#[test]
fn a_shadow_load_gates_socket_saves_and_reports_provenance() {
    let (backend, _store) = coord(ReadResult::Shadow(HashMap::new()), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend, fast()).unwrap();
    let out = call(
        server.path(),
        r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"x"}"#,
    );
    assert_eq!(out["code"], "saves_gated");
    assert_eq!(
        call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["source"],
        "shadow"
    );
}

#[test]
fn a_slow_store_reports_pending_then_commits_and_fires_the_hook() {
    let (backend, store) = coord(vault(&[]), Duration::from_millis(60));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let hold = store.hold_next_write();
    let out = call(
        server.path(),
        r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"slow"}"#,
    );
    assert_eq!(out["code"], "pending");
    assert_eq!(
        call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["pendingWrites"],
        1
    );
    hold.send(Ok(())).unwrap();
    store.wait_for("committed:OLLAMA_MODEL");
}

#[test]
fn a_read_never_pairs_old_values_with_a_newer_revision() {
    let (backend, _store) = coord(vault(&[]), Duration::from_secs(5));
    let start = backend.state.generation();
    let writer = backend.clone();
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = done.clone();
    let t = std::thread::spawn(move || {
        for n in 1..=300u64 {
            // Each commit bumps the revision by one, and its value names the revision it creates.
            let out = writer.mutate("OLLAMA_MODEL", Some((start + n).to_string()));
            assert!(matches!(out, MutateOutcome::Saved));
        }
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    let mut reads = 0;
    while !done.load(std::sync::atomic::Ordering::SeqCst) {
        let view = backend.read();
        let value = view.values[0].1.clone();
        if view.revision > start {
            assert_eq!(
                value,
                Some(view.revision.to_string()),
                "value and revision came from different commits"
            );
        }
        reads += 1;
    }
    t.join().unwrap();
    assert!(reads > 0);
}

#[test]
fn a_missing_writer_is_reported_as_non_authoritative() {
    let (backend, _store) = coord(vault(&[("OLLAMA_MODEL", "x")]), Duration::from_secs(5));
    let live = build_read_view(&backend.state, &KEYS, Some(backend.writer.write_state()));
    assert_eq!(live.source, "vault");
    let orphan = build_read_view(&backend.state, &KEYS, None);
    assert_eq!(orphan.source, "unavailable");
    assert_eq!(orphan.values[0].1.as_deref(), Some("x"));
    assert_eq!(orphan.revision, backend.state.generation());
}
