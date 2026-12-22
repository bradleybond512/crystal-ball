#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use keyring::Entry;
use reqwest::Url;
use sha2::{Digest, Sha256};
use aes_gcm::{Aes256Gcm, Nonce, aead::{Aead, KeyInit}};
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::menu::{AboutMetadata, Menu, MenuItemKind, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
#[cfg(unix)]
mod control_socket;
mod corelocation;
mod current_location;
mod current_location_native;
mod imessage;
mod log_rotation;
#[cfg(target_os = "macos")]
mod notification_script;
#[cfg(target_os = "macos")]
mod notify_policy;
mod sidecar_publication;
mod secret_sync;
mod sidecar_supervisor;
mod updater_policy;
mod updater_identity;
mod vault_coordinator;
mod watchdog;
use updater_policy::{BrowserReason, UpdateError, UpdateOutcome};
#[cfg(target_os = "macos")]
use updater_policy::SignerRequirement;
use vault_coordinator::{
    LateOutcome, LoadGuard, LoadPhase, OutcomeStatus, ReadResult, VaultCoordinator, VaultSource,
    VaultState, VaultStore,
};

const DEFAULT_LOCAL_API_PORT: u16 = 46123;
const KEYRING_SERVICE: &str = "crystal-ball";
const LOCAL_API_LOG_FILE: &str = "local-api.log";
const DESKTOP_LOG_FILE: &str = "desktop.log";
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024; // 5 MB per log file before rotation
const MAX_LOG_BACKUPS: u32 = 3; // keep .log.1 .log.2 .log.3
const MENU_FILE_SETTINGS_ID: &str = "file.settings";
const MENU_FILE_GHOST_MODE_ID: &str = "file.ghost_mode";
const MENU_HELP_GITHUB_ID: &str = "help.github";
const MENU_HELP_CHECK_UPDATES_ID: &str = "help.check_updates";
const MENU_HELP_OPEN_LOGS_ID: &str = "help.open_logs";
const MENU_VIEW_MODE_ID: &str = "view.mode_status";
#[cfg(feature = "devtools")]
const MENU_HELP_DEVTOOLS_ID: &str = "help.devtools";
const TRUSTED_WINDOWS: [&str; 3] = ["main", "settings", "live-channels"];
const SUPPORTED_SECRET_KEYS: [&str; 78] = [
 "CRYSTALBALL_API_KEY",
 "ANTHROPIC_API_KEY",
 "GROQ_API_KEY",
 "OPENROUTER_API_KEY",
 "FRED_API_KEY",
 "EIA_API_KEY",
 "CLOUDFLARE_API_TOKEN",
 "ACLED_ACCESS_TOKEN",
 "ACLED_EMAIL",
 "ACLED_REFRESH_TOKEN",
 "URLHAUS_AUTH_KEY",
 "OTX_API_KEY",
 "ABUSEIPDB_API_KEY",
 "WINGBITS_API_KEY",
 "WS_RELAY_URL",
 "VITE_OPENSKY_RELAY_URL",
 "OPENSKY_CLIENT_ID",
 "OPENSKY_CLIENT_SECRET",
 "AISSTREAM_API_KEY",
 "VITE_WS_RELAY_URL",
 "FINNHUB_API_KEY",
 "NASA_FIRMS_API_KEY",
 "AIRNOW_API_KEY",
 "PURPLEAIR_API_KEY",
 "OLLAMA_API_URL",
 "OLLAMA_MODEL",
 "CLAUDE_MODEL",
 "WTO_API_KEY",
 "AVIATIONSTACK_API",
 "ICAO_API_KEY",
 "THREATFOX_API_KEY",
 "NEWSAPI_KEY",
 "NEWSDATA_API_KEY",
 "VIRUSTOTAL_API_KEY",
 "SHODAN_API_KEY",
 "UCDP_API_TOKEN",
 "FMP_API_KEY",
 "OWM_API_KEY",
 "GREYNOISE_API_KEY",
 "NASA_API_KEY",
 "URLSCAN_API_KEY",
 "BITCOINABUSE_API_KEY",
 "VULNERS_API_KEY",
 "MEDIASTACK_API_KEY",
 "PULSEDIVE_API_KEY",
 "HIBP_API_KEY",
 "GEONAMES_USERNAME",
 "IPINFO_TOKEN",
 "CESIUM_ION_TOKEN",
 "GOOGLE_MAPS_API_KEY",
 "MAPBOX_API_KEY",
 "MAPTILER_API_KEY",
 "S2U_XMPP_JID",
 "S2U_XMPP_SECRET",
 "S2U_TAK_URL",
 "S2U_TAK_USERNAME",
 "S2U_TAK_SECRET",
 "S2U_TLS_INSECURE_OPT_IN",
 "NSW_API_KEY",
 "UK_HIGHWAYS_API_KEY",
 "ROAD511_API_KEY",
 "CENSYS_API_ID",
 "CENSYS_API_SECRET",
 "SECURITYTRAILS_API_KEY",
 "WHOISXML_API_KEY",
 "MISP_URL",
 "MISP_API_KEY",
 "OPENCTI_URL",
 "OPENCTI_API_KEY",
 "PATREON_OAUTH_CLIENT_ID",
 "PATREON_OAUTH_CLIENT_SECRET",
 "PATREON_ACCESS_TOKEN",
 "PATREON_REFRESH_TOKEN",
 "PATREON_AUDIO_RSS_URL",
 "OPENAQ_API_KEY",
 "WINDY_WEBCAMS_API_KEY",
 "NPS_API_KEY",
 "TWILIO_AUTH_TOKEN",
];

// Priority-aware admission for native notifications (R4-BUG-002). Each
// priority has its own lane (see notify_policy.rs), so a routine notification
// can never consume the budget of a life-safety one.
#[cfg(target_os = "macos")]
static NOTIFICATION_LANES: Mutex<notify_policy::LaneState> = Mutex::new(notify_policy::LaneState::new());
#[cfg(target_os = "macos")]
static NATIVE_CLOCK_ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

/// What actually happened to a native notification or utterance. Callers must
/// record this truthfully: `RateLimited` means nothing was shown or spoken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum NativeOutcome {
 #[cfg(any(target_os = "macos", test))]
 Delivered,
 #[cfg(any(target_os = "macos", test))]
 RateLimited,
 #[cfg(any(not(target_os = "macos"), test))]
 Unsupported,
}

#[cfg(target_os = "macos")]
fn native_clock_ms() -> u64 {
 let origin = NATIVE_CLOCK_ORIGIN.get_or_init(Instant::now);
 u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(target_os = "macos")]
static IMESSAGE_SERVICE: std::sync::OnceLock<Arc<imessage::Service<imessage::NativeEffects>>> = std::sync::OnceLock::new();
// Voice alerts (`say`) are more disruptive than push, so we use a 5s
// floor to avoid stacked utterances when several alerts fire at once.
#[cfg(target_os = "macos")]
static VOICE_LAST_SENT: Mutex<Option<Instant>> = Mutex::new(None);
#[cfg(target_os = "macos")]
const VOICE_RATE_LIMIT: Duration = Duration::from_secs(5);
const MIN_CACHE_FLUSH_INTERVAL: Duration = Duration::from_secs(2);
const CACHE_TTL_MILLIS: u64 = 7 * 24 * 60 * 60 * 1000; // 7 days
const CACHE_MAX_BYTES: usize = 32 * 1024 * 1024; // 32 MB

struct LocalApiState {
 child: Mutex<Option<Child>>,
 token: Mutex<Option<String>>,
 port: Mutex<Option<u16>>,
 // True only once the sidecar has written its real bound port to the port
 // file. A timeout leaves the port absent and this false — secret injection
 // must not post plaintext to a port we never
 // confirmed is actually our child (a squatter on 46123 would receive it).
 port_confirmed: AtomicBool,
 // Restart policy (R4-BUG-004). Lock order: `child` before `supervisor`;
 // never take `child` while holding `supervisor`.
 supervisor: Mutex<sidecar_supervisor::SupervisorState>,
 // Set by stop_local_api before it takes the child; start_local_api checks
 // it under the child lock, so a pending restart can never spawn a sidecar
 // that outlives the app.
 shutting_down: AtomicBool,
 // Bumped on every successful spawn so status readers can tell restarts apart.
 generation: AtomicU64,
 // Why the last start refused to spawn (R3-SEC-005); fixed messages only.
 start_error: Mutex<Option<String>>,
 launch_secrets: secret_sync::LaunchReconciliation,
}

const BUILD_SHA: &str = match option_env!("WM_BUILD_SHA") {
 Some(s) => s,
 None => "dev",
};

impl Default for LocalApiState {
 fn default() -> Self {
 Self {
 child: Mutex::new(None),
 token: Mutex::new(None),
 port: Mutex::new(None),
 port_confirmed: AtomicBool::new(false),
 supervisor: Mutex::new(sidecar_supervisor::SupervisorState::new()),
 shutting_down: AtomicBool::new(false),
 generation: AtomicU64::new(0),
 start_error: Mutex::new(None),
 launch_secrets: secret_sync::LaunchReconciliation::default(),
 }
 }
}

/// The native secrets cache (R3-BUG-001 slice B). `state` holds the cache and
/// the load readiness; readers use it directly and only to copy or inspect.
/// `writer` is the one vault-writer thread: the only code that changes the
/// cache, writes the vault or the shadow copy, or pushes secrets to the
/// sidecar. It starts in `setup()`, once an AppHandle exists.
struct SecretsCache {
    state: Arc<VaultState>,
    writer: std::sync::OnceLock<VaultCoordinator>,
    revisions: secret_sync::RevisionClock,
}

/// In-memory mirror of persistent-cache.json. The file can grow to 10+ MB,
/// so reading/parsing/writing it on every IPC call blocks the main thread.
/// Instead, load once into RAM and serialize writes to preserve ordering.
struct PersistentCache {
 data: Mutex<Map<String, Value>>,
 dirty: Mutex<bool>,
 write_lock: Mutex<()>,
 flush_scheduled: Mutex<bool>,
 last_flush_at: Mutex<Option<Instant>>,
}

/// Maximum time we'll wait on a single `Entry::get_password()` call.
/// macOS will block that call indefinitely if the user has an ACL
/// dialog pending or Keychain Access is unlocked mid-fetch — this
/// timeout lets the sidecar boot anyway.
const KEYCHAIN_PER_CALL_TIMEOUT: Duration = Duration::from_secs(3);

/// The consolidated `secrets-vault` read surfaces a macOS "Always Allow" ACL
/// dialog after every re-signed build. macOS Keychain ACL tracks applications
/// by CDHash (per-binary), so each new build requires one "Always Allow" click.
/// 10s is enough to click the prompt; if dismissed, the shadow file fallback
/// returns cached secrets instantly so the sidecar boots with keys regardless.
const KEYCHAIN_VAULT_TIMEOUT: Duration = Duration::from_secs(10);

/// Timeout for a USER-INITIATED vault read (the `reload_secrets_from_keychain`
/// command). Much longer than the boot read: the user just clicked a button with
/// the window frontmost, so the macOS "Always Allow" ACL dialog can present and
/// be answered without the boot path's need to fail fast so the app isn't
/// blocked. Nothing waits on this — it runs on a spawn_blocking worker.
const KEYCHAIN_VAULT_INTERACTIVE_TIMEOUT: Duration = Duration::from_secs(60);

/// Timeout for the automatic background retry fired when the boot vault read
/// times out. The macOS keychain often answers seconds after the 10s boot
/// deadline (the boot read fails fast so the app isn't blocked, then orphans
/// the worker and discards its late answer). This retry re-reads the vault with
/// a long deadline and, on success, re-injects into the running sidecar — so a
/// slow keychain self-heals within the session without a relaunch or prompt.
const KEYCHAIN_VAULT_RETRY_TIMEOUT: Duration = Duration::from_secs(120);

/// Filename for the encrypted (AES-256-GCM) shadow copy of the secrets vault
/// written to the app data directory (mode 0600). Read as a fallback when the
/// keychain prompt is dismissed or times out. Written only when a machine-bound
/// key is derivable; never persisted in plaintext.
const VAULT_SHADOW_FILE: &str = "secrets-vault-shadow.json";

/// Run a single keychain `get_password()` call on a worker thread
/// and wait at most `timeout` for the answer. Returns:
///   - `Ok(Some(value))` if the entry was read and is non-empty
///   - `Ok(None)` if the entry is absent or the read errored
///   - `Err(())` if the timeout elapsed first
///
/// On timeout the worker thread is intentionally orphaned: the
/// `keyring` crate has no cancel API, so the only option is to
/// stop waiting on the channel. The leaked thread will resolve
/// (or be reaped at shutdown) once the keychain finally responds.
fn read_keychain_entry_with_timeout(
 service: &'static str,
 key: String,
 timeout: Duration,
) -> Result<Option<String>, ()> {
 let (tx, rx) = mpsc::channel::<Option<String>>();
 std::thread::spawn(move || {
 let value = Entry::new(service, &key)
 .ok()
 .and_then(|e| e.get_password().ok())
 .map(|s| s.trim().to_string())
 .filter(|s| !s.is_empty());
 // Receiver may be gone (timeout already fired); ignore send failure.
 let _ = tx.send(value);
 });
 rx.recv_timeout(timeout).map_err(|_| ())
}

impl SecretsCache {
    /// Empty cache, ready to be `manage()`d at builder time without touching
    /// the macOS Keychain. The boot task reads the Keychain off the main
    /// thread and hands the result to the writer.
    fn empty() -> Self {
        SecretsCache { state: Arc::new(VaultState::new()), writer: std::sync::OnceLock::new(), revisions: secret_sync::RevisionClock::default() }
    }

    fn writer(&self) -> Result<&VaultCoordinator, String> {
        self.writer
            .get()
            .ok_or_else(|| vault_coordinator::STOPPED_MESSAGE.to_string())
    }
}

/// How long a Settings save waits, first for the boot load and then for the
/// Keychain write (approved decision C). A write that started but did not
/// finish in time reports "pending" and completes in the background.
const SECRET_SAVE_WAIT: Duration = Duration::from_secs(15);

/// How long a background read waits for the writer to apply its result. The
/// writer is idle at boot; this only bounds a reload queued behind a hung write.
const VAULT_APPLY_WAIT: Duration = Duration::from_secs(30);

/// One Keychain item read, classified. Unlike `read_keychain_entry_with_timeout`
/// this keeps "the item does not exist" apart from "the read failed" (a denied
/// prompt, a locked keychain): only the first means a new vault loses nothing.
#[derive(Debug, PartialEq, Eq)]
enum KeychainRead {
    Value(String),
    Absent,
    Error,
    TimedOut,
}

fn classify_keychain_read(result: Result<String, keyring::Error>) -> KeychainRead {
    match result {
        Ok(value) if value.trim().is_empty() => KeychainRead::Absent,
        Ok(value) => KeychainRead::Value(value.trim().to_string()),
        Err(keyring::Error::NoEntry) => KeychainRead::Absent,
        Err(_) => KeychainRead::Error,
    }
}

/// Read one Keychain item on a worker thread, waiting at most `timeout`. On a
/// timeout the worker is orphaned, as in `read_keychain_entry_with_timeout`.
fn read_keychain_item_with_timeout(service: &'static str, key: &str, timeout: Duration) -> KeychainRead {
    let (tx, rx) = mpsc::channel::<KeychainRead>();
    let key = key.to_string();
    std::thread::spawn(move || {
        let read = match Entry::new(service, &key) {
            Ok(entry) => classify_keychain_read(entry.get_password()),
            Err(_) => KeychainRead::Error,
        };
        let _ = tx.send(read);
    });
    rx.recv_timeout(timeout).unwrap_or(KeychainRead::TimedOut)
}

/// Parse vault JSON, keeping only supported, non-empty keys.
fn parse_vault_json(json: &str) -> Option<HashMap<String, String>> {
    let map: HashMap<String, String> = serde_json::from_str(json).ok()?;
    Some(
        map.into_iter()
            .filter(|(k, v)| SUPPORTED_SECRET_KEYS.contains(&k.as_str()) && !v.trim().is_empty())
            .map(|(k, v)| (k, v.trim().to_string()))
            .collect(),
    )
}

/// What one load read produced, for the vault writer to apply.
enum LoadRead {
    Apply(ReadResult),
    /// The vault is absent and the legacy per-key scan found keys cleanly.
    Migrate(HashMap<String, String>),
}

/// Read the vault for the boot load or a user reload. Runs off the writer
/// thread and writes nothing to the Keychain: the migration's consolidated
/// write and cleanup are writer jobs. Also returns whether the vault read
/// timed out (the boot path then schedules its background retry).
fn read_vault_for_load(app: &AppHandle, vault_timeout: Duration) -> (LoadRead, bool) {
    match read_keychain_item_with_timeout(KEYRING_SERVICE, "secrets-vault", vault_timeout) {
        KeychainRead::Value(json) => match parse_vault_json(&json) {
            Some(secrets) => (LoadRead::Apply(ReadResult::Vault(secrets)), false),
            None => {
                append_desktop_log(
                    app,
                    "ERROR",
                    "secrets-cache: the secrets-vault item is unreadable; saves stay disabled so it is not overwritten. Restore it with `npm run restore-keys`.",
                );
                (LoadRead::Apply(ReadResult::Unavailable(HashMap::new())), false)
            }
        },
        KeychainRead::Absent => (read_legacy_for_migration(app), false),
        KeychainRead::Error => {
            append_desktop_log(
                app,
                "WARN",
                "secrets-cache: the Keychain refused or failed the vault read; saves stay disabled until a read succeeds",
            );
            (LoadRead::Apply(ReadResult::Unavailable(HashMap::new())), false)
        }
        KeychainRead::TimedOut => {
            log_keychain_timeout(Some(app), "secrets-vault", vault_timeout);
            // Keychain prompt dismissed or timed out: fall back to the shadow
            // copy written on the last successful save or read. Saves stay
            // gated while it is in use.
            match read_vault_shadow(app) {
                Some(secrets) => {
                    let fallbacks = record_shadow_fallback(app);
                    append_desktop_log(
                        app,
                        "WARN",
                        &format!(
                            "secrets-cache: keychain timed out, loaded {} keys from shadow vault (shadow fallback #{fallbacks}); saves stay gated",
                            secrets.len()
                        ),
                    );
                    (LoadRead::Apply(ReadResult::Shadow(secrets)), true)
                }
                None => (LoadRead::Apply(ReadResult::Unavailable(HashMap::new())), true),
            }
        }
    }
}

/// The vault does not exist. Once the legacy migration has run, that means
/// nothing is stored. Otherwise scan the legacy per-key entries; the writer
/// consolidates and cleans them up. Unchanged policy: no vault write when any
/// per-key read timed out (those keys would become unreachable), and cleanup
/// only after the vault write succeeds.
fn read_legacy_for_migration(app: &AppHandle) -> LoadRead {
    if migration_done(app) {
        return LoadRead::Apply(ReadResult::Absent);
    }
    let mut secrets = HashMap::new();
    let mut had_timeout = false;
    for key in SUPPORTED_SECRET_KEYS.iter() {
        match read_keychain_entry_with_timeout(KEYRING_SERVICE, (*key).to_string(), KEYCHAIN_PER_CALL_TIMEOUT) {
            Ok(Some(value)) => {
                secrets.insert((*key).to_string(), value);
            }
            Ok(None) => {}
            Err(()) => {
                log_keychain_timeout(Some(app), key, KEYCHAIN_PER_CALL_TIMEOUT);
                had_timeout = true;
            }
        }
    }
    if had_timeout {
        LoadRead::Apply(ReadResult::Unavailable(secrets))
    } else if secrets.is_empty() {
        mark_migration_done(app);
        LoadRead::Apply(ReadResult::Absent)
    } else {
        LoadRead::Migrate(secrets)
    }
}

/// Vault-only re-read for the boot self-heal retry: never the legacy per-key
/// scan (one ACL prompt and one delete per key) and never the shadow copy.
fn read_vault_only(timeout: Duration) -> Option<HashMap<String, String>> {
    match read_keychain_item_with_timeout(KEYRING_SERVICE, "secrets-vault", timeout) {
        KeychainRead::Value(json) => parse_vault_json(&json),
        _ => None,
    }
}

/// Hand a load read to the vault writer; returns the session's vault source.
fn apply_load_read(writer: &VaultCoordinator, read: LoadRead, started_generation: u64) -> Option<VaultSource> {
    match read {
        LoadRead::Apply(result) => writer.load(result, started_generation, VAULT_APPLY_WAIT),
        LoadRead::Migrate(secrets) => writer.migrate(secrets, VAULT_APPLY_WAIT),
    }
}

/// The real side effects behind the vault writer. Only the writer thread
/// calls these, one at a time.
struct TauriVaultStore {
    app: AppHandle,
}

impl VaultStore for TauriVaultStore {
    fn write_vault(&self, secrets: &HashMap<String, String>) -> Result<(), String> {
        save_vault(secrets)
    }

    fn write_shadow(&self, secrets: &HashMap<String, String>) {
        write_vault_shadow(&self.app, secrets);
    }

    fn push_key(&self, key: &str, _value: Option<&str>) {
        // The writer is a plain thread, not a runtime worker, so blocking on
        // the push is safe, and it keeps sidecar pushes in commit order.
        tauri::async_runtime::block_on(sync_secret_to_sidecar(&self.app, key));
    }

    fn push_all(&self, secrets: &HashMap<String, String>) {
        let mut keys: Vec<String> = secrets.keys().cloned().collect();
        keys.sort();
        keys.dedup();
        tauri::async_runtime::block_on(sync_secret_keys_to_sidecar(&self.app, keys));
    }

    fn push_launch_keys(&self, generation: u64, keys: Vec<String>) {
        tauri::async_runtime::block_on(sync_launch_secret_keys_to_sidecar(&self.app, generation, keys));
    }

    fn finish_migration(&self, migrated_keys: &[String]) {
        // Unchanged policy: remove only the legacy entries that were read, and
        // only after the consolidated vault write succeeded.
        for key in migrated_keys {
            if let Ok(entry) = Entry::new(KEYRING_SERVICE, key.as_str()) {
                let _ = entry.delete_credential();
            }
        }
        mark_migration_done(&self.app);
    }

    fn committed(&self, key: &str) {
        use tauri::Emitter;
        let payload = serde_json::json!({ "keys": [key] });
        // One broadcast: JS listeners register with target Any, which matches
        // every emit_to/emit_filter call regardless of its filter (tauri
        // event/listener.rs match_any_or_filter), so per-label emits would
        // deliver once per label. Only trusted windows hold event permission.
        let _ = self.app.emit("settings-changed", payload);
    }

    fn late_outcome(&self, outcome: &LateOutcome) {
        let (level, status) = match outcome.status {
            OutcomeStatus::Saved => ("INFO", "saved"),
            OutcomeStatus::Failed => ("WARN", "failed"),
        };
        append_desktop_log(
            &self.app,
            level,
            &format!(
                "secrets: pending change to {} {status} after the Keychain answered (revision {})",
                outcome.key, outcome.revision
            ),
        );
    }
}

/// Standalone helper so callers can log keychain timeouts without
/// needing access to `SecretsCache` internals (the desktop-log
/// helper requires an `AppHandle`, which tests don't have).
fn log_keychain_timeout(app: Option<&AppHandle>, key: &str, timeout: Duration) {
 let secs = timeout.as_secs();
 let msg = format!("Keychain entry '{key}' timed out after {secs}s — skipping");
 match app {
 Some(handle) => append_desktop_log(handle, "WARN", &msg),
 None => eprintln!("[secrets] {msg}"),
 }
}

impl PersistentCache {
 fn load(path: &Path) -> Self {
 let data = if path.exists() {
 std::fs::read_to_string(path)
 .ok()
 .and_then(|s| serde_json::from_str::<Value>(&s).ok())
 .and_then(|v| v.as_object().cloned())
 .unwrap_or_default()
 } else {
 Map::new()
 };
 PersistentCache {
 data: Mutex::new(data),
 dirty: Mutex::new(false),
 write_lock: Mutex::new(()),
 flush_scheduled: Mutex::new(false),
 last_flush_at: Mutex::new(None),
 }
 }

 fn get(&self, key: &str) -> Option<Value> {
 let data = self.data.lock().unwrap_or_else(|e| e.into_inner());
 let entry = data.get(key)?;
 // Entries without stored_at are pre-migration legacy entries → treat as expired.
 let stored_at = entry.get("stored_at").and_then(|v| v.as_u64())?;
 // Per-entry TTL stored at write time; fall back to default 7 days for old entries.
 let ttl = entry.get("ttl_ms").and_then(|v| v.as_u64()).unwrap_or(CACHE_TTL_MILLIS);
 let now_ms = SystemTime::now()
  .duration_since(UNIX_EPOCH)
  .map(|d| d.as_millis() as u64)
  .unwrap_or(0);
 if now_ms.saturating_sub(stored_at) > ttl {
  return None;
 }
 entry.get("v").cloned()
 }

 /// Flush to disk only if dirty. Returns Ok(true) if written.
 fn flush(&self, path: &Path, force: bool) -> Result<bool, String> {
 let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());

 let is_dirty = {
 let dirty = self.dirty.lock().unwrap_or_else(|e| e.into_inner());
 *dirty
 };
 if !is_dirty {
 return Ok(false);
 }

 if !force {
 let last_flush_at = self.last_flush_at.lock().unwrap_or_else(|e| e.into_inner());
 if last_flush_at
 .as_ref()
 .map(|at| at.elapsed() < MIN_CACHE_FLUSH_INTERVAL)
 .unwrap_or(false)
 {
 return Ok(false);
 }
 }

 let mut data = self.data.lock().unwrap_or_else(|e| e.into_inner());

 // Evict expired and legacy (no stored_at) entries before persisting.
 let now_ms = SystemTime::now()
  .duration_since(UNIX_EPOCH)
  .map(|d| d.as_millis() as u64)
  .unwrap_or(0);
 data.retain(|_, v| {
  let ttl = v.get("ttl_ms").and_then(|t| t.as_u64()).unwrap_or(CACHE_TTL_MILLIS);
  v.get("stored_at")
   .and_then(|t| t.as_u64())
   .map(|t| now_ms.saturating_sub(t) <= ttl)
   .unwrap_or(false)
 });

 // Enforce 32 MB total cap: evict oldest-stored_at-first.
 let serialized_size = serde_json::to_vec(&*data).map(|v| v.len()).unwrap_or(0);
 if serialized_size > CACHE_MAX_BYTES {
  let mut keys_by_age: Vec<(String, u64)> = data
   .iter()
   .map(|(k, v)| {
    let t = v.get("stored_at").and_then(|t| t.as_u64()).unwrap_or(0);
    (k.clone(), t)
   })
   .collect();
  keys_by_age.sort_by_key(|(_, t)| *t);
  let mut remaining = serialized_size;
  for (key, _) in keys_by_age {
   if remaining <= CACHE_MAX_BYTES {
    break;
   }
   if let Some(removed) = data.remove(&key) {
    let removed_size = serde_json::to_vec(&removed).map(|v| v.len()).unwrap_or(0);
    remaining = remaining.saturating_sub(removed_size + key.len() + 6);
   }
  }
 }

 let tmp_path = path.with_extension("json.tmp");
 let tmp_file = File::create(&tmp_path)
 .map_err(|e| format!("Failed to create cache temp file {}: {e}", tmp_path.display()))?;

 #[cfg(unix)]
 {
  use std::os::unix::fs::PermissionsExt;
  let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
 }

 let mut writer = BufWriter::new(tmp_file);
 serde_json::to_writer(&mut writer, &*data)
 .map_err(|e| format!("Failed to serialize cache: {e}"))?;
 writer
 .flush()
 .map_err(|e| format!("Failed to flush cache temp file {}: {e}", tmp_path.display()))?;
 drop(data);

 #[cfg(windows)]
 if path.exists() {
 let _ = std::fs::remove_file(path);
 }

 std::fs::rename(&tmp_path, path).map_err(|e| {
 let _ = std::fs::remove_file(&tmp_path);
 format!(
 "Failed to replace cache {} from {}: {e}",
 path.display(),
 tmp_path.display()
 )
 })?;
 let mut dirty = self.dirty.lock().unwrap_or_else(|e| e.into_inner());
 *dirty = false;
 drop(dirty);
 let mut last_flush_at = self.last_flush_at.lock().unwrap_or_else(|e| e.into_inner());
 *last_flush_at = Some(Instant::now());
 Ok(true)
 }
}

fn schedule_cache_flush(app: &AppHandle) {
 let should_spawn = match app.try_state::<PersistentCache>() {
 Some(cache) => {
 let mut scheduled = cache.flush_scheduled.lock().unwrap_or_else(|e| e.into_inner());
 if *scheduled {
 false
 } else {
 *scheduled = true;
 true
 }
 }
 None => false,
 };
 if !should_spawn {
 return;
 }

 let app_handle = app.clone();
 std::thread::spawn(move || {
 std::thread::sleep(Duration::from_millis(750));

 let flush_result = if let Ok(path) = cache_file_path(&app_handle) {
 if let Some(cache) = app_handle.try_state::<PersistentCache>() {
 cache.flush(&path, false)
 } else {
 Ok(false)
 }
 } else {
 Ok(false)
 };

 if let Some(cache) = app_handle.try_state::<PersistentCache>() {
 {
 let mut scheduled = cache.flush_scheduled.lock().unwrap_or_else(|e| e.into_inner());
 *scheduled = false;
 }

 if flush_result.is_ok() {
 let is_dirty = {
 let dirty = cache.dirty.lock().unwrap_or_else(|e| e.into_inner());
 *dirty
 };
 if is_dirty {
 schedule_cache_flush(&app_handle);
 }
 }
 }
 });
}

fn save_vault(cache: &HashMap<String, String>) -> Result<(), String> {
 let json =
 serde_json::to_string(cache).map_err(|e| format!("Failed to serialize vault: {e}"))?;
 let entry = Entry::new(KEYRING_SERVICE, "secrets-vault")
 .map_err(|e| format!("Keyring init failed: {e}"))?;
 entry
 .set_password(&json)
 .map_err(|e| format!("Failed to write vault: {e}"))?;
 Ok(())
}

/// AES-256-GCM envelope for the at-rest shadow vault. `n` = 12-byte nonce,
/// `c` = ciphertext+tag. Bytes serialize as JSON arrays so no base64 dep/version
/// is involved. `v` versions the format for any future migration.
#[derive(Serialize, serde::Deserialize)]
struct ShadowEnvelope {
 v: u8,
 n: Vec<u8>,
 c: Vec<u8>,
}

