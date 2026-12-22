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
use std::sync::Mutex;
use vault_coordinator::{LoadPhase, MutateOutcome};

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
        "set (…long)"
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
