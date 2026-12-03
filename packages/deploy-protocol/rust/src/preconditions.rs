/// `"7"`: the `ETag` of a version, and what `If-Match` carries.
pub fn etag_of(version: u64) -> String {
    format!("\"{version}\"")
}

/// The version a tag names, the weak form included; `None` for anything else, `*` included.
pub fn version_of_etag(tag: &str) -> Option<u64> {
    const MAX_DIGITS: usize = 15;
    let tag = tag.trim();
    let digits = tag.strip_prefix("W/").unwrap_or(tag).strip_prefix('"')?.strip_suffix('"')?;
    let canonical = digits == "0" || !digits.starts_with('0');
    let whole = (1..=MAX_DIGITS).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit());
    (canonical && whole).then(|| digits.parse().ok())?
}

/// 1 to 255 printable ASCII characters.
pub fn is_idempotency_key(key: &str) -> bool {
    (1..=255).contains(&key.len()) && key.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
}
