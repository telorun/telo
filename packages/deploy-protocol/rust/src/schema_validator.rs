//! Holds a value to a schema, with a violation per JSON Pointer. The schema's own nodes are generated as
//! `static` data; a schema that arrives (a driver's settings) is read into the same nodes and held to
//! the same keywords.

use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::OnceLock;

use regex_lite::{Regex, RegexBuilder};
use serde_json::{Map, Value};

use crate::generated::definitions::{DEFINITIONS, QUERY_SCHEMAS};
use crate::generated::request_table::RequestId;
use crate::portable_pattern::pattern_refusal;
use crate::shape::safe_integer;

/// A value is refused for this many reasons at most, whatever it holds.
pub const MAX_VIOLATIONS: usize = 64;
/// A pattern of a schema that arrived, in bytes, and what it may compile to.
pub const MAX_PATTERN_BYTES: usize = 512;
pub const MAX_COMPILED_PATTERN_BYTES: usize = 64 * 1024;
/// Keywords of a schema that arrived.
pub const MAX_KEYWORDS: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// A JSON Pointer into the value.
    pub pointer: String,
    pub message: String,
}

/// The part of JSON Schema draft-07 the protocol's schema is written in.
#[derive(Debug, Clone)]
pub struct SchemaNode(Cow<'static, [Keyword]>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Type {
    Object,
    Array,
    String,
    Integer,
    Number,
    Boolean,
    Null,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Scalar {
    Null,
    Boolean(bool),
    Number(f64),
    Text(Cow<'static, str>),
}

type Texts = Cow<'static, [Cow<'static, str>]>;
/// One node, behind a pointer.
type Inner = Cow<'static, [SchemaNode]>;

#[derive(Debug, Clone)]
pub(crate) enum Keyword {
    Ref(&'static SchemaNode),
    Type(Cow<'static, [Type]>),
    Const(Scalar),
    Enum(Cow<'static, [Scalar]>),
    MinLength(u64),
    MaxLength(u64),
    Pattern(PatternOf),
    DateTime,
    Minimum(f64),
    Maximum(f64),
    MinItems(u64),
    MaxItems(u64),
    UniqueItems,
    Items(Inner),
    MinProperties(u64),
    MaxProperties(u64),
    Required(Texts),
    Dependencies(Cow<'static, [(Cow<'static, str>, Texts)]>),
    PropertyNames(Inner),
    Properties(Cow<'static, [(Cow<'static, str>, SchemaNode)]>),
    NoOtherProperties,
    OtherProperties(Inner),
    AllOf(Cow<'static, [SchemaNode]>),
    AnyOf(Cow<'static, [SchemaNode]>),
    Not(Inner),
    /// `if` and `then`.
    When(Inner),
}

/// A pattern of the schema's own, compiled when it is first met.
#[derive(Debug)]
pub(crate) struct Pattern {
    source: &'static str,
    compiled: OnceLock<Option<Regex>>,
}

impl Pattern {
    pub(crate) const fn fixed(source: &'static str) -> Self {
        Self { source, compiled: OnceLock::new() }
    }
}

#[derive(Debug, Clone)]
pub(crate) enum PatternOf {
    Fixed(&'static Pattern),
    /// Of a schema that arrived: compiled for each text, so none of it stays in memory.
    Read(String),
}

impl PatternOf {
    fn source(&self) -> &str {
        match self {
            Self::Fixed(pattern) => pattern.source,
            Self::Read(source) => source,
        }
    }

    /// A pattern that does not compile matches nothing: the render script and [`SchemaNode::read`]
    /// admit none.
    fn matches(&self, text: &str) -> bool {
        match self {
            Self::Fixed(pattern) => {
                let compiled = pattern.compiled.get_or_init(|| Regex::new(pattern.source).ok());
                compiled.as_ref().is_some_and(|regex| regex.is_match(text))
            }
            Self::Read(source) => compiled(source).is_some_and(|regex| regex.is_match(text)),
        }
    }
}

fn compiled(source: &str) -> Option<Regex> {
    RegexBuilder::new(source).size_limit(MAX_COMPILED_PATTERN_BYTES).build().ok()
}

/// What is wrong with a value by a named definition of the schema; empty when it is valid, `None` for
/// a definition the schema does not have.
pub fn violations(name: &str, value: &Value) -> Option<Vec<Violation>> {
    definition(name).map(|node| node.violations(value))
}

fn definition(name: &str) -> Option<&'static SchemaNode> {
    let at = DEFINITIONS.binary_search_by(|(known, _)| (*known).cmp(name)).ok()?;
    Some(DEFINITIONS[at].1)
}

/// What is wrong with a request's query parameters, decoded, as `/query/<name>`.
pub fn query_violations(id: RequestId, query: &[(String, String)]) -> Vec<Violation> {
    let declared = QUERY_SCHEMAS.iter().find(|(of, _)| *of == id).map_or(&[][..], |(_, parameters)| parameters);
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for (name, _) in query {
        if found.len() >= MAX_VIOLATIONS {
            break;
        }
        if !seen.insert(name.as_str()) {
            continue;
        }
        let pointer = format!("/query/{}", escaped(name));
        let mut values = query.iter().filter(|(other, _)| other == name).map(|(_, value)| value.as_str());
        match declared.iter().find(|(known, _)| known == name) {
            None => found.push(Violation { pointer, message: "is not a parameter".into() }),
            Some((_, node)) if node.is_of(Type::Array) => {
                node.visit(&values.collect(), &pointer, &mut found);
            }
            Some((_, node)) => match (values.next(), values.next()) {
                (Some(text), None) => node.visit(&typed(node, text), &pointer, &mut found),
                _ => found.push(Violation { pointer, message: "is given twice".into() }),
            },
        }
    }
    found
}

fn typed(node: &SchemaNode, text: &str) -> Value {
    const MAX_DIGITS: usize = 15;
    let digits = text.strip_prefix('-').unwrap_or(text);
    let whole = (1..=MAX_DIGITS).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit());
    match text {
        "true" | "false" if node.is_of(Type::Boolean) => Value::Bool(text == "true"),
        _ if whole && node.is_of(Type::Integer) => text.parse::<i64>().map_or_else(|_| text.into(), Value::from),
        _ => text.into(),
    }
}

fn escaped(name: &str) -> String {
    name.replace('~', "~0").replace('/', "~1")
}

impl Type {
    fn word(self) -> &'static str {
        match self {
            Self::Object => "object",
            Self::Array => "array",
            Self::String => "string",
            Self::Integer => "integer",
            Self::Number => "number",
            Self::Boolean => "boolean",
            Self::Null => "null",
        }
    }

    fn is_of(self, value: &Value) -> bool {
        match self {
            Self::Object => value.is_object(),
            Self::Array => value.is_array(),
            Self::String => value.is_string(),
            Self::Integer => value.as_f64().is_some_and(|number| safe_integer(number).is_some()),
            Self::Number => value.is_number(),
            Self::Boolean => value.is_boolean(),
            Self::Null => value.is_null(),
        }
    }
}

