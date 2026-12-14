//! The set every pass over a module reads. A PARTIAL twin of
//! `../../nodejs/src/assemble-analyzed-set.ts`: `assembleAnalyzedSet` over the entry module's own
//! declarations — Phase 2, the inline declarations extracted from reference slots and step bodies,
//! then the `x-telo-scope` members collected as declarations of their holder's module — and Phase
//! 2.6, the named shapes' schemas registered under their ids (`registerNamedShapeSchemas`). Phase
//! 2.5, the `!ref` resolution through the scoped name resolver, belongs between Phase 2 and the
//! scope members and is owed to 3b-7b Part B with the instance half of flatten, so no reader here
//! reads a reference value; the template-body-entry queue of Phase 2 is owed to 3d-18.
//!
//! A holder whose reach is not read (`ReachUnread`) is skipped whole by Phase 2 and by the
//! scope-member collection, so the declarations Node draws out of it are not in the set; each skip
//! is recorded with its module and reason ([`AnalyzedSet::unread_holders`]). The general rule: a
//! reader over the analyzed set that would answer "none" for an identity a recorded module could
//! declare answers unread instead, for the recorded reason, and is silent there — the named-shape
//! reader for that module's ids it does not hold (`Unread::HolderReach`), the scoped-import index
//! for that module's aliases from the holder on (`ScopedImportReading::HolderReach`). Each reason
//! is lifted by its owner: a value at a slot holding an expression 3b-7b Part A, a library shape's
//! `extends` 3b-7b Part B, a keyed translations declaration 3d-16, a choice or a repeat 3e-19, a
//! need type 3e-20.

use indexmap::IndexMap;
use serde_json::Value;

use telorun_sdk_core::canonical_type_schema_id;

use crate::definition_reference_reach::ReachUnread;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Synthesized;
use crate::named_shape_reader::Unread;
use crate::types::{kind_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::normalize_inline_resources::{normalize_inline_resources, value_at, Location, NormalizeScope};
use crate::scope_members::{collect_scope_members, ScopeMember, ScopeMembers};
use crate::rewrite_synthetic_origins::SyntheticOrigins;

/// One declaration of the analyzed set, as a pass reads it.
pub struct AnalyzedDeclaration<'a> {
    pub manifest: &'a Value,
    /// The module declaring it.
    pub module: Option<&'a str>,
    /// Its `metadata.source`: a file, a scope member's token, or none for an extraction.
    pub source: Option<&'a str>,
}

/// A holder Phase 2 or the scope-member collection skipped whole: where it is, the module
/// declaring it, and why its reach is not read.
#[derive(Debug, Clone)]
pub struct UnreadHolder {
    pub at: Location,
    pub module: Option<String>,
    pub why: ReachUnread,
}

/// The analyzed set: the module's top-level declarations, the extractions Phase 2 drew out to the
/// top level after them, and the scope members.
pub struct AnalyzedSet {
    /// Each top-level declaration, rewritten in place; the first `written` are the module's own.
    pub roots: Vec<Value>,
    pub written: usize,
    pub members: Vec<ScopeMember>,
    /// Every holder skipped for an unread reach, in the order each skip was met.
    pub unread_holders: Vec<UnreadHolder>,
}

impl AnalyzedSet {
    /// Each module declaring a skipped holder, with the reason whose owner lifts last.
    pub fn holder_reach(&self) -> IndexMap<String, ReachUnread> {
        let mut out: IndexMap<String, ReachUnread> = IndexMap::new();
        for holder in &self.unread_holders {
            let Some(module) = &holder.module else { continue };
            match out.get(module) {
                Some(known) if lifted_at(known) >= lifted_at(&holder.why) => {}
                _ => {
                    out.insert(module.clone(), holder.why.clone());
                }
            }
        }
        out
    }

    /// Why `holder`, a declaration of this set, was skipped; none when it was not.
    pub fn holder_reach_of(&self, holder: &Value) -> Option<ReachUnread> {
        self.unread_holders
            .iter()
            .filter(|unread| value_at(&self.roots, &unread.at).is_some_and(|at| std::ptr::eq(at, holder)))
            .map(|unread| unread.why.clone())
            .max_by_key(lifted_at)
    }

