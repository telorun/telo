//! `HOST_PATH_RELATIVE` for a relative path a schema `default:` holds at a `Telo.HostPath`, at
//! any depth of the literal, reported where it is WRITTEN. Mirrors
//! `../../nodejs/src/validate-host-path-defaults.ts` over one configuration.
//!
//! A host path is anchored only where the host supplies it, so a kind's, a named shape's and a
//! library input's default is refused at its declaration rather than at every consumer that
//! leaves the value out. A literal is read as the kernel reads a value of its node: through
//! references, `allOf` members and the union branch it fits, a named shape through `shape_of`;
//! one the shape reader does not read says nothing of the text beneath it. What a default reaches
//! in a shape is that shape's literal's: each document reports what it writes.
//!
//! Entry-module-scoped: a dependency's kinds, shapes and inputs are its own verdict's.

use std::borrow::Cow;
use std::collections::HashSet;
use std::convert::Infallible;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;
use telorun_sdk_core::manifest_path::{append_concrete_key, concrete_path_of, join_concrete_path, ConcretePathKey};
use telorun_sdk_core::parse_canonical_type_schema_id;
use telorun_sdk_core::value_type::{host_anchor_of, is_absolute_host_path, value_type_of, ValueType};

use crate::entry_ownership::is_entry_owned;
use crate::kind_spelling::printed_kind_in;
use crate::manifest_schemas::is_hoisted_fragment_def_key;
use crate::named_shape_reader::NamedShapeReader;
use crate::plain_literal_decoding::walk_text_leaves_in;
use crate::quoted_place::with_quoted_path;
use crate::schema_compat::{fitting_union_branches_with, resolve_ref_in, ExternalSchemaResolver, ScalarFits};
use crate::schema_defaults::SchemaPart;
use crate::schema_reference::{count_walk_steps, ComposedSchema, ComposedSchemas, OpenNodes, ReachedShapes};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;
use crate::validate_input_defaults::{canonical_in_module, InputDefaultsScope};
use crate::validate_requires::SourcedDocument;
use crate::value_schema_slot::schema_children;
use crate::value_type_keyword::host_path_relative_message;

/// Each named shape by canonical id, canonical in the module declaring it.
type ShapeOf<'f> = dyn Fn(&str) -> Option<Value> + 'f;

const KIND_DEFAULT: &str = "A kind's default is resolved against nothing — drop it and make the field required, so the importing application supplies it from its own host-path variable.";
const SHAPE_DEFAULT: &str = "A named shape's default is resolved against nothing — drop it, so whatever supplies the value gives the path.";
const LIBRARY_DEFAULT: &str = "A library's value comes from its importer's manifest, not from the host, so only the importing application can resolve a relative one — drop the default.";

/// `kindHostPathDefaultFindings`: the schema defaults of the entry's kind documents and of its
/// named shapes, reached or not. An `extends` parent's default is the parent's.
pub fn kind_host_path_default_findings(kinds: &[KindDocument], shapes: &NamedShapeReader, scope: &InputDefaultsScope, shape_of: &ShapeOf) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for kind in kinds {
        if !matches!(kind_of(kind.manifest), Some("Telo.Definition" | "Telo.Abstract")) || !is_entry_owned(kind.module, scope.root_modules) {
            continue;
        }
        let Some(schema) = kind.manifest.get("schema").filter(|schema| holds_relative_default(schema)) else { continue };
        let canonical = kind.module.map(|module| canonical_in_module(schema, module, scope));
        let written = Written { manifest: kind.manifest, module: kind.module, source: Some(kind.source), why: KIND_DEFAULT };
        out.extend(written.findings("schema", canonical.as_ref().unwrap_or(schema), shape_of));
    }
    for id in shapes.declared_ids() {
        let Some((module, _)) = parse_canonical_type_schema_id(&id).filter(|(module, _)| scope.root_modules.contains(*module)) else { continue };
        for declaration in shapes.declarations_of(&id) {
            let written = Written { manifest: declaration.manifest, module: Some(module), source: declaration.source, why: SHAPE_DEFAULT };
            out.extend(written.findings("schema", &declaration.configured.schema, shape_of));
        }
    }
    out
}

