//! Every `!native-path` of a module held to the module's own `native:` block. Mirrors
//! `../../nodejs/src/validate-native-paths.ts`: a name the block does not declare
//! (`NATIVE_NAME_UNDECLARED`), and as `NATIVE_PATH_INVALID` a source outside the tag's grammar,
//! a path after the name of an entry that is one file, and a tag where nothing resolves it.
//! Judged over the module's files as written, once, since it is the DECLARING module's block
//! that says what a tag names. A need's `parameters:` are the need table's.
//!
//! Node also stamps a name written alone with what it names (`foundEntry`), which it holds to
//! the slot's `entry` as a `!module-path`'s; this analyzer holds no module file to its slot, so
//! it stamps none.

use indexmap::IndexMap;
use telo_templating::{parse_native_path, walk_cel_expressions, NATIVE_PATH_ENGINE};
use telorun_cel_value::es_trim;

use crate::loaded_types::LoadedModule;
use crate::native_entries::{declared_native_names, DeclaredNativeName};
use crate::need_type::is_at_or_beneath_path;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_include_placement::{is_never_instantiated, never_read_reason, resolved_positions};

pub fn native_path_diagnostics(module: &LoadedModule) -> Vec<AnalysisDiagnostic> {
    let names = declared_native_names(module.owner.module_document());
    let mut out = Vec::new();
    for file in module.files() {
        for (index, manifest) in file.manifests.iter().enumerate() {
            let Some(manifest) = manifest else { continue };
            let kind = kind_of(manifest).unwrap_or("undefined");
            let read = is_never_instantiated(kind).then(|| resolved_positions(manifest));
            walk_cel_expressions(manifest, "", &mut |source, path, engine| {
                if engine != NATIVE_PATH_ENGINE {
                    return;
                }
                let found = match &read {
                    Some(read) if !is_at_or_beneath_path(path, read) => Some((
                        "NATIVE_PATH_INVALID",
                        format!(
                            "!native-path '{}' at '{path}' is never read — {}, and a native path is resolved when the resource holding it is created. Move it onto the resource that needs the location.",
                            es_trim(source),
                            never_read_reason(kind)
                        ),
                    )),
                    Some(_) if is_module_document(kind) => None,
                    _ => finding(source, &names),
                };
                let Some((code, message)) = found else { return };
                let mut diagnostic = AnalysisDiagnostic::error(
                    code,
                    message,
                    DiagnosticData {
                        resource: Some(DiagnosticResource {
                            kind: kind.to_string(),
                            name: name_of(manifest).unwrap_or_default().to_string(),
                        }),
                        file_path: Some(file.source.clone()),
                        path: Some(path.to_string()),
                        ..Default::default()
                    },
                );
                diagnostic.range = file.positions.get(index).and_then(|p| p.position_index.get(path)).copied();
                out.push(diagnostic);
            });
        }
    }
    out
}

/// What is wrong with a tag's text where something reads it.
fn finding(source: &str, names: &IndexMap<String, DeclaredNativeName>) -> Option<(&'static str, String)> {
    let target = match parse_native_path(source) {
        Ok(target) => target,
        Err(refusal) => return Some(("NATIVE_PATH_INVALID", refusal)),
    };
    let name = &target.name;
    let Some(declared) = names.get(name) else {
        let known = if names.is_empty() {
            "none".to_string()
        } else {
            names.keys().map(String::as_str).collect::<Vec<_>>().join(", ")
        };
        return Some((
            "NATIVE_NAME_UNDECLARED",
            format!("!native-path names '{name}', which this module does not declare under native:. It declares {known}."),
        ));
    };
    let inside = target.path.filter(|_| declared.files)?;
    Some((
        "NATIVE_PATH_INVALID",
        format!(
            "!native-path '{}' names '{inside}' inside the native entry {name}, which is one file. Write the name alone, or make it entry: directory.",
            es_trim(source)
        ),
    ))
}
