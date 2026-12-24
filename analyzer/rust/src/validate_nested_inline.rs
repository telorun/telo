//! The inline declarations extraction leaves in place at a reference slot — the target of a step
//! with no `name`, the targets of a body a `base:` mapping forwards other than verbatim, a slot of
//! a step other than its dispatch field — each judged for its kind, whether it can be
//! instantiated and its config, then every inline declaration nested inside it. Mirrors the plain
//! branch of `../../nodejs/src/validate-nested-inline.ts`; the relation-reader table that drives
//! it over every declaration is 3e-19's, so the driver half (`nestedInlineChecks`) is
//! [`nested_inline_findings`]: one declaration's anchors judged in written order.
//!
//! What the config comparison leaves out: the value-schema comparisons (`x-telo-value-schema-from`),
//! 3d-17. A nested site validates the raw effective kind schema — no projection skip — fills no
//! default and passes no reach sites; a kind whose schema is not read is silent about its own
//! config, and its nested declarations are still walked wherever its schema can be read.

use serde_json::{Map, Value};
use telorun_sdk_core::manifest_path::{concrete_path_of, parse_concrete_path, ConcretePathKey};
use telorun_sdk_core::join_concrete_path;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::definition_schema_store::{StoreValidation, ValueDefaults};
use crate::instantiable_kind::{abstract_kind_message, is_instantiable_definition, user_facing_implementations_of};
use crate::kind_declaration::Definition;
use crate::kind_spelling::{print_kind, print_written_kind, quote_kind};
use crate::manifest_schemas::{expanded_document, expanded_manifest_document};
use crate::own_checks::own_check_world::{KindSchema, OwnCheckWorld};
use crate::own_value_positions::own_value_positions;
use crate::plain_literal_decoding::substitute_decoded_cel_fields;
use crate::quoted_place::with_quoted_path;
use crate::ref_slot::ref_slot_kinds;
use crate::resolved_reference::is_inline_declaration;
use crate::schema_compat::{collected_property, resolve_ref_in};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::stand_in_findings::{StandIn, StandInClass, StandIns};
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticResource};

/// One inline declaration at a reference slot of a holder, with its keys in it.
pub struct InlineAnchor<'v> {
    pub keys: Vec<ConcretePathKey>,
    pub value: &'v Value,
}

/// Every declaration written inline at a reference slot of `root`, with its keys — not one nested
/// inside another, which its holder's check reaches.
pub fn nested_inline_anchors<'v>(root: &'v Value, root_schema: &Value) -> Vec<InlineAnchor<'v>> {
    let mut out = Vec::new();
    walk_slots(root, root_schema, root_schema, &[], &mut |data, keys| {
        if data.is_object() && is_inline_declaration(data) {
            out.push(InlineAnchor { keys: keys.to_vec(), value: data });
        }
    });
    out
}

/// The reference slots `data` holds a value at, walking it with its schema where the schema
/// declares structure.
fn walk_slots<'v>(data: &'v Value, schema: &Value, schema_root: &Value, keys: &[ConcretePathKey], at_slot: &mut dyn FnMut(&'v Value, &[ConcretePathKey])) {
    let external = |id: &str| expanded_manifest_document(id);
    if !schema.is_object() {
        return;
    }
    // A reference into a built-in fragment is followed into the manifest document, as Node's
    // loader holds the fragment hoisted beside the schema.
    let (resolved, schema_root) = resolve_ref_in(schema, schema_root, Some(&external));
    // A reference slot: the value is either a named reference or an inline resource to judge here.
    if ref_slot_kinds(resolved).is_some_and(|kinds| !kinds.is_empty()) {
        at_slot(data, keys);
        return;
    }
    match data {
        Value::Array(items) => {
            let Some(item_schema) = resolved.get("items").filter(|items| items.is_object()) else { return };
            for (index, item) in items.iter().enumerate() {
                let mut next = keys.to_vec();
                next.push(ConcretePathKey::Index(index));
                walk_slots(item, item_schema, schema_root, &next, at_slot);
            }
        }
        Value::Object(map) => {
            let additional = resolved.get("additionalProperties").filter(|schema| schema.is_object());
            // Descend only where the schema declares structure: freeform fields carry caller data
            // that may coincidentally look like `{kind: …}`.
            for (key, value) in map {
                let declared = collected_property(resolved, key).filter(|schema| !schema.is_null());
                let Some(prop_schema) = declared.as_deref().or(additional) else { continue };
                let mut next = keys.to_vec();
                next.push(ConcretePathKey::Key(key.clone()));
                walk_slots(value, prop_schema, schema_root, &next, at_slot);
            }
        }
        _ => {}
    }
}

