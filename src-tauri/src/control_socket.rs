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
        return mask_url(value).unwrap_or_else(|| {
            // A malformed URL may still embed credentials; never show a tail.
            if value.contains("://") {
                "set".to_string()
            } else {
                mask_credential(value)
            }
        });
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
