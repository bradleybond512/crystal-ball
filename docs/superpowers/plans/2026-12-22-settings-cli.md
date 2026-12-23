# Settings via CLI, MCP, and GUI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every vault setting can be read (masked) and changed from `crystalball config …`, from MCP tools, and from the Settings GUI, all through the one native vault writer.

**Architecture:** The Rust core serves a Unix domain socket (`control_socket.rs`). The socket authenticates with the sidecar token and writes through the existing `VaultCoordinator`. The coordinator gets an on-commit hook that emits `settings-changed` to trusted windows, and the GUI reloads on that event. A Node `control-client.mjs` is shared by the CLI `config` subcommand and three MCP tools. A new plaintext key, `CLAUDE_MODEL`, is resolved per request on the Anthropic paths.

**Tech Stack:** Rust (Tauri 2, std `os::unix`, serde_json, sha2 already present), Node ESM (`node:net`, `node:test`, `node:vm`), TypeScript (tsx tests), zod (MCP schemas).

**Spec:** `docs/superpowers/specs/2026-12-21-settings-cli-design.md`

---

## Ground rules for every task

- Work in `~/developer/crystalball-settings`, branch `claude/settings-cli`.
- **No dependency changes.** Do not edit `Cargo.toml`, `Cargo.lock`, `package.json` dependencies, or `package-lock.json`. Script entries in `package.json` may change.
- Stage files by name only. Never use `git add -A` or `git add .`.
- Every commit message ends with a blank line and then `Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>`.
- Never print, log, or put a setting value in an error. Tests use the sentinel `sk-SENTINEL-0123456789abcdef` and assert it is absent.
- Rust tests run from `src-tauri`: `cd src-tauri && cargo test --test <name>`.

## Spec deviations (deliberate)

1. MCP tools live in a new file `tools/mcp-server/tools/settings.mjs`, not `stateful.mjs`. The settings tools talk to the control socket, not the sidecar, so they get their own file.
2. The spec allows `refused` / `saves_gated` as one code. The server always sends `saves_gated`. Clients treat both the same.
3. `get` and `list` both return a `settings` array, so the client has one shape to handle.

## Cache audit (spec §5)

These paths are affected by `CLAUDE_MODEL`:

- `api/claude-agent.js`: no response cache. The model is passed per request.
- The sidecar `faa-cam-analyze` and `faa-cam-digest` Anthropic calls: no response cache on either route.
- `src/services/synthesis/ai-brief-generator.ts`: holds `_cache` (a `CacheEntry` keyed by a data fingerprint, with a 30 min TTL). The brief is generated through `llm-adapter` → `/api/claude-agent`.

The brief cache stores generated text, not a model choice. After a model change, a cached brief lives for at most 30 minutes. This is acceptable and is documented here. It matches how an `OLLAMA_MODEL` change behaves today. No cache key change is needed. `AI_BRIEF_MODEL` is unused and is removed (Task 7).

## File map

| File | Status | Responsibility |
|---|---|---|
| `src-tauri/src/vault_coordinator.rs` | modify | `VaultStore::committed` hook called after each commit |
| `src-tauri/src/control_socket.rs` | create | Protocol, masking, auth, socket lifecycle, server loop (`#[cfg(unix)]`) |
| `src-tauri/tests/vault_coordinator_contract.rs` | modify | Commit-hook tests |
| `src-tauri/tests/control_socket_contract.rs` | create | Socket unit, lifecycle, concurrency, deadline, coordinator-integration tests |
| `src-tauri/src/main.rs` | modify | `CLAUDE_MODEL` key, backend impl, start/unlink, `settings-changed` emit |
| `src-tauri/sidecar/local-api-server.mjs` | modify | `CLAUDE_MODEL` in `ALLOWED_ENV_KEYS`, `resolveClaudeModel()` |
| `api/claude-agent.js` | modify | `resolveAgentModel()` per request |
| `src/services/runtime-config.ts`, `settings-constants.ts`, `analytics.ts`, `tauri-bridge.ts` | modify | Key plumbing, event listener |
| `src/components/RuntimeConfigPanel.ts` | modify | "Changed elsewhere" notice |
| `tools/mcp-server/control-client.mjs` | create | One-request socket client |
| `tools/mcp-server/config-command.mjs` | create | `config` subcommand (args, prompt, pipe, output, exit codes) |
| `tools/mcp-server/tools/settings.mjs` | create | `settings_get`, `settings_set`, `settings_unset` |
| `tools/mcp-server/cli.mjs`, `index.mjs`, `tool-catalog.mjs` | modify | Wire `config` and the tools |
| Docs, count pins | modify | 61→64 tools, 9→10 categories, 77→78 keys |

---

### Task 1: On-commit hook in the vault coordinator

**Files:**
- Modify: `src-tauri/src/vault_coordinator.rs:115-131` (trait), `:499-531` (`Writer::mutate`)
- Test: `src-tauri/tests/vault_coordinator_contract.rs`

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/vault_coordinator_contract.rs`, add a method to `impl VaultStore for FakeStore` (after `late_outcome`):

```rust
    fn committed(&self, key: &str) {
        self.record(format!("committed:{key}"));
    }
```

Append these tests at the end of the file:

```rust
#[test]
fn a_commit_fires_the_committed_hook_after_the_sidecar_push() {
    let (writer, store) = start_loaded(&[]);
    assert_eq!(set(&writer, "GROQ_API_KEY", "v1"), MutateOutcome::Saved);
    let events = store.events();
    let push = events.iter().position(|e| e == "push:GROQ_API_KEY=v1").expect("push");
    let committed = events.iter().position(|e| e == "committed:GROQ_API_KEY").expect("committed");
    assert!(push < committed, "{events:?}");
}

#[test]
fn a_pending_write_fires_the_committed_hook_when_it_lands() {
    let (writer, store) = start_loaded(&[]);
    let release = store.hold_next_write();
    assert_eq!(writer.mutate("GROQ_API_KEY", Some("late".to_string()), SHORT), MutateOutcome::Pending);
    assert!(!store.events().iter().any(|e| e.starts_with("committed:")));
    release.send(Ok(())).unwrap();
    store.wait_for_late(1);
    assert!(store.events().iter().any(|e| e == "committed:GROQ_API_KEY"));
}

#[test]
fn a_failed_write_never_fires_the_committed_hook() {
    let (writer, store) = start_loaded(&[]);
    store.fail_writes.store(true, Ordering::SeqCst);
    assert!(matches!(set(&writer, "GROQ_API_KEY", "v1"), MutateOutcome::Failed(_)));
    assert!(!store.events().iter().any(|e| e.starts_with("committed:")));
}
```

Before running, check the helper names against the file: `grep -nE "fn (start_loaded|set|events|hold_next_write|wait_for_late|record)|fail_writes|const (SHORT|LONG)|push:" src-tauri/tests/vault_coordinator_contract.rs`. If the push event string or a helper differs (e.g. no `wait_for_late`), adjust the test to the real name. The fake already records `late_outcome`, so poll `store.late` until its length is 1. Keep the assertions as written.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd src-tauri && cargo test --test vault_coordinator_contract committed`
Expected: compile error `method committed is not a member of trait VaultStore`.

- [ ] **Step 3: Implement the hook**

In `src-tauri/src/vault_coordinator.rs`, add this to `pub trait VaultStore` after `late_outcome`:

```rust
    /// A mutation committed to the vault (including a late pending one).
    /// Key name only. Runs on the writer thread; must not block.
    fn committed(&self, _key: &str) {}
```

In `Writer::mutate`, replace the tail:

```rust
        self.store.write_shadow(&proposed);
        self.store.push_key(key, value);
        Ok(())
```

with:

```rust
        self.store.write_shadow(&proposed);
        self.store.push_key(key, value);
        self.store.committed(key);
        Ok(())
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd src-tauri && cargo test --test vault_coordinator_contract`
Expected: all tests PASS, including the three new ones.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/vault_coordinator.rs src-tauri/tests/vault_coordinator_contract.rs
git commit -m "feat(vault): on-commit hook so every committed write can notify windows

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 2: Control socket protocol, masking, and auth (pure parts)

**Files:**
- Create: `src-tauri/src/control_socket.rs`
- Create: `src-tauri/tests/control_socket_contract.rs`

- [ ] **Step 1: Write the failing tests**

Create `src-tauri/tests/control_socket_contract.rs`. Copy the `#[path]` module header that `vault_coordinator_contract.rs` uses for `vault_coordinator` (and any module it depends on), then add `control_socket`:

```rust
#![cfg(unix)]
// Mirror the module includes at the top of vault_coordinator_contract.rs here,
// then add:
#[allow(dead_code)]
#[path = "../src/control_socket.rs"]
mod control_socket;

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
    fn token(&self) -> Option<String> { self.token.clone() }
    fn phase(&self) -> LoadPhase { self.phase }
    fn is_supported(&self, key: &str) -> bool { self.values.lock().unwrap().iter().any(|(k, _)| k == key) }
    fn read(&self) -> ReadView {
        ReadView { values: self.values.lock().unwrap().clone(), source: "vault", revision: 7, pending_writes: 0 }
    }
    fn mutate(&self, key: &str, value: Option<String>) -> MutateOutcome {
        self.calls.lock().unwrap().push(format!("{key}:{}", value.is_some()));
        self.outcome.lock().unwrap().clone()
    }
}

fn req(backend: &FakeBackend, line: &str) -> Value {
    let out = handle_request(backend, line);
    assert!(!out.to_string().contains(SENTINEL), "response leaked the value: {out}");
    out
}

fn code(v: &Value) -> &str { v["code"].as_str().unwrap() }

#[test]
fn mask_shows_readable_keys_and_masks_everything_else() {
    assert_eq!(mask_setting("OLLAMA_MODEL", Some("gemma4:12b")), "gemma4:12b");
    assert_eq!(mask_setting("OLLAMA_MODEL", None), "unset");
    assert_eq!(mask_setting("GROQ_API_KEY", Some("  ")), "unset");
    assert_eq!(mask_setting("GROQ_API_KEY", Some("short-key")), "set");
    assert_eq!(mask_setting("GROQ_API_KEY", Some(SENTINEL)), "set (…cdef)");
    assert_eq!(mask_setting("ACLED_EMAIL", Some("me@example.com")), "set");
}

#[test]
fn url_masking_keeps_only_scheme_host_and_port() {
    assert_eq!(mask_setting("OLLAMA_API_URL", Some("http://127.0.0.1:11434")), "http://127.0.0.1:11434");
    assert_eq!(mask_setting("OLLAMA_API_URL", Some("https://user:pw@host.example:8443/x")), "https://host.example:8443");
    assert_eq!(mask_setting("WS_RELAY_URL", Some("wss://relay.example/tok/abcdef")), "wss://relay.example");
    assert_eq!(mask_setting("WS_RELAY_URL", Some("https://relay.example?key=abc#frag")), "https://relay.example");
    assert_eq!(mask_setting("S2U_TAK_URL", Some("https://[::1]:8089/")), "https://[::1]:8089");
    assert_eq!(mask_setting("OLLAMA_API_URL", Some("not a url at all, really long")), "set (…long)");
    assert_eq!(mask_setting("OLLAMA_API_URL", Some("https://user:pa/ss@host")), "set");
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
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"list","extra":1}"#)), "bad_request");
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"drop"}"#)), "bad_request");
    assert_eq!(code(&req(&b, r#"{"token":"wrong","op":"list"}"#)), "unauthorized");
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"get"}"#)), "bad_request");
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"get","key":"NOPE"}"#)), "unknown_key");
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"unset","key":"GROQ_API_KEY","value":"x"}"#)), "bad_request");
}

#[test]
fn missing_token_is_unavailable_and_loading_blocks_everything() {
    let mut b = FakeBackend::new();
    b.token = None;
    assert_eq!(code(&req(&b, r#"{"token":"x","op":"list"}"#)), "unavailable");
    let mut b = FakeBackend::new();
    b.phase = LoadPhase::Loading;
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"list"}"#)), "loading");
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"x"}"#)), "loading");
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
    let one = req(&b, r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#);
    assert_eq!(one["settings"][0]["value"], "gemma4:12b");
}

#[test]
fn writes_map_every_coordinator_outcome() {
    let b = FakeBackend::new();
    let set = format!(r#"{{"token":"fake-token-abc","op":"set","key":"GROQ_API_KEY","value":"{SENTINEL}"}}"#);
    let saved = req(&b, &set);
    assert_eq!((code(&saved), saved["ok"].as_bool(), saved["sidecarSync"].as_str()), ("saved", Some(true), Some("queued")));
    for (outcome, expected) in [
        (MutateOutcome::Pending, "pending"),
        (MutateOutcome::Busy, "busy"),
        (MutateOutcome::Refused("Saves are paused."), "saves_gated"),
        (MutateOutcome::Failed(format!("keychain said {SENTINEL}")), "failed"),
    ] {
        *b.outcome.lock().unwrap() = outcome;
        let out = req(&b, &set);
        assert_eq!(code(&out), expected);
        assert_eq!(out["ok"], false);
    }
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"set","key":"GROQ_API_KEY","value":"  "}"#)), "invalid_value");
    *b.outcome.lock().unwrap() = MutateOutcome::Saved;
    assert_eq!(code(&req(&b, r#"{"token":"fake-token-abc","op":"unset","key":"GROQ_API_KEY"}"#)), "saved");
    assert_eq!(b.calls.lock().unwrap().last().unwrap(), "GROQ_API_KEY:false"); // secret-scan: allow (test fixture)
}
```

