//! The built-in vocabulary — every kind that needs no import — read from the
//! entries of `sdk/builtins/`, the files the Node analyzer derives its registry
//! from. Mirrors `../../nodejs/src/builtins.ts`.
//!
//! Each entry is read whole: its identity and the role roster's fields
//! (the roster itself is `role_roster.rs`), and the definition it
//! registers ([`builtin_definitions`]) — the entry in its authored form, named
//! by the module `Telo`, marked kernel-implemented where its role is a
//! declarable one. Node also expands a definition's fragment references
//! (`expandManifestFragments`) and synthesizes a need type's schema; neither
//! derivation is ported, so a built-in schema here holds its
//! `telo://manifest#/$defs/<Name>` references as written and a need type's kind
//! carries no schema.

use std::sync::OnceLock;

use serde_json::{json, Map, Value};
use telorun_cel::{catalog_known_libraries, function_catalog};

use crate::role_roster::{declarable_roles, entry_point_of, is_role, role_roster, roles_under, EntryPoint};
use crate::kind_declaration::{kind_declaration_of, Definition};

/// The entries, embedded. Listed explicitly because Rust has no glob include —
/// the Node half derives its barrel from the same directory listing, and the
/// test below holds the two to one set.
const ENTRY_FILES: &[(&str, &str)] = &[
    ("Abstract.json", include_str!("../../../sdk/builtins/Abstract.json")),
    ("Application.json", include_str!("../../../sdk/builtins/Application.json")),
    ("Callable.json", include_str!("../../../sdk/builtins/Callable.json")),
    ("CelEnvironment.json", include_str!("../../../sdk/builtins/CelEnvironment.json")),
    ("Component.json", include_str!("../../../sdk/builtins/Component.json")),
    ("ConsoleSink.json", include_str!("../../../sdk/builtins/ConsoleSink.json")),
    ("Definition.json", include_str!("../../../sdk/builtins/Definition.json")),
    ("DesktopHost.json", include_str!("../../../sdk/builtins/DesktopHost.json")),
    ("DurableDirectory.json", include_str!("../../../sdk/builtins/DurableDirectory.json")),
    ("Executable.json", include_str!("../../../sdk/builtins/Executable.json")),
    ("FileSink.json", include_str!("../../../sdk/builtins/FileSink.json")),
    ("Function.json", include_str!("../../../sdk/builtins/Function.json")),
    ("GeneratedPassword.json", include_str!("../../../sdk/builtins/GeneratedPassword.json")),
    ("GeneratedSecretKey.json", include_str!("../../../sdk/builtins/GeneratedSecretKey.json")),
    ("Import.json", include_str!("../../../sdk/builtins/Import.json")),
    ("JsonSchema.json", include_str!("../../../sdk/builtins/JsonSchema.json")),
    ("KeyedTranslations.json", include_str!("../../../sdk/builtins/KeyedTranslations.json")),
    ("Library.json", include_str!("../../../sdk/builtins/Library.json")),
    ("LogMetricSink.json", include_str!("../../../sdk/builtins/LogMetricSink.json")),
    ("LogSink.json", include_str!("../../../sdk/builtins/LogSink.json")),
    ("LogTraceSink.json", include_str!("../../../sdk/builtins/LogTraceSink.json")),
    ("MetricSink.json", include_str!("../../../sdk/builtins/MetricSink.json")),
    ("Mount.json", include_str!("../../../sdk/builtins/Mount.json")),
    ("NeedType.json", include_str!("../../../sdk/builtins/NeedType.json")),
    ("OpenUrl.json", include_str!("../../../sdk/builtins/OpenUrl.json")),
    ("Operation.json", include_str!("../../../sdk/builtins/Operation.json")),
    ("Provider.json", include_str!("../../../sdk/builtins/Provider.json")),
    ("PublicHostPattern.json", include_str!("../../../sdk/builtins/PublicHostPattern.json")),
    ("PublicUrl.json", include_str!("../../../sdk/builtins/PublicUrl.json")),
    ("Sequence.json", include_str!("../../../sdk/builtins/Sequence.json")),
    ("Service.json", include_str!("../../../sdk/builtins/Service.json")),
    ("Sink.json", include_str!("../../../sdk/builtins/Sink.json")),
    ("Target.json", include_str!("../../../sdk/builtins/Target.json")),
    ("Task.json", include_str!("../../../sdk/builtins/Task.json")),
    ("Template.json", include_str!("../../../sdk/builtins/Template.json")),
    ("TextTranslations.json", include_str!("../../../sdk/builtins/TextTranslations.json")),
    ("TraceSink.json", include_str!("../../../sdk/builtins/TraceSink.json")),
    ("Translations.json", include_str!("../../../sdk/builtins/Translations.json")),
    ("Type.json", include_str!("../../../sdk/builtins/Type.json")),
    ("Value.json", include_str!("../../../sdk/builtins/Value.json")),
];

