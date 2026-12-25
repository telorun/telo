//! The `Telo.Import` documents a module declares as SCOPE MEMBERS — in an `x-telo-scope` array of
//! a top-level declaration, or of a member of one, at any depth — read over a loaded graph before
//! any registry exists, each holder's kind resolved through its module's own import edges (a
//! built-in `Telo.<Kind>` from the built-in vocabulary). Which fields are scopes is the kind's
//! schema's to say, never an array's shape. A PARTIAL twin of
//! `../../nodejs/src/scoped-imports.ts`: the instance path of a scoped import
//! (`scopedInstancePath`) has no reader here (3b-7c).

use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::expansion_tag_of;
use telorun_sdk_core::manifest_path::{concrete_path_of, ConcretePathKey};

use crate::builtins::builtin_definitions;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, kind_declaration_of, Definition, DEFINITION_KIND};
use crate::loaded_kind_scope::{kind_document_in, LoadedKindScope};
use crate::loaded_types::{LoadedModule, ScopeHolderStep, ScopedImportOption};
use crate::loader_expansion_refusals::{import_field_refusals, is_import_document, ImportFieldRefusal, IMPORT_FIELDS};
use crate::reexport_selection::ReexportReader;
use crate::requires_block::object_keys;
use crate::scope_declarations::is_scope_member;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, ResourceManifest};

/// One scoped `Telo.Import`, where it is written.
#[derive(Debug)]
pub struct ScopedImportSite {
    /// Its name — absent only for a refused member whose `metadata` is not written plainly.
    pub alias: Option<String>,
    /// Its `source`, when it is text.
    pub source: Option<String>,
    /// What the loader refuses at the member's own fields; a refused member is read no further.
    pub refusals: Vec<ImportFieldRefusal>,
    /// The holders from the top level down; the last holds the member.
    pub holders: Vec<ScopeHolderStep>,
    /// The top-level holder's kind, as written — the tag (`!if`) for a holder a whole-document
    /// choice declares.
    pub holder_kind: String,
    /// The top-level document holding it, by its index in the file.
    pub document: usize,
    /// Where it is written in that document, option keys included.
    pub place: Vec<ConcretePathKey>,
    /// Every option on the way to it, outermost first.
    pub options: Vec<ScopedImportOption>,
}

/// The member's place inside its top-level holder (`with[0]`, `with.then[0]`, `then.with[0]`).
pub fn scoped_member_path(place: &[ConcretePathKey]) -> String {
    concrete_path_of(place)
}

/// How many local `$ref`s are followed to a node.
const REF_LIMIT: usize = 16;

fn local<'s>(root: &'s Value, node: &'s Value) -> Option<&'s Value> {
    let mut node = node;
    for _ in 0..=REF_LIMIT {
        if !node.is_object() && !node.is_array() {
            return None;
        }
        match node.get("$ref").and_then(Value::as_str).and_then(|reference| reference.strip_prefix('#')).filter(|pointer| pointer.starts_with('/')) {
            Some(pointer) => node = root.pointer(pointer)?,
            None => return Some(node),
        }
    }
    None
}

/// The named top-level scope fields of a schema: a property of the root, or of a root variant,
/// carrying `x-telo-scope` directly or through a local `$ref`.
fn scope_fields_of_schema(schema: Option<&Value>) -> Vec<String> {
    let Some(root) = schema.filter(|schema| schema.is_object()) else { return Vec::new() };
    let annotated = |node: &Value| node.get("x-telo-scope").is_some_and(|scope| !scope.is_null());
    let variants = ["anyOf", "oneOf", "allOf"].into_iter().filter_map(|key| root.get(key).and_then(Value::as_array)).flatten();
    let mut out: Vec<String> = Vec::new();
    for object in std::iter::once(root).chain(variants).filter_map(|node| local(root, node)) {
        let Some(properties) = object.get("properties").and_then(Value::as_object) else { continue };
        for field in object_keys(properties) {
            let node = &properties[field];
            if (annotated(node) || local(root, node).is_some_and(annotated)) && !out.iter().any(|known| known == field) {
                out.push(field.to_string());
            }
        }
    }
    out
}

