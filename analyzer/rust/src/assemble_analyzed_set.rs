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
//! reader for the ids of that module such a holder may declare (`Unread::HolderReach`), the
//! scoped-import index for that module's aliases from the holder on
//! (`ScopedImportReading::HolderReach`). A `!ref` Phase 2.5 leaves unread — beneath such a holder,
//! or naming a scoped `Telo.Import` — keeps its sentinel and is recorded
//! ([`AnalyzedSet::unread_references`]), so a verdict reading it stays silent. Each reason is lifted
//! by its owner: a keyed translations declaration 3d-16, a choice or a repeat 3e-19, a need type
//! 3e-20, a scoped import 3b-7c.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use telo_templating::{expansion_tag_of, is_tagged_sentinel, ref_sentinel_verdict, RefVerdict};
use telorun_sdk_core::canonical_type_schema_id;

use crate::definition_reference_reach::ReachUnread;
use crate::definition_registry::DefinitionRegistry;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::Synthesized;
use crate::module_identity::module_identity_of_document;
use crate::named_shape_reader::Unread;
use crate::types::{kind_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::normalize_inline_resources::{normalize_inline_resources, value_at, DeclaredPlace, Location, NormalizeScope, NormalizedResources};
use crate::reference_resolution::list_resolution;
use crate::resolve_ref_sentinels::{resolve_ref_sentinels, ReferenceUnread, ScopeSiteSource, UnreadReference};
use crate::scope_members::{collect_scope_members, HeldScopes, ScopeMember, ScopeMembers, NO_SCOPE_MEMBERS};
use crate::resolved_reference::{is_inline_declaration, is_resolved_reference};
use crate::rewrite_synthetic_origins::SyntheticOrigins;
use crate::scope_declarations::key_text;
use crate::undrawn_names::UndrawnNames;
use crate::value_schema_walk::PathSegment;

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

/// Why no verdict is made of a reference the set holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SiteReferenceUnread {
    /// Phase 2.5 left it unread.
    Unresolved(ReferenceUnread),
    /// Refused where it is written (3e-19).
    Refused,
    /// It names an export a choice of the library declares, or re-exports, which no choice here
    /// decides (3e-19).
    ChosenExport,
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
    /// Every declaration written inside another.
    pub declared_places: Vec<DeclaredPlace>,
    /// Built on the first question about a declaration's place.
    places: OnceCell<Places>,
    /// Built on the first question about a name no declaration answers.
    undrawn: OnceCell<Undrawn>,
}

/// The names the skipped holders of each module may declare, and which modules are the analysis's
/// own.
#[derive(Default)]
struct Undrawn {
    by_module: IndexMap<String, UndrawnNames>,
    own: IndexSet<String>,
}

/// Where each declaration of the set stands, by the address of its value there, which nothing moves
/// once the set is assembled; and what of the set is not read, by where it stands.
struct Places {
    declarations: HashMap<*const Value, Location>,
    skipped: HashMap<*const Value, HolderUnread>,
    /// The indexes of the unread references of each root.
    unread_references: HashMap<usize, Vec<usize>>,
}

impl AnalyzedSet {
    fn places(&self) -> &Places {
        self.places.get_or_init(|| {
            let roots = (0..self.roots.len()).map(|root| Location { root, keys: Vec::new() });
            let members = self.members.iter().map(|member| member.at.clone());
            let mut declarations = HashMap::new();
            for at in roots.chain(members) {
                let Some(value) = value_at(&self.roots, &at) else { continue };
                declarations.entry(value as *const Value).or_insert(at);
            }
            let mut skipped: HashMap<*const Value, HolderUnread> = HashMap::new();
            for holder in &self.unread_holders {
                let Some(value) = value_at(&self.roots, &holder.at) else { continue };
                match skipped.get(&(value as *const Value)) {
                    Some(known) if lifted_at(known) > lifted_at(&holder.why) => {}
                    _ => drop(skipped.insert(value, holder.why.clone())),
                }
            }
            let mut unread_references: HashMap<usize, Vec<usize>> = HashMap::new();
            for (index, reference) in self.unread_references.iter().enumerate() {
                unread_references.entry(reference.resource).or_default().push(index);
            }
            Places { declarations, skipped, unread_references }
        })
    }

    /// Where the declaration the set holds at `at` was written: in a document of the set, at its
    /// place there.
    pub fn written_place_of(&self, at: &Location) -> Location {
        self.declared_places.iter().find(|place| place.at == *at).map_or_else(|| at.clone(), |place| place.written.clone())
    }

    /// Why `holder`, a declaration of this set, was skipped; none when it was not.
    pub fn holder_reach_of(&self, holder: &Value) -> Option<HolderUnread> {
        self.places().skipped.get(&(holder as *const Value)).cloned()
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

    /// The JSON Pointer of each value of `manifest`, a declaration of this set, on which no
    /// verdict is made: a `!ref` Phase 2.5 left unread; one Node refuses where it is written
    /// (`REF_MEMBER_INVALID`, 3e-19), covering what is found at or beneath it; and, in a holder
    /// Phase 2 skipped, each inline declaration it left in place, which Node may extract.
    pub fn unread_values_of(&self, manifest: &Value) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let places = self.places();
        if let Some(at) = places.declarations.get(&(manifest as *const Value)) {
            let within = places.unread_references.get(&at.root).into_iter().flatten().map(|index| &self.unread_references[*index]);
            out.extend(within.filter_map(|reference| reference.keys.strip_prefix(at.keys.as_slice())).map(pointer_of_keys));
        }
        let skipped = self.holder_reach_of(manifest).is_some();
        unjudged_values(manifest, skipped, "", &mut out);
        out
    }

