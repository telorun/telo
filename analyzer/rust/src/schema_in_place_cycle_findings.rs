//! `SCHEMA_IN_PLACE_CYCLE` at the declarations this analyzer judges: each `variables:` /
//! `secrets:` entry of a module document, recursing in place through its own references, and the
//! in-place cycles of the kind documents' schemas and of the named shapes, each one finding at the
//! declaration it starts from; and `SCHEMA_COMPILE_ERROR` for each local reference of a module
//! input or a need type's documents naming no node of the document it is written in. Mirrors
//! `../../nodejs/src/schema-in-place-cycle-findings.ts` over one configuration — every node and
//! edge held, as Node's plain analysis reads it; a reference to an id the named-shape reader does
//! not read adds no edge. While the named-shape reader is not read (an entry module writing a
//! choice or a repeat, 3e-19) only the documents making no reference out of themselves are judged.
//! The kind documents are the declaration plane's — what Node's analysed set holds of them — each
//! schema read canonical in its declaring module, as Node reads one whose registered copy holds a `!ref`; the registered copy differs from it only in the
//! kinds its annotations name and the structural shapes it composes, neither of which holds a
//! reference. The entry's own are reported where written, an imported library's at the entry's
//! `imports:` entry first reaching it, since the kernel refuses the import all the same.
//!
//! The graph is the reader's (`schema_in_place_cycle`) over reference nodes, a named shape's
//! nodes read through the named-shape reader. A cycle is found at its first node in written
//! order: where a node lies on a cycle of nodes written after it.

use std::collections::{HashMap, HashSet, VecDeque};

use serde_json::Value;

use telorun_sdk_core::parse_canonical_type_schema_id;
use crate::document_findings::KindDocumentScope;
use crate::named_shape_reader::ShapeAnswer;
use crate::module_alias_scope::declaring_module_scope;
use crate::resolve_schema_type_refs::canonical_named_shape_schema;
use crate::schema_in_place_cycle::{canonical_pointer, in_place_references, written_references, InPlaceHop, InPlaceTarget};
use crate::schema_reference::schema_reference_parts;
use crate::kind_document_problem::{kind_document_problem_diagnostic, KindDocumentProblem};
use crate::loaded_types::LoadedGraph;
use crate::kind_spelling::canonical_kind_name;
use crate::module_documents::loaded_libraries;
use crate::reaching_import::{import_reach, ImportReach};
use crate::schema_in_place_cycle::{in_place_cycle_message, SCHEMA_IN_PLACE_CYCLE};
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, AnalysisDiagnostic};
use crate::validate_extends::KindDocument;
use crate::validated_schemas::{
    dangling_local_references, definition_schema_documents, local_in_place_cycles, module_input_schema_documents,
    DocumentKey, SchemaDocument,
};

/// The kind documents whose schemas are judged: those whose definition this analysis reads.
const KIND_DOCUMENTS: &[&str] = &["Telo.Definition", "Telo.Abstract", "Telo.NeedType"];

/// The code a schema no validator can compile is refused with.
const SCHEMA_COMPILE_ERROR: &str = "SCHEMA_COMPILE_ERROR";

/// One `SCHEMA_COMPILE_ERROR` per local reference of `documents` naming no node of the document
/// it is written in, at the reference, owned by `name`.
fn dangling_reference_problems(name: &str, documents: &[SchemaDocument]) -> Vec<KindDocumentProblem> {
    dangling_local_references(documents)
        .into_iter()
        .map(|reference| {
            let keys: String = reference
                .keys
                .iter()
                .map(|key| match key {
                    DocumentKey::Index(index) => format!("[{index}]"),
                    DocumentKey::Name(name) => format!(".{name}"),
                })
                .collect();
            KindDocumentProblem {
                code: SCHEMA_COMPILE_ERROR,
                path: format!("{}{keys}.$ref", reference.path),
                message: format!(
                    "'{name}': the schema at '{path}' does not compile: its $ref '{reference}' names no node of it. A '#' reference is read from the root of '{path}', which is a schema of its own.",
                    path = reference.path,
                    reference = reference.reference,
                ),
            }
        })
        .collect()
}