/// The declaration holding the inline ones, as its findings name it.
pub struct InlineHolder<'a> {
    pub resource: DiagnosticResource,
    pub file_path: Option<&'a str>,
    /// The scope the declaration is written in, which spells its kinds.
    pub scope: Option<&'a AliasResolver>,
    /// The JSON Pointer of each value of the holder no verdict is made at or beneath.
    pub unread: &'a [String],
}

/// Every inline declaration `holder_value` — a declaration of a kind whose effective schema, its
/// fragments expanded, is `holder_schema` — leaves in place at a reference slot, each judged with every one nested
/// inside it, in written order.
pub fn nested_inline_findings(
    world: &OwnCheckWorld,
    holder_value: &Value,
    holder_schema: &Value,
    holder: &InlineHolder,
    aliases: &AliasResolver,
) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for anchor in nested_inline_anchors(holder_value, holder_schema) {
        let path = concrete_path_of(&anchor.keys);
        out.extend(validate_nested_inline(world, anchor.value, &path, holder, aliases));
    }
    out
}

/// The definition an inline kind names, read in the holder's scope: directly, through the owning
/// module's aliases, then through the entry's.
fn definition_of<'r, 'd>(defs: &'r DefinitionRegistry<'d>, kind: &str, scope: Option<&AliasResolver>, aliases: &AliasResolver) -> Option<&'r Definition<'d>> {
    defs.resolve(kind)
        .or_else(|| scope.and_then(|scope| scope.resolve_kind(kind)).and_then(|canonical| defs.resolve(&canonical)))
        .or_else(|| aliases.resolve_kind(kind).and_then(|canonical| defs.resolve(&canonical)))
}

fn pointer_of(keys: &[ConcretePathKey]) -> String {
    keys.iter()
        .map(|key| {
            let text = match key {
                ConcretePathKey::Key(name) => name.clone(),
                ConcretePathKey::Index(index) => index.to_string(),
            };
            format!("/{}", text.replace('~', "~0").replace('/', "~1"))
        })
        .collect()
}

/// The pointers of `unread` beneath `place`, relative to it — none when the place is itself unread
/// or lies beneath an unread value.
fn unread_beneath(unread: &[String], place: &str) -> Option<Vec<String>> {
    let mut beneath = Vec::new();
    for pointer in unread {
        if pointer == place || place.strip_prefix(pointer.as_str()).is_some_and(|rest| rest.starts_with('/')) {
            return None;
        }
        if let Some(rest) = pointer.strip_prefix(place).filter(|rest| rest.starts_with('/')) {
            beneath.push(rest.to_string());
        }
    }
    Some(beneath)
}

/// One inline declaration at `path` of the holder: whether its kind exists, whether it can be
/// instantiated, and its config schema — then every inline declaration nested inside it.
pub fn validate_nested_inline(world: &OwnCheckWorld, inline: &Value, path: &str, holder: &InlineHolder, aliases: &AliasResolver) -> Vec<AnalysisDiagnostic> {
    let scope = holder.scope.or(Some(aliases));
    let label = format!("{}/{}", print_written_kind(&holder.resource.kind, scope), holder.resource.name);
    let keys = parse_concrete_path(path).unwrap_or_default();
    let Some(unread) = unread_beneath(holder.unread, &pointer_of(&keys)) else { return Vec::new() };
    let Some(map) = inline.as_object() else { return Vec::new() };
    let kind = map.get("kind").and_then(Value::as_str).unwrap_or_default();
    let defs = world.declared_scope.defs;
    let at = |path: String| DiagnosticData {
        resource: Some(holder.resource.clone()),
        file_path: holder.file_path.map(str::to_string),
        path: Some(path),
        ..Default::default()
    };
    let Some(definition) = definition_of(defs, kind, holder.scope, aliases) else {
        // Unknown kind: these step-body slots are invisible to the reach-driven reference checks,
        // so nothing else would flag it.
        return vec![AnalysisDiagnostic::error(
            "UNDEFINED_KIND",
            format!("{label}: inline {kind} at '{path}': No Telo.Definition found for kind '{kind}'."),
            at(format!("{path}.kind")),
        )];
    };
    // A contract written where an instance belongs, checked before the schema bail-out below.
    if !is_instantiable_definition(Some(definition)) {
        let canonical = definition.key();
        let implementations = user_facing_implementations_of(&canonical, scope.unwrap_or(aliases), defs);
        return vec![AnalysisDiagnostic::error(
            "ABSTRACT_KIND_INSTANTIATED",
            format!(
                "{label}: inline {} at '{path}': {}",
                print_kind(&canonical, scope, Some(kind)),
                abstract_kind_message(&quote_kind(&canonical, scope, Some(kind)), &implementations)
            ),
            at(format!("{path}.kind")),
        )];
    }
    // The kind declares no config schema (a pure type): no config to validate and no slots to
    // nest resources in.
    let Some(schema) = world.validated_kinds.slots_of(definition, defs) else { return Vec::new() };
    let mut out = own_config_findings(world, definition, map, path, &unread, &label, scope, &at);
    // Recurse into the inline body against its own schema, so deeper inline declarations are judged
    // too.
    for anchor in nested_inline_anchors_from(inline, &schema, &keys) {
        out.extend(validate_nested_inline(world, anchor.value, &concrete_path_of(&anchor.keys), holder, aliases));
    }
    out
}

