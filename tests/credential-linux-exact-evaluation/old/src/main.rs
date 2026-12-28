//! Evaluation only: exact existing keyring entry API, no application code.
use keyring::{Entry, Error};
const SERVICE: &str = "cb-compat-fixture-only";
fn code(error: Error) -> u8 {
    match error {
        Error::NoEntry => 3,
        Error::Ambiguous(_) => 5,
        Error::BadEncoding(_) => 8,
        Error::NoStorageAccess(error) => match error.downcast_ref::<dbus_secret_service::Error>() {
            Some(dbus_secret_service::Error::Prompt) => 10,
            Some(dbus_secret_service::Error::Locked) => 11,
            Some(dbus_secret_service::Error::NoResult) => 12,
            _ => 9,
        },
        _ => 4,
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
    let entry = match Entry::new(SERVICE, &args[2]) {
        Ok(e) => e,
        Err(e) => return code(e).into(),
    };
    // Exact published 3.6.3 combo-feature default builder returns
    // SsCredential, not the keyutils wrapper. Assert the actual runtime type
    // before touching storage; if upstream behavior differs HOLD, never
    // exercise kernel keyrings outside this private D-Bus fixture.
    if !entry
        .get_credential()
        .is::<keyring::secret_service::SsCredential>()
    {
        return 7.into();
    }
    let result = match args[1].as_str() {
        "get" => entry.get_password().map(|value| value == args[3]),
        "set" => entry.set_password(&args[3]).map(|_| true),
        "delete" => entry.delete_credential().map(|_| true),
        _ => return 2.into(),
    };
    match result {
        Ok(true) => 0.into(),
        Ok(false) => 6.into(),
        Err(e) => code(e).into(),
    }
}
