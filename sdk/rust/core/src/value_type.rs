//! `x-telo-type` — the one annotation that says what the value at a slot IS,
//! and the Rust half of the vocabulary the Node SDK also reads.
//!
//! # Why this file exists at all
//!
//! The vocabulary is DATA (`sdk/value-types/*.json`), embedded here with
//! `include_str!` and copied into the Node package by the SDK's `prepare`. Both
//! runtimes read the identical bytes, which is the whole point: the Rust kernel
//! resolves an `!include-bytes` embed into a slot typed by these entries, in a
//! kernel with no CEL engine anywhere near it. A registry written as one
//! language's code would be a second registry, hand-copied, drifting silently —
//! the divergence the sibling migration-entry design exists to prevent.
//!
//! What is genuinely language-bound is small and separable: an `instance` entry
//! names a symbolic [`binding`](ValueType::binding), and each runtime maps that
//! key to its own identity. That mapping is [`BINDINGS`] and it is the only
//! per-language artifact here. A binding with **no row is a hard error**, never a
//! skipped assertion: a type that cannot be asserted would silently exempt every
//! slot that declares it.
//!
//! This file has no Node twin's name — `sdk/nodejs/src/value-type.ts` is the
//! twin, kebab-case becoming snake_case, as the layout rule requires.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

use crate::plain_encoding::PLAIN_ENCODINGS;

/// The annotation's key, so no caller spells it inline.
pub const X_TELO_TYPE: &str = "x-telo-type";

/// How a value is represented — the one thing an entry declares.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Representation {
    /// An ordinary value its declared schema already validates. The name adds
    /// nominal identity for static wiring and has no runtime existence.
    Json,
    /// Not JSON at all. This is what makes a value unauthorable: no YAML literal
    /// is ever a byte buffer or a stream handle.
    Instance,
}

/// A named type parameter. Every parameter is optional and defaults to *any*.
#[derive(Debug, Clone)]
pub struct Parameter {
    pub name: String,
    /// This parameter's argument is what ITERATING a value of the type yields.
    /// Carried here because both runtimes read the identical entry bytes — a key
    /// only one half knew about would make the vocabulary language-bound, which
    /// is the divergence this design exists to prevent. Nothing in the Rust
    /// kernel consumes it yet; it has no CEL engine and does not type an
    /// iteration body.
    pub element: bool,
    /// The member this parameter's argument constrains — a schema the member's value
    /// must satisfy. Only on an entry declaring `members`.
    pub member: Option<String>,
    /// This parameter's argument is a token from [`HOST_ENTRY_KINDS`] saying what
    /// a host path names when something is there — only on a `fromHost` entry, at
    /// most one per entry. Found by this flag, never by the parameter's name.
    pub host_entry: bool,
    /// This parameter's argument is a media type, a key of `signatures`, saying what
    /// the file a host path names starts with — only on a `fromHost` entry, at most
    /// one per entry. Found by this flag, never by the parameter's name.
    pub host_media_type: bool,
    /// A host-media-type parameter's vocabulary: each media type with its alternative
    /// signatures, each a byte pattern read from the file's first byte (`None` any byte).
    pub signatures: Option<Vec<(String, Vec<MediaSignature>)>>,
    /// This parameter's argument is a list of relative entries a directory a host
    /// path names must hold — only on a `fromHost` entry, at most one per entry.
    /// Found by this flag, never by the parameter's name.
    pub host_contains: bool,
    /// This parameter's argument is a BOUND on the value, one of [`VALUE_TYPE_BOUNDS`]:
    /// a value of the type itself, written in its plain encoding, every value at the
    /// slot must be at least / at most / above / below. Only on a non-live instance
    /// with an encoding whose binding is [`Binding::ordered`]; each kind at most once.
    pub bound: Option<String>,
    /// This parameter's argument is a TOKEN SET — a string, or a non-empty list of
    /// strings, each fully matching its RE2 pattern, read as a set: a source fits a slot
    /// when the slot's set holds each of its tokens, whole or by its suffix.
    pub token: Option<Token>,
    /// This parameter's argument is a token picking a member's value type — only on a
    /// structural shape.
    pub member_type: Option<MemberType>,
    /// This parameter's argument supplies a type argument of a member's value type, only
    /// where a sibling member is present (or absent) — only on a structural shape.
    pub member_argument: Option<MemberArgument>,
    pub description: Option<String>,
}

/// A member whose value type a token picks: `types` maps each token to a declared type,
/// `default` the token an omitted argument reads as. The Node reader's `ValueTypeMemberType`.
#[derive(Debug, Clone)]
pub struct MemberType {
    pub member: String,
    pub types: Vec<(String, String)>,
    pub default: String,
}

/// What a token parameter's argument must look like, and what else it stands for. The Node
/// reader's `ValueTypeToken`.
#[derive(Debug, Clone)]
pub struct Token {
    pub pattern: String,
    /// A source token also stands for what follows this separator in it. Nothing in Rust
    /// compares token sets.
    pub suffix_separator: Option<String>,
}

/// A member's type argument a parameter supplies, under a condition on the value.
#[derive(Debug, Clone)]
pub struct MemberArgument {
    pub member: String,
    /// The parameter of the member's value type the argument is handed to.
    pub parameter: String,
    /// The member whose presence makes the argument apply (`present: true`), or whose
    /// absence does (`present: false`).
    pub sibling: String,
    pub present: bool,
}

/// Which members of a structural shape are a local bind endpoint's interface and port.
#[derive(Debug, Clone)]
pub struct Bind {
    pub address: String,
    pub port: String,
}

/// The closed vocabulary of a bound parameter, mirroring the Node reader's
/// `VALUE_TYPE_BOUNDS`.
pub const VALUE_TYPE_BOUNDS: &[&str] = &["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];

/// The closed vocabulary of a host-entry argument: `directory` names a directory,
/// `file` anything that is not one, links followed. Each runtime maps a token to
/// its own filesystem query.
pub const HOST_ENTRY_KINDS: &[&str] = &["file", "directory"];

/// A media type's signature: the bytes a file starts with, `None` where any byte stands.
pub type MediaSignature = Vec<Option<u8>>;

/// A media type as RFC 6838 spells one, in lower case — the Node reader's `MEDIA_TYPE_TOKEN`.
fn is_media_type_token(token: &str) -> bool {
    let part = |text: &str| {
        let mut chars = text.chars();
        chars.next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "!#$&^_.+-".contains(c))
    };
    token.split_once('/').is_some_and(|(kind, subtype)| part(kind) && part(subtype))
}

/// A signature from lower-case hex byte pairs, `??` for any byte, at least one byte fixed.
fn read_signature(pattern: &str) -> Option<MediaSignature> {
    if pattern.is_empty() || pattern.len() % 2 != 0 {
        return None;
    }
    let bytes: Option<MediaSignature> = pattern
        .as_bytes()
        .chunks(2)
        .map(|pair| match pair {
            b"??" => Some(None),
            [hi, lo] if pair.iter().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b)) => {
                u8::from_str_radix(std::str::from_utf8(&[*hi, *lo]).ok()?, 16).ok().map(Some)
            }
            _ => None,
        })
        .collect();
    bytes.filter(|bytes| bytes.iter().any(Option::is_some))
}

fn read_signatures(file: &str, raw: Option<&Value>) -> Vec<(String, Vec<MediaSignature>)> {
    let Some(map) = raw.and_then(Value::as_object).filter(|map| !map.is_empty()) else {
        panic!("Invalid value-type entry '{file}': a parameter's 'signatures' must be a non-empty mapping of media types to signatures");
    };
    map.iter()
        .map(|(media_type, patterns)| {
            assert!(
                is_media_type_token(media_type),
                "Invalid value-type entry '{file}': signatures key '{media_type}' is not a lower-case media type (type/subtype)"
            );
            let patterns = patterns.as_array().filter(|items| !items.is_empty()).unwrap_or_else(|| {
                panic!("Invalid value-type entry '{file}': signatures.{media_type} must be a non-empty sequence of signatures")
            });
            let signatures = patterns
                .iter()
                .map(|pattern| {
                    pattern.as_str().and_then(read_signature).unwrap_or_else(|| {
                        panic!(
                            "Invalid value-type entry '{file}': signatures.{media_type} signature {pattern} must be lower-case hex byte pairs, '??' for any byte, at least one byte fixed"
                        )
                    })
                })
                .collect();
            (media_type.clone(), signatures)
        })
        .collect()
}

/// One value type, exactly as its entry file declares it.
#[derive(Debug, Clone)]
pub struct ValueType {
    /// `Telo.`-qualified. The closed vocabulary an author writes at the name slot.
    pub name: String,
    pub representation: Representation,
    /// `json` only — the JSON Schema type this name refines.
    pub base: Option<String>,
    /// `json` only — the CEL type a value carries when JSON Schema cannot name
    /// it (`uint` over `integer`). Absent means a nominal brand over `base`.
    pub cel_type: Option<String>,
    /// `instance` only — the symbolic key [`BINDINGS`] maps.
    pub binding: Option<String>,
    /// Non-live `instance` only — the symbolic name of the one canonical plain
    /// JSON form.
    pub encoding: Option<String>,
    /// Non-live `instance` only, beside `encoding` — the JSON Schema of the written text,
    /// which stands for a node of the type in its plain form
    /// ([`crate::plain_json::plain_schema_of`]).
    pub plain_schema: Option<serde_json::Map<String, Value>>,
    /// `json` over `string` only — the anchor ([`HOST_ANCHORS`]) a host-supplied
    /// value is resolved against. Its presence makes the type a host path.
    pub from_host: Option<String>,
    /// An instance whose consumption has effects, so it is exempt from
    /// validation rather than asserted. Exemption is from VALIDATION, never from
    /// TYPING.
    pub live: bool,
    /// Non-live `instance` only — the members a value holds, each a JSON Schema: its
    /// fields, its object authoring form and, through `x-telo-sensitive`, what of it
    /// is redacted. Its encoding builds a value from them.
    pub members: Option<serde_json::Map<String, Value>>,
    /// Non-live `instance` with an encoding only — the code a text that does not read
    /// is refused under (`ERR_`-prefixed at runtime).
    pub accepts_text: Option<String>,
    /// Non-live `instance` with an encoding only — the unit a JSON integer is read in:
    /// the integer `n` is the text `<n><unit>` read through the encoding.
    pub integer_unit: Option<String>,
    /// A structural shape only — which members are a bind endpoint's interface and port.
    pub bind: Option<Bind>,
    /// An `instance` only — the CEL functions a value answers when called
    /// (`value.name(args)`), each implemented by this runtime's binding row.
    pub functions: Vec<ValueTypeFunctionDeclaration>,
    pub parameters: Vec<Parameter>,
    pub description: String,
}