    /// Every declaration: the module's own top-level ones, then [`nested`](Self::nested).
    pub fn declarations(&self) -> Vec<AnalyzedDeclaration<'_>> {
        let mut out: Vec<AnalyzedDeclaration<'_>> = self.roots[..self.written].iter().map(analyzed_declaration).collect();
        out.extend(self.nested());
        out
    }

    /// The declarations Phase 2 drew out to the top level, then every analysed scope member.
    pub fn nested(&self) -> Vec<AnalyzedDeclaration<'_>> {
        let extracted = self.roots[self.written..].iter().map(analyzed_declaration);
        let members =
            self.members.iter().filter(|member| member.analysed).filter_map(|member| value_at(&self.roots, &member.at)).map(analyzed_declaration);
        extracted.chain(members).collect()
    }

    /// The index moving a finding about a scope member into its holder.
    pub fn scope_members(&self) -> ScopeMembers<'_> {
        ScopeMembers::new(&self.roots, &self.members)
    }

    /// The index moving a finding about an extraction to where it was written.
    pub fn origins(&self) -> SyntheticOrigins<'_> {
        SyntheticOrigins::new(&self.roots)
    }
}

fn analyzed_declaration(manifest: &Value) -> AnalyzedDeclaration<'_> {
    let metadata = manifest.get("metadata");
    AnalyzedDeclaration {
        manifest,
        module: metadata.and_then(|metadata| metadata.get("module")).and_then(Value::as_str),
        source: metadata.and_then(|metadata| metadata.get("source")).and_then(Value::as_str),
    }
}

/// The declarations of `manifests` — the module's own, each stamped with its module and file —
/// with their inline declarations extracted, and the scope members collected from them.
pub fn assemble_analyzed_set(manifests: Vec<Value>, scope: &NormalizeScope) -> AnalyzedSet {
    let written = manifests.len();
    let mut unread_holders = Vec::new();
    let mut roots = normalize_inline_resources(manifests, scope, &mut unread_holders);
    let members = collect_scope_members(&mut roots, scope.reach, &mut unread_holders);
    AnalyzedSet { roots, written, members, unread_holders }
}

/// Where in the build order the slice lifting `why` stands: of several reasons, the latest owns
/// the silence.
fn lifted_at(why: &ReachUnread) -> u8 {
    match why {
        ReachUnread::SlotValue => 1,
        ReachUnread::Shape(Unread::LibraryExtends) => 2,
        ReachUnread::Shape(Unread::KeyedTranslations) | ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations) => 3,
        ReachUnread::Shape(Unread::EntryExpansion | Unread::LibraryExpansion) => 4,
        ReachUnread::SynthesizedKind(Synthesized::NeedType) => 5,
        ReachUnread::Shape(Unread::HolderReach(why)) => lifted_at(why),
    }
}

/// One named shape Phase 2.6 registers: its module and name, the schema registered — its
/// `extends` parents folded, as the kernel registers it — and, for one of the analysis's own
/// declarations, the declaration and its file, where a collision is reported. A library's shape is
/// judged by its own verdict.
pub struct NamedShapeRegistration<'a> {
    pub module: String,
    pub name: String,
    pub schema: Value,
    pub declared: Option<(&'a Value, Option<&'a str>)>,
}

/// Phase 2.6: each named shape's schema registered under its canonical module-scoped id; one of
/// the analysis's own declarations whose id a kind already claims is a `DUPLICATE_SCHEMA_ID`
/// finding.
pub fn register_named_shape_schemas(defs: &DefinitionRegistry, shapes: &[NamedShapeRegistration]) -> Vec<AnalysisDiagnostic> {
    let mut duplicates = Vec::new();
    for shape in shapes {
        // Kinds and named types share one `telo:<module>/<Name>` id space: a collision would
        // leave every `$ref` to that id resolving to the kind's schema.
        if defs.register_named_type_schema(&canonical_type_schema_id(&shape.module, &shape.name), &shape.schema) {
            continue;
        }
        if let Some((manifest, source)) = shape.declared {
            duplicates.push(duplicate_schema_id_diagnostic(manifest, &shape.module, &shape.name, source));
        }
    }
    duplicates
}

pub fn duplicate_schema_id_diagnostic(m: &Value, own_module: &str, type_name: &str, source: Option<&str>) -> AnalysisDiagnostic {
    let id = canonical_type_schema_id(own_module, type_name);
    AnalysisDiagnostic::error(
        "DUPLICATE_SCHEMA_ID",
        format!(
            "Type '{type_name}' collides with the kind '{own_module}.{type_name}': both claim the schema id '{id}'. A '$ref' to it would resolve to the kind's schema. Rename one of them."
        ),
        DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind_of(m).unwrap_or_default().to_string(), name: type_name.to_string() }),
            file_path: source.map(str::to_string),
            path: Some("metadata.name".to_string()),
            ..Default::default()
        },
    )
}