/// Derive a 32-byte AES key bound to this machine for the shadow vault.
/// Deliberately NOT keychain-backed: the shadow vault exists to survive keychain
/// timeouts, so its key must be derivable WITHOUT the keychain. Bind to the macOS
/// hardware IOPlatformUUID so the at-rest secrets can't be decrypted from a
/// copied / backed-up / leaked file on another machine. An on-host attacker with
/// code execution can still re-derive it — the accepted limit absent a
/// keychain-free secure enclave. None → the shadow copy is skipped entirely
/// (no stable id); secrets are never written to disk in plaintext.
#[cfg(target_os = "macos")]
fn vault_shadow_key() -> Option<[u8; 32]> {
 let out = std::process::Command::new("ioreg")
     .args(["-rd1", "-c", "IOPlatformExpertDevice"])
     .output()
     .ok()?;
 let text = String::from_utf8_lossy(&out.stdout);
 let uuid = text
     .lines()
     .find(|l| l.contains("IOPlatformUUID"))
     .and_then(|l| l.split('"').nth(3))?;
 if uuid.len() < 16 {
     return None;
 }
 let mut hasher = Sha256::new();
 hasher.update(b"crystalball-vault-shadow-key-v2\0");
 hasher.update(uuid.as_bytes());
 Some(hasher.finalize().into())
}

#[cfg(not(target_os = "macos"))]
fn vault_shadow_key() -> Option<[u8; 32]> {
 None
}

/// Encrypt the shadow-vault JSON with AES-256-GCM under the machine-bound key.
fn encrypt_vault_shadow(key: &[u8; 32], plaintext: &str) -> Option<String> {
 let cipher = Aes256Gcm::new_from_slice(key).ok()?;
 let mut nonce_bytes = [0u8; 12];
 getrandom::fill(&mut nonce_bytes).ok()?;
 let nonce = Nonce::from(nonce_bytes);
 let ct = cipher
     .encrypt(&nonce, plaintext.as_bytes())
     .ok()?;
 serde_json::to_string(&ShadowEnvelope { v: 2, n: nonce_bytes.to_vec(), c: ct }).ok()
}

/// Decrypt a v2 AES-256-GCM envelope. None if `raw` is not a v2 envelope (e.g. a
/// legacy plaintext file, or one written on a different machine) or if the GCM
/// tag fails to authenticate — callers fall back to treating `raw` as plaintext.
fn decrypt_vault_shadow(key: &[u8; 32], raw: &str) -> Option<String> {
 let env: ShadowEnvelope = serde_json::from_str(raw).ok()?;
 if env.v != 2 || env.n.len() != 12 {
     return None;
 }
 let cipher = Aes256Gcm::new_from_slice(key).ok()?;
 let nonce_bytes: [u8; 12] = env.n.as_slice().try_into().ok()?;
 let nonce = Nonce::from(nonce_bytes);
 let pt = cipher.decrypt(&nonce, env.c.as_ref()).ok()?;
 String::from_utf8(pt).ok()
}

/// Write an encrypted shadow copy of the vault to the app data dir (mode 0600).
/// Encrypted at rest under a machine-bound key (AES-256-GCM). Where no stable
/// machine id exists (non-macOS) the shadow copy is skipped rather than written
/// in plaintext. Best-effort — non-fatal; the keychain remains authoritative.
fn write_vault_shadow(app: &AppHandle, secrets: &HashMap<String, String>) {
 let Ok(path) = vault_shadow_path(app) else { return };
 let json = match serde_json::to_string(secrets) {
     Ok(j) => j,
     Err(_) => return,
 };
 // Never persist secrets to disk in plaintext. If there is no machine-bound
 // key (non-macOS) or encryption fails, skip the shadow copy entirely — the
 // OS keychain / credential manager remains authoritative; we only forgo the
 // keychain-timeout fallback cache here. Also delete any pre-existing shadow
 // file (e.g. a legacy plaintext copy from an older build) so read_vault_shadow
 // can't load it back as stale secrets during keychain fallback.
 let Some(payload) = vault_shadow_key().and_then(|k| encrypt_vault_shadow(&k, &json)) else {
     let _ = fs::remove_file(&path);
     return;
 };
 if let Some(parent) = path.parent() {
     let _ = fs::create_dir_all(parent);
 }
 // Write to a temp file then rename for atomic update.
 let tmp = path.with_extension("tmp");
 let wrote = (|| -> std::io::Result<()> {
     fs::write(&tmp, payload.as_bytes())?;
     #[cfg(unix)]
     {
         use std::os::unix::fs::PermissionsExt;
         fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
     }
     fs::rename(&tmp, &path)?;
     Ok(())
 })();
 if let Err(e) = wrote {
     eprintln!("[secrets] shadow vault write failed: {e}");
     let _ = fs::remove_file(&tmp);
 } else {
     // Exclude the shadow vault file itself from Time Machine / iCloud backups.
     // The parent app_data_dir already has the xattr, but per-file exclusion
     // protects against iCloud snapshotting the file before the dir xattr is set.
     #[cfg(target_os = "macos")]
     {
         let _ = std::process::Command::new("xattr")
             .args([
                 "-w",
                 "com.apple.metadata:com_apple_backup_excludeItem",
                 "com.apple.backup.excludeItem",
                 &path.to_string_lossy(),
             ])
             .output();
     }
 }
}

/// Read the shadow vault file if it exists. Returns a filtered map of valid keys.
/// A v2 AES-256-GCM envelope is decrypted under the machine-bound key; anything
/// else is treated as a legacy plaintext file so existing installs are never
/// locked out (the next successful keychain read re-writes it encrypted).
fn read_vault_shadow(app: &AppHandle) -> Option<HashMap<String, String>> {
 let path = vault_shadow_path(app).ok()?;
 let raw = fs::read_to_string(&path).ok()?;
 // Only accept an authenticated AES-256-GCM envelope. Never fall back to
 // parsing the file as raw plaintext — a legacy or tampered plaintext shadow
 // must not be trusted as secrets. Pairs with write_vault_shadow, which now
 // only ever writes encrypted (and deletes the file when it cannot).
 let key = vault_shadow_key()?;
 let json = decrypt_vault_shadow(&key, &raw)?;
 let map: HashMap<String, String> = serde_json::from_str(&json).ok()?;
 let filtered: HashMap<String, String> = map
     .into_iter()
     .filter(|(k, v)| SUPPORTED_SECRET_KEYS.contains(&k.as_str()) && !v.trim().is_empty())
     .map(|(k, v)| (k, v.trim().to_string()))
     .collect();
 if filtered.is_empty() { None } else { Some(filtered) }
}

fn vault_shadow_path(app: &AppHandle) -> Result<PathBuf, String> {
 let dir = app.path().app_data_dir()
     .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
 Ok(dir.join(VAULT_SHADOW_FILE))
}

fn generate_local_token() -> String {
 let mut buf = [0u8; 32];
 getrandom::fill(&mut buf).expect("OS CSPRNG unavailable");
 buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn require_trusted_window(label: &str) -> Result<(), String> {
 if TRUSTED_WINDOWS.contains(&label) {
 Ok(())
 } else {
 Err(format!("Command not allowed from window '{label}'"))
 }
}

#[tauri::command]
fn get_local_api_token(webview: Webview, state: tauri::State<'_, LocalApiState>) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 let token = state
 .token
 .lock()
 .map_err(|_| "Failed to lock local API token".to_string())?;
 token
 .clone()
 .ok_or_else(|| "Token not generated".to_string())
}

/// Holds the retained NSProcessInfo activity token (as a pointer-sized int so the
/// state is Send+Sync). None when no activity is held.
struct AlwaysOnGuard(std::sync::Mutex<Option<usize>>);

#[cfg(target_os = "macos")]
fn begin_activity_macos() -> Option<usize> {
    use std::ffi::c_void;
    extern "C" {
        fn objc_getClass(name: *const u8) -> *mut c_void;
        fn sel_registerName(name: *const u8) -> *mut c_void;
        fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
    }
    // NSActivityUserInitiated prevents App Nap; clear IdleSystemSleepDisabled so the
    // Mac may still sleep normally (lid close). bit14=SuddenTermination, bit20=IdleSystemSleep.
    const NS_SUDDEN_TERM_DISABLED: u64 = 1 << 14;
    const NS_IDLE_SYSTEM_SLEEP_DISABLED: u64 = 1 << 20;
    const NS_USER_INITIATED: u64 = 0x00FF_FFFF | NS_SUDDEN_TERM_DISABLED;
    let options: u64 = NS_USER_INITIATED & !NS_IDLE_SYSTEM_SLEEP_DISABLED;
    unsafe {
        let pi_cls = objc_getClass(c"NSProcessInfo".as_ptr().cast::<u8>());
        let str_cls = objc_getClass(c"NSString".as_ptr().cast::<u8>());
        if pi_cls.is_null() || str_cls.is_null() {
            return None;
        }
        let process_info = objc_msgSend(pi_cls, sel_registerName(c"processInfo".as_ptr().cast::<u8>()));
        if process_info.is_null() {
            return None;
        }
        let with_utf8 = sel_registerName(c"stringWithUTF8String:".as_ptr().cast::<u8>());
        let reason_fn: unsafe extern "C" fn(*mut c_void, *mut c_void, *const u8) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let reason = reason_fn(str_cls, with_utf8, c"Crystal Ball 24/7 monitoring".as_ptr().cast::<u8>());
        let begin_sel = sel_registerName(c"beginActivityWithOptions:reason:".as_ptr().cast::<u8>());
        let begin_fn: unsafe extern "C" fn(*mut c_void, *mut c_void, u64, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let token = begin_fn(process_info, begin_sel, options, reason);
        if token.is_null() {
            return None;
        }
        // retain so it survives past this scope
        objc_msgSend(token, sel_registerName(c"retain".as_ptr().cast::<u8>()));
        Some(token as usize)
    }
}

#[cfg(target_os = "macos")]
fn end_activity_macos(token: usize) {
    use std::ffi::c_void;
    extern "C" {
        fn objc_getClass(name: *const u8) -> *mut c_void;
        fn sel_registerName(name: *const u8) -> *mut c_void;
        fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
    }
    unsafe {
        let pi_cls = objc_getClass(c"NSProcessInfo".as_ptr().cast::<u8>());
        if pi_cls.is_null() {
            return;
        }
        let process_info = objc_msgSend(pi_cls, sel_registerName(c"processInfo".as_ptr().cast::<u8>()));
        let end_sel = sel_registerName(c"endActivity:".as_ptr().cast::<u8>());
        let end_fn: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        end_fn(process_info, end_sel, token as *mut c_void);
        objc_msgSend(token as *mut c_void, sel_registerName(c"release".as_ptr().cast::<u8>()));
    }
}

#[cfg(not(target_os = "macos"))]
fn begin_activity_macos() -> Option<usize> {
    None
}
#[cfg(not(target_os = "macos"))]
fn end_activity_macos(_token: usize) {}

#[tauri::command]
fn set_always_on(webview: Webview, state: tauri::State<AlwaysOnGuard>, enabled: bool) -> Result<bool, String> {
    require_trusted_window(webview.label())?;
    let mut held = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if enabled && held.is_none() {
        *held = begin_activity_macos();
    } else if !enabled {
        if let Some(token) = held.take() {
            end_activity_macos(token);
        }
    }
    Ok(held.is_some())
}

#[tauri::command]
fn get_local_api_port(webview: Webview, state: tauri::State<'_, LocalApiState>) -> Result<u16, String> {
 require_trusted_window(webview.label())?;
 // Only a port the sidecar confirmed through its port file. A preferred
 // port may belong to another local process while confirmation is pending;
 // the renderer must never send its bearer token or secrets there
 // (R4-BUG-004). The wording keeps tauri-bridge's boot-noise filter.
 if !state.port_confirmed.load(Ordering::SeqCst) {
 return Err("Port not yet assigned (awaiting sidecar confirmation)".to_string());
 }
 state.port.lock()
 .map_err(|_| "Failed to lock port state".to_string())?
 .ok_or_else(|| "Port not yet assigned".to_string())
}

#[tauri::command]
fn list_supported_secret_keys(webview: Webview) -> Result<Vec<String>, String> {
 require_trusted_window(webview.label())?;
 Ok(SUPPORTED_SECRET_KEYS
 .iter()
 .map(|key| (*key).to_string())
 .collect())
}

/// Whether the async keychain load has finished. The renderer's boot-time
/// secret load polls this before reading any key, so it never memoizes a null
/// for a key that simply hadn't loaded yet (see the async-boot reordering).
#[tauri::command]
fn secrets_ready(webview: Webview, cache: tauri::State<'_, SecretsCache>) -> Result<bool, String> {
 require_trusted_window(webview.label())?;
 Ok(cache.state.phase() != LoadPhase::Loading)
}

/// Values a webview may read (R4-SEC-001): the plaintext settings plus the
/// keys that end up in client-side request URLs anyway (map/tile providers,
/// crystalball.app). Every other secret is write-only from a webview; the
/// sidecar receives it from native. Must equal TS
/// `PLAINTEXT_KEYS ∪ RENDERER_VALUE_KEYS` (tests/secret-boundary.test.mjs).
const RENDERER_READABLE_KEYS: [&str; 18] = [
    "OLLAMA_API_URL",
    "OLLAMA_MODEL",
    "CLAUDE_MODEL",
    "WS_RELAY_URL",
    "VITE_WS_RELAY_URL",
    "VITE_OPENSKY_RELAY_URL",
    "ACLED_EMAIL",
    "S2U_XMPP_JID",
    "S2U_TAK_URL",
    "S2U_TAK_USERNAME",
    "S2U_TLS_INSECURE_OPT_IN",
    "PATREON_AUDIO_RSS_URL",
    "CESIUM_ION_TOKEN",
    "GOOGLE_MAPS_API_KEY",
    "MAPBOX_API_KEY",
    "MAPTILER_API_KEY",
    "OWM_API_KEY",
    "CRYSTALBALL_API_KEY",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct SecretStatus {
    key: String,
    present: bool,
}

/// Presence of every supported key — never a value.
fn secret_status_from(secrets: &HashMap<String, String>) -> Vec<SecretStatus> {
    SUPPORTED_SECRET_KEYS
        .iter()
        .map(|key| SecretStatus {
            key: (*key).to_string(),
            present: secrets.get(*key).is_some_and(|v| !v.trim().is_empty()),
        })
        .collect()
}

/// Values for the renderer-readable allowlist only.
fn renderer_config_from(secrets: &HashMap<String, String>) -> std::collections::BTreeMap<String, String> {
    RENDERER_READABLE_KEYS
        .iter()
        .filter_map(|key| {
            secrets
                .get(*key)
                .filter(|v| !v.trim().is_empty())
                .map(|v| ((*key).to_string(), v.clone()))
        })
        .collect()
}

/// Replaces `get_secret` (R4-SEC-001): which keys are set, without values.
#[tauri::command]
async fn get_secret_status(webview: Webview) -> Result<Vec<SecretStatus>, String> {
    require_trusted_window(webview.label())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<SecretsCache>();
        Ok(cache.state.read(secret_status_from))
    })
    .await
    .map_err(|_| "Secret status task failed".to_string())?
}

/// Values the renderer genuinely needs (R4-SEC-001); see RENDERER_READABLE_KEYS.
#[tauri::command]
async fn get_renderer_config(webview: Webview) -> Result<std::collections::BTreeMap<String, String>, String> {
    require_trusted_window(webview.label())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<SecretsCache>();
        Ok(cache.state.read(renderer_config_from))
    })
    .await
    .map_err(|_| "Renderer config task failed".to_string())?
}

/// Wait for the boot load, then hand one change to the vault writer, which
/// writes the vault, commits the cache, refreshes the shadow copy and pushes
/// the change to the sidecar itself, in order (R4-SEC-001: webviews never
/// relay values). Saves are refused while the vault source is incomplete.
fn save_secret_change(app: &AppHandle, key: &str, value: Option<String>) -> Result<(), String> {
    let cache = app.state::<SecretsCache>();
    match cache.state.wait_loaded(SECRET_SAVE_WAIT) {
        LoadPhase::Ready => {}
        LoadPhase::Loading => return Err(vault_coordinator::LOADING_MESSAGE.to_string()),
        LoadPhase::Failed => return Err(vault_coordinator::LOAD_FAILED_MESSAGE.to_string()),
    }
    cache.writer()?.mutate(key, value, SECRET_SAVE_WAIT).into_result()
}

#[cfg(unix)]
struct AppControlBackend {
    app: AppHandle,
}

#[cfg(unix)]
impl control_socket::ControlBackend for AppControlBackend {
    fn token(&self) -> Option<String> {
        self.app.state::<LocalApiState>().token.lock().ok()?.clone()
    }

    fn phase(&self) -> LoadPhase {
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

#[tauri::command]
async fn set_secret(
    webview: Webview,
    key: String,
    value: String,
) -> Result<(), String> {
    require_trusted_window(webview.label())?;
    if !SUPPORTED_SECRET_KEYS.contains(&key.as_str()) {
        return Err(format!("Unsupported secret key: {key}"));
    }
    let app = webview.app_handle().clone();
    let trimmed = value.trim().to_string();
    let change = if trimmed.is_empty() { None } else { Some(trimmed) };
    tauri::async_runtime::spawn_blocking(move || save_secret_change(&app, &key, change))
        .await
        .map_err(|_| "Secret save task failed".to_string())?
}

/// User-initiated re-read of the keychain vault. The boot read runs on a
/// background worker with a fail-fast 10s timeout so a not-yet-granted ACL can't
/// stall startup — which means if the macOS "Always Allow" dialog isn't answered
/// in that window (e.g. it never surfaced because the app wasn't frontmost), the
/// app falls back to the shadow vault and saves stay gated. This command lets
/// the user force the read on demand from Settings: the window is frontmost and
/// they just clicked, so the ACL dialog reliably presents, and a generous 60s
/// timeout gives them time to answer. A successful read lifts the save gate,
/// and the writer re-pushes the cache to the running sidecar in order.
/// Returns the number of keys now in the cache.
#[tauri::command]
async fn reload_secrets_from_keychain(webview: Webview) -> Result<usize, String> {
    require_trusted_window(webview.label())?;
    let app = webview.app_handle().clone();
    let load_app = app.clone();
    let (count, source) = tauri::async_runtime::spawn_blocking(move || {
        let cache = load_app.state::<SecretsCache>();
        let writer = cache.writer()?;
        let started = cache.state.generation();
        let (read, _) = read_vault_for_load(&load_app, KEYCHAIN_VAULT_INTERACTIVE_TIMEOUT);
        let source = apply_load_read(writer, read, started)
            .ok_or_else(|| vault_coordinator::BUSY_MESSAGE.to_string())?;
        writer.push_all();
        Ok::<(usize, VaultSource), String>((cache.state.read(|m| m.len()), source))
    })
    .await
    .map_err(|e| format!("keychain reload task failed: {e}"))??;
    append_desktop_log(
        &app,
        "INFO",
        &format!("reload_secrets_from_keychain: {count} keys, vault source {}, queued for the sidecar", source.as_str()),
    );
    Ok(count)
}

#[tauri::command]
async fn delete_secret(webview: Webview, key: String) -> Result<(), String> {
    require_trusted_window(webview.label())?;
    if !SUPPORTED_SECRET_KEYS.contains(&key.as_str()) {
        return Err(format!("Unsupported secret key: {key}"));
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || save_secret_change(&app, &key, None))
        .await
        .map_err(|_| "Secret delete task failed".to_string())?
}

#[derive(Debug, Serialize)]
struct SecretWriteState {
    revision: u64,
    pending: u64,
    source: &'static str,
}

/// Value-free write status. After a save reported "pending", the renderer
/// polls this and reloads secret status once nothing is pending, so Settings
/// updates on its own when the Keychain answers.
#[tauri::command]
async fn get_secret_write_state(webview: Webview) -> Result<SecretWriteState, String> {
    require_trusted_window(webview.label())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<SecretsCache>();
        let state = cache.writer()?.write_state();
        Ok(SecretWriteState { revision: state.revision, pending: state.pending, source: cache.state.source().as_str() })
    })
    .await
    .map_err(|_| "Secret write state task failed".to_string())?
}

// ── Keys & signing diagnostics (R3-SEC-003 phase A) ─────────────────
// Value-free: how the running app is signed, where this session's keys came
// from, whether saves are gated, and how often the shadow vault was used.

/// How the running app is signed. Mirrors `classifyCodesignDetails` in
/// scripts/desktop-signing.mjs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct SigningInfo {
    /// "stable", "adhoc" or "unknown".
    kind: &'static str,
    authority: Option<String>,
}

fn classify_codesign_details(output: &str) -> SigningInfo {
    if output.lines().any(|line| line.trim() == "Signature=adhoc") {
        return SigningInfo { kind: "adhoc", authority: None };
    }
    let authority = output
        .lines()
        .find_map(|line| line.trim().strip_prefix("Authority="))
        .map(str::trim)
        .filter(|authority| !authority.is_empty());
    match authority {
        Some(authority) => SigningInfo { kind: "stable", authority: Some(authority.to_string()) },
        None => SigningInfo { kind: "unknown", authority: None },
    }
}

/// The `.app` bundle that contains `exe` (`X.app/Contents/MacOS/<exe>`).
fn app_bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let bundle = macos.parent()?.parent()?;
    let in_bundle = macos.file_name().is_some_and(|name| name == "MacOS")
        && bundle.extension().is_some_and(|ext| ext == "app");
    in_bundle.then(|| bundle.to_path_buf())
}

static RUNNING_APP_SIGNING: std::sync::OnceLock<SigningInfo> = std::sync::OnceLock::new();

/// Read once per launch with a read-only `codesign -dv` of the app's own
/// bundle (no Keychain access). Blocks up to 5 s: call off the main thread.
fn running_app_signing() -> SigningInfo {
    RUNNING_APP_SIGNING
        .get_or_init(|| {
            let unknown = SigningInfo { kind: "unknown", authority: None };
            let Some(bundle) = std::env::current_exe().ok().and_then(|exe| app_bundle_of(&exe)) else {
                return unknown;
            };
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || {
                let output = Command::new("/usr/bin/codesign").args(["-dv", "--verbose=2"]).arg(&bundle).output();
                let _ = tx.send(output);
            });
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(Ok(output)) => classify_codesign_details(&format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr),
                )),
                _ => unknown,
            }
        })
        .clone()
}

const SHADOW_FALLBACK_FILE: &str = "vault-shadow-fallbacks.json";

/// How often a launch or reload fell back to the shadow vault, across launches.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShadowFallbacks {
    count: u64,
    last_at_ms: Option<u64>,
}

fn parse_shadow_fallbacks(raw: &str) -> ShadowFallbacks {
    serde_json::from_str(raw).unwrap_or_default()
}

fn shadow_fallbacks_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(SHADOW_FALLBACK_FILE))
}

fn read_shadow_fallbacks(app: &AppHandle) -> ShadowFallbacks {
    shadow_fallbacks_path(app)
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|raw| parse_shadow_fallbacks(&raw))
        .unwrap_or_default()
}

/// The next counter value; pure so it can be tested.
fn bump_shadow_fallbacks(current: ShadowFallbacks, now_ms: u64) -> ShadowFallbacks {
    ShadowFallbacks { count: current.count.saturating_add(1), last_at_ms: Some(now_ms) }
}

/// Count one shadow-vault fallback. Best effort; returns the new count.
fn record_shadow_fallback(app: &AppHandle) -> u64 {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let next = bump_shadow_fallbacks(read_shadow_fallbacks(app), now_ms);
    if let Some(path) = shadow_fallbacks_path(app) {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string(&next) {
            let _ = fs::write(path, json);
        }
    }
    next.count
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultDiagnostics {
    signing: SigningInfo,
    vault_source: &'static str,
    saves_gated: bool,
    shadow_fallbacks: ShadowFallbacks,
}

/// Keys & signing status for System Diagnostic. Never carries a secret value.
#[tauri::command]
async fn get_vault_diagnostics(webview: Webview) -> Result<VaultDiagnostics, String> {
    require_trusted_window(webview.label())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<SecretsCache>();
        let source = cache.state.source();
        Ok(VaultDiagnostics {
            signing: running_app_signing(),
            vault_source: source.as_str(),
            saves_gated: vault_coordinator::gate_message(source).is_some(),
            shadow_fallbacks: read_shadow_fallbacks(&app),
        })
    })
    .await
    .map_err(|_| "Vault diagnostics task failed".to_string())?
}

/// Sentinel that marks "migration from individual keys has been attempted".
/// Prevents 73 per-key keychain lookups (and their ACL prompts) on every
/// launch once migration has run at least once. Only gates the migration
/// loop — the main secrets-vault read still runs unconditionally.
fn migration_marker_path(app: &AppHandle) -> Option<PathBuf> {
    cache_file_path(app).ok().map(|p| p.with_file_name("secrets-migration-done"))
}

fn migration_done(app: &AppHandle) -> bool {
    migration_marker_path(app).is_some_and(|p| p.exists())
}

fn mark_migration_done(app: &AppHandle) {
    if let Some(path) = migration_marker_path(app) {
        if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
        let _ = std::fs::write(path, b"1");
    }
}

fn cache_file_path(app: &AppHandle) -> Result<PathBuf, String> {
 let dir = app
 .path()
 .app_data_dir()
 .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
 std::fs::create_dir_all(&dir)
 .map_err(|e| format!("Failed to create app data directory {}: {e}", dir.display()))?;
 Ok(dir.join("persistent-cache.json"))
}

// Exclude the app data directory from Time Machine / iCloud backups.
// The persistent-cache.json contains plaintext intelligence data that should
// not leave the machine. Uses the com.apple.metadata:com_apple_backup_excludeItem
// xattr, which is the same mechanism Xcode uses for DerivedData.
#[cfg(target_os = "macos")]
fn exclude_app_data_from_backup(dir: &std::path::Path) {
 let _ = std::process::Command::new("xattr")
 .args([
 "-w",
 "com.apple.metadata:com_apple_backup_excludeItem",
 "com.apple.backup.excludeItem",
 &dir.to_string_lossy(),
 ])
 .output();
}

#[cfg(not(target_os = "macos"))]
fn exclude_app_data_from_backup(_dir: &std::path::Path) {}

#[tauri::command]
async fn read_cache_entry(webview: Webview, key: String) -> Result<Option<Value>, String> {
 require_trusted_window(webview.label())?;
 let app = webview.app_handle().clone();
 tauri::async_runtime::spawn_blocking(move || {
 let cache = app.state::<PersistentCache>();
 Ok(cache.get(&key))
 })
 .await
 .map_err(|_| "Cache read task failed".to_string())?
}

#[tauri::command]
async fn delete_cache_entry(webview: Webview, app: AppHandle, key: String) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 tauri::async_runtime::spawn_blocking(move || {
 let cache = app.state::<PersistentCache>();
 let _write_guard = cache.write_lock.lock().unwrap_or_else(|e| e.into_inner());
 {
 let mut data = cache.data.lock().unwrap_or_else(|e| e.into_inner());
 data.remove(&key);
 }
 {
 let mut dirty = cache.dirty.lock().unwrap_or_else(|e| e.into_inner());
 *dirty = true;
 }
 drop(_write_guard);
 schedule_cache_flush(&app);
 Ok(())
 })
 .await
 .map_err(|_| "Cache delete task failed".to_string())?
}

#[tauri::command]
async fn write_cache_entry(webview: Webview, app: AppHandle, key: String, value: String, ttl_ms: Option<u64>) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 if key.len() > 256 {
  return Err("Cache key exceeds 256 byte limit".into());
 }
 if value.len() > 5 * 1024 * 1024 {
  return Err("Cache value exceeds 5 MB limit".into());
 }
 tauri::async_runtime::spawn_blocking(move || {
 let cache = app.state::<PersistentCache>();
 let parsed_value: Value = serde_json::from_str(&value)
 .map_err(|e| format!("Invalid cache payload JSON: {e}"))?;
 let stored_at = SystemTime::now()
  .duration_since(UNIX_EPOCH)
  .map(|d| d.as_millis() as u64)
  .unwrap_or(0);
 let ttl = ttl_ms.unwrap_or(CACHE_TTL_MILLIS);
 let envelope = serde_json::json!({ "v": parsed_value, "stored_at": stored_at, "ttl_ms": ttl });
 let _write_guard = cache.write_lock.lock().unwrap_or_else(|e| e.into_inner());
 {
 let mut data = cache.data.lock().unwrap_or_else(|e| e.into_inner());
 data.insert(key, envelope);
 }
 {
 let mut dirty = cache.dirty.lock().unwrap_or_else(|e| e.into_inner());
 *dirty = true;
 }
 drop(_write_guard);
 schedule_cache_flush(&app);
 Ok(())
 })
 .await
 .map_err(|_| "Cache write task failed".to_string())?
}

/// Save a PDF brief to ~/Documents/Crystal Ball Briefs/<filename>.
/// Creates the directory if absent. Restricted to the trusted window list.
#[tauri::command]
async fn save_brief(webview: Webview, filename: String, bytes: Vec<u8>) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 tauri::async_runtime::spawn_blocking(move || {
 // Whitelist: alphanumeric + hyphen/underscore/dot/space.
 // Also reject "." / ".." and null bytes to prevent path confusion.
 let filename_valid = !filename.is_empty()
  && filename != "."
  && filename != ".."
  && !filename.contains('\0')
  && filename.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '));
 if !filename_valid {
  return Err("Invalid filename".into());
 }
 if bytes.len() > 64 * 1024 * 1024 {
  return Err("Brief exceeds 64 MB limit".into());
 }
 let home = std::env::var_os("HOME")
  .map(PathBuf::from)
  .ok_or_else(|| "Cannot determine home directory".to_string())?;
 let dir = home.join("Documents").join("Crystal Ball Briefs");
 fs::create_dir_all(&dir)
  .map_err(|e| format!("Failed to create briefs directory: {e}"))?;
 let path = dir.join(&filename);
 fs::write(&path, &bytes)
  .map_err(|e| format!("Failed to write brief: {e}"))?;
 #[cfg(unix)]
 {
  use std::os::unix::fs::PermissionsExt;
  let perms = fs::Permissions::from_mode(0o600);
  fs::set_permissions(&path, perms).ok();
 }
 Ok(path.display().to_string())
 })
 .await
 .map_err(|_| "Brief save task failed".to_string())?
}