impl Scalar {
    fn is(&self, value: &Value) -> bool {
        match self {
            Self::Null => value.is_null(),
            Self::Boolean(expected) => value.as_bool() == Some(*expected),
            Self::Number(expected) => value.as_f64() == Some(*expected),
            Self::Text(expected) => value.as_str() == Some(expected),
        }
    }

    fn text(&self) -> String {
        match self {
            Self::Null => "null".into(),
            Self::Boolean(value) => value.to_string(),
            Self::Number(value) => value.to_string(),
            Self::Text(value) => Value::from(value.as_ref()).to_string(),
        }
    }
}

/// What a visit finds, and where it is.
struct Found<'a> {
    pointer: &'a str,
    list: &'a mut Vec<Violation>,
}

impl Found<'_> {
    fn say(&mut self, message: impl FnOnce() -> String) {
        self.say_at(None, message);
    }

    /// Of the member `name`.
    fn say_at(&mut self, name: Option<&str>, message: impl FnOnce() -> String) {
        if self.list.len() < MAX_VIOLATIONS {
            let pointer = name.map_or_else(|| self.pointer.to_owned(), |name| self.below(name));
            self.list.push(Violation { pointer, message: message() });
        }
    }

    fn below(&self, name: &str) -> String {
        format!("{}/{}", self.pointer, escaped(name))
    }

    fn member(&mut self, node: &SchemaNode, name: &str, value: &Value) {
        node.visit(value, &self.below(name), self.list);
    }
}

