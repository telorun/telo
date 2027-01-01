//! The order a set's resources and imports are created in, or the loops among them that no order
//! satisfies. Mirrors `../../nodejs/src/dependency-graph.ts` over one configuration: the nodes are the
//! call graph's module-level declarations, then every import; each waits for what is injected into it,
//! the functions it calls, what an import is handed, the import whose export it holds, and what it reads
//! the observed state of as it is created. The search for the loops of every configuration at once
//! (`LoopLogic`, `firstLoops` over conditions, `ComponentReadings`) is owed to 3e-19.
//!
//! An order or a loop is only as good as the edges: what is not read is added to the call graph's gaps,
//! and whoever reads the answer decides what it may still say.

use std::collections::{HashMap, VecDeque};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::alias_resolver::AliasResolver;
use crate::call_graph::{CallGraph, CallGraphWorld, GraphGap, GraphGaps};
use crate::cel_access_chains::cel_resource_reads;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::kind_eval_sites::KindEvalSites;
use crate::kind_spelling::printed_kind_in;
use crate::module_alias_scope::{definition_in_scope, module_alias_scope};
use crate::need_type::{need_supply_of, read_supplied_needs, NeedSupply};
use crate::node_identity::{node_id_for, NodeId};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::resolved_reference::is_resolved_reference;
use crate::resource_input::read_supplied_resources;
use crate::scope_members::{own_tagged_values, NO_SCOPE_MEMBERS};
use crate::scoped_name_resolver::{DeclarationReading, ScopedNameResolver};
use crate::strongly_connected::strongly_connected;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};
use crate::validate_observed_state::{startup_observed_state_reads, tagged_observed_state_reads};

/// The boot graph of a set: its order, or its loops.
pub struct DependencyGraph<'a> {
    /// Each declaration after all it waits for, the kinds and imports it is spelled through among them.
    /// Present only when nothing loops.
    pub order: Option<Vec<&'a Value>>,
    /// One loop per strongly connected component that loops, its first node again at its end.
    pub cycles: Vec<Vec<&'a Value>>,
    /// The loop a search from the first node finds first, one of [`cycles`](Self::cycles).
    pub cycle: Option<Vec<&'a Value>>,
}

/// The nodes of a boot graph, in order, and what each waits for, in the order found.
struct Structure<'a> {
    nodes: Vec<BootNode<'a>>,
    deps: Vec<IndexSet<usize>>,
}

#[derive(Clone, Copy)]
struct BootNode<'a> {
    manifest: &'a Value,
    /// The declaration of the set it is.
    root: usize,
}

/// A node as a name among the boot graph's is read.
struct BootReading;

#[derive(Clone, Copy)]
struct Named<'a> {
    index: usize,
    manifest: &'a Value,
}

impl<'a> DeclarationReading<Named<'a>> for BootReading {
    fn name_of<'t>(&self, declaration: &'t Named<'a>) -> Option<&'t str> {
        name_of(declaration.manifest)
    }

    fn module_of<'t>(&self, declaration: &'t Named<'a>) -> Option<&'t str> {
        declared_module(declaration.manifest)
    }

    fn same(&self, a: &Named<'a>, b: &Named<'a>) -> bool {
        a.index == b.index
    }
}

fn declared_module(manifest: &Value) -> Option<&str> {
    manifest.pointer("/metadata/module").and_then(Value::as_str)
}

fn is_import(manifest: &Value) -> bool {
    kind_of(manifest) == Some(IMPORT)
}

/// The alias tables of a set, each known by where it stands: an import is keyed by the table it
/// registers into, and a name by the table its declaring module resolves in, so the two meet exactly
/// when the name is written through that import.
#[derive(Clone, Copy)]
struct AliasTables<'s> {
    aliases: &'s AliasResolver,
    by_module: &'s IndexMap<String, AliasResolver>,
}

impl<'s> AliasTables<'s> {
    fn of(&self, manifest: &Value) -> &'s AliasResolver {
        module_alias_scope(declared_module(manifest), self.aliases, self.by_module)
    }
}

/// Imports by the alias table each registers into and its alias.
#[derive(Default)]
struct ImportsByAlias<'a>(HashMap<*const AliasResolver, HashMap<&'a str, usize>>);

impl<'a> ImportsByAlias<'a> {
    fn add(&mut self, table: &AliasResolver, alias: &'a str, import: usize) {
        self.0.entry(table).or_default().insert(alias, import);
    }

    fn named(&self, table: &AliasResolver, alias: &str) -> Option<usize> {
        self.0.get(&(table as *const AliasResolver))?.get(alias).copied()
    }
}