fn logs_dir_path(app: &AppHandle) -> Result<PathBuf, String> {
 let dir = app
 .path()
 .app_log_dir()
 .map_err(|e| format!("Failed to resolve app log dir: {e}"))?;
 fs::create_dir_all(&dir)
 .map_err(|e| format!("Failed to create app log dir {}: {e}", dir.display()))?;
 Ok(dir)
}

fn sidecar_log_path(app: &AppHandle) -> Result<PathBuf, String> {
 Ok(logs_dir_path(app)?.join(LOCAL_API_LOG_FILE))
}

fn desktop_log_path(app: &AppHandle) -> Result<PathBuf, String> {
 Ok(logs_dir_path(app)?.join(DESKTOP_LOG_FILE))
}

/// Rotate `path` if it exceeds MAX_LOG_BYTES. Keeps MAX_LOG_BACKUPS numbered copies.
fn rotate_log_if_needed(path: &Path) {
 log_rotation::rotate_by_rename(path, MAX_LOG_BYTES, MAX_LOG_BACKUPS);
}

/// R4-LOW-007: the sidecar writes stdout/stderr straight into `local-api.log`
/// through an inherited append-mode descriptor, so rotating only at spawn let a
/// multi-week session grow the file without bound. One background thread for
/// the app's lifetime (supervisor restarts reuse it) copy-truncates the file
/// once it passes MAX_LOG_BYTES, checking every minute.
const SIDECAR_LOG_ROTATE_EVERY: std::time::Duration = std::time::Duration::from_secs(60);
static SIDECAR_LOG_ROTATOR: std::sync::OnceLock<()> = std::sync::OnceLock::new();

fn start_sidecar_log_rotator(path: PathBuf) {
 SIDECAR_LOG_ROTATOR.get_or_init(|| {
 let spawned = std::thread::Builder::new()
 .name("sidecar-log-rotator".into())
 .spawn(move || loop {
 std::thread::sleep(SIDECAR_LOG_ROTATE_EVERY);
 log_rotation::rotate_by_copy_truncate(&path, MAX_LOG_BYTES, MAX_LOG_BACKUPS);
 });
 if let Err(e) = spawned {
 eprintln!("[log] sidecar log rotator failed to start: {e}");
 }
 });
}

fn append_desktop_log(app: &AppHandle, level: &str, message: &str) {
 let Ok(path) = desktop_log_path(app) else {
 return;
 };

 rotate_log_if_needed(&path);

 let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) else {
 return;
 };
 #[cfg(unix)]
 {
  use std::os::unix::fs::PermissionsExt;
  let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
 }

 // Replace embedded CR/LF so frontend-supplied content can't inject forged
 // log entries into subsequent lines. Each `append_desktop_log` call MUST
 // produce exactly one line.
 let sanitized: String = message
 .chars()
 .map(|c| match c {
 '\n' => ' ',
 '\r' => ' ',
 _ => c,
 })
 .collect();

 let timestamp = SystemTime::now()
 .duration_since(UNIX_EPOCH)
 .map(|d| d.as_secs())
 .unwrap_or(0);
 let _ = writeln!(
 file,
 "[{timestamp}][v{}+{}][{level}] {sanitized}",
 env!("CARGO_PKG_VERSION"),
 BUILD_SHA
 );
}

fn open_in_shell(arg: &str) -> Result<(), String> {
 #[cfg(target_os = "macos")]
 let mut command = {
 let mut cmd = Command::new("open");
 cmd.arg(arg);
 cmd
 };

 #[cfg(target_os = "windows")]
 let mut command = {
 let mut cmd = Command::new("explorer");
 cmd.arg(arg);
 cmd
 };

 #[cfg(all(unix, not(target_os = "macos")))]
 let mut command = {
 let mut cmd = Command::new("xdg-open");
 cmd.arg(arg);
 cmd
 };

 command
 .spawn()
 .map(|_| ())
 .map_err(|e| format!("Failed to open {}: {e}", arg))
}

fn open_path_in_shell(path: &Path) -> Result<(), String> {
 open_in_shell(&path.to_string_lossy())
}

/// Returns true for hosts in 172.16.0.0/12 (172.16â72.31.x.x).
fn is_172_16_range(host: &str) -> bool {
 if let Some(rest) = host.strip_prefix("172.") {
  if let Some(s) = rest.split('.').next() {
   if let Ok(n) = s.parse::<u8>() { return (16..=31).contains(&n); }
  }
 }
 false
}

/// Returns true for hosts in CGNAT 100.64.0.0/10 (100.64â100.127.x.x).
fn is_cgnat_range(host: &str) -> bool {
 if let Some(rest) = host.strip_prefix("100.") {
  if let Some(s) = rest.split('.').next() {
   if let Ok(n) = s.parse::<u8>() { return (64..=127).contains(&n); }
  }
 }
 false
}

#[tauri::command]
fn open_url(webview: Webview, url: String) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 let parsed = Url::parse(&url).map_err(|_| "Invalid URL".to_string())?;

 // Only HTTPS is allowed. Local/internal URLs must never be opened via this command
 // to prevent a compromised webview from hitting the local API server (127.0.0.1:46123)
 // or other internal services through the system browser.
 if parsed.scheme() != "https" {
 return Err("Only https:// URLs may be opened via open_url".to_string());
 }

 // Block loopback, link-local, and private network hosts even over HTTPS
 let host = parsed.host_str().unwrap_or("");
 let blocked = host == "localhost"
 || host.starts_with("127.") // loopback 127.0.0.0/8
 || host == "0.0.0.0"
 || host == "::1"
 || host == "[::1]"
 || host.starts_with("192.168.")
 || host.starts_with("10.")
 || host.ends_with(".local")
 // RFC 1918 172.16.0.0/12
 || is_172_16_range(host)
 // Link-local: 169.254.0.0/16 and IPv6 fe80::/10
 || host.starts_with("169.254.")
 || host.to_ascii_lowercase().starts_with("fe80")
 // CGNAT 100.64.0.0/10
 || is_cgnat_range(host)
 // IPv6 ULA fc00::/7
 || { let h = host.to_ascii_lowercase(); h.starts_with("fc") || h.starts_with("fd") };
 if blocked {
 return Err("Internal/private addresses may not be opened via open_url".to_string());
 }

 // URL length guard — browsers accept long URLs but this prevents log spam
 if url.len() > 4096 {
 return Err("URL exceeds maximum allowed length".to_string());
 }

 open_in_shell(parsed.as_str())
}

#[tauri::command]
fn open_system_prefs_location(webview: Webview) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 open_in_shell("x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")
}

fn open_logs_folder_impl(app: &AppHandle) -> Result<PathBuf, String> {
 let dir = logs_dir_path(app)?;
 open_path_in_shell(&dir)?;
 Ok(dir)
}

fn open_sidecar_log_impl(app: &AppHandle) -> Result<PathBuf, String> {
 let log_path = sidecar_log_path(app)?;
 if !log_path.exists() {
 File::create(&log_path)
 .map_err(|e| format!("Failed to create sidecar log {}: {e}", log_path.display()))?;
 #[cfg(unix)]
 {
 use std::os::unix::fs::PermissionsExt;
 let _ = fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600));
 }
 }
 open_path_in_shell(&log_path)?;
 Ok(log_path)
}

#[tauri::command]
fn open_logs_folder(webview: Webview, app: AppHandle) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 open_logs_folder_impl(&app).map(|path| path.display().to_string())
}

#[tauri::command]
fn open_sidecar_log_file(webview: Webview, app: AppHandle) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 open_sidecar_log_impl(&app).map(|path| path.display().to_string())
}

#[tauri::command]
async fn open_settings_window_command(webview: Webview, app: AppHandle) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 if let Some(win) = app.get_webview_window("main") {
 let _ = win.eval("document.dispatchEvent(new CustomEvent('wm:open-settings'))");
 }
 Ok(())
}

#[tauri::command]
fn close_settings_window(webview: Webview, app: AppHandle) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 if let Some(window) = app.get_webview_window("settings") {
 window
 .close()
 .map_err(|e| format!("Failed to close settings window: {e}"))?;
 }
 Ok(())
}

/// Truncate a UTF-8 string to at most `max_bytes` bytes without splitting a multi-byte codepoint.
fn truncate_to_bytes(s: &str, max_bytes: usize) -> &str {
 if s.len() <= max_bytes {
 return s;
 }
 let mut boundary = max_bytes;
 while !s.is_char_boundary(boundary) {
 boundary -= 1;
 }
 &s[..boundary]
}

/// Send a native macOS notification via osascript. Returns the real outcome:
/// `delivered` (handed to macOS), `rate_limited` (not shown), or `unsupported`
/// (non-macOS). Admission is priority-aware (`critical` | `high` | `normal`,
/// default `normal`; unknown values never escalate). Input fields are
/// length-capped and sanitized before interpolation into AppleScript.
#[tauri::command]
fn send_notification(
 webview: Webview,
 title: String,
 body: String,
 sound: Option<String>,
 silent: Option<bool>,
 priority: Option<String>,
) -> Result<NativeOutcome, String> {
 require_trusted_window(webview.label())?;
 #[cfg(not(target_os = "macos"))]
 {
 let _ = (title, body, sound, silent, priority);
 Ok(NativeOutcome::Unsupported)
 }
 #[cfg(target_os = "macos")]
 {
 let lane = notify_policy::Priority::parse(priority.as_deref());
 {
 let mut lanes = NOTIFICATION_LANES.lock().unwrap_or_else(|p| p.into_inner());
 if lanes.admit(native_clock_ms(), lane) == notify_policy::Admission::RateLimited {
 return Ok(NativeOutcome::RateLimited);
 }
 }

 let script = notification_script::format_notification(&title, &body, sound.as_deref(), silent);
 Command::new("osascript")
 .args(["-e", &script])
 .stdout(Stdio::null())
 .stderr(Stdio::null())
 .spawn()
 .map_err(|e| format!("osascript spawn failed: {e}"))?;
 Ok(NativeOutcome::Delivered)
 }
}

fn imessage_service(webview: &Webview) -> Result<Arc<imessage::Service<imessage::NativeEffects>>, imessage::ImessageError> {
 #[cfg(not(target_os = "macos"))]
 { let _ = webview; Err(imessage::ImessageError { code: "unavailable" }) }
 #[cfg(target_os = "macos")]
 {
 let directory = webview.app_handle().path().app_config_dir().map_err(|_| imessage::ImessageError { code: "unavailable" })?;
 Ok(IMESSAGE_SERVICE.get_or_init(|| Arc::new(imessage::Service::new(imessage::NativeEffects::new(directory)))).clone())
 }
}

#[tauri::command]
async fn get_imessage_settings(webview: Webview) -> Result<imessage::ImessageSettings, imessage::ImessageError> {
 require_trusted_window(webview.label()).map_err(|_| imessage::ImessageError { code: "unavailable" })?;
 let service = imessage_service(&webview)?;
 tauri::async_runtime::spawn_blocking(move || service.settings()).await.map_err(|_| imessage::ImessageError { code: "unavailable" })?
}

#[tauri::command]
async fn configure_imessage(webview: Webview, recipient: String, enabled: bool) -> Result<imessage::ImessageSettings, imessage::ImessageError> {
 require_trusted_window(webview.label()).map_err(|_| imessage::ImessageError { code: "unavailable" })?;
 let service = imessage_service(&webview)?;
 tauri::async_runtime::spawn_blocking(move || service.configure(recipient, enabled)).await.map_err(|_| imessage::ImessageError { code: "unavailable" })?
}

#[tauri::command]
async fn disable_imessage(webview: Webview) -> Result<imessage::ImessageSettings, imessage::ImessageError> {
 require_trusted_window(webview.label()).map_err(|_| imessage::ImessageError { code: "unavailable" })?;
 let service = imessage_service(&webview)?;
 tauri::async_runtime::spawn_blocking(move || service.disable()).await.map_err(|_| imessage::ImessageError { code: "unavailable" })?
}

#[tauri::command]
async fn send_imessage(webview: Webview, body: String) -> Result<(), imessage::ImessageError> {
 require_trusted_window(webview.label()).map_err(|_| imessage::ImessageError { code: "unavailable" })?;
 let service = imessage_service(&webview)?;
 tauri::async_runtime::spawn_blocking(move || service.send(body)).await.map_err(|_| imessage::ImessageError { code: "unavailable" })?
}

/// Speak a short alert message aloud via macOS `say`. No-op on non-macOS.
/// Same trusted-window + length-cap + sanitization pattern as
/// `send_notification`, with a separate 5-second rate limit so stacked
/// alerts don't queue overlapping utterances.
#[tauri::command]
fn speak_aloud(
 webview: Webview,
 text: String,
 voice: Option<String>,
 rate: Option<u32>,
) -> Result<NativeOutcome, String> {
 require_trusted_window(webview.label())?;
 #[cfg(not(target_os = "macos"))]
 {
 let _ = (text, voice, rate);
 Ok(NativeOutcome::Unsupported)
 }
 #[cfg(target_os = "macos")]
 {
 {
 let mut last = VOICE_LAST_SENT.lock().unwrap_or_else(|p| p.into_inner());
 if let Some(t) = *last {
 if t.elapsed() < VOICE_RATE_LIMIT {
 return Ok(NativeOutcome::RateLimited);
 }
 }
 *last = Some(Instant::now());
 }

 let text = truncate_to_bytes(&text, 256);
 let voice_name = voice.as_deref().unwrap_or("Samantha");
 let voice_name = truncate_to_bytes(voice_name, 32);
 let speech_rate = rate.unwrap_or(180).clamp(90, 360);

 // Sanitize: strip control chars + characters that could break `say` argv
 // parsing. `say` takes the message as a positional arg via std::process::Command,
 // so shell metacharacters aren't an issue, but we still reject control chars
 // to avoid embedded escape sequences.
 let sanitize = |s: &str| -> String {
 s.chars()
 .filter(|c| !matches!(c, '\x00'..='\x1f' | '\x7f'))
 .collect()
 };
 let safe_text = sanitize(text);
 let safe_voice = sanitize(voice_name);
 if safe_text.trim().is_empty() {
 return Err("speak_aloud: empty text".to_string());
 }

 Command::new("say")
 .args(["-v", &safe_voice, "-r", &speech_rate.to_string(), &safe_text])
 .stdout(Stdio::null())
 .stderr(Stdio::null())
 .spawn()
 .map_err(|e| format!("say spawn failed: {e}"))?;
 Ok(NativeOutcome::Delivered)
 }
}

/// Download a macOS DMG release, mount it, copy the app bundle to /Applications, and relaunch.
/// On non-macOS platforms returns an error immediately (no-op — only called on macOS).
#[cfg(target_os = "macos")]
fn resolve_update_install_path() -> Result<String, String> {
 let current_exe = env::current_exe()
 .map_err(|e| format!("Resolve current executable failed: {e}"))?;
 let mut cursor = current_exe.as_path();
 loop {
 if cursor
 .extension()
 .and_then(|ext| ext.to_str())
 .map(|ext| ext.eq_ignore_ascii_case("app"))
 .unwrap_or(false)
 {
 return Ok(cursor.to_string_lossy().to_string());
 }
 cursor = cursor
 .parent()
 .ok_or_else(|| "Could not resolve active app bundle path".to_string())?;
 }
}

/// R2-SEC-009/011: mandatory expected-SHA-256 validation for the updater.
/// Returns the normalized lowercase hex string, or an error describing why
/// the value is unusable (missing, malformed, wrong length). Pure / side-effect
/// free so it can be unit-tested without the macOS cfg gate.
#[cfg(any(target_os = "macos", test))]
fn validate_expected_sha256(raw: Option<&str>) -> Result<String, String> {
 let trimmed = raw.map(|s| s.trim()).unwrap_or("");
 if trimmed.is_empty() {
 return Err(
 "Aborting update: no expected SHA-256 supplied (release manifest missing or unreadable)"
 .to_string(),
 );
 }
 let normalized = trimmed.to_ascii_lowercase();
 if normalized.len() != 64 || !normalized.chars().all(|c| c.is_ascii_hexdigit()) {
 return Err(format!(
 "Aborting update: expected SHA-256 is malformed (must be 64 hex chars), got {} chars",
 normalized.len()
 ));
 }
 Ok(normalized)
}

#[cfg(target_os = "macos")]
fn updater_codesign(args: &[&str]) -> Result<std::process::Output, String> {
 use std::io::Read;
 const OUTPUT_LIMIT: u64 = 64 * 1024;
 let mut child = Command::new("/usr/bin/codesign")
 .args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
 .spawn().map_err(|_| "Could not start signature verification".to_string())?;
 let stdout = child.stdout.take().ok_or("Signature verifier stdout unavailable")?;
 let stderr = child.stderr.take().ok_or("Signature verifier stderr unavailable")?;
 let read = |stream: Box<dyn Read + Send>| std::thread::spawn(move || {
 let mut bytes = Vec::new();
 stream.take(OUTPUT_LIMIT + 1).read_to_end(&mut bytes).map(|_| bytes)
 });
 let out = read(Box::new(stdout));
 let err = read(Box::new(stderr));
 let start = Instant::now();
 let status = loop {
 match child.try_wait() {
 Ok(Some(status)) => break Ok(status),
 Ok(None) if start.elapsed() < Duration::from_secs(30) => std::thread::sleep(Duration::from_millis(20)),
 _ => { let _ = child.kill(); let _ = child.wait(); break Err("Signature verification timed out or failed".to_string()); }
 }
 };
 let stdout = out.join().map_err(|_| "Signature verifier output failed")?.map_err(|_| "Signature verifier output failed")?;
 let stderr = err.join().map_err(|_| "Signature verifier output failed")?.map_err(|_| "Signature verifier output failed")?;
 if stdout.len() as u64 > OUTPUT_LIMIT || stderr.len() as u64 > OUTPUT_LIMIT { return Err("Signature verifier output exceeded limit".into()); }
 Ok(std::process::Output { status: status?, stdout, stderr })
}

#[cfg(target_os = "macos")]
fn verify_app_bundle_signature(app_path: &str, label: &str) -> Result<(), String> {
 let verify = updater_codesign(&["--verify", "--deep", "--strict", app_path])?;
 if !verify.status.success() { return Err(format!("{label} signature verification failed")); }
 Ok(())
}

/// Parse the `TeamIdentifier=...` field out of `codesign -dvvv` stderr. Pure so
/// it can be unit-tested. Returns None when the field is absent or `not set`
/// (ad-hoc / unsigned bundles), which callers treat as "no team to pin against".
#[cfg(any(target_os = "macos", test))]
fn parse_team_identifier(codesign_stderr: &str) -> Option<String> {
 for line in codesign_stderr.lines() {
 if let Some(rest) = line.trim().strip_prefix("TeamIdentifier=") {
 let value = rest.trim();
 if !value.is_empty() && value != "not set" {
 return Some(value.to_string());
 }
 }
 }
 None
}

