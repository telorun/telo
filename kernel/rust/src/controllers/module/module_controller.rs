//! Turns one manifest file into a live module scope, in two phases.
//! Mirrors `../../../nodejs/src/controllers/module/module-controller.ts`.
//!
//! [`declare_module`] reads the module and, before it, every module its imports reach: its kinds
//! register, its inline declarations are drawn out, its `!ref` sentinels resolve through the scopes
//! they are written in and the module (`module_references.rs`), and every sentinel left in a
//! resource is refused. It creates nothing, so a refusal of any module comes before the first
//! creation of all of them. [`create_module`] then creates the module's own declarations along the
//! order the analyzer computes over them (its `prepare`), an imported library, in an order of its
//! own, where that order reaches its `Telo.Import`.
//!
//! What no order decides is refused: declarations that wait for each other, and one whose references
//! are not all read, when it is created — before anything of its module where what is read already
//! loops. The Node kernel walks the same order, and passes over it again for what deferred; here
//! nothing can defer. Its refusals of an import's library arrive inside the importer's own
//! (`ERR_RESOURCE_INITIALIZATION_FAILED`), a cyclic library's among them, where here each is raised
//! as it is: that aggregate is slice 29's.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;
use telo_templating::{expansion_tag_of, ref_sentinel_source, ref_sentinel_verdict, RefVerdict, SPLICE_KEY};
use telo_analyzer::system_kinds::{is_module_document, DEFINITION, JSON_SCHEMA};
use telo_analyzer::export_duplicates::{export_duplicate_code, export_duplicate_sentence, export_duplicates};
use telo_analyzer::export_entries::parse_export_entry;
use telo_analyzer::reexport_selection::{
    library_reexports, reexport_duplicate_code, reexport_duplicate_sentence, LibraryReexports,
};
use telo_analyzer::inline_imports::IMPORT;
use telo_analyzer::kind_eval_sites::EvalSiteSchemas;
use telo_analyzer::node_identity::NodeId;
use telo_analyzer::prepare::CreationOrder;
use telo_analyzer::{kind_of, name_of};

use crate::controllers::module::import_controller::import_spec;
use crate::controllers::module::module_references::{
    declaration_label, identity_of, refuse_unresolved_references, resolve_module_references, undecided_holder, ModuleReach, ReferenceWorld,
};

/// The built-in document a need type is declared with.
const NEED_TYPE: &str = "Telo.NeedType";
/// The built-in kind that runs an ordered list of steps.
const SEQUENCE: &str = "Telo.Sequence";
/// The built-in kind holding one language's translations of texts.
const TEXT_TRANSLATIONS: &str = "Telo.TextTranslations";
/// The built-in document a library declares its own texts by key with.
const KEYED_TRANSLATIONS: &str = "Telo.KeyedTranslations";
/// The built-in document a module declares an evaluation environment with.
const CEL_ENVIRONMENT: &str = "Telo.CelEnvironment";
/// The built-in operation that hands a URL to the host to open.
const OPEN_URL: &str = "Telo.OpenUrl";
/// The built-in operation that shapes a value with CEL.
const VALUE: &str = "Telo.Value";
use crate::controller_registry::Definition;
use crate::controllers::resource_definition::resource_definition_controller::{
    refuse_eval_mode_branch_conflict, refuse_slot_role_problems, register_definition,
};
use crate::error::KernelError;
use crate::evaluation_context::{duplicate_resource, EvaluationContext};
use crate::sentinel_pass::{compile_sentinels, Owner};
use crate::kernel::LoadEnv;
use telo_analyzer::LoadedModule as TargetModule;
use crate::module_context::{DeclaredModule, DeclaredNode, Declares, ModuleContext};
use crate::resolve_include_sentinels::{resolve_include_sentinels, IncludeCache};
use crate::resource_context::create_resource;
use crate::runtime_registry::ControllerPolicy;

