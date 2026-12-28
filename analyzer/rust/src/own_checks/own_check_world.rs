//! The world a declaration's own checks read. A PARTIAL twin of
//! `../../../nodejs/src/own-checks/own-check-world.ts`: what the kind findings and the own-schema
//! group read — which definition a declaration is judged against, each imported library's module
//! document, which scoped import a kind's alias names, the declaration's reach, the named shapes,
//! and the schema each kind's declarations are validated against, read once per kind. The
//! projection scope, value-schema host, requests, call names, libraries and CEL facts are owed to
//! 3d-17 with their readers; the configuration narrowing, the creation and the focus of a verdict
//! in parts to 3e-19.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use serde_json::Value;

use crate::declared_definition::DeclaredDefinitionScope;
use crate::definition_ancestry::{root_shape_ref, with_root_shape, EffectiveSchema};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::definition_registry::DefinitionRegistry;
use crate::definition_schema_store::{CompiledValueSchema, KeptValidator};
use crate::kind_declaration::{Definition, Synthesized};
use crate::manifest_schemas::{expanded_for_reach, manifest_document};
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer, Unread};
use crate::schema_projection::holds_projected_node;
use crate::schema_reference::ReachedShapes;
use crate::scoped_import_index::ScopedImportReading;
use crate::validation_schema::validation_schema_of;

/// What a declaration's own checks read.
pub struct OwnCheckWorld<'w, 'r, 'd> {
    /// Which definition a declaration's own checks read.
    pub declared_scope: &'w DeclaredDefinitionScope<'r, 'd>,
    /// The `Telo.Library` document of the imported module named so.
    pub library_document: &'w dyn Fn(&str) -> Option<&'w Value>,
    /// Which scoped `Telo.Import` the alias of `m`'s kind names among the scoped imports of the
    /// module declaring it — none for a kind with no alias.
    pub scoped_import_named: &'w dyn Fn(&Value, Option<&str>) -> Option<ScopedImportReading>,
    /// Where each declaration's kind reaches.
    pub reach: &'w DefinitionReferenceReach<'w, 'd>,
    /// The named shapes of the analysis.
    pub shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    /// What each kind's declarations are validated against, by its registered key.
    pub validated_kinds: ValidatedKinds,
}

/// Why a declaration's own schema is not judged: each silence is lifted by its owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnSchemaUnread {
    /// Its reach is not read, and it nests past the limit beside the values known to be validated
    /// on their own (the reach reason's owner).
    Reach(ReachUnread),
    /// Its kind's schema reaches a named shape the reader does not read.
    Shape(Unread),
    /// Its kind's schema, or a kind's it reaches, is synthesized and not derived here (a need type,
    /// 3e-20; a keyed translations declaration, 3d-16).
    Kind(Synthesized),
    /// Its kind's schema points a slot at a projection, resolved per resource (3d-17).
    Projection,
}

/// What the declarations of one kind are validated against.
pub enum KindSchema {
    Read(ValidatedKind),
    /// Nothing is validated: the kind declares no schema, or one that does not compile or recurses
    /// in place, which its own declaration reports.
    Unvalidated,
    Unread(OwnSchemaUnread),
}

/// A kind's validation schema, its manifest fragments expanded, compiled once, with the documents it
/// reaches.
pub struct ValidatedKind {
    pub schema: Value,
    validator: KeptValidator,
    documents: ReachedShapes,
}

impl ValidatedKind {
    /// The schema with the validator it compiled to.
    pub fn compiled(&self) -> CompiledValueSchema<'_> {
        CompiledValueSchema { schema: &self.schema, validator: &self.validator }
    }

    /// The document `id` names among those the schema reaches.
    pub fn document(&self, id: &str) -> Option<&Value> {
        manifest_document(id).or_else(|| self.documents.shape(id))
    }
}

/// Each kind's [`KindSchema`] and slot schema, each read once.
#[derive(Default)]
pub struct ValidatedKinds {
    schemas: RefCell<HashMap<String, Rc<KindSchema>>>,
    slots: RefCell<HashMap<String, Option<Rc<Value>>>>,
}