/// `validateLibraryHostPathDefaults`: the relative host-path defaults of the entry library's
/// `variables:` / `secrets:` entries.
pub fn validate_library_host_path_defaults(documents: &[SourcedDocument], scope: &InputDefaultsScope, shape_of: &ShapeOf) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for document in documents {
        let manifest = document.manifest;
        let Some(name) = name_of(manifest).filter(|name| kind_of(manifest) == Some("Telo.Library") && scope.root_modules.contains(*name)) else { continue };
        let written = Written { manifest, module: None, source: Some(document.source), why: LIBRARY_DEFAULT };
        for block in ["variables", "secrets"] {
            for (key, entry) in manifest.get(block).and_then(Value::as_object).into_iter().flatten() {
                if holds_relative_default(entry) {
                    out.extend(written.findings(&append_concrete_key(block, key), &canonical_in_module(entry, name, scope), shape_of));
                }
            }
        }
    }
    out
}

/// The document writing a default.
struct Written<'g> {
    manifest: &'g Value,
    module: Option<&'g str>,
    source: Option<&'g str>,
    why: &'static str,
}

impl Written<'_> {
    /// The findings of one schema document of it, standing at `path`.
    fn findings(&self, path: &str, document: &Value, shape_of: &ShapeOf) -> Vec<AnalysisDiagnostic> {
        let nodes = schema_default_nodes(document);
        if !nodes.iter().any(|(_, node)| holds_relative_text(&node["default"])) {
            return Vec::new();
        }
        let reached = ReachedShapes::of(document, shape_of);
        let external = |id: &str| reached.shape(id);
        let kind = kind_of(self.manifest).unwrap_or_default();
        let name = name_of(self.manifest).unwrap_or_default();
        let mut out = Vec::new();
        for (keys, node) in nodes {
            for relative in relative_host_paths(SchemaPart { schema: node, root: document }, &external) {
                let place: Vec<ConcretePathKey> = keys.iter().cloned().chain(["default".into()]).chain(relative.keys).collect();
                let at = join_concrete_path(path, &concrete_path_of(&place));
                let message = format!(
                    "{}/{name}: default '{}' at '{at}' {}. {}",
                    printed_kind_in(kind, self.module),
                    relative.text,
                    host_path_relative_message(relative.value_type),
                    self.why
                );
                let data = DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: self.source.map(str::to_string),
                    path: Some(at.clone()),
                    ..Default::default()
                };
                out.push(with_quoted_path(AnalysisDiagnostic::error("HOST_PATH_RELATIVE", message, data), &at));
            }
        }
        out
    }
}

/// A relative host path a default's literal holds, at its keys beneath the literal.
pub struct RelativeHostPath {
    pub keys: Vec<ConcretePathKey>,
    text: String,
    value_type: &'static ValueType,
}

/// `relativeHostPaths`: the relative host paths the literal `default:` of `part` holds. None for
/// a default holding a tag at any depth, which is never read as a value, nor for text a branch
/// beside the path may take (`":memory:"`).
fn relative_host_paths(part: SchemaPart, external: &ExternalSchemaResolver<'_>) -> Vec<RelativeHostPath> {
    let mut out = Vec::new();
    let Some(written) = part.schema.get("default").filter(|written| holds_relative_text(written)) else { return out };
    let Ok(()) = walk_text_leaves_in::<Infallible>(
        written,
        part.schema,
        part.root,
        &mut |slot, text, pointer, root| {
            if let Some(value_type) = Some(text).filter(|text| !is_absolute_host_path(text)).and_then(|text| host_path_for(slot, root, text, external)) {
                out.push(RelativeHostPath { keys: keys_at(written, pointer), text: text.to_string(), value_type });
            }
            Ok(())
        },
        Some(external),
    );
    out
}

/// What tells a node met on the way from another: where it stands, or for one a union composed what
/// it says, since each way there composes it again.
#[derive(Clone, PartialEq, Eq, Hash)]
enum MetNode {
    Written(*const Value),
    Composed(String, *const Value),
}