/// Declares the module the graph read at `path`, and every module its imports reach, creating
/// nothing.
pub fn declare_module(
    env: &LoadEnv,
    references: &ReferenceWorld,
    path: &str,
    policy: ControllerPolicy,
) -> Result<DeclaredModule, KernelError> {
    let module = env.module(path)?;
    let loaded = &module.owner;
    // The documents each file's text holds: inline imports are read from the module
    // document, never from the synthetic `Telo.Import`s the loader appends.
    for file in module.files() {
        let written: Vec<Option<Value>> = file.manifests.iter().take(file.ast_documents.len()).cloned().collect();
        reject_expansion_constructs(&written, &file.text, &file.source)?;
    }
    // The module document first, every other in file order, then each partial's in module
    // scope: the load refused a file declaring no module document or several, and a
    // partial declaring one, so exactly one is here, wherever it is written.
    let mut documents: Vec<Value> = loaded.written_documents().cloned().collect();
    let module_index = documents
        .iter()
        .position(|document| kind_of(document).is_some_and(is_module_document))
        .ok_or_else(|| {
            KernelError::runtime_invalid(format!(
                "'{path}' reached module creation declaring no module document, which the load refuses"
            ))
        })?;
    let module_doc = documents.remove(module_index);
    documents.insert(0, module_doc);
    let mut declared_in: Vec<&str> = vec![loaded.source.as_str(); documents.len()];
    for partial in &module.partials {
        for document in partial.written_documents() {
            documents.push(document.clone());
            declared_in.push(&partial.source);
        }
    }
    let module_doc = &documents[0];
    let written_module_doc = module_doc.clone();
    let module_kind = kind_of(module_doc).unwrap_or("").to_owned();
    // A reserved name is refused before anything is created: the entry's by the
    // load's analysis, a library's by the graph walk at the import reaching it.
    let module_name = name_of(module_doc)
        .ok_or_else(|| {
            KernelError::manifest_validation_failed(format!("'{path}' has no metadata.name"))
        })?
        .to_string();
    // `imports:` and `targets:` are consumed where they are read, and take the pass there.
    compile_sentinels(
        Owner { label: &format!("{module_kind}/{module_name}"), source: &loaded.source },
        &mut documents[0],
        "",
        &["imports", "targets"],
    )?;
    let module_doc = &documents[0];
    reject_unsupported_module_fields(module_doc, &loaded.source)?;
    reject_malformed_import_entries(module_doc)?;

    reject_need_types(&documents, &loaded.source)?;
    reject_keyed_translations(&documents, &loaded.source)?;
    reject_cel_environments(&documents, &loaded.source)?;

    let declared_imports = declare_imports(env, references, module, &format!("{module_kind}/{module_name}"))?;
    let imports: HashMap<String, Rc<ModuleContext>> =
        declared_imports.iter().map(|(alias, import)| (alias.clone(), Rc::clone(&import.context))).collect();

    // The language the module's texts are written in, which a kind's declared
    // error texts are read in.
    let lang = module_doc.get("lang").and_then(Value::as_str).map(str::to_owned);
    let mut definitions = HashMap::new();
    for document in documents.iter_mut().skip(1) {
        if kind_of(document) != Some(DEFINITION) {
            continue;
        }
        let label = format!("{DEFINITION}/{}", name_of(document).unwrap_or("<unnamed>"));
        compile_sentinels(Owner { label: &label, source: &loaded.source }, document, "", &[])?;
        let definition = register_definition(&module_name, &loaded.source, &policy, document, lang.as_deref())?;
        definitions.insert(definition.name.clone(), definition);
    }

    // What the module's `reexport: true` imports bring, read off the graph that loaded it.
    let reexports = library_reexports(&env.graph, module);
    let exports = read_exports(&documents[0], &loaded.source, &module_name, &reexports, &imports)?;

    let context = Rc::new(ModuleContext {
        name: module_name,
        source: loaded.source.clone(),
        document: written_module_doc,
        imports,
        definitions,
        exported_kinds: exports.kinds,
        re_exported_kinds: exports.re_exported_kinds,
        exported_resources: exports.resources,
        resources: EvaluationContext::default(),
        policy,
    });

    let module_identity = identity_of(references.graph, &context);
    let registry = &references.registration.registry;
    let eval_schemas = EvalSiteSchemas::new(registry, references.shapes);
    for document in documents.iter().skip(1) {
        if kind_of(document) != Some(DEFINITION) {
            continue;
        }
        let name = name_of(document).unwrap_or_default();
        let registered = registry.resolve(&format!("{module_identity}.{name}"));
        if let Some(schema) = registered.and_then(|registered| registry.registered_schema_of(registered)) {
            refuse_eval_mode_branch_conflict(name, &schema, &eval_schemas)?;
        }
        refuse_slot_role_problems(document, name, &|kind| context.resolve_kind(kind).ok().map(|definition| definition.role.clone()))?;
    }

    let reach = ModuleReach::of(&context, references);
    let normalized = reach.normalized(&documents);
    // The load's analysis refused the entry's own forms, and said nothing where it reads none.
    reach.read_reference_forms(&mut documents, &normalized)?;
    let mut definition_of: Vec<Option<Rc<Definition>>> = vec![None];
    for document in &documents[1..] {
        definition_of.push(declared_kind(&context, document)?);
    }
    // Each document's holder: itself, or the one its declaration is written in.
    let mut holders: Vec<usize> = (0..documents.len()).collect();
    let mut boot_declarations = HashMap::new();
    for inline in ModuleReach::inline_declarations(&documents, &normalized) {
        declared_in.push(declared_in[inline.written.root]);
        holders.push(inline.written.root);
        documents.push(inline.document);
        if inline.written.root == 0 {
            boot_declarations.insert(inline.written.keys, inline.name);
        }
    }
    let unread_references = resolve_module_references(&reach, &declared_imports, &mut documents);

    // In written order, a holder before what is drawn from it.
    let mut written: Vec<usize> = (1..documents.len()).collect();
    written.sort_by_key(|index| holders[*index]);
    let mut includes = IncludeCache::new();
    for index in written {
        let (document, source) = (&mut documents[index], declared_in[index]);
        match kind_of(document).map(str::to_owned).as_deref() {
            // The module its edge reached, declared above.
            Some(IMPORT) => {}
            // It took the pass at registration; an embed of it naming nothing is refused here.
            Some(DEFINITION) => resolve_include_sentinels(document, &context.source, env.loader.module_artifacts(), &mut includes)?,
            // Before its embeds resolve, at creation, so text one produces is never read as an
            // untagged interpolation.
            _ => {
                let label = resource_label(document);
                compile_sentinels(Owner { label: &label, source }, document, "", &[])?;
                refuse_unresolved_references(&context, (index, document), document, &[], &unread_references)?;
            }
        }
    }
    // Drawn from a holder, so a resource whatever its kind: no module document of its own.
    for document in &documents[definition_of.len()..] {
        let name = resource_name(document, &context.source)?;
        definition_of.push(Some(resolve_resource_kind(&context, kind_of(document).unwrap_or_default(), name)?));
    }

    let node_id = |kind: &str, name: &str| NodeId {
        module: module_identity.clone(),
        import_path: Vec::new(),
        kind: kind.to_string(),
        name: name.to_string(),
    };
    let mut nodes: Vec<DeclaredNode> = declared_imports
        .into_iter()
        .map(|(alias, import)| DeclaredNode { id: node_id(IMPORT, &alias), declares: Declares::Import(import) })
        .collect();
    let mut kinds: HashMap<&str, String> = HashMap::new();
    for (index, definition) in definition_of.into_iter().enumerate() {
        let (Some(definition), document) = (definition, &documents[index]) else { continue };
        let name = resource_name(document, declared_in[index])?;
        if kinds.insert(name, definition.kind.clone()).is_some() {
            return Err(duplicate_resource(name));
        }
        nodes.push(DeclaredNode { id: node_id(kind_of(document).unwrap_or_default(), name), declares: Declares::Resource { document: index, definition } });
    }
    let mut exported_instances = BTreeMap::new();
    for name in &context.exported_resources {
        let Some(kind) = kinds.get(name.as_str()) else {
            return Err(KernelError::resource_not_found(format!(
                "module '{}' exports resource '{name}', which it does not declare",
                context.name
            )));
        };
        exported_instances.insert(name.clone(), kind.clone());
    }

    Ok(DeclaredModule { context, documents, unread_references, boot_declarations, exported_instances, nodes })
}

