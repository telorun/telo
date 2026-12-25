//! Turns one manifest file into a live module scope.
//! Mirrors `../../../nodejs/src/controllers/module/module-controller.ts`.
//!
//! Order is the whole content of this file: imports resolve first (their
//! exported instances are reference targets), then kinds register, then `!ref`
//! sentinels resolve through the scopes they are written in and the module
//! (`module_references.rs`), then resources are created. Creating before
//! resolving would hand a controller a sentinel; the Node kernel gets the same
//! ordering from its multi-pass init loop, which this kernel does not need
//! because nothing here can defer.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;
use telo_templating::{
    expansion_tag_of, parse_ref_source, ref_sentinel_source, ref_sentinel_verdict, ParsedRef, RefVerdict,
    SPLICE_KEY,
};
use telo_analyzer::system_kinds::{is_module_document, skips_reference_forms, DEFINITION, JSON_SCHEMA};
use telo_analyzer::export_duplicates::{export_duplicate_code, export_duplicate_sentence, export_duplicates};
use telo_analyzer::export_entries::parse_export_entry;
use telo_analyzer::reexport_selection::{
    library_reexports, reexport_duplicate_code, reexport_duplicate_sentence, LibraryReexports,
};
use telo_analyzer::kind_spelling::print_kind;
use telo_analyzer::inline_imports::IMPORT;
use telo_analyzer::schema_validation::SCHEMA_NESTING_EXCEEDED;
use telo_analyzer::{
    declares_name_field, find_invalid_reference_forms, find_unresolved_sentinels, kind_of, name_of,
    nesting_exceeded_slot_message, reference_form_message, runtime_code_of, target_reference_forms, ReferenceForm,
    ReferenceFormFindings, RESOLVED_REFERENCE_MARKER,
};
use telo_analyzer::definition_reference_reach::ReachUnread;
use telo_analyzer::resolve_ref_sentinels::{as_resolved_ref, ReferenceUnread, UnreadReference};
use telo_analyzer::value_schema_walk::{render_value_path, PathSegment};

use crate::controllers::module::import_controller::import_spec;
use crate::controllers::module::module_references::{resolve_module_references, ModuleReach, ReferenceWorld};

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
use crate::controllers::resource_definition::resource_definition_controller::{refuse_slot_role_problems, register_definition};
use crate::error::KernelError;
use crate::evaluation_context::EvaluationContext;
use crate::sentinel_pass::{compile_sentinels, Owner};
use crate::kernel::LoadEnv;
use telo_analyzer::LoadedModule as TargetModule;
use crate::module_context::ModuleContext;
use crate::resolve_include_sentinels::{resolve_include_sentinels, IncludeCache};
use crate::resource_context::create_resource;
use crate::runtime_registry::ControllerPolicy;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ModuleRole {
    /// Loaded directly: the load refused one that is not a `Telo.Application`.
    Root,
    /// Reached through an import: the graph refused a target that is not a `Telo.Library`.
    Import,
}

pub struct LoadedModule {
    pub context: Rc<ModuleContext>,
    /// Every document in the file, with `!ref` sentinels resolved. The root's
    /// first document carries `targets:`.
    pub documents: Vec<Value>,
}