impl ValidatedKinds {
    /// What declarations of `definition` are validated against.
    pub fn of(&self, definition: &Definition, defs: &DefinitionRegistry, shapes: &NamedShapeReader) -> Rc<KindSchema> {
        self.read(definition.key(), definition, defs, shapes, true)
    }

    /// What an inline declaration of `definition` is validated against: the same schema, with no
    /// projection skip — a nested site validates the raw effective schema (slice 22 Q6).
    pub fn of_inline(&self, definition: &Definition, defs: &DefinitionRegistry, shapes: &NamedShapeReader) -> Rc<KindSchema> {
        self.read(format!("{}\0inline", definition.key()), definition, defs, shapes, false)
    }

    /// The effective author schema of `definition`, its manifest fragments expanded, where the
    /// inline declarations at its slots are found — none for a kind declaring none, or whose is
    /// not derived here.
    pub fn slots_of(&self, definition: &Definition, defs: &DefinitionRegistry) -> Option<Rc<Value>> {
        let key = definition.key();
        if let Some(known) = self.slots.borrow().get(&key) {
            return known.clone();
        }
        let read = defs.effective_schema_of(definition).map(|schema| Rc::new(expanded_for_reach(&schema)));
        self.slots.borrow_mut().insert(key, read.clone());
        read
    }

    fn read(&self, key: String, definition: &Definition, defs: &DefinitionRegistry, shapes: &NamedShapeReader, skips_projection: bool) -> Rc<KindSchema> {
        if let Some(known) = self.schemas.borrow().get(&key) {
            return known.clone();
        }
        let read = Rc::new(read_kind_schema(definition, defs, shapes, skips_projection));
        self.schemas.borrow_mut().insert(key, read.clone());
        read
    }
}

fn read_kind_schema(definition: &Definition, defs: &DefinitionRegistry, shapes: &NamedShapeReader, skips_projection: bool) -> KindSchema {
    let author = match defs.effective_kind_of(definition).map(|kind| kind.schema) {
        Some(EffectiveSchema::Declared(schema)) => schema,
        Some(EffectiveSchema::NotDerived(why)) => return KindSchema::Unread(OwnSchemaUnread::Kind(why)),
        Some(EffectiveSchema::Undeclared) | None => return KindSchema::Unvalidated,
    };
    let not_read = |id: &str| match shapes.is_shape_id(id).then(|| shapes.answer(id)) {
        Some(ShapeAnswer::NotRead(why)) => Some(KindSchema::Unread(OwnSchemaUnread::Shape(why))),
        _ => None,
    };
    if let Some(unread) = root_shape_ref(&author).and_then(not_read) {
        return unread;
    }
    let shape_of = |id: &str| shapes.is_shape_id(id).then(|| defs.schema_for_id(id)).flatten();
    let schema = expanded_for_reach(&validation_schema_of(&with_root_shape(author, &shape_of)));
    validated_against(schema, defs, shapes, skips_projection)
}

/// What a value is validated against `schema`, its manifest fragments expanded: read, compiled once
/// with the documents it reaches, or why it is not. One pointing a slot at a projection is not judged
/// where `skips_projection`.
pub fn validated_against(schema: Value, defs: &DefinitionRegistry, shapes: &NamedShapeReader, skips_projection: bool) -> KindSchema {
    let not_read = |id: &str| match shapes.is_shape_id(id).then(|| shapes.answer(id)) {
        Some(ShapeAnswer::NotRead(why)) => Some(KindSchema::Unread(OwnSchemaUnread::Shape(why))),
        _ => None,
    };
    if schema.as_object().is_none_or(|schema| schema.is_empty()) {
        return KindSchema::Unvalidated;
    }
    if skips_projection && holds_projected_node(&schema) {
        return KindSchema::Unread(OwnSchemaUnread::Projection);
    }
    let documents = ReachedShapes::of(&schema, &|id| defs.schema_for_id(id));
    if let Some(unread) = documents.ids().find_map(not_read) {
        return unread;
    }
    match defs.kept_validator(&schema) {
        Ok(Some(validator)) => KindSchema::Read(ValidatedKind { schema, validator, documents }),
        Ok(None) => KindSchema::Unvalidated,
        Err(why) => KindSchema::Unread(OwnSchemaUnread::Kind(why)),
    }
}
