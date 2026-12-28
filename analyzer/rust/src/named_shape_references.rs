//! References to named shapes, each judged where it is written: a `telo://` or written canonical
//! `$ref` in a schema-bearing field of any declaration, a `!ref` in a named shape's `schema`, and a
//! kind's or an instance's contract or signature naming a type. A PARTIAL twin of
//! `../../nodejs/src/named-shape-references.ts`: a set is never canonicalized here, so a `$ref` is
//! always read as written and its minted form has no reader, and neither has `shapesNamedIn`.
//!
//! Diagnostics, by the form written:
//!  - SCHEMA_TYPE_REF_UNKNOWN_ALIAS — a `$ref` whose authority is neither `Self` nor an import;
//!  - SCHEMA_TYPE_REF_UNRESOLVED — a `$ref` naming a type its module does not declare, or a `!ref`
//!    in a named shape's `schema` naming nothing;
//!  - SCHEMA_TYPE_REF_AMBIGUOUS — a written canonical id whose name two or more modules carry;
//!  - REFERENCE_KIND_MISMATCH — a reference naming a declaration that is no named shape;
//!  - CONTRACT_TYPE_NOT_FOUND — a contract or a signature naming a type nothing in scope declares.
//!
//! A reference this analysis does not read, and a name a declaration it does not read may declare,
//! are handed back with why ([`SiteUnread`]), never reported.

use std::collections::HashSet;
use std::rc::Rc;

use serde_json::Value;
use telo_templating::ref_sentinel_source;
use telorun_sdk_core::manifest_path::concrete_path_of;
use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id, parse_telo_type_ref};

use crate::alias_resolver::AliasResolver;
use crate::analysis_families::in_family;
use crate::assemble_analyzed_set::SiteReferenceUnread;
use crate::callable_signature::{instance_declares_signature, is_callable_kind};
use crate::cel_environment_document::is_cel_environment_doc;
use crate::choice_expansion::is_stand_in_declaration;
use crate::configured_named_shapes::TYPE_ROLE;
use crate::declaration_requests::{DeclarationRequests, ListRequestOptions, ListRequests};
use crate::definition_reference_reach::ReachUnread;
use crate::entry_ownership::is_entry_owned;
use crate::extends_resolution::kind_role;
use crate::kind_declaration::{ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_spelling::{printed_kind_for, printed_module_name};
use crate::library_declarations::LibraryDeclarations;
use crate::manifest_schemas::{DATA_KEYWORDS, NAME_MAP_KEYWORDS};
use crate::module_alias_scope::{definition_in_scope, module_alias_scope};
use crate::module_identity::module_identity_of_document;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use crate::quoted_place::with_quoted_path;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::reference_site_diagnostics::{error_at, resource_label, ReferenceSiteScope, SiteUnread, SiteVerdict};
use crate::resolved_reference::{is_resolved_reference, reference_binding_of};
use crate::schema_reference::{schema_reference_parts, PathId, SharedPaths};
use crate::scoped_name_resolver::{reference_lookup, scope_read_at, ReferenceLookup, ReferenceName};
use crate::sources::source_failure::location_of;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};
use crate::validate_references::ReferenceFindings;
use crate::value_schema_walk::PathSegment;
use crate::written_schema_id::{WrittenModuleAnswer, WrittenModuleCandidate};

/// A callable's signature is schema-bearing too: `params[].schema` and `returns.schema` hold the
/// same node an `inputType:` does.
const SCHEMA_FIELDS: [&str; 5] = ["schema", "inputType", "outputType", "params", "returns"];
const CONTRACT_FIELDS: [&str; 2] = ["inputType", "outputType"];

/// How a named shape is referenced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    /// A `$ref` written `telo://<Alias>/<Type>`.
    SchemaRef,
    /// A `$ref` written as a canonical id, `telo:<Name>/<Type>`.
    WrittenId,
    /// A `!ref` in a named shape's schema.
    ShapeRef,
    /// A `!ref` in a kind's contract.
    ContractRef,
    /// A `!ref` in the signature of a kind, or of an instance whose callable kind declares it.
    SignatureRef,
    /// A contract root naming a type.
    ContractName,
}

/// One reference to a named shape, as written.
struct Site<'v> {
    keys: Vec<PathSegment>,
    form: Form,
    value: &'v Value,
}

type Scope<'s, 'a, 'd> = &'s ReferenceSiteScope<'a, 'd>;

