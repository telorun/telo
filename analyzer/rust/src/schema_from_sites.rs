//! `x-telo-schema-from` slots resolved to the schema each derives, and the refusals of those that
//! name nothing. Mirrors `../../nodejs/src/schema-from-sites.ts`.
//!
//! What cannot be read as Node reads it leaves the site unread ([`SiteUnread`]), never at another
//! form: only an instance that declares no shape is read as its kind.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use serde_json::Value;

use crate::definition_reference_reach::{navigate_json_pointer, DefinitionReferenceReach};
use crate::kind_spelling::{quote_kind, quote_kind_in};
use crate::manifest_schemas::expanded_for_reach;
use crate::module_alias_scope::module_alias_scope;
use crate::named_shape_reader::NamedShapeReader;
use crate::named_shape_reading::holds_expansion;
use crate::own_checks::own_check_world::{validated_against, KindSchema};
use crate::reference_site_diagnostics::{resource_label, ReferenceSiteScope, SiteUnread};
use crate::resolved_reference::{is_inline_declaration, is_resolved_reference};
use crate::schema_at_pointer::schema_at_pointer;
use crate::scope_address::ScopeSite;
use crate::schema_error_report::unescape_segment;
use crate::scope_members::declaring_scope_of;
use crate::type_field_schema::{TypeField, TypeFieldUnread, TypeFields};
use crate::types::kind_of;
use crate::value_schema_walk::PathSegment;

/// Where a derived schema came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchemaFromForm {
    /// An alias-qualified kind's schema: its issues are reported inside the value.
    Anchored,
    /// The shape the referenced declaration declares.
    Instance,
    /// The schema of the referenced declaration's kind.
    Kind,
}

/// An `x-telo-schema-from` slot resolved to the schema it derives.
pub struct SchemaFromSite {
    pub schema: Rc<KindSchema>,
    /// Names where the schema came from, for a message.
    pub source: String,
    pub form: SchemaFromForm,
}

/// An `x-telo-schema-from` slot that could not be resolved.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SchemaFromFailure {
    pub code: &'static str,
    pub message: String,
    pub path: String,
}

/// What resolving a slot answers.
pub enum SchemaFromRead {
    Site(SchemaFromSite),
    Failure(SchemaFromFailure),
    /// Nothing is written at the slot, or its sibling names nothing.
    Nothing,
}

/// One concrete `x-telo-schema-from` site of a resource, as the reach found it.
pub struct SchemaFromSlotSite<'e> {
    /// The declared pattern, for a message about the slot itself.
    pub field_path: &'e str,
    pub path: &'e str,
    pub keys: &'e [PathSegment],
    /// The value written there; none where only what the kind decides is asked.
    pub value: Option<&'e Value>,
    /// The value holding it: where a relative anchor's sibling lives.
    pub holder: Option<&'e Value>,
}

/// An `x-telo-schema-from` expression, read: what it is anchored at, and the JSON Pointer followed
/// from there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaFromAnchor<'e> {
    /// The kind it names, or the property holding the reference it reads.
    pub anchor: &'e str,
    pub pointer: String,
    /// Whether a property anchor is one of the resource's top-level fields rather than a sibling of
    /// the slot.
    pub absolute: bool,
    /// Whether the anchor is an alias-qualified kind: a property name cannot contain a dot.
    pub names_kind: bool,
}

/// The one parse of the expression; none where nothing separates the anchor from the pointer.
pub fn read_schema_from(schema_from: &str) -> Option<SchemaFromAnchor<'_>> {
    let expression = schema_from.strip_prefix('/');
    let absolute = expression.is_some();
    let (anchor, rest) = expression.unwrap_or(schema_from).split_once('/')?;
    Some(SchemaFromAnchor { anchor, pointer: format!("/{rest}"), absolute, names_kind: !absolute && anchor.contains('.') })
}

/// Whether the kind alone decides every failure the expression can raise — a malformed one, or an
/// alias-qualified anchor — rather than what a resource writes at a sibling.
pub fn schema_from_is_kind_decidable(schema_from: &str) -> bool {
    read_schema_from(schema_from).is_none_or(|read| read.names_kind)
}

/// What a declaration or a shape declares: its schema, none, or why it is not read.
type InstanceRead = Result<Option<Rc<KindSchema>>, SiteUnread>;

/// What resolving a slot reads of the analysis, each derived schema read once.
pub struct SchemaFromContext<'c, 'a, 'w, 'd> {
    pub scope: &'c ReferenceSiteScope<'a, 'd>,
    pub reach: &'c DefinitionReferenceReach<'w, 'd>,
    pub shapes: &'c NamedShapeReader<'w, 'w, 'd>,
    pub types: &'c TypeFields<'a, 'c>,
    /// Each node read of a kind's schema, by the kind and its pointer.
    derived: RefCell<HashMap<(String, String), Rc<KindSchema>>>,
    /// What each declaration read declares at each pointer, by its address in the set.
    instances: RefCell<HashMap<(*const Value, String), InstanceRead>>,
    /// The schema of each shape held or named, by the text declaring it and the scope reading it: many
    /// declarations may name one.
    shapes_read: RefCell<HashMap<(String, String), InstanceRead>>,
}