/// One CEL function a value type declares — the Node reader's `ValueTypeFunction`. Its
/// `params` and `returns` are a callable's: each a JSON Schema, `nullable` admitting null.
#[derive(Debug, Clone, PartialEq)]
pub struct ValueTypeFunctionDeclaration {
    pub name: String,
    pub params: Vec<(String, serde_json::Map<String, Value>)>,
    pub returns: serde_json::Map<String, Value>,
    pub nullable: bool,
    pub description: String,
}

/// What a function a value type declares does: called with the value and the call's
/// arguments, it answers the result — `Null` where the declaration's result is nullable —
/// or why it answers none.
pub type ValueTypeFunction =
    fn(&telorun_cel_value::CelValue, &[telorun_cel_value::CelValue]) -> Result<telorun_cel_value::CelValue, String>;

/// The implementation of the function `name` an entry over `binding` declares.
pub fn value_type_function(binding: &str, name: &str) -> Option<ValueTypeFunction> {
    bindings()
        .get(binding)?
        .functions
        .iter()
        .find_map(|(declared, function)| (*declared == name).then_some(*function))
}

/// `Telo.Url`'s `resolve(string)`: the reference resolved against the URL, or null.
fn resolve_url(
    value: &telorun_cel_value::CelValue,
    args: &[telorun_cel_value::CelValue],
) -> Result<telorun_cel_value::CelValue, String> {
    use crate::plain_encoding::url_text;
    use telorun_cel_value::{CelHostValue, CelValue};
    let (CelValue::Host(host), [CelValue::String(reference)]) = (value, args) else {
        return Err("resolve: expected a Telo.Url and a string".into());
    };
    let Some(base) = host.payload().downcast_ref::<url_text::Url>() else {
        return Err("resolve: expected a Telo.Url".into());
    };
    Ok(match url_text::resolve(base, reference) {
        Some(url) => CelValue::Host(
            CelHostValue::named(url_text::URL_TYPE_KEY, std::sync::Arc::new(url)).map_err(|refused| refused.to_string())?,
        ),
        None => CelValue::Null,
    })
}

/// What this runtime can say about an `instance` representation.
///
/// Kept deliberately thin: that a slot holds bytes (so an `!include-bytes` embed can
/// fill it), that a live slot is exempt, whether values are ordered, and the CEL type a
/// value carries. A backend that needs more adds a field here rather than a second table.
#[derive(Debug, Clone, Copy)]
pub struct Binding {
    /// A human-readable name for the host representation, used in diagnostics.
    pub rust_type: &'static str,
    /// The CEL type a value of this representation carries — the Node row's `celType`.
    pub cel_type: &'static str,
    /// Whether two values of the representation are ordered, which a bound parameter
    /// compares through. An entry declaring a bound over an unordered binding is
    /// refused, as the Node reader refuses one whose binding has no `compare`.
    pub ordered: bool,
    /// A value of the representation, standing in for an expression at such a slot — the
    /// Node row's `placeholder`. A `live` row declares one too: its value is never
    /// validated, but static analysis asserts the type.
    pub placeholder: fn() -> telorun_cel_value::CelValue,
    /// What each function an entry over this binding declares does, by name.
    pub functions: &'static [(&'static str, ValueTypeFunction)],
}

fn bytes_placeholder() -> telorun_cel_value::CelValue {
    telorun_cel_value::CelValue::Bytes(Vec::new().into())
}

fn duration_placeholder() -> telorun_cel_value::CelValue {
    telorun_cel_value::CelValue::Duration(telorun_cel_value::CelDuration::from_total_nanos(0).expect("zero is a duration"))
}

fn timestamp_placeholder() -> telorun_cel_value::CelValue {
    telorun_cel_value::CelValue::Timestamp(telorun_cel_value::CelTimestamp::from_unix_nanos(0).expect("the epoch is a timestamp"))
}

/// What stands in for a live stream: of the stream type, and nothing to read.
struct StreamStandIn;

fn stream_placeholder() -> telorun_cel_value::CelValue {
    use telorun_cel_value::{CelHostValue, CelValue};
    CelValue::Host(CelHostValue::named("Stream", std::sync::Arc::new(StreamStandIn)).expect("the stream type is a host's own"))
}

fn url_placeholder() -> telorun_cel_value::CelValue {
    use crate::plain_encoding::url_text;
    use telorun_cel_value::{CelHostValue, CelValue};
    let members = [("scheme", "x"), ("host", "x")].into_iter().map(|(name, text)| (name.to_string(), Value::from(text))).collect();
    let url = url_text::compose(&members).expect("a scheme and a host write a URL");
    CelValue::Host(CelHostValue::named(url_text::URL_TYPE_KEY, std::sync::Arc::new(url)).expect("the URL type is a host's own"))
}

/// This runtime's binding table — the ONLY per-language artifact in the whole
/// mechanism. Keyed by an entry's symbolic `binding`, never by its name, so a
/// rename of a type touches no table.
fn bindings() -> &'static HashMap<&'static str, Binding> {
    static BINDINGS: OnceLock<HashMap<&'static str, Binding>> = OnceLock::new();
    BINDINGS.get_or_init(|| {
        HashMap::from([
            ("bytes", Binding { rust_type: "Bytes", cel_type: "bytes", ordered: false, placeholder: bytes_placeholder, functions: &[] }),
            (
                "duration",
                Binding { rust_type: "Duration", cel_type: "google.protobuf.Duration", ordered: true, placeholder: duration_placeholder, functions: &[] },
            ),
            ("stream", Binding { rust_type: "Stream", cel_type: "Stream", ordered: false, placeholder: stream_placeholder, functions: &[] }),
            (
                "timestamp",
                Binding { rust_type: "Timestamp", cel_type: "google.protobuf.Timestamp", ordered: false, placeholder: timestamp_placeholder, functions: &[] },
            ),
            (
                "url",
                Binding {
                    rust_type: "plain_encoding::url_text::Url",
                    cel_type: crate::plain_encoding::url_text::URL_TYPE_KEY,
                    ordered: false,
                    placeholder: url_placeholder,
                    functions: &[("resolve", resolve_url)],
                },
            ),
        ])
    })
}

/// The closed vocabulary of `fromHost` anchors, mirroring the Node reader's
/// `HOST_ANCHORS`: an anchor one runtime cannot map is a hard error there.
pub const HOST_ANCHORS: &[&str] = &["working-directory"];

/// The CEL type a `json` base carries — the Node reader's `CEL_TYPE_FOR_BASE`.
fn cel_type_for_base(base: &str) -> Option<&'static str> {
    Some(match base {
        "integer" => "int",
        "number" => "double",
        "string" => "string",
        "boolean" => "bool",
        "array" => "list",
        "object" => "map",
        _ => return None,
    })
}

/// The CEL types a `json` base carries beyond its own, which only `celType` states.
fn cel_types_beyond_base(base: &str) -> &'static [&'static str] {
    match base {
        "integer" => &["uint"],
        _ => &[],
    }
}

// The entries, embedded. Listed explicitly because Rust has no glob include —
// the Node half generates its barrel from the same directory listing, and a file
// missing from either is a type that is simply not in the vocabulary.
const ENTRY_FILES: &[(&str, &str)] = &[
    ("telo-bytes.json", include_str!("../../../value-types/telo-bytes.json")),
    ("telo-duration.json", include_str!("../../../value-types/telo-duration.json")),
    ("telo-host-path.json", include_str!("../../../value-types/telo-host-path.json")),
    ("telo-listen-address.json", include_str!("../../../value-types/telo-listen-address.json")),
    ("telo-stream.json", include_str!("../../../value-types/telo-stream.json")),
    ("telo-tcp-port.json", include_str!("../../../value-types/telo-tcp-port.json")),
    ("telo-timestamp.json", include_str!("../../../value-types/telo-timestamp.json")),
    ("telo-udp-port.json", include_str!("../../../value-types/telo-udp-port.json")),
    ("telo-uint64.json", include_str!("../../../value-types/telo-uint64.json")),
    ("telo-url.json", include_str!("../../../value-types/telo-url.json")),
];

/// The closed key vocabulary an entry is written in. Mirrors the Node reader's
/// `ENTRY_KEYS`: an unrecognized key is an authoring mistake whose only other
/// outcome is a datum that quietly means nothing, and an entry refused on one
/// runtime must be refused on the other.
const ENTRY_KEYS: &[&str] = &[
    "name",
    "representation",
    "base",
    "celType",
    "binding",
    "encoding",
    "plainSchema",
    "fromHost",
    "live",
    "members",
    "acceptsText",
    "integerForm",
    "bind",
    "functions",
    "parameters",
    "description",
    "$comment",
];