impl SchemaNode {
    pub(crate) const fn fixed(keywords: &'static [Keyword]) -> Self {
        Self(Cow::Borrowed(keywords))
    }

    /// What is wrong with a value; empty when it is valid, at most [`MAX_VIOLATIONS`] otherwise.
    pub fn violations(&self, value: &Value) -> Vec<Violation> {
        let mut found = Vec::new();
        self.visit(value, "", &mut found);
        found
    }

    fn accepts(&self, value: &Value) -> bool {
        self.violations(value).is_empty()
    }

    fn is_of(&self, wanted: Type) -> bool {
        self.0.iter().any(|keyword| matches!(keyword, Keyword::Type(types) if types.contains(&wanted)))
    }

    fn property(&self, name: &str) -> Option<&SchemaNode> {
        self.0.iter().find_map(|keyword| match keyword {
            Keyword::Properties(properties) => properties.iter().find(|(known, _)| known == name).map(|(_, node)| node),
            _ => None,
        })
    }

    fn visit(&self, value: &Value, pointer: &str, list: &mut Vec<Violation>) {
        if list.len() >= MAX_VIOLATIONS {
            return;
        }
        let mut found = Found { pointer, list };
        for keyword in self.0.iter() {
            if let Keyword::Type(types) = keyword {
                if !types.iter().any(|one| one.is_of(value)) {
                    let words: Vec<_> = types.iter().map(|one| one.word()).collect();
                    found.say(|| format!("is not {}", words.join(" or ")));
                    return;
                }
            }
            self.hold(keyword, value, &mut found);
        }
    }

    fn hold(&self, keyword: &Keyword, value: &Value, found: &mut Found<'_>) {
        match keyword {
            Keyword::Type(_) => {}
            Keyword::Ref(node) => node.visit(value, found.pointer, found.list),
            Keyword::Const(expected) => {
                if !expected.is(value) {
                    found.say(|| format!("is not {}", expected.text()));
                }
            }
            Keyword::Enum(known) => {
                if !known.iter().any(|one| one.is(value)) {
                    let words: Vec<_> = known.iter().map(Scalar::text).collect();
                    found.say(|| format!("is none of {}", words.join(", ")));
                }
            }
            Keyword::AllOf(parts) => {
                for part in parts.iter() {
                    part.visit(value, found.pointer, found.list);
                }
            }
            Keyword::AnyOf(branches) => {
                let mut answers = Vec::with_capacity(branches.len());
                for branch in branches.iter() {
                    let mut answer = Vec::new();
                    branch.visit(value, found.pointer, &mut answer);
                    if answer.is_empty() {
                        return;
                    }
                    answers.push(answer);
                }
                let room = MAX_VIOLATIONS.saturating_sub(found.list.len());
                found.list.extend(closest(branches, answers, value).into_iter().take(room));
            }
            Keyword::Not(refused) => {
                if refused.iter().any(|node| node.accepts(value)) {
                    found.say(|| "is what it may not be".into());
                }
            }
            Keyword::When(parts) => {
                if let [condition, then] = parts.as_ref() {
                    if condition.accepts(value) {
                        then.visit(value, found.pointer, found.list);
                    }
                }
            }
            _ => match value {
                Value::String(text) => hold_text(keyword, text, found),
                Value::Number(_) => hold_number(keyword, value, found),
                Value::Array(items) => hold_items(keyword, items, found),
                Value::Object(members) => self.hold_members(keyword, members, found),
                _ => {}
            },
        }
    }

