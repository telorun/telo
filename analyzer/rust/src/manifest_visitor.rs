//! One descent over a manifest's resources, handing each pass the annotation sites it reads. A
//! PARTIAL twin of `../../nodejs/src/manifest-visitor.ts`: the resource, scope, reference and
//! `x-telo-schema-from` events, nested reference discovery included. The CEL expressions are owed
//! to 3c-9.
//!
//! Reference, scope and step sites are the concrete sites of the resource's kind's reach. A
//! resource whose reach is not read is skipped whole — nested discovery included — and handed to
//! [`ManifestVisitor::on_unread`] with the reason, whose owner lifts it.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::{is_tagged_sentinel, ref_sentinel_source};
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::alias_resolver::AliasResolver;
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread, Site};
use crate::definition_registration::truthy;
use crate::definition_registry::DefinitionRegistry;
use crate::document_kind_refusal::non_text_kind;
use crate::kind_declaration::Definition;
use crate::module_alias_scope::module_alias_scope;
use crate::resolved_reference::{carries_reference_marker, is_resolved_reference};
use crate::scope_address::{ScopeAddress, ScopeSite};
use crate::scope_declarations::{declared_scopes, key_text, DeclaredScope};
use crate::scope_members::DeclarationScopes;
use crate::scoped_name_resolver::{address_of, scope_site_at};
use crate::types::{kind_of, name_of};
use crate::value_schema_walk::PathSegment;

/// A resource, and its kind's definition where one is registered.
pub struct ResourceEnterEvent<'e, 'd> {
    pub source: &'e Value,
    pub definition: Option<&'e Definition<'d>>,
}

/// A scope entry that declares nothing, at its place in the holder (`with[0]`).
pub struct ScopeEntry<'e> {
    pub path: String,
    pub keys: Vec<PathSegment>,
    pub value: &'e Value,
}

/// The scopes one resource declares, before its reference sites.
pub struct ScopeBoundaryEvent<'e> {
    pub source: &'e Value,
    /// The address of `source`: what holds the scopes.
    pub holder: Option<&'e ScopeAddress>,
    pub scopes: &'e [DeclaredScope],
    /// The entries written as references rather than inline declarations.
    pub reference_entries: &'e [ScopeEntry<'e>],
    /// The entries whose `kind:` is written and is not text.
    pub kind_entries: &'e [ScopeEntry<'e>],
}

/// A value at a reference slot, or a reference found where no slot names it.
pub struct RefSiteEvent<'e> {
    pub source: &'e Value,
    pub concrete_path: &'e str,
    pub keys: &'e [PathSegment],
    pub value: &'e Value,
    /// The reach's site; none for a reference found by scanning the resource's values.
    pub site: Option<&'e Site>,
    /// The scope a name written here is read in; none at module level.
    pub within: Option<ScopeSite>,
}

/// One of a kind's own `x-telo-schema-from` slots at a concrete site: a slot a schema-from anchor's
/// schema writes is read by the validation of the value the outer slot holds.
pub struct SchemaFromSiteEvent<'e> {
    pub source: &'e Value,
    /// The declared pattern of the slot.
    pub field_path: &'e str,
    pub concrete_path: &'e str,
    pub keys: &'e [PathSegment],
    pub value: &'e Value,
    /// The value holding the site: where a relative anchor's sibling lives.
    pub holder: Option<&'e Value>,
    pub schema_from: &'e str,
}

#[allow(unused_variables)]
pub trait ManifestVisitor<'d> {
    fn on_resource_enter(&mut self, event: &ResourceEnterEvent<'_, 'd>) {}
    fn on_scope(&mut self, event: &ScopeBoundaryEvent) {}
    fn on_ref(&mut self, event: &RefSiteEvent) {}
    fn on_schema_from(&mut self, event: &SchemaFromSiteEvent) {}
    /// `source` is skipped whole, its reach not read.
    fn on_unread(&mut self, source: &Value, why: ReachUnread) {}
}

/// What a visit reads of the analysis.
#[derive(Clone, Copy)]
pub struct VisitWorld<'a, 'w, 'd> {
    pub defs: &'a DefinitionRegistry<'d>,
    pub aliases: &'a AliasResolver,
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
    pub reach: &'a DefinitionReferenceReach<'w, 'd>,
    /// Where the visited resources stand in the analysis's scopes.
    pub scopes: &'a dyn DeclarationScopes,
}