/// Creates one import's instance of `declared`: its resources, and an instance of each library it
/// imports, along the order `order_of` answers for each module.
pub fn create_module(
    env: &LoadEnv,
    references: &ReferenceWorld,
    declared: &DeclaredModule,
    order_of: &dyn Fn(&DeclaredModule) -> Rc<CreationOrder>,
) -> Result<Rc<ModuleContext>, KernelError> {
    let reach = ModuleReach::of(&declared.context, references);
    let source = &declared.context.source;
    let mut includes = IncludeCache::new();
    let mut imports = HashMap::new();
    let resources = EvaluationContext::default();
    let order = order_of(declared);
    let Creation { nodes, undecided } = creation_along(env, declared, &order)?;
    for node in nodes {
        let name = &node.id.name;
        match &node.declares {
            Declares::Import(library) => {
                imports.insert(name.clone(), create_module(env, references, library, order_of)?);
            }
            Declares::Resource { document, definition } => {
                // Embedded files are read here, so a marker never reaches a controller and the
                // schema sees the resolved value.
                let mut manifest = declared.documents[*document].clone();
                resolve_include_sentinels(&mut manifest, source, env.loader.module_artifacts(), &mut includes)?;
                resources.set_resource(create_resource(Rc::clone(definition), &manifest, name, source, &env.controllers, &reach, undecided.get(&node.id).copied())?)?;
            }
        }
    }
    Ok(Rc::new(declared.context.created(imports, resources)))
}