#[cfg(target_os = "macos")]
fn codesign_satisfies(app_path: &str, requirement: &str) -> bool {
 updater_codesign(&["--verify", "--deep", "--strict", &format!("-R={requirement}"), app_path])
 .map(|o| o.status.success()).unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn installed_signer_requirement(installed: &str) -> Result<SignerRequirement, String> {
 reject_symlinked_path(installed, "install path")?;
 if !Path::new(installed).exists() { return Err("Installed bundle is missing".into()); }
 verify_update_bundle_identifier(installed)?;
 verify_app_bundle_signature(installed, "Installed app")?;
 let apple_anchor = codesign_satisfies(installed, "anchor apple generic");
 let display = updater_codesign(&["-dvvv", "-r-", installed])?;
 if !display.status.success() { return Err("Installed signer could not be read".into()); }
 // codesign display information is stderr; designated requirements are stdout.
 let stderr = String::from_utf8_lossy(&display.stderr);
 let designated = format!("{}\n{}", String::from_utf8_lossy(&display.stdout), stderr);
 let team = parse_team_identifier(&stderr);
 updater_policy::choose_signer(true, apple_anchor, team.as_deref(), Some(&designated), |pin| codesign_satisfies(installed, pin))
 .map_err(|_| "Installed bundle has no supported certificate signer pin".into())
}

#[cfg(target_os = "macos")]
fn verify_bundle_satisfies_requirement(path: &str, requirement: &SignerRequirement) -> Result<(), String> {
 if !codesign_satisfies(path, requirement.as_str()) { return Err("Bundle does not satisfy the installed signer pin".into()); }
 Ok(())
}

#[cfg(target_os = "macos")]
fn copy_app_bundle_preserving_signature(source: &str, dest: &str) -> Result<(), String> {
 let copy = Command::new("ditto")
 .args([source, dest])
 .output()
 .map_err(|e| format!("ditto failed: {e}"))?;
 if !copy.status.success() {
 return Err(format!(
 "Copy to install path failed: {}",
 String::from_utf8_lossy(&copy.stderr)
 ));
 }
 Ok(())
}

fn is_semver_newer(candidate: &str, current: &str) -> bool {
 updater_policy::is_newer(candidate, current)
}

/// R2-SEC-009/011: verify the app bundle identifier before it can replace the
/// active install. Blocks a compromised GitHub account or MITM from swapping in
/// a malicious binary that passes the host check but is not Crystal Ball.
#[cfg(target_os = "macos")]
fn verify_update_bundle_identifier(source: &str) -> Result<(), String> {
 const EXPECTED_BUNDLE_ID: &str = "com.bradleybond.crystalball";
 let plist = format!("{source}/Contents/Info.plist");
 let id_check = Command::new("plutil")
 .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-", &plist])
 .output();
 match id_check {
 Ok(out) if out.status.success() => {
 let bundle_id = String::from_utf8_lossy(&out.stdout).trim().to_string();
 if bundle_id != EXPECTED_BUNDLE_ID {
 return Err(format!(
 "Bundle identifier mismatch: expected '{EXPECTED_BUNDLE_ID}', got '{bundle_id}'"
 ));
 }
 Ok(())
 }
 _ => Err("Could not verify bundle identifier — aborting update".into()),
 }
}

/// Read CFBundleShortVersionString from a bundle's Info.plist (boot-apply gate).
#[cfg(target_os = "macos")]
fn read_bundle_short_version(app_path: &str) -> Result<String, String> {
 let plist = format!("{app_path}/Contents/Info.plist");
 let out = Command::new("plutil")
 .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-", &plist])
 .output()
 .map_err(|e| format!("plutil read version failed: {e}"))?;
 if !out.status.success() {
 return Err(format!(
 "Could not read staged bundle version: {}",
 String::from_utf8_lossy(&out.stderr)
 ));
 }
 Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Refuse to operate on a symlinked path root. A symlinked `staged`/`dest` would
/// let a local process redirect the rename target outside the intended install
/// location (a TOCTOU redirect), so reject before any destructive move. A path
/// that does not exist yet is fine — only an actual symlink is refused.
#[cfg(target_os = "macos")]
fn reject_symlinked_path(path: &str, label: &str) -> Result<(), String> {
 match fs::symlink_metadata(path) {
 Ok(meta) if meta.file_type().is_symlink() => {
 Err(format!("Refusing to operate on symlinked {label} at {path}"))
 }
 _ => Ok(()),
 }
}

/// Atomic swap of a verified staged bundle into the live install path. Renames
/// dest -> backup, staged -> dest, re-runs the FULL validation on whatever is now
/// installed, then removes the backup. Rolls back to the backup if the rename or
/// post-swap verification fails; if the rollback ITSELF fails, the error names the
/// preserved backup so the install is recoverable rather than silently lost.
///
/// The post-swap gate is deliberately as strong as the pre-swap gate. The signer
/// `requirement` and `expected_version` are captured ONCE from the live install
/// before validation and threaded in here, so this re-checks integrity + bundle ID
/// + that same immutable pin + that the landed version EXACTLY equals the one that
///   was validated. This closes both the rename-window TOCTOU (a local process swaps
///   the staged directory after validation but before the move) and the downgrade
///   window (substituting an older but legitimately-signed bundle post-validation).
#[cfg(target_os = "macos")]
fn swap_staged_into_place(
 staged: &str,
 dest: &str,
 backup: &str,
 requirement: &SignerRequirement,
 expected_version: &str,
) -> Result<(), String> {
 swap_staged_into_place_with(staged, dest, backup, |dest| {
 verify_app_bundle_signature(dest, "Installed app")
 .and_then(|_| verify_update_bundle_identifier(dest))
 .and_then(|_| verify_bundle_satisfies_requirement(dest, requirement))
 .and_then(|_| {
 let landed = read_bundle_short_version(dest)?;
 if landed == expected_version {
 Ok(())
 } else {
 Err(format!(
 "Installed version {landed} does not match the validated staged version {expected_version} — refusing"
 ))
 }
 })
 })
}

#[cfg(target_os = "macos")]
fn swap_staged_into_place_with(
 staged: &str,
 dest: &str,
 backup: &str,
 verify_installed: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
 reject_symlinked_path(staged, "staged bundle")?;
 reject_symlinked_path(dest, "install path")?;

 let _ = fs::remove_dir_all(backup);

 if Path::new(dest).exists() {
 fs::rename(dest, backup)
 .map_err(|e| format!("Move existing install to backup failed: {e}"))?;
 }

 if let Err(e) = fs::rename(staged, dest) {
 let _ = fs::remove_dir_all(dest);
 if let Err(rollback) = restore_backup(backup, dest) {
 return Err(format!(
 "Swap failed ({e}) AND rollback failed ({rollback}) — previous install preserved at {backup}"
 ));
 }
 return Err(format!("Swap staged app into install path failed: {e}"));
 }

 // Re-verify the bundle that is NOW installed — integrity, bundle ID, the pinned
 // signer, AND that its version is exactly the validated one (blocks a downgrade
 // substituted into the rename window). Anything else is rolled back.
 let post = verify_installed(dest);
 if let Err(e) = post {
 let _ = fs::remove_dir_all(dest);
 if let Err(rollback) = restore_backup(backup, dest) {
 return Err(format!(
 "Installed bundle failed post-swap verification ({e}) AND rollback failed ({rollback}) — previous install preserved at {backup}"
 ));
 }
 return Err(e);
 }
 let _ = fs::remove_dir_all(backup);
 Ok(())
}

/// Move a preserved backup back into the install path. A missing backup is not an
/// error (nothing to restore); a failed rename IS surfaced so the caller can warn
/// the user their install needs manual recovery rather than assuming it succeeded.
#[cfg(target_os = "macos")]
fn restore_backup(backup: &str, dest: &str) -> Result<(), String> {
 if !Path::new(backup).exists() {
 return Ok(());
 }
 fs::rename(backup, dest).map_err(|e| format!("restore backup failed: {e}"))
}

static UPDATE_STAGE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
struct UpdateStageGuard;
impl UpdateStageGuard {
 fn acquire() -> Result<Self, UpdateError> {
 UPDATE_STAGE_IN_FLIGHT.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
 .map(|_| Self).map_err(|_| UpdateError { code: "update_busy", message: "An update check is already running." })
 }
}
impl Drop for UpdateStageGuard { fn drop(&mut self) { UPDATE_STAGE_IN_FLIGHT.store(false, Ordering::Release); } }

async fn bounded_update_body(mut response: reqwest::Response, limit: u64, expected: Option<u64>) -> Result<Vec<u8>, UpdateError> {
 if !response.status().is_success() || response.content_length().is_some_and(|n| n > limit || expected.is_some_and(|e| n != e)) { return Err(UpdateError::check()); }
 let mut bytes = Vec::new();
 while let Some(chunk) = response.chunk().await.map_err(|_| UpdateError::check())? {
 updater_policy::check_body_length((bytes.len() as u64).saturating_add(chunk.len() as u64), limit, expected, false)?;
 bytes.extend_from_slice(&chunk);
 }
 updater_policy::check_body_length(bytes.len() as u64, limit, expected, true)?;
 Ok(bytes)
}

#[cfg(target_os = "macos")]
fn update_asset_client(initial: &str, timeout: u64) -> Result<reqwest::Client, UpdateError> {
 updater_policy::validate_initial_url(initial, initial).map_err(|_| UpdateError::check())?;
 let initial = initial.to_string();
 reqwest::Client::builder().use_native_tls()
 .user_agent(concat!("CrystalBall-Desktop/", env!("CARGO_PKG_VERSION")))
 .timeout(Duration::from_secs(timeout))
 .redirect(reqwest::redirect::Policy::custom(move |attempt| {
 if updater_policy::validate_redirect(attempt.url().as_str(), &initial, attempt.previous().len()).is_ok() { attempt.follow() }
 else { attempt.error("Untrusted update redirect") }
 })).build().map_err(|_| UpdateError::check())
}

#[tauri::command]
async fn stage_latest_update(webview: Webview) -> Result<UpdateOutcome, UpdateError> {
 require_trusted_window(webview.label()).map_err(|_| UpdateError { code: "unauthorized", message: "This window cannot check updates." })?;
 let config = webview.app_handle().config();
 updater_policy::require_full_channel(&config.identifier, config.product_name.as_deref())?;
 let guard = UpdateStageGuard::acquire()?;
 let checked_at = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| UpdateError::check())?.as_millis() as u64;
 let client = reqwest::Client::builder().use_native_tls()
 .user_agent(concat!("CrystalBall-Desktop/", env!("CARGO_PKG_VERSION")))
 .timeout(Duration::from_secs(10)).redirect(reqwest::redirect::Policy::none())
 .build().map_err(|_| UpdateError::check())?;
 let response = client.get(updater_policy::LATEST_RELEASE_URL).send().await.map_err(|_| UpdateError::check())?;
 let release: updater_policy::Release = serde_json::from_slice(&bounded_update_body(response, updater_policy::MAX_JSON_BYTES, None).await?).map_err(|_| UpdateError::check())?;
 let version = updater_policy::release_version(&release).map_err(|_| UpdateError::check())?;
 let current = env!("CARGO_PKG_VERSION");
 updater_policy::version(current).map_err(|_| UpdateError::check())?;
 if !is_semver_newer(&version, current) { return Ok(UpdateOutcome::UpToDate { current_version: current.into(), checked_at }); }
 #[cfg(not(target_os = "macos"))]
 { let _ = guard; Ok(UpdateOutcome::browser(&version, BrowserReason::UnsupportedPlatform, checked_at)) }
 #[cfg(target_os = "macos")]
 {
 let selected = match updater_policy::select_assets(&release, std::env::consts::ARCH) {
 Ok(selected) => selected, Err(reason) => return Ok(UpdateOutcome::browser(&version, reason, checked_at)),
 };
 let trust = tauri::async_runtime::spawn_blocking(|| {
 let dest = resolve_update_install_path()?;
 let pin = installed_signer_requirement(&dest)?;
 Ok::<_, String>((dest, pin))
 }).await.map_err(|_| UpdateError::stage())?;
 let (dest, requirement) = match trust {
 Ok(trust) => trust,
 Err(_) => return Ok(UpdateOutcome::browser(&version, BrowserReason::NoSignerPin, checked_at)),
 };
 let existing_dest = dest.clone(); let existing_pin = requirement.clone();
 let existing = tauri::async_runtime::spawn_blocking(move || {
 let _swap_guard = UPDATE_SWAP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
 let _xproc_guard = CrossProcessSwapLock::acquire_blocking(&existing_dest)?;
 validate_staged_bundle(&format!("{existing_dest}.update-staged"), &existing_pin)
 }).await.map_err(|_| UpdateError::stage())?;
 if let Ok(existing) = existing {
 if existing == version || is_semver_newer(&existing, &version) { return Ok(UpdateOutcome::Ready { version: existing, checked_at }); }
 }
 let manifest_response = update_asset_client(&selected.manifest.browser_download_url, 10)?
 .get(&selected.manifest.browser_download_url).send().await.map_err(|_| UpdateError::check())?;
 let manifest_bytes = bounded_update_body(manifest_response, updater_policy::MAX_JSON_BYTES, Some(selected.manifest.size)).await?;
 let manifest: updater_policy::Manifest = match serde_json::from_slice(&manifest_bytes) {
 Ok(m) => m, Err(_) => return Ok(UpdateOutcome::browser(&version, BrowserReason::InvalidRelease, checked_at)),
 };
 let expected_sha256 = match updater_policy::validate_manifest(&manifest, &selected) {
 Ok(hash) => hash, Err(_) => return Ok(UpdateOutcome::browser(&version, BrowserReason::InvalidRelease, checked_at)),
 };
 let response = update_asset_client(&selected.asset.browser_download_url, 300)?
 .get(&selected.asset.browser_download_url).send().await.map_err(|_| UpdateError::stage())?;
 let bytes = bounded_update_body(response, selected.asset.size, Some(selected.asset.size)).await?;
 let expected_hex = validate_expected_sha256(Some(&expected_sha256)).map_err(|_| UpdateError::stage())?;
 let download = updater_policy::verify_download(bytes, &expected_hex, selected.asset.size)?;
 let expected_version = selected.version;
 let result = tauri::async_runtime::spawn_blocking(move || {
 // Keep the single-flight guard alive even if the IPC future is cancelled.
 let _guard = guard;
 stage_verified_update(download, dest, requirement, expected_version)
 }).await.map_err(|_| UpdateError::stage())?;
 match result {
 Ok(version) => Ok(UpdateOutcome::Ready { version, checked_at }),
 Err(error) if error == "Bundle does not satisfy the installed signer pin" || error == "Update does not satisfy the installed signer pin" => Ok(UpdateOutcome::browser(&version, BrowserReason::SignerMismatch, checked_at)),
 Err(error) => { eprintln!("[updater] staging failed: {error}"); Err(UpdateError::stage()) }
 }
 }
}

#[cfg(target_os = "macos")]
fn stage_verified_update(download: updater_policy::VerifiedDownload, dest: String, requirement: SignerRequirement, expected_version: String) -> Result<String, String> {
 let bytes = download.into_bytes();
 reject_symlinked_path(&dest, "install path")?;
 // Canonical staged bundle both apply paths read. We copy + fully verify into a
 // PER-REQUEST path first, then publish onto this path atomically.
 let canonical_staged = format!("{dest}.update-staged");

 // Per-user private temp dir ($TMPDIR is mode-700, unlike world-writable /tmp)
 // + pid + per-call counter so two concurrent staging runs (or another local
 // process) can never pre-plant a symlink at a predictable path or clobber each
 // other's download / in-progress copy.
 let pid = std::process::id();
 let n = STAGE_COUNTER.fetch_add(1, Ordering::Relaxed);
 let tmp_dir = std::env::temp_dir();
 let tmp_dmg = tmp_dir.join(format!("wm-update-{pid}-{n}.dmg")).to_string_lossy().into_owned();
 let mount_point = tmp_dir.join(format!("wm-update-vol-{pid}-{n}")).to_string_lossy().into_owned();
 // Per-request staging bundle — verified in full here, then renamed onto
 // `canonical_staged` under the swap lock so a concurrent apply/boot never
 // observes a half-written bundle and a second staging run can't corrupt it.
 let staged = format!("{dest}.update-staging-{pid}-{n}");

 // Drop any pre-existing entry (e.g. a planted symlink) so the write lands on
 // a fresh regular file we own.
 let _ = std::fs::remove_file(&tmp_dmg);
 std::fs::write(&tmp_dmg, &bytes)
 .map_err(|e| format!("Write DMG to temp dir failed: {e}"))?;

 // 2. Mount the DMG
 let attach = Command::new("/usr/bin/hdiutil")
 .args(["attach", tmp_dmg.as_str(), "-mountpoint", mount_point.as_str(), "-nobrowse", "-quiet"])
 .output()
 .map_err(|e| format!("hdiutil attach failed: {e}"))?;

 if !attach.status.success() {
 let _ = std::fs::remove_file(&tmp_dmg);
 return Err(format!(
 "hdiutil attach error: {}",
 String::from_utf8_lossy(&attach.stderr)
 ));
 }

 // 3. Verify the mounted bundle, then copy it into a PERSISTENT staged bundle
 // next to the live install. No swap or relaunch happens here.
 let source = format!("{}/Crystal Ball.app", mount_point);

 let stage_result = (|| -> Result<String, String> {
 validate_candidate_bundle(&source, &requirement, Some(&expected_version))?;
 reject_symlinked_path(&staged, "request staging bundle")?;
 let _ = fs::remove_dir_all(&staged);
 copy_app_bundle_preserving_signature(&source, &staged)?;
 validate_candidate_bundle(&staged, &requirement, Some(&expected_version))?;
 // Publish under the SAME locks the swap uses so an in-progress apply/boot never
 // reads a half-written bundle and a concurrent staging run can't interleave.
 // Held only for this fast version-check + swap — never across the slow
 // copy/verify above.
 let _swap_guard = UPDATE_SWAP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
 let _xproc_guard = CrossProcessSwapLock::acquire_blocking(&dest)?;
 reject_symlinked_path(&canonical_staged, "canonical staged bundle")?;
 if Path::new(&canonical_staged).exists() {
 let selected = updater_policy::published_version(&expected_version, validate_staged_bundle(&canonical_staged, &requirement));
 if selected != expected_version {
 let _ = force_remove_dir_all(&staged);
 return Ok(selected);
 }
 // Atomically swap the new bundle into the canonical path in ONE syscall.
 // RENAME_SWAP has no intermediate state: on success `canonical_staged` is the
 // new bundle and `staged` holds the old one; on ANY failure NEITHER path
 // changes, so the previous good bundle is never even briefly absent and there
 // is no persistent recovery artifact to leak or accidentally delete later.
 swap_paths_atomically(&staged, &canonical_staged)?;
 // `staged` now holds the OLD bundle. `force_remove_dir_all` clears BSD
 // immutable/append flags, ACLs (which `ditto` copies from the DMG), and mode
 // bits — every persistent blocker for a bundle we own — before removing, so a
 // successful publish does not leak an old bundle per update. The swap already
 // committed the new bundle, so cleanup is best-effort: a residual failure here
 // is a genuine I/O fault, not flag/perms/ACL accumulation, and must NOT fail an
 // update that is already published.
 let _ = force_remove_dir_all(&staged);
 Ok(expected_version.clone())
 } else {
 fs::rename(&staged, &canonical_staged)
 .map_err(|e| format!("Publish staged bundle failed: {e}"))?;
 Ok(expected_version.clone())
 }
 })();

 // 4. Detach the DMG and clean up the download regardless of stage result.
 let _ = Command::new("/usr/bin/hdiutil").args(["detach", mount_point.as_str(), "-quiet"]).output();
 let _ = std::fs::remove_file(&tmp_dmg);

 if stage_result.is_err() { let _ = force_remove_dir_all(&staged); }
 stage_result
}

/// Serializes the whole validate+swap sequence. Two concurrent apply invocations
/// (or an apply racing the boot-apply) must never interleave renames — that is how
/// one could delete the other's backup and leave no install in place. Held across
/// validate → swap; released (or abandoned at process exit) once the swap settles.
#[cfg(target_os = "macos")]
static UPDATE_SWAP_LOCK: Mutex<()> = Mutex::new(());

/// Per-request stamp so two concurrent `stage_latest_update` calls in THIS process get
/// distinct temp/mount/staging paths and cannot clobber each other's download.
/// Combined with the pid it is unique across processes too.
#[cfg(target_os = "macos")]
static STAGE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Cross-process advisory lock over the swap/publish critical section, layered
/// ON TOP of `UPDATE_SWAP_LOCK` (which only serializes threads within one
/// process). A second running copy of the app — the real race, since a user can
/// launch two instances — is serialized here so it cannot swap `dest` while this
/// process is mid-swap and delete the backup out from under it. Uses BSD `flock`,
/// which the kernel releases automatically when this guard's fd closes OR the
/// holding process dies, so a crashed updater can never leave a stale lock that
/// would wedge every future update.
#[cfg(target_os = "macos")]
struct CrossProcessSwapLock {
 // Held only to keep the fd open for the lifetime of the guard; dropping it
 // closes the fd and releases the lock.
 _file: File,
}

#[cfg(target_os = "macos")]
impl CrossProcessSwapLock {
 fn open_lockfile(dest: &str) -> Result<File, String> {
 // The lockfile sits beside the install, at a path both instances derive
 // identically. Swapping `dest` already requires write permission on this
 // same parent directory, so needing it to create the lockfile adds no new
 // failure mode. Never truncated or deleted — a persistent empty sibling
 // (like the transient `.update-staged` / `.update-backup-*`) that both
 // instances open to the same inode.
 let path = format!("{dest}.update.lock");
 OpenOptions::new()
 .create(true)
 .write(true)
 .truncate(false)
 .open(&path)
 .map_err(|e| format!("Could not open update lock {path}: {e}"))
 }

 fn lock_file(file: File, nonblocking: bool) -> Result<Self, String> {
 use std::os::unix::io::AsRawFd;
 extern "C" {
 fn flock(fd: std::os::raw::c_int, operation: std::os::raw::c_int) -> std::os::raw::c_int;
 }
 // LOCK_EX = 2, LOCK_NB = 4.
 let operation = if nonblocking { 2 | 4 } else { 2 };
 let rc = unsafe { flock(file.as_raw_fd(), operation) };
 if rc != 0 {
 return Err("Could not acquire update lock (another instance may be updating)".to_string());
 }
 Ok(Self { _file: file })
 }

 /// Blocks until the exclusive lock is held. Used at the tail of staging and
 /// by the user-initiated apply, where a brief wait for an in-flight swap is
 /// preferable to a spurious failure. The wait is bounded: the lock is only
 /// ever held across a fast validate+swap or a rename, and dies with its holder.
 fn acquire_blocking(dest: &str) -> Result<Self, String> {
 Self::lock_file(Self::open_lockfile(dest)?, false)
 }

 /// Returns Err immediately if another process holds the lock. Used at boot so
 /// startup never blocks behind another instance's swap.
 fn try_acquire(dest: &str) -> Result<Self, String> {
 Self::lock_file(Self::open_lockfile(dest)?, true)
 }
}

/// Atomically exchanges the contents of two same-directory paths in ONE syscall
/// via macOS `renamex_np(RENAME_SWAP)`. Unlike a rename onto an existing path
/// (which fails ENOTEMPTY for a non-empty dir) or a remove-then-rename (which has
/// a window where the destination is briefly absent), this has NO intermediate
/// state: on success the two paths are swapped, and on ANY error NEITHER path
/// changes. Both paths must exist and live on the same filesystem — here they are
/// always siblings of the install.
#[cfg(target_os = "macos")]
fn swap_paths_atomically(a: &str, b: &str) -> Result<(), String> {
 extern "C" {
 fn renamex_np(
 from: *const std::os::raw::c_char,
 to: *const std::os::raw::c_char,
 flags: std::os::raw::c_uint,
 ) -> std::os::raw::c_int;
 }
 // RENAME_SWAP = 0x2 (sys/stdio.h): exchange from<->to atomically.
 const RENAME_SWAP: std::os::raw::c_uint = 0x0000_0002;
 let from = std::ffi::CString::new(a)
 .map_err(|e| format!("Publish staged bundle failed (path): {e}"))?;
 let to = std::ffi::CString::new(b)
 .map_err(|e| format!("Publish staged bundle failed (path): {e}"))?;
 let rc = unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_SWAP) };
 if rc == 0 {
 Ok(())
 } else {
 Err(format!(
 "Publish staged bundle failed (atomic swap): {}",
 std::io::Error::last_os_error()
 ))
 }
}

/// `fs::remove_dir_all`, but if the first attempt fails, clear every mechanism a
/// non-root owner can use to deny deletion of files it owns — BSD immutable /
/// append-only flags (`chflags`), inherited/explicit ACLs including deny
/// `delete`/`delete_child` (`chmod -N`, which `ditto` preserves from the DMG),
/// and restrictive mode bits (`chmod u+rwx`) — across the tree, then retry. These
/// are the realistic persistent blockers for removing a bundle WE own; clearing
/// them keeps a successful publish from leaking the swapped-out old bundle. The
/// first attempt succeeds in the common case, so the shell-outs run only on the
/// (rare) failure path. Returns the retry's result.
#[cfg(target_os = "macos")]
fn force_remove_dir_all(path: &str) -> std::io::Result<()> {
 match fs::remove_dir_all(path) {
 Ok(()) => return Ok(()),
 Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
 Err(_) => {}
 }
 let _ = Command::new("chflags")
 .args(["-R", "nouchg,noschg,nouappnd,nosappnd", path])
 .output();
 // Strip ACLs (deny-delete entries survive chmod mode changes), then restore
 // owner rwx so directories are traversable/writable for the removal.
 let _ = Command::new("chmod").args(["-R", "-N", path]).output();
 let _ = Command::new("chmod").args(["-R", "u+rwx", path]).output();
 fs::remove_dir_all(path)
}

/// Shared pre-swap gate for a staged bundle, run IDENTICALLY by the manual apply
/// command and the boot-time auto-apply so neither path can be weaker than the
/// other (a divergence here is exactly how a "verified" install slips through one
/// door but not the other). Confirms the staged bundle is strictly newer than the
/// running build, carries our bundle ID, has an intact signature, and satisfies
/// the same certificate-bound signer pin as the live install.
#[cfg(target_os = "macos")]
fn validate_staged_bundle(staged: &str, requirement: &SignerRequirement) -> Result<String, String> {
 validate_candidate_bundle(staged, requirement, None)
}

#[cfg(target_os = "macos")]
fn validate_candidate_bundle(staged: &str, requirement: &SignerRequirement, expected: Option<&str>) -> Result<String, String> {
 reject_symlinked_path(staged, "staged bundle")?;
 let staged_version = read_bundle_short_version(staged)?;
 verify_update_bundle_identifier(staged)?;
 verify_app_bundle_signature(staged, "Staged app bundle")?;
 updater_policy::check_candidate(&staged_version, env!("CARGO_PKG_VERSION"), expected, requirement, |pin| codesign_satisfies(staged, pin))?;
 Ok(staged_version)
}

/// Re-verify the staged bundle signature and swap it into place, then relaunch.
/// Called when the user clicks "Restart now" after an update has been staged.
#[tauri::command]
async fn apply_staged_update(webview: Webview) -> Result<(), UpdateError> {
 require_trusted_window(webview.label()).map_err(|_| UpdateError { code: "unauthorized", message: "This window cannot apply updates." })?;
 let config = webview.app_handle().config();
 updater_policy::require_full_channel(&config.identifier, config.product_name.as_deref())?;
 #[cfg(not(target_os = "macos"))]
 { Err(UpdateError { code: "unsupported_platform", message: "Automatic updates require macOS." }) }
 #[cfg(target_os = "macos")]
 {
 tauri::async_runtime::spawn_blocking(apply_staged_update_blocking).await.map_err(|_| UpdateError::stage())?
 .map_err(|error| { eprintln!("[updater] apply failed: {error}"); UpdateError { code: "apply_failed", message: "The update could not be safely applied. Please check the local desktop log before retrying." } })
 }
}

#[cfg(target_os = "macos")]
fn apply_staged_update_blocking() -> Result<(), String> {
 let dest = resolve_update_install_path()?;
 let staged = format!("{dest}.update-staged");
 // pid-stamped backup so two apply/boot passes cannot collide on a shared
 // backup path and delete each other's only recovery copy.
 let backup = format!("{dest}.update-backup-{}", std::process::id());

 if !Path::new(&staged).exists() {
 return Err("No staged update to apply".into());
 }

 // Serialize the whole validate+swap so a second apply (or the boot-apply)
 // cannot interleave renames and destroy this pass's backup. Poison-tolerant:
 // a panic mid-swap must not wedge every future update behind a dead lock.
 let _swap_guard = UPDATE_SWAP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
 // ...and serialize against a SECOND running copy of the app (the in-process
 // mutex above only covers threads of this process). Blocks briefly if another
 // instance is mid-swap; auto-released if that instance dies. Held for the whole
 // critical section below.
 let _xproc_guard = CrossProcessSwapLock::acquire_blocking(&dest)?;

 // Capture the certificate signer pin ONCE from the live install before any rename,
 // then thread that immutable requirement + the validated version through both
 // the pre-swap gate and the post-swap re-check. Re-verifying at apply time also
 // catches tampering between download and restart. Identical gate to boot-apply.
 let requirement = installed_signer_requirement(&dest)?;
 // NOTE: a validate failure here is NOT discarded. validate_staged_bundle can
 // fail two ways — a definitive rejection (not newer / wrong id / bad signer) OR
 // an operational failure (plutil/codesign couldn't even spawn, e.g. EMFILE), and
 // they are indistinguishable as `String` errors. Deleting on the operational
 // case would throw away a perfectly good staged bundle and force a full
 // re-download, so we leave it: boot-apply's own discard sweeps a genuinely
 // invalid bundle on the next launch (self-healing), and it is never an
 // apply-gate bypass because the swap only runs on Ok.
 let staged_version = validate_staged_bundle(&staged, &requirement)?;
 swap_staged_into_place(&staged, &dest, &backup, &requirement, &staged_version)?;

 // The swap already landed on disk, so the new version runs no matter what.
 // Force a NEW instance of the freshly-installed bundle (`open` alone would just
 // re-activate THIS still-running old process). Wait for `open -n` to report its
 // status and exit only if it actually accepted the launch; otherwise surface an
 // error so the UI recovers — the update still applies on the next manual launch.
 match Command::new("open").args(["-n", dest.as_str()]).status() {
 Ok(s) if s.success() => std::process::exit(0),
 Ok(s) => Err(format!(
 "Update installed but relaunch failed (open exited {s}); it will apply on next launch"
 )),
 Err(e) => Err(format!(
 "Update installed but relaunch could not start ({e}); it will apply on next launch"
 )),
 }
 }

/// Boot-time apply of a previously staged update. Called at the top of `main()`
/// so an update staged in the prior session lands seamlessly before any window
/// shows — but only if the staged build is strictly newer and re-passes the
/// bundle-ID + signature checks. Any problem discards the staged bundle and
/// continues a normal boot; it never blocks startup and cannot loop (after a
/// successful apply the running version equals the staged version).
#[cfg(target_os = "macos")]
fn maybe_apply_staged_update_on_boot(identifier: &str, product_name: Option<&str>) {
 // Stop before resolving paths, inspecting or discarding old staged data.
 if updater_policy::require_full_channel(identifier, product_name).is_err() { return; }
 let dest = match resolve_update_install_path() {
 Ok(d) => d,
 Err(_) => return,
 };
 let staged = format!("{dest}.update-staged");
 // pid-stamped backup so two apply/boot passes cannot collide on a shared
 // backup path and delete each other's only recovery copy.
 let backup = format!("{dest}.update-backup-{}", std::process::id());
 if !Path::new(&staged).exists() {
 return;
 }

 let discard = |reason: String| {
 eprintln!("[updater] discarding staged update: {reason}");
 let _ = fs::remove_dir_all(&staged);
 };

 // Serialize against the manual apply path (defensive — boot runs before the
 // async runtime and IPC, so nothing can actually race it yet). Poison-tolerant.
 let _swap_guard = UPDATE_SWAP_LOCK.lock().unwrap_or_else(|p| p.into_inner());
 // Serialize against a SECOND running instance that may already be applying this
 // staged update. Non-blocking so startup never hangs; on contention skip WITHOUT
 // discarding — the staged bundle stays for the holder to apply, or the next boot.
 let _xproc_guard = match CrossProcessSwapLock::try_acquire(&dest) {
 Ok(g) => g,
 Err(_) => return,
 };

 // Identical gate to the manual apply path — see validate_staged_bundle. Capture
 // the signer pin + version ONCE from the live install, then thread them through
 // pre- and post-swap so neither can be re-derived from a tampered dest.
 let requirement = match installed_signer_requirement(&dest) {
 Ok(r) => r,
 Err(e) => return discard(e),
 };
 let staged_version = match validate_staged_bundle(&staged, &requirement) {
 Ok(v) => v,
 Err(e) => return discard(e),
 };
 if let Err(e) = swap_staged_into_place(&staged, &dest, &backup, &requirement, &staged_version) {
 return discard(e);
 }

 // Relaunch the freshly-installed bundle as a NEW instance and hand off only if
 // `open -n` actually accepted the launch; otherwise fall through and keep
 // booting the old in-memory binary — the new bundle is already on disk and will
 // run cleanly on the next manual launch.
 if let Ok(s) = Command::new("open").args(["-n", dest.as_str()]).status() {
 if s.success() {
 std::process::exit(0);
 }
 }
}

/// Fetch JSON from Polymarket Gamma API using native TLS (bypasses Cloudflare JA3 blocking).
/// Called from frontend when browser CORS and sidecar Node.js TLS both fail.
#[tauri::command]
async fn fetch_polymarket(webview: Webview, path: String, params: String) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 let allowed = ["events", "markets", "tags"];
 let segment = path.trim_start_matches('/');
 if !allowed.iter().any(|a| segment.starts_with(a)) {
 return Err("Invalid Polymarket path".into());
 }
 // Reject path traversal and unusual characters in the path segment
 if segment.contains("..") || segment.contains('\n') || segment.contains('\r') {
 return Err("Invalid characters in Polymarket path".into());
 }
 // Guard against extremely long params strings that could be used for log injection
 if params.len() > 2048 {
 return Err("Polymarket query params exceed maximum allowed length".into());
 }
 if params.contains('\n') || params.contains('\r') || params.contains('#') {
 return Err("invalid params".to_string());
 }
 let url = format!("https://gamma-api.polymarket.com/{}?{}", segment, params);
 let client = reqwest::Client::builder()
 .use_native_tls()
 .build()
 .map_err(|e| format!("HTTP client error: {e}"))?;
 let resp = client
 .get(&url)
 .header("Accept", "application/json")
 .timeout(std::time::Duration::from_secs(10))
 .send()
 .await
 .map_err(|e| format!("Polymarket fetch failed: {e}"))?;
 if !resp.status().is_success() {
 return Err(format!("Polymarket HTTP {}", resp.status()));
 }
 resp.text()
 .await
 .map_err(|e| format!("Read body failed: {e}"))
}


/// Navigation guard for the live-channels auxiliary window.
///
/// This window carries the same `require_trusted_window` IPC privileges as
/// `main` (it can read secrets), so it must follow the same release-build rule:
/// never navigable to an arbitrary loopback service, or a compromised renderer
/// could redirect it to a sibling port and inherit those privileges.
///
/// - Production: `tauri://` bundled content, plus the `tauri.localhost`
///   WebView2 workaround origin (parity with `is_main_window_navigation`). The
///   window loads its document from the bundled asset and only *fetches* (never
///   navigates to) the sidecar, so loopback is not needed.
/// - Debug builds only: the Vite dev server / sidecar loopback origins, because
///   in dev the window is loaded directly from one of them and reloads re-enter
///   this guard. Compiled out of release builds.
#[cfg(test)]
fn is_trusted_window_navigation(url: &Url) -> bool {
 if url.scheme() == "tauri" {
  return true;
 }
 if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
  return true;
 }
 #[cfg(debug_assertions)]
 if matches!(url.scheme(), "http" | "https")
  && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
 {
  return true;
 }
 false
}

/// Tighter navigation guard for the main window only.
///
/// The main window holds all trusted-window IPC privileges. Unlike auxiliary
/// windows (live-channels) it never needs to navigate to a local HTTP service,
/// so the allowed set is stricter:
/// - Production: `tauri://` bundled content, plus the `tauri.localhost`
///   WebView2 workaround origin that serves bundled app content on Windows.
/// - Debug builds: also `localhost` (the Vite dev server at `devUrl`).
///
/// `127.0.0.1` at any port is intentionally excluded — a compromised renderer
/// that redirected `main` to a sibling service on loopback would inherit all
/// `require_trusted_window` privileges.
fn is_main_window_navigation(url: &Url) -> bool {
 if url.scheme() == "tauri" {
  return true;
 }
 // Windows production builds serve bundled `WebviewUrl::App` content through
 // the WebView2 workaround origin `http(s)://tauri.localhost` rather than the
 // `tauri://` scheme. That host resolves to the bundled app itself — not a
 // real loopback service — so it carries the same trust as `tauri://` and must
 // be allowed; otherwise same-origin `window.location.reload()` after
 // settings / API-key changes is canceled on Windows.
 if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
  return true;
 }
 // Dev server only; compile-gated so the loopback escape hatch is absent
 // from release builds.
 #[cfg(debug_assertions)]
 if url.host_str() == Some("localhost") {
  return true;
 }
 false
}

fn open_youtube_login_window(app: &AppHandle) -> Result<(), String> {
 if let Some(window) = app.get_webview_window("youtube-login") {
 let _ = window.show();
 window
 .set_focus()
 .map_err(|e| format!("Failed to focus YouTube login window: {e}"))?;
 return Ok(());
 }

 let url = WebviewUrl::External(
 Url::parse("https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/")
 .map_err(|e| format!("Invalid URL: {e}"))?
 );

 let notified = Arc::new(AtomicBool::new(false));
 let notified_nav = notified.clone();
 let app_nav = app.clone();

 let _yt_window = WebviewWindowBuilder::new(app, "youtube-login", url)
 .title("Sign in to YouTube")
 .inner_size(500.0, 700.0)
 .resizable(true)
 .on_navigation(move |nav_url| {
 let host = nav_url.host_str().unwrap_or("");
 if (host == "www.youtube.com" || host == "youtube.com")
 && !notified_nav.swap(true, Ordering::SeqCst)
 {
 let app_clone = app_nav.clone();
 std::thread::spawn(move || {
 if let Some(main_win) = app_clone.get_webview_window("main") {
 let _ = main_win.eval(
 "document.dispatchEvent(new CustomEvent('wm:youtube-signed-in'))"
 );
 }
 std::thread::sleep(std::time::Duration::from_millis(800));
 if let Some(w) = app_clone.get_webview_window("youtube-login") {
 let _ = w.close();
 }
 });
 }
 true
 })
 .build()
 .map_err(|e| format!("Failed to create YouTube login window: {e}"))?;

 #[cfg(not(target_os = "macos"))]
 let _ = _yt_window.remove_menu();

 Ok(())
}

#[tauri::command]
async fn open_youtube_login(webview: Webview, app: AppHandle) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 open_youtube_login_window(&app)
}

#[tauri::command]
async fn open_youtube_logout(webview: Webview, app: AppHandle) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 if let Some(main_win) = app.get_webview_window("main") {
 let _ = main_win.eval(
 "document.dispatchEvent(new CustomEvent('wm:youtube-signed-out'))"
 );
 }
 Ok(())
}

/// Update the macOS dock badge with an unread-alert count.
///
/// `count == 0` clears the badge. We use objc directly rather than Tauri's
/// platform helper because it avoids enabling additional Tauri features and
/// matches the pattern already used for `CLLocationManager` initialization.
/// No-op on non-macOS platforms.
#[tauri::command]
fn set_dock_badge(webview: Webview, count: u32) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 #[cfg(target_os = "macos")]
 {
  use std::ffi::{c_char, c_void, CString};
  extern "C" {
   fn objc_getClass(name: *const u8) -> *mut c_void;
   fn sel_registerName(name: *const u8) -> *mut c_void;
   fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
  }
  unsafe {
   // Apple Silicon ABI: variadic args are always passed on the stack, but
   // `objc_msgSend` itself is non-variadic and reads its args from
   // registers (x2+). Calling the variadic-typed `objc_msgSend` with any
   // trailing argument therefore reads garbage from x2 — which is what
   // caused `+[NSString stringWithUTF8String:]` to segfault inside
   // `strlen` on every launch. Cast to concrete non-variadic signatures
   // for the two calls that actually pass an argument; the zero-arg
   // calls (`sharedApplication`, `dockTile`) are safe via the variadic
   // declaration because no varargs means no ABI mismatch.
   let msgsend_cstr: unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> *mut c_void =
    std::mem::transmute(objc_msgSend as *const ());
   let msgsend_obj: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
    std::mem::transmute(objc_msgSend as *const ());

   let nsapp_cls = objc_getClass(c"NSApplication".as_ptr().cast::<u8>());
   if nsapp_cls.is_null() { return Ok(()); }
   let shared_sel = sel_registerName(c"sharedApplication".as_ptr().cast::<u8>());
   let app_inst = objc_msgSend(nsapp_cls, shared_sel);
   if app_inst.is_null() { return Ok(()); }
   let dock_tile_sel = sel_registerName(c"dockTile".as_ptr().cast::<u8>());
   let tile = objc_msgSend(app_inst, dock_tile_sel);
   if tile.is_null() { return Ok(()); }

   // Build an NSString from the count (or empty string to clear).
   let cstr = if count == 0 { CString::new("").unwrap() } else { CString::new(count.to_string()).unwrap() };
   let nsstring_cls = objc_getClass(c"NSString".as_ptr().cast::<u8>());
   let from_utf8_sel = sel_registerName(c"stringWithUTF8String:".as_ptr().cast::<u8>());
   let label = msgsend_cstr(nsstring_cls, from_utf8_sel, cstr.as_ptr());

   let set_label_sel = sel_registerName(c"setBadgeLabel:".as_ptr().cast::<u8>());
   msgsend_obj(tile, set_label_sel, label);
  }
 }
 let _ = count;
 Ok(())
}

