//! A module document's `needs:` block, read for the one position of a document that holds a
//! value the kernel resolves, and the `Telo.NeedType` document's kind. A PARTIAL twin of
//! `../../nodejs/src/need-type.ts`: `readNeeds` and the kind-only stand-in declared behind each
//! need (`injectedNeedDeclarations`), which the module documents and flatten read; the
//! `parameters:` positions (`needParametersPaths`, `isAtOrBeneathPath`), which the
//! include-placement pass and the module-file walk read; and the document's kind with the kernel entry serving the kind it
//! declares, which the kind-declaration reader reads, and of the need type's shape the
//! constraints a need may state (`version`, `features`), which the observing-slot check reads
//! (`needTypeOf`), and what an import supplies for its target's needs (`readSuppliedNeeds`,
//! `needSupplyOf`), which orders the import. The rest of the shape, the definition synthesized from it
//! (`needTypeDefinition`) and the need table are owed to `3e-20 need types`.

use serde_json::{Map, Value};
use telo_templating::{ref_sentinel_source, ParsedRef};

use crate::kind_declaration::{Definition, Synthesized};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::resource_input::INJECTED;

/// What a need type declares of the constraints a need of it may state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeedTypeConstraints {
    /// `version: semver`: fulfilments are versioned.
    pub versioned: bool,
    /// The feature names a need may ask for, as `readNeedTypeShape` reads them.
    pub features: Option<Vec<String>>,
}

/// The constraints of the need type `definition` is synthesized from, or `None` for a kind that
/// is no need type.
pub fn need_type_of(definition: &Definition) -> Option<NeedTypeConstraints> {
    if definition.synthesized() != Some(Synthesized::NeedType) {
        return None;
    }
    let document = definition.document();
    Some(NeedTypeConstraints {
        versioned: document.get("version").and_then(Value::as_str) == Some("semver"),
        features: document
            .get("features")
            .and_then(Value::as_array)
            .map(|features| features.iter().filter_map(Value::as_str).map(str::to_string).collect()),
    })
}

pub const NEED_TYPE_KIND: &str = "Telo.NeedType";

/// The kernel controller entry every need-type kind names.
pub const NEED_TYPE_CONTROLLER_ENTRY: &str = "Telo.NeedType";

/// One `needs:` entry of a module document, as written.
#[derive(Debug, Clone, PartialEq)]
pub struct NeedDeclaration {
    pub name: String,
    /// The alias-qualified need-type kind, as written in the declaring module.
    pub kind: String,
    pub parameters: Option<Value>,
    pub version: Option<Value>,
    pub features: Option<Value>,
    pub optional: bool,
    pub description: Option<String>,
    /// Whether the entry writes `env:` at all.
    pub declares_env: bool,
    /// The environment names an Application's need binds, by field.
    pub env: Option<Map<String, Value>>,
}

/// A module document's `needs:` block; an entry that is not an object naming a non-empty kind is
/// skipped, the document's own schema reports it.
pub fn read_needs(module_doc: &Value) -> Vec<NeedDeclaration> {
    let Some(raw) = module_doc.get("needs").and_then(Value::as_object) else { return Vec::new() };
    raw.iter()
        .filter_map(|(name, entry)| {
            let entry = entry.as_object()?;
            let kind = entry.get("kind")?.as_str().filter(|kind| !kind.is_empty())?;
            Some(NeedDeclaration {
                name: name.clone(),
                kind: kind.to_string(),
                parameters: entry.get("parameters").cloned(),
                version: entry.get("version").cloned(),
                features: entry.get("features").cloned(),
                optional: entry.get("optional") == Some(&Value::Bool(true)),
                description: entry.get("description").and_then(Value::as_str).map(str::to_string),
                declares_env: entry.contains_key("env"),
                env: entry.get("env").and_then(Value::as_object).map(|env| {
                    env.iter().filter(|(_, name)| name.as_str().is_some_and(|name| !name.is_empty())).map(|(field, name)| (field.clone(), name.clone())).collect()
                }),
            })
        })
        .collect()
}

/// The `metadata` key a need's stand-in carries what the need asks under.
pub const INJECTED_NEED: &str = "xTeloNeed";

