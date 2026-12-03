//! One definition of a wire value: how it is written, and how it is read. A body an agent sends is read
//! closed (an unknown member is refused), an answer open (it is ignored). The first thing that is wrong
//! is named by its JSON Pointer, and no message quotes a value. No Node twin.

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fmt;
use std::io;
use std::marker::PhantomData;

use serde::de::{DeserializeSeed, Deserializer, Error, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};

/// What a reader does with what it does not know.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Closed,
    Open,
}

/// Why a body is refused, by what is wrong with it first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeError {
    pub what: &'static str,
    /// A JSON Pointer into the body.
    pub pointer: String,
    pub message: String,
    /// What is refused is past a bound: a length, a count of items or members, or bytes of JSON.
    pub bound: bool,
}

impl ShapeError {
    pub const CODE: &'static str = "validation_failed";

    /// Refused at `pointer` for something other than a bound.
    pub fn at(what: &'static str, pointer: impl Into<String>, message: impl Into<String>) -> Self {
        Self { what, pointer: pointer.into(), message: message.into(), bound: false }
    }

    /// Refused at `pointer` for being past a bound.
    pub fn past_bound(what: &'static str, pointer: impl Into<String>, message: impl Into<String>) -> Self {
        Self { bound: true, ..Self::at(what, pointer, message) }
    }
}

impl fmt::Display for ShapeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let pointer = if self.pointer.is_empty() { "/" } else { &self.pointer };
        write!(f, "{} is not valid: {pointer} {}.", self.what, self.message)
    }
}

impl std::error::Error for ShapeError {}

enum Segment {
    Name(Cow<'static, str>),
    Index(usize),
}

/// A read in progress. Once something is refused it stays where that was.
pub(crate) struct Reading {
    pub(crate) mode: Mode,
    path: RefCell<Vec<Segment>>,
    expected: Cell<&'static str>,
    /// What was refused first, and whether it was past a bound.
    refused: RefCell<Option<(String, bool)>>,
    /// Items the lists of a whole body may still hold together (`counted`).
    items: Cell<usize>,
}

impl Reading {
    pub(crate) fn new(mode: Mode) -> Self {
        Self::with_items(mode, usize::MAX)
    }

    fn with_items(mode: Mode, items: usize) -> Self {
        Self {
            mode,
            path: RefCell::default(),
            expected: Cell::new("an object"),
            refused: RefCell::default(),
            items: Cell::new(items),
        }
    }

    fn below<T, E>(&self, segment: Segment, read: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        self.path.borrow_mut().push(segment);
        let result = read();
        if result.is_ok() {
            self.path.borrow_mut().pop();
        }
        result
    }

    pub(crate) fn member<T, E>(
        &self,
        name: impl Into<Cow<'static, str>>,
        read: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        self.below(Segment::Name(name.into()), read)
    }

    pub(crate) fn refuse<T, E: Error>(&self, message: impl Into<String>) -> Result<T, E> {
        self.refused.borrow_mut().get_or_insert((message.into(), false));
        Err(E::custom("the value is refused"))
    }

    /// As [`Reading::refuse`], for a value past one of its bounds.
    pub(crate) fn refuse_past_bound<T, E: Error>(&self, message: impl Into<String>) -> Result<T, E> {
        self.refused.borrow_mut().get_or_insert((message.into(), true));
        Err(E::custom("the value is refused"))
    }

    /// Said of a value of another JSON type than the one read next.
    fn expect(&self, what: &'static str) -> &Self {
        self.expected.set(what);
        self
    }

    pub(crate) fn unknown<'de, A: MapAccess<'de>>(&self, name: &str, map: &mut A) -> Result<(), A::Error> {
        match self.mode {
            Mode::Closed => self.member(name.to_owned(), || self.refuse("is not a member")),
            Mode::Open => map.next_value::<IgnoredAny>().map(drop),
        }
    }