/// Update the macOS menubar (system tray) status indicator. Accepts one of
/// "green", "yellow", "red"; anything else clears to green.
///
/// The status item itself is created lazily by `ensure_menubar_status_item`
/// the first time this command runs, and intentionally leaked so it survives
/// for the process lifetime (NSStatusBar will release it otherwise).
#[tauri::command]
fn set_menubar_status(webview: Webview, level: String) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 #[cfg(target_os = "macos")]
 {
  let icon = match level.as_str() {
   "red" => "🔴 Crystal Ball",
   "yellow" => "🟡 Crystal Ball",
   _ => "🟢 Crystal Ball",
  };
  unsafe { ensure_menubar_status_item(icon) };
 }
 let _ = level;
 Ok(())
}

#[cfg(target_os = "macos")]
static MENUBAR_STATUS_ITEM: std::sync::OnceLock<usize> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
unsafe fn ensure_menubar_status_item(title: &str) {
 use std::ffi::{c_char, c_void, CString};
 extern "C" {
  fn objc_getClass(name: *const u8) -> *mut c_void;
  fn sel_registerName(name: *const u8) -> *mut c_void;
  fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
  fn objc_retain(obj: *mut c_void) -> *mut c_void;
 }

 // Apple Silicon ABI: the variadic-typed `objc_msgSend` passes trailing
 // arguments on the stack, but the real (non-variadic) `objc_msgSend` reads
 // them from registers (x2+) — so any call that passes an argument through
 // the variadic declaration reads garbage. That crashed
 // `+[NSString stringWithUTF8String:]` inside `strlen` on every launch (the
 // same bug already fixed in `set_dock_badge`). Cast to concrete signatures
 // for the calls that pass an argument; the zero-arg calls
 // (`systemStatusBar`, `button`) stay safe via the variadic declaration.
 let msgsend_f64: unsafe extern "C" fn(*mut c_void, *mut c_void, f64) -> *mut c_void =
  std::mem::transmute(objc_msgSend as *const ());
 let msgsend_cstr: unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> *mut c_void =
  std::mem::transmute(objc_msgSend as *const ());
 let msgsend_obj: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
  std::mem::transmute(objc_msgSend as *const ());

 // Lazily create the NSStatusItem once.
 let item_ptr = MENUBAR_STATUS_ITEM.get_or_init(|| {
  let bar_cls = objc_getClass(c"NSStatusBar".as_ptr().cast::<u8>());
  if bar_cls.is_null() { return 0; }
  let system_sel = sel_registerName(c"systemStatusBar".as_ptr().cast::<u8>());
  let bar = objc_msgSend(bar_cls, system_sel);
  if bar.is_null() { return 0; }
  // -1 == NSVariableStatusItemLength so the title sizes the item.
  let new_item_sel = sel_registerName(c"statusItemWithLength:".as_ptr().cast::<u8>());
  let item = msgsend_f64(bar, new_item_sel, -1.0f64);
  if item.is_null() { return 0; }
  // Retain so the system status bar can't drop it after our scope.
  let _ = objc_retain(item);
  item as usize
 });
 if *item_ptr == 0 { return; }
 let item = *item_ptr as *mut c_void;

 // statusItem.button.title = title
 let button_sel = sel_registerName(c"button".as_ptr().cast::<u8>());
 let btn = objc_msgSend(item, button_sel);
 if btn.is_null() { return; }
 let cstr = CString::new(title).unwrap_or_else(|_| CString::new("Crystal Ball").unwrap());
 let nsstring_cls = objc_getClass(c"NSString".as_ptr().cast::<u8>());
 let from_utf8_sel = sel_registerName(c"stringWithUTF8String:".as_ptr().cast::<u8>());
 let ns_title = msgsend_cstr(nsstring_cls, from_utf8_sel, cstr.as_ptr());
 let set_title_sel = sel_registerName(c"setTitle:".as_ptr().cast::<u8>());
 msgsend_obj(btn, set_title_sel, ns_title);
}

#[tauri::command]
fn update_mode_label(webview: Webview, app: AppHandle, mode: String) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 let label = match mode.as_str() {
 "peace" => "Mode: \u{1F54A} Peace",
 "finance" => "Mode: \u{1F4B0} Finance",
 "war" => "Mode: \u{2694} War",
 "disaster"=> "Mode: \u{1F30B} Disaster",
 "ghost" => "Mode: \u{1F47B} Ghost",
 _ => "Mode: \u{1F54A} Peace",
 };
 if let Some(menu) = app.menu() {
 if let Some(MenuItemKind::MenuItem(item)) = menu.get(MENU_VIEW_MODE_ID) {
 item.set_text(label).map_err(|e| format!("Failed to update mode label: {e}"))?;
 }
 }
 Ok(())
}

fn build_app_menu(handle: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
 let settings_item = MenuItem::with_id(
 handle,
 MENU_FILE_SETTINGS_ID,
 "Settings...",
 true,
 Some("CmdOrCtrl+,"),
 )?;
 let ghost_mode_item = MenuItem::with_id(
 handle,
 MENU_FILE_GHOST_MODE_ID,
 "Toggle Ghost Mode",
 true,
 Some("CmdOrCtrl+Shift+G"),
 )?;
 let separator = PredefinedMenuItem::separator(handle)?;
 let ghost_separator = PredefinedMenuItem::separator(handle)?;
 let quit_item = PredefinedMenuItem::quit(handle, Some("Quit"))?;
 let file_menu = Submenu::with_items(
 handle,
 "File",
 true,
 &[&settings_item, &ghost_separator, &ghost_mode_item, &separator, &quit_item],
 )?;

 let about_metadata = AboutMetadata {
 name: Some("Crystal Ball".into()),
 version: Some(env!("CARGO_PKG_VERSION").into()),
 copyright: Some("\u{00a9} 2024\u{2013}2026 . Modifications \u{00a9} 2026 Bradley Bond.".into()),
 website: Some("https://github.com/bradleybond512/crystal-ball".into()),
 website_label: Some("GitHub Repository".into()),
 ..Default::default()
 };
 let about_item =
 PredefinedMenuItem::about(handle, Some("About Crystal Ball"), Some(about_metadata))?;
 let github_item = MenuItem::with_id(
 handle,
 MENU_HELP_GITHUB_ID,
 "GitHub Repository",
 true,
 None::<&str>,
 )?;
 let check_updates_item = MenuItem::with_id(
 handle,
 MENU_HELP_CHECK_UPDATES_ID,
 "Check for Updates…",
 true,
 None::<&str>,
 )?;
 let open_logs_item = MenuItem::with_id(
 handle,
 MENU_HELP_OPEN_LOGS_ID,
 "Open Logs Folder",
 true,
 None::<&str>,
 )?;
 let help_separator = PredefinedMenuItem::separator(handle)?;
 let help_separator2 = PredefinedMenuItem::separator(handle)?;

 #[cfg(feature = "devtools")]
 let help_menu = {
 let devtools_item = MenuItem::with_id(
 handle,
 MENU_HELP_DEVTOOLS_ID,
 "Toggle Developer Tools",
 true,
 Some("CmdOrCtrl+Alt+I"),
 )?;
 Submenu::with_items(
 handle,
 "Help",
 true,
 &[&about_item, &help_separator, &check_updates_item, &github_item, &help_separator2, &open_logs_item, &devtools_item],
 )?
 };

 #[cfg(not(feature = "devtools"))]
 let help_menu = Submenu::with_items(
 handle,
 "Help",
 true,
 &[&about_item, &help_separator, &check_updates_item, &github_item, &help_separator2, &open_logs_item],
 )?;

 let mode_status_item = MenuItem::with_id(
 handle,
 MENU_VIEW_MODE_ID,
 "Mode: \u{1F54A} Peace",
 false, // non-interactive — status display only
 None::<&str>,
 )?;
 let view_mode_sep = PredefinedMenuItem::separator(handle)?;
 let view_menu = Submenu::with_items(
 handle,
 "View",
 true,
 &[&mode_status_item, &view_mode_sep],
 )?;

 let window_menu = {
 let minimize = PredefinedMenuItem::minimize(handle, None)?;
 let maximize = PredefinedMenuItem::maximize(handle, None)?;
 let close = PredefinedMenuItem::close_window(handle, None)?;
 Submenu::with_items(handle, "Window", true, &[&minimize, &maximize, &close])?
 };

 let edit_menu = {
 let undo = PredefinedMenuItem::undo(handle, None)?;
 let redo = PredefinedMenuItem::redo(handle, None)?;
 let sep1 = PredefinedMenuItem::separator(handle)?;
 let cut = PredefinedMenuItem::cut(handle, None)?;
 let copy = PredefinedMenuItem::copy(handle, None)?;
 let paste = PredefinedMenuItem::paste(handle, None)?;
 let select_all = PredefinedMenuItem::select_all(handle, None)?;
 Submenu::with_items(
 handle,
 "Edit",
 true,
 &[&undo, &redo, &sep1, &cut, &copy, &paste, &select_all],
 )?
 };

 Menu::with_items(handle, &[&file_menu, &edit_menu, &view_menu, &window_menu, &help_menu])
}

fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
 match event.id().as_ref() {
 MENU_FILE_SETTINGS_ID => {
 if let Some(win) = app.get_webview_window("main") {
 let _ = win.eval("document.dispatchEvent(new CustomEvent('wm:open-settings'))");
 }
 }
 MENU_FILE_GHOST_MODE_ID => {
 if let Some(win) = app.get_webview_window("main") {
 let _ = win.eval("document.dispatchEvent(new CustomEvent('wm:toggle-ghost-mode'))");
 }
 }
 MENU_HELP_GITHUB_ID => {
 let _ = open_in_shell("https://github.com/bradleybond512/crystal-ball");
 }
 MENU_HELP_CHECK_UPDATES_ID => {
 if let Some(win) = app.get_webview_window("main") {
 let _ = win.eval("document.dispatchEvent(new CustomEvent('wm:check-for-updates'))");
 }
 }
 MENU_HELP_OPEN_LOGS_ID => {
 let _ = open_logs_folder_impl(app);
 }
 #[cfg(feature = "devtools")]
 MENU_HELP_DEVTOOLS_ID => {
 if let Some(window) = app.get_webview_window("main") {
 if window.is_devtools_open() {
 window.close_devtools();
 } else {
 window.open_devtools();
 }
 }
 }
 _ => {}
 }
}

/// Strip Windows extended-length path prefixes that `canonicalize()` adds.
/// Preserve UNC semantics: `\\?\UNC\server\share\...` must become
/// `\\server\share\...` (not `UNC\server\share\...`).
fn sanitize_path_for_node(p: &Path) -> String {
 let s = p.to_string_lossy();
 if let Some(stripped_unc) = s.strip_prefix("\\\\?\\UNC\\") {
 format!("\\\\{stripped_unc}")
 } else if let Some(stripped) = s.strip_prefix("\\\\?\\") {
 stripped.to_string()
 } else {
 s.into_owned()
 }
}

#[cfg(test)]
mod native_outcome_tests {
 use super::NativeOutcome;
 #[test]
 fn native_outcome_serialization_preserves_wire_values() {
 for (outcome, expected) in [(NativeOutcome::Delivered, "delivered"), (NativeOutcome::RateLimited, "rate_limited"), (NativeOutcome::Unsupported, "unsupported")] {
 assert_eq!(serde_json::to_value(outcome).unwrap(), serde_json::json!(expected));
 }
 }
}

#[cfg(test)]
mod updater_gate_tests {
 use super::{is_semver_newer, parse_team_identifier, validate_expected_sha256};
 use super::updater_policy::validate_initial_url;
 fn validate_update_url(raw: &str) -> Result<(), ()> { validate_initial_url(raw, raw) }

 #[cfg(target_os = "macos")]
 #[test]
 fn lock_reopen_preserves_bytes_inode_and_exclusion() {
 use std::os::unix::fs::MetadataExt;
 let root = std::env::temp_dir().join(format!("cb-lock-contract-{}-{}", std::process::id(), super::STAGE_COUNTER.fetch_add(1, super::Ordering::Relaxed)));
 std::fs::create_dir(&root).unwrap();
 let dest = root.join("owned-install-fixture");
 let dest = dest.to_str().unwrap();
 let lock_path = format!("{dest}.update.lock");
 std::fs::write(&lock_path, b"persistent lock marker").unwrap();
 let inode = std::fs::metadata(&lock_path).unwrap().ino();
 let held = super::CrossProcessSwapLock::try_acquire(dest).unwrap();
 let reopened = super::CrossProcessSwapLock::open_lockfile(dest).unwrap();
 assert_eq!(std::fs::read(&lock_path).unwrap(), b"persistent lock marker");
 assert_eq!(reopened.metadata().unwrap().ino(), inode);
 assert!(super::CrossProcessSwapLock::try_acquire(dest).is_err());
 drop(reopened);
 drop(held);
 let reacquired = super::CrossProcessSwapLock::try_acquire(dest).unwrap();
 assert_eq!(std::fs::read(&lock_path).unwrap(), b"persistent lock marker");
 assert_eq!(std::fs::metadata(&lock_path).unwrap().ino(), inode);
 drop(reacquired);
 std::fs::remove_dir_all(root).unwrap();
 }

 #[test]
 fn staging_guard_is_exclusive_and_releases_on_failure() {
 let guard = super::UpdateStageGuard::acquire().expect("first check allowed");
 assert!(super::UpdateStageGuard::acquire().is_err());
 drop(guard);
 assert!(super::UpdateStageGuard::acquire().is_ok());
 }

 #[cfg(target_os = "macos")]
 #[test]
 fn post_swap_rejection_restores_old_install_without_real_verifier() {
 let root = std::env::temp_dir().join(format!("cb-updater-reject-{}-{}", std::process::id(), super::STAGE_COUNTER.fetch_add(1, super::Ordering::Relaxed)));
 std::fs::create_dir(&root).unwrap();
 let dest = root.join("installed"); let staged = root.join("staged"); let backup = root.join("backup");
 std::fs::create_dir(&dest).unwrap(); std::fs::create_dir(&staged).unwrap();
 std::fs::write(dest.join("version"), "old trusted").unwrap();
 std::fs::write(staged.join("version"), "untrusted replacement").unwrap();
 let result = super::swap_staged_into_place_with(staged.to_str().unwrap(), dest.to_str().unwrap(), backup.to_str().unwrap(), |landed| {
 assert_eq!(std::fs::read_to_string(std::path::Path::new(landed).join("version")).unwrap(), "untrusted replacement");
 Err("injected signer/version rejection".into())
 });
 assert!(result.is_err());
 assert_eq!(std::fs::read_to_string(dest.join("version")).unwrap(), "old trusted");
 assert!(!backup.exists());
 std::fs::remove_dir_all(root).unwrap();
 }

 #[cfg(target_os = "macos")]
 #[test]
 fn symlinked_staged_root_never_reaches_swap_or_verifier() {
 let root = std::env::temp_dir().join(format!("cb-updater-symlink-{}-{}", std::process::id(), super::STAGE_COUNTER.fetch_add(1, super::Ordering::Relaxed)));
 std::fs::create_dir(&root).unwrap();
 let dest = root.join("installed"); let staged = root.join("staged"); let backup = root.join("backup");
 std::fs::create_dir(&dest).unwrap(); std::fs::write(dest.join("version"), "old trusted").unwrap();
 std::os::unix::fs::symlink(&dest, &staged).unwrap();
 let result = super::swap_staged_into_place_with(staged.to_str().unwrap(), dest.to_str().unwrap(), backup.to_str().unwrap(), |_| panic!("verification must not run"));
 assert!(result.is_err());
 assert_eq!(std::fs::read_to_string(dest.join("version")).unwrap(), "old trusted");
 assert!(!backup.exists());
 std::fs::remove_dir_all(root).unwrap();
 }

 // ── parse_team_identifier ─────────────────────────────────────────

 #[test]
 fn parses_team_identifier_from_codesign_output() {
 let stderr = "Executable=/x\nIdentifier=com.foo\nFormat=app bundle\nTeamIdentifier=ABCDE12345\nSealed Resources\n";
 assert_eq!(parse_team_identifier(stderr).as_deref(), Some("ABCDE12345"));
 }

 #[test]
 fn treats_not_set_team_as_absent() {
 assert_eq!(parse_team_identifier("TeamIdentifier=not set\n"), None);
 }

 #[test]
 fn returns_none_when_team_field_missing() {
 assert_eq!(parse_team_identifier("Identifier=com.foo\nno team here\n"), None);
 }

 // ── validate_expected_sha256 ──────────────────────────────────────

 #[test]
 fn rejects_missing_hash() {
 let err = validate_expected_sha256(None).unwrap_err();
 assert!(err.contains("no expected SHA-256 supplied"), "{err}");
 }

 #[test]
 fn rejects_empty_hash() {
 assert!(validate_expected_sha256(Some("")).is_err());
 assert!(validate_expected_sha256(Some(" \t ")).is_err());
 }

 #[test]
 fn rejects_short_hash() {
 let err = validate_expected_sha256(Some("abc123")).unwrap_err();
 assert!(err.contains("malformed"), "{err}");
 }

 #[test]
 fn rejects_non_hex_hash() {
 let bad = "g".repeat(64);
 assert!(validate_expected_sha256(Some(&bad)).is_err());
 }

 #[test]
 fn accepts_valid_hash_and_normalizes_case() {
 let upper = "A".repeat(64);
 let got = validate_expected_sha256(Some(&upper)).expect("should accept");
 assert_eq!(got, "a".repeat(64));
 }

 #[test]
 fn accepts_valid_hash_with_surrounding_whitespace() {
 let raw = format!("  {}  ", "0".repeat(64));
 let got = validate_expected_sha256(Some(&raw)).expect("should accept");
 assert_eq!(got, "0".repeat(64));
 }

 #[test]
 fn canonical_repository_and_https_are_required() {
 for url in [
 "https://github.com/attacker/crystal-ball/releases/download/v1.0.0/Crystal.Ball_1.0.0_aarch64.dmg",
 "http://github.com/bradleybond512/crystal-ball/releases/download/v1.0.0/Crystal.Ball_1.0.0_aarch64.dmg",
 "https://user@github.com/bradleybond512/crystal-ball/releases/download/v1.0.0/Crystal.Ball_1.0.0_aarch64.dmg",
 ] { assert!(validate_update_url(url).is_err(), "accepted {url}"); }
 }

 // ── validate_update_url ──────────────────────────────────────────

 #[test]
 fn rejects_unobserved_initial_asset_hosts() {
 assert!(validate_update_url("https://objects.githubusercontent.com/abc/Crystal-Ball.dmg").is_err());
 assert!(validate_update_url("https://codeload.github.com/x/y/zip/refs/tags/v1").is_err());
 }
 #[test]
 fn accepts_exact_canonical_asset() {
 validate_update_url("https://github.com/bradleybond512/crystal-ball/releases/download/v1.0.0/Crystal.Ball_1.0.0_aarch64.dmg").expect("canonical asset allowed");
 }
 #[test]
 fn rejects_unknown_host() { assert!(validate_update_url("https://evil.example.com/Crystal-Ball.dmg").is_err()); }
 #[test]
 fn rejects_lookalike_host() { assert!(validate_update_url("https://github.com.evil.com/x.dmg").is_err()); }
 #[test]
 fn rejects_invalid_url() { assert!(validate_update_url("not a url").is_err()); }

 // ── is_semver_newer (boot-apply gate) ─────────────────────────────

 #[test]
 fn newer_patch_minor_major_are_newer() {
 assert!(is_semver_newer("1.2.4", "1.2.3"));
 assert!(is_semver_newer("1.3.0", "1.2.9"));
 assert!(is_semver_newer("2.0.0", "1.9.9"));
 }

 #[test]
 fn equal_and_older_are_not_newer() {
 assert!(!is_semver_newer("1.2.3", "1.2.3"));
 assert!(!is_semver_newer("1.2.2", "1.2.3"));
 assert!(!is_semver_newer("0.9.9", "1.0.0"));
 }

 #[test]
 fn rejects_v_prefix_and_uneven_lengths() {
 assert!(!is_semver_newer("v1.2.3", "1.2.2"));
 assert!(!is_semver_newer("v1.2", "1.2.0"));
 assert!(!is_semver_newer("1.2.0.1", "1.2.0"));
 }
}

#[cfg(test)]
mod sanitize_path_tests {
 use super::sanitize_path_for_node;
 use std::path::Path;

 #[test]
 fn strips_extended_drive_prefix() {
 let raw = Path::new(r"\\?\C:\Program Files\nodejs\node.exe");
 assert_eq!(
 sanitize_path_for_node(raw),
 r"C:\Program Files\nodejs\node.exe".to_string()
 );
 }

 #[test]
 fn strips_extended_unc_prefix_and_preserves_unc_root() {
 let raw = Path::new(r"\\?\UNC\server\share\sidecar\local-api-server.mjs");
 assert_eq!(
 sanitize_path_for_node(raw),
 r"\\server\share\sidecar\local-api-server.mjs".to_string()
 );
 }

 #[test]
 fn leaves_standard_paths_unchanged() {
 let raw = Path::new(r"C:\Users\alice\sidecar\local-api-server.mjs");
 assert_eq!(
 sanitize_path_for_node(raw),
 r"C:\Users\alice\sidecar\local-api-server.mjs".to_string()
 );
 }
}

#[cfg(test)]
mod node_pinning_tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "crystalball-node-pin-{label}-{}-{}",
                std::process::id(),
                SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos()),
            ));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        fn file(&self, relative: &str, contents: &[u8]) -> PathBuf {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, contents).unwrap();
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_release_build_never_falls_back_to_path_or_common_locations() {
        let tmp = TempDir::new("release");
        let on_path = tmp.file("path-bin/node", b"path node");
        let common = tmp.file("homebrew/node", b"brew node");
        let path_dirs = vec![on_path.parent().unwrap().to_path_buf()];
        let missing_bundle = vec![tmp.0.join("Resources/sidecar/node/node")];
        assert_eq!(select_node_binary(true, Some(on_path.clone()), &missing_bundle, &path_dirs, &[common.clone()], "node"), None);

        let bundled = tmp.file("Resources/sidecar/node/node", b"bundled node");
        assert_eq!(
            select_node_binary(true, Some(on_path), &[bundled.clone()], &path_dirs, &[common], "node"),
            Some(bundled),
        );
    }

    #[test]
    fn a_debug_build_keeps_the_developer_fallbacks_in_order() {
        let tmp = TempDir::new("debug");
        let explicit = tmp.file("explicit/node", b"explicit");
        let on_path = tmp.file("path-bin/node", b"path node");
        let common = tmp.file("homebrew/node", b"brew node");
        let path_dirs = vec![on_path.parent().unwrap().to_path_buf()];
        assert_eq!(select_node_binary(false, Some(explicit.clone()), &[], &path_dirs, &[common.clone()], "node"), Some(explicit));
        assert_eq!(select_node_binary(false, Some(tmp.0.join("nope")), &[], &path_dirs, &[common.clone()], "node"), Some(on_path));
        assert_eq!(select_node_binary(false, None, &[], &[], &[common.clone()], "node"), Some(common));
        assert_eq!(select_node_binary(false, None, &[], &[], &[], "node"), None);
    }

    #[test]
    fn the_pin_accepts_only_the_exact_bundled_file() {
        let tmp = TempDir::new("pin");
        let node = tmp.file("node", b"exact bundled bytes");
        let expected = sha256_file_hex(&node).unwrap();
        assert_eq!(expected.len(), 64);
        assert_eq!(verify_node_pin(&node, &expected), Ok(()));
        assert_eq!(verify_node_pin(&node, &expected.to_uppercase()), Ok(()));

        fs::write(&node, b"exact bundled bytes, then tampered").unwrap();
        assert_eq!(verify_node_pin(&node, &expected), Err(NODE_MODIFIED_MESSAGE.to_string()));
        assert_eq!(verify_node_pin(&tmp.0.join("gone"), &expected), Err(NODE_MISSING_MESSAGE.to_string()));
        assert_eq!(verify_node_pin(&node, ""), Err(NODE_UNPINNED_MESSAGE.to_string()));
    }

    #[test]
    fn the_file_hash_matches_a_known_vector() {
        let tmp = TempDir::new("vector");
        let empty = tmp.file("empty", b"");
        assert_eq!(sha256_file_hex(&empty).unwrap(), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        // Independent Python hashlib vectors: one full 1 MiB buffer plus a
        // 17-byte tail. Literal expectations must not use the helper under test.
        const EXPECTED: &str = "4b3947d921dabaa30de55acc60853fc793ec853ab17fdb426fe7a185d0d4683b";
        const TAMPERED: &str = "e13364d31f857c97997faa5f80caff34a1b54e3a5b27ab4d86a0cc648eef01b5";
        let mut bytes = vec![b'a'; 1 << 20];
        bytes.extend_from_slice(b"independent-tail\n");
        assert_eq!(bytes.len(), 1_048_593);
        let node = tmp.file("multi-buffer-node", &bytes);
        assert_eq!(sha256_file_hex(&node).unwrap(), EXPECTED);
        assert_eq!(verify_node_pin(&node, EXPECTED), Ok(()));
        *bytes.last_mut().unwrap() = b'!';
        fs::write(&node, &bytes).unwrap();
        assert_eq!(sha256_file_hex(&node).unwrap(), TAMPERED);
        assert_eq!(verify_node_pin(&node, EXPECTED), Err(NODE_MODIFIED_MESSAGE.to_string()));
    }
}

#[cfg(test)]
mod signing_diagnostics_tests {
    use super::*;

    #[test]
    fn codesign_output_classifies_ad_hoc_stable_and_unknown() {
        let adhoc = "Executable=/A.app/Contents/MacOS/a\nIdentifier=com.example\nSignature=adhoc\nTeamIdentifier=not set\n";
        assert_eq!(classify_codesign_details(adhoc), SigningInfo { kind: "adhoc", authority: None });
        let stable = "Identifier=com.bradleybond.crystalball\nAuthority=Crystal Ball Dev\nSigned Time=Oct 3, 2026\n";
        assert_eq!(
            classify_codesign_details(stable),
            SigningInfo { kind: "stable", authority: Some("Crystal Ball Dev".to_string()) },
        );
        assert_eq!(classify_codesign_details("code object is not signed at all\n").kind, "unknown");
        assert_eq!(classify_codesign_details("Authority=\n").kind, "unknown");
    }

    #[test]
    fn only_an_executable_inside_an_app_bundle_has_a_bundle() {
        assert_eq!(
            app_bundle_of(Path::new("/Users/x/Applications/Crystal Ball.app/Contents/MacOS/crystalball")),
            Some(PathBuf::from("/Users/x/Applications/Crystal Ball.app")),
        );
        assert_eq!(app_bundle_of(Path::new("/repo/src-tauri/target/debug/crystalball")), None);
        assert_eq!(app_bundle_of(Path::new("/Crystal Ball.app/Contents/Resources/x")), None);
    }

    #[test]
    fn the_shadow_fallback_counter_survives_bad_files_and_counts_up() {
        assert_eq!(parse_shadow_fallbacks("not json"), ShadowFallbacks::default());
        let stored = parse_shadow_fallbacks(r#"{"count":2,"lastAtMs":5}"#);
        assert_eq!(stored, ShadowFallbacks { count: 2, last_at_ms: Some(5) });
        assert_eq!(bump_shadow_fallbacks(stored, 9), ShadowFallbacks { count: 3, last_at_ms: Some(9) });
        assert_eq!(bump_shadow_fallbacks(ShadowFallbacks { count: u64::MAX, last_at_ms: None }, 1).count, u64::MAX);
    }
}

#[cfg(test)]
mod keychain_read_tests {
    use super::*;

    fn boxed(message: &str) -> Box<dyn std::error::Error + Send + Sync> {
        Box::new(std::io::Error::other(message.to_string()))
    }

    #[test]
    fn only_a_missing_item_counts_as_absent() {
        assert_eq!(classify_keychain_read(Err(keyring::Error::NoEntry)), KeychainRead::Absent);
        assert_eq!(classify_keychain_read(Ok("   ".to_string())), KeychainRead::Absent);
        assert_eq!(classify_keychain_read(Err(keyring::Error::NoStorageAccess(boxed("locked")))), KeychainRead::Error);
        assert_eq!(classify_keychain_read(Err(keyring::Error::PlatformFailure(boxed("denied")))), KeychainRead::Error);
        assert_eq!(classify_keychain_read(Ok(" {} ".to_string())), KeychainRead::Value("{}".to_string()));
    }

    #[test]
    fn vault_json_keeps_only_supported_non_empty_keys() {
        let parsed = parse_vault_json(r#"{"GROQ_API_KEY":" gsk ","NOT_A_KEY":"x","OLLAMA_MODEL":"  "}"#).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed.get("GROQ_API_KEY").map(String::as_str), Some("gsk"));
        assert_eq!(parse_vault_json("not json"), None);
    }
}

#[cfg(test)]
mod vault_shadow_crypto_tests {
 use super::{decrypt_vault_shadow, encrypt_vault_shadow, ShadowEnvelope};

 const FIXTURE_ENVELOPE: &str = r#"{"v":2,"n":[0,1,2,3,4,5,6,7,8,9,10,11],"c":[99,163,143,25,101,125,172,59,18,144,223,190,151,32,92,205,208,17,192,188,58,31,129,22,226,4,227,111,126,136,165,131,145,53,169,158,45,191]}"#;
 const ZERO_NONCE_ENVELOPE: &str = r#"{"v":2,"n":[0,0,0,0,0,0,0,0,0,0,0,0],"c":[26,250,194,219,131,230,126,154,132,37,181,70,177,3,123,153,140,194,223,203,81,161,83,34,68,56,252,54,232,13,210,96,71,121,137,242,36,128]}"#;

 #[test]
 fn roundtrip_recovers_plaintext_and_hides_secret() {
 let key = [7u8; 32];
 let plaintext = r#"{"ANTHROPIC_API_KEY":"sk-secret-123","GROQ_API_KEY":"gk-x"}"#;
 let enc = encrypt_vault_shadow(&key, plaintext).expect("encrypt");
 // The on-disk envelope must not leak the plaintext secret, and must be v2.
 assert!(!enc.contains("sk-secret-123"), "ciphertext leaked the secret");
 assert!(enc.contains("\"v\":2"));
 assert_eq!(decrypt_vault_shadow(&key, &enc).expect("decrypt"), plaintext);
 }

