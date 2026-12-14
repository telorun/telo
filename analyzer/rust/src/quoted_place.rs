//! A diagnostic whose message quotes a place of its own declaration, the quote recorded in
//! `data.quotedPlace`. Mirrors the part of `../../nodejs/src/quoted-place.ts` a message
//! quoting one dotted path at or above its own `data.path` needs (`withQuotedPath` over
//! one string), and a schema issue's message quoting its pointer (`quotingIssue`, for an
//! issue whose text writes no backticked place); and of the relocation half, what a move that
//! re-roots a declaration does to its quotes (`rerootedQuotes`, `reportedAtHolder`).
//! Node's `parseKeys` / `pathText` live in `template-expansion.ts`, which has no Rust twin.

use serde::{Deserialize, Serialize};

use crate::schema_error_report::SchemaIssue;
use crate::types::{AnalysisDiagnostic, DiagnosticResource};

/// How a message quotes one place of its declaration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuotedPlace {
    /// The text between the previous quote (or the message start) and this one.
    pub before: String,
    /// The text after this quote: only the last quote of a message carries any.
    pub after: String,
    /// The quoted place, as a path in the coordinates of `data.path`.
    pub place: String,
    /// How many leading keys of `place` lie above the place the text is relative to.
    pub from: usize,
    /// The `data.path` the message was rendered for.
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form: Option<QuotedForm>,
}

/// How a place is written in a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuotedForm {
    Pointer,
    Dotted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Key {
    Name(String),
    Index(u64),
}