/// The host-path type `text` is refused by at `node`: the node's own, or that of the union
/// branches the text may be written against, where each is a host path and none closes on itself.
fn host_path_for(node: &Value, root: &Value, text: &str, external: &ExternalSchemaResolver<'_>) -> Option<&'static ValueType> {
    enum Step<'a> {
        Visit { node: &'a Value, root: &'a Value, composed: bool },
        Leave(MetNode),
    }
    let first = ComposedSchema::default();
    let schemas = ComposedSchemas::from(&first);
    let written = Value::String(text.to_string());
    let mut fits = ScalarFits::default();
    let mut found = None;
    let mut open: OpenNodes<MetNode> = OpenNodes::new();
    let mut read: HashSet<(MetNode, *const Value)> = HashSet::new();
    let mut pending = vec![Step::Visit { node, root, composed: false }];
    while let Some(step) = pending.pop() {
        count_walk_steps(1);
        let (written_node, root, composed) = match step {
            Step::Visit { node, root, composed } => (node, root, composed),
            Step::Leave(met) => {
                open.leave(&met);
                continue;
            }
        };
        let (node, root) = resolve_ref_in(written_node, root, Some(external));
        if host_anchor_of(node).is_some() {
            let own = value_type_of(node)?;
            found = found.or(Some(own));
            continue;
        }
        let met = if composed && std::ptr::eq(node, written_node) { MetNode::Composed(node.to_string(), root) } else { MetNode::Written(node) };
        if open.enter(met.clone(), ()).is_some() {
            return None;
        }
        if !read.insert((met.clone(), root)) {
            open.leave(&met);
            continue;
        }
        pending.push(Step::Leave(met));
        let branches = fitting_union_branches_with(node, &written, root, Some(external), &mut fits).filter(|branches| !branches.is_empty())?;
        pending.extend(branches.into_iter().rev().map(|branch| Step::Visit { composed: matches!(branch, Cow::Owned(_)), node: schemas.hold(branch), root }));
    }
    found
}

/// Every node of `document` declaring a `default:`, with its keys. A fragment the loader hoisted
/// into `$defs` is not the author's.
fn schema_default_nodes(document: &Value) -> Vec<(Vec<ConcretePathKey>, &Value)> {
    fn visit<'v>(node: &'v Value, keys: &[ConcretePathKey], out: &mut Vec<(Vec<ConcretePathKey>, &'v Value)>) {
        if node.get("default").is_some() {
            out.push((keys.to_vec(), node));
        }
        for child in schema_children(node) {
            let hoisted = matches!(&child.at, Some(ConcretePathKey::Key(name)) if is_hoisted_fragment_def_key(name));
            if hoisted && matches!(child.keyword, "$defs" | "definitions") {
                continue;
            }
            let beneath: Vec<ConcretePathKey> = keys.iter().cloned().chain([child.keyword.into()]).chain(child.at).collect();
            visit(child.schema, &beneath, out);
        }
    }
    let mut out = Vec::new();
    visit(document, &[], &mut out);
    out
}

/// `reportedHostPaths`: the relative paths a default that filled an input holds and this module
/// reports where the default is written — a library's own entry without `shape`, else the named
/// shape `shape`, `part` reached in it with its `extends` parents folded.
pub fn reported_host_paths(
    part: SchemaPart,
    shape: Option<&str>,
    shapes: &NamedShapeReader,
    scope: &InputDefaultsScope,
    external: &ExternalSchemaResolver<'_>,
) -> Vec<RelativeHostPath> {
    let mut relative = relative_host_paths(part, external);
    if !relative.is_empty() && shape.is_some_and(|id| !writes_in_root_module(id, part.schema, shapes, scope)) {
        relative.clear();
    }
    relative
}