/// `moduleInputCycleDiagnostics`: for each `variables:` / `secrets:` entry of a module document
/// recursing in place through its own references — an entry is a document of its own, which
/// nothing else references — `SCHEMA_IN_PLACE_CYCLE`, and `SCHEMA_COMPILE_ERROR` for each local
/// reference in one naming nothing in it. The entry's own modules' at the entry, an imported
/// library's at the entry's `imports:` entry first reaching it.
pub fn module_input_cycle_diagnostics(graph: &LoadedGraph) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    let mut out = Vec::new();
    let libraries = loaded_libraries(graph);
    let reached = libraries.iter().filter(|library| reach.of(library.identity).is_some()).map(|library| library.module);
    for module in std::iter::once(graph.entry()).chain(reached) {
        for file in module.files() {
            for document in file.documents() {
                if !kind_of(document).is_some_and(is_module_document) {
                    continue;
                }
                let documents = module_input_schema_documents(document);
                let name = name_of(document).unwrap_or_default();
                let report =
                    |problem: KindDocumentProblem| kind_document_problem_diagnostic(document, Some(name), Some(&file.source), &problem, &reach);
                for cycle in local_in_place_cycles(&documents) {
                    let message = in_place_cycle_message(&format!("'{name}'"), &cycle.cycle, &|document| document.to_string());
                    out.push(report(KindDocumentProblem { code: SCHEMA_IN_PLACE_CYCLE, path: cycle.path.clone(), message }));
                }
                out.extend(dangling_reference_problems(name, &documents).into_iter().map(report));
            }
        }
    }
    out
}

/// Who a document of the graph is, and where a cycle found at it is reported.
enum Owner<'g> {
    /// A kind document's schema field.
    Kind { manifest: &'g Value, source: &'g str, module: Option<&'g str>, name: &'g str, path: String },
    /// A named shape, by canonical id.
    Shape { id: String },
}

/// A document of the graph: a kind document's schema field, or a named shape read by its class.
struct Document<'g> {
    key: String,
    owner: Owner<'g>,
    module: Option<String>,
    schema: Value,
}

impl Document<'_> {
    /// The document's name in a message read from `from`.
    fn label(&self, from: Option<&str>) -> String {
        match &self.owner {
            Owner::Kind { path, .. } => path.clone(),
            Owner::Shape { id } => match parse_canonical_type_schema_id(id) {
                Some((module, name)) if Some(module) == from => name.to_string(),
                Some((module, name)) => canonical_kind_name(&format!("{module}.{name}")),
                None => id.clone(),
            },
        }
    }
}

/// A reference node: the document writing it, where, and what it names.
struct Node {
    document: usize,
    at: String,
    reference: String,
}

/// An edge of the graph: the node it reaches and the hop it takes.
#[derive(Clone)]
struct Edge {
    node: usize,
    hop: InPlaceHop,
}

/// `cycleJudgedKinds`: the kind documents of `kinds` whose cycles are found — the first of each
/// module and name.
pub fn cycle_judged_kinds<'k, 'g>(kinds: &'k [KindDocument<'g>], reach: &ImportReach, scope: &KindDocumentScope) -> Vec<&'k KindDocument<'g>> {
    let mut judged: HashSet<(&str, &str)> = HashSet::new();
    let mut out = Vec::new();
    for kind in kinds {
        let own = kind.module.is_none_or(|module| scope.root_modules.contains(module));
        let reported = own || kind.module.is_some_and(|module| reach.of(module).is_some());
        if reported
            && kind_of(kind.manifest).is_some_and(|name| KIND_DOCUMENTS.contains(&name))
            && judged.insert((kind.module.unwrap_or_default(), name_of(kind.manifest).unwrap_or_default()))
        {
            out.push(kind);
        }
    }
    out
}

/// `shapeCycleReportedWhere`: whether a cycle of the named shape `id` is reported at a
/// declaration of it.
pub fn is_shape_cycle_reported(graph: &LoadedGraph, scope: &KindDocumentScope, id: &str) -> bool {
    parse_canonical_type_schema_id(id).is_some_and(|(module, type_name)| shape_declaration(graph, scope, id, module, type_name).is_some())
}