    fn hold_members(&self, keyword: &Keyword, members: &Map<String, Value>, found: &mut Found<'_>) {
        match keyword {
            Keyword::MinProperties(least) if (members.len() as u64) < *least => {
                found.say(|| format!("has fewer than {least} members"));
            }
            Keyword::MaxProperties(most) if members.len() as u64 > *most => {
                found.say(|| format!("has more than {most} members"));
            }
            Keyword::Required(names) => {
                for name in names.iter().filter(|name| !members.contains_key(name.as_ref())) {
                    found.say_at(Some(name), || "is missing".into());
                }
            }
            Keyword::Dependencies(dependencies) => {
                for (name, needed) in dependencies.iter().filter(|(name, _)| members.contains_key(name.as_ref())) {
                    for other in needed.iter().filter(|other| !members.contains_key(other.as_ref())) {
                        found.say_at(Some(other), || format!("is missing beside {name}"));
                    }
                }
            }
            Keyword::PropertyNames(nodes) => {
                for name in members.keys() {
                    for node in nodes.iter() {
                        found.member(node, name, &Value::from(name.as_str()));
                    }
                }
            }
            Keyword::Properties(properties) => {
                for (name, node) in properties.iter() {
                    if let Some(value) = members.get(name.as_ref()) {
                        found.member(node, name, value);
                    }
                }
            }
            Keyword::NoOtherProperties => {
                for name in members.keys().filter(|name| self.property(name).is_none()) {
                    found.say_at(Some(name), || "is not a member".into());
                }
            }
            Keyword::OtherProperties(nodes) => {
                for (name, value) in members.iter().filter(|(name, _)| self.property(name).is_none()) {
                    for node in nodes.iter() {
                        found.member(node, name, value);
                    }
                }
            }
            _ => {}
        }
    }
}

fn hold_text(keyword: &Keyword, text: &str, found: &mut Found<'_>) {
    match keyword {
        Keyword::MinLength(least) if (text.chars().count() as u64) < *least => {
            found.say(|| format!("is shorter than {least}"));
        }
        Keyword::MaxLength(most) if text.chars().count() as u64 > *most => {
            found.say(|| format!("is longer than {most}"));
        }
        Keyword::Pattern(pattern) if !pattern.matches(text) => {
            found.say(|| format!("does not match {}", pattern.source()));
        }
        Keyword::DateTime if !is_instant(text) => found.say(|| "is no RFC 3339 instant".into()),
        _ => {}
    }
}

fn hold_number(keyword: &Keyword, value: &Value, found: &mut Found<'_>) {
    let Some(number) = value.as_f64() else { return };
    match keyword {
        Keyword::Minimum(least) if number < *least => found.say(|| format!("is less than {least}")),
        Keyword::Maximum(most) if number > *most => found.say(|| format!("is more than {most}")),
        _ => {}
    }
}

fn hold_items(keyword: &Keyword, items: &[Value], found: &mut Found<'_>) {
    match keyword {
        Keyword::MinItems(least) if (items.len() as u64) < *least => {
            found.say(|| format!("has fewer than {least} items"));
        }
        Keyword::MaxItems(most) if items.len() as u64 > *most => {
            found.say(|| format!("has more than {most} items"));
        }
        Keyword::UniqueItems => {
            let mut seen = HashSet::new();
            if !items.iter().all(|item| seen.insert(canonical(item))) {
                found.say(|| "holds an item twice".into());
            }
        }
        Keyword::Items(nodes) => {
            for (at, item) in items.iter().enumerate() {
                for node in nodes.iter() {
                    found.member(node, &at.to_string(), item);
                }
            }
        }
        _ => {}
    }
}

/// One text for equal values, whatever the order of their members.
fn canonical(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            let items: Vec<_> = items.iter().map(canonical).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(members) => {
            let mut members: Vec<_> = members
                .iter()
                .map(|(name, value)| format!("{}:{}", Value::from(name.as_str()), canonical(value)))
                .collect();
            members.sort_unstable();
            format!("{{{}}}", members.join(","))
        }
        Value::Number(number) => number.as_f64().map_or_else(|| number.to_string(), |number| number.to_string()),
        _ => value.to_string(),
    }
}

