//! The named shapes one configuration holds, as that configuration holds them: each declaration
//! canonical in its declaring module, its `extends` parents folded, the imported libraries'
//! shapes beside. A PARTIAL twin of `../../nodejs/src/configured-named-shapes.ts`: the forward
//! views' lookup (`viewShapeLookup`) and `namedShapesAmong` have no reader, and a derived shape — a declaration
//! writing no schema whose kind's root synthesizes one — is not folded, there being no
//! synthesis reader here.

use std::borrow::Cow;
use std::collections::HashSet;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel};
use telorun_sdk_core::canonical_type_schema_id;

use crate::module_documents::{loaded_libraries, LoadedLibrary};
use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::role_of;
use crate::loaded_types::LoadedGraph;
use crate::named_shape_reading::holds_expansion;
use crate::module_alias_scope::{declaring_module_scope, definition_in_scope};
use crate::named_shape_extends::{FoldedNamedShapes, NamedShapeDeclaration};
use crate::resolve_schema_ref_kinds::with_canonical_annotation_kinds;
use crate::resolve_schema_type_refs::canonical_named_shape_schema;
use crate::types::{kind_of, name_of};
use crate::value_depth::{schema_nests_past_value_depth, WrittenLevel};

/// What reading the named shapes of one configuration needs of its scope.
pub struct ConfiguredShapeScope<'s, 'd> {
    pub defs: &'s DefinitionRegistry<'d>,
    pub aliases: &'s AliasResolver,
    pub aliases_by_module: &'s IndexMap<String, AliasResolver>,
    pub root_modules: &'s HashSet<String>,
}

/// A named shape's schema with every kind its annotations name canonical in `scope`, the declaring
/// module's, so a slot a shape declares compares like one a kind declares.
fn shape_schema_with_canonical_kinds<'s>(schema: &'s Value, scope: &AliasResolver) -> Cow<'s, Value> {
    with_canonical_annotation_kinds(schema, scope).map_or(Cow::Borrowed(schema), Cow::Owned)
}

/// The role that makes a kind's resources named shapes.
pub const TYPE_ROLE: &str = "Telo.Type";

/// The schema a shape declaration writes at its `schema:`, or the empty schema when that nests
/// past the depth a validation follows, counted from the declaration's root (`writtenShapeSchema`):
/// such a shape stays declared and says nothing of the values held to it, and the declaration's own
/// validation is the one report. A top-level declaration's was measured at load
/// (`shape_schema_depth_refusal`), so this is for one declared inside another.
pub(crate) fn written_shape_schema(schema: &Value) -> Cow<'_, Value> {
    if shape_schema_past_depth(schema) {
        Cow::Owned(Value::Object(Default::default()))
    } else {
        Cow::Borrowed(schema)
    }
}

/// Whether the schema a shape declaration writes at its `schema:` nests past the depth a validation
/// follows.
pub fn shape_schema_past_depth(schema: &Value) -> bool {
    schema_nests_past_value_depth(schema, WrittenLevel { landed: 2, written: 0 }, &[])
}

/// Whether `m`, declared in `module`, declares a named shape: a resource whose kind's
/// role is `Telo.Type`.
pub fn declares_named_shape(m: &Value, module: Option<&str>, scope: &ConfiguredShapeScope) -> bool {
    let Some(kind) = kind_of(m) else { return false };
    let definition = definition_in_scope(scope.defs, kind, module, scope.aliases, scope.aliases_by_module);
    role_of(definition, scope.defs).as_deref() == Some(TYPE_ROLE)
}

/// A declaration's named shape as one configuration holds it: its schema canonical in its
/// declaring module, `None` for a document that holds no schema.
pub fn configured_shape_declaration(m: &Value, module: &str, scope: &ConfiguredShapeScope) -> Option<NamedShapeDeclaration> {
    let name = name_of(m)?;
    let schema = m.get("schema").filter(|schema| schema.is_object() || schema.is_array())?;
    let schema = &*written_shape_schema(schema);
    let module_scope = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
    Some(NamedShapeDeclaration {
        module: module.to_string(),
        name: name.to_string(),
        extends: m.get("extends").cloned(),
        schema: canonical_named_shape_schema(&shape_schema_with_canonical_kinds(schema, module_scope), module, module_scope),
    })
}

/// The named shapes `declarations` hold — each already canonical — folded with `libraries`'
/// shapes beside, a declaration of an id winning over a library's.
pub fn configured_named_shapes<'d>(
    declarations: impl IntoIterator<Item = &'d NamedShapeDeclaration>,
    libraries: &'d [NamedShapeDeclaration],
) -> FoldedNamedShapes<'d> {
    FoldedNamedShapes::new(declarations.into_iter().chain(libraries))
}

/// Each imported library's own named shapes, read from its full documents, with what of them
/// one configuration does not read.
pub struct LibraryNamedShapes {
    pub shapes: Vec<NamedShapeDeclaration>,
    /// The ids whose declaration writes a choice or a repeat anywhere in its document, read once
    /// per configuration of its importer (3e-19).
    pub expansion_ids: IndexSet<String>,
    /// The libraries whose shape identity a choice writes — a whole-document choice or repeat, a
    /// tag at a document's `kind:` or `metadata.name` — none of whose ids is read (3e-19).
    pub choice_identity_modules: IndexSet<String>,
}

/// Each imported library's own named shapes, read from its full documents. A shape's `extends` may
/// name one no forwarded declaration reaches, and the kernel folds it all the same. Each shape
/// reference a schema holds — a `!ref` and an authored `telo://<authority>/<Type>` — is made
/// canonical in its library's scope, as the copy flatten forwards is once the analysis resolves it.
pub fn library_named_shapes(graph: &LoadedGraph, scope: &ConfiguredShapeScope) -> LibraryNamedShapes {
    let mut out = LibraryNamedShapes { shapes: Vec::new(), expansion_ids: IndexSet::new(), choice_identity_modules: IndexSet::new() };
    for LoadedLibrary { identity: library, module } in loaded_libraries(graph) {
        let library_scope = declaring_module_scope(Some(library), scope.aliases, scope.aliases_by_module, scope.root_modules);
        for doc in module.files().flat_map(|file| file.documents()) {
            if writes_identity_by_choice(doc) {
                out.choice_identity_modules.insert(library.to_string());
            }
            let (Some(name), Some(kind)) = (name_of(doc), kind_of(doc)) else { continue };
            let Some(schema) = doc.get("schema").filter(|schema| schema.is_object() || schema.is_array()) else { continue };
            let schema = &*written_shape_schema(schema);
            let canonical = library_scope.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
            if role_of(scope.defs.resolve(&canonical), scope.defs).as_deref() != Some(TYPE_ROLE) {
                continue;
            }
            if holds_expansion(doc) {
                out.expansion_ids.insert(canonical_type_schema_id(library, name));
            }
            out.shapes.push(NamedShapeDeclaration {
                module: library.to_string(),
                name: name.to_string(),
                extends: doc.get("extends").cloned(),
                schema: canonical_named_shape_schema(&shape_schema_with_canonical_kinds(schema, library_scope), library, library_scope),
            });
        }
    }
    out
}

/// Whether a choice writes `doc`'s identity: a whole-document choice or repeat, or a tag at its
/// `kind:` or `metadata.name`.
fn writes_identity_by_choice(doc: &Value) -> bool {
    let tag = |value: &Value| is_tagged_sentinel(value) || expansion_tag_of(value).is_some();
    tag(doc) || doc.get("kind").is_some_and(tag) || doc.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(tag)
}
