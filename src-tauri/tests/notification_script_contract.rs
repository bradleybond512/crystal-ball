#[path = "../src/notification_script.rs"]
mod notification_script;

use notification_script::format_notification;

#[test]
fn explicit_silence_omits_the_default_sound_clause() {
    assert_eq!(
        format_notification("Title", "Body", None, Some(true)),
        r#"display notification "Body" with title "Title""#,
    );
}

#[test]
fn explicit_silence_overrides_a_named_sound() {
    assert_eq!(
        format_notification("Title", "Body", Some("Basso"), Some(true)),
        r#"display notification "Body" with title "Title""#,
    );
}

#[test]
fn false_or_omitted_silence_preserves_named_and_default_sound() {
    for silent in [None, Some(false)] {
        assert_eq!(
            format_notification("Title", "Body", None, silent),
            r#"display notification "Body" with title "Title" sound name "Ping""#,
        );
        assert_eq!(
            format_notification("Title", "Body", Some("Basso"), silent),
            r#"display notification "Body" with title "Title" sound name "Basso""#,
        );
        assert_eq!(
            format_notification("", "", Some(""), silent),
            r#"display notification "" with title "" sound name """#,
        );
    }
}

#[test]
fn string_delimiters_and_ascii_controls_are_removed_from_every_field() {
    let controls: String = (0u8..=31).map(char::from).collect();
    let hostile = format!("before\"\\{controls}after");
    assert_eq!(
        format_notification(&hostile, &hostile, Some(&hostile), None),
        r#"display notification "beforeafter" with title "beforeafter" sound name "beforeafter""#,
    );
    assert_eq!(
        format_notification(&hostile, &hostile, Some(&hostile), Some(true)),
        r#"display notification "beforeafter" with title "beforeafter""#,
    );
}

#[test]
fn ascii_fields_retain_the_existing_byte_limits() {
    assert_eq!(
        format_notification(
            &"t".repeat(1000),
            &"b".repeat(1000),
            Some(&"s".repeat(1000)),
            None
        ),
        format!(
            r#"display notification "{}" with title "{}" sound name "{}""#,
            "b".repeat(256),
            "t".repeat(128),
            "s".repeat(64),
        ),
    );
}

#[test]
fn multibyte_fields_are_truncated_at_utf8_boundaries() {
    let title = format!("{}界suffix", "t".repeat(127));
    let body = format!("{}界suffix", "b".repeat(255));
    let sound = format!("{}界suffix", "s".repeat(63));
    assert_eq!(
        format_notification(&title, &body, Some(&sound), None),
        format!(
            r#"display notification "{}" with title "{}" sound name "{}""#,
            "b".repeat(255),
            "t".repeat(127),
            "s".repeat(63),
        ),
    );
    assert_eq!(
        format_notification(
            &"界".repeat(100),
            &"界".repeat(100),
            Some(&"界".repeat(100)),
            None
        ),
        format!(
            r#"display notification "{}" with title "{}" sound name "{}""#,
            "界".repeat(85),
            "界".repeat(42),
            "界".repeat(21),
        ),
    );
}

#[test]
fn truncation_precedes_sanitization_as_in_the_existing_command() {
    assert_eq!(
        format_notification(
            &format!("{}hidden", "\"".repeat(128)),
            &format!("{}hidden", "\\".repeat(256)),
            Some(&format!("{}hidden", "\n".repeat(64))),
            None,
        ),
        r#"display notification "" with title "" sound name """#,
    );
}