/// What creating one module creates, in order.
struct Creation<'a> {
    nodes: Vec<&'a DeclaredNode>,
    /// Each resource whose references are not all read, with the reason.
    undecided: HashMap<&'a NodeId, &'a str>,
}

/// The nodes of `declared` as `order` places them, what no order decides refused.
fn creation_along<'a>(env: &LoadEnv, declared: &'a DeclaredModule, order: &'a CreationOrder) -> Result<Creation<'a>, KernelError> {
    let refused = |holder: &NodeId, reason: &str| undecided_holder(&declaration_label(&declared.context, &holder.kind, &holder.name), reason);
    let mut nodes: Vec<&DeclaredNode> = declared.nodes.iter().collect();
    let (ordered, holders) = match order {
        // The guard the Node kernel has for the entry's own; a library's documents stand as written.
        CreationOrder::Written { refused, .. } if !refused.is_empty() && declared.context.source == env.graph.root_source => {
            return Err(KernelError::manifest_validation_failed("Manifest validation failed").with_diagnostics(refused.clone()));
        }
        CreationOrder::Written { undecided, .. } => (&[][..], undecided),
        CreationOrder::Undecided { holder, reason } => return Err(refused(holder, reason)),
        // The load's analysis refused the entry's own; a library's is none of what it judges.
        CreationOrder::Cycle(message) if declared.context.source == env.graph.root_source => {
            return Err(KernelError::new("ERR_CIRCULAR_DEPENDENCY", message.as_str()));
        }
        CreationOrder::Cycle(message) => {
            let name = &declared.context.name;
            return Err(KernelError::new("ERR_CIRCULAR_DEPENDENCY", format!("Circular dependency in imported library '{name}': {message}")));
        }
        CreationOrder::Ordered { nodes, undecided } => (nodes.as_slice(), undecided),
    };
    // A holder that is no resource, the module document among them, is validated by now: it is refused
    // before anything of the module is created.
    let resources: HashSet<&NodeId> = nodes.iter().filter(|node| matches!(node.declares, Declares::Resource { .. })).map(|node| &node.id).collect();
    if let Some((holder, reason)) = holders.iter().find(|(holder, _)| !resources.contains(holder)) {
        return Err(refused(holder, reason));
    }
    let places: HashMap<&NodeId, usize> = ordered.iter().enumerate().map(|(place, id)| (id, place)).collect();
    nodes.sort_by_key(|node| places.get(&node.id).copied().unwrap_or(usize::MAX));
    Ok(Creation { nodes, undecided: holders.iter().map(|(holder, reason)| (holder, reason.as_str())).collect() })
}

