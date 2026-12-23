//! The set every pass over a module reads. A PARTIAL twin of
//! `../../nodejs/src/assemble-analyzed-set.ts`: `assembleAnalyzedSet` over the flattened set —
//! Phase 2, the inline declarations extracted from reference slots and step bodies; Phase 2.5,
//! every `!ref` sentinel resolved through the scopes it is written in (`resolve_ref_sentinels`);
//! then the `x-telo-scope` members collected as declarations of their holder's module — and Phase
//! 2.6, the named shapes' schemas registered under their ids (`registerNamedShapeSchemas`). The
//! template-body-entry queue of Phase 2 is owed to 3d-18.
//!
//! A holder whose reach is not read (`ReachUnread`) is skipped whole by Phase 2 and by the
//! scope-member collection, and one whose slot value Phase 2 cannot judge (`HolderUnread`) by
//! Phase 2, so the declarations Node draws out of it are not in the set; each skip is recorded
//! with its module and reason ([`AnalyzedSet::unread_holders`]). The general rule: a
//! reader over the analyzed set that would answer "none" for an identity a recorded module could
//! declare answers unread instead, for the recorded reason, and is silent there — the named-shape
//! reader for that module's ids it does not hold (`Unread::HolderReach`), the scoped-import index
//! for that module's aliases from the holder on (`ScopedImportReading::HolderReach`). A `!ref`
//! Phase 2.5 leaves unread — beneath such a holder, or naming a scoped `Telo.Import` — keeps its
//! sentinel and is recorded ([`AnalyzedSet::unread_references`]), so a verdict reading it stays
//! silent. Each reason is lifted by its owner: a value at a slot holding a stand-in 3b-7b2, a
//! keyed translations declaration 3d-16, a choice or a repeat 3e-19, a need type 3e-20, a scoped
//! import 3b-7c.

use indexmap::IndexMap;
use serde_json::Value;

use telorun_sdk_core::canonical_type_schema_id;

use crate::definition_reference_reach::ReachUnread;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Synthesized;
use crate::named_shape_reader::Unread;
use crate::types::{kind_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::normalize_inline_resources::{normalize_inline_resources, value_at, Location, NormalizeScope};
use crate::reference_resolution::list_resolution;
use crate::resolve_ref_sentinels::{resolve_ref_sentinels, ScopeSiteSource, UnreadReference};
use crate::scope_members::{collect_scope_members, HeldScopes, ScopeMember, ScopeMembers, NO_SCOPE_MEMBERS};
use crate::rewrite_synthetic_origins::SyntheticOrigins;

/// One declaration of the analyzed set, as a pass reads it.
pub struct AnalyzedDeclaration<'a> {
    pub manifest: &'a Value,
    /// The module declaring it.
    pub module: Option<&'a str>,
    /// Its `metadata.source`: a file, a scope member's token, or none for an extraction.
    pub source: Option<&'a str>,
}

/// Why a holder is skipped whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HolderUnread {
    /// Its reach is not read.
    Reach(ReachUnread),
    /// A value at one of its slots holds a tag other than `!ref`, which only Node's typed
    /// placeholders judge (3b-7b2).
    StandIn,
    /// A slot's value branch reaches a kind whose schema is synthesized, not derived here (a need
    /// type, 3e-20; a keyed translations declaration, 3d-16).
    ValueBranch(Synthesized),
}

impl From<ReachUnread> for HolderUnread {
    fn from(why: ReachUnread) -> Self {
        HolderUnread::Reach(why)
    }
}

/// A holder Phase 2 or the scope-member collection skipped whole: where it is, the module
/// declaring it, and why.
#[derive(Debug, Clone)]
pub struct UnreadHolder {
    pub at: Location,
    pub module: Option<String>,
    pub why: HolderUnread,
}

/// The analyzed set: the flattened set's documents, the extractions Phase 2 drew out to the top
/// level after them, and the scope members.
pub struct AnalyzedSet {
    /// Each top-level declaration, rewritten in place; the first `written` are the flattened set's.
    pub roots: Vec<Value>,
    pub written: usize,
    pub members: Vec<ScopeMember>,
    /// The scopes each holder the member collection walked declares.
    pub held_scopes: Vec<HeldScopes>,
    /// Every holder skipped for an unread reach, in the order each skip was met.
    pub unread_holders: Vec<UnreadHolder>,
    /// Every `!ref` Phase 2.5 left unread, its sentinel in place; `resource` indexes `roots`.
    pub unread_references: Vec<UnreadReference>,
}

impl AnalyzedSet {
    /// Each module declaring a skipped holder, with the reason whose owner lifts last.
    pub fn holder_reach(&self) -> IndexMap<String, HolderUnread> {
        let mut out: IndexMap<String, HolderUnread> = IndexMap::new();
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
    pub fn holder_reach_of(&self, holder: &Value) -> Option<HolderUnread> {
        self.unread_holders
            .iter()
            .filter(|unread| value_at(&self.roots, &unread.at).is_some_and(|at| std::ptr::eq(at, holder)))
            .map(|unread| unread.why.clone())
            .max_by_key(lifted_at)
    }

    /// Every declaration: the flattened set's, then [`nested`](Self::nested).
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
        ScopeMembers::new(&self.roots, &self.members, &self.held_scopes)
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

/// The declarations of `manifests` — the flattened set, each stamped with its module and file —
/// with their inline declarations extracted and their `!ref` sentinels resolved, and the scope
/// members collected from them.
pub fn assemble_analyzed_set(manifests: Vec<Value>, scope: &NormalizeScope) -> AnalyzedSet {
    let written = manifests.len();
    let mut unread_holders = Vec::new();
    // Phase 2: inline declarations extracted into first-class ones, each stamped with its
    // holder's module.
    let mut roots = normalize_inline_resources(manifests, scope, &mut unread_holders);
    // Phase 2.5: every sentinel resolved where it is written, the extractions' included.
    let mut resolution = list_resolution(&roots, &[], &NO_SCOPE_MEMBERS);
    let sites: &dyn ScopeSiteSource = scope.reach;
    let unread_references =
        resolve_ref_sentinels(&mut roots, Some(scope.aliases), Some(scope.aliases_by_module), &mut resolution, Some(sites), &NO_SCOPE_MEMBERS);
    let collected = collect_scope_members(&mut roots, scope.reach, &mut unread_holders);
    AnalyzedSet { roots, written, members: collected.members, held_scopes: collected.held, unread_holders, unread_references }
}

/// Where in the build order the slice lifting `why` stands: of several reasons, the latest owns
/// the silence.
fn lifted_at(why: &HolderUnread) -> u8 {
    match why {
        HolderUnread::StandIn => 1,
        HolderUnread::ValueBranch(why) | HolderUnread::Reach(ReachUnread::SynthesizedKind(why)) => synthesized_lifted_at(*why),
        HolderUnread::Reach(ReachUnread::Shape(Unread::KeyedTranslations)) => 3,
        HolderUnread::Reach(ReachUnread::Shape(Unread::EntryExpansion | Unread::LibraryExpansion)) => 4,
        HolderUnread::Reach(ReachUnread::Shape(Unread::HolderReach(why))) => lifted_at(why),
    }
}

fn synthesized_lifted_at(why: Synthesized) -> u8 {
    match why {
        Synthesized::KeyedTranslations => 3,
        Synthesized::NeedType => 5,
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