/// `buildDependencyGraph`: the order of `graph`'s declarations and every import of its set, or the
/// loops among them. What of the edges added here is not read is noted in `gaps`.
pub fn build_dependency_graph<'a>(
    world: CallGraphWorld<'_, 'a, '_, '_>,
    graph: &CallGraph<'a>,
    sites: &KindEvalSites,
    gaps: &mut GraphGaps,
) -> DependencyGraph<'a> {
    let tables = AliasTables { aliases: world.scope.aliases, by_module: world.scope.aliases_by_module };
    let structure = boot_structure(world, graph, sites, tables, gaps);
    let all: Vec<usize> = (0..structure.nodes.len()).collect();
    let manifests = |found: Vec<usize>| found.into_iter().map(|node| structure.nodes[node].manifest).collect::<Vec<_>>();
    let first = first_loop(&all, &structure.deps, &|_| true);
    let Some(first) = first else {
        return DependencyGraph { order: Some(creation_order(&world.scope.set.roots, &structure, tables)), cycles: Vec::new(), cycle: None };
    };
    let cycles = dependency_loops(&all, &structure.deps, Some(&first)).into_iter().map(manifests).collect();
    DependencyGraph { order: None, cycles, cycle: Some(manifests(first)) }
}

/// The first loop a depth-first search from each node of `order` in turn finds, its first node again at
/// its end, following only the nodes `within` holds.
fn first_loop(order: &[usize], deps: &[IndexSet<usize>], within: &dyn Fn(usize) -> bool) -> Option<Vec<usize>> {
    let mut visited = vec![false; deps.len()];
    // Where each node stands on the current descent.
    let mut open: Vec<Option<usize>> = vec![None; deps.len()];
    let mut descent: Vec<usize> = Vec::new();
    for &root in order {
        // Each node entered, with how many of its dependencies were read.
        let mut frames: Vec<(usize, usize)> = if visited[root] { Vec::new() } else { vec![(root, 0)] };
        while let Some((node, read)) = frames.pop() {
            if read == 0 {
                visited[node] = true;
                open[node] = Some(descent.len());
                descent.push(node);
            }
            let Some(&to) = deps[node].get_index(read) else {
                open[node] = None;
                descent.pop();
                continue;
            };
            frames.push((node, read + 1));
            if !within(to) {
                continue;
            }
            if let Some(start) = open[to] {
                return Some(descent[start..].iter().copied().chain([to]).collect());
            }
            if !visited[to] {
                frames.push((to, 0));
            }
        }
    }
    None
}

/// `dependencyLoops`: one loop per strongly connected component of `order` that loops, in node order —
/// `first`, where the component holds it, else the first a search from its own first member finds.
fn dependency_loops(order: &[usize], deps: &[IndexSet<usize>], first: Option<&[usize]>) -> Vec<Vec<usize>> {
    let position: HashMap<usize, usize> = order.iter().enumerate().map(|(position, node)| (*node, position)).collect();
    let adjacency: Vec<Vec<usize>> = order.iter().map(|node| deps[*node].iter().filter_map(|to| position.get(to).copied()).collect()).collect();
    let component = strongly_connected(&adjacency);
    let mut members: IndexMap<usize, Vec<usize>> = IndexMap::new();
    for (position, node) in order.iter().enumerate() {
        members.entry(component[position]).or_default().push(*node);
    }
    let inside = |of: usize, node: usize| position.get(&node).is_some_and(|position| component[*position] == of);
    let looping = members.into_iter().filter(|(_, members)| members.len() > 1 || deps[members[0]].contains(&members[0]));
    looping
        .filter_map(|(of, members)| match first.filter(|first| inside(of, first[0])) {
            Some(first) => Some(first.to_vec()),
            None => first_loop(&members, deps, &|node| inside(of, node)),
        })
        .collect()
}