/// A kind-only declaration per `needs:` entry, in the declaring module's own scope, marked as a
/// resource input's stand-in is. `source` is the module document's file.
pub fn injected_need_declarations(module_doc: &Value, own_module: Option<&str>, source: &str) -> Vec<Value> {
    read_needs(module_doc)
        .into_iter()
        .map(|need| {
            let mut asked = Map::new();
            asked.insert("optional".into(), Value::Bool(need.optional));
            for (key, value) in [("version", need.version), ("features", need.features), ("parameters", need.parameters)] {
                if let Some(value) = value {
                    asked.insert(key.into(), value);
                }
            }
            let mut metadata = Map::new();
            metadata.insert("name".into(), Value::String(need.name));
            if let Some(module) = own_module {
                metadata.insert("module".into(), Value::String(module.to_string()));
            }
            metadata.insert("source".into(), Value::String(source.to_string()));
            metadata.insert(INJECTED.into(), Value::Bool(true));
            metadata.insert(INJECTED_NEED.into(), Value::Object(asked));
            let mut out = Map::new();
            out.insert("kind".into(), Value::String(need.kind));
            out.insert("metadata".into(), Value::Object(metadata));
            Value::Object(out)
        })
        .collect()
}

/// The `needs:` map an import supplies, keyed by the target's need name.
pub fn read_supplied_needs(import: &Value) -> Option<&Map<String, Value>> {
    import.get("needs")?.as_object()
}

/// How one supplied need is written: whole, by `!ref` to a need or a fulfilment of the importer; or
/// field by field.
#[derive(Debug, Clone, PartialEq)]
pub enum NeedSupply<'v> {
    Whole(ParsedRef),
    Fields(&'v Value),
    Invalid,
}

/// Reads one supplied need. The `!ref` stays a sentinel — `needs:` is no reference slot resolution
/// rewrites — so a field map whose type declares fields named `kind` and `name` never reads as a
/// reference.
pub fn need_supply_of(value: &Value) -> NeedSupply<'_> {
    if ref_sentinel_source(value).is_some() {
        return ref_sentinel_target(value).map_or(NeedSupply::Invalid, NeedSupply::Whole);
    }
    if value.is_object() { NeedSupply::Fields(value) } else { NeedSupply::Invalid }
}

pub fn is_need_type_doc(doc: &Value) -> bool {
    doc.get("kind").and_then(Value::as_str) == Some(NEED_TYPE_KIND)
}

/// Each need's name and its `parameters:` value, in written order, for every need `readNeeds`
/// reads — an object naming a non-empty kind — that writes `parameters:`.
pub fn need_parameters(module_doc: &Value) -> Vec<(&str, &Value)> {
    let Some(needs) = module_doc.get("needs").and_then(Value::as_object) else { return Vec::new() };
    needs
        .iter()
        .filter(|(_, need)| need.get("kind").and_then(Value::as_str).is_some_and(|kind| !kind.is_empty()))
        .filter_map(|(name, need)| need.get("parameters").map(|parameters| (name.as_str(), parameters)))
        .collect()
}

/// The dotted path of every `parameters:` a module document's needs write — the one position of
/// a module document holding a value the kernel resolves, whose tags the need table judges.
pub fn need_parameters_paths(module_doc: &Value) -> Vec<String> {
    need_parameters(module_doc).into_iter().map(|(name, _)| format!("needs.{name}.parameters")).collect()
}

/// Whether a dotted path lies at or beneath one of `paths`.
pub fn is_at_or_beneath_path(path: &str, paths: &[String]) -> bool {
    paths.iter().any(|p| {
        path == p
            || path.strip_prefix(p.as_str()).is_some_and(|rest| rest.starts_with('.') || rest.starts_with('['))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_the_parameters_of_each_readable_need() {
        let doc = json!({ "needs": {
            "dir": { "kind": "Telo.DurableDirectory", "parameters": { "size": "1Gi" } },
            "plain": { "kind": "Telo.PublicUrl" },
            "nokind": { "parameters": {} },
            "text": "x",
        } });
        assert_eq!(need_parameters_paths(&doc), ["needs.dir.parameters"]);
        let paths = need_parameters_paths(&doc);
        assert!(is_at_or_beneath_path("needs.dir.parameters", &paths));
        assert!(is_at_or_beneath_path("needs.dir.parameters.icon", &paths));
        assert!(is_at_or_beneath_path("needs.dir.parameters[0]", &paths));
        assert!(!is_at_or_beneath_path("needs.dir.parametersX", &paths));
    }

    #[test]
    fn stands_a_kind_only_declaration_behind_each_readable_need() {
        let doc = json!({ "needs": {
            "token": { "kind": "Telo.GeneratedSecretKey", "parameters": { "bytes": 32 }, "optional": true },
            "nokind": { "parameters": {} },
        } });
        assert_eq!(
            injected_need_declarations(&doc, Some("Lib"), "lib/telo.yaml"),
            [json!({ "kind": "Telo.GeneratedSecretKey", "metadata": { "name": "token", "module": "Lib", "source": "lib/telo.yaml", "xTeloInjected": true, "xTeloNeed": { "optional": true, "parameters": { "bytes": 32 } } } })]
        );
    }
}