fn is_kind_document(m: &Value) -> bool {
    matches!(kind_of(m), Some(DEFINITION_KIND | ABSTRACT_KIND))
}

fn module_of(m: &Value) -> Option<&str> {
    m.pointer("/metadata/module").and_then(Value::as_str)
}

/// Whether `m`'s kind is a named shape's.
fn declares_shape(m: &Value, scope: Scope) -> bool {
    let Some(kind) = kind_of(m) else { return false };
    let definition = definition_in_scope(scope.registry, kind, module_of(m), scope.aliases, scope.aliases_by_module);
    kind_role(definition, &|kind| scope.registry.resolve(kind)).as_deref() == Some(TYPE_ROLE)
}

/// Every value beneath `root`, itself first, `visit` answering whether to read what it holds; a
/// place's keys start with `at`.
fn walk_values<'v>(root: &'v Value, at: &[PathSegment], visit: &mut dyn FnMut(&'v Value, &dyn Fn() -> Vec<PathSegment>) -> bool) {
    let mut paths: SharedPaths<PathSegment> = SharedPaths::default();
    let mut pending: Vec<(PathId, &Value)> = vec![(PathId::ROOT, root)];
    while let Some((path, value)) = pending.pop() {
        if !visit(value, &|| at.iter().cloned().chain(paths.segments(path)).collect()) {
            continue;
        }
        match value {
            Value::Array(items) => pending.extend(items.iter().enumerate().map(|(index, item)| (paths.extend(path, PathSegment::Index(index)), item))),
            Value::Object(map) => pending.extend(map.iter().map(|(key, item)| (paths.extend(path, PathSegment::Key(key.clone())), item))),
            _ => {}
        }
    }
}

/// Every `$ref` beneath `value` naming a shape by authority or by a written canonical id. One
/// beside a resolved reference is the resolution's, judged as the reference.
fn schema_refs<'v>(value: &'v Value, at: &[PathSegment], out: &mut Vec<Site<'v>>) {
    walk_values(value, at, &mut |node, keys| {
        let written = node.get("$ref").filter(|written| written.is_string() && !is_resolved_reference(node));
        let shape = written.and_then(Value::as_str).and_then(|reference| schema_reference_parts(reference).shape);
        let form = shape.and_then(|shape| match parse_telo_type_ref(shape) {
            Some(_) => Some(Form::SchemaRef),
            None => parse_canonical_type_schema_id(shape).map(|_| Form::WrittenId),
        });
        if let (Some(form), Some(value)) = (form, written) {
            let mut keys = keys();
            keys.push(PathSegment::Key("$ref".to_string()));
            out.push(Site { keys, form, value });
        }
        true
    });
}

/// Every `!ref` beneath `value`, written or resolved.
fn references<'v>(value: &'v Value, at: &[PathSegment], form: Form, out: &mut Vec<Site<'v>>) {
    walk_values(value, at, &mut |node, keys| {
        if ref_sentinel_source(node).is_none() && !is_resolved_reference(node) {
            return true;
        }
        out.push(Site { keys: keys(), form, value: node });
        false
    });
}

fn key(name: &str) -> PathSegment {
    PathSegment::Key(name.to_string())
}

/// The references to named shapes `m` writes.
fn sites_of<'v>(m: &'v Value, scope: Scope) -> Vec<Site<'v>> {
    let mut out = Vec::new();
    let fields = SCHEMA_FIELDS.into_iter().chain(is_cel_environment_doc(m).then_some("context"));
    for field in fields {
        m.get(field).into_iter().for_each(|value| schema_refs(value, &[key(field)], &mut out));
    }
    if kind_of(m).is_some_and(is_module_document) {
        for block in ["variables", "secrets"] {
            for (name, entry) in m.get(block).and_then(Value::as_object).into_iter().flatten() {
                schema_refs(entry, &[key(block), key(name)], &mut out);
            }
        }
    }
    if is_kind_document(m) {
        for field in CONTRACT_FIELDS {
            match m.get(field) {
                Some(value @ Value::String(_)) => out.push(Site { keys: vec![key(field)], form: Form::ContractName, value }),
                Some(value) => references(value, &[key(field)], Form::ContractRef, &mut out),
                None => {}
            }
        }
        signature_references(m, |_| true, &mut out);
        return out;
    }
    if let Some(schema) = m.get("schema").filter(|_| declares_shape(m, scope)) {
        references(schema, &[key("schema")], Form::ShapeRef, &mut out);
    }
    let Some(kind) = kind_of(m) else { return out };
    let Some(definition) = definition_in_scope(scope.registry, kind, module_of(m), scope.aliases, scope.aliases_by_module) else { return out };
    // An instance's contract root is a reference slot of its own: what is judged here is the type it
    // names, once a resolution answered it.
    for field in CONTRACT_FIELDS {
        if let Some(value) = m.get(field).filter(|value| value.is_string() || is_resolved_reference(value)) {
            out.push(Site { keys: vec![key(field)], form: Form::ContractName, value });
        }
    }
    if ["params", "returns"].iter().any(|half| m.get(half).is_some()) && is_callable_kind(Some(definition), &|kind| scope.registry.resolve(kind)) {
        signature_references(m, |half| instance_declares_signature(definition, scope.registry, half), &mut out);
    }
    out
}