/// One built-in document, as written.
#[derive(Debug)]
pub struct BuiltinEntry {
    /// The entry's file name, `<metadata.name>.json`.
    pub file: &'static str,
    pub kind: String,
    /// `Telo.<metadata.name>`.
    pub name: String,
    /// The method the kernel enters a kind of a role through, as written.
    pub entry_point: Option<String>,
    pub declarable: Option<bool>,
    pub throws_allowed: Option<bool>,
    /// When a resource of a role reports observed state: `dispatch`, `init` or `none`.
    pub observed_state: Option<String>,
    /// Whether a resource of a role may acquire in `init()` what only one instance can hold.
    pub acquires_at_init: Option<bool>,
    pub description: String,
    /// The entry, each `$catalog` marker derived.
    pub data: Value,
}

/// Every built-in document, parsed once. A malformed entry is a build defect in
/// the vocabulary itself, so it panics with the file it came from.
pub fn builtin_entries() -> &'static [BuiltinEntry] {
    static ENTRIES: OnceLock<Vec<BuiltinEntry>> = OnceLock::new();
    ENTRIES.get_or_init(|| {
        ENTRY_FILES
            .iter()
            .map(|(file, text)| {
                let written: Value = serde_json::from_str(text)
                    .unwrap_or_else(|err| panic!("sdk/builtins/{file} is not JSON: {err}"));
                let data = with_catalog_libraries(written);
                let text_at = |pointer: &str| data.pointer(pointer).and_then(Value::as_str).map(str::to_string);
                let name = text_at("/metadata/name")
                    .unwrap_or_else(|| panic!("sdk/builtins/{file} declares no metadata.name"));
                BuiltinEntry {
                    file,
                    kind: text_at("/kind")
                        .unwrap_or_else(|| panic!("sdk/builtins/{file} declares no kind")),
                    name: format!("Telo.{name}"),
                    entry_point: text_at("/entryPoint"),
                    declarable: data.get("declarable").and_then(Value::as_bool),
                    throws_allowed: data.get("throwsAllowed").and_then(Value::as_bool),
                    observed_state: text_at("/observedState"),
                    acquires_at_init: data.get("acquiresAtInit").and_then(Value::as_bool),
                    description: text_at("/metadata/description").unwrap_or_default(),
                    data,
                }
            })
            .collect()
    })
}

/// `node` with each `{ "$catalog": "libraries" }` as one schema property per library of the function
/// catalog, admitting each version that exists: what `scripts/render-builtin-vocabulary.mjs` derives.
fn with_catalog_libraries(node: Value) -> Value {
    match node {
        Value::Object(map) if map.contains_key("$catalog") => catalog_known_libraries(function_catalog())
            .into_iter()
            .map(|library| (library.name, json!({ "type": "integer", "enum": library.versions })))
            .collect::<Map<String, Value>>()
            .into(),
        Value::Object(map) => map.into_iter().map(|(key, value)| (key, with_catalog_libraries(value))).collect::<Map<_, _>>().into(),
        Value::Array(items) => items.into_iter().map(with_catalog_libraries).collect(),
        other => other,
    }
}

/// The role of the built-in entry `name`: the nearest role along the entries' own `extends:`,
/// self first.
fn builtin_role(name: &str) -> Option<String> {
    let mut seen = std::collections::HashSet::new();
    let mut at = Some(name.to_string());
    while let Some(current) = at.filter(|current| seen.insert(current.clone())) {
        if is_role(&current) {
            return Some(current);
        }
        let parent = builtin_entries().iter().find(|entry| entry.name == current)?.data.get("extends").and_then(Value::as_str)?;
        if is_role(parent) {
            return Some(parent.to_string());
        }
        at = Some(parent.to_string());
    }
    None
}