/// [`nested_inline_anchors`] with `keys` already walked.
fn nested_inline_anchors_from<'v>(root: &'v Value, root_schema: &Value, keys: &[ConcretePathKey]) -> Vec<InlineAnchor<'v>> {
    let mut out = Vec::new();
    walk_slots(root, root_schema, root_schema, keys, &mut |data, keys| {
        if data.is_object() && is_inline_declaration(data) {
            out.push(InlineAnchor { keys: keys.to_vec(), value: data });
        }
    });
    out
}

/// The inline declaration's own config held to its kind's schema: the same comparison the
/// top-level resource loop makes, its plain-encoded literals decoded, no default filled.
#[allow(clippy::too_many_arguments)]
fn own_config_findings(
    world: &OwnCheckWorld,
    definition: &Definition,
    inline: &Map<String, Value>,
    path: &str,
    unread: &[String],
    label: &str,
    scope: Option<&AliasResolver>,
    at: &dyn Fn(String) -> DiagnosticData,
) -> Vec<AnalysisDiagnostic> {
    let defs = world.declared_scope.defs;
    let kind = world.validated_kinds.of_inline(definition, defs, world.shapes);
    let KindSchema::Read(validated) = &*kind else { return Vec::new() };
    let written = inline.get("kind").and_then(Value::as_str).unwrap_or_default();
    // Inline resources omit `metadata`: it is synthesized when the kernel registers them.
    let mut data = inline.clone();
    let mut metadata = Map::new();
    metadata.insert("name".to_string(), Value::String("__inline__".to_string()));
    if let Some(Value::Object(existing)) = inline.get("metadata") {
        metadata.extend(existing.clone());
    }
    data.insert("metadata".to_string(), Value::Object(metadata));
    let data = Value::Object(data);
    let external = |id: &str| validated.document(id);
    let (value, mut stand_ins) = substitute_decoded_cel_fields(&expanded_document(&data), &validated.schema, None, Some(&external));
    stand_ins.extend(unread.iter().map(|pointer| (pointer.clone(), StandIn { class: StandInClass::Computed, identity: None })).collect::<StandIns>());
    let own_values = || own_value_positions(&data, &validated.schema, Ok(Vec::new())).unwrap_or_default();
    let printed = print_written_kind(written, scope);
    match defs.validate_resource_config(&value, validated.compiled(), stand_ins, &own_values, ValueDefaults::None) {
        StoreValidation::NotRead(_) => Vec::new(),
        StoreValidation::Unfinished(error) => {
            let message = schema_nesting_exceeded_message(label, &format!("the inline {printed} at '{path}'"), ValidationUnfinished::of(&error));
            vec![with_quoted_path(AnalysisDiagnostic::error(SCHEMA_NESTING_EXCEEDED, message, at(path.to_string())), path)]
        }
        StoreValidation::Finished(issues) => issues
            .iter()
            .map(|issue| {
                let message = format!("{label}: inline {printed} at '{path}': {}", issue.message);
                with_quoted_path(AnalysisDiagnostic::error("SCHEMA_VIOLATION", message, at(join_concrete_path(path, &issue.path))), path)
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A value no verdict is made at excuses what is at or beneath it, and an inline declaration
    /// holding one is judged with that place unread; one wholly unread, or beneath an unread value,
    /// is not judged.
    #[test]
    fn reads_the_unread_values_beneath_an_inline_declaration() {
        let unread = ["/steps/0/invoke/next".to_string(), "/steps/1".to_string()];
        assert_eq!(unread_beneath(&unread, "/steps/0/invoke"), Some(vec!["/next".to_string()]));
        assert_eq!(unread_beneath(&unread, "/steps/1/invoke"), None);
        assert_eq!(unread_beneath(&unread, "/steps/1"), None);
        assert_eq!(unread_beneath(&unread, "/steps/2/invoke"), Some(Vec::new()));
    }
}