/// An RFC 3339 instant that exists: no 30 February, no 24:00, no leap second.
fn is_instant(text: &str) -> bool {
    let bytes = text.as_bytes();
    let number = |at: usize, length: usize| -> Option<u32> {
        let digits = bytes.get(at..at + length)?;
        digits.iter().try_fold(0, |sum, byte| byte.is_ascii_digit().then(|| sum * 10 + u32::from(byte - b'0')))
    };
    let letter = |at: usize, of: &[u8]| bytes.get(at).is_some_and(|byte| of.contains(byte));
    let separated = letter(4, b"-") && letter(7, b"-") && letter(10, b"Tt") && letter(13, b":") && letter(16, b":");
    let (Some(year), Some(month), Some(day)) = (number(0, 4), number(5, 2), number(8, 2)) else { return false };
    let (Some(hour), Some(minute), Some(second)) = (number(11, 2), number(14, 2), number(17, 2)) else { return false };
    let mut at = 19;
    if letter(at, b".") {
        let digits = bytes[at + 1..].iter().take_while(|byte| byte.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        at += 1 + digits;
    }
    let zoned = if letter(at, b"Zz") {
        bytes.len() == at + 1
    } else {
        letter(at, b"+-")
            && letter(at + 3, b":")
            && bytes.len() == at + 6
            && matches!((number(at + 1, 2), number(at + 4, 2)), (Some(0..=23), Some(0..=59)))
    };
    let days = match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    separated
        && zoned
        && (1..=12).contains(&month)
        && (1..=days).contains(&day)
        && hour <= 23
        && minute <= 59
        && second <= 59
}

/// The findings of the branch whose discriminator the value matches, else of the one with fewest.
fn closest(branches: &[SchemaNode], mut answers: Vec<Vec<Violation>>, value: &Value) -> Vec<Violation> {
    let meant = |branch: &SchemaNode| {
        branch.0.iter().any(|keyword| match keyword {
            Keyword::Properties(properties) => properties.iter().any(|(name, node)| {
                let given = value.get(name.as_ref());
                node.0
                    .iter()
                    .any(|keyword| matches!((keyword, given), (Keyword::Const(one), Some(given)) if one.is(given)))
            }),
            _ => false,
        })
    };
    let fewest = || answers.iter().enumerate().min_by_key(|(_, answer)| answer.len()).map(|(at, _)| at);
    match branches.iter().position(meant).or_else(fewest) {
        Some(at) => answers.swap_remove(at),
        None => Vec::new(),
    }
}

/// Why a schema that arrived cannot be read. The message quotes a keyword at most.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaError {
    /// A JSON Pointer into the schema.
    pub pointer: String,
    pub message: String,
}

impl std::fmt::Display for SchemaError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", if self.pointer.is_empty() { "/" } else { &self.pointer }, self.message)
    }
}

impl std::error::Error for SchemaError {}

impl SchemaNode {
    /// A schema that arrived, held to the keywords the protocol's own is written in: one that is not
    /// read would pass silently, so it is refused. `title`, `description` and `x-telo-…` say something
    /// to a person and are passed over; a `$ref` names a definition of the protocol's.
    pub fn read(schema: &Value) -> Result<Self, SchemaError> {
        Reader { left: MAX_KEYWORDS }.node(schema, "")
    }
}

struct Reader {
    left: usize,
}

fn refused<T>(pointer: &str, message: impl Into<String>) -> Result<T, SchemaError> {
    Err(SchemaError { pointer: pointer.to_owned(), message: message.into() })
}

impl Reader {
    fn node(&mut self, schema: &Value, at: &str) -> Result<SchemaNode, SchemaError> {
        let Value::Object(members) = schema else { return refused(at, "is not an object") };
        let mut keywords = Vec::new();
        for (name, value) in members {
            if matches!(name.as_str(), "title" | "description" | "then") || name.starts_with("x-telo-") {
                continue;
            }
            if self.left == 0 {
                return refused("", format!("holds more than {MAX_KEYWORDS} keywords"));
            }
            self.left -= 1;
            if let Some(keyword) = self.keyword(name, value, members, at)? {
                keywords.push(keyword);
            }
        }
        keywords.sort_by_key(|keyword| match keyword {
            Keyword::Ref(_) => 0,
            Keyword::Type(_) => 1,
            _ => 2,
        });
        Ok(SchemaNode(Cow::Owned(keywords)))
    }

