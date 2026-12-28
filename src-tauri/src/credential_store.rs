//! Linux-only evaluated synchronous encrypted Secret Service adapter.
//! macOS and Windows continue to import the original keyring crate directly.
#[cfg(target_os = "linux")]
mod linux {
    use crate::credential_lookup::{attributes, exact_then_legacy, unique, unlock_before_create};
    use dbus_secret_service::{EncryptionType, Error as DbusError, Item, SecretService};
    use std::fmt;

    /// Same absence vs storage-failure categories as the existing caller. Do
    /// not include secret bytes, item identifiers or provider errors in logs.
    #[derive(Debug)]
    pub(crate) enum Error {
        NoEntry,
        NoStorageAccess(Box<dyn std::error::Error + Send + Sync>),
        PlatformFailure(Box<dyn std::error::Error + Send + Sync>),
        Ambiguous,
        BadEncoding,
    }

    impl fmt::Display for Error {
        fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str(match self {
                Self::NoEntry => "No matching entry found in secure storage",
                Self::NoStorageAccess(_) => "Couldn't access platform secure storage",
                Self::PlatformFailure(_) => "Platform secure storage failure",
                Self::Ambiguous => "Entry is matched by multiple credentials",
                Self::BadEncoding => "Data is not UTF-8 encoded",
            })
        }
    }

    impl std::error::Error for Error {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            match self {
                Self::NoStorageAccess(err) | Self::PlatformFailure(err) => Some(err.as_ref()),
                _ => None,
            }
        }
    }

    fn platform_failure(error: DbusError) -> Error {
        Error::PlatformFailure(Box::new(error))
    }

    // Match keyring 3.6.3's actual decode_error classifications. In particular
    // a missing collection/object, locked object, or dismissed prompt does not
    // establish an absent credential. Only a successful empty search does.
    fn decode_error(error: DbusError) -> Error {
        match error {
            DbusError::Locked | DbusError::NoResult | DbusError::Prompt => {
                Error::NoStorageAccess(Box::new(error))
            }
            _ => platform_failure(error),
        }
    }

    pub(crate) struct Entry {
        service: String,
        user: String,
    }

    impl Entry {
        pub(crate) fn new(service: &str, user: &str) -> Result<Self, Error> {
            // No store lookup, connection or prompt at construction; preserve
            // the original app's worker ownership and existing timeout boundary.
            Ok(Self {
                service: service.to_owned(),
                user: user.to_owned(),
            })
        }

        fn connect() -> Result<SecretService, Error> {
            // Never negotiate plaintext. crypto-rust is enabled for Linux only.
            SecretService::connect(EncryptionType::Dh).map_err(platform_failure)
        }

        fn with_matching<T>(
            &self,
            service: &SecretService,
            apply: impl Fn(&Item<'_>) -> Result<T, Error>,
        ) -> Result<T, Error> {
            exact_then_legacy(
                || {
                    let found = service
                        .search_items(attributes(&self.service, &self.user, true))
                        .map_err(decode_error)?;
                    let entries = found
                        .unlocked
                        .into_iter()
                        .map(|item| (item, false))
                        .chain(found.locked.into_iter().map(|item| (item, true)));
                    match unique(entries, Error::Ambiguous)? {
                        Some((item, locked)) => {
                            if locked {
                                item.unlock().map_err(decode_error)?;
                            }
                            apply(&item).map(Some)
                        }
                        None => Ok(None),
                    }
                },
                || {
                    // Historical keyring fallback: ONLY the default collection,
                    // never a service-wide targetless lookup. A legacy locked
                    // item is not proactively unlocked, as in keyring 3.6.3.
                    let default = service.get_default_collection().map_err(decode_error)?;
                    let found = default
                        .search_items(attributes(&self.service, &self.user, false))
                        .map_err(decode_error)?;
                    match unique(found, Error::Ambiguous)? {
                        Some(item) => apply(&item).map(Some),
                        None => Ok(None),
                    }
                },
            )?
            .ok_or(Error::NoEntry)
        }

        pub(crate) fn get_password(&self) -> Result<String, Error> {
            let service = Self::connect()?;
            self.with_matching(&service, |item| {
                let bytes = item.get_secret().map_err(decode_error)?;
                String::from_utf8(bytes).map_err(|_| Error::BadEncoding)
            })
        }

        pub(crate) fn set_password(&self, password: &str) -> Result<(), Error> {
            let service = Self::connect()?;
            match self.with_matching(&service, |item| {
                item.set_secret(password.as_bytes(), "text/plain")
                    .map_err(decode_error)
            }) {
                Ok(()) => Ok(()),
                Err(Error::NoEntry) => {
                    // The preceding lookup established genuine absence in the
                    // existing default collection. Preserve the old keyring item
                    // identity and metadata and do not recreate missing stores.
                    let default = service.get_default_collection().map_err(decode_error)?;
                    // Keyring 3.6.3's get_collection unlocks a locked collection
                    // before first creation. Preserve the successful authorized
                    // path, but do not retry a denied/failed unlock.
                    unlock_before_create(default.is_locked().map_err(decode_error), || {
                        default.unlock().map_err(decode_error)
                    })?;
                    let mut attrs = attributes(&self.service, &self.user, true);
                    attrs.insert("application", "rust-keyring");
                    let label = format!("{}@{}:default (keyring v3.6.3)", self.user, self.service);
                    default
                        .create_item(&label, attrs, password.as_bytes(), true, "text/plain")
                        .map_err(platform_failure)?;
                    Ok(())
                }
                Err(error) => Err(error),
            }
        }

        pub(crate) fn delete_credential(&self) -> Result<(), Error> {
            let service = Self::connect()?;
            self.with_matching(&service, |item| item.delete().map_err(decode_error))
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) use linux::{Entry, Error};