/// The built-in definitions, in entry-file order: every entry declaring a kind,
/// registered under the module `Telo`. A `Telo.Definition` whose role is declarable
/// is implemented by the kernel; a `Telo.Template` document is read by the loader
/// and never instantiated, so it is not marked.
pub fn builtin_definitions() -> &'static [Definition<'static>] {
    static DEFINITIONS: OnceLock<Vec<Definition<'static>>> = OnceLock::new();
    DEFINITIONS.get_or_init(|| {
        let declarable = declarable_roles();
        builtin_entries()
            .iter()
            .filter_map(|entry| {
                if entry.data.get("controllers").is_some() {
                    panic!(
                        "sdk/builtins/{}: a built-in carries no 'controllers:' — the kernel implements every one.",
                        entry.file
                    );
                }
                let definition = kind_declaration_of(&entry.data)?.declared_in(Some(BUILTIN_MODULE), None);
                let kernel_implemented = entry.kind == "Telo.Definition"
                    && builtin_role(&entry.name).is_some_and(|role| declarable.contains(&role));
                Some(definition.kernel_implemented(kernel_implemented))
            })
            .collect()
    })
}

/// The module every built-in belongs to.
pub const BUILTIN_MODULE: &str = "Telo";

/// The entry points the Rust kernel can host today — what THIS host implements,
/// which no entry states. A kind whose role is entered any other way loads fine
/// and fails with a precise message if a resource of it is declared — the
/// lifecycle it asks for does not exist here yet, and pretending otherwise would
/// run it as something it is not.
pub const SUPPORTED_ENTRY_POINTS: &[EntryPoint] = &[EntryPoint::Invoke];

/// Whether this kernel hosts role `role`: it sits under `Telo.Executable` and its entry point is one
/// this kernel implements. A role entered otherwise (a component, through `invoke`, is not an
/// executable) is refused at creation.
pub fn is_supported_role(role: &str) -> bool {
    roles_under("Telo.Executable").iter().any(|under| under == role)
        && entry_point_of(Some(role)).is_some_and(|entry_point| SUPPORTED_ENTRY_POINTS.contains(&entry_point))
}

/// The roles this kernel hosts, lexically sorted.
pub fn supported_roles() -> Vec<String> {
    role_roster()
        .iter()
        .filter(|entry| entry.declarable && is_supported_role(&entry.name))
        .map(|entry| entry.name.clone())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every file of `sdk/builtins/` is embedded, and nothing else.
    #[test]
    fn embeds_every_entry_of_the_directory() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sdk/builtins");
        let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
            .expect("sdk/builtins is readable")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".json"))
            .collect();
        on_disk.sort();
        let embedded: Vec<String> = ENTRY_FILES.iter().map(|(file, _)| file.to_string()).collect();
        assert_eq!(embedded, on_disk);
    }

    #[test]
    fn names_every_entry_after_its_file() {
        for entry in builtin_entries() {
            assert_eq!(format!("Telo.{}", entry.file.trim_end_matches(".json")), entry.name);
        }
    }

    #[test]
    fn hosts_the_operation_role_alone() {
        assert_eq!(supported_roles(), ["Telo.Operation"]);
        assert!(!is_supported_role("Telo.Task"));
    }

    /// The kernel implements every built-in definition whose role is declarable, and no built-in
    /// document kind.
    #[test]
    fn marks_the_kernel_implemented_builtins() {
        let mut marked: Vec<String> = builtin_definitions()
            .iter()
            .filter(|definition| definition.is_kernel_implemented() && definition.synthesized().is_none())
            .map(|definition| definition.name().expect("a name").to_string())
            .collect();
        marked.sort();
        assert_eq!(
            marked,
            [
                "ConsoleSink", "FileSink", "Function", "JsonSchema", "LogMetricSink", "LogTraceSink", "OpenUrl", "Sequence", "Target",
                "TextTranslations", "Value"
            ]
        );
    }
}