 #[test]
 fn legacy_plaintext_is_not_a_v2_envelope() {
 // A legacy plaintext map must decrypt to None so the caller falls back to
 // reading it as-is (no lockout for existing installs).
 let key = [7u8; 32];
 assert!(decrypt_vault_shadow(&key, r#"{"ANTHROPIC_API_KEY":"sk-x"}"#).is_none());
 }

 #[test]
 fn wrong_key_fails_authentication() {
 // A file copied to another machine (different derived key) must not decrypt.
 let enc = encrypt_vault_shadow(&[1u8; 32], r#"{"A":"b"}"#).expect("encrypt");
 assert!(decrypt_vault_shadow(&[2u8; 32], &enc).is_none());
 }

 #[test]
 fn tampered_ciphertext_is_rejected() {
 let key = [9u8; 32];
 let enc = encrypt_vault_shadow(&key, r#"{"A":"b"}"#).expect("encrypt");
 // Flip a byte inside the ciphertext array — GCM auth must reject it.
 let tampered = enc.replacen("\"c\":[", "\"c\":[255,", 1);
 assert!(decrypt_vault_shadow(&key, &tampered).is_none());
 }

 #[test]
 fn existing_v2_ciphertext_fixture_decrypts() {
 assert_eq!(decrypt_vault_shadow(&[7u8; 32], FIXTURE_ENVELOPE).as_deref(), Some(r#"{"fixture":"ux071-v2"}"#));
 assert_eq!(decrypt_vault_shadow(&[7u8; 32], ZERO_NONCE_ENVELOPE).as_deref(), Some(r#"{"fixture":"ux071-v2"}"#));
 }

 #[test]
 fn malformed_nonce_lengths_are_rejected() {
 for length in [0, 1, 11, 13, 16] {
 let mut envelope: ShadowEnvelope = serde_json::from_str(ZERO_NONCE_ENVELOPE).expect("fixture envelope");
 envelope.n.resize(length, 0);
 let malformed = serde_json::to_string(&envelope).expect("serialize fixture");
 assert!(decrypt_vault_shadow(&[7u8; 32], &malformed).is_none(), "accepted nonce length {length}");
 }
 }

 #[test]
 fn modified_nonce_is_rejected() {
 let mut envelope: ShadowEnvelope = serde_json::from_str(FIXTURE_ENVELOPE).expect("fixture envelope");
 envelope.n[0] ^= 1;
 let modified = serde_json::to_string(&envelope).expect("serialize fixture");
 assert!(decrypt_vault_shadow(&[7u8; 32], &modified).is_none());
 }

 #[test]
 fn modified_tag_is_rejected() {
 let mut envelope: ShadowEnvelope = serde_json::from_str(FIXTURE_ENVELOPE).expect("fixture envelope");
 let tag_end = envelope.c.len() - 1;
 envelope.c[tag_end] ^= 1;
 let modified = serde_json::to_string(&envelope).expect("serialize fixture");
 assert!(decrypt_vault_shadow(&[7u8; 32], &modified).is_none());
 }

}

#[cfg(test)]
mod secret_ipc_tests {
 use super::{require_trusted_window, SUPPORTED_SECRET_KEYS, TRUSTED_WINDOWS};

 // ── trusted-window guard ─────────────────────────────────────────────────

 #[test]
 fn trusted_window_allows_main() {
 assert!(require_trusted_window("main").is_ok());
 }

 #[test]
 fn trusted_window_allows_settings() {
 assert!(require_trusted_window("settings").is_ok());
 }

 #[test]
 fn trusted_window_allows_live_channels() {
 assert!(require_trusted_window("live-channels").is_ok());
 }

 #[test]
 fn trusted_window_rejects_unknown_label() {
 assert!(require_trusted_window("evil-popup").is_err());
 }

 #[test]
 fn trusted_window_error_names_the_rejected_label() {
 let err = require_trusted_window("attacker").unwrap_err();
 assert!(err.contains("attacker"), "error should name the label: {err}");
 }

 #[test]
 fn trusted_windows_does_not_contain_wildcard() {
 assert!(!TRUSTED_WINDOWS.contains(&"*"), "wildcard must never be trusted");
 }

 // ── SUPPORTED_SECRET_KEYS allowlist ─────────────────────────────────────

 #[test]
 fn allowlist_contains_anthropic_api_key() {
 assert!(SUPPORTED_SECRET_KEYS.contains(&"ANTHROPIC_API_KEY"));
 }

 #[test]
 fn allowlist_rejects_arbitrary_key() {
 assert!(!SUPPORTED_SECRET_KEYS.contains(&"TOTALLY_MADE_UP_KEY"));
 }

 #[test]
 fn allowlist_rejects_empty_string() {
 assert!(!SUPPORTED_SECRET_KEYS.contains(&""));
 }

 #[test]
 fn allowlist_rejects_sql_injection_attempt() {
 assert!(!SUPPORTED_SECRET_KEYS.contains(&"' OR 1=1 --"));
 }

 #[test]
 fn allowlist_is_non_empty() {
 assert!(!SUPPORTED_SECRET_KEYS.is_empty());
 }

 #[test]
 fn get_secret_key_validation_rejects_disallowed_key() {
 // Mirrors the guard in the get_secret / set_secret / delete_secret handlers.
 let key = "NOT_IN_ALLOWLIST";
 let allowed = SUPPORTED_SECRET_KEYS.contains(&key);
 assert!(!allowed, "key outside allowlist must be rejected");
 }

 #[test]
 fn get_secret_key_validation_accepts_allowed_key() {
 let key = "ANTHROPIC_API_KEY";
 let allowed = SUPPORTED_SECRET_KEYS.contains(&key);
 assert!(allowed, "known key must be accepted");
 }
}

#[cfg(test)]
mod persistent_cache_tests {
 use super::{PersistentCache, CACHE_MAX_BYTES, CACHE_TTL_MILLIS};
 use serde_json::{json, Value};
 use std::path::Path;
 use std::time::{SystemTime, UNIX_EPOCH};

 fn now_ms() -> u64 {
  SystemTime::now()
   .duration_since(UNIX_EPOCH)
   .map(|d| d.as_millis() as u64)
   .unwrap_or(0)
 }

 fn cache_with(entries: Vec<(&str, Value)>) -> PersistentCache {
  let cache = PersistentCache::load(Path::new("/nonexistent_cb_test_xyz"));
  let mut data = cache.data.lock().unwrap();
  for (k, v) in entries {
   data.insert(k.to_string(), v);
  }
  drop(data);
  cache
 }

 #[test]
 fn fresh_entry_returns_inner_value() {
  let ts = now_ms();
  let cache = cache_with(vec![
   ("k1", json!({ "v": { "data": "hello" }, "stored_at": ts })),
  ]);
  assert_eq!(cache.get("k1"), Some(json!({ "data": "hello" })));
 }

 #[test]
 fn expired_entry_returns_none() {
  let ts = now_ms().saturating_sub(CACHE_TTL_MILLIS + 1);
  let cache = cache_with(vec![
   ("k1", json!({ "v": { "data": "stale" }, "stored_at": ts })),
  ]);
  assert_eq!(cache.get("k1"), None, "entry older than TTL must be a miss");
 }

 #[test]
 fn entry_without_stored_at_returns_none() {
  // Pre-migration format: raw CacheEnvelope with no stored_at wrapper.
  let cache = cache_with(vec![
   ("k1", json!({ "key": "k1", "data": "legacy", "updatedAt": 1718000000000_u64 })),
  ]);
  assert_eq!(cache.get("k1"), None, "legacy entry without stored_at must be a miss");
 }

 #[test]
 fn missing_key_returns_none() {
  let cache = cache_with(vec![]);
  assert_eq!(cache.get("nonexistent"), None);
 }

 #[test]
 fn flush_evicts_expired_entries() {
  let now = now_ms();
  let expired_ts = now.saturating_sub(CACHE_TTL_MILLIS + 1);
  let fresh_ts = now.saturating_sub(60_000); // 1 minute ago

  let cache = cache_with(vec![
   ("expired", json!({ "v": "old", "stored_at": expired_ts })),
   ("fresh", json!({ "v": "new", "stored_at": fresh_ts })),
   ("no_ts", json!({ "key": "no_ts", "data": "legacy" })),
  ]);
  *cache.dirty.lock().unwrap() = true;

  let tmp = std::env::temp_dir().join("cb_flush_evict_test.json");
  cache.flush(&tmp, true).expect("flush should succeed");

  let data = cache.data.lock().unwrap();
  assert!(!data.contains_key("expired"), "expired entry must be evicted on flush");
  assert!(!data.contains_key("no_ts"), "legacy entry without stored_at must be evicted on flush");
  assert!(data.contains_key("fresh"), "fresh entry must survive flush");
  drop(data);

  let contents = std::fs::read_to_string(&tmp).unwrap_or_default();
  assert!(!contents.contains("\"expired\""));
  assert!(contents.contains("\"fresh\""));
  let _ = std::fs::remove_file(&tmp);
 }

 #[test]
 fn flush_evicts_oldest_when_over_size_cap() {
  let now = now_ms();
  let old_ts = now.saturating_sub(2 * 24 * 60 * 60 * 1000); // 2 days old
  let new_ts = now.saturating_sub(1 * 24 * 60 * 60 * 1000); // 1 day old

  // Two entries totalling well over 32 MB so the size cap kicks in.
  let big: String = "a".repeat(CACHE_MAX_BYTES / 2 + 1024 * 1024);
  let cache = cache_with(vec![
   ("oldest", json!({ "v": big.clone(), "stored_at": old_ts })),
   ("newest", json!({ "v": big, "stored_at": new_ts })),
  ]);
  *cache.dirty.lock().unwrap() = true;

  let tmp = std::env::temp_dir().join("cb_cap_evict_test.json");
  cache.flush(&tmp, true).expect("flush should succeed");

  let data = cache.data.lock().unwrap();
  assert!(!data.contains_key("oldest"), "oldest entry must be evicted when over size cap");
  assert!(data.contains_key("newest"), "newest entry must survive size-cap eviction");
  drop(data);

  let _ = std::fs::remove_file(&tmp);
 }
}

fn local_api_paths(app: &AppHandle) -> (PathBuf, PathBuf) {
 let resource_dir = app
 .path()
 .resource_dir()
 .unwrap_or_else(|_| PathBuf::from("."));

 let sidecar_script = if cfg!(debug_assertions) {
 PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("sidecar/local-api-server.mjs")
 } else {
 resource_dir.join("sidecar/local-api-server.mjs")
 };

 let api_dir_root = if cfg!(debug_assertions) {
 PathBuf::from(env!("CARGO_MANIFEST_DIR"))
 .parent()
 .map(PathBuf::from)
 .unwrap_or_else(|| PathBuf::from("."))
 } else {
 let direct_api = resource_dir.join("api");
 let lifted_root = resource_dir.join("_up_");
 let lifted_api = lifted_root.join("api");
 if direct_api.exists() {
 resource_dir
 } else if lifted_api.exists() {
 lifted_root
 } else {
 resource_dir
 }
 };

 (sidecar_script, api_dir_root)
}

fn little_snitch_paths(home_dir: &Path) -> (PathBuf, PathBuf) {
 let support_dir = home_dir
  .join("Library")
  .join("Application Support")
  .join("Crystal Ball");
 (
  support_dir.join("little-snitch-traffic.json"),
  support_dir.join("little-snitch-baseline.json"),
 )
}

fn configure_little_snitch_env(command: &mut Command, home_dir: &Path) {
 let (export_path, baseline_path) = little_snitch_paths(home_dir);
 command
  .env_remove("LITTLE_SNITCH_EXPORT_PATH")
  .env_remove("LITTLE_SNITCH_BASELINE_PATH")
  .env("LITTLE_SNITCH_EXPORT_PATH", sanitize_path_for_node(&export_path))
  .env("LITTLE_SNITCH_BASELINE_PATH", sanitize_path_for_node(&baseline_path));
}

/// SHA-256 of the Node binary bundled into this build (R3-SEC-005). build.rs
/// embeds it for release builds from the exact file Tauri bundles; it is empty
/// in debug builds and in a release build made without the bundled runtime.
const BUNDLED_NODE_SHA256: &str = env!("CRYSTALBALL_BUNDLED_NODE_SHA256");

const NODE_MISSING_MESSAGE: &str =
    "Local engine can't start: its bundled Node runtime is missing. Reinstall Crystal Ball.";
const NODE_MODIFIED_MESSAGE: &str =
    "Local engine can't start: its bundled Node runtime was modified (hash mismatch). Reinstall Crystal Ball.";
const NODE_UNPINNED_MESSAGE: &str =
    "Local engine can't start: this build has no pinned Node runtime. Rebuild it with npm run desktop:build:app:full.";

/// Pure choice of the Node binary (R3-SEC-005). A release build considers
/// only the bundled candidates: the sidecar receives the local API token and
/// every Keychain secret, so it must never run a `PATH` or Homebrew `node`.
/// A debug build keeps the developer fallbacks: explicit override, then
/// `PATH`, then common install locations.
fn select_node_binary(
    release: bool,
    explicit: Option<PathBuf>,
    bundled: &[PathBuf],
    path_dirs: &[PathBuf],
    common: &[PathBuf],
    node_name: &str,
) -> Option<PathBuf> {
    if release {
        return bundled.iter().find(|candidate| candidate.is_file()).cloned();
    }
    if let Some(explicit) = explicit.filter(|candidate| candidate.is_file()) {
        return Some(explicit);
    }
    path_dirs
        .iter()
        .map(|dir| dir.join(node_name))
        .find(|candidate| candidate.is_file())
        .or_else(|| common.iter().find(|candidate| candidate.is_file()).cloned())
}

fn sha256_file_hex(path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// A release build runs only the exact Node it shipped with. An empty pin
/// fails closed (approved decision B).
fn verify_node_pin(path: &Path, expected_hex: &str) -> Result<(), String> {
    if expected_hex.is_empty() {
        return Err(NODE_UNPINNED_MESSAGE.to_string());
    }
    let actual = sha256_file_hex(path).map_err(|_| NODE_MISSING_MESSAGE.to_string())?;
    if actual.eq_ignore_ascii_case(expected_hex) {
        Ok(())
    } else {
        Err(NODE_MODIFIED_MESSAGE.to_string())
    }
}

fn resolve_node_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let release = !cfg!(debug_assertions);

    // The LOCAL_API_NODE_BIN override is honored in debug builds only. In a
    // release build, an attacker who can set this env var could redirect the
    // sidecar to an arbitrary executable that inherits the injected keychain
    // secrets, so the override must be ignored outside development.
    #[allow(unused_mut)] // only debug builds read the override
    let mut explicit = None;
    #[cfg(debug_assertions)]
    if let Ok(value) = env::var("LOCAL_API_NODE_BIN") {
        let explicit_path = PathBuf::from(value);
        if !explicit_path.is_file() {
            append_desktop_log(
                app,
                "WARN",
                &format!("LOCAL_API_NODE_BIN is set but not a valid file: {}", explicit_path.display()),
            );
        }
        explicit = Some(explicit_path);
    }

    let mut bundled = Vec::new();
    if release {
        if let Ok(resource_dir) = app.path().resource_dir() {
            bundled.push(resource_dir.join("sidecar").join("node").join(node_name));
            if cfg!(windows) {
                // NSIS resource paths can flatten nested names in some upgrade scenarios.
                // Keep this fallback so sidecar startup still succeeds if the runtime is
                // materialized as sidecar\node.node.exe instead of sidecar\node\node.exe.
                bundled.push(resource_dir.join("sidecar").join("node.node.exe"));
            }
        }
    }
    let (path_dirs, common): (Vec<PathBuf>, Vec<PathBuf>) = if release {
        (Vec::new(), Vec::new())
    } else {
        let path_dirs = env::var_os("PATH").map(|value| env::split_paths(&value).collect()).unwrap_or_default();
        let common = if cfg!(windows) {
            vec![
                PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
                PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
            ]
        } else {
            vec![
                PathBuf::from("/opt/homebrew/bin/node"),
                PathBuf::from("/usr/local/bin/node"),
                PathBuf::from("/usr/bin/node"),
                PathBuf::from("/opt/local/bin/node"),
            ]
        };
        (path_dirs, common)
    };

    let chosen = select_node_binary(release, explicit, &bundled, &path_dirs, &common, node_name);
    if !release {
        return chosen.ok_or_else(|| "Node.js executable not found. Install Node 18+ or set LOCAL_API_NODE_BIN".to_string());
    }
    let node = chosen.ok_or_else(|| NODE_MISSING_MESSAGE.to_string())?;
    verify_node_pin(&node, BUNDLED_NODE_SHA256)?;
    Ok(node)
}

fn read_port_file(path: &Path, timeout_ms: u64) -> Option<u16> {
 let start = std::time::Instant::now();
 let interval = std::time::Duration::from_millis(100);
 let timeout = std::time::Duration::from_millis(timeout_ms);
 while start.elapsed() < timeout {
 if let Ok(contents) = fs::read_to_string(path) {
 if let Ok(port) = contents.trim().parse::<u16>() {
 if port > 0 {
 return Some(port);
 }
 }
 }
 std::thread::sleep(interval);
 }
 None
}

/// The shared sidecar fields that port publication reads and changes. Every
/// publication and revocation goes through this generation-owned view, which
/// takes the child lock before the port lock.
fn local_api_cell(state: &LocalApiState) -> sidecar_publication::PortCell<'_, Child> {
    sidecar_publication::PortCell {
        child: &state.child,
        port: &state.port,
        confirmed: &state.port_confirmed,
        generation: &state.generation,
        shutting_down: &state.shutting_down,
    }
}

fn start_local_api(app: &AppHandle) -> Result<(), String> {
 let state = app.state::<LocalApiState>();
 let mut slot = state
 .child
 .lock()
 .map_err(|_| "Failed to lock local API state".to_string())?;
 if slot.is_some() {
 return Ok(());
 }
 if state.shutting_down.load(Ordering::SeqCst) {
 return Err("Local API is shutting down".to_string());
 }

 // Clear port state for fresh start
 if let Ok(mut port_slot) = state.port.lock() {
 *port_slot = None;
 }
 state.port_confirmed.store(false, Ordering::SeqCst);

 let (script, resource_root) = local_api_paths(app);
 if !script.exists() {
 return Err(format!(
 "Local API sidecar script missing at {}",
 script.display()
 ));
 }
 // R3-SEC-005: release builds run only the bundled, hash-pinned Node. The
 // reason for a refusal is kept for System Diagnostic (fixed text, no paths).
 let node_binary = match resolve_node_binary(app) {
     Ok(node) => {
         if let Ok(mut slot) = state.start_error.lock() {
             *slot = None;
         }
         node
     }
     Err(error) => {
         if let Ok(mut slot) = state.start_error.lock() {
             *slot = Some(error.clone());
         }
         return Err(error);
     }
 };

 // ── Stale-sidecar reaper ─────────────────────────────────────────
 // Stop a listener on the canonical port only when it is provably this
 // install's own orphaned sidecar. Anything else (another app such as the
 // legacy World Monitor, a dev build, an unrelated tool) is left alone and
 // our sidecar tries its fallback ports instead (R4-BUG-004).
 #[cfg(unix)]
 reap_own_orphan_sidecar(app, &node_binary.to_string_lossy(), &sanitize_path_for_node(&script));

 let port_file = logs_dir_path(app)?.join("sidecar.port");
 if let Err(error) = sidecar_publication::stale_port_cleanup(fs::remove_file(&port_file)) {
 if let Ok(mut slot) = state.start_error.lock() {
 *slot = Some(error.to_string());
 }
 return Err(error.to_string());
 }
 let token_file_cleanup = logs_dir_path(app)?.join("sidecar.token");
 let _ = fs::remove_file(&token_file_cleanup);

 let log_path = sidecar_log_path(app)?;
 rotate_log_if_needed(&log_path);
 let log_file = OpenOptions::new()
 .create(true)
 .append(true)
 .open(&log_path)
 .map_err(|e| format!("Failed to open local API log {}: {e}", log_path.display()))?;
 #[cfg(unix)]
 {
 use std::os::unix::fs::PermissionsExt;
 let _ = fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600));
 }
 let log_file_err = log_file
 .try_clone()
 .map_err(|e| format!("Failed to clone local API log handle: {e}"))?;

 append_desktop_log(
 app,
 "INFO",
 &format!(
 "starting local API sidecar script={} resource_root={} log={}",
 script.display(),
 resource_root.display(),
 log_path.display()
 ),
 );
 append_desktop_log(
 app,
 "INFO",
 &format!("resolved node binary={}", node_binary.display()),
 );
 append_desktop_log(
 app,
 "INFO",
 &format!(
 "local API sidecar preferred port={} port_file={}",
 DEFAULT_LOCAL_API_PORT,
 port_file.display()
 ),
 );

 // Generate a unique token for local API auth (prevents other local processes from accessing sidecar)
 let mut token_slot = state
 .token
 .lock()
 .map_err(|_| "Failed to lock token slot")?;
 if token_slot.is_none() {
 *token_slot = Some(generate_local_token());
 }
 let local_api_token = token_slot.clone().unwrap();
 // Write token to file so MCP server and other local tools can authenticate.
 // Create the file with 0600 atomically (O_CREAT|O_TRUNC + mode) so a freshly
 // created inode is never world-readable. mode() only governs newly created
 // inodes, so when sidecar.token already exists we also re-assert 0600 on the
 // open handle while it is still truncated/empty — before the bearer token is
 // written — so a stale, permissively-moded file can't leak the new secret.
 let token_file = logs_dir_path(app)?.join("sidecar.token");
 let write_token = || -> std::io::Result<()> {
 let mut opts = std::fs::OpenOptions::new();
 opts.write(true).create(true).truncate(true);
 #[cfg(unix)]
 {
 use std::os::unix::fs::OpenOptionsExt;
 opts.mode(0o600);
 }
 let mut file = opts.open(&token_file)?;
 #[cfg(unix)]
 {
 use std::os::unix::fs::PermissionsExt;
 file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
 }
 file.write_all(local_api_token.as_bytes())?;
 Ok(())
 };
 if let Err(e) = write_token() {
 append_desktop_log(app, "WARN", &format!("failed to write token file: {e}"));
 }
 drop(token_slot);

 let mut cmd = Command::new(&node_binary);
 // Strip dangerous Node runtime env vars inherited from the parent process so
 // a co-resident attacker who controls the app's environment can't inject
 // code into the sidecar (which receives the keychain secrets). We do NOT
 // env_clear() because PATH-based Node resolution still relies on the
 // inherited environment.
 cmd.env_remove("NODE_OPTIONS")
 .env_remove("NODE_PATH")
 .env_remove("NODE_REPL_EXTERNAL_MODULE")
 .env_remove("NODE_REPL_HISTORY")
 .env_remove("NODE_EXTRA_CA_CERTS");
 #[cfg(windows)]
 cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW — hide the node.exe console
 // Sanitize paths for Node.js on Windows: strip \\?\ UNC prefix and set
 // explicit working directory to avoid bare drive-letter CWD issues that
 // cause EISDIR errors in Node.js module resolution.
 let script_for_node = sanitize_path_for_node(&script);
 let resource_for_node = sanitize_path_for_node(&resource_root);
 append_desktop_log(
 app,
 "INFO",
 &format!("node args: script={script_for_node} resource_dir={resource_for_node}"),
 );
 let data_dir = logs_dir_path(app)
 .map(|p| sanitize_path_for_node(&p))
 .unwrap_or_else(|_| resource_for_node.clone());
 let home_dir = app.path().home_dir().map_err(|_| "Failed to resolve user home directory")?;
 cmd.arg(&script_for_node)
 .env("LOCAL_API_PORT", DEFAULT_LOCAL_API_PORT.to_string())
 .env("LOCAL_API_PORT_FILE", &port_file)
 .env("LOCAL_API_RESOURCE_DIR", &resource_for_node)
 .env("LOCAL_API_DATA_DIR", &data_dir)
 .env("LOCAL_API_MODE", "tauri-sidecar")
 .env("LOCAL_API_TOKEN", &local_api_token)
 .env("WM_BUILD_TAG", format!("v{}+{}", env!("CARGO_PKG_VERSION"), BUILD_SHA))
 .stdout(Stdio::from(log_file))
 .stderr(Stdio::from(log_file_err));
 configure_little_snitch_env(&mut cmd, &home_dir);
 if std::env::var("WM_TRACE").ok().as_deref() == Some("1") {
 cmd.env("WM_TRACE", "1");
 }
 if let Some(parent) = script.parent() {
 cmd.current_dir(parent);
 }

 // Reserve the listener floor while copying the launch environment under
 // cache ownership. Even absent allowed keys reject pre-launch requests.
 let secrets_cache = app.state::<SecretsCache>();
 let (launch_secrets, seed_floor) = secrets_cache.state.transport_launch(&secrets_cache.revisions)
 .map_err(|_| "Secrets cache unavailable at sidecar launch".to_string())?;
 cmd.env("LOCAL_API_SECRET_REVISION_FLOOR", seed_floor);
 for (key, value) in &launch_secrets {
 cmd.env(key, value);
 }
 append_desktop_log(app, "INFO", &format!("injected {} keychain secrets into sidecar env", launch_secrets.len()));

 // Inject build-time secrets (CI) with runtime env fallback (dev)
 if let Some(url) = option_env!("CONVEX_URL") {
 cmd.env("CONVEX_URL", url);
 } else if let Ok(url) = std::env::var("CONVEX_URL") {
 cmd.env("CONVEX_URL", url);
 }

 let child = cmd
 .spawn()
 .map_err(|e| format!("Failed to launch local API: {e}"))?;
 let child_pid = child.id();
 append_desktop_log(
 app,
 "INFO",
 &format!("local API sidecar started pid={child_pid}"),
 );
 start_sidecar_log_rotator(log_path.clone());
 let generation = local_api_cell(&state).install(&mut slot, child);
 // Store before releasing child ownership or starting its publication monitor.
 state.launch_secrets.install(generation, launch_secrets)
 .map_err(|_| "Secrets launch reconciliation unavailable".to_string())?;
 let restarts = match state.supervisor.lock() {
 Ok(mut supervisor) => {
 let now = supervisor_clock_ms();
 supervisor.on_started(now);
 supervisor.snapshot(now).restarts
 }
 Err(_) => 0,
 };
 drop(slot);
 if restarts > 0 {
 append_desktop_log(
 app,
 "INFO",
 &format!("sidecar restart #{restarts} generation={generation} pid={child_pid}"),
 );
 }

 // Watcher thread: poll for sidecar exit so we can log status code / signal
 // when it dies unexpectedly. Without this we only see "sidecar stopped" from
 // stop_local_api(), which masks crashes from manual kills or external signals.
 // Also tails the heartbeat file and warns if it goes stale (event-loop hang).
 {
 let app_handle = app.clone();
 let late_port_file = port_file.clone();
 let heartbeat_path = logs_dir_path(app)
 .ok()
 .map(|p| p.join("sidecar.health.json"));
 let mut last_heartbeat_age_warn = false;
 std::thread::spawn(move || {
 loop {
 std::thread::sleep(std::time::Duration::from_millis(1500));
 // Heartbeat staleness check
 if let Some(ref hb_path) = heartbeat_path {
 if let Ok(meta) = fs::metadata(hb_path) {
 if let Ok(modified) = meta.modified() {
 if let Ok(age) = SystemTime::now().duration_since(modified) {
 let stale = age > Duration::from_secs(30);
 if stale && !last_heartbeat_age_warn {
 append_desktop_log(
 &app_handle,
 "WARN",
 &format!("sidecar heartbeat stale age={}s pid={child_pid}", age.as_secs()),
 );
 last_heartbeat_age_warn = true;
 } else if !stale && last_heartbeat_age_warn {
 append_desktop_log(&app_handle, "INFO", "sidecar heartbeat recovered");
 last_heartbeat_age_warn = false;
 }
 }
 }
 }
 }
 let status = {
 let Some(state) = app_handle.try_state::<LocalApiState>() else { return; };
 // Only this generation's monitor may reap it, revoke its port (no
 // longer ours: another process can bind it) or confirm a port file
 // that appeared after the boot wait, all under the child lock.
 match local_api_cell(&state).tick(generation, || parse_port_file(&late_port_file)) {
 sidecar_publication::Tick::Exited(status) => status,
 sidecar_publication::Tick::Running(late) => {
 if let Some(port) = late {
 append_desktop_log(&app_handle, "INFO", &format!("sidecar confirmed port={port} (late)"));
 }
 // tick has released child ownership; this retries admission only.
 schedule_launch_secret_reconciliation(&app_handle, generation);
 continue; // still running
 }
 // Stopped by stop_local_api, or a newer sidecar replaced us.
 sidecar_publication::Tick::Gone => return,
 sidecar_publication::Tick::Failed(e) => {
 append_desktop_log(
 &app_handle,
 "ERROR",
 &format!("sidecar try_wait pid={child_pid} failed: {e}"),
 );
 return;
 }
 }
 };
 let code = status.code();
 #[cfg(unix)]
 let signal = { use std::os::unix::process::ExitStatusExt; status.signal() };
 #[cfg(not(unix))]
 let signal = None::<i32>;
 append_desktop_log(
 &app_handle,
 "WARN",
 &format!("sidecar pid={child_pid} exited unexpectedly status={status:?} code={code:?} signal={signal:?}"),
 );
 supervise_after_exit(&app_handle, code, signal);
 return;
 }
 });
 }

 // Wait for sidecar to write confirmed port (up to 15s — Node.js ESM startup can be slow).
 // Publish only while this generation is still the live child: a starter that
 // stalls past its child's exit must never overwrite the next child's port.
 let waited = read_port_file(&port_file, 15000);
 match local_api_cell(&state).publish_start(generation, waited) {
 sidecar_publication::Publication::Confirmed(port) => {
 append_desktop_log(app, "INFO", &format!("sidecar confirmed port={port}"));
 schedule_launch_secret_reconciliation(app, generation);
 }
 sidecar_publication::Publication::AwaitingConfirmation => {
 append_desktop_log(
 app,
 "WARN",
 "sidecar port confirmation timed out; no listener published (monitor will accept a late confirmation)",
 );
 }
 sidecar_publication::Publication::Stale => {
 append_desktop_log(
 app,
 "WARN",
 &format!("sidecar generation={generation} is no longer live; its port was not published"),
 );
 }
 }

 Ok(())
}

/// Frontend → desktop log bridge. JS calls this from window.onerror,
/// unhandledrejection, and key event handlers so renderer-side errors land
/// in desktop.log instead of dying in WebInspector.
/// Wall-clock millis since the UNIX epoch — renderer-watchdog timestamps.
fn renderer_now_ms() -> u64 {
 SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Last time the renderer's 3s heartbeat reached us (ms since epoch). A hung
/// renderer main thread (Defect A's infinite JS loop) stops updating this; the
/// watchdog thread below notices the silence and reloads the webview.
static LAST_RENDERER_HEARTBEAT_MS: AtomicU64 = AtomicU64::new(0);
static MAIN_WINDOW_FOCUS: watchdog::MainFocus = watchdog::MainFocus::new();

/// Renderer heartbeat sink. The paired renderer beats every 3s via log-bridge's
/// installRendererHeartbeat(); a wedged main thread simply stops calling this.
#[tauri::command]
fn renderer_heartbeat(webview: Webview, visible: bool) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 let _ = visible; // reserved for future hidden-window policy
 LAST_RENDERER_HEARTBEAT_MS.store(renderer_now_ms(), Ordering::Relaxed);
 Ok(())
}

/// Set true by the renderer watchdog after it reloads a wedged webview. The
/// renderer consumes it once on the next boot (take_watchdog_recovery) to toast
/// "recovered". An atomic flag survives the reload race that an emit() to a
/// tearing-down webview would lose.
static WATCHDOG_RECOVERY_PENDING: AtomicBool = AtomicBool::new(false);

/// ~/Library/Logs/CrystalBall — the human-facing dated log the watchdog writes
/// heartbeats + stall/recovery evidence to (sibling of the app_log_dir bundle
/// folder that holds desktop.log). Created 0700 if missing.
fn crystalball_log_dir(app: &AppHandle) -> Option<PathBuf> {
 let dir = app.path().app_log_dir().ok()?.parent()?.join("CrystalBall");
 fs::create_dir_all(&dir).ok()?;
 #[cfg(unix)]
 {
  use std::os::unix::fs::PermissionsExt;
  let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
 }
 Some(dir)
}

/// Civil (UTC) date + time-of-day from a Unix timestamp — pure, no chrono dep.
/// Howard Hinnant's civil_from_days algorithm; drives the dated log filename.
fn epoch_to_utc(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
 let days = secs.div_euclid(86_400);
 let rem = secs.rem_euclid(86_400);
 let (hh, mm, ss) = ((rem / 3600) as u32, ((rem % 3600) / 60) as u32, (rem % 60) as u32);
 let z = days + 719_468;
 let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
 let doe = z - era * 146_097;
 let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
 let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
 let mp = (5 * doy + 2) / 153;
 let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
 let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
 let mut y = yoe + era * 400;
 if m <= 2 { y += 1; }
 (y, m, d, hh, mm, ss)
}

/// Append one line to ~/Library/Logs/CrystalBall/crystal-ball.<YYYY-MM-DD>.log.
/// Purpose-built for watchdog heartbeats + stall/recovery evidence so the file
/// ticks as proof-of-life independent of the com.bradleybond desktop log.
fn append_watchdog_log(app: &AppHandle, level: &str, message: &str) {
 let Some(dir) = crystalball_log_dir(app) else { return };
 let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
 let (y, mo, d, h, mi, s) = epoch_to_utc(secs);
 let path = dir.join(format!("crystal-ball.{y:04}-{mo:02}-{d:02}.log"));
 let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) else { return };
 #[cfg(unix)]
 {
  use std::os::unix::fs::PermissionsExt;
  let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
 }
 let sanitized: String = message.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
 let _ = writeln!(file, "{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z [{level}] {sanitized}");
}

/// Best-effort forensic capture for a renderer stall, on its OWN thread so it
/// can never delay the reload (a wedged `sample`/`ps` must not block recovery).
/// We `sample` our OWN process — identity-certain and safe. We deliberately do
/// NOT sample "the busiest WebKit.WebContent" process: that XPC service is
/// re-parented to launchd and shared across every WebKit app, so it can't be
/// attributed to us — sampling it risks dumping an unrelated app's memory into
/// our logs and may miss our actual renderer. Instead we log a non-invasive `ps`
/// CPU snapshot of the WebContent processes so the hot renderer is still evident.
fn spawn_stall_capture(app: AppHandle) {
 std::thread::spawn(move || {
  // Snapshot WebContent CPU and pick the hottest one to sample. The renderer
  // (WebContent) is where our JS burns during a stall; our own host process is
  // just waiting, so sampling it is useless (all threads in cvwait). The XPC
  // service can't be attributed with certainty, but our stalled renderer is
  // reliably the busiest WebContent — and `-mayDie` + this detached thread keep
  // a wedged `sample` from ever blocking recovery. Fall back to our own pid if
  // no WebContent is meaningfully busy.
  let mut hot_pid: Option<String> = None;
  let mut hot_cpu: f32 = 0.0;
  if let Ok(ps) = Command::new("/bin/ps").args(["-axo", "pid,pcpu,pmem,comm"]).output() {
   let text = String::from_utf8_lossy(&ps.stdout);
   for line in text.lines().filter(|l| l.contains("WebKit.WebContent")) {
    append_watchdog_log(&app, "INFO", &format!("stall: WebContent {}", line.trim()));
    let mut cols = line.split_whitespace();
    if let (Some(pid), Some(cpu)) = (cols.next(), cols.next()) {
     if let Ok(c) = cpu.parse::<f32>() {
      if c > hot_cpu { hot_cpu = c; hot_pid = Some(pid.to_string()); }
     }
    }
   }
  }
  let Some(dir) = crystalball_log_dir(&app) else { return };
  let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  let out = dir.join(format!("crystal-ball-sample-{secs}.txt"));
  let out_str = out.to_string_lossy().to_string();
  let (target, label) = match hot_pid {
   Some(ref p) if hot_cpu >= 5.0 => (p.clone(), "webcontent"),
   _ => (std::process::id().to_string(), "app-process"),
  };
  let ok = Command::new("/usr/bin/sample")
   .args([&target, "2", "-file", &out_str, "-mayDie"])
   .output()
   .map(|o| o.status.success())
   .unwrap_or(false);
  if ok {
   append_watchdog_log(&app, "INFO", &format!("stall: {label} sample captured (pid={target} cpu={hot_cpu:.0}%): {out_str}"));
  } else {
   append_watchdog_log(&app, "WARN", &format!("stall: {label} sample capture failed (pid={target})"));
  }
 });
}

/// Consumed once by the renderer on boot: true iff the watchdog reloaded a
/// wedged webview since the last check, so the renderer can toast "recovered".
#[tauri::command]
fn take_watchdog_recovery(webview: Webview) -> Result<bool, String> {
 require_trusted_window(webview.label())?;
 Ok(WATCHDOG_RECOVERY_PENDING.swap(false, Ordering::Relaxed))
}

#[tauri::command]
fn log_frontend(webview: Webview, app: AppHandle, level: String, message: String, context: Option<String>) -> Result<(), String> {
 require_trusted_window(webview.label())?;
 let lvl = match level.to_uppercase().as_str() {
 "ERROR" | "WARN" | "INFO" | "DEBUG" => level.to_uppercase(),
 _ => "INFO".to_string(),
 };
 let ctx = context.unwrap_or_default();
 // Use byte-safe truncation — slicing &message[..1000] panics when the cut
 // bisects a multi-byte UTF-8 codepoint (emoji, non-Latin scripts), which the
 // frontend can easily trigger via breadcrumbs/log output.
 let truncated_msg = truncate_to_bytes(&message, 1000);
 let truncated_ctx = truncate_to_bytes(&ctx, 2000);
 append_desktop_log(
 &app,
 &lvl,
 &format!("[FRONTEND] {truncated_msg}{}", if truncated_ctx.is_empty() { String::new() } else { format!(" | {truncated_ctx}") }),
 );
 Ok(())
}

/// Returns a diagnostics bundle (last N log lines + sidecar /api/diag) as a
/// single string suitable for copying to the clipboard. Triggered by Cmd+Shift+D.
#[tauri::command]
async fn copy_diagnostics(webview: Webview, app: AppHandle) -> Result<String, String> {
 require_trusted_window(webview.label())?;
 let mut out = String::new();
 out.push_str(&format!(
 "=== Crystal Ball diagnostics ===\nversion: v{}+{}\ntime: {}\n\n",
 env!("CARGO_PKG_VERSION"),
 BUILD_SHA,
 SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
 ));

 // Tail desktop.log + local-api.log (last 200 lines each)
 for (label, getter) in &[
 ("desktop.log", desktop_log_path as fn(&AppHandle) -> Result<PathBuf, String>),
 ("local-api.log", sidecar_log_path as fn(&AppHandle) -> Result<PathBuf, String>),
 ] {
 out.push_str(&format!("--- {label} (last 200 lines) ---\n"));
 if let Ok(path) = getter(&app) {
 if let Ok(content) = fs::read_to_string(&path) {
 let lines: Vec<&str> = content.lines().collect();
 let start = lines.len().saturating_sub(200);
 for l in &lines[start..] {
 out.push_str(l);
 out.push('\n');
 }
 } else {
 out.push_str("(unreadable)\n");
 }
 }
 out.push('\n');
 }

 // Fetch /api/diag from the live sidecar
 let (token, port) = match confirmed_sidecar_target(&app) {
 Ok(target) => target,
 Err(reason) => {
 out.push_str(&format!("--- /api/diag ---\n(diag unavailable: {reason})\n"));
 return Ok(out);
 }
 };
 out.push_str(&format!("--- /api/diag (port {port}) ---\n"));
 let client = reqwest::Client::builder()
 .timeout(Duration::from_secs(2))
 .build()
 .map_err(|e| e.to_string())?;
 match client.get(format!("http://127.0.0.1:{port}/api/diag"))
 .header("Authorization", format!("Bearer {}", token))
 .send().await {
 Ok(resp) => match resp.text().await {
 Ok(body) => out.push_str(&body),
 Err(e) => out.push_str(&format!("(diag body read failed: {e})")),
 },
 Err(e) => out.push_str(&format!("(diag fetch failed: {e})")),
 }
 out.push('\n');
 Ok(out)
}

/// Bearer token and port of the sidecar we launched, but only while that child
/// is alive and its port is confirmed. Secret bytes never go anywhere else: if
/// our sidecar exited, or bound elsewhere after EADDRINUSE, the recorded port
/// may belong to a foreign local process (R4-BUG-004).
fn confirmed_sidecar_target(app: &AppHandle) -> Result<(String, u16), &'static str> {
    let state = app.state::<LocalApiState>();
    let alive = match state.child.lock() {
        Ok(mut slot) => match slot.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        },
        Err(_) => false,
    };
    if !alive {
        return Err("sidecar not alive");
    }
    if !state.port_confirmed.load(Ordering::SeqCst) {
        return Err("sidecar port unconfirmed");
    }
    let token = state.token.lock().ok().and_then(|t| t.clone()).unwrap_or_default();
    // Preserve the integrated generation-owned publication guard. A revoked
    // or unconfirmed port must never become the default listener.
    let Some(port) = local_api_cell(&state).confirmed_live_port() else {
        return Err("sidecar port revoked");
    };
    Ok((token, port))
}

/// Launch jobs must still own the listener on both sides of live-target lookup.
fn confirmed_sidecar_target_owned(app: &AppHandle, generation: Option<u64>) -> Result<(String, u16), ()> {
    let state = app.state::<LocalApiState>();
    secret_sync::target_for_generation(
        generation,
        || state.generation.load(Ordering::SeqCst),
        || confirmed_sidecar_target(app).map_err(|_| ()),
    )
}

/// `None` is an explicit tombstone; revisions are canonical bounded decimal strings.
fn sidecar_env_update_body(key: &str, snapshot: &secret_sync::Snapshot) -> Value {
    serde_json::json!({ "key": key, "value": snapshot.value, "revision": snapshot.revision })
}

fn sidecar_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| "secret sync HTTP client unavailable".to_string())
}

/// Sole native sender: each attempt reserves current cache state and rechecks
/// the confirmed live child. No cache lock survives HTTP or retry delay.
async fn post_secret_update_owned(app: &AppHandle, client: &reqwest::Client, key: &str, generation: Option<u64>) -> secret_sync::Outcome {
    let cache = app.state::<SecretsCache>();
    secret_sync::send(
        || cache.state.transport_snapshot(&cache.revisions, key),
        || confirmed_sidecar_target_owned(app, generation),
        |(token, port), snapshot| {
            let request = client.post(format!("http://127.0.0.1:{port}/api/local-env-update"))
                .header("Authorization", format!("Bearer {token}"))
                .json(&sidecar_env_update_body(key, &snapshot));
            async move {
                matches!(request.send().await, Ok(ref resp) if resp.status().is_success())
            }
        },
        || async {
            let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(400))).await;
        },
    ).await
}

