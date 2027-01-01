//! The order a kernel creates each module of a load in. Node's is `StaticAnalyzer.prepare`
//! (`../../nodejs/src/analyzer.ts`), which a kernel calls with the manifests it holds and which answers
//! names; the analyzer's entry point there keeps its registry, where here one is read off the graph, so
//! this is a file of its own, asked of the graph a load registered.
//!
//! An order covers one module's own documents, the application's like a library's, as both halves of
//! Node's kernel ask for it: an import is one declaration of the module writing it, and what its library
//! declares is ordered where that library is created. It names each declaration by the graph's own key
//! ([`NodeId`]).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use crate::assemble_analyzed_set::assemble_analyzed_set;
use crate::call_graph::{build_call_graph, CallGraphWorld};
use crate::definition_reference_reach::DefinitionReferenceReach;
use crate::definition_registration::DefinitionRegistration;
use crate::dependency_graph::{build_dependency_graph, format_cycle};
use crate::kind_eval_sites::KindEvalSites;
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::declaring_module_scope;
use crate::module_documents::module_manifest_values;
use crate::module_identity::module_identity_of;
use crate::named_shape_reader::NamedShapeReader;
use crate::node_identity::{node_id_for, NodeId};
use crate::normalize_inline_resources::NormalizeScope;
use crate::reference_site_diagnostics::ReferenceSiteScope;
use crate::types::{AnalysisDiagnostic, DiagnosticSeverity};
use crate::validate_references::validate_references;

/// What orders the creation of one module.
#[derive(Debug, Clone, PartialEq)]
pub enum CreationOrder {
    /// Every declaration after all it waits for: resources, imports, and the kind documents, which a
    /// kernel creates nothing for. `undecided` holds each declaration whose references are not all read,
    /// with the reason: where it stands is where the edges that are read put it.
    Ordered { nodes: Vec<NodeId>, undecided: Vec<(NodeId, String)> },
    /// What is read already loops, and the references of `holder`, the first such declaration, are not
    /// all read, so which loop Node names is unknown.
    Undecided { holder: NodeId, reason: String },
    /// The module's declarations wait for each other: the loop, as a message.
    Cycle(String),
    /// A reference names nothing it may: nothing is ordered, and the documents stand as written.
    /// `refused` holds each such reference's error; `undecided` as above.
    Written { refused: Vec<AnalysisDiagnostic>, undecided: Vec<(NodeId, String)> },
}

/// The order of each module of one load.
pub struct CreationOrders<'w, 'g> {
    graph: &'g LoadedGraph,
    registration: &'w DefinitionRegistration<'g>,
    shapes: &'w NamedShapeReader<'w, 'w, 'g>,
    read: RefCell<HashMap<String, Rc<CreationOrder>>>,
}

impl<'w, 'g> CreationOrders<'w, 'g> {
    /// The orders of `graph`, whose declarations `registration` holds, and the named shapes it declares
    /// as written (`analyzer::written_shape_reader`).
    pub fn new(graph: &'g LoadedGraph, registration: &'w DefinitionRegistration<'g>, shapes: &'w NamedShapeReader<'w, 'w, 'g>) -> Self {
        CreationOrders { graph, registration, shapes, read: RefCell::default() }
    }

    /// The order of the module loaded from `source`, read once. Panics for a source the graph does not
    /// load: no order of it exists, and answering one would say its documents may stand as written.
    pub fn of(&self, source: &str) -> Rc<CreationOrder> {
        if let Some(known) = self.read.borrow().get(source) {
            return known.clone();
        }
        let order = Rc::new(self.prepare(source));
        self.read.borrow_mut().insert(source.to_string(), order.clone());
        order
    }