/// Module-doc fields this kernel does not implement, and what each would need.
///
/// Each is rejected rather than ignored. A manifest that binds `variables:` from
/// the environment and then runs with those variables simply absent is the worst
/// available outcome: it neither works nor says why.
const UNSUPPORTED_MODULE_FIELDS: &[(&str, &str)] = &[
    ("variables", "binding host environment variables"),
    ("secrets", "binding host secrets"),
    ("ports", "binding inbound ports"),
    ("lifecycle", "lifecycle selection"),
    ("resources", "resource inputs supplied by the importer"),
    ("needs", "needs, which a host or an importer supplies"),
    ("tracing", "exporting trace spans"),
    ("metrics", "exporting metrics"),
    ("translations", "the application's translations"),
    ("timeZone", "the application's default time zone"),
];

fn reject_unsupported_module_fields(module_doc: &Value, source: &str) -> Result<(), KernelError> {
    for (field, what) in UNSUPPORTED_MODULE_FIELDS {
        if module_doc.get(field).is_some() {
            return Err(KernelError::new(
                "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                format!("'{source}' declares `{field}:`; this kernel does not implement {what} yet"),
            ));
        }
    }
    Ok(())
}

/// `!if` / `!switch` / `!for-each`, a `...` splice, a family member's
/// `!ref <family>[<binding>.key]` and a `!ref` outside the grammar: this kernel
/// evaluates no CEL, so it expands nothing and refuses the module at load, naming
/// the construct, its document's line and its path there.
fn reject_expansion_constructs(
    manifests: &[Option<Value>],
    text: &str,
    source: &str,
) -> Result<(), KernelError> {
    let lines = document_start_lines(text);
    for (index, manifest) in manifests.iter().enumerate() {
        let Some(manifest) = manifest else { continue };
        if let Some((path, what)) = first_expansion_construct(manifest, &mut String::new()) {
            let line = lines.get(index).copied().unwrap_or(0) + 1;
            let at = if path.is_empty() { "the whole document".to_string() } else { format!("`{path}`") };
            return Err(KernelError::new(
                "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                format!(
                    "'{source}' (the document at line {line}, {at}) holds {what}; this kernel evaluates no CEL and does not expand templates yet"
                ),
            ));
        }
    }
    Ok(())
}

/// The first expansion construct under `value`, with its dotted path and what it is.
fn first_expansion_construct(value: &Value, path: &mut String) -> Option<(String, String)> {
    if let Some(tag) = expansion_tag_of(value) {
        return Some((path.clone(), format!("`!{tag}`")));
    }
    if let Some(verdict) = ref_sentinel_verdict(value) {
        let source = ref_sentinel_source(value).unwrap_or_default();
        return match verdict {
            RefVerdict::Parsed(parsed) if parsed.indexes.is_empty() => None,
            RefVerdict::Parsed(_) => Some((path.clone(), format!("the family member reference `!ref {source}`"))),
            RefVerdict::Refusal { offset } => Some((
                path.clone(),
                format!("`!ref {source}`, which is not a reference (inadmissible text at offset {offset})"),
            )),
        };
    }
    let length = path.len();
    let found = match value {
        Value::Array(items) => items.iter().enumerate().find_map(|(index, item)| {
            path.truncate(length);
            path.push_str(&format!("[{index}]"));
            first_expansion_construct(item, path)
        }),
        Value::Object(map) => map.iter().find_map(|(key, item)| {
            path.truncate(length);
            *path = append_concrete_key(path, key);
            if key == SPLICE_KEY {
                return Some((path.clone(), format!("a `{SPLICE_KEY}` splice")));
            }
            first_expansion_construct(item, path)
        }),
        _ => None,
    };
    path.truncate(length);
    found
}

