//! Evaluation only: scoped low-level compatibility path plus explicit native-store probe.
use dbus_secret_service::{EncryptionType, Item, SecretService};
use keyring_core::{api::CredentialStoreApi, Error};
use std::collections::HashMap;
const SERVICE: &str = "cb-compat-fixture-only";
fn attrs(user: &str, target: bool) -> HashMap<&str, &str> {
    let mut a = HashMap::from([("service", SERVICE), ("username", user)]);
    if target {
        a.insert("target", "default");
    }
    a
}
// 3 = confirmed absent, 4 = storage error, 5 = ambiguous; never search all
// collections without target. On legacy lookup, preserve old default-collection
// scope and do not proactively unlock legacy items.
fn matching<T>(
    ss: &SecretService,
    user: &str,
    apply: impl FnOnce(Item<'_>) -> Result<T, u8>,
) -> Result<T, u8> {
    let found = ss.search_items(attrs(user, true)).map_err(|_| 4_u8)?;
    match found.locked.len() + found.unlocked.len() {
        0 => {}
        1 => {
            if let Some(item) = found.unlocked.into_iter().next() {
                return apply(item);
            }
            let item = found.locked.into_iter().next().ok_or(4_u8)?;
            item.unlock().map_err(|_| 4_u8)?;
            return apply(item);
        }
        _ => return Err(5),
    }
    #[cfg(feature = "mutation-global-legacy")]
    {
        // Deliberately incorrect negative control against the PRIVATE synthetic
        // bus only; proves a widened search is caught, never use in production.
        let found = ss.search_items(attrs(user, false)).map_err(|_| 4_u8)?;
        let mut all = found.unlocked;
        all.extend(found.locked);
        match all.len() {
            0 => Err(3),
            1 => apply(all.remove(0)),
            _ => Err(5),
        }
    }
    #[cfg(not(feature = "mutation-global-legacy"))]
    {
        let default = ss.get_default_collection().map_err(|_| 4_u8)?;
        let mut found = default.search_items(attrs(user, false)).map_err(|_| 4_u8)?;
        match found.len() {
            0 => Err(3),
            1 => apply(found.remove(0)),
            _ => Err(5),
        }
    }
}
fn run(op: &str, user: &str, value: &str) -> Result<(), u8> {
    if op == "explicit-get" {
        let store = dbus_secret_service_keyring_store::Store::new().map_err(|_| 4_u8)?;
        let entry = store
            .build(SERVICE, user, Some(&HashMap::from([("target", "default")])))
            .map_err(|_| 4_u8)?;
        let actual = entry.get_password().map_err(|e| match e {
            Error::NoEntry => 3_u8,
            Error::Ambiguous(_) => 5_u8,
            _ => 4_u8,
        })?;
        return if actual == value { Ok(()) } else { Err(6) };
    }
    let ss = SecretService::connect(EncryptionType::Dh).map_err(|_| 4_u8)?;
    if matches!(
        op,
        "check-decoy" | "check-default-exact" | "check-session-exact"
    ) {
        let collection = if op == "check-default-exact" {
            ss.get_default_collection()
        } else {
            ss.get_collection_by_alias("session")
        }
        .map_err(|_| 4_u8)?;
        let mut found = collection
            .search_items(attrs(user, op != "check-decoy"))
            .map_err(|_| 4_u8)?;
        if found.len() != 1 {
            return Err(5);
        }
        let secret = found.remove(0).get_secret().map_err(|_| 4_u8)?;
        return if secret == value.as_bytes() {
            Ok(())
        } else {
            Err(6)
        };
    }
    // Setup only: session collection is a decoy, default collection persists.
    if matches!(op, "seed-legacy" | "seed-decoy" | "seed-exact-decoy") {
        let collection = if op == "seed-legacy" {
            ss.get_default_collection()
        } else {
            ss.get_collection_by_alias("session")
        }
        .map_err(|_| 4_u8)?;
        let mut a = attrs(user, op == "seed-exact-decoy");
        a.insert("application", "rust-keyring");
        collection
            .create_item(
                "Synthetic credential fixture",
                a,
                value.as_bytes(),
                false,
                "text/plain",
            )
            .map_err(|_| 4_u8)?;
        return Ok(());
    }
    match op {
        "get" => {
            let secret = matching(&ss, user, |item| item.get_secret().map_err(|_| 4_u8))?;
            let actual = String::from_utf8(secret).map_err(|_| 4_u8)?;
            if actual == value {
                Ok(())
            } else {
                Err(6)
            }
        }
        "set" => match matching(&ss, user, |item| {
            item.set_secret(value.as_bytes(), "text/plain")
                .map_err(|_| 4_u8)
        }) {
            Ok(()) => Ok(()),
            Err(3) => {
                let default = ss.get_default_collection().map_err(|_| 4_u8)?;
                let mut a = attrs(user, true);
                a.insert("application", "rust-keyring");
                default
                    .create_item(
                        &format!("{user}@{SERVICE}:default (keyring v3.6.3)"),
                        a,
                        value.as_bytes(),
                        true,
                        "text/plain",
                    )
                    .map_err(|_| 4_u8)?;
                Ok(())
            }
            Err(e) => Err(e),
        },
        "delete" => matching(&ss, user, |item| item.delete().map_err(|_| 4_u8)),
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