fn read_entry(file: &str, raw: &Value) -> ValueType {
    let obj = raw
        .as_object()
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': an entry must be a mapping"));
    for key in obj.keys() {
        assert!(
            ENTRY_KEYS.contains(&key.as_str()),
            "Invalid value-type entry '{file}': an entry has no key '{key}'. Known keys: {ENTRY_KEYS:?}."
        );
    }
    let string = |key: &str| -> Option<String> {
        obj.get(key).and_then(Value::as_str).map(str::to_owned)
    };
    let name = string("name")
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'name' must be a string"));
    let representation = match string("representation").as_deref() {
        Some("json") => Representation::Json,
        Some("instance") => Representation::Instance,
        other => panic!(
            "Invalid value-type entry '{file}': 'representation' must be 'json' or 'instance', got {other:?}"
        ),
    };
    let binding = string("binding");
    let base = string("base");
    let cel_type = string("celType");
    let encoding = string("encoding");
    let plain_schema = obj.get("plainSchema").map(|raw| {
        raw.as_object().cloned().unwrap_or_else(|| {
            panic!("Invalid value-type entry '{file}': 'plainSchema' must be a JSON Schema object")
        })
    });
    let from_host = string("fromHost");
    let live = obj.get("live").and_then(Value::as_bool).unwrap_or(false);
    // The same representation rules the Node reader enforces, so an entry never
    // loads on one runtime and fails on the other.
    match representation {
        Representation::Json => {
            assert!(
                binding.is_none() && encoding.is_none() && plain_schema.is_none(),
                "Invalid value-type entry '{file}': a 'json' representation takes no 'binding', 'encoding' or 'plainSchema'"
            );
            if let Some(cel) = cel_type.as_deref() {
                let beyond = cel_types_beyond_base(base.as_deref().unwrap_or_default());
                assert!(
                    beyond.contains(&cel),
                    "Invalid value-type entry '{file}': 'celType' '{cel}' is not a CEL type its base carries beyond its own"
                );
            }
            if let Some(anchor) = from_host.as_deref() {
                assert!(
                    base.as_deref() == Some("string"),
                    "Invalid value-type entry '{file}': 'fromHost' needs a 'string' base"
                );
                assert!(
                    HOST_ANCHORS.contains(&anchor),
                    "Invalid value-type entry '{file}': fromHost '{anchor}' is not an anchor this runtime knows ({HOST_ANCHORS:?})"
                );
            }
        }
        Representation::Instance => {
            assert!(
                base.is_none() && cel_type.is_none(),
                "Invalid value-type entry '{file}': an 'instance' representation takes no 'base' or 'celType'"
            );
            assert!(
                from_host.is_none(),
                "Invalid value-type entry '{file}': an 'instance' representation takes no 'fromHost'"
            );
            if live {
                assert!(
                    encoding.is_none() && plain_schema.is_none(),
                    "Invalid value-type entry '{file}': a 'live' representation takes no 'encoding' or 'plainSchema'"
                );
            } else {
                let name = encoding.as_deref().unwrap_or_else(|| {
                    panic!("Invalid value-type entry '{file}': a non-live 'instance' representation needs an 'encoding'")
                });
                let known: Vec<&str> = PLAIN_ENCODINGS.iter().map(|encoding| encoding.name).collect();
                assert!(
                    known.contains(&name),
                    "Invalid value-type entry '{file}': encoding '{name}' has no codec in this runtime ({known:?})"
                );
                assert!(
                    plain_schema.is_some(),
                    "Invalid value-type entry '{file}': a non-live 'instance' representation needs 'plainSchema'"
                );
            }
        }
    }
    // A binding with no row in THIS host's table is a hard error, never a
    // skipped assertion — see the module header.
    if let Some(key) = binding.as_deref() {
        assert!(
            bindings().contains_key(key),
            "Invalid value-type entry '{file}': binding '{key}' has no row in this runtime's \
             table — a value type whose assertion cannot be produced would silently exempt \
             every slot that declares it"
        );
    }
    let parameters: Vec<Parameter> = obj
        .get("parameters")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    // Same closed vocabulary as the Node reader: an unknown key is
                    // an authoring mistake whose only other outcome is a parameter
                    // that quietly does not mean what it says.
                    if let Some(map) = item.as_object() {
                        for key in map.keys() {
                            assert!(
                                matches!(key.as_str(), "name" | "description" | "element" | "member" | "hostEntry" | "hostMediaType" | "signatures" | "hostContains" | "bound" | "token" | "memberType" | "memberArgument"),
                                "Invalid value-type entry '{file}': a parameter has no key '{key}'"
                            );
                        }
                        let roles = ["element", "member", "hostEntry", "hostMediaType", "hostContains", "bound", "token", "memberType", "memberArgument"]
                            .iter()
                            .filter(|role| map.contains_key(**role))
                            .count();
                        for role in ["token", "memberType", "memberArgument"] {
                            assert!(
                                !map.contains_key(role) || roles == 1,
                                "Invalid value-type entry '{file}': a parameter declares '{role}' beside another role"
                            );
                        }
                    }
                    Parameter {
                    name: item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or_else(|| {
                            panic!("Invalid value-type entry '{file}': a parameter needs a 'name'")
                        })
                        .to_owned(),
                    element: item
                        .get("element")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    member: item.get("member").and_then(Value::as_str).map(str::to_owned),
                    host_entry: match item.get("hostEntry") {
                        None => false,
                        Some(Value::Bool(flag)) => *flag,
                        Some(_) => panic!(
                            "Invalid value-type entry '{file}': a parameter's 'hostEntry' must be a boolean when present"
                        ),
                    },
                    host_media_type: match item.get("hostMediaType") {
                        None => false,
                        Some(Value::Bool(flag)) => *flag,
                        Some(_) => panic!(
                            "Invalid value-type entry '{file}': a parameter's 'hostMediaType' must be a boolean when present"
                        ),
                    },
                    host_contains: match item.get("hostContains") {
                        None => false,
                        Some(Value::Bool(flag)) => *flag,
                        Some(_) => panic!(
                            "Invalid value-type entry '{file}': a parameter's 'hostContains' must be a boolean when present"
                        ),
                    },
                    signatures: match (item.get("hostMediaType"), item.get("signatures")) {
                        (Some(Value::Bool(true)), raw) => Some(read_signatures(file, raw)),
                        (_, None) => None,
                        (_, Some(_)) => panic!(
                            "Invalid value-type entry '{file}': a parameter declares 'signatures' exactly when it declares 'hostMediaType'"
                        ),
                    },
                    bound: item.get("bound").map(|bound| {
                        let bound = bound.as_str().filter(|bound| VALUE_TYPE_BOUNDS.contains(bound));
                        bound
                            .unwrap_or_else(|| panic!(
                                "Invalid value-type entry '{file}': a parameter's 'bound' must be one of {VALUE_TYPE_BOUNDS:?} when present"
                            ))
                            .to_owned()
                    }),
                    token: item.get("token").map(|raw| read_token(file, raw)),
                    member_type: item.get("memberType").map(|raw| read_member_type(file, raw)),
                    member_argument: item.get("memberArgument").map(|raw| read_member_argument(file, raw)),
                    description: item
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    // Mirrors the Node reader's arity check. The entries are shared DATA read by
    // both runtimes, so an entry that is a hard startup error on one and loads
    // silently on the other reintroduces exactly the divergence a data-only
    // vocabulary exists to prevent — and two element parameters make "the element
    // of this value" ambiguous, which every consumer would resolve by taking the
    // first.
    if parameters.iter().filter(|p: &&Parameter| p.element).count() > 1 {
        panic!("Invalid value-type entry '{file}': at most one parameter may declare 'element'");
    }
    // A host-entry token says what a host path names, so it belongs to a host
    // path alone, and two would make "what this path names" ambiguous.
    if parameters.iter().any(|p| p.host_entry) && from_host.is_none() {
        panic!("Invalid value-type entry '{file}': 'hostEntry' belongs to a parameter of a type declaring 'fromHost'");
    }
    if parameters.iter().filter(|p: &&Parameter| p.host_entry).count() > 1 {
        panic!("Invalid value-type entry '{file}': at most one parameter may declare 'hostEntry'");
    }
    if parameters.iter().any(|p| p.host_media_type) && from_host.is_none() {
        panic!("Invalid value-type entry '{file}': 'hostMediaType' belongs to a parameter of a type declaring 'fromHost'");
    }
    if parameters.iter().filter(|p: &&Parameter| p.host_media_type).count() > 1 {
        panic!("Invalid value-type entry '{file}': at most one parameter may declare 'hostMediaType'");
    }
    if parameters.iter().any(|p| p.host_contains) && from_host.is_none() {
        panic!("Invalid value-type entry '{file}': 'hostContains' belongs to a parameter of a type declaring 'fromHost'");
    }
    if parameters.iter().filter(|p: &&Parameter| p.host_contains).count() > 1 {
        panic!("Invalid value-type entry '{file}': at most one parameter may declare 'hostContains'");
    }
    // A bound is a value of the type, written in its encoding and compared through its
    // binding's ordering, by the Node reader's rules.
    for bound in VALUE_TYPE_BOUNDS {
        if parameters.iter().filter(|p| p.bound.as_deref() == Some(bound)).count() > 1 {
            panic!("Invalid value-type entry '{file}': at most one parameter may declare 'bound: {bound}'");
        }
    }
    if parameters.iter().any(|p| p.bound.is_some()) {
        assert!(
            representation == Representation::Instance && !live && encoding.is_some(),
            "Invalid value-type entry '{file}': 'bound' belongs to a parameter of a non-live 'instance' with an 'encoding'"
        );
        let ordered = binding.as_deref().and_then(|key| bindings().get(key)).is_some_and(|b| b.ordered);
        assert!(
            ordered,
            "Invalid value-type entry '{file}': a parameter declares 'bound', but its binding has no ordering in this runtime"
        );
    }

    // `members` and `acceptsText`, by the Node reader's rules: an entry refused on one
    // runtime is refused on the other.
    let structural = representation == Representation::Json && base.as_deref() == Some("object");
    let members = obj.get("members").map(|raw| {
        assert!(
            structural || (representation == Representation::Instance && !live),
            "Invalid value-type entry '{file}': 'members' belongs to a non-live 'instance' representation or a 'json' one over 'object'"
        );
        let members = raw
            .as_object()
            .filter(|members| !members.is_empty())
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'members' must be a non-empty mapping of member names to schemas"));
        for (member, schema) in members {
            assert!(
                is_member_name(member),
                "Invalid value-type entry '{file}': member '{member}' is not spelled as a name, which a CEL field must be"
            );
            assert!(schema.is_object(), "Invalid value-type entry '{file}': member '{member}' must be a schema");
            assert!(
                !structural || schema.get("x-telo-sensitive").is_none(),
                "Invalid value-type entry '{file}': member '{member}' of a 'json' entry cannot declare 'x-telo-sensitive'"
            );
        }
        if let Some(name) = encoding.as_deref() {
            assert!(
                PLAIN_ENCODINGS.iter().any(|encoding| encoding.name == name && encoding.composes),
                "Invalid value-type entry '{file}': encoding '{name}' builds no value from members, so 'members' could not be authored"
            );
        }
        members.clone()
    });
    let accepts_text = obj.get("acceptsText").map(|raw| {
        assert!(
            representation == Representation::Instance && !live && encoding.is_some(),
            "Invalid value-type entry '{file}': 'acceptsText' belongs to a non-live 'instance' with an 'encoding'"
        );
        let object = raw
            .as_object()
            .filter(|object| object.keys().all(|key| key == "code"))
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'acceptsText' is a mapping holding exactly 'code'"));
        let code = object.get("code").and_then(Value::as_str).unwrap_or_default();
        let mut chars = code.chars();
        assert!(
            matches!(chars.next(), Some(c) if c.is_ascii_uppercase())
                && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'),
            "Invalid value-type entry '{file}': 'acceptsText.code' '{code}' is not spelled as a diagnostic code"
        );
        code.to_owned()
    });
    let integer_unit = obj.get("integerForm").map(|raw| {
        assert!(
            representation == Representation::Instance && !live && encoding.is_some(),
            "Invalid value-type entry '{file}': 'integerForm' belongs to a non-live 'instance' with an 'encoding'"
        );
        let unit = raw
            .as_object()
            .filter(|object| object.keys().all(|key| key == "unit"))
            .and_then(|object| object.get("unit"))
            .and_then(Value::as_str)
            .filter(|unit| !unit.is_empty())
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'integerForm' is a mapping holding exactly 'unit'"));
        let name = encoding.as_deref().unwrap_or_default();
        assert!(
            crate::plain_encoding::reads_text(name, &format!("0{unit}")),
            "Invalid value-type entry '{file}': 'integerForm.unit' '{unit}' is not a unit encoding '{name}' reads ('0{unit}' does not decode)"
        );
        unit.to_owned()
    });
    let has_member = |member: &str| members.as_ref().is_some_and(|members| members.contains_key(member));
    for parameter in &parameters {
        if let Some(member) = &parameter.member {
            assert!(
                has_member(member),
                "Invalid value-type entry '{file}': parameter '{}' binds 'member: {member}', which is not one of its 'members'",
                parameter.name
            );
        }
        let targeted = parameter
            .member_type
            .as_ref()
            .map(|t| &t.member)
            .or(parameter.member_argument.as_ref().map(|a| &a.member));
        if let Some(member) = targeted {
            assert!(
                has_member(member),
                "Invalid value-type entry '{file}': parameter '{}' names member '{member}', which is not one of its 'members'",
                parameter.name
            );
        }
        if let Some(argument) = &parameter.member_argument {
            assert!(
                has_member(&argument.sibling),
                "Invalid value-type entry '{file}': parameter '{}' is conditioned on member '{}', which is not one of its 'members'",
                parameter.name,
                argument.sibling
            );
        }
    }
    for member in members.iter().flat_map(|members| members.keys()) {
        assert!(
            parameters.iter().filter(|p| p.member_type.as_ref().is_some_and(|t| &t.member == member)).count() <= 1,
            "Invalid value-type entry '{file}': at most one parameter may declare 'memberType' for member '{member}'"
        );
    }
    let bind = obj.get("bind").map(|raw| {
        assert!(
            representation == Representation::Json && members.is_some(),
            "Invalid value-type entry '{file}': 'bind' belongs to a 'json' entry declaring 'members'"
        );
        let object = raw
            .as_object()
            .filter(|object| object.len() == 2 && object.contains_key("address") && object.contains_key("port"))
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'bind' is a mapping holding exactly 'address' and 'port'"));
        let member = |key: &str| -> String {
            let name = object
                .get(key)
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': '{key}' must be a non-empty string"));
            assert!(
                has_member(name),
                "Invalid value-type entry '{file}': 'bind' names member '{name}', which is not one of its 'members'"
            );
            name.to_owned()
        };
        Bind { address: member("address"), port: member("port") }
    });
    let functions = read_functions(file, obj, representation, binding.as_deref(), members.as_ref());

    ValueType {
        name,
        representation,
        base,
        cel_type,
        binding,
        encoding,
        plain_schema,
        from_host,
        live,
        members,
        accepts_text,
        integer_unit,
        bind,
        functions,
        parameters,
        description: string("description").unwrap_or_default(),
    }
}

/// Whether `name` is spelled as a name, which a CEL field or method must be.
fn is_member_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// An `instance`'s CEL functions — the Node reader's `readFunctions`, refusal for refusal.
fn read_functions(
    file: &str,
    obj: &serde_json::Map<String, Value>,
    representation: Representation,
    binding: Option<&str>,
    members: Option<&serde_json::Map<String, Value>>,
) -> Vec<ValueTypeFunctionDeclaration> {
    let Some(raw) = obj.get("functions") else {
        return Vec::new();
    };
    assert!(
        representation == Representation::Instance,
        "Invalid value-type entry '{file}': 'functions' belongs to an 'instance' representation, whose binding implements them"
    );
    let items = raw
        .as_array()
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'functions' must be a non-empty sequence of functions"));
    let mut functions: Vec<ValueTypeFunctionDeclaration> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let object = item
            .as_object()
            .filter(|object| object.keys().all(|key| matches!(key.as_str(), "name" | "params" | "returns" | "description")))
            .unwrap_or_else(|| {
                panic!("Invalid value-type entry '{file}': functions[{i}] is a mapping of 'name', 'params', 'returns' and 'description'")
            });
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'name' must be a non-empty string"))
            .to_owned();
        assert!(
            is_member_name(&name),
            "Invalid value-type entry '{file}': functions[{i}] name '{name}' is not spelled as a name"
        );
        assert!(
            !functions.iter().any(|held| held.name == name),
            "Invalid value-type entry '{file}': function '{name}' is declared twice"
        );
        assert!(
            !members.is_some_and(|members| members.contains_key(&name)),
            "Invalid value-type entry '{file}': function '{name}' is named like one of its members"
        );
        assert!(
            binding.and_then(|binding| value_type_function(binding, &name)).is_some(),
            "Invalid value-type entry '{file}': function '{name}' has no implementation in binding '{}' of this runtime's table",
            binding.unwrap_or_default()
        );
        let params = object
            .get("params")
            .and_then(Value::as_array)
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': functions[{i}].params must be a sequence"))
            .iter()
            .enumerate()
            .map(|(k, param)| {
                let param = param
                    .as_object()
                    .filter(|param| {
                        param.keys().all(|key| matches!(key.as_str(), "name" | "schema" | "description"))
                            && param.get("name").is_some_and(Value::is_string)
                            && param.get("schema").is_some_and(Value::is_object)
                            && param.get("description").is_none_or(Value::is_string)
                    })
                    .unwrap_or_else(|| {
                        panic!("Invalid value-type entry '{file}': functions[{i}].params[{k}] is a mapping of 'name', a 'schema' and an optional 'description'")
                    });
                (param["name"].as_str().unwrap_or_default().to_owned(), param["schema"].as_object().cloned().unwrap_or_default())
            })
            .collect();
        let returns = object
            .get("returns")
            .and_then(Value::as_object)
            .filter(|returns| {
                returns.keys().all(|key| matches!(key.as_str(), "schema" | "nullable" | "description"))
                    && returns.get("schema").is_some_and(Value::is_object)
                    && returns.get("nullable").is_none_or(Value::is_boolean)
                    && returns.get("description").is_none_or(Value::is_string)
            })
            .unwrap_or_else(|| {
                panic!("Invalid value-type entry '{file}': functions[{i}].returns is a mapping of a 'schema', an optional 'nullable' and an optional 'description'")
            });
        functions.push(ValueTypeFunctionDeclaration {
            name,
            params,
            returns: returns["schema"].as_object().cloned().unwrap_or_default(),
            nullable: returns.get("nullable").and_then(Value::as_bool).unwrap_or(false),
            description: object
                .get("description")
                .and_then(Value::as_str)
                .filter(|description| !description.is_empty())
                .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'description' must be a non-empty string"))
                .to_owned(),
        });
    }
    functions
}