    pub(crate) fn taken<S: Shape, E: Error>(
        &self,
        name: &'static str,
        value: Option<S::Value>,
        shape: &S,
    ) -> Result<S::Value, E> {
        match value.or_else(|| shape.absent()) {
            Some(value) => Ok(value),
            None => self.member(name, || self.refuse("is missing")),
        }
    }

    /// What was refused, in a source that is JSON.
    fn error(self, what: &'static str) -> ShapeError {
        let expected = self.expected.get();
        let pointer = self.path.into_inner().iter().fold(String::new(), |mut pointer, segment| {
            pointer.push('/');
            match segment {
                Segment::Name(name) => pointer.push_str(&name.replace('~', "~0").replace('/', "~1")),
                Segment::Index(at) => pointer.push_str(&at.to_string()),
            }
            pointer
        });
        let (message, bound) = self.refused.into_inner().unwrap_or_else(|| (format!("must be {expected}"), false));
        ShapeError { what, pointer, message, bound }
    }
}

fn not_json(what: &'static str) -> ShapeError {
    ShapeError::at(what, "", "is not JSON")
}

pub(crate) trait Shape {
    type Value;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error>;

    /// What a member of this shape is where it was left out.
    fn absent(&self) -> Option<Self::Value> {
        None
    }
}

/// A value of this contract, with one way to be read.
pub(crate) trait Wire: Sized {
    fn read<'de, D: Deserializer<'de>>(source: D, reading: &Reading) -> Result<Self, D::Error>;
}

/// One whose members may follow others of its object.
pub(crate) trait Members: Sized {
    fn members<'de, A: MapAccess<'de>>(map: A, reading: &Reading) -> Result<Self, A::Error>;
}

pub(crate) fn read<T: Wire>(bytes: &[u8], mode: Mode, what: &'static str) -> Result<T, ShapeError> {
    read_counted(bytes, mode, what, usize::MAX)
}

/// As [`read`], its `counted` lists holding `items` together at most.
pub(crate) fn read_counted<T: Wire>(
    bytes: &[u8],
    mode: Mode,
    what: &'static str,
    items: usize,
) -> Result<T, ShapeError> {
    let reading = Reading::with_items(mode, items);
    let mut source = serde_json::Deserializer::from_slice(bytes);
    match T::read(&mut source, &reading) {
        Ok(value) => source.end().map(|()| value).map_err(|_| not_json(what)),
        Err(error) if error.is_data() => Err(reading.error(what)),
        Err(_) => Err(not_json(what)),
    }
}

/// As [`read`], of a value inside another document; open.
pub(crate) fn read_within<'de, T: Wire, D: Deserializer<'de>>(source: D, what: &'static str) -> Result<T, D::Error> {
    let reading = Reading::new(Mode::Open);
    let read = T::read(source, &reading);
    read.map_err(|_| D::Error::custom(reading.error(what)))
}

pub(crate) struct Seed<'a, S>(pub(crate) &'a S, pub(crate) &'a Reading);

impl<'de, S: Shape> DeserializeSeed<'de> for Seed<'_, S> {
    type Value = S::Value;

    fn deserialize<D: Deserializer<'de>>(self, source: D) -> Result<S::Value, D::Error> {
        self.0.read(source, self.1)
    }
}

pub(crate) struct Of<T>(PhantomData<T>);

pub(crate) fn of<T>() -> Of<T> {
    Of(PhantomData)
}

impl<T: Wire> Shape for Of<T> {
    type Value = T;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<T, D::Error> {
        T::read(source, reading)
    }
}

