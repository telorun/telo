//! Two declarations sharing one name in one namespace. A PARTIAL twin of
//! `../../nodejs/src/validate-references.ts`: `duplicateNameDiagnostics`, over the entry module's
//! analyzed set — its documents, imports and own name, the inline declarations Phase 2 drew out of
//! them, and each scope's members — and Node's `scopeMemberFindings` for the members of one scope.
//! Its other passes (what a reference resolves to) have no twin yet. A name a choice gives is
//! judged with the choice (3e-19), and a template body's entries by 3d-18.
//!
//! Each finding is made in written coordinates: a declaration written inside another is reported
//! where it is written, so no placement moves it.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet, VecDeque};

use indexmap::IndexMap;
use serde_json::Value;

use crate::assemble_analyzed_set::AnalyzedSet;
use crate::diagnostic_location::{resolve_range, LINE_END};
use crate::entry_ownership::is_entry_owned;
use crate::finding_order::FindingOrder;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_spelling::printed_kind_in;
use crate::loaded_types::LoadedGraph;
use crate::normalize_inline_resources::{value_at, Location};
use crate::position_metadata::DocumentPosition;
use crate::scope_address::{scope_site_key, ScopeSite};
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, Position, Range};
use crate::value_schema_walk::render_value_path;

/// One declaration and where its name is written.
struct Named<'a> {
    manifest: &'a Value,
    /// The document holding it, and its place there — empty for the document itself.
    document: &'a Value,
    path: String,
    file: Option<&'a str>,
    position: Option<&'a DocumentPosition>,
    /// The scope it is a member of, and the declaration declaring that scope.
    scope: Option<(&'a ScopeSite, &'a Value)>,
}

impl Named<'_> {
    fn name_path(&self) -> String {
        if self.path.is_empty() { "metadata.name".to_string() } else { format!("{}.metadata.name", self.path) }
    }

    /// The line and character its name is written at.
    fn written_at(&self) -> (usize, usize) {
        let probe = AnalysisDiagnostic::error("", "", DiagnosticData { path: Some(self.name_path()), ..Default::default() });
        let start = resolve_range(&probe, self.position.map(|p| &p.position_index), self.position.map(|p| p.source_line)).start;
        (start.line, start.character)
    }
}

/// `DUPLICATE_RESOURCE_NAME` for each declaration of the entry's own modules whose name an earlier
/// one of its namespace holds.
pub fn duplicate_name_diagnostics(set: &AnalyzedSet, graph: &LoadedGraph, root_modules: &HashSet<String>, order: &FindingOrder) -> Vec<AnalysisDiagnostic> {
    // The documents of each kind, name and file not handed out yet, in the order both sets hold them.
    let mut positions: HashMap<[Option<&str>; 3], VecDeque<&DocumentPosition>> = HashMap::new();
    for file in graph.entry().files() {
        for (manifest, position) in file.manifests.iter().zip(&file.positions) {
            let Some(manifest) = manifest else { continue };
            positions.entry([kind_of(manifest), name_of(manifest), Some(file.source.as_str())]).or_default().push_back(position);
        }
    }
    let documents: Vec<(Option<&str>, Option<&DocumentPosition>)> = set.roots[..set.written]
        .iter()
        .map(|root| {
            let file = metadata_text(root, "source");
            (file, positions.get_mut(&[kind_of(root), name_of(root), file]).and_then(VecDeque::pop_front))
        })
        .collect();
    let owned = |m: &Value| {
        let module = if kind_of(m).is_some_and(is_module_document) { None } else { metadata_text(m, "module") };
        is_entry_owned(module, root_modules) && !is_forwarded_declaration(m)
    };

    let mut namespaces: IndexMap<String, IndexMap<String, Vec<Named>>> = IndexMap::new();
    let roots = (0..set.roots.len()).map(|root| (Location { root, keys: Vec::new() }, None));
    let members = set.members.iter().map(|member| (member.at.clone(), Some(member)));
    for (at, member) in roots.chain(members) {
        let Some(manifest) = value_at(&set.roots, &at) else { continue };
        // A need's collision is the need table's, at its `needs:` key.
        let need = manifest.pointer("/metadata/xTeloNeed").is_some();
        let Some(name) = name_of(manifest).filter(|name| !name.is_empty()) else { continue };
        if need || !owned(manifest) {
            continue;
        }
        let written = set.written_place_of(&at);
        let Some((file, position)) = documents.get(written.root).copied() else { continue };
        let scope = member.and_then(|member| Some((&member.site, value_at(&set.roots, &member.holder)?)));
        let namespace = scope.map(|(site, _)| scope_site_key(site)).unwrap_or_default();
        let declared = Named { manifest, document: &set.roots[written.root], path: render_value_path(&written.keys), file, position, scope };
        namespaces.entry(namespace).or_default().entry(name.to_string()).or_default().push(declared);
    }

    let mut out = Vec::new();
    for (name, mut declared) in namespaces.into_values().flatten() {
        if declared.len() < 2 {
            continue;
        }
        // The earliest as written is the one the others collide with.
        declared.sort_by(|a, b| in_written_order(a, b, order));
        let first = &declared[0];
        out.extend(declared[1..].iter().filter_map(|dup| duplicate_name_diagnostic(dup, first, &name)));
    }
    out
}