/// `dependencyStructure`: the boot graph's nodes and edges.
fn boot_structure<'a>(world: CallGraphWorld<'_, 'a, '_, '_>, graph: &CallGraph<'a>, sites: &KindEvalSites, tables: AliasTables, gaps: &mut GraphGaps) -> Structure<'a> {
    let mut nodes: Vec<BootNode<'a>> = Vec::new();
    // A scope's member is created when its scope opens, never at boot.
    let mut boot_node: Vec<Option<usize>> = vec![None; graph.nodes.len()];
    for (index, node) in graph.nodes.iter().enumerate().filter(|(_, node)| node.scope.is_none()) {
        boot_node[index] = Some(nodes.len());
        nodes.push(BootNode { manifest: node.manifest, root: node.root });
    }
    let pairs = graph.creation_pairs();
    let mut deps: Vec<IndexSet<usize>> = (0..graph.nodes.len())
        .filter(|index| boot_node[*index].is_some())
        .map(|index| pairs[index].iter().filter_map(|to| boot_node[*to]).collect())
        .collect();
    for edge in graph.edges.iter().filter(|edge| edge.scoped && edge.step.is_none()) {
        if let (Some(from), Some(to)) = (boot_node[edge.from], edge.to.and_then(|to| boot_node[to])) {
            deps[from].shift_remove(&to);
        }
    }

    // Every import: it holds what it hands its library, and an export of it exists only after it.
    let declarations = nodes.len();
    let mut imports = ImportsByAlias::default();
    let mut import_nodes: HashMap<NodeId, usize> = HashMap::new();
    for (root, manifest) in world.scope.set.roots.iter().enumerate().filter(|(_, manifest)| is_import(manifest)) {
        let Some(alias) = name_of(manifest).filter(|alias| !alias.is_empty()) else { continue };
        let node = *import_nodes.entry(node_id_for(manifest)).or_insert(nodes.len());
        if node == nodes.len() {
            nodes.push(BootNode { manifest, root });
            deps.push(IndexSet::new());
        }
        nodes[node] = BootNode { manifest, root };
        imports.add(tables.of(manifest), alias, node);
    }
    let undrawn = |name: &str, root: usize, gaps: &mut GraphGaps| {
        if let Some(why) = world.scope.undrawn_anywhere(name) {
            gaps.note(root, GraphGap::Name(why.clone()));
        }
    };

    // An import is named by its alias, which is also how a reference through it names it.
    let named = |from: usize, to: usize| nodes[from..to].iter().enumerate().map(move |(at, node)| Named { index: from + at, manifest: node.manifest }).collect::<Vec<_>>();
    let names = ScopedNameResolver::new(named(0, nodes.len()), BootReading, None);
    for node in declarations..nodes.len() {
        let BootNode { manifest, root } = nodes[node];
        for target in supplied_targets(manifest) {
            match names.resolve(&target, declared_module(manifest), None, None) {
                Some(found) if found.index != node => drop(deps[node].insert(found.index)),
                Some(_) => {}
                None => undrawn(&target, root, gaps),
            }
        }
    }

    // A reference at a resource's own slot waits for the import it is written through; a step is
    // dispatched after boot.
    for edge in graph.edges.iter().filter(|edge| edge.injected && !edge.nested && !edge.scoped) {
        let (Some(alias), Some(from)) = (&edge.alias, boot_node[edge.from]) else { continue };
        if let Some(import) = imports.named(tables.of(nodes[from].manifest), alias) {
            deps[from].insert(import);
        }
    }

    // A bare name read in a field evaluated at startup is a module-level one: that field's `resources`
    // holds no scope member.
    let resources = ScopedNameResolver::new(named(0, declarations), BootReading, None);
    for node in 0..declarations {
        let BootNode { manifest, root } = nodes[node];
        let module = declared_module(manifest);
        let Some(definition) = definition_in_scope(world.scope.registry, kind_of(manifest).unwrap_or_default(), module, tables.aliases, tables.by_module) else { continue };
        let governed = match sites.governed(definition) {
            Ok(Some(governed)) => governed,
            Ok(None) => continue,
            Err(why) => {
                let reads = own_tagged_values(manifest, world.scope.members, &|value| !tagged_observed_state_reads(value).is_empty());
                if !reads.is_empty() {
                    gaps.note(root, GraphGap::EvalSites(why));
                }
                continue;
            }
        };
        for read in startup_observed_state_reads(manifest, world.scope.members, &governed.sites) {
            let to = match &read.alias {
                Some(alias) => imports.named(tables.of(manifest), alias),
                None => resources.resolve(&read.name, module, None, None).map(|found| found.index),
            };
            match to {
                Some(to) => drop(deps[node].insert(to)),
                None => undrawn(&read.name, root, gaps),
            }
        }
    }
    Structure { nodes, deps }
}

