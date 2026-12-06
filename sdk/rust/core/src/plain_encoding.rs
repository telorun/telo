//! Plain encodings — the one canonical JSON form of each non-live `instance`
//! value type, keyed by the symbolic `encoding` an entry declares.
//!
//! The Rust half of `sdk/nodejs/src/plain-encoding.ts`, and it must read and
//! write exactly what that file does: an entry names its encoding as a symbol,
//! and each runtime maps the symbol to its own codec. `decode` answers "is this
//! text in the encoding, and what does it say" rather than failing, so a reader
//! can leave text it cannot decode for the slot's assertion to report.

use crate::cel_value_identity::{Duration, Timestamp};

/// One plain encoding: its symbol, how the text is written, for a message pointing
/// an author at the form, and whether it builds a value from an object of members —
/// which an entry declaring `members` requires of its encoding.
#[derive(Debug, Clone, Copy)]
pub struct PlainEncoding {
    pub name: &'static str,
    pub form: &'static str,
    pub composes: bool,
}

/// Every plain encoding this runtime implements — the closed set an entry's
/// `encoding` may name, identical to the Node table.
pub const PLAIN_ENCODINGS: &[PlainEncoding] = &[
    PlainEncoding { name: "base64url", form: "base64url text without padding", composes: false },
    PlainEncoding { name: "rfc3339", form: "RFC 3339 text (2026-01-15T09:30:00Z)", composes: false },
    PlainEncoding {
        name: "cel-duration",
        form: "a CEL duration string within ±315576000000s (1h30m, 250ms, 30d)",
        composes: false,
    },
    PlainEncoding {
        name: "url-text",
        form: "an absolute URL the WHATWG URL Standard reads (postgres://user:password@db.internal:5432/orders)",
        composes: true,
    },
];

/// Whether `encoding` reads `text` — the check an entry's integer form is held to when
/// it is read, so a unit the encoding does not know is refused at startup.
pub fn reads_text(encoding: &str, text: &str) -> bool {
    match encoding {
        "base64url" => base64url::decode(text).is_some(),
        "rfc3339" => rfc3339::decode(text).is_some(),
        "cel-duration" => cel_duration::decode(text).is_some(),
        "url-text" => url_text::read(text).is_ok(),
        _ => false,
    }
}

/// The members a host value written in `encoding` holds, or `None` when its payload is
/// not that encoding's value or the encoding builds no value from members.
pub fn host_members(
    encoding: &str,
    host: &telorun_cel_value::CelHostValue,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    match encoding {
        "url-text" => host.payload().downcast_ref::<url_text::Url>().map(url_text::members),
        _ => None,
    }
}

/// `base64url` — bytes as base64url without padding.
pub mod base64url {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

    fn sextet(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a') as u32 + 26),
            b'0'..=b'9' => Some((c - b'0') as u32 + 52),
            b'-' => Some(62),
            b'_' => Some(63),
            _ => None,
        }
    }

    /// The bytes `text` encodes, or `None` when it is not base64url. As the
    /// forgiving decoder the Node half uses, bits left over past the last whole
    /// byte are discarded; a length of 1 mod 4 names no whole byte.
    pub fn decode(text: &str) -> Option<Vec<u8>> {
        let input = text.as_bytes();
        if input.len() % 4 == 1 {
            return None;
        }
        let mut out = Vec::with_capacity(input.len() * 3 / 4);
        let mut buffer: u32 = 0;
        let mut bits = 0;
        for &c in input {
            buffer = (buffer << 6) | sextet(c)?;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((buffer >> bits) as u8);
                buffer &= (1 << bits) - 1;
            }
        }
        Some(out)
    }

    /// The canonical text of `bytes`.
    pub fn encode(bytes: &[u8]) -> String {
        let mut out = String::with_capacity((bytes.len() * 4).div_ceil(3));
        for chunk in bytes.chunks(3) {
            let n = chunk.len();
            let word = (chunk[0] as u32) << 16
                | (*chunk.get(1).unwrap_or(&0) as u32) << 8
                | *chunk.get(2).unwrap_or(&0) as u32;
            for i in 0..=n {
                out.push(ALPHABET[((word >> (18 - 6 * i)) & 63) as usize] as char);
            }
        }
        out
    }
}