/// The 0-based line each YAML document of `text` starts on: line 0, then the
/// line of each `---` separator after the first line.
fn document_start_lines(text: &str) -> Vec<usize> {
    let mut lines = vec![0];
    for (index, line) in text.lines().enumerate() {
        if index > 0 && (line == "---" || line.starts_with("--- ")) {
            lines.push(index);
        }
    }
    lines
}

/// A `Telo.NeedType` registers a kind whose resources are need fulfilments, which
/// this kernel does not implement. Refused by name rather than as an unknown
/// built-in kind, so the message says what is missing.
fn reject_need_types(documents: &[Value], source: &str) -> Result<(), KernelError> {
    for document in documents.iter().skip(1) {
        if kind_of(document) != Some(NEED_TYPE) {
            continue;
        }
        let name = name_of(document).unwrap_or("<unnamed>");
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "'{source}' declares `{NEED_TYPE}` '{name}'; this kernel does not implement need types yet"
            ),
        ));
    }
    Ok(())
}

/// A `Telo.KeyedTranslations` registers the kind its keys are translated by, which
/// this kernel does not read. Refused before any resource is resolved, so a
/// catalog of that kind — in this module or in one importing it — never reaches
/// the unknown-kind refusal ahead of this one.
fn reject_keyed_translations(documents: &[Value], source: &str) -> Result<(), KernelError> {
    for document in documents.iter().skip(1) {
        if kind_of(document) != Some(KEYED_TRANSLATIONS) {
            continue;
        }
        let name = name_of(document).unwrap_or("<unnamed>");
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "'{source}' declares `{KEYED_TRANSLATIONS}` '{name}'; this kernel does not read translations yet"
            ),
        ));
    }
    Ok(())
}

/// A `Telo.CelEnvironment` describes what an evaluator outside the kernel supplies
/// to the expressions a delegated field hands it, which needs the expression
/// engine this kernel does not have. Refused up front, before any resource is
/// resolved, so a field delegated to it never reaches the refusal of its tag.
fn reject_cel_environments(documents: &[Value], source: &str) -> Result<(), KernelError> {
    for document in documents.iter().skip(1) {
        if kind_of(document) != Some(CEL_ENVIRONMENT) {
            continue;
        }
        let name = name_of(document).unwrap_or("<unnamed>");
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "'{source}' declares `{CEL_ENVIRONMENT}` '{name}'; this kernel has no expression engine to evaluate for it"
            ),
        ));
    }
    Ok(())
}

/// Every `Telo.Import` document of `module`'s files — desugared or authored — declared as the
/// module the load's graph resolved it to, each under its alias. The graph recorded an edge for each import it
/// identified and refused the load for every other, so an import with none is one whose
/// `source` is no string, refused by `reject_malformed_import_entries` for an `imports:`
/// entry and here for an authored document.
fn declare_imports(
    env: &LoadEnv,
    references: &ReferenceWorld,
    module: &TargetModule,
    owner: &str,
) -> Result<Vec<(String, Rc<DeclaredModule>)>, KernelError> {
    let mut imports = Vec::new();
    for file in module.files() {
        let edges = env.graph.import_edges.get(&file.source);
        for (index, document) in file.manifests.iter().enumerate() {
            let Some(document) = document.as_ref().filter(|document| kind_of(document) == Some(IMPORT)) else {
                continue;
            };
            let alias = name_of(document).unwrap_or("<unnamed>");
            let Some(edge) = edges.and_then(|edges| edges.get(alias)) else {
                return Err(KernelError::manifest_validation_failed(format!(
                    "'{}': import '{alias}' has no `source`",
                    file.source
                )));
            };
            let desugared = index >= file.ast_documents.len();
            let (label, at) = if desugared {
                (owner.to_string(), format!("imports.{alias}"))
            } else {
                (format!("{IMPORT}/{alias}"), String::new())
            };
            let spec = import_spec(document, edge, Owner { label: &label, source: &file.source }, &at, alias)?;
            imports.push((alias.to_string(), env.declare_import(references, &spec.source, spec.policy)?));
        }
    }
    Ok(imports)
}