/// The shapes a callable signature names, at any depth of each `schema` of the halves `declares`
/// says are one.
fn signature_references<'v>(m: &'v Value, declares: impl Fn(&str) -> bool, out: &mut Vec<Site<'v>>) {
    if let Some(Value::Array(params)) = m.get("params").filter(|_| declares("params")) {
        for (index, schema) in params.iter().enumerate().filter_map(|(index, param)| Some((index, param.get("schema")?))) {
            references(schema, &[key("params"), PathSegment::Index(index), key("schema")], Form::SignatureRef, out);
        }
    }
    if let Some(schema) = m.get("returns").filter(|_| declares("returns")).and_then(|returns| returns.get("schema")) {
        references(schema, &[key("returns"), key("schema")], Form::SignatureRef, out);
    }
}

/// Whether `keys` (from the document root) names a schema node: one beneath no data keyword and no
/// annotation, where a `!ref` is a reference to a shape.
fn at_schema_position(keys: &[PathSegment]) -> bool {
    keys.windows(2).all(|pair| {
        let PathSegment::Key(key) = &pair[1] else { return true };
        let named = matches!(&pair[0], PathSegment::Key(above) if NAME_MAP_KEYWORDS.contains(&above.as_str()));
        named || !(DATA_KEYWORDS.contains(&key.as_str()) || key.starts_with("x-"))
    })
}

/// A written canonical id whose module name the written-id rule answers with two or more modules.
fn ambiguous_module_message(label: &str, reference: &str, name: &str, type_name: &str, candidates: &[WrittenModuleCandidate]) -> String {
    let sources: Vec<String> =
        candidates.iter().map(|each| format!("'{}'", each.source.as_deref().map_or_else(|| printed_module_name(&each.identity), location_of))).collect();
    let listed = match sources.split_last() {
        Some((last, before)) => format!("{} and {last}", before.join(", ")),
        None => String::new(),
    };
    format!(
        "{label}: schema $ref '{reference}' names the module '{name}', and {} modules carry that name: {listed}. Write `telo://<Alias>/{type_name}` through the import of the one you mean.",
        candidates.len()
    )
}

/// What the sites are judged against.
struct Judge<'s, 'a, 'd> {
    scope: Scope<'s, 'a, 'd>,
    requests: &'s dyn DeclarationRequests<'a>,
    libraries: &'s LibraryDeclarations<'s>,
    shapes: &'s NamedShapeReader<'s, 's, 'd>,
}

/// The declaration a reference names: one of the set, or an imported library's own.
enum Referent<'a> {
    Held(&'a Value),
    Library(Rc<Value>),
}

impl Referent<'_> {
    fn manifest(&self) -> &Value {
        match self {
            Referent::Held(manifest) => manifest,
            Referent::Library(manifest) => manifest,
        }
    }
}