    /// `prepare`: the order of the module's documents, as its aliases and the tables of the modules
    /// declaring them name their kinds.
    fn prepare(&self, source: &str) -> CreationOrder {
        let module = self.graph.modules.get(source).unwrap_or_else(|| panic!("a creation order is asked of '{source}', which the load's graph does not hold"));
        let identity = module_identity_of(self.graph, source);
        let registration = self.registration;
        let aliases = declaring_module_scope(identity, &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
        let (registry, aliases_by_module) = (&registration.registry, &registration.aliases_by_module);
        let reach = DefinitionReferenceReach::new(registry, aliases, aliases_by_module, self.shapes);
        let set = assemble_analyzed_set(module_manifest_values(module, identity), &NormalizeScope { defs: registry, aliases, aliases_by_module, reach: &reach });
        let members = set.scope_members();
        let scope = ReferenceSiteScope::of(&[], &set, &members, registry, aliases, aliases_by_module);
        let references = validate_references(&scope, &reach, self.shapes);
        let world = CallGraphWorld { scope: &scope, reach: &reach };
        let graph = build_call_graph(world);
        let mut gaps = graph.gaps.clone();
        let dependencies = build_dependency_graph(world, &graph, &KindEvalSites::new(registry, self.shapes), &mut gaps);
        let mut undecided: Vec<(NodeId, String)> = gaps.holders(&set.roots).into_iter().map(|(holder, why)| (holder, why.reason().to_string())).collect();
        let refused: Vec<AnalysisDiagnostic> = references.diagnostics.into_iter().filter(|d| d.severity == Some(DiagnosticSeverity::Error)).collect();
        // No order is taken over a refused reference, and no loop is looked for there.
        if !refused.is_empty() {
            return CreationOrder::Written { refused, undecided };
        }
        match (dependencies.order, dependencies.cycle) {
            (Some(order), _) => CreationOrder::Ordered { nodes: order.into_iter().map(node_id_for).collect(), undecided },
            (None, _) if !undecided.is_empty() => {
                let (holder, reason) = undecided.swap_remove(0);
                CreationOrder::Undecided { holder, reason }
            }
            (None, cycle) => CreationOrder::Cycle(format_cycle(&cycle.unwrap_or_default())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analyzer::written_shape_reader;
    use crate::graph_registration::register_graph_declarations;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{load_graph, ManifestLoader};

    /// Files by path; a directory reads its `telo.yaml`.
    struct Files(HashMap<&'static str, &'static str>);

    impl ManifestSource for Files {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let source = if self.0.contains_key(path) { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(source.as_str()).ok_or_else(|| LoadError::Failed(format!("{path}: not found")))?;
            Ok(ReadManifest { text: text.to_string(), source })
        }
    }

    const KINDS: &str = "kind: Telo.Library
metadata: { name: Kinds }
exports: { kinds: [Link, Placed] }
---
kind: Telo.Definition
metadata: { name: Link }
extends: Telo.Operation
schema: { type: object, properties: { next: { x-telo-ref: { kind: Self.Link, use: dependency } } } }
---
kind: Telo.Definition
metadata: { name: Placed }
extends: Self.Link
schema: { type: object, properties: { place: { x-telo-schema-from: Telo.DurableDirectory/properties/fields } } }
";

    /// The orders of an application beside `KINDS` and the library `lib`.
    fn orders(app: &'static str, lib: &'static str) -> (CreationOrder, CreationOrder) {
        let files = [("/app/telo.yaml", app), ("/app/lib/telo.yaml", lib), ("/app/kinds/telo.yaml", KINDS)];
        let graph = load_graph(&ManifestLoader::new(vec![Box::new(Files(files.into()))]), "/app/telo.yaml").expect("graph loads");
        let registered = register_graph_declarations(&graph);
        let shapes = written_shape_reader(&graph, &registered.registration);
        let orders = CreationOrders::new(&graph, &registered.registration, &shapes);
        let of = |source: &str| CreationOrder::clone(&orders.of(source));
        (of("/app/telo.yaml"), of("/app/lib/telo.yaml"))
    }

    /// Each node as `module name`, the kind documents left out, and the undecided holders' names.
    fn shown(order: &CreationOrder) -> (Vec<String>, Vec<&str>) {
        let CreationOrder::Ordered { nodes, undecided } = order else { panic!("{order:?}") };
        let named = nodes.iter().filter(|node| !node.kind.starts_with("Telo.Definition")).map(|node| format!("{} {}", node.module, node.name));
        (named.collect(), undecided.iter().map(|(holder, _)| holder.name.as_str()).collect())
    }

    const LIB: &str = "kind: Telo.Library
metadata: { name: Store }
imports: { Kinds: ../kinds }
exports: { resources: [db] }
---
kind: Kinds.Link
metadata: { name: db }
next: !ref base
---
kind: Kinds.Link
metadata: { name: base }
";

    /// The application's `db` stands where what holds it puts it, whatever its library exports under that
    /// name: a library's own declarations are in its order alone.
    #[test]
    fn a_librarys_export_of_the_same_name_does_not_move_the_applications_own() {
        let app = "kind: Telo.Application
metadata: { name: App }
imports: { Lib: ./lib, Kinds: ./kinds }
---
kind: Kinds.Link
metadata: { name: holder }
next: !ref db
---
kind: Kinds.Link
metadata: { name: borrower }
next: !ref Lib.db
---
kind: Kinds.Link
metadata: { name: db }
";
        let (application, library) = orders(app, LIB);
        assert_eq!(
            shown(&application),
            (["App Lib", "App Kinds", " App", "App borrower", "App db", "App holder"].map(str::to_string).to_vec(), vec![])
        );
        assert_eq!(shown(&library), (["Store Kinds", " Store", "Store base", "Store db"].map(str::to_string).to_vec(), vec![]));
    }

    /// Each module answers for its own declarations alone: the library's `two` is none of the
    /// application's.
    #[test]
    fn says_which_declarations_an_order_or_a_loop_is_not_told_by() {
        let app = "kind: Telo.Application
metadata: { name: App }
imports: { Lib: ./lib, Kinds: ./kinds }
---
kind: Kinds.Placed
metadata: { name: holder }
place: { path: /var/lib/acme }
next: !ref other
---
kind: Kinds.Placed
metadata: { name: other }
place: { path: /var/lib/acme }
";
        let looping = "kind: Telo.Library
metadata: { name: Looping }
imports: { Kinds: ../kinds }
---
kind: Kinds.Link
metadata: { name: one }
next: !ref one
---
kind: Kinds.Placed
metadata: { name: two }
place: { path: /var/lib/acme }
next: !ref one
";
        let (application, library) = orders(app, looping);
        assert_eq!(shown(&application).1, ["holder"]);
        let CreationOrder::Undecided { holder, reason } = library else { panic!("{library:?}") };
        assert_eq!((holder.name.as_str(), reason.as_str()), ("two", "its kind's schema is one this kernel does not derive"));
    }

    /// A holder whose references are not all read is still told where nothing is ordered.
    #[test]
    fn names_the_undecided_holders_where_a_reference_is_refused() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib }\n";
        let lib = "kind: Telo.Library
metadata: { name: Goods }
imports: { Kinds: ../kinds }
---
kind: Kinds.Link
metadata: { name: lost }
next: !ref nowhere
---
kind: Kinds.Placed
metadata: { name: holder }
place: { path: /var/lib/acme }
next: { kind: Kinds.Link, metadata: { name: held } }
";
        let (_, library) = orders(app, lib);
        let CreationOrder::Written { undecided, .. } = library else { panic!("{library:?}") };
        assert_eq!(undecided.iter().map(|(holder, _)| holder.name.as_str()).collect::<Vec<_>>(), ["holder"]);
    }

    /// As the Node kernel prints it, which spells each kind as its document does.
    #[test]
    fn answers_a_librarys_own_loop_and_no_order_where_a_reference_is_refused() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib, Kinds: ./kinds }\n---\nkind: Kinds.Link\nmetadata: { name: lost }\nnext: !ref nowhere\n";
        let looping = "kind: Telo.Library
metadata: { name: Looping }
imports: { Kinds: ../kinds }
---
kind: Kinds.Link
metadata: { name: one }
next: !ref two
---
kind: Kinds.Link
metadata: { name: two }
next: !ref one
";
        let (application, library) = orders(app, looping);
        let CreationOrder::Written { refused, undecided } = application else { panic!("{application:?}") };
        assert_eq!((refused.iter().map(|d| d.code.as_deref()).collect::<Vec<_>>(), undecided), (vec![Some("UNRESOLVED_REFERENCE")], vec![]));
        let message = "Circular dependency detected:\n  Kinds.Link \"one\"\n    → Kinds.Link \"two\"\n    → Kinds.Link \"one\"";
        assert_eq!(library, CreationOrder::Cycle(message.to_string()));
    }
}