/// The scope fields of `kind` written in `module`, following a merge-form `extends`.
fn scope_fields_of<'g>(graph: LoadedKindScope<'g>, module: &'g LoadedModule, kind: &str, reexports: &mut ReexportReader<'g>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: Vec<*const Value> = Vec::new();
    let (mut module, mut kind) = (module, kind.to_string());
    loop {
        let definition: Definition = if let Some(name) = kind.strip_prefix("Telo.") {
            let Some(found) = builtin_definitions().iter().find(|each| each.kind() == DEFINITION_KIND && each.name() == Some(name)) else { return out };
            found.clone()
        } else {
            let Some(found) = kind_document_in(graph, module, &kind, &mut |library| reexports.of(library)) else { return out };
            let Some(definition) = kind_declaration_of(found.document) else { return out };
            module = found.module;
            definition
        };
        if seen.contains(&std::ptr::from_ref(definition.document())) {
            return out;
        }
        seen.push(definition.document());
        for field in scope_fields_of_schema(definition.schema()) {
            if !out.contains(&field) {
                out.push(field);
            }
        }
        match definition.extends() {
            Some(parent) if definition.document().get("base").is_none() => kind = parent.to_string(),
            _ => return out,
        }
    }
}

/// The branches a choice writes, each with its id and its keys in the tag.
fn branches_of(choice: &Value) -> Vec<(String, Vec<ConcretePathKey>, &Value)> {
    if expansion_tag_of(choice) == Some("if") {
        return ["then", "else"].into_iter().filter_map(|key| Some((key.to_string(), vec![key.into()], choice.get(key)?))).collect();
    }
    let mut out = Vec::new();
    if let Some(cases) = choice.get("cases").and_then(Value::as_object) {
        for key in object_keys(cases) {
            out.push((format!("case:{key}"), vec!["cases".into(), key.into()], &cases[key]));
        }
    }
    if let Some(default) = choice.get("default") {
        out.push(("default".to_string(), vec!["default".into()], default));
    }
    out
}

fn is_choice(value: &Value) -> bool {
    matches!(expansion_tag_of(value), Some("if" | "switch"))
}

/// Whether a document of `kind` declares scopes: never an import, a module or a kind document.
fn holds_scopes(document: &Value, kind: &str) -> bool {
    kind != IMPORT && !is_module_document(kind) && !is_kind_document(document)
}

/// Every scoped `Telo.Import` among `manifests`, the top-level documents of one file of `module`,
/// in document order — wherever a choice writes it: beneath a chosen holder, in a chosen scope
/// array, as a member chosen at a scope-member position, in every option at any depth.
/// `reexports` reads the libraries of `graph`.
pub fn scoped_imports_of<'g>(
    graph: LoadedKindScope<'g>,
    module: &'g LoadedModule,
    manifests: &[Option<ResourceManifest>],
    reexports: &mut ReexportReader<'g>,
) -> Vec<ScopedImportSite> {
    let mut walk = Walk { graph, module, reexports, fields: IndexMap::new(), document: 0, holder_kind: String::new(), out: Vec::new() };
    for (document, manifest) in manifests.iter().enumerate() {
        let Some(manifest) = manifest else { continue };
        walk.document = document;
        if is_choice(manifest) {
            if let Some(name) = name_of(manifest) {
                walk.holder_kind = format!("!{}", expansion_tag_of(manifest).unwrap_or_default());
                walk.chosen_document(manifest, name, &At::default());
            }
            continue;
        }
        let (Some(kind), Some(name)) = (kind_of(manifest), name_of(manifest)) else { continue };
        if holds_scopes(manifest, kind) {
            walk.holder_kind = kind.to_string();
            walk.declaration(manifest, kind, name, &[], &At::default());
        }
    }
    walk.out
}

/// A place in a document and the options on the way to it.
#[derive(Clone, Default)]
struct At {
    place: Vec<ConcretePathKey>,
    options: Vec<ScopedImportOption>,
}

