//! Platform-neutral matching policy for the Linux encrypted credential store.
//! No store, filesystem, process, or connection operations occur in this module.
use std::collections::HashMap;

pub(crate) fn attributes<'a>(
    service: &'a str,
    user: &'a str,
    exact: bool,
) -> HashMap<&'a str, &'a str> {
    let mut attributes = HashMap::from([("service", service), ("username", user)]);
    if exact {
        attributes.insert("target", "default");
    }
    attributes
}

/// Selection of exactly one item is mandatory; an empty result is not an error.
pub(crate) fn unique<T, E>(
    items: impl IntoIterator<Item = T>,
    ambiguous: E,
) -> Result<Option<T>, E> {
    let mut items = items.into_iter();
    let first = items.next();
    if items.next().is_some() {
        Err(ambiguous)
    } else {
        Ok(first)
    }
}

/// Only a successful, empty exact lookup permits the collection-scoped fallback.
/// An error from search, unlock, decoding, or operating on a match NEVER does.
pub(crate) fn exact_then_legacy<T, E>(
    exact: impl FnOnce() -> Result<Option<T>, E>,
    default_collection: impl FnOnce() -> Result<Option<T>, E>,
) -> Result<Option<T>, E> {
    match exact()? {
        Some(value) => Ok(Some(value)),
        None => default_collection(),
    }
}

/// First-write parity: unlock an existing default collection only when the
/// provider confirms it is locked. A failed state check or denied unlock
/// propagates immediately, with no retry or broader collection creation.
pub(crate) fn unlock_before_create<E>(
    locked: Result<bool, E>,
    unlock: impl FnOnce() -> Result<(), E>,
) -> Result<(), E> {
    if locked? {
        unlock()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn identifiers_match_existing_keyring_attributes() {
        assert_eq!(
            attributes("fixture-service", "fixture-user", true),
            HashMap::from([
                ("service", "fixture-service"),
                ("username", "fixture-user"),
                ("target", "default")
            ])
        );
        assert_eq!(
            attributes("fixture-service", "fixture-user", false),
            HashMap::from([("service", "fixture-service"), ("username", "fixture-user")])
        );
    }

    #[test]
    fn exact_match_does_not_search_legacy() {
        let result = exact_then_legacy(
            || Ok::<_, &str>(Some(7)),
            || panic!("legacy lookup must not run"),
        );
        assert_eq!(result, Ok(Some(7)));
    }

    #[test]
    fn true_absence_searches_default_collection_once() {
        let calls = Cell::new(0);
        let result = exact_then_legacy(
            || Ok::<_, &str>(None),
            || {
                calls.set(calls.get() + 1);
                Ok(Some(8))
            },
        );
        assert_eq!(result, Ok(Some(8)));
        assert_eq!(calls.get(), 1);
        let absent = exact_then_legacy(|| Ok::<Option<u8>, &str>(None), || Ok(None));
        assert_eq!(absent, Ok(None));
    }

    #[test]
    fn errors_are_not_absence_and_do_not_trigger_fallback() {
        for error in [
            "storage unavailable",
            "locked",
            "denied",
            "ambiguous",
            "bad encoding",
        ] {
            let result = exact_then_legacy::<u8, _>(
                || Err(error),
                || panic!("legacy lookup must not run on error"),
            );
            assert_eq!(result, Err(error));
        }
        let result = exact_then_legacy::<u8, _>(|| Ok(None), || Err("legacy unavailable"));
        assert_eq!(result, Err("legacy unavailable"));
    }

    #[test]
    fn first_write_unlocks_only_locked_collection_and_propagates_error() {
        let calls = Cell::new(0);
        assert_eq!(
            unlock_before_create(Ok::<_, &str>(true), || {
                calls.set(calls.get() + 1);
                Ok(())
            }),
            Ok(())
        );
        assert_eq!(calls.get(), 1);
        assert_eq!(
            unlock_before_create(Ok::<_, &str>(false), || panic!(
                "unlocked collection must not prompt"
            )),
            Ok(())
        );
        assert_eq!(
            unlock_before_create(Err("state unavailable"), || panic!(
                "unknown state must not prompt"
            )),
            Err("state unavailable")
        );
        assert_eq!(
            unlock_before_create(Ok(true), || Err("unlock denied")),
            Err("unlock denied")
        );
    }

    #[test]
    fn duplicate_items_are_rejected_even_if_one_is_locked() {
        assert_eq!(
            unique([(1, false), (2, true)], "ambiguous"),
            Err("ambiguous")
        );
        assert_eq!(
            unique([(1, false), (2, false)], "ambiguous"),
            Err("ambiguous")
        );
        assert_eq!(unique([(1, true)], "ambiguous"), Ok(Some((1, true))));
        assert_eq!(unique([(1, false)], "ambiguous"), Ok(Some((1, false))));
        assert_eq!(unique::<u8, _>([], "ambiguous"), Ok(None));
    }
}
