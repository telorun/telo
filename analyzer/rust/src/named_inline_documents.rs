//! The named inline declarations of a library's documents, as documents of their own: what a
//! consumer's analysis holds of the library is found by name among documents, and one written at
//! another's slot is found as any other. One written beneath a choice is a document chosen by that
//! choice. Mirrors `../../nodejs/src/named-inline-documents.ts`; which records are declarations at a
//! slot is inline normalization's to say, asked of the holder read along the branches on the way.
//!
//! Node tells the declaration in its holder from the document by object identity; here each is
//! marked where it is written, under a `metadata` key no document of the library holds, until its
//! holder is selected ([`with_references_to`], [`without_marks`]). A name written in a holder inline normalization
//! leaves whole is handed back with why ([`UnreadInlines`]), never read as undeclared.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};
use telo_templating::{expansion_tag_of, is_tagged_sentinel, make_tagged_sentinel, REF_ENGINE};

use crate::assemble_analyzed_set::HolderUnread;
use crate::normalize_inline_resources::{normalize_inline_resources, value_at, value_at_mut, written_inline_name, Location, NormalizeScope, NormalizedResources};
use crate::resolved_reference::is_inline_declaration;
use crate::schema_reference::{PathId, SharedPaths};
use crate::scope_declarations::keys_under;
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::types::kind_of;
use crate::value_schema_walk::PathSegment;

/// What the `metadata` key marking a named inline declaration in its holder with its index starts
/// with ([`free_mark`]).
const INLINE_MARK: &str = "xTeloNamedInline";

/// The names whose declaring holder is left whole, each with why.
pub type UnreadInlines = Vec<(String, HolderUnread)>;

/// The named inline declarations of a library's documents.
pub struct NamedInlineDocuments {
    /// The library's documents, each declaration of `documents` marked where it is written.
    pub written: Vec<Value>,
    /// The name each is declared under, and the document it reads as, by its mark.
    pub documents: Vec<(String, Value)>,
    /// The `metadata` key each is marked under.
    pub mark: String,
    pub unread: UnreadInlines,
}

/// A branch of a choice on the way to a value: where its choice is written, and the branch's keys
/// in it.
type Branch = (PathId, Vec<String>);

struct Candidate {
    /// Its keys in its document, every choice on the way transparent.
    keys: PathId,
    /// Its keys as written, each branch's included.
    written: PathId,
    branches: PathId,
}

#[derive(Default)]
struct Paths {
    keys: SharedPaths<PathSegment>,
    written: SharedPaths<PathSegment>,
    branches: SharedPaths<Branch>,
}

fn key(name: &str) -> PathSegment {
    PathSegment::Key(name.to_string())
}

/// Every named inline declaration of `manifests` its module declares.
pub fn named_inline_documents(manifests: Vec<Value>, scope: &NormalizeScope) -> NamedInlineDocuments {
    let mut out = NamedInlineDocuments { written: manifests, documents: Vec::new(), mark: String::new(), unread: Vec::new() };
    for root in 0..out.written.len() {
        let holder = &out.written[root];
        if is_kind_document_or_import(holder) || kind_of(holder).is_some_and(is_module_document) {
            continue;
        }
        let mut paths = Paths::default();
        let candidates = candidates_of(holder, &mut paths);
        let mut read: HashMap<PathId, Declared> = HashMap::new();
        let mut declared: Vec<(Candidate, String)> = Vec::new();
        for candidate in candidates {
            let along = read.entry(candidate.branches).or_insert_with(|| declared_along(holder, candidate.branches, &mut paths, scope));
            let keys = paths.keys.segments(candidate.keys);
            let at = Location { root, keys: paths.written.segments(candidate.written) };
            let Some(name) = value_at(&out.written, &at).and_then(written_inline_name) else { continue };
            if along.places.contains(&keys) {
                declared.push((candidate, name.to_string()));
            } else if let Some((_, why)) = along.unread.iter().find(|(above, _)| keys.len() > above.len() && keys_under(&keys, above)) {
                out.unread.push((name.to_string(), why.clone()));
            }
        }
        // Marked before any is read as a document, which holds those written beneath it.
        if out.mark.is_empty() && !declared.is_empty() {
            out.mark = free_mark(&out.written);
        }
        let first = out.documents.len();
        for (index, (candidate, _)) in declared.iter().enumerate() {
            let at = Location { root, keys: paths.written.segments(candidate.written) };
            if let Some(Value::Object(metadata)) = value_at_mut(&mut out.written, &at).and_then(|inline| inline.get_mut("metadata")) {
                metadata.insert(out.mark.clone(), Value::from(first + index));
            }
        }
        for (candidate, name) in declared {
            let document = document_of(&out.written[root], &candidate, &name, &paths, &out.mark);
            out.documents.push((name, document));
        }
    }
    out
}