/// `rfc3339` — a timestamp as RFC 3339 text, written in UTC with its fraction
/// trimmed to the nanosecond it holds.
///
/// The STRICT form of the value domain's lenient reading: the shape is checked
/// here, and the calendar, the offset arithmetic and the range are
/// `parse_timestamp`'s.
pub mod rfc3339 {
    use telorun_cel_value::{format_timestamp, parse_timestamp};

    use super::Timestamp;

    fn two_digits(text: &[u8]) -> Option<u8> {
        match text {
            [tens @ b'0'..=b'9', units @ b'0'..=b'9'] => Some((tens - b'0') * 10 + (units - b'0')),
            _ => None,
        }
    }

    /// What this form refuses of text the lenient reading accepts: a space between
    /// the date and the time, a fraction past the nanosecond, and an offset beyond
    /// ±23:59. Everything else about the shape is the lenient reading's to refuse.
    fn is_strict(text: &str) -> bool {
        let text = text.as_bytes();
        if !matches!(text.get(10), Some(b'T' | b't')) {
            return false;
        }
        let Some(mut rest) = text.get(19..) else {
            return false;
        };
        if let Some(fraction) = rest.strip_prefix(b".") {
            let digits = fraction.iter().take_while(|c| c.is_ascii_digit()).count();
            if digits > 9 {
                return false;
            }
            rest = &fraction[digits..];
        }
        match rest {
            [b'+' | b'-', hours @ .., b':', minute_tens, minute_units] => {
                match (two_digits(hours), two_digits(&[*minute_tens, *minute_units])) {
                    (Some(hours), Some(minutes)) => hours <= 23 && minutes <= 59,
                    _ => false,
                }
            }
            _ => true,
        }
    }

    /// The timestamp `text` encodes, or `None`. Any offset is read; a fraction
    /// is read to the nanosecond, the precision a timestamp holds, and a tenth
    /// fractional digit names a precision no timestamp carries, so it is refused
    /// rather than rounded away.
    pub fn decode(text: &str) -> Option<Timestamp> {
        if !is_strict(text) {
            return None;
        }
        parse_timestamp(text).ok().map(Timestamp::from)
    }

    /// The canonical text: `YYYY-MM-DDTHH:MM:SSZ` in UTC, with the fraction
    /// absent when the instant is a whole second and otherwise one to nine
    /// digits with no trailing zero — the rule a duration's text follows.
    pub fn encode(timestamp: &Timestamp) -> String {
        format_timestamp((*timestamp).into())
    }
}

/// `cel-duration` — a duration as a CEL duration string; the canonical text is
/// seconds (`5400s`).
///
/// `decode` reads the value domain's `duration_nanos_from_text` — the one grammar CEL's
/// `duration()` reads — and applies protobuf's range here.
pub mod cel_duration {
    use telorun_cel_value::{duration_nanos_from_text, format_duration};

    use super::Duration;

    /// protobuf Duration's range, in whole seconds either side of zero. CEL's own
    /// range is narrower and is applied where a duration enters the engine.
    pub const MAX_SECONDS: u64 = 315_576_000_000;

    /// The duration `text` encodes, or `None`: CEL's duration text (`1h30m`, `250ms`,
    /// `1.5d`, units `ns` to `w`). A duration outside ±[`MAX_SECONDS`] is not one.
    pub fn decode(text: &str) -> Option<Duration> {
        let total = duration_nanos_from_text(text).ok()?;
        Duration::from_total_nanos(total).filter(|duration| duration.seconds().unsigned_abs() <= MAX_SECONDS)
    }

    /// The canonical text: seconds with a trimmed fraction, as the protobuf JSON
    /// form writes a duration.
    pub fn encode(duration: &Duration) -> String {
        format_duration((*duration).into())
    }
}

/// The text a host value written in `encoding` is — Node's `PLAIN_ENCODINGS[encoding].encode`
/// over a value whose type declares members — or `None` when its payload is not that
/// encoding's value or the encoding builds no value from members.
pub fn host_text(encoding: &str, host: &telorun_cel_value::CelHostValue) -> Option<String> {
    match encoding {
        "url-text" => host.payload().downcast_ref::<url_text::Url>().map(url_text::write),
        _ => None,
    }
}