fn read_token(file: &str, raw: &Value) -> Token {
    let map = raw
        .as_object()
        .filter(|map| map.keys().all(|key| key == "pattern" || key == "suffixSeparator"))
        .unwrap_or_else(|| panic!(
            "Invalid value-type entry '{file}': a parameter's 'token' must be a mapping holding only 'pattern' and 'suffixSeparator'"
        ));
    let text = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_owned);
    Token {
        pattern: map.get("pattern").and_then(text).unwrap_or_else(|| panic!(
            "Invalid value-type entry '{file}': a parameter's 'token.pattern' must be a non-empty string"
        )),
        suffix_separator: map.get("suffixSeparator").map(|separator| text(separator).unwrap_or_else(|| panic!(
            "Invalid value-type entry '{file}': a parameter's 'token.suffixSeparator' must be a non-empty string when present"
        ))),
    }
}

fn read_member_type(file: &str, raw: &Value) -> MemberType {
    let object = raw
        .as_object()
        .filter(|object| object.keys().all(|key| matches!(key.as_str(), "member" | "types" | "default")))
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': a parameter's 'memberType' must be a mapping holding only 'member', 'types' and 'default'"));
    let text = |key: &str| -> String {
        object
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': '{key}' must be a non-empty string"))
            .to_owned()
    };
    let member = text("member");
    let types: Vec<(String, String)> = object
        .get("types")
        .and_then(Value::as_object)
        .filter(|types| !types.is_empty())
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': a parameter's 'memberType.types' must be a non-empty mapping of tokens to value type names"))
        .iter()
        .map(|(token, name)| {
            let name = name
                .as_str()
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'memberType.types.{token}' must be a value type name"));
            (token.clone(), name.to_owned())
        })
        .collect();
    let default = text("default");
    assert!(
        types.iter().any(|(token, _)| *token == default),
        "Invalid value-type entry '{file}': 'memberType.default' '{default}' is not a key of its 'types'"
    );
    MemberType { member, types, default }
}

fn read_member_argument(file: &str, raw: &Value) -> MemberArgument {
    let object = raw
        .as_object()
        .filter(|object| object.keys().all(|key| matches!(key.as_str(), "member" | "parameter" | "when")))
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': a parameter's 'memberArgument' must be a mapping holding only 'member', 'parameter' and 'when'"));
    let text = |key: &str| -> String {
        object
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': '{key}' must be a non-empty string"))
            .to_owned()
    };
    let when = object
        .get("when")
        .and_then(Value::as_object)
        .filter(|when| when.len() == 1 && (when.contains_key("present") || when.contains_key("absent")))
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': 'memberArgument.when' must be a mapping holding exactly one of 'present' or 'absent'"));
    let (key, sibling) = when.iter().next().expect("one key");
    let sibling = sibling
        .as_str()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| panic!("Invalid value-type entry '{file}': '{key}' must be a non-empty string"))
        .to_owned();
    MemberArgument { member: text("member"), parameter: text("parameter"), sibling, present: key == "present" }
}

