//! What a comprehension macro **does**, as a function of its range and its body —
//! `comprehension-runtime.ts`.
//!
//! There is no comprehension node in the tree: the evaluator lowers a macro to a loop,
//! and what each element contributes is decided here, once, as a fold the loop drives
//! one answer at a time ([`ComprehensionFold`]). The public functions taking a closure as
//! the body — [`cel_all`] … [`cel_map_comprehension`] — are built on the same fold, so
//! the two cannot answer differently.
//!
//! **An error does not win over a decided answer**: `all` is `false` as soon as one
//! element is false even if another errors, and `exists` is `true` as soon as one is
//! true — the rule `&&` and `||` follow. `exists_one`, `filter` and `map` answer the first
//! error, since no count or collection can be trusted past one.
//!
//! A test that answers no bool is `no_matching_overload`, `a comprehension's test must
//! answer a bool, and it answered <the value in CEL's terms>` — an interim wording, where
//! Node names JavaScript's `typeof` of the value.
//!
//! Node items with no twin in this file: the thenable refusal at each element — no Rust
//! value can be awaited.

use std::collections::HashSet;

use telorun_cel_value::{
    cel_error, cel_map_from_entries, cel_type_name_of, json_quote, map_key_identity, CelError, CelEvaluationCode,
    CelMapKey, CelValue, SourceRange,
};

use crate::member_read::cel_terms;

/// The body of a comprehension: the value its expression answers for one element.
pub type ComprehensionBody<'a> = dyn FnMut(&CelValue) -> CelValue + 'a;

/// The body of a two-variable comprehension: its answer for one index and element, or key
/// and value.
pub type ComprehensionPairBody<'a> = dyn FnMut(&CelValue, &CelValue) -> CelValue + 'a;

/// Which macro a comprehension is.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum ComprehensionMacro {
    All,
    Exists,
    ExistsOne,
    Filter,
    /// `map`, with or without its filter; `transformList` too, whose transform is its element.
    Map,
    /// `transformMap`: each kept index or key, to its transform.
    TransformMap,
    /// `transformMapEntry`: every entry of the map each kept transform answers.
    TransformMapEntry,
}

fn not_bool(value: &CelValue, range: Option<SourceRange>) -> CelValue {
    cel_error(
        CelEvaluationCode::NoMatchingOverload,
        format!("a comprehension's test must answer a bool, and it answered {}", cel_terms(value)),
        range,
    )
    .into()
}

/// A predicate's answer for one element: the bool, or the error it is.
fn tested(answered: CelValue, range: Option<SourceRange>) -> Result<bool, CelValue> {
    match answered {
        CelValue::Bool(held) => Ok(held),
        CelValue::Error(_) => Err(answered),
        other => Err(not_bool(&other, range)),
    }
}

/// What a filter decides for one element of a `map` written with one: keep it, skip it,
/// or the error that ends the comprehension.
pub(crate) fn filter_verdict(answered: CelValue, range: Option<SourceRange>) -> Result<bool, CelValue> {
    tested(answered, range)
}

/// One comprehension's state between elements.
pub(crate) enum ComprehensionFold {
    All { failure: Option<CelError> },
    Exists { failure: Option<CelError> },
    ExistsOne { found: usize },
    Filter { kept: Vec<CelValue> },
    Map { out: Vec<CelValue> },
    TransformMap { entries: Vec<(CelValue, CelValue)> },
    TransformMapEntry { entries: Vec<(CelValue, CelValue)>, keys: HashSet<CelMapKey> },
}

impl ComprehensionFold {
    pub(crate) fn new(comprehension: ComprehensionMacro) -> Self {
        match comprehension {
            ComprehensionMacro::All => Self::All { failure: None },
            ComprehensionMacro::Exists => Self::Exists { failure: None },
            ComprehensionMacro::ExistsOne => Self::ExistsOne { found: 0 },
            ComprehensionMacro::Filter => Self::Filter { kept: Vec::new() },
            ComprehensionMacro::Map => Self::Map { out: Vec::new() },
            ComprehensionMacro::TransformMap => Self::TransformMap { entries: Vec::new() },
            ComprehensionMacro::TransformMapEntry => Self::TransformMapEntry { entries: Vec::new(), keys: HashSet::new() },
        }
    }

    /// A predicate's answer for `element`: the comprehension's answer where this element
    /// decides it, or nothing to go on to the next.
    pub(crate) fn test(&mut self, answered: CelValue, element: &CelValue, range: Option<SourceRange>) -> Option<CelValue> {
        let answered = tested(answered, range);
        match self {
            Self::All { failure } => match answered {
                Ok(false) => Some(CelValue::Bool(false)),
                Ok(true) => None,
                Err(error) => {
                    remember(failure, error);
                    None
                }
            },
            Self::Exists { failure } => match answered {
                Ok(true) => Some(CelValue::Bool(true)),
                Ok(false) => None,
                Err(error) => {
                    remember(failure, error);
                    None
                }
            },
            Self::ExistsOne { found } => match answered {
                Ok(held) => {
                    *found += usize::from(held);
                    None
                }
                Err(error) => Some(error),
            },
            Self::Filter { kept } => match answered {
                Ok(held) => {
                    if held {
                        kept.push(element.clone());
                    }
                    None
                }
                Err(error) => Some(error),
            },
            Self::Map { .. } | Self::TransformMap { .. } | Self::TransformMapEntry { .. } => {
                unreachable!("a transform's elements are transformed, not tested")
            }
        }
    }