/// [`INLINE_MARK`], extended until no `metadata` of `manifests` holds it: an author's own key of that
/// name is data.
fn free_mark(manifests: &[Value]) -> String {
    let mut held: HashSet<&str> = HashSet::new();
    let mut pending: Vec<&Value> = manifests.iter().collect();
    while let Some(value) = pending.pop() {
        match value {
            Value::Array(items) => pending.extend(items),
            Value::Object(map) => {
                let metadata = map.get("metadata").and_then(Value::as_object).into_iter().flatten();
                held.extend(metadata.map(|(key, _)| key.as_str()).filter(|key| key.starts_with(INLINE_MARK)));
                pending.extend(map.values());
            }
            _ => {}
        }
    }
    let mut mark = INLINE_MARK.to_string();
    while held.contains(mark.as_str()) {
        mark.push('_');
    }
    mark
}

/// Every object of `holder` that may be a declaration its author named, by its shape alone, in
/// written order.
fn candidates_of(holder: &Value, paths: &mut Paths) -> Vec<Candidate> {
    let mut out = Vec::new();
    let mut pending: Vec<(&Value, Candidate)> = vec![(holder, Candidate { keys: PathId::ROOT, written: PathId::ROOT, branches: PathId::ROOT })];
    while let Some((value, at)) = pending.pop() {
        let beneath = pending.len();
        let Candidate { keys, written, branches } = at;
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    let segment = PathSegment::Index(index);
                    pending.push((item, Candidate { keys: paths.keys.extend(keys, segment.clone()), written: paths.written.extend(written, segment), branches }));
                }
            }
            Value::Object(_) if is_tagged_sentinel(value) => {}
            Value::Object(_) if expansion_tag_of(value).is_some() => {
                for branch in branches_of(value) {
                    let taken = branch.iter().fold(written, |at, segment| paths.written.extend(at, key(segment)));
                    let node = branch.iter().try_fold(value, |node, segment| node.get(segment)).unwrap_or(&Value::Null);
                    pending.push((node, Candidate { keys, written: taken, branches: paths.branches.extend(branches, (written, branch)) }));
                }
            }
            Value::Object(map) => {
                for (name, field) in map {
                    if !(keys.is_root() && matches!(name.as_str(), "kind" | "metadata")) {
                        pending.push((field, Candidate { keys: paths.keys.extend(keys, key(name)), written: paths.written.extend(written, key(name)), branches }));
                    }
                }
                if !keys.is_root() && is_inline_declaration(value) && written_inline_name(value).is_some() {
                    out.push(at);
                }
            }
            _ => {}
        }
        pending[beneath..].reverse();
    }
    out
}

/// Where each branch of a choice is written in it; none for a repeat, which no library document
/// holds outside a template body.
fn branches_of(choice: &Value) -> Vec<Vec<String>> {
    let written = |name: &&str| choice.get(*name).is_some();
    match expansion_tag_of(choice) {
        Some("if") => ["then", "else"].into_iter().filter(written).map(|name| vec![name.to_string()]).collect(),
        Some("switch") => {
            let cases = choice.get("cases").and_then(Value::as_object).into_iter().flat_map(|cases| cases.keys());
            let cases = cases.map(|case| vec!["cases".to_string(), case.clone()]);
            cases.chain(["default"].into_iter().filter(written).map(|name| vec![name.to_string()])).collect()
        }
        _ => Vec::new(),
    }
}

/// What a module declares of one reading of a holder.
struct Declared {
    /// The places a named inline declaration is drawn out of, to the module's top level.
    places: HashSet<Vec<PathSegment>>,
    /// The places of the declarations left whole, each with why.
    unread: Vec<(Vec<PathSegment>, HolderUnread)>,
}

/// The places of `holder`, read where `branches` are taken and every other choice at its first
/// branch, its module declares a named inline one at.
fn declared_along(holder: &Value, branches: PathId, paths: &mut Paths, scope: &NormalizeScope) -> Declared {
    let taken: HashMap<PathId, Vec<String>> = paths.branches.segments(branches).into_iter().collect();
    let mut projected = read_along(holder, &taken, &mut paths.written);
    if let (Value::Object(projected), Some(metadata)) = (&mut projected, holder.get("metadata")) {
        projected.insert("metadata".to_string(), metadata.clone());
    }
    let NormalizedResources { roots: set, places, unread: left, .. } = normalize_inline_resources(vec![projected], scope);
    let written: HashMap<&Location, &Vec<PathSegment>> = places.iter().map(|place| (&place.at, &place.written.keys)).collect();
    let named = |at: &Location| set[at.root].pointer("/metadata/xTeloOrigin/named") == Some(&Value::Bool(true));
    Declared {
        places: places.iter().filter(|place| place.at.keys.is_empty() && named(&place.at)).map(|place| place.written.keys.clone()).collect(),
        unread: left.into_iter().map(|holder| (written.get(&holder.at).map(|keys| keys.to_vec()).unwrap_or_default(), holder.why)).collect(),
    }
}