    fn keyword(
        &mut self,
        name: &str,
        value: &Value,
        members: &Map<String, Value>,
        at: &str,
    ) -> Result<Option<Keyword>, SchemaError> {
        let at = format!("{at}/{}", escaped(name));
        Ok(Some(match name {
            "$ref" => {
                let node = value.as_str().and_then(|text| text.strip_prefix("#/$defs/")).and_then(definition);
                match node {
                    Some(node) => Keyword::Ref(node),
                    None => return refused(&at, "names no definition of the protocol"),
                }
            }
            "type" => {
                let words = value.as_array().map_or_else(|| std::slice::from_ref(value), Vec::as_slice);
                Keyword::Type(Cow::Owned(words.iter().map(|word| type_of(word, &at)).collect::<Result<_, _>>()?))
            }
            "const" => Keyword::Const(scalar(value, &at)?),
            "enum" => Keyword::Enum(Cow::Owned(
                list(value, &at)?.iter().map(|one| scalar(one, &at)).collect::<Result<_, _>>()?,
            )),
            "minLength" => Keyword::MinLength(count(value, &at)?),
            "maxLength" => Keyword::MaxLength(count(value, &at)?),
            "minItems" => Keyword::MinItems(count(value, &at)?),
            "maxItems" => Keyword::MaxItems(count(value, &at)?),
            "minProperties" => Keyword::MinProperties(count(value, &at)?),
            "maxProperties" => Keyword::MaxProperties(count(value, &at)?),
            "minimum" => Keyword::Minimum(number(value, &at)?),
            "maximum" => Keyword::Maximum(number(value, &at)?),
            "pattern" => Keyword::Pattern(pattern(value, &at)?),
            "format" if value == "date-time" => Keyword::DateTime,
            "format" => return refused(&at, "is no format that is read"),
            "uniqueItems" => match value.as_bool() {
                Some(true) => Keyword::UniqueItems,
                Some(false) => return Ok(None),
                None => return refused(&at, "is not true or false"),
            },
            "items" => Keyword::Items(self.inner(value, &at)?),
            "propertyNames" => Keyword::PropertyNames(self.inner(value, &at)?),
            "not" => Keyword::Not(self.inner(value, &at)?),
            "allOf" => Keyword::AllOf(self.nodes(value, &at)?),
            "anyOf" => Keyword::AnyOf(self.nodes(value, &at)?),
            "required" => Keyword::Required(texts(value, &at)?),
            "dependencies" => Keyword::Dependencies(Cow::Owned(
                object(value, &at)?
                    .iter()
                    .map(|(name, needed)| Ok((Cow::Owned(name.clone()), texts(needed, &at)?)))
                    .collect::<Result<_, _>>()?,
            )),
            "properties" => Keyword::Properties(Cow::Owned(
                object(value, &at)?
                    .iter()
                    .map(|(name, node)| {
                        let node = self.node(node, &format!("{at}/{}", escaped(name)))?;
                        Ok((Cow::Owned(name.clone()), node))
                    })
                    .collect::<Result<_, _>>()?,
            )),
            "additionalProperties" => match value {
                Value::Bool(true) => return Ok(None),
                Value::Bool(false) => Keyword::NoOtherProperties,
                _ => Keyword::OtherProperties(self.inner(value, &at)?),
            },
            "if" => {
                let condition = self.node(value, &at)?;
                let Some(then) = members.get("then") else { return Ok(None) };
                let then = self.node(then, &format!("{}then", at.trim_end_matches("if")))?;
                Keyword::When(Cow::Owned(vec![condition, then]))
            }
            _ => return refused(&at, "is no keyword that is read"),
        }))
    }

    fn inner(&mut self, value: &Value, at: &str) -> Result<Inner, SchemaError> {
        Ok(Cow::Owned(vec![self.node(value, at)?]))
    }

    fn nodes(&mut self, value: &Value, at: &str) -> Result<Cow<'static, [SchemaNode]>, SchemaError> {
        let parts = list(value, at)?;
        let nodes = parts.iter().enumerate().map(|(index, part)| self.node(part, &format!("{at}/{index}")));
        Ok(Cow::Owned(nodes.collect::<Result<_, _>>()?))
    }
}