#[derive(Clone, Copy, Default)]
pub struct VisitOptions {
    /// Also scan each resource's values for references no slot names, as in a step body, each
    /// handed over with no [`RefSiteEvent::site`].
    pub discover_nested_refs: bool,
    /// With it, also hand over an author-written object holding a `kind` beside a text `name` or
    /// the resolved-reference marker. Only over documents whose references are not resolved yet.
    pub authored_reference_forms: bool,
}

/// Visits every named resource of `resources` but those `skip` answers for.
pub fn visit_manifest<'v, 'd>(
    resources: impl IntoIterator<Item = &'v Value>,
    world: &VisitWorld<'_, '_, 'd>,
    skip: &dyn Fn(&Value) -> bool,
    options: VisitOptions,
    visitor: &mut dyn ManifestVisitor<'d>,
) {
    for resource in resources {
        let (Some(kind), Some(_)) = (kind_of(resource), name_of(resource).filter(|name| !name.is_empty())) else { continue };
        if skip(resource) {
            continue;
        }
        let module = resource.pointer("/metadata/module").and_then(Value::as_str);
        let sites = match world.reach.reference_sites(resource, module) {
            Ok(sites) => sites,
            Err(why) => {
                visitor.on_unread(resource, why);
                continue;
            }
        };
        let scope = module_alias_scope(module, world.aliases, world.aliases_by_module);
        let definition = world.defs.resolve(kind).or_else(|| world.defs.resolve(&scope.resolve_kind(kind)?));
        visitor.on_resource_enter(&ResourceEnterEvent { source: resource, definition });

        let (reference_entries, kind_entries) = undeclared_scope_entries(&sites);
        let holder: Option<ScopeAddress> = address_of(resource, world.scopes);
        let scopes = declared_scopes(&sites);
        visitor.on_scope(&ScopeBoundaryEvent {
            source: resource,
            holder: holder.as_ref(),
            scopes: &scopes,
            reference_entries: &reference_entries,
            kind_entries: &kind_entries,
        });

        let within = |keys: &[PathSegment]| holder.as_ref().and_then(|holder| scope_site_at(holder, &scopes, keys));
        let mut reached: HashSet<&str> = HashSet::new();
        for site in sites.iter().filter(|site| !site.slots.is_empty() && truthy(Some(&site.data))) {
            reached.insert(&site.path);
            visitor.on_ref(&RefSiteEvent {
                source: resource,
                concrete_path: &site.path,
                keys: &site.keys,
                value: &site.data,
                site: Some(site),
                within: within(&site.keys),
            });
        }
        for site in &sites {
            for slot in site.schema_from.iter().filter(|slot| !slot.via_anchor) {
                visitor.on_schema_from(&SchemaFromSiteEvent {
                    source: resource,
                    field_path: &slot.field_path,
                    concrete_path: &site.path,
                    keys: &site.keys,
                    value: &site.data,
                    holder: site.keys.split_last().and_then(|(_, above)| held_at(resource, above)),
                    schema_from: slot.schema_from.as_str().unwrap_or_default(),
                });
            }
        }
        if !options.discover_nested_refs {
            continue;
        }
        for (keys, value) in nested_references(resource, options.authored_reference_forms) {
            let path = concrete_path_of(&keys);
            if reached.contains(path.as_str()) {
                continue;
            }
            visitor.on_ref(&RefSiteEvent { source: resource, concrete_path: &path, keys: &keys, value, site: None, within: within(&keys) });
        }
    }
}

/// The value standing at `keys` of `value`.
fn held_at<'v>(value: &'v Value, keys: &[PathSegment]) -> Option<&'v Value> {
    keys.iter().try_fold(value, |at, key| match (key, at) {
        (PathSegment::Key(key), Value::Object(map)) => map.get(key),
        (key, Value::Array(items)) => items.get(key_text(key).parse::<usize>().ok()?),
        _ => None,
    })
}