impl<'c, 'a, 'w, 'd> SchemaFromContext<'c, 'a, 'w, 'd> {
    pub fn new(
        scope: &'c ReferenceSiteScope<'a, 'd>,
        reach: &'c DefinitionReferenceReach<'w, 'd>,
        shapes: &'c NamedShapeReader<'w, 'w, 'd>,
        types: &'c TypeFields<'a, 'c>,
    ) -> Self {
        SchemaFromContext { scope, reach, shapes, types, derived: RefCell::default(), instances: RefCell::default(), shapes_read: RefCell::default() }
    }

    /// `schema` as a value is validated against it.
    fn validated(&self, schema: Value) -> Rc<KindSchema> {
        Rc::new(validated_against(schema, self.scope.registry, self.shapes, true))
    }

    /// The schema `read` answers for `pointer` of the kind `kind`, read once.
    fn derived(&self, kind: &str, pointer: &str, read: impl FnOnce() -> Value) -> Rc<KindSchema> {
        let key = (kind.to_string(), pointer.to_string());
        if let Some(known) = self.derived.borrow().get(&key) {
            return known.clone();
        }
        let schema = self.validated(read());
        self.derived.borrow_mut().insert(key, schema.clone());
        schema
    }

    /// The node `pointer` names in the schema of the kind `kind`, read where it sits there, or why the
    /// kind holds none.
    fn of_kind(&self, kind: &str, pointer: &str) -> Result<Result<Rc<KindSchema>, String>, SiteUnread> {
        let definition = self.scope.registry.resolve(kind);
        let schema = definition.map(|definition| self.reach.effective_schema(definition)).transpose().map_err(SiteUnread::Reach)?.flatten();
        let Some(document) = schema else { return Ok(Err("has no schema".to_string())) };
        if navigate_json_pointer(&document, pointer).is_none() {
            return Ok(Err(format!("has no schema path '{pointer}'")));
        }
        Ok(Ok(self.derived(kind, pointer, || {
            let keys: Vec<String> = pointer.split('/').skip(1).map(unescape_segment).collect();
            schema_at_pointer(&document, &keys.iter().map(String::as_str).collect::<Vec<_>>())
        })))
    }

    /// The shape `target`, the declaration a sibling anchor references, declares at `pointer`; none
    /// where it declares none.
    fn of_instance(&self, target: &Value, pointer: &str) -> Result<Option<Rc<KindSchema>>, SiteUnread> {
        let key = (target as *const Value, pointer.to_string());
        if let Some(known) = self.instances.borrow().get(&key) {
            return known.clone();
        }
        let read = self.read_instance(target, pointer);
        self.instances.borrow_mut().insert(key, read.clone());
        read
    }

    fn read_instance(&self, target: &Value, pointer: &str) -> Result<Option<Rc<KindSchema>>, SiteUnread> {
        let field = pointer.split('/').nth(1).unwrap_or_default();
        let Some(written) = target.get(field) else { return Ok(None) };
        if holds_expansion(written) {
            return Err(SiteUnread::InstanceShape(TypeFieldUnread::Expansion));
        }
        if self.types.holds_unread(target, field) {
            return Err(SiteUnread::InstanceShape(TypeFieldUnread::Reference));
        }
        let Some(canonical) = self.types.canonical_field(target, field) else { return Ok(None) };
        let beneath = &pointer[1 + field.len()..];
        let Some(declared) = navigate_json_pointer(&canonical, beneath) else { return Ok(None) };
        self.of_shape(declared, declaring_scope_of(target, self.scope.members))
    }

    /// The schema `declared`, read in the scope `within`, holds or names, read once.
    fn of_shape(&self, declared: &Value, within: Option<ScopeSite>) -> InstanceRead {
        let key = (declared.to_string(), serde_json::to_string(&within).expect("a scope site is text"));
        if let Some(known) = self.shapes_read.borrow().get(&key) {
            return known.clone();
        }
        let read = match self.types.resolve(declared, within.as_ref()) {
            TypeField::Shape(schema) => Ok(Some(self.validated(expanded_for_reach(&schema)))),
            TypeField::None => Ok(None),
            TypeField::NotRead(why) => Err(SiteUnread::InstanceShape(why)),
        };
        self.shapes_read.borrow_mut().insert(key, read.clone());
        read
    }
}