/// An `imports:` entry naming no module: neither a source string nor an object with one. The
/// desugaring skips it, so it is refused here rather than dropped.
fn reject_malformed_import_entries(module_doc: &Value) -> Result<(), KernelError> {
    let Some(entries) = module_doc.get("imports").and_then(Value::as_object) else {
        return Ok(());
    };
    for (alias, entry) in entries {
        match entry {
            Value::String(_) => {}
            Value::Object(map) if map.get("source").is_some_and(Value::is_string) => {}
            Value::Object(_) => {
                return Err(KernelError::manifest_validation_failed(format!("import '{alias}' has no `source`")))
            }
            other => {
                return Err(KernelError::manifest_validation_failed(format!(
                    "import '{alias}' must be a source string or an object, got {other}"
                )))
            }
        }
    }
    Ok(())
}

/// A module's export tables: the kind gate, each re-exported kind's owner definition, and the
/// instance names importers may reference.
struct ExportTables {
    kinds: Option<HashSet<String>>,
    re_exported_kinds: HashMap<String, Rc<Definition>>,
    resources: HashSet<String>,
}

/// The module's export tables: its written `exports` entries joined by what its `reexport: true`
/// imports bring (`reexports`), each re-exported kind resolved through the import it names, which
/// is declared before this module.
fn read_exports(
    module_doc: &Value,
    source: &str,
    module_name: &str,
    reexports: &LibraryReexports,
    imports: &HashMap<String, Rc<ModuleContext>>,
) -> Result<ExportTables, KernelError> {
    let exports = module_doc.get("exports");
    let kinds = read_export_list(exports, "kinds", source)?;
    let resources = read_export_list(exports, "resources", source)?.unwrap_or_default();
    // One name exported twice resolves to one entry only; `telo check` reports the same.
    if let Some(duplicate) = export_duplicates(exports).first() {
        return Err(KernelError::new(
            format!("ERR_{}", export_duplicate_code(duplicate)),
            format!(
                "Library '{module_name}' exports.{}[{}]: {}",
                duplicate.list,
                duplicate.index,
                export_duplicate_sentence(duplicate)
            ),
        ));
    }
    if let Some(duplicate) = reexports.duplicates.first() {
        return Err(KernelError::new(
            format!("ERR_{}", reexport_duplicate_code(duplicate)),
            format!("Library '{module_name}' imports.{}: {}", duplicate.entry.alias, reexport_duplicate_sentence(duplicate)),
        ));
    }
    for name in &resources {
        // `<Alias>.<name>` re-exports another module's instance. Detected by the
        // dot rather than left to fail later as "declares no such resource",
        // which would send the author looking for a typo they did not make.
        if name.contains('.') {
            return Err(KernelError::new(
                "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                format!(
                    "'{source}' re-exports resource '{name}'; this kernel does not implement re-export yet"
                ),
            ));
        }
    }
    if let Some(entry) = reexports.entries.iter().find(|entry| entry.list == "resources") {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "'{source}' re-exports resource '{}.{}' through `reexport: true` on import '{}'; this kernel does not implement re-export yet",
                entry.alias, entry.name, entry.alias
            ),
        ));
    }
    let mut kind_entries: Vec<(String, Option<String>)> = kinds
        .iter()
        .flatten()
        .map(|entry| {
            let parsed = parse_export_entry(entry);
            (parsed.name.to_string(), parsed.alias.map(str::to_string))
        })
        .collect();
    kind_entries.extend(
        reexports.entries.iter().filter(|entry| entry.list == "kinds").map(|entry| (entry.name.clone(), Some(entry.alias.clone()))),
    );
    let mut re_exported_kinds = HashMap::new();
    for (name, alias) in &kind_entries {
        let Some(alias) = alias.as_deref().filter(|alias| *alias != "Self") else { continue };
        let Some(import) = imports.get(alias) else {
            return Err(KernelError::new(
                "ERR_INVALID_REEXPORT",
                format!(
                    "Library '{module_name}' re-exports kind '{alias}.{name}' but declares no import aliased '{alias}'. Add it to this library's 'imports', or remove the 'exports.kinds' entry."
                ),
            ));
        };
        let Some(definition) = import.exported_kind(name) else {
            return Err(KernelError::new(
                "ERR_INVALID_REEXPORT",
                format!(
                    "Library '{module_name}' re-exports kind '{alias}.{name}', but the imported library '{alias}' exports no kind named '{name}'."
                ),
            ));
        };
        re_exported_kinds.insert(name.clone(), definition);
    }
    // Declaring `exports.kinds` opts into the gate, which every computed entry joins.
    let kinds = kinds.map(|_| kind_entries.into_iter().map(|(name, _)| name).collect());
    Ok(ExportTables { kinds, re_exported_kinds, resources: resources.into_iter().collect() })
}

