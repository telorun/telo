//! Kind ancestry: the `extends` / role edges, parents and descendants. A PARTIAL twin of
//! `../../nodejs/src/definition-ancestry.ts`, which the registry facade delegates to: the
//! effective kind — what a kind means once its `extends` chain is folded — is built over
//! `extends-resolution.ts`, which is not ported, so it is absent here.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::capability_roster::is_capability_role;
use crate::definition_kind_map::DefinitionKindMap;
use crate::kind_declaration::Definition;

#[derive(Debug, Clone, Default)]
pub struct DefinitionAncestry {
    /// Parent kind → direct child kinds.
    extended_by: HashMap<String, Vec<String>>,
}

/// The role a definition's `capability:` names, when it is a roster role other than itself.
fn role_of<'a>(definition: &'a Definition, key: &str) -> Option<&'a str> {
    definition.capability().filter(|capability| *capability != key && is_capability_role(capability))
}

impl DefinitionAncestry {
    /// Indexes the edges a definition adds: the role its `capability:` names — role membership,
    /// not inheritance — and the kind its `extends:` names, canonical where registration
    /// resolved it.
    pub fn index_definition(&mut self, definition: &Definition, key: &str) {
        if let Some(role) = role_of(definition, key) {
            self.add_extended_by(role, key);
        }
        if let Some(parent) = definition.extends().filter(|parent| !parent.is_empty()) {
            self.add_extended_by(parent, key);
        }
    }

    /// The keys of every kind extending `key`, to any depth.
    pub fn descendant_keys(&self, key: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut queue = VecDeque::from([key.to_string()]);
        let mut seen: HashSet<String> = HashSet::from([key.to_string()]);
        while let Some(parent) = queue.pop_front() {
            for child in self.extended_by.get(&parent).into_iter().flatten() {
                if seen.insert(child.clone()) {
                    out.push(child.clone());
                    queue.push_back(child.clone());
                }
            }
        }
        out
    }

    fn add_extended_by(&mut self, parent: &str, child: &str) {
        let children = self.extended_by.entry(parent.to_string()).or_default();
        if !children.iter().any(|existing| existing == child) {
            children.push(child.to_string());
        }
    }

    /// The kinds a definition is accepted as directly: the role its `capability:` names and the
    /// kind its `extends:` names.
    pub fn parents_of(&self, kinds: &DefinitionKindMap, kind: &str) -> Vec<String> {
        let Some(definition) = kinds.resolve(kind) else { return Vec::new() };
        [role_of(definition, kind), definition.extends()]
            .into_iter()
            .flatten()
            .filter(|parent| !parent.is_empty())
            .map(str::to_string)
            .collect()
    }

    /// Whether every kind this one descends from is registered — when it is, what the kind
    /// implements is fully known.
    pub fn ancestry_resolved(&self, kinds: &DefinitionKindMap, kind: &str) -> bool {
        let mut queue = VecDeque::from([kind.to_string()]);
        let mut seen = HashSet::new();
        while let Some(current) = queue.pop_front() {
            if !seen.insert(current.clone()) {
                continue;
            }
            if kinds.resolve(&current).is_none() {
                return false;
            }
            queue.extend(self.parents_of(kinds, &current));
        }
        true
    }

    /// Every definition that transitively extends `abstract_kind`, or plays the role it names,
    /// to any depth, whatever the registration order.
    pub fn get_by_extends<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, abstract_kind: &str) -> Vec<&'m Definition<'d>> {
        let mut out = Vec::new();
        let mut queue = VecDeque::from([abstract_kind.to_string()]);
        let mut seen: HashSet<String> = HashSet::from([abstract_kind.to_string()]);
        while let Some(parent) = queue.pop_front() {
            for child in self.extended_by.get(&parent).into_iter().flatten() {
                // A kind reached by two paths (its parent and the role it plays) is one kind.
                if !seen.insert(child.clone()) {
                    continue;
                }
                if let Some(definition) = kinds.resolve(child) {
                    out.push(definition);
                }
                queue.push_back(child.clone());
            }
        }
        out
    }
}