/// What an import waits for by name: each instance it hands its library, each need or fulfilment a
/// supply names whole, and each resource a field-by-field supply reads. What is written through an alias
/// waits for the import of that alias.
fn supplied_targets(import: &Value) -> Vec<String> {
    let supplied = read_supplied_resources(import).into_iter().flat_map(|supplied| supplied.values()).filter_map(|value| {
        let text = |key: &str| value.get(key).and_then(Value::as_str);
        let alias = text("alias").filter(|alias| !alias.is_empty() && *alias != "Self");
        is_resolved_reference(value).then(|| alias.or(text("name")))?.map(str::to_string)
    });
    let needs = read_supplied_needs(import).into_iter().flat_map(|supplied| supplied.values()).flat_map(|value| match need_supply_of(value) {
        NeedSupply::Whole(target) => vec![target.alias.filter(|alias| alias != "Self").unwrap_or(target.name)],
        NeedSupply::Fields(fields) => cel_resource_reads(fields),
        NeedSupply::Invalid => Vec::new(),
    });
    supplied.chain(needs).collect()
}

/// `scopedCycles`: the loops among one scope's members, each scope on its own. A scope's members are
/// created when it opens, in an order of their own, so a member holding a sibling that holds it back can
/// never be created; anything else one holds exists before the scope opens.
pub fn scoped_cycles<'a>(graph: &CallGraph<'a>) -> Vec<Vec<&'a Value>> {
    let mut groups: IndexMap<(usize, &str), Vec<usize>> = IndexMap::new();
    for (index, node) in graph.nodes.iter().enumerate() {
        if let Some(scope) = &node.scope {
            groups.entry((scope.owner, &scope.field)).or_default().push(index);
        }
    }
    let mut deps: Vec<IndexSet<usize>> = vec![IndexSet::new(); graph.nodes.len()];
    for edge in graph.edges.iter().filter(|edge| edge.step.is_none() && !edge.nested && !edge.module_call && edge.needs_instance()) {
        let Some(to) = edge.to else { continue };
        if graph.nodes[edge.from].scope.is_some() && graph.nodes[edge.from].scope == graph.nodes[to].scope {
            deps[edge.from].insert(to);
        }
    }
    let loops = groups.values().flat_map(|members| dependency_loops(members, &deps, None));
    loops.map(|found| found.into_iter().map(|node| graph.nodes[node].manifest).collect()).collect()
}

/// A loop as a message, naming each declaration as its file spells it.
pub fn format_cycle(cycle: &[&Value]) -> String {
    let shown = |node: &Value| {
        format!("{} \"{}\"", printed_kind_in(kind_of(node).unwrap_or_default(), declared_module(node)), name_of(node).unwrap_or_default())
    };
    let mut lines = vec!["Circular dependency detected:".to_string()];
    lines.extend(cycle.iter().enumerate().map(|(at, node)| format!("{}{}", if at == 0 { "  " } else { "    → " }, shown(node))));
    if let Some(through) = cycle.iter().find(|node| is_import(node)) {
        lines.push(format!(
            "Import '{}' initializes after the resources it is handed, and an instance it exports exists only once it has initialized — so a resource handed to it cannot hold one of its exports. Move what is exported into a module that borrows nothing from the importer.",
            name_of(through).unwrap_or_default()
        ));
    }
    lines.join("\n")
}