/// Whether `node`'s default is written in a shape of an entry module: in whichever shape the fold
/// of `id` takes it from — the shape itself, then the parent folded last.
fn writes_in_root_module(id: &str, node: &Value, shapes: &NamedShapeReader, scope: &InputDefaultsScope) -> bool {
    let writes = |id: &&String| shapes.written_schema_of(id).is_some_and(|schema| schema_default_nodes(schema).iter().any(|(_, each)| *each == node));
    let folded = shapes.folded_from(id);
    let writer = folded.iter().find(writes).and_then(|id| parse_canonical_type_schema_id(id));
    writer.is_some_and(|(module, _)| scope.root_modules.contains(module))
}

/// Whether some `default:` beneath `schema` holds text naming no absolute path.
fn holds_relative_default(schema: &Value) -> bool {
    schema_default_nodes(schema).iter().any(|(_, node)| holds_relative_text(&node["default"]))
}

/// Whether a literal holds text naming no absolute path, and no tag.
fn holds_relative_text(literal: &Value) -> bool {
    fn untagged(value: &Value, relative: &mut bool) -> bool {
        match value {
            Value::String(text) => *relative = *relative || !is_absolute_host_path(text),
            Value::Array(items) => return items.iter().all(|item| untagged(item, relative)),
            Value::Object(entries) => return !is_tagged_sentinel(value) && entries.values().all(|entry| untagged(entry, relative)),
            _ => {}
        }
        true
    }
    let mut relative = false;
    untagged(literal, &mut relative) && relative
}