fn type_of(word: &Value, at: &str) -> Result<Type, SchemaError> {
    const TYPES: [Type; 7] =
        [Type::Object, Type::Array, Type::String, Type::Integer, Type::Number, Type::Boolean, Type::Null];
    match TYPES.into_iter().find(|one| word == one.word()) {
        Some(one) => Ok(one),
        None => refused(at, "is no type"),
    }
}

fn scalar(value: &Value, at: &str) -> Result<Scalar, SchemaError> {
    match value {
        Value::Null => Ok(Scalar::Null),
        Value::Bool(value) => Ok(Scalar::Boolean(*value)),
        Value::Number(_) => number(value, at).map(Scalar::Number),
        Value::String(value) => Ok(Scalar::Text(Cow::Owned(value.clone()))),
        _ => refused(at, "holds a value that is neither text, a number, a boolean nor null"),
    }
}

fn number(value: &Value, at: &str) -> Result<f64, SchemaError> {
    value.as_f64().map_or_else(|| refused(at, "is not a number"), Ok)
}

fn count(value: &Value, at: &str) -> Result<u64, SchemaError> {
    let whole = value.as_f64().and_then(safe_integer).and_then(|number| u64::try_from(number).ok());
    whole.map_or_else(|| refused(at, "is not a count"), Ok)
}

fn list<'a>(value: &'a Value, at: &str) -> Result<&'a [Value], SchemaError> {
    value.as_array().map_or_else(|| refused(at, "is not a list"), |list| Ok(list.as_slice()))
}

fn object<'a>(value: &'a Value, at: &str) -> Result<&'a Map<String, Value>, SchemaError> {
    value.as_object().map_or_else(|| refused(at, "is not an object"), Ok)
}

fn texts(value: &Value, at: &str) -> Result<Texts, SchemaError> {
    let names = list(value, at)?.iter().map(|name| match name {
        Value::String(name) => Ok(Cow::Owned(name.clone())),
        _ => refused(at, "holds what is not a name"),
    });
    Ok(Cow::Owned(names.collect::<Result<_, _>>()?))
}

fn pattern(value: &Value, at: &str) -> Result<PatternOf, SchemaError> {
    let Some(source) = value.as_str() else { return refused(at, "is not text") };
    if source.len() > MAX_PATTERN_BYTES {
        return refused(at, format!("is longer than {MAX_PATTERN_BYTES} bytes"));
    }
    if let Some(refusal) = pattern_refusal(source) {
        return refused(at, refusal);
    }
    if compiled(source).is_none() {
        return refused(at, "is no pattern, or one too large");
    }
    Ok(PatternOf::Read(source.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How many patterns a node holds, each of which compiles.
    fn patterns(node: &SchemaNode) -> usize {
        let each = |nodes: &[SchemaNode]| nodes.iter().map(patterns).sum();
        let of = |keyword: &Keyword| match keyword {
            Keyword::Pattern(PatternOf::Fixed(pattern)) => {
                assert!(Regex::new(pattern.source).is_ok(), "{}", pattern.source);
                assert_eq!(pattern_refusal(pattern.source), None, "{}", pattern.source);
                1
            }
            Keyword::Items(nodes) | Keyword::PropertyNames(nodes) | Keyword::OtherProperties(nodes) => each(nodes),
            Keyword::Not(nodes) | Keyword::When(nodes) | Keyword::AllOf(nodes) | Keyword::AnyOf(nodes) => each(nodes),
            Keyword::Properties(properties) => properties.iter().map(|(_, node)| patterns(node)).sum(),
            _ => 0,
        };
        node.0.iter().map(of).sum()
    }

    #[test]
    fn every_pattern_of_the_schema_compiles() {
        let definitions: usize = DEFINITIONS.iter().map(|(_, node)| patterns(node)).sum();
        let parameters = QUERY_SCHEMAS.iter().flat_map(|(_, parameters)| parameters.iter());
        assert!(definitions > 0 && parameters.map(|(_, node)| patterns(node)).sum::<usize>() > 0);
    }
}