`control_socket.rs` refers to `crate::vault_coordinator`. In an integration test, `crate` is the test crate, so the `mod vault_coordinator;` include above satisfies the path.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd src-tauri && cargo test --test control_socket_contract`
Expected: compile error, `couldn't read src/control_socket.rs`.

- [ ] **Step 3: Implement the pure parts**

Create `src-tauri/src/control_socket.rs`:

```rust
//! Local settings control socket (Unix only). The CLI and MCP tools read
//! masked settings and write through the vault coordinator. Values never
//! appear in responses, errors, or logs.

use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::vault_coordinator::{LoadPhase, MutateOutcome};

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

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub token: String,
    pub op: Op,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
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
    if host_port.is_empty() || !host_port.chars().all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c)) {
        return None;
    }
    let port = if let Some(v6) = host_port.strip_prefix('[') {
        let (_, after) = v6.split_once(']')?;
        if after.is_empty() { None } else { Some(after.strip_prefix(':')?) }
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
    Some(format!("{}://{}", scheme.to_ascii_lowercase(), host_port.to_ascii_lowercase()))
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
        return mask_url(value).unwrap_or_else(|| mask_credential(value));
    }
    value.to_string()
}

pub fn validate_value(value: Option<&str>) -> Result<String, &'static str> {
    let trimmed = value.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return Err("value is empty; use unset to delete a setting");
    }
    if trimmed.len() > MAX_VALUE {
        return Err("value is longer than 4096 bytes");
    }
    if trimmed.chars().any(char::is_control) {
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
        .filter(|(k, _)| only.map_or(true, |o| o == k))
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
    let Some(expected) = backend.token() else {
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd src-tauri && cargo test --test control_socket_contract`
Expected: 8 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/control_socket.rs src-tauri/tests/control_socket_contract.rs
git commit -m "feat(control): settings socket protocol with masked reads and digest auth

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 3: Socket lifecycle and server loop

**Files:**
- Modify: `src-tauri/src/control_socket.rs` (append)
- Test: `src-tauri/tests/control_socket_contract.rs` (append)

- [ ] **Step 1: Write the failing tests**

Append to `src-tauri/tests/control_socket_contract.rs`:

```rust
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
    let dir = PathBuf::from("/tmp").join(format!("cbctl-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn fast() -> Limits { Limits { io_deadline: Duration::from_millis(300), max_connections: 4 } }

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
    let real = socket_path(Path::new("/Users/bradleybond/Library/Application Support/com.bradleybond.crystalball"));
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
    let out = call(server.path(), r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#);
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
    assert!(start_with(&root, Arc::new(FakeBackend::new()), fast()).is_err(), "live socket must not be stolen");

    let root = temp_root();
    std::fs::create_dir(root.join("control")).unwrap();
    std::fs::set_permissions(root.join("control"), std::fs::Permissions::from_mode(0o700)).unwrap();
    drop(UnixListener::bind(root.join("control/control.sock")).unwrap());
    let server = start_with(&root, Arc::new(FakeBackend::new()), fast()).unwrap();
    assert_eq!(call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["ok"], true);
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
    assert!(started.elapsed() < Duration::from_secs(2), "deadline not enforced");
    assert!(out.is_empty());
}

struct BlockingBackend { inner: FakeBackend, entered: Mutex<mpsc::Sender<()>>, release: Mutex<mpsc::Receiver<()>> }
impl ControlBackend for BlockingBackend {
    fn token(&self) -> Option<String> { self.inner.token() }
    fn phase(&self) -> LoadPhase { self.inner.phase() }
    fn is_supported(&self, key: &str) -> bool { self.inner.is_supported(key) }
    fn read(&self) -> ReadView { self.inner.read() }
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
    let backend = Arc::new(BlockingBackend { inner: FakeBackend::new(), entered: Mutex::new(entered_tx), release: Mutex::new(release_rx) });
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
    for _ in 0..4 { release_tx.send(()).unwrap(); }
    for mut s in held {
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        assert!(out.contains("\"saved\""), "{out}");
    }
    assert_eq!(call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["ok"], true, "slots are released");
}
```

The blocking-connection replies arrive after the 300 ms I/O deadline has passed, and they still succeed. That is intended: handling time is not counted against the I/O budget (see `serve_one`). The write gets a fresh minimum budget.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd src-tauri && cargo test --test control_socket_contract`
Expected: compile errors for `Limits`, `start_with`, `socket_path`, `check_path_len`.

- [ ] **Step 3: Implement the lifecycle and server**

Append to `src-tauri/src/control_socket.rs`, and merge these `use` lines into the import block at the top:

```rust
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
```

```rust
pub const MAX_REQUEST: usize = 64 * 1024;
pub const MAX_RESPONSE: usize = 256 * 1024;
/// macOS sun_path is 104 bytes including the terminating NUL.
const SUN_PATH_MAX: usize = 104;
/// Minimum write budget for a response produced after a slow save.
const MIN_WRITE_BUDGET: Duration = Duration::from_millis(500);

#[derive(Clone, Copy)]
pub struct Limits {
    pub io_deadline: Duration,
    pub max_connections: usize,
}