type Rule = (&'static str, fn(&str) -> bool);

#[derive(Clone, Copy)]
pub(crate) struct Text {
    least: usize,
    most: usize,
    rule: Option<Rule>,
}

pub(crate) fn text(least: usize, most: usize) -> Text {
    Text { least, most, rule: None }
}

/// Text that is `what`, which `is` decides.
pub(crate) fn text_of(what: &'static str, most: usize, is: fn(&str) -> bool) -> Text {
    Text { least: 1, most, rule: Some((what, is)) }
}

impl Text {
    fn hold<E: Error>(&self, text: &str, reading: &Reading) -> Result<(), E> {
        let Self { least, most, rule } = *self;
        // Characters are never more than bytes, so most texts are not counted.
        let long = text.len() > most && text.chars().count() > most;
        match rule {
            _ if long => reading.refuse_past_bound(format!("must hold at most {most} characters")),
            Some((what, is)) if !is(text) => reading.refuse(format!("must be {what}")),
            None if text.len() < least => reading.refuse(format!("must hold {least} to {most} characters")),
            _ => Ok(()),
        }
    }
}

struct TextVisitor<'a>(&'a Text, &'a Reading);

impl Visitor<'_> for TextVisitor<'_> {
    type Value = String;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a string")
    }

    fn visit_str<E: Error>(self, text: &str) -> Result<String, E> {
        self.0.hold(text, self.1)?;
        Ok(text.to_owned())
    }

    fn visit_string<E: Error>(self, text: String) -> Result<String, E> {
        self.0.hold(&text, self.1)?;
        Ok(text)
    }
}

impl Shape for Text {
    type Value = String;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<String, D::Error> {
        source.deserialize_string(TextVisitor(self, reading.expect("a string")))
    }
}

/// What JavaScript holds exactly.
pub(crate) const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub(crate) struct Integer<T> {
    least: i64,
    most: i64,
    of: PhantomData<T>,
}

pub(crate) fn integer<T>(least: i64, most: i64) -> Integer<T> {
    Integer { least, most, of: PhantomData }
}

/// An integer of any size, from 0.
pub(crate) fn count() -> Integer<u64> {
    integer(0, MAX_SAFE_INTEGER)
}

struct IntegerVisitor<'a, T>(&'a Integer<T>, &'a Reading);

impl<T: TryFrom<i64>> IntegerVisitor<'_, T> {
    fn held<E: Error>(self, number: Option<i64>) -> Result<T, E> {
        let Integer { least, most, .. } = *self.0;
        let within = number.filter(|number| (least..=most).contains(number));
        match within.and_then(|number| T::try_from(number).ok()) {
            Some(number) => Ok(number),
            None => self.1.refuse(format!("must be {least} to {most}")),
        }
    }
}

impl<T: TryFrom<i64>> Visitor<'_> for IntegerVisitor<'_, T> {
    type Value = T;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an integer")
    }

    fn visit_u64<E: Error>(self, number: u64) -> Result<T, E> {
        self.held(i64::try_from(number).ok())
    }

    fn visit_i64<E: Error>(self, number: i64) -> Result<T, E> {
        self.held(Some(number))
    }

    fn visit_f64<E: Error>(self, number: f64) -> Result<T, E> {
        if number.fract() != 0.0 {
            return self.1.refuse("must be an integer");
        }
        self.held((number.abs() <= MAX_SAFE_INTEGER as f64).then_some(number as i64))
    }
}

impl<T: TryFrom<i64>> Shape for Integer<T> {
    type Value = T;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<T, D::Error> {
        source.deserialize_any(IntegerVisitor(self, reading.expect("an integer")))
    }
}

pub(crate) struct Boolean;

struct BooleanVisitor;

impl Visitor<'_> for BooleanVisitor {
    type Value = bool;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("true or false")
    }

    fn visit_bool<E: Error>(self, value: bool) -> Result<bool, E> {
        Ok(value)
    }
}

impl Shape for Boolean {
    type Value = bool;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<bool, D::Error> {
        reading.expect("true or false");
        source.deserialize_bool(BooleanVisitor)
    }
}

/// A list of words, and what is done with another.
pub(crate) trait Word: Sized {
    const WORDS: &'static [&'static str];

    fn known(word: &str) -> Option<Self>;

    /// Another, in an answer; `None` where acting on a guess would be wrong.
    fn other(word: &str) -> Option<Self>;
}