/// Whether `entry` is a STRUCTURAL SHAPE: a `json` entry over `object` declaring
/// `members` — an ordinary object with no CEL name and no brand.
pub fn is_structural_shape(entry: &ValueType) -> bool {
    entry.representation == Representation::Json && entry.members.is_some()
}

/// The value types a member of a structural shape may carry: each `memberType` choice,
/// else the type its own schema names.
fn member_type_names<'a>(entry: &'a ValueType, member: &str) -> Vec<&'a str> {
    if let Some(picked) = entry.parameters.iter().find_map(|p| p.member_type.as_ref().filter(|t| t.member == member)) {
        return picked.types.iter().map(|(_, name)| name.as_str()).collect();
    }
    entry.members.as_ref().and_then(|members| members.get(member)).and_then(declared_name).into_iter().collect()
}

/// The member roles of `entry` against the whole vocabulary, by the Node reader's rules.
fn check_member_roles(file: &str, entry: &ValueType, by_name: &HashMap<String, ValueType>) {
    for parameter in &entry.parameters {
        if parameter.member_type.is_none() && parameter.member_argument.is_none() {
            continue;
        }
        assert!(
            is_structural_shape(entry),
            "Invalid value-type entry '{file}': parameter '{}' declares a member role, which belongs to a 'json' entry declaring 'members'",
            parameter.name
        );
        for (_, name) in parameter.member_type.iter().flat_map(|t| t.types.iter()) {
            assert!(
                by_name.get(name).is_some_and(|target| !is_structural_shape(target)),
                "Invalid value-type entry '{file}': parameter '{}' picks '{name}', which is not a declared value type other than a structural shape",
                parameter.name
            );
        }
        let Some(argument) = &parameter.member_argument else { continue };
        let types = member_type_names(entry, &argument.member);
        assert!(
            !types.is_empty(),
            "Invalid value-type entry '{file}': parameter '{}' supplies an argument to member '{}', which carries no value type",
            parameter.name,
            argument.member
        );
        for name in types {
            assert!(
                by_name.get(name).is_some_and(|target| target.parameters.iter().any(|p| p.name == argument.parameter)),
                "Invalid value-type entry '{file}': parameter '{}' supplies '{}', which '{name}' does not declare",
                parameter.name,
                argument.parameter
            );
        }
    }
}

/// Every declared value type, by name and in entry-file order.
struct Registry {
    by_name: HashMap<String, ValueType>,
    order: Vec<String>,
}

fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut registry = Registry { by_name: HashMap::new(), order: Vec::new() };
        for (file, text) in ENTRY_FILES {
            let raw: Value = serde_json::from_str(text)
                .unwrap_or_else(|e| panic!("Invalid value-type entry '{file}': {e}"));
            let entry = read_entry(file, &raw);
            assert!(
                !registry.by_name.contains_key(&entry.name),
                "Invalid value-type entry '{file}': '{}' is already declared",
                entry.name
            );
            registry.order.push(entry.name.clone());
            registry.by_name.insert(entry.name.clone(), entry);
        }
        for (file, name) in ENTRY_FILES.iter().map(|(file, _)| *file).zip(registry.order.iter()) {
            check_member_roles(file, &registry.by_name[name], &registry.by_name);
        }
        registry
    })
}

/// Every declared value type, keyed by its `Telo.`-qualified name.
pub fn value_types() -> &'static HashMap<String, ValueType> {
    &registry().by_name
}

/// Every declared value type in entry-file order — the order the Node reader's
/// `VALUE_TYPES` iterates in, which is the order a type registration is made in.
pub fn value_types_in_order() -> impl Iterator<Item = &'static ValueType> {
    let registry = registry();
    registry.order.iter().map(|name| &registry.by_name[name])
}

/// The CEL type a value at a slot of this type carries: a `json` representation its own
/// name as a nominal brand (or its `celType`), an `instance` what its binding says.
pub fn cel_type_of_value_type(entry: &ValueType) -> &str {
    match entry.representation {
        Representation::Json => entry.cel_type.as_deref().unwrap_or(&entry.name),
        Representation::Instance => {
            let key = entry.binding.as_deref().expect("an instance entry names its binding");
            bindings()[key].cel_type
        }
    }
}

/// The CEL type a brand degrades to where the consuming slot declares none, or `None` for
/// an `instance`, which has no base to fall back to.
pub fn cel_base_of_value_type(entry: &ValueType) -> Option<&'static str> {
    match entry.representation {
        Representation::Json => entry.base.as_deref().and_then(cel_type_for_base),
        Representation::Instance => None,
    }
}

/// Every `json` representation's CEL brand and the base type it refines, in entry-file
/// order. An entry declaring a `celType` is not a brand: its values carry that type.
pub fn value_brand_bases() -> Vec<(&'static str, &'static str)> {
    value_types_in_order()
        .filter(|entry| entry.cel_type.is_none() && !is_structural_shape(entry))
        .filter_map(|entry| cel_base_of_value_type(entry).map(|base| (entry.name.as_str(), base)))
        .collect()
}

/// The members of the value type a schema node declares, or `None` when it declares none
/// or a type without members.
pub fn members_of(schema: &Value) -> Option<&'static serde_json::Map<String, Value>> {
    value_type_of(schema)?.members.as_ref()
}

/// The unit a JSON integer is read in for the type a runtime holds under `binding`, or
/// `None` when that type has no integer form. Found by binding — the key this runtime
/// maps to its own identity — never by a type's name.
pub fn integer_unit_of_binding(binding: &str) -> Option<&'static str> {
    value_types()
        .values()
        .find(|entry| entry.binding.as_deref() == Some(binding))
        .and_then(|entry| entry.integer_unit.as_deref())
}

/// The largest integer every runtime reads exactly — a JSON number past it is already
/// some other integer in a runtime holding numbers as doubles, so an integer form
/// admits only integers within it, alike everywhere.
pub const MAX_EXACT_INTEGER: i64 = (1 << 53) - 1;

/// The name a schema node declares, in either spelling: a bare name, or the
/// object form carrying type arguments.
///
/// Returns the name even when it is not a declared type — reading an unknown one
/// as "no value type" is the silent degrade this annotation replaced. Judging it
/// is the analyzer's job, which is where a name can be reported against the
/// manifest that wrote it.
pub fn declared_name(schema: &Value) -> Option<&str> {
    match schema.get(X_TELO_TYPE)? {
        Value::String(name) => Some(name.as_str()),
        Value::Object(map) => map.get("name").and_then(Value::as_str),
        _ => None,
    }
}

/// The entry a schema node declares, or `None` — a node naming a structural shape
/// declares no value type ([`structural_shape_of`] reads it).
pub fn value_type_of(schema: &Value) -> Option<&'static ValueType> {
    value_types().get(declared_name(schema)?).filter(|entry| !is_structural_shape(entry))
}

/// Whether a parameter's argument is a written value — a token, a bound, a member type — rather
/// than a schema. A member argument takes its target parameter's form.
pub fn written_argument(entry: &ValueType, key: &str) -> bool {
    let Some(parameter) = entry.parameters.iter().find(|parameter| parameter.name == key) else { return false };
    if parameter.host_entry
        || parameter.host_media_type
        || parameter.host_contains
        || parameter.token.is_some()
        || parameter.bound.is_some()
        || parameter.member_type.is_some()
    {
        return true;
    }
    let Some(argument) = &parameter.member_argument else { return false };
    member_type_names(entry, &argument.member)
        .iter()
        .any(|name| value_types().get(*name).is_some_and(|entry| written_argument(entry, &argument.parameter)))
}

/// The stand-in for an expression at this slot, or `None` when the node declares no type
/// represented as an instance, whose own shape decides then — Node's `valueTypePlaceholder`.
pub fn value_type_placeholder(schema: &Value) -> Option<telorun_cel_value::CelValue> {
    Some((bindings().get(value_type_of(schema)?.binding.as_deref()?)?.placeholder)())
}

/// The structural shape a schema node names, or `None`.
pub fn structural_shape_of(schema: &Value) -> Option<&'static ValueType> {
    value_types().get(declared_name(schema)?).filter(|entry| is_structural_shape(entry))
}

/// Keywords that describe rather than constrain: a slot's own wording wins over a member's.
const ANNOTATION_KEYWORDS: &[&str] = &["title", "description", "$comment", "examples", "deprecated"];

/// Whether `when` holds on `value`: `Some` where the value is a written object, `None`
/// where it is not (an expression, or no value at all).
fn member_condition_holds(argument: &MemberArgument, value: Option<&Value>) -> Option<bool> {
    let object = value?.as_object()?;
    if object.get("__tagged") == Some(&Value::Bool(true)) || object.get("__compiled") == Some(&Value::Bool(true)) {
        return None;
    }
    let present = object.get(&argument.sibling).is_some_and(|v| !v.is_null());
    Some(present == argument.present)
}

/// A member's schema with its value type laid over it — the Node SDK's
/// `structuralMemberSchema`.
fn structural_member_schema(entry: &ValueType, args: &serde_json::Map<String, Value>, member: &str, value: Option<&Value>) -> Value {
    let mut own = entry.members.as_ref().and_then(|m| m.get(member)).cloned().unwrap_or_else(|| Value::Object(Default::default()));
    let picked = entry.parameters.iter().find(|p| p.member_type.as_ref().is_some_and(|t| t.member == member));
    let type_name: Option<String> = match picked {
        Some(parameter) => {
            let picked = parameter.member_type.as_ref().expect("a member type");
            let token = args.get(&parameter.name).and_then(Value::as_str);
            let chosen = token.filter(|token| picked.types.iter().any(|(t, _)| t == token)).unwrap_or(&picked.default);
            picked.types.iter().find(|(t, _)| t == chosen).map(|(_, name)| name.clone())
        }
        None => member_type_names(entry, member).first().map(|name| (*name).to_owned()),
    };
    let Some(type_name) = type_name else { return own };
    let mut annotation = match own.get(X_TELO_TYPE) {
        Some(Value::Object(map)) => map.clone(),
        _ => serde_json::Map::new(),
    };
    annotation.insert("name".into(), Value::String(type_name.clone()));
    for parameter in &entry.parameters {
        let Some(argument) = parameter.member_argument.as_ref().filter(|a| a.member == member) else { continue };
        let Some(written) = args.get(&parameter.name) else { continue };
        if member_condition_holds(argument, value) != Some(true) {
            continue;
        }
        annotation.insert(argument.parameter.clone(), written.clone());
    }
    let laid = if annotation.len() == 1 { Value::String(type_name) } else { Value::Object(annotation) };
    own.as_object_mut().expect("a member schema is an object").insert(X_TELO_TYPE.into(), laid);
    own
}