/// Read one `exports.<field>` list, rejecting a non-string entry rather than
/// dropping it — a silently skipped export becomes an unresolvable reference in
/// the importer, which is a much harder error to trace back here.
fn read_export_list(
    exports: Option<&Value>,
    field: &str,
    source: &str,
) -> Result<Option<Vec<String>>, KernelError> {
    let Some(entries) = exports.and_then(|exports| exports.get(field)) else {
        return Ok(None);
    };
    let Some(entries) = entries.as_array() else {
        return Err(KernelError::manifest_validation_failed(format!(
            "'{source}': `exports.{field}` must be a list of names, got {entries}"
        )));
    };
    entries
        .iter()
        .map(|entry| {
            entry.as_str().map(str::to_string).ok_or_else(|| {
                KernelError::manifest_validation_failed(format!(
                    "'{source}': every `exports.{field}` entry must be a name string, got {entry}"
                ))
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// The kind of `document`, one of the module's, when it is a resource: refused where the module
/// resolves none, or the resource names none.
fn declared_kind(context: &ModuleContext, document: &Value) -> Result<Option<Rc<Definition>>, KernelError> {
    let Some(kind) = kind_of(document) else {
        return Err(KernelError::manifest_validation_failed(format!(
            "'{}' contains a document with no `kind:`. Every document after the module doc declares a resource or a {DEFINITION}.",
            context.source
        )));
    };
    if kind == DEFINITION || kind == IMPORT {
        return Ok(None);
    }
    let name = resource_name(document, &context.source)?;
    resolve_resource_kind(context, kind, name).map(Some)
}

fn resource_label(document: &Value) -> String {
    format!("{}/{}", kind_of(document).unwrap_or("<no kind>"), name_of(document).unwrap_or("<unnamed>"))
}

fn resource_name<'a>(document: &'a Value, source: &str) -> Result<&'a str, KernelError> {
    let name = name_of(document).ok_or_else(|| {
        KernelError::manifest_validation_failed(format!(
            "a resource in '{source}' has no metadata.name"
        ))
    })?;
    if name.contains('.') {
        return Err(KernelError::new(
            "ERR_INVALID_RESOURCE_NAME",
            format!(
                "resource '{name}' in '{source}': a resource name must contain no dot — the reference grammar splits on the first one"
            ),
        ));
    }
    Ok(name)
}

fn resolve_resource_kind(
    context: &ModuleContext,
    kind: &str,
    name: &str,
) -> Result<Rc<Definition>, KernelError> {
    if kind == SEQUENCE {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "resource '{name}' declares `{SEQUENCE}`; this kernel does not run the step grammar yet"
            ),
        ));
    }
    if kind == VALUE {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!("resource '{name}' declares `{VALUE}`; this kernel does not evaluate CEL yet"),
        ));
    }
    if kind == TEXT_TRANSLATIONS {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "resource '{name}' declares `{TEXT_TRANSLATIONS}`; this kernel does not read translations yet"
            ),
        ));
    }
    if kind == OPEN_URL {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!("resource '{name}': {OPEN_URL} is not supported by this kernel"),
        ));
    }
    if kind.starts_with("Telo.") {
        return Err(KernelError::new(
            "ERR_UNSUPPORTED_MANIFEST_FEATURE",
            format!(
                "resource '{name}' declares built-in kind '{kind}', which this kernel cannot instantiate as a standalone resource. Only `{JSON_SCHEMA}` used inline as a type is supported."
            ),
        ));
    }
    context.resolve_kind(kind)
}