pub(crate) struct Words<W>(PhantomData<W>);

pub(crate) fn word<W>() -> Words<W> {
    Words(PhantomData)
}

impl<W: Word> Shape for Words<W> {
    type Value = W;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<W, D::Error> {
        let given = text(0, usize::MAX).read(source, reading)?;
        let other = || {
            if reading.mode == Mode::Open {
                W::other(&given)
            } else {
                None
            }
        };
        match W::known(&given).or_else(other) {
            Some(word) => Ok(word),
            None => reading.refuse(format!("must be one of {}", W::WORDS.join(", "))),
        }
    }
}

pub(crate) struct Nullable<S>(S);

pub(crate) fn nullable<S>(shape: S) -> Nullable<S> {
    Nullable(shape)
}

struct NullableVisitor<'a, S>(&'a S, &'a Reading);

impl<'de, S: Shape> Visitor<'de> for NullableVisitor<'_, S> {
    type Value = Option<S::Value>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a value or null")
    }

    fn visit_none<E: Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_unit<E: Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_some<D: Deserializer<'de>>(self, source: D) -> Result<Self::Value, D::Error> {
        self.0.read(source, self.1).map(Some)
    }
}

impl<S: Shape> Shape for Nullable<S> {
    type Value = Option<S::Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        source.deserialize_option(NullableVisitor(&self.0, reading))
    }
}

/// A member that may be left out.
pub(crate) struct Optional<S>(S);

pub(crate) fn optional<S>(shape: S) -> Optional<S> {
    Optional(shape)
}

impl<S: Shape> Shape for Optional<S> {
    type Value = Option<S::Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        self.0.read(source, reading).map(Some)
    }

    fn absent(&self) -> Option<Self::Value> {
        Some(None)
    }
}

pub(crate) struct List<S> {
    item: S,
    least: usize,
    most: usize,
}

pub(crate) fn list<S>(most: usize, item: S) -> List<S> {
    List { item, least: 0, most }
}

pub(crate) fn filled_list<S>(most: usize, item: S) -> List<S> {
    List { item, least: 1, most }
}

struct ListVisitor<'a, S>(&'a List<S>, &'a Reading);

impl<'de, S: Shape> Visitor<'de> for ListVisitor<'_, S> {
    type Value = Vec<S::Value>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a list")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Self::Value, A::Error> {
        let Self(List { item, least, most }, reading) = self;
        let mut read = Vec::new();
        while let Some(value) =
            reading.below(Segment::Index(read.len()), || items.next_element_seed(Seed(item, reading)))?
        {
            read.push(value);
            if read.len() > *most {
                break;
            }
        }
        match read.len() {
            length if length > *most => reading.refuse_past_bound(format!("must hold {least} to {most} items")),
            length if length < *least => reading.refuse(format!("must hold {least} to {most} items")),
            _ => Ok(read),
        }
    }
}

impl<S: Shape> Shape for List<S> {
    type Value = Vec<S::Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        source.deserialize_seq(ListVisitor(self, reading.expect("a list")))
    }
}

/// A list of a body whose lists hold so many items together, and each so many at most.
pub(crate) struct Counted<S>(List<S>);

pub(crate) fn counted<S>(most: usize, item: S) -> Counted<S> {
    Counted(list(most, item))
}

struct CountedVisitor<'a, S>(&'a List<S>, &'a Reading);

impl<'de, S: Shape> Visitor<'de> for CountedVisitor<'_, S> {
    type Value = Vec<S::Value>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a list")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Self::Value, A::Error> {
        let Self(List { item, most, .. }, reading) = self;
        let mut read = Vec::new();
        loop {
            let next = reading.below(Segment::Index(read.len()), || {
                let Some(value) = items.next_element_seed(Seed(item, reading))? else { return Ok(None) };
                match reading.items.get().checked_sub(1) {
                    Some(left) if read.len() < *most => {
                        reading.items.set(left);
                        Ok(Some(value))
                    }
                    _ => reading.refuse_past_bound("is past the items the body may hold"),
                }
            })?;
            match next {
                Some(value) => read.push(value),
                None => return Ok(read),
            }
        }
    }
}

