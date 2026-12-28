//! Evaluation-only wrapper. The actual production credential modules are copied
//! byte-for-byte from reviewed f5e710a; do not edit or reimplement their behavior.
mod credential_lookup;
mod credential_store;
use credential_store::{Entry, Error};
use dbus_secret_service::{EncryptionType, SecretService};
use std::collections::HashMap;
const SERVICE: &str = "cb-compat-fixture-only";
fn error_code(error: Error) -> u8 {
    match error {
        Error::NoEntry => 3,
        Error::Ambiguous => 5,
        Error::BadEncoding => 8,
        Error::NoStorageAccess(error) => match error.downcast_ref::<dbus_secret_service::Error>() {
            Some(dbus_secret_service::Error::Prompt) => 10,
            Some(dbus_secret_service::Error::Locked) => 11,
            Some(dbus_secret_service::Error::NoResult) => 12,
            _ => 9,
        },
        Error::PlatformFailure(_) => 4,
    }
}
fn attrs(user: &str, target: bool) -> HashMap<&str, &str> {
    let mut attrs = HashMap::from([("service", SERVICE), ("username", user)]);
    if target {
        attrs.insert("target", "default");
    }
    attrs
}
// These setup/probe operations are fixture-only and NEVER candidate CRUD.
// They use the same exact locked encrypted direct library to arrange decoys,
// legacy data and lock state for the actual Entry methods to exercise.
fn fixture(op: &str, user: &str, value: &str) -> Result<(), u8> {
    let ss = SecretService::connect(EncryptionType::Dh).map_err(|_| 4_u8)?;
    match op {
        "lock-default" => {
            let c = ss.get_default_collection().map_err(|_| 4_u8)?;
            c.lock().map_err(|_| 4_u8)?;
            if c.is_locked().map_err(|_| 4_u8)? {
                Ok(())
            } else {
                Err(6)
            }
        }
        "default-locked" | "default-unlocked" => {
            let c = ss.get_default_collection().map_err(|_| 4_u8)?;
            if c.is_locked().map_err(|_| 4_u8)? == (op == "default-locked") {
                Ok(())
            } else {
                Err(6)
            }
        }
        "mixed-duplicate" => {
            let found = ss.search_items(attrs(user, true)).map_err(|_| 4_u8)?;
            if found.locked.len() == 1 && found.unlocked.len() == 1 {
                Ok(())
            } else {
                Err(6)
            }
        }
        "check-decoy" | "check-default-exact" | "check-session-exact" => {
            let c = if op == "check-default-exact" {
                ss.get_default_collection()
            } else {
                ss.get_collection_by_alias("session")
            }
            .map_err(|_| 4_u8)?;
            let mut items = c
                .search_items(attrs(user, op != "check-decoy"))
                .map_err(|_| 4_u8)?;
            if items.len() != 1 {
                return Err(5);
            }
            let bytes = items.remove(0).get_secret().map_err(|_| 4_u8)?;
            if bytes == value.as_bytes() {
                Ok(())
            } else {
                Err(6)
            }
        }
        "seed-legacy" | "seed-decoy" | "seed-exact-decoy" | "seed-invalid" => {
            let c = if matches!(op, "seed-legacy" | "seed-invalid") {
                ss.get_default_collection()
            } else {
                ss.get_collection_by_alias("session")
            }
            .map_err(|_| 4_u8)?;
            let mut a = attrs(user, matches!(op, "seed-exact-decoy" | "seed-invalid"));
            a.insert("application", "rust-keyring");
            let bytes: &[u8] = if op == "seed-invalid" {
                &[0xff, 0xfe]
            } else {
                value.as_bytes()
            };
            c.create_item(
                "Synthetic credential fixture",
                a,
                bytes,
                false,
                "text/plain",
            )
            .map_err(|_| 4_u8)?;
            Ok(())
        }
        "default-missing" => match ss.get_default_collection() {
            Err(dbus_secret_service::Error::NoResult) => Ok(()),
            _ => Err(6),
        },
        _ => Err(2),
    }
}
fn run(op: &str, user: &str, value: &str) -> Result<(), u8> {
    if !matches!(op, "get" | "set" | "delete") {
        return fixture(op, user, value);
    }
    let entry = Entry::new(SERVICE, user).map_err(error_code)?;
    match op {
        "get" => {
            if entry.get_password().map_err(error_code)? == value {
                Ok(())
            } else {
                Err(6)
            }
        }
        "set" => entry.set_password(value).map_err(error_code),
        "delete" => entry.delete_credential().map_err(error_code),
        _ => Err(2),
    }
}
// Refuse accidental standalone execution against a real desktop/session.
fn private_fixture() -> bool {
    let Ok(root) = std::env::var("CB_CREDENTIAL_FIXTURE_ROOT") else {
        return false;
    };
    let path = std::path::Path::new(&root);
    cfg!(target_os = "linux")
        && path.is_absolute()
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("cb-credential-fixture."))
        && std::env::var("HOME").ok().as_deref() == Some(format!("{root}/home").as_str())
        && std::env::var("DBUS_SESSION_BUS_ADDRESS").ok().as_deref()
            == Some(format!("unix:path={root}/bus.sock").as_str())
        && std::env::var("DBUS_SYSTEM_BUS_ADDRESS").ok().as_deref()
            == Some(format!("unix:path={root}/nonexistent-system-bus").as_str())
        && std::env::var("GITHUB_ACTIONS").ok().as_deref() == Some("true")
        && std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() == Some("github-hosted")
}
fn main() -> std::process::ExitCode {
    if !private_fixture() {
        return 2.into();
    }
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 4 || !args[2].starts_with("fixture-") {
        return 2.into();
    }
    run(&args[1], &args[2], &args[3]).err().unwrap_or(0).into()
}