/// `schemaInPlaceCycleFindings`, the kind stage: the cycles of the kind documents' schemas and
/// of the named shapes, and a need type's local references naming nothing.
pub fn schema_in_place_cycle_findings<'g>(graph: &'g LoadedGraph, kinds: &[KindDocument<'g>], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    let shapes = scope.shapes;
    let canonical_in = |schema: &Value, module: Option<&str>| -> Value {
        let Some(module) = module else { return schema.clone() };
        let module_scope = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
        canonical_named_shape_schema(schema, module, module_scope)
    };

    let mut out = Vec::new();
    let mut documents: Vec<Document> = Vec::new();
    for kind in cycle_judged_kinds(kinds, &reach, scope) {
        let (m, module_name) = (kind.manifest, kind.module);
        let name = name_of(m).unwrap_or_default();
        let schemas = definition_schema_documents(m);
        if kind_of(m) == Some("Telo.NeedType") {
            for problem in dangling_reference_problems(name, &schemas) {
                out.push(kind_document_problem_diagnostic(m, module_name, Some(kind.source), &problem, &reach));
            }
        }
        for SchemaDocument { path, schema } in schemas {
            // While the shapes are not read, a cycle through one is not known, nor so which cycle
            // of a document that references one Node words.
            if shapes.unread_reason().is_some() && written_references(&schema).iter().any(|written| !written.reference.starts_with('#')) {
                continue;
            }
            documents.push(Document {
                key: serde_json::to_string(&("kind", module_name.unwrap_or_default(), name, &path)).expect("a key"),
                module: module_name.map(str::to_string),
                schema: canonical_in(&schema, module_name),
                owner: Owner::Kind { manifest: m, source: kind.source, module: module_name, name, path },
            });
        }
    }
    for id in shapes.declared_ids() {
        let Some((module, _)) = parse_canonical_type_schema_id(&id) else { continue };
        // The reader's schema is already canonical in its module; canonicalizing it again would
        // re-read a minted id as written.
        let ShapeAnswer::Present([class, ..]) = shapes.answer(&id) else { continue };
        documents.push(Document {
            key: id.clone(),
            module: Some(module.to_string()),
            schema: class.schema.clone(),
            owner: Owner::Shape { id: id.clone() },
        });
    }
    let by_key: HashMap<&str, usize> = documents.iter().enumerate().map(|(i, document)| (document.key.as_str(), i)).collect();

    // Every reference node, in written order.
    let mut nodes: Vec<Node> = Vec::new();
    let mut node_at: HashMap<(usize, String), usize> = HashMap::new();
    for (index, document) in documents.iter().enumerate() {
        for written in written_references(&document.schema) {
            node_at.insert((index, written.at.clone()), nodes.len());
            nodes.push(Node { document: index, at: written.at, reference: written.reference });
        }
    }

    // Where each node's reference lands, and the nodes it reaches there.
    let successors: Vec<Vec<Edge>> = nodes
        .iter()
        .map(|node| {
            let parts = schema_reference_parts(&node.reference);
            let target = match parts.shape {
                None => Some((node.document, canonical_pointer(parts.pointer))),
                // An id not read, or absent, adds no edge.
                Some(shape) => match shapes.answer(shape) {
                    ShapeAnswer::Present(_) => by_key.get(shape).map(|document| (*document, canonical_pointer(parts.pointer))),
                    ShapeAnswer::Absent | ShapeAnswer::NotRead(_) => None,
                },
            };
            let Some((target_document, pointer)) = target else { return Vec::new() };
            let hop = InPlaceHop {
                document: documents[node.document].key.clone(),
                at: node.at.clone(),
                reference: node.reference.clone(),
                target: InPlaceTarget { document: documents[target_document].key.clone(), pointer: pointer.clone() },
            };
            in_place_references(&documents[target_document].schema, &pointer)
                .into_iter()
                .filter_map(|reference| node_at.get(&(target_document, reference.at)).map(|next| Edge { node: *next, hop: hop.clone() }))
                .collect()
        })
        .collect();

    let components = cyclic_components(nodes.len(), &successors);

    // Whether each node lies on a cycle of the nodes written after it.
    let on_cycle: Vec<bool> = (0..nodes.len())
        .map(|node| {
            let Some(component) = components[node] else { return false };
            let within = |next: usize| components[next] == Some(component) && next >= node;
            let mut reached: HashSet<usize> = HashSet::new();
            let mut pending: Vec<usize> = Vec::new();
            for edge in successors[node].iter().filter(|edge| within(edge.node)) {
                if reached.insert(edge.node) {
                    pending.push(edge.node);
                }
            }
            while let Some(from) = pending.pop() {
                if from == node {
                    continue;
                }
                for edge in successors[from].iter().filter(|edge| within(edge.node)) {
                    if reached.insert(edge.node) {
                        pending.push(edge.node);
                    }
                }
            }
            reached.contains(&node)
        })
        .collect();

    // The hops of a cycle from `start` back to it among the nodes written after it.
    let cycle_at = |start: usize| -> Option<Vec<InPlaceHop>> {
        let mut parent: HashMap<usize, (usize, InPlaceHop)> = HashMap::new();
        let mut queue = VecDeque::from([start]);
        let mut seen = HashSet::from([start]);
        while let Some(node) = queue.pop_front() {
            for edge in &successors[node] {
                if edge.node < start {
                    continue;
                }
                if edge.node == start {
                    let mut hops = vec![edge.hop.clone()];
                    let mut at = node;
                    while at != start {
                        let (from, hop) = &parent[&at];
                        hops.insert(0, hop.clone());
                        at = *from;
                    }
                    return Some(hops);
                }
                if seen.insert(edge.node) {
                    parent.insert(edge.node, (node, edge.hop.clone()));
                    queue.push_back(edge.node);
                }
            }
        }
        None
    };

    for (index, document) in documents.iter().enumerate() {
        let Some(hops) = (0..nodes.len()).filter(|node| nodes[*node].document == index && on_cycle[*node]).find_map(cycle_at) else {
            continue;
        };
        let from = document.module.as_deref();
        let label = |key: &str| by_key.get(key).map(|document| documents[*document].label(from)).unwrap_or_else(|| key.to_string());
        match &document.owner {
            Owner::Kind { manifest, source, module, name, path } => {
                let message = in_place_cycle_message(&format!("'{name}'"), &hops, &label);
                let problem = KindDocumentProblem { code: SCHEMA_IN_PLACE_CYCLE, path: path.clone(), message };
                out.push(kind_document_problem_diagnostic(manifest, *module, Some(source), &problem, &reach));
            }
            Owner::Shape { id } => {
                let Some((module, type_name)) = parse_canonical_type_schema_id(id) else { continue };
                let Some((declared, source)) = shape_declaration(graph, scope, id, module, type_name) else { continue };
                let message = in_place_cycle_message(&format!("'{type_name}'"), &hops, &label);
                let problem = KindDocumentProblem { code: SCHEMA_IN_PLACE_CYCLE, path: "schema".to_string(), message };
                out.push(kind_document_problem_diagnostic(declared, Some(module), source, &problem, &reach));
            }
        }
    }
    out
}