impl<S: Shape> Shape for Counted<S> {
    type Value = Vec<S::Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        source.deserialize_seq(CountedVisitor(&self.0, reading.expect("a list")))
    }
}

pub(crate) struct MapOf<S> {
    key: Text,
    item: S,
    most: usize,
}

pub(crate) fn map<S>(most: usize, key: Text, item: S) -> MapOf<S> {
    MapOf { key, item, most }
}

struct MapVisitor<'a, S>(&'a MapOf<S>, &'a Reading);

impl<'de, S: Shape> Visitor<'de> for MapVisitor<'_, S> {
    type Value = BTreeMap<String, S::Value>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut members: A) -> Result<Self::Value, A::Error> {
        let Self(MapOf { key, item, most }, reading) = self;
        let mut read = BTreeMap::new();
        while let Some(name) = members.next_key::<String>()? {
            let value = reading.member(name.clone(), || {
                key.hold(&name, reading)?;
                members.next_value_seed(Seed(item, reading))
            })?;
            if read.len() >= *most && !read.contains_key(&name) {
                return reading.refuse_past_bound(format!("must hold at most {most} members"));
            }
            read.insert(name, value);
        }
        Ok(read)
    }
}

impl<S: Shape> Shape for MapOf<S> {
    type Value = BTreeMap<String, S::Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        source.deserialize_map(MapVisitor(self, reading.expect("an object")))
    }
}

/// An object the contract does not read: at most so many bytes of JSON.
pub(crate) struct Json {
    most: usize,
}

pub(crate) fn json(most: usize) -> Json {
    Json { most }
}

struct JsonVisitor<'a>(&'a Json, &'a Reading);

impl<'de> Visitor<'de> for JsonVisitor<'_> {
    type Value = Map<String, Value>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, members: A) -> Result<Self::Value, A::Error> {
        let read = every_member(members)?;
        if json_bytes(&read) > self.0.most {
            return self.1.refuse_past_bound(format!("must hold at most {} bytes of JSON", self.0.most));
        }
        Ok(read)
    }
}

impl Shape for Json {
    type Value = Map<String, Value>;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Self::Value, D::Error> {
        source.deserialize_map(JsonVisitor(self, reading.expect("an object")))
    }
}

fn json_bytes(value: &Map<String, Value>) -> usize {
    json_length(value)
}

/// The length of a value as JSON, without writing it.
pub(crate) fn json_length(value: &impl serde::Serialize) -> usize {
    struct Counter(usize);
    impl io::Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter(0);
    match serde_json::to_writer(&mut counter, value) {
        Ok(()) => counter.0,
        Err(_) => usize::MAX,
    }
}

/// What reads an object by its members.
pub(crate) struct ObjectVisitor<'a, T>(&'a Reading, PhantomData<T>);

impl<'a, T> ObjectVisitor<'a, T> {
    pub(crate) fn new(reading: &'a Reading) -> Self {
        Self(reading.expect("an object"), PhantomData)
    }
}

impl<'de, T: Members> Visitor<'de> for ObjectVisitor<'_, T> {
    type Value = T;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
        T::members(map, self.0)
    }
}

/// The members met before the one that says what the object is, then the rest.
pub(crate) struct Replayed<A> {
    before: std::vec::IntoIter<(String, Value)>,
    value: Option<Value>,
    rest: A,
}

impl<'de, A: MapAccess<'de>> MapAccess<'de> for Replayed<A> {
    type Error = A::Error;

    fn next_key_seed<K: DeserializeSeed<'de>>(&mut self, seed: K) -> Result<Option<K::Value>, A::Error> {
        match self.before.next() {
            None => self.rest.next_key_seed(seed),
            Some((name, value)) => {
                self.value = Some(value);
                seed.deserialize(Value::String(name)).map(Some).map_err(A::Error::custom)
            }
        }
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(&mut self, seed: V) -> Result<V::Value, A::Error> {
        match self.value.take() {
            None => self.rest.next_value_seed(seed),
            Some(value) => seed.deserialize(value).map_err(A::Error::custom),
        }
    }
}