impl<'a> Judge<'_, 'a, '_> {
    /// The module-level declaration of `name` by `module`, an imported library's own included;
    /// unread where it misses and what is not read of the module may declare it.
    fn in_module(&self, name: &str, module: &str) -> Result<Option<Referent<'a>>, SiteUnread> {
        let held = self.requests.names().in_module(name, Some(module), None).map(Referent::Held);
        match held.or_else(|| self.libraries.declaration(module, name).map(Referent::Library)) {
            Some(found) => Ok(Some(read(found)?)),
            None => match self.shapes.answer(&canonical_type_schema_id(module, name)) {
                ShapeAnswer::NotRead(why) => Err(SiteUnread::Reach(ReachUnread::Shape(why))),
                ShapeAnswer::Present(_) | ShapeAnswer::Absent => self.scope.unread_inline(module, name).map(|()| None),
            },
        }
    }

    /// The declaration the shape reference `value` of `m`, naming `name`, names.
    fn referent(&self, m: &Value, value: &Value, name: &ReferenceName, module_scope: &AliasResolver) -> Result<Option<Referent<'a>>, SiteUnread> {
        let within = scope_read_at(m, None, self.scope.members);
        let declaring = |alias: &str| module_scope.declaring_module(alias, name.name).map(str::to_string);
        let lookup = reference_lookup(name, module_identity_of_document(m), &declaring, within.as_ref(), Some(value));
        let (name, module, within) = match &lookup {
            None => return Ok(None),
            Some(ReferenceLookup::Imported { name, module, .. }) => return self.in_module(name, module),
            Some(ReferenceLookup::Bound { name, module, within: None, .. }) => return module.map_or(Ok(None), |module| self.in_module(name, module)),
            Some(ReferenceLookup::Bound { name, module, within, .. }) => (name, module, within),
            Some(ReferenceLookup::Scoped { name, from_module, within }) => (name, from_module, within),
        };
        match self.requests.names().resolve(name, *module, *within, None) {
            Some(found) => read(Referent::Held(found)).map(Some),
            // A name no module of the analysis's own declares is read among every declaration held.
            None => self.scope.undrawn_anywhere(name).map_or(Ok(None), |why| Err(SiteUnread::UndrawnNames(why.clone()))),
        }
    }

    /// What `site` of `m` refuses.
    fn findings(&self, m: &Value, site: &Site) -> SiteVerdict {
        let Site { keys, form, value } = site;
        let path = concrete_path_of(keys);
        let label = resource_label(m);
        let found = |code: &str, message: String| Ok(vec![error_at(m, &path, code, message)]);
        let quoted = |code: &str, message: String| Ok(vec![with_quoted_path(error_at(m, &path, code, message), &path)]);
        let module_scope = module_alias_scope(module_of(m), self.scope.aliases, self.scope.aliases_by_module);
        self.scope.read_reference(m, keys, value)?;
        let text = value.as_str().unwrap_or_default();
        let shape = schema_reference_parts(text).shape.unwrap_or_default();
        match form {
            Form::WrittenId => {
                let Some((name, type_name)) = parse_canonical_type_schema_id(shape) else { return Ok(Vec::new()) };
                match module_scope.written_module(name) {
                    Some(WrittenModuleAnswer::Ambiguous(candidates)) => {
                        found("SCHEMA_TYPE_REF_AMBIGUOUS", ambiguous_module_message(&label, text, name, type_name, &candidates))
                    }
                    _ => Ok(Vec::new()),
                }
            }
            Form::SchemaRef => {
                let Some((authority, type_name)) = parse_telo_type_ref(shape) else { return Ok(Vec::new()) };
                let module = if authority == "Self" { module_identity_of_document(m) } else { module_scope.declaring_module(authority, type_name) };
                let Some(module) = module else {
                    return found(
                        "SCHEMA_TYPE_REF_UNKNOWN_ALIAS",
                        format!("{label}: schema $ref '{text}' — '{authority}' is not 'Self' or a Telo.Import in this module. Declare the import or correct the authority."),
                    );
                };
                if self.scope.registry.claims_schema_id(&canonical_type_schema_id(module, type_name))
                    || self.in_module(type_name, module)?.is_some_and(|declared| declares_shape(declared.manifest(), self.scope))
                {
                    return Ok(Vec::new());
                }
                let module = printed_module_name(module);
                found("SCHEMA_TYPE_REF_UNRESOLVED", format!("{label}: schema $ref '{text}' resolves to module '{module}', which declares no Telo.Type named '{type_name}'."))
            }
            Form::ContractName => {
                let named = value.as_str().or_else(|| value.get("name").and_then(Value::as_str)).unwrap_or_default();
                let binding = reference_binding_of(value);
                let name = ReferenceName { name: named, alias: value.get("alias").and_then(Value::as_str), bound: binding.as_ref() };
                match self.referent(m, value, &name, module_scope)? {
                    Some(target) if !is_kind_document(m) || declares_shape(target.manifest(), self.scope) => Ok(Vec::new()),
                    Some(target) => found("REFERENCE_KIND_MISMATCH", not_shape_message(&label, &path, named, target.manifest(), m)),
                    None => found(
                        "CONTRACT_TYPE_NOT_FOUND",
                        format!("{label}: `{path}` names the type '{named}', which is not declared in scope. The contract cannot be enforced, so every call through it would fail at dispatch. Declare a `Telo.JsonSchema` with that name, or inline the shape."),
                    ),
                }
            }
            Form::ShapeRef | Form::ContractRef | Form::SignatureRef => {
                let parsed = ref_sentinel_target(value);
                let binding = reference_binding_of(value);
                let (name, alias) = match &parsed {
                    Some(parsed) => (parsed.name.as_str(), parsed.alias.as_deref()),
                    None => (value.get("name").and_then(Value::as_str).unwrap_or_default(), value.get("alias").and_then(Value::as_str)),
                };
                let source = match (ref_sentinel_source(value), alias.filter(|_| binding.is_none())) {
                    (Some(source), _) => source.to_string(),
                    (None, Some(alias)) => format!("{alias}.{name}"),
                    (None, None) => name.to_string(),
                };
                if let Some(target) = self.referent(m, value, &ReferenceName { name, alias, bound: binding.as_ref() }, module_scope)? {
                    let target = target.manifest();
                    if declares_shape(target, self.scope) || (*form == Form::ShapeRef && !at_schema_position(keys)) {
                        return Ok(Vec::new());
                    }
                    let message = not_shape_message(&label, &path, &source, target, m);
                    return if *form == Form::ContractRef { found("REFERENCE_KIND_MISMATCH", message) } else { quoted("REFERENCE_KIND_MISMATCH", message) };
                }
                match form {
                    Form::SignatureRef => quoted(
                        "CONTRACT_TYPE_NOT_FOUND",
                        format!("'{path}' names the shape '{source}' with `!ref`, and nothing by that name is declared in scope — a `Telo.JsonSchema` of this module, or one an import lists in its `exports.resources`. A shape that resolves to nothing constrains nothing, so every argument would pass. Declare the shape, or correct the name."),
                    ),
                    Form::ShapeRef => found(
                        "SCHEMA_TYPE_REF_UNRESOLVED",
                        format!("{label}: '{path}' names the type '{source}' with `!ref`, and nothing by that name is declared in scope, so nothing beneath it is validated. Declare a `Telo.JsonSchema` with that name, or correct the reference."),
                    ),
                    _ => found(
                        "CONTRACT_TYPE_NOT_FOUND",
                        format!("{label}: '{path}' names the type '{source}' with `!ref`, and nothing by that name is declared in scope. The contract cannot be enforced, so every call through it would fail at dispatch. Declare a `Telo.JsonSchema` with that name, or correct the reference."),
                    ),
                }
            }
        }
    }
}