/// The keys a JSON Pointer into `value` names, a list's as indexes.
fn keys_at(value: &Value, pointer: &str) -> Vec<ConcretePathKey> {
    let mut at = value;
    let mut keys = Vec::new();
    for segment in pointer.split('/').skip(1) {
        let name = segment.replace("~1", "/").replace("~0", "~");
        let (key, next) = match at {
            Value::Array(items) => {
                let index: usize = name.parse().expect("a list's index");
                (ConcretePathKey::Index(index), &items[index])
            }
            _ => (ConcretePathKey::Key(name.clone()), &at[name.as_str()]),
        };
        keys.push(key);
        at = next;
    }
    keys
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    #[test]
    fn a_union_closing_on_itself_is_no_host_path() {
        let schema = serde_json::json!({ "anyOf": [{ "x-telo-type": "Telo.HostPath" }, { "$ref": "#" }] });
        assert!(super::host_path_for(&schema["anyOf"][0], &schema, "./x", &|_| None).is_some());
        assert!(super::host_path_for(&schema, &schema, "./x", &|_| None).is_none());
    }

    use crate::types::{DiagnosticSeverity, LoadError, ManifestSource, ReadManifest};
    use crate::{analyze, load_graph, ManifestLoader};

    struct Files(HashMap<&'static str, String>);

    impl ManifestSource for Files {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let source = if self.0.contains_key(path) { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(source.as_str()).ok_or_else(|| LoadError::Failed(format!("{path}: not found")))?;
            Ok(ReadManifest { text: text.clone(), source })
        }
    }

    const PATH: &str = "type: string, x-telo-type: Telo.HostPath";

    fn site() -> String {
        format!("kind: Telo.JsonSchema\nmetadata: {{ name: Site }}\nschema: {{ type: object, properties: {{ p: {{ {PATH}, default: ./x }} }} }}\n")
    }

    /// Every error the entry's analysis reports, as `code path`, a library `AcmeShapes` declaring
    /// `Site` beside it.
    fn check(entry: String) -> Vec<String> {
        let shapes = format!("kind: Telo.Library\nmetadata: {{ name: AcmeShapes }}\nexports: {{ resources: [Site] }}\n---\n{}", site());
        let loader = ManifestLoader::new(vec![Box::new(Files([("/app/telo.yaml", entry), ("/app/shapes/telo.yaml", shapes)].into()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        analyze(&graph)
            .into_iter()
            .filter(|d| d.severity == Some(DiagnosticSeverity::Error))
            .map(|d| format!("{} {}", d.code.unwrap_or_default(), d.data.and_then(|data| data.path).unwrap_or_default()))
            .collect()
    }

    const IMPORT: &str = "imports: { Shapes: ./shapes }\n";

    fn module(kind: &str, variable: &str, imports: &str, body: &str) -> String {
        format!("kind: {kind}\nmetadata: {{ name: Acme }}\n{imports}variables:\n  a: {variable}\n---\n{body}")
    }

    #[test]
    fn a_shapes_default_filling_an_input_is_one_finding_at_the_shape() {
        let at_shape = ["HOST_PATH_RELATIVE schema.properties.p.default"];
        assert_eq!(check(module("Telo.Library", r#"{ $ref: "telo://Self/Site", default: {} }"#, "", &site())), at_shape);
        assert_eq!(check(module("Telo.Application", r#"{ env: A, type: object, $ref: "telo://Self/Site", default: {} }"#, "", &site())), at_shape);
    }

    #[test]
    fn another_modules_shape_is_refused_at_the_input_whoever_extends_it() {
        assert_eq!(check(module("Telo.Library", r#"{ $ref: "telo://Shapes/Site", default: {} }"#, IMPORT, "")), ["DEFAULT_INVALID variables.a.default"]);
        let own = format!("kind: Telo.JsonSchema\nmetadata: {{ name: Own }}\nextends: AcmeShapes.Site\nschema: {{ type: object, properties: {{ q: {{ {PATH}, default: ./y }} }} }}\n");
        assert_eq!(
            check(module("Telo.Library", r#"{ $ref: "telo://Self/Own", default: {} }"#, IMPORT, &own)),
            ["DEFAULT_INVALID variables.a.default", "HOST_PATH_RELATIVE schema.properties.q.default"]
        );
    }

    #[test]
    fn a_librarys_own_defaults_are_each_refused_where_they_are_written() {
        let entry = format!("{{ type: object, properties: {{ p: {{ {PATH}, default: ./x }}, q: {{ {PATH} }} }}, default: {{ q: ./y }} }}");
        assert_eq!(
            check(module("Telo.Library", &entry, "", "")),
            ["HOST_PATH_RELATIVE variables.a.properties.p.default", "HOST_PATH_RELATIVE variables.a.default.q"]
        );
    }

    #[test]
    fn an_applications_own_literal_is_anchored_and_its_nested_default_is_not() {
        let entry = |p: &str, default: &str| format!("{{ env: A, type: object, properties: {{ p: {{ {PATH}{p} }} }}, default: {default} }}");
        assert_eq!(check(module("Telo.Application", &entry("", "{ p: ./x }"), "", "")), Vec::<String>::new());
        assert_eq!(check(module("Telo.Application", &entry(", default: ./x", "{}"), "", "")), ["DEFAULT_INVALID variables.a.default"]);
    }

    #[test]
    fn a_kinds_literal_is_read_through_a_reference_a_list_and_an_all_of_member() {
        let kind = format!(
            r#"kind: Telo.Definition
metadata: {{ name: Store }}
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    sites: {{ type: array, items: {{ allOf: [{{ $ref: "telo://Self/Place" }}] }}, default: [{{ at: ./x }}, {{ at: /abs }}] }}
---
kind: Telo.JsonSchema
metadata: {{ name: Place }}
schema: {{ type: object, properties: {{ at: {{ {PATH} }} }} }}
"#
        );
        assert_eq!(check(module("Telo.Library", "{ type: string }", "", &kind)), ["HOST_PATH_RELATIVE schema.properties.sites.default[0].at"]);
    }

    #[test]
    fn an_absolute_path_and_text_a_branch_beside_it_may_take_are_no_finding() {
        let beside = |branch: &str, text: &str| check(module("Telo.Library", &format!("{{ anyOf: [{{ {PATH} }}, {{ {branch} }}], default: {text} }}"), "", ""));
        assert_eq!(check(module("Telo.Library", &format!("{{ {PATH}, default: /srv/x }}"), "", "")), Vec::<String>::new());
        assert_eq!(beside(r#"const: ":memory:""#, r#"":memory:""#), Vec::<String>::new());
        assert_eq!(beside("type: string", "./x"), Vec::<String>::new());
        assert_eq!(beside(r#"const: ":memory:""#, "./x"), ["HOST_PATH_RELATIVE variables.a.default"]);
    }
}