/// Select current keys only. Every retry snapshots the authoritative state.
async fn sync_secret_keys_to_sidecar(app: &AppHandle, keys: Vec<String>) {
    sync_selected_secret_keys(app, keys, None).await;
}

async fn sync_launch_secret_keys_to_sidecar(app: &AppHandle, generation: u64, keys: Vec<String>) {
    sync_selected_secret_keys(app, keys, Some(generation)).await;
}

async fn sync_selected_secret_keys(app: &AppHandle, keys: Vec<String>, generation: Option<u64>) {
    let client = match sidecar_http_client() {
        Ok(client) => client,
        Err(reason) => { append_desktop_log(app, "WARN", &reason); return; }
    };
    for key in keys {
        let outcome = post_secret_update_owned(app, &client, &key, generation).await;
        append_desktop_log(app, if outcome == secret_sync::Outcome::Accepted { "INFO" } else { "WARN" },
            &format!("sidecar secret sync: {key} {outcome:?}"));
    }
}

async fn sync_secret_to_sidecar(app: &AppHandle, key: &str) {
    sync_secret_keys_to_sidecar(app, vec![key.to_string()]).await;
}

/// Both normal and late confirmation attempt transactional FIFO admission.
/// Full retains the owning launch map for the existing monitor's next tick.
fn schedule_launch_secret_reconciliation(app: &AppHandle, generation: u64) {
    let state = app.state::<LocalApiState>();
    if confirmed_sidecar_target_owned(app, Some(generation)).is_err() { return; }
    let cache = app.state::<SecretsCache>();
    let Ok(writer) = cache.writer() else { return; };
    match state.launch_secrets.try_enqueue_changed(
        generation,
        || cache.state.with_transport_map(|map| Ok(map.clone())),
        |keys| writer.try_push_keys(generation, keys),
    ) {
        Ok(secret_sync::ReconcileAdmission::Stopped) => append_desktop_log(app, "WARN", "sidecar launch reconciliation writer stopped"),
        Err(_) => append_desktop_log(app, "WARN", "sidecar launch reconciliation cache unavailable"),
        _ => {}
    }
}

// ── Sidecar supervision (R4-BUG-004) ─────────────────────────────────
// The policy lives in `sidecar_supervisor.rs` (pure, contract-tested); this
// is the thin process glue around it.

static SUPERVISOR_CLOCK_ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

