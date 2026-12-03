//! What a schema's patterns may be written with, so JavaScript's engine and regex-lite answer alike. The
//! render script holds the protocol's own to the same rules (`scripts/portable-pattern.mjs`).

const ESCAPES: &str = "dnrt^$\\.*+?()[]{}|/-";

/// Why a pattern is refused; `None` for one both engines read the same way.
pub(crate) fn pattern_refusal(pattern: &str) -> Option<String> {
    let mut rest = pattern;
    let mut in_set = false;
    while let Some(letter) = rest.chars().next() {
        let mut read = letter.len_utf8();
        if letter == '\\' {
            if let Some(point) = code_point(rest) {
                if (0xd800..=0xdfff).contains(&point) {
                    return Some("holds half of a surrogate pair".into());
                }
                read = 6;
            } else if rest[1..].chars().next().is_some_and(|escaped| ESCAPES.contains(escaped)) {
                read = 2;
            } else {
                return Some(format!("holds {}", rest.chars().take(2).collect::<String>()));
            }
        } else if in_set {
            match letter {
                ']' => in_set = false,
                '[' => return Some("holds a set within a set".into()),
                _ => {
                    if let Some(operator) = ["&&", "--", "~~"].into_iter().find(|one| rest.starts_with(one)) {
                        return Some(format!("holds {operator} in a set"));
                    }
                }
            }
        } else if letter == '[' {
            in_set = true;
            if rest[read..].starts_with('^') {
                read += 1;
            }
            if rest[read..].starts_with(']') {
                return Some("holds an empty set".into());
            }
        } else if letter == '.' {
            return Some("holds . outside a set".into());
        } else if rest.starts_with("(?") && !rest.starts_with("(?:") {
            return Some("holds a group that is neither plain nor (?:".into());
        } else if letter == '{' && !is_count(rest) {
            return Some("holds { that is no count".into());
        }
        rest = &rest[read..];
    }
    None
}

/// Of `A`.
fn code_point(text: &str) -> Option<u32> {
    let digits = text.strip_prefix("\\u")?.get(..4)?;
    digits.bytes().all(|byte| byte.is_ascii_hexdigit()).then(|| u32::from_str_radix(digits, 16).ok())?
}

/// `{2}`, `{2,}`, `{2,5}`.
fn is_count(text: &str) -> bool {
    let Some((count, _)) = text[1..].split_once('}') else { return false };
    let (least, most) = count.split_once(',').unwrap_or((count, ""));
    let digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    !least.is_empty() && digits(least) && digits(most)
}