/// The text of the member `tag`, and what an object holds besides. It comes first in what this crate
/// writes; what stands before it elsewhere is held meanwhile.
pub(crate) fn tagged<'de, A: MapAccess<'de>>(
    mut map: A,
    tag: &'static str,
    reading: &Reading,
) -> Result<(String, Replayed<A>), A::Error> {
    let mut before = Vec::new();
    while let Some(name) = map.next_key::<String>()? {
        if name == tag {
            let word = reading.member(tag, || map.next_value_seed(Seed(&text(0, usize::MAX), reading)))?;
            return Ok((word, Replayed { before: before.into_iter(), value: None, rest: map }));
        }
        before.push((name, map.next_value()?));
    }
    reading.member(tag, || reading.refuse("is missing"))
}

pub(crate) fn no_members<'de, A: MapAccess<'de>>(mut map: A, reading: &Reading) -> Result<(), A::Error> {
    while let Some(name) = map.next_key::<String>()? {
        reading.unknown(&name, &mut map)?;
    }
    Ok(())
}

pub(crate) fn every_member<'de, A: MapAccess<'de>>(mut map: A) -> Result<Map<String, Value>, A::Error> {
    let mut read = Map::new();
    while let Some((name, value)) = map.next_entry::<String, Value>()? {
        read.insert(name, value);
    }
    Ok(read)
}