/// One `x-telo-schema-from` site of a resource, resolved. Three anchor forms: an alias-qualified kind
/// path resolved in the scope of the kind that declared the slot; a sibling reference whose TARGET
/// declares the pointed field itself (the instance wins); and a sibling reference whose KIND schema
/// holds it. A relative anchor names a sibling of the slot, an absolute one a top-level field of the
/// resource.
pub fn schema_from_sites(resource: &Value, slot: &SchemaFromSlotSite, schema_from: &str, ctx: &SchemaFromContext) -> Result<SchemaFromRead, SiteUnread> {
    let ReferenceSiteScope { registry, aliases, aliases_by_module, .. } = *ctx.scope;
    let label = resource_label(resource);
    let missing = |path: &str, why: String| {
        SchemaFromRead::Failure(SchemaFromFailure {
            code: "SCHEMA_FROM_MISSING_PATH",
            message: format!("{label}: x-telo-schema-from at '{path}' → {why}"),
            path: path.to_string(),
        })
    };
    let Some(SchemaFromAnchor { anchor, pointer, absolute, names_kind }) = read_schema_from(schema_from) else {
        return Ok(SchemaFromRead::Failure(SchemaFromFailure {
            code: "INVALID_SCHEMA_FROM",
            message: format!("{label}: x-telo-schema-from \"{schema_from}\" must contain at least one \"/\" to separate anchor from JSON Pointer"),
            path: slot.field_path.to_string(),
        }));
    };
    let value = slot.value.filter(|value| !value.is_null());
    let kind = kind_of(resource).unwrap_or_default();

    if names_kind {
        let definition = registry.resolve(kind).or_else(|| registry.resolve(&aliases.resolve_kind(kind)?));
        let owner = module_alias_scope(definition.and_then(|definition| definition.module()), aliases, aliases_by_module);
        let Some(target_kind) = owner.resolve_kind(anchor) else {
            let alias = anchor.split('.').next().unwrap_or_default();
            return Ok(missing(slot.field_path, format!("cannot resolve alias '{alias}' (in '{anchor}'). Check the import that declares it.")));
        };
        let module = resource.pointer("/metadata/module").and_then(Value::as_str);
        return Ok(match (ctx.of_kind(&target_kind, &pointer)?, value) {
            (Err(why), _) => missing(slot.field_path, format!("kind {} {why}", quote_kind_in(&target_kind, module))),
            (Ok(_), None) => SchemaFromRead::Nothing,
            (Ok(schema), Some(_)) => SchemaFromRead::Site(SchemaFromSite { schema, source: format!("{anchor}{pointer}"), form: SchemaFromForm::Anchored }),
        });
    }

    let enclosing = if absolute { Some(resource) } else { slot.holder.filter(|holder| holder.is_object()) };
    let (Some(_), Some(reference)) = (value, enclosing.and_then(|enclosing| enclosing.get(anchor))) else { return Ok(SchemaFromRead::Nothing) };
    let above = if absolute { &[][..] } else { slot.keys.split_last().map_or(&[][..], |(_, above)| above) };
    let keys: Vec<PathSegment> = above.iter().cloned().chain([PathSegment::Key(anchor.to_string())]).collect();
    ctx.scope.read_reference(resource, &keys, reference)?;
    let Some(reference_kind) = kind_of(reference) else { return Ok(SchemaFromRead::Nothing) };
    if is_inline_declaration(reference) {
        // Left in place in a holder no declaration is drawn out of, where Node reads the one drawn.
        if let Some(why) = ctx.scope.set.holder_reach_of(resource) {
            return Err(SiteUnread::UndrawnNames(why));
        }
    }
    // The instance first, then the kind: a kind whose shape is per instance declares it as a field.
    let target = if is_resolved_reference(reference) { ctx.scope.resolve_target(resource, reference, slot.path)? } else { None };
    if let Some(schema) = target.map(|target| ctx.of_instance(target, &pointer)).transpose()?.flatten() {
        let source = format!("the schema '{}' declares at '{pointer}'", reference["name"].as_str().unwrap_or_default());
        return Ok(SchemaFromRead::Site(SchemaFromSite { schema, source, form: SchemaFromForm::Instance }));
    }
    let resolved = aliases.resolve_kind(reference_kind).unwrap_or_else(|| reference_kind.to_string());
    let of_kind = if registry.resolve(reference_kind).is_some() { reference_kind } else { &resolved };
    Ok(match ctx.of_kind(of_kind, &pointer)? {
        Err(why) => missing(slot.path, format!("kind {} {why}", quote_kind(&resolved, Some(aliases), Some(reference_kind)))),
        Ok(schema) => SchemaFromRead::Site(SchemaFromSite { schema, source: format!("{reference_kind}{pointer}"), form: SchemaFromForm::Kind }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_anchor_form() {
        let read = |expression| read_schema_from(expression).map(|read| (read.anchor, read.pointer, read.absolute, read.names_kind));
        assert_eq!(read("Acme.Outcomes/$defs/Returns"), Some(("Acme.Outcomes", "/$defs/Returns".to_string(), false, true)));
        assert_eq!(read("model/outputType"), Some(("model", "/outputType".to_string(), false, false)));
        assert_eq!(read("/model/outputType"), Some(("model", "/outputType".to_string(), true, false)));
        assert_eq!(read("Acme.Outcomes"), None);
        assert_eq!(["model", "Acme.Outcomes/x", "model/x"].map(schema_from_is_kind_decidable), [true, true, false]);
    }
}