    /// A transform of one element, whose index or key is `first`: the error that ends the
    /// comprehension, or nothing.
    pub(crate) fn transform(&mut self, value: CelValue, first: &CelValue, range: Option<SourceRange>) -> Option<CelValue> {
        if let CelValue::Error(_) = value {
            return Some(value);
        }
        match self {
            Self::Map { out } => out.push(value),
            Self::TransformMap { entries } => entries.push((first.clone(), value)),
            Self::TransformMapEntry { entries, keys } => {
                let answered: Vec<(CelValue, CelValue)> = match value {
                    CelValue::Map(map) => map.iter().map(|(key, value)| (key.clone(), value.clone())).collect(),
                    CelValue::Record(record) => {
                        record.iter().map(|(key, value)| (CelValue::String(key.into()), value.clone())).collect()
                    }
                    other => {
                        return Some(
                            cel_error(
                                CelEvaluationCode::NoMatchingOverload,
                                format!(
                                    "transformMapEntry: the transform must answer a map, and it answered {}",
                                    cel_type_name_of(&other).unwrap_or("no CEL value")
                                ),
                                range,
                            )
                            .into(),
                        )
                    }
                };
                for (key, value) in answered {
                    let identity = map_key_identity(&key).expect("a map's key has an identity");
                    if !keys.insert(identity) {
                        return Some(
                            cel_error(
                                CelEvaluationCode::DuplicateMapKey,
                                format!("transformMapEntry: the key {} is answered twice", key_text(&key)),
                                range,
                            )
                            .into(),
                        );
                    }
                    entries.push((key, value));
                }
            }
            _ => unreachable!("only a transform transforms its elements"),
        }
        None
    }

    /// The answer once every element has been read and none decided it.
    pub(crate) fn finish(self) -> CelValue {
        match self {
            Self::All { failure } => failure.map_or(CelValue::Bool(true), CelValue::Error),
            Self::Exists { failure } => failure.map_or(CelValue::Bool(false), CelValue::Error),
            Self::ExistsOne { found } => CelValue::Bool(found == 1),
            Self::Filter { kept } => CelValue::List(kept.into()),
            Self::Map { out } => CelValue::List(out.into()),
            Self::TransformMap { entries } | Self::TransformMapEntry { entries, .. } => match cel_map_from_entries(entries) {
                Ok(map) => CelValue::Map(map),
                Err(error) => CelValue::Error(error),
            },
        }
    }
}

/// A map key as a refusal names it: a string quoted, a uint with its suffix.
fn key_text(key: &CelValue) -> String {
    match key {
        CelValue::String(text) => json_quote(text),
        CelValue::Uint(held) => format!("{held}u"),
        CelValue::Int(held) => held.to_string(),
        CelValue::Bool(held) => held.to_string(),
        other => cel_terms(other),
    }
}

/// The first error is the one remembered.
fn remember(failure: &mut Option<CelError>, error: CelValue) {
    if failure.is_none() {
        let CelValue::Error(error) = error else { unreachable!("a failed test is an error value") };
        *failure = Some(error);
    }
}

fn predicate(
    comprehension: ComprehensionMacro,
    elements: &[CelValue],
    body: &mut ComprehensionBody<'_>,
    range: Option<SourceRange>,
) -> CelValue {
    let mut fold = ComprehensionFold::new(comprehension);
    for element in elements {
        if let Some(decided) = fold.test(body(element), element, range) {
            return decided;
        }
    }
    fold.finish()
}

/// `all`: `false` at the first element that is, else the first error, else `true`.
pub fn cel_all(elements: &[CelValue], body: &mut ComprehensionBody<'_>, range: Option<SourceRange>) -> CelValue {
    predicate(ComprehensionMacro::All, elements, body, range)
}

/// `exists`: `true` at the first element that is, else the first error, else `false`.
pub fn cel_exists(elements: &[CelValue], body: &mut ComprehensionBody<'_>, range: Option<SourceRange>) -> CelValue {
    predicate(ComprehensionMacro::Exists, elements, body, range)
}

/// `exists_one`: exactly one element satisfies the test. An error anywhere leaves no
/// count to trust, so the first one is the answer.
pub fn cel_exists_one(elements: &[CelValue], body: &mut ComprehensionBody<'_>, range: Option<SourceRange>) -> CelValue {
    predicate(ComprehensionMacro::ExistsOne, elements, body, range)
}