/// `a.b[0].c` → `a`, `b`, 0, `c`: each run of characters other than `.`, `[` and `]`, and
/// each `[<digits>]`.
fn parse_keys(path: &str) -> Vec<Key> {
    let chars: Vec<char> = path.chars().collect();
    let mut keys = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if !matches!(c, '.' | '[' | ']') {
            let start = i;
            while i < chars.len() && !matches!(chars[i], '.' | '[' | ']') {
                i += 1;
            }
            keys.push(Key::Name(chars[start..i].iter().collect()));
            continue;
        }
        if c == '[' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_ascii_digit() {
                j += 1;
            }
            if j > i + 1 && j < chars.len() && chars[j] == ']' {
                if let Ok(index) = chars[i + 1..j].iter().collect::<String>().parse() {
                    keys.push(Key::Index(index));
                    i = j + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    keys
}

/// A key as text: an index and the name spelling it are one key.
fn key_text(key: &Key) -> String {
    match key {
        Key::Name(name) => name.clone(),
        Key::Index(index) => index.to_string(),
    }
}

fn path_text(keys: &[Key]) -> String {
    let mut out = String::new();
    for key in keys {
        match key {
            Key::Index(index) => out.push_str(&format!("[{index}]")),
            Key::Name(name) if out.is_empty() => out.push_str(name),
            Key::Name(name) => {
                out.push('.');
                out.push_str(name);
            }
        }
    }
    out
}

/// The pointer a message quotes for `keys`: `/` for the root.
fn quoted_pointer(keys: &[Key]) -> String {
    format!("/{}", keys.iter().map(key_text).collect::<Vec<_>>().join("/"))
}

/// `quotingIssue`: a message quoting a schema issue's place, prefixed by `label` and followed
/// by `suffix`, for a diagnostic at `path` whose first `from` keys lie above the value the
/// issue was found in — the message, and the quotes it is rendered from. An issue whose text
/// quotes no place is its message as it is.
pub fn quoting_issue(label: &str, issue: &SchemaIssue, path: &str, suffix: &str, from: usize) -> (String, Option<Vec<QuotedPlace>>) {
    let Some(prose) = &issue.prose else { return (format!("{label}{}{suffix}", issue.message), None) };
    let keys = parse_keys(path);
    let place = path_text(&keys[..keys.len().saturating_sub(issue.quote_trail.unwrap_or(0))]);
    let quote = QuotedPlace { before: label.to_string(), after: format!(" {prose}{suffix}"), place, from, path: path.to_string(), form: None };
    let shown = parse_keys(&quote.place);
    let message = format!("{}{}{}", quote.before, quoted_pointer(&shown[from.min(shown.len())..]), quote.after);
    (message, Some(vec![quote]))
}

/// `d` with the quote its message makes of `quoted`, a dotted path written in single
/// quotes, at or above the diagnostic's `data.path`. A message not writing it so is left
/// as it is.
pub fn with_quoted_path(mut d: AnalysisDiagnostic, quoted: &str) -> AnalysisDiagnostic {
    let Some(path) = d.data.as_ref().and_then(|data| data.path.clone()) else { return d };
    let keys = parse_keys(quoted);
    if path_text(&keys) != quoted {
        return d;
    }
    let under = parse_keys(&path);
    if keys.len() > under.len() || keys.iter().zip(&under).any(|(key, at)| key_text(key) != key_text(at)) {
        return d;
    }
    let Some(at) = d.message.find(&format!("'{quoted}'")) else { return d };
    let before = d.message[..at + 1].to_string();
    let after = d.message[at + 1 + quoted.len()..].to_string();
    let quote = QuotedPlace {
        before,
        after,
        place: quoted.to_string(),
        from: 0,
        path,
        form: Some(QuotedForm::Dotted),
    };
    if let Some(data) = d.data.as_mut() {
        data.quoted_place = Some(vec![quote]);
    }
    d
}

/// The text a quote writes for its place.
fn quote_text(quote: &QuotedPlace) -> String {
    let keys = parse_keys(&quote.place);
    let shown = &keys[quote.from.min(keys.len())..];
    match quote.form {
        Some(QuotedForm::Dotted) => path_text(shown),
        _ => quoted_pointer(shown),
    }
}

/// A message rendered from its quotes, in order.
fn rendered_text(quotes: &[QuotedPlace]) -> String {
    let mut out: String = quotes.iter().map(|quote| format!("{}{}", quote.before, quote_text(quote))).collect();
    if let Some(last) = quotes.last() {
        out.push_str(&last.after);
    }
    out
}

/// `relabelled`: `d` labelled by the declaration it is now reported at — the `<kind>/<name>: `
/// its message and its first quote open with names `to` instead of `from`.
fn relabelled(mut d: AnalysisDiagnostic, from: &DiagnosticResource, to: &DiagnosticResource, to_kind_label: &str) -> AnalysisDiagnostic {
    if from == to {
        return d;
    }
    let now = format!("{to_kind_label}/{}: ", to.name);
    let label_end = |text: &str| -> Option<usize> {
        let mut at = text.strip_prefix(from.kind.as_str()).map(|_| from.kind.len())?;
        if text[at..].starts_with(" (") {
            at = at + text[at..].find(')')? + 1;
        }
        let rest = format!("/{}: ", from.name);
        text[at..].starts_with(&rest).then_some(at + rest.len())
    };
    let swap = |text: &str| match label_end(text) {
        Some(end) => format!("{now}{}", &text[end..]),
        None => text.to_string(),
    };
    d.message = swap(&d.message);
    if let Some(first) = d.data.as_mut().and_then(|data| data.quoted_place.as_mut()).and_then(|quotes| quotes.first_mut()) {
        first.before = swap(&first.before);
    }
    d
}

/// `reportedAtHolder`: `d` after an extracted declaration's finding is reported where the author
/// wrote the declaration, at `path` in its holder: labelled by the holder and each quoted place
/// written in full from it.
pub fn reported_at_holder(
    d: AnalysisDiagnostic,
    path: &str,
    from: Option<&DiagnosticResource>,
    to: &DiagnosticResource,
    to_kind_label: Option<&str>,
) -> AnalysisDiagnostic {
    let mut labelled = match from {
        Some(from) => relabelled(d, from, to, to_kind_label.unwrap_or(&to.kind)),
        None => d,
    };
    let Some(data) = labelled.data.as_mut() else { return labelled };
    let (Some(quotes), Some(_)) = (data.quoted_place.as_ref().filter(|quotes| !quotes.is_empty()), data.path.as_ref()) else {
        return labelled;
    };
    if path == quotes[0].path {
        return labelled;
    }
    let keys = parse_keys(path);
    let shift = keys.len().saturating_sub(parse_keys(&quotes[0].path).len());
    let next: Vec<QuotedPlace> = quotes
        .iter()
        .map(|quote| QuotedPlace {
            from: if quote.from == 0 { 0 } else { quote.from + shift },
            place: path_text(&keys[..shift].iter().cloned().chain(parse_keys(&quote.place)).collect::<Vec<_>>()),
            path: path.to_string(),
            ..quote.clone()
        })
        .collect();
    labelled.message = rendered_text(&next);
    if let Some(data) = labelled.data.as_mut() {
        data.quoted_place = Some(next);
    }
    labelled
}

/// `rerootedQuotes`: `d` after a move that re-roots its declaration — each quoted place keeps its
/// text, relative to the declaration it was found in, which now begins deeper in the path.
pub fn rerooted_quotes(mut d: AnalysisDiagnostic) -> AnalysisDiagnostic {
    let Some(data) = d.data.as_mut() else { return d };
    let (Some(quotes), Some(path)) = (data.quoted_place.as_ref().filter(|quotes| !quotes.is_empty()), data.path.as_ref()) else {
        return d;
    };
    if *path == quotes[0].path {
        return d;
    }
    let moved = parse_keys(path);
    let shift = moved.len().saturating_sub(parse_keys(&quotes[0].path).len());
    let next: Vec<QuotedPlace> = quotes
        .iter()
        .map(|quote| QuotedPlace {
            from: quote.from + shift,
            place: path_text(&moved[..shift].iter().cloned().chain(parse_keys(&quote.place)).collect::<Vec<_>>()),
            path: path.clone(),
            ..quote.clone()
        })
        .collect();
    data.quoted_place = Some(next);
    d
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::DiagnosticData;

    fn diagnostic(message: &str, path: &str) -> AnalysisDiagnostic {
        AnalysisDiagnostic::error(
            "X",
            message,
            DiagnosticData { path: Some(path.to_string()), ..Default::default() },
        )
    }

    #[test]
    fn records_the_quote_of_the_diagnostic_s_own_path() {
        let d = with_quoted_path(diagnostic("K/n: thing at 'mounts[0].mount' is wrong", "mounts[0].mount"), "mounts[0].mount");
        let quotes = d.data.unwrap().quoted_place.unwrap();
        assert_eq!(
            quotes,
            vec![QuotedPlace {
                before: "K/n: thing at '".into(),
                after: "' is wrong".into(),
                place: "mounts[0].mount".into(),
                from: 0,
                path: "mounts[0].mount".into(),
                form: Some(QuotedForm::Dotted),
            }]
        );
    }

    #[test]
    fn leaves_a_place_beside_the_path_or_not_written_as_a_quote() {
        let d = with_quoted_path(diagnostic("K/n: at 'other' here", "mounts[0]"), "other");
        assert_eq!(d.data.unwrap().quoted_place, None);
        let d = with_quoted_path(diagnostic("K/n: at mounts here", "mounts"), "mounts");
        assert_eq!(d.data.unwrap().quoted_place, None);
    }
}