/// The written arguments of an annotation, `name` aside.
fn annotation_args(schema: &Value) -> serde_json::Map<String, Value> {
    match schema.get(X_TELO_TYPE) {
        Some(Value::Object(map)) => map.iter().filter(|(key, _)| *key != "name").map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => serde_json::Map::new(),
    }
}

/// One annotation holding both, or `None` when they name different types.
fn merged_type_annotation(member: &Value, sibling: &Value) -> Option<Value> {
    let wrap = |annotation: &Value| serde_json::json!({ X_TELO_TYPE: annotation });
    let (a, b) = (wrap(member), wrap(sibling));
    let name = declared_name(&a)?;
    if declared_name(&b)? != name {
        return None;
    }
    let mut merged = annotation_args(&b);
    merged.extend(annotation_args(&a));
    if merged.is_empty() {
        return Some(Value::String(name.to_owned()));
    }
    merged.insert("name".into(), Value::String(name.to_owned()));
    Some(Value::Object(merged))
}

/// A member's schema conjoined with the slot's own property of that name — the Node
/// SDK's `conjoinMember`.
fn conjoin_member(member: Value, sibling: Option<&Value>) -> Value {
    let Some(Value::Object(sibling)) = sibling else { return member };
    if sibling.get("allOf").and_then(Value::as_array).is_some_and(|all| all.contains(&member)) {
        return Value::Object(sibling.clone());
    }
    let mut merged = sibling.clone();
    for (key, value) in member.as_object().into_iter().flatten() {
        let Some(theirs) = sibling.get(key) else {
            merged.insert(key.clone(), value.clone());
            continue;
        };
        if ANNOTATION_KEYWORDS.contains(&key.as_str()) || theirs == value {
            continue;
        }
        if key == X_TELO_TYPE {
            if let Some(annotation) = merged_type_annotation(value, theirs) {
                merged.insert(key.clone(), annotation);
                continue;
            }
        }
        return serde_json::json!({ "allOf": [member, Value::Object(sibling.clone())] });
    }
    Value::Object(merged)
}

/// The schema a node naming a structural shape stands for — the Node SDK's
/// `structuralShapeSchema`: the members as `properties`, each conjoined with the node's
/// own property of that name, beside the node's other properties, every other keyword of
/// the node applying to the whole; a member's type is the one its `memberType` argument
/// picks, carrying each `memberArgument` whose condition holds on `value`.
pub fn structural_shape_schema(schema: &Value, value: Option<&Value>) -> Option<Value> {
    let entry = structural_shape_of(schema)?;
    let node = schema.as_object()?;
    let args = annotation_args(schema);
    let siblings = node.get("properties").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut properties = siblings.clone();
    for member in entry.members.as_ref().expect("a structural shape has members").keys() {
        let composed = conjoin_member(structural_member_schema(entry, &args, member, value), siblings.get(member));
        properties.insert(member.clone(), composed);
    }
    let mut out = node.clone();
    out.entry("type").or_insert_with(|| Value::String("object".into()));
    out.insert("properties".into(), Value::Object(properties));
    Some(Value::Object(out))
}

/// What a host-path slot says its path names — a token of [`HOST_ENTRY_KINDS`] —
/// or `None` when it says nothing, or something outside the vocabulary (which the
/// analyzer reports).
pub fn host_entry_of(schema: &Value) -> Option<&'static str> {
    let entry = value_type_of(schema)?;
    let parameter = entry.parameters.iter().find(|p| p.host_entry)?;
    let token = schema.get(X_TELO_TYPE)?.as_object()?.get(&parameter.name)?.as_str()?;
    HOST_ENTRY_KINDS.iter().copied().find(|kind| *kind == token)
}

/// The host-media-type parameter's vocabulary of the type a schema node declares,
/// and the media type the node names from it — `None` when it names none, or one
/// with no signature (which the analyzer reports).
fn host_media_type_vocabulary(schema: &Value) -> Option<(&'static str, &'static [(String, Vec<MediaSignature>)])> {
    let entry = value_type_of(schema)?;
    let parameter = entry.parameters.iter().find(|p| p.host_media_type)?;
    let signatures = parameter.signatures.as_deref()?;
    let token = schema.get(X_TELO_TYPE)?.as_object()?.get(&parameter.name)?.as_str()?;
    let (declared, _) = signatures.iter().find(|(media_type, _)| media_type == token)?;
    Some((declared.as_str(), signatures))
}

/// The media type a host-path slot says its file holds, or `None`.
pub fn host_media_type_of(schema: &Value) -> Option<&'static str> {
    host_media_type_vocabulary(schema).map(|(declared, _)| declared)
}

/// Why an entry of a host-contains argument is not one, or `None` when it is: a
/// relative path of `/`-separated segments, none empty, `.` or `..`, holding no
/// backslash or colon — the Node reader's `hostContainedEntryRefusal`.
pub fn host_contained_entry_refusal(entry: &Value) -> Option<&'static str> {
    let Some(entry) = entry.as_str().filter(|entry| !entry.is_empty()) else {
        return Some("must be a non-empty string");
    };
    if entry.contains('\\') || entry.contains(':') {
        return Some("must hold no '\\' or ':'");
    }
    if entry.starts_with('/') {
        return Some("must be relative, with no leading '/'");
    }
    if entry.split('/').any(|segment| segment.is_empty() || segment == "." || segment == "..") {
        return Some("must have no empty, '.' or '..' segment");
    }
    None
}

/// Why a host-contains argument is not one — not a non-empty list, an entry
/// [`host_contained_entry_refusal`] refuses, or an entry twice — or `None`.
pub fn host_contains_argument_refusal(argument: &Value) -> Option<String> {
    let Some(entries) = argument.as_array().filter(|entries| !entries.is_empty()) else {
        return Some("must be a non-empty list of relative paths".to_string());
    };
    for (i, entry) in entries.iter().enumerate() {
        if let Some(refusal) = host_contained_entry_refusal(entry) {
            return Some(format!("[{i}] {entry} {refusal}"));
        }
        if entries.iter().position(|other| other == entry) != Some(i) {
            return Some(format!("[{i}] {entry} is listed twice"));
        }
    }
    None
}

/// The entries a host-path slot says its directory holds (`contains: [index.html]`),
/// or `None` when it says nothing, or something malformed (which the analyzer reports).
pub fn host_contains_of(schema: &Value) -> Option<Vec<&str>> {
    let entry = value_type_of(schema)?;
    let parameter = entry.parameters.iter().find(|p| p.host_contains)?;
    let argument = schema.get(X_TELO_TYPE)?.as_object()?.get(&parameter.name)?;
    if host_contains_argument_refusal(argument).is_some() {
        return None;
    }
    argument.as_array()?.iter().map(Value::as_str).collect()
}

/// How many leading bytes decide every media type of every value type: what a
/// reader of a file's head reads.
pub fn host_media_head_length() -> usize {
    value_types()
        .values()
        .flat_map(|entry| &entry.parameters)
        .flat_map(|parameter| parameter.signatures.iter().flatten())
        .flat_map(|(_, signatures)| signatures.iter().map(Vec::len))
        .max()
        .unwrap_or(0)
}

fn carries(head: &[u8], signatures: &[MediaSignature]) -> bool {
    signatures.iter().any(|signature| {
        head.len() >= signature.len()
            && signature.iter().zip(head).all(|(byte, found)| byte.is_none_or(|byte| byte == *found))
    })
}

/// A file's head that does not carry the media type its slot declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostMediaTypeMismatch {
    pub declared: &'static str,
    /// The media type of the slot's vocabulary the head does carry, or `None` when
    /// it carries none of them.
    pub found: Option<&'static str>,
}

/// Judge a file's leading bytes against the media type a host-path node declares:
/// `None` when it declares none or the head carries it, else what was found.
pub fn host_media_type_mismatch(schema: &Value, head: &[u8]) -> Option<HostMediaTypeMismatch> {
    let (declared, signatures) = host_media_type_vocabulary(schema)?;
    let (_, own) = signatures.iter().find(|(media_type, _)| media_type == declared)?;
    if carries(head, own) {
        return None;
    }
    let found = signatures
        .iter()
        .find(|(_, signatures)| carries(head, signatures))
        .map(|(media_type, _)| media_type.as_str());
    Some(HostMediaTypeMismatch { declared, found })
}

/// The `fromHost` anchor ([`HOST_ANCHORS`]) of the type a schema node declares,
/// or `None`. Its presence makes the node a host path.
pub fn host_anchor_of(schema: &Value) -> Option<&'static str> {
    value_type_of(schema)?.from_host.as_deref()
}

/// True when `text` is an absolute path on SOME host: POSIX `/…`, a drive letter
/// (`C:\…`, `C:/…`) or a UNC share (`\\server\…`). Host-neutral on purpose, so a
/// manifest is judged alike wherever it is checked or run.
pub fn is_absolute_host_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    match bytes {
        [b'/', ..] | [b'\\', b'\\', ..] => true,
        [drive, b':', b'\\' | b'/', ..] => drive.is_ascii_alphabetic(),
        _ => false,
    }
}

/// True when the node declares a type represented as a runtime instance — the
/// values no manifest literal can ever be.
pub fn is_instance_slot(schema: &Value) -> bool {
    value_type_of(schema).is_some_and(|e| e.representation == Representation::Instance)
}

/// True when the node declares a `live` type, so its value is exempt from
/// validation — never traversed, never asserted. Typing is unaffected.
pub fn is_live_slot(schema: &Value) -> bool {
    value_type_of(schema).is_some_and(|e| e.live)
}

/// True when the node's declared type is the one an `!include-bytes` embed
/// produces. The Rust kernel's whole use of this registry today.
pub fn is_bytes_slot(schema: &Value) -> bool {
    value_type_of(schema).is_some_and(|e| e.binding.as_deref() == Some("bytes"))
}

