//! Bytes into manifest text, for every source. A manifest is UTF-8 text holding no
//! character below U+0020 but tab, line feed and carriage return. Mirrors
//! `../../../nodejs/src/sources/manifest-text.ts`.

use super::source_failure::{ManifestSourceFailure, ManifestTextProblem};

/// The exact decoding of `bytes`, a leading byte order mark kept, or the `Unreadable`
/// source failure saying why they are no manifest text. `location` is the source's
/// canonical URL.
pub fn manifest_text_of(bytes: Vec<u8>, location: impl Into<String>) -> Result<String, ManifestSourceFailure> {
    let refusal = |problem| ManifestSourceFailure::unreadable_text(location, problem);
    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return Err(refusal(ManifestTextProblem::Utf16));
    }
    match String::from_utf8(bytes) {
        Ok(text) => match control_problem(&text) {
            Some(problem) => Err(refusal(problem)),
            None => Ok(text),
        },
        Err(err) => {
            let end = err.utf8_error().valid_up_to();
            let bytes = err.as_bytes();
            let valid = std::str::from_utf8(&bytes[..end]).expect("valid up to the first ill-formed sequence");
            Err(refusal(control_problem(valid).unwrap_or_else(|| {
                let (line, column) = position_at(valid, valid.len());
                ManifestTextProblem::InvalidUtf8 { byte: bytes[end], line, column }
            })))
        }
    }
}

/// The first control character of `text`. Each is one byte, which no byte of a longer
/// sequence equals.
fn control_problem(text: &str) -> Option<ManifestTextProblem> {
    let at = text.bytes().position(|byte| byte < 0x20 && !matches!(byte, b'\t' | b'\n' | b'\r'))?;
    let (line, column) = position_at(text, at);
    Some(ManifestTextProblem::ControlCharacter { character: text.as_bytes()[at], line, column })
}

fn position_at(text: &str, index: usize) -> (usize, usize) {
    let before = &text[..index];
    let line = before.matches('\n').count() + 1;
    let start = match before.rfind('\n') {
        Some(newline) => newline + 1,
        None if before.starts_with('\u{FEFF}') => '\u{FEFF}'.len_utf8(),
        None => 0,
    };
    (line, before[start..].encode_utf16().count() + 1)
}