/// `found`, unless a choice nothing decides stands behind it: its kind says nothing (3e-19).
fn read(found: Referent) -> Result<Referent, SiteUnread> {
    let manifest = found.manifest();
    match is_stand_in_declaration(manifest) || kind_of(manifest).is_none() {
        true => Err(SiteUnread::Reference(SiteReferenceUnread::ChosenExport)),
        false => Ok(found),
    }
}

/// A contract, signature or named shape of `reader` naming a declaration that is no named shape.
fn not_shape_message(label: &str, at: &str, source: &str, found: &Value, reader: &Value) -> String {
    let kind = printed_kind_for(module_of(reader), kind_of(found).unwrap_or_default(), module_of(found));
    format!("{label}: '{at}' names '{source}', a {kind}, which is not a named shape, so it constrains nothing. Reference a `Telo.JsonSchema` or another named shape, or write the schema inline.")
}

/// Every reference to a named shape the entry's own declarations write.
pub fn named_shape_reference_findings<'d>(
    scope: &ReferenceSiteScope<'_, 'd>,
    libraries: &LibraryDeclarations,
    shapes: &NamedShapeReader<'_, '_, 'd>,
    root_modules: &HashSet<String>,
) -> ReferenceFindings {
    let declarations: Vec<&Value> = scope.set.declarations().into_iter().map(|declaration| declaration.manifest).collect();
    let requests = ListRequests::new(declarations.iter().copied(), scope.members, ListRequestOptions::default());
    let judge = Judge { scope, requests: &requests, libraries, shapes };
    let mut found = ReferenceFindings::default();
    for m in declarations.into_iter().filter(|m| name_of(m).is_some_and(|name| !name.is_empty()) && is_entry_owned(module_of(m), root_modules)) {
        for site in sites_of(m, scope) {
            found.record(m, &concrete_path_of(&site.keys), judge.findings(m, &site));
        }
    }
    found.diagnostics = in_family("namedShapeReferences", found.diagnostics);
    found
}