pub fn load_module(
    env: &LoadEnv,
    references: &ReferenceWorld,
    path: &str,
    policy: ControllerPolicy,
    role: ModuleRole,
) -> Result<LoadedModule, KernelError> {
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

    let imports = load_imports(env, references, module, &format!("{module_kind}/{module_name}"))?;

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

    for document in documents.iter().skip(1) {
        if kind_of(document) != Some(DEFINITION) {
            continue;
        }
        let name = name_of(document).unwrap_or_default();
        refuse_slot_role_problems(document, name, &|kind| context.resolve_kind(kind).ok().map(|definition| definition.role.clone()))?;
    }

    read_reference_forms(&context, &mut documents, role)?;
    let reach = ModuleReach::of(&context, references);
    // A shape is read where it is written: this kernel creates none as a resource.
    for (holder, declaration) in reach.named_inline_declarations(&documents[1..]).into_iter().filter(|(_, each)| kind_of(each) != Some(JSON_SCHEMA)) {
        declared_in.push(declared_in[holder + 1]);
        documents.push(declaration);
    }
    resolve_declared_kinds(&context, &documents)?;
    let unread = resolve_module_references(&context, &reach, &mut documents);
    reject_leftover_references(&context, &documents, &unread)?;

    let mut includes = IncludeCache::new();
    for (document, declared_in) in documents.iter_mut().zip(&declared_in).skip(1) {
        // Owned, because reading the kind borrows the document that the embed
        // resolution below rewrites in place.
        let Some(kind) = kind_of(document).map(str::to_owned) else {
            return Err(KernelError::manifest_validation_failed(format!(
                "'{}' contains a document with no `kind:`. Every document after the module doc declares a resource or a {DEFINITION}.",
                context.source
            )));
        };
        // A kind document took the pass at registration. A resource takes it here, before the
        // embeds resolve, so text an embed produces is never read as an untagged interpolation.
        // An import is the module its edge reached, created above.
        if kind == IMPORT {
            continue;
        }
        if kind != DEFINITION {
            let name = resource_name(document, declared_in)?;
            let label = format!("{kind}/{name}");
            compile_sentinels(Owner { label: &label, source: declared_in }, document, "", &[])?;
        }
        // Embedded files are read here, immediately before the resource is
        // built, so a marker never reaches a controller and the schema below
        // sees the resolved value.
        //
        // BEFORE the definition skip, not after: the Node kernel resolves embeds
        // inside a `Telo.Definition` too, so skipping them here would make one
        // manifest mean two different things on the two kernels — and the
        // divergence is silent, because an unresolved marker left in a `schema:`
        // default is injected verbatim into every consumer's config by AJV's
        // `useDefaults` with nothing raising.
        resolve_include_sentinels(document, &context.source, env.loader.module_artifacts(), &mut includes)?;
        if kind == DEFINITION {
            continue;
        }
        let name = resource_name(document, declared_in)?;
        let definition = resolve_resource_kind(&context, &kind, name)?;
        let instance = create_resource(definition, document, name, &context.source, &env.controllers, &reach)?;
        context.resources.set_resource(instance)?;
    }

    for name in &context.exported_resources {
        if context.resources.get_resource(name).is_none() {
            return Err(KernelError::resource_not_found(format!(
                "module '{}' exports resource '{name}', which it does not declare",
                context.name
            )));
        }
    }

    Ok(LoadedModule { context, documents })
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

/// Mark an imported library's legacy `{ kind, name }` at its reference slots as
/// the reference it means, before `!ref` resolution writes the marker itself, and
/// refuse an author-written `__ref` key there, and a slot whose value branch could
/// not finish validating its value — what the Node kernel's import does with a
/// library's documents, the slots first. The entry's own module is refused for
/// each by the load's analysis (`INVALID_REFERENCE_FORM`, `SCHEMA_NESTING_EXCEEDED`),
/// before any module is created.
fn read_reference_forms(
    context: &ModuleContext,
    documents: &mut [Value],
    role: ModuleRole,
) -> Result<(), KernelError> {
    if role == ModuleRole::Root {
        return Ok(());
    }
    let kind_declares_name = |written: &str| {
        context
            .resolve_kind(written)
            .ok()
            .filter(|definition| definition.manifest.get("extends").is_none())
            .map(|definition| declares_name_field(definition.manifest.get("schema").unwrap_or(&Value::Null)))
    };
    let mut unfinished = Vec::new();
    let mut refused = None;
    for document in documents.iter_mut() {
        let Some(kind) = kind_of(document).map(str::to_owned) else {
            continue;
        };
        if skips_reference_forms(&kind) {
            continue;
        }
        let shown = context
            .resolve_kind(&kind)
            .map(|definition| print_kind(&definition.kind, None, Some(&kind)))
            .unwrap_or_else(|_| kind.clone());
        let label = format!("{shown}/{}", name_of(document).unwrap_or("<unnamed>"));
        let found = if is_module_document(&kind) {
            ReferenceFormFindings { forms: target_reference_forms(document, &kind_declares_name), unfinished: Vec::new() }
        } else {
            let Some(schema) = context
                .resolve_kind(&kind)
                .ok()
                .and_then(|definition| definition.manifest.get("schema").cloned())
            else {
                continue;
            };
            find_invalid_reference_forms(document, &schema, &kind_declares_name)
        };
        unfinished.extend(found.unfinished.iter().map(|slot| nesting_exceeded_slot_message(&label, slot)));
        for invalid in found.forms {
            if invalid.form == ReferenceForm::Object {
                if let Some(Value::Object(object)) = document.pointer_mut(&invalid.pointer) {
                    object.insert(RESOLVED_REFERENCE_MARKER.to_string(), Value::Bool(true));
                }
                continue;
            }
            refused.get_or_insert_with(|| format!("{label}: {}", reference_form_message(&invalid)));
        }
    }
    if !unfinished.is_empty() {
        return Err(KernelError::new(runtime_code_of(SCHEMA_NESTING_EXCEEDED), unfinished.join("\n")));
    }
    if let Some(message) = refused {
        return Err(KernelError::new("ERR_INVALID_REFERENCE_FORM", message));
    }
    Ok(())
}

/// Fail on a `!ref` resolution left as written, once it has run over every
/// document: one it left unread (`unread`) as a construct this kernel cannot
/// read yet, any other as a miss. Swept for explicitly because this kernel
/// resolves no name on demand, as Node's scopes do.
fn reject_leftover_references(
    context: &ModuleContext,
    documents: &[Value],
    unread: &[UnreadReference],
) -> Result<(), KernelError> {
    for (index, document) in documents.iter().enumerate() {
        for unresolved in find_unresolved_sentinels(document) {
            return Err(match unread.iter().find(|each| each.resource == index && slash_path(&each.keys) == unresolved.path) {
                Some(each) => unread_reference_error(context, document, &each.keys, &unresolved.source, &each.why),
                None => unresolved_reference_error(context, &unresolved.path, &unresolved.source),
            });
        }
        // Held until 3b-7b3: the shared resolver, as Node's, resolves `!ref <module name>` to the
        // module document, which this kernel creates no instance for; refused as a miss, as before.
        if let Some(path) = find_module_reference(document, &context.name) {
            return Err(KernelError::resource_not_found(format!(
                "'{}' at '{path}': the `!ref` there names module '{}' itself, which is no resource",
                context.source, context.name
            )));
        }
    }
    Ok(())
}

/// The path of the first resolved reference naming the module document itself.
fn find_module_reference(value: &Value, module: &str) -> Option<String> {
    fn walk(value: &Value, module: &str, path: &mut Vec<String>) -> Option<String> {
        if let Some(found) = as_resolved_ref(value) {
            if is_module_document(found.kind) && found.name == module {
                return Some(path.join("/"));
            }
        }
        let children: Vec<(String, &Value)> = match value {
            Value::Object(map) => map.iter().map(|(key, child)| (key.clone(), child)).collect(),
            Value::Array(items) => items.iter().enumerate().map(|(index, child)| (index.to_string(), child)).collect(),
            _ => return None,
        };
        for (key, child) in children {
            path.push(key);
            let found = walk(child, module, path);
            path.pop();
            if found.is_some() {
                return found;
            }
        }
        None
    }
    walk(value, module, &mut Vec::new())
}

/// `keys` as the slash-joined path the leftover sweep reports.
fn slash_path(keys: &[PathSegment]) -> String {
    keys.iter()
        .map(|key| match key {
            PathSegment::Key(key) => key.clone(),
            PathSegment::Index(index) => index.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// A `!ref` the resolver did not read, and why: a construct this kernel cannot read yet.
fn unread_reference_error(
    context: &ModuleContext,
    document: &Value,
    keys: &[PathSegment],
    source: &str,
    why: &ReferenceUnread,
) -> KernelError {
    let kind = kind_of(document).unwrap_or("<no kind>");
    let shown = context
        .resolve_kind(kind)
        .map(|definition| print_kind(&definition.kind, None, Some(kind)))
        .unwrap_or_else(|_| kind.to_string());
    let label = format!("{shown}/{}", name_of(document).unwrap_or("<unnamed>"));
    let reason = match why {
        ReferenceUnread::HolderReach(ReachUnread::SynthesizedKind(_)) => {
            "a declaration enclosing it is of a kind whose schema this kernel does not derive, so the scopes it may declare are not read"
        }
        ReferenceUnread::HolderReach(ReachUnread::Shape(_)) => {
            "a declaration enclosing it reaches a named shape this kernel does not read, so the scopes it may declare are not read"
        }
        ReferenceUnread::ScopedImport => "it names a `Telo.Import` declared as a scope member, whose exports this kernel does not resolve",
    };
    KernelError::new(
        "ERR_UNSUPPORTED_MANIFEST_FEATURE",
        format!("`{label}`: field `{}` holds `!ref {source}`, which this kernel cannot resolve: {reason}", render_value_path(keys)),
    )
}

/// Explain an unresolved `!ref` in terms of what the author can act on.
///
/// A cross-module name is routed through `exported_resource` so the answer names
/// the module's actual exports; that distinction is the whole difference between
/// "check the spelling" and "the module declares it but does not export it".
fn unresolved_reference_error(
    context: &ModuleContext,
    path: &str,
    source: &str,
) -> KernelError {
    let at = format!("'{}' at '{path}'", context.source);
    // Read through the `!ref` engine, never by splitting the text here; a text
    // outside the grammar was refused at load, so a refusal names it whole.
    let parsed = match parse_ref_source(source) {
        RefVerdict::Parsed(parsed) => parsed,
        RefVerdict::Refusal { .. } => ParsedRef { alias: None, name: source.to_string(), indexes: vec![] },
    };
    let alias = parsed.alias.as_deref().filter(|alias| *alias != "Self");
    let name = parsed.name.as_str();

    match alias {
        None => KernelError::resource_not_found(format!(
            "{at}: `!ref {source}` names no resource declared in module '{}'",
            context.name
        )),
        Some(alias) => match context.imports.get(alias) {
            // The import exists, so let it answer with its own export list —
            // "declared but not exported" and "misspelled" need different fixes.
            Some(import) => match import.exported_resource(name) {
                Ok(_) => KernelError::resource_not_found(format!(
                    "{at}: `!ref {source}` did not resolve, though import '{alias}' exports '{name}'"
                )),
                Err(err) => KernelError::new(err.code.clone(), format!("{at}: {}", err.message)),
            },
            None => KernelError::resource_not_found(format!(
                "{at}: `!ref {source}` names import alias '{alias}', which module '{}' does not declare",
                context.name
            )),
        },
    }
}

/// Every `Telo.Import` document of `module`'s files — desugared or authored — created as the
/// module the load's graph resolved it to. The graph recorded an edge for each import it
/// identified and refused the load for every other, so an import with none is one whose
/// `source` is no string, refused by `reject_malformed_import_entries` for an `imports:`
/// entry and here for an authored document.
fn load_imports(
    env: &LoadEnv,
    references: &ReferenceWorld,
    module: &TargetModule,
    owner: &str,
) -> Result<HashMap<String, Rc<ModuleContext>>, KernelError> {
    let mut imports = HashMap::new();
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
            let child = env.load_import(references, &spec.source, spec.policy)?;
            imports.insert(alias.to_string(), child);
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
/// is created before this module.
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

/// Every resource of the module names a kind it resolves, refused before any
/// reference is resolved.
fn resolve_declared_kinds(context: &ModuleContext, documents: &[Value]) -> Result<(), KernelError> {
    for document in documents.iter().skip(1) {
        let Some(kind) = kind_of(document) else {
            return Err(KernelError::manifest_validation_failed(format!(
                "'{}' contains a document with no `kind:`. Every document after the module doc declares a resource or a {DEFINITION}.",
                context.source
            )));
        };
        if kind == DEFINITION || kind == IMPORT {
            continue;
        }
        let name = resource_name(document, &context.source)?;
        resolve_resource_kind(context, kind, name)?;
    }
    Ok(())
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
) -> Result<Rc<crate::controller_registry::Definition>, KernelError> {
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