/// True when a value holds a member its type's entry marks `x-telo-sensitive` (a URL
/// holding a password) — what an observability writer asks before writing a value.
/// Read from the entry, never from a type name; the Node SDK's `holdsSensitiveMember`.
pub fn holds_sensitive_member(value: &telorun_cel_value::CelValue) -> bool {
    let telorun_cel_value::CelValue::Host(host) = value else {
        return false;
    };
    let Some(entry) = host.type_name().and_then(|name| value_types().get(name)) else {
        return false;
    };
    let (Some(members), Some(encoding)) = (&entry.members, &entry.encoding) else {
        return false;
    };
    let Some(held) = crate::plain_encoding::host_members(encoding, host) else {
        return false;
    };
    members.iter().any(|(name, schema)| {
        schema.get("x-telo-sensitive") == Some(&Value::Bool(true))
            && held.get(name).and_then(Value::as_str).is_some_and(|text| !text.is_empty())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_stand_in_is_a_value_of_its_type() {
        use telorun_cel_value::CelValue;
        let of = |name: &str| value_type_placeholder(&json!({ "x-telo-type": name }));
        assert_eq!(of("Telo.Bytes"), Some(CelValue::Bytes(Vec::new().into())));
        assert_eq!(of("Telo.Duration"), Some(CelValue::Duration(telorun_cel_value::CelDuration::from_total_nanos(0).unwrap())));
        assert_eq!(of("Telo.Timestamp"), Some(CelValue::Timestamp(telorun_cel_value::CelTimestamp::from_unix_nanos(0).unwrap())));
        let Some(CelValue::Host(stream)) = of("Telo.Stream") else { panic!("a stream's stand-in is a host value") };
        assert_eq!(stream.type_name(), Some("Stream"));
        let Some(CelValue::Host(url)) = of("Telo.Url") else { panic!("a URL's stand-in is a host value") };
        let members = crate::plain_encoding::host_members("url-text", &url).unwrap();
        assert_eq!(Value::Object(members), json!({ "scheme": "x", "host": "x" }));
        assert_eq!(of("Telo.HostPath"), None);
        assert_eq!(of("Telo.TcpPort"), None);
        assert_eq!(value_type_placeholder(&json!({ "type": "string" })), None);
    }

    #[test]
    fn reads_the_same_vocabulary_the_node_half_does() {
        let types = value_types();
        for name in [
            "Telo.Bytes",
            "Telo.Duration",
            "Telo.HostPath",
            "Telo.Stream",
            "Telo.TcpPort",
            "Telo.Timestamp",
            "Telo.UdpPort",
            "Telo.Uint64",
            "Telo.Url",
        ] {
            assert!(types.contains_key(name), "{name} missing from the vocabulary");
        }
        let url = &types["Telo.Url"];
        assert_eq!(url.encoding.as_deref(), Some("url-text"));
        assert_eq!(url.accepts_text.as_deref(), Some("URL_INVALID"));
        assert_eq!(url.parameters[0].member.as_deref(), Some("scheme"));
        assert_eq!(url.members.as_ref().unwrap()["password"]["x-telo-sensitive"], serde_json::json!(true));
        assert_eq!(types["Telo.Timestamp"].encoding.as_deref(), Some("rfc3339"));
        assert_eq!(types["Telo.Uint64"].cel_type.as_deref(), Some("uint"));
        assert!(types["Telo.Stream"].encoding.is_none());
        assert_eq!(types["Telo.HostPath"].from_host.as_deref(), Some("working-directory"));
        assert!(types["Telo.HostPath"].cel_type.is_none());
        assert_eq!(types["Telo.Duration"].integer_unit.as_deref(), Some("ms"));
        assert_eq!(integer_unit_of_binding("duration"), Some("ms"));
        assert!(types["Telo.Timestamp"].integer_unit.is_none());
    }

    #[test]
    fn reads_the_cel_face_of_each_type_as_the_node_reader_does() {
        let order: Vec<&str> = value_types_in_order().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            order,
            [
                "Telo.Bytes",
                "Telo.Duration",
                "Telo.HostPath",
                "Telo.ListenAddress",
                "Telo.Stream",
                "Telo.TcpPort",
                "Telo.Timestamp",
                "Telo.UdpPort",
                "Telo.Uint64",
                "Telo.Url",
            ]
        );
        // A structural shape has no CEL face of its own.
        let faces: Vec<(&str, &str)> = value_types_in_order()
            .filter(|entry| !is_structural_shape(entry))
            .map(|entry| (entry.name.as_str(), cel_type_of_value_type(entry)))
            .collect();
        assert_eq!(
            faces,
            [
                ("Telo.Bytes", "bytes"),
                ("Telo.Duration", "google.protobuf.Duration"),
                ("Telo.HostPath", "Telo.HostPath"),
                ("Telo.Stream", "Stream"),
                ("Telo.TcpPort", "Telo.TcpPort"),
                ("Telo.Timestamp", "google.protobuf.Timestamp"),
                ("Telo.UdpPort", "Telo.UdpPort"),
                ("Telo.Uint64", "uint"),
                ("Telo.Url", "Telo.Url"),
            ]
        );
        assert_eq!(value_brand_bases(), [("Telo.HostPath", "string"), ("Telo.TcpPort", "int"), ("Telo.UdpPort", "int")]);
        assert_eq!(cel_base_of_value_type(&value_types()["Telo.Uint64"]), Some("int"));
        assert_eq!(cel_base_of_value_type(&value_types()["Telo.Bytes"]), None);
        // In serde_json's map order, which `preserve_order` decides for the whole build.
        let mut members: Vec<&str> =
            members_of(&json!({ "x-telo-type": "Telo.Url" })).unwrap().keys().map(String::as_str).collect();
        members.sort_unstable();
        assert_eq!(members, ["fragment", "host", "password", "path", "port", "query", "scheme", "user"]);
        assert!(members_of(&json!({ "x-telo-type": "Telo.Bytes" })).is_none());
        assert!(members_of(&json!({ "type": "object" })).is_none());
    }

    #[test]
    fn reads_the_functions_an_instance_declares_with_their_implementation() {
        let declared = &value_types()["Telo.Url"].functions;
        assert_eq!(declared.iter().map(|function| function.name.as_str()).collect::<Vec<_>>(), ["resolve"]);
        assert!(declared[0].nullable);
        assert!(value_type_function("url", "resolve").is_some());
    }

    #[test]
    #[should_panic(expected = "function 'unimplemented' has no implementation in binding 'url'")]
    fn a_function_with_no_implementation_is_refused() {
        read_entry(
            "unimplemented.json",
            &json!({
                "name": "Telo.Unimplemented",
                "representation": "instance",
                "binding": "url",
                "encoding": "url-text",
                "plainSchema": { "type": "string" },
                "functions": [{ "name": "unimplemented", "params": [], "returns": { "schema": { "type": "string" } }, "description": "x" }],
                "description": "x"
            }),
        );
    }

    fn function_entry(function: serde_json::Value) {
        read_entry(
            "function.json",
            &json!({
                "name": "Telo.Function",
                "representation": "instance",
                "binding": "url",
                "encoding": "url-text",
                "plainSchema": { "type": "string" },
                "functions": [function],
                "description": "x"
            }),
        );
    }

    #[test]
    #[should_panic(expected = "functions[0] name 'not a name' is not spelled as a name")]
    fn a_function_named_unlike_a_name_is_refused() {
        function_entry(json!({ "name": "not a name", "params": [], "returns": { "schema": { "type": "string" } }, "description": "x" }));
    }

    #[test]
    #[should_panic(expected = "'description' must be a non-empty string")]
    fn a_function_without_a_description_is_refused() {
        function_entry(json!({ "name": "resolve", "params": [], "returns": { "schema": { "type": "string" } } }));
    }

    #[test]
    #[should_panic(expected = "needs 'plainSchema'")]
    fn an_encoding_without_a_plain_schema_is_refused() {
        read_entry(
            "no-plain-schema.json",
            &json!({
                "name": "Telo.Instant",
                "representation": "instance",
                "binding": "timestamp",
                "encoding": "rfc3339",
                "description": "x"
            }),
        );
    }

    #[test]
    #[should_panic(expected = "is not a unit encoding 'cel-duration' reads")]
    fn an_integer_unit_the_encoding_cannot_read_is_refused() {
        read_entry(
            "bad-unit.json",
            &json!({
                "name": "Telo.Span",
                "representation": "instance",
                "binding": "duration",
                "encoding": "cel-duration",
                "plainSchema": { "type": "string" },
                "integerForm": { "unit": "y" },
                "description": "x"
            }),
        );
    }

    #[test]
    fn a_live_type_is_exempt_and_an_asserted_one_is_not() {
        assert!(is_live_slot(&json!({ "x-telo-type": "Telo.Stream" })));
        assert!(!is_live_slot(&json!({ "x-telo-type": "Telo.Bytes" })));
        assert!(is_instance_slot(&json!({ "x-telo-type": "Telo.Bytes" })));
        // A `json` representation is ordinary data its own schema validates.
        assert!(!is_instance_slot(&json!({ "x-telo-type": "Telo.TcpPort" })));
    }

    #[test]
    fn answers_from_the_entry_whether_a_value_holds_a_sensitive_member() {
        let url = |text: &str| {
            telorun_cel_value::CelValue::Host(
                telorun_cel_value::CelHostValue::named(
                    "Telo.Url",
                    std::sync::Arc::new(crate::plain_encoding::url_text::read(text).unwrap()),
                )
                .unwrap(),
            )
        };
        assert!(holds_sensitive_member(&url("postgres://app:p%40ss@db/orders")));
        assert!(!holds_sensitive_member(&url("postgres://app@db/orders")));
        assert!(!holds_sensitive_member(&telorun_cel_value::CelValue::String(
            "postgres://app:p@db".into()
        )));
    }

    #[test]
    fn both_spellings_name_the_same_type() {
        let bare = json!({ "x-telo-type": "Telo.Stream" });
        let parameterized = json!({ "x-telo-type": { "name": "Telo.Stream", "of": "Telo.Bytes" } });
        assert_eq!(declared_name(&bare), Some("Telo.Stream"));
        assert_eq!(declared_name(&parameterized), Some("Telo.Stream"));
        assert!(is_live_slot(&parameterized));
    }

    #[test]
    fn an_unknown_name_is_reported_not_swallowed() {
        // Readable as a name, but not a declared type — so a caller can say so
        // instead of quietly reading the slot as untyped.
        let typo = json!({ "x-telo-type": "Telo.Strem" });
        assert_eq!(declared_name(&typo), Some("Telo.Strem"));
        assert!(value_type_of(&typo).is_none());
    }

    #[test]
    #[should_panic(expected = "has no key 'celTyp'")]
    fn an_unknown_top_level_key_is_refused() {
        read_entry(
            "typo.json",
            &json!({
                "name": "Telo.Typo",
                "representation": "json",
                "base": "integer",
                "celTyp": "uint",
                "description": "x"
            }),
        );
    }

    #[test]
    #[should_panic(expected = "is not a CEL type its base carries beyond its own")]
    fn a_cel_type_its_base_cannot_carry_is_refused() {
        read_entry(
            "wrong-base.json",
            &json!({
                "name": "Telo.Wrong",
                "representation": "json",
                "base": "number",
                "celType": "uint",
                "description": "x"
            }),
        );
    }

    #[test]
    #[should_panic(expected = "takes no 'base' or 'celType'")]
    fn a_cel_type_on_an_instance_is_refused() {
        read_entry(
            "instance-cel.json",
            &json!({
                "name": "Telo.WrongInstance",
                "representation": "instance",
                "binding": "bytes",
                "encoding": "base64url",
                "celType": "uint",
                "description": "x"
            }),
        );
    }

    #[test]
    fn an_include_bytes_slot_is_recognised() {
        assert!(is_bytes_slot(&json!({ "x-telo-type": "Telo.Bytes" })));
        assert!(!is_bytes_slot(&json!({ "x-telo-type": "Telo.Stream" })));
        assert!(!is_bytes_slot(&json!({ "type": "string" })));
    }

    #[test]
    fn judges_a_file_head_against_the_declared_media_type() {
        let png = json!({ "x-telo-type": { "name": "Telo.HostPath", "entry": "file", "mediaType": "image/png" } });
        assert_eq!(host_media_type_mismatch(&png, &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), None);
        assert_eq!(
            host_media_type_mismatch(&png, &[0xff, 0xd8, 0xff, 0xe0]),
            Some(HostMediaTypeMismatch { declared: "image/png", found: Some("image/jpeg") })
        );
        assert_eq!(
            host_media_type_mismatch(&png, &[0x89, 0x50]),
            Some(HostMediaTypeMismatch { declared: "image/png", found: None })
        );
        assert_eq!(host_media_type_mismatch(&json!({ "x-telo-type": "Telo.HostPath" }), &[0xff, 0xd8, 0xff]), None);
    }

    #[test]
    fn reads_the_entries_a_host_path_directory_holds_only_when_well_formed() {
        let slot = |contains: Value| json!({ "x-telo-type": { "name": "Telo.HostPath", "contains": contains } });
        assert_eq!(host_contains_of(&slot(json!(["index.html", "assets/app.js"]))), Some(vec!["index.html", "assets/app.js"]));
        assert_eq!(host_contains_of(&json!({ "x-telo-type": "Telo.HostPath" })), None);
        assert_eq!(host_contains_of(&slot(json!(["../up"]))), None);
        assert_eq!(host_contains_argument_refusal(&json!([])).as_deref(), Some("must be a non-empty list of relative paths"));
        assert_eq!(
            host_contains_argument_refusal(&json!(["/abs"])).as_deref(),
            Some(r#"[0] "/abs" must be relative, with no leading '/'"#)
        );
        assert_eq!(host_contains_argument_refusal(&json!(["a", "a"])).as_deref(), Some(r#"[1] "a" is listed twice"#));
    }

    #[test]
    #[should_panic(expected = "must be lower-case hex byte pairs")]
    fn a_malformed_signature_is_refused() {
        read_entry(
            "x.json",
            &json!({
                "name": "Telo.Path2",
                "representation": "json",
                "base": "string",
                "fromHost": "working-directory",
                "description": "x",
                "parameters": [{ "name": "mediaType", "hostMediaType": true, "signatures": { "image/png": ["89PN"] } }],
            }),
        );
    }

    #[test]
    fn a_structural_shape_is_read_by_its_own_reader_and_composes_its_members() {
        let node = json!({
            "x-telo-type": { "name": "Telo.ListenAddress", "transport": "udp", "protocol": "dns", "tlsProtocol": ["dns-over-tls"] },
            "additionalProperties": false,
            "properties": { "tls": { "type": "object", "properties": { "cert": { "type": "string" } } } }
        });
        assert!(value_type_of(&node).is_none());
        let entry = structural_shape_of(&node).expect("a structural shape");
        assert_eq!(entry.bind.as_ref().map(|b| (b.address.as_str(), b.port.as_str())), Some(("address", "port")));
        assert!(!value_brand_bases().iter().any(|(name, _)| *name == "Telo.ListenAddress"));
        let composed = structural_shape_schema(&node, None).expect("composed");
        assert_eq!(composed["type"], json!("object"));
        assert_eq!(composed["additionalProperties"], json!(false));
        assert_eq!(composed["properties"]["address"]["default"], json!("0.0.0.0"));
        assert_eq!(composed["properties"]["port"]["x-telo-type"], json!("Telo.UdpPort"));
        assert_eq!(composed["properties"]["tls"]["properties"]["cert"], json!({ "type": "string" }));
        let plain = structural_shape_schema(&node, Some(&json!({ "port": 53 }))).expect("composed");
        assert_eq!(plain["properties"]["port"]["x-telo-type"], json!({ "name": "Telo.UdpPort", "protocol": "dns" }));
        let secure = structural_shape_schema(&node, Some(&json!({ "port": 853, "tls": {} }))).expect("composed");
        assert_eq!(secure["properties"]["port"]["x-telo-type"], json!({ "name": "Telo.UdpPort", "protocol": ["dns-over-tls"] }));
        assert_eq!(structural_shape_schema(&composed, None), Some(composed.clone()));
    }

    #[test]
    #[should_panic(expected = "cannot declare 'x-telo-sensitive'")]
    fn a_sensitive_member_of_a_structural_shape_is_refused() {
        read_entry(
            "shape.json",
            &json!({
                "name": "Telo.Shape", "representation": "json", "base": "object", "description": "x",
                "members": { "host": { "type": "string", "x-telo-sensitive": true } }
            }),
        );
    }

    #[test]
    #[should_panic(expected = "'bind' names member 'nope'")]
    fn a_bind_naming_no_member_is_refused() {
        read_entry(
            "shape.json",
            &json!({
                "name": "Telo.Shape", "representation": "json", "base": "object", "description": "x",
                "members": { "host": { "type": "string" } },
                "bind": { "address": "host", "port": "nope" }
            }),
        );
    }

    #[test]
    #[should_panic(expected = "is not a key of its 'types'")]
    fn a_member_type_default_outside_its_types_is_refused() {
        read_entry(
            "shape.json",
            &json!({
                "name": "Telo.Shape", "representation": "json", "base": "object", "description": "x",
                "members": { "port": { "type": "integer" } },
                "parameters": [{ "name": "t", "memberType": { "member": "port", "types": { "tcp": "Telo.TcpPort" }, "default": "udp" } }]
            }),
        );
    }

    #[test]
    fn a_token_parameter_reads_its_pattern_and_suffix_separator() {
        let entry = read_entry(
            "token.json",
            &json!({
                "name": "Telo.Port2",
                "representation": "json",
                "base": "integer",
                "description": "x",
                "parameters": [{ "name": "protocol", "token": { "pattern": "[a-z+]+", "suffixSeparator": "+" } }],
            }),
        );
        let token = entry.parameters[0].token.as_ref().unwrap();
        assert_eq!((token.pattern.as_str(), token.suffix_separator.as_deref()), ("[a-z+]+", Some("+")));
    }

    #[test]
    #[should_panic(expected = "'token.suffixSeparator' must be a non-empty string when present")]
    fn an_empty_suffix_separator_is_refused() {
        read_entry(
            "token.json",
            &json!({
                "name": "Telo.Port2",
                "representation": "json",
                "base": "integer",
                "description": "x",
                "parameters": [{ "name": "protocol", "token": { "pattern": "x", "suffixSeparator": "" } }],
            }),
        );
    }

    #[test]
    #[should_panic(expected = "a parameter declares 'token' beside another role")]
    fn a_token_parameter_beside_another_role_is_refused() {
        read_entry(
            "token.json",
            &json!({
                "name": "Telo.Port2",
                "representation": "json",
                "base": "integer",
                "description": "x",
                "parameters": [{ "name": "protocol", "token": { "pattern": "x" }, "element": true }],
            }),
        );
    }

    #[test]
    #[should_panic(expected = "'hostEntry' must be a boolean when present")]
    fn a_host_entry_flag_that_is_not_a_boolean_is_refused() {
        read_entry(
            "host-entry-text.json",
            &json!({
                "name": "Telo.WrongPath",
                "representation": "json",
                "base": "string",
                "fromHost": "working-directory",
                "parameters": [{ "name": "entry", "hostEntry": "yes" }],
                "description": "x"
            }),
        );
    }

    #[test]
    #[should_panic(expected = "its binding has no ordering in this runtime")]
    fn a_bound_over_an_unordered_binding_is_refused() {
        read_entry(
            "bounded-bytes.json",
            &json!({
                "name": "Telo.BoundedBytes",
                "representation": "instance",
                "binding": "bytes",
                "encoding": "base64url",
                "plainSchema": { "type": "string" },
                "parameters": [{ "name": "minimum", "bound": "minimum" }],
                "description": "x"
            }),
        );
    }

    #[test]
    fn a_host_path_node_names_its_anchor() {
        assert_eq!(host_anchor_of(&json!({ "x-telo-type": "Telo.HostPath" })), Some("working-directory"));
        assert_eq!(
            host_anchor_of(&json!({ "x-telo-type": { "name": "Telo.HostPath", "entry": "file" } })),
            Some("working-directory")
        );
        assert_eq!(host_anchor_of(&json!({ "x-telo-type": "Telo.Url" })), None);
    }

    #[test]
    fn an_absolute_path_is_absolute_on_some_host() {
        for text in ["/srv/data", "C:\\data", "c:/data", "\\\\server\\share"] {
            assert!(is_absolute_host_path(text), "{text}");
        }
        for text in ["data", "./data", "../data", "C:data", "", ":memory:"] {
            assert!(!is_absolute_host_path(text), "{text}");
        }
    }
}