/// `holder` with each choice replaced by its branch in `taken`, else its first; one giving none
/// leaves its key out, and an item no branch gives keeps its place.
fn read_along(holder: &Value, taken: &HashMap<PathId, Vec<String>>, paths: &mut SharedPaths<PathSegment>) -> Value {
    let settle = |value: &mut Value, mut at: PathId, paths: &mut SharedPaths<PathSegment>| -> Option<PathId> {
        while expansion_tag_of(value).is_some() {
            for segment in taken.get(&at).cloned().or_else(|| branches_of(value).into_iter().next())? {
                let branch = value.get_mut(&segment)?.take();
                *value = branch;
                at = paths.extend(at, key(&segment));
            }
        }
        Some(at)
    };
    let mut root = holder.clone();
    let Some(at) = settle(&mut root, PathId::ROOT, paths) else { return Value::Object(Map::new()) };
    let mut pending: Vec<(&mut Value, PathId)> = vec![(&mut root, at)];
    while let Some((value, at)) = pending.pop() {
        if is_tagged_sentinel(value) {
            continue;
        }
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter_mut().enumerate() {
                    let beneath = paths.extend(at, PathSegment::Index(index));
                    match settle(item, beneath, paths) {
                        Some(beneath) => pending.push((item, beneath)),
                        None => *item = Value::Object(Map::new()),
                    }
                }
            }
            Value::Object(map) => {
                let mut settled: Vec<PathId> = Vec::with_capacity(map.len());
                map.retain(|name, field| {
                    let beneath = paths.extend(at, key(name));
                    settle(field, beneath, paths).map(|at| settled.push(at)).is_some()
                });
                pending.extend(map.values_mut().zip(settled));
            }
            _ => {}
        }
    }
    root
}

/// The document `candidate` of `holder` reads as: declared where its holder is, and chosen by each
/// choice on the way to it.
fn document_of(holder: &Value, candidate: &Candidate, name: &str, paths: &Paths, mark: &str) -> Value {
    let at = |path: PathId| value_at(std::slice::from_ref(holder), &Location { root: 0, keys: paths.written.segments(path) });
    let mut document = at(candidate.written).cloned().unwrap_or_default();
    let mut metadata = document.get_mut("metadata").and_then(Value::as_object_mut).map(std::mem::take).unwrap_or_default();
    metadata.shift_remove(mark);
    metadata.insert("name".to_string(), Value::String(name.to_string()));
    for stamp in ["module", "source"] {
        match holder.pointer(&format!("/metadata/{stamp}")) {
            Some(value) => drop(metadata.insert(stamp.to_string(), value.clone())),
            None => drop(metadata.shift_remove(stamp)),
        }
    }
    let branches = paths.branches.segments(candidate.branches);
    if let (false, Value::Object(declared)) = (branches.is_empty(), &mut document) {
        declared.shift_remove("metadata");
    }
    for (choice, branch) in branches.into_iter().rev() {
        // Its tag and its condition.
        let mut chosen = Map::new();
        for (key, condition) in at(choice).and_then(Value::as_object).into_iter().flatten() {
            if !["then", "else", "cases", "default", "metadata"].contains(&key.as_str()) {
                chosen.insert(key.clone(), condition.clone());
            }
        }
        let mut value = document;
        for segment in branch.into_iter().rev() {
            value = Value::Object(Map::from_iter([(segment, value)]));
        }
        chosen.extend(value.as_object_mut().map(std::mem::take).into_iter().flatten());
        document = Value::Object(chosen);
    }
    if let Value::Object(document) = &mut document {
        document.insert("metadata".to_string(), Value::Object(metadata));
    }
    document
}

/// Every declaration of `manifest` marked under `key` in place of which `referenced` answers for its mark, as a
/// `!ref` to the name answered; the others left where they are, unmarked.
pub fn with_references_to(manifest: &mut Value, key: &str, referenced: &dyn Fn(usize) -> Option<String>) {
    let mut pending = vec![manifest];
    while let Some(value) = pending.pop() {
        if is_tagged_sentinel(value) {
            continue;
        }
        let mark = value.get_mut("metadata").and_then(Value::as_object_mut).and_then(|metadata| metadata.shift_remove(key));
        if let Some(name) = mark.and_then(|mark| mark.as_u64()).and_then(|mark| referenced(mark as usize)) {
            *value = make_tagged_sentinel(REF_ENGINE, &name);
            continue;
        }
        match value {
            Value::Array(items) => pending.extend(items),
            Value::Object(map) => pending.extend(map.values_mut()),
            _ => {}
        }
    }
}

/// `manifest`, no declaration of it marked under `key`.
pub fn without_marks(mut manifest: Value, key: &str) -> Value {
    with_references_to(&mut manifest, key, &|_| None);
    manifest
}