/// The scope entries of `sites` that declare nothing: those written as references, and those whose
/// `kind:` is not text.
fn undeclared_scope_entries(sites: &[Site]) -> (Vec<ScopeEntry<'_>>, Vec<ScopeEntry<'_>>) {
    let (mut references, mut kinds) = (Vec::new(), Vec::new());
    for site in sites.iter().filter(|site| !site.scopes.is_empty()) {
        let entries: Vec<(Vec<PathSegment>, &Value)> = match &site.data {
            Value::Array(items) => {
                let place = |index| site.keys.iter().cloned().chain([PathSegment::Index(index)]).collect();
                items.iter().enumerate().map(|(index, item)| (place(index), item)).collect()
            }
            value => vec![(site.keys.clone(), value)],
        };
        for (keys, value) in entries.into_iter().filter(|(_, value)| value.is_object()) {
            let entry = ScopeEntry { path: concrete_path_of(&keys), keys, value };
            if ref_sentinel_source(value).is_some() || is_resolved_reference(value) {
                references.push(entry);
            } else if non_text_kind(value).is_some() {
                kinds.push(entry);
            }
        }
    }
    (references, kinds)
}

/// Every reference among `resource`'s values, with its place, in written order: a `!ref`, a
/// resolved reference and, with `authored`, an author-written object that may be one. No
/// declaration nested in the resource is entered: its references are its own.
fn nested_references(resource: &Value, authored: bool) -> Vec<(Vec<PathSegment>, &Value)> {
    /// A key, and the index of the link above it.
    struct Link<'v> {
        above: Option<usize>,
        key: Key<'v>,
    }
    enum Key<'v> {
        Name(&'v str),
        Index(usize),
    }
    fn beneath<'v>(links: &mut Vec<Link<'v>>, above: Option<usize>, value: &'v Value) -> Vec<(usize, &'v Value)> {
        let mut children: Vec<(usize, &Value)> = Vec::new();
        let mut add = |key, child: &'v Value| {
            links.push(Link { above, key });
            children.push((links.len() - 1, child));
        };
        match value {
            Value::Object(map) => map.iter().for_each(|(key, child)| add(Key::Name(key), child)),
            Value::Array(items) => items.iter().enumerate().for_each(|(index, child)| add(Key::Index(index), child)),
            _ => {}
        }
        children.reverse();
        children
    }
    let mut links: Vec<Link> = Vec::new();
    let mut out: Vec<(usize, &Value)> = Vec::new();
    let mut pending: Vec<(usize, &Value)> = Vec::new();
    pending.extend(beneath(&mut links, None, resource));
    while let Some((at, value)) = pending.pop() {
        if ref_sentinel_source(value).is_some() {
            out.push((at, value));
        } else if is_tagged_sentinel(value) {
            continue;
        } else if value.get("kind").is_some_and(Value::is_string) {
            let written = authored && (value.get("name").is_some_and(Value::is_string) || carries_reference_marker(value));
            if written || is_resolved_reference(value) {
                out.push((at, value));
            }
        } else {
            pending.extend(beneath(&mut links, Some(at), value));
        }
    }
    let place = |at: usize| {
        let mut keys = Vec::new();
        let mut next = Some(at);
        while let Some(link) = next.map(|at| &links[at]) {
            keys.push(match link.key {
                Key::Name(key) => PathSegment::Key(key.to_string()),
                Key::Index(index) => PathSegment::Index(index),
            });
            next = link.above;
        }
        keys.reverse();
        keys
    };
    out.into_iter().map(|(at, value)| (place(at), value)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use telo_templating::make_tagged_sentinel;

    #[test]
    fn finds_each_reference_no_slot_names_and_enters_no_nested_declaration() {
        let resource = json!({
            "kind": "Acme.Flow",
            "metadata": { "name": "flow" },
            "steps": [
                { "invoke": make_tagged_sentinel("ref", "a") },
                { "invoke": { "kind": "Acme.Call", "to": make_tagged_sentinel("ref", "hidden") } },
                { "then": [{ "invoke": { "__ref": true, "kind": "Acme.Call", "name": "b" } }] },
            ],
            "a.b": { "kind": "Acme.Call", "name": "c" },
            "when": make_tagged_sentinel("cel", "true")
        });
        let paths = |authored| nested_references(&resource, authored).iter().map(|(keys, _)| concrete_path_of(keys)).collect::<Vec<_>>();
        assert_eq!(paths(false), ["steps[0].invoke", "steps[2].then[0].invoke"]);
        assert_eq!(paths(true), ["steps[0].invoke", "steps[2].then[0].invoke", r#"["a.b"]"#]);
    }
}