impl At {
    fn key(&self, key: impl Into<ConcretePathKey>) -> At {
        let mut at = self.clone();
        at.place.push(key.into());
        at
    }

    /// The branch `branch` of the choice here, written at `keys` in it.
    fn branch(&self, branch: String, keys: Vec<ConcretePathKey>) -> At {
        let mut at = self.clone();
        at.options.push(ScopedImportOption { at: self.place.clone(), branch });
        at.place.extend(keys);
        at
    }
}

struct Walk<'w, 'g> {
    graph: LoadedKindScope<'g>,
    module: &'g LoadedModule,
    reexports: &'w mut ReexportReader<'g>,
    /// The scope fields of each kind met.
    fields: IndexMap<String, Rc<Vec<String>>>,
    document: usize,
    holder_kind: String,
    out: Vec<ScopedImportSite>,
}

impl Walk<'_, '_> {
    fn fields_of(&mut self, kind: &str) -> Rc<Vec<String>> {
        if let Some(known) = self.fields.get(kind) {
            return known.clone();
        }
        let fields = Rc::new(scope_fields_of(self.graph, self.module, kind, self.reexports));
        self.fields.insert(kind.to_string(), fields.clone());
        fields
    }

    /// A whole document behind a tag: each branch declares the holder it names.
    fn chosen_document(&mut self, value: &Value, name: &str, at: &At) {
        if is_choice(value) {
            for (branch, keys, value) in branches_of(value) {
                self.chosen_document(value, name, &at.branch(branch, keys));
            }
            return;
        }
        if let Some(kind) = kind_of(value).filter(|kind| holds_scopes(value, kind)) {
            self.declaration(value, kind, name, &[], at);
        }
    }

    /// The scopes of the declaration `holder` of `kind`, named `name`, written at `at`.
    fn declaration(&mut self, holder: &Value, kind: &str, name: &str, holders: &[ScopeHolderStep], at: &At) {
        for field in self.fields_of(kind).iter() {
            if let Some(value) = holder.get(field) {
                self.scope(value, holders, name, field, &at.key(field.as_str()));
            }
        }
    }

    /// The members of the scope `value` holds, written at `at`.
    fn scope(&mut self, value: &Value, holders: &[ScopeHolderStep], holder: &str, field: &str, at: &At) {
        if is_choice(value) {
            for (branch, keys, value) in branches_of(value) {
                self.scope(value, holders, holder, field, &at.branch(branch, keys));
            }
            return;
        }
        for (index, entry) in value.as_array().into_iter().flatten().enumerate() {
            let mut holders = holders.to_vec();
            holders.push(ScopeHolderStep { name: holder.to_string(), field: field.to_string(), index });
            self.member(entry, &holders, &at.key(index), None);
        }
    }

    /// One scope member written at `at`; `named` is the name the outermost tag gives a member a
    /// choice declares.
    fn member(&mut self, entry: &Value, holders: &[ScopeHolderStep], at: &At, named: Option<&str>) {
        if is_choice(entry) {
            let Some(name) = name_of(entry).or(named) else { return };
            for (branch, keys, value) in branches_of(entry) {
                self.member(value, holders, &at.branch(branch, keys), Some(name));
            }
            return;
        }
        if !entry.is_object() {
            return;
        }
        let name = named.or_else(|| name_of(entry));
        let refusals = if is_import_document(entry) { import_field_refusals(entry, name, &IMPORT_FIELDS) } else { Vec::new() };
        if refusals.is_empty() {
            let (Some(kind), Some(name)) = (kind_of(entry), name) else { return };
            if named.is_none() && !is_scope_member(entry) {
                return;
            }
            if kind != IMPORT {
                if holds_scopes(entry, kind) {
                    self.declaration(entry, kind, name, holders, at);
                }
                return;
            }
        }
        self.out.push(ScopedImportSite {
            alias: name.map(str::to_string),
            source: entry.get("source").and_then(Value::as_str).map(str::to_string),
            refusals,
            holders: holders.to_vec(),
            holder_kind: self.holder_kind.clone(),
            document: self.document,
            place: at.place.clone(),
            options: at.options.clone(),
        });
    }
}