    /// Why no verdict is made of the `!ref`, or the reference it resolved to, standing at `keys` of
    /// `manifest`, a declaration of this set; none for one that is judged.
    pub fn reference_unread_at(&self, manifest: &Value, keys: &[PathSegment], value: &Value) -> Option<SiteReferenceUnread> {
        if refused_reference(value) {
            return Some(SiteReferenceUnread::Refused);
        }
        let places = self.places();
        let at = places.declarations.get(&(manifest as *const Value))?;
        let mut within = places.unread_references.get(&at.root)?.iter().map(|index| &self.unread_references[*index]);
        let unread = within.find(|reference| reference.keys.strip_prefix(at.keys.as_slice()) == Some(keys))?;
        Some(SiteReferenceUnread::Unresolved(unread.why.clone()))
    }

    /// Each export a library's choice declares, and each re-export of one, by module and name.
    pub fn chosen_exports(&self) -> HashSet<(&str, &str)> {
        let stamps = self.roots.iter().filter(|root| expansion_tag_of(root).is_some()).filter_map(|root| root.get("metadata"));
        let stamps = stamps.flat_map(|metadata| [Some(metadata), metadata.get("reExport")]).flatten();
        stamps.filter_map(|stamp| Some((stamp.get("module")?.as_str()?, stamp.get("name")?.as_str()?))).collect()
    }

    fn undrawn(&self) -> &Undrawn {
        self.undrawn.get_or_init(|| {
            let mut out = Undrawn::default();
            for holder in &self.unread_holders {
                let Some(value) = value_at(&self.roots, &holder.at) else { continue };
                // A root Application is read in the module it is, which carries no stamp.
                let Some(module) = holder.module.as_deref().or_else(|| module_identity_of_document(value)) else { continue };
                out.by_module.entry(module.to_string()).or_default().add_holder(value, &holder.why);
                if !is_forwarded_declaration(value) {
                    out.own.insert(module.to_string());
                }
            }
            out
        })
    }

    /// The names each module's skipped holders may declare: Node draws what one writes inline out
    /// under its own name.
    pub fn undrawn_names(&self) -> IndexMap<String, UndrawnNames> {
        self.undrawn().by_module.clone()
    }

    /// Why `name`, which no declaration of the analysis's own modules answers, may still be declared
    /// by one; none where no holder skipped in them declares it.
    pub fn undrawn_name(&self, name: &str) -> Option<&HolderUnread> {
        let undrawn = self.undrawn();
        undrawn.own.iter().find_map(|module| undrawn.by_module[module].why(name))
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

fn pointer_of_keys(keys: &[PathSegment]) -> String {
    keys.iter().map(|key| format!("/{}", escape_pointer_segment(&key_text(key)))).collect()
}

fn escape_pointer_segment(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// Adds to `at` the JSON Pointer of each reference beneath `value` the `!ref` grammar refuses or
/// that indexes a family member, which Node refuses everywhere but in a template body; and, with
/// `inline`, of each inline declaration beneath it.
fn unjudged_values(value: &Value, inline: bool, pointer: &str, at: &mut Vec<String>) {
    let refused = refused_reference(value);
    if ref_sentinel_verdict(value).is_some() && !refused {
        return;
    }
    if refused || (inline && !pointer.is_empty() && is_inline_declaration(value)) {
        at.push(pointer.to_string());
        return;
    }
    match value {
        Value::Object(_) if is_tagged_sentinel(value) => {}
        Value::Object(map) => {
            map.iter().for_each(|(key, member)| unjudged_values(member, inline, &format!("{pointer}/{}", escape_pointer_segment(key)), at))
        }
        Value::Array(items) => items.iter().enumerate().for_each(|(index, item)| unjudged_values(item, inline, &format!("{pointer}/{index}"), at)),
        _ => {}
    }
}

/// Whether `value` is a `!ref` whose text the grammar refuses, or a reference indexing a family
/// member: Node refuses each where it is written (`REF_MEMBER_INVALID`, 3e-19), covering what is
/// found there.
fn refused_reference(value: &Value) -> bool {
    match ref_sentinel_verdict(value) {
        Some(RefVerdict::Parsed(target)) => !target.indexes.is_empty(),
        Some(RefVerdict::Refusal { .. }) => true,
        None => is_resolved_reference(value) && value.get("indexes").and_then(Value::as_array).is_some_and(|indexes| !indexes.is_empty()),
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
    // Phase 2: inline declarations extracted into first-class ones, each stamped with its
    // holder's module.
    let NormalizedResources { mut roots, places: declared_places, unread: mut unread_holders, .. } = normalize_inline_resources(manifests, scope);
    // Phase 2.5: every sentinel resolved where it is written, the extractions' included.
    let mut resolution = list_resolution(&roots, &[], &NO_SCOPE_MEMBERS);
    let sites: &dyn ScopeSiteSource = scope.reach;
    let unread_references =
        resolve_ref_sentinels(&mut roots, Some(scope.aliases), Some(scope.aliases_by_module), &mut resolution, Some(sites), &NO_SCOPE_MEMBERS);
    let collected = collect_scope_members(&mut roots, scope.reach, &mut unread_holders);
    AnalyzedSet { roots, written, members: collected.members, held_scopes: collected.held, unread_holders, unread_references, declared_places, places: OnceCell::new(), undrawn: OnceCell::new() }
}

/// Where in the build order the slice lifting `why` stands: of several reasons, the latest owns
/// the silence.
pub(crate) fn lifted_at(why: &HolderUnread) -> u8 {
    match why {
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