fn in_written_order(a: &Named, b: &Named, order: &FindingOrder) -> Ordering {
    order.compare_files(a.file, b.file).then_with(|| a.written_at().cmp(&b.written_at()))
}

fn duplicate_name_diagnostic(dup: &Named, first: &Named, name: &str) -> Option<AnalysisDiagnostic> {
    // Two imports sharing an alias are `DUPLICATE_IMPORT_ALIAS`, which says what to do about it.
    let import = |each: &Named| kind_of(each.manifest) == Some("Telo.Import");
    if import(dup) && import(first) {
        return None;
    }
    let consequence = match dup.scope {
        Some((site, holder)) => format!("the kernel registers both under '{name}' in the '{}' scope of {}, so opening that scope fails. ", site.field, holder_text(holder)),
        None => format!("the kernel registers both under '{name}' in one namespace, so boot fails with ERR_DUPLICATE_RESOURCE. "),
    };
    let mut found = AnalysisDiagnostic::error(
        "DUPLICATE_RESOURCE_NAME",
        format!(
            "{}/{name}: {} collides with {} declared earlier — {consequence}Rename one of them.",
            printed_kind(dup.manifest),
            describe_named(dup.manifest, name),
            describe_named(first.manifest, name)
        ),
        DiagnosticData {
            resource: Some(DiagnosticResource {
                kind: kind_of(dup.document).unwrap_or_default().to_string(),
                name: name_of(dup.document).unwrap_or_default().to_string(),
            }),
            file_path: dup.file.map(str::to_string),
            path: Some(dup.name_path()),
            ..Default::default()
        },
    );
    // Two documents share the identity a position is looked up by, so the line is given here.
    if let (true, Some(position)) = (dup.path.is_empty(), dup.position) {
        let line = position.source_line;
        found.range = Some(Range { start: Position { line, character: 0 }, end: Position { line, character: LINE_END } });
    }
    Some(found)
}

/// The declaration declaring the scope a member is in, as a message names it.
fn holder_text(holder: &Value) -> String {
    let generated = holder.pointer("/metadata/xTeloOrigin").is_some_and(|origin| origin.get("named") != Some(&Value::Bool(true)));
    if generated {
        format!("the inline {}", printed_kind(holder))
    } else {
        format!("{}/{}", printed_kind(holder), name_of(holder).unwrap_or_default())
    }
}

/// What a name is on one side of a collision: an alias, the module's own name, or a resource.
fn describe_named(m: &Value, name: &str) -> String {
    match kind_of(m) {
        Some("Telo.Import") => format!("import alias '{name}'"),
        Some(kind) if is_module_document(kind) => format!("this module's own name ({} '{name}')", printed_kind(m)),
        _ => format!("resource {}/{name}", printed_kind(m)),
    }
}

fn printed_kind(m: &Value) -> String {
    printed_kind_in(kind_of(m).unwrap_or_default(), metadata_text(m, "module"))
}

fn metadata_text<'v>(m: &'v Value, key: &str) -> Option<&'v str> {
    m.get("metadata")?.get(key)?.as_str()
}