impl Limits {
    pub const DEFAULT: Limits = Limits { io_deadline: Duration::from_secs(5), max_connections: 4 };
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
        if let Ok(meta) = fs::symlink_metadata(&self.path) {
            if meta.dev() == self.dev && meta.ino() == self.ino {
                let _ = fs::remove_file(&self.path);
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
        return Err(format!("control socket path is {len} bytes; the limit is {} bytes", SUN_PATH_MAX - 1));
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
    let meta = fs::symlink_metadata(dir).map_err(|e| format!("cannot inspect control directory: {:?}", e.kind()))?;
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
        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => {
            fs::remove_file(path).map_err(|e| format!("cannot remove stale control socket: {:?}", e.kind()))
        }
        Err(e) => Err(format!("cannot probe control socket: {:?}", e.kind())),
    }
}

pub fn start(app_data_dir: &Path, backend: Arc<dyn ControlBackend>) -> Result<ControlServer, String> {
    start_with(app_data_dir, backend, Limits::DEFAULT)
}

pub fn start_with(app_data_dir: &Path, backend: Arc<dyn ControlBackend>, limits: Limits) -> Result<ControlServer, String> {
    let uid = fs::symlink_metadata(app_data_dir)
        .map_err(|e| format!("cannot inspect app data directory: {:?}", e.kind()))?
        .uid();
    let path = socket_path(app_data_dir);
    check_path_len(&path)?;
    prepare_dir(path.parent().expect("socket has a parent"), uid)?;
    claim_socket_path(&path)?;
    // The 0700 directory already blocks other users between bind and chmod.
    let listener = UnixListener::bind(&path).map_err(|e| format!("cannot bind control socket: {:?}", e.kind()))?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("cannot set control socket mode: {:?}", e.kind()))?;
    let meta = fs::symlink_metadata(&path).map_err(|e| format!("cannot inspect control socket: {:?}", e.kind()))?;
    let server = ControlServer { path, dev: meta.dev(), ino: meta.ino() };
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
        let Ok(stream) = stream else { continue };
        let previous = active.fetch_add(1, Ordering::SeqCst);
        let slot = Slot(active.clone());
        if previous >= limits.max_connections {
            send(&stream, &reject("busy", BUSY_HINT), MIN_WRITE_BUDGET);
            drop(slot);
            continue;
        }
        let backend = backend.clone();
        // If the spawn fails the closure (and its Slot) is dropped, freeing the slot.
        let _ = std::thread::Builder::new().name("control-conn".into()).spawn(move || {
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
        stream.set_read_timeout(Some(remaining)).map_err(|_| ReadError::Io)?;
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
        bytes = reject("failed", "Response too large.").to_string().into_bytes();
    }
    bytes.push(b'\n');
    if stream.set_write_timeout(Some(budget)).is_ok() {
        let _ = stream.write_all(&bytes);
    }
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// Reading the request and writing the response share one I/O deadline.
/// Request handling (bounded by the coordinator's save wait) is not counted
/// against it, and the write always gets at least MIN_WRITE_BUDGET.
fn serve_one(stream: &UnixStream, backend: &dyn ControlBackend, io_deadline: Duration) {
    let started = Instant::now();
    let response = match read_request(stream, io_deadline) {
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
    let read_time = started.elapsed().min(io_deadline);
    send(stream, &response, io_deadline.saturating_sub(read_time).max(MIN_WRITE_BUDGET));
}
```

Then run `cargo fmt -- src/control_socket.rs`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd src-tauri && cargo test --test control_socket_contract`
Expected: all 17 tests PASS. If `oversized_requests…` gets a broken pipe on the client write, that is expected. The test ignores write errors and still reads `too_large`.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/control_socket.rs src-tauri/tests/control_socket_contract.rs
git commit -m "feat(control): socket lifecycle with ownership checks, deadlines, and connection cap

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 4: Coordinator-integration tests (real `VaultCoordinator`)

**Files:**
- Test: `src-tauri/tests/control_socket_contract.rs` (append)

This task adds tests only. It proves the socket composes with the real writer.

- [ ] **Step 1: Read the coordinator's start/load API**

Run:

```bash
grep -nE "pub (fn|enum|struct) (start|load|new|generation|ReadResult|LateOutcome)|pub enum ReadResult" -A6 src-tauri/src/vault_coordinator.rs | head -60
grep -nE "fn start\(|fn start_loaded" -A15 src-tauri/tests/vault_coordinator_contract.rs
```

The `coord()` helper below must mirror `start_loaded` / `start` in `vault_coordinator_contract.rs`: the same constructor, load call, and `ReadResult` variants for a vault load and a shadow load. Where the names differ, use the real ones and keep the test bodies unchanged.

- [ ] **Step 2: Write the tests**

Append to `src-tauri/tests/control_socket_contract.rs`:

```rust
use std::collections::{HashMap, VecDeque};
use vault_coordinator::{LateOutcome, ReadResult, VaultCoordinator, VaultState, VaultStore};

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
    fn events(&self) -> Vec<String> { self.events.lock().unwrap().clone() }
    fn wait_for(&self, needle: &str) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.events().iter().any(|e| e == needle) {
            assert!(Instant::now() < deadline, "timed out waiting for {needle}: {:?}", self.events());
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
impl VaultStore for MemStore {
    fn write_vault(&self, _s: &HashMap<String, String>) -> Result<(), String> {
        let hold = self.holds.lock().unwrap().pop_front();
        match hold { Some(rx) => rx.recv().unwrap_or(Err("dropped".into())), None => Ok(()) }
    }
    fn write_shadow(&self, _s: &HashMap<String, String>) {}
    fn push_key(&self, key: &str, _v: Option<&str>) { self.events.lock().unwrap().push(format!("push:{key}")); }
    fn push_all(&self, _s: &HashMap<String, String>) {}
    fn push_launch_keys(&self, _g: u64, _k: Vec<String>) {}
    fn finish_migration(&self, _k: &[String]) {}
    fn late_outcome(&self, _o: &LateOutcome) {}
    fn committed(&self, key: &str) { self.events.lock().unwrap().push(format!("committed:{key}")); }
}

const KEYS: [&str; 2] = ["OLLAMA_MODEL", "GROQ_API_KEY"];

struct CoordBackend { state: Arc<VaultState>, writer: VaultCoordinator, wait: Duration }
impl ControlBackend for CoordBackend {
    fn token(&self) -> Option<String> { Some(TOKEN.into()) }
    fn phase(&self) -> LoadPhase { self.state.phase() }
    fn is_supported(&self, key: &str) -> bool { KEYS.contains(&key) }
    fn read(&self) -> ReadView {
        let snap = self.state.snapshot();
        let ws = self.writer.write_state();
        ReadView {
            values: KEYS.iter().map(|k| (k.to_string(), snap.get(*k).cloned())).collect(),
            source: self.state.source().as_str(),
            revision: ws.revision,
            pending_writes: ws.pending,
        }
    }
    fn mutate(&self, key: &str, value: Option<String>) -> MutateOutcome { self.writer.mutate(key, value, self.wait) }
}

fn coord(load: ReadResult, wait: Duration) -> (Arc<CoordBackend>, Arc<MemStore>) {
    let state = Arc::new(VaultState::new());
    let store = Arc::new(MemStore::default());
    // Mirror start_loaded() in vault_coordinator_contract.rs for these two calls.
    let (writer, _t) = VaultCoordinator::start(state.clone(), store.clone()).unwrap();
    writer.load(load, state.generation(), Duration::from_secs(5));
    (Arc::new(CoordBackend { state, writer, wait }), store)
}

fn vault(pairs: &[(&str, &str)]) -> ReadResult {
    ReadResult::Vault(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

#[test]
fn socket_writes_commit_through_the_real_coordinator_and_fire_the_hook() {
    let (backend, store) = coord(vault(&[]), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let out = call(server.path(), r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"gemma4:12b"}"#);
    assert_eq!(out["code"], "saved");
    assert_eq!(out["sidecarSync"], "queued");
    store.wait_for("committed:OLLAMA_MODEL");
    let read = call(server.path(), r#"{"token":"fake-token-abc","op":"get","key":"OLLAMA_MODEL"}"#);
    assert_eq!(read["settings"][0]["value"], "gemma4:12b");
    assert_eq!(read["source"], "vault");
}

#[test]
fn gui_and_socket_writes_to_one_key_commit_in_order() {
    let (backend, store) = coord(vault(&[]), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let hold = store.hold_next_write();
    let gui = { let b = backend.clone(); std::thread::spawn(move || b.writer.mutate("OLLAMA_MODEL", Some("gui".into()), Duration::from_secs(5))) };
    std::thread::sleep(Duration::from_millis(50));
    let path = server.path().to_path_buf();
    let cli = std::thread::spawn(move || call(&path, r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"cli"}"#));
    std::thread::sleep(Duration::from_millis(50));
    hold.send(Ok(())).unwrap();
    assert_eq!(gui.join().unwrap(), MutateOutcome::Saved);
    assert_eq!(cli.join().unwrap()["code"], "saved");
    assert_eq!(backend.state.snapshot().get("OLLAMA_MODEL").map(String::as_str), Some("cli"));
}

#[test]
fn a_shadow_load_gates_socket_saves_and_reports_provenance() {
    let (backend, _store) = coord(ReadResult::Shadow(HashMap::new()), Duration::from_secs(5));
    let root = temp_root();
    let server = start_with(&root, backend, fast()).unwrap();
    let out = call(server.path(), r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"x"}"#);
    assert_eq!(out["code"], "saves_gated");
    assert_eq!(call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["source"], "shadow");
}

#[test]
fn a_slow_store_reports_pending_then_commits_and_fires_the_hook() {
    let (backend, store) = coord(vault(&[]), Duration::from_millis(60));
    let root = temp_root();
    let server = start_with(&root, backend.clone(), fast()).unwrap();
    let hold = store.hold_next_write();
    let out = call(server.path(), r#"{"token":"fake-token-abc","op":"set","key":"OLLAMA_MODEL","value":"slow"}"#);
    assert_eq!(out["code"], "pending");
    assert_eq!(call(server.path(), r#"{"token":"fake-token-abc","op":"list"}"#)["pendingWrites"], 1);
    hold.send(Ok(())).unwrap();
    store.wait_for("committed:OLLAMA_MODEL");
}
```

- [ ] **Step 3: Run the tests**

Run: `cd src-tauri && cargo test --test control_socket_contract`
Expected: all tests PASS. These test existing behavior through the new socket. If one fails, the bug is in the Task 2/3 wiring, not in the coordinator.

Two spec cases need no separate test:

- **After a coordinator restart, the socket serves the reloaded cache.** The backend reads `VaultState` on every request, and `socket_writes_commit…` proves reads come from live state.
- **A failed sidecar push still returns `saved`.** `push_key` returns `()`, so a failed push cannot change the outcome. `socket_writes_commit…` asserts `sidecarSync: "queued"`.

- [ ] **Step 4: Commit**

```bash
git add src-tauri/tests/control_socket_contract.rs
git commit -m "test(control): socket against the real vault coordinator

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 5: Wire the socket into the app (`main.rs`)

**Files:**
- Modify: `src-tauri/src/main.rs` (mod list ~26-41, `TauriVaultStore` impl ~495-545, `save_secret_change` ~1145, setup ~5402-5414, `RunEvent::Exit` ~5609)

Tasks 5 and 6 land as one commit. The new `main.rs` test needs `CLAUDE_MODEL` in the key lists, which Task 6 adds.

- [ ] **Step 1: Write the test**

Add to the `#[cfg(test)] mod tests` in `main.rs`, near the existing `SUPPORTED_SECRET_KEYS` tests:

```rust
    #[cfg(unix)]
    #[test]
    fn cli_readable_keys_are_supported_and_renderer_readable() {
        for key in crate::control_socket::CLI_READABLE_KEYS {
            assert!(SUPPORTED_SECRET_KEYS.contains(&key), "{key} not supported");
            assert!(RENDERER_READABLE_KEYS.contains(&key), "{key} not renderer-readable");
        }
    }
```

- [ ] **Step 2: Declare the module and emit on commit**

In the mod list (lines 26-41) add:

```rust
#[cfg(unix)]
mod control_socket;
```

In `impl VaultStore for TauriVaultStore`, add the following. Use the field name the struct actually has for its `AppHandle`; check with `grep -n "struct TauriVaultStore" -A5 src-tauri/src/main.rs`.

```rust
    fn committed(&self, key: &str) {
        use tauri::Emitter;
        let payload = serde_json::json!({ "keys": [key] });
        for label in TRUSTED_WINDOWS {
            let _ = self.app.emit_to(label, "settings-changed", payload.clone());
        }
    }
```

- [ ] **Step 3: Add the backend and start the socket**

Add near `save_secret_change` (~1145):

```rust
#[cfg(unix)]
struct AppControlBackend {
    app: AppHandle,
}

#[cfg(unix)]
impl control_socket::ControlBackend for AppControlBackend {
    fn token(&self) -> Option<String> {
        self.app.state::<LocalApiState>().token.lock().ok()?.clone()
    }

    fn phase(&self) -> vault_coordinator::LoadPhase {
        self.app.state::<SecretsCache>().state.phase()
    }

    fn is_supported(&self, key: &str) -> bool {
        SUPPORTED_SECRET_KEYS.contains(&key)
    }

    fn read(&self) -> control_socket::ReadView {
        let cache = self.app.state::<SecretsCache>();
        let snapshot = cache.state.snapshot();
        let (revision, pending_writes) = cache
            .writer()
            .map(|w| {
                let s = w.write_state();
                (s.revision, s.pending)
            })
            .unwrap_or((0, 0));
        control_socket::ReadView {
            values: SUPPORTED_SECRET_KEYS.iter().map(|k| (k.to_string(), snapshot.get(*k).cloned())).collect(),
            source: cache.state.source().as_str(),
            revision,
            pending_writes,
        }
    }

    fn mutate(&self, key: &str, value: Option<String>) -> vault_coordinator::MutateOutcome {
        match self.app.state::<SecretsCache>().writer() {
            Ok(writer) => writer.mutate(key, value, SECRET_SAVE_WAIT),
            Err(err) => vault_coordinator::MutateOutcome::Failed(err),
        }
    }
}

#[cfg(unix)]
static CONTROL_SERVER: std::sync::OnceLock<control_socket::ControlServer> = std::sync::OnceLock::new();
```

If `cache.writer()` returns an error type other than `String`, map it with `.map_err(|e| e.to_string())`. `get_secret_write_state` (~1231) shows the call shape.

In setup, directly after the vault-writer block (the `VaultCoordinator::start(...)` match ending ~5414), add:

```rust
        // Settings control socket (CLI/MCP)
        #[cfg(unix)]
        {
            let backend = Arc::new(AppControlBackend { app: app.handle().clone() });
            match app.path().app_data_dir() {
                Ok(dir) => match control_socket::start(&dir, backend) {
                    Ok(server) => {
                        let _ = CONTROL_SERVER.set(server);
                    }
                    Err(reason) => append_desktop_log(app.handle(), "WARN", &format!("settings control socket disabled: {reason}")),
                },
                Err(_) => append_desktop_log(app.handle(), "WARN", "settings control socket disabled: no app data dir"),
            }
        }
```

Match `append_desktop_log`'s real signature, which the setup block already uses nearby. The `reason` strings in `control_socket.rs` never contain values.

In the `RunEvent::Exit` arm, before `stop_local_api(app);`, add:

```rust
            #[cfg(unix)]
            if let Some(server) = CONTROL_SERVER.get() {
                server.unlink_if_ours();
            }
```

- [ ] **Step 4: Check it compiles**

Run: `cd src-tauri && cargo check`
Expected: compiles. Do not run the new test yet. It fails until Task 6 adds `CLAUDE_MODEL`. Do not commit; continue to Task 6.

---

### Task 6: `CLAUDE_MODEL` key plumbing

**Files:**
- Modify: `src-tauri/src/main.rs:65` (`SUPPORTED_SECRET_KEYS`), `~1065` (`RENDERER_READABLE_KEYS`)
- Modify: `src/services/runtime-config.ts:43`, `:200`
- Modify: `src/services/settings-constants.ts:70` (`PLAINTEXT_KEYS`), `:164` (`HUMAN_LABELS`), `~223` (descriptions), `KEY_CATEGORIES` llm entry
- Modify: `src/services/analytics.ts:214` (`SECRET_ANALYTICS_NAMES`)
- Modify: `src-tauri/sidecar/local-api-server.mjs:1714` (`ALLOWED_ENV_KEYS`)
- Modify: `docs/API_KEYS.md`, `docs/DESKTOP_CONFIGURATION.md`, `README.md:377,440`
- Test: `tests/secret-boundary.test.mjs`

- [ ] **Step 1: Write the failing boundary test**

Read the top of `tests/secret-boundary.test.mjs` to find its helpers for extracting quoted strings from Rust arrays and TS sets. Then append the test below, swapping in the file's real helper names for `quoted`, `rustList`, and `tsSet`, and its real variable (if any) for the `settings-constants.ts` source:

```js
test('CLI-readable keys are a subset of plaintext, renderer-readable, supported keys', () => {
  const control = readFileSync(new URL('../src-tauri/src/control_socket.rs', import.meta.url), 'utf8');
  const constants = readFileSync(new URL('../src/services/settings-constants.ts', import.meta.url), 'utf8');
  const m = control.match(/const CLI_READABLE_KEYS: \[&str; (\d+)\] = \[([\s\S]*?)\];/);
  assert.ok(m, 'CLI_READABLE_KEYS not found');
  const cli = quoted(m[2]);
  assert.equal(cli.length, Number(m[1]));
  const supported = rustList('SUPPORTED_SECRET_KEYS');
  const renderer = rustList('RENDERER_READABLE_KEYS');
  const plaintext = tsSet(constants, 'PLAINTEXT_KEYS');
  for (const key of cli) {
    assert.ok(supported.includes(key), `${key} unsupported`);
    assert.ok(renderer.includes(key), `${key} not renderer-readable`);
    assert.ok(plaintext.includes(key), `${key} not plaintext`);
  }
});
```

Run: `node --test tests/secret-boundary.test.mjs`
Expected: FAIL, `CLAUDE_MODEL unsupported`.

- [ ] **Step 2: Add the key everywhere**

`src-tauri/src/main.rs`:
- Change `const SUPPORTED_SECRET_KEYS: [&str; 77]` to `[&str; 78]` and add `"CLAUDE_MODEL",` on the line after `"OLLAMA_MODEL",` (line 91).
- In `RENDERER_READABLE_KEYS`, bump the array length by one and add `"CLAUDE_MODEL",` after `"OLLAMA_MODEL",` (line 1067).

`src/services/runtime-config.ts`: add `'CLAUDE_MODEL',` after `'OLLAMA_MODEL',` in `RUNTIME_SECRET_KEYS` (line 43) and in `RENDERER_READABLE_KEYS` (line 200).

`src/services/settings-constants.ts`:
- `PLAINTEXT_KEYS`: add `'CLAUDE_MODEL',` after `'OLLAMA_MODEL',` (line 70).
- `HUMAN_LABELS`: add `CLAUDE_MODEL: 'Claude Model',` after the `OLLAMA_MODEL` entry (line 164).
- In the description record near line 223, add after the `OLLAMA_MODEL` line:
  `CLAUDE_MODEL: 'Optional Anthropic model ID override (e.g. claude-sonnet-4-5). Leave empty for the default.',`
- In the `KEY_CATEGORIES` llm entry, add `'CLAUDE_MODEL'` after `'ANTHROPIC_API_KEY'` and `'OLLAMA_MODEL'` after `'OLLAMA_API_URL'` (spec §5: both model keys belong in the LLM group).

`src/services/analytics.ts`: add `CLAUDE_MODEL: 'claude_model',` after `OLLAMA_MODEL: 'ollama_model',` (line 214).

`src-tauri/sidecar/local-api-server.mjs:1714`: add `'CLAUDE_MODEL',` directly after `'OLLAMA_MODEL',`.

Docs:
- `docs/API_KEYS.md:3`: `77` → `78`. After the `OLLAMA_MODEL` table row, add a row in the same column format:
  ``| `CLAUDE_MODEL` | Free | Optional Anthropic model ID override for Claude requests (default `claude-haiku-4-5`) | [docs.anthropic.com/en/docs/about-claude/models](https://docs.anthropic.com/en/docs/about-claude/models) |``
- `docs/DESKTOP_CONFIGURATION.md:7`: `77` → `78`. Line 9: add `` `CLAUDE_MODEL`, `` after `` `OLLAMA_MODEL`, ``.
- `README.md:377` and `:440`: `77` → `78`.

- [ ] **Step 3: Run all checks that pin the key lists**

```bash
node --test tests/secret-boundary.test.mjs
node scripts/check-docs-freshness.mjs
npm run test:settings
npm run test:ux055
(cd src-tauri && cargo test cli_readable_keys && cargo test --test control_socket_contract)
npm run typecheck:all
```

Expected: all PASS with 0 type errors. If `test:settings` (`key-categories.test.mts`) pins the llm group contents or counts, update its expectation to the new list. That change is intended (spec §5).

- [ ] **Step 4: Commit (with Task 5)**

```bash
git add src-tauri/src/main.rs src/services/runtime-config.ts src/services/settings-constants.ts src/services/analytics.ts src-tauri/sidecar/local-api-server.mjs tests/secret-boundary.test.mjs docs/API_KEYS.md docs/DESKTOP_CONFIGURATION.md README.md
git commit -m "feat(settings): serve the control socket and add the CLAUDE_MODEL plaintext key

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

If Step 3 required changing `src/services/__tests__/key-categories.test.mts`, add it to the `git add` line too.

---

### Task 7: `CLAUDE_MODEL` consumers

**Files:**
- Modify: `api/claude-agent.js:31,329,367,405`
- Modify: `src-tauri/sidecar/local-api-server.mjs:11122,11194`
- Modify: `src/services/synthesis/ai-brief-generator.ts:15`
- Test: `api/__tests__/claude-agent.test.mjs`, `src-tauri/sidecar/local-api-server.test.mjs`

- [ ] **Step 1: Write the failing claude-agent tests**

Read `api/__tests__/claude-agent.test.mjs` to learn how it imports the handler, mocks `fetch`, and invokes a request. Add `resolveAgentModel` to its import from `../claude-agent.js`, then append:

```js
test('resolveAgentModel uses CLAUDE_MODEL and falls back when unset or blank', () => {
  assert.equal(resolveAgentModel({}), 'claude-haiku-4-5');
  assert.equal(resolveAgentModel({ CLAUDE_MODEL: '  claude-sonnet-4-5 ' }), 'claude-sonnet-4-5');
  assert.equal(resolveAgentModel({ CLAUDE_MODEL: '   ' }), 'claude-haiku-4-5');
});
```

Then add one request-level test in the file's existing style. Mock `fetch` so Anthropic calls push `JSON.parse(init.body).model` into a `models` array and return a minimal `end_turn` message. Invoke the handler once with `process.env.CLAUDE_MODEL = 'claude-sonnet-4-5'` and once after `delete process.env.CLAUDE_MODEL`, restoring env and fetch in `finally`. Assert:

```js
  assert.equal(models[0], 'claude-sonnet-4-5');
  assert.equal(models.at(-1), 'claude-haiku-4-5');
```

Run: `npm run test:latent-cloud`
Expected: FAIL, `resolveAgentModel` is not exported.

- [ ] **Step 2: Implement `resolveAgentModel`**

In `api/claude-agent.js`, replace line 31 `const AGENT_MODEL = 'claude-haiku-4-5';` with:

```js
const DEFAULT_AGENT_MODEL = 'claude-haiku-4-5';

export function resolveAgentModel(env = process.env) {
  return env.CLAUDE_MODEL?.trim() || DEFAULT_AGENT_MODEL;
}
```

Replace each `model: AGENT_MODEL,` (lines 329, 367, 405) with `model: resolveAgentModel(),`. The model is read per Anthropic call, so a change applies on the next request.

Run: `npm run test:latent-cloud`
Expected: PASS.

- [ ] **Step 3: Write the failing sidecar test**

Read the existing faa-cam tests in `src-tauri/sidecar/local-api-server.test.mjs` (`grep -n "faa-cam" src-tauri/sidecar/local-api-server.test.mjs`). Copy the closest digest test. It already sets up the server, the auth token, and a fetch mock for `api.anthropic.com`. Make the copy:

1. Capture `JSON.parse(init.body).model` from every Anthropic call into `models`.
2. Set `ANTHROPIC_API_KEY`, unset `OLLAMA_API_URL` so the route uses Anthropic, and set `process.env.CLAUDE_MODEL = 'claude-sonnet-4-5'`. Post a digest request.
3. `delete process.env.CLAUDE_MODEL`. Post a second digest request with different camera names, in case the route dedupes.
4. Restore every env var it touched, plus `fetch`, in `finally`.

Name it `'faa-cam-digest sends CLAUDE_MODEL to Anthropic and falls back when unset'` and assert:

```js
  assert.equal(models[0], 'claude-sonnet-4-5');
  assert.equal(models.at(-1), 'claude-haiku-4-5-20251001');
```

Run: `node --test --test-name-pattern="CLAUDE_MODEL" src-tauri/sidecar/local-api-server.test.mjs`
Expected: FAIL, the first call still uses `claude-haiku-4-5-20251001`.

- [ ] **Step 4: Implement `resolveClaudeModel`**

In `src-tauri/sidecar/local-api-server.mjs`, add near the other top-level helpers, above the faa-cam routes:

```js
const DEFAULT_CLAUDE_MODEL = 'claude-haiku-4-5-20251001';
function resolveClaudeModel() {
  return process.env.CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_MODEL;
}
```

Replace `model: 'claude-haiku-4-5-20251001',` with `model: resolveClaudeModel(),` at lines 11122 and 11194. Do not touch the Ollama, Groq, or OpenRouter request builders.

Delete the line `export const AI_BRIEF_MODEL = 'claude-haiku-4-5-20251001';` from `src/services/synthesis/ai-brief-generator.ts:15`. Nothing imports it (`grep -rn AI_BRIEF_MODEL src api` returns only that line).

- [ ] **Step 5: Verify, including that other providers are unchanged**

```bash
node --test --test-name-pattern="CLAUDE_MODEL" src-tauri/sidecar/local-api-server.test.mjs
npm run test:sidecar
npm run test:latent-cloud
git diff -U0 src-tauri/sidecar/local-api-server.mjs | grep -iE "^[-+].*(ollama|groq|openrouter)"
npm run typecheck:all
```

Expected: the tests PASS. The `grep` prints only the `ALLOWED_ENV_KEYS` line from Task 6, which proves the Ollama/Groq/OpenRouter request bodies are untouched. typecheck reports 0 errors.

- [ ] **Step 6: Commit**

```bash
git add api/claude-agent.js api/__tests__/claude-agent.test.mjs src-tauri/sidecar/local-api-server.mjs src-tauri/sidecar/local-api-server.test.mjs src/services/synthesis/ai-brief-generator.ts
git commit -m "feat(llm): resolve CLAUDE_MODEL per Anthropic request with the current default as fallback

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 8: `control-client.mjs`

**Files:**
- Create: `tools/mcp-server/control-client.mjs`
- Test: `tools/mcp-server/__tests__/control-client.test.mjs`

First confirm the token location: `grep -n "discoverToken" -A12 tools/mcp-server/sidecar-client.mjs`. If the token lives somewhere other than `<logsDir>/sidecar.token`, change `readToken` and `DEFAULT_LOGS_DIR` below to match it, and update the test fixture the same way.

- [ ] **Step 1: Write the failing tests**

Create `tools/mcp-server/__tests__/control-client.test.mjs`:

```js
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { controlRequest } from '../control-client.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef';

function fakeRoot() {
  const root = mkdtempSync('/tmp/cbcc-');
  writeFileSync(join(root, 'sidecar.token'), 'tok\n');
  return { logsDir: root, socketPath: join(root, 's.sock') };
}

async function serve(socketPath, reply) {
  const seen = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.trim());
      seen.push(request);
      reply(sock, request);
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  return { seen, close: () => new Promise((r) => server.close(r)) };
}

for (const code of ['saved', 'pending', 'busy', 'saves_gated', 'refused', 'failed', 'unknown_key', 'invalid_value', 'bad_request', 'too_large', 'unauthorized', 'unavailable', 'loading']) {
  test(`passes through ${code}`, async () => {
    const paths = fakeRoot();
    const srv = await serve(paths.socketPath, (sock) => sock.end(JSON.stringify({ ok: code === 'saved', code }) + '\n'));
    try {
      const out = await controlRequest({ op: 'set', key: 'GROQ_API_KEY', value: SENTINEL }, paths);
      assert.equal(out.code, code);
      assert.equal(srv.seen[0].token, 'tok');
      assert.ok(!JSON.stringify(out).includes(SENTINEL));
    } finally { await srv.close(); }
  });
}

test('a missing socket is not_running', async () => {
  const out = await controlRequest({ op: 'list' }, fakeRoot());
  assert.equal(out.code, 'not_running');
});

test('a missing token is not_running', async () => {
  const root = mkdtempSync('/tmp/cbcc-');
  const out = await controlRequest({ op: 'list' }, { logsDir: root, socketPath: join(root, 's.sock') });
  assert.equal(out.code, 'not_running');
});

test('EOF without a response is failed for reads and pending for writes', async () => {
  const paths = fakeRoot();
  const srv = await serve(paths.socketPath, (sock) => sock.end());
  try {
    assert.equal((await controlRequest({ op: 'list' }, paths)).code, 'failed');
    assert.equal((await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, paths)).code, 'pending');
  } finally { await srv.close(); }
});

test('a client timeout on a write is pending and never retried', async () => {
  const paths = fakeRoot();
  const srv = await serve(paths.socketPath, () => {});
  try {
    const out = await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, { ...paths, timeoutMs: 100 });
    assert.equal(out.code, 'pending');
    assert.ok(!JSON.stringify(out).includes(SENTINEL));
    assert.equal(srv.seen.length, 1);
  } finally { await srv.close(); }
});

test('non-unix platforms are unsupported', async () => {
  const out = await controlRequest({ op: 'list' }, { ...fakeRoot(), platform: 'win32' });
  assert.equal(out.code, 'unsupported');
});
```

Run: `cd tools/mcp-server && node --test __tests__/control-client.test.mjs`
Expected: FAIL, `Cannot find module '../control-client.mjs'`.

- [ ] **Step 2: Implement the client**

Create `tools/mcp-server/control-client.mjs`:

```js
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_ID = 'com.bradleybond.crystalball';
export const DEFAULT_SOCKET_PATH = join(homedir(), 'Library', 'Application Support', APP_ID, 'control', 'control.sock');
export const DEFAULT_LOGS_DIR = join(homedir(), 'Library', 'Logs', APP_ID);
const CLIENT_TIMEOUT_MS = 25_000;
const MAX_RESPONSE = 256 * 1024;

const isWrite = (op) => op === 'set' || op === 'unset';
const local = (code, message) => ({ ok: false, code, message });

function readToken(logsDir) {
  try {
    return readFileSync(join(logsDir, 'sidecar.token'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Sends exactly one request and never retries. Every message this module
 * produces is fixed text; the request value is never echoed.
 */
export function controlRequest(request, options = {}) {
  const {
    socketPath = DEFAULT_SOCKET_PATH,
    logsDir = DEFAULT_LOGS_DIR,
    timeoutMs = CLIENT_TIMEOUT_MS,
    platform = process.platform,
  } = options;
  if (platform === 'win32') return Promise.resolve(local('unsupported', 'Settings control is not supported on this platform.'));
  const token = readToken(logsDir);
  if (!token) return Promise.resolve(local('not_running', "Crystal Ball isn't running."));
  const unknown = isWrite(request.op)
    ? local('pending', 'No confirmation received. The save may still finish.')
    : local('failed', 'No response from Crystal Ball.');

  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => done(unknown), timeoutMs);
    function done(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    }
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ token, ...request }) + '\n'));
    socket.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_RESPONSE) return done(local('failed', 'Response too large.'));
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        done(JSON.parse(buf.slice(0, nl)));
      } catch {
        done(unknown);
      }
    });
    socket.on('end', () => done(unknown));
    socket.on('error', (err) => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') return done(local('not_running', "Crystal Ball isn't running."));
      done(unknown);
    });
  });
}
```

- [ ] **Step 3: Run the tests**

Run: `cd tools/mcp-server && node --test __tests__/control-client.test.mjs`
Expected: all PASS.

- [ ] **Step 4: Commit**

```bash
git add tools/mcp-server/control-client.mjs tools/mcp-server/__tests__/control-client.test.mjs
git commit -m "feat(mcp): one-shot control socket client that never retries or echoes values

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 9: `crystalball config` subcommand

**Files:**
- Create: `tools/mcp-server/config-command.mjs`
- Modify: `tools/mcp-server/cli.mjs` (HELP text and the `command` if/else chain)
- Test: `tools/mcp-server/__tests__/config-command.test.mjs`

- [ ] **Step 1: Write the failing tests**

Create `tools/mcp-server/__tests__/config-command.test.mjs`:

```js
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { exitCodeFor, runConfig } from '../config-command.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef';
const cli = new URL('../cli.mjs', import.meta.url).pathname;
const APP = 'com.bradleybond.crystalball';

test('exit codes follow the spec table', () => {
  const table = { saved: 0, ok: 0, not_running: 2, unsupported: 2, unavailable: 2, unauthorized: 3, pending: 4,
    busy: 1, saves_gated: 1, refused: 1, loading: 1, failed: 1, unknown_key: 1, invalid_value: 1, bad_request: 1, too_large: 1 };
  for (const [code, exit] of Object.entries(table)) assert.equal(exitCodeFor({ code }), exit, code);
});

function harness({ reply = () => ({ ok: true, code: 'saved', sidecarSync: 'queued' }) } = {}) {
  const requests = [];
  const out = [];
  const err = [];
  const io = {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    stdinIsTTY: false,
    readStdin: async () => '',
    prompt: async () => { throw new Error('no prompt expected'); },
    request: async (r) => { requests.push(r); return reply(r); },
  };
  return { io, requests, out, err, all: () => out.join('') + err.join('') };
}

test('a positional empty value is rejected without a request', async () => {
  const h = harness();
  assert.equal(await runConfig(['set', 'OLLAMA_MODEL', ''], h.io), 1);
  assert.equal(h.requests.length, 0);
  assert.match(h.err.join(''), /unset/);
});

test('an empty pipe is rejected, never a deletion', async () => {
  const h = harness();
  h.io.readStdin = async () => '\n';
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('a piped value strips one trailing newline and is never printed', async () => {
  const h = harness();
  h.io.readStdin = async () => `${SENTINEL}\n`;
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 0);
  assert.deepEqual(h.requests[0], { op: 'set', key: 'GROQ_API_KEY', value: SENTINEL });
  assert.ok(!h.all().includes(SENTINEL));
});

test('an oversized pipe is rejected', async () => {
  const h = harness();
  h.io.readStdin = async () => 'a'.repeat(4097);
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('positional secrets warn about shell history; readable keys do not', async () => {
  const h = harness();
  await runConfig(['set', 'GROQ_API_KEY', SENTINEL], h.io);
  assert.match(h.err.join(''), /shell history/);
  assert.ok(!h.all().includes(SENTINEL));
  const h2 = harness();
  await runConfig(['set', 'OLLAMA_MODEL', 'gemma4:12b'], h2.io);
  assert.doesNotMatch(h2.err.join(''), /shell history/);
});

test('prompt cancel and an empty prompt make no request', async () => {
  const h = harness();
  h.io.stdinIsTTY = true;
  h.io.prompt = async () => ({ cancelled: true });
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 130);
  h.io.prompt = async () => ({ value: '' });
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('every failure message omits the value', async () => {
  for (const code of ['pending', 'busy', 'saves_gated', 'failed', 'invalid_value', 'unknown_key', 'unauthorized', 'not_running']) {
    const h = harness({ reply: () => ({ ok: false, code, message: 'x' }) });
    h.io.readStdin = async () => SENTINEL;
    await runConfig(['set', 'GROQ_API_KEY'], h.io);
    assert.ok(!h.all().includes(SENTINEL), code);
  }
});

test('pending prints the do-not-retry message and exits 4', async () => {
  const h = harness({ reply: () => ({ ok: false, code: 'pending' }) });
  assert.equal(await runConfig(['set', 'OLLAMA_MODEL', 'x'], h.io), 4);
  assert.match(h.err.join(''), /Save not yet confirmed\. Don't retry\. Check with `crystalball config get OLLAMA_MODEL`\./);
});

test('list warns when values are not from the vault', async () => {
  const h = harness({ reply: () => ({ ok: true, code: 'ok', source: 'shadow', revision: 1, pendingWrites: 0, settings: [{ key: 'OLLAMA_MODEL', value: 'x' }] }) });
  assert.equal(await runConfig(['list'], h.io), 0);
  assert.match(h.err.join(''), /may not be current/);
  assert.match(h.out.join(''), /OLLAMA_MODEL\s+x/);
});

test('--json prints the response object', async () => {
  const h = harness({ reply: () => ({ ok: true, code: 'ok', source: 'vault', revision: 1, pendingWrites: 0, settings: [] }) });
  assert.equal(await runConfig(['list', '--json'], h.io), 0);
  assert.equal(JSON.parse(h.out.join('')).source, 'vault');
});

test('bad usage exits 64', async () => {
  const h = harness();
  assert.equal(await runConfig([], h.io), 64);
  assert.equal(await runConfig(['get'], h.io), 64);
  assert.equal(await runConfig(['unset', 'K', 'extra'], h.io), 64);
});

test('cli.mjs routes config and exits 2 when the app is not running', () => {
  const home = mkdtempSync('/tmp/cbhome-');
  const r = spawnSync(process.execPath, [cli, 'config', 'list'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /isn't running/);
});

test('no-leak: the sentinel never reaches output or the app log dir', async () => {
  const home = mkdtempSync('/tmp/cbhome-');
  const logs = join(home, 'Library/Logs', APP);
  const sockDir = join(home, 'Library/Application Support', APP, 'control');
  mkdirSync(logs, { recursive: true });
  mkdirSync(sockDir, { recursive: true });
  writeFileSync(join(logs, 'sidecar.token'), 'tok');
  const server = net.createServer((s) => s.on('data', () => s.end(JSON.stringify({ ok: false, code: 'failed', message: 'Keychain error' }) + '\n')));
  await new Promise((r) => server.listen(join(sockDir, 'control.sock'), r));
  try {
    const child = spawn(process.execPath, [cli, 'config', 'set', 'GROQ_API_KEY'], { env: { ...process.env, HOME: home } });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.stdin.end(SENTINEL + '\n');
    const status = await new Promise((r) => child.on('close', r));
    assert.equal(status, 1);
    assert.ok(!output.includes(SENTINEL));
    for (const f of readdirSync(logs)) {
      assert.ok(!readFileSync(join(logs, f), 'utf8').includes(SENTINEL), f);
    }
  } finally { server.close(); }
});

test('the hidden prompt restores terminal echo after Ctrl-C', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/script') }, async () => {
  const home = mkdtempSync('/tmp/cbhome-');
  const logs = join(home, 'Library/Logs', APP);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'sidecar.token'), 'tok');
  const inner = `"${process.execPath}" "${cli}" config set GROQ_API_KEY; echo "EXIT=$?"; stty -a`;
  const child = spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/sh', '-c', inner], { env: { ...process.env, HOME: home } });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  await new Promise((r) => setTimeout(r, 800));
  child.stdin.write('\x03');
  await new Promise((r) => child.on('close', r));
  assert.match(output, /EXIT=130/);
  assert.match(output, /(^|\s)echo(\s|$)/m, `echo not restored: ${output}`);
  assert.doesNotMatch(output, /(^|\s)-echo(\s|$)/m);
});
```

Run: `cd tools/mcp-server && node --test __tests__/config-command.test.mjs`
Expected: FAIL, `Cannot find module '../config-command.mjs'`.

- [ ] **Step 2: Implement `config-command.mjs`**

Create `tools/mcp-server/config-command.mjs`:

```js
import { controlRequest } from './control-client.mjs';

// Mirrors CLI_READABLE_KEYS in src-tauri/src/control_socket.rs.
export const CLI_READABLE_KEYS = new Set([
  'OLLAMA_API_URL', 'OLLAMA_MODEL', 'CLAUDE_MODEL', 'WS_RELAY_URL',
  'VITE_WS_RELAY_URL', 'VITE_OPENSKY_RELAY_URL', 'S2U_TAK_URL', 'S2U_TLS_INSECURE_OPT_IN',
]);
const MAX_VALUE = 4096;
const USAGE = 'Usage: crystalball config list|get KEY|set KEY [VALUE]|unset KEY [--json]';

export function exitCodeFor(response) {
  switch (response.code) {
    case 'saved':
    case 'ok':
      return 0;
    case 'not_running':
    case 'unsupported':
    case 'unavailable':
      return 2;
    case 'unauthorized':
      return 3;
    case 'pending':
      return 4;
    default:
      return 1;
  }
}

function messageFor(response, key) {
  switch (response.code) {
    case 'not_running':
    case 'unavailable':
      return "Crystal Ball isn't running.";
    case 'unsupported':
      return 'Settings control is not supported on this platform.';
    case 'unauthorized':
      return 'Token mismatch — restart Crystal Ball.';
    case 'loading':
    case 'saves_gated':
    case 'refused':
      return 'Saves are paused. Open Settings and click Reload from Keychain.';
    case 'pending':
      return `Save not yet confirmed. Don't retry. Check with \`crystalball config get ${key}\`.`;
    case 'busy':
      return 'Crystal Ball is busy; the save did not start. Try again.';
    case 'unknown_key':
      return `Unknown setting ${key}. Run \`crystalball config list\`.`;
    case 'invalid_value':
      return 'Value rejected (empty, too long, or contains control characters).';
    default:
      return `Request failed (${response.code}).`;
  }
}

async function obtainValue(key, positional, io) {
  if (positional !== undefined) {
    if (positional.trim() === '') return { error: 'Empty value. Use `crystalball config unset KEY` to delete a setting.' };
    if (!CLI_READABLE_KEYS.has(key)) {
      io.stderr('Warning: values given on the command line can appear in shell history and process listings. Omit VALUE to be prompted.\n');
    }
    return { value: positional };
  }
  if (io.stdinIsTTY) {
    const answer = await io.prompt(`Value for ${key} (hidden): `);
    if (answer.cancelled) return { exit: 130 };
    if (!answer.value) return { error: 'No value entered; nothing changed.' };
    return { value: answer.value };
  }
  const raw = await io.readStdin(MAX_VALUE + 2);
  const value = raw.endsWith('\r\n') ? raw.slice(0, -2) : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  if (Buffer.byteLength(value) > MAX_VALUE) return { error: 'Value is longer than 4096 bytes.' };
  if (value.trim() === '') return { error: 'Empty input on stdin; nothing changed. Use `crystalball config unset KEY` to delete.' };
  return { value };
}

function printRead(response, json, io) {
  if (json) {
    io.stdout(JSON.stringify(response, null, 2) + '\n');
    return;
  }
  if (!['vault', 'absent'].includes(response.source) || response.pendingWrites > 0) {
    io.stderr(`Warning: settings source is ${response.source} with ${response.pendingWrites} pending write(s); values may not be current.\n`);
  }
  const width = Math.max(0, ...response.settings.map((s) => s.key.length));
  for (const s of response.settings) io.stdout(`${s.key.padEnd(width)}  ${s.value}\n`);
}

export async function runConfig(argv, io) {
  const json = argv.includes('--json');
  const [sub, key, positional, ...extra] = argv.filter((a) => a !== '--json');
  const known = ['list', 'get', 'set', 'unset'].includes(sub);
  const badArity = sub === 'list' ? key !== undefined
    : !key || extra.length > 0 || (sub !== 'set' && positional !== undefined);
  if (!known || badArity) {
    io.stderr(USAGE + '\n');
    return 64;
  }
  let request = sub === 'list' ? { op: 'list' } : { op: sub, key };
  if (sub === 'set') {
    const got = await obtainValue(key, positional, io);
    if (got.exit !== undefined) return got.exit;
    if (got.error) {
      io.stderr(got.error + '\n');
      return 1;
    }
    request = { op: 'set', key, value: got.value };
  }
  const response = await io.request(request);
  const exit = exitCodeFor(response);
  if (exit !== 0) {
    if (json) io.stdout(JSON.stringify({ ok: false, code: response.code }) + '\n');
    io.stderr(messageFor(response, key) + '\n');
    return exit;
  }
  if (sub === 'list' || sub === 'get') printRead(response, json, io);
  else if (json) io.stdout(JSON.stringify({ ok: true, code: response.code, sidecarSync: response.sidecarSync }) + '\n');
  else io.stdout(`${sub === 'set' ? 'Saved' : 'Removed'} ${key}.\n`);
  return 0;
}

function hiddenPrompt(label) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    let value = '';
    function finish(result) {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.off('SIGTERM', onSignal);
      process.stderr.write('\n');
      resolve(result);
    }
    function onSignal() { finish({ cancelled: true }); }
    function onData(chunk) {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\u0003') return finish({ cancelled: true });
        if (ch === '\u0004' || ch === '\r' || ch === '\n') return finish({ value });
        if (ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    }
    process.stderr.write(label);
    process.once('SIGTERM', onSignal);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function readAllStdin(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > limit) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function nodeConfigIo() {
  return {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    readStdin: readAllStdin,
    prompt: hiddenPrompt,
    request: (r) => controlRequest(r),
  };
}
```

In raw mode, Ctrl-C arrives as `\u0003` data rather than as SIGINT. `onData` handles it and restores the terminal. SIGTERM is handled by `onSignal`.

- [ ] **Step 3: Wire it into `cli.mjs`**

Read `tools/mcp-server/cli.mjs`. Add the import at the top:

```js
import { nodeConfigIo, runConfig } from './config-command.mjs';
```

Add this line to `HELP`, alongside the other commands:

```
  config list|get KEY|set KEY [VALUE]|unset KEY [--json]   Read (masked) or change app settings
```

Add this as the first branch of the `command` if/else chain:

```js
if (command === 'config') {
  process.exitCode = await runConfig(args.slice(args.indexOf('config') + 1), nodeConfigIo());
}
```

Then turn the existing first branch into an `else if`. If the chain lives inside an async `main()`, put the branch there and `return` after it. Use whatever variable the file actually calls `args` (the parsed argv array). Keep `config` out of the catch-all `safeError` path: `runConfig` never throws for expected outcomes.

- [ ] **Step 4: Run the tests**

```bash
cd tools/mcp-server && node --test __tests__/config-command.test.mjs __tests__/cli.test.mjs
```

Expected: all PASS. The pty test runs only on macOS.

- [ ] **Step 5: Commit**

```bash
git add tools/mcp-server/config-command.mjs tools/mcp-server/cli.mjs tools/mcp-server/__tests__/config-command.test.mjs
git commit -m "feat(cli): crystalball config list/get/set/unset over the control socket

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 10: MCP settings tools

**Files:**
- Create: `tools/mcp-server/tools/settings.mjs`
- Modify: `tools/mcp-server/tool-catalog.mjs` (`CATEGORY_DESCRIPTIONS`, `CATEGORY_TOOLS`, `ANNOTATION_OVERRIDES`)
- Modify: `tools/mcp-server/index.mjs` (imports, registration, the server instructions "61 tools across 9 categories")
- Modify count pins: `README.md:216,376`, `docs/MCP_PIPELINE.md:11`, `public/llms.txt:38`, `public/llms-full.txt:239`, `tools/mcp-server/package.json:5`, `tools/mcp-server/__tests__/tool-registry.test.mjs:52`, `profile.test.mjs`, `cli.test.mjs:31`, `install-smoke.test.mjs:59`, `stdio-integration.test.mjs:50`
- Regenerate: the files `npm run docs:generate --prefix tools/mcp-server` writes
- Test: `tools/mcp-server/__tests__/settings-tools.test.mjs`

- [ ] **Step 1: Write the failing tests**

Create `tools/mcp-server/__tests__/settings-tools.test.mjs`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSettingsTools, settingsSchemas } from '../tools/settings.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef';

test('settings_set requires a non-empty value; unset requires a key', () => {
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY' }).success, false);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY', value: '' }).success, false);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY', value: 'x' }).success, true);
  assert.equal(settingsSchemas.settings_unset.safeParse({}).success, false);
  assert.equal(settingsSchemas.settings_get.safeParse({}).success, true);
});

test('outcomes pass through, pending says do not retry, values never echo', async () => {
  const sent = [];
  const tools = createSettingsTools(async (r) => { sent.push(r); return { ok: false, code: 'pending' }; });
  const out = await tools.settings_set({ key: 'GROQ_API_KEY', value: SENTINEL });
  assert.match(JSON.stringify(out), /"code":"pending"/);
  assert.match(JSON.stringify(out), /not retry/i);
  assert.ok(!JSON.stringify(out).includes(SENTINEL));
  assert.deepEqual(sent[0], { op: 'set', key: 'GROQ_API_KEY', value: SENTINEL });
});

test('settings_get lists masked values with provenance', async () => {
  const tools = createSettingsTools(async () => ({ ok: true, code: 'ok', source: 'vault', revision: 3, pendingWrites: 0, settings: [{ key: 'OLLAMA_MODEL', value: 'gemma4:12b' }] }));
  const text = JSON.stringify(await tools.settings_get({}));
  assert.match(text, /gemma4:12b/);
  assert.match(text, /"source":"vault"/);
});
```

These assert on the serialized response so they hold whatever envelope `makeResponse` returns.

Next, edit `tools/mcp-server/__tests__/profile.test.mjs`. Read it first to find its tool-listing helper.

- Add `'settings_set'` and `'settings_unset'` to `WRITE_TOOLS`.
- Change `53 of 61` to `54 of 64`.
- Change `61 of 61` to `64 of 64`.
- Add a test in the file's existing style. It should assert that the read profile includes `settings_get` but neither `settings_set` nor `settings_unset`, and that the analyst profile includes all three.

Run: `cd tools/mcp-server && node --test __tests__/settings-tools.test.mjs __tests__/profile.test.mjs`
Expected: FAIL, module not found and count mismatch.

- [ ] **Step 2: Implement the tools**

Check `makeResponse`'s signature and export first: `grep -n "makeResponse" tools/mcp-server/tools/stateful.mjs | head -3`. If it is not exported, add `export` to its declaration.

Create `tools/mcp-server/tools/settings.mjs`. The call below assumes the signature `makeResponse(summary, data, sources, warnings)`. If the real one differs, adapt the call and nothing else.

```js
import { z } from 'zod';
import { controlRequest } from '../control-client.mjs';
import { makeResponse } from './stateful.mjs';

const key = z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/);

export const settingsSchemas = {
  settings_get: z.object({ key: key.optional() }),
  settings_set: z.object({ key, value: z.string().min(1).max(4096) }),
  settings_unset: z.object({ key }),
};

const SOURCES = ['Crystal Ball settings vault (masked)'];

function summarize(op, response, k) {
  if (response.code === 'pending') return `Save of ${k} not yet confirmed. Do not retry; check with settings_get later.`;
  if (response.ok && op === 'set') return `Saved ${k}. Running services pick it up shortly.`;
  if (response.ok && op === 'unset') return `Removed ${k}.`;
  if (response.ok) return `${response.settings.length} setting(s) from ${response.source}.`;
  return `Request rejected: ${response.code}.`;
}

// Copies named fields only, so a request value can never reach the result.
function shape(op, response, k) {
  const data = { code: response.code, ok: response.ok };
  if (response.settings) {
    Object.assign(data, { settings: response.settings, source: response.source, revision: response.revision, pendingWrites: response.pendingWrites });
  }
  if (response.sidecarSync) data.sidecarSync = response.sidecarSync;
  const warnings = [];
  if (response.settings && (!['vault', 'absent'].includes(response.source) || response.pendingWrites > 0)) {
    warnings.push('Values may not be current (source or pending writes).');
  }
  return makeResponse(summarize(op, response, k), data, SOURCES, warnings);
}

export function createSettingsTools(request = controlRequest) {
  return {
    settings_get: async ({ key: k }) => shape('get', await request(k ? { op: 'get', key: k } : { op: 'list' }), k),
    settings_set: async ({ key: k, value }) => shape('set', await request({ op: 'set', key: k, value }), k),
    settings_unset: async ({ key: k }) => shape('unset', await request({ op: 'unset', key: k }), k),
  };
}
```

- [ ] **Step 3: Register the category, annotations, and tools**

In `tool-catalog.mjs`:

- Add to `CATEGORY_DESCRIPTIONS`:
  `Settings: 'Read masked app settings and, in the analyst profile, change them through the native vault.',`
- Add to `CATEGORY_TOOLS`:

```js
  Settings: {
    settings_get: 'Read app settings. Credentials are masked; only non-sensitive values are shown.',
    settings_set: 'Change one app setting. WARNING: the value appears in this agent transcript. For secrets prefer `crystalball config set KEY` (hidden prompt). On pending, do not retry.',
    settings_unset: 'Delete one app setting.',
  },
```

- Add to `ANNOTATION_OVERRIDES`:
  `settings_get: READ_ONLY_LOCAL, settings_set: DESTRUCTIVE_LOCAL, settings_unset: DESTRUCTIVE_LOCAL,`

In `index.mjs`:

- Import: `import { createSettingsTools, settingsSchemas } from './tools/settings.mjs';`
- After the stateful tool registrations, register the three tools with the same `registerTool` call shape the neighbouring stateful tools use. Pass `.shape` if they do.

```js
const settingsImpl = createSettingsTools();
registerTool('settings_get', settingsSchemas.settings_get, (args) => settingsImpl.settings_get(args));
registerTool('settings_set', settingsSchemas.settings_set, (args) => settingsImpl.settings_set(args));
registerTool('settings_unset', settingsSchemas.settings_unset, (args) => settingsImpl.settings_unset(args));
```

- In the server instructions string, change `61 tools across 9 categories` to `64 tools across 10 categories`.

- [ ] **Step 4: Update count pins and regenerate docs**

```bash
grep -nE "61 tools|9 categories|61 of 61|53 of 61|length, 61|=== 61|\b61\b" README.md docs/MCP_PIPELINE.md public/llms.txt public/llms-full.txt tools/mcp-server/package.json tools/mcp-server/__tests__/*.test.mjs tools/mcp-server/index.mjs
```

At every location listed under **Files**, make these changes: 61 → 64 tools, 9 → 10 categories, read profile 53 → 54. Leave historical docs alone (`docs/plans/`, `docs/validation/ACC-702*`, `.agentic/`). Then:

```bash
npm run docs:generate --prefix tools/mcp-server
npm run docs:generate --prefix tools/mcp-server -- --check
git status --short
```

- [ ] **Step 5: Run the MCP suite**

Run: `npm test --prefix tools/mcp-server`
Expected: all PASS, including `cli.test.mjs` asserting 64 tools.

- [ ] **Step 6: Commit**

Stage the files from **Files**, plus the doc paths that `git status --short` showed `docs:generate` rewrote. Include `tools/stateful.mjs` only if you exported `makeResponse`.

```bash
git add tools/mcp-server/tools/settings.mjs tools/mcp-server/tool-catalog.mjs tools/mcp-server/index.mjs tools/mcp-server/package.json tools/mcp-server/__tests__/settings-tools.test.mjs tools/mcp-server/__tests__/profile.test.mjs tools/mcp-server/__tests__/tool-registry.test.mjs tools/mcp-server/__tests__/cli.test.mjs tools/mcp-server/__tests__/install-smoke.test.mjs tools/mcp-server/__tests__/stdio-integration.test.mjs README.md docs/MCP_PIPELINE.md public/llms.txt public/llms-full.txt
# plus: generated doc paths from `git status --short`, and tools/mcp-server/tools/stateful.mjs if changed
git commit -m "feat(mcp): settings_get for all profiles, settings_set/unset for analyst only

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 11: GUI reload on `settings-changed`

**Files:**
- Modify: `src/services/tauri-bridge.ts` (add `listenTauri`)
- Modify: `src/services/runtime-config.ts` (`applyExternalSecretChange`, `subscribeSettingsChanged`, start the listener in `loadDesktopSecretsWhenReady` ~1422)
- Modify: `src/components/RuntimeConfigPanel.ts` (~59-70, `render()`)
- Modify: `src/services/__tests__/secret-write-pending.test.mts` (the tauri fake gains `listenTauri`)
- Create: `src/services/__tests__/settings-changed.test.mts`
- Modify: `package.json` (`test:ux055` script)

- [ ] **Step 1: Write the failing test**

Start from the existing harness. `secret-write-pending.test.mts` compiles `keychain.ts` and `runtime-config.ts` with `ts.transpileModule`, evaluates them with fake `require` maps, and fakes `invoke`. Copy its `compile()` function, its `require` maps, its `localStorage`/`window` globals, and its fake invoke into a new file, `src/services/__tests__/settings-changed.test.mts`.

Make three changes to the copy:

1. Evaluate modules with `node:vm`'s `compileFunction` instead of the Function constructor. The loader is the same in effect, it just avoids eval-style construction:

```ts
import vm from 'node:vm';

function evaluate(code: string, params: string[], args: unknown[]): void {
  vm.compileFunction(code, params)(...args);
}
// e.g. evaluate(compile('../runtime-config.ts'), ['require', 'exports'], [requireFn, api]);
```

2. Change the tauri fake to record listeners:

```ts
  const handlers = new Map<string, (payload: unknown) => void>();
  const tauri = {
    invokeTauri: invoke, hasTauriInvokeBridge: () => true, tryInvokeTauri: invoke,
    listenTauri: async (event: string, cb: (payload: unknown) => void) => { handlers.set(event, cb); return () => {}; },
  };
```

3. Wrap the setup in a `window(vault: Map<string, string>)` factory. It returns `{ api, handlers, fire, invokes }`, where:
   - `fire(keys)` calls `handlers.get('settings-changed')?.({ keys })`.
   - `invokes` records every native command name.
   - The fake `get_secret_status` reports `present: vault.has(key)` for each supported key.

   Each call re-evaluates the modules, so each one is an independent window.

Then add these tests:

```ts
const settle = () => new Promise((r) => setTimeout(r, 20));

test('settings-changed reloads every trusted window', async () => {
  const vault = new Map<string, string>();
  const main = window(vault);
  const settings = window(vault);
  await main.api.loadDesktopSecretsWhenReady();
  await settings.api.loadDesktopSecretsWhenReady();
  assert.ok(main.handlers.has('settings-changed'));
  assert.ok(settings.handlers.has('settings-changed'));
  assert.equal(main.api.isSecretSet('GROQ_API_KEY'), false);

  vault.set('GROQ_API_KEY', 'external');
  const heard: string[][] = [];
  main.api.subscribeSettingsChanged((keys: string[]) => heard.push(keys));
  main.fire(['GROQ_API_KEY']);
  settings.fire(['GROQ_API_KEY']);
  await settle();

  assert.equal(main.api.isSecretSet('GROQ_API_KEY'), true);
  assert.equal(settings.api.isSecretSet('GROQ_API_KEY'), true);
  assert.deepEqual(heard, [['GROQ_API_KEY']]);
});

test('an external change drops stale verification for that key only', async () => {
  const vault = new Map([['GROQ_API_KEY', 'old'], ['OLLAMA_MODEL', 'gemma4:12b']]);
  const w = window(vault);
  await w.api.loadDesktopSecretsWhenReady();
  w.api.markVerifiedForTest?.('GROQ_API_KEY');
  w.fire(['GROQ_API_KEY']);
  await settle();
  assert.notEqual(w.api.getSecretState('GROQ_API_KEY').verified, true);
});

test('unknown keys in the event are ignored', async () => {
  const w = window(new Map());
  await w.api.loadDesktopSecretsWhenReady();
  const before = w.invokes.length;
  w.fire(['NOT_A_KEY']);
  await settle();
  assert.equal(w.invokes.length, before, 'no reload for an unknown key');
});
```

For the verification test, find out how `secret-write-pending.test.mts` (or `settings-manager-verification.test.mts`) puts a key into the verified state. Use that call in place of `markVerifiedForTest`, and read the state through whatever accessor those tests use. Do not add a test-only export to production code.

Add `src/services/__tests__/settings-changed.test.mts` to the `test:ux055` file list in `package.json`, directly after `secret-write-pending.test.mts`.

Run: `npx tsx --test src/services/__tests__/settings-changed.test.mts`
Expected: FAIL. `handlers.has('settings-changed')` is false.

- [ ] **Step 2: Add `listenTauri` to the bridge**

Append to `src/services/tauri-bridge.ts`:

```ts
type TauriEventInternals = {
  invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (cb: (message: { payload: unknown }) => void, once?: boolean) => number;
};

/** Subscribe to a native event without the global Tauri API. Resolves to an unlisten function. */
export async function listenTauri<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  const internals = typeof window === 'undefined'
    ? undefined
    : (window as unknown as { __TAURI_INTERNALS__?: TauriEventInternals }).__TAURI_INTERNALS__;
  if (!internals?.invoke || !internals.transformCallback) throw new Error('Tauri event bridge unavailable');
  const callbackId = internals.transformCallback((message) => handler(message.payload as T));
  const eventId = await internals.invoke<number>('plugin:event|listen', { event, target: { kind: 'Any' }, handler: callbackId });
  return () => { void internals.invoke?.('plugin:event|unlisten', { event, eventId }); };
}
```

`core:default` in `src-tauri/capabilities/default.json` already grants the event permissions. Confirm with `grep -n core:default src-tauri/capabilities/default.json`.

- [ ] **Step 3: Handle the event in `runtime-config.ts`**

Add `listenTauri` to the existing `./tauri-bridge` import.

Add the following after `subscribeRuntimeConfig` (~1114):

```ts
const settingsChangedListeners = new Set<(keys: RuntimeSecretKey[]) => void>();
let settingsChangedListening = false;

export function subscribeSettingsChanged(listener: (keys: RuntimeSecretKey[]) => void): () => void {
  settingsChangedListeners.add(listener);
  return () => { settingsChangedListeners.delete(listener); };
}

/** A setting changed outside this window (CLI, MCP, or another window). */
async function applyExternalSecretChange(keys: RuntimeSecretKey[]): Promise<void> {
  for (const key of keys) invalidateCheck(key, false);
  keychainService.invalidateAll();
  await loadDesktopSecrets();
  for (const listener of settingsChangedListeners) listener(keys);
}

function startSettingsChangedListener(): void {
  if (settingsChangedListening) return;
  settingsChangedListening = true;
  listenTauri<{ keys?: unknown }>('settings-changed', (payload) => {
    const raw = Array.isArray(payload?.keys) ? payload.keys : [];
    const keys = raw.filter((k): k is RuntimeSecretKey => typeof k === 'string' && (RUNTIME_SECRET_KEYS as readonly string[]).includes(k));
    if (keys.length) void applyExternalSecretChange(keys);
  }).catch(() => { settingsChangedListening = false; });
}
```

Use the real names from the file for `keychainService` and `loadDesktopSecrets`. `loadDesktopSecretsWhenReady` already calls both, so copy its references.

In `loadDesktopSecretsWhenReady`, add `startSettingsChangedListener();` as the first line inside its desktop branch.

In `src/services/__tests__/secret-write-pending.test.mts`, add `listenTauri: async () => () => {}` to the `tauri` fake object.

Run: `npx tsx --test src/services/__tests__/settings-changed.test.mts src/services/__tests__/secret-write-pending.test.mts`
Expected: PASS.

- [ ] **Step 4: Keep drafts and show "changed elsewhere" in the panel**

Read `src/components/RuntimeConfigPanel.ts` lines 50-120 and its `render()`. Then make four changes:

- Next to `drafts` (line 59), add the field:

```ts
  private changedElsewhere = new Set<RuntimeSecretKey>();
  private unsubscribeSettingsChanged: () => void = () => {};
```

- Next to the existing `subscribeRuntimeConfig(...)` call (line 70), add the following, and add `subscribeSettingsChanged` to the `runtime-config` import:

```ts
    this.unsubscribeSettingsChanged = subscribeSettingsChanged((keys) => {
      for (const key of keys) if (this.drafts.hasPending(key)) this.changedElsewhere.add(key);
      this.render();
    });
```

- Call `this.unsubscribeSettingsChanged()` in the same place the panel cleans up its `subscribeRuntimeConfig` subscription (its `destroy()`).

- At the end of `render()`, after the rows are built, add the notice. Use the root element and the per-key row lookup that `render()` already uses (it maps a key to its row when it restores drafts). Do not invent new selectors.

```ts
    for (const key of [...this.changedElsewhere]) {
      if (!this.drafts.hasPending(key)) { this.changedElsewhere.delete(key); continue; }
      const row = /* the row element render() uses for `key` */;
      if (!row || row.querySelector('[data-changed-elsewhere]')) continue;
      const hint = document.createElement('span');
      hint.className = 'runtime-secret-hint';
      hint.dataset.changedElsewhere = '';
      hint.textContent = 'Changed elsewhere — your unsaved edit is kept.';
      row.appendChild(hint);
    }
```

`render()` already captures unsaved inputs into `drafts` before rebuilding and restores them afterwards, so an external reload keeps the draft. The notice is the only new behavior.

Add a draft-retention test to `settings-changed.test.mts`. Load `settings-manager.ts` the way `settings-manager-verification.test.mts` does, using the `evaluate` helper above with that file's require map. Then assert:

```ts
  const drafts = new SettingsManager();
  drafts.setPending('GROQ_API_KEY', 'my-draft');
  // An external change triggers a reload; the panel re-renders but never clears drafts.
  assert.equal(drafts.hasPending('GROQ_API_KEY'), true);
  assert.equal(drafts.getPending('GROQ_API_KEY'), 'my-draft');
```

Use `SettingsManager`'s real method names. `grep -n "hasPending\|setPending\|getPending" src/services/settings-manager.ts` lists them.

- [ ] **Step 5: Verify**

```bash
npm run test:ux055
npm run test:settings
npm run typecheck:all
```

Expected: all PASS with 0 type errors.

- [ ] **Step 6: Commit**

```bash
git add src/services/tauri-bridge.ts src/services/runtime-config.ts src/components/RuntimeConfigPanel.ts src/services/__tests__/settings-changed.test.mts src/services/__tests__/secret-write-pending.test.mts package.json
git commit -m "feat(settings): windows reload on native settings-changed and keep unsaved drafts

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

---

### Task 12: Full gates, manual checks, PR

- [ ] **Step 1: Run every gate**

```bash
npm run typecheck:all
(cd src-tauri && cargo test)
npm run test:sidecar
npm run test:ux055
npm run test:settings
npm run test:latent-cloud
node --test tests/secret-boundary.test.mjs
npm test --prefix tools/mcp-server
npm run docs:generate --prefix tools/mcp-server -- --check
node scripts/check-docs-freshness.mjs
npm run secrets:scan
```

Expected: everything passes, with 0 type errors. Fix failures before continuing. If any remain, report them with their output.

- [ ] **Step 2: Windows gating check**

```bash
if rustup target list --installed | grep -q x86_64-pc-windows-msvc; then
  (cd src-tauri && cargo check --target x86_64-pc-windows-msvc)
else
  echo "windows target not installed; relying on the CI Windows build"
fi
```

Expected: `cargo check` passes, or the fallback message prints. If the fallback prints, say in the PR body that the CI Windows build covers it.

- [ ] **Step 3: Manual end-to-end check**

Build with `npm run desktop:build:full`. Install with `node scripts/install-built-app.mjs --relaunch`. Never `cp -R` over an existing app. Then:

```bash
node tools/mcp-server/cli.mjs config get OLLAMA_MODEL
node tools/mcp-server/cli.mjs config set CLAUDE_MODEL claude-haiku-4-5
node tools/mcp-server/cli.mjs config list | grep CLAUDE_MODEL
node tools/mcp-server/cli.mjs config unset CLAUDE_MODEL
ls -la "$HOME/Library/Application Support/com.bradleybond.crystalball/control/"
```

Expected:
- Each command exits 0.
- The `ls` shows a `drwx------` directory and an `srw-------` socket.
- With Settings open, the CLAUDE_MODEL row updates without a manual reload.

Sidecar restart (spec §7):

1. `pkill -f local-api-server.mjs`
2. Within the restart window, run `config set OLLAMA_MODEL gemma4:12b`. Expect `saved`.
3. After the sidecar is back, `config get OLLAMA_MODEL` shows the value.
4. `grep -l "gemma4:12b" ~/Library/Logs/com.bradleybond.crystalball/*.log` prints nothing. Key names in logs are fine; values are not.

Quit the app and confirm the socket file is gone.

- [ ] **Step 4: Push and open the PR**

```bash
git fetch macos
git rebase macos/main
git push macos claude/settings-cli
gh pr create --repo bradleybond512/crystal-ball --base main --head claude/settings-cli \
  --title "Settings via CLI, MCP, and GUI" \
  --body "Implements docs/superpowers/specs/2026-12-21-settings-cli-design.md per docs/superpowers/plans/2026-12-22-settings-cli.md: Unix control socket, crystalball config, settings_* MCP tools, settings-changed GUI reload, and CLAUDE_MODEL. No dependency changes."
gh pr merge --auto --squash claude/settings-cli --repo bradleybond512/crystal-ball
```

Use auto-merge only. Never call the direct merge API.