/// `url-text` — the plain encoding of `Telo.Url`, and how a URL is built from its
/// members and resolved against. The Rust half of `sdk/nodejs/src/url-text.ts`: both
/// read, build and resolve every row of `sdk/value-types/encodings/url-text.json`
/// alike, refusals word for word. A URL is its text, kept as read, and the members the
/// WHATWG URL Standard derives from it.
pub mod url_text {
    use serde_json::{Map, Value};

    /// The type key a URL value carries — Node's `URL_TYPE_KEY`.
    pub const URL_TYPE_KEY: &str = "Telo.Url";

    /// A URL: the text it was read from, and its members, unescaped. The query holds
    /// each key with its values, in the order read.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct Url {
        pub text: String,
        pub scheme: String,
        pub host: Option<String>,
        pub port: Option<u16>,
        pub user: Option<String>,
        pub password: Option<String>,
        pub path: Option<String>,
        pub query: Option<Vec<(String, Vec<String>)>>,
        pub fragment: Option<String>,
    }

    /// The member names, in the order a refusal lists them.
    pub const MEMBER_NAMES: [&str; 8] = ["scheme", "host", "port", "user", "password", "path", "query", "fragment"];

    const UNPARSED: &str = "the WHATWG URL Standard does not read it as a URL (a host, a port or an IPv6 address it refuses, or no host after a scheme that needs one)";

    fn is_unreserved(c: char) -> bool {
        c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '~')
    }

    fn is_scheme(text: &str) -> bool {
        let mut chars = text.chars();
        matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    }

    fn is_ipv4(text: &str) -> bool {
        let octets: Vec<&str> = text.split('.').collect();
        octets.len() == 4
            && octets.iter().all(|octet| {
                !octet.is_empty()
                    && octet.len() <= 3
                    && octet.bytes().all(|c| c.is_ascii_digit())
                    && (octet.len() == 1 || !octet.starts_with('0'))
                    && octet.parse::<u16>().is_ok_and(|n| n <= 255)
            })
    }

    /// An IPv6 address in RFC 4291 text form, no zone.
    fn is_ipv6(text: &str) -> bool {
        let halves: Vec<&str> = text.split("::").collect();
        if halves.len() > 2 {
            return false;
        }
        let groups: Vec<&str> =
            halves.iter().flat_map(|half| if half.is_empty() { vec![] } else { half.split(':').collect() }).collect();
        let mut count = 0;
        for (index, group) in groups.iter().enumerate() {
            if index == groups.len() - 1 && group.contains('.') {
                if !is_ipv4(group) {
                    return false;
                }
                count += 2;
                continue;
            }
            if group.is_empty() || group.len() > 4 || !group.bytes().all(|c| c.is_ascii_hexdigit()) {
                return false;
            }
            count += 1;
        }
        if halves.len() == 2 { count <= 7 } else { count == 8 }
    }

    /// WHATWG percent-decoding, then UTF-8 decoding with each invalid sequence replaced
    /// by U+FFFD — how a member is unescaped.
    fn unescape(written: &str) -> String {
        percent_encoding::percent_decode_str(written).decode_utf8_lossy().into_owned()
    }

    /// A component written for the parser: every byte that is not unreserved, escaped.
    fn escape(text: &str, keep_slash: bool) -> String {
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            if is_unreserved(c) || (keep_slash && c == '/') {
                out.push(c);
                continue;
            }
            let mut buffer = [0u8; 4];
            for byte in c.encode_utf8(&mut buffer).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
        out
    }

    /// What the WHATWG parser strips before it reads: a tab or line break anywhere, a
    /// C0 control or space at either end.
    fn stripped(text: &str) -> bool {
        let edge = |c: char| c <= '\u{20}';
        text.contains(['\t', '\n', '\r']) || text.starts_with(edge) || text.ends_with(edge)
    }

    /// The order a JavaScript object enumerates its keys in: array-index keys ascending
    /// first, every other key as written. Node's members are objects, so Rust keeps the
    /// same order for the two to agree.
    fn js_key_order(a: &str, b: &str) -> std::cmp::Ordering {
        fn index(key: &str) -> Option<u32> {
            let canonical = key == "0" || (!key.starts_with('0') && key.bytes().all(|c| c.is_ascii_digit()));
            if key.is_empty() || !canonical {
                return None;
            }
            key.parse::<u32>().ok().filter(|&n| n != u32::MAX)
        }
        match (index(a), index(b)) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => std::cmp::Ordering::Equal,
        }
    }

    /// The URL of `text` and the members the WHATWG parser reads off its parse.
    fn url_of(text: &str, parsed: &url::Url) -> Url {
        let serialized = parsed.as_str();
        let has_host = serialized[parsed.scheme().len() + 1..].starts_with("//");
        let host = has_host.then(|| {
            let host = parsed.host_str().unwrap_or_default();
            match host.strip_prefix('[').and_then(|inner| inner.strip_suffix(']')) {
                Some(inner) => inner.to_string(),
                None => unescape(host),
            }
        });
        let password = parsed.password().filter(|password| !password.is_empty());
        // Present exactly when the text has a `?` (empty after a bare one), as `fragment` is
        // exactly when it has a `#`: the WHATWG URL Standard's null-versus-empty.
        let query = parsed.query().map(|query| {
            let mut pairs: Vec<(String, Vec<String>)> = Vec::new();
            for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
                match pairs.iter_mut().find(|(held, _)| *held == key) {
                    Some((_, values)) => values.push(value.into_owned()),
                    None => pairs.push((key.into_owned(), vec![value.into_owned()])),
                }
            }
            pairs.sort_by(|(a, _), (b, _)| js_key_order(a, b));
            pairs
        });
        Url {
            text: text.to_string(),
            scheme: parsed.scheme().to_string(),
            host,
            port: parsed.port(),
            user: (!parsed.username().is_empty() || password.is_some()).then(|| unescape(parsed.username())),
            password: password.map(unescape),
            path: Some(parsed.path()).filter(|path| !path.is_empty()).map(unescape),
            query,
            fragment: parsed.fragment().map(unescape),
        }
    }

    /// The URL `text` writes, or why it writes none.
    pub fn read(text: &str) -> Result<Url, String> {
        if !text.find(':').is_some_and(|colon| is_scheme(&text[..colon])) {
            return Err("it does not begin with a scheme ('postgres:', 'https:')".into());
        }
        if stripped(text) {
            return Err("it holds a tab or a line break, or begins or ends with a space or a control character".into());
        }
        let parsed = url::Url::parse(text).map_err(|_| UNPARSED.to_string())?;
        Ok(url_of(text, &parsed))
    }

    /// The text of a URL: the text it was read from.
    pub fn write(url: &Url) -> String {
        url.text.clone()
    }

    /// The URL `reference` names, resolved against `base` by WHATWG "parse with base",
    /// or `None` when it names none.
    pub fn resolve(base: &Url, reference: &str) -> Option<Url> {
        let resolved = url::Url::parse(&base.text).ok()?.join(reference).ok()?;
        read(resolved.as_str()).ok()
    }

    /// The members a URL holds, by name — the object form a URL is built from.
    pub fn members(url: &Url) -> Map<String, Value> {
        let mut out = Map::new();
        out.insert("scheme".into(), url.scheme.clone().into());
        if let Some(host) = &url.host {
            out.insert("host".into(), host.clone().into());
        }
        if let Some(port) = url.port {
            out.insert("port".into(), port.into());
        }
        if let Some(user) = &url.user {
            out.insert("user".into(), user.clone().into());
        }
        if let Some(password) = &url.password {
            out.insert("password".into(), password.clone().into());
        }
        if let Some(path) = &url.path {
            out.insert("path".into(), path.clone().into());
        }
        if let Some(query) = &url.query {
            out.insert(
                "query".into(),
                Value::Object(
                    query
                        .iter()
                        .map(|(key, values)| (key.clone(), Value::Array(values.iter().cloned().map(Value::String).collect())))
                        .collect(),
                ),
            );
        }
        if let Some(fragment) = &url.fragment {
            out.insert("fragment".into(), fragment.clone().into());
        }
        out
    }

    fn port_of(value: &Value) -> Option<i64> {
        match value {
            Value::Number(number) => {
                number.as_i64().or_else(|| number.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 1e6).map(|f| f as i64))
            }
            _ => None,
        }
    }

    /// Why one member's value cannot stand in a URL, or `None` when it can.
    fn member_refusal(name: &str, value: &Value) -> Option<String> {
        match name {
            "port" => (!port_of(value).is_some_and(|port| (0..=65535).contains(&port)))
                .then(|| "its 'port' member is not an integer from 0 to 65535".to_string()),
            "query" => {
                let not_a_map = || Some("its 'query' member is not a map of strings to lists of strings".to_string());
                let Value::Object(entries) = value else {
                    return not_a_map();
                };
                for held in entries.values() {
                    let Value::Array(values) = held else {
                        return not_a_map();
                    };
                    if !values.iter().all(Value::is_string) {
                        return not_a_map();
                    }
                }
                None
            }
            _ => {
                let Value::String(text) = value else {
                    return Some(format!("its '{name}' member is not text"));
                };
                if name == "scheme" && !is_scheme(text) {
                    return Some("its 'scheme' member is not a scheme (a letter, then letters, digits, '+', '-' or '.')".into());
                }
                if name == "host" && text.contains(':') && !is_ipv6(text) {
                    return Some("its 'host' member holds ':' and is not an IPv6 address (written without brackets)".into());
                }
                None
            }
        }
    }

    fn path_refusal(path: &str, authority: bool) -> Option<&'static str> {
        if authority && !path.is_empty() && !path.starts_with('/') {
            return Some("its path must begin with '/' when it has a host");
        }
        if !authority && path.starts_with("//") {
            return Some("its path may not begin with '//' when it has no host");
        }
        None
    }

    /// The URL an object of members builds, or why it builds none — the Node codec's
    /// `composeUrl`, refusal for refusal. Its text is the WHATWG serialization of the
    /// URL the escaped members write.
    pub fn compose(members: &Map<String, Value>) -> Result<Url, String> {
        for name in members.keys() {
            if !MEMBER_NAMES.contains(&name.as_str()) {
                return Err(format!("'{name}' is not one of its members ({})", MEMBER_NAMES.join(", ")));
            }
        }
        for name in MEMBER_NAMES {
            if let Some(refusal) = members.get(name).and_then(|value| member_refusal(name, value)) {
                return Err(refusal);
            }
        }
        let text = |name: &str| members.get(name).and_then(Value::as_str).map(str::to_string);
        let Some(scheme) = text("scheme") else {
            return Err("it has no 'scheme' member".into());
        };
        let host = text("host");
        for name in ["user", "password", "port"] {
            if members.contains_key(name) && host.is_none() {
                return Err(format!("its '{name}' member needs a 'host' (write host: \"\" for an empty one)"));
            }
        }
        if members.contains_key("password") && !members.contains_key("user") {
            return Err("its 'password' member needs a 'user' (write user: \"\" for an empty one)".into());
        }
        let path = text("path").unwrap_or_default();
        if let Some(refusal) = path_refusal(&path, host.is_some()) {
            return Err(refusal.into());
        }
        let mut written = format!("{}:", scheme.to_ascii_lowercase());
        if let Some(host) = &host {
            written.push_str("//");
            if let Some(user) = text("user") {
                written.push_str(&escape(&user, false));
                if let Some(password) = text("password") {
                    written.push(':');
                    written.push_str(&escape(&password, false));
                }
                written.push('@');
            }
            if host.contains(':') {
                written.push_str(&format!("[{host}]"));
            } else {
                written.push_str(&escape(host, false));
            }
            if let Some(port) = members.get("port").and_then(port_of) {
                written.push_str(&format!(":{port}"));
            }
        }
        written.push_str(&escape(&path, true));
        if let Some(query) = members.get("query").and_then(Value::as_object) {
            let mut ordered: Vec<(&String, &Value)> = query.iter().collect();
            ordered.sort_by(|(a, _), (b, _)| js_key_order(a, b));
            let pairs: Vec<String> = ordered
                .into_iter()
                .flat_map(|(key, values)| {
                    values.as_array().into_iter().flatten().filter_map(Value::as_str).map(move |value| {
                        format!("{}={}", escape(key, false), escape(value, false))
                    })
                })
                .collect();
            written.push('?');
            written.push_str(&pairs.join("&"));
        }
        if let Some(fragment) = text("fragment") {
            written.push('#');
            written.push_str(&escape(&fragment, false));
        }
        let parsed = url::Url::parse(&written).map_err(|_| {
            "its members do not form a URL the WHATWG URL Standard reads (a host its scheme refuses, or no host for a scheme that needs one)"
                .to_string()
        })?;
        read(parsed.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_timestamp_with_an_offset_is_the_same_instant_as_its_utc_text() {
        let east = rfc3339::decode("2026-01-15T09:30:00+02:00").unwrap();
        let utc = rfc3339::decode("2026-01-15T07:30:00Z").unwrap();
        let later = rfc3339::decode("2026-01-15T07:30:00.001Z").unwrap();
        assert_eq!(east, utc);
        assert!(east < later);
        assert_eq!(rfc3339::encode(&east), "2026-01-15T07:30:00Z");
    }

    #[test]
    fn reads_a_fraction_to_the_nanosecond_and_refuses_a_tenth_digit() {
        let read = |text: &str| rfc3339::decode(text).map(|t| rfc3339::encode(&t));
        assert_eq!(read("2026-01-15T07:30:00.000000001Z").as_deref(), Some("2026-01-15T07:30:00.000000001Z"));
        assert_eq!(read("2026-01-15T07:30:00.5Z").as_deref(), Some("2026-01-15T07:30:00.5Z"));
        assert_eq!(read("2026-01-15T07:30:00.000Z").as_deref(), Some("2026-01-15T07:30:00Z"));
        assert_eq!(read("2026-01-15T07:30:00.0000000001Z"), None);
        assert_eq!(read("2026-01-15T07:30:00.Z"), None);
        assert_eq!(read("9999-12-31T23:59:59.999999999Z").as_deref(), Some("9999-12-31T23:59:59.999999999Z"));
        assert_eq!(read("0001-01-01T00:00:00Z").as_deref(), Some("0001-01-01T00:00:00Z"));
        assert_eq!(read("0000-12-31T23:59:59Z"), None);
    }

    /// The "plain encodings" cases of `sdk/nodejs/tests/value-type.test.ts`, each answer
    /// the Node SDK's, executed. Every case of that file is here: none is among the
    /// duration texts the two grammars still read differently.
    #[test]
    fn answers_the_node_sdks_plain_encoding_cases() {
        assert_eq!(base64url::encode(&[251, 255, 0]), "-_8A");
        assert_eq!(base64url::decode("-_8A"), Some(vec![251, 255, 0]));
        assert_eq!(base64url::decode("-_8A="), None);

        let instant = |text: &str| rfc3339::decode(text).map(|t| (t.seconds(), t.subsec_nanos(), rfc3339::encode(&t)));
        assert_eq!(instant("2026-01-15T09:30:00.25+02:00"), Some((1768462200, 250000000, "2026-01-15T07:30:00.25Z".into())));
        assert_eq!(instant("2026-01-15T07:30:00.000Z"), Some((1768462200, 0, "2026-01-15T07:30:00Z".into())));
        assert_eq!(instant("2026-01-15T07:30:00.000000001Z"), Some((1768462200, 1, "2026-01-15T07:30:00.000000001Z".into())));
        assert_eq!(rfc3339::encode(&Timestamp::new(1768462200, 1).unwrap()), "2026-01-15T07:30:00.000000001Z");
        // A year below 100 is that year.
        assert_eq!(instant("0050-01-01T00:00:00Z"), Some((-60589296000, 0, "0050-01-01T00:00:00Z".into())));
        for refused in [
            "2026-02-30T00:00:00Z",
            "2026-01-15T09:30:00+24:00",
            "2026-01-15 09:30",
            "2026-01-15T07:30:00.0000000001Z",
            "10000-01-01T00:00:00Z",
        ] {
            assert_eq!(rfc3339::decode(refused), None, "{refused}");
        }

        let span = |text: &str| cel_duration::decode(text).map(|d| cel_duration::encode(&d));
        assert_eq!(span("1h30m").as_deref(), Some("5400s"));
        assert_eq!(cel_duration::encode(&Duration::from_total_nanos(-1_500_000_000).unwrap()), "-1.5s");
        assert_eq!(span("90 minutes"), None);
        // The range is protobuf's, wider than CEL's own: both bounds are pinned.
        assert_eq!(span("-315576000000.999999999s").as_deref(), Some("-315576000000.999999999s"));
        assert_eq!(span("20000000000s").as_deref(), Some("20000000000s"));
        assert_eq!(span("315576000001s"), None);
        assert_eq!(span(&format!("1{}h", "0".repeat(40))), None);
    }

    /// The shared vectors of `sdk/value-types/encodings/url-text.json`, which the Node
    /// SDK runs too: every text read to its members and written back as itself, or
    /// refused with its reason; every object of members built to its text or refused;
    /// every reference resolved against its base to its text or to none.
    #[test]
    fn answers_the_shared_url_text_vectors() {
        use serde_json::Value;
        let vectors: Value =
            serde_json::from_str(include_str!("../../../value-types/encodings/url-text.json")).unwrap();
        let members_of = |url: &url_text::Url| -> Value { Value::Object(url_text::members(url)) };
        for row in vectors["decode"].as_array().unwrap() {
            let text = row["text"].as_str().unwrap();
            match (url_text::read(text), row.get("refusal")) {
                (Err(refusal), Some(expected)) => assert_eq!(refusal, expected.as_str().unwrap(), "{text}"),
                (Ok(url), None) => {
                    assert_eq!(members_of(&url), row["members"], "{text}");
                    let keys = |members: &Value| -> Vec<String> {
                        members["query"].as_object().map(|q| q.keys().cloned().collect()).unwrap_or_default()
                    };
                    assert_eq!(keys(&members_of(&url)), keys(&row["members"]), "{text}");
                    assert_eq!(url_text::write(&url), text, "{text}");
                }
                (answer, _) => panic!("{text}: answered {answer:?} where the vector records {row}"),
            }
        }
        for row in vectors["compose"].as_array().unwrap() {
            let members = row["members"].as_object().unwrap();
            match (url_text::compose(members), row.get("refusal")) {
                (Err(refusal), Some(expected)) => assert_eq!(refusal, expected.as_str().unwrap(), "{row}"),
                (Ok(url), None) => assert_eq!(url_text::write(&url), row["text"].as_str().unwrap(), "{row}"),
                (answer, _) => panic!("answered {answer:?} where the vector records {row}"),
            }
        }
        for row in vectors["resolve"].as_array().unwrap() {
            let base = url_text::read(row["base"].as_str().unwrap()).unwrap();
            let resolved = url_text::resolve(&base, row["reference"].as_str().unwrap()).map(|url| url_text::write(&url));
            assert_eq!(resolved.as_deref(), row["resolved"].as_str(), "{row}");
        }
    }

    #[test]
    fn reads_every_duration_string_cel_reads() {
        let read = |text: &str| cel_duration::decode(text).map(|d| cel_duration::encode(&d));
        assert_eq!(read("1h30m").as_deref(), Some("5400s"));
        assert_eq!(read("-1.5h").as_deref(), Some("-5400s"));
        assert_eq!(read("250ms").as_deref(), Some("0.25s"));
        assert_eq!(read("1µs").as_deref(), Some("0.000001s"));
        assert_eq!(read("s"), None);
        assert_eq!(read("30d").as_deref(), Some("2592000s"));
        assert_eq!(read("1w").as_deref(), Some("604800s"));
        assert_eq!(read("1d12h30m").as_deref(), Some("131400s"));
        assert_eq!(read("1.5d").as_deref(), Some("129600s"));
        assert_eq!(read("-1w").as_deref(), Some("-604800s"));
        assert_eq!(read("1y"), None);
        assert_eq!(read("2M"), None);
        assert_eq!(read("1d 30m"), None);
        assert_eq!(read("1.5.5s"), None);
        assert_eq!(read("5"), None);
        assert_eq!(read("-315576000000.999999999s").as_deref(), Some("-315576000000.999999999s"));
        assert_eq!(read("315576000001s"), None);
        assert_eq!(read(&format!("1{}h", "0".repeat(40))), None);
        assert_eq!(read(""), None);
    }
}