/// `creationOrder`: the order the declarations are created in — each after what it waits for, and after
/// the import or the definition its kind, or its `extends:`, is spelled through and every import a
/// reference it holds is written through. Those are soft: they order and never loop, so where only they
/// hold the sort back the first declaration with nothing left to wait for goes next.
fn creation_order<'a>(roots: &'a [Value], structure: &Structure<'a>, tables: AliasTables) -> Vec<&'a Value> {
    let node_of: HashMap<*const Value, usize> = structure.nodes.iter().enumerate().map(|(index, node)| (node.manifest as *const Value, index)).collect();
    // In written order, so what has nothing between it keeps the order it was written in.
    let mut all: IndexMap<NodeId, (&'a Value, Option<usize>)> = IndexMap::new();
    let mut imports = ImportsByAlias::default();
    let mut definitions: HashMap<String, usize> = HashMap::new();
    for manifest in roots {
        let (Some(name), Some(kind)) = (name_of(manifest), kind_of(manifest)) else { continue };
        let node = node_of.get(&(manifest as *const Value)).copied();
        if is_module_document(kind) || (node.is_none() && !is_import(manifest) && !is_kind_document(manifest)) {
            continue;
        }
        let entry = all.entry(node_id_for(manifest));
        let at = entry.index();
        entry.or_insert((manifest, node));
        if is_import(manifest) {
            imports.add(tables.of(manifest), name, at);
        } else if let Some(module) = declared_module(manifest).filter(|module| !module.is_empty() && is_kind_document(manifest)) {
            definitions.insert(format!("{module}.{name}"), at);
        }
    }
    // Where each node of the boot graph stands.
    let place: Vec<usize> = structure
        .nodes
        .iter()
        .enumerate()
        .map(|(index, node)| {
            let entry = all.entry(node_id_for(node.manifest));
            let at = entry.index();
            *entry.or_insert((node.manifest, Some(index))) = (node.manifest, Some(index));
            at
        })
        .collect();
    let hard: Vec<Vec<usize>> = all.values().map(|(_, node)| node.iter().flat_map(|node| &structure.deps[*node]).map(|to| place[*to]).collect()).collect();
    let declaration_of = |kind: &str, table: &AliasResolver| -> Option<usize> {
        let (prefix, _) = kind.split_once('.').filter(|(prefix, _)| !prefix.is_empty())?;
        imports.named(table, prefix).or_else(|| definitions.get(&table.resolve_kind(kind).unwrap_or_else(|| kind.to_string())).copied())
    };
    let mut unmet: Vec<IndexSet<usize>> = Vec::with_capacity(all.len());
    let mut dependents: Vec<IndexSet<usize>> = vec![IndexSet::new(); all.len()];
    for (at, (manifest, _)) in all.values().enumerate() {
        let table = tables.of(manifest);
        let mut waits: IndexSet<usize> = hard[at].iter().copied().collect();
        let declared = [kind_of(manifest), manifest.get("extends").and_then(Value::as_str)];
        waits.extend(declared.into_iter().flatten().filter_map(|kind| declaration_of(kind, table)).filter(|to| *to != at));
        if !is_import(manifest) {
            waits.extend(referenced_aliases(manifest).iter().filter_map(|alias| imports.named(table, alias)).filter(|to| *to != at));
        }
        for to in &waits {
            dependents[*to].insert(at);
        }
        unmet.push(waits);
    }
    let mut queue: VecDeque<usize> = (0..all.len()).filter(|at| unmet[*at].is_empty()).collect();
    let mut done = vec![false; all.len()];
    let mut order = Vec::with_capacity(all.len());
    while order.len() < all.len() {
        let next = queue.pop_front().or_else(|| (0..all.len()).find(|at| !done[*at] && hard[*at].iter().all(|to| done[*to])));
        // What is waited for never loops, so something always has nothing left to wait for.
        let Some(at) = next else { break };
        if std::mem::replace(&mut done[at], true) {
            continue;
        }
        order.push(all[at].0);
        for &dependent in &dependents[at] {
            if unmet[dependent].swap_remove(&at) && unmet[dependent].is_empty() && !done[dependent] {
                queue.push_back(dependent);
            }
        }
    }
    order
}

/// Every import alias a reference in `manifest` is written through.
fn referenced_aliases(manifest: &Value) -> IndexSet<String> {
    let mut found = IndexSet::new();
    for (_, sentinel) in own_tagged_values(manifest, &NO_SCOPE_MEMBERS, &|_| true) {
        found.extend(ref_sentinel_target(sentinel).and_then(|target| target.alias).filter(|alias| alias != "Self"));
    }
    let mut pending = vec![manifest];
    while let Some(value) = pending.pop() {
        if is_resolved_reference(value) {
            found.extend(value.get("alias").and_then(Value::as_str).filter(|alias| *alias != "Self").map(str::to_string));
        }
        match value {
            Value::Object(map) => pending.extend(map.values()),
            Value::Array(items) => pending.extend(items),
            _ => {}
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 10,000 nodes each waiting for the next, the last for the one halfway: both searches end on the
    /// heap, at the second half.
    #[test]
    fn finds_a_long_loop_whole() {
        let nodes = 10_000;
        let deps: Vec<IndexSet<usize>> = (0..nodes).map(|node| IndexSet::from([if node + 1 < nodes { node + 1 } else { nodes / 2 }])).collect();
        let all: Vec<usize> = (0..nodes).collect();
        let found: Vec<usize> = (nodes / 2..nodes).chain([nodes / 2]).collect();
        assert!(first_loop(&all, &deps, &|_| true).as_ref() == Some(&found));
        assert!(dependency_loops(&all, &deps, None) == [found]);
    }

    /// The component a search from the first node enters reports the loop that search finds, every other
    /// its own from its first member.
    #[test]
    fn reports_one_loop_per_component() {
        let deps: Vec<IndexSet<usize>> = [vec![2], vec![2], vec![1], vec![4, 5], vec![3], vec![3], vec![6]].into_iter().map(IndexSet::from_iter).collect();
        let all: Vec<usize> = (0..deps.len()).collect();
        let first = first_loop(&all, &deps, &|_| true).expect("a loop");
        assert_eq!(dependency_loops(&all, &deps, Some(&first)), [vec![2, 1, 2], vec![3, 4, 3], vec![6, 6]]);
    }
}