/// Objects: each member's type, its name on the wire and its shape.
macro_rules! objects {
    ($($(#[$about:meta])* pub struct $name:ident {
        $($(#[$attribute:meta])* $field:ident : $type:ty = $member:literal, $shape:expr;)*
    })*) => {$(
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, serde::Serialize)]
        pub struct $name {
            $($(#[$attribute])* #[serde(rename = $member)] pub $field: $type,)*
        }

        impl $crate::shape::Members for $name {
            fn members<'de, A: serde::de::MapAccess<'de>>(
                mut map: A,
                reading: &$crate::shape::Reading,
            ) -> Result<Self, A::Error> {
                // Members, not locals: a shape is written with functions of the same names.
                struct Slots {
                    $($field: Option<$type>,)*
                }
                let mut slots = Slots { $($field: None,)* };
                while let Some(name) = map.next_key::<String>()? {
                    match name.as_str() {
                        $($member => {
                            let read = reading.member($member, || {
                                if slots.$field.is_some() {
                                    return reading.refuse("is given twice");
                                }
                                map.next_value_seed($crate::shape::Seed(&$shape, reading))
                            })?;
                            slots.$field = Some(read);
                        })*
                        _ => reading.unknown(&name, &mut map)?,
                    }
                }
                Ok(Self { $($field: reading.taken($member, slots.$field, &$shape)?,)* })
            }
        }

        impl $crate::shape::Wire for $name {
            fn read<'de, D: serde::Deserializer<'de>>(
                source: D,
                reading: &$crate::shape::Reading,
            ) -> Result<Self, D::Error> {
                source.deserialize_map($crate::shape::ObjectVisitor::<Self>::new(reading))
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(source: D) -> Result<Self, D::Error> {
                $crate::shape::read_within(source, stringify!($name))
            }
        }
    )*};
}

/// Objects told apart by one member. With `_ => Other`, one of another kind is carried in an answer;
/// without, it is refused there too, since acting on a guess would be wrong.
macro_rules! unions {
    ($($(#[$about:meta])* pub enum $name:ident by $tag:literal {
        $($(#[$attribute:meta])* $variant:ident $(($type:ty))? = $word:literal,)*
        $(_ => $other:ident)?
    })*) => {$(
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq)]
        pub enum $name {
            $($(#[$attribute])* $variant $(($type))?,)*
            $(/// Of a kind this generation does not define.
            $other(serde_json::Map<String, serde_json::Value>),)?
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                #[derive(serde::Serialize)]
                #[serde(tag = $tag)]
                enum Written<'a> {
                    $(#[serde(rename = $word)] $variant $((&'a $type))?,)*
                    #[allow(dead_code)]
                    #[serde(skip)]
                    Nothing(std::marker::PhantomData<&'a ()>),
                    $(#[serde(untagged)] $other(&'a serde_json::Map<String, serde_json::Value>),)?
                }
                match self {
                    $($crate::shape::unions!(@pattern $variant value $($type)?) =>
                        $crate::shape::unions!(@written $variant value $($type)?),)*
                    $(Self::$other(value) => Written::$other(value),)?
                }
                .serialize(serializer)
            }
        }

        impl $crate::shape::Members for $name {
            fn members<'de, A: serde::de::MapAccess<'de>>(
                map: A,
                reading: &$crate::shape::Reading,
            ) -> Result<Self, A::Error> {
                let (word, rest) = $crate::shape::tagged(map, $tag, reading)?;
                match word.as_str() {
                    $($word => $crate::shape::unions!(@read $variant rest reading $($type)?),)*
                    $(_ if reading.mode == $crate::shape::Mode::Open => {
                        let mut members = $crate::shape::every_member(rest)?;
                        members.insert($tag.to_owned(), word.into());
                        Ok(Self::$other(members))
                    })?
                    _ => reading.member($tag, || {
                        reading.refuse(format!("must be one of {}", [$($word),*].join(", ")))
                    }),
                }
            }
        }

        impl $crate::shape::Wire for $name {
            fn read<'de, D: serde::Deserializer<'de>>(
                source: D,
                reading: &$crate::shape::Reading,
            ) -> Result<Self, D::Error> {
                source.deserialize_map($crate::shape::ObjectVisitor::<Self>::new(reading))
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(source: D) -> Result<Self, D::Error> {
                $crate::shape::read_within(source, stringify!($name))
            }
        }
    )*};
    (@pattern $variant:ident $value:ident) => { Self::$variant };
    (@pattern $variant:ident $value:ident $type:ty) => { Self::$variant($value) };
    (@written $variant:ident $value:ident) => { Written::$variant };
    (@written $variant:ident $value:ident $type:ty) => { Written::$variant($value) };
    (@read $variant:ident $rest:ident $reading:ident) => {
        $crate::shape::no_members($rest, $reading).map(|()| Self::$variant)
    };
    (@read $variant:ident $rest:ident $reading:ident $type:ty) => {
        <$type as $crate::shape::Members>::members($rest, $reading).map(Self::$variant)
    };
}

/// Words. With `_ => Other`, another is carried in an answer; without, it is refused there too.
macro_rules! words {
    ($($(#[$about:meta])* pub enum $name:ident {
        $($(#[$attribute:meta])* $variant:ident = $word:literal,)*
        $(_ => $other:ident)?
    })*) => {$(
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum $name {
            $($(#[$attribute])* $variant,)*
            $(/// A word this generation does not define.
            $other(String),)?
        }

        impl $name {
            pub fn as_str(&self) -> &str {
                match self {
                    $(Self::$variant => $word,)*
                    $(Self::$other(word) => word,)?
                }
            }
        }

        impl $crate::shape::Word for $name {
            const WORDS: &'static [&'static str] = &[$($word),*];

            fn known(word: &str) -> Option<Self> {
                match word {
                    $($word => Some(Self::$variant),)*
                    _ => None,
                }
            }

            fn other(word: &str) -> Option<Self> {
                $crate::shape::words!(@other word $($other)?)
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }
    )*};
    (@other $word:ident) => {{
        let _ = $word;
        None
    }};
    (@other $word:ident $other:ident) => { Some(Self::$other($word.to_owned())) };
}

pub(crate) use {objects, unions, words};
