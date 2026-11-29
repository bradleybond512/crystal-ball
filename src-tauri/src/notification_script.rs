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

pub fn format_notification(
    title: &str,
    body: &str,
    sound: Option<&str>,
    silent: Option<bool>,
) -> String {
    let sanitize = |s: &str| -> String {
        s.chars()
            .filter(|c| !matches!(c, '"' | '\\' | '\n' | '\r' | '\x00'..='\x1f'))
            .collect()
    };
    let safe_title = sanitize(truncate_to_bytes(title, 128));
    let safe_body = sanitize(truncate_to_bytes(body, 256));
    let mut script = format!(r#"display notification "{safe_body}" with title "{safe_title}""#);
    if silent != Some(true) {
        let safe_sound = sanitize(truncate_to_bytes(sound.unwrap_or("Ping"), 64));
        script.push_str(&format!(r#" sound name "{safe_sound}""#));
    }
    script
}