/// `filter`: the elements the test keeps, or the first error.
pub fn cel_filter(elements: &[CelValue], body: &mut ComprehensionBody<'_>, range: Option<SourceRange>) -> CelValue {
    predicate(ComprehensionMacro::Filter, elements, body, range)
}

/// `map` in both arities: with a filter, an element the filter drops is not transformed.
pub fn cel_map_comprehension(
    elements: &[CelValue],
    transform: &mut ComprehensionBody<'_>,
    mut filter: Option<&mut ComprehensionBody<'_>>,
    range: Option<SourceRange>,
) -> CelValue {
    let mut fold = ComprehensionFold::new(ComprehensionMacro::Map);
    for element in elements {
        if let Some(filter) = filter.as_mut() {
            match filter_verdict(filter(element), range) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(error) => return error,
            }
        }
        if let Some(error) = fold.transform(transform(element), element, range) {
            return error;
        }
    }
    fold.finish()
}

// --- the two-variable comprehensions -------------------------------------------------
//
// cel-go's two-variable comprehension library, over the same folds: `all` and `exists`
// short-circuit as their one-variable forms do, `existsOne` answers the first error, and every
// transform answers the first error.

fn pair_predicate(
    comprehension: ComprehensionMacro,
    (firsts, seconds): (&[CelValue], &[CelValue]),
    body: &mut ComprehensionPairBody<'_>,
    range: Option<SourceRange>,
) -> CelValue {
    let mut fold = ComprehensionFold::new(comprehension);
    for (first, second) in firsts.iter().zip(seconds) {
        if let Some(decided) = fold.test(body(first, second), second, range) {
            return decided;
        }
    }
    fold.finish()
}

/// `all(i, e, p)`: `false` at the first pair that is, else the first error, else `true`.
pub fn cel_all_pairs(
    pairs: (&[CelValue], &[CelValue]),
    body: &mut ComprehensionPairBody<'_>,
    range: Option<SourceRange>,
) -> CelValue {
    pair_predicate(ComprehensionMacro::All, pairs, body, range)
}

/// `exists(i, e, p)`: `true` at the first pair that is, else the first error, else `false`.
pub fn cel_exists_pairs(
    pairs: (&[CelValue], &[CelValue]),
    body: &mut ComprehensionPairBody<'_>,
    range: Option<SourceRange>,
) -> CelValue {
    pair_predicate(ComprehensionMacro::Exists, pairs, body, range)
}

/// `existsOne(i, e, p)`: exactly one pair satisfies the test, the first error otherwise.
pub fn cel_exists_one_pairs(
    pairs: (&[CelValue], &[CelValue]),
    body: &mut ComprehensionPairBody<'_>,
    range: Option<SourceRange>,
) -> CelValue {
    pair_predicate(ComprehensionMacro::ExistsOne, pairs, body, range)
}

fn transform_pairs(
    comprehension: ComprehensionMacro,
    (firsts, seconds): (&[CelValue], &[CelValue]),
    transform: &mut ComprehensionPairBody<'_>,
    mut filter: Option<&mut ComprehensionPairBody<'_>>,
    range: Option<SourceRange>,
) -> CelValue {
    let mut fold = ComprehensionFold::new(comprehension);
    for (first, second) in firsts.iter().zip(seconds) {
        if let Some(filter) = filter.as_mut() {
            match filter_verdict(filter(first, second), range) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(error) => return error,
            }
        }
        if let Some(error) = fold.transform(transform(first, second), first, range) {
            return error;
        }
    }
    fold.finish()
}

/// `transformList`: the transform of each pair the filter keeps, in order.
pub fn cel_transform_list(
    pairs: (&[CelValue], &[CelValue]),
    transform: &mut ComprehensionPairBody<'_>,
    filter: Option<&mut ComprehensionPairBody<'_>>,
    range: Option<SourceRange>,
) -> CelValue {
    transform_pairs(ComprehensionMacro::Map, pairs, transform, filter, range)
}

/// `transformMap`: each kept index or key, to the transform of its pair, in order.
pub fn cel_transform_map(
    pairs: (&[CelValue], &[CelValue]),
    transform: &mut ComprehensionPairBody<'_>,
    filter: Option<&mut ComprehensionPairBody<'_>>,
    range: Option<SourceRange>,
) -> CelValue {
    transform_pairs(ComprehensionMacro::TransformMap, pairs, transform, filter, range)
}

/// `transformMapEntry`: every entry of the map the transform answers for each kept pair, in
/// order. A key two entries share — by map-key identity, so `1` and `1u` are one key — is the
/// `duplicate_map_key` error, and an answer that is not a map is `no_matching_overload`.
pub fn cel_transform_map_entry(
    pairs: (&[CelValue], &[CelValue]),
    transform: &mut ComprehensionPairBody<'_>,
    filter: Option<&mut ComprehensionPairBody<'_>>,
    range: Option<SourceRange>,
) -> CelValue {
    transform_pairs(ComprehensionMacro::TransformMapEntry, pairs, transform, filter, range)
}
