//! A step's `invoke:`, which no reference reach holds: where one is written in a declaration, and
//! what it may hold — a reference to a declared executable instance, or an inline declaration of
//! one. Mirrors `../../nodejs/src/step-invoke-diagnostics.ts`, over the resource set's own scope
//! (`reference_site_diagnostics`) where Node reads a relation door. A place this analysis cannot
//! judge answers why ([`SiteUnread`]).

use std::cell::OnceCell;
use std::collections::HashSet;

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, ref_sentinel_source};
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::document_kind_refusal::{describe_value, non_text_kind};
use crate::kind_spelling::{printed_module_name, quote_kind_in, quoted_kind_in};
use crate::reference_kind_check::{kind_satisfies, role_slot_mismatch};
use crate::reference_site_diagnostics::{found_at, resource_label, written_reference, ReferenceSiteScope, SiteUnread, SiteVerdict, WrittenReference};
use crate::resolved_reference::is_resolved_reference;
use crate::schema_walk::{resolve_local_ref, walk_step_array};
use crate::scope_members::scopes_declared_by;
use crate::scoped_name_resolver::{address_of, scope_site_at};
use crate::step_slot::read_step_slot;
use crate::types::kind_of;
use crate::value_schema_walk::PathSegment;

/// What a step's `invoke:` takes: the shared step grammar's slot kind.
const STEP_INVOKE_KIND: &str = "Telo.Executable";

/// A step's `invoke:` in a holder: its place and what it holds.
pub struct StepInvoke<'v> {
    pub keys: Vec<PathSegment>,
    pub value: &'v Value,
}

/// The places the reference reach holds in one holder, read on the first question about one.
pub struct ReachedPlaces<'h, 'w, 'd> {
    holder: &'h Value,
    reach: &'h DefinitionReferenceReach<'w, 'd>,
    paths: OnceCell<Result<HashSet<String>, ReachUnread>>,
}

impl<'h, 'w, 'd> ReachedPlaces<'h, 'w, 'd> {
    pub fn of(holder: &'h Value, reach: &'h DefinitionReferenceReach<'w, 'd>) -> Self {
        ReachedPlaces { holder, reach, paths: OnceCell::new() }
    }

    fn holds(&self, path: &str) -> Result<bool, SiteUnread> {
        let module = self.holder.pointer("/metadata/module").and_then(Value::as_str);
        let paths = self.paths.get_or_init(|| Ok(self.reach.reference_sites(self.holder, module)?.into_iter().map(|site| site.path).collect()));
        paths.as_ref().map(|paths| paths.contains(path)).map_err(|why| SiteUnread::Reach(why.clone()))
    }
}

/// Where a step's `invoke:` is written in `holder`, at every nesting depth of the step bodies its
/// kind declares.
pub fn step_invoke_places<'v>(holder: &'v Value, scope: &ReferenceSiteScope, reach: &DefinitionReferenceReach) -> Result<Vec<StepInvoke<'v>>, ReachUnread> {
    let Some(kind) = kind_of(holder) else { return Ok(Vec::new()) };
    let resolved = scope.aliases.resolve_kind(kind);
    let Some(definition) = scope.registry.resolve(resolved.as_deref().unwrap_or(kind)) else { return Ok(Vec::new()) };
    let Some(schema) = reach.effective_schema(definition)? else { return Ok(Vec::new()) };
    let mut out: Vec<StepInvoke> = Vec::new();
    for (field, field_schema) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
        let Some(slot) = read_step_slot(field_schema) else { continue };
        let Some(Value::Array(steps)) = holder.get(field) else { continue };
        let item_schema = field_schema.get("items").map_or(&Value::Null, |items| resolve_local_ref(items, &schema));
        walk_step_array(steps, item_schema, &schema, &[PathSegment::Key(field.clone())], &mut |step, path| {
            let Some(value) = step.get(&slot.invoke).filter(|value| !value.is_null()) else { return };
            let keys = path.iter().cloned().chain([PathSegment::Key(slot.invoke.clone())]).collect();
            out.push(StepInvoke { keys, value });
        });
    }
    Ok(out)
}

/// Why an object at a step's `invoke:` is neither a reference nor an inline declaration; none when
/// it is one, or a tag, judged as a tag.
pub fn step_invoke_shape_problem(value: &Value) -> Option<String> {
    if !value.is_object() || is_tagged_sentinel(value) || expansion_tag_of(value).is_some() || is_resolved_reference(value) || kind_of(value).is_some() {
        return None;
    }
    let what = match non_text_kind(value) {
        Some(kind) => format!("a mapping whose 'kind' is {}.", describe_value(kind)),
        None => "a mapping with no 'kind'.".to_string(),
    };
    Some(format!("must be `!ref <name>` or an inline declaration `{{ kind: <Kind>, … }}`; it is {what}"))
}

/// What the step invoke `at` of `holder` finds: no declared instance, or one of a kind no step can
/// invoke. `reached` holds the holder's places judged at their own slot.
pub fn step_invoke_findings(holder: &Value, at: &StepInvoke, scope: &ReferenceSiteScope, reached: &ReachedPlaces) -> SiteVerdict {
    let StepInvoke { keys, value } = at;
    let path = concrete_path_of(keys);
    let module = holder.pointer("/metadata/module").and_then(Value::as_str);
    let found = |code: &str, message: String| Ok(vec![found_at(holder, &path, code, format!("{}: {message}", resource_label(holder)))]);
    scope.read_reference(holder, keys, value)?;

    // A `!ref` Phase 2.5 left as written names no instance.
    if let Some(source) = ref_sentinel_source(value) {
        let name = match written_reference(source, scope.aliases) {
            WrittenReference::Local(name) => name,
            WrittenReference::Imported { alias, name } => {
                let module = scope.aliases.module_for_alias(alias);
                if let Some(module) = module {
                    if !scope.export_misses(holder, alias, module, name)? {
                        return Ok(Vec::new());
                    }
                }
                let module = module.map_or_else(|| alias.to_string(), printed_module_name);
                let message =
                    format!("step invoke at '{path}' → '{source}' is not an exported instance of module '{module}' (reference a declared instance, not a kind)");
                return found("UNRESOLVED_REFERENCE", message);
            }
        };
        let within = address_of(holder, scope.members).and_then(|address| scope_site_at(&address, scopes_declared_by(holder, scope.members), keys));
        return match scope.resolve_local(name, module, within.as_ref())? {
            Some(_) => Ok(Vec::new()),
            None => found("UNRESOLVED_REFERENCE", format!("step invoke at '{path}' → resource '{name}' not found")),
        };
    }

    if let Some(problem) = step_invoke_shape_problem(value) {
        return found("INVALID_REFERENCE", format!("the step invoke at '{path}' {problem}"));
    }
    let Some(kind) = kind_of(value) else { return Ok(Vec::new()) };
    let resolved = scope.aliases.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
    if kind_satisfies(&resolved, STEP_INVOKE_KIND, scope.registry, false) {
        return Ok(Vec::new());
    }
    // A place the reference reach also holds is held to its slot's kind there, once.
    if reached.holds(&path)? {
        return Ok(Vec::new());
    }
    let role = scope.registry.effective_kind(&resolved).and_then(|kind| kind.role);
    let mismatch = role_slot_mismatch(&quoted_kind_in(kind, module), role.as_deref(), &[STEP_INVOKE_KIND], &|kind| quote_kind_in(kind, module));
    found("REFERENCE_KIND_MISMATCH", format!("reference at '{path}' → {mismatch}"))
}