/// Where the named shape `id` is declared: the analysis's own declaration, else the document of
/// its library declaring a schema under its name.
fn shape_declaration<'a, 'g: 'a>(
    graph: &'a LoadedGraph,
    scope: &'a KindDocumentScope<'_, 'g, '_>,
    id: &str,
    module: &str,
    type_name: &str,
) -> Option<(&'a Value, Option<&'a str>)> {
    if let Some(declaration) = scope.shapes.declarations_of(id).first() {
        return Some((declaration.manifest, declaration.source));
    }
    let library = loaded_libraries(graph).into_iter().find(|library| library.identity == module)?;
    library
        .documents()
        .find(|(document, _)| name_of(document) == Some(type_name) && document.get("schema").is_some())
        .map(|(document, source)| (document, Some(source)))
}

/// The nodes lying on a cycle of the graph, each mapped to its strongly connected component —
/// Tarjan's algorithm, iterative. A component of one node is cyclic only when the node is its own
/// successor.
fn cyclic_components(count: usize, successors: &[Vec<Edge>]) -> Vec<Option<usize>> {
    struct Tarjan {
        index: Vec<Option<usize>>,
        low: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        work: Vec<(usize, usize)>,
        counter: usize,
    }
    impl Tarjan {
        fn open(&mut self, node: usize) {
            self.index[node] = Some(self.counter);
            self.low[node] = self.counter;
            self.counter += 1;
            self.stack.push(node);
            self.on_stack[node] = true;
            self.work.push((node, 0));
        }
    }
    let mut state =
        Tarjan { index: vec![None; count], low: vec![0; count], on_stack: vec![false; count], stack: Vec::new(), work: Vec::new(), counter: 0 };
    let mut out: Vec<Option<usize>> = vec![None; count];
    let mut component = 0;
    for root in 0..count {
        if state.index[root].is_some() {
            continue;
        }
        state.open(root);
        while let Some(&(node, next)) = state.work.last() {
            if next < successors[node].len() {
                state.work.last_mut().expect("a frame").1 += 1;
                let successor = successors[node][next].node;
                match state.index[successor] {
                    None => state.open(successor),
                    Some(index) if state.on_stack[successor] => state.low[node] = state.low[node].min(index),
                    Some(_) => {}
                }
                continue;
            }
            state.work.pop();
            if let Some(&(parent, _)) = state.work.last() {
                state.low[parent] = state.low[parent].min(state.low[node]);
            }
            if Some(state.low[node]) != state.index[node] {
                continue;
            }
            let mut members = Vec::new();
            loop {
                let member = state.stack.pop().expect("on the stack");
                state.on_stack[member] = false;
                members.push(member);
                if member == node {
                    break;
                }
            }
            let self_loop = members.len() == 1 && successors[node].iter().any(|edge| edge.node == node);
            if members.len() > 1 || self_loop {
                for member in members {
                    out[member] = Some(component);
                }
            }
            component += 1;
        }
    }
    out
}