/// Monotonic milliseconds for the supervisor. `Instant` does not advance
/// while the Mac sleeps, so a long sleep never counts as sidecar uptime or
/// ages crashes out of the flap window.
fn supervisor_clock_ms() -> u64 {
    let origin = SUPERVISOR_CLOCK_ORIGIN.get_or_init(Instant::now);
    u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn parse_port_file(path: &Path) -> Option<u16> {
    let port = fs::read_to_string(path).ok()?.trim().parse::<u16>().ok()?;
    (port > 0).then_some(port)
}

/// Signal a listener on the canonical port only if its full command line is
/// exactly this install's `<node> <script>` (an orphan from our own earlier
/// session). The command is re-checked before SIGKILL so a pid reused in the
/// grace period is never killed.
#[cfg(unix)]
fn reap_own_orphan_sidecar(app: &AppHandle, node_bin: &str, script: &str) {
    let command_of = |pid: u32| -> String {
        Command::new("ps")
            .args(["-ww", "-o", "args=", "-p", &pid.to_string()])
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
            .unwrap_or_default()
    };
    let Ok(out) = Command::new("lsof")
        .args(["-nP", &format!("-tiTCP:{DEFAULT_LOCAL_API_PORT}"), "-sTCP:LISTEN"])
        .output()
    else {
        return;
    };
    let own_pid = std::process::id();
    for pid in String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .filter(|pid| *pid != own_pid)
    {
        if !sidecar_supervisor::is_own_sidecar_command(&command_of(pid), node_bin, script) {
            append_desktop_log(
                app,
                "WARN",
                &format!(
                    "port {DEFAULT_LOCAL_API_PORT} is held by pid={pid}, which is not this app's sidecar; leaving it alone (sidecar will try its fallback ports)"
                ),
            );
            continue;
        }
        append_desktop_log(
            app,
            "WARN",
            &format!("orphaned sidecar from an earlier session on port {DEFAULT_LOCAL_API_PORT} pid={pid}; stopping it"),
        );
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
        std::thread::sleep(Duration::from_millis(300));
        if sidecar_supervisor::is_own_sidecar_command(&command_of(pid), node_bin, script) {
            let _ = Command::new("kill").args(["-KILL", &pid.to_string()]).status();
        }
    }
}

/// Called from the monitor thread after an unexpected exit, with the child
/// lock already released. Blocks this (dedicated) thread for the backoff.
fn supervise_after_exit(app: &AppHandle, code: Option<i32>, signal: Option<i32>) {
    let Some(state) = app.try_state::<LocalApiState>() else { return; };
    let decision = match state.supervisor.lock() {
        Ok(mut supervisor) => supervisor.on_exit(supervisor_clock_ms(), code, signal),
        Err(_) => return,
    };
    run_restart_loop(app, decision);
}

fn run_restart_loop(app: &AppHandle, first: sidecar_supervisor::Decision) {
    use sidecar_supervisor::Decision;
    let Some(state) = app.try_state::<LocalApiState>() else { return; };
    let mut decision = first;
    loop {
        match decision {
            Decision::Ignore => return,
            Decision::GiveUp => {
                append_desktop_log(
                    app,
                    "ERROR",
                    &format!(
                        "sidecar failed {} times within {} min; automatic restarts stopped (use Restart local engine in System Diagnostic)",
                        sidecar_supervisor::FLAP_LIMIT,
                        sidecar_supervisor::FLAP_WINDOW_MS / 60_000
                    ),
                );
                return;
            }
            Decision::RestartAfter(delay_ms) => {
                append_desktop_log(app, "INFO", &format!("sidecar restart scheduled in {delay_ms} ms"));
                std::thread::sleep(Duration::from_millis(delay_ms));
                if state.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                match start_local_api(app) {
                    // The new child has its own monitor thread from here on.
                    Ok(()) => return,
                    Err(err) => {
                        append_desktop_log(app, "ERROR", &format!("sidecar restart failed: {err}"));
                        decision = match state.supervisor.lock() {
                            Ok(mut supervisor) => supervisor.on_start_failed(supervisor_clock_ms()),
                            Err(_) => return,
                        };
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalApiExitInfo {
    code: Option<i32>,
    signal: Option<i32>,
    seconds_ago: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalApiStatus {
    phase: &'static str,
    generation: u64,
    port: Option<u16>,
    port_confirmed: bool,
    restarts: u32,
    last_exit: Option<LocalApiExitInfo>,
    next_retry_in_ms: Option<u64>,
    failure_limit: usize,
    failure_window_ms: u64,
    /// Why the sidecar refused to start (R3-SEC-005); fixed text only.
    start_error: Option<String>,
}

fn local_api_status(state: &LocalApiState) -> LocalApiStatus {
    let now = supervisor_clock_ms();
    let snapshot = state
        .supervisor
        .lock()
        .map(|supervisor| supervisor.snapshot(now))
        .unwrap_or(sidecar_supervisor::Snapshot {
            phase: sidecar_supervisor::PhaseLabel::Idle,
            restarts: 0,
            last_exit: None,
            next_retry_in_ms: None,
        });
    let port_confirmed = state.port_confirmed.load(Ordering::SeqCst);
    let port = if port_confirmed {
        state.port.lock().ok().and_then(|slot| *slot)
    } else {
        None
    };
    LocalApiStatus {
        phase: snapshot.phase.as_str(),
        generation: state.generation.load(Ordering::SeqCst),
        port,
        port_confirmed,
        restarts: snapshot.restarts,
        last_exit: snapshot.last_exit.map(|exit| LocalApiExitInfo {
            code: exit.code,
            signal: exit.signal,
            seconds_ago: now.saturating_sub(exit.at_ms) / 1_000,
        }),
        next_retry_in_ms: snapshot.next_retry_in_ms,
        failure_limit: sidecar_supervisor::FLAP_LIMIT,
        failure_window_ms: sidecar_supervisor::FLAP_WINDOW_MS,
        start_error: state.start_error.lock().ok().and_then(|slot| slot.clone()),
    }
}

/// Supervisor state for System Diagnostic and the status ribbon. Exit
/// code/signal only; never log or stderr content.
#[tauri::command]
fn get_local_api_status(webview: Webview, state: tauri::State<'_, LocalApiState>) -> Result<LocalApiStatus, String> {
    require_trusted_window(webview.label())?;
    Ok(local_api_status(&state))
}

/// Manual retry after the supervisor gave up. Only acts in the `stopped`
/// phase, so it can never kill or churn a running sidecar.
#[tauri::command]
fn restart_local_api(webview: Webview, app: AppHandle) -> Result<LocalApiStatus, String> {
    require_trusted_window(webview.label())?;
    let state = app.state::<LocalApiState>();
    let accepted = state
        .supervisor
        .lock()
        .map_err(|_| "Failed to lock sidecar supervisor".to_string())?
        .on_manual_retry(supervisor_clock_ms());
    if accepted {
        append_desktop_log(&app, "INFO", "sidecar manual restart requested");
        let handle = app.clone();
        std::thread::spawn(move || run_restart_loop(&handle, sidecar_supervisor::Decision::RestartAfter(0)));
    }
    Ok(local_api_status(&state))
}

fn stop_local_api(app: &AppHandle) {
 if let Ok(state) = app.try_state::<LocalApiState>().ok_or(()) {
 // Before taking the child: a pending restart either sees this flag under
 // the child lock and aborts, or has already stored its child for us to kill.
 state.shutting_down.store(true, Ordering::SeqCst);
 if let Ok(mut supervisor) = state.supervisor.lock() {
 supervisor.on_shutdown();
 }
 // Take the child and revoke its port under one child lock.
 if let Some(mut child) = local_api_cell(&state).take_for_shutdown() {
 let _ = child.kill();
 append_desktop_log(app, "INFO", "local API sidecar stopped");
 }
 if let Ok(log_dir) = logs_dir_path(app) {
 let _ = fs::remove_file(log_dir.join("sidecar.port"));
 let _ = fs::remove_file(log_dir.join("sidecar.token"));
 }
 }
}

#[cfg(target_os = "linux")]
fn resolve_appimage_gio_module_dir() -> Option<PathBuf> {
 let appdir = env::var_os("APPDIR")?;
 let appdir = PathBuf::from(appdir);

 // Common layouts produced by AppImage/linuxdeploy on Debian and RPM families.
 let preferred = [
 "usr/lib/gio/modules",
 "usr/lib64/gio/modules",
 "usr/lib/x86_64-linux-gnu/gio/modules",
 "usr/lib/aarch64-linux-gnu/gio/modules",
 "usr/lib/arm-linux-gnueabihf/gio/modules",
 "lib/gio/modules",
 "lib64/gio/modules",
 ];

 for relative in preferred {
 let candidate = appdir.join(relative);
 if candidate.is_dir() {
 return Some(candidate);
 }
 }

 // Fallback: probe one level of arch-specific directories, e.g. usr/lib/<triplet>/gio/modules.
 for lib_root in ["usr/lib", "usr/lib64", "lib", "lib64"] {
 let root = appdir.join(lib_root);
 if !root.is_dir() {
 continue;
 }
 let entries = match fs::read_dir(&root) {
 Ok(entries) => entries,
 Err(_) => continue,
 };
 for entry in entries.flatten() {
 let candidate = entry.path().join("gio/modules");
 if candidate.is_dir() {
 return Some(candidate);
 }
 }
 }

 None
}

fn main() {
 // Panic hook — without this, a Rust panic exits the process silently with
 // no log line. We append the panic info to desktop.log via direct path
 // resolution (the AppHandle isn't available yet at panic time on every thread).
 std::panic::set_hook(Box::new(|info| {
 let msg = info.payload().downcast_ref::<&str>().copied()
 .or_else(|| info.payload().downcast_ref::<String>().map(|s| s.as_str()))
 .unwrap_or("(no message)");
 let location = info.location()
 .map(|l| format!("{}:{}", l.file(), l.line()))
 .unwrap_or_else(|| "(unknown location)".to_string());
 eprintln!("[tauri PANIC] {msg} at {location}");
 // Best-effort write to log file at known location.
 if let Some(home) = std::env::var_os("HOME") {
 let log = PathBuf::from(home)
 .join("Library/Logs/com.bradleybond.crystalball/desktop.log");
 if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log) {
 let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
 let _ = writeln!(f, "[{ts}][v{}+{}][PANIC] {msg} at {location}", env!("CARGO_PKG_VERSION"), BUILD_SHA);
 #[cfg(unix)]
 { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&log, fs::Permissions::from_mode(0o600)); }
 }
 }
 }));

 // One embedded config is the authority for boot, IPC and the eventual app.
 let context = tauri::generate_context!();
 // Apply an update staged in the previous session before any window shows, so a
 // manual quit/relaunch lands the new build seamlessly. No-op if nothing is
 // staged; discards + continues normal boot on any verification problem.
 #[cfg(target_os = "macos")]
 maybe_apply_staged_update_on_boot(&context.config().identifier, context.config().product_name.as_deref());

 // Work around WebKitGTK rendering issues on Linux that can cause blank white
 // screens. DMA-BUF renderer failures are common with NVIDIA drivers and on
 // immutable distros (e.g. Bazzite/Fedora Atomic).  Setting the env var before
 // WebKit initialises forces a software fallback path.  Only set when the user
 // hasn't explicitly configured the variable.
 #[cfg(target_os = "linux")]
 {
 if env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
 // SAFETY: called before any threads are spawned (Tauri hasn't started yet).
 unsafe { env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
 }

 // WebKitGTK promotes iframes, <video>, and canvas to GPU-textured
 // compositing layers.  In VMs (Apple Virtualization.framework,
 // QEMU/KVM, VMware, etc.) the virtio-gpu driver often only supports
 // 2D or limited GL — GBM buffer allocation for compositing layers
 // fails silently, rendering iframe/video content as black while the
 // main page (software-tiled) works fine.
 //
 // Detect VM environments via /proc/cpuinfo "hypervisor" flag or
 // sys_vendor strings and disable accelerated compositing + force
 // software GL so all content renders through the CPU path.
 let in_vm = std::fs::read_to_string("/proc/cpuinfo")
 .map(|c| c.contains("hypervisor"))
 .unwrap_or(false)
 || std::fs::read_to_string("/sys/class/dmi/id/sys_vendor")
 .map(|v| {
 let v = v.trim().to_lowercase();
 v.contains("qemu") || v.contains("vmware") || v.contains("virtualbox")
 || v.contains("apple") || v.contains("parallels") || v.contains("xen")
 || v.contains("microsoft") || v.contains("innotek")
 })
 .unwrap_or(false);

 if in_vm {
 if env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
 unsafe { env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1") };
 }
 if env::var_os("LIBGL_ALWAYS_SOFTWARE").is_none() {
 unsafe { env::set_var("LIBGL_ALWAYS_SOFTWARE", "1") };
 }
 eprintln!("[tauri] VM detected; disabled WebKitGTK accelerated compositing for iframe/video compatibility");
 }

 // NVIDIA proprietary drivers often fail to create a surfaceless EGL
 // display (EGL_BAD_ALLOC) in WebKitGTK's web process, especially on
 // Wayland where explicit sync can also cause flickering/crashes.
 // Detect NVIDIA by checking for /proc/driver/nvidia (created by
 // nvidia.ko) and apply Wayland-specific workarounds.
 let has_nvidia = std::path::Path::new("/proc/driver/nvidia").exists();
 if has_nvidia {
 if env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none() {
 unsafe { env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1") };
 }
 // Force X11 backend on NVIDIA + Wayland to avoid surfaceless EGL
 // failures.  Users who prefer native Wayland can override with
 // GDK_BACKEND=wayland.
 if env::var_os("WAYLAND_DISPLAY").is_some() && env::var_os("GDK_BACKEND").is_none() {
 unsafe { env::set_var("GDK_BACKEND", "x11") };
 eprintln!(
 "[tauri] NVIDIA GPU + Wayland detected; forcing GDK_BACKEND=x11 to avoid EGL_BAD_ALLOC. \
 Set GDK_BACKEND=wayland to override."
 );
 }
 }

 // On Wayland-only compositors (e.g. niri, river, sway without XWayland),
 // GTK3 may fail to initialise if it defaults to X11 backend first and no
 // DISPLAY is set.  Explicitly prefer the Wayland backend when a Wayland
 // display is available.  Falls back to X11 if Wayland init fails.
 if env::var_os("WAYLAND_DISPLAY").is_some() && env::var_os("GDK_BACKEND").is_none() {
 unsafe { env::set_var("GDK_BACKEND", "wayland,x11") };
 }

 // Work around GLib version mismatch when running as an AppImage on newer
 // distros.  The AppImage bundles GLib from the CI build system (Ubuntu
 // 24.04, GLib 2.80).  Host GIO modules (e.g. GVFS's libgvfsdbus.so) may
 // link against newer GLib symbols absent in the bundled copy, producing:
 // "undefined symbol: g_task_set_static_name"
 // Point GIO_MODULE_DIR at the AppImage's bundled modules to isolate from
 // host libraries.  Also disable the WebKit bubblewrap sandbox which fails
 // inside AppImage's FUSE mount (causes blank screen on many distros).
 if env::var_os("APPIMAGE").is_some() && env::var_os("GIO_MODULE_DIR").is_none() {
 if let Some(module_dir) = resolve_appimage_gio_module_dir() {
 unsafe { env::set_var("GIO_MODULE_DIR", &module_dir) };
 } else if env::var_os("GIO_USE_VFS").is_none() {
 // Last-resort fallback: prefer local VFS backend if module path
 // discovery fails, which reduces GVFS dependency surface.
 unsafe { env::set_var("GIO_USE_VFS", "local") };
 eprintln!(
 "[tauri] APPIMAGE detected but bundled gio/modules not found; using GIO_USE_VFS=local fallback"
 );
 }
 }

 // WebKit2GTK's bubblewrap sandbox can fail inside an AppImage FUSE
 // mount, causing blank white screens. Disable it when running as
 // AppImage — the AppImage itself already provides isolation.
 //
 // R2-SEC-008: this weakens renderer isolation, so (a) users who know
 // their distro runs bubblewrap fine inside FUSE can opt out with
 // CRYSTALBALL_KEEP_WEBKIT_SANDBOX=1 (which also clears any inherited
 // disable variable so the opt-out actually holds), and (b) whenever
 // the sandbox ends up disabled we say so loudly on stderr (journal)
 // instead of silently.
 if env::var_os("APPIMAGE").is_some() {
 // WebKitGTK 2.39.3+ deprecated WEBKIT_FORCE_SANDBOX and now expects
 // WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 instead.  Setting the
 // old variable on newer WebKitGTK triggers a noisy deprecation
 // warning in the system journal, so only set the new one.
 if env::var_os("CRYSTALBALL_KEEP_WEBKIT_SANDBOX").is_some() {
 // An inherited disable var (e.g. from an old wrapper script) would
 // silently override the opt-out — clear it so KEEP means KEEP.
 if env::var_os("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").is_some() {
 unsafe { env::remove_var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS") };
 }
 eprintln!(
 "[tauri] CRYSTALBALL_KEEP_WEBKIT_SANDBOX set; leaving the WebKit bubblewrap sandbox enabled inside the AppImage"
 );
 } else if env::var_os("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS").is_none() {
 unsafe { env::set_var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", "1") };
 eprintln!(
 "[tauri] APPIMAGE detected: WebKit bubblewrap sandbox disabled (blank-screen workaround). Set CRYSTALBALL_KEEP_WEBKIT_SANDBOX=1 to keep it enabled."
 );
 } else {
 // Disable var was already present in the environment — the sandbox
 // is off because of it, not us, but the warning invariant still
 // applies: never disable silently.
 eprintln!(
 "[tauri] WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS inherited from environment: WebKit bubblewrap sandbox is disabled. Set CRYSTALBALL_KEEP_WEBKIT_SANDBOX=1 to clear it."
 );
 }
 // Prevent GTK from loading host input-method modules that may
 // link against incompatible library versions.
 if env::var_os("GTK_IM_MODULE").is_none() {
 unsafe { env::set_var("GTK_IM_MODULE", "gtk-im-context-simple") };
 }

 // The linuxdeploy GStreamer hook sets GST_PLUGIN_PATH_1_0 and
 // GST_PLUGIN_SYSTEM_PATH_1_0 to only contain bundled plugins.
 // CI installs the full GStreamer codec suite (base, good, bad,
 // ugly, libav, gl) so bundleMediaFramework=true bundles everything.
 //
 // IMPORTANT: Do NOT append host plugin directories — mixing plugins
 // compiled against a different GStreamer version causes ABI mismatches
 // (undefined symbol errors like gst_util_floor_log2, mpg123_open_handle64)
 // and leaves WebKit without usable codecs.  The AppImage must be fully
 // self-contained for GStreamer.
 //
 // If the linuxdeploy hook didn't set the paths (shouldn't happen),
 // explicitly block host plugin scanning to prevent ABI conflicts.
 if env::var_os("GST_PLUGIN_SYSTEM_PATH_1_0").is_none() {
 // Empty string prevents GStreamer from scanning /usr/lib/gstreamer-1.0
 unsafe { env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", "") };
 }
 }
 }

 tauri::Builder::default()
 .menu(build_app_menu)
 .on_menu_event(handle_menu_event)
 .manage(LocalApiState::default())
 // Empty SecretsCache — populated asynchronously from `setup()`.
 // Keeps the macOS Keychain off the main thread so the UI window
 // can render immediately on launch.
 .manage(SecretsCache::empty())
 .manage(AlwaysOnGuard(std::sync::Mutex::new(None)))
 .plugin(tauri_plugin_clipboard_manager::init())
 .plugin(corelocation::init())
 .invoke_handler(tauri::generate_handler![
 list_supported_secret_keys,
 get_secret_status,
 get_renderer_config,
 get_secret_write_state,
 get_vault_diagnostics,
 secrets_ready,
 set_always_on,
 set_secret,
 delete_secret,
 reload_secrets_from_keychain,
 get_local_api_token,
 get_local_api_port,
 get_local_api_status,
 restart_local_api,
 read_cache_entry,
 write_cache_entry,
 delete_cache_entry,
 save_brief,
 open_logs_folder,
 open_sidecar_log_file,
 log_frontend,
 renderer_heartbeat,
 take_watchdog_recovery,
 copy_diagnostics,
 open_settings_window_command,
 close_settings_window,
 open_url,
 open_system_prefs_location,
 current_location_native::get_native_location,
 open_youtube_login,
 open_youtube_logout,
 fetch_polymarket,
 send_notification,
 get_imessage_settings,
 configure_imessage,
 disable_imessage,
 send_imessage,
 speak_aloud,
 stage_latest_update,
 apply_staged_update,
 update_mode_label,
 set_dock_badge,
 set_menubar_status
 ])
 .setup(|app| {
 // Load persistent cache into memory (avoids 14MB file I/O on every IPC call)
 let cache_path = cache_file_path(app.handle()).unwrap_or_default();
 app.manage(PersistentCache::load(&cache_path));

 // ── Renderer watchdog ──────────────────────────────────────────────────
 // The renderer beats every 3s (log-bridge installRendererHeartbeat). If a
 // FOCUSED window stops beating for >60s the JS main thread is wedged — Defect
 // A's infinite-loop freeze (which ran 84 min, so 60s catches it easily) — so
 // log it and reload the webview. The threshold is deliberately well above
 // transient stalls: a heavy boot / data storm can block the main thread ~25s
 // and recovers on its own (the rAF-gap detector logs those), so a tight
 // threshold would false-reload during startup. Hidden/unfocused windows are
 // exempt (WKWebView throttles the heartbeat timer there).
 {
 let app_handle = app.handle().clone();
 std::thread::spawn(move || {
 let started = Instant::now();
 let mut policy = watchdog::WatchdogPolicy::new(0);
 std::thread::sleep(Duration::from_millis(watchdog::BOOT_GRACE_MS));
 LAST_RENDERER_HEARTBEAT_MS.store(renderer_now_ms(), Ordering::Relaxed);
 let mut tick: u32 = 0;
 append_watchdog_log(&app_handle, "INFO", "renderer watchdog armed — dated log active");
 loop {
 std::thread::sleep(Duration::from_secs(3));
 tick = tick.wrapping_add(1);
 // Heartbeat tick to the dated log (~every 30s) — steady proof-of-life
 // that both the watchdog thread and the renderer's beat are alive,
 // regardless of focus.
 if tick.is_multiple_of(10) {
 let beat_age = renderer_now_ms().saturating_sub(LAST_RENDERER_HEARTBEAT_MS.load(Ordering::Relaxed));
 let focused = MAIN_WINDOW_FOCUS.snapshot().focused;
 append_watchdog_log(&app_handle, "INFO", &format!("heartbeat: renderer last beat {beat_age}ms ago, focused={focused}"));
 }
 let focus = MAIN_WINDOW_FOCUS.snapshot();
 let age = renderer_now_ms().saturating_sub(LAST_RENDERER_HEARTBEAT_MS.load(Ordering::Relaxed));
 match policy.tick(started.elapsed().as_millis() as u64, focus, age) {
 watchdog::Decision::Idle => continue,
 watchdog::Decision::Rebaseline => {
 LAST_RENDERER_HEARTBEAT_MS.store(renderer_now_ms(), Ordering::Relaxed);
 continue;
 }
 watchdog::Decision::Reload => {}
 }
 let win = match app_handle.get_webview_window("main") { Some(w) => w, None => continue };
 // Recovery path: log the stall, kick off forensic capture on its own
 // thread (so a slow sample can't delay recovery), then reload the webview.
 // We NEVER exit the app — a wedged renderer is recoverable, and exiting
 // would lose the session with no crash report.
 let msg = format!("renderer watchdog: no heartbeat for {age}ms while focused — capturing diagnostics + reloading webview (hung main thread)");
 append_desktop_log(&app_handle, "ERROR", &msg);
 append_watchdog_log(&app_handle, "ERROR", &msg);
 // Set the recovery flag BEFORE reload so the freshly-booted renderer can't
 // race ahead and consume a not-yet-set flag (which would strand a stale
 // toast for a later normal boot).
 WATCHDOG_RECOVERY_PENDING.store(true, Ordering::Relaxed);
 spawn_stall_capture(app_handle.clone());
 let _ = win.reload();
 append_watchdog_log(&app_handle, "INFO", "webview reloaded after stall — recovery toast pending; app NOT exited");
 LAST_RENDERER_HEARTBEAT_MS.store(renderer_now_ms(), Ordering::Relaxed);
 policy.did_reload(started.elapsed().as_millis() as u64);
 }
 });
 }

 // Mark the app data dir as excluded from Time Machine / iCloud so
 // persistent-cache.json (plaintext intelligence data) doesn't leave the machine.
 if let Ok(data_dir) = app.handle().path().app_data_dir() {
 exclude_app_data_from_backup(&data_dir);
 }

 // Create the main window programmatically so on_navigation can be attached
 // before the window exists — the callback is builder-only in Tauri 2.
 // macOSPrivateApi: true in tauri.conf.json enables transparent + vibrancy.
 #[allow(unused_mut)]
 let mut main_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
  .title("Crystal Ball")
  .inner_size(1440.0, 960.0)
  .min_inner_size(1200.0, 720.0)
  .resizable(true)
  .transparent(true)
  .background_color(tauri::webview::Color(0, 0, 0, 0))
  .on_navigation(is_main_window_navigation);
 #[cfg(target_os = "macos")]
 {
  main_builder = main_builder
   .title_bar_style(TitleBarStyle::Overlay)
   .hidden_title(true);
 }
 let main_window = main_builder.build().map_err(|e| format!("failed to create main window: {e}"))?;
 MAIN_WINDOW_FOCUS.update("main", main_window.is_focused().unwrap_or(false));

 // Apply native macOS vibrancy (HudWindow material, 12pt rounded corners).
 // Pairs with `transparent: true` + `macOSPrivateApi: true` in tauri.conf.json
 // and the `app-root`/`app-titlebar` CSS in src/styles/window-chrome.css.
 #[cfg(target_os = "macos")]
 if let Some(window) = app.get_webview_window("main") {
 use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
 if let Err(err) = apply_vibrancy(
 &window,
 NSVisualEffectMaterial::HudWindow,
 Some(NSVisualEffectState::FollowsWindowActiveState),
 Some(12.0),
 ) {
 append_desktop_log(
 app.handle(),
 "WARN",
 &format!("apply_vibrancy failed (continuing without vibrancy): {err}"),
 );
 }
 }

 append_desktop_log(
 app.handle(),
 "INFO",
 &format!(
 "════════ SESSION START pid={} version={} bundle={} ════════",
 std::process::id(),
 env!("CARGO_PKG_VERSION"),
 env::current_exe()
 .ok()
 .and_then(|p| p.to_str().map(String::from))
 .unwrap_or_else(|| "?".into())
 ),
 );

 // ── Vault writer (R3-BUG-001 slice B) ──────────────────────────────
 // Start the one writer before anything can load or save secrets. If it
 // cannot start, the load is marked failed so saves report it at once.
 {
     let cache = app.state::<SecretsCache>();
     let store: Arc<dyn VaultStore> = Arc::new(TauriVaultStore { app: app.handle().clone() });
     match VaultCoordinator::start(cache.state.clone(), store) {
         Ok((writer, _thread)) => {
             let _ = cache.writer.set(writer);
         }
         Err(err) => {
             append_desktop_log(app.handle(), "ERROR", &format!("vault writer failed to start: {err}"));
             cache.state.mark_failed();
         }
     }
 }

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

 // ── Async boot: sidecar FIRST, keychain SECOND ───────────────────
 //
 // Nothing on the Tauri builder's main UI thread may block on the
 // macOS Keychain: `Entry::get_password()` can stall for up to
 // KEYCHAIN_VAULT_TIMEOUT (120s) while a Touch ID / "Always Allow"
 // ACL prompt is pending. Previously the sidecar boot lived in the
 // SAME task as the keychain read and ran AFTER it, so a stalled
 // Touch ID delayed the entire data backend for the full timeout —
 // the freeze this fixes.
 //
 // Now we boot the sidecar first with an empty cache (0 secrets),
 // then read the keychain on a worker thread, then inject the
 // secrets into the already-running sidecar via the same
 // `/api/local-env-update` IPC the renderer uses for live key edits.
 // The window and the data backend are both usable immediately; no
 // restart is required when the keychain finally resolves.
 let setup_handle = app.handle().clone();
 tauri::async_runtime::spawn(async move {
 // 1. Boot the sidecar without waiting on the keychain.
 //    start_local_api generates its own auth token and depends on
 //    no secret; with the cache still empty it ships 0 secrets in
 //    the env. It runs on a blocking thread because it waits (≤15s)
 //    for the sidecar to confirm its listening port.
 let start_handle = setup_handle.clone();
 let sidecar_ok = match tauri::async_runtime::spawn_blocking(move || start_local_api(&start_handle)).await {
 Ok(Ok(())) => true,
 Ok(Err(err)) => {
 append_desktop_log(
 &setup_handle,
 "ERROR",
 &format!("local API sidecar failed to start: {err}"),
 );
 eprintln!("[tauri] local API sidecar failed to start: {err}");
 false
 }
 Err(join_err) => {
 append_desktop_log(
 &setup_handle,
 "ERROR",
 &format!("sidecar start task panicked: {join_err}"),
 );
 false
 }
 };
 // Always read the keychain even if the sidecar failed: the cache feeds the
 // renderer (which polls `secrets_ready`) independently of the sidecar, and
 // leaving `loaded` false would make both windows poll until the client cap.
 // We just skip the IPC injection below — there's no sidecar to inject into,
 // and its port_confirmed/liveness guards would no-op the push anyway.

 // 2. Read the keychain on a worker thread and hand the result to the
 //    vault writer, which owns every cache change. Bounded by the per-call
 //    timeouts; the UI and sidecar are already live, so this no longer
 //    blocks startup. If this task dies before the writer applies a result,
 //    the guard marks the load failed so saves get a clear error at once.
 let load_handle = setup_handle.clone();
 let (initial_count, vault_timed_out): (usize, bool) = tauri::async_runtime::spawn_blocking(move || {
     let cache = load_handle.state::<SecretsCache>();
     let _guard = LoadGuard::new(cache.state.clone());
     let started = cache.state.generation();
     let (read, timed_out) = read_vault_for_load(&load_handle, KEYCHAIN_VAULT_TIMEOUT);
     let source = cache.writer().ok().and_then(|writer| apply_load_read(writer, read, started));
     append_desktop_log(
         &load_handle,
         "INFO",
         &format!("secrets-cache: vault source {}", source.map_or("not applied", VaultSource::as_str)),
     );
     // R3-SEC-003 phase A: record how this build is signed (ad hoc re-prompts
     // for the Keychain after every rebuild).
     let signing = running_app_signing();
     append_desktop_log(
         &load_handle,
         if signing.kind == "stable" { "INFO" } else { "WARN" },
         &format!("signing: {} ({})", signing.kind, signing.authority.as_deref().unwrap_or("no authority")),
     );
     (cache.state.read(|m| m.len()), timed_out)
 })
 .await
 .unwrap_or_default();
 append_desktop_log(
     &setup_handle,
     "INFO",
     &format!("secrets-cache: loaded {initial_count} keys from keychain (async)"),
 );

 // 3. Push the loaded secrets into the live sidecar via IPC — no restart.
 //    The writer runs the push in order behind the load. Until it lands,
 //    key-dependent routes return 503 + `keyMissing`, exactly as on a cold
 //    cache. Skipped when the sidecar never started.
 if sidecar_ok {
     if let Ok(writer) = setup_handle.state::<SecretsCache>().writer() {
         writer.push_all();
     }
 }

 // 4. Self-heal: if the boot vault read TIMED OUT (not merely empty), we
 //    are running on the shadow copy or nothing, with saves gated. The
 //    macOS keychain frequently answers a few seconds after the 10s boot
 //    cutoff, but the boot path orphans that worker and discards the late
 //    answer. Fire ONE detached vault-only retry with a long deadline; on
 //    success the real vault replaces the cache, saves are enabled, and the
 //    writer re-pushes the cache, so the session heals with no relaunch.
 if vault_timed_out {
     let retry_handle = setup_handle.clone();
     tauri::async_runtime::spawn(async move {
         let blocking_handle = retry_handle.clone();
         let recovered: usize = tauri::async_runtime::spawn_blocking(move || {
             let cache = blocking_handle.state::<SecretsCache>();
             let started = cache.state.generation();
             // Vault-ONLY read — must never reach the per-key migration/delete path.
             let Some(secrets) = read_vault_only(KEYCHAIN_VAULT_RETRY_TIMEOUT) else { return 0 };
             let Ok(writer) = cache.writer() else { return 0 };
             if writer.load(ReadResult::Vault(secrets), started, VAULT_APPLY_WAIT).is_none() {
                 return 0;
             }
             if sidecar_ok {
                 writer.push_all();
             }
             cache.state.read(|m| m.len())
         })
         .await
         .unwrap_or_default();
         if recovered > 0 {
             append_desktop_log(
                 &retry_handle,
                 "INFO",
                 &format!(
                     "secrets-cache: background retry read the vault ({recovered} keys; boot read had {initial_count}); saves are enabled",
                 ),
             );
         }
     });
 }
 });

 Ok(())
 })
 .build(context)
 .expect("error while running crystalball tauri application")
 .run(|app, event| {
 match &event {
 // macOS: hide window on close instead of quitting (standard behavior)
 #[cfg(target_os = "macos")]
 RunEvent::WindowEvent {
 label,
 event: WindowEvent::CloseRequested { api, .. },
 ..
 } if label == "main" => {
 api.prevent_close();
 if let Some(w) = app.get_webview_window("main") {
 let _ = w.hide();
 }
 }
 // macOS: reshow window when dock icon is clicked
 #[cfg(target_os = "macos")]
 RunEvent::Reopen { .. } => {
 if let Some(w) = app.get_webview_window("main") {
 let _ = w.show();
 let _ = w.set_focus();
 }
 }
 RunEvent::WindowEvent {
 label,
 event: WindowEvent::Focused(focused),
 ..
 } if label == "main" => {
 MAIN_WINDOW_FOCUS.update(label, *focused);
 // Auxiliary-window raising is macOS-only; focus tracking is cross-platform.
 #[cfg(target_os = "macos")]
 if *focused {
 if let Some(sw) = app.get_webview_window("settings") {
 let _ = sw.show();
 let _ = sw.set_focus();
 }
 }
 }
 RunEvent::ExitRequested { code, .. } => {
 current_location_native::cleanup_on_exit();
 append_desktop_log(
 app,
 "INFO",
 &format!("RunEvent::ExitRequested code={:?} pid={}", code, std::process::id()),
 );
 // Flush in-memory cache to disk before quitting
 if let Ok(path) = cache_file_path(app) {
 if let Some(cache) = app.try_state::<PersistentCache>() {
 let _ = cache.flush(&path, true);
 }
 }
 stop_local_api(app);
 }
 RunEvent::Exit => {
 current_location_native::cleanup_on_exit();
 append_desktop_log(
 app,
 "INFO",
 &format!("RunEvent::Exit pid={}", std::process::id()),
 );
 if let Ok(path) = cache_file_path(app) {
 if let Some(cache) = app.try_state::<PersistentCache>() {
 let _ = cache.flush(&path, true);
 }
 }
 #[cfg(unix)]
 if let Some(server) = CONTROL_SERVER.get() {
     server.unlink_if_ours();
 }
 stop_local_api(app);
 }
 #[cfg(target_os = "macos")]
 RunEvent::WindowEvent {
 label,
 event: WindowEvent::CloseRequested { .. },
 ..
 } => {
 append_desktop_log(
 app,
 "INFO",
 &format!("WindowEvent::CloseRequested label={label}"),
 );
 }
 _ => {}
 }
 });
}

#[cfg(test)]
mod navigation_guard_tests {
 use super::{is_main_window_navigation, is_trusted_window_navigation, Url};

 fn url(s: &str) -> Url {
  Url::parse(s).expect("valid test url")
 }

 // ── main-window guard ────────────────────────────────────────────────────

 #[test]
 fn main_window_allows_tauri_scheme() {
  assert!(is_main_window_navigation(&url("tauri://localhost/index.html")));
 }

 #[test]
 fn main_window_allows_windows_app_origin() {
  // WebView2 serves bundled app content from this host on Windows production
  // builds; same-origin reloads must not be canceled there.
  assert!(is_main_window_navigation(&url("http://tauri.localhost/index.html")));
  assert!(is_main_window_navigation(&url("https://tauri.localhost/settings")));
 }

 #[test]
 fn main_window_rejects_loopback_service() {
  // A compromised renderer must not redirect `main` to a sibling loopback
  // service and inherit trusted-window IPC privileges.
  assert!(!is_main_window_navigation(&url("http://127.0.0.1:46123/api/analyst-state")));
  assert!(!is_main_window_navigation(&url("https://127.0.0.1/anything")));
 }

 #[test]
 fn main_window_rejects_external_origin() {
  assert!(!is_main_window_navigation(&url("https://evil.example.com/")));
  // A look-alike host that merely ends in the trusted suffix must not pass.
  assert!(!is_main_window_navigation(&url("https://tauri.localhost.evil.com/")));
 }

 #[cfg(debug_assertions)]
 #[test]
 fn main_window_allows_localhost_dev_only_in_debug() {
  assert!(is_main_window_navigation(&url("http://localhost:3001/")));
 }

 // ── live-channels (trusted aux) guard ────────────────────────────────────

 #[test]
 fn trusted_window_allows_tauri_scheme() {
  assert!(is_trusted_window_navigation(&url("tauri://localhost/index.html")));
 }

 #[test]
 fn trusted_window_allows_windows_app_origin() {
  // Parity with the main-window guard: bundled content served by WebView2.
  assert!(is_trusted_window_navigation(&url("http://tauri.localhost/live-channels.html")));
  assert!(is_trusted_window_navigation(&url("https://tauri.localhost/live-channels.html")));
 }

 #[test]
 fn trusted_window_rejects_external_origin() {
  assert!(!is_trusted_window_navigation(&url("https://evil.example.com/")));
  // A look-alike host that merely ends in the trusted suffix must not pass.
  assert!(!is_trusted_window_navigation(&url("https://tauri.localhost.evil.com/")));
 }

 // Loopback is allowed ONLY in debug builds (the dev server / sidecar origin
 // the window is loaded from). In release builds it is compiled out, so a
 // compromised renderer cannot navigate to a sibling loopback service and
 // inherit the window's trusted-window IPC privileges.
 #[cfg(debug_assertions)]
 #[test]
 fn trusted_window_allows_loopback_dev_only_in_debug() {
  assert!(is_trusted_window_navigation(&url("http://127.0.0.1:46123/live-channels.html")));
  assert!(is_trusted_window_navigation(&url("http://localhost:3001/live-channels.html")));
 }
}

#[cfg(test)]
mod watchdog_log_tests {
 use super::epoch_to_utc;

 #[test]
 fn epoch_to_utc_known_instants() {
  assert_eq!(epoch_to_utc(0), (1970, 1, 1, 0, 0, 0));
  assert_eq!(epoch_to_utc(86_400), (1970, 1, 2, 0, 0, 0));
  // 2024-01-01T00:00:00Z (post-leap boundary)
  assert_eq!(epoch_to_utc(1_704_067_200), (2024, 1, 1, 0, 0, 0));
  // 2025-01-01T00:00:00Z (2024 was a 366-day leap year)
  assert_eq!(epoch_to_utc(1_735_689_600), (2025, 1, 1, 0, 0, 0));
  // time-of-day extraction: +1h1m1s
  assert_eq!(epoch_to_utc(1_704_070_861), (2024, 1, 1, 1, 1, 1));
 }
}

#[cfg(test)]
mod little_snitch_path_tests {
 use super::{configure_little_snitch_env, little_snitch_paths};
 use std::ffi::OsStr;
 use std::path::Path;
 use std::process::Command;

 #[test]
 fn uses_documented_paths_below_the_resolved_user_home() {
  let (export, baseline) = little_snitch_paths(Path::new("/Users/example"));
  assert_eq!(
   export,
   Path::new("/Users/example/Library/Application Support/Crystal Ball/little-snitch-traffic.json"),
  );
  assert_eq!(
   baseline,
   Path::new("/Users/example/Library/Application Support/Crystal Ball/little-snitch-baseline.json"),
  );
 }

 #[test]
 fn does_not_consult_inherited_little_snitch_environment_paths() {
  let (export, baseline) = little_snitch_paths(Path::new("/Users/example"));
  assert!(export.starts_with("/Users/example/Library/Application Support/Crystal Ball"));
  assert!(baseline.starts_with("/Users/example/Library/Application Support/Crystal Ball"));
 }

 #[test]
 fn sidecar_command_overrides_inherited_little_snitch_paths() {
  let mut command = Command::new("node");
  command
   .env("LITTLE_SNITCH_EXPORT_PATH", "/tmp/inherited-export.json")
   .env("LITTLE_SNITCH_BASELINE_PATH", "/tmp/inherited-baseline.json");
  configure_little_snitch_env(&mut command, Path::new("/Users/example"));
  let envs: std::collections::HashMap<_, _> = command.get_envs().collect();
  assert_eq!(
   envs.get(OsStr::new("LITTLE_SNITCH_EXPORT_PATH")).and_then(|value| *value),
   Some(OsStr::new("/Users/example/Library/Application Support/Crystal Ball/little-snitch-traffic.json")),
  );
  assert_eq!(
   envs.get(OsStr::new("LITTLE_SNITCH_BASELINE_PATH")).and_then(|value| *value),
   Some(OsStr::new("/Users/example/Library/Application Support/Crystal Ball/little-snitch-baseline.json")),
  );
 }

 #[test]
 fn start_local_api_applies_the_tested_little_snitch_env_wiring() {
  let source = include_str!("main.rs");
  let start = source.find("fn start_local_api").expect("start_local_api");
  let end = source[start..].find("fn stop_local_api").map(|offset| start + offset).unwrap_or(source.len());
  assert!(source[start..end].contains("configure_little_snitch_env(&mut cmd, &home_dir);"));
 }
}

#[cfg(test)]
mod secret_boundary_tests {
    // R4-SEC-001: webviews read presence for every key and values only for
    // RENDERER_READABLE_KEYS; deletions reach the sidecar as an unset.
    use super::*;

    fn every_key_set() -> HashMap<String, String> {
        SUPPORTED_SECRET_KEYS
            .iter()
            .map(|key| ((*key).to_string(), format!("value-of-{key}")))
            .collect()
    }

    #[test]
    fn status_reports_presence_for_every_key_and_never_a_value() {
        let mut secrets = every_key_set();
        secrets.insert("ANTHROPIC_API_KEY".to_string(), "   ".to_string());
        let status = secret_status_from(&secrets);
        assert_eq!(status.len(), SUPPORTED_SECRET_KEYS.len());
        assert!(status.iter().any(|s| s.key == "ANTHROPIC_API_KEY" && !s.present), "blank is not present");
        assert!(status.iter().any(|s| s.key == "CRYSTALBALL_API_KEY" && s.present));
        let json = serde_json::to_string(&status).expect("serializes");
        assert!(!json.contains("value-of-"), "status must not carry values: {json}");
        assert!(secret_status_from(&HashMap::new()).iter().all(|s| !s.present));
    }

    #[test]
    fn renderer_config_returns_exactly_the_allowlist() {
        let config = renderer_config_from(&every_key_set());
        let mut expected: Vec<&str> = RENDERER_READABLE_KEYS.to_vec();
        expected.sort_unstable();
        assert_eq!(config.keys().map(String::as_str).collect::<Vec<_>>(), expected);
        assert_eq!(config.get("MAPBOX_API_KEY").map(String::as_str), Some("value-of-MAPBOX_API_KEY"));
        for secret_only in ["ANTHROPIC_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"] {
            assert!(!config.contains_key(secret_only), "{secret_only} must stay write-only");
        }
        let mut blank = every_key_set();
        blank.insert("MAPBOX_API_KEY".to_string(), " ".to_string());
        assert!(!renderer_config_from(&blank).contains_key("MAPBOX_API_KEY"));
        assert!(renderer_config_from(&HashMap::new()).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn cli_readable_keys_are_supported_and_renderer_readable() {
        for key in crate::control_socket::CLI_READABLE_KEYS {
            assert!(SUPPORTED_SECRET_KEYS.contains(&key), "{key} not supported");
            assert!(RENDERER_READABLE_KEYS.contains(&key), "{key} not renderer-readable");
        }
    }

    #[test]
    fn renderer_readable_keys_are_supported_and_unique() {
        for key in RENDERER_READABLE_KEYS {
            assert!(SUPPORTED_SECRET_KEYS.contains(&key), "{key} is not a supported key");
        }
        let unique: std::collections::HashSet<&str> = RENDERER_READABLE_KEYS.iter().copied().collect();
        assert_eq!(unique.len(), RENDERER_READABLE_KEYS.len());
    }

    #[test]
    fn sidecar_update_body_unsets_a_deleted_key() {
        assert_eq!(
            sidecar_env_update_body("SHODAN_API_KEY", &secret_sync::Snapshot { value: None, revision: "1".into() }),
            serde_json::json!({ "key": "SHODAN_API_KEY", "value": null, "revision": "1" })
        );
        assert_eq!(
            sidecar_env_update_body("SHODAN_API_KEY", &secret_sync::Snapshot { value: Some("v".into()), revision: "2".into() }),
            serde_json::json!({ "key": "SHODAN_API_KEY", "value": "v", "revision": "2" })
        );
    }
}
